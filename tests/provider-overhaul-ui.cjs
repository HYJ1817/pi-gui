'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
const load = async file => import(require('node:url').pathToFileURL(path.join(pub, 'provider-management', file)));
const snapshot = { revision: 'r1', services: [], capabilities: { discoveryModes: ['none'] } };
const desktopStatus = (nativePersistence = true, extra = {}) => ({ ok: true, epoch: 'desktop-fixture',
  keyInput: true, stagingEnabled: true, sdkQualified: true, keyStaging: true, nativePersistence, nativeCredentialPersistence: nativePersistence, ...extra });

test('empty-key edit warning identifies the whole configuration and keeps the repair save available', async () => {
  const s = await load('state.js');
  const draft = s.draftFromService({ serviceId: 'bad', providerId: 'bad', configurationIssue: 'empty_api_key',
    connection: { baseUrl: 'http://127.0.0.1:34250/v1', api: 'openai-completions' }, models: [] }, snapshot);
  assert.equal(draft.configurationIssue, 'empty_api_key');
  const dom = page('connection-fields.js');
  try {
    const node = dom.window.renderConnectionFields({ draft, snapshot });
    const warning = node.querySelector('[data-model-config-issue]');
    assert.ok(warning);
    assert.match(warning.textContent, /apiKey.*整份|整份.*apiKey/);
    assert.match(warning.textContent, /保存/);
    assert.equal(node.querySelector('[aria-label="Base URL"]').disabled, false);
  } finally { dom.window.close(); }
});

