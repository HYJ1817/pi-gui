'use strict';

/* P5 前后端集成验收：真实模块 + jsdom。
 *
 * 覆盖：
 *   - 表单输入 → 内联暂存 → apply-staged 保存；关闭/换目标撤销暂存；
 *   - 私有输入窗控制器独立取消、超时与清理合同；
 *   - 配置已保存但凭据失败/未确认：不自动重发，草稿转为 update；
 *   - 存储资格不足时禁止把暂存写入 auth.json；
 *   - 发现授权 → 202 → 轮询 → 候选合并 → 只保存用户选中的候选；
 *   - 目标变化/取消后迟到结果被丢弃；
 *   - P3-C /sync 202 轮询与逐 Runtime 事实展示；
 *   - 管理接口关闭时旧版编辑路径不受影响；OAuth 页面不出现密钥入口。
 *
 * 这里不碰真 pi、不写真实 auth.json；密钥只出现在假桥的调用记录里。 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const root = path.resolve(__dirname, '..');
const pub = path.join(root, 'public');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/provider-management-scenarios.json'), 'utf8'));
const appBundle = bundle(path.join(pub, 'providers.js'));
const clone = value => JSON.parse(JSON.stringify(value));
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function advancedField(card, selector) {
  if (!card.querySelector('[data-advanced-view]')) card.querySelector('.pm-advanced-entry').click();
  const field = card.querySelector(selector);
  assert.ok(field, `advanced field ${selector} is available`);
  return field;
}
function backToConfiguration(card) {
  const back = [...card.querySelectorAll('.pm-advanced-foot button')].find(node => node.textContent === '返回服务配置');
  assert.ok(back, 'return to configuration is available');
  back.click();
}

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

async function inlineFixture(t, overrides = {}, suppliedConsents = null, now = Date.now) {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const draft = { draftId: 'inline-draft', draftRevision: 1, connectionRevision: 1, providerId: 'inline-fixture',
    connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' }, authMode: 'pi-credential', expires: Date.now() + 60_000 };
  let frozen = false, storage = true;
  let generation = 0;
  const sdk = {
    qualified: t.mock.fn(async () => true), inspect: t.mock.fn(async () => ({ present: false, builtIn: false, credentialRevision: 'native-revision' })),
    stageNativeLogin: t.mock.fn(async () => ({ ok: true, stagedRevision: 'stage-' + ++generation,
      expires: Date.now() + 60_000, workerEpoch: 'worker-epoch', credentialState: 'staged' })),
    stageClear: t.mock.fn(async () => ({ ok: true, stagedRevision: 'clear-' + ++generation,
      expires: Date.now() + 60_000, workerEpoch: 'worker-epoch', credentialState: 'clear-staged' })),
    discardStage: t.mock.fn(async () => ({ ok: true })), disposeDraft: t.mock.fn(async () => ({ ok: true })),
    currentWorkerEpoch: () => 'worker-epoch', canPersist: async () => true, inspectStage: async () => ({ ok: true }),
    ...overrides,
  };
  const consentStore = suppliedConsents ?? { revokeDraft: t.mock.fn(), dispose() {} };
  const bridge = createProviderCredentialBridge({ sdk, draftLookup: () => draft, consentStore, enabled: true, now,
    nativePersistence: () => storage, draftFrozen: () => frozen });
  t.after(() => bridge.dispose());
  await bridge.handle({ type: 'provider-credential', action: 'capability', requestId: 'inline-capability', backendEpoch: 'initial' });
  return { bridge, sdk, draft, consentStore, freeze: value => { frozen = value; }, storage: value => { storage = value; },
    set: (extra = {}, options) => bridge.stageInline({ draftId: draft.draftId, draftRevision: draft.draftRevision,
      mode: 'set', input: 'INLINE_SENTINEL', ...extra }, options) };
}

test('inline stage reserves single flight before async SDK qualification', async t => {
  const qualification = deferred(), entered = deferred();
  const f = await inlineFixture(t);
  f.sdk.qualified.mock.mockImplementation(() => { entered.resolve(); return qualification.promise; });
  const first = f.set();
  await entered.promise;
  const second = f.set();
  qualification.resolve(true);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.equal(b.code, 'config_busy');
  assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 1);
});

test('inline stage rejects pre-cancelled calls and cancellation during inspection before forwarding Key', async t => {
  const f = await inlineFixture(t);
  const controller = new AbortController(); controller.abort();
  assert.equal((await f.set({}, { signal: controller.signal })).ok, false);
  assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 0);
  const inspection = deferred(), entered = deferred(), active = new AbortController();
  f.sdk.inspect.mock.mockImplementation(() => { entered.resolve(); return inspection.promise; });
  const pending = f.set({}, { signal: active.signal });
  await entered.promise; active.abort(); inspection.resolve({ present: false, credentialRevision: 'native-revision' });
  assert.equal((await pending).ok, false);
  assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 0);
});

test('inline stage is independent of persistence qualification and still rechecks frozen state', async t => {
  const memory = await inlineFixture(t, { canPersist: async () => false });
  memory.storage(false);
  assert.equal((await memory.set()).ok, true, 'unsafe persistent storage does not prevent memory-only input');
  await memory.bridge.desktopCapability();
  await tick();
  const capability = await memory.bridge.desktopCapability();
  assert.equal(capability.keyStaging, true);
  assert.equal(capability.nativeCredentialPersistence, null, 'management projection leaves storage qualification to private status');
  assert.equal((await memory.bridge.handle({ type: 'provider-credential', action: 'capability', requestId: 'unsafe-storage', backendEpoch: 'initial' })).nativePersistence, false);
  assert.equal(memory.sdk.stageNativeLogin.mock.callCount(), 1);
  for (const gate of ['frozen']) {
    const f = await inlineFixture(t);
    f.sdk.qualified.mock.mockImplementation(async () => { gate === 'storage' ? f.storage(false) : f.freeze(true); return true; });
    assert.equal((await f.set()).ok, false, gate);
    assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 0, gate);
  }
  const stage = deferred(), entered = deferred(), controller = new AbortController();
  const f = await inlineFixture(t, { stageNativeLogin: t.mock.fn(() => { entered.resolve(); return stage.promise; }) });
  const pending = f.set({}, { signal: controller.signal });
  await entered.promise; controller.abort();
  stage.resolve({ ok: true, stagedRevision: 'late-stage', expires: Date.now() + 60_000, workerEpoch: 'worker-epoch' });
  assert.equal((await pending).ok, false);
  assert.deepEqual(f.sdk.discardStage.mock.calls[0].arguments, ['inline-draft', 'late-stage']);
  assert.equal(f.consentStore.revokeDraft.mock.callCount(), 0);
});

test('desktop capability publishes completed asynchronous storage evidence on the first probe', async t => {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const storage = deferred(), entered = deferred();
  const bridge = createProviderCredentialBridge({ enabled: true, sdk: { qualified: async () => true },
    nativePersistence: () => { entered.resolve(); return storage.promise; } });
  t.after(() => bridge.dispose());
  let published = false;
  const first = bridge.handle({ type: 'provider-credential', action: 'capability', requestId: 'cold-capability', backendEpoch: 'initial' })
    .then(result => { published = true; return result; });
  await entered.promise;
  await tick();
  assert.equal(published, false, 'pending storage evidence must not become a false failure');
  storage.resolve(true);
  assert.equal((await first).nativePersistence, true, 'first completed probe reports the healthy verdict');
  assert.equal((await bridge.desktopCapability()).nativeCredentialPersistence, null, 'management projection never grants write qualification');
});

test('management snapshot renders while private storage status is pending without repeating ACL qualification', async t => {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const storage = deferred(), entered = deferred();
  const qualify = t.mock.fn(() => { entered.resolve(); return storage.promise; });
  const bridge = createProviderCredentialBridge({ enabled: true, sdk: { qualified: async () => true }, nativePersistence: qualify });
  t.after(() => bridge.dispose());
  const status = bridge.handle({ type: 'provider-credential', action: 'capability', requestId: 'pending-status', backendEpoch: 'initial' });
  await entered.promise;
  const management = createProviderManagement({ enabled: true,
    store: { read: () => ({ revision: 'pending-fixture', config: { providers: {} }, metadata: { services: {} } }) },
    desktopCapabilities: () => bridge.desktopCapability(),
  });
  let result;
  const snapshot = new Promise(resolve => management.handle({ method: 'GET' }, { writeHead() {},
    end(text) { result = JSON.parse(text); resolve(result); } }, new URL('http://localhost/api/provider-management')));
  try {
    await tick();
    assert.equal(result?.ok, true, 'the existing configuration is available before storage status settles');
    assert.equal(result.capabilities.keyStaging, true);
    assert.equal(result.capabilities.nativeCredentialPersistence, null, 'a management projection does not claim storage qualification');
    assert.equal(qualify.mock.callCount(), 1, 'only the private status probe checks ACL');
  } finally { storage.resolve(true); await Promise.all([status, snapshot]); }
  assert.equal((await status).nativePersistence, true, 'the private status still waits for the actual storage verdict');
});

test('inline discard protects frozen commits and serializes worker cleanup with new stages', async t => {
  const cleanup = deferred(), entered = deferred();
  const f = await inlineFixture(t, { disposeDraft: t.mock.fn(() => { entered.resolve(); return cleanup.promise; }) });
  await f.set(); f.freeze(true);
  assert.equal((await f.bridge.discardInline({ draftId: f.draft.draftId, draftRevision: 1 })).code, 'config_busy');
  assert.equal(f.sdk.disposeDraft.mock.callCount(), 0);
  f.freeze(false);
  const pending = f.bridge.discardInline({ draftId: f.draft.draftId, draftRevision: 1 });
  await entered.promise;
  assert.equal((await f.set()).code, 'config_busy');
  cleanup.resolve({ ok: true });
  assert.equal((await pending).credentialState, 'none');
  assert.equal((await f.set()).ok, true);
});

test('inline set rejects non-loopback HTTP and invalid authentication targets before SDK receives Key', async t => {
  const f = await inlineFixture(t);
  for (const target of ['http://fixture.invalid/v1', 'http://192.168.1.2/v1']) {
    f.draft.connection.baseUrl = target;
    assert.equal((await f.set()).code, 'credential_transport_unsupported');
  }
  f.draft.connection.baseUrl = 'https://fixture.invalid/v1';
  f.draft.authMode = 'oauth';
  assert.equal((await f.set()).ok, false);
  assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 0);
  f.draft.authMode = 'pi-credential';
  for (const target of ['https://fixture.invalid/v1', 'http://127.0.0.1:12345/v1', 'http://localhost:12345/v1', 'http://[::1]:12345/v1']) {
    f.draft.connection.baseUrl = target;
    assert.equal((await f.set()).ok, true);
  }
});

test('inline stage binds native approvals, OAuth confirmation and consent to the current generation', async t => {
  const f = await inlineFixture(t);
  for (const mode of ['set', 'clear']) {
    const method = mode === 'set' ? f.sdk.stageNativeLogin : f.sdk.stageClear;
    const saved = method.mock.calls.length;
    method.mock.mockImplementation(async (...args) => {
      const options = args[mode === 'set' ? 2 : 1];
      return options.confirmOAuthReplacement ? { ok: true, stagedRevision: mode + '-approved', expires: Date.now() + 60_000,
        workerEpoch: 'worker-epoch', credentialState: mode === 'set' ? 'staged' : 'clear-staged' } : { ok: false, code: 'oauth_conflict' };
    });
    assert.equal((await f.set({ mode })).code, 'oauth_conflict');
    assert.equal((await f.set({ mode, confirmOAuth: true })).ok, true);
    assert.equal(method.mock.calls[saved].arguments[mode === 'set' ? 2 : 1].confirmOAuthReplacement, false);
    const binding = { draftId: f.draft.draftId, providerId: f.draft.providerId, connectionRevision: 1,
      connection: f.draft.connection, action: mode === 'set' ? 'apply-staged' : 'clear-native' };
    assert.ok(await f.bridge.authorizeNative(binding));
    assert.equal(await f.bridge.authorizeNative({ ...binding, connection: { ...binding.connection, baseUrl: 'https://other.invalid/v1' } }), null);
    f.draft.connectionRevision++;
    assert.equal(await f.bridge.authorizeNative(binding), null);
    f.draft.connectionRevision = 1;
  }
  assert.equal(f.consentStore.revokeDraft.mock.callCount(), 2);
});

test('inline SDK qualification is strict and ACL changes do not change the memory-only boundary', async t => {
  for (const qualify of [async () => false, async () => ({ sdk: true }), async () => { throw Error('INLINE_SENTINEL'); }]) {
    const f = await inlineFixture(t);
    f.sdk.qualified.mock.mockImplementation(qualify);
    const result = await f.set();
    assert.equal(result.ok, false);
    assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 0);
    assert.equal(JSON.stringify(result).includes('INLINE_SENTINEL'), false);
  }
  for (const point of ['inspection', 'staging']) {
    const f = await inlineFixture(t);
    const method = point === 'inspection' ? f.sdk.inspect : f.sdk.stageNativeLogin;
    method.mock.mockImplementation(async () => {
      f.storage(false);
      return point === 'inspection' ? { credentialRevision: 'native-revision' } :
        { ok: true, stagedRevision: 'late-acl-stage', expires: Date.now() + 60_000, workerEpoch: 'worker-epoch' };
    });
    assert.equal((await f.set()).ok, true);
    assert.equal(f.sdk.stageNativeLogin.mock.callCount(), 1);
    assert.equal(f.sdk.discardStage.mock.callCount(), 0);
  }
});

test('inline stage refuses malformed or stale worker evidence without replacing the prior approval', async t => {
  const f = await inlineFixture(t);
  assert.equal((await f.set()).ok, true);
  for (const edit of [{ stagedRevision: null }, { expires: 0 }, { workerEpoch: 'retired-worker' }]) {
    f.sdk.stageNativeLogin.mock.mockImplementation(async () => ({ ok: true, stagedRevision: 'bad-stage',
      expires: Date.now() + 60_000, workerEpoch: 'worker-epoch', ...edit }));
    assert.equal((await f.set()).ok, false);
    const approval = await f.bridge.authorizeNative({ draftId: f.draft.draftId, providerId: f.draft.providerId,
      connectionRevision: 1, connection: f.draft.connection, action: 'apply-staged' });
    assert.equal(approval.revision, 'stage-1');
  }
  assert.equal(f.consentStore.revokeDraft.mock.callCount(), 1);
});

test('a renewed draft cannot use stored or anonymous credentials after its input expires', async t => {
  let time = Date.now();
  const inspectDiscovery = t.mock.fn(async () => ({ present: false, workerEpoch: 'worker-epoch' }));
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const consents = createDiscoveryConsentStore({ strict: true, now: () => time });
  const f = await inlineFixture(t, { inspectDiscovery }, consents, () => time);
  assert.equal((await f.set()).ok, true);
  f.draft.draftRevision++;
  f.draft.expires = time + 120_000;
  time += 70_000;
  // Even pruning triggered by another attempt must not forget the draft's credential choice.
  assert.equal((await f.set({ mode: 'invalid' })).ok, false);
  assert.equal((await f.bridge.authorizeDiscovery(f.draft)).code, 'expired');
  assert.equal(inspectDiscovery.mock.callCount(), 0);
});

test('inline accepted generations invalidate real staged discovery consent while retaining target binding', async t => {
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const consents = createDiscoveryConsentStore({ strict: true });
  const f = await inlineFixture(t, {}, consents);
  assert.equal((await f.set()).ok, true);
  const issued = await f.bridge.authorizeDiscovery(f.draft);
  assert.equal(issued.ok, true);
  const grant = consents.get(issued.consent.consentId);
  assert.equal(grant.credentialSource, 'staged');
  assert.equal(grant.credentialRevision, 'stage-1');
  assert.equal(grant.target.basePath, '/v1');
  assert.equal(await f.bridge.verifyDiscovery(grant, f.draft), true);
  const other = { ...f.draft, connectionRevision: 2, connection: { ...f.draft.connection, baseUrl: 'https://other.invalid/v1' } };
  f.draft.connectionRevision = other.connectionRevision;
  assert.equal(f.bridge.currentDiscovery(grant, other), false);
  f.draft.connectionRevision = 1;
  assert.equal((await f.set()).ok, true);
  assert.equal(consents.get(grant.consentId), null);
  assert.equal(f.bridge.currentDiscovery(grant, f.draft), false);
  const next = await f.bridge.authorizeDiscovery(f.draft);
  assert.equal(consents.get(next.consent.consentId).credentialRevision, 'stage-2');
  await f.bridge.discardInline({ draftId: f.draft.draftId, draftRevision: 1 });
  assert.equal(consents.get(next.consent.consentId), null);
});

async function waitFor(check, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = check();
    if (value) return value;
    await tick(10);
  }
  return null;
}

function p5Snapshot(mutator = null) {
  const snapshot = clone(fixture.live.snapshot);
  Object.assign(snapshot.capabilities, {
    rawKeyInput: true,
    privateDesktopBridge: true,
    keyStaging: true,
    nativeCredentialPersistence: true,
    discoveryModes: ['none', 'environment', 'pi-credential'],
    syncMode: 'deferred',
  });
  snapshot.capabilities.reasons = {
    ...snapshot.capabilities.reasons,
    privateDesktopBridge: null,
    keyStaging: null,
    nativeCredentialPersistence: null,
    discoveryModes: null,
    syncMode: null,
  };
  mutator?.(snapshot);
  return snapshot;
}

/** 让快照里的第一个服务变成「无凭据、无认证」的服务，便于走本机凭据入口。
 *  返回给弹窗的 service 也是这份快照里的对象副本。 */
