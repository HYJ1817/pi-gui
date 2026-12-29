const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const entry = pathToFileURL(path.resolve(__dirname, '../server/provider-config-store.js')).href;
function nativeStorageBase() {
  return process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'
    ? os.homedir() : os.tmpdir();
}
// These cases exercise the success path on an ordinary Windows ancestry.
// Inspect the raw ACL allowlist independently of the production qualifier so
// a regression there cannot skip its own coverage. A sandboxed shared TEMP can
// legitimately grant other identities delete/write rights; production must
// reject that host instead of the fixture weakening shared ancestor ACLs.
function unsafeNativeStorageAncestry() {
  if (process.platform !== 'win32') return false;
  try {
    const ancestors = [];
    for (let current = path.resolve(nativeStorageBase());;) {
      ancestors.push(current);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const modulePath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
    const script = [
      "$ErrorActionPreference='Stop'",
      "$rules=@()",
      "foreach($p in ($env:PI_GUI_ACL_ANCESTORS|ConvertFrom-Json)){",
      "  $info=[IO.DirectoryInfo]::new([string]$p)",
      "  if(-not $info.Exists){throw 'missing-ancestor'}",
      "  $acl=$info.GetAccessControl()",
      "  foreach($r in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){",
      "    $rules+=,[ordered]@{sid=$r.IdentityReference.Value;type=[string]$r.AccessControlType;rights=([long]$r.FileSystemRights -band 0xffffffff);propagation=[int]$r.PropagationFlags}",
      "  }",
      "}",
      "$rules|ConvertTo-Json -Compress -Depth 4",
    ].join('\n');
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true,
      env: { ...process.env, PSModulePath: modulePath, PI_GUI_ACL_ANCESTORS: JSON.stringify(ancestors) },
    });
    const sidResult = spawnSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0 || sidResult.status !== 0) return false;
    const currentSid = sidResult.stdout.match(/S-1-[\d-]+/u)?.[0];
    const rules = JSON.parse(result.stdout.trim() || '[]');
    if (!currentSid || !Array.isArray(rules)) return false;
    const trusted = new Set([currentSid, 'S-1-5-18', 'S-1-5-32-544',
      'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464']);
    const dangerous = (0x40 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000) >>> 0;
    return rules.some(rule => rule.type === 'Allow' && !trusted.has(rule.sid) &&
      !(Number(rule.propagation) & 2) && (Number(rule.rights) & dangerous) !== 0)
      ? 'shared Windows TEMP ancestry has untrusted write or delete grants' : false;
  } catch {
    // An inconclusive preflight must not convert a product failure into a skip.
    return false;
  }
}
const nativeStorageSkip = unsafeNativeStorageAncestry();
async function fixture(t, { fault, io, nativeStorage = false, isolateSharedAncestorTimes = false, ...storeOptions } = {}) {
  // A hosted runner's general TEMP may inherit unrelated deletion rights.
  // The real ACL cases need a disposable directory inside the runner's
  // profile itself, not a looser policy or changes to shared ancestors.
  const base = nativeStorage && process.platform === 'win32' ? nativeStorageBase() : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, 'pi-provider-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { modelsJson: path.join(root, 'agent', 'models.json'), metadataPath: path.join(root, 'gui', 'provider-management.json') };
  fs.mkdirSync(path.dirname(options.modelsJson), { mode: 0o700 });
  // Match the existing desktop fixture: credentials live in a single-user
  // directory. System TEMP can legitimately grant inherited create/write rights;
  // remove those only on this newly-created fixture, never on its ancestors.
  // The production qualifier remains strict, including every ancestor check.
  if (process.platform === 'win32') {
    const sidResult = spawnSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    assert.equal(sidResult.status, 0, 'fixture identity must resolve');
    const sid = sidResult.stdout.match(/S-1-[\d-]+/u)?.[0];
    assert.ok(sid, 'fixture identity must contain the current SID');
    const acl = spawnSync('icacls.exe', [path.dirname(options.modelsJson), '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], { encoding: 'utf8', windowsHide: true });
    assert.equal(acl.status, 0, 'fixture-only private directory DACL must be installed');
  }
  fs.mkdirSync(path.dirname(options.metadataPath));
  if (isolateSharedAncestorTimes) {
    assert.ok(!nativeStorage && typeof storeOptions.runStorageScript === 'function');
    io = stableAmbientDirectoryTimes(io ?? fs, root);
  }
  const { createProviderConfigStore } = await import(entry);
  return { ...options, options, store: createProviderConfigStore({ ...options, fault, io, ...storeOptions }), open: () => createProviderConfigStore(options) };
}
// The ACL probe is mocked in these tests. Keep the real identity, mode, errors,
// and all fixture stats; only stabilize timestamps above the private fixture root.
function stableAmbientDirectoryTimes(io, root) {
  const shared = new Set();
  for (let p = path.dirname(root); ; p = path.dirname(p)) {
    shared.add(p);
    if (p === path.dirname(p)) break;
  }
  const times = new Map();
  return { ...io, lstatSync(file, options) {
    const stat = io.lstatSync(file, options);
    if (!options?.bigint || !shared.has(file) || !stat.isDirectory() || stat.isSymbolicLink()) return stat;
    const identity = String(stat.dev) + ':' + stat.ino + ':' + stat.birthtimeNs;
    if (times.get(file)?.identity !== identity) {
      times.set(file, { identity, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });
    }
    const { mtimeNs, ctimeNs } = times.get(file);
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { mtimeNs, ctimeNs });
  } };
}

function readQualificationFixture(t, options) {
  return fixture(t, { ...options, isolateSharedAncestorTimes: true });
}

async function write(store, fields = {}) {
  return (await store.transact({ ...fields, apply({ config, metadata }) {
    config.providers.fixture = { baseUrl: 'https://fixture.invalid/v1', models: [{ id: 'fixture' }] };
    metadata.services.fixture = { displayName: 'Fixture' };
    return { ok: true, serviceId: 'fixture', saved: true, credentialSaved: null, credentialState: 'none', operationId: null, sync: { state: 'pending', reason: 'runtime_sync_pending' } };
  } }));
}

test('empty apiKey remains visible to diagnostics without rewriting the native configuration', async t => {
  const f = await fixture(t);
  const raw = JSON.stringify({ providers: { bad: { apiKey: '', models: [{ id: 'fixture' }] } } });
  fs.writeFileSync(f.modelsJson, raw);
  assert.equal(f.store.read().config.providers.bad.apiKey, '');
  assert.equal(fs.readFileSync(f.modelsJson, 'utf8'), raw);
});

test('OAuth shares the config lock and missing stop evidence persists across stores', async t => {
  const f = await fixture(t);
  const done = (await f.store.acquireOAuthWrite('fixture'));
  await assert.rejects(async () => (await f.open().acquireOAuthWrite('fixture')), { code: 'config_busy' });
  await assert.rejects(f.open().withCredentialOperation(() => assert.fail('lease was bypassed')), { code: 'config_busy' });
  await done(false);
  const reopened = f.open();
  await assert.rejects(async () => (await reopened.acquireOAuthWrite('fixture')), { code: 'config_busy' });
  await assert.rejects(async () => (await write(reopened)), { code: 'config_busy' });
  const other = (await reopened.acquireOAuthWrite('unrelated'));
  await other(true);
  await (await reopened.acquireOAuthWrite('unrelated'))(true);
  await assert.rejects(reopened.withCredentialOperation(async tx => (await tx.prepare({ requestId: 'native', fingerprint: 'a'.repeat(64),
    providerId: 'fixture', action: 'apply-staged' }))), { code: 'config_busy' });
});

test('a confirmed standalone OAuth operation leaves no empty authority marker', async t => {
  const f = await fixture(t);
  await (await f.store.acquireOAuthWrite('fixture'))(true);
  assert.equal(fs.existsSync(f.modelsJson + '.pi-gui-operations.json'), false);
  const { createProviderConfigStore } = await import(entry);
  const second = createProviderConfigStore({ ...f.options, metadataPath: path.join(path.dirname(f.metadataPath), 'other.json') });
  await (await second.acquireOAuthWrite('fixture'))(true);
});

test('a completed OAuth mutation records a durable sync generation without changing the configuration revision', async t => {
  const f = await fixture(t);
  const before = f.store.read().revision;
  await (await f.store.acquireOAuthWrite('fixture'))(true, true);
  assert.equal(f.store.read().revision, before);
  const intent = (await f.open().readAuthSyncIntent());
  assert.match(intent.generation, /^[a-f0-9-]{36}$/);
  assert.equal(intent.unconfirmed, false);
  await (await f.open().acquireOAuthWrite('fixture'))(true, false);
  assert.deepEqual((await f.open().readAuthSyncIntent()), intent);
  await (await f.open().acquireOAuthWrite('fixture'))(false, true);
  assert.deepEqual((await f.open().readAuthSyncIntent()), { ...intent, unconfirmed: true });
});

test('sync evidence keeps removed custom models across reopening and never reads credential contents', async t => {
  const io = Object.create(fs);
  const f = await fixture(t, { io });
  const auth = path.join(path.dirname(f.modelsJson), 'auth.json');
  io.openSync = (file, ...args) => {
    assert.notEqual(file, auth);
    return fs.openSync(file, ...args);
  };
  fs.writeFileSync(auth, 'secret-fixture', { mode: 0o600 });
  (await f.store.transact({ apply({ config, metadata }) {
    config.providers.fixture = { models: [{ id: 'retired', name: 'Old' }] };
    metadata.services.fixture = { kind: 'custom' };
    metadata.syncRequired = true;
  } }));
  const launch = (await f.store.readSyncEvidence());
  assert.deepEqual(launch.expected, [{ provider: 'fixture', id: 'retired', fields: { name: 'Old' } }]);
  assert.ok(!JSON.stringify(launch).includes('secret-fixture'));
  const first = f.store.read().metadata.syncGeneration;
  (await f.store.transact({ apply({ config, metadata }) { delete config.providers.fixture; delete metadata.services.fixture; } }));
  const reopened = f.open();
  assert.notEqual(reopened.read().metadata.syncGeneration, first);
  assert.deepEqual((await reopened.readSyncEvidence()).removed, [['fixture', 'retired']]);
  assert.notEqual((await reopened.readSyncEvidence()).native, launch.native);
});

test('the auth storage qualifier rejects wrong authorities and hard-linked files without reading credentials', async t => {
  const io = Object.create(fs);
  const f = await fixture(t, { io });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  io.openSync = (file, ...args) => {
    assert.notEqual(file, authPath, 'storage qualification must not open auth data');
    return fs.openSync(file, ...args);
  };
  assert.equal((await f.store.authorizeCredentialStorage({ authPath: path.join(path.dirname(authPath), 'elsewhere.json') })), false);
  fs.writeFileSync(authPath, 'fixture-only', { mode: 0o600 });
  fs.linkSync(authPath, authPath + '.linked');
  assert.equal((await f.store.authorizeCredentialStorage({ authPath })), false);
  assert.equal(fs.readFileSync(authPath, 'utf8'), 'fixture-only');
});

test('read qualification coalesces unchanged ACL work, expires, and never substitutes for fresh write checks', { skip: process.platform !== 'win32' }, async t => {
  let calls = 0, clock = 100;
  const gate = Promise.withResolvers();
  const f = await readQualificationFixture(t, { now: () => clock, runStorageScript: async () => {
    calls++;
    if (calls === 1) await gate.promise;
    return { ok: true };
  } });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  fs.writeFileSync(authPath, '{}\n');
  const first = f.store.qualifyCredentialStorage({ authPath });
  const second = f.store.qualifyCredentialStorage({ authPath });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1, 'concurrent reads share the native ACL subprocess');
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls, 1);
  assert.equal(await f.store.authorizeCredentialStorage({ authPath }), true);
  assert.equal(calls, 2, 'actual persistence authorization bypasses the read cache');
  assert.equal(await f.store.prepareCredentialStorage({ authPath }), true);
  assert.equal(calls, 3, 'already qualified preparation uses one fresh combined ACL check');
  await f.store.qualifyCredentialStorage({ authPath });
  const beforeExpiry = calls;
  clock += 5001;
  await f.store.qualifyCredentialStorage({ authPath });
  assert.equal(calls, beforeExpiry + 1);
  fs.writeFileSync(f.modelsJson, '{"providers":{}}');
  await f.store.qualifyCredentialStorage({ authPath });
  assert.equal(calls, beforeExpiry + 2, 'configuration changes invalidate the cached verdict');
  fs.chmodSync(authPath, 0o400);
  await f.store.qualifyCredentialStorage({ authPath });
  assert.equal(calls, beforeExpiry + 3, 'permission changes invalidate the cached verdict');
  fs.chmodSync(authPath, 0o600);
});

