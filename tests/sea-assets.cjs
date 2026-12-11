// These fixtures are real SEA executables and use an isolated TEMP cache.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const command = promisify(execFile);
const ROOT = path.resolve(__dirname, '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let passed = 0;
let failed = 0;

async function check(name, test) {
  try {
    await test();
    passed++;
    console.log('ok ' + name);
  } catch (error) {
    failed++;
    console.error('FAIL ' + name + ': ' + error.message);
  }
}

function tempEnvironment(temp) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['temp', 'tmp', 'tmpdir'].includes(key.toLowerCase())) delete env[key];
  }
  return { ...env, TEMP: temp, TMP: temp, TMPDIR: temp };
}

async function build(root, version, modern = false, corruptManifest = false, pinProbe = false, interruptStage = false) {
  const dir = path.join(root, version);
  await fs.mkdir(dir);
  const entry = path.join(dir, 'launcher.cjs');
  const esbuild = await import('esbuild');
  const bundled = await esbuild.build({
    stdin: {
      contents: `import { materializeDir, readAsset, isSea } from './lib/assets.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
const started = performance.now();
if (process.env.SEA_TEST_SWAP_ROOT) {
  const original = childProcess.spawnSync;
  childProcess.spawnSync = function(...args) {
    fs.symlinkSync(process.env.SEA_TEST_SWAP_ROOT, path.join(process.env.TEMP, 'pi-gui-assets'), 'junction');
    return original.apply(this, args);
  };
}
try {
  const dir = materializeDir(process.argv[2] || 'fixture');
  const bytes = fs.readFileSync(path.join(dir, 'nested/data.txt'));
  console.log(JSON.stringify({ isSea: isSea(), dir, text: bytes.toString(),
    embeddedHash: createHash('sha256').update(readAsset('fixture/nested/data.txt')).digest('hex'),
    materializedHash: createHash('sha256').update(bytes).digest('hex'),
    elapsedMs: performance.now() - started, maxRssKiB: process.resourceUsage().maxRSS }));
} catch (error) {
  console.log(JSON.stringify({ error: error.message, code: error.code }));
  process.exitCode = 1;
}`,
      resolveDir: ROOT,
      sourcefile: 'sea-assets-test-only.mjs',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    write: false,
    define: { 'import.meta.url': '__SEA_URL__' },
    banner: { js: 'var __SEA_URL__=require("url").pathToFileURL(__filename).href;' },
    logLevel: 'silent',
  });
  await fs.writeFile(entry, bundled.outputFiles[0].contents);
  const data = path.join(dir, 'data.txt');
  await fs.writeFile(data, 'resource version ' + version);
  const manifest = path.join(dir, 'asset-manifest.json');
  let helper = path.join(ROOT, 'server/secure-files-native.ps1');
  if (pinProbe || interruptStage) {
    helper = path.join(dir, 'native-probe.ps1');
    const source = await fs.readFile(path.join(ROOT, 'server/secure-files-native.ps1'), 'utf8');
    const injection = `/* SECURE_FILES_ASSETS_PARENT_PINNED */
        string assetCache=Path.Combine(scope.Full,"pi-gui-assets");
        bool renamed=false;
        try { Directory.Move(assetCache,assetCache+"-moved");renamed=true; }
        catch(IOException) { }
        if(renamed)throw new Exception("asset_parent_pin_failed");`;
    assert.ok(source.includes('/* SECURE_FILES_ASSETS_PARENT_PINNED */'));
    let changed = pinProbe ? source.replace('/* SECURE_FILES_ASSETS_PARENT_PINNED */', injection) : source;
    if (interruptStage) changed = changed.replace('/* SECURE_FILES_ASSETS_STAGE_CREATED */', 'if(stage!=null)throw new IOException("asset_stage_interrupted");');
    await fs.writeFile(helper, changed);
  }
  const content = await fs.readFile(data);
  const manifestBytes = JSON.stringify(modern ? { version: 1, entries: [{
    key: 'fixture/nested/data.txt', bytes: content.length,
    sha256: corruptManifest ? '0'.repeat(64) : hash(content),
  }] } : ['fixture/nested/data.txt']);
  await fs.writeFile(manifest, manifestBytes);
  const blob = path.join(dir, 'sea-prep.blob');
  const config = path.join(dir, 'sea-config.json');
  await fs.writeFile(config, JSON.stringify({
    main: entry,
    output: blob,
    disableExperimentalSEAWarning: true,
    assets: { 'fixture/nested/data.txt': data, 'asset-manifest.json': manifest,
      'secure-files/native.ps1': helper },
  }));
  const options = { cwd: ROOT, windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 };
  await command(process.execPath, ['--experimental-sea-config', config], options);
  const exe = path.join(dir, 'SEA Assets Test Only.exe');
  await fs.copyFile(process.execPath, exe);
  await command(process.execPath, [
    path.join(ROOT, 'node_modules/postject/dist/cli.js'), exe, 'NODE_SEA_BLOB', blob,
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ], options);
  return { exe, hash: hash(await fs.readFile(exe)), manifestDigest: hash(manifestBytes), content: content.toString() };
}

async function run(build, temp, prefix = 'fixture', overrides = {}) {
  try {
    const result = await command(build.exe, [prefix], {
      env: { ...tempEnvironment(temp), ...overrides }, windowsHide: true, encoding: 'utf8', timeout: 15000,
    });
    return JSON.parse(result.stdout.trim());
  } catch (error) {
    if (error.stdout?.trim()) return JSON.parse(error.stdout.trim());
    throw error;
  }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-gui-sea-assets-'));
  try {
    const a = await build(root, 'A', true);
    const b = await build(root, 'B', true);
    const temp = path.join(root, 'cache');
    await fs.mkdir(temp);
    let first;
    await check('actual SEA version A materializes its embedded bytes', async () => {
      first = await run(a, temp);
      assert.equal(first.isSea, true);
      assert.equal(first.text, 'resource version A');
      assert.equal(first.materializedHash, first.embeddedHash);
    });
    await check('actual SEA version B has an isolated content cache', async () => {
      const second = await run(b, temp);
      assert.equal(second.isSea, true);
      assert.equal(second.text, 'resource version B');
      assert.equal(second.materializedHash, second.embeddedHash);
      assert.notEqual(second.dir, first.dir);
      console.log(JSON.stringify({ versionAExeDigest: a.hash, versionBExeDigest: b.hash,
        versionA: first, versionB: second }));
    });
    const current = b;
    const legacyBuild = await build(root, 'legacy');
    const invalid = await build(root, 'invalid', true, true);
    let sequence = 0;
    async function freshTemp() {
      const dir = path.join(root, 'cache-' + sequence++);
      await fs.mkdir(dir);
      return dir;
    }
    function assertSafeRefusal(result) {
      assert.equal(result.code, 'asset_cache_unavailable');
      assert.equal(result.error, 'Bundled asset cache is unavailable');
      assert.equal(result.error.includes(root), false);
    }
    await check('legacy key-only SEA manifests retain safe content isolation', async () => {
      const result = await run(legacyBuild, temp);
      assert.equal(result.text, legacyBuild.content);
      assert.equal(result.materializedHash, result.embeddedHash);
      assert.notEqual(result.dir, first.dir);
    });
    await check('production manifest digest binds the cache and completion marker', async () => {
      const result = await run(current, await freshTemp());
      assert.equal(result.text, current.content);
      assert.equal(path.basename(path.dirname(result.dir)), current.manifestDigest);
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(result.dir, '.ok'), 'utf8')), {
        version: 1, manifestDigest: current.manifestDigest, prefix: 'fixture',
      });
    });
    await check('valid cache reuse preserves materialized files and marker', async () => {
      const temp = await freshTemp();
      const cold = await run(current, temp);
      const targets = [cold.dir, path.join(cold.dir, '.ok'), path.join(cold.dir, 'nested/data.txt')];
      const before = await Promise.all(targets.map(file => fs.stat(file, { bigint: true })));
      const warm = await run(current, temp);
      const after = await Promise.all(targets.map(file => fs.stat(file, { bigint: true })));
      assert.equal(warm.dir, cold.dir);
      assert.equal(warm.text, current.content);
      for (let i = 0; i < targets.length; i++) assert.equal(after[i].mtimeNs, before[i].mtimeNs);
      console.log(JSON.stringify({ coldMs: cold.elapsedMs, warmMs: warm.elapsedMs, maxRssKiB: warm.maxRssKiB }));
    });
    const corruptions = [
      ['same-size content corruption', dir => fs.writeFile(path.join(dir, 'nested/data.txt'), 'resource version X')],
      ['truncated file', dir => fs.writeFile(path.join(dir, 'nested/data.txt'), '')],
      ['oversized file', dir => fs.writeFile(path.join(dir, 'nested/data.txt'), Buffer.alloc(1024 * 1024))],
      ['missing completion marker', dir => fs.unlink(path.join(dir, '.ok'))],
      ['empty legacy completion marker', dir => fs.writeFile(path.join(dir, '.ok'), '')],
      ['unexpected cached file', dir => fs.writeFile(path.join(dir, 'unexpected.txt'), 'untrusted')],
    ];
    for (const [name, corrupt] of corruptions) {
      await check(name + ' fails closed', async () => {
        const temp = await freshTemp();
        const result = await run(current, temp);
        await corrupt(result.dir);
        assertSafeRefusal(await run(current, temp));
      });
    }
    await check('interrupted unpublished staging cannot become a usable cache', async () => {
      const temp = await freshTemp();
      const stage = path.join(temp, 'pi-gui-assets', current.manifestDigest, '.stage-interrupted');
      await fs.mkdir(stage, { recursive: true });
      await fs.writeFile(path.join(stage, 'partial.txt'), 'interrupted');
      const result = await run(current, temp);
      assert.equal(result.text, current.content);
      assert.notEqual(result.dir, stage);
      assert.equal(await fs.readFile(path.join(stage, 'partial.txt'), 'utf8'), 'interrupted');
    });
    await check('concurrent actual SEA starters publish one complete cache', async () => {
      const temp = await freshTemp();
      const results = await Promise.all(Array.from({ length: 6 }, () => run(current, temp)));
      for (const result of results) {
        assert.equal(result.text, current.content);
        assert.equal(result.dir, results[0].dir);
        assert.equal(result.materializedHash, result.embeddedHash);
      }
      const siblings = await fs.readdir(path.dirname(results[0].dir));
      assert.deepEqual(siblings, [path.basename(results[0].dir)]);
    });
    await check('actual SEA native publication pins cache ancestors against replacement', async () => {
      const pinned = await build(root, 'pinned', true, false, true);
      const temp = await freshTemp();
      const result = await run(pinned, temp);
      assert.equal(result.text, pinned.content);
      await assert.rejects(fs.stat(path.join(temp, 'pi-gui-assets-moved')), error => error.code === 'ENOENT');
    });
    await check('cold cache root swapped before native admission never receives writes', async () => {
      const temp = await freshTemp(), outside = path.join(root, 'outside-cold-swap');
      await fs.mkdir(outside);
      assertSafeRefusal(await run(current, temp, 'fixture', { SEA_TEST_SWAP_ROOT: outside }));
      assert.deepEqual(await fs.readdir(outside), []);
    });
    await check('interrupted native staging never recursively removes an external tree', async () => {
      const interrupted = await build(root, 'interrupted', true, false, false, true);
      const temp = await freshTemp(), outside = path.join(root, 'outside-interrupted');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'sentinel.txt'), 'must survive');
      assertSafeRefusal(await run(interrupted, temp));
      const version = path.join(temp, 'pi-gui-assets', interrupted.manifestDigest);
      const stages = await fs.readdir(version);
      assert.equal(stages.length, 1);
      assert.match(stages[0], /^\.stage-/);
      await fs.rename(path.join(version, stages[0]), path.join(version, 'saved-stage'));
      await fs.symlink(outside, path.join(version, stages[0]), process.platform === 'win32' ? 'junction' : 'dir');
      const resumed = await run(current, temp);
      assert.equal(resumed.text, current.content);
      assert.equal(await fs.readFile(path.join(outside, 'sentinel.txt'), 'utf8'), 'must survive');
    });
    await check('declared embedded hash mismatch never publishes a completion marker', async () => {
      const temp = await freshTemp();
      assertSafeRefusal(await run(invalid, temp));
      const versions = await fs.readdir(path.join(temp, 'pi-gui-assets')).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const version of versions) assert.deepEqual(await fs.readdir(path.join(temp, 'pi-gui-assets', version)), []);
    });
    await check('a legacy fixed cache is ignored without deleting it', async () => {
      const temp = await freshTemp();
      const legacy = path.join(temp, 'pi-gui-assets', 'fixture');
      await fs.mkdir(path.join(legacy, 'nested'), { recursive: true });
      await fs.writeFile(path.join(legacy, '.ok'), '');
      await fs.writeFile(path.join(legacy, 'nested/data.txt'), 'old resource');
      const result = await run(current, temp);
      assert.equal(result.text, current.content);
      assert.notEqual(result.dir, legacy);
      assert.equal(await fs.readFile(path.join(legacy, 'nested/data.txt'), 'utf8'), 'old resource');
    });
    await check('cache root redirection is rejected without touching the target', async () => {
      const temp = await freshTemp();
      const outside = path.join(root, 'outside-root');
      await fs.mkdir(outside);
      await fs.symlink(outside, path.join(temp, 'pi-gui-assets'), process.platform === 'win32' ? 'junction' : 'dir');
      assertSafeRefusal(await run(current, temp));
      assert.deepEqual(await fs.readdir(outside), []);
    });
    await check('nested cached directory redirection is rejected', async () => {
      const temp = await freshTemp();
      const result = await run(current, temp);
      const nested = path.join(result.dir, 'nested');
      const saved = path.join(result.dir, 'saved-nested');
      await fs.rename(nested, saved);
      await fs.symlink(saved, nested, process.platform === 'win32' ? 'junction' : 'dir');
      assertSafeRefusal(await run(current, temp));
      assert.equal(await fs.readFile(path.join(saved, 'data.txt'), 'utf8'), current.content);
    });
    await check('unsafe materialization prefixes have a fixed safe failure', async () => {
      const temp = await freshTemp();
      for (const prefix of ['../outside', 'fixture/../../outside', 'fixture\\nested', '/fixture', 'fixture:stream']) {
        assertSafeRefusal(await run(current, temp, prefix));
      }
    });
    await check('source asset reads and materialization retain existing behavior', async () => {
      const assets = await import('../lib/assets.js');
      assert.equal(assets.isSea(), false);
      assert.equal(assets.materializeDir('public'), path.join(ROOT, 'public'));
      assert.deepEqual(assets.readPublic('index.html'), await fs.readFile(path.join(ROOT, 'public/index.html')));
    });
    console.log(`SEA assets: ${passed}/${passed + failed}; failed=${failed}; skipped=0`);
    if (failed) process.exitCode = 1;
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^pi-gui-sea-assets-/);
    if (process.argv.includes('--keep-fixtures')) console.log('SEA fixtures retained ' + root);
    else await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