function plainService(snapshot, overrides = {}) {
  const service = snapshot.services[0];
  Object.assign(service, {
    credentialState: { state: 'none', source: 'none' },
    authMode: 'none',
    ...overrides,
  });
  return clone(service);
}

function fakeCredentialBridge({ behavior = 'staged', nativePersistence = true } = {}) {
  const listeners = new Set();
  const calls = { open: [], closeDraft: [], status: 0, cancel: 0 };
  const emit = update => { for (const listener of [...listeners]) listener(update); };
  return {
    calls,
    async status() {
      calls.status += 1;
      return { ok: true, epoch: 'p5-desktop-fixture', stagingEnabled: true, sdkQualified: true,
        keyStaging: true, nativePersistence, storageRepairAvailable: !nativePersistence,
        reason: nativePersistence ? null : 'storage_unqualified' };
    },
    async open(request) {
      calls.open.push(clone(request));
      setTimeout(() => emit({ state: 'open', action: request.action }), 0);
      setTimeout(() => emit({ state: behavior, action: request.action }), 5);
      return { ok: true, state: { action: request.action } };
    },
    cancel() { calls.cancel += 1; },
    async closeDraft(request) {
      calls.closeDraft.push(clone(request));
      return { ok: true };
    },
    async repairStorage() { return { ok: false, code: 'cancelled' }; },
    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function dialogApi({ snapshot, commit, authorize, discover, operation, stageCredential } = {}) {
  const calls = { drafts: [], stages: [], commits: [], authorize: [], revoke: [], discover: [], test: [], operations: [], cancels: [] };
  let revisions = 1;
  let discoverOperation = 0;
  let testOperation = 0;
  const api = {
    fetchProviderManagement: async () => clone(snapshot),
    stageProviderCredential: async request => {
      calls.stages.push(clone(request));
      return stageCredential ? stageCredential(request, calls) : { ok: true,
        credentialState: { set: 'staged', clear: 'clear-staged', discard: 'none' }[request.mode] };
    },
    saveProviderDraft: async request => {
      calls.drafts.push(clone(request));
      revisions += 1;
      const result = {
        ok: true,
        draftId: request.draftId || 'p5-draft',
        draftRevision: revisions,
        connectionRevision: 1,
        targetFingerprint: 'p5-target',
        credentialState: 'none',
        consentState: 'unapproved',
        cachedModels: [],
        sourceKind: 'none',
      };
      if (api.consent) {
        result.consentId = api.consent;
        result.consentExpiresAt = Date.now() + 60_000;
        result.consentState = 'authorized-idle';
      }
      return result;
    },
    commitProviderDraft: async request => {
      calls.commits.push(clone(request));
      return commit
        ? commit(request, calls)
        : { ok: true, serviceId: request.serviceId || 'example-ai', saved: true, credentialSaved: null,
          credentialState: 'saved', sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'config-rev-next' };
    },
    authorizeProviderDiscovery: async request => {
      calls.authorize.push(clone(request));
      return authorize ? authorize(request, calls) : { ok: false, code: 'unsupported' };
    },
    revokeProviderDiscovery: async request => { calls.revoke.push(clone(request)); return { ok: true, revoked: true }; },
    discoverProviderModels: async request => {
      calls.discover.push(clone(request));
      if (discover) return discover(request, calls);
      discoverOperation += 1;
      return { ok: true, operationId: `discover-op-${discoverOperation}` };
    },
    testProviderConnection: async request => {
      calls.test.push(clone(request));
      testOperation += 1;
      return { ok: true, operationId: `test-op-${testOperation}` };
    },
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      return operation ? operation(id, calls) : { ok: false, code: 'not_found' };
    },
    cancelProviderOperation: async (id, body) => {
      calls.cancels.push({ id, body: clone(body) });
      return { ok: true };
    },
  };
  api.calls = calls;
  return api;
}

function dialogDom() {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  const { window } = dom;
  // 订阅账户视图会读 Pi 认证状态；它不参与本文件的凭据断言，只给一个空快照。
  window.fetch = async () => ({
    status: 200,
    json: async () => ({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } }),
  });
  window.eval(appBundle.code);
  return { dom, window };
}

function openDialog({ snapshot, api, bridge, service = snapshot.services[0] }) {
  const { dom, window } = dialogDom();

  if (bridge) window.piGuiDesktop = { providerCredentials: bridge };
  const saved = [];
  window.openProviderDialog({
    snapshot,
    api,
    mode: 'edit',
    service,
    onSaved: result => saved.push(result),
  });
  return { dom, window, saved, card: window.document.getElementById('modalCard') };
}

function findButton(card, text) {
  return [...card.querySelectorAll('button')].find(button => button.textContent === text) || null;
}

async function enterInlineKey(window, card, value = 'P5_INLINE_KEY_SENTINEL') {
  const input = await waitFor(() => {
    const node = card.querySelector('[data-provider-api-key]');
    return node && !node.disabled ? node : null;
  });
  assert.ok(input, 'qualified main form exposes its real API Key input');
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  return input;
}

async function stageInlineFromPull(window, card, api, value) {
  const before = api.calls.stages.length;
  await enterInlineKey(window, card, value);
  card.querySelector('[data-refresh-models]').click();
  assert.ok(await waitFor(() => api.calls.stages.length > before), 'explicit pull stages the entered Key first');
  assert.ok(await waitFor(() => card.querySelector('.pm-discard-stage') && !card.querySelector('[data-provider-api-key]').disabled));
}

function confirmButton(window, text) {
  return [...window.document.getElementById('confirmCard').querySelectorAll('button')]
    .find(button => button.textContent === text) || null;
}

function openPage({ snapshot, management = null, legacyData = null, fetchImpl = null } = {}) {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  const { window } = dom;
  const calls = { managementGets: [], sync: [], operations: [], legacy: [] };
  const legacy = clone(legacyData || {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'fast' }] } },
    keyStates: {},
  });
  const defaultFetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      if (target.endsWith('/sync')) {
        calls.sync.push(JSON.parse(options.body));
        if (management) {
          return { status: 202, json: async () => ({ ok: true, operationId: 'sync-op-1', sync: { state: 'pending', reason: 'runtime_sync_pending' } }) };
        }
        // 服务端只读核验后，下一次快照会带上 applied 事实。
        snapshot.sync = { state: 'applied', reason: null, runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'applied', reason: null }] };
        return { status: 202, json: async () => ({ ok: true, operationId: 'sync-op-1',
          sync: { state: 'pending', reason: 'runtime_sync_pending', runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' }] } }) };
      }
      if (target.includes('/operations/')) {
        calls.operations.push(target);
        return { status: 200, json: async () => ({ ok: true, state: 'success',
          result: { sync: { state: 'applied', reason: null, runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'applied', reason: null }] } } }) };
      }
      calls.managementGets.push(target);
      if (management) return { status: management.status, json: async () => clone(management.body) };
      return { status: 200, json: async () => clone(snapshot) };
    }
    if (target.includes('/api/providers')) {
      calls.legacy.push(target);
      return { status: 200, json: async () => clone(legacy) };
    }
    if (target.includes('/api/restart')) return { status: 200, json: async () => ({ ok: true }) };
    if (target.includes('/api/provider-auth')) {
      return { status: 200, json: async () => ({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } }) };
    }
    assert.fail(`unexpected fetch ${target}`);
  };
  window.fetch = fetchImpl ? (url, options) => fetchImpl(url, options, defaultFetch) : defaultFetch;
  window.eval(appBundle.code);
  window.openProvidersPanel();
  return { dom, window, calls };
}