test('read qualification rejects changed in-flight witnesses and retries negative results', { skip: process.platform !== 'win32' }, async t => {
  let calls = 0, allowed = true;
  const gate = Promise.withResolvers();
  const f = await readQualificationFixture(t, { runStorageScript: async () => {
    calls++;
    if (calls === 1) await gate.promise;
    return { ok: allowed };
  } });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  fs.writeFileSync(authPath, '{}\n');
  const pending = f.store.qualifyCredentialStorage({ authPath });
  fs.writeFileSync(authPath, '{"fixture":true}\n');
  gate.resolve();
  assert.equal(await pending, false, 'a late check cannot qualify a replacement state');
  allowed = false;
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), false);
  allowed = true;
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls, 3, 'negative results do not suppress the next explicit probe');
});

test('read qualification accepts a safely preparable missing auth file without granting write authority', { skip: process.platform !== 'win32' }, async t => {
  let allowed = true;
  const calls = [];
  const f = await readQualificationFixture(t, { runStorageScript: async (_script, input) => {
    calls.push(input);
    return { ok: allowed };
  } });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  const before = fs.readdirSync(path.dirname(authPath));
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].verifyOnly, true);
  assert.ok(calls[0].targets.some(target => target.ancestor));
  assert.ok(calls[0].targets.some(target => target.credentialDirectory));
  assert.ok(calls[0].targets.every(target => target.path !== authPath && !target.prepare && !target.create));
  assert.deepEqual(fs.readdirSync(path.dirname(authPath)), before, 'a read must not create auth or staging files');
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls.length, 1, 'unchanged absence may share only read qualification');
  assert.equal(await f.store.authorizeCredentialStorage({ authPath }), false, 'a missing file is never write-authorized');
  allowed = false;
  assert.equal(await f.store.prepareCredentialStorage({ authPath }), false, 'preparation must use a fresh directory check');
  assert.equal(calls.length, 2, 'a cached preparable result cannot skip the actual preparation check');
  assert.equal(fs.existsSync(authPath), false);
  fs.writeFileSync(authPath, '{}\n');
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), false, 'file creation invalidates the absence witness');
  assert.equal(calls.length, 3);
  assert.ok(calls[2].targets.some(target => target.path === authPath && target.requireProtected));
});

