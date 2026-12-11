'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');

const isWin = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-projects-persistence-'));
const fault = code => Object.assign(new Error(code), { code });
const request = async (service, method, suffix = '', payload) => {
  const req = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
  req.method = method;
  const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
  await service.handle(req, res, new URL('http://fixture/api/projects' + suffix));
  return res;
};

async function main() {
  const { createProjects, resolveInitialCwd } = await import('../server/projects.js');
  function fixture(name, seed = true) {
    const dir = fs.mkdtempSync(path.join(root, name + '-'));
    const [a, b, c] = ['a', 'b', 'c'].map(part => {
      const project = path.join(dir, part);
      fs.mkdirSync(project);
      return project;
    });
    const file = path.join(dir, 'projects.json');
    const old = Buffer.from(JSON.stringify({ active: a, items: [{ path: a, name: 'first' }] }));
    if (seed) fs.writeFileSync(file, old);
    const make = (initial = a, options = {}) => {
      let cwd = initial, restarts = 0;
      const runtime = { getCurrentCwd: () => cwd, setCurrentCwd: value => { cwd = value; } };
      return Object.assign(createProjects({ projectsFile: file, isWin, runtime, restartPi: () => { restarts++; }, ...options }),
        { current: () => cwd, restarts: () => restarts });
    };
    return { a, b, c, dir, file, old, make };
  }

  async function unchanged(f, service) {
    const bytes = fs.readFileSync(f.file);
    assert.ok(bytes.equals(f.old), `old manifest bytes (expected ${f.old.length}, saw ${bytes.length})`);
    const expected = JSON.parse(f.old).items;
    assert.deepEqual(service.read().items, expected, 'live project list');
    const cwd = resolveInitialCwd(f.file, {});
    assert.equal(cwd, f.a, 'cold startup cwd');
    const restarted = await request(f.make(cwd), 'GET');
    assert.equal(restarted.status, 200);
    assert.deepEqual(restarted.body.items.map(({ path, name }) => ({ path, name })), expected, 'cold startup project list');
  }

  const scenarios = [
    ['ENOSPC', 'write'], ['ENOSPC', 'partial'], ['EIO', 'write'],
    ['EIO', 'sync'], ['EIO', 'replace'], ['EBUSY', 'replace'], ['EIO', 'cleanup'],
  ];
  let passed = 0, failed = 0;
  async function check(name, run) {
    try { await run(); passed++; console.log('  ok  ' + name); }
    catch (error) { failed++; console.error(' FAIL ' + name + ': ' + error.message); }
  }

  for (const [code, stage] of scenarios) {
    await check(`${code} ${stage} preserves bytes, live list and cold-start list`, async () => {
      const f = fixture(stage), service = f.make();
      const write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync, unlink = fs.unlinkSync;
      const open = fs.openSync, read = fs.readFileSync, files = new Set();
      let injected = 0, cleanup = 0;
      const staged = file => typeof file === 'string' && file.startsWith(f.file + '.tmp-');
      try {
        if (isWin) {
          const helper = path.resolve(__dirname, '../server/secure-files-native.ps1');
          const statuses = { ENOSPC: '0x70', EIO: '0x45d', EBUSY: '0xc0000043' };
          const failure = `if(bytes.Length>0)Refuse("secure_files_refused","fixture_${stage}",${statuses[code]});`;
          const marker = stage === 'sync' ? 'Win(FlushFileBuffers(file),"mutate_flush");'
            : stage === 'replace' || stage === 'cleanup' ? '/* SECURE_FILES_STAGE_BEFORE_RENAME */'
              : '/* SECURE_FILES_STAGE_BEFORE_WRITE */';
          const partial = 'uint written;Win(WriteFile(stage,new byte[]{123,34,97},3,out written,IntPtr.Zero),"fixture_partial");';
          fs.readFileSync = (file, ...args) => {
            const data = read(file, ...args);
            if (file !== helper) return data;
            let source = data.toString('utf8');
            assert.ok(source.includes(marker), 'the native test gate must exist');
            source = source.replace(marker, (stage === 'partial' ? partial : '') + failure + marker);
            if (stage === 'cleanup') {
              const rollback = 'try{RollbackTransaction(tx);}catch{}';
              assert.ok(source.includes(rollback));
              // A failed explicit rollback leaves cleanup to closing the transaction.
              source = source.replace(rollback, '/* fixture: explicit rollback unavailable */');
            }
            injected++;
            return Buffer.from(source);
          };
        }
        fs.openSync = (file, ...args) => {
          const fd = open(file, ...args);
          if (staged(file)) files.add(fd);
          return fd;
        };
        fs.writeFileSync = (file, value, ...args) => {
          if (file === f.file || staged(file) || files.has(file)) {
            if (file === f.file || stage === 'write' || stage === 'partial' || stage === 'cleanup') {
              if (stage === 'partial') write(file, Buffer.from(value).subarray(0, 9), ...args);
              if (file === f.file && stage === 'write') write(file, '', ...args);
              injected++;
              throw fault(code);
            }
          }
          return write(file, value, ...args);
        };
        fs.fsyncSync = fd => {
          if (files.has(fd) && stage === 'sync') { injected++; throw fault(code); }
          return sync(fd);
        };
        fs.renameSync = (source, destination) => {
          if (destination === f.file && stage === 'replace') { injected++; throw fault(code); }
          return rename(source, destination);
        };
        fs.unlinkSync = file => {
          if (staged(file) && stage === 'cleanup') { cleanup++; throw fault('EPERM'); }
          return unlink(file);
        };
        const response = await request(service, 'POST', '/activate', { path: f.b });
        // Run the preservation checks even if the old endpoint omits the structured error.
        await unchanged(f, service);
        assert.equal(response.status, 500);
        assert.equal(response.body.code, 'projects_write_failed');
        assert.equal(response.body.reason, code);
        assert.equal(injected, isWin ? 2 : 1); // capture and publish use the same native implementation
        assert.equal(cleanup, !isWin && stage === 'cleanup' ? 1 : 0);
        assert.equal(fs.readdirSync(f.dir).filter(stagedName => staged(path.join(f.dir, stagedName))).length,
          !isWin && stage === 'cleanup' ? 1 : 0);
        assert.equal(service.current(), f.a);
        assert.equal(service.restarts(), 0);
      } finally {
        Object.assign(fs, { openSync: open, readFileSync: read, writeFileSync: write, fsyncSync: sync, renameSync: rename, unlinkSync: unlink });
      }
    });
  }

  if (isWin) {
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    await check('real Windows sharing denial preserves manifest and retries after release', async () => {
      const f = fixture('sharing'), service = f.make();
      const script = '[Console]::WriteLine("ready"); $null = [Console]::ReadLine()';
      const lock = `$ErrorActionPreference = "Stop"; $handle = [IO.File]::Open($env:P2_PROJECT_FIXTURE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read); try { ${script} } finally { $handle.Dispose() }`;
      const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(lock, 'utf16le').toString('base64')],
        { windowsHide: true, env: { ...process.env, P2_PROJECT_FIXTURE: f.file }, stdio: ['pipe', 'pipe', 'pipe'] });
      const exit = once(child, 'exit');
      try {
        const ready = await Promise.race([once(child.stdout, 'data'), exit]);
        assert.match(String(ready[0]), /ready/);
        const response = await request(service, 'POST', '/activate', { path: f.b });
        assert.equal(response.body.code, 'projects_write_failed');
        assert.equal(response.body.reason, 'EBUSY');
        await unchanged(f, service);
      } finally {
        child.stdin.end('\n');
        await exit;
      }
      assert.equal((await request(service, 'POST', '/activate', { path: f.b })).status, 200);
      assert.equal(resolveInitialCwd(f.file, {}), f.b);
    });
    await check('atomic replacement preserves a protected Windows DACL', async () => {
      const f = fixture('acl');
      const acl = protect => execFileSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(`$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; $file=$env:P2_PROJECT_FIXTURE; $acl=Get-Acl -LiteralPath $file; ${protect
          ? '$acl.SetAccessRuleProtection($true,$true); Set-Acl -LiteralPath $file -AclObject $acl; $acl=Get-Acl -LiteralPath $file;' : ''}
          $acl.Owner; $acl.Group; $acl.AreAccessRulesProtected; $acl.AccessToString`, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, P2_PROJECT_FIXTURE: f.file } }).trim();
      const inherited = acl(false);
      assert.equal((await request(f.make(), 'POST', '', { path: f.b })).status, 200);
      assert.ok(acl(false) === inherited, 'inherited ACL owner, group, protection and access rules must be preserved');
      const before = acl(true);
      assert.equal((await request(f.make(), 'POST', '', { path: f.c })).status, 200);
      assert.ok(acl(false) === before, 'protected ACL owner, group, protection and access rules must be preserved');
    });
    await check('independent Windows writers with the same snapshot cannot both commit', async () => {
      const { captureSync } = await import('../lib/secure-files.js');
      const f = fixture('two-writers');
      const expected = captureSync(f.dir, 'projects.json');
      const worker = `
        import fs from 'node:fs';
        import { writeSync } from './lib/secure-files.js';
        const { dir, data, expected } = JSON.parse(fs.readFileSync(0, 'utf8'));
        try {
          writeSync(dir, 'projects.json', Buffer.from(JSON.stringify(data)), { expected, rootWitness: expected, staged: true });
          console.log('committed');
        } catch (error) { console.log(error.code); }
      `;
      async function run(project) {
        const child = spawn(process.execPath, ['--input-type=module', '-e', worker], {
          cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
        });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.stdin.end(JSON.stringify({ dir: f.dir, expected,
          data: { active: f.a, items: [...JSON.parse(f.old).items, { path: project }] } }));
        const [exit] = await once(child, 'close');
        assert.equal(exit, 0);
        return output.trim();
      }
      const results = await Promise.all([run(f.b), run(f.c)]);
      assert.equal(results.filter(result => result === 'committed').length, 1, results.join(', '));
      const winner = results[0] === 'committed' ? f.b : f.c;
      const loser = winner === f.b ? f.c : f.b;
      assert.deepEqual(f.make().read().items.map(item => item.path), [f.a, winner]);
      assert.equal((await request(f.make(), 'POST', '', { path: loser })).status, 200);
      assert.deepEqual(f.make().read().items.map(item => item.path), [f.a, winner, loser]);
    });
  }

  await check('unavailable and corrupt manifests reject listing and every mutation', async () => {
    for (const [name, data] of [['syntax', () => '{'], ['shape', f => JSON.stringify({ active: f.a, items: [null] })], ['io', () => null]]) {
      const f = fixture(name), service = f.make();
      const bytes = data(f);
      if (bytes !== null) fs.writeFileSync(f.file, bytes);
      const open = fs.openSync;
      try {
        if (name === 'io') fs.openSync = (file, ...args) => {
          if (file === f.file) throw fault('EIO');
          return open(file, ...args);
        };
        for (const [method, suffix] of [['GET', ''], ['POST', ''], ['POST', '/activate'], ['DELETE', '?path=' + encodeURIComponent(f.a)]]) {
          const response = await request(service, method, suffix, { path: f.b });
          assert.equal(response.status, 500, method + suffix);
          assert.equal(response.body.code, name === 'io' ? 'projects_read_failed' : 'projects_corrupt');
          assert.equal(response.body.items, undefined);
          const fd = open(f.file, 'r');
          try { assert.deepEqual(fs.readFileSync(fd), bytes === null ? f.old : Buffer.from(bytes)); }
          finally { fs.closeSync(fd); }
          assert.equal(service.restarts(), 0);
        }
        assert.equal(resolveInitialCwd(f.file, {}), null);
      } finally { fs.openSync = open; }
    }
  });

  await check('missing and valid empty project lists both support first add', async () => {
    for (const exists of [false, true]) {
      const f = fixture('empty', false), service = f.make(null);
      if (exists) fs.writeFileSync(f.file, '{"items":[]}');
      assert.deepEqual((await request(service, 'GET')).body.items, []);
      assert.equal((await request(service, 'POST', '', { path: f.b })).status, 200);
      assert.deepEqual(f.make(null).read().items.map(item => item.path), [f.b]);
    }
  });

  await check('overlapping add, delete and activation retain every committed update', async () => {
    const f = fixture('overlap');
    let release, entered;
    const pending = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { entered = resolve; });
    const service = f.make(f.a, { withActivation: async (cwd, action) => {
      if (cwd === f.c) { entered(); await pending; }
      return action();
    } });
    const activation = request(service, 'POST', '/activate', { path: f.c });
    await waiting;
    const addAndDelete = await Promise.all([
      request(service, 'POST', '', { path: f.b }),
      request(service, 'DELETE', '?path=' + encodeURIComponent(f.a)),
    ]);
    release();
    assert.equal((await activation).status, 200);
    assert.deepEqual(addAndDelete.map(response => response.status), [200, 200]);
    assert.deepEqual(service.read().items.map(item => item.path), [f.b, f.c]);
    assert.deepEqual(f.make().read().items.map(item => item.path), [f.b, f.c]);
    assert.equal(resolveInitialCwd(f.file, {}), f.c);
  });
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