/* ---------- 控制器：发现 ---------- */

test('discovery controller confirms one request, polls 202, and merges candidates without separate authorization', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const calls = { authorize: [], discover: [], operations: [], cancels: [] };
  let merged = null;
  const api = {
    authorizeProviderDiscovery: async request => {
      calls.authorize.push(request);
      return { ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 };
    },
    discoverProviderModels: async request => {
      calls.discover.push(request);
      return { ok: true, operationId: 'op-1' };
    },
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      const request = calls.discover.at(-1);
      return { ok: true, state: 'success', kind: 'discover', result: {
        models: [
          { modelId: 'remote-a', configSource: 'remote', effectiveValues: {} },
          { modelId: 'remote-b', configSource: 'remote', effectiveValues: {} },
        ],
        sourceKind: 'remote', dialogGeneration: request.dialogGeneration,
        requestSeq: request.requestSeq, connectionRevision: 1,
      } };
    },
    cancelProviderOperation: async id => { calls.cancels.push(id); return { ok: true }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 2000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    onModels: (models, meta) => { merged = { models, meta }; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  assert.equal(calls.authorize.length, 0, 'the explicit pull must not request a second authorization');
  assert.equal(calls.discover.length, 1);
  assert.equal(calls.discover[0].confirm, true);
  assert.equal(calls.discover[0].consentId, undefined);
  assert.equal(controller.getState().status, 'ready');
  assert.deepEqual(merged.models.map(model => model.modelId), ['remote-a', 'remote-b']);
  assert.equal(merged.meta.sourceKind, 'remote');
  controller.dispose();
});

test('discovery target change cancels the in-flight operation and drops its late result', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  let releaseOperation = null;
  let resolveDiscover = null;
  const discoverCalled = new Promise(resolve => { resolveDiscover = resolve; });
  const calls = { discover: [], cancels: [] };
  let merged = null;
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async request => {
      calls.discover.push(request);
      resolveDiscover();
      return { ok: true, operationId: 'op-late' };
    },
    fetchProviderOperation: async () => {
      await new Promise(resolve => { releaseOperation = resolve; });
      const request = calls.discover.at(-1);
      return { ok: true, state: 'success', result: {
        models: [{ modelId: 'late-model', configSource: 'remote' }], sourceKind: 'remote',
        dialogGeneration: request.dialogGeneration, requestSeq: request.requestSeq, connectionRevision: 1,
      } };
    },
    cancelProviderOperation: async id => { calls.cancels.push(id); return { ok: true }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 2000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    onModels: models => { merged = models; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  // 授权后会自动发现一次；让这次操作卡在轮询里，再切换目标。
  const pending = controller.refresh({ immediate: true, force: true });
  await discoverCalled;
  await waitFor(() => typeof releaseOperation === 'function');
  controller.configure({ supported: true, draftId: 'draft-2', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-2', authMode: 'environment', modes: ['none', 'environment'] });
  releaseOperation();
  await pending;
  await tick(20);
  assert.equal(merged, null, 'a result bound to the old target must not be merged');
  assert.deepEqual(controller.getState().models, []);
  assert.ok(calls.cancels.includes('op-late'));
  controller.dispose();
});

test('pulling with native credentials uses no desktop authorization sheet and retains the prior directory on failure', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  let desktopOpens = 0;
  const api = {
    authorizeProviderDiscovery: async () => { throw Error('separate authorization must not be called'); },
    discoverProviderModels: async () => ({ ok: false, code: 'network_failed' }),
    cancelProviderOperation: async () => ({ ok: true }),
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 500,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    authorizeDesktop: async () => { desktopOpens++; return { ok: false, code: 'unsupported' }; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'pi-credential', modes: ['none', 'environment', 'pi-credential'] });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 2, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'pi-credential', modes: ['none', 'environment', 'pi-credential'],
    models: [{ modelId: 'keep-me', configSource: 'remote' }], source: 'remote' });
  assert.deepEqual(controller.getState().models.map(model => model.modelId), ['keep-me']);
  await controller.refresh({ immediate: true, force: true });
  assert.equal(desktopOpens, 0);
  assert.equal(controller.getState().consentId, null);
  assert.deepEqual(controller.getState().models.map(model => model.modelId), ['keep-me'],
    'a failed pull must preserve the last successful model directory');
  controller.dispose();
});

/* ---------- 控制器：迟到的 202 必须被取消（FIX-02） ---------- */

test('a discover 202 that arrives after cancel is cancelled with a fresh request id', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const late = deferred();
  const calls = { discover: [], cancels: [], operations: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: request => { calls.discover.push(request); return late.promise; },
    fetchProviderOperation: async id => { calls.operations.push(id); return { ok: false, code: 'not_found' }; },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  const pending = controller.refresh({ immediate: true, force: true });
  await waitFor(() => calls.discover.length === 1);
  controller.cancel();
  // 取消时还没有 operationId；202 在取消之后才返回。
  late.resolve({ ok: true, operationId: 'op-late-discover' });
  await pending;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-discover'));
  const cancel = calls.cancels.find(call => call.id === 'op-late-discover');
  assert.ok(cancel.body.requestId, 'cancel must carry its own request id');
  assert.notEqual(cancel.body.requestId, calls.discover[0].requestId,
    'cancel must not replay the discover request id');
  assert.equal(controller.getState().models.length, 0);
  assert.equal(calls.operations.length, 0, 'a cancelled late 202 must never be polled');
  controller.dispose();
});

test('a test 202 that arrives after the discovery controller is disposed is cancelled', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const late = deferred();
  const calls = { test: [], cancels: [], operations: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async () => ({ ok: true, operationId: 'op-discover' }),
    testProviderConnection: request => { calls.test.push(request); return late.promise; },
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      return id === 'op-discover'
        ? { ok: true, state: 'success', result: { models: [], sourceKind: 'remote' } }
        : { ok: false, code: 'not_found' };
    },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  const pending = controller.test();
  await waitFor(() => calls.test.length === 1);
  controller.dispose();
  late.resolve({ ok: true, operationId: 'op-late-test' });
  await pending;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-test'));
  assert.ok(calls.cancels.find(call => call.id === 'op-late-test').body.requestId);
  controller.dispose();
});

test('closing the dialog while a connection test is pending cancels the late 202', async () => {
  const snapshot = p5Snapshot();
  const api = dialogApi({
    snapshot,
    authorize: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    operation: async () => ({ ok: true, state: 'success', result: { models: [], sourceKind: 'remote' } }),
  });
  const late = deferred();
  api.testProviderConnection = request => {
    api.calls.test.push(clone(request));
    return late.promise;
  };
  const { window, card } = openDialog({ snapshot, api });
  await waitFor(() => card.querySelector('[data-refresh-models]'));
  card.querySelector('[data-refresh-models]').click();
  const test = await waitFor(() => {
    const node = card.querySelector('[data-test-connection]');
    return node && node.disabled === false ? node : null;
  }, 6000);
  test.click();
  await waitFor(() => api.calls.test.length === 1);
  // 测试操作已提交、202 未返回时关闭弹窗。
  [...card.querySelectorAll('.pm-dialog-actions button')]
    .find(node => node.textContent === '取消').click();
  await tick(20);
  if (!window.document.getElementById('confirmLayer').hidden) confirmButton(window, '放弃更改').click();
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  late.resolve({ ok: true, operationId: 'test-op-after-close' });
  await waitFor(() => api.calls.cancels.some(call => call.id === 'test-op-after-close'));
  const cancel = api.calls.cancels.find(call => call.id === 'test-op-after-close');
  assert.ok(cancel.body.requestId, 'the late test 202 cancel must carry its own request id');
  assert.notEqual(cancel.body.requestId, api.calls.test[0].requestId);
  assert.ok(!api.calls.operations.includes('test-op-after-close'),
    'a cancelled late test 202 must never be polled after the dialog closes');
});

test('revoking a draft while its confirmed test request is pending cancels the late 202', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const late = deferred();
  const calls = { test: [], cancels: [], revokes: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async () => ({ ok: true, operationId: 'op-discover' }),
    testProviderConnection: request => { calls.test.push(request); return late.promise; },
    fetchProviderOperation: async id => (id === 'op-discover'
      ? { ok: true, state: 'success', result: { models: [], sourceKind: 'remote' } }
      : { ok: false, code: 'not_found' }),
    revokeProviderDiscovery: async request => { calls.revokes.push(clone(request)); return { ok: true, revoked: true }; },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  const pending = controller.test();
  await waitFor(() => calls.test.length === 1);
  await controller.revoke();
  assert.equal(calls.revokes.length, 0, 'single-request confirmation creates no reusable authorization to revoke');
  assert.equal(controller.getState().test.status, 'idle', 'revoking must not leave a stale running test state');
  late.resolve({ ok: true, operationId: 'op-late-test-after-revoke' });
  await pending;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-test-after-revoke'));
  const cancel = calls.cancels.find(call => call.id === 'op-late-test-after-revoke');
  assert.ok(cancel.body.requestId, 'the late 202 cancel must carry a fresh request id');
  assert.notEqual(cancel.body.requestId, calls.test[0].requestId);
  controller.dispose();
});

test('changing the authentication source while a test request is pending cancels the late 202', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const late = deferred();
  const calls = { test: [], cancels: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async () => ({ ok: true, operationId: 'op-discover' }),
    testProviderConnection: request => { calls.test.push(request); return late.promise; },
    fetchProviderOperation: async id => (id === 'op-discover'
      ? { ok: true, state: 'success', result: { models: [], sourceKind: 'remote' } }
      : { ok: false, code: 'not_found' }),
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  const pending = controller.test();
  await waitFor(() => calls.test.length === 1);
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'none', modes: ['none', 'environment'] });
  late.resolve({ ok: true, operationId: 'op-late-test-after-auth-change' });
  await pending;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-test-after-auth-change'));
  assert.equal(controller.getState().test.status, 'idle');
  controller.dispose();
});

test('a new discovery during a pending connection test cancels the test and clears its running state', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const lateTest = deferred();
  let discoverCount = 0;
  let merged = null;
  const calls = { discovers: [], tests: [], operations: [], cancels: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async request => {
      calls.discovers.push(request);
      discoverCount += 1;
      return { ok: true, operationId: discoverCount === 1 ? 'op-discover-initial' : 'op-discover-new' };
    },
    testProviderConnection: request => { calls.tests.push(request); return lateTest.promise; },
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      const request = calls.discovers.at(-1);
      return { ok: true, state: 'success', result: {
        models: id === 'op-discover-new' ? [{ modelId: 'fresh-after-test', configSource: 'remote' }] : [],
        sourceKind: 'remote', dialogGeneration: request.dialogGeneration,
        requestSeq: request.requestSeq, connectionRevision: request.connectionRevision,
      } };
    },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    onModels: models => { merged = models; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  const pendingTest = controller.test();
  await waitFor(() => calls.tests.length === 1);
  assert.equal(controller.getState().test.status, 'running');
  await controller.refresh({ force: true, immediate: true });
  assert.equal(controller.getState().test.status, 'idle', 'the superseded test must not stay running');
  lateTest.resolve({ ok: true, operationId: 'op-late-test-after-discover' });
  await pendingTest;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-test-after-discover'));
  assert.deepEqual(calls.operations.filter(id => id === 'op-late-test-after-discover'), [],
    'the late test 202 must never be polled');
  assert.deepEqual(merged.map(model => model.modelId), ['fresh-after-test'],
    'the new discovery result must remain authoritative');
  controller.dispose();
});

test('cancel followed immediately by a new discovery isolates the old late operation', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const first = deferred();
  let discoverCount = 0;
  let merged = null;
  const calls = { cancels: [], operations: [], discovers: [] };
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: request => {
      calls.discovers.push(request);
      discoverCount += 1;
      return discoverCount === 1 ? first.promise : Promise.resolve({ ok: true, operationId: 'op-new' });
    },
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      const request = calls.discovers.at(-1);
      return { ok: true, state: 'success', result: {
        models: [{ modelId: 'new-model', configSource: 'remote' }], sourceKind: 'remote',
        dialogGeneration: request.dialogGeneration, requestSeq: request.requestSeq,
        connectionRevision: request.connectionRevision,
      } };
    },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 1000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    onModels: models => { merged = models; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  const firstRun = controller.refresh({ immediate: true, force: true });
  await waitFor(() => calls.discovers.length === 1);
  controller.cancel();
  const secondRun = controller.refresh({ force: true, immediate: true });
  first.resolve({ ok: true, operationId: 'op-late-old' });
  await firstRun;
  await secondRun;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-late-old'));
  assert.ok(!calls.cancels.some(call => call.id === 'op-new'), 'the new operation must not be cancelled');
  assert.deepEqual(calls.operations, ['op-new'], 'only the new operation may be polled');
  assert.deepEqual(merged.map(model => model.modelId), ['new-model'],
    'the late old operation must not overwrite the new candidate list');
  controller.dispose();
});