test('read qualification rejects an auth file created during its missing-file ACL probe', { skip: process.platform !== 'win32' }, async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  let calls = 0;
  const f = await readQualificationFixture(t, { runStorageScript: async () => {
    if (++calls === 1) { entered.resolve(); await gate.promise; }
    return { ok: true };
  } });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  const pending = f.store.qualifyCredentialStorage({ authPath });
  // The regression must reach directory qualification, rather than treating
  // absence as an immediate permissions error.
  await Promise.race([entered.promise, pending.then(() => assert.fail('missing auth skipped the read-only ACL probe'))]);
  fs.writeFileSync(authPath, '{}\n');
  gate.resolve();
  assert.equal(await pending, false);
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls, 2, 'a stale missing-file result must not be cached');
});

test('read qualification fixture separates shared ancestor clock noise from real fixture changes', { skip: process.platform !== 'win32' }, async t => {
  let tick = 0n, calls = 0;
  const sharedTemp = path.normalize(os.tmpdir());
  // Replay runner noise without modifying shared TEMP.
  const io = { ...fs, lstatSync(file, options) {
    const stat = fs.lstatSync(file, options);
    if (options?.bigint && file === sharedTemp) {
      stat.mtimeNs += tick;
      stat.ctimeNs += tick;
    }
    return stat;
  } };
  let ownAncestor, changeOwned = false;
  const f = await readQualificationFixture(t, { io, runStorageScript: async () => {
    calls++;
    tick++;
    if (changeOwned) fs.utimesSync(ownAncestor, new Date('2020-01-01'), new Date('2020-01-01'));
    return { ok: true };
  } });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  ownAncestor = path.dirname(path.dirname(authPath));
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true, 'shared timestamp changes cannot race this mocked check');
  tick++;
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls, 1, 'the original cache assertion still applies');
  fs.writeFileSync(authPath, '{}\n');
  changeOwned = true;
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), false, 'a real fixture ancestor change still fails closed');
  changeOwned = false;
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true);
  assert.equal(calls, 3);
});

test('credential dispatch and finish each verify the current journal once and freshly protect their replacement', { skip: process.platform !== 'win32' }, async t => {
  const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
  const calls = [];
  const f = await fixture(t, { runStorageScript: async (script, input, options) => {
    calls.push(input);
    return runWindowsStorageScript(script, input, options);
  } });
  const requestId = 'verify-once', fingerprint = 'a'.repeat(64);
  await f.store.withCredentialOperation(async tx => {
    await tx.prepare({ requestId, fingerprint, providerId: 'fixture', action: 'apply-staged' });
    await write({ transact: options => tx.transact(options) }, { requestId, fingerprint });
    for (const phase of ['dispatch', 'finish']) {
      calls.length = 0;
      await (phase === 'dispatch' ? tx.dispatch(requestId) : tx.finish(requestId, 'saved'));
      assert.equal(calls.length, 2, phase + ' has one fresh journal read and one fresh replacement ACL check');
      assert.equal(calls[0].verifyOnly, true);
      assert.deepEqual(calls[0].targets, [{ path: f.modelsJson + '.pi-gui-operations.json', directory: false, requireProtected: true }]);
      assert.equal(calls[1].verifyOnly, false);
      assert.equal(calls[1].targets.length, 1);
      assert.equal(calls[1].targets[0].prepare, true);
      assert.ok(calls[1].targets[0].path.endsWith('.pending'));
    }
  });
  const ledger = JSON.parse(fs.readFileSync(f.modelsJson + '.pi-gui-operations.json', 'utf8'));
  assert.equal(ledger.operations[0].outcome, 'saved');
});

test('credential journal updates retain receipt identity and journal schema checks', async t => {
  const f = await fixture(t);
  const requestId = 'receipt-binding', fingerprint = 'c'.repeat(64);
  const journalPath = f.modelsJson + '.pi-gui-operations.json';
  await f.store.withCredentialOperation(async tx => {
    await tx.prepare({ requestId, fingerprint, providerId: 'fixture', action: 'apply-staged' });
    await write({ transact: options => tx.transact(options) }, { requestId, fingerprint });
    for (const phase of ['dispatch', 'finish']) {
      const transition = () => phase === 'dispatch' ? tx.dispatch(requestId) : tx.finish(requestId, 'saved');
      const metadataBytes = fs.readFileSync(f.metadataPath);
      for (const mismatch of ['fingerprint', 'provider']) {
        const metadata = JSON.parse(metadataBytes);
        if (mismatch === 'fingerprint') metadata.receipts[requestId].fingerprint = 'd'.repeat(64);
        else metadata.receipts[requestId].result.serviceId = 'other';
        fs.writeFileSync(f.metadataPath, JSON.stringify(metadata));
        const prior = fs.readFileSync(journalPath);
        await assert.rejects(transition(), { code: mismatch === 'fingerprint' ? 'request_id_conflict' : 'config_recovery_required' });
        assert.deepEqual(fs.readFileSync(journalPath), prior);
        fs.writeFileSync(f.metadataPath, metadataBytes);
      }
      const journalBytes = fs.readFileSync(journalPath), invalid = JSON.parse(journalBytes);
      invalid.operations[0].phase = 'unknown';
      fs.writeFileSync(journalPath, JSON.stringify(invalid));
      await assert.rejects(transition(), { code: 'config_recovery_required' });
      assert.equal(JSON.parse(fs.readFileSync(journalPath)).operations[0].phase, 'unknown');
      fs.writeFileSync(journalPath, journalBytes);
      await transition();
    }
  });
});

