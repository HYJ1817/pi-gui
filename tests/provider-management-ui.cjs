'use strict';

/* P4 前端验收：纯状态/可见性 + jsdom 中的真实模块交互。
 * 真实布局由 Electron 截图验收；这里盯住状态与数据合同。 */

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

function boot({
  fullApp = false,
  fetchImpl,
  snapshot: snapshotOverride = null,
  legacyData: legacyOverride = null,
  managementReply: managementOverride = null,
  legacyDelete: legacyDeleteOverride = null,
  restart: restartOverride = null,
  authReply = null,
} = {}) {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  const { window } = dom;
  const snapshot = clone(snapshotOverride || fixture.live.snapshot);
  // The persisted scenario predates the backend's paired freshness DTO. Treat
  // an omitted field as an explicitly fresh fixture baseline; individual tests
  // can still set either/top-level field false or null for negative cases.
  if (!Object.hasOwn(snapshot, 'readbackFresh')) snapshot.readbackFresh = true;
  if (snapshot.auth && !Object.hasOwn(snapshot.auth, 'readbackFresh')) snapshot.auth.readbackFresh = snapshot.readbackFresh;
  const legacyData = clone(legacyOverride || {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'fast' }] } },
    keyStates: { 'example-ai': { ok: false, note: '环境变量 EXAMPLE_KEY 没有设置' } },
  });
  // 每个字段都可变：竞态用例要在同一个页面里让下一次探测换结果。
  // 默认管理关闭按真实后端形状返回 422，而不是把 unsupported 包在 200 里。
  const disabledShape = snapshot && snapshot.ok === false && snapshot.code === 'unsupported';
  const managementReply = managementOverride || { status: disabledShape ? 422 : 200, body: snapshot, network: false, malformed: false };
  const legacyDeleteReply = legacyDeleteOverride || { status: 200, body: { ok: true } };
  const restartReply = restartOverride || { status: 200, body: { ok: true } };
  const calls = { drafts: [], commits: [], credentialStages: [], discovery: [], authorize: [], test: [], legacy: [], legacyPosts: [], legacyDeletes: [], managementGets: [], restart: [], auth: [] };
  const api = {
    fetchProviderManagement: async () => snapshot,
    fetchProviderServiceCache: async () => ({ ok: true, sourceKind: 'none', cachedModels: [] }),
    saveProviderDraft: async request => {
      calls.drafts.push(clone(request));
      return { ok: true, draftId: 'fixture-draft', draftRevision: 2, revision: snapshot.revision };
    },
    commitProviderDraft: async request => {
      calls.commits.push(clone(request));
      return { ok: true, serviceId: request.serviceId || 'new-service', saved: true, credentialSaved: null, credentialState: 'saved', sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'config-rev-next' };
    },
    stageProviderCredential: async request => {
      calls.credentialStages.push(clone(request));
      return { ok: true, credentialState: request.mode === 'clear' ? 'clear-staged' : 'staged' };
    },
    authorizeProviderDiscovery: async request => { calls.authorize.push(clone(request)); return { ok: false, code: 'unsupported' }; },
    revokeProviderDiscovery: async () => ({ ok: false, code: 'unsupported' }),
    discoverProviderModels: async request => { calls.discovery.push(clone(request)); return { ok: false, code: 'unsupported' }; },
    testProviderConnection: async request => { calls.test.push(clone(request)); return { ok: false, code: 'unsupported' }; },
  };
  window.fetch = async (url, options) => {
    const target = String(url);
    if (target.includes('/api/provider-management')) {
      const body = options?.body ? JSON.parse(options.body) : null;
      if (target.endsWith('/drafts')) {
        calls.drafts.push(clone(body));
        return { status: 200, json: async () => ({ ok: true, draftId: 'fixture-draft', draftRevision: 2, revision: snapshot.revision }) };
      }
      if (target.endsWith('/commit')) {
        calls.commits.push(clone(body));
        return { status: 200, json: async () => ({ ok: true, serviceId: body?.serviceId || 'new-service', saved: true, credentialSaved: null, credentialState: 'saved', sync: { state: 'pending' }, revision: 'config-rev-next' }) };
      }
      calls.managementGets.push(target);
      if (managementReply.pending) await managementReply.pending;
      if (managementReply.network) throw new Error('fixture management network down');
      return { status: managementReply.status ?? 200, json: async () => {
        if (managementReply.malformed) throw new SyntaxError('fixture invalid management response');
        return clone(managementReply.body);
      } };
    }
    if (target.includes('/api/providers')) {
      calls.legacy.push(target);
      const method = options?.method || 'GET';
      if (method === 'DELETE') {
        calls.legacyDeletes.push(target);
        return { status: legacyDeleteReply.status ?? 200, json: async () => clone(legacyDeleteReply.body) };
      }
      if (method === 'POST') {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.legacyPosts.push(clone(body));
        return { status: 200, json: async () => ({ ok: true, provider: body?.name || '', keyState: { kind: 'none', ok: true, note: '' } }) };
      }
      return { status: 200, json: async () => legacyData };
    }
    if (target.includes('/api/provider-auth')) {
      calls.auth.push(target);
      return { status: 200, json: async () => authReply ? (typeof authReply === 'function' ? authReply(target, options) : clone(authReply))
        : ({ ok: true, readbackFresh: true, capability: { sdkAvailable: true }, providers: [], flow: null, sync: { state: 'idle' } }) };
    }
    if (target.includes('/api/restart')) {
      calls.restart.push(target);
      return { status: restartReply.status ?? 200, json: async () => clone(restartReply.body) };
    }
    return { status: 200, json: async () => (fetchImpl ? fetchImpl(target, options) : { ok: true }) };
  };
  if (fullApp) {
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.EventSource = class { close() {} };
    window.eval(bundle(path.join(pub, 'app.js')).code);
  } else window.eval(appBundle.code);
  return { dom, window, snapshot, managementReply, legacyDeleteReply, restartReply, api, calls };
}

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


test('field labels and descriptions stay valid through errors, rerender and disabled states', () => {
  const { dom, window } = boot();
  window.eval(bundle(path.join(pub, 'provider-management', 'dom.js')).code);
  const doc = window.document;
  const host = doc.createElement('section');
  doc.body.append(host);
  function render(error) {
    host.replaceChildren();
    const inheritedHint = doc.createElement('p');
    inheritedHint.id = 'test-provider-hint';
    inheritedHint.textContent = '原有关联';
    const baseUrl = doc.createElement('input');
    baseUrl.setAttribute('aria-describedby', inheritedHint.id);
    const api = doc.createElement('select');
    api.disabled = true;
    host.append(inheritedHint, window.field('Base URL', baseUrl, { hint: '请输入服务地址', error }),
      window.field('API 类型', api, { hint: '配置后固定' }));
    return { baseUrl, api };
  }
  function descriptions(control) {
    return control.getAttribute('aria-describedby').split(/\s+/).map(id => {
      const node = doc.getElementById(id);
      assert.ok(node?.isConnected, id);
      return node.textContent;
    });
  }
  try {
    let { baseUrl, api } = render('');
    assert.equal(baseUrl.labels[0].control, baseUrl);
    assert.equal(api.labels[0].control, api);
    assert.equal(api.disabled, true);
    assert.equal(api.hasAttribute('aria-invalid'), false);
    assert.deepEqual(descriptions(api), ['配置后固定']);
    assert.equal(baseUrl.hasAttribute('aria-invalid'), false);
    assert.deepEqual(descriptions(baseUrl), ['原有关联', '请输入服务地址']);
    for (const error of ['地址格式不正确', '必须使用 HTTPS', '']) {
      const previous = baseUrl;
      ({ baseUrl, api } = render(error));
      assert.equal(previous.isConnected, false);
      assert.equal(baseUrl.labels[0].control, baseUrl);
      const ids = [...host.querySelectorAll('[id]')].map(node => node.id);
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(baseUrl.getAttribute('aria-invalid'), error ? 'true' : null);
      assert.deepEqual(descriptions(baseUrl), ['原有关联', '请输入服务地址', ...(error ? [error] : [])]);
      assert.equal(host.querySelector('[role="alert"]')?.textContent, error || undefined);
    }
  } finally {
    dom.window.close();
  }
});

function openCreate(window, snapshot, api, mode = 'create', target = null) {
  const saved = [];
  window.openProviderDialog({
    snapshot,
    api,
    mode,
    service: mode === 'edit' || mode === 'clone' ? target : null,
    item: mode === 'create' ? target : null,
    onSaved: result => saved.push(result),
  });
  return { card: window.document.getElementById('modalCard'), saved };
}

function pick(window, card, id) {
  const tile = [...card.querySelectorAll('.pm-service-tile')].find(node => node.dataset.serviceId === id);
  assert.ok(tile, `missing service tile ${id}`);
  tile.click();
}

function addCustom(card, id) {
  const input = card.querySelector('[data-custom-model-input]');
  assert.ok(input, 'custom model input must exist');
  input.value = id;
  input.dispatchEvent(new card.ownerDocument.defaultView.Event('input', { bubbles: true }));
  card.querySelector('[data-add-custom-model]').click();
}

/* ---------- Native OAuth account/route regression ---------- */

function nativeAccount(overrides = {}) {
  return { serviceId: 'runtime-oauth-fixture', providerId: 'runtime-oauth-fixture', catalogId: 'runtime-oauth-fixture-subscription',
    displayName: 'Runtime OAuth Fixture', source: 'native-oauth', authMode: 'oauth', connection: null,
    authentication: { credentialStored: true, configured: true, remoteVerified: null },
    credentialState: { state: 'saved', source: 'pi-credential' }, models: [], selectedModelIds: [], modelOrder: [],
    enabled: true, readOnly: false, compatibility: 'unknown', ...overrides };
}

test('provider auth copy has matching Chinese/English keys and safely interpolates values', async () => {
  const { providerAuthCopy, createProviderAuthTranslator, t } = await import('../public/provider-auth-copy.js');
  assert.deepEqual(Object.keys(providerAuthCopy.en).sort(), Object.keys(providerAuthCopy['zh-CN']).sort());
  assert.equal(t('pm.oauth.title', { provider: 'Fixture' }), '登录 Fixture');
  assert.equal(createProviderAuthTranslator('en')('pm.oauth.title', { provider: '<fixture>$&' }), 'Sign in to <fixture>$&');
  assert.equal(createProviderAuthTranslator('missing')('pm.account.save'), '保存');
  assert.equal(t('missing.key'), 'missing.key');
});

test('runtime-only OAuth choice closes the chooser and starts only the selected provider once', async () => {
  const account = nativeAccount();
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.oauthLogin = true;
  snapshot.catalog.push({ id: account.catalogId, providerId: account.providerId, name: account.displayName,
    category: 'subscription', authMode: 'oauth', connection: null, enabled: true });
  const descriptor = { providerId: account.providerId, displayName: account.displayName, canLogin: true, canLogout: true,
    credentialStored: false, authType: null, methods: [{ type: 'oauth', isSubscription: true }] };
  snapshot.auth = { capability: { sdkAvailable: true }, providers: [descriptor] };
  let active = null;
  const starts = [], reads = [], saves = [];
  const { dom, window, api } = boot({ snapshot, authReply: (url, options) => {
    if (url.endsWith('/login')) {
      starts.push(JSON.parse(options.body));
      active = { id: 'targeted-flow', providerId: account.providerId, operation: 'login', generation: 1, revision: 1,
        state: 'waiting-input', prompt: { id: 'prompt-targeted', type: 'manual_code', options: [] } };
    }
    if (url.endsWith('/cancel')) active = { ...active, revision: 2, state: 'cancelled', prompt: null };
    return { ok: true, readbackFresh: true, capability: { sdkAvailable: true }, providers: [descriptor], flow: active, sync: { state: 'pending' } };
  } });
  try {
    window.openProviderDialog({ snapshot, api, onReadback: value => reads.push(value), onAuthReadback: value => reads.push(value), onSaved: value => saves.push(value) });
    const chooser = window.document.querySelector('.pm-chooser');
    const tile = chooser.querySelector(`[data-service-id="${account.catalogId}"]`);
    tile.click(); tile.click(); await tick(30);
    assert.equal(window.document.querySelector('.pm-chooser'), null);
    assert.ok(window.document.querySelector('.pm-oauth-dialog'));
    assert.equal(window.document.querySelector('.pm-dialog-card'), null);
    assert.equal(window.document.querySelector('.provider-auth'), null);
    assert.deepEqual(starts, [{ providerId: account.providerId, authType: 'oauth' }]);
    window.document.querySelector('.pm-oauth-actions button:last-child').click(); await tick(30);
    assert.equal(reads.length, 1);
    assert.equal(reads[0].state, 'cancelled');
    assert.equal(saves.length, 0, 'cancelled readback must never be reported as a green save');
  } finally { dom.window.close(); }
});

test('OAuth row opens a compact account editor without starting a login or inventing connection fields', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.services = [nativeAccount()];
  const { dom, window, calls } = boot({ snapshot });
  try {
    window.openProvidersPanel(); await tick(20);
    window.document.querySelector('.pm-service-row').click(); await tick(20);
    const card = window.document.querySelector('.pm-account-dialog');
    assert.equal(card.dataset.accountProvider, snapshot.services[0].providerId);
    assert.ok(card.querySelector('[data-account-name]'));
    assert.ok(card.querySelector('[data-account-enabled]'));
    assert.equal(card.querySelector('[data-connection-base-url]'), null);
    assert.equal(card.querySelector('[data-account-action="edit-models"]'), null);
    assert.ok(card.textContent.includes('这不代表登录失败'));
    assert.ok(card.textContent.includes('尚未验证远端'));
    assert.equal(calls.auth.length, 0);
  } finally { dom.window.close(); }
});

test('a connectionless service without OAuth proof stays in an explanatory error rather than a blank login', async () => {
  const snapshot = clone(fixture.live.snapshot);
  const service = { ...nativeAccount(), authMode: 'none' };
  const { dom, window, api, calls } = boot({ snapshot });
  try {
    window.openProviderDialog({ mode: 'edit', snapshot, api, service }); await tick();
    assert.ok(window.document.getElementById('modalCard').textContent.includes('尚未确认这是可管理的 OAuth 账户'));
    assert.equal(window.document.getElementById('modal').hidden, false);
    assert.equal(calls.auth.length, 0);
  } finally { dom.window.close(); }
});

test('native account metadata save preserves selection and uses strict null-connection update plus keep', async () => {
  const account = nativeAccount({ models: [{ modelId: 'm-one', configSource: 'native-oauth', effectiveValues: { name: 'Model One' }, editableOverrides: {} }],
    selectedModelIds: ['m-one'], modelOrder: ['m-one'] });
  const { dom, window, snapshot, api, calls } = boot();
  const saved = [];
  try {
    window.openProviderAccountDialog({ service: account, snapshot, api, onSaved: value => saved.push(value) });
    const card = window.document.querySelector('.pm-account-dialog');
    card.querySelector('[data-account-name]').value = 'Renamed';
    card.querySelector('[data-account-enabled]').checked = false;
    card.querySelector('[data-account-action="save"]').click(); await tick(20);
    assert.equal(calls.drafts.length, 1);
    const draft = calls.drafts[0].draft;
    assert.equal(draft.connection, null); assert.equal(draft.authMode, 'oauth');
    assert.deepEqual(draft.modelPatches, []);
    assert.deepEqual(draft.selectedModelIds, ['m-one']); assert.deepEqual(draft.modelOrder, ['m-one']);
    assert.equal(draft.displayName, 'Renamed'); assert.equal(draft.enabled, false);
    assert.equal(calls.commits[0].action, 'update');
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
    assert.equal(saved.length, 1);
  } finally { dom.window.close(); }
});

test('account logout is green only after fresh flow and management readbacks agree', async t => {
  for (const state of ['success', 'failed', 'cancelled', 'unconfirmed']) await t.test(state, async () => {
    const account = nativeAccount();
    const base = clone(fixture.live.snapshot);
    const stored = state !== 'success';
    const descriptor = { providerId: account.providerId, displayName: account.displayName, status: stored ? 'connected' : 'disconnected',
      authType: stored ? 'oauth' : null, authenticated: stored, credentialStored: stored, authConfigured: stored, remoteVerified: null,
      canLogin: true, canLogout: stored, methods: [{ type: 'oauth', canLogin: true, isSubscription: true }], models: [] };
    const service = { ...account, authentication: { credentialStored: stored, configured: stored, remoteVerified: null } };
    const snapshot = { ...base, readbackFresh: true, services: [service], auth: { ...base.auth, readbackFresh: true, providers: [descriptor] } };
    const { dom, window, api } = boot({ snapshot });
    const seen = [], reads = [];
    let finish;
    try {
      const model = { provider: account.providerId, id: 'active-model' };
      window.S.state = { model }; window.S.models = [{ providerId: account.providerId, modelId: 'active-model' }];
      const candidates = window.S.models;
      window.openProviderAccountDialog({ service: account, snapshot, api, confirm: async options => { seen.push(options); return true; },
        startLogout: options => { seen.push(options.providerId); return { finished: new Promise(resolve => { finish = resolve; }),
          cancel: async () => ({ providerId: account.providerId, operation: 'logout', state: 'cancelled', readbackFresh: true,
            snapshot: { readbackFresh: true, providers: [{ providerId: account.providerId, credentialStored: true }] } }) }; },
        onReadback: value => reads.push(value) });
      const card = window.document.querySelector('.pm-account-dialog');
      card.querySelector('[data-account-action="logout"]').click(); await tick();
      assert.ok(seen[0].message.includes('不删除服务配置'));
      assert.ok(seen[0].message.includes('默认模型'));
      assert.equal(seen[1], account.providerId);
      assert.equal(card.querySelector('[data-account-action="save"]').disabled, true);
      const sessionStored = state === 'success' ? false : state === 'unconfirmed' ? null : true;
      finish({ providerId: account.providerId, operation: 'logout', state,
        readbackFresh: state !== 'unconfirmed', snapshot: { readbackFresh: state !== 'unconfirmed',
          providers: [{ providerId: account.providerId, credentialStored: sessionStored }] } }); await tick(); await tick();
      const status = card.querySelector('.pm-account-status');
      assert.equal(status.classList.contains('is-success'), state === 'success');
      if (state === 'unconfirmed') assert.ok(status.textContent.includes('凭据可能已移除'));
      assert.equal(window.S.state.model, model);
      assert.equal(window.S.models, candidates);
      assert.equal(reads.length, 1);
      assert.equal(reads[0].readbackFresh, state !== 'unconfirmed');
    } finally { dom.window.close(); }
  });
});

test('account logout readback retry never replays the native logout', async () => {
  const account = nativeAccount();
  const base = clone(fixture.live.snapshot);
  const stored = { providerId: account.providerId, displayName: account.displayName, status: 'unknown', authType: null,
    authenticated: null, credentialStored: null, authConfigured: null, remoteVerified: null, canLogin: true, canLogout: false,
    methods: [{ type: 'oauth', canLogin: true, isSubscription: true }], models: [] };
  let reads = 0, finish, starts = 0, retries = 0;
  const freshAbsent = { ...stored, status: 'disconnected', authType: null, authenticated: false, credentialStored: false,
    authConfigured: false, canLogout: false };
  const { dom, window, snapshot, api } = boot();
  api.fetchProviderManagement = async () => {
    reads++;
    const fresh = reads > 1;
    const descriptor = fresh ? freshAbsent : stored;
    return { ...base, ok: true, readbackFresh: fresh, services: [{ ...account, authentication: {
      credentialStored: fresh ? false : null, configured: fresh ? false : null, remoteVerified: null } }],
      auth: { ...base.auth, readbackFresh: fresh, providers: [descriptor] } };
  };
  try {
    window.openProviderAccountDialog({ service: account, snapshot, api, confirm: async () => true,
      startLogout: () => { starts++; return { finished: new Promise(resolve => { finish = resolve; }),
        retry: async () => { retries++; return { providerId: account.providerId, operation: 'logout', flowId: 'flow-1', state: 'success',
          readbackFresh: true, snapshot: { readbackFresh: true, providers: [{ providerId: account.providerId, credentialStored: false }] } }; },
        cancel: async () => ({ providerId: account.providerId, operation: 'logout', flowId: 'flow-1', state: 'unconfirmed', readbackFresh: false }) }; } });
    const card = window.document.querySelector('.pm-account-dialog');
    card.querySelector('[data-account-action="logout"]').click(); await tick();
    finish({ providerId: account.providerId, operation: 'logout', flowId: 'flow-1', state: 'unconfirmed', readbackFresh: false,
      snapshot: { readbackFresh: false, providers: [{ providerId: account.providerId, credentialStored: null }] } });
    await tick(); await tick();
    assert.ok(card.querySelector('.pm-account-status').textContent.includes('凭据可能已移除'));
    const retry = card.querySelector('[data-account-action="logout"]');
    assert.equal(retry.textContent, '重新读取状态');
    retry.click(); await tick(); await tick();
    assert.equal(starts, 1); assert.equal(retries, 1); assert.equal(reads, 2);
    assert.equal(card.querySelector('.pm-account-status').classList.contains('is-success'), true);
  } finally { dom.window.close(); }
});