test('cancelling after the 202 cancels the running operation and drops its late result', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  let releasePoll = null;
  let pollStarted = null;
  const started = new Promise(resolve => { pollStarted = resolve; });
  const calls = { cancels: [], operations: [] };
  let merged = null;
  const api = {
    authorizeProviderDiscovery: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    discoverProviderModels: async () => ({ ok: true, operationId: 'op-running' }),
    fetchProviderOperation: async id => {
      calls.operations.push(id);
      pollStarted();
      await new Promise(resolve => { releasePoll = resolve; });
      return { ok: true, state: 'success', result: { models: [{ modelId: 'late-model', configSource: 'remote' }], sourceKind: 'remote' } };
    },
    cancelProviderOperation: async (id, body) => { calls.cancels.push({ id, body: clone(body) }); return { ok: true, state: 'cancelled' }; },
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 2000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
    onModels: models => { merged = models; },
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  const pending = controller.refresh({ immediate: true, force: true });
  await started;
  controller.cancel();
  releasePoll();
  await pending;
  await waitFor(() => calls.cancels.some(call => call.id === 'op-running'));
  assert.equal(merged, null, 'a cancelled operation result must not be merged');
  assert.equal(controller.getState().models.length, 0);
  controller.dispose();
});

/* ---------- 控制器：同步 ---------- */

test('sync controller reports applied only from P3-C facts and never auto-retries', async () => {
  const { createSyncController } = await import('../public/provider-management/sync.js');
  let polls = 0;
  let syncCalls = 0;
  const api = {
    syncProviderConfiguration: async () => { syncCalls += 1; return { ok: true, operationId: 'sync-1',
      sync: { state: 'pending', reason: 'runtime_sync_pending', runtimes: [{ id: 'a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' }] } }; },
    fetchProviderOperation: async () => (++polls < 2
      ? { ok: true, state: 'pending' }
      : { ok: true, state: 'success', result: { sync: { state: 'applied', reason: null,
        runtimes: [{ id: 'a', kind: 'runtime', state: 'applied', reason: null }] } } }),
  };
  const controller = createSyncController({ api, pollIntervalMs: 1, operationTimeoutMs: 2000 });
  const state = await controller.verify({ revision: 'rev-1' });
  assert.equal(state.state, 'success');
  assert.equal(state.sync.state, 'applied');
  assert.equal(state.sync.runtimes[0].state, 'applied');
  // 只有一次 /sync 写入；轮询不会重复发起核验。
  assert.equal(syncCalls, 1);
  assert.equal(polls, 2);
  controller.dispose();
});

test('late sync results cannot overwrite a new snapshot generation', async () => {
  const { createSyncController } = await import('../public/provider-management/sync.js');
  let release = null;
  let fetched = null;
  const fetchedOnce = new Promise(resolve => { fetched = resolve; });
  const api = {
    syncProviderConfiguration: async () => ({ ok: true, operationId: 'sync-late',
      sync: { state: 'pending', reason: 'runtime_sync_pending' } }),
    fetchProviderOperation: async () => {
      fetched();
      await new Promise(resolve => { release = resolve; });
      return { ok: true, state: 'success', result: { sync: { state: 'error', reason: 'runtime_readback_failed' } } };
    },
  };
  const controller = createSyncController({ api, pollIntervalMs: 1, operationTimeoutMs: 2000 });
  const pending = controller.verify({ revision: 'rev-1' });
  await waitFor(() => typeof release === 'function');
  await fetchedOnce;
  controller.applySnapshot({ state: 'applied', reason: null, runtimes: [{ id: 'a', kind: 'runtime', state: 'applied' }] });
  release();
  await pending;
  await tick(20);
  const state = controller.getState();
  assert.equal(state.sync.state, 'applied', 'the new snapshot must win over the old operation');
  assert.equal(state.state, 'idle');
  controller.dispose();
});

/* ---------- 弹窗：凭据 ---------- */

test('a failed credential capability probe leaves inline staging disabled with an actionable reason', async () => {
  const { createCredentialController } = await import('../public/provider-management/credentials.js');
  const controller = createCredentialController({ bridge: { status: async () => { throw Error('fixture unavailable'); } } });
  await controller.probe();
  const state = controller.getState();
  assert.equal(state.available, false);
  assert.equal(state.keyStaging, false);
  assert.equal(state.nativePersistence, false);
  assert.equal(state.reasonCode, 'bridge_unavailable');
  assert.ok(state.reason.length > 0);
  assert.equal(controller.open, undefined);
  assert.equal(controller.cancel, undefined);
  controller.dispose();
});

test('a staged key is committed through apply-staged and closes only on a confirmed save', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot, commit: async request => ({
    ok: true, serviceId: request.serviceId || service.serviceId, saved: true,
    credentialSaved: true, credentialState: 'saved', sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'config-rev-2',
  }) });
  const { window, card, saved } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  assert.equal(card.querySelectorAll('[data-provider-api-key]').length, 1);
  assert.equal(card.querySelector('[data-credential-trigger]'), null);
  assert.equal(bridge.calls.open.length, 0, 'main form staging uses the authenticated API');
  assert.equal(api.calls.stages[0].mode, 'set');
  assert.deepEqual(Object.keys(api.calls.stages[0]).sort(), ['draftId', 'draftRevision', 'input', 'mode', 'requestId']);
  assert.equal(api.calls.stages[0].input, 'P5_INLINE_KEY_SENTINEL');
  assert.equal(card.querySelector('[data-provider-api-key]').value, 'P5_INLINE_KEY_SENTINEL');
  assert.equal(JSON.stringify(api.calls.drafts).includes('P5_INLINE_KEY_SENTINEL'), false, 'draft payloads never contain the input');
  assert.doesNotMatch(card.querySelector('.pm-credential-block').textContent, /暂存|已就绪/);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'apply-staged' });
  assert.equal(api.calls.commits[0].action, 'update');
  assert.equal(api.calls.commits[0].serviceId, 'example-ai');
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  assert.equal(saved.length, 1);
  assert.ok(!('apiKey' in api.calls.commits[0]) && !('secret' in api.calls.commits[0]));
  assert.equal(JSON.stringify(api.calls.commits).includes('P5_INLINE_KEY_SENTINEL'), false);
});

test('failed pulls keep the entered key viewable and reuse it until edited', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot, discover: async (_, calls) =>
    ({ ok: false, code: calls.discover.length === 1 ? 'not_json' : 'http_401' }) });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await stageInlineFromPull(window, card, api);
  const key = () => card.querySelector('[data-provider-api-key]');
  const error = () => card.querySelector('.pm-discovery-note.is-error')?.textContent || '';
  assert.ok(await waitFor(error));
  assert.equal(key().value, 'P5_INLINE_KEY_SENTINEL');
  assert.equal(key().type, 'password');
  assert.doesNotMatch(key().placeholder + card.querySelector('.pm-credential-block').textContent, /暂存|已就绪/);
  card.querySelector('.pm-api-key-visibility').click();
  assert.equal(key().type, 'text');
  assert.equal(key().value, 'P5_INLINE_KEY_SENTINEL');
  card.querySelector('.pm-api-key-visibility').click();
  assert.match(error(), /Models URL/);
  card.querySelector('[data-refresh-models]').click();
  assert.ok(await waitFor(() => /401/.test(error())));
  assert.equal(api.calls.stages.length, 1);
  assert.equal(api.calls.discover.length, 2);
  assert.equal(key().value, 'P5_INLINE_KEY_SENTINEL');
  await stageInlineFromPull(window, card, api, 'different-size-key');
  assert.ok(await waitFor(() => api.calls.discover.length === 3));
  assert.equal(key().value, 'different-size-key');
  assert.equal(api.calls.stages[1].input, 'different-size-key');
  assert.doesNotMatch(JSON.stringify(api.calls.discover), /P5_INLINE_KEY_SENTINEL|different-size-key|••/);
  assert.doesNotMatch(card.outerHTML, /P5_INLINE_KEY_SENTINEL|different-size-key/);
});

test('deleting a key after pulling never saves the removed value', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await stageInlineFromPull(window, card, api);
  const key = card.querySelector('[data-provider-api-key]');
  key.focus();
  key.value = '';
  key.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.activeElement, card.querySelector('[data-provider-api-key]'));
  assert.equal(card.querySelector('.pm-discard-stage'), null);
  assert.doesNotMatch(card.textContent, /请重新输入 API Key/);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  assert.ok(await waitFor(() => api.calls.commits.length === 1));
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'keep' });
  assert.equal(api.calls.drafts.at(-1).draft.authMode, 'none');
});

test('editing the visible key after a pull saves only the replacement', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await stageInlineFromPull(window, card, api);
  card.querySelector('.pm-api-key-visibility').click();
  await enterInlineKey(window, card, 'P5_EDITED_INPUT');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  assert.ok(await waitFor(() => api.calls.commits.length === 1));
  assert.deepEqual(api.calls.stages.map(request => request.input), ['P5_INLINE_KEY_SENTINEL', 'P5_EDITED_INPUT']);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'apply-staged' });
  assert.doesNotMatch(JSON.stringify([api.calls.commits, api.calls.drafts]), /P5_EDITED_INPUT|P5_INLINE_KEY_SENTINEL/);
});

test('editing the key clears completed success and failure evidence on all model rows', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot });
  let attempts = 0;
  api.testProviderModel = async () => ++attempts === 1
    ? { ok: true, inferenceVerified: true } : { ok: false, code: 'http_401' };
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  const rows = () => [...card.querySelectorAll('[data-chosen-model]')];
  await enterInlineKey(window, card);
  rows()[0].querySelector('[data-test-model]').click();
  assert.ok(await waitFor(() => /推理成功/.test(rows()[0].textContent)));
  rows()[1].querySelector('[data-test-model]').click();
  assert.ok(await waitFor(() => /401/.test(rows()[1].textContent)));
  assert.match(rows()[0].textContent, /推理成功/);
  await enterInlineKey(window, card, 'replacement-key');
  assert.equal(rows().length, 2);
  for (const row of rows()) assert.doesNotMatch(row.textContent, /推理成功|测试失败|401/);
  assert.equal(attempts, 2);
});

test('editing the key invalidates a pending connection test immediately', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot });
  const response = deferred(), started = deferred();
  api.testProviderConnection = () => { started.resolve(); return response.promise; };
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await enterInlineKey(window, card);
  card.querySelector('[data-test-connection]').click();
  await started.promise;
  await enterInlineKey(window, card, 'replacement-key');
  response.resolve({ ok: false, code: 'http_401' });
  await tick(0);
  assert.doesNotMatch(card.querySelector('.pm-discovery-text').textContent, /401|连接测试/);
  assert.equal(card.querySelector('[data-provider-api-key]').value, 'replacement-key');
});

test('changing the target after a rejected key clears the attempted input', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot, stageCredential: async () => ({ ok: false }) });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await enterInlineKey(window, card);
  card.querySelector('[data-refresh-models]').click();
  assert.ok(await waitFor(() => card.querySelector('.pm-status-banner.is-error')));
  assert.equal(card.querySelector('[data-provider-api-key]').value, 'P5_INLINE_KEY_SENTINEL');
  const endpoint = card.querySelector('[data-connection-base-url]');
  endpoint.value = 'https://replacement.invalid/v1';
  endpoint.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(card.querySelector('[data-provider-api-key]').value, '');
});

test('replacing a staged key retires the previous connection test result', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot, discover: async () => ({ ok: true, models: [], sourceKind: 'remote' }) });
  api.testProviderConnection = async () => ({ ok: false, code: 'http_401' });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  const summary = () => card.querySelector('.pm-discovery-text')?.textContent || '';
  await enterInlineKey(window, card);
  card.querySelector('[data-test-connection]').click();
  assert.ok(await waitFor(() => /401/.test(summary())));
  assert.equal(card.querySelector('[data-provider-api-key]').value, 'P5_INLINE_KEY_SENTINEL');
  await stageInlineFromPull(window, card, api, 'replacement-key');
  assert.ok(await waitFor(() => api.calls.discover.length === 1 && /0 个模型/.test(summary())));
  assert.doesNotMatch(summary(), /401|连接测试失败/);
});

