'use strict';
// Fast unit coverage of the production SEA path. Filesystem reads are real;
// only node:sea and the native publication boundary are fixture adapters.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');
const ROOT = path.resolve(__dirname, '..');
const hash = value => createHash('sha256').update(value).digest('hex');
const source = fs.readFileSync(path.join(ROOT, 'lib/assets.js'), 'utf8');
const compiled = esbuild.transformSync(source, { format: 'cjs', target: 'node22',
  define: { 'import.meta.url': '__FIXTURE_URL__' }, loader: 'js' }).code;
let passed = 0, failed = 0;
function check(name, action) {
  try { action(); passed++; console.log('ok ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); }
}
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-assets-test-'));
function fixture({ legacy = false, corruptEmbedded = false } = {}) {
  const temp = fs.mkdtempSync(path.join(world, 'case-'));
  const payloads = new Map([['fixture/a.bin', Buffer.from('one resource')],
    ['fixture/nested/b.bin', Buffer.alloc(512 * 1024, 42)]]);
  const entries = [...payloads].map(([key, bytes]) => ({ key, bytes: bytes.length, sha256: hash(bytes) }));
  const manifest = Buffer.from(JSON.stringify(legacy ? [...payloads.keys()] : { version: 1, entries }));
  const embedded = new Map(payloads); embedded.set('asset-manifest.json', manifest);
  embedded.set('secure-files/native.ps1', Buffer.from('fixture helper'));
  if (corruptEmbedded) embedded.set('fixture/a.bin', Buffer.from('bad resource'));
  const counts = { embeddedReads: 0, diskReadBytes: 0, nativeWrites: 0, base64Bytes: 0 };
  const realRead = fs.readSync;
  const fixtureFs = Object.create(fs);
  fixtureFs.readSync = (...args) => { const bytes = realRead(...args); counts.diskReadBytes += bytes; return bytes; };
  const fixtureRequire = name => {
    if (name === 'node:sea') return { isSea: () => true, getAsset(key) {
      if (payloads.has(key)) counts.embeddedReads++;
      if (!embedded.has(key)) throw Error('missing_asset');
      return embedded.get(key);
    } };
    return require(name);
  };
  const module = { exports: {} };
  const exports = module.exports;
  const context = { module, exports, Buffer, __FIXTURE_URL__: pathToFileURL(path.join(ROOT, 'lib/assets.js')).href,
    require(name) {
      if (name === 'node:fs') return fixtureFs;
      if (name === 'node:os') return { tmpdir: () => temp };
      if (name === 'node:module') return { createRequire: () => fixtureRequire };
      if (name === './secure-files-transport.js') return { invokeNativeSync(_script, raw) {
        const request = JSON.parse(raw); counts.nativeWrites++;
        const directory = path.join(request.root, request.path);
        fs.mkdirSync(directory, { recursive: true });
        for (const entry of request.entries) {
          counts.base64Bytes += entry.bytesBase64.length;
          const file = path.join(directory, entry.path); fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, Buffer.from(entry.bytesBase64, 'base64'));
        }
        fs.writeFileSync(path.join(directory, '.ok'), request.marker);
        return { status: 0, stdout: '{"ok":true}' };
      } };
      return require(name);
    } };
  vm.runInNewContext(compiled, context, { filename: 'production-assets.cjs' });
  const reset = () => { for (const key of Object.keys(counts)) counts[key] = 0; };
  return { materialize: () => module.exports.materializeDir('fixture'), counts, reset, embedded, entries, payloads, temp };
}
try {
  check('warm SEA reuse verifies every disk byte without reading embedded payloads or publishing', () => {
    const f = fixture(), dir = f.materialize();
    assert.equal(f.counts.nativeWrites, 1);
    assert.equal(f.counts.embeddedReads, f.entries.length);
    assert.ok(f.counts.base64Bytes > 0);
    f.reset(); assert.equal(f.materialize(), dir);
    assert.equal(f.counts.embeddedReads, 0, 'warm path must not fetch immutable embedded payloads again');
    assert.equal(f.counts.nativeWrites, 0);
    assert.equal(f.counts.base64Bytes, 0);
    assert.equal(f.counts.diskReadBytes, [...f.payloads.values()].reduce((total, bytes) => total + bytes.length, 0)
      + fs.statSync(path.join(dir, '.ok')).size);
  });
  for (const [name, mutate] of [
    ['same-size payload corruption', dir => fs.writeFileSync(path.join(dir, 'a.bin'), 'bad resource')],
    ['missing payload', dir => fs.unlinkSync(path.join(dir, 'a.bin'))],
    ['unexpected payload', dir => fs.writeFileSync(path.join(dir, 'extra.bin'), 'extra')],
    ['missing marker', dir => fs.unlinkSync(path.join(dir, '.ok'))],
    ['corrupt marker', dir => fs.writeFileSync(path.join(dir, '.ok'), '{}')],
    ['symlink in cache', dir => { fs.renameSync(path.join(dir, 'nested'), path.join(dir, 'saved')); fs.symlinkSync(path.join(dir, 'saved'), path.join(dir, 'nested'), process.platform === 'win32' ? 'junction' : 'dir'); }],
  ]) check('warm SEA cache rejects ' + name + ' without a repair write', () => {
    const f = fixture(), dir = f.materialize(); mutate(dir); f.reset();
    assert.throws(f.materialize, error => error.code === 'asset_cache_unavailable');
    assert.equal(f.counts.nativeWrites, 0);
  });
  check('cold SEA publication rejects embedded digest mismatch', () => {
    const f = fixture({ corruptEmbedded: true });
    assert.throws(f.materialize, error => error.code === 'asset_cache_unavailable');
    assert.equal(f.counts.nativeWrites, 0);
  });
  check('cold SEA publication carries all verified bytes and strict marker', () => {
    const f = fixture(), dir = f.materialize();
    for (const entry of f.entries) assert.equal(hash(fs.readFileSync(path.join(dir, entry.key.slice(8)))), entry.sha256);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.ok'), 'utf8')).prefix, 'fixture');
    assert.equal(f.counts.nativeWrites, 1);
  });
  check('legacy manifest retains content-derived identity and complete warm verification', () => {
    const f = fixture({ legacy: true }), dir = f.materialize(); f.reset();
    assert.equal(f.materialize(), dir); assert.equal(f.counts.nativeWrites, 0);
    assert.ok(f.counts.diskReadBytes > 512 * 1024);
    fs.writeFileSync(path.join(dir, 'a.bin'), 'bad resource');
    assert.throws(f.materialize, error => error.code === 'asset_cache_unavailable');
  });
} finally {
  const resolved = fs.realpathSync(world), tempRoot = fs.realpathSync(os.tmpdir());
  const relative = path.relative(tempRoot, resolved);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  fs.rmSync(resolved, { recursive: true, force: true });
}
console.log(`p5-assets-cache: ${passed}/${passed + failed} passed, ${failed} failed, 0 skipped`);
if (failed) process.exitCode = 1;