for (const phase of ['dispatch', 'finish']) {
  for (const changed of ['models', 'metadata', 'journal']) {
    test('credential ' + phase + ' rejects ' + changed + ' edits during replacement ACL preparation', { skip: process.platform !== 'win32' }, async t => {
      const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
      let armed = false, external, alteredPath;
      const f = await fixture(t, { runStorageScript: async (script, input, options) => {
        const result = await runWindowsStorageScript(script, input, options);
        if (armed && !input.verifyOnly && input.targets.some(target => target.path.endsWith('.pending') && target.path.includes('.pi-gui-operations.json.'))) {
          armed = false;
          alteredPath = changed === 'models' ? f.modelsJson : changed === 'metadata' ? f.metadataPath : f.modelsJson + '.pi-gui-operations.json';
          const value = JSON.parse(fs.readFileSync(alteredPath, 'utf8'));
          if (changed === 'journal') value.operations[0].providerId = 'external';
          else if (changed === 'metadata') value.services.fixture.displayName = 'External';
          else value.external = true;
          external = JSON.stringify(value) + '\n';
          fs.writeFileSync(alteredPath, external);
        }
        return result;
      } });
      const requestId = 'await-edit', fingerprint = 'b'.repeat(64);
      await f.store.withCredentialOperation(async tx => {
        await tx.prepare({ requestId, fingerprint, providerId: 'fixture', action: 'apply-staged' });
        await write({ transact: options => tx.transact(options) }, { requestId, fingerprint });
        if (phase === 'finish') await tx.dispatch(requestId);
        const prior = fs.readFileSync(f.modelsJson + '.pi-gui-operations.json');
        armed = true;
        await assert.rejects(phase === 'dispatch' ? tx.dispatch(requestId) : tx.finish(requestId, 'saved'), { code: 'config_conflict' });
        assert.equal(fs.readFileSync(alteredPath, 'utf8'), external, 'external bytes are preserved');
        if (changed !== 'journal') assert.deepEqual(fs.readFileSync(f.modelsJson + '.pi-gui-operations.json'), prior, 'the old phase remains durable');
      });
    });
  }
}

for (const changed of ['models', 'metadata']) {
  test('prepared credential recovery rejects ' + changed + ' edits during replacement ACL preparation', { skip: process.platform !== 'win32' }, async t => {
    const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
    let armed = false, external, alteredPath;
    const f = await fixture(t, { runStorageScript: async (script, input, options) => {
      const result = await runWindowsStorageScript(script, input, options);
      if (armed && !input.verifyOnly && input.targets.some(target => target.path.endsWith('.pending') && target.path.includes('.pi-gui-operations.json.'))) {
        armed = false;
        alteredPath = changed === 'models' ? f.modelsJson : f.metadataPath;
        const value = JSON.parse(fs.readFileSync(alteredPath, 'utf8'));
        if (changed === 'models') value.external = true;
        else value.receipts['recover-await'].fingerprint = 'f'.repeat(64);
        external = JSON.stringify(value) + '\n';
        fs.writeFileSync(alteredPath, external);
      }
      return result;
    } });
    const requestId = 'recover-await', fingerprint = 'e'.repeat(64);
    await f.store.withCredentialOperation(async tx => {
      await tx.prepare({ requestId, fingerprint, providerId: 'fixture', action: 'apply-staged' });
      await write({ transact: options => tx.transact(options) }, { requestId, fingerprint });
    });
    const journalPath = f.modelsJson + '.pi-gui-operations.json';
    const prior = fs.readFileSync(journalPath);
    armed = true;
    await assert.rejects(f.store.withCredentialOperation(() => assert.fail('stale recovery reached its caller')), { code: 'config_conflict' });
    assert.equal(fs.readFileSync(alteredPath, 'utf8'), external);
    assert.deepEqual(fs.readFileSync(journalPath), prior, 'recovery retains the prepared journal until receipt identity is certain');
  });
}

for (const operation of ['transaction', 'credential lookup']) {
  test(operation + ' rejects configuration edits made during asynchronous journal ACL inspection', { skip: process.platform !== 'win32' }, async t => {
    const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    let armed = false, applied = false;
    const f = await fixture(t, { runStorageScript: async (script, input, options) => {
      if (armed && input.verifyOnly && input.targets.some(target => target.path === f.modelsJson + '.pi-gui-operations.json')) {
        armed = false; entered.resolve(); await gate.promise;
      }
      return runWindowsStorageScript(script, input, options);
    } });
    await write(f.store);
    await (await f.store.acquireOAuthWrite('fixture'))(true, true);
    const external = '{"providers":{},"external":true}\n';
    async function interleave(run) {
      armed = true;
      const pending = run();
      await entered.promise;
      fs.writeFileSync(f.modelsJson, external);
      gate.resolve();
      await assert.rejects(pending, { code: 'config_conflict' });
    }
    if (operation === 'transaction') {
      await interleave(() => f.store.transact({ apply() { applied = true; } }));
      assert.equal(applied, false, 'a stale snapshot must not reach the mutation callback');
    } else {
      await f.store.withCredentialOperation(tx => interleave(() => tx.lookup('not-yet-published', 'a'.repeat(64))));
    }
    assert.equal(fs.readFileSync(f.modelsJson, 'utf8'), external, 'the external configuration edit remains untouched');
  });
}

/* P6 上线阻断修复：Windows 上 Pi 只用 mode 0600 写 auth.json，不设 DACL。
 * prepareCredentialStorage 必须在首次原生保存前建立受保护的单用户 DACL，
 * 否则正常机器上的密钥输入会一直被资格检查拒绝。 */
