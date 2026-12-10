'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const original = Buffer.from('native module resolution\0\n正文\r\n', 'utf8');
const sentinel = Buffer.from('create-only sentinel\0\xff', 'latin1');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function worker(root, mode) {
  const secure = await import('../lib/secure-files.js');
  const capture = mode === 'sync' ? secure.captureSync : secure.capture;
  const read = mode === 'sync' ? secure.readSync : secure.read;
  const write = mode === 'sync' ? secure.writeSync : secure.write;
  const refused = async action => {
    try { await action(); } catch (error) { return error.code; }
    assert.fail('stale authorization must refuse the native writer');
  };
  try {
    const rootWitness = await capture(root);
    const witness = await capture(root, 'original.bin', { rootWitness });
    const value = await read(root, 'original.bin', { rootWitness, witness, maxBytes: original.length });
    assert.equal(witness.target.type, 'file');
    assert.ok(witness.target.identity);
    assert.equal(value.witness.target.identity, witness.target.identity);
    assert.equal(value.bytesRead, original.length);
    assert.equal(value.truncated, false);
    assert.deepEqual(value.bytes, original);
    assert.equal(value.witness.target.contentHash, hash(original));

    const stale = structuredClone(witness);
    stale.target.identity = 'not-the-authorized-object';
    const staleCode = await refused(() => write(root, 'original.bin', Buffer.from('unauthorized'), { rootWitness, expected: stale }));
    assert.equal(staleCode, 'secure_files_stale');
    assert.deepEqual(await fsp.readFile(path.join(root, 'original.bin')), original);

    const missing = await capture(root, 'missing.bin', { rootWitness });
    assert.equal(missing.target.type, 'missing');
    await fsp.writeFile(path.join(root, 'missing.bin'), sentinel);
    const createCode = await refused(() => write(root, 'missing.bin', Buffer.from('unauthorized'), { rootWitness, expected: missing }));
    assert.equal(createCode, 'secure_files_stale');
    assert.deepEqual(await fsp.readFile(path.join(root, 'missing.bin')), sentinel);
    const recovered = await read(root, 'original.bin', { rootWitness, witness, maxBytes: original.length });
    assert.deepEqual(recovered.bytes, original);
    console.log(JSON.stringify({ ok: true, bytes: value.bytes.toString('base64'), bytesRead: value.bytesRead,
      hash: value.witness.target.contentHash, truncated: value.truncated, staleCode, createCode,
      sentinelHash: hash(await fsp.readFile(path.join(root, 'missing.bin'))), recoveredHash: hash(recovered.bytes) }));
  } finally {
    await secure.closeNativeFiles();
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('p1-native-module-resolution: windows required; not qualified on this platform');
    return;
  }
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'pi-native-module-resolution-'));
  let passed = 0, failed = 0;
  try {
    for (const mode of ['async', 'sync']) {
      const root = path.join(temp, mode), modules = path.join(root, 'modules');
      // Cover both an arbitrary exported cmdlet and a shadow built-in module.
      const moduleName = mode === 'async' ? 'AmbientAddType' : 'Microsoft.PowerShell.Utility';
      const moduleDir = path.join(modules, moduleName), marker = path.join(root, 'ambient-loaded.txt');
      await fsp.mkdir(moduleDir, { recursive: true });
      await fsp.writeFile(path.join(root, 'original.bin'), original);
      await fsp.writeFile(path.join(moduleDir, moduleName + '.psd1'),
        `@{RootModule='${moduleName}.psm1';ModuleVersion='1.0.0';GUID='209e9792-3aae-45ed-af25-c4046e254adc';FunctionsToExport=@('Add-Type');CmdletsToExport=@();VariablesToExport=@();AliasesToExport=@()}`);
      // Import side effects are observable without a slow or unbounded fixture.
      await fsp.writeFile(path.join(moduleDir, moduleName + '.psm1'),
        `[IO.File]::WriteAllText('${marker.replaceAll("'", "''")}','ambient-loaded')\nfunction Add-Type { throw 'ambient-add-type' }\nExport-ModuleMember -Function Add-Type\n`);
      const child = spawnSync(process.execPath, [__filename, '--worker', root, mode], {
        env: { ...process.env, PSModulePath: modules + path.delimiter + (process.env.PSModulePath || '') },
        windowsHide: true, encoding: 'utf8', timeout: 45_000, maxBuffer: 64 * 1024,
      });
      try {
        assert.equal(fs.existsSync(marker), false, `${mode}: product helper imported ambient Add-Type`);
        assert.equal(child.error, undefined, `${mode}: ${child.error?.code}`);
        assert.equal(child.status, 0, `${mode}: ${child.stderr}`);
        const result = JSON.parse(child.stdout.trim());
        assert.equal(result.ok, true);
        assert.equal(result.bytesRead, original.length);
        assert.deepEqual(Buffer.from(result.bytes, 'base64'), original);
        assert.equal(result.hash, hash(original));
        assert.equal(result.truncated, false);
        assert.equal(result.staleCode, 'secure_files_stale');
        assert.equal(result.createCode, 'secure_files_stale');
        assert.equal(result.sentinelHash, hash(sentinel));
        assert.equal(result.recoveredHash, hash(original));
        passed++;
        console.log(`ok ${mode}: fixed built-in compilation, ${result.bytesRead} exact bytes, SHA256 ${result.hash}, stale/create-only writers refused`);
      } catch (error) {
        failed++;
        console.error(`not ok ${mode}: ${error.message}`);
      }
    }
  } finally {
    // The root is created directly under TEMP by this test, never user input.
    await fsp.rm(temp, { recursive: true, force: true });
  }
  console.log(`p1-native-module-resolution: ${passed}/${passed + failed} cases passed; ${failed} failed`);
  if (failed) process.exitCode = 1;
}

(process.argv[2] === '--worker' ? worker(process.argv[3], process.argv[4]) : main()).catch(error => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