test('client metadata headers survive service edit, advanced controls and payload serialization', async () => {
  const s = await load('state.js');
  const headers = { 'User-Agent': 'codex_cli_rs/0.1.0', Originator: 'codex_cli_rs' };
  let draft = s.draftFromService({ providerId: 'relay', serviceId: 'relay', displayName: 'Relay',
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions', headers }, models: [] }, snapshot);
  assert.deepEqual(s.toDraftPayload(draft).connection.headers, headers);
  const { importProviderDraft } = await load('import-config.js');
  const imported = importProviderDraft(JSON.stringify({ name: 'Headers', providerId: 'header-import',
    baseUrl: 'https://relay.example/v1', api: 'openai-completions', headers, models: [] }), snapshot).draft;
  assert.deepEqual(s.toDraftPayload(imported).connection.headers, headers);
  const dom = page('advanced.js');
  try {
    const node = dom.window.renderAdvanced({ draft, onDispatch: action => { draft = s.reduceDraft(draft, action); } });
    const userAgent = node.querySelector('[data-advanced-field="userAgent"]');
    assert.equal(userAgent.value, headers['User-Agent']);
    userAgent.value = 'changed-client/2'; userAgent.dispatchEvent(new dom.window.Event('input'));
    assert.deepEqual(s.toDraftPayload(draft).connection.headers, { ...headers, 'User-Agent': 'changed-client/2' });
    userAgent.value = '!command'; userAgent.dispatchEvent(new dom.window.Event('input'));
    assert.ok(s.validateDraftFields(draft).headers);
  } finally { dom.window.close(); }
});
test('legacy provider adapter preserves editable headers through create edit clear and reopen', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { runScripts: 'outside-only', url: 'http://127.0.0.1:7788/' });
  try {
    dom.window.eval(bundle(path.join(pub, 'providers.js')).code);
    const inPage = value => dom.window.JSON.parse(JSON.stringify(value));
    const data = inPage({ ok: true, providers: { relay: { baseUrl: 'https://relay.example/v1', api: 'openai-completions', models: [],
      headers: { 'User-Agent': 'old-client', Authorization: 'opaque-secret-fixture' } } } });
    const projected = dom.window.legacySnapshot(data);
    assert.deepEqual(JSON.parse(JSON.stringify(projected.services[0].connection.headers)), { 'User-Agent': 'old-client' });
    const writes = [];
    const api = dom.window.createLegacyProviderApi({ read: async () => data,
      probe: async () => ({ ok: false, code: 'unsupported', status: 422 }),
      write: async (name, config) => { writes.push(config); data.providers[name] = config; return { ok: true }; } });
    for (const [name, action, headers] of [['new-relay', 'create', { Originator: 'new-client' }],
      ['relay', 'update', { 'User-Agent': 'edited-client' }], ['relay', 'update', {}]]) {
      const staged = await api.saveProviderDraft(inPage({ draft: { providerId: name, authMode: 'none', modelPatches: [],
        connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions', headers } } }));
      assert.equal(staged.ok, true);
      assert.equal((await api.commitProviderDraft({ draftId: staged.draftId, serviceId: name, action })).saved, true);
      assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1).headers)), headers);
      const reopened = (await api.fetchProviderManagement()).services.find(service => service.serviceId === name);
      assert.deepEqual(JSON.parse(JSON.stringify(reopened.connection.headers ?? {})), headers);
    }
    const invalid = await api.saveProviderDraft(inPage({ draft: { providerId: 'relay', authMode: 'none', modelPatches: [],
      connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions', headers: { Authorization: 'forbidden-fixture' } } } }));
    const before = writes.length;
    assert.equal((await api.commitProviderDraft({ draftId: invalid.draftId, serviceId: 'relay', action: 'update' })).code, 'invalid_request');
    assert.equal(writes.length, before, 'invalid metadata must not be forwarded to the legacy API');
  } finally { dom.window.close(); }
});

function page(file) {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  dom.window.eval(bundle(path.join(pub, 'provider-management', file)).code);
  return dom;
}
test('service chooser uses repository-local brand marks and neutral icons without changing labels', () => {
  const dom = page('service-chooser.js');
  try {
    const names = [
      ['openai-api', 'openai', 'OpenAI'], ['anthropic', 'anthropic', 'Anthropic'],
      ['github-copilot', 'githubcopilot', 'GitHub Copilot'], ['kimi-coding', 'kimi', 'Kimi For Coding'],
      ['meta', 'meta', 'Meta'], ['openai-codex', 'codex', 'OpenAI Codex'],
      ['xai', 'xai', 'xAI'], ['google-antigravity', 'gemini', 'Google AI Ultra plan'],
      ['openrouter', 'openrouter', 'OpenRouter'], ['google', 'gemini', 'Google Gemini'],
      ['deepseek', 'deepseek', 'DeepSeek'], ['ollama', 'ollama', 'Ollama'],
      ['moonshotai-cn', 'moonshot', 'Moonshot 中国'], ['siliconflow', 'siliconcloud', '硅基流动'],
      ['zhipu', 'zhipu', '智谱 GLM'], ['dashscope', 'alibabacloud', '阿里百炼'],
      ['radius', null, 'Radius'], ['custom', null, '自定义端点'],
      ['unrecognized', null, 'OpenAI'], ['https://fixture.invalid/untrusted.svg', null, '其他服务'],
    ];
    const catalog = names.map(([providerId, , name], index) => ({
      providerId, name, id: [2, 3, 4, 5, 6, 7, 8, 16].includes(index) ? providerId + '-oauth' : providerId,
      authMode: [2, 3, 4, 5, 6, 7, 8, 16].includes(index) ? 'oauth' : 'none',
      connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-responses' },
    }));
    const { node: view } = dom.window.renderServiceChooser({ snapshot: { ...snapshot, catalog } });
    const asset = new dom.window.DOMParser().parseFromString(fs.readFileSync(path.join(pub, 'provider-icons/catalog.svg'), 'utf8'), 'image/svg+xml');
    assert.equal(asset.querySelector('script, foreignObject, image, link'), null);
    for (const [index, [, brand, name]] of names.entries()) {
      const tile = [...view.querySelectorAll('[data-service-id]')].find(node => node.dataset.serviceId === catalog[index].id);
      assert.ok(tile, name);
      assert.equal(tile.querySelector('.pm-service-name').textContent, name);
      const badge = tile.querySelector('.pm-service-monogram');
      assert.equal(badge.getAttribute('aria-hidden'), 'true');
      assert.ok(badge.querySelector('svg'), name);
      assert.equal(badge.textContent, '');
      const use = badge.querySelector('use');
      if (brand) {
        assert.equal(use.getAttribute('href'), './provider-icons/catalog.svg#' + brand);
        assert.ok(asset.querySelector('symbol#' + brand + ' > path'), brand);
      } else assert.equal(use, null, name);
    }
  } finally { dom.window.close(); }
});

test('Models URL survives editing and draft serialization without changing inference URL', async () => {
  const s = await load('state.js');
  const connection = { baseUrl: 'https://relay.example/v1', api: 'openai-responses', modelsUrl: 'https://catalog.example/models' };
  const draft = s.draftFromService({ providerId: 'relay', serviceId: 'relay', displayName: 'Relay', connection, models: [] }, snapshot);
  assert.equal(draft.connection.modelsUrl, connection.modelsUrl);
  assert.equal(s.toDraftPayload(draft).connection.modelsUrl, connection.modelsUrl);
  assert.equal(s.toDraftPayload(draft).connection.baseUrl, connection.baseUrl);
});
test('remote refresh records removed models and empty catalogs without changing selected order or overrides', async () => {
  const s = await load('state.js');
  let draft = s.draftFromCatalog(snapshot, { id: 'custom', name: 'Relay', connection: { baseUrl: 'https://relay.example', api: 'openai-completions' } });
  draft = s.reduceDraft(draft, { type: 'remote-models', models: [{ modelId: 'a', configSource: 'remote' }, { modelId: 'b', configSource: 'remote' }] });
  draft = s.reduceDraft(draft, { type: 'toggle-model', modelId: 'a', selected: true });
  draft = s.reduceDraft(draft, { type: 'model-field', modelId: 'a', field: 'name', value: 'My model' });
  draft = s.reduceDraft(draft, { type: 'remote-models', models: [{ modelId: 'b', configSource: 'remote' }, { modelId: 'c', configSource: 'remote' }] });
  assert.deepEqual(draft.order, ['a']);
  assert.equal(draft.models.find(m => m.modelId === 'a').name, 'My model');
  assert.equal(draft.models.find(m => m.modelId === 'a').remoteMissing, true);
  assert.deepEqual(draft.remoteChanges, { currentCount: 2, addedCount: 1, removedCount: 1 });
  draft = s.reduceDraft(draft, { type: 'remote-models', models: [] });
  assert.deepEqual(draft.order, ['a']);
  assert.equal(draft.remoteChanges.removedCount, 2);
});
test('normal setup uses shared API picker, exposes saved endpoints and moves environment references to advanced', async () => {
  const s = await load('state.js');
  const draft = s.draftFromService({ providerId: 'relay', serviceId: 'relay', displayName: 'Relay', connection: { baseUrl: 'https://relay.example/v1', api: 'openai-responses' }, models: [], credentialState: { state: 'saved', source: 'pi-credential' } }, snapshot);
  const dom = page('connection-fields.js');
  const node = dom.window.renderConnectionFields({ draft, snapshot });
  dom.window.document.body.append(node);
  assert.ok(node.querySelector('[aria-label="服务名称"]'));
  assert.equal(node.querySelector('[aria-label="Base URL"]').readOnly, false);
  assert.equal(node.querySelector('select'), null);
  assert.ok(node.querySelector('.ds-picker-trigger').textContent.includes('OpenAI Responses'));
  assert.equal(node.querySelector('.pm-env-input'), null);
  const keyInput = node.querySelector('[data-provider-api-key]');
  assert.ok(keyInput, 'normal setup contains the inline API Key field');
  assert.equal(keyInput.getAttribute('type'), 'password');
  assert.equal(keyInput.value, '', 'saved credentials are never read back into the input');
  assert.equal(keyInput.disabled, true, 'an unqualified desktop cannot accept a key');
  assert.equal(node.querySelector('[data-toggle-api-key-visibility]').disabled, true);
  assert.equal(node.querySelector('.pm-cancel-key-input').hidden, true);
  dom.window.close();
});

test('an existing draft renders before a slow desktop probe and focus or ordinary input performs no extra reads', async () => {
  const dom = page('dialog.js');
  let finishStatus, probes = 0, reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    open() {}, status: () => { probes++; return new Promise(resolve => { finishStatus = resolve; }); },
    closeDraft: async () => ({ ok: true }),
  } };
  try {
    dom.window.openProviderDialog({ snapshot, item: { id: 'custom', name: 'Relay' }, api: {
      fetchProviderManagement: async () => { reads++; return snapshot; },
    } });
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    assert.ok(name, 'the supplied snapshot renders synchronously while desktop status is pending');
    name.value = 'Keep immediate draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    finishStatus(desktopStatus(false));
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(probes, 1);
    assert.equal(reads, 0, 'capability evidence does not re-read the complete provider snapshot');
    assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]'), name);
    assert.equal(name.value, 'Keep immediate draft');
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false,
      'desktop SDK staging is independent of native storage qualification');
  } finally { dom.window.closeModal(); dom.window.close(); }
});