test('account logout cancellation and late completion never mutate a replacement modal', async () => {
  const { dom, window, snapshot, api } = boot();
  let finish, finishCancel, cancels = 0;
  try {
    const handle = window.openProviderAccountDialog({ service: nativeAccount(), snapshot, api, confirm: async () => true,
      startLogout: () => ({ finished: new Promise(resolve => { finish = resolve; }),
        cancel: () => { cancels++; return new Promise(resolve => { finishCancel = resolve; }); } }) });
    window.document.querySelector('[data-account-action="logout"]').click(); await tick();
    const closing = handle.close(); await tick();
    assert.ok(window.document.querySelector('.pm-account-dialog'), 'close must await backend cancellation');
    finishCancel({ operation: 'logout', state: 'cancelled' });
    finish({ operation: 'logout', state: 'cancelled' }); await closing; await tick();
    assert.equal(cancels, 1);
    window.openModal(card => { card.textContent = 'replacement'; });
    assert.equal(window.document.getElementById('modalCard').textContent, 'replacement');
  } finally { dom.window.close(); }
});

test('configured OAuth account reuses the existing real model editor', async () => {
  const snapshot = clone(fixture.live.snapshot);
  const service = { ...snapshot.services[0], authMode: 'oauth', authentication: { credentialStored: true, configured: true, remoteVerified: null } };
  snapshot.services = [service];
  const { dom, window } = boot({ snapshot });
  try {
    window.openProvidersPanel(); await tick(20);
    window.document.querySelector('.pm-service-row').click(); await tick(20);
    window.document.querySelector('[data-account-action="edit-models"]').click(); await tick(20);
    assert.ok(window.document.querySelector('.pm-model-panes'));
    window.document.querySelector('.pm-advanced-entry').click();
    assert.ok(window.document.querySelector('[data-advanced-field="providerId"]'));
    assert.equal(window.document.querySelector('.provider-auth'), null);
    assert.equal(window.document.querySelector('.pm-oauth-dialog'), null);
  } finally { dom.window.close(); }
});

test('unknown or missing OAuth model keeps current identity and offers explicit recovery', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.services = [nativeAccount({ authentication: { credentialStored: null, configured: null, remoteVerified: null } })];
  const { dom, window } = boot({ snapshot });
  let picks = 0;
  try {
    const model = { provider: snapshot.services[0].providerId, id: 'kept-model' };
    window.S.state = { model }; const models = window.S.models;
    window.openProvidersPanel({ chooseModel: () => { picks++; } }); await tick(20);
    const warning = window.document.querySelector('[data-current-model-status="unknown"]');
    assert.ok(warning.textContent.includes('当前会话和模型身份保持不变'));
    assert.equal(window.S.state.model, model); assert.equal(window.S.models, models);
    [...warning.querySelectorAll('button')].find(node => node.textContent === '选择模型').click();
    assert.equal(picks, 1);
    assert.equal(window.S.state.model, model);
  } finally { dom.window.close(); }
});

/* ---------- 纯模块 ---------- */

test('catalog groups subscription first and keeps custom first in API-key group', async () => {
  const { normalizeCatalog, groupCatalog, filterCatalog } = await import('../public/provider-management/catalog.js');
  const items = normalizeCatalog(fixture.live.snapshot);
  const groups = groupCatalog(items);
  assert.equal(groups.subscription[0].id, 'openai-subscription');
  assert.equal(groups.apiKey[0].id, 'custom');
  assert.equal(filterCatalog(items, 'claude').some(item => item.id === 'anthropic'), true);
  assert.equal(filterCatalog(items, 'api.deepseek.com').some(item => item.id === 'deepseek'), true);
  assert.equal(filterCatalog(items, '豆包').length, 0);
});

test('runtime OAuth classification is tri-state, eligibility is independent, and stale markers stay unknown', async () => {
  const { normalizeCatalog, groupCatalog, oauthAvailability, oauthCredentialStored } = await import('../public/provider-management/catalog.js');
  const ids = ['dynamic-sub', 'dynamic-account', 'dynamic-neutral'];
  const snapshot = clone(fixture.live.snapshot);
  snapshot.readbackFresh = true;
  snapshot.capabilities.oauthLogin = true;
  snapshot.catalog = [
    ...ids.map((providerId, index) => ({ id: `${providerId}-oauth`, providerId, name: providerId,
      category: 'oauth', authMode: 'oauth', connection: null, enabled: true,
      isSubscription: [true, false, null][index] })),
    { id: 'dynamic-key', providerId: 'dynamic-key', name: 'API Key only', category: 'api-key', authMode: 'environment',
      connection: { baseUrl: 'https://key.invalid/v1', api: 'openai-completions' } },
  ];
  snapshot.auth = { sdkAvailable: true, readbackFresh: true, providers: [
    ...ids.map((providerId, index) => ({ providerId, displayName: providerId, canLogin: true, canLogout: false,
      credentialStored: true, authType: 'oauth', methods: [{ type: 'oauth', canLogin: true, isSubscription: [true, false, null][index] }] })),
    { providerId: 'dynamic-key', canLogin: false, canLogout: false, credentialStored: true, authType: 'api-key',
      methods: [{ type: 'api-key', canLogin: false, isSubscription: null }] },
  ] };
  const grouped = groupCatalog(normalizeCatalog(snapshot));
  assert.deepEqual(grouped.subscription.map(item => item.providerId), ['dynamic-sub']);
  assert.deepEqual(grouped.oauthAccount.map(item => item.providerId), ['dynamic-account']);
  assert.deepEqual(grouped.oauth.map(item => item.providerId), ['dynamic-neutral']);
  assert.ok(grouped.apiKey.some(item => item.providerId === 'dynamic-key'));
  for (const providerId of ids) {
    const item = grouped.subscription.concat(grouped.oauthAccount, grouped.oauth).find(candidate => candidate.providerId === providerId);
    assert.equal(oauthAvailability(snapshot, item).available, true, `${providerId} remains eligible regardless of classification`);
  }
  assert.equal(oauthAvailability(snapshot, grouped.apiKey.find(item => item.providerId === 'dynamic-key')).available, false,
    'an API-key-only provider never becomes OAuth eligible from stored credentials');
  const service = { ...nativeAccount({ providerId: 'dynamic-sub', serviceId: 'dynamic-sub' }), authentication: {
    credentialStored: true, configured: true, remoteVerified: null } };
  const stale = { ...snapshot, readbackFresh: false, auth: { ...snapshot.auth, readbackFresh: false } };
  assert.equal(oauthCredentialStored(stale, 'dynamic-sub', service), null, 'marker, connected and saved legacy state do not override stale freshness');
  assert.equal(oauthCredentialStored(snapshot, 'different-provider', service), null, 'a mismatched service identity cannot supply another provider’s fact');
  const { draftFromService } = await import('../public/provider-management/state.js');
  assert.deepEqual(draftFromService(service, stale).credentialState, { state: 'unknown', source: 'unknown' });
});

test('review regression: OAuth eligibility ignores unrelated unknown credentials but rejects missing target capability', async () => {
  const { oauthAvailability, oauthCredentialStored } = await import('../public/provider-management/catalog.js');
  const item = { id: 'known-oauth-subscription', providerId: 'known-oauth', authMode: 'oauth', enabled: true };
  const target = { providerId: item.providerId, credentialStored: false, canLogin: true,
    methods: [{ type: 'oauth', canLogin: true, isSubscription: null }] };
  const snapshot = { ok: true, readbackFresh: false, capabilities: { oauthLogin: true },
    auth: { sdkAvailable: true, readbackFresh: false, providers: [target,
      { providerId: 'runtime-extension', credentialStored: null, canLogin: false, methods: [] }] } };
  assert.equal(oauthAvailability(snapshot, item).available, true, 'a known Runtime method is not a credential success claim');
  assert.equal(oauthCredentialStored(snapshot, target.providerId), null, 'directory freshness still gates credential facts');
  for (const providers of [[], [{ ...target, canLogin: false }], [{ ...target, canLogin: null }],
    [{ ...target, methods: [] }], [{ ...target, methods: [{ type: 'oauth', canLogin: false }] }]]) {
    assert.equal(oauthAvailability({ ...snapshot, auth: { ...snapshot.auth, providers } }, item).available, false);
  }
  assert.equal(oauthAvailability({ ...snapshot, auth: { ...snapshot.auth, sdkAvailable: false } }, item).available, false);
  assert.equal(oauthAvailability({ ...snapshot, auth: { ...snapshot.auth, capability: { sdkAvailable: false } } }, item).available, false);
  for (const oauthLogin of [false, null, undefined]) {
    assert.equal(oauthAvailability({ ...snapshot, capabilities: { oauthLogin } }, item).available, false);
  }
});

test('draft keeps service order and patches only explicit model edits', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const draft = s.draftFromService(snapshot.services[0], snapshot);
  assert.deepEqual(draft.order, ['vision', 'fast']);
  assert.equal(draft.dirty, false);
  assert.deepEqual(s.toDraftPayload(draft).modelPatches, []);
  const edited = s.reduceDraft(draft, { type: 'model-field', modelId: 'fast', field: 'reasoning', value: true });
  assert.deepEqual(s.modelPatchFor(edited, edited.models.find(model => model.modelId === 'fast')), {
    modelId: 'fast', operation: 'upsert', set: { reasoning: true },
  });
  const cleared = s.reduceDraft(edited, { type: 'model-field', modelId: 'fast', field: 'reasoning', value: null });
  assert.deepEqual(s.modelPatchFor(cleared, cleared.models.find(model => model.modelId === 'fast')), {
    modelId: 'fast', operation: 'upsert', unsetFields: ['reasoning'],
  });
});

test('selection search is visibility only and select-all applies to visible rows', async () => {
  const mv = await import('../public/provider-management/model-visibility.js');
  const models = [
    { modelId: 'a', name: 'Alpha' },
    { modelId: 'b', name: 'Beta' },
    { modelId: 'c', name: 'Gamma' },
  ];
  const order = ['c', 'a', 'b'];
  const filtered = mv.projectModelVisibility({ models, order, candidateQuery: 'beta', chosenQuery: 'zzz' });
  assert.deepEqual(filtered.candidates.map(model => model.modelId), ['b']);
  assert.deepEqual(filtered.chosen, []);
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.deepEqual(mv.setVisibleSelection(order, ['b'], false, models.map(model => model.modelId)), ['c', 'a']);
  assert.deepEqual(mv.setVisibleSelection(['c', 'a'], ['b'], true, models.map(model => model.modelId)), ['c', 'a', 'b']);
  assert.deepEqual(mv.moveByOffset(order, 'a', -1), ['a', 'c', 'b']);
  assert.deepEqual(mv.moveByOffset(order, 'a', 1), ['c', 'b', 'a']);
});

test('mergeFetchedModels never drops selected models or overwrites edited values', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const draft = s.draftFromService(snapshot.services[0], snapshot);
  const edited = s.reduceDraft(draft, { type: 'model-field', modelId: 'fast', field: 'name', value: 'My Fast' });
  const merged = s.reduceDraft(edited, { type: 'merge-models', models: [{ modelId: 'new-model', name: 'New' }] });
  assert.deepEqual(merged.order, ['vision', 'fast']);
  assert.equal(merged.models.find(model => model.modelId === 'fast').name, 'My Fast');
  assert.ok(merged.models.some(model => model.modelId === 'new-model'));
  assert.equal(merged.order.includes('new-model'), false);
});

test('inherited selection expands for display and pins only on save', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.selectedModelIds = null;
  service.modelOrder = null;
  const draft = s.draftFromService(service, snapshot);
  assert.deepEqual(draft.order, ['fast', 'vision']);
  assert.equal(draft.inheritedSelection, true);
  assert.equal(draft.dirty, false);
  assert.deepEqual(s.toDraftPayload(draft).selectedModelIds, ['fast', 'vision']);
});

test('editing an existing environment reference preserves its name', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.authMode = 'environment';
  service.credentialState = { state: 'none', source: 'env' };
  service.envReference = '$FIXTURE_KEY';
  const draft = s.draftFromService(service, snapshot);
  assert.equal(draft.envReference, '$FIXTURE_KEY');
  assert.equal(draft.dirty, false);
  assert.deepEqual(s.commitCredentialAction(draft), { type: 'env', reference: '$FIXTURE_KEY' });
});

test('clone strips credentials and always uses a new provider id', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const draft = s.draftFromClone(snapshot.services[0], snapshot, 'example-copy');
  assert.equal(draft.mode, 'clone');
  assert.equal(draft.authMode, 'none');
  assert.equal(draft.credentialAction.type, 'keep');
  assert.equal(draft.envReference, '');
  assert.deepEqual(draft.credentialState, { state: 'none', source: 'none' });
  assert.equal(s.toDraftPayload(draft).providerId, 'example-copy');
  draft.piRegistrationReference = '$LOCAL_TOKEN';
  const payload = s.toDraftPayload(draft);
  assert.equal(payload.piRegistrationReference, undefined);
  assert.equal(payload.authMode, 'none');
  assert.deepEqual(s.commitCredentialAction(draft), { type: 'keep' });
  assert.ok(s.validateDraft(draft).errors.piRegistrationReference);
});

test('the local registration reference field rejects HTTP and preserves HTTPS loopback compatibility', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const draft = s.draftFromClone(snapshot.services[0], snapshot, 'local-registration');
  draft.mode = 'create';
  draft.piRegistrationReference = '$FIXTURE_KEY';
  draft.connection.baseUrl = 'http://localhost:11434/v1';
  assert.match(s.validateDraft(draft).errors.piRegistrationReference, /HTTP/u);
  draft.connection.baseUrl = 'https://localhost:11434/v1';
  assert.equal(s.validateDraft(draft).errors.piRegistrationReference, undefined);
});

test('inherited selection uses modelOrder as ordering hint, not as the selected set', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.selectedModelIds = null;
  service.modelOrder = ['fast'];
  const draft = s.draftFromService(service, snapshot);
  assert.deepEqual(draft.order, ['fast', 'vision']);
});

test('credential clear support distinguishes config references from Pi native credentials', async () => {
  const s = await import('../public/provider-management/state.js');
  const { credentialSourceLabel } = await import('../public/provider-management/catalog.js');
  const base = s.draftFromService(clone(fixture.live.snapshot.services[0]), clone(fixture.live.snapshot));
  for (const source of ['env', 'literal', 'command']) {
    const draft = { ...base, credentialState: { state: 'saved', source } };
    assert.equal(s.credentialClearSupport(draft).supported, true, `${source} is a config-owned reference`);
    assert.deepEqual(s.commitCredentialAction({ ...draft, credentialAction: { type: 'none', confirmed: true } }), { type: 'none', confirmed: true });
  }
  const native = { ...base, credentialState: { state: 'saved', source: 'pi-credential' }, credentialAction: { type: 'none', confirmed: true } };
  const nativeSupport = s.credentialClearSupport(native);
  assert.equal(nativeSupport.supported, false);
  assert.ok(nativeSupport.reason.includes('安全凭据窗口'));
  const approved = s.credentialClearSupport(native, { native: true });
  assert.equal(approved.supported, true);
  assert.equal(approved.native, true);
  assert.deepEqual(s.commitCredentialAction({ ...native, nativeStage: { action: 'clear', draftId: 'draft-1', connectionRevision: 1 } }),
    { type: 'clear-native' }, 'an approved native clear uses the P3 clear-native contract');
  assert.deepEqual(s.commitCredentialAction({ ...native, nativeStage: { action: 'set', draftId: 'draft-1', connectionRevision: 1 } }),
    { type: 'apply-staged' }, 'a staged key uses the P3 apply-staged contract');
  assert.deepEqual(s.commitCredentialAction(native), { type: 'keep' }, 'none must never be sent as a native credential clear');
  assert.equal(s.credentialClearSupport({ ...base, credentialState: { state: 'none', source: 'unknown' } }).supported, false);
  assert.equal(credentialSourceLabel({ state: 'saved', source: 'literal' }), '配置内凭据');
  assert.equal(credentialSourceLabel({ state: 'saved', source: 'pi-credential' }), 'Pi 本机凭据');
});

test('discarding a staged key restores no-auth mode for a credentialless draft', async () => {
  const s = await import('../public/provider-management/state.js');
  const draft = s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '本地无密钥服务', category: 'api-key', authMode: 'none', connection: null });
  const configured = {
    ...draft,
    connection: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      api: 'openai-completions',
    },
  };
  const staged = s.reduceDraft(configured, { type: 'auth-mode', authMode: 'pi-credential' });
  const withStage = s.reduceDraft(staged, { type: 'native-stage', stage: {
    action: 'set', draftId: 'staged-draft', connectionRevision: 1,
  } });
  assert.equal(s.toDraftPayload(withStage).authMode, 'pi-credential');
  const discarded = s.reduceDraft(withStage, { type: 'native-stage-clear' });
  assert.equal(discarded.nativeStage, null);
  assert.equal(discarded.authMode, 'none');
  assert.equal(s.toDraftPayload(discarded).authMode, 'none',
    'a credentialless local service must save as no-auth after the staged key is discarded');
});

test('discarding a replacement key preserves an existing Pi credential mode', async () => {
  const s = await import('../public/provider-management/state.js');
  const existing = s.draftFromService(clone(fixture.live.snapshot.services[0]), clone(fixture.live.snapshot));
  const staged = s.reduceDraft({
    ...existing,
    authMode: 'pi-credential',
    credentialState: { state: 'saved', source: 'pi-credential' },
  }, { type: 'native-stage', stage: { action: 'set', draftId: 'replacement-draft', connectionRevision: 1 } });
  const discarded = s.reduceDraft(staged, { type: 'native-stage-clear' });
  assert.equal(discarded.authMode, 'pi-credential');
  assert.equal(discarded.nativeStage, null);
});

for (const action of [
  { type: 'connection-field', field: 'baseUrl', value: 'http://127.0.0.1:11435/v1' },
  { type: 'connection-field', field: 'api', value: 'openai-responses' },
  { type: 'connection', connection: { baseUrl: 'http://127.0.0.1:11435/v1', api: 'openai-completions' } },
]) test(`revoking a staged key after ${action.field || action.type} changes restores no-auth`, async () => {
  const s = await import('../public/provider-management/state.js');
  const initial = s.draftFromCatalog({}, { id: 'custom', name: 'Local',
    connection: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions' } });
  for (const existing of [false, true]) {
    const draft = { ...initial, authMode: 'pi-credential', nativeStage: { action: 'set', draftId: 'old-draft' },
      credentialState: existing ? { state: 'saved', source: 'pi-credential' } : { state: 'none', source: 'none' } };
    const changed = s.reduceDraft(draft, action);
    assert.equal(changed.nativeStage, null);
    assert.equal(s.toDraftPayload(changed).authMode, existing ? 'pi-credential' : 'none',
      'revoking the only key returns to no-auth; an existing native credential keeps its mode');
    assert.deepEqual(s.commitCredentialAction(changed), { type: 'keep' });
  }
});

function credentialReadySnapshot() {
  const snapshot = clone(fixture.live.snapshot);
  Object.assign(snapshot.capabilities, { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true });
  return snapshot;
}

test('API Key is entered inline, staged on save, and omitted from provider drafts and commits', async () => {
  const snapshot = credentialReadySnapshot();
  const { window, api, calls } = boot({ snapshot });
  let opened = 0;
  inlineBridge(window);
  window.piGuiDesktop.providerCredentials.open = async () => { opened += 1; return { ok: false, code: 'unexpected' }; };
  const sentinel = 'ui-inline-key-fixture';
  try {
    const { card } = openCreate(window, snapshot, api);
    const custom = await uiWaitFor(() => [...card.querySelectorAll('.pm-service-tile')]
      .find(node => node.dataset.serviceId === 'custom'));
    custom.click();
    const key = await uiWaitFor(() => card.querySelector('[data-provider-api-key]:not([disabled])'));
    assert.ok(key, 'the private desktop status has qualified inline staging');
    assert.equal(key.type, 'password');
    key.value = sentinel;
    key.dispatchEvent(new window.Event('input', { bubbles: true }));
    const reveal = card.querySelector('[data-toggle-api-key-visibility]');
    assert.ok(reveal);
    reveal.click();
    assert.equal(key.type, 'text');
    reveal.click();
    assert.equal(key.type, 'password');

    const baseUrl = card.querySelector('[data-connection-base-url]');
    baseUrl.value = 'https://api.example.com/v1';
    baseUrl.dispatchEvent(new window.Event('input', { bubbles: true }));
    addCustom(card, 'inline-fixture-model');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    await uiWaitFor(() => calls.commits.length === 1);
    assert.equal(calls.credentialStages.length, 1);
    assert.equal(calls.credentialStages[0].mode, 'set');
    assert.equal(calls.credentialStages[0].input, sentinel);
    assert.equal(calls.credentialStages[0].draftId, 'fixture-draft');
    assert.equal(calls.drafts.at(-1).draft.authMode, 'pi-credential');
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'apply-staged' });
    const persistedPayloads = JSON.stringify({ drafts: calls.drafts, commits: calls.commits, discovery: calls.discovery });
    assert.equal(persistedPayloads.includes(sentinel), false);
    assert.equal(opened, 0, 'ordinary key entry does not open a separate credential window');
  } finally { window.closeModal(); window.close(); }
});