test('a credential entered during draft preparation is not lost or silently ignored', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const prepared = deferred();
  const api = dialogApi({ snapshot });
  const saveDraft = api.saveProviderDraft;
  api.saveProviderDraft = async request => { await prepared.promise; return saveDraft(request); };
  const { window, card, dom } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  try {
    const key = await enterInlineKey(window, card, '');
    const save = card.querySelector('.pm-dialog-actions .pm-primary');
    save.click();
    assert.ok(await waitFor(() => card.getAttribute('aria-busy') === 'true'));
    key.value = 'SYNTHETIC_KEY_DURING_PREPARE';
    key.dispatchEvent(new window.Event('input', { bubbles: true }));
    prepared.resolve();
    assert.ok(await waitFor(() => card.querySelector('.pm-status-banner')?.textContent.includes('尚未提交')));
    assert.equal(card.querySelector('[data-provider-api-key]').value, 'SYNTHETIC_KEY_DURING_PREPARE');
    assert.equal(api.calls.stages.length, 0);
    assert.equal(api.calls.commits.length, 0);
    assert.doesNotMatch(JSON.stringify(api.calls.drafts), /SYNTHETIC_KEY_DURING_PREPARE/);
    assert.equal(save.disabled, false);
  } finally { dom.window.close(); }
});

test('credential input and controls pause only until the final commit response', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const commit = deferred();
  const api = dialogApi({ snapshot, commit: () => commit.promise });
  const { window, card, dom } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  const key = () => card.querySelector('[data-provider-api-key]');
  try {
    await stageInlineFromPull(window, card, api);
    assert.equal(key().disabled, false, 'finished staging permits editing before committing');
    const save = card.querySelector('.pm-dialog-actions .pm-primary');
    save.click();
    assert.ok(await waitFor(() => api.calls.commits.length === 1));
    assert.equal(key().disabled, true, 'a new input must not be accepted and lost by an earlier successful commit');
    assert.ok(card.querySelector('.pm-discard-stage').disabled);
    assert.match(card.querySelector('#pmCredentialNote').textContent, /等待保存结果/);
    key().value = 'SYNTHETIC_LATE_INPUT';
    key().dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(key().value, 'P5_INLINE_KEY_SENTINEL');
    save.click();
    assert.equal(api.calls.commits.length, 1);
    commit.resolve({ ok: false, network: true, aborted: true });
    assert.ok(await waitFor(() => card.querySelector('.pm-status-banner')?.textContent.includes('保存结果待确认')));
    assert.equal(key().disabled, false);
    assert.equal(key().value, 'P5_INLINE_KEY_SENTINEL');
    assert.equal(api.calls.stages.length, 1, 'no second staging request is sent');
    assert.equal(api.calls.commits.length, 1, 'no replacement or timed-out request is resent');
  } finally { dom.window.close(); }
});

test('partial save is immediately visible and stays honest while readback stalls', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const firstRead = deferred();
  let reads = 0, timeoutRead, stall = false;
  const api = dialogApi({ snapshot, commit: async request => ({
    ok: false, saved: true, serviceId: request.serviceId, credentialSaved: null,
    credentialState: 'credential-unconfirmed', revision: 'config-rev-2',
  }) });
  api.calls.readbackSignals = [];
  api.fetchProviderManagement = async ({ signal } = {}) => {
    if (!stall) return clone(snapshot);
    api.calls.readbackSignals.push(signal);
    if (++reads === 1) return firstRead.promise;
    return { ...clone(snapshot), revision: 'config-rev-2' };
  };
  const { window, card, saved, dom } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  const timer = window.setTimeout;
  try {
    await stageInlineFromPull(window, card, api);
    stall = true;
    window.setTimeout = (fn, ms, ...args) => {
      if (ms === 15000) { timeoutRead = fn; return 0; }
      return timer(fn, ms, ...args);
    };
    const save = card.querySelector('.pm-dialog-actions .pm-primary');
    const banner = () => card.querySelector('.pm-status-banner')?.textContent || '';
    save.click();
    assert.ok(await waitFor(() => reads === 1));
    assert.match(banner(), /配置已保存，凭据结果待确认/);
    assert.equal(saved.length, 1, 'configuration success is published without waiting for credential readback');
    assert.equal(card.hasAttribute('aria-busy'), false, 'a GET is not a pending save');
    assert.equal(save.disabled, true, 'a second save requires a new readback');
    assert.equal(api.calls.commits.length, 1);
    assert.equal(typeof timeoutRead, 'function');
    timeoutRead(); await tick(20);
    assert.ok(api.calls.readbackSignals[0]?.aborted);
    assert.match(banner(), /配置已保存，凭据结果待确认/);
    assert.ok(findButton(card, '重新读取状态'));
    findButton(card, '重新读取状态').click();
    assert.ok(await waitFor(() => banner().includes('凭据结果仍未确认')));
    assert.equal(save.disabled, false);
    const afterRetry = banner();
    firstRead.resolve({ ...clone(snapshot), revision: 'stale-revision' }); await tick();
    assert.equal(banner(), afterRetry);
    assert.equal(api.calls.commits.length, 1);
    assert.equal(saved.length, 1);
  } finally { window.setTimeout = timer; dom.window.close(); }
});

test('config saved with an unconfirmed credential keeps the draft, blocks auto retry, and retries as update', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  let commits = 0;
  const api = dialogApi({ snapshot, commit: async request => {
    commits += 1;
    if (commits === 1) {
      return { ok: false, saved: true, serviceId: request.serviceId || 'example-ai', credentialSaved: null,
        credentialState: 'credential-unconfirmed', code: 'credential_unconfirmed',
        message: '配置已保存，凭据结果待确认。', revision: 'config-rev-2', sync: { state: 'idle', reason: null } };
    }
    return { ok: true, saved: true, serviceId: 'example-ai', credentialSaved: true, credentialState: 'saved',
      sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'config-rev-3' };
  } });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => card.querySelector('.pm-status-banner')?.textContent.includes('配置已保存，凭据结果待确认'));
  assert.equal(window.document.getElementById('modal').hidden, false, 'the dialog must stay open');
  // 提交已经消费了暂存批准；状态文案不能继续声称「已暂存」。
  assert.ok(!card.querySelector('.pm-credential-status')?.textContent.includes('新密钥已就绪'),
    'a consumed stage must not remain advertised as staged');
  assert.equal(api.calls.commits.length, 1);
  // 不做任何操作，确认不会自动重发。
  await tick(80);
  assert.equal(api.calls.commits.length, 1, 'an unconfirmed credential must never be written automatically');
  // 重新读取状态仍是未确认（快照没有凭据证据）。
  findButton(card, '重新读取状态').click();
  await waitFor(() => card.querySelector('.pm-status-banner')?.textContent.includes('凭据结果仍未确认'));
  assert.equal(api.calls.commits.length, 1);
  // 明确重新配置并再次保存：commit 必须变成 update，并重新走 apply-staged。
  findButton(card, '重新配置凭据').click();
  await stageInlineFromPull(window, card, api, 'P5_REPLACEMENT_KEY');
  assert.equal(api.calls.stages.filter(request => request.mode === 'set').length, 2,
    'explicit reconfiguration stages a newly entered Key');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 2);
  assert.equal(api.calls.commits[1].action, 'update');
  assert.equal(api.calls.commits[1].serviceId, 'example-ai');
  assert.deepEqual(api.calls.commits[1].credentialAction, { type: 'apply-staged' });
  assert.equal(api.calls.drafts.at(-1).serviceId, 'example-ai');
});

test('storage-unqualified desktop explains native clear as a storage reason, not a web/bridge limitation', async () => {
  const snapshot = p5Snapshot();
  snapshot.capabilities.keyStaging = false;
  snapshot.capabilities.nativeCredentialPersistence = false;
  const service = plainService(snapshot);
  for (const target of [service, snapshot.services[0]]) {
    Object.assign(target, {
      credentialState: { state: 'saved', source: 'pi-credential' },
      authMode: 'pi-credential',
    });
  }
  const bridge = fakeCredentialBridge({ nativePersistence: false });
  const api = dialogApi({ snapshot });
  const { card } = openDialog({ snapshot, api, bridge, service });
  const clear = await waitFor(() => {
    const node = card.querySelector('.pm-clear-credential');
    return node?.title.includes('存储') ? node : null;
  });
  assert.ok(clear);
  assert.equal(clear.disabled, true);
  assert.ok(clear.title.includes('存储'), clear.title);
  assert.ok(!clear.title.includes('网页版'), 'the private bridge is connected; the real reason is storage qualification');
  assert.ok(card.querySelector('.pm-clear-note')?.textContent.includes('存储'));
});

test('a failed native clear is not reported as a successful save just because old credentials remain', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  // 服务原本有 Pi 本机凭据；清除失败后 auth.json 仍是这份旧凭据。
  for (const target of [service, snapshot.services[0]]) {
    Object.assign(target, {
      credentialState: { state: 'saved', source: 'pi-credential' },
      authMode: 'pi-credential',
    });
  }
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot, commit: async request => ({
    ok: false, saved: true, serviceId: request.serviceId || 'example-ai',
    credentialSaved: false, credentialState: 'saved-credential-error',
    code: 'native_write_failed', message: '配置已保存，凭据保存失败。',
    revision: 'config-rev-2', sync: { state: 'idle', reason: null },
  }) });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  const clear = await waitFor(() => {
    const node = card.querySelector('.pm-clear-credential');
    return node && node.disabled === false ? node : null;
  });
  assert.equal(clear.textContent, '清除本机凭据');
  clear.click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '保存时清除密钥').click();
  await waitFor(() => api.calls.stages.length === 1);
  assert.equal(api.calls.stages[0].mode, 'clear');
  assert.ok(!Object.hasOwn(api.calls.stages[0], 'input'), 'clear never sends Key material');
  assert.ok(await waitFor(() => card.querySelector('.pm-credential-status')?.textContent.includes('保存后清除密钥')));
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  const bannerText = () => card.querySelector('.pm-status-banner')?.textContent || '';
  await waitFor(() => bannerText().includes('配置已保存，但凭据清除失败'));
  assert.ok(bannerText().includes('本次清除没有完成'), 'the still-saved old credential must be described as an unfinished clear');
  assert.ok(!card.textContent.includes('配置与凭据均已保存'), 'a failed clear must never be presented as credential success');
  assert.ok(![...card.querySelectorAll('.pm-status-banner')].some(node => /已暂存|已放弃暂存/.test(node.textContent)),
    'the stale staged banner must not survive a failed save');
  findButton(card, '重新读取状态').click();
  await waitFor(() => bannerText().includes('没有凭据写入成功的回执'));
  assert.ok(bannerText().includes('本次清除没有完成'), 'a freshly read old credential still must not confirm the clear');
  findButton(card, '重新清除凭据').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '保存时清除密钥').click();
  await waitFor(() => api.calls.stages.length === 2);
  assert.equal(api.calls.stages[1].mode, 'clear', 'the retry must stage a fresh clear intent');
  assert.equal(bridge.calls.open.length, 0);
});

test('unqualified storage preserves SDK staging and ordinary config save with visible storage details', async () => {
  const snapshot = p5Snapshot(value => {
    value.capabilities.keyStaging = false;
    value.capabilities.nativeCredentialPersistence = false;
  });
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge({ nativePersistence: false });
  const api = dialogApi({ snapshot });
  const { card } = openDialog({ snapshot, api, bridge, service });
  const input = await waitFor(() => {
    const node = card.querySelector('[data-provider-api-key]');
    return node && !node.disabled ? node : null;
  });
  assert.ok(input, 'the credential row must stay visible so the reason is discoverable');
  assert.equal(input.disabled, false, 'SDK staging does not require a qualified persistent store');
  assert.equal(input.title, '');
  assert.equal(input.getAttribute('type'), 'password');
  assert.ok(card.querySelector('details#pmCredentialNote'), 'storage details stay available without blocking SDK staging');
  assert.match(card.querySelector('.pm-credential-problem').textContent, /存储权限/);
  assert.doesNotMatch(card.querySelector('.pm-credential-status').textContent, /SDK|PI_GUI|私有凭据桥/, 'normal credential status stays concise');
  assert.equal(input.value, '');
  assert.equal(api.calls.stages.length, 0);
  assert.equal(bridge.calls.open.length, 0);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'keep' },
    'non-secret configuration must remain editable when native storage is unqualified');
});