for (const action of ['refresh-models', 'test-connection']) test(`initial backend capabilities allow inline-key ${action} after the desktop handshake without a snapshot reread`, async () => {
  const { createProviderManagement } = await import('../server/provider-management.js');
  const management = createProviderManagement({
    enabled: true,
    store: { read: () => ({ revision: 'initial-connection', config: { providers: { relay: {
      baseUrl: 'https://relay.example/v1', api: 'openai-completions', models: [{ id: 'fixture' }],
    } } }, metadata: { services: { relay: { displayName: 'Relay' } } } }) },
    desktopCapabilities: () => ({ privateDesktopBridge: false, keyStaging: false, nativeCredentialPersistence: false }),
    discovery: { authorizeNative() {}, executeNative() {}, nativeCurrent() {}, verifyNative() {} },
  });
  const initial = await new Promise(resolve => management.handle({ method: 'GET' },
    { writeHead() {}, end: text => resolve(JSON.parse(text)) }, new URL('http://localhost/api/provider-management')));
  const service = initial.services.find(item => item.serviceId === 'relay');
  const dom = page('dialog.js'), calls = [];
  let finishStatus, reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: () => new Promise(resolve => { finishStatus = resolve; }), closeDraft: async () => ({ ok: true }),
  } };
  const operation = kind => async request => { calls.push({ kind, request }); return { ok: true, models: [] }; };
  try {
    dom.window.openProviderDialog({ snapshot: initial, mode: 'edit', service, api: {
      fetchProviderManagement: async () => { reads++; return initial; },
      fetchProviderServiceCache: async () => ({ ok: true, serviceId: 'relay', cachedModels: [] }),
      saveProviderDraft: async request => { calls.push({ kind: 'draft', request }); return { ok: true, draftId: 'initial-handshake', draftRevision: 1, connectionRevision: 1 }; },
      stageProviderCredential: operation('stage'), discoverProviderModels: operation('discover'), testProviderConnection: operation('test'),
      revokeProviderDiscovery: async () => ({ ok: true }), cancelProviderOperation: async () => ({ ok: true }),
    } });
    let input = dom.window.document.querySelector('[data-provider-api-key]');
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    assert.equal(input.disabled, true, 'the initial snapshot alone does not authorize credential input');
    finishStatus(desktopStatus(false));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]'), name);
    input = dom.window.document.querySelector('[data-provider-api-key]');
    assert.equal(input.disabled, false, 'memory staging becomes available independently of native persistence');
    const value = `fixture-${require('node:crypto').randomUUID()}`;
    input.value = value; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    dom.window.document.querySelector(`[data-${action}]`).click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(calls.map(call => call.kind), ['draft', 'stage', action === 'refresh-models' ? 'discover' : 'test']);
    assert.equal(reads, 0, 'handshake capability updates do not need a full management GET');
    for (const call of calls.filter(call => call.kind !== 'stage')) assert.equal(JSON.stringify(call.request).includes(value), false);
  } finally { dom.window.closeModal(); dom.window.close(); }
});

test('inline input and clear intent stay available during native storage recovery', async () => {
  const s = await load('state.js');
  const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Relay',
    credentialState: { state: 'saved', source: 'pi-credential' }, models: [] };
  const dom = page('connection-fields.js');
  try {
    dom.window.piGuiDesktop = { providerCredentials: { status() {}, repairStorage() {} } };
    const node = dom.window.renderConnectionFields({ draft: s.draftFromService(service, snapshot),
      snapshot: { ...snapshot, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: false } },
      credentialStatus: { available: true, stagingEnabled: true, sdkQualified: true, keyStaging: true,
        nativePersistence: false, storageRepairAvailable: true, reasonCode: 'storage_unqualified', reason: '凭据存储权限需要修复。' },
    });
    dom.window.document.body.append(node);
    assert.equal(node.querySelector('[data-provider-api-key]').disabled, false);
    assert.equal(node.querySelector('.pm-clear-credential').disabled, false, 'clear only stages intent; save still checks storage');
    assert.equal(node.querySelector('.pm-credential-status').textContent, 'Pi 本机凭据');
    assert.ok(node.querySelector('.pm-credential-repair'));
    assert.match(node.querySelector('.pm-credential-problem').textContent, /存储权限/);
  } finally { dom.window.close(); }
});

for (const statusFirst of [false, true]) test(`initial provider loading shares one snapshot and preserves desktop evidence when ${statusFirst ? 'status' : 'snapshot'} finishes first`, async () => {
  const dom = page('dialog.js');
  let finishStatus, finishSnapshot, reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: () => new Promise(resolve => { finishStatus = resolve; }), closeDraft: async () => ({ ok: true }),
  } };
  try {
    dom.window.openProviderDialog({ item: { id: 'custom', name: 'Relay' }, api: {
      fetchProviderManagement: () => { reads++; return new Promise(resolve => { finishSnapshot = resolve; }); },
    } });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(reads, 1);
    if (statusFirst) finishStatus(desktopStatus(false));
    else finishSnapshot({ ...snapshot, ok: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!statusFirst) assert.ok(dom.window.document.querySelector('[aria-label="服务名称"]'),
      'provider configuration becomes editable while the desktop probe is pending');
    if (statusFirst) finishSnapshot({ ...snapshot, ok: true });
    else finishStatus(desktopStatus(false));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(reads, 1);
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false);
  } finally { dom.window.closeModal(); dom.window.close(); }
});

for (const action of ['refresh-models', 'test-connection']) test(`repeated ${action} shares draft preparation and the pending network request`, async () => {
  const dom = page('dialog.js');
  let finishDraft, finishOperation, drafts = 0, requests = 0;
  const request = () => { requests++; return new Promise(resolve => { finishOperation = resolve; }); };
  try {
    dom.window.openProviderDialog({ snapshot, item: { id: 'custom', name: 'Relay',
      connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' } }, api: {
      saveProviderDraft: () => { drafts++; return new Promise(resolve => { finishDraft = resolve; }); },
      discoverProviderModels: request, testProviderConnection: request,
      revokeProviderDiscovery: async () => ({ ok: true }),
    } });
    const control = dom.window.document.querySelector(`[data-${action}]`);
    control.click(); control.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(drafts, 1);
    finishDraft({ ok: true, draftId: 'single-flight', draftRevision: 1, connectionRevision: 1 });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests, 1);
    control.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests, 1, 'queued or programmatic duplicate activation cannot restart an active request');
    assert.equal(drafts, 1);
    finishOperation({ ok: true, models: [] });
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { dom.window.closeModal(); dom.window.close(); }
});