function inlineBridge(window) {
  window.piGuiDesktop = { providerCredentials: {
    // Mirror the current preload status, not the management snapshot DTO.
    status: async () => ({ ok: true, epoch: 'desktop-fixture', stagingEnabled: true,
      sdkQualified: true, keyStaging: true, nativePersistence: true }),
    open: async () => { throw new Error('inline input must not open a window'); },
    closeDraft: async () => ({ ok: true }),
  } };
}

async function openInlineCustom(window, snapshot, api, name = 'Inline local') {
  const { card } = openCreate(window, snapshot, api, 'create', { id: 'custom', name,
    connection: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions' } });
  assert.ok(await uiWaitFor(() => card.querySelector('[data-provider-api-key]:not([disabled])')));
  return card;
}

function enterInlineKey(window, card, value = 'inline-fixture-secret') {
  const key = card.querySelector('[data-provider-api-key]');
  key.value = value;
  key.dispatchEvent(new window.Event('input', { bubbles: true }));
  return key;
}

for (const outcome of ['cancelled', 'invalid_input', 'stage_failed', 'draft_failed']) {
  test(`an inline key input ${outcome} preserves a credentialless local registration`, async () => {
    const snapshot = credentialReadySnapshot();
    const { window, api, calls } = boot({ snapshot });
    inlineBridge(window);
    if (outcome === 'invalid_input') api.stageProviderCredential = async request => {
      calls.credentialStages.push(clone(request));
      return { ok: false, code: 'invalid_request', message: 'Key invalid' };
    };
    if (outcome === 'stage_failed') api.stageProviderCredential = async () => { throw new Error('network'); };
    if (outcome === 'draft_failed') {
      const saveDraft = api.saveProviderDraft;
      api.saveProviderDraft = async request => {
        if (calls.drafts.length) return saveDraft(request);
        calls.drafts.push(clone(request));
        return { ok: false, code: 'network_failed' };
      };
    }
    try {
      const card = await openInlineCustom(window, snapshot, api);
      enterInlineKey(window, card);
      addCustom(card, 'local-tiny');
      if (outcome !== 'cancelled') {
        card.querySelector('.pm-dialog-actions .pm-primary').click();
        await tick(30);
        assert.equal(calls.commits.length, 0);
        assert.ok(card.querySelector('[role=alert]'));
      }
      card.querySelector('.pm-cancel-key-input').click();
      card.querySelector('.pm-dialog-actions .pm-primary').click();
      assert.ok(await uiWaitFor(() => calls.commits.length === 1));
      const draft = calls.drafts.at(-1).draft;
      assert.equal(draft.authMode, 'none');
      assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
      const { applyProviderCommit, LOCAL_NO_AUTH_KEY } = await import('../server/provider-config-records.js');
      const stored = { config: { providers: {} }, metadata: { services: {} } };
      applyProviderCommit(stored, calls.commits[0], draft, { present: false, builtIn: false });
      assert.equal(stored.config.providers[draft.providerId].apiKey, LOCAL_NO_AUTH_KEY);
      assert.equal(stored.metadata.services[draft.providerId].localNoAuth, true);
    } finally { window.closeModal(); window.close(); }
  });
}

test('cancelling an inline replacement preserves an existing Pi credential', async () => {
  const snapshot = credentialReadySnapshot();
  const service = { ...snapshot.services[0], serviceId: 'native-key', providerId: 'native-key',
    authMode: 'pi-credential', credentialState: { state: 'saved', source: 'pi-credential' },
    connection: { baseUrl: 'https://native.example/v1', api: 'openai-completions' }, selectedModelIds: [] };
  snapshot.services = [service];
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', service);
    assert.ok(await uiWaitFor(() => card.querySelector('[data-provider-api-key]:not([disabled])')));
    enterInlineKey(window, card);
    card.querySelector('.pm-cancel-key-input').click();
    assert.equal(card.querySelector('[data-provider-api-key]').value, '');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.equal(calls.drafts.at(-1).draft.authMode, 'pi-credential');
    assert.equal(calls.credentialStages.length, 0);
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  } finally { window.closeModal(); window.close(); }
});

test('a late inline stage cannot restore authentication onto a changed target', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  let release;
  api.stageProviderCredential = () => new Promise(resolve => { release = resolve; });
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    card.querySelector('[data-refresh-models]').click();
    assert.ok(await uiWaitFor(() => release));
    const endpoint = card.querySelector('[data-connection-base-url]');
    endpoint.value = 'http://127.0.0.1:11435/v1';
    endpoint.dispatchEvent(new window.Event('input', { bubbles: true }));
    release({ ok: true, credentialState: 'staged' });
    await tick(30);
    assert.equal(calls.discovery.length, 0);
    assert.equal(card.querySelector('.pm-discard-stage'), null);
    addCustom(card, 'changed-local');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.equal(calls.drafts.at(-1).draft.authMode, 'none');
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  } finally { window.closeModal(); window.close(); }
});

test('in-flight staging locks key edits and cancel input until its outcome is known', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api } = boot({ snapshot });
  inlineBridge(window);
  let release;
  api.stageProviderCredential = () => new Promise(resolve => { release = resolve; });
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    card.querySelector('[data-refresh-models]').click();
    assert.ok(await uiWaitFor(() => release));
    assert.equal(card.querySelector('[data-provider-api-key]').disabled, true);
    assert.equal(card.querySelector('[data-toggle-api-key-visibility]').disabled, true);
    assert.equal(card.querySelector('.pm-cancel-key-input').disabled, true);
    card.querySelector('.pm-cancel-key-input').click();
    assert.equal(card.querySelector('[data-provider-api-key]').value, 'inline-fixture-secret');
    release({ ok: false, code: 'stage_failed' });
    assert.ok(await uiWaitFor(() => !card.querySelector('[data-provider-api-key]').disabled));
    assert.equal(card.querySelector('.pm-cancel-key-input').disabled, false);
    card.querySelector('.pm-cancel-key-input').click();
    assert.equal(card.querySelector('[data-provider-api-key]').value, '');
  } finally { window.closeModal(); window.close(); }
});

test('an inline stage resolving after close cannot change a replacement dialog', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  let release;
  api.stageProviderCredential = () => new Promise(resolve => { release = resolve; });
  try {
    const first = await openInlineCustom(window, snapshot, api, 'Old dialog');
    enterInlineKey(window, first);
    first.querySelector('[data-refresh-models]').click();
    assert.ok(await uiWaitFor(() => release));
    window.closeModal();
    const second = await openInlineCustom(window, snapshot, api, 'Replacement dialog');
    release({ ok: true, credentialState: 'staged' });
    await tick(30);
    assert.equal(second.querySelector('[aria-label="服务名称"]').value, 'Replacement dialog');
    assert.equal(second.querySelector('.pm-discard-stage'), null);
    assert.equal(second.querySelector('[data-provider-api-key]').value, '');
    addCustom(second, 'replacement-local');
    second.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.equal(calls.drafts.at(-1).draft.authMode, 'none');
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  } finally { window.closeModal(); window.close(); }
});

test('inline key is used to fetch before save and can be discarded before saving a no-auth local service', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  api.discoverProviderModels = async request => { calls.discovery.push(clone(request)); return { ok: true, models: [] }; };
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    card.querySelector('[data-refresh-models]').click();
    assert.ok(await uiWaitFor(() => calls.discovery.length === 1));
    assert.equal(calls.commits.length, 0);
    assert.equal(calls.credentialStages[0].input, 'inline-fixture-secret');
    assert.equal(window.document.getElementById('confirmLayer').hidden, true, 'fetch has no extra authorization dialog');
    const discard = card.querySelector('.pm-discard-stage');
    assert.ok(discard);
    discard.click();
    const confirm = await uiWaitFor(() => [...window.document.getElementById('confirmCard').querySelectorAll('button')]
      .find(button => button.textContent === '取消输入'));
    confirm.click();
    assert.ok(await uiWaitFor(() => !card.querySelector('.pm-discard-stage')));
    assert.equal(calls.credentialStages.at(-1).mode, 'discard');
    addCustom(card, 'closeout-tiny');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.equal(calls.drafts.at(-1).draft.authMode, 'none');
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
    assert.equal(JSON.stringify({ drafts: calls.drafts, commits: calls.commits, discovery: calls.discovery }).includes('inline-fixture-secret'), false);
  } finally { window.closeModal(); window.close(); }
});

test('inline native clear requires confirmation and commits clear-native without a credential window', async () => {
  const snapshot = credentialReadySnapshot();
  const service = { ...snapshot.services[0], authMode: 'pi-credential',
    credentialState: { state: 'saved', source: 'pi-credential' } };
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', service);
    assert.ok(await uiWaitFor(() => card.querySelector('.pm-clear-credential:not([disabled])')));
    card.querySelector('.pm-clear-credential').click();
    assert.equal(calls.credentialStages.length, 0);
    const confirm = await uiWaitFor(() => [...window.document.getElementById('confirmCard').querySelectorAll('button')]
      .find(button => button.textContent === '保存时清除密钥'));
    assert.ok(confirm);
    confirm.click();
    assert.ok(await uiWaitFor(() => calls.credentialStages.length === 1));
    assert.equal(calls.credentialStages[0].mode, 'clear');
    assert.equal(Object.hasOwn(calls.credentialStages[0], 'input'), false);
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'clear-native' });
  } finally { window.closeModal(); window.close(); }
});

test('inline staging failure keeps the entered key for an explicit retry', async () => {
  const snapshot = credentialReadySnapshot();
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  const stage = api.stageProviderCredential;
  let attempts = 0;
  api.stageProviderCredential = async request => ++attempts === 1
    ? { ok: false, code: 'config_busy', message: '请稍后重试。' } : stage(request);
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    addCustom(card, 'retry-fixture');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => card.querySelector('[role=alert]')));
    assert.equal(card.querySelector('[data-provider-api-key]').value, 'inline-fixture-secret');
    assert.equal(calls.commits.length, 0);
    assert.ok(await uiWaitFor(() => !card.querySelector('.pm-dialog-actions .pm-primary').disabled));
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1), card.querySelector('.pm-alert-host')?.textContent);
    assert.deepEqual(calls.commits[0].credentialAction, { type: 'apply-staged' });
  } finally { window.closeModal(); window.close(); }
});

test('OAuth replacement requires a second explicit confirmation and a fresh request id', async () => {
  const snapshot = credentialReadySnapshot();
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  api.stageProviderCredential = async request => {
    calls.credentialStages.push(clone(request));
    return request.confirmOAuth === true ? { ok: true, credentialState: 'staged' }
      : { ok: false, code: 'oauth_conflict', oauthConflict: true };
  };
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    addCustom(card, 'oauth-fixture');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    const confirm = await uiWaitFor(() => [...window.document.getElementById('confirmCard').querySelectorAll('button')]
      .find(button => button.textContent === '替换登录'));
    assert.ok(confirm);
    assert.equal(calls.commits.length, 0);
    assert.equal(calls.credentialStages.length, 1);
    confirm.click();
    assert.ok(await uiWaitFor(() => calls.commits.length === 1));
    assert.equal(calls.credentialStages.length, 2);
    assert.equal(calls.credentialStages[1].confirmOAuth, true);
    assert.notEqual(calls.credentialStages[1].requestId, calls.credentialStages[0].requestId);
  } finally { window.closeModal(); window.close(); }
});

test('closing a clean editor with typed key asks before discarding it', async () => {
  const snapshot = credentialReadySnapshot();
  const service = { ...snapshot.services[0], authMode: 'pi-credential',
    credentialState: { state: 'saved', source: 'pi-credential' } };
  const { window, api, calls } = boot({ snapshot });
  inlineBridge(window);
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', service);
    assert.ok(await uiWaitFor(() => card.querySelector('[data-provider-api-key]:not([disabled])')));
    enterInlineKey(window, card);
    [...card.querySelectorAll('.pm-dialog-actions button')].find(button => button.textContent === '取消').click();
    assert.ok(await uiWaitFor(() => window.document.getElementById('confirmLayer').hidden === false));
    assert.equal(calls.credentialStages.length, 0);
    assert.equal(calls.commits.length, 0);
  } finally { window.closeModal(); window.close(); }
});

test('inherited selection requires explicit confirmation for unrelated edits', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.selectedModelIds = null;
  service.modelOrder = null;
  let draft = s.draftFromService(service, snapshot);
  assert.equal(s.needsInheritedSelectionConfirmation(draft), true);
  draft = s.reduceDraft(draft, { type: 'field', field: 'displayName', value: '只改名称' });
  assert.equal(s.needsInheritedSelectionConfirmation(draft), true, 'name-only edit must not silently pin inheritance');
  assert.deepEqual(s.toDraftPayload(draft).selectedModelIds, ['fast', 'vision']);
  draft = s.reduceDraft(draft, { type: 'toggle-model', modelId: 'fast', selected: false });
  assert.equal(s.needsInheritedSelectionConfirmation(draft), false, 'an explicit selection change is the user’s own decision');
});

test('explicit selection, zero selection and model order keep their own semantics', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  const explicit = clone(snapshot.services[0]);
  explicit.selectedModelIds = ['vision', 'fast'];
  explicit.modelOrder = ['fast', 'vision'];
  const explicitDraft = s.draftFromService(explicit, snapshot);
  assert.equal(explicitDraft.inheritedSelection, false);
  assert.deepEqual(explicitDraft.order, ['fast', 'vision']);
  assert.equal(s.needsInheritedSelectionConfirmation(explicitDraft), false);

  const zero = clone(snapshot.services[0]);
  zero.selectedModelIds = [];
  zero.modelOrder = [];
  const zeroDraft = s.draftFromService(zero, snapshot);
  assert.equal(zeroDraft.inheritedSelection, false);
  assert.deepEqual(zeroDraft.order, []);
  assert.equal(s.needsInheritedSelectionConfirmation(zeroDraft), false);
  assert.deepEqual(s.toDraftPayload(zeroDraft).selectedModelIds, []);
});

test('removing then re-adding a model clears the remove patch', async () => {
  const s = await import('../public/provider-management/state.js');
  const snapshot = clone(fixture.live.snapshot);
  let draft = s.draftFromService(snapshot.services[0], snapshot);
  draft = s.removeModel(draft, 'fast');
  assert.ok(s.toDraftPayload(draft).modelPatches.some(patch => patch.modelId === 'fast' && patch.operation === 'remove'));
  draft = s.addModel(draft, 'fast');
  const payload = s.toDraftPayload(draft);
  assert.equal(payload.modelPatches.some(patch => patch.modelId === 'fast' && patch.operation === 'remove'), false);
  assert.ok(payload.selectedModelIds.includes('fast'));
});

/* ---------- jsdom：服务选择器 ---------- */

test('chooser filters, keeps subscription disabled, and opens setup without secret inputs', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api);
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '添加 AI 服务');
  const groups = [...card.querySelectorAll('.pm-chooser-group')];
  assert.equal(groups[0].querySelector('.pm-chooser-group-title').textContent, '订阅账户');
  assert.equal(groups[1].querySelector('.pm-service-tile').dataset.serviceId, 'custom');
  assert.equal(card.querySelectorAll('.pm-service-tile').length, 13);

  const search = card.querySelector('.pm-chooser-search');
  search.value = 'deepseek';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('.pm-service-tile')].map(node => node.dataset.serviceId), ['deepseek']);

  search.value = 'claude';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('.pm-service-tile')].map(node => node.dataset.serviceId), ['anthropic-subscription', 'anthropic']);
  const disabled = [...card.querySelectorAll('.pm-service-tile')].find(node => node.dataset.serviceId === 'anthropic-subscription');
  assert.ok(disabled);
  assert.equal(disabled.getAttribute('aria-disabled'), 'true');

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  pick(window, card, 'deepseek');
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '添加 AI 服务');
  assert.ok(card.querySelector('.pm-dialog-subtitle').textContent.includes('DeepSeek'));
  assert.equal(card.querySelector('[data-connection-base-url]').value, 'https://api.deepseek.com');
  assert.equal(card.querySelector('.pm-env-input'), null, 'environment authentication lives in advanced settings');
  assert.equal(advancedField(card, '.pm-env-input').value, '', 'presets use the trusted key channel by default');
  backToConfiguration(card);
  assert.equal(card.querySelector('[data-provider-api-key]').disabled, true);
  assert.ok(card.querySelector('[data-model-pane=candidates]'));
  assert.ok(card.querySelector('[data-model-pane=chosen]'));
  assert.equal(card.querySelector('[data-discovery-status]').dataset.discoveryStatus, 'unsupported');
  assert.equal(card.querySelector('[data-refresh-models]').disabled, true);
});

test('inline credential input stays disabled without the private preload bridge API', () => {
  const granted = clone(fixture.live.snapshot);
  granted.capabilities.privateDesktopBridge = true;
  granted.capabilities.keyStaging = true;
  granted.capabilities.reasons = { ...granted.capabilities.reasons, privateDesktopBridge: null };
  const { window, api } = boot();
  const { card } = openCreate(window, granted, api);
  pick(window, card, 'deepseek');
  const trigger = card.querySelector('[data-provider-api-key]');
  assert.equal(trigger.disabled, true, 'snapshot capability alone must not enable key collection');
  assert.ok(trigger.title.includes('桌面版'), 'the reason must name the missing desktop capability');
  assert.equal(card.querySelector('[data-provider-api-key]').value, '');
});

test('chooser keyboard navigation and IME composition do not fire fake picks', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api);
  const search = card.querySelector('.pm-chooser-search');
  const composition = new window.Event('input', { bubbles: true });
  Object.defineProperty(composition, 'isComposing', { value: true });
  search.value = 'deep';
  search.dispatchEvent(composition);
  assert.equal(card.querySelectorAll('.pm-service-tile').length, 13, 'composition input must not filter');
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(card.querySelectorAll('.pm-service-tile').length, 1);
  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '添加 AI 服务');
  assert.equal(card.querySelector('[data-provider-api-key]').disabled, true);
});

test('chooser tile keyboard activates onPick once without relying on login single-flight', () => {
  const { dom, window, snapshot } = boot();
  try {
    let picked = 0, unavailable = 0;
    const chooser = window.renderServiceChooser({ snapshot,
      onPick: () => { picked++; }, onUnavailable: () => { unavailable++; } });
    window.document.body.append(chooser.node);
    const tile = chooser.node.querySelector('[data-service-id="deepseek"]');
    tile.focus();
    for (const key of ['Enter', ' ']) {
      const before = picked;
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      tile.dispatchEvent(event);
      tile.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true }));
      assert.equal(picked, before + 1, `${key} invokes the public callback exactly once`);
      assert.equal(event.defaultPrevented, true, 'native default cannot create another click');
      tile.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true }));
      assert.equal(picked, before + 1, 'IME confirmation must not pick a service');
    }
    tile.click(); assert.equal(picked, 3, 'pointer click retains the same single callback');
    const disabled = chooser.node.querySelector('[data-service-id="anthropic-subscription"]');
    disabled.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(picked, 3, 'unavailable OAuth cannot be picked');
    assert.equal(unavailable, 1, 'the reason is reported once');
  } finally { dom.window.close(); }
});

test('unsupported subscription card never starts login', async () => {
  const { window, snapshot, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api);
  const sub = [...card.querySelectorAll('.pm-service-tile')].find(node => node.dataset.serviceId === 'anthropic-subscription');
  assert.ok(sub);
  assert.equal(sub.getAttribute('aria-disabled'), 'true');
  sub.click();
  await tick(10);
  assert.equal(calls.auth.length, 0);
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '添加 AI 服务');
});

/* ---------- jsdom：双栏模型与保存 ---------- */

test('edit view preserves chosen order across independent searches and reorder lock', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast']);
  const candidate = card.querySelector('[data-model-search=candidates]');
  candidate.value = 'fast';
  candidate.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast']);
  const chosen = card.querySelector('[data-model-search=chosen]');
  chosen.value = 'vision';
  chosen.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision']);
  assert.ok(card.querySelector('.pm-reorder-lock'));
  assert.equal(card.querySelector('[data-model-handle]').getAttribute('aria-disabled'), 'true');
  chosen.value = '';
  chosen.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast']);
});