function readDacl(target) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$acl=Get-Acl -LiteralPath $env:PI_GUI_ACL_TEST_TARGET",
    "$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$rules=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))",
    "[ordered]@{protected=$acl.AreAccessRulesProtected;owner=$acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value;sid=$sid;rules=@($rules|ForEach-Object{[ordered]@{identity=$_.IdentityReference.Value;type=$_.AccessControlType.ToString();rights=$_.FileSystemRights.ToString();inherited=$_.IsInherited}})}|ConvertTo-Json -Compress -Depth 5",
  ].join('\n');
  /* CI 在 pwsh 下启动测试进程，PATH 与 PSModulePath 都可能先命中 PowerShell 7。
   * powershell.exe 必须按绝对路径启动 Windows PowerShell，并把模块路径限定到它
   * 自己的 Modules：否则 PS7 的 Microsoft.PowerShell.Security 会抢先匹配而加载
   * 失败（Get-Acl 是 Windows PowerShell 专有命令），测试判据就变成了宿主 PATH
   * 的形状。这里只修测试取证方式，不改产品 ACL 实现。 */
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const shell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const modulePath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, PSModulePath: modulePath, PI_GUI_ACL_TEST_TARGET: target },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('Windows qualification survives sibling churn but rejects a changed ancestor ACL',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
  let changeAcl = false, injected = false;
  const f = await fixture(t, { nativeStorage: true, runStorageScript: async (...args) => {
    const result = await runWindowsStorageScript(...args);
    if (changeAcl && !injected) {
      injected = true;
      execFileSync('icacls.exe', [root, '/grant', '*S-1-1-0:(DC)'], { windowsHide: true });
    }
    return result;
  } });
  const root = path.dirname(path.dirname(f.modelsJson));
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  assert.equal(await f.store.prepareCredentialStorage({ authPath }), true);
  const sibling = path.join(root, 'other');
  let cycles = 0;
  const timer = setInterval(() => {
    fs.mkdirSync(sibling); fs.rmdirSync(sibling); cycles++;
  }, 10);
  try {
    for (const method of ['qualifyCredentialStorage', 'authorizeCredentialStorage', 'authorizeCredentialStorage']) {
      const before = cycles;
      assert.equal(await f.store[method]({ authPath }), true, method);
      assert.ok(cycles > before, 'simultaneous activity on the real filesystem');
    }
  } finally { clearInterval(timer); }
  changeAcl = true;
  assert.equal(await f.store.authorizeCredentialStorage({ authPath }), false);
  assert.ok(injected);
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), false);
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{}\n');
});

test('Windows must reject an ancestor ACL changed after the second read even with sibling churn',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const { runWindowsStorageScript } = await import('../server/provider-storage-acl.js');
  let probe = false, reads = 0, changed = false;
  const f = await fixture(t, { nativeStorage: true, runStorageScript: async (...args) => {
    const result = await runWindowsStorageScript(...args);
    if (probe && result.ok) {
      if (++reads === 2) {
        execFileSync('icacls.exe', [root, '/grant', '*S-1-1-0:(DC)'], { windowsHide: true });
        changed = true;
      }
      fs.mkdirSync(sibling);
      fs.rmdirSync(sibling);
    }
    return result;
  } });
  const root = path.dirname(path.dirname(f.modelsJson));
  const sibling = path.join(root, 'unrelated');
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  assert.equal(await f.store.prepareCredentialStorage({ authPath }), true);
  probe = true;
  const authorized = await f.store.authorizeCredentialStorage({ authPath });
  probe = false;
  assert.ok(changed);
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), false);
  assert.equal(authorized, false, 'stale second descriptor cannot authorize a write');
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{}\n');
});

test('prepareCredentialStorage creates a protected single-user native credential file',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const f = await fixture(t, { nativeStorage: true });
  const directory = path.dirname(f.modelsJson);
  const authPath = path.join(directory, 'auth.json');
  assert.equal(fs.existsSync(authPath), false);
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true,
    'the real Windows fixture ancestry must qualify before creating auth.json');
  assert.equal((await f.store.prepareCredentialStorage({ authPath })), true, 'normal machine must qualify for native key input');
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{}\n', 'Pi-compatible empty credential file, never a secret');
  assert.deepEqual(fs.readdirSync(directory).filter(name => name.startsWith('.pi-gui-credential-')), [],
    'the staging directory is removed after the atomic publication');
  const acl = readDacl(authPath);
  assert.equal(acl.protected, true, 'inherited permissive rules must be removed');
  assert.equal(acl.owner, acl.sid, 'the current user must own the credential file');
  assert.equal(acl.rules.length, 1, 'exactly one explicit rule is allowed');
  assert.equal(acl.rules[0].identity, acl.sid);
  assert.equal(acl.rules[0].type, 'Allow');
  assert.equal(acl.rules[0].rights, 'FullControl');
  assert.equal(acl.rules[0].inherited, false);
  // 第二次准备必须幂等，且不改内容；已合格时不应重写 ACL（ctime 抖动会让
  // 同一保存流程里的 worker inspect 误判文件变化）。
  const before = fs.statSync(authPath, { bigint: true });
  assert.equal((await f.store.prepareCredentialStorage({ authPath })), true);
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{}\n');
  assert.equal(fs.statSync(authPath, { bigint: true }).ctimeNs, before.ctimeNs, 'a qualified file is verified, not re-ACLed');
});

test('prepareCredentialStorage replaces an existing permissive file with a private copy on a new inode',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const f = await fixture(t, { nativeStorage: true });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  const original = '{"fixture":"not-a-real-secret"}\n';
  fs.writeFileSync(authPath, original);
  const { execFileSync } = require('node:child_process');
  execFileSync('icacls', [authPath, '/grant', '*S-1-1-0:R'], { stdio: 'ignore', windowsHide: true });
  const permissive = readDacl(authPath);
  assert.ok(permissive.rules.length > 1, 'fixture starts with a foreign allow rule');
  /* 原位改 ACL 不能撤销已经打开的旧句柄。准备阶段必须把内容复制到新
   * inode 再替换路径，后续写入才不会出现在旧句柄里。 */
  const oldIdentity = fs.statSync(authPath, { bigint: true }).ino;
  assert.equal((await f.store.prepareCredentialStorage({ authPath })), true);
  assert.equal(fs.readFileSync(authPath, 'utf8'), original, 'migration preserves credential data');
  assert.notEqual(fs.statSync(authPath, { bigint: true }).ino, oldIdentity,
    'the qualified file must be published on a new inode');
  const next = '{"fixture":"new-secret-after-hardening"}\n';
  fs.writeFileSync(authPath, next, { mode: 0o600 });
  assert.equal(fs.readFileSync(authPath, 'utf8'), next);
  const acl = readDacl(authPath);
  assert.equal(acl.protected, true);
  assert.equal(acl.rules.length, 1);
  assert.equal(acl.rules[0].identity, acl.sid);
  assert.ok(!acl.rules.some(rule => rule.identity === 'S-1-1-0'), 'the world-readable rule is removed');
});