test('a different model test supersedes a pending connection test instead of sharing its request', async () => {
  const dom = page('dialog.js'), calls = [];
  const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Relay', authMode: 'none', enabled: true,
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' },
    models: [{ modelId: 'fixture', source: 'configured' }], selectedModelIds: ['fixture'], modelOrder: ['fixture'],
    credentialState: { state: 'none', source: 'none' } };
  let finishConnection;
  try {
    dom.window.openProviderDialog({ snapshot: { ...snapshot, services: [service] }, mode: 'edit', service, api: {
      fetchProviderServiceCache: async () => ({ ok: true, serviceId: 'relay', cachedModels: [] }),
      saveProviderDraft: async () => ({ ok: true, draftId: 'test-target', draftRevision: 1, connectionRevision: 1 }),
      testProviderConnection: () => { calls.push('connection'); return new Promise(resolve => { finishConnection = resolve; }); },
      testProviderModel: async request => { calls.push(request.modelId); return { ok: true, facts: { inferenceVerified: true } }; },
      revokeProviderDiscovery: async () => ({ ok: true }),
    } });
    dom.window.document.querySelector('[data-test-connection]').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(calls, ['connection']);
    dom.window.document.querySelector('[data-test-model="fixture"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(calls, ['connection', 'fixture'], 'only identical test targets share the pending request');
    finishConnection({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { if (finishConnection) finishConnection({ ok: false }); dom.window.closeModal(); dom.window.close(); }
});

test('a saved credentialless service can add its first API Key from the normal edit flow', async () => {
  const s = await load('state.js');
  const service = { providerId: 'relay', serviceId: 'relay', displayName: 'Relay', authMode: 'none',
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-responses' }, models: [],
    credentialState: { state: 'none', source: 'none' } };
  const draft = s.draftFromService(service, snapshot);
  const dom = page('connection-fields.js');
  try {
    dom.window.piGuiDesktop = { providerCredentials: { status: async () => desktopStatus() } };
    const ready = { ...snapshot, capabilities: { privateDesktopBridge: true, keyStaging: true,
      nativeCredentialPersistence: true, discoveryModes: ['none'] } };
    const node = dom.window.renderConnectionFields({ draft, snapshot: ready, credentialStatus: { available: true, keyStaging: true, nativePersistence: true } });
    dom.window.document.body.append(node);
    const keyInput = node.querySelector('[data-provider-api-key]');
    assert.ok(keyInput);
    assert.equal(keyInput.disabled, false);
    assert.equal(keyInput.getAttribute('type'), 'password');
    assert.equal(keyInput.placeholder, '输入 API Key');
    assert.equal(keyInput.value, '');
    assert.equal(dom.window.document.querySelector('.pm-clear-credential'), null,
      'a credentialless service must not expose a clear operation');
  } finally { dom.window.close(); }
});

test('inline key visibility and cancellation preserve the local input without changing the draft', async () => {
  const s = await load('state.js');
  const draft = s.draftFromCatalog(snapshot, { id: 'custom', name: 'Relay',
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' } });
  const original = JSON.stringify(draft), inputState = { value: '', revealed: false }, received = [];
  const value = `fixture-${require('node:crypto').randomUUID()}`;
  const dom = page('connection-fields.js');
  try {
    dom.window.piGuiDesktop = { providerCredentials: { status() {} } };
    const ready = { ...snapshot, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } };
    const node = dom.window.renderConnectionFields({ draft, snapshot: ready,
      credentialStatus: { available: true, keyStaging: true, nativePersistence: true }, keyInputState: inputState,
      onKeyInput: next => { inputState.value = next; received.push(next); },
      onDispatch: () => { throw new Error('inline input must not dispatch a draft field'); },
    });
    dom.window.document.body.append(node);
    const input = node.querySelector('[data-provider-api-key]');
    const reveal = node.querySelector('[data-toggle-api-key-visibility]');
    const cancel = node.querySelector('.pm-cancel-key-input');
    input.value = value; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.ok(received.at(-1) === value, 'input reaches only its local owner');
    assert.equal(reveal.disabled, false);
    assert.equal(cancel.hidden, false);
    reveal.click();
    assert.equal(input.type, 'text');
    assert.equal(reveal.getAttribute('aria-label'), '隐藏 API Key');
    assert.ok(input.value === value, 'revealing preserves the entered value');
    reveal.click();
    assert.equal(input.getAttribute('type'), 'password');
    assert.equal(reveal.getAttribute('aria-label'), '显示 API Key');
    reveal.click(); cancel.click();
    assert.equal(input.value, '');
    assert.equal(inputState.value, '');
    assert.equal(inputState.revealed, false);
    assert.equal(input.getAttribute('type'), 'password');
    assert.equal(reveal.disabled, true);
    assert.equal(cancel.hidden, true);
    assert.equal(dom.window.document.activeElement, input);
    assert.equal(JSON.stringify(draft), original);
    assert.equal(JSON.stringify(s.toDraftPayload(draft)).includes(value), false);
  } finally { dom.window.close(); }
});

for (const action of ['refresh-models', 'test-connection', 'save']) {
  for (const stageOk of [false, true]) test(`inline key staging ${stageOk ? 'precedes' : 'blocks'} ${action} without serializing the key into a draft`, async () => {
    const dom = page('dialog.js'), calls = [];
    const value = `fixture-${require('node:crypto').randomUUID()}`;
    const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Relay', authMode: 'none', enabled: true,
      connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' },
      models: [{ modelId: 'fixture', source: 'configured' }], selectedModelIds: ['fixture'], modelOrder: ['fixture'],
      credentialState: { state: 'none', source: 'none' } };
    const ready = { ...snapshot, ok: true, services: [service], capabilities: { privateDesktopBridge: true,
      keyStaging: true, nativeCredentialPersistence: true, discoveryModes: ['none', 'pi-credential'] } };
    let finishStage, revision = 0, legacyOpens = 0;
    dom.window.piGuiDesktop = { providerCredentials: {
      status: async () => desktopStatus(), onState: () => () => {},
      closeDraft: async () => ({ ok: true }), cancel() {}, open() { legacyOpens++; },
    } };
    const operation = kind => async request => { calls.push({ kind, request }); return { ok: true, models: [], credentialSaved: true }; };
    try {
      dom.window.openProviderDialog({ snapshot: ready, mode: 'edit', service, api: {
        fetchProviderManagement: async () => ready,
        fetchProviderServiceCache: async () => ({ ok: true, serviceId: 'relay', cachedModels: [] }),
        saveProviderDraft: async request => { calls.push({ kind: 'draft', request }); return { ok: true, draftId: 'inline-draft', draftRevision: ++revision, connectionRevision: 1 }; },
        stageProviderCredential: request => { calls.push({ kind: 'stage', request }); return new Promise(resolve => { finishStage = resolve; }); },
        discoverProviderModels: operation('discover'), testProviderConnection: operation('test'), commitProviderDraft: operation('commit'),
        revokeProviderDiscovery: async () => ({ ok: true }), cancelProviderOperation: async () => ({ ok: true }),
      } });
      await new Promise(resolve => setTimeout(resolve, 20));
      const input = dom.window.document.querySelector('[data-provider-api-key]');
      assert.equal(input.disabled, false);
      input.value = value; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      assert.equal(calls.length, 0, 'typing has no network or draft side effects');
      const control = dom.window.document.querySelector(action === 'save' ? '.pm-dialog-actions .pm-primary' : `[data-${action}]`);
      assert.equal(control.disabled, false);
      control.click();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(calls.map(call => call.kind), ['draft', 'stage']);
      const staged = calls[1].request;
      assert.equal(staged.draftId, 'inline-draft');
      assert.equal(staged.draftRevision, 1);
      assert.equal(staged.mode, 'set');
      assert.equal(typeof staged.requestId, 'string');
      assert.ok(staged.input === value, 'only credential staging receives the input');
      finishStage(stageOk ? { ok: true } : { ok: false, code: 'storage_unqualified', message: 'Fixture stage unavailable' });
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(legacyOpens, 0, 'the inline flow never opens the legacy credential window');
      for (const call of calls.filter(call => call.kind !== 'stage')) {
        assert.equal(JSON.stringify(call.request).includes(value), false, `${call.kind} must not contain the key`);
      }
      if (stageOk) {
        const expected = action === 'save' ? 'commit' : action === 'refresh-models' ? 'discover' : 'test';
        assert.equal(calls.filter(call => call.kind === expected).length, 1);
        assert.ok(calls.findIndex(call => call.kind === expected) > calls.findIndex(call => call.kind === 'stage'));
        if (action === 'save') assert.equal(calls.find(call => call.kind === 'commit').request.credentialAction.type, 'apply-staged');
        else {
          assert.ok(dom.window.document.querySelector('[data-provider-api-key]').value === value);
          assert.equal(input.value, '', 'the detached input is scrubbed');
          assert.ok(dom.window.document.querySelector('.pm-discard-stage'));
        }
      } else {
        assert.deepEqual(calls.map(call => call.kind), ['draft', 'stage'], 'failed staging must not run the requested operation');
        assert.ok(dom.window.document.querySelector('[data-provider-api-key]').value === value, 'a failed request retains the input for retry');
        assert.match(dom.window.document.querySelector('.pm-status-banner').textContent, /未能应用凭据/);
      }
    } finally { if (finishStage) finishStage({ ok: false }); dom.window.closeModal(); dom.window.close(); }
  });
}
test('JSON import validates model metadata, rejects secrets, deduplicates IDs and makes duplicate providers a new draft', async () => {
  const entry = path.join(pub, 'provider-management/import-config.js');
  assert.ok(fs.existsSync(entry), 'structured provider import must exist');
  const { importProviderDraft } = await load('import-config.js');
  const input = { displayName: 'Relay', providerId: 'relay', baseUrl: 'https://relay.example/v1', api: 'openai-completions', modelsUrl: 'https://relay.example/list', models: ['a', 'a', { id: 'b', contextWindow: 32000, maxTokens: 1024, reasoning: false, input: ['text'] }] };
  const result = importProviderDraft(JSON.stringify(input), { ...snapshot, services: [{ providerId: 'relay', serviceId: 'relay' }] });
  assert.equal(result.draft.mode, 'create');
  assert.equal(result.draft.providerId, 'relay-2');
  assert.deepEqual(result.draft.order, ['a', 'b']);
  assert.equal(result.draft.models[1].contextWindow, 32000);
  assert.equal(result.draft.connection.modelsUrl, input.modelsUrl);
  for (const forbidden of [{ apiKey: 'sk-fixture-no-value' }, { models: [{ id: 'b', headers: { Authorization: 'fixture' } }] }, { auth: {} }, { __proto__: null, api_key: 'fixture' }]) {
    assert.throws(() => importProviderDraft(JSON.stringify({ ...input, ...forbidden }), snapshot), /密钥|字段|凭据/);
  }
  assert.throws(() => importProviderDraft(JSON.stringify({ ...input, models: [{ id: 'b', maxTokens: -1 }] }), snapshot));
  assert.throws(() => importProviderDraft('null', snapshot));
});
test('one click starts draft discovery with explicit one-request consent and no authorization endpoint', async () => {
  const { createDiscoveryController } = await load('discovery.js');
  const calls = [];
  const controller = createDiscoveryController({ supported: true, ensureDraft: async () => ({ ok: true, draftId: 'draft', draftRevision: 1, connectionRevision: 1 }), api: {
    discoverProviderModels: async body => { calls.push(body); return { ok: true, models: [] }; },
    authorizeProviderDiscovery: async () => { throw new Error('must not open authorization flow'); },
  } });
  controller.configure({ authMode: 'none', modes: ['none'] });
  await controller.refresh({ immediate: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].confirm, true);
  assert.equal(controller.getState().status, 'empty');
  controller.dispose();
});
test('directory change history belongs to the current target and credential identity', async () => {
  const { createDiscoveryController } = await load('discovery.js');
  const controller = createDiscoveryController({ supported: true, api: {
    discoverProviderModels: async () => ({ ok: true, models: [{ modelId: 'a' }] }),
  } });
  controller.configure({ draftId: 'draft', draftRevision: 1, connectionRevision: 1, targetFingerprint: 'first', authMode: 'none', modes: ['none', 'environment'] });
  await controller.refresh({ immediate: true });
  assert.deepEqual(controller.getState().remoteIds, ['a']);
  controller.configure({ targetFingerprint: 'second', connectionRevision: 2 });
  assert.equal(controller.getState().remoteIds, null);
  assert.equal(controller.getState().changes, null);
  await controller.refresh({ immediate: true });
  assert.equal(controller.getState().changes.removedCount, 0);
  controller.configure({ authMode: 'environment' });
  assert.equal(controller.getState().remoteIds, null);
  assert.equal(controller.getState().changes, null);
  controller.dispose();
});
test('a delayed desktop capability probe cannot replace an open import view or its pasted draft', async () => {
  const dom = page('dialog.js');
  let resolveStatus;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: () => new Promise(resolve => { resolveStatus = resolve; }),
    onState: () => () => {}, closeDraft: async () => ({ ok: true }),
    open: async () => ({ ok: false }), cancel: async () => ({ ok: true }),
  } };
  dom.window.openProviderDialog({ snapshot: { ...snapshot, capabilities: { ...snapshot.capabilities, privateDesktopBridge: true } } });
  dom.window.document.querySelector('.pm-import-entry').click();
  const text = dom.window.document.querySelector('.pm-import-json');
  text.value = '{"displayName":"keep pasted data"}';
  resolveStatus(desktopStatus());
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(text.isConnected, true);
  assert.equal(text.value, '{"displayName":"keep pasted data"}');
  assert.ok(dom.window.document.querySelector('.pm-import-view'));
  dom.window.closeModal(); dom.window.close();
});
for (const kind of ['discover', 'test']) test(`a late ${kind} receipt is cancelled and its permit revoked after closing`, async () => {
  const { createDiscoveryController } = await load('discovery.js');
  let release;
  const calls = [];
  const pending = () => new Promise(resolve => { release = resolve; });
  const controller = createDiscoveryController({ supported: true, api: {
    discoverProviderModels: pending, testProviderConnection: pending,
    cancelProviderOperation: async id => { calls.push(['cancel', id]); return { ok: true }; },
    revokeProviderDiscovery: async body => { calls.push(['revoke', body.consentId]); return { ok: true }; },
  } });
  controller.configure({ draftId: 'draft', draftRevision: 1, connectionRevision: 1, authMode: 'none', modes: ['none'] });
  const request = kind === 'discover' ? controller.refresh({ immediate: true }) : controller.test();
  await new Promise(resolve => setTimeout(resolve, 0));
  await controller.revoke(); controller.dispose();
  release({ ok: true, operationId: 'late-operation', consentId: 'late-permit' });
  await request;
  assert.deepEqual(calls, [['cancel', 'late-operation'], ['revoke', 'late-permit']]);
});

for (const reason of ['backend_unavailable', 'sdk_unqualified', 'storage_unqualified']) test(`desktop status recovers credential capability without a full snapshot after ${reason}`, async () => {
  const dom = page('dialog.js');
  let reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => desktopStatus(),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  const stale = { ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: false, nativeCredentialPersistence: false } };
  dom.window.openProviderDialog({ snapshot: stale, mode: 'create', item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: async () => { reads++; return { ...stale, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } }; },
  } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(reads, 0, 'credential status must not reload the complete provider snapshot');
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]')?.disabled, false);
  dom.window.closeModal(); dom.window.close();
});