test('select-all only changes visible candidates and keyboard reorder updates modelOrder', async () => {
  const { window, snapshot, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  const candidate = card.querySelector('[data-model-search=candidates]');
  candidate.value = 'fast';
  candidate.dispatchEvent(new window.Event('input', { bubbles: true }));
  const selectAll = card.querySelector('[data-select-all-candidates]');
  assert.equal(selectAll.checked, true);
  selectAll.checked = false;
  selectAll.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision']);
  selectAll.checked = true;
  selectAll.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast']);
  candidate.value = '';
  candidate.dispatchEvent(new window.Event('input', { bubbles: true }));
  const handle = card.querySelector('[data-model-handle=vision]');
  handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['fast', 'vision']);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(20);
  assert.equal(calls.drafts.length, 1);
  assert.deepEqual(calls.drafts[0].draft.selectedModelIds, ['fast', 'vision']);
  assert.deepEqual(calls.drafts[0].draft.modelOrder, ['fast', 'vision']);
  assert.equal(calls.commits.length, 1);
  assert.equal(calls.commits[0].action, 'update');
});

test('custom model add rejects duplicates and exposes advanced parameters', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  addCustom(card, 'fast');
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 2, 'duplicate must not be added');
  addCustom(card, 'custom-model');
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast', 'custom-model']);
  const toggle = card.querySelector('[data-model-advanced-toggle=custom-model]');
  assert.ok(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'new custom model opens its parameters');
  assert.ok(card.querySelector('[data-model-advanced=custom-model]'));
  assert.ok(card.querySelector('[data-model-field="custom-model:contextWindow"]'));
  for (const [fieldName, label] of [['name', '显示名'], ['contextWindow', '上下文窗口'], ['maxTokens', '最大输出'], ['reasoning', '推理能力']]) {
    assert.ok(card.querySelector(`[data-model-field="custom-model:${fieldName}"]`).getAttribute('aria-label').startsWith(label));
  }
  toggle.click();
  assert.equal(card.querySelector('[data-model-advanced=custom-model]'), null);
  card.querySelector('[data-model-advanced-toggle=custom-model]').click();
  assert.ok(card.querySelector('[data-model-advanced=custom-model]'));
});

test('duplicate names retain their identity in the service list, row menu and delete confirmation', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.services = ['relay', 'relay-2', 'relay-3'].map(id => ({
    ...snapshot.services[0], displayName: '我的服务', serviceId: id, providerId: id,
  }));
  const { window, dom, calls } = boot({ snapshot });
  try {
    window.openProvidersPanel();
    await tick(20);
    const rows = [...window.document.querySelectorAll('.prov.pm-service-row')];
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map(row => row.textContent)).size, 3);
    for (const row of rows) {
      const id = row.dataset.serviceId;
      assert.ok(row.textContent.includes(id));
      assert.ok(row.getAttribute('aria-label').includes(id));
      assert.ok(row.querySelector('.pm-row-more').getAttribute('aria-label').includes(id));
    }
    const row = rows.find(r => r.dataset.serviceId === 'relay-3');
    row.querySelector('.pm-row-more').click();
    row.querySelector('[data-service-action="删除"]').click(); await tick();
    assert.match(window.document.getElementById('confirmCard').textContent, /我的服务.*relay-3/);
    assert.equal(calls.commits.length, 0);
  } finally { dom.window.close(); }
});

test('pull and connection test focus the invalid Base URL before any request, then allow a corrected pull', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  api.discoverProviderModels = async request => {
    calls.discovery.push(clone(request));
    return { ok: true, operationId: 'fixture-discovery' };
  };
  api.fetchProviderOperation = async () => ({ ok: true, kind: 'discover', state: 'success',
    result: { sourceKind: 'remote', models: [{ modelId: 'new-model', configSource: 'remote', effectiveValues: {} }] } });
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
    const base = () => card.querySelector('[data-connection-base-url]');
    const edit = value => {
      base().value = value;
      base().dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    for (const [button, value] of [['[data-refresh-models]', 'not a url'],
      ['[data-test-connection]', 'https://example.invalid/v1?key=fixture-private-marker']]) {
      edit(value);
      assert.equal(card.querySelector(button).disabled, false);
      card.querySelector(button).click(); await tick();
      assert.equal(calls.drafts.length + calls.credentialStages.length + calls.authorize.length
        + calls.discovery.length + calls.test.length + calls.commits.length, 0);
      assert.equal(base().getAttribute('aria-invalid'), 'true');
      const error = window.document.getElementById(base().getAttribute('aria-describedby'));
      assert.match(error.textContent, /Base URL 必须/);
      assert.equal(window.document.activeElement, base());
      assert.doesNotMatch(card.textContent, /not a url|fixture-private-marker/);
      assert.equal(base().value, value);
    }
    const corrected = base();
    edit('https://fixed.invalid/v1');
    assert.equal(base(), corrected);
    assert.equal(corrected.hasAttribute('aria-invalid'), false);
    assert.doesNotMatch(card.textContent, /Base URL 必须/);
    card.querySelector('[data-refresh-models]').click();
    assert.ok(await uiWaitFor(() => card.querySelector('[data-model-row="new-model"]')));
    assert.equal(calls.drafts.length, 1);
    assert.equal(calls.drafts[0].draft.connection.baseUrl, 'https://fixed.invalid/v1');
    assert.equal(calls.discovery.length, 1);
    assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast']);
  } finally { dom.window.close(); }
});

test('pull validates the endpoint before staging a pending key and retains the masked input', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api, calls, dom } = boot({ snapshot });
  inlineBridge(window);
  try {
    const card = await openInlineCustom(window, snapshot, api);
    const endpoint = card.querySelector('[data-connection-base-url]');
    endpoint.value = 'not a url';
    endpoint.dispatchEvent(new window.Event('input', { bubbles: true }));
    enterInlineKey(window, card);
    card.querySelector('[data-refresh-models]').click(); await tick();
    assert.equal(calls.drafts.length + calls.credentialStages.length + calls.discovery.length, 0);
    assert.equal(card.querySelector('[data-connection-base-url]').getAttribute('aria-invalid'), 'true');
    assert.doesNotMatch(card.textContent, /inline-fixture-secret/);
    const input = card.querySelector('input[type="password"]');
    assert.equal(input?.value === 'inline-fixture-secret', true);
  } finally { dom.window.close(); }
});

test('draft preparation failure is visible beside pull without echoing an API error or starting discovery', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  api.saveProviderDraft = async () => ({ ok: false, code: 'invalid_request', message: 'fixture-private-marker' });
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
    assert.equal(card.querySelector('.pm-discovery-text').textContent, '');
    card.querySelector('[data-refresh-models]').click(); await tick();
    assert.equal(calls.discovery.length, 0);
    assert.match(card.querySelector('.pm-discovery-text').textContent, /草稿/);
    assert.equal(card.querySelector('.pm-discovery-text').getAttribute('role'), 'alert');
    assert.doesNotMatch(card.textContent, /fixture-private-marker/);
    assert.equal(card.querySelector('[data-refresh-models]').disabled, false);
    card.querySelector('[data-test-connection]').click(); await tick();
    assert.match(card.querySelector('.pm-discovery-text').textContent, /连接测试失败.*草稿/);
    card.querySelector('[data-test-model="vision"]').click(); await tick();
    assert.match(card.querySelector('[data-chosen-model="vision"] .pm-model-test-result').textContent, /测试失败.*草稿/);
    assert.doesNotMatch(card.textContent, /fixture-private-marker/);
    assert.equal(calls.test.length, 0);
  } finally { dom.window.close(); }
});

test('a late draft failure belongs to the previous endpoint and cannot mark the new one invalid', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  let finish;
  api.saveProviderDraft = () => new Promise(resolve => { finish = resolve; });
  try {
    const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
    card.querySelector('[data-refresh-models]').click(); await tick();
    const base = card.querySelector('[data-connection-base-url]');
    base.value = 'https://other.invalid/v1';
    base.dispatchEvent(new window.Event('input', { bubbles: true }));
    finish({ ok: false, code: 'draft_conflict', message: 'fixture-private-marker' }); await tick();
    assert.equal(card.querySelector('.pm-discovery-text').textContent, '');
    assert.equal(calls.discovery.length, 0);
    assert.equal(base.hasAttribute('aria-invalid'), false);
  } finally { dom.window.close(); }
});

test('pull with a pending key projects only safe draft failure copy', async () => {
  const snapshot = credentialReadySnapshot();
  snapshot.capabilities.discoveryModes = ['none', 'pi-credential'];
  const { window, api, calls, dom } = boot({ snapshot });
  inlineBridge(window);
  api.saveProviderDraft = async () => ({ ok: false, code: 'config_busy', message: 'fixture-private-marker' });
  try {
    const card = await openInlineCustom(window, snapshot, api);
    enterInlineKey(window, card);
    card.querySelector('[data-refresh-models]').click(); await tick();
    assert.equal(calls.discovery.length + calls.credentialStages.length, 0);
    assert.doesNotMatch(card.textContent, /fixture-private-marker|inline-fixture-secret/);
    assert.match(card.querySelector('[role="alert"]').textContent, /正在被其他进程使用/);
  } finally { dom.window.close(); }
});

test('correcting Base URL clears only the resolved error and keeps focus, draft and submission intact', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  try {
    const { card } = openCreate(window, snapshot, api);
    pick(window, card, 'custom');
    addCustom(card, 'kept');
    const input = (field, value) => {
      field.focus(); field.value = value;
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    input(card.querySelector('[aria-label="服务名称"]'), '');
    input(card.querySelector('[data-connection-base-url]'), 'bad');
    const save = card.querySelector('.pm-dialog-actions .pm-primary');
    save.click(); await tick();
    const url = card.querySelector('[data-connection-base-url]');
    assert.equal(url.getAttribute('aria-invalid'), 'true');
    input(url, 'https://user:pass@bad.test');
    assert.equal(url.getAttribute('aria-invalid'), 'true');
    input(url, 'https://fixed.invalid/v1');
    assert.equal(window.document.activeElement, url);
    assert.equal(url.hasAttribute('aria-invalid'), false);
    assert.equal(url.hasAttribute('aria-describedby'), false);
    assert.doesNotMatch(card.textContent, /Base URL 必须/);
    assert.match(card.querySelector('.pm-status-banner').textContent, /1 处.*服务名称/);
    input(card.querySelector('[aria-label="服务名称"]'), snapshot.services[0].displayName);
    assert.doesNotMatch(card.textContent, /请先修正配置/);
    assert.match(card.querySelector('.pm-dialog-subtitle').textContent, /同名/);
    assert.equal(save.disabled, false);
    assert.equal(calls.drafts.length, 0);
    save.click(); await tick(20);
    assert.equal(calls.drafts[0].draft.connection.baseUrl, 'https://fixed.invalid/v1');
    assert.equal(calls.drafts[0].draft.displayName, snapshot.services[0].displayName);
    assert.notEqual(calls.drafts[0].draft.providerId, snapshot.services[0].providerId);
    assert.deepEqual(calls.drafts[0].draft.selectedModelIds, ['kept']);
    assert.equal(calls.commits.length, 1);
  } finally { dom.window.close(); }
});

test('save reveals and focuses the invalid advanced provider identifier', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  try {
    const { card } = openCreate(window, snapshot, api);
    pick(window, card, 'deepseek');
    addCustom(card, 'kept');
    const invalid = advancedField(card, '.pm-provider-id');
    invalid.value = 'bad id!';
    invalid.dispatchEvent(new window.Event('input', { bubbles: true }));
    backToConfiguration(card);
    card.querySelector('.pm-dialog-actions .pm-primary').click(); await tick();
    const control = card.querySelector('.pm-provider-id');
    assert.equal(control?.getAttribute('aria-invalid'), 'true');
    assert.equal(window.document.activeElement, control);
    assert.equal(calls.drafts.length, 0);
    control.value = 'my-unique-provider';
    control.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(window.document.activeElement, control);
    assert.equal(control.hasAttribute('aria-invalid'), false);
    assert.doesNotMatch(card.textContent, /请先修正配置/);
  } finally { dom.window.close(); }
});

test('advanced Models URL reports its own error and keeps its hint after correction', async () => {
  const { window, snapshot, api, calls, dom } = boot();
  try {
    const { card } = openCreate(window, snapshot, api);
    pick(window, card, 'deepseek');
    addCustom(card, 'kept');
    const selector = '[data-advanced-field="modelsUrl"]';
    const invalid = advancedField(card, selector);
    invalid.value = 'bad';
    invalid.dispatchEvent(new window.Event('input', { bubbles: true }));
    backToConfiguration(card);
    card.querySelector('.pm-dialog-actions .pm-primary').click(); await tick();
    const url = card.querySelector(selector);
    assert.equal(url?.getAttribute('aria-invalid'), 'true');
    assert.equal(window.document.activeElement, url);
    assert.doesNotMatch(card.textContent, /Base URL 必须/);
    url.value = 'https://fixed.invalid/models';
    url.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(url.hasAttribute('aria-invalid'), false);
    assert.match(window.document.getElementById(url.getAttribute('aria-describedby')).textContent, /独立目录地址/);
    assert.doesNotMatch(card.textContent, /请先修正配置/);
    assert.equal(calls.drafts.length, 0);
  } finally { dom.window.close(); }
});

test('late commit cannot close a draft renamed while waiting for the receipt', async () => {
  const { window, snapshot, api, dom } = boot();
  try {
    let finish;
    api.commitProviderDraft = () => new Promise(resolve => { finish = resolve; });
    const { card } = openCreate(window, snapshot, api);
    pick(window, card, 'deepseek');
    addCustom(card, 'kept');
    card.querySelector('.pm-dialog-actions .pm-primary').click(); await tick();
    const name = card.querySelector('[aria-label="服务名称"]');
    name.value = 'Newer draft';
    name.dispatchEvent(new window.Event('input', { bubbles: true }));
    finish({ ok: true, saved: true, serviceId: 'fixture' }); await tick();
    assert.equal(card.isConnected, true);
    assert.equal(name.value, 'Newer draft');
    assert.match(card.textContent, /保存结果未应用/);
    assert.equal(card.hasAttribute('aria-busy'), false);
  } finally { dom.window.close(); }
});

test('a stalled save releases the UI, marks the commit unconfirmed and never automatically resends', async () => {
  const { window, snapshot, api, dom } = boot();
  const nativeTimer = window.setTimeout;
  let expire, signal, late, writes = 0;
  try {
    window.setTimeout = (fn, ms, ...args) => {
      if (ms === 45000) { expire = fn; return -1; }
      return nativeTimer(fn, ms, ...args);
    };
    window.fetch = (url, options) => {
      assert.equal(url, '/api/provider-management/commit');
      writes++;
      signal = options.signal;
      // Simulate a transport that delivers an old response despite cancellation.
      return new Promise(resolve => { late = resolve; });
    };
    delete api.commitProviderDraft;
    const { card } = openCreate(window, snapshot, api);
    pick(window, card, 'deepseek');
    addCustom(card, 'kept');
    const save = card.querySelector('.pm-dialog-actions .pm-primary');
    save.click(); await tick(20);
    assert.equal(save.textContent, '保存中…');
    assert.equal(writes, 1);
    assert.equal(typeof expire, 'function');
    expire(); await tick(20);
    assert.equal(signal.aborted, true);
    assert.equal(save.textContent, '保存服务');
    assert.equal(save.disabled, false);
    assert.equal(card.hasAttribute('aria-busy'), false);
    assert.match(card.textContent, /保存结果待确认/);
    const name = card.querySelector('[aria-label="服务名称"]');
    name.value = 'Still editing';
    name.dispatchEvent(new window.Event('input', { bubbles: true }));
    late({ ok: true, json: async () => ({ ok: true, saved: true, serviceId: 'fixture' }) });
    await tick();
    assert.equal(card.isConnected, true);
    assert.equal(name.value, 'Still editing');
    assert.equal(card.querySelector('[data-chosen-model]').dataset.chosenModel, 'kept');
    assert.equal(writes, 1);
  } finally { window.setTimeout = nativeTimer; dom.window.close(); }
});

test('custom service fields preserve the typed name and endpoint', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'custom');
  const name = card.querySelector('[aria-label="服务名称"]');
  name.value = '我的中转';
  name.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok(card.querySelector('.pm-dialog-subtitle').textContent.includes('我的中转'));
  const base = card.querySelector('[data-connection-base-url]');
  base.value = 'https://relay.example.test/v1';
  base.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(card.querySelector('[data-connection-base-url]').value, 'https://relay.example.test/v1');
});

test('Pi native credential clear is disabled with an accurate reason and never sends none', async () => {
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.authMode = 'pi-credential';
  service.credentialState = { state: 'saved', source: 'pi-credential' };
  const { window, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  const clear = card.querySelector('.pm-clear-credential');
  assert.ok(clear);
  assert.equal(clear.disabled, true);
  assert.equal(clear.textContent, '清除本机凭据');
  assert.ok(clear.title.includes('桌面版'));
  assert.ok(card.querySelector('.pm-clear-note').textContent.includes('桌面版'));
  clear.click();
  await tick(10);
  assert.equal(window.document.getElementById('confirmLayer').hidden, true, 'disabled clear must not open a confirmation');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.commits.length, 1);
  assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  assert.ok(!JSON.stringify(calls).includes('"type":"none"'));
});

test('config-owned credential clear states exactly what will and will not be removed', async () => {
  const { window, snapshot, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  const clear = card.querySelector('.pm-clear-credential');
  assert.ok(clear);
  assert.equal(clear.disabled, false);
  assert.equal(clear.textContent, '清除配置凭据');
  clear.click();
  await tick(10);
  const confirm = window.document.getElementById('confirmCard');
  assert.equal(window.document.getElementById('confirmLayer').hidden, false);
  assert.ok(confirm.textContent.includes('环境变量本身和 Pi 本机登录都不会被删除'));
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '保存时清除配置凭据').click();
  await tick(10);
  assert.ok(card.querySelector('.pm-credential-status').textContent.includes('移除配置中的环境变量引用'));
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.commits.length, 1);
  assert.deepEqual(calls.commits[0].credentialAction, { type: 'none', confirmed: true });
  assert.ok(!card.textContent.includes('Pi 本机凭据已清除'));
});

test('delete confirmation distinguishes config removal from native authentication', async () => {
  const { window } = boot();
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const row = card.querySelector('.prov.pm-service-row');
  row.querySelector('.pm-row-more').click();
  await tick(0);
  row.querySelector('[data-service-action="删除"]').click();
  await tick(0);
  const confirm = window.document.getElementById('confirmCard');
  assert.equal(window.document.getElementById('confirmLayer').hidden, false);
  assert.ok(confirm.textContent.includes('Pi 本机认证'));
  assert.ok(confirm.textContent.includes('内置服务只会停用'));
  assert.ok(confirm.textContent.includes('安全检查会拒绝'));
  assert.ok(!confirm.textContent.includes('模型与凭据会随配置一起移除'));
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '取消').click();
});

test('more menu toggles, closes other rows, and keeps aria-expanded in sync', async () => {
  const { window } = boot();
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const rows = [...card.querySelectorAll('.prov.pm-service-row')];
  assert.equal(rows.length, 2);
  const firstMore = rows[0].querySelector('.pm-row-more');
  const secondMore = rows[1].querySelector('.pm-row-more');
  const firstMenu = rows[0].querySelector('.pm-row-menu');
  const secondMenu = rows[1].querySelector('.pm-row-menu');

  firstMore.click();
  await tick(0);
  assert.equal(firstMenu.hidden, false);
  assert.equal(firstMore.getAttribute('aria-expanded'), 'true');
  firstMore.click();
  await tick(0);
  assert.equal(firstMenu.hidden, true);
  assert.equal(firstMore.getAttribute('aria-expanded'), 'false');

  firstMore.click();
  await tick(0);
  secondMore.click();
  await tick(0);
  assert.equal(firstMenu.hidden, true);
  assert.equal(firstMore.getAttribute('aria-expanded'), 'false');
  assert.equal(secondMenu.hidden, false);
  assert.equal(secondMore.getAttribute('aria-expanded'), 'true');

  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await tick(0);
  assert.equal(secondMenu.hidden, true);
  assert.equal(secondMore.getAttribute('aria-expanded'), 'false');
  assert.equal(window.document.activeElement, secondMore);

  firstMore.click();
  await tick(0);
  window.document.body.click();
  await tick(0);
  assert.equal(firstMenu.hidden, true);
  assert.equal(firstMore.getAttribute('aria-expanded'), 'false');
});