test('discarding an inline staged key forgets its old credential target before the next config save', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const discarded = deferred();
  const api = dialogApi({ snapshot, stageCredential: request => request.mode === 'discard'
    ? discarded.promise : { ok: true, credentialState: 'staged' } });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  const before = api.calls.drafts.length;
  findButton(card, '取消输入').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '取消输入').click();
  await waitFor(() => api.calls.stages.some(request => request.mode === 'discard'));
  assert.equal(card.querySelector('[data-provider-api-key]').disabled, true);
  discarded.resolve({ ok: true, credentialState: 'none' });
  await waitFor(() => !card.querySelector('.pm-discard-stage'));
  assert.equal(card.querySelector('[data-provider-api-key]').value, '');
  assert.equal(card.querySelector('[data-provider-api-key]').disabled, false);
  assert.equal(bridge.calls.closeDraft.length, 1, 'restoring the original auth mode revokes the previous target');
  assert.equal(bridge.calls.closeDraft[0].draftId, 'p5-draft');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  assert.equal(api.calls.drafts.length, before + 1, 'saving creates a new non-secret draft after restoring the original auth mode');
  assert.equal(api.calls.drafts.at(-1).draftId, undefined, 'the discarded credential target must not be reused');
  assert.equal(api.calls.drafts.at(-1).expectedDraftRevision, undefined);
  assert.equal(bridge.calls.closeDraft.length, 2, 'confirmed save also closes its newly prepared draft');
  assert.deepEqual(api.calls.stages.at(-1), { requestId: api.calls.stages.at(-1).requestId,
    draftId: 'p5-draft', draftRevision: api.calls.stages[0].draftRevision, mode: 'discard' });
  assert.equal(api.calls.commits[0].draftId, 'p5-draft');
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'keep' });
});

test('cancelling inline input clears the local value without staging or committing it', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  const input = await enterInlineKey(window, card);
  findButton(card, '取消输入').click();
  await tick(30);
  assert.equal(input.value, '');
  assert.equal(api.calls.stages.length, 0);
  assert.equal(api.calls.drafts.length, 0);
  assert.equal(api.calls.commits.length, 0);
  assert.equal(bridge.calls.open.length, 0);
  assert.equal(card.querySelector('.pm-credential-status').textContent, '未配置凭据');
  assert.equal(card.querySelector('.pm-discard-stage'), null);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'keep' });
  assert.equal(window.document.getElementById('modal').hidden, true);
});

test('closing the dialog revokes the staged draft', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  findButton(card, '取消').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '放弃更改').click();
  await waitFor(() => bridge.calls.closeDraft.length === 1);
  assert.equal(bridge.calls.closeDraft[0].draftId, 'p5-draft');
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  assert.equal(api.calls.commits.length, 0);
});

test('whitespace in an empty environment reference preserves the current key and its approval', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge: fakeCredentialBridge(), service });
  await stageInlineFromPull(window, card, api);
  const env = advancedField(card, '.pm-env-input');
  env.value = ' ';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  assert.equal(card.querySelector('[data-provider-api-key]').value, 'P5_INLINE_KEY_SENTINEL');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  assert.ok(await waitFor(() => api.calls.commits.length === 1));
  assert.equal(api.calls.stages.length, 1);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'apply-staged' });
});

test('changing the authentication target discards the staged approval', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  const env = advancedField(card, '.pm-env-input');
  env.value = '$OTHER_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  await waitFor(() => bridge.calls.closeDraft.length === 1);
  assert.equal(bridge.calls.closeDraft[0].draftId, 'p5-draft');
  await waitFor(() => card.querySelector('.pm-credential-status')?.textContent === '未配置凭据');
  assert.doesNotMatch(card.querySelector('[data-provider-api-key]').placeholder, /已暂存|•/);
  assert.equal(card.querySelector('.pm-discard-stage'), null);
  assert.ok(card.querySelector('.pm-status-banner')?.textContent.includes('请重新输入 API Key'));
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  assert.deepEqual(api.calls.commits[0].credentialAction, { type: 'env', reference: '$OTHER_KEY' });
  assert.equal(api.calls.commits[0].action, 'update');
});

test('a commit conflict revokes the stale staged draft before retry', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot, commit: async () => ({ ok: false, code: 'config_conflict',
    message: '供应商配置已变化，请重读后保存。' }) });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await stageInlineFromPull(window, card, api);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => bridge.calls.closeDraft.length === 1);
  assert.equal(bridge.calls.closeDraft[0].draftId, 'p5-draft');
  await waitFor(() => card.querySelector('.pm-credential-status')?.textContent === '未配置凭据');
  assert.equal(card.querySelector('.pm-discard-stage'), null, 'the stale stage must disappear from the UI');
  const banner = card.querySelector('.pm-status-banner');
  assert.ok(banner && banner.textContent.includes('配置'), 'the conflict must stay visible after discarding the stale stage');
});

/* ---------- 弹窗：内联凭据的异步生命周期（FIX-01） ---------- */

test('closing the dialog while the draft request is pending never submits the inline Key', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const late = deferred();
  api.saveProviderDraft = request => {
    api.calls.drafts.push(clone(request));
    return late.promise;
  };
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await enterInlineKey(window, card);
  card.querySelector('[data-refresh-models]').click();
  await waitFor(() => api.calls.drafts.length === 1);
  findButton(card, '取消').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '放弃更改').click();
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  // 草稿保存请求在弹窗关闭之后才返回：它只能被清理，不能转发已放弃的输入。
  late.resolve({ ok: true, draftId: 'late-after-close', draftRevision: 2, connectionRevision: 1,
    targetFingerprint: 'p5-target', credentialState: 'none', consentState: 'unapproved',
    cachedModels: [], sourceKind: 'none' });
  await waitFor(() => bridge.calls.closeDraft.some(call => call.draftId === 'late-after-close'));
  await tick(30);
  assert.equal(api.calls.stages.length, 0, 'a closed dialog must never submit its abandoned Key');
  assert.equal(bridge.calls.open.length, 0);
  assert.equal(api.calls.commits.length, 0);
});

test('changing the authentication target while the draft request is pending cannot revive the old handle', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const saveDraft = api.saveProviderDraft;
  const late = deferred();
  let first = true;
  api.saveProviderDraft = request => {
    if (!first) return saveDraft(request);
    first = false;
    api.calls.drafts.push(clone(request));
    return late.promise;
  };
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await enterInlineKey(window, card);
  card.querySelector('[data-refresh-models]').click();
  await waitFor(() => api.calls.drafts.length === 1);
  // 认证来源属于凭据目标的一部分；修改它必须让旧草稿响应过期。
  const env = advancedField(card, '.pm-env-input');
  env.value = '$OTHER_KEY';
  env.dispatchEvent(new card.ownerDocument.defaultView.Event('input', { bubbles: true }));
  backToConfiguration(card);
  late.resolve({ ok: true, draftId: 'late-old-target', draftRevision: 2, connectionRevision: 1,
    targetFingerprint: 'p5-target', credentialState: 'none', consentState: 'unapproved',
    cachedModels: [], sourceKind: 'none' });
  await waitFor(() => bridge.calls.closeDraft.some(call => call.draftId === 'late-old-target'));
  await tick(30);
  assert.equal(api.calls.stages.length, 0, 'the old target must not receive the abandoned Key');
  assert.equal(bridge.calls.open.length, 0);
  assert.equal(card.querySelector('[data-provider-api-key]').value, '', 'target changes clear the local input');
  // 下一次保存必须创建新草稿，不能把迟到的旧 draftId 复活。
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.drafts.length === 2);
  assert.equal(api.calls.drafts[1].draftId, undefined,
    'the stale server draft must not be reused after the target changed');
  await waitFor(() => api.calls.commits.length === 1);
});

test('a late draft cleanup never revokes the draft a newer dialog is using', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const { window } = dialogDom();
  window.piGuiDesktop = { providerCredentials: bridge };
  const apiA = dialogApi({ snapshot });
  const late = deferred();
  apiA.saveProviderDraft = request => {
    apiA.calls.drafts.push(clone(request));
    return late.promise;
  };
  window.openProviderDialog({ snapshot, api: apiA, mode: 'edit', service });
  const cardA = window.document.getElementById('modalCard');
  await enterInlineKey(window, cardA);
  cardA.querySelector('[data-refresh-models]').click();
  await waitFor(() => apiA.calls.drafts.length === 1);
  findButton(cardA, '取消').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '放弃更改').click();
  await waitFor(() => window.document.getElementById('modal').hidden === true);

  // 新弹窗先拿到同名的草稿标识并处于可用状态；旧响应不能撤销它。
  const apiB = dialogApi({ snapshot });
  window.openProviderDialog({ snapshot, api: apiB, mode: 'edit', service });
  const cardB = window.document.getElementById('modalCard');
  await stageInlineFromPull(window, cardB, apiB, 'P5_NEW_DIALOG_KEY');
  assert.equal(apiB.calls.drafts.length, 1);
  assert.equal(bridge.calls.open.length, 0);
  const before = bridge.calls.closeDraft.filter(call => call.draftId === 'p5-draft').length;
  late.resolve({ ok: true, draftId: 'p5-draft', draftRevision: 2, connectionRevision: 1,
    targetFingerprint: 'p5-target', credentialState: 'none', consentState: 'unapproved',
    cachedModels: [], sourceKind: 'none' });
  await tick(50);
  assert.equal(bridge.calls.closeDraft.filter(call => call.draftId === 'p5-draft').length, before,
    'the old dialog must not close the draft the new dialog is using');
  // 关闭新弹窗时该草稿才应被撤销，证明确实是新流程持有它。
  findButton(cardB, '取消').click();
  await waitFor(() => window.document.getElementById('confirmLayer').hidden === false);
  confirmButton(window, '放弃更改').click();
  await waitFor(() => bridge.calls.closeDraft.filter(call => call.draftId === 'p5-draft').length > before);
});

test('rapid explicit pulls submit the inline Key only once', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  await enterInlineKey(window, card);
  const pull = card.querySelector('[data-refresh-models]');
  pull.click();
  pull.click();
  assert.ok(await waitFor(() => card.querySelector('.pm-discard-stage') && !card.querySelector('[data-provider-api-key]').disabled));
  await tick(30);
  assert.equal(api.calls.stages.length, 1, 'inline staging has a single-flight gate');
  assert.equal(bridge.calls.open.length, 0);
});

test('a save response that arrives after the target changed is not shown as the new draft success', async () => {
  const snapshot = p5Snapshot();
  const service = plainService(snapshot);
  const bridge = fakeCredentialBridge();
  const commit = deferred();
  const api = dialogApi({ snapshot, commit: () => commit.promise });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  // 等弹窗完成初始化（草稿就绪）再点保存；否则点击落在 loading 壳上会被忽略。
  await waitFor(() => {
    const node = card.querySelector('[data-provider-api-key]');
    return node && node.disabled === false ? node : null;
  });
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  const env = advancedField(card, '.pm-env-input');
  env.value = '$OTHER_KEY';
  env.dispatchEvent(new card.ownerDocument.defaultView.Event('input', { bubbles: true }));
  backToConfiguration(card);
  commit.resolve({ ok: true, serviceId: 'example-ai', saved: true, credentialSaved: null,
    credentialState: 'saved', sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'config-rev-2' });
  await waitFor(() => card.querySelector('.pm-status-banner')?.textContent.includes('保存结果未应用到当前草稿'));
  assert.equal(window.document.getElementById('modal').hidden, false,
    'the stale success must not close the dialog as if the new target was saved');
  assert.ok(!card.textContent.includes('服务已保存'), 'the old commit must not be reported as the current success');
});

test('disposing the credential controller ignores a late probe and never invokes a window API', async () => {
  const { createCredentialController } = await import('../public/provider-management/credentials.js');
  let resolveStatus, statusCalls = 0, events = 0;
  const controller = createCredentialController({ bridge: {
    status() { statusCalls++; return new Promise(resolve => { resolveStatus = resolve; }); },
  } });
  controller.subscribe(() => events++);
  const first = controller.probe(), second = controller.probe();
  assert.equal(statusCalls, 1, 'concurrent capability requests share one probe');
  controller.dispose();
  resolveStatus({ ok: true, epoch: 'fixture', stagingEnabled: true, sdkQualified: true, keyStaging: true, nativePersistence: true });
  await first; await second;
  assert.equal(events, 0, 'disposed probes do not publish a late capability');
  assert.equal(controller.getState().keyStaging, false);
  await controller.probe();
  assert.equal(statusCalls, 1, 'a disposed controller cannot probe again');
  assert.equal(controller.open, undefined);
  assert.equal(controller.cancel, undefined);
});