test('retrying credential capability in an open draft recovers without replacing edits', async () => {
  const dom = page('dialog.js');
  let ready = false, reads = 0;
  const current = () => ({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: ready, nativeCredentialPersistence: ready, discoveryModes: ['none'] } });
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => desktopStatus(ready, { sdkQualified: ready, keyStaging: ready, reason: ready ? null : 'sdk_unqualified' }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  dom.window.openProviderDialog({ snapshot: current(), item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: async () => { reads++; return current(); },
  } });
  await new Promise(resolve => setTimeout(resolve, 15));
  const name = dom.window.document.querySelector('[aria-label="服务名称"]');
  name.value = 'Keep my draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  const keyInput = dom.window.document.querySelector('[data-provider-api-key]');
  assert.equal(keyInput.disabled, false, 'SDK unavailability must not prevent local typing');
  assert.equal(keyInput.placeholder, '输入 API Key');
  keyInput.value = 'synthetic-key-while-sdk-unavailable';
  keyInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(dom.window.document.querySelector('.pm-refresh-models').disabled, false);
  ready = true;
  const retry = dom.window.document.querySelector('.pm-credential-retry');
  assert.ok(retry, 'unavailable credential input offers a local recovery action'); retry.click();
  name.focus(); name.setSelectionRange(4, 7);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(reads, 0);
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false);
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]').value, 'synthetic-key-while-sdk-unavailable');
  assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]').value, 'Keep my draft');
  assert.equal(name.isConnected, true, 'capability refresh preserves the existing name/IME node');
  assert.equal(dom.window.document.activeElement, name);
  assert.equal(name.selectionStart, 4);
  assert.equal(name.selectionEnd, 7);
  assert.equal(dom.window.document.querySelector('.pm-refresh-models').disabled, false);
  assert.equal(dom.window.document.querySelector('.pm-test-connection').disabled, false);
  dom.window.closeModal(); dom.window.close();
});