test('inherited model selection asks before an unrelated edit pins it', async () => {
  const snapshot = clone(fixture.live.snapshot);
  const service = clone(snapshot.services[0]);
  service.selectedModelIds = null;
  service.modelOrder = null;
  const { window, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('当前模型集是继承的'));
  const name = card.querySelector('[aria-label="服务名称"]');
  name.value = '只改名称';
  name.dispatchEvent(new window.Event('input', { bubbles: true }));
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(20);
  assert.equal(calls.drafts.length, 0, 'no write before the inheritance decision');
  const confirm = window.document.getElementById('confirmCard');
  assert.equal(window.document.getElementById('confirmLayer').hidden, false);
  assert.ok(confirm.textContent.includes('继承'));
  assert.ok(confirm.textContent.includes('固定为显式选择'));
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '返回检查').click();
  await tick(10);
  assert.equal(calls.drafts.length, 0);
  assert.equal(window.document.getElementById('modal').hidden, false);

  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(20);
  [...window.document.getElementById('confirmCard').querySelectorAll('button')].find(button => button.textContent === '固定并保存').click();
  await tick(30);
  assert.equal(calls.drafts.length, 1);
  assert.deepEqual(calls.drafts[0].draft.selectedModelIds, ['fast', 'vision']);
});

test('management-off add uses the P4 UI over the legacy API without fake fields', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1', name: 'M1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({ snapshot: { ok: false, code: 'unsupported', message: '管理能力未开放' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.ok(card.querySelector('.pm-page-status').textContent.includes('兼容编辑器'));
  card.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.ok(card.querySelector('.pm-chooser'), 'compatibility path must keep the P4 chooser');
  const tile = [...card.querySelectorAll('.pm-service-tile')].find(node => node.dataset.serviceId === 'custom');
  tile.click();
  await tick(10);
  assert.equal(card.querySelector('[aria-label="服务名称"]').readOnly, true, 'legacy display name cannot claim an independent metadata save');
  const id = advancedField(card, '.pm-provider-id');
  id.value = 'legacy-new';
  id.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  const base = card.querySelector('[data-connection-base-url]');
  base.value = 'https://legacy.example.test/v1';
  base.dispatchEvent(new window.Event('input', { bubbles: true }));
  const env = advancedField(card, '.pm-env-input');
  env.value = '$LEGACY_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  addCustom(card, 'legacy-model');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(40);
  assert.equal(calls.drafts.length, 0, 'management API is off; no draft may be sent');
  assert.equal(calls.legacyPosts.length, 1);
  assert.equal(calls.legacyPosts[0].name, 'legacy-new');
  assert.equal(calls.legacyPosts[0].config.baseUrl, 'https://legacy.example.test/v1');
  assert.equal(calls.legacyPosts[0].config.apiKey, '$LEGACY_KEY');
  assert.deepEqual(calls.legacyPosts[0].config.models, [{ id: 'legacy-model' }]);
});

test('management-off edit reuses the same model panes and preserves an existing key', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1', name: 'M1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({ snapshot: { ok: false, code: 'unsupported', message: '管理能力未开放' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const row = card.querySelector('[data-service-name="example"]');
  assert.ok(row);
  assert.equal(row.getAttribute('role'), 'button');
  row.click();
  await tick(30);
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '编辑 AI 服务');
  assert.ok(card.querySelector('.pm-model-panes'));
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('勾选与排序不会保存'));
  const check = card.querySelector('[data-model-check="m1"]');
  check.checked = false;
  check.dispatchEvent(new window.Event('change', { bubbles: true }));
  await tick(0);
  assert.equal(card.querySelector('[data-model-check="m1"]').checked, true, 'legacy selection toggles must not fake a persisted change');
  const clear = card.querySelector('.pm-clear-credential');
  assert.ok(clear);
  assert.equal(clear.disabled, true, 'legacy API cannot clear a config reference either');
  assert.equal(clear.textContent, '清除凭据', 'legacy config references must not be labeled as Pi native credentials');
  card.querySelector('.pm-advanced-entry').click();
  assert.equal(card.querySelector('[data-advanced-field="displayName"]'), null);
  assert.equal(card.querySelector('[data-advanced-field="enabled"]'), null);
  assert.equal(card.querySelector('[data-advanced-field="piRegistrationReference"]'), null);
  assert.equal(card.querySelector('.pm-env-input').disabled, false, 'legacy mode retains non-secret environment references');
  backToConfiguration(card);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(40);
  assert.equal(calls.legacyPosts.length, 1);
  assert.equal(calls.legacyPosts[0].name, 'example');
  assert.equal(calls.legacyPosts[0].config.apiKey, undefined, 'omitting apiKey preserves the existing value in the legacy merge');
  assert.deepEqual(calls.legacyPosts[0].config.models, [{ id: 'm1', name: 'M1' }]);
});

test('legacy delete asks first and cancel never sends DELETE', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({ snapshot: { ok: false, code: 'unsupported' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  const row = window.document.querySelector('.prov[data-service-name="example"]');
  assert.ok(row, 'legacy row must render');
  row.querySelector('.prov-del').click();
  await tick(0);
  const confirm = window.document.getElementById('confirmCard');
  assert.equal(window.document.getElementById('confirmLayer').hidden, false, 'delete must ask before writing');
  assert.ok(confirm.textContent.includes('Pi 模型配置'), 'confirmation must say what is removed');
  assert.ok(confirm.textContent.includes('Pi 本机认证'), 'confirmation must distinguish native auth');
  assert.ok(confirm.textContent.includes('环境变量'), 'confirmation must distinguish environment variables');
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '取消').click();
  await tick(20);
  assert.equal(calls.legacyDeletes.length, 0, 'cancel must not send DELETE');
  assert.ok(window.document.querySelector('.prov[data-service-name="example"]'), 'row must remain after cancel');
});

test('legacy delete supports keyboard confirmation and sends exactly one DELETE', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({ snapshot: { ok: false, code: 'unsupported' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  const row = window.document.querySelector('.prov[data-service-name="example"]');
  const del = row.querySelector('.prov-del');
  del.focus();
  del.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick(0);
  assert.equal(window.document.getElementById('confirmLayer').hidden, false, 'keyboard activation must ask');
  [...window.document.getElementById('confirmCard').querySelectorAll('button')].find(button => button.textContent === '删除').click();
  await tick(30);
  assert.equal(calls.legacyDeletes.length, 1, 'confirm must send one DELETE');
  assert.ok(calls.legacyDeletes[0].endsWith('/api/providers/example'));
  assert.equal(window.document.getElementById('confirmLayer').hidden, true);
});

test('legacy delete failure keeps the row and shows the real error', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({
    snapshot: { ok: false, code: 'unsupported' },
    legacyData,
    legacyDelete: { status: 423, body: { ok: false, error: '供应商配置正在被其他进程使用' } },
  });
  window.openProvidersPanel();
  await tick(20);
  const row = window.document.querySelector('.prov[data-service-name="example"]');
  row.querySelector('.prov-del').click();
  await tick(0);
  [...window.document.getElementById('confirmCard').querySelectorAll('button')].find(button => button.textContent === '删除').click();
  await tick(30);
  assert.equal(calls.legacyDeletes.length, 1);
  assert.ok(window.document.querySelector('.prov[data-service-name="example"]'), 'failed delete must keep the list');
  assert.ok(window.document.getElementById('toasts').textContent.includes('供应商配置正在被其他进程使用'));
});

test('reload keeps the current conversation thread', async () => {
  const { window, calls } = boot();
  const thread = window.document.createElement('div');
  thread.className = 'thread';
  thread.innerHTML = '<article class="msg">fixture conversation must stay</article>';
  window.document.getElementById('stream').appendChild(thread);
  window.S.thread = thread;
  const result = await window.reloadPi();
  await tick(0);
  assert.equal(result, true);
  assert.equal(calls.restart.length, 1);
  assert.ok(thread.textContent.includes('fixture conversation must stay'), 'reload must not clear the visible thread');
});

test('failed reload keeps the thread and shows the real error', async () => {
  const { window, calls } = boot({ restart: { status: 500, body: { ok: false, error: 'fixture restart failed' } } });
  const thread = window.document.createElement('div');
  thread.className = 'thread';
  thread.innerHTML = '<article class="msg">fixture conversation survives failure</article>';
  window.document.getElementById('stream').appendChild(thread);
  window.S.thread = thread;
  const result = await window.reloadPi();
  await tick(0);
  assert.equal(result, false);
  assert.equal(calls.restart.length, 1);
  assert.ok(thread.textContent.includes('fixture conversation survives failure'));
  assert.ok(window.document.getElementById('toasts').textContent.includes('fixture restart failed'));
});

test('Provider modal exposes one add and reload, and reload waits for confirmation', async () => {
  const { dom, window, calls } = boot();
  try {
    window.openProvidersPanel();
    await tick();
    const doc = window.document;
    const card = doc.getElementById('modalCard');
    const confirm = doc.getElementById('confirmCard');
    assert.equal([...card.querySelectorAll('button')].filter(button => button.textContent.includes('添加服务')).length, 1);
    const reloads = [...card.querySelectorAll('button')].filter(button => button.textContent === '重载 pi 配置');
    assert.equal(reloads.length, 1);
    assert.equal(card.querySelector('.modal-actions').textContent, '关闭');
    assert.doesNotMatch(card.textContent, /models\.json/);
    const reload = reloads[0];
    reload.focus();
    reload.click();
    assert.equal(calls.restart.length, 0);
    reload.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick();
    assert.equal(calls.restart.length, 0);
    assert.equal(doc.activeElement, reload);
    reload.click();
    [...confirm.querySelectorAll('button')].find(button => button.textContent === '重启 pi').click();
    await tick();
    assert.equal(calls.restart.length, 1);
    assert.equal(doc.activeElement, reload);
    assert.equal(reload.hasAttribute('aria-busy'), false);
    assert.equal(doc.getElementById('modal').hidden, false);
  } finally {
    dom.window.close();
  }
});

test('clone setup shows a neutral credential state and no credential controls', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api, 'clone', snapshot.services[0]);
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '复制 AI 服务');
  assert.ok(card.querySelector('.pm-clone-credential').textContent.includes('复制不携带凭据'));
  assert.equal(card.querySelector('[data-connection-base-url]').value, snapshot.services[0].connection.baseUrl);
  assert.equal(card.querySelector('.pm-env-input'), null);
  assert.equal(card.querySelector('[data-credential-trigger]'), null);
  assert.equal(card.querySelector('.pm-clear-credential'), null);
  assert.equal(card.querySelector('.pm-change-service'), null);
  assert.equal(card.querySelector('[data-provider-api-key]'), null);
  card.querySelector('.pm-advanced-entry').click();
  const localReference = card.querySelector('[data-advanced-field="piRegistrationReference"]');
  assert.equal(localReference, null, 'clone carries no local registration reference');
  assert.equal(card.querySelector('.pm-env-input').value, '');
  assert.equal(card.querySelector('.pm-env-input').disabled, true);
});

test('raw key in the env field is blocked before any write', async () => {
  const { window, snapshot, api, calls } = boot();
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'custom');
  card.querySelector('[data-connection-base-url]').value = 'https://example.invalid/v1';
  card.querySelector('[data-connection-base-url]').dispatchEvent(new window.Event('input', { bubbles: true }));
  const env = advancedField(card, '.pm-env-input');
  env.value = 'raw-secret-key';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  addCustom(card, 'demo-model');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(20);
  assert.equal(calls.drafts.length, 0, 'must not send draft with invalid env reference');
  assert.equal(calls.commits.length, 0);
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('环境变量引用'));
  const retry = card.querySelector('.pm-dialog-actions .pm-primary');
  assert.equal(retry.textContent, '保存服务');
  assert.equal(retry.disabled, false);
  assert.equal(card.hasAttribute('aria-busy'), false);
  const reference = card.querySelector('.pm-env-input');
  assert.equal(reference?.getAttribute('aria-invalid'), 'true');
  assert.equal(window.document.activeElement, reference);
  backToConfiguration(card);
  assert.equal(card.querySelector('[data-provider-api-key]').value, '');
});

test('save sends the frozen draft/commit payload and closes on success', async () => {
  const { window, snapshot, api, calls } = boot();
  const { card, saved } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  addCustom(card, 'deepseek-chat');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.drafts.length, 1);
  assert.equal(calls.commits.length, 1);
  const draft = calls.drafts[0].draft;
  assert.equal(draft.providerId, 'deepseek-api');
  assert.equal(draft.authMode, 'none');
  assert.equal(draft.connection.baseUrl, 'https://api.deepseek.com');
  assert.deepEqual(draft.selectedModelIds, ['deepseek-chat']);
  assert.ok(!JSON.stringify(calls).includes('raw-secret'));
  assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  assert.equal(calls.commits[0].action, 'create');
  assert.equal(saved.length, 1);
  assert.equal(window.document.getElementById('modal').hidden, true);
});

test('commit conflict keeps the draft and offers safe continuation', async () => {
  const { window, snapshot, api, calls } = boot();
  api.commitProviderDraft = async request => {
    calls.commits.push(clone(request));
    return { ok: false, code: 'config_conflict', message: '供应商配置已变化，请重读后保存。' };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  addCustom(card, 'deepseek-chat');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(window.document.getElementById('modal').hidden, false);
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('保存时发现版本变化'));
  assert.ok([...card.querySelectorAll('.pm-status-banner button')].some(button => button.textContent === '重读并继续'),
    'string snapshot revision must still allow reading the latest config');
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 1);
  assert.equal(card.querySelector('[data-chosen-model]').dataset.chosenModel, 'deepseek-chat');
  assert.ok(card.querySelector('.pm-dialog-actions .pm-primary'));
});

test('lost commit response retries the same request ids without resending the draft', async () => {
  const { window, snapshot, api, calls } = boot();
  let first = true;
  api.commitProviderDraft = async request => {
    calls.commits.push(clone(request));
    if (first) {
      first = false;
      return { ok: false, network: true, error: 'offline' };
    }
    return { ok: true, serviceId: 'fixture', saved: true, credentialSaved: null, credentialState: 'saved', sync: { state: 'pending' }, revision: 'config-rev-next' };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  addCustom(card, 'deepseek-chat');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.drafts.length, 1);
  assert.equal(calls.commits.length, 1);
  const draftRequestId = calls.drafts[0].requestId;
  const commitRequestId = calls.commits[0].requestId;
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.drafts.length, 1, 'an unchanged draft must not be sent again');
  assert.equal(calls.commits.length, 2);
  assert.equal(calls.drafts[0].requestId, draftRequestId);
  assert.equal(calls.commits[1].requestId, commitRequestId);
});

test('reload and continue rotates request ids for the new revision', async () => {
  const { window, snapshot, api, calls } = boot();
  let first = true;
  api.commitProviderDraft = async request => {
    calls.commits.push(clone(request));
    if (first) {
      first = false;
      snapshot.revision = 'config-rev-2';
      return { ok: false, code: 'config_conflict', message: '供应商配置已变化，请重读后保存。' };
    }
    return { ok: true, serviceId: 'fixture', saved: true, credentialSaved: null, credentialState: 'saved', sync: { state: 'pending' }, revision: 'config-rev-3' };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  addCustom(card, 'deepseek-chat');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  const keep = [...card.querySelectorAll('.pm-status-banner button')].find(button => button.textContent === '重读并继续');
  assert.ok(keep);
  keep.click();
  await tick(30);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.drafts.length, 2);
  assert.notEqual(calls.drafts[1].requestId, calls.drafts[0].requestId);
  assert.equal(calls.drafts[1].expectedRevision, 'config-rev-2');
  assert.equal(calls.commits[1].expectedRevision, 'config-rev-2');
  assert.notEqual(calls.commits[1].requestId, calls.commits[0].requestId);
});

test('create credential conflict does not offer a clone with no source service', async () => {
  const { window, snapshot, api } = boot();
  const { providerContractError } = await import('../public/provider-management/contract.js');
  let error = 'credential_unavailable';
  api.commitProviderDraft = async () => providerContractError(error);
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'custom');
  card.querySelector('[aria-label="服务名称"]').value = 'Fixture';
  card.querySelector('[aria-label="服务名称"]').dispatchEvent(new window.Event('input', { bubbles: true }));
  const providerId = advancedField(card, '.pm-provider-id');
  providerId.value = 'fixture-create';
  providerId.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  card.querySelector('[data-connection-base-url]').value = 'https://example.invalid/v1';
  card.querySelector('[data-connection-base-url]').dispatchEvent(new window.Event('input', { bubbles: true }));
  const env = advancedField(card, '.pm-env-input');
  env.value = '$FIXTURE_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  addCustom(card, 'fixture-model');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  const inaccessible = card.querySelector('.pm-status-banner');
  assert.match(inaccessible.textContent, /无法确认 Pi/);
  assert.doesNotMatch(inaccessible.textContent, /已有认证凭据|修改供应商标识/);
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 1);
  error = 'credential_conflict';
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  const actions = [...card.querySelectorAll('.pm-status-banner button')].map(button => button.textContent);
  assert.ok(!actions.includes('保留草稿并复制为新服务'));
  assert.ok(actions.includes('修改供应商标识'));
  card.querySelector('.pm-status-banner button').click();
  const focused = card.querySelector('[data-advanced-view] .pm-provider-id');
  assert.equal(focused.value, 'fixture-create');
  assert.equal(window.document.activeElement, focused);
});

test('network failure keeps draft and does not close', async () => {
  const { window, snapshot, api, calls } = boot();
  api.saveProviderDraft = async request => {
    calls.drafts.push(clone(request));
    return { ok: false, network: true, error: 'offline' };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  addCustom(card, 'deepseek-chat');
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(20);
  assert.equal(window.document.getElementById('modal').hidden, false);
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('网络连接失败'));
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 1);
});

test('advanced view returns on Escape and cancel respects dirty drafts', async () => {
  const { window, snapshot, api } = boot();
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  card.querySelector('.pm-advanced-entry').click();
  assert.ok(card.querySelector('[data-advanced-view]'));
  assert.ok(card.querySelector('[data-advanced-field="providerId"]'));
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await tick(0);
  assert.equal(card.querySelector('[data-advanced-view]'), null);
  assert.ok(card.querySelector('.pm-model-panes'));

  addCustom(card, 'dirty-model');
  [...card.querySelectorAll('.pm-dialog-actions .pm-btn')].find(button => button.textContent === '取消').click();
  await tick(0);
  assert.equal(window.document.getElementById('confirmLayer').hidden, false);
  const confirmCard = window.document.getElementById('confirmCard');
  [...confirmCard.querySelectorAll('button')].find(button => button.textContent === '继续编辑').click();
  await tick(0);
  assert.equal(window.document.getElementById('modal').hidden, false);
});

test('page list renders management services, badges, and opens the new chooser', async () => {
  const { window, calls } = boot();
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.equal(card.querySelector('.settings-page-title').textContent, '模型供应商');
  assert.equal(card.querySelectorAll('.prov').length, 2);
  assert.ok(card.querySelector('.prov-warn').textContent.includes('EXAMPLE_KEY'));
  assert.ok(card.querySelector('.pm-badge'));
  assert.ok(card.querySelector('.prov-catalog-info span').textContent.includes('2 个自定义服务'));
  card.querySelector('.prov-btn-main').click();
  await tick(0);
  assert.ok(card.querySelector('.pm-chooser'));
  assert.equal(calls.legacy.length > 0, true);
});

test('management unsupported still renders the legacy provider list', async () => {
  const { window } = boot({ snapshot: { ok: false, code: 'unsupported', message: '管理能力未开放' } });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.equal(card.querySelectorAll('.prov').length, 1);
  assert.ok(card.textContent.includes('example'));
  assert.ok(!card.textContent.includes('管理能力未开放'));
});

test('management 500 is not treated as disabled and never falls back to legacy writes', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls } = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 500, body: { ok: false, error: 'fixture internal failure' } },
    legacyData,
  });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.equal(card.querySelectorAll('.prov[data-service-name]').length, 0, '500 must not render the legacy list');
  assert.ok(card.querySelector('.pm-management-error'), '500 must render a retryable error state');
  assert.ok(card.textContent.includes('500'));
  card.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(calls.legacyPosts.length, 0, 'an API error must not become a legacy write');
  assert.equal(card.querySelector('.pm-dialog-title'), null, 'an API error must not open the legacy editor');
});

test('management network failure and 403 do not enable the legacy editor', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'm1' }] } },
    keyStates: {},
  };
  const network = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 0, body: null, network: true },
    legacyData,
  });
  network.window.openProvidersPanel();
  await tick(20);
  const networkCard = network.window.document.getElementById('modalCard');
  assert.equal(networkCard.querySelectorAll('.prov[data-service-name]').length, 0);
  assert.ok(networkCard.textContent.includes('无法连接'));
  networkCard.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(network.calls.legacyPosts.length, 0);

  const forbidden = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 403, body: { ok: false, error: 'fixture forbidden' } },
    legacyData,
  });
  forbidden.window.openProvidersPanel();
  await tick(20);
  const forbiddenCard = forbidden.window.document.getElementById('modalCard');
  assert.equal(forbiddenCard.querySelectorAll('.prov[data-service-name]').length, 0);
  assert.ok(forbiddenCard.textContent.includes('403'));
  forbiddenCard.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(forbidden.calls.legacyPosts.length, 0);
});