// Node's Windows open may share deletion. A real sharing-denial fixture
// must explicitly omit FileShare.Delete and wait until the handle is held.
async function holdWithoutDeleteSharing(authPath) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$f=[IO.File]::Open($env:PI_GUI_ACL_TEST_TARGET,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)",
    "try { [Console]::WriteLine('held'); [Console]::Out.Flush(); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }",
  ].join(';');
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, PI_GUI_ACL_TEST_TARGET: authPath },
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.once('close', resolve));
  const timer = setTimeout(() => child.kill(), 30_000);
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.trim() === 'held') resolve();
      });
      child.once('error', reject);
      child.once('close', () => reject(new Error('Windows handle holder closed before handshake')));
    });
  } catch (error) {
    child.kill();
    await closed;
    clearTimeout(timer);
    throw error;
  }
  return async () => {
    child.stdin.end('\n');
    const code = await closed;
    clearTimeout(timer);
    assert.equal(code, 0, 'the test handle must remain held until explicitly released');
  };
}

test('prepareCredentialStorage fails closed when an existing file cannot be replaced atomically',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const f = await fixture(t, { nativeStorage: true });
  const authPath = path.join(path.dirname(f.modelsJson), 'auth.json');
  const original = '{"fixture":"not-a-real-secret"}\n';
  assert.equal(await f.store.qualifyCredentialStorage({ authPath }), true,
    'this case must reach the held-file guard, not fail on an unsafe temp ancestor');
  fs.writeFileSync(authPath, original);
  const { execFileSync } = require('node:child_process');
  execFileSync('icacls', [authPath, '/grant', '*S-1-1-0:R'], { stdio: 'ignore', windowsHide: true });
  // 不共享删除的旧句柄会阻止原子替换；此时必须 fail-closed，而不是退回
  // 原位改 ACL（旧句柄仍能读到之后写入的密钥）。
  const release = await holdWithoutDeleteSharing(authPath);
  try {
    assert.equal((await f.store.prepareCredentialStorage({ authPath })), false);
  } finally {
    await release();
  }
  assert.equal(fs.readFileSync(authPath, 'utf8'), original);
  assert.ok(readDacl(authPath).rules.some(rule => rule.identity === 'S-1-1-0'),
    'the unqualified DACL must not be presented as repaired');
  assert.equal(await f.store.prepareCredentialStorage({ authPath }), true,
    'after the independent handle closes the same fixture must permit private replacement');
});

test('prepareCredentialStorage never overwrites a credential file created concurrently',
  { skip: process.platform !== 'win32' || nativeStorageSkip }, async t => {
  const f = await fixture(t, { nativeStorage: true });
  const directory = path.dirname(f.modelsJson);
  const authPath = path.join(directory, 'auth.json');
  const sentinel = '{"fixture-provider":{"type":"api_key","key":"concurrent"}}\n';
  let armed = true;
  const io = Object.create(fs);
  io.writeFileSync = function writeFileSync(file, data, options) {
    const result = fs.writeFileSync(file, data, options);
    if (armed && String(file).includes('.pi-gui-credential-') && path.basename(String(file)) === 'auth.json') {
      armed = false;
      // Simulate Pi creating the real file while the GUI staged its empty one.
      fs.writeFileSync(authPath, sentinel, { mode: 0o600 });
    }
    return result;
  };
  const { createProviderConfigStore } = await import(entry);
  const store = createProviderConfigStore({ ...f.options, io });
  assert.equal((await store.prepareCredentialStorage({ authPath })), true);
  assert.equal(fs.readFileSync(authPath, 'utf8'), sentinel, 'a concurrent native credential write must survive');
  assert.deepEqual(fs.readdirSync(directory).filter(name => name.startsWith('.pi-gui-credential-')), []);
});

test('prepareCredentialStorage rejects foreign paths and hard-linked credential files', async t => {
  const f = await fixture(t);
  const directory = path.dirname(f.modelsJson);
  const authPath = path.join(directory, 'auth.json');
  assert.equal((await f.store.prepareCredentialStorage({ authPath: path.join(directory, 'elsewhere.json') })), false,
    'only the exact Pi credential path may be prepared');
  assert.equal(fs.existsSync(path.join(directory, 'elsewhere.json')), false);
  fs.writeFileSync(authPath, '{"fixture":"keep"}\n');
  fs.linkSync(authPath, authPath + '.linked');
  assert.equal((await f.store.prepareCredentialStorage({ authPath })), false, 'hard-linked files are never qualified');
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{"fixture":"keep"}\n');
});

test('credential dispatch holds the existing config lock and survives reopening', async t => {
  const f = await fixture(t);
  const request = { requestId: 'native-dispatch', fingerprint: 'a'.repeat(64) };
  let receipt;
  await f.store.withCredentialOperation(async tx => {
    (await tx.prepare({ ...request, providerId: 'fixture', action: 'apply-staged' }));
    await assert.rejects(async () => (await tx.dispatch(request.requestId)), { code: 'config_recovery_required' });
    receipt = (await write(tx, request));
    (await tx.dispatch(request.requestId));
    await Promise.resolve();
    await assert.rejects(async () => (await write(f.open())), { code: 'config_busy' });
  });
  await f.open().withCredentialOperation(async tx => {
    assert.equal((await tx.lookup(request.requestId, request.fingerprint)).operation.phase, 'dispatching');
    assert.deepEqual((await tx.lookup(request.requestId, request.fingerprint)).receipt, receipt);
    await assert.rejects(async () => (await tx.dispatch(request.requestId)), { code: 'config_recovery_required' });
    await assert.rejects(async () => (await tx.lookup(request.requestId, 'b'.repeat(64))), { code: 'request_id_conflict' });
  });
});

test('an unresolved native operation protects its exact P1 receipt from legacy eviction', async t => {
  const f = await fixture(t);
  const request = { requestId: 'protected-receipt', fingerprint: 'a'.repeat(64) };
  await f.store.withCredentialOperation(async tx => {
    (await tx.prepare({ ...request, providerId: 'fixture', action: 'clear-native' }));
    (await write(tx, request));
  });
  const metadata = JSON.parse(fs.readFileSync(f.metadataPath, 'utf8'));
  for (let i = 0; i < 127; i++) metadata.receipts[`historical-${i}`] = metadata.receipts[request.requestId];
  fs.writeFileSync(f.metadataPath, JSON.stringify(metadata));
  const reopened = f.open();
  (await write(reopened, { requestId: 'unrelated-request', fingerprint: 'b'.repeat(64) }));
  const receipts = reopened.read().metadata.receipts;
  assert.equal(Object.keys(receipts).length, 128);
  assert.equal(receipts[request.requestId].fingerprint, request.fingerprint);
  assert.equal(Object.hasOwn(receipts, 'historical-0'), false);
});

test('a prepared operation abandoned before P1 publication cannot pin its provider indefinitely', async t => {
  const f = await fixture(t);
  const first = { requestId: 'abandoned-request', fingerprint: 'a'.repeat(64), providerId: 'fixture', action: 'apply-staged' };
  const next = { ...first, requestId: 'new-request' };
  await f.store.withCredentialOperation(async tx => (await tx.prepare(first)));
  await f.open().withCredentialOperation(async tx => {
    (await tx.prepare(next));
    assert.equal((await tx.lookup(first.requestId, first.fingerprint)).operation, undefined);
    assert.equal((await tx.lookup(next.requestId, next.fingerprint)).operation.phase, 'prepared');
  });
});