test('credential recovery moves keyboard focus from retry to the newly available inline input', async () => {
  const dom = page('dialog.js');
  let ready = false;
  const current = () => ({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: ready, nativeCredentialPersistence: ready } });
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => desktopStatus(ready, { sdkQualified: ready, keyStaging: ready, reason: ready ? null : 'sdk_unqualified' }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  try {
    dom.window.openProviderDialog({ snapshot: current(), item: { id: 'custom', name: 'Relay' }, api: {
      fetchProviderManagement: async () => current(),
    } });
    await new Promise(resolve => setTimeout(resolve, 15));
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    name.value = 'Keep keyboard draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    const retry = dom.window.document.querySelector('.pm-credential-retry');
    retry.closest('details').open = true;
    retry.focus(); ready = true; retry.click();
    assert.equal(dom.window.document.activeElement, retry);
    await new Promise(resolve => setTimeout(resolve, 15));
    const trigger = dom.window.document.querySelector('[data-provider-api-key]');
    assert.equal(trigger.disabled, false);
    assert.equal(dom.window.document.activeElement, trigger, 'replacing recovery controls must retain keyboard ownership');
    assert.equal(name.isConnected, true);
    assert.equal(name.value, 'Keep keyboard draft');
  } finally { dom.window.closeModal(); dom.window.close(); }
});

for (const advanced of [false, true]) test(`capability refresh preserves an edit draft's CAS revision in ${advanced ? 'advanced' : 'setup'} view`, async () => {
  const dom = page('dialog.js');
  const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Original service', authMode: 'none', enabled: true,
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' }, models: [], selectedModelIds: [],
    credentialState: { state: 'none', source: 'none' } };
  const initial = { ...snapshot, ok: true, services: [service], capabilities: { privateDesktopBridge: true, keyStaging: false, nativeCredentialPersistence: false } };
  let latest = initial, finishStatus;
  const drafts = [], commits = [];
  dom.window.piGuiDesktop = { providerCredentials: {
    status: () => new Promise(resolve => { finishStatus = resolve; }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  try {
    dom.window.openProviderDialog({ snapshot: initial, mode: 'edit', service, api: {
      fetchProviderManagement: async () => latest,
      fetchProviderServiceCache: async () => ({ ok: true, serviceId: service.serviceId, cachedModels: [] }),
      saveProviderDraft: async request => { drafts.push(request); return { ok: false, code: 'config_conflict' }; },
      commitProviderDraft: async request => { commits.push(request); return { ok: false, code: 'config_conflict' }; },
    } });
    await new Promise(resolve => setTimeout(resolve, 15));
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    name.value = 'Local draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    if (advanced) dom.window.document.querySelector('.pm-advanced-entry').click();
    latest = { ...initial, revision: 'r2', services: [{ ...service, displayName: 'External edit' }],
      capabilities: { ...initial.capabilities, keyStaging: true, nativeCredentialPersistence: true } };
    finishStatus(desktopStatus());
    await new Promise(resolve => setTimeout(resolve, 15));
    if (advanced) dom.window.document.querySelector('.pm-advanced-entry').click();
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false, 'capability evidence still recovers');
    assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]').value, 'Local draft');
    dom.window.document.querySelector('.pm-dialog-actions .pm-primary').click();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].expectedRevision, 'r1', 'automatic capability reads cannot acknowledge external configuration edits');
    assert.equal(drafts[0].draft.displayName, 'Local draft');
    assert.equal(commits.length, 0);
    assert.ok([...dom.window.document.querySelectorAll('.pm-status-actions button')].some(button => button.textContent === '重新载入最新配置'),
      'an external edit retains the explicit conflict/reload path');
  } finally { dom.window.closeModal(); dom.window.close(); }
});