test('malformed management response is a contract error, not feature-off', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'm1' }] } },
    keyStates: {},
  };
  const { window, calls } = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 200, body: null, malformed: true },
    legacyData,
  });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.equal(card.querySelectorAll('.prov[data-service-name]').length, 0);
  assert.ok(card.textContent.includes('无法识别'));
  card.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(calls.legacyPosts.length, 0);
  assert.equal(card.querySelector('.pm-dialog-title'), null);
});

test('management 200 with a foreign body is a contract error, not feature-off', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'm1' }] } },
    keyStates: {},
  };
  const { window, calls } = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 200, body: { ok: true, providers: {} } },
    legacyData,
  });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.equal(card.querySelectorAll('.prov[data-service-name]').length, 0);
  assert.ok(card.textContent.includes('无法识别的数据'));
  card.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(calls.legacyPosts.length, 0);
  assert.equal(card.querySelector('.pm-dialog-title'), null);
});

test('legacy mode rechecks management before adding after an API failure', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'm1' }] } },
    keyStates: {},
  };
  const { window, calls, managementReply } = boot({ snapshot: { ok: false, code: 'unsupported' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  assert.ok(card.querySelector('.prov[data-service-name="example"]'));
  managementReply.status = 500;
  managementReply.body = { ok: false, error: 'fixture internal failure' };
  card.querySelector('.prov-btn-main').click();
  await tick(30);
  assert.equal(calls.legacyPosts.length, 0, 'a stale compatibility flag must not write after management errors');
  assert.equal(card.querySelector('.pm-dialog-title'), null);
  assert.ok(card.querySelector('.pm-management-error') || window.document.getElementById('toasts').textContent.includes('500'));
});

test('legacy editor refuses to save if management stops being explicitly disabled', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { baseUrl: 'https://example.invalid/v1', api: 'openai-completions', models: [{ id: 'm1' }] } },
    keyStates: { example: { kind: 'env', ok: true, note: '' } },
  };
  const { window, calls, managementReply } = boot({ snapshot: { ok: false, code: 'unsupported' }, legacyData });
  window.openProvidersPanel();
  await tick(20);
  window.document.querySelector('.prov[data-service-name="example"]').click();
  await tick(30);
  const card = window.document.getElementById('modalCard');
  assert.ok(card.querySelector('.pm-dialog-title'));
  managementReply.status = 500;
  managementReply.body = { ok: false, error: 'fixture internal failure' };
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(40);
  assert.equal(calls.legacyPosts.length, 0, 'legacy commit must revalidate management eligibility');
  assert.ok(card.querySelector('.pm-status-banner').textContent.includes('管理接口'));
});

test('management error retry re-reads the management snapshot', async () => {
  const legacyData = {
    ok: true,
    path: 'C:\\fixture\\models.json',
    revision: 7,
    providers: { example: { models: [{ id: 'm1' }] } },
    keyStates: {},
  };
  const { window, calls, managementReply } = boot({
    snapshot: { ok: false, error: 'fixture failure' },
    managementReply: { status: 500, body: { ok: false, error: 'fixture internal failure' } },
    legacyData,
  });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const retry = [...card.querySelectorAll('button')].find(button => button.textContent === '重试');
  assert.ok(retry, 'error state must provide a retry entry');
  managementReply.status = 200;
  managementReply.body = clone(fixture.live.snapshot);
  retry.click();
  await tick(40);
  assert.equal(calls.managementGets.length >= 2, true);
  assert.equal(card.querySelectorAll('.prov.pm-service-row').length, 2, 'retry must render the management list');
});

test('provider row menu disables connection test with the real discovery reason', async () => {
  const { window, calls } = boot();
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const row = card.querySelector('.prov.pm-service-row');
  const more = row.querySelector('.pm-row-more');
  more.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick(0);
  assert.equal(card.querySelector('.pm-dialog-title'), null, 'keyboard on the menu button must not open the edit dialog');
  more.click();
  await tick(0);
  assert.deepEqual([...row.querySelectorAll('[data-service-action]')].map(item => item.textContent), ['编辑', '复制', '测试连接', '停用', '删除']);
  const testItem = row.querySelector('[data-service-action="测试连接"]');
  assert.equal(testItem.disabled, true);
  assert.equal(testItem.title, '当前后端未提供自动发现能力');
  row.querySelector('[data-service-action="停用"]').click();
  await tick(0);
  assert.equal(window.document.getElementById('confirmLayer').hidden, false);
  [...window.document.getElementById('confirmCard').querySelectorAll('button')].find(button => button.textContent === '停用').click();
  await tick(30);
  assert.equal(calls.commits.length, 1);
  assert.equal(calls.commits[0].action, 'disable');
  assert.equal(calls.commits[0].serviceId, 'example-ai');
});

test('disabled service re-enables through the metadata-only enable action', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.services[0].enabled = false;
  const { window, calls } = boot({ snapshot });
  window.openProvidersPanel();
  await tick(20);
  const row = window.document.getElementById('modalCard').querySelector('.prov.pm-service-row');
  assert.equal(row.classList.contains('is-disabled'), true);
  row.querySelector('.pm-row-more').click();
  await tick(0);
  row.querySelector('[data-service-action="启用"]').click();
  await tick(30);
  // P6：与停用对称，不再构造草稿（部分服务的 connection 为空，draft 合同无法表达）。
  assert.equal(calls.drafts.length, 0);
  assert.equal(calls.commits.length, 1);
  assert.equal(calls.commits[0].action, 'enable');
  assert.equal(calls.commits[0].serviceId, 'example-ai');
});

test('service menu clones without copying credentials and deletes only after confirmation', async () => {
  const { window, calls } = boot();
  window.openProvidersPanel();
  await tick(20);
  let card = window.document.getElementById('modalCard');
  let row = card.querySelector('.prov.pm-service-row');
  row.querySelector('.pm-row-more').click();
  await tick(0);
  row.querySelector('[data-service-action="复制"]').click();
  await tick(10);
  assert.equal(card.querySelector('.pm-dialog-title').textContent, '复制 AI 服务');
  assert.equal(advancedField(card, '.pm-provider-id').value, 'example-ai-copy');
  backToConfiguration(card);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.drafts.length, 1);
  assert.equal(calls.drafts[0].draft.providerId, 'example-ai-copy');
  assert.equal(calls.commits.length, 1);
  assert.equal(calls.commits[0].action, 'clone');
  assert.equal(calls.commits[0].serviceId, 'example-ai');
  assert.deepEqual(calls.commits[0].credentialAction, { type: 'keep' });
  assert.equal(window.document.getElementById('modal').hidden, true);

  window.openProvidersPanel();
  await tick(20);
  card = window.document.getElementById('modalCard');
  row = card.querySelector('.prov.pm-service-row');
  row.querySelector('.pm-row-more').click();
  await tick(0);
  row.querySelector('[data-service-action="删除"]').click();
  await tick(0);
  [...window.document.getElementById('confirmCard').querySelectorAll('button')].find(button => button.textContent === '删除').click();
  await tick(30);
  assert.equal(calls.commits.length, 2);
  assert.equal(calls.commits[1].action, 'delete');
  assert.equal(calls.commits[1].serviceId, 'example-ai');
});

test('CSS carries the 1040x720 shell, four-column chooser, dual panes, and breakpoints', () => {
  const css = fs.readFileSync(path.join(pub, 'provider-management.css'), 'utf8');
  assert.ok(css.includes('width: min(1040px, calc(100vw - 48px))'));
  assert.ok(css.includes('height: min(720px, calc(100dvh - 64px))'));
  assert.ok(css.includes('grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))'));
  assert.ok(css.includes('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)'));
  assert.ok(css.includes('@media (max-width: 940px)'));
  assert.ok(css.includes('@media (max-width: 720px)'));
  assert.ok(css.includes('@media (max-width: 480px)'));
  assert.ok(css.includes('var(--ds-bg-'));
  const dialogSource = fs.readFileSync(path.join(pub, 'provider-management/dialog.js'), 'utf8');
  assert.ok(!dialogSource.includes("type: 'password'"));
  assert.ok(!dialogSource.includes('type="password"'));
});

test('lock icon renders a real rect body instead of an invalid path', async () => {
  /* P6 回归：icon() 曾把 'rect:...' 规格写进 path 的 d（"5,10,14,10,2"），
   * 真实 Chromium 报非法 path 且锁体不显示。 */
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:7788/' });
  const previous = global.document;
  global.document = dom.window.document;
  try {
    const { icon } = await import('../public/provider-management/dom.js');
    const svg = icon('lock', 16);
    const rect = svg.querySelector('rect');
    assert.ok(rect, 'lock body rect exists');
    assert.equal(rect.getAttribute('x'), '5');
    assert.equal(rect.getAttribute('y'), '10');
    assert.equal(rect.getAttribute('width'), '14');
    assert.equal(rect.getAttribute('height'), '10');
    assert.equal(rect.getAttribute('rx'), '2');
    assert.equal(svg.querySelectorAll('path').length, 1);
    assert.equal(svg.querySelector('path').getAttribute('d'), 'M8 10V7a4 4 0 0 1 8 0v3');
  } finally {
    if (previous === undefined) delete global.document; else global.document = previous;
  }
});

test('re-selecting a model after refresh clears its pending remove patch', async () => {
  const s = await import('../public/provider-management/state.js');
  const store = s.createDraftStore(s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }));
  store.dispatch({ type: 'merge-models', models: [{ modelId: 'refresh-model', configSource: 'remote', effectiveValues: { name: 'Refresh Model' } }] });
  store.dispatch({ type: 'toggle-model', modelId: 'refresh-model', selected: true });
  store.dispatch({ type: 'remove-model', modelId: 'refresh-model' });
  assert.deepEqual(store.get().removed, ['refresh-model']);
  // 刷新把同一 ID 重新带回候选；再次勾选必须撤销待删除补丁（P6 回归）。
  store.dispatch({ type: 'merge-models', models: [{ modelId: 'refresh-model', configSource: 'remote', effectiveValues: { name: 'Refresh Model' } }] });
  store.dispatch({ type: 'toggle-model', modelId: 'refresh-model', selected: true });
  const draft = store.get();
  assert.deepEqual(draft.removed, []);
  assert.deepEqual(draft.order, ['refresh-model']);
  assert.deepEqual(s.draftPatches(draft), [{ modelId: 'refresh-model', operation: 'upsert' }]);
  assert.ok(!s.draftPatches(draft).some(patch => patch.operation === 'remove'));
});

test('discovered metadata is display-only and never enters model patches', async () => {
  const s = await import('../public/provider-management/state.js');
  const record = s.createModelRecord({ modelId: 'meta-model', providerId: 'fixture', configSource: 'remote',
    effectiveValues: { name: 'Meta Model', contextWindow: 12345, maxTokens: 4096, reasoning: true, input: ['text', 'image'] },
    editableOverrides: {} });
  assert.equal(record.name, null, 'discovered name is not an editable override');
  assert.equal(record.contextWindow, null);
  assert.deepEqual(record.displayValues, { name: 'Meta Model', contextWindow: 12345, maxTokens: 4096, reasoning: true, input: ['text', 'image'] });
  const store = s.createDraftStore(s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }));
  store.dispatch({ type: 'merge-models', models: [{ modelId: 'meta-model', configSource: 'remote',
    effectiveValues: { name: 'Meta Model', contextWindow: 12345 } }] });
  store.dispatch({ type: 'toggle-model', modelId: 'meta-model', selected: true });
  assert.deepEqual(s.draftPatches(store.get()), [{ modelId: 'meta-model', operation: 'upsert' }],
    'selection alone must not persist discovered metadata as an override');
});

test('a disabled OAuth service can be enabled again from the row menu', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.services.push({ serviceId: 'oauth-fixture', providerId: 'fixture-oauth', catalogId: null, displayName: '订阅账户 Fixture',
    enabled: false, connection: null, credentialState: { state: 'saved', source: 'pi-credential' }, authMode: 'oauth',
    models: [], selectedModelIds: [], modelOrder: [], readOnly: false, compatibility: 'unknown' });
  const { window, calls } = boot({ snapshot });
  window.openProvidersPanel();
  await tick(20);
  const card = window.document.getElementById('modalCard');
  const row = [...card.querySelectorAll('.prov.pm-service-row')].find(node => node.textContent.includes('订阅账户 Fixture'));
  assert.ok(row, 'disabled OAuth row rendered');
  row.querySelector('.pm-row-more').click();
  await tick(0);
  const enable = row.querySelector('[data-service-action="启用"]');
  assert.ok(enable, 'enable action exists');
  assert.equal(enable.disabled, false, 'enable must not be disabled for OAuth services');
  enable.click();
  await tick(40);
  const commit = calls.commits[calls.commits.length - 1];
  assert.ok(commit, 'enable commits a metadata-only action');
  assert.equal(commit.action, 'enable');
  assert.equal(commit.serviceId, 'oauth-fixture');
  assert.equal(calls.drafts.length, 0, 'enable must not need a draft (subscription services have no connection)');
});

test('first builtin model override asks for confirmation and retries once', async () => {
  const { window, snapshot, api, calls } = boot();
  let attempts = 0;
  api.commitProviderDraft = async request => {
    calls.commits.push(clone(request));
    attempts += 1;
    if (attempts === 1) return { ok: false, code: 'invalid_request', message: '请求字段无效。', fieldErrors: { confirmBuiltinOverride: 'invalid' } };
    return { ok: true, serviceId: request.serviceId || 'example-ai', saved: true, credentialSaved: null, credentialState: 'none',
      sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'next' };
  };
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  addCustom(card, 'override-model');
  await tick(10);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(30);
  assert.equal(calls.commits.length, 1);
  const confirm = window.document.getElementById('confirmCard');
  assert.equal(window.document.getElementById('confirmLayer').hidden, false, 'override confirmation appears');
  assert.ok(confirm.textContent.includes('覆盖内置模型配置'));
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '覆盖并保存').click();
  await tick(50);
  assert.equal(calls.commits.length, 2, 'confirm retries exactly once');
  assert.equal(calls.drafts.at(-1).draft.confirmBuiltinOverride, true);
});

/* ---------- P6 FIX-01/03：缓存首屏与显示回退 ---------- */

const uiWaitFor = async (check, timeoutMs = 3000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = check();
    if (value) return value;
    await tick(10);
  }
  return null;
};

function snapshotWithModel(configSource) {
  const snapshot = clone(fixture.live.snapshot);
  const service = snapshot.services[0];
  service.models = [{ modelId: 'cfg-model', providerId: service.providerId, configSource,
    effectiveValues: { name: 'Config Model', contextWindow: 32000, maxTokens: 4096, toolCalling: null, streaming: null },
    editableOverrides: { name: 'Config Model', contextWindow: 32000, maxTokens: 4096 } }];
  service.selectedModelIds = ['cfg-model'];
  service.modelOrder = ['cfg-model'];
  return { snapshot, service };
}

test('fresh remote results upgrade untouched cache candidates only', async () => {
  const s = await import('../public/provider-management/state.js');
  const makeDraft = () => s.createDraftStore(s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }));
  const store = makeDraft();
  store.dispatch({ type: 'merge-models', models: [{ modelId: 'c1', configSource: 'cache', cacheStale: true, effectiveValues: { name: 'Cached' } }] });
  assert.equal(store.get().models.find(model => model.modelId === 'c1').source, 'cache');
  assert.equal(store.get().models.find(model => model.modelId === 'c1').cachedStale, true);
  store.dispatch({ type: 'merge-models', models: [{ modelId: 'c1', configSource: 'remote', effectiveValues: { name: 'Remote' } }] });
  assert.equal(store.get().models.find(model => model.modelId === 'c1').source, 'remote');
  assert.equal(store.get().models.find(model => model.modelId === 'c1').cachedStale, false);

  const edited = makeDraft();
  edited.dispatch({ type: 'merge-models', models: [{ modelId: 'c2', configSource: 'cache', effectiveValues: { name: 'Cached 2' } }] });
  edited.dispatch({ type: 'toggle-model', modelId: 'c2', selected: true });
  edited.dispatch({ type: 'model-field', modelId: 'c2', field: 'contextWindow', value: 1000 });
  edited.dispatch({ type: 'merge-models', models: [{ modelId: 'c2', configSource: 'remote', effectiveValues: { name: 'Remote 2' } }] });
  const kept = edited.get().models.find(model => model.modelId === 'c2');
  assert.equal(kept.source, 'cache', 'edited cache candidate is not overwritten by refresh');
  assert.equal(kept.contextWindow, 1000);
});

test('edit dialog shows matching cache candidates without network or selection changes', async () => {
  const { window, snapshot, api, calls } = boot();
  const service = snapshot.services[0];
  const originalSelection = Array.isArray(service.selectedModelIds)
    ? clone(Array.isArray(service.modelOrder) ? service.modelOrder : service.selectedModelIds) : null;
  api.fetchProviderServiceCache = async () => ({ ok: true, serviceId: service.serviceId, sourceKind: 'cache',
    cacheStale: false, cachedAt: Date.now(),
    cachedModels: [{ modelId: 'cached-a', providerId: service.providerId, configSource: 'cache', cacheStale: false,
      effectiveValues: { name: 'Cached A', contextWindow: 32000, maxTokens: 4096, toolCalling: null, streaming: null },
      editableOverrides: {} }] });
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  const row = await uiWaitFor(() => card.querySelector('[data-model-row=cached-a]'));
  assert.ok(row, 'cached candidate rendered on open');
  assert.ok(row.textContent.includes('Cached A'));
  assert.ok(row.textContent.includes('缓存候选'));
  assert.ok(row.textContent.includes('上下文'), 'cache display metadata is shown');
  assert.ok(card.textContent.includes('显示匹配缓存'));
  assert.equal(calls.discovery.length, 0, 'cache display never triggers discovery');
  if (originalSelection) {
    assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), originalSelection,
      'cache must not change the existing selection');
  }
});

test('stale cache is explicitly marked and can be re-authorized', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  const { window, api, calls } = boot({ snapshot });
  const service = snapshot.services[0];
  api.fetchProviderServiceCache = async () => ({ ok: true, serviceId: service.serviceId, sourceKind: 'cache',
    cacheStale: true, cachedAt: Date.now() - 120000,
    cachedModels: [{ modelId: 'stale-a', providerId: service.providerId, configSource: 'cache', cacheStale: true,
      effectiveValues: { name: 'Stale A', contextWindow: 64000 }, editableOverrides: {} }] });
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  const row = await uiWaitFor(() => card.querySelector('[data-model-row=stale-a]'));
  assert.ok(row);
  assert.ok(row.textContent.includes('缓存已过期'));
  assert.ok(card.textContent.includes('显示已过期的匹配缓存'));
  assert.ok(card.querySelector('[data-refresh-models]'), 're-authorize entry remains available');
});

test('a late cache response after switching services never merges into the new draft', async () => {
  const { window, snapshot, api } = boot();
  const service = snapshot.services[0];
  let resolveCache = null;
  let requests = 0;
  api.fetchProviderServiceCache = () => {
    requests += 1;
    return new Promise(resolve => { if (requests === 1) resolveCache = resolve; });
  };
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await uiWaitFor(() => requests === 1, 2000);
  assert.equal(requests, 1, 'edit setup requests the service cache once');
  // 更换服务 → 开始新草稿 → 选择另一个服务；旧请求仍挂在服务 A 上。
  [...card.querySelectorAll('.pm-dialog-actions button')].find(button => button.textContent === '取消').click();
  await tick(5);
  openCreate(window, snapshot, api);
  await tick(10);
  pick(window, card, 'deepseek');
  await tick(10);
  assert.equal(card.querySelector('[aria-label="服务名称"]').value, 'DeepSeek', 'new setup rendered');
  resolveCache({ ok: true, serviceId: service.serviceId, sourceKind: 'cache', cacheStale: false, cachedAt: Date.now(),
    cachedModels: [{ modelId: 'leaked-cache', providerId: service.providerId, configSource: 'cache', cacheStale: false,
      effectiveValues: { name: 'Leaked Model', contextWindow: 32000 }, editableOverrides: {} }] });
  await tick(50);
  assert.equal(card.querySelector('[data-model-row=leaked-cache]'), null, 'late cache from the previous service must be dropped');
  assert.ok(!card.textContent.includes('Leaked Model'));
  assert.ok(!card.textContent.includes('显示匹配缓存'));
});