test('missing files initialize lazily; external edits conflict and durable request replay stays idempotent', async t => {
  const f = await fixture(t);
  const before = f.store.read();
  assert.equal(before.exists, false);
  assert.equal(fs.existsSync(f.metadataPath), false);
  const request = { expectedRevision: before.revision, requestId: 'fixture-request', fingerprint: 'a'.repeat(64) };
  const receipt = (await write(f.store, request));
  const first = fs.readFileSync(f.modelsJson);
  const reopened = f.open();
  assert.deepEqual((await write(reopened, request)), receipt);
  assert.deepEqual(fs.readFileSync(f.modelsJson), first);
  await assert.rejects(async () => (await write(reopened, { ...request, fingerprint: 'b'.repeat(64) })), { code: 'request_id_conflict' });
  fs.writeFileSync(f.modelsJson, '{"providers":{},"external":true}');
  await assert.rejects(async () => (await write(reopened, { expectedRevision: receipt.revision })), { code: 'config_conflict' });
  assert.equal(reopened.read().config.external, true);
});

test('malformed and unreadable inputs are never overwritten', async t => {
  let denied = false;
  const io = Object.create(fs);
  io.openSync = (...args) => {
    if (denied && args[0] === f.modelsJson) throw Object.assign(new Error('private-path'), { code: 'EACCES' });
    return fs.openSync(...args);
  };
  const f = await fixture(t, { io });
  fs.writeFileSync(f.modelsJson, '{bad');
  await assert.rejects(async () => (await write(f.store)), { code: 'config_invalid' });
  assert.equal(fs.readFileSync(f.modelsJson, 'utf8'), '{bad');
  fs.writeFileSync(f.modelsJson, '{"providers":{}}');
  denied = true;
  await assert.rejects(async () => (await write(f.store)), { code: 'config_unreadable' });
  assert.equal(fs.readFileSync(f.modelsJson, 'utf8'), '{"providers":{}}');
});

test('first-file interruption recovers the same receipt after restart', async t => {
  const f = await fixture(t, { fault(stage) { if (stage === 'after-models') throw new Error('interrupted'); } });
  const request = { requestId: 'interrupted', fingerprint: 'f'.repeat(64) };
  await assert.rejects(async () => (await write(f.store, request)), { code: 'config_recovery_required' });
  assert.equal(fs.existsSync(f.metadataPath), false);
  const recovered = f.open();
  const receipt = (await write(recovered, request));
  assert.equal(receipt.saved, true);
  assert.equal(recovered.read().metadata.services.fixture.displayName, 'Fixture');
  assert.notEqual(recovered.read().revision, receipt.revision); // A restarted process issues its own opaque revisions.
});

test('a foreign-authority operations journal is quarantined instead of blocking every save', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(true, true);
  fs.writeFileSync(operationsPath, JSON.stringify({
    version: 1,
    authority: 'f466513d1c14a9a9f58783c093797f63c3f8cae9771db26e76646dc7faab909f',
    operations: [],
    authGeneration: '41e2a230-a57c-457e-a508-a390db161d34',
  }));
  const receipt = (await write(f.store));
  assert.equal(receipt.saved, true);
  assert.equal(f.store.read().metadata.services.fixture.displayName, 'Fixture');
  // 普通配置事务本就不执行账本里的操作，失效账本不得阻塞它；真正把账本改名
  // 隔离的是下一个凭据写路径（持配置锁），这里用一次 OAuth 写入驱动。
  assert.equal(fs.existsSync(operationsPath), true, 'plain config transactions must not rename files they never use');
  await (await f.store.acquireOAuthWrite('other'))(true);
  assert.equal(fs.existsSync(operationsPath), false);
  const quarantined = fs.readdirSync(path.dirname(operationsPath)).filter(name => name.startsWith('models.json.pi-gui-operations.json.pi-gui-invalid-'));
  assert.equal(quarantined.length, 1);
  const preserved = JSON.parse(fs.readFileSync(path.join(path.dirname(operationsPath), quarantined[0])));
  assert.equal(preserved.authGeneration, '41e2a230-a57c-457e-a508-a390db161d34');
});

test('a foreign authority with unresolved writes cannot release a shared native auth slot', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(false, true);
  const value = JSON.parse(fs.readFileSync(operationsPath, 'utf8'));
  value.authority = 'f'.repeat(64);
  fs.writeFileSync(operationsPath, JSON.stringify(value));
  const before = fs.readFileSync(operationsPath);
  await assert.rejects(async () => (await f.store.readAuthSyncIntent()), { code: 'config_recovery_required' });
  await assert.rejects(async () => (await f.store.acquireOAuthWrite('fixture')), { code: 'config_recovery_required' });
  assert.deepEqual(fs.readFileSync(operationsPath), before);
});

test('a malformed operations journal preserves recovery uncertainty and original bytes', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(true, true);
  fs.writeFileSync(operationsPath, '{"version":1,"authority":"not-a-hash","operations":"bad"}');
  await assert.rejects(async () => (await write(f.store)), { code: 'config_recovery_required' });
  const before = fs.readFileSync(operationsPath);
  await assert.rejects(async () => (await f.store.readAuthSyncIntent()), { code: 'config_recovery_required' });
  await assert.rejects(async () => (await f.store.acquireOAuthWrite('other')), { code: 'config_recovery_required' });
  assert.deepEqual(fs.readFileSync(operationsPath), before);
  const quarantined = fs.readdirSync(path.dirname(operationsPath)).filter(name => name.startsWith('models.json.pi-gui-operations.json.pi-gui-invalid-'));
  assert.equal(quarantined.length, 0);
});

test('a valid same-authority operations journal is never quarantined', async t => {
  const f = await fixture(t);
  await (await f.store.acquireOAuthWrite('fixture'))(true, true);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  const before = fs.readFileSync(operationsPath);
  const reopened = f.open();
  assert.match((await reopened.readAuthSyncIntent()).generation, /^[a-f0-9-]{36}$/u);
  (await write(reopened));
  assert.deepEqual(fs.readFileSync(operationsPath), before);
  assert.equal(fs.readdirSync(path.dirname(operationsPath)).filter(name => name.includes('pi-gui-invalid-')).length, 0);
});