test('credential controller recovers after probe failure and forwards only a draft identity for cleanup', async () => {
  const { createCredentialController } = await import('../public/provider-management/credentials.js');
  const closed = [];
  let calls = 0;
  const controller = createCredentialController({ bridge: {
    status: async () => ++calls === 1 ? { ok: false } : { ok: true, epoch: 'fixture', stagingEnabled: true,
      sdkQualified: true, keyStaging: true, nativePersistence: false, reason: 'storage_unqualified' },
    closeDraft: async request => { closed.push(request); return { ok: true }; },
  } });
  await controller.probe();
  assert.equal(controller.getState().available, false);
  await controller.probe();
  assert.equal(controller.getState().available, true);
  assert.equal(controller.getState().keyStaging, true, 'memory staging recovers without persistent ACL qualification');
  assert.equal(controller.getState().nativePersistence, false);
  assert.deepEqual(await controller.closeDraft('draft-fixture'), { ok: true });
  assert.deepEqual(closed, [{ draftId: 'draft-fixture' }]);
  assert.equal((await controller.closeDraft('')).code, 'unsupported');
  assert.equal(closed.length, 1);
  controller.dispose();
});

/* ---------- 弹窗：发现 ---------- */

test('one explicit pull merges candidates and saves only the selected model', async () => {
  const snapshot = p5Snapshot();
  const api = dialogApi({
    snapshot,
    authorize: async () => ({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 }),
    operation: async () => {
      const request = api.calls.discover.at(-1);
      return { ok: true, state: 'success', result: {
        models: [{ modelId: 'remote-fresh', configSource: 'remote', effectiveValues: { name: 'Fresh Remote' } }],
        sourceKind: 'remote', dialogGeneration: request.dialogGeneration,
        requestSeq: request.requestSeq, connectionRevision: 1,
      } };
    },
    commit: async request => ({ ok: true, serviceId: request.serviceId || 'example-ai', saved: true,
      credentialSaved: null, credentialState: 'saved', sync: { state: 'idle', reason: null }, revision: 'config-rev-2' }),
  });
  const { window, card } = openDialog({ snapshot, api });
  await waitFor(() => card.querySelector('[data-refresh-models]'));
  card.querySelector('[data-refresh-models]').click();
  await waitFor(() => api.calls.discover.length === 1, 6000);
  await waitFor(() => card.querySelector('[data-model-row="remote-fresh"]'), 6000);
  assert.equal(api.calls.authorize.length, 0);
  assert.equal(api.calls.discover[0].confirm, true);
  assert.equal(api.calls.discover[0].consentId, undefined);
  const row = card.querySelector('[data-model-row="remote-fresh"]');
  assert.ok(row.querySelector('.pm-model-source').textContent.includes('远端候选'));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast'],
    'discovery must not change the user selection');
  const checkbox = card.querySelector('[data-model-check="remote-fresh"]');
  checkbox.checked = true;
  checkbox.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast', 'remote-fresh']);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await waitFor(() => api.calls.commits.length === 1);
  const payload = api.calls.drafts.at(-1).draft;
  assert.ok(payload.selectedModelIds.includes('remote-fresh'));
  assert.ok(payload.modelPatches.some(patch => patch.modelId === 'remote-fresh' && patch.operation === 'upsert'),
    'a selected remote candidate must be written as an upsert');
  assert.equal(api.calls.commits[0].action, 'update');
  assert.equal(window.document.getElementById('modal').hidden, true);
});

test('leaving setup cancels its in-flight directory request without creating an authorization', async () => {
  const snapshot = p5Snapshot();
  const late = deferred();
  const api = dialogApi({ snapshot, operation: () => late.promise });
  const { card } = openDialog({ snapshot, api });
  await waitFor(() => card.querySelector('[data-refresh-models]'));
  card.querySelector('[data-refresh-models]').click();
  await waitFor(() => api.calls.operations.length === 1, 6000);
  assert.equal(api.calls.authorize.length, 0);
  assert.equal(api.calls.discover[0].confirm, true);
  card.querySelector('.pm-advanced-entry').click();
  await waitFor(() => api.calls.cancels.length === 1);
  assert.equal(api.calls.cancels[0].id, 'discover-op-1');
  late.resolve({ ok: true, state: 'success', result: { models: [{ modelId: 'late-secret-target' }] } });
  await tick(20);
  backToConfiguration(card);
  assert.equal(card.querySelector('[data-model-row="late-secret-target"]'), null);
});

test('dialog polls operations through its production API wiring', async () => {
  const snapshot = p5Snapshot();
  const { dom, window } = dialogDom();
  const calls = [];
  let discoverRequest = null;
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const route = String(url).split('?')[0].replace(/^.*\/api\/provider-management/, '');
    calls.push({ method, route });
    const reply = value => ({ status: 200, ok: true, json: async () => value });
    if (method === 'POST' && route === '/drafts') {
      return reply({ ok: true, draftId: 'p5-draft', draftRevision: 2, connectionRevision: 1,
        targetFingerprint: 'p5-target', credentialState: 'none', consentState: 'unapproved',
        cachedModels: [], sourceKind: 'none' });
    }
    if (method === 'POST' && route === '/discovery-authorizations') {
      return reply({ ok: true, consentId: 'consent-1', expiresAt: Date.now() + 60_000 });
    }
    if (method === 'POST' && route === '/discover') {
      discoverRequest = JSON.parse(options.body);
      return reply({ ok: true, operationId: 'op-1' });
    }
    if (method === 'GET' && route === '/operations/op-1') {
      return reply({ ok: true, state: 'success', result: {
        models: [{ modelId: 'remote-wired', configSource: 'remote', effectiveValues: { name: 'Wired Remote' } }],
        sourceKind: 'remote', dialogGeneration: discoverRequest.dialogGeneration,
        requestSeq: discoverRequest.requestSeq, connectionRevision: discoverRequest.connectionRevision,
      } });
    }
    return reply({ ok: false, code: 'not_found' });
  };
  // 不注入 api：这里要验证的是弹窗默认接线，而不是测试替身自己实现了轮询。
  window.openProviderDialog({ snapshot, mode: 'edit', service: snapshot.services[0] });
  const card = window.document.getElementById('modalCard');
  await waitFor(() => card.querySelector('[data-refresh-models]'));
  card.querySelector('[data-refresh-models]').click();
  const row = await waitFor(() => card.querySelector('[data-model-row="remote-wired"]'), 6000);
  assert.ok(row, 'the dialog must poll /operations through the production API map');
  assert.ok(calls.some(call => call.method === 'GET' && call.route === '/operations/op-1'),
    'the poll request must reach the management operation endpoint');
  dom.window.close();
});

test('draft projection exposes a consent only while its binding is current', async () => {
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const { createProviderManagementDiscovery } = await import('../server/provider-management-discovery.js');
  const now = Date.now();
  const draft = {
    draftId: 'draft-1', draftRevision: 2, connectionRevision: 1, providerId: 'example',
    authMode: 'pi-credential', connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' },
  };
  const consentStore = createDiscoveryConsentStore({ strict: true, now: () => now });
  const issued = consentStore.issue({ ...draft, api: 'openai-completions', credentialSource: 'staged',
    credentialRevision: 'credential-rev-1', workerEpoch: 'worker-1', rememberTarget: false, loopback: false });
  assert.equal(issued.ok, true);
  const discovery = createProviderManagementDiscovery({
    draftLookup: id => id === draft.draftId ? draft : null,
    consentStore,
    nativeCurrent: () => true,
    verifyNative: async () => true,
  });
  const projected = await discovery.projectDraft({ ok: true, draftId: draft.draftId, draftRevision: 2 });
  assert.equal(projected.consentId, issued.consentId);
  assert.equal(projected.consentExpiresAt, issued.expiresAt);
  assert.equal(projected.consentState, 'authorized-idle');
  const stale = await discovery.projectDraft({ ok: true, draftId: draft.draftId, draftRevision: 1 });
  assert.equal(stale.consentId, undefined, 'a stale draft revision must not receive the consent handle');
  const unverified = createProviderManagementDiscovery({
    draftLookup: id => id === draft.draftId ? draft : null,
    consentStore,
    nativeCurrent: () => true,
    verifyNative: async () => false,
  });
  const hidden = await unverified.projectDraft({ ok: true, draftId: draft.draftId, draftRevision: 2 });
  assert.equal(hidden.consentId, undefined, 'an unverified native stage must not be projected as authorized');
});

test('capabilities advertise only the discovery modes the backend actually wires', async () => {
  const { providerManagementCapabilities } = await import('../public/provider-management/contract.js');
  const wired = providerManagementCapabilities({ discoveryModes: ['environment', 'pi-credential', 'bogus'] });
  assert.deepEqual(wired.discoveryModes, ['environment', 'pi-credential']);
  assert.equal(wired.reasons.discoveryModes, null);
  const unwired = providerManagementCapabilities({});
  assert.deepEqual(unwired.discoveryModes, []);
  assert.equal(unwired.reasons.discoveryModes, 'discovery_transport_pending');
});

test('subscription services keep the Pi login path and never show a key entry', async t => {
  const snapshot = p5Snapshot();
  const service = snapshot.services.find(item => item.authMode === 'oauth');
  const bridge = fakeCredentialBridge();
  const api = dialogApi({ snapshot });
  const { window, card } = openDialog({ snapshot, api, bridge, service });
  t.after(() => window.close());
  assert.ok(await waitFor(() => card.matches('.pm-account-dialog')), 'existing subscriptions open account management');
  assert.equal(card.querySelector('.pm-dialog-title')?.textContent, `管理 ${service.displayName} 账户`);
  assert.equal(card.dataset.accountProvider, service.providerId, 'account identity remains the Pi provider slot');
  assert.ok(card.querySelector('[data-account-action="login"]'), 'the targeted Pi sign-in path remains available');
  assert.ok(card.querySelector('[data-account-action="logout"]'));
  assert.equal(card.matches('.pm-oauth-dialog'), false, 'opening an existing account does not start another login');
  assert.equal(card.querySelector('[data-credential-trigger]'), null);
  assert.equal(card.querySelector('[data-provider-api-key]'), null);
  await tick(20);
  assert.equal(bridge.calls.open.length, 0);
  assert.equal(api.calls.drafts.length, 0);
  assert.equal(api.calls.commits.length, 0);
});

/* ---------- 页面：Runtime 同步 ---------- */

test('provider page shows per-runtime sync facts and re-verifies through a read-only 202 operation', async () => {
  const snapshot = p5Snapshot(value => {
    value.sync = { state: 'pending', reason: 'runtime_sync_pending', runtimes: [
      { id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' },
    ] };
  });
  const { window, calls } = openPage({ snapshot });
  const banner = await waitFor(() => window.document.querySelector('.pm-sync-banner'));
  assert.ok(banner);
  assert.equal(banner.dataset.syncState, 'pending');
  assert.ok(banner.textContent.includes('Runtime runtime-a'));
  assert.ok(banner.textContent.includes('待同步'));
  const retry = banner.querySelector('.pm-sync-retry');
  assert.ok(retry);
  retry.click();
  retry.click();
  const applied = await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="applied"]'));
  assert.ok(applied, 'the page must render the applied facts returned by P3-C');
  assert.ok(applied.textContent.includes('已生效'));
  assert.equal(calls.sync.length, 1, 'a double click must produce exactly one /sync operation');
  assert.equal(calls.sync[0].revision, 'config-rev-1');
  assert.ok(calls.sync[0].requestId);
  assert.ok(calls.operations.length >= 1);
  assert.equal(window.document.getElementById('modal').hidden, false);
});

test('a sync verification that finishes after the page closes cannot touch the reopened page', async () => {
  const snapshot = p5Snapshot(value => {
    value.sync = { state: 'pending', reason: 'runtime_sync_pending', runtimes: [
      { id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' },
    ] };
  });
  const reply = value => ({ status: 200, json: async () => value });
  const firstSync = deferred();
  let syncCalls = 0;
  let mode = 'first';
  const applied = { state: 'applied', reason: null,
    runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'applied', reason: null }] };
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      if (target.endsWith('/sync')) {
        syncCalls += 1;
        if (mode === 'first') return firstSync.promise;
        snapshot.sync = clone(applied);
        return { status: 202, json: async () => ({ ok: true, operationId: 'sync-new',
          sync: { state: 'pending', reason: 'runtime_sync_pending', runtimes: applied.runtimes } }) };
      }
      if (target.includes('/operations/')) {
        return reply({ ok: true, state: 'success', result: { sync: clone(applied) } });
      }
      return reply(clone(snapshot));
    }
    if (target.includes('/api/providers')) return reply({ ok: true, path: 'fixture', revision: 7, providers: {}, keyStates: {} });
    if (target.includes('/api/provider-auth')) return reply({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } });
    assert.fail(`unexpected fetch ${target}`);
  };
  const { window } = openPage({ snapshot, fetchImpl });
  const banner = await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="pending"]'));
  banner.querySelector('.pm-sync-retry').click();
  await waitFor(() => syncCalls === 1);
  // 关闭设置页，再重新打开；旧请求此时仍未返回。
  [...window.document.querySelectorAll('.modal-actions button')]
    .find(node => node.textContent === '关闭').click();
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  mode = 'second';
  window.openProvidersPanel();
  await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="pending"]'));
  firstSync.resolve({ status: 202, json: async () => ({ ok: true, operationId: 'sync-old',
    sync: { state: 'pending', reason: 'runtime_sync_pending' } }) });
  await tick(80);
  const reopened = window.document.querySelector('.pm-sync-banner');
  assert.equal(reopened.dataset.syncState, 'pending',
    'the old controller must not paint applied facts onto the reopened page');
  assert.ok(!reopened.textContent.includes('已生效'));
  // 新页面自己的「重新核验」必须还能发起，且只发一次。
  reopened.querySelector('.pm-sync-retry').click();
  await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="applied"]'));
  assert.equal(syncCalls, 2, 'the reopened page must start a fresh verification');
});