test('a late cache response after changing the credential reference never merges into the same draft', async () => {
  const { window, snapshot, api } = boot();
  const service = snapshot.services[0];
  let resolveCache = null;
  let requests = 0;
  api.fetchProviderServiceCache = () => {
    requests += 1;
    return new Promise(resolve => { if (requests === 1) resolveCache = resolve; });
  };
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await uiWaitFor(() => requests === 1, 2000);
  const env = advancedField(card, '.pm-env-input');
  assert.ok(env, 'edit setup exposes the env reference field');
  env.value = '$OTHER_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  await tick(10);
  resolveCache({ ok: true, serviceId: service.serviceId, sourceKind: 'cache', cacheStale: false, cachedAt: Date.now(),
    cachedModels: [{ modelId: 'target-leak', providerId: service.providerId, configSource: 'cache', cacheStale: false,
      effectiveValues: { name: 'Target Leak', contextWindow: 16000 }, editableOverrides: {} }] });
  await tick(50);
  assert.equal(card.querySelector('[data-model-row=target-leak]'), null, 'cache bound to the old credential generation must be dropped');
  assert.ok(!card.textContent.includes('Target Leak'));
});

test('removing a cache candidate does not resurrect it on the next draft save', async () => {
  const { window, snapshot, api, calls } = boot();
  const service = snapshot.services[0];
  const repeatedCache = [{ modelId: 'gone-a', providerId: service.providerId, configSource: 'cache', cacheStale: false,
    effectiveValues: { name: 'Gone A', contextWindow: 8000 }, editableOverrides: {} }];
  api.fetchProviderServiceCache = async () => ({ ok: true, serviceId: service.serviceId, sourceKind: 'cache',
    cacheStale: false, cachedAt: Date.now(), cachedModels: clone(repeatedCache) });
  api.saveProviderDraft = async request => {
    calls.drafts.push(clone(request));
    return { ok: true, draftId: 'resurrect-draft', draftRevision: 2, connectionRevision: 1, targetFingerprint: 'fp-resurrect',
      sourceKind: 'cache', cacheStale: false, cachedAt: Date.now(), cachedModels: clone(repeatedCache) };
  };
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await uiWaitFor(() => card.querySelector('[data-model-row=gone-a]'));
  card.querySelector('[data-model-check=gone-a]').click();
  await tick(5);
  card.querySelector('[data-model-remove=gone-a]').click();
  await tick(5);
  const confirm = window.document.getElementById('confirmCard');
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '移除').click();
  await tick(10);
  assert.equal(card.querySelector('[data-model-row=gone-a]'), null);
  // 触发下一次草稿保存（保存按钮 → ensureDraftHandle），服务端再次返回同一缓存列表。
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(40);
  assert.equal(card.querySelector('[data-model-row=gone-a]'), null, 'removed candidate must not be resurrected');
});

test('changing the credential reference after removal does not resurrect the cache candidate on save', async () => {
  const { window, snapshot, api, calls } = boot();
  const service = snapshot.services[0];
  const repeatedCache = [{ modelId: 'gone-b', providerId: service.providerId, configSource: 'cache', cacheStale: false,
    effectiveValues: { name: 'Gone B', contextWindow: 8000 }, editableOverrides: {} }];
  api.fetchProviderServiceCache = async () => ({ ok: true, serviceId: service.serviceId, sourceKind: 'cache',
    cacheStale: false, cachedAt: Date.now(), cachedModels: clone(repeatedCache) });
  api.saveProviderDraft = async request => {
    calls.drafts.push(clone(request));
    return { ok: true, draftId: 'identity-draft', draftRevision: 2, connectionRevision: 1, targetFingerprint: 'fp-identity',
      sourceKind: 'cache', cacheStale: false, cachedAt: Date.now(), cachedModels: clone(repeatedCache) };
  };
  // 让 commit 失败，弹窗留在原地，检查保存响应合并后的可见状态。
  api.commitProviderDraft = async () => ({ ok: false, code: 'config_busy', message: 'fixture commit failure' });
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await uiWaitFor(() => card.querySelector('[data-model-row=gone-b]'));
  card.querySelector('[data-model-check=gone-b]').click();
  await tick(5);
  card.querySelector('[data-model-remove=gone-b]').click();
  await tick(5);
  const confirm = window.document.getElementById('confirmCard');
  [...confirm.querySelectorAll('button')].find(button => button.textContent === '移除').click();
  await tick(10);
  assert.equal(card.querySelector('[data-model-row=gone-b]'), null);
  // 改凭据引用会让缓存身份键变化；保存响应里的同一缓存列表不得复活已移除候选。
  const env = advancedField(card, '.pm-env-input');
  env.value = '$OTHER_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  await tick(5);
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  await tick(60);
  assert.equal(card.querySelector('[data-model-row=gone-b]'), null, 'identity change must not resurrect a removed candidate');
  assert.ok(!card.textContent.includes('Gone B'));
  const patches = calls.drafts.at(-1)?.draft?.modelPatches || [];
  assert.ok(patches.some(patch => patch.modelId === 'gone-b' && patch.operation === 'remove'),
    'the saved draft still carries the explicit removal');
});

for (const configSource of ['configured', 'builtin-override']) {
  test(`clearing an override on a ${configSource} model never shows the stale display fallback`, async () => {
    const { snapshot, service } = snapshotWithModel(configSource);
    const { window, api, calls } = boot({ snapshot });
    const { card } = openCreate(window, snapshot, api, 'edit', service);
    await tick(10);
    const row = () => card.querySelector('[data-model-row=cfg-model]');
    assert.ok(row(), 'configured model row rendered');
    assert.ok(row().textContent.includes('上下文'), 'override value is shown');
    card.querySelector('[data-model-advanced-toggle=cfg-model]').click();
    await tick(5);
    const input = card.querySelector('[data-model-field="cfg-model:contextWindow"]');
    assert.ok(input);
    input.value = '';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick(5);
    assert.equal(input.value, '');
    assert.ok(!row().textContent.includes('上下文'), 'cleared field must fall back to inherit/default, not the old display value');
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    await tick(10);
    // builtin-override 来源会先弹「覆盖内置模型配置？」确认。
    const confirm = window.document.getElementById('confirmCard');
    const continueButton = [...confirm.querySelectorAll('button')].find(button => button.textContent === '继续保存');
    if (continueButton) continueButton.click();
    await tick(40);
    const payload = calls.drafts.at(-1)?.draft;
    const patch = payload?.modelPatches.find(item => item.modelId === 'cfg-model');
    assert.deepEqual(patch?.unsetFields, ['contextWindow'], 'save semantics stay an explicit unset');
  });
}


/* ---------- FIX-A/B：首次推荐与未知能力显示 ---------- */

test('recommendModels only picks remote models with explicit chat/tool evidence', async () => {
  const { recommendModels } = await import('../public/provider-management/recommend.js');
  const models = [
    { modelId: 'tools-a', source: 'remote', toolCalling: true },
    { modelId: 'chat-a', source: 'remote', chatCapable: true, toolCalling: null },
    { modelId: 'unknown-a', source: 'remote' },
    { modelId: 'no-tools', source: 'remote', toolCalling: false },
    { modelId: 'cached', source: 'cache', toolCalling: true },
    { modelId: 'tools-b', source: 'remote', toolCalling: true },
    { modelId: 'tools-c', source: 'remote', toolCalling: true },
  ];
  const result = recommendModels(models);
  assert.deepEqual(result.picks, ['tools-a', 'tools-b', 'tools-c'], 'tool evidence ranks first and the limit is three');
  assert.equal(result.reasons['tools-a'], '目录声明支持工具调用');
  assert.equal(result.unknown, 1, 'models without evidence are counted, never guessed by id');
  assert.equal(result.insufficient, false);

  const small = recommendModels(models, { limit: 1 });
  assert.deepEqual(small.picks, ['tools-a']);

  const none = recommendModels([
    { modelId: 'u', source: 'remote' },
    { modelId: 'negative', source: 'remote', toolCalling: false },
    { modelId: 'non-text', source: 'remote', chatCapable: false },
    { modelId: 'c', source: 'cache', toolCalling: true },
  ]);
  assert.deepEqual(none.picks, [], 'cache and non-chat models are never recommended');
  assert.equal(none.candidates, 0);
  assert.equal(none.insufficient, true, 'no evidence must be reported as "cannot reliably recommend"');
});

test('auto-select-models only reorders known models and keeps the draft untouched-flag clean', async () => {
  const s = await import('../public/provider-management/state.js');
  const store = s.createDraftStore(s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }));
  store.dispatch({ type: 'merge-models', models: [
    { modelId: 'a', configSource: 'remote', effectiveValues: { toolCalling: true } },
    { modelId: 'b', configSource: 'remote', effectiveValues: { chatCapable: true } },
  ] });
  store.dispatch({ type: 'auto-select-models', modelIds: ['b', 'ghost', 'a', 'b'] });
  assert.deepEqual(store.get().order, ['b', 'a'], 'unknown ids are dropped and order is de-duplicated');
  assert.equal(store.get().touchedSelection, false, 'automatic selection is not a user edit');
  assert.equal(s.reduceDraft(store.get(), { type: 'move-model', modelId: 'a', offset: -1 }).touchedSelection, true,
    'reordering is a user edit and stops recommendation');
  assert.equal(s.reduceDraft(store.get(), { type: 'model-field', modelId: 'a', field: 'contextWindow', value: 1000 }).touchedSelection, true,
    'advanced edits are user edits and stop recommendation');
  const patches = s.draftPatches(store.get());
  assert.deepEqual(patches.map(patch => [patch.modelId, patch.operation]),
    [['a', 'upsert'], ['b', 'upsert']], 'recommendation persists only as selected upserts');
  assert.ok(patches.every(patch => !patch.contextWindow && !patch.maxTokens && !patch.toolCalling),
    'recommended metadata is never written as an override');
  store.dispatch({ type: 'toggle-model', modelId: 'b', selected: false });
  assert.equal(store.get().touchedSelection, true, 'a later user action permanently marks the selection as touched');
});

test('drop-target-discovery removes only the previous target discovery candidates', async () => {
  const s = await import('../public/provider-management/state.js');
  const store = s.createDraftStore(s.draftFromCatalog(clone(fixture.live.snapshot),
    { id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }));
  store.dispatch({ type: 'merge-models', models: [
    { modelId: 'remote', configSource: 'remote', effectiveValues: { toolCalling: true } },
    { modelId: 'cache', configSource: 'cache', effectiveValues: {} },
    { modelId: 'configured', effectiveValues: {} },
  ] });
  store.dispatch({ type: 'add-model', modelId: 'manual' });
  store.dispatch({ type: 'auto-select-models', modelIds: ['remote', 'cache', 'configured', 'manual'] });
  const before = store.get();
  const dropped = s.reduceDraft(before, { type: 'drop-target-discovery' });
  assert.deepEqual(dropped.models.map(model => model.modelId).sort(), ['configured', 'manual'],
    'remote/cache candidates belong to the previous target; configured/manual records do not');
  assert.deepEqual(dropped.order, ['configured', 'manual'],
    'selection must not keep ids that no longer exist in the draft');
  assert.equal(dropped.touchedSelection, before.touchedSelection,
    'dropping target candidates does not itself change the user-touched flag');
});

test('unknown capacities stay unknown instead of zero or inheritance', async () => {
  const snapshot = clone(fixture.live.snapshot);
  const service = snapshot.services[0];
  service.models = [{
    modelId: 'unknown-model', providerId: service.providerId, configSource: 'remote',
    effectiveValues: { name: 'Unknown Model', toolCalling: null, streaming: null, chatCapable: true },
    editableOverrides: {},
  }];
  service.selectedModelIds = ['unknown-model'];
  service.modelOrder = ['unknown-model'];
  const { window, api } = boot({ snapshot });
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await tick(10);
  const row = card.querySelector('[data-model-row=unknown-model]');
  assert.doesNotMatch(row.textContent, /上下文未知|输出未知/, 'unknown metadata belongs in the parameter editor');
  assert.ok(!/\b0\b/.test(row.querySelector('.pm-model-row-sub').textContent), 'missing sizes must not render as 0');
  card.querySelector('[data-model-advanced-toggle=unknown-model]').click();
  await tick(5);
  const contextInput = card.querySelector('[data-model-field="unknown-model:contextWindow"]');
  const maxInput = card.querySelector('[data-model-field="unknown-model:maxTokens"]');
  assert.equal(contextInput.value, '');
  assert.equal(contextInput.placeholder, '未知 · 留空继承');
  assert.equal(maxInput.placeholder, '未知 · 留空继承');
  const advanced = card.querySelector('[data-model-advanced=unknown-model]');
  assert.ok(advanced.textContent.includes('工具调用'));
  assert.ok(advanced.textContent.includes('未知表示目录未声明该能力，不代表不支持'));
  // 输入仍然可用；未知只是展示状态，不影响高级编辑。
  contextInput.value = '64000';
  contextInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(card.querySelector('[data-model-field="unknown-model:contextWindow"]').value, '64000');
});

test('discovered sizes are labelled as directory values and configured sizes as inheritance', async () => {
  const base = snapshotWithModel('configured');
  const snapshot = base.snapshot;
  const service = base.service;
  service.models.push({
    modelId: 'sized-remote', providerId: service.providerId, configSource: 'remote',
    effectiveValues: { name: 'Sized Remote', contextWindow: 32000, maxTokens: 4096 },
    editableOverrides: {},
  });
  service.selectedModelIds = ['cfg-model', 'sized-remote'];
  service.modelOrder = ['cfg-model', 'sized-remote'];
  const { window, api } = boot({ snapshot });
  const { card } = openCreate(window, snapshot, api, 'edit', service);
  await tick(10);
  card.querySelector('[data-model-advanced-toggle=sized-remote]').click();
  await tick(5);
  assert.equal(card.querySelector('[data-model-field="sized-remote:contextWindow"]').placeholder, '目录 32K · 留空继承');
  card.querySelector('[data-model-advanced-toggle=cfg-model]').click();
  await tick(5);
  assert.equal(card.querySelector('[data-model-field="cfg-model:contextWindow"]').placeholder, '继承',
    'configured models keep the plain inherit placeholder');
});

test('first fresh remote discovery auto-selects at most three capable models once', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  const { window, api, calls } = boot({ snapshot });
  const batches = [
    { models: [
      { modelId: 'tools-a', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Tools A', toolCalling: true }, editableOverrides: {} },
      { modelId: 'chat-a', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Chat A', chatCapable: true }, editableOverrides: {} },
      { modelId: 'unknown-a', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Unknown A' }, editableOverrides: {} },
      { modelId: 'no-tools', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'No Tools', toolCalling: false }, editableOverrides: {} },
      { modelId: 'tools-b', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Tools B', toolCalling: true }, editableOverrides: {} },
      { modelId: 'tools-c', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Tools C', toolCalling: true }, editableOverrides: {} },
    ], sourceKind: 'remote' },
    { models: [
      { modelId: 'late-model', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Late Model', toolCalling: true }, editableOverrides: {} },
    ], sourceKind: 'remote' },
  ];
  let batch = 0;
  api.authorizeProviderDiscovery = async request => {
    calls.authorize.push(clone(request));
    return { ok: true, consentId: 'consent-fix-a', expiresAt: Date.now() + 60000 };
  };
  api.discoverProviderModels = async request => {
    calls.discovery.push(clone(request));
    const next = batches[Math.min(batch, batches.length - 1)];
    batch += 1;
    return { ok: true, models: clone(next.models), sourceKind: next.sourceKind };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  const authorize = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  assert.ok(authorize, 'discovery authorization entry rendered');
  authorize.click();
  const chosen = await uiWaitFor(() => card.querySelectorAll('[data-chosen-model]').length === 3);
  assert.ok(chosen, 'first fresh remote result selected candidates');
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel),
    ['tools-a', 'tools-b', 'tools-c'], 'only explicit tool-capable models, in directory order, capped at three');
  const banner = card.querySelector('[data-recommendation]');
  assert.equal(banner.dataset.recommendation, 'picked');
  assert.ok(banner.textContent.includes('已按目录能力信息推荐 3 个模型'));
  assert.ok(banner.textContent.includes('目录声明支持工具调用'));
  assert.equal(calls.discovery.length, 1);

  // 之后的刷新是“再次结果”，绝不覆盖用户已看到的自动选择。
  card.querySelector('[data-refresh-models]').click();
  const refreshed = await uiWaitFor(() => calls.discovery.length === 2, 5000);
  assert.ok(refreshed, 'refresh issued a second discovery');
  await tick(30);
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel),
    ['tools-a', 'tools-b', 'tools-c'], 'refresh must not reselect');
  assert.ok(card.querySelector('[data-model-row=late-model]'), 'late candidate is still offered');
  assert.equal(card.querySelector('[data-model-check=late-model]').checked, false);
});

test('discovery never auto-selects in an edit draft or after the user touched the selection', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  const { window, api, calls } = boot({ snapshot });
  api.authorizeProviderDiscovery = async () => ({ ok: true, consentId: 'consent-fix-a', expiresAt: Date.now() + 60000 });
  api.discoverProviderModels = async request => {
    calls.discovery.push(clone(request));
    return { ok: true, sourceKind: 'remote', models: [
      { modelId: 'edit-new', providerId: 'example', configSource: 'remote', effectiveValues: { name: 'Edit New', toolCalling: true }, editableOverrides: {} },
    ] };
  };
  const { card } = openCreate(window, snapshot, api, 'edit', snapshot.services[0]);
  const editAuthorize = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  assert.ok(editAuthorize);
  editAuthorize.click();
  await uiWaitFor(() => calls.discovery.length === 1, 5000);
  await tick(20);
  assert.deepEqual([...card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['vision', 'fast'],
    'editing an existing service must never change its selection');
  assert.equal(card.querySelector('[data-recommendation]').dataset.recommendation, 'idle');
  await tick(100);
  // 关闭编辑弹窗，换一个新建草稿：用户先手动添加模型，之后的首个远端结果也不得改选。
  card.querySelector('.pm-dialog-actions .pm-btn-ghost')?.click();
  const created = openCreate(window, snapshot, api);
  pick(window, created.card, 'deepseek');
  addCustom(created.card, 'mine-first');
  await tick(10);
  const createAuthorize = await uiWaitFor(() => created.card.querySelector('[data-refresh-models]'));
  assert.ok(createAuthorize);
  createAuthorize.click();
  await uiWaitFor(() => calls.discovery.length === 2, 5000);
  await tick(30);
  assert.deepEqual([...created.card.querySelectorAll('[data-chosen-model]')].map(node => node.dataset.chosenModel), ['mine-first'],
    'a user-touched selection is never replaced by the recommendation');
  assert.equal(created.card.querySelector('[data-recommendation]').dataset.recommendation, 'idle');
});

test('insufficient capability evidence keeps the selection empty and says so', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  const { window, api, calls } = boot({ snapshot });
  api.authorizeProviderDiscovery = async request => {
    calls.authorize.push(clone(request));
    return { ok: true, consentId: 'consent-fix-a', expiresAt: Date.now() + 60000 };
  };
  api.discoverProviderModels = async request => {
    calls.discovery.push(clone(request));
    return { ok: true, sourceKind: 'remote', models: [
      { modelId: 'mystery-1', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Mystery One' }, editableOverrides: {} },
      { modelId: 'mystery-2', providerId: 'deepseek', configSource: 'remote', effectiveValues: { name: 'Mystery Two' }, editableOverrides: {} },
    ] };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'deepseek');
  const authorize = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  assert.ok(authorize);
  authorize.click();
  await uiWaitFor(() => calls.discovery.length === 1, 5000);
  const mysteryRow = await uiWaitFor(() => card.querySelector('[data-model-row=mystery-1]'), 5000);
  await tick(20);
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 0, 'no name/id guessing');
  const banner = card.querySelector('[data-recommendation]');
  assert.equal(banner.dataset.recommendation, 'insufficient');
  assert.ok(banner.textContent.includes('无法可靠推荐'));
  assert.ok(banner.textContent.includes('不会按模型名称猜测'));
});

