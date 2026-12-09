'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { createProviderCredentialDesktop } = require('../electron/provider-credentials.cjs');

async function fixture(t, response = 1) {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const calls = [], prompts = [], handlers = new Map();
  const main = { isDestroyed: () => false, webContents: { mainFrame: { url: 'https://fixture.invalid/' },
    getURL: () => 'https://fixture.invalid/', send() {} } };
  const child = new EventEmitter();
  child.connected = true;
  let safe = false;
  const bridge = createProviderCredentialBridge({ enabled: true, sdk: { qualified: async () => true, disposeDraft() {} },
    nativePersistence: () => safe,
    planStorageRepair: () => ({ ok: true, planId: 'repair-plan', expiresAt: Date.now() + 60_000,
      targets: [{ path: 'C:\\Users\\fixture', principals: ['S-1-5-21-1-2-3-1004'], rights: ['DeleteSubdirectoriesAndFiles'] }],
      authPath: 'C:\\Users\\fixture\\.pi\\agent\\auth.json' }),
    repairStorage: planId => { calls.push(planId); safe = true; return { ok: true }; } });
  child.send = ({ id, ...frame }, done) => {
    Promise.resolve(bridge.handle(frame)).then(result => child.emit('message', { type: 'provider-credential', id, ...result }));
    done(null);
  };
  const desktop = createProviderCredentialDesktop({
    BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler() {} },
    getMainWindow: () => main, getBackend: () => child, isDesktopQualified: () => true,
    dialog: { async showMessageBox(parent, options) {
      prompts.push({ parent, options });
      return typeof response === 'function' ? response() : { response };
    } },
  });
  t.after(() => { desktop.dispose(); bridge.dispose(); });
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  return { calls, prompts, bridge, event, main, child, desktop,
    invoke: (eventOverride = event, payload) => handlers.get('pi-gui:provider-credential-repair-storage')?.(eventOverride, payload),
    status: () => handlers.get('pi-gui:provider-credential-status')(event) };
}

test('storage repair uses a private plan and native confirmation, then re-probes without exposing paths', async t => {
  const f = await fixture(t);
  assert.equal((await f.status()).storageRepairAvailable, true);
  const result = await f.invoke();
  assert.equal(result?.ok, true);
  assert.deepEqual(f.calls, ['repair-plan']);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0].options.detail, /C:\\Users\\fixture/u);
  assert.match(f.prompts[0].options.detail, /auth\.json/u);
  assert.match(f.prompts[0].options.detail, /不递归/u);
  assert.equal(f.prompts[0].options.defaultId, 0, 'cancel is the safe default');
  assert.equal(f.prompts[0].options.cancelId, 0);
  assert.equal(JSON.stringify(result).includes('Users'), false, 'ordinary renderer receives no repair paths');
  assert.equal((await f.status()).nativeCredentialPersistence, true);
});

test('cancelling the native repair confirmation does not modify storage', async t => {
  const f = await fixture(t, 0);
  assert.equal((await f.invoke())?.code, 'cancelled');
  assert.deepEqual(f.calls, []);
});

test('subframes and arbitrary renderer repair targets are rejected before opening a confirmation', async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke({ ...f.event, senderFrame: {} }))?.code, 'forbidden');
  assert.equal((await f.invoke(f.event, { path: 'C:\\outside', planId: 'forged' }))?.code, 'invalid_request');
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.calls, []);
});

test('the private repair contract rejects stale epochs and unexpected target paths', async t => {
  const f = await fixture(t);
  const frame = { type: 'provider-credential', action: 'repair-storage', requestId: 'repair', backendEpoch: 'old', planId: 'repair-plan' };
  assert.equal((await f.bridge.handle(frame)).ok, false);
  assert.equal((await f.bridge.handle({ ...frame, backendEpoch: f.bridge.epoch, path: 'C:\\outside' })).ok, false);
  assert.deepEqual(f.calls, []);
});

for (const invalidation of ['window', 'backend']) test(`repair confirmation cannot authorize a changed ${invalidation}`, async t => {
  const answer = Promise.withResolvers();
  const f = await fixture(t, () => answer.promise);
  const pending = f.invoke();
  while (!f.prompts.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.invoke()).code, 'config_busy', 'one native confirmation owns the repair gate');
  if (invalidation === 'window') f.main.isDestroyed = () => true;
  else f.desktop.resetHandshake('fixture_restart');
  answer.resolve({ response: 1 });
  assert.equal((await pending).code, 'unavailable');
  assert.deepEqual(f.calls, [], 'the approved plan is not forwarded after its owner changes');
});

test('memory stages reserve the repair gate only until expiry', async t => {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  let clock = 1000;
  const draft = { draftId: 'ttl-draft', draftRevision: 1, connectionRevision: 1, providerId: 'fixture', authMode: 'pi-credential', expires: Infinity,
    connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' } };
  const bridge = createProviderCredentialBridge({ enabled: true, now: () => clock, draftLookup: () => draft,
    sdk: { qualified: async () => true, inspect: async () => ({ present: false, credentialRevision: 'credential-revision' }),
      currentWorkerEpoch: () => 'worker-epoch',
      stageNativeLogin: async () => ({ ok: true, stagedRevision: 'stage-revision', workerEpoch: 'worker-epoch', expires: clock + 10 }), disposeDraft() {} },
    planStorageRepair: () => ({ ok: true }), repairStorage: () => ({ ok: true }) });
  t.after(() => bridge.dispose());
  const frame = { type: 'provider-credential', requestId: 'ttl-request', backendEpoch: bridge.epoch };
  await bridge.handle({ ...frame, action: 'capability' });
  assert.equal((await bridge.stageInline({ draftId: draft.draftId, draftRevision: 1, mode: 'set', input: 'fixture-key' })).ok, true);
  assert.equal((await bridge.handle({ ...frame, action: 'plan-storage-repair' })).code, 'config_busy');
  clock += 11;
  assert.equal((await bridge.handle({ ...frame, action: 'plan-storage-repair' })).ok, true);
});

test('pending inline staging blocks repair until cancellation cleanup settles', async t => {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const draft = { draftId: 'pending-draft', draftRevision: 1, connectionRevision: 1, providerId: 'fixture', authMode: 'pi-credential', expires: Infinity,
    connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' } };
  const inspection = Promise.withResolvers();
  const signal = new AbortController();
  const bridge = createProviderCredentialBridge({ enabled: true, draftLookup: () => draft,
    sdk: { qualified: async () => true, inspect: () => inspection.promise, disposeDraft() {} },
    planStorageRepair: () => ({ ok: true }), repairStorage: () => ({ ok: true }) });
  t.after(() => bridge.dispose());
  const frame = { type: 'provider-credential', requestId: 'pending-request', backendEpoch: bridge.epoch };
  await bridge.handle({ ...frame, action: 'capability' });
  const pending = bridge.stageInline({ draftId: draft.draftId, draftRevision: 1, mode: 'set', input: 'fixture-key' }, { signal: signal.signal });
  assert.equal((await bridge.handle({ ...frame, action: 'plan-storage-repair' })).code, 'config_busy');
  signal.abort();
  inspection.resolve({ credentialRevision: 'fixture-revision' });
  assert.equal((await pending).ok, false);
  assert.equal((await bridge.handle({ ...frame, action: 'plan-storage-repair' })).ok, true);
});