test('credential probes share a pending status call and discard disposed results', async () => {
  const { createCredentialController } = await load('credentials.js');
  const pending = [];
  const controller = createCredentialController({ bridge: { status: () => new Promise(resolve => pending.push(resolve)) } });
  const first = controller.probe(), second = controller.probe();
  assert.equal(pending.length, 1, 'concurrent probes share the desktop call');
  assert.equal(first, second);
  pending[0](desktopStatus()); await Promise.all([first, second]);
  assert.equal(controller.getState().nativePersistence, true);
  const third = controller.probe(); controller.dispose();
  pending[1]({ ok: false }); await third;
  assert.equal(controller.getState().nativePersistence, true, 'disposed probe does not publish a late failure');
});

test('a capability result arriving after closing cannot reopen the dialog', async () => {
  const dom = page('dialog.js');
  let reply, reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: () => new Promise(resolve => { reply = resolve; }), closeDraft: async () => ({ ok: true }),
  } };
  dom.window.openProviderDialog({ snapshot, item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: async () => { reads++; return snapshot; },
  } });
  assert.equal(typeof reply, 'function');
  dom.window.closeModal(); reply(desktopStatus());
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(reads, 0);
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]'), null);
  assert.equal(dom.window.document.querySelector('.pm-dialog-card'), null);
  dom.window.close();
});

test('IPC reconnect refreshes a live draft and a failed probe cannot use a positive old snapshot', async () => {
  const dom = page('dialog.js');
  let connected = false;
  const ready = { ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } };
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => connected ? desktopStatus() : { ok: false },
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  dom.window.openProviderDialog({ snapshot: ready, item: { id: 'custom', name: 'Relay' }, api: { fetchProviderManagement: async () => ready } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, true);
  connected = true;
  dom.window.document.querySelector('.pm-credential-retry').click();
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false);
  dom.window.closeModal(); dom.window.close();
});

test('storage permission recovery stays visible beside a concise error while staging remains available', async () => {
  const s = await load('state.js');
  const draft = s.draftFromCatalog(snapshot, { id: 'custom', name: 'Relay' });
  const dom = page('connection-fields.js');
  let repaired = 0;
  try {
    dom.window.piGuiDesktop = { providerCredentials: { status() {}, repairStorage() {} } };
    const node = dom.window.renderConnectionFields({ draft, snapshot: { ...snapshot, capabilities: { privateDesktopBridge: true, keyStaging: true } },
      credentialStatus: { available: true, keyStaging: true, nativePersistence: false, reasonCode: 'storage_unqualified',
        reason: '凭据存储权限需要修复。', storageRepairAvailable: true },
      onRepairCredentials: () => { repaired++; },
    });
    dom.window.document.body.append(node);
    const repair = node.querySelector('.pm-credential-repair');
    assert.ok(repair, 'storage failure must provide an in-app recovery action');
    assert.equal(repair.closest('details'), null, 'the actionable recovery cannot be hidden in diagnostics');
    assert.equal(node.querySelector('[data-provider-api-key]').disabled, false);
    assert.ok(node.querySelector('.pm-credential-problem').textContent.length < 40);
    assert.equal(node.querySelector('#pmCredentialNote').open, false);
    repair.click();
    assert.equal(repaired, 1);
    assert.equal(node.querySelector('[data-provider-api-key]').getAttribute('type'), 'password');
    assert.equal(node.querySelector('[data-provider-api-key]').value, '');
    assert.equal(node.querySelector('.pm-env-input'), null);
  } finally { dom.window.close(); }
});

test('storage repair controller requires native capability, has no payload and treats cancellation as neutral', async () => {
  const { createCredentialController } = await load('credentials.js');
  let attempts = 0;
  const calls = [];
  const bridge = { open() {}, status: async () => desktopStatus(false, { reason: 'storage_unqualified', storageRepairAvailable: attempts > 0 }),
    repairStorage: async (...args) => { calls.push(args); return { ok: false, code: 'cancelled' }; } };
  const controller = createCredentialController({ bridge });
  try {
    await controller.probe();
    assert.equal((await controller.repairStorage()).code, 'unsupported');
    assert.equal(calls.length, 0, 'renderer must not guess repair availability');
    attempts++;
    await controller.probe();
    assert.equal(controller.getState().storageRepairAvailable, true);
    const result = await controller.repairStorage();
    assert.equal(result.cancelled, true);
    assert.deepEqual(calls, [[]], 'repair paths and ACL plans stay in the private bridge');
    assert.equal(controller.getState().lastError, '');
    assert.equal(controller.getState().nativePersistence, false);
  } finally { controller.dispose(); }
});

test('successful storage repair requalifies the live draft without replacing its name field', async () => {
  const dom = page('dialog.js');
  let ready = false, repairs = 0;
  const current = () => ({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true,
    keyStaging: ready, nativeCredentialPersistence: ready } });
  dom.window.piGuiDesktop = { providerCredentials: {
    open() {}, cancel() {}, onState: () => () => {},
    status: async () => desktopStatus(ready, { reason: ready ? null : 'storage_unqualified', storageRepairAvailable: !ready }),
    repairStorage: async () => { repairs++; ready = true; return { ok: true }; },
  } };
  try {
    dom.window.openProviderDialog({ snapshot: current(), item: { id: 'custom', name: 'Relay' }, api: {
      fetchProviderManagement: async () => current(),
    } });
    await new Promise(resolve => setTimeout(resolve, 20));
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    name.value = 'Preserve this draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    const repair = dom.window.document.querySelector('.pm-credential-repair');
    assert.ok(repair);
    repair.focus(); repair.click(); repair.click();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(repairs, 1, 'a native confirmation must be single flight');
    const trigger = dom.window.document.querySelector('[data-provider-api-key]');
    assert.equal(trigger.disabled, false);
    assert.equal(dom.window.document.activeElement, trigger);
    assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]'), name);
    assert.equal(name.value, 'Preserve this draft');
    assert.equal(dom.window.document.querySelector('.pm-credential-repair'), null);
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').getAttribute('type'), 'password');
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').value, '');
  } finally { dom.window.closeModal(); dom.window.close(); }
});

for (const outcome of ['cancelled', 'failed', 'unqualified-success']) test(`storage repair ${outcome} preserves edits and storage failure evidence without disabling staging`, async () => {
  const dom = page('dialog.js');
  let repairs = 0;
  const current = { ...snapshot, ok: true, capabilities: { privateDesktopBridge: true,
    keyStaging: false, nativeCredentialPersistence: false } };
  dom.window.piGuiDesktop = { providerCredentials: {
    open() {}, cancel() {}, onState: () => () => {},
    status: async () => desktopStatus(false, { reason: 'storage_unqualified', storageRepairAvailable: true }),
    repairStorage: async () => { repairs++; return outcome === 'unqualified-success' ? { ok: true }
      : { ok: false, code: outcome === 'cancelled' ? 'cancelled' : 'storage_unqualified', message: 'raw diagnostic must stay private' }; },
  } };
  try {
    dom.window.openProviderDialog({ snapshot: current, item: { id: 'custom', name: 'Relay' }, api: {
      fetchProviderManagement: async () => current,
    } });
    await new Promise(resolve => setTimeout(resolve, 20));
    const name = dom.window.document.querySelector('[aria-label="服务名称"]');
    name.value = 'Unchanged service'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    dom.window.document.querySelector('.pm-credential-repair').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(repairs, 1);
    assert.equal(dom.window.document.querySelector('[data-provider-api-key]').disabled, false);
    assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]'), name);
    assert.equal(name.value, 'Unchanged service');
    assert.equal(dom.window.document.querySelector('.pm-credential-repair').disabled, false);
    assert.doesNotMatch(dom.window.document.querySelector('.pm-credential-block').textContent, /raw diagnostic/);
    if (outcome === 'failed') assert.match(dom.window.document.querySelector('.pm-credential-problem').textContent, /未完成/);
    else assert.doesNotMatch(dom.window.document.querySelector('.pm-credential-problem').textContent, /未完成/);
  } finally { dom.window.closeModal(); dom.window.close(); }
});