test('changing the discovery target drops old candidates and recommends only the new batch', async () => {
  const snapshot = clone(fixture.live.snapshot);
  snapshot.capabilities.discoveryModes = ['none', 'environment'];
  const { window, api, calls } = boot({ snapshot });
  api.authorizeProviderDiscovery = async request => {
    calls.authorize.push(clone(request));
    return { ok: true, consentId: 'consent-target-change', expiresAt: Date.now() + 60000 };
  };
  let round = 0;
  api.discoverProviderModels = async request => {
    calls.discovery.push(clone(request));
    round += 1;
    const id = round === 2 ? 'second-1' : 'auto-1';
    return { ok: true, sourceKind: 'remote', models: [
      { modelId: id, providerId: 'custom', configSource: 'remote', effectiveValues: { toolCalling: true }, editableOverrides: {} },
    ] };
  };
  const { card } = openCreate(window, snapshot, api);
  pick(window, card, 'custom');
  await tick(10);
  const env = advancedField(card, '.pm-env-input');
  env.value = '$CUSTOM_KEY';
  env.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  const base = card.querySelector('[data-connection-base-url]');
  base.value = 'https://first.example.test/v1';
  base.dispatchEvent(new window.Event('input', { bubbles: true }));
  const authorize = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  assert.ok(authorize, 'custom draft can authorize discovery');
  authorize.click();
  await uiWaitFor(() => card.querySelectorAll('[data-chosen-model]').length === 1, 5000);
  assert.equal(card.querySelector('[data-recommendation]').dataset.recommendation, 'picked');
  assert.ok(card.querySelector('[data-chosen-model="auto-1"]'));

  base.value = 'https://second.example.test/v1';
  base.dispatchEvent(new window.Event('input', { bubbles: true }));
  await tick(30);
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 0,
    'an auto-picked selection must leave the view when the target changes');
  assert.equal(card.querySelector('[data-model-row="auto-1"]'), null,
    'the previous target candidates must not remain in the new target draft');
  assert.equal(card.querySelector('[data-recommendation]').dataset.recommendation, 'idle');

  const authorizeSecond = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  authorizeSecond.click();
  await uiWaitFor(() => card.querySelectorAll('[data-chosen-model]').length === 1, 5000);
  assert.ok(card.querySelector('[data-chosen-model="second-1"]'),
    'the first recommendation for the new target must only use its own batch');
  assert.equal(card.querySelector('[data-model-row="auto-1"]'), null,
    'the old target model must not be re-recommended or saved into the new target');

  // 认证来源同样是推荐上下文：换 env 引用后，旧目标的自动选择必须撤销。
  base.value = 'https://first.example.test/v1';
  base.dispatchEvent(new window.Event('input', { bubbles: true }));
  const authorizeAgain = await uiWaitFor(() => card.querySelector('[data-refresh-models]'));
  authorizeAgain.click();
  await uiWaitFor(() => card.querySelectorAll('[data-chosen-model]').length === 1, 5000);
  assert.ok(card.querySelector('[data-chosen-model="auto-1"]'));
  const nextEnv = advancedField(card, '.pm-env-input');
  nextEnv.value = '$OTHER_CUSTOM_KEY';
  nextEnv.dispatchEvent(new window.Event('input', { bubbles: true }));
  backToConfiguration(card);
  await tick(30);
  assert.equal(card.querySelectorAll('[data-chosen-model]').length, 0,
    'an auto-picked selection must leave the view when the credential reference changes');
  assert.ok(card.querySelector('[data-model-row="auto-1"]'),
    'changing only the credential reference must not discard the model directory');
  assert.equal(card.querySelector('[data-recommendation]').dataset.recommendation, 'idle');
});

test('copy menu reserves configured and Pi identities, then shows an editable new ID on conflict without a second copy', async t => {
  const data = clone(fixture.live.snapshot);
  const source = data.services[0];
  source.serviceId = source.providerId = 'x'.repeat(64);
  source.envReference = '$FIXTURE_KEY';
  const prefix = 'x'.repeat(51) + '-copy';
  data.auth.providers.push({ providerId: prefix, credentialStored: true });
  data.services.push({ ...source, serviceId: prefix + '-2', providerId: prefix + '-2' });
  const { window, dom, calls } = boot({ snapshot: data });
  t.after(() => dom.window.close());
  const originalFetch = window.fetch;
  const conflicts = ['credential_conflict', 'credential_target_conflict', 'provider_exists'];
  window.fetch = async (url, options) => {
    if (url === '/api/provider-management/commit' && conflicts.length) {
      const code = conflicts.shift();
      calls.commits.push(JSON.parse(options.body));
      return { ok: false, status: 409, json: async () => ({ ok: false, code }) };
    }
    return originalFetch(url, options);
  };
  window.openProvidersPanel();
  const card = window.document.getElementById('modalCard');
  const row = await uiWaitFor(() => card.querySelector('.prov.pm-service-row'));
  row.querySelector('.pm-row-more').click();
  row.querySelector('[data-service-action="复制"]').click();
  await uiWaitFor(() => card.querySelector('.pm-clone-credential'));
  const name = card.querySelector('[aria-label="服务名称"]');
  name.value = 'My duplicate'; name.dispatchEvent(new window.Event('input'));
  addCustom(card, 'local-model');
  const rejected = new Set([source.providerId, prefix, prefix + '-2']);
  for (let attempt = 1; attempt <= 3; attempt++) {
    card.querySelector('.pm-dialog-actions .pm-primary').click();
    const action = await uiWaitFor(() => card.querySelector('.pm-alert-host button'));
    assert.ok(action, 'a conflicting clone offers a usable recovery action');
    assert.equal(action.textContent, '换用新标识');
    const id = calls.drafts.at(-1).draft.providerId;
    assert.equal(rejected.has(id), false);
    rejected.add(id);
    action.click();
    const field = card.querySelector('.pm-provider-id');
    assert.equal(window.document.activeElement, field);
    assert.equal(field.readOnly, false);
    assert.equal(rejected.has(field.value), false, 'including truncated names, never recycle a rejected ID');
    assert.equal(calls.commits.length, attempt, 'requires explicit save');
    backToConfiguration(card);
    assert.equal(card.querySelector('[aria-label="服务名称"]').value, 'My duplicate');
    assert.equal(card.querySelectorAll('[data-chosen-model]').length, 3);
  }
  card.querySelector('.pm-dialog-actions .pm-primary').click();
  assert.ok(await uiWaitFor(() => window.document.getElementById('modal').hidden));
  assert.equal(calls.commits.length, 4);
  assert.equal(new Set(calls.commits.map(c => c.requestId)).size, 4);
  assert.equal(new Set(calls.drafts.map(d => d.requestId)).size, 4);
  for (const request of calls.commits) {
    assert.equal(request.action, 'clone');
    assert.equal(request.serviceId, source.serviceId);
    assert.deepEqual(request.credentialAction, { type: 'keep' });
  }
  for (const { draft } of calls.drafts) {
    assert.equal(draft.authMode, 'none');
    assert.equal(draft.environmentReference, undefined);
    assert.equal(draft.connection.baseUrl, source.connection.baseUrl);
    assert.deepEqual(draft.selectedModelIds, ['vision', 'fast', 'local-model']);
  }
  assert.equal(calls.credentialStages.length, 0);
  assert.equal(calls.legacyPosts.length, 0);
});

test('an edit blocked by a credential-bound endpoint recovers as a new credential-free clone, not an update', async t => {
  const { dom, window, snapshot, api, calls } = boot();
  t.after(() => dom.window.close());
  const source = snapshot.services[0];
  source.envReference = '$FIXTURE_KEY';
  const commit = api.commitProviderDraft;
  api.commitProviderDraft = async request => {
    if (request.action !== 'update') return commit(request);
    calls.commits.push(clone(request));
    return { ok: false, code: 'credential_target_conflict' };
  };
  const { card, saved } = openCreate(window, snapshot, api, 'edit', source);
  const endpoint = card.querySelector('[data-connection-base-url]');
  endpoint.value = 'https://alternate.invalid/v1'; endpoint.dispatchEvent(new window.Event('input'));
  card.querySelector('.pm-primary').click();
  const recover = await uiWaitFor(() => card.querySelector('.pm-alert-host button'));
  assert.equal(recover.textContent, '保留草稿并复制为新服务');
  assert.match(card.querySelector('.pm-alert-host').textContent, /凭据不会转移/);
  recover.click();
  assert.ok(card.querySelector('.pm-clone-credential'));
  assert.equal(card.querySelector('[data-connection-base-url]').value, endpoint.value);
  assert.equal(calls.commits.length, 1);
  card.querySelector('.pm-primary').click();
  assert.ok(await uiWaitFor(() => saved.length === 1));
  assert.equal(calls.commits[1].action, 'clone');
  assert.equal(calls.commits[1].serviceId, source.serviceId);
  assert.deepEqual(calls.commits[1].credentialAction, { type: 'keep' });
  assert.equal(calls.drafts[1].draft.providerId, 'example-ai-copy');
  assert.equal(calls.drafts[1].draft.environmentReference, undefined);
  assert.equal(calls.drafts[1].draft.authMode, 'none');
});

async function bootPicker(t, { disabled = false } = {}) {
  const commands = [];
  const data = clone(fixture.live.snapshot);
  data.services[0].enabled = !disabled;
  // Catalog availability is not a service's enabled flag.
  data.catalog.push({ providerId: 'example-ai-other', enabled: false });
  const env = boot({ fullApp: true, snapshot: data, fetchImpl: () => {
    return { ok: true, projects: [], providers: [], models: [], items: [], files: [], sessions: [],
      hasProject: false, piRunning: false, isRepo: false };
  } });
  const { window: w, dom, calls } = env;
  const originalFetch = w.fetch;
  w.fetch = (url, options) => {
    if (url === '/api/command') commands.push(JSON.parse(options.body));
    return originalFetch(url, options);
  };
  t.after(() => dom.window.close());
  assert.ok(await uiWaitFor(() => calls.legacy.length > 0));
  await tick();
  const current = { provider: 'example-ai', id: 'fast', name: 'Selected', reasoning: true };
  const models = [current, { providerId: 'example-ai', modelId: 'vision' },
    { provider: 'example-ai-other', id: 'fast', name: 'Other' }];
  Object.assign(w.S, { hasProject: true, bridgeState: 'ready', switching: false, submitting: false,
    stopping: false, fallbackActive: false, modelSwitchPending: false, attachments: [],
    thinkingLevels: ['off', 'high'], state: { model: current, thinkingLevel: 'high' }, models });
  w.applyProjectState();
  w.renderModelControls();
  w.rememberRecentModel('example-ai', 'vision');
  w.rememberRecentModel('example-ai-other', 'fast');
  const doc = w.document;
  const pop = doc.getElementById('composerPopover');
  const has = id => !!pop.querySelector('.model-rail-item[data-provider="' + id + '"]');
  const rows = () => [...pop.querySelectorAll('.ui3-model-item')].map(node => node.dataset.provider + '/' + node.dataset.modelId);
  let lastCatalog = models;
  const classic = () => {
    // Service receipts must not mutate Pi's list. A new correlated read may
    // still return the disabled service, which the picker must filter.
    assert.equal(w.S.models, lastCatalog);
    if (!w.currentClassicModelCatalog()) {
      lastCatalog = require('./fixtures/classic-model-catalog.cjs').confirmClassicCatalog(w, commands, models);
    }
    doc.getElementById('btnModel').click();
    assert.equal(pop.hidden, false);
    assert.equal(w.currentAnchor(), doc.getElementById('btnModel'));
    return lastCatalog;
  };
  return { ...env, doc, pop, has, rows, classic, models, current, commands };
}

test('row disable/enable updates Classic candidates and recents even if the next management read fails', async t => {
  const { window: w, doc, pop, has, rows, classic, models, current, calls, snapshot, commands, managementReply } = await bootPicker(t);
  const original = w.fetch;
  w.fetch = async (url, options) => {
    if (url === '/api/provider-management/commit') {
      const body = JSON.parse(options.body);
      snapshot.services[0].enabled = body.action === 'enable';
      managementReply.network = true;
    }
    return original(url, options);
  };
  classic();
  assert.equal(has('example-ai'), true);
  assert.ok(rows().includes('example-ai/vision'));
  w.closePop();
  for (const label of ['停用', '启用']) {
    managementReply.network = false;
    w.openProvidersPanel();
    const card = doc.getElementById('modalCard');
    const row = await uiWaitFor(() => card.querySelector('[data-service-id="example-ai"]'));
    row.querySelector('.pm-row-more').click();
    row.querySelector('[data-service-action="' + label + '"]').click();
    if (label === '停用') {
      const button = await uiWaitFor(() => [...doc.querySelectorAll('#confirmCard button')].find(b => b.textContent === label));
      button.click();
    }
    assert.ok(await uiWaitFor(() => managementReply.network && card.querySelector('.pm-management-error')));
    card.querySelector('.modal-actions button').click();
    const confirmed = classic();
    const enabled = label === '启用';
    assert.equal(has('example-ai'), enabled);
    assert.equal(has('example-ai-other'), true);
    if (!enabled) assert.deepEqual(rows(), ['example-ai-other/fast']);
    else assert.ok(rows().includes('example-ai/vision'));
    const search = pop.querySelector('.ui3-model-search');
    search.value = 'fast';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.deepEqual(rows(), enabled ? ['example-ai/fast', 'example-ai-other/fast'] : ['example-ai-other/fast']);
    assert.equal(w.S.state.model, current);
    assert.equal(w.S.models, confirmed);
    assert.deepEqual(Array.from(confirmed, row => [row.providerId, row.modelId]),
      models.map(row => [row.providerId || row.provider, row.modelId || row.id]));
    w.closePop();
  }
  assert.deepEqual(calls.commits.map(c => c.action), ['disable', 'enable']);
  assert.equal(calls.drafts.length, 0);
  assert.equal(commands.some(c => c.type === 'set_model'), false);
});

test('Runtime preview and live picker follow accepted snapshots, not a late read, stale row, or another owner', async t => {
  const { window: w, doc, pop, has, rows, models, current, snapshot, managementReply } = await bootPicker(t, { disabled: true });
  let owner = 'draft-A';
  const changes = [];
  const state = { current, models, available: true, preview: true, levels: ['off', 'high'], currentLevel: 'high' };
  const picker = w.createRuntimeModelPicker({ getState: () => state, scope: () => owner, onSelect: v => changes.push(v) });
  doc.body.append(picker.button);
  picker.sync();
  picker.button.click();
  assert.deepEqual(rows(), ['example-ai-other/fast']);
  assert.equal(has('example-ai'), false);
  assert.match(picker.button.textContent, /Selected/);
  const search = pop.querySelector('.ui3-model-search');
  search.value = 'example-ai';
  search.dispatchEvent(new w.Event('input', { bubbles: true }));
  snapshot.services[0].enabled = true;
  await w.loadProviders();
  assert.equal(has('example-ai'), true);
  assert.equal(pop.querySelector('.ui3-model-search'), search);
  assert.equal(search.value, 'example-ai');
  const staleRow = pop.querySelector('.ui3-model-item[data-model-id="vision"]');
  assert.ok(staleRow);
  const delayed = Promise.withResolvers();
  const oldSnapshot = clone(snapshot);
  const fetch = w.fetch;
  w.fetch = url => url === '/api/provider-management' ? delayed.promise : fetch(url);
  const lateRead = w.loadProviders();
  w.fetch = fetch;
  snapshot.services[0].enabled = false;
  await w.loadProviders();
  delayed.resolve({ status: 200, json: async () => oldSnapshot });
  await lateRead;
  assert.equal(has('example-ai'), false);
  staleRow.click();
  assert.deepEqual(changes, []);
  managementReply.malformed = true;
  await w.loadProviders();
  state.preview = false;
  state.models = [...models, { providerId: 'example-ai', modelId: 'late' }];
  picker.sync();
  assert.deepEqual(rows(), ['example-ai-other/fast']);
  assert.equal(state.current, current);
  state.models = [current];
  picker.sync();
  assert.equal(rows().length, 0);
  assert.ok(pop.querySelector('.model-menu-empty'));
  owner = 'runtime-B';
  managementReply.malformed = false;
  snapshot.services[0].enabled = true;
  await w.loadProviders();
  assert.equal(rows().length, 0, 'do not redraw a previous owner');
  picker.sync();
  assert.equal(pop.hidden, true);
  await w.loadProviders();
  assert.equal(pop.hidden, true);
  picker.button.click();
  assert.deepEqual(rows(), ['example-ai/fast']);
  assert.deepEqual(changes, []);
  picker.dispose();
});

test('cold Runtime picker waits for service visibility, offers retry on failure, and honors explicit legacy mode', async t => {
  const first = Promise.withResolvers();
  const reply = { pending: first.promise, network: true };
  const { window: w, dom, calls, snapshot } = boot({ fullApp: true, managementReply: reply });
  const selected = { provider: 'example-ai', id: 'fast', name: 'Selected' };
  const models = [selected, { provider: 'example-ai', id: 'vision' }, { provider: 'other', id: 'fast' }];
  const changes = [];
  const picker = w.createRuntimeModelPicker({ getState: () => ({ current: selected, models, available: true }),
    scope: () => 'cold', onSelect: m => changes.push(m) });
  t.after(() => { picker.dispose(); dom.window.close(); });
  const doc = w.document;
  const pop = doc.getElementById('composerPopover');
  doc.body.append(picker.button);
  picker.sync();
  picker.button.click();
  assert.equal(calls.managementGets.length, 1);
  assert.equal(pop.querySelector('.ui3-model-item'), null);
  assert.match(pop.querySelector('.model-menu-empty').textContent, /正在读取供应商状态/);
  assert.match(picker.button.textContent, /Selected/);
  first.resolve();
  const retry = await uiWaitFor(() => pop.querySelector('.model-menu-empty button'));
  assert.ok(retry);
  assert.equal(pop.querySelector('.ui3-model-item'), null);
  snapshot.services[0].enabled = false;
  Object.assign(reply, { network: false, body: snapshot, status: 200, pending: null });
  retry.click();
  assert.ok(await uiWaitFor(() => pop.querySelector('.model-rail-item[data-provider="other"]')));
  assert.equal(pop.querySelector('[data-provider="example-ai"]'), null);
  assert.deepEqual(changes, []);
  Object.assign(reply, { status: 422, body: { ok: false, code: 'unsupported' } });
  await w.loadProviders();
  assert.ok(pop.querySelector('[data-provider="example-ai"]'));
  assert.match(picker.button.textContent, /Selected/);
  assert.deepEqual(changes, []);
});

test('project defaults and fallback only offer enabled providers, without rewriting saved identities', async t => {
  const { window: w, doc, snapshot } = await bootPicker(t, { disabled: true });
  const config = { model: { provider: 'example-ai', id: 'fast' },
    fallback: { enabled: true, chain: [{ providerId: 'example-ai', modelId: 'vision' }] } };
  w.S.cwd = 'fixture';
  const calls = [];
  const fetch = w.fetch;
  w.fetch = async (url, options) => {
    if (url !== '/api/project-config') return fetch(url, options);
    if (options?.method === 'PUT') calls.push(JSON.parse(options.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, hasProject: true, cwd: 'fixture', config, revision: 'enabled-test' }) };
  };
  w.S.models.push({ provider: 'example-ai', id: 'extra', name: 'Hidden extra' });
  await w.openProjectSettings();
  const card = doc.getElementById('modalCard');
  const primary = card.querySelector('.project-config-picker .ds-picker-trigger');
  const fallback = card.querySelector('.fallback-model-picker .ds-picker-trigger');
  assert.ok(primary && fallback);
  assert.match(primary.textContent, /已停用/);
  assert.match(fallback.textContent, /example-ai-other/);
  primary.getBoundingClientRect = () => ({ left: 12, right: 212, top: 100, bottom: 140, width: 200, height: 40 });
  primary.click();
  assert.ok(![...doc.querySelectorAll('.ds-picker-option:not(:disabled)')].some(o => o.textContent.includes('example-ai ·')));
  assert.equal(card.querySelectorAll('.fallback-row').length, 1);
  snapshot.services[0].enabled = true;
  await w.loadProviders();
  assert.doesNotMatch(primary.textContent, /已停用/);
  assert.ok([...doc.querySelectorAll('.ds-picker-option')].some(o => o.textContent.includes('Hidden extra')));
  snapshot.services[0].enabled = false;
  await w.loadProviders();
  assert.match(primary.textContent, /已停用/);
  card.querySelector('textarea').value = 'Edit instructions only';
  card.querySelector('.modal-actions .primary').click();
  assert.ok(await uiWaitFor(() => calls.length));
  assert.equal(calls[0].expectedRevision, 'enabled-test');
  assert.equal(calls[0].instructions, 'Edit instructions only');
  assert.deepEqual(calls[0].model, config.model);
  assert.deepEqual(calls[0].fallback, config.fallback);
});

for (const [label, success] of [['停用', false], ['删除', true]]) {
  test(label === '停用' ? 'a rejected disable does not hide any models'
    : 'delete can disable a built-in service and must hide its stale rows before the next successful read', async t => {
    const { window: w, doc, classic, has, managementReply } = await bootPicker(t);
    const fetch = w.fetch;
    w.fetch = async (url, options) => {
      if (url !== '/api/provider-management/commit') return fetch(url, options);
      managementReply.network = true;
      if (success) return fetch(url, options);
      return { ok: false, status: 409, json: async () => ({ ok: false, code: 'config_conflict' }) };
    };
    w.openProvidersPanel();
    const card = doc.getElementById('modalCard');
    const row = await uiWaitFor(() => card.querySelector('[data-service-id="example-ai"]'));
    row.querySelector('.pm-row-more').click();
    row.querySelector('[data-service-action="' + label + '"]').click();
    const confirm = await uiWaitFor(() => [...doc.querySelectorAll('#confirmCard button')].find(b => b.textContent === label));
    confirm.click();
    assert.ok(await uiWaitFor(() => card.querySelector('.pm-management-error')));
    card.querySelector('.modal-actions button').click();
    classic();
    assert.equal(has('example-ai'), !success);
    assert.equal(has('example-ai-other'), true);
  });
}