test('a byte-corrupt operations journal cannot release unknown credential writes', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(true, true);
  // 非 UTF-8 / 非 JSON 字节：备份还原或拷贝截断的典型产物，与 11/29 用户账本同类来源。
  const corrupt = Buffer.from([0xff, 0xfe, 0x00, 0x7b, 0x22, 0x76, 0x65, 0x72, 0x73]);
  fs.writeFileSync(operationsPath, corrupt);
  await assert.rejects(async () => (await write(f.store)), { code: 'config_invalid' });
  await assert.rejects(async () => (await f.store.readAuthSyncIntent()), { code: 'config_invalid' });
  await assert.rejects(async () => (await f.store.acquireOAuthWrite('other')), { code: 'config_invalid' });
  const quarantined = fs.readdirSync(path.dirname(operationsPath)).filter(name => name.startsWith('models.json.pi-gui-operations.json.pi-gui-invalid-'));
  assert.equal(quarantined.length, 0);
  assert.deepEqual(fs.readFileSync(operationsPath), corrupt, 'original bytes preserved for audit');
  await assert.rejects(async () => (await write(f.store)), { code: 'config_invalid' });
});

test('an oversized operations journal cannot erase an unresolved same-authority operation', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(false, true);
  const value = JSON.parse(fs.readFileSync(operationsPath, 'utf8'));
  const fat = Buffer.from(JSON.stringify({ ...value, damagedTail: 'z'.repeat(129 * 1024) }));
  fs.writeFileSync(operationsPath, fat);
  await assert.rejects(async () => (await write(f.store)), { code: 'config_invalid' });
  await assert.rejects(async () => (await f.store.readAuthSyncIntent()), { code: 'config_invalid' });
  await assert.rejects(async () => (await f.store.acquireOAuthWrite('fixture')), { code: 'config_invalid' });
  await assert.rejects(f.store.withCredentialOperation(async tx => (await tx.prepare({ requestId: 'blocked-native',
    fingerprint: 'a'.repeat(64), providerId: 'fixture', action: 'apply-staged' }))), { code: 'config_invalid' });
  const quarantined = fs.readdirSync(path.dirname(operationsPath)).filter(name => name.startsWith('models.json.pi-gui-operations.json.pi-gui-invalid-'));
  assert.equal(quarantined.length, 0);
  assert.deepEqual(fs.readFileSync(operationsPath), fat, 'bytes preserved for audit');
});

test('lock-free reads reject same-authority invalid journals without mutating files', async t => {
  const f = await fixture(t);
  const operationsPath = f.modelsJson + '.pi-gui-operations.json';
  await (await f.store.acquireOAuthWrite('fixture'))(false, true);
  const value = JSON.parse(fs.readFileSync(operationsPath, 'utf8'));
  fs.writeFileSync(operationsPath, JSON.stringify({ ...value, damagedTail: true }));
  const before = fs.readFileSync(operationsPath);
  await assert.rejects(async () => (await f.store.readAuthSyncIntent()), { code: 'config_recovery_required' });
  const reopened = f.open();
  await assert.rejects(async () => (await reopened.readSyncEvidence()), { code: 'config_recovery_required' });
  await assert.rejects(async () => (await reopened.acquireOAuthWrite('fixture')), { code: 'config_recovery_required' });
  assert.equal(fs.existsSync(operationsPath), true, 'a read path must not rename user files');
  assert.deepEqual(fs.readFileSync(operationsPath), before, 'journal bytes untouched by reads');
  assert.equal(fs.readdirSync(path.dirname(operationsPath)).filter(name => name.includes('pi-gui-invalid-')).length, 0);
});

test('recovery leaves an external edit intact and reports the conflict', async t => {
  const f = await fixture(t, { fault(stage) { if (stage === 'after-models') throw new Error('interrupted'); } });
  await assert.rejects(async () => (await write(f.store)), { code: 'config_recovery_required' });
  const external = '{"providers":{},"external":true}';
  fs.writeFileSync(f.modelsJson, external);
  await assert.rejects(async () => f.open().read(), { code: 'config_recovery_required' });
  assert.equal(fs.readFileSync(f.modelsJson, 'utf8'), external);
  assert.equal(fs.existsSync(f.metadataPath), false);
});

test('another GUI process cannot write while a transaction holds the lock', async t => {
  const f = await fixture(t);
  const script = `const {createProviderConfigStore}=await import(process.argv[1]);
    const store=createProviderConfigStore({...JSON.parse(process.argv[2]),fault(stage){
      if(stage===process.argv[3]){process.stdout.write('locked\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000);}
    }});
    await store.transact({apply({config}){config.external='child';return {saved:true};}});`;
  for (const checkpoint of ['before-publish', 'after-recovery-claim']) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, entry, JSON.stringify(f.options), checkpoint], { stdio: ['ignore','pipe','pipe'] });
    const exit = new Promise(resolve => child.once('exit', resolve));
    try {
      await new Promise((resolve, reject) => {
        child.stdout.once('data', resolve);
        child.once('exit', () => reject(new Error('fixture exited before lock')));
      });
      await assert.rejects(async () => (await write(f.store)), { code: 'config_busy' });
    } finally {
      child.kill();
      await exit;
    }
  }
  assert.equal((await write(f.open())).saved, true);
});

test('unprotected recovery files cannot publish a forged journal', async t => {
  const f = await fixture(t);
  const transaction = f.modelsJson + '.pi-gui-transaction';
  fs.mkdirSync(transaction, { mode: 0o755 });
  if (process.platform !== 'win32') fs.chmodSync(transaction, 0o755);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const files = { models: f.modelsJson, metadata: f.metadataPath };
  const values = {
    models: { providers: { fixture: { apiKey: '!fixture-must-never-install' } } },
    metadata: { schemaVersion: 1, services: {}, receipts: {} },
  };
  const manifest = { version: 1, installId: randomUUID(), files: {}, entries: {} };
  for (const [key, file] of Object.entries(files)) {
    const data = JSON.stringify(values[key]);
    const s = fs.statSync(path.dirname(file), { bigint: true });
    manifest.files[key] = digest(file);
    manifest.entries[key] = { directory: `${s.dev}:${s.ino}:${s.birthtimeNs}`, before: null, stamp: null, after: digest(data) };
    fs.writeFileSync(path.join(transaction, key + '.after'), data);
  }
  fs.writeFileSync(path.join(transaction, 'journal.json'), JSON.stringify(manifest));
  await assert.rejects(async () => (await f.open().recoverPending()), { code: 'config_unsafe' });
  assert.equal(fs.existsSync(f.modelsJson), false);
  assert.equal(fs.existsSync(f.metadataPath), false);
});

test('hardlinked models file is rejected', async t => {
  const f = await fixture(t);
  fs.writeFileSync(f.modelsJson, '{"providers":{}}');
  fs.linkSync(f.modelsJson, path.join(path.dirname(f.modelsJson), 'other.json'));
  await assert.rejects(async () => (await write(f.store)), { code: 'config_unsafe' });
});