test('native storage repair blocks provider save and network actions until confirmation ends', async () => {
  const dom = page('dialog.js');
  let finishRepair, finishCache, drafts = 0, discovers = 0, tests = 0;
  const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Relay', authMode: 'none', enabled: true,
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' },
    models: [{ modelId: 'fixture', source: 'configured' }], selectedModelIds: ['fixture'], modelOrder: ['fixture'],
    credentialState: { state: 'none', source: 'none' } };
  const current = { ...snapshot, ok: true, services: [service], capabilities: { privateDesktopBridge: true,
    keyStaging: false, nativeCredentialPersistence: false, discoveryModes: ['none'] } };
  dom.window.piGuiDesktop = { providerCredentials: {
    open() {}, cancel() {}, onState: () => () => {},
    status: async () => desktopStatus(false, { reason: 'storage_unqualified', storageRepairAvailable: true }),
    repairStorage: () => new Promise(resolve => { finishRepair = resolve; }),
  } };
  try {
    dom.window.openProviderDialog({ snapshot: current, mode: 'edit', service, api: {
      fetchProviderManagement: async () => current,
      fetchProviderServiceCache: () => new Promise(resolve => { finishCache = resolve; }),
      saveProviderDraft: async () => { drafts++; return { ok: true, draftId: 'fixture', draftRevision: 1, connectionRevision: 1 }; },
      discoverProviderModels: async () => { discovers++; return { ok: true, models: [] }; },
      testProviderConnection: async () => { tests++; return { ok: true }; },
    } });
    await new Promise(resolve => setTimeout(resolve, 25));
    const save = dom.window.document.querySelector('.pm-dialog-actions .pm-primary');
    let refresh = dom.window.document.querySelector('[data-refresh-models]');
    let connection = dom.window.document.querySelector('[data-test-connection]');
    let model = dom.window.document.querySelector('[data-test-model]');
    assert.ok(model, 'configured model inference action is present');
    assert.equal(save.disabled, false);
    assert.equal(refresh.disabled, false);
    assert.equal(connection.disabled, false);
    assert.equal(model.disabled, false);
    dom.window.document.querySelector('.pm-credential-repair').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    finishCache({ ok: true, serviceId: 'relay', cachedModels: [{ modelId: 'cached-model', configSource: 'cache' }] });
    await new Promise(resolve => setTimeout(resolve, 15));
    refresh = dom.window.document.querySelector('[data-refresh-models]');
    connection = dom.window.document.querySelector('[data-test-connection]');
    model = dom.window.document.querySelector('[data-test-model]');
    for (const button of [save, refresh, connection, model]) {
      assert.equal(button.disabled, true, 'provider actions are visibly disabled during the native confirmation');
      // dispatchEvent intentionally reaches the listener even on a disabled
      // button, proving the handler also rejects queued/programmatic actions.
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    }
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(drafts, 0);
    assert.equal(discovers, 0);
    assert.equal(tests, 0);
    finishRepair({ ok: false, code: 'cancelled' });
    await new Promise(resolve => setTimeout(resolve, 20));
    for (const button of [save, refresh, connection, model]) assert.equal(button.disabled, false, 'cancelling restores the previous action state');
    save.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(drafts, 1, 'normal save resumes after the confirmation closes');
  } finally { if (finishRepair) finishRepair({ ok: false, code: 'cancelled' }); dom.window.closeModal(); dom.window.close(); }
});

for (const action of ['refresh-models', 'test-connection', 'test-model']) {
  for (const draftReturnsAfterCancel of [false, true]) test(`storage repair invalidates pending ${action} preparation${draftReturnsAfterCancel ? ' even after cancellation' : ''}`, async () => {
    const dom = page('dialog.js');
    let finishDraft, finishRepair, requests = 0;
    const service = { serviceId: 'relay', providerId: 'relay', displayName: 'Relay', authMode: 'none', enabled: true,
      connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' },
      models: [{ modelId: 'fixture', source: 'configured' }], selectedModelIds: ['fixture'], modelOrder: ['fixture'],
      credentialState: { state: 'none', source: 'none' } };
    const current = { ...snapshot, ok: true, services: [service], capabilities: { privateDesktopBridge: true,
      keyStaging: false, nativeCredentialPersistence: false, discoveryModes: ['none'] } };
    const network = async () => { requests++; return { ok: true, models: [] }; };
    dom.window.piGuiDesktop = { providerCredentials: {
      open() {}, cancel() {}, onState: () => () => {},
      status: async () => desktopStatus(false, { reason: 'storage_unqualified', storageRepairAvailable: true }),
      repairStorage: () => new Promise(resolve => { finishRepair = resolve; }),
    } };
    try {
      dom.window.openProviderDialog({ snapshot: current, mode: 'edit', service, api: {
        fetchProviderManagement: async () => current,
        saveProviderDraft: () => new Promise(resolve => { finishDraft = resolve; }),
        discoverProviderModels: network, testProviderConnection: network, testProviderModel: network,
      } });
      await new Promise(resolve => setTimeout(resolve, 20));
      dom.window.document.querySelector(`[data-${action}]`).click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(typeof finishDraft, 'function', 'the original action is waiting for its draft');
      dom.window.document.querySelector('.pm-credential-repair').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(typeof finishRepair, 'function', 'native scope confirmation is pending');
      if (draftReturnsAfterCancel) {
        finishRepair({ ok: false, code: 'cancelled' });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      finishDraft({ ok: true, draftId: 'fixture-draft', draftRevision: 1, connectionRevision: 1 });
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(requests, 0, 'an action queued before repair must not start a late provider request');
      finishRepair({ ok: false, code: 'cancelled' });
      await new Promise(resolve => setTimeout(resolve, 0));
      dom.window.document.querySelector(`[data-${action}]`).click();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(requests, 1, 'a fresh click after cancellation may resume normally');
    } finally {
      finishRepair?.({ ok: false, code: 'cancelled' });
      dom.window.closeModal(); dom.window.close();
    }
  });
}