test('a sync result for an older revision is not shown as applied on the new configuration', async () => {
  const snapshot = p5Snapshot(value => {
    value.sync = { state: 'pending', reason: 'runtime_sync_pending', runtimes: [
      { id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' },
    ] };
  });
  const reply = value => ({ status: 200, json: async () => value });
  const syncResult = deferred();
  let operationResult = null;
  let revision = 'config-rev-1';
  let syncCalls = 0;
  let operationCalls = 0;
  let managementGets = 0;
  const applied = { state: 'applied', reason: null,
    runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'applied', reason: null }] };
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      if (target.endsWith('/sync')) {
        syncCalls += 1;
        return syncResult.promise;
      }
      if (target.includes('/operations/')) {
        operationCalls += 1;
        return new Promise(resolve => { operationResult = () => resolve(reply({ ok: true, state: 'success', result: { sync: clone(applied) } })); });
      }
      managementGets += 1;
      return reply({ ...clone(snapshot), revision });
    }
    if (target.includes('/api/providers')) return reply({ ok: true, path: 'fixture', revision: 7, providers: {}, keyStates: {} });
    if (target.includes('/api/provider-auth')) return reply({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } });
    assert.fail(`unexpected fetch ${target}`);
  };
  const { window } = openPage({ snapshot, fetchImpl });
  const banner = await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="pending"]'));
  banner.querySelector('.pm-sync-retry').click();
  await waitFor(() => syncCalls === 1);
  // 核验期间配置被另一个保存推进到新 revision；旧操作的 202 仍会返回并轮询。
  revision = 'config-rev-2';
  syncResult.resolve({ status: 202, json: async () => ({ ok: true, operationId: 'sync-old',
    sync: { state: 'pending', reason: 'runtime_sync_pending' } }) });
  assert.ok(await waitFor(() => operationCalls === 1 && operationResult, 6000),
    'the old operation must reach its poll before the revision assertion');
  const getsBefore = managementGets;
  operationResult();
  await waitFor(() => managementGets > getsBefore, 6000);
  await tick(20);
  const current = window.document.querySelector('.pm-sync-banner');
  assert.equal(current.dataset.syncState, 'pending',
    'applied facts from the old revision must not be attributed to the new configuration');
  assert.ok(!current.textContent.includes('已生效'));
});

test('a sync failure from an older revision is not reported on the new configuration', async () => {
  const snapshot = p5Snapshot(value => {
    value.sync = { state: 'pending', reason: 'runtime_sync_pending', runtimes: [
      { id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' },
    ] };
  });
  const reply = value => ({ status: 200, json: async () => value });
  const syncResult = deferred();
  let revision = 'config-rev-1';
  let syncCalls = 0;
  let managementGets = 0;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      if (target.endsWith('/sync')) {
        syncCalls += 1;
        return syncResult.promise;
      }
      if (target.includes('/operations/')) return reply({ ok: false, code: 'not_found' });
      managementGets += 1;
      return reply({ ...clone(snapshot), revision });
    }
    if (target.includes('/api/providers')) return reply({ ok: true, path: 'fixture', revision: 7, providers: {}, keyStates: {} });
    if (target.includes('/api/provider-auth')) return reply({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } });
    assert.fail(`unexpected fetch ${target}`);
  };
  const { window } = openPage({ snapshot, fetchImpl });
  const banner = await waitFor(() => window.document.querySelector('.pm-sync-banner[data-sync-state="pending"]'));
  banner.querySelector('.pm-sync-retry').click();
  await waitFor(() => syncCalls === 1);
  const getsBefore = managementGets;
  // 核验期间配置推进到新 revision；旧请求随后以网络失败结束。
  revision = 'config-rev-2';
  syncResult.resolve(reply({ ok: false, network: true, code: 'network_failed', message: '网络请求失败' }));
  // verifySync 无论是否误报，都会先重读快照；等这次读取发生后，旧结果的通知
  // 已经有机会出现，再断言新页面没有被旧 revision 的错误污染。
  assert.ok(await waitFor(() => managementGets > getsBefore, 6000),
    'the old verification must finish its snapshot refresh');
  await tick(20);
  assert.ok(!window.document.getElementById('toasts').textContent.includes('网络请求失败'),
    'an old revision failure must not be toasted against the new configuration');
  assert.equal(window.document.querySelector('.pm-sync-banner').dataset.syncState, 'pending');
});

test('an old page close callback cannot stop the reopened page sync controller', async () => {
  const snapshot = p5Snapshot(value => {
    value.sync = { state: 'pending', reason: 'runtime_sync_pending', runtimes: [
      { id: 'runtime-a', kind: 'runtime', state: 'pending', reason: 'runtime_sync_pending' },
    ] };
  });
  const reply = value => ({ status: 200, json: async () => value });
  const syncResult = deferred();
  let syncCalls = 0;
  const applied = { state: 'applied', reason: null,
    runtimes: [{ id: 'runtime-a', kind: 'runtime', state: 'applied', reason: null }] };
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      if (target.endsWith('/sync')) {
        syncCalls += 1;
        // 服务端只读核验后，下一次快照会带上 applied 事实。
        snapshot.sync = clone(applied);
        return syncResult.promise;
      }
      if (target.includes('/operations/')) {
        return reply({ ok: true, state: 'success', result: { sync: clone(applied) } });
      }
      return reply(clone(snapshot));
    }
    if (target.includes('/api/providers')) return reply({ ok: true, path: 'fixture', revision: 7, providers: {}, keyStates: {} });
    if (target.includes('/api/provider-auth')) return reply({ ok: true, capability: { sdkAvailable: false }, providers: [], flow: null, sync: { state: 'idle' } });
    assert.fail(`unexpected fetch ${target}`);
  };
  const { window } = openPage({ snapshot, fetchImpl });
  // 第一页用默认模态打开；等它加载完成，确保第二页打开时它仍是「旧页面」。
  await waitFor(() => window.document.querySelector('#modal .pm-service-row[data-service-id="example-ai"]'));
  const present = (render, onClose) => {
    const card = window.document.createElement('div');
    card.className = 'pm-settings-page reopened-page';
    window.document.body.appendChild(card);
    const close = () => { card.remove(); onClose(); };
    render(card, close);
  };
  window.openProvidersPanel({ present });
  const banner = await waitFor(() => window.document.querySelector('.reopened-page .pm-sync-banner[data-sync-state="pending"]'));
  banner.querySelector('.pm-sync-retry').click();
  await waitFor(() => syncCalls === 1);
  // 新页面已经发起核验后，旧页面才真正关闭：旧关闭回调不能停掉新控制器。
  const closeOld = [...window.document.querySelectorAll('#modal .modal-actions button')]
    .find(node => node.textContent === '关闭');
  assert.ok(closeOld);
  closeOld.click();
  await waitFor(() => window.document.getElementById('modal').hidden === true);
  syncResult.resolve({ status: 202, json: async () => ({ ok: true, operationId: 'sync-reopened',
    sync: { state: 'pending', reason: 'runtime_sync_pending' } }) });
  const appliedBanner = await waitFor(
    () => window.document.querySelector('.reopened-page .pm-sync-banner[data-sync-state="applied"]'), 6000);
  assert.ok(appliedBanner, 'the reopened page controller must survive the old page close callback');
  assert.equal(syncCalls, 1, 'the reopened page must keep its single verification request');
});

test('adding a service waits for the panel first load instead of reusing an older snapshot', async () => {
  const snapshot = p5Snapshot();
  const gate = deferred();
  let opened = false;
  let held = true;
  const { window, calls } = openPage({ snapshot, fetchImpl: async (url, options, fallback) => {
    const target = String(url);
    if (held && target.includes('/api/provider-management') && !target.endsWith('/sync')) {
      await gate.promise;
    }
    return fallback(url, options);
  } });
  // 首屏快照仍在等待；此刻点“添加服务”必须等它完成，不能自己再拉一份旧快照。
  window.openAddProvider({ present: () => { opened = true; } });
  await tick(50);
  assert.equal(opened, false, 'the add dialog must wait for the in-flight snapshot');
  assert.equal(calls.managementGets.length, 0, 'the pending snapshot is still the only request');
  held = false;
  gate.resolve();
  await waitFor(() => opened);
  assert.equal(opened, true);
  assert.equal(calls.managementGets.length, 1, 'openAddProvider must reuse the settled snapshot');
});

test('OAuth services do not offer the discovery connection test', async () => {
  const snapshot = p5Snapshot();
  const { window } = openPage({ snapshot });
  const oauthRow = await waitFor(() => window.document.querySelector('.pm-service-row[data-service-id="openai"]'));
  const oauthTest = oauthRow.querySelector('[data-service-action="测试连接"]');
  assert.ok(oauthTest);
  assert.equal(oauthTest.disabled, true, 'the test entry must not route OAuth services into the login view');
  assert.ok(oauthTest.title.includes('OAuth'));
  const envRow = window.document.querySelector('.pm-service-row[data-service-id="example-ai"]');
  const envTest = envRow.querySelector('[data-service-action="测试连接"]');
  assert.equal(envTest.disabled, false, 'non-OAuth services keep the wired discovery test');
});

test('management-disabled pages keep the legacy provider list without sync or credential affordances', async () => {
  const { window, calls } = openPage({
    management: { status: 422, body: { ok: false, code: 'unsupported' } },
  });
  await waitFor(() => window.document.querySelector('.providers')?.textContent.includes('example'));
  assert.equal(window.piGuiDesktop, undefined);
  assert.equal(window.document.querySelector('.pm-sync-banner'), null);
  assert.equal(window.document.querySelector('[data-sync-state]'), null);
  assert.equal(window.document.querySelector('[data-credential-trigger]'), null);
  assert.ok(window.document.querySelector('.pm-page-status')?.textContent.includes('管理接口未启用'));
  assert.equal(calls.sync.length, 0);
  assert.ok(calls.legacy.length >= 1);
});

test('environment authorization failure stays retryable and recovers after the variable is provided', async () => {
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  let missing = true;
  let pulls = 0;
  const api = {
    discoverProviderModels: async () => {
      pulls += 1;
      if (missing) return { ok: false, code: 'environment_missing', message: '后端进程缺少该供应商所需的环境变量（或取值不可用）。', fieldErrors: { environmentReference: 'invalid' } };
      return { ok: true, operationId: 'op-1' };
    },
    fetchProviderOperation: async () => ({ ok: true, state: 'success', kind: 'discover', result: {
      models: [{ modelId: 'm1', configSource: 'remote', effectiveValues: {} }], sourceKind: 'remote',
      dialogGeneration: 1, requestSeq: 1, connectionRevision: 1 } }),
    cancelProviderOperation: async () => ({ ok: true }),
  };
  const controller = createDiscoveryController({
    api, supported: true, debounceMs: 1, pollIntervalMs: 1, operationTimeoutMs: 2000,
    ensureDraft: async () => ({ ok: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'fp-1' }),
  });
  controller.configure({ supported: true, draftId: 'draft-1', draftRevision: 1, connectionRevision: 1,
    targetFingerprint: 'fp-1', authMode: 'environment', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true, force: true });
  let state = controller.getState();
  assert.equal(state.status, 'error-stale', 'missing environment is a recoverable pull failure');
  assert.match(state.reason, /环境变量/);
  assert.equal(pulls, 1);
  missing = false;
  await controller.refresh({ immediate: true, force: true });
  state = controller.getState();
  assert.equal(pulls, 2);
  assert.equal(state.consentId, null, 'pull confirmation grants only that request');
  assert.notEqual(state.status, 'unsupported');
  controller.dispose();
});
