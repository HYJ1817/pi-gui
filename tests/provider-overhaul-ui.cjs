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
function page(file) {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  dom.window.eval(bundle(path.join(pub, 'provider-management', file)).code);
  return dom;
}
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
  assert.equal(node.querySelector('input[type="password"]'), null, 'ordinary renderer must not hold keys');
  dom.window.close();
});

test('a saved credentialless service can add its first API Key from the normal edit flow', async () => {
  const s = await load('state.js');
  const service = { providerId: 'relay', serviceId: 'relay', displayName: 'Relay', authMode: 'none',
    connection: { baseUrl: 'https://relay.example/v1', api: 'openai-responses' }, models: [],
    credentialState: { state: 'none', source: 'none' } };
  const draft = s.draftFromService(service, snapshot);
  const dom = page('connection-fields.js');
  try {
    dom.window.piGuiDesktop = { providerCredentials: { open: async () => ({ ok: true }) } };
    const ready = { ...snapshot, capabilities: { privateDesktopBridge: true, keyStaging: true,
      nativeCredentialPersistence: true, discoveryModes: ['none'] } };
    const node = dom.window.renderConnectionFields({ draft, snapshot: ready, credentialStatus: { available: true, nativePersistence: true } });
    dom.window.document.body.append(node);
    const trigger = dom.window.document.querySelector('#pmCredentialTrigger');
    assert.ok(trigger);
    assert.equal(trigger.disabled, false);
    assert.equal(trigger.textContent.includes('粘贴 API Key'), true);
    assert.equal(dom.window.document.querySelector('.pm-clear-credential'), null,
      'a credentialless service must not expose a clear operation');
  } finally { dom.window.close(); }
});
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
  resolveStatus({ ok: true, nativeCredentialPersistence: true });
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

for (const reason of ['backend_unavailable', 'sdk_unqualified', 'storage_unqualified']) test(`desktop recovery refreshes all management capabilities after ${reason}`, async () => {
  const dom = page('dialog.js');
  let reads = 0;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => ({ ok: true, nativeCredentialPersistence: true }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  const stale = { ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: false, nativeCredentialPersistence: false } };
  dom.window.openProviderDialog({ snapshot: stale, mode: 'create', item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: async () => { reads++; return { ...stale, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } }; },
  } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(reads, 1, 'a true bridge bit cannot substitute for a fresh management snapshot');
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger')?.disabled, false);
  dom.window.closeModal(); dom.window.close();
});

test('retrying credential capability in an open draft recovers without replacing edits', async () => {
  const dom = page('dialog.js');
  let ready = false, reads = 0;
  const current = () => ({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: ready, nativeCredentialPersistence: ready, discoveryModes: ready ? ['none'] : [] } });
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => ({ ok: true, nativeCredentialPersistence: ready, reason: 'storage_unqualified' }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  dom.window.openProviderDialog({ snapshot: current(), item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: async () => { reads++; return current(); },
  } });
  await new Promise(resolve => setTimeout(resolve, 15));
  const name = dom.window.document.querySelector('[aria-label="服务名称"]');
  name.value = 'Keep my draft'; name.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger').disabled, true);
  assert.equal(dom.window.document.querySelector('.pm-refresh-models').disabled, true);
  ready = true;
  const retry = dom.window.document.querySelector('.pm-credential-retry');
  assert.ok(retry, 'unavailable credential input offers a local recovery action'); retry.click();
  name.focus(); name.setSelectionRange(4, 7);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(reads, 2);
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger').disabled, false);
  assert.equal(dom.window.document.querySelector('[aria-label="服务名称"]').value, 'Keep my draft');
  assert.equal(name.isConnected, true, 'capability refresh preserves the existing name/IME node');
  assert.equal(dom.window.document.activeElement, name);
  assert.equal(name.selectionStart, 4);
  assert.equal(name.selectionEnd, 7);
  assert.equal(dom.window.document.querySelector('.pm-refresh-models').disabled, false);
  assert.equal(dom.window.document.querySelector('.pm-test-connection').disabled, false);
  dom.window.closeModal(); dom.window.close();
});

test('credential recovery moves keyboard focus from retry to the newly available input trigger', async () => {
  const dom = page('dialog.js');
  let ready = false;
  const current = () => ({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: ready, nativeCredentialPersistence: ready } });
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => ({ ok: true, nativeCredentialPersistence: ready, reason: 'storage_unqualified' }),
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
    const trigger = dom.window.document.querySelector('.pm-credential-trigger');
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
  let latest = initial;
  const drafts = [], commits = [];
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => ({ ok: true, nativeCredentialPersistence: latest.capabilities.nativeCredentialPersistence }),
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
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 15));
    if (advanced) dom.window.document.querySelector('.pm-advanced-entry').click();
    assert.equal(dom.window.document.querySelector('.pm-credential-trigger').disabled, false, 'capability evidence still recovers');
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

test('credential probes discard out-of-order and disposed results', async () => {
  const { createCredentialController } = await load('credentials.js');
  const pending = [];
  const controller = createCredentialController({ bridge: { open() {}, status: () => new Promise(resolve => pending.push(resolve)) } });
  const first = controller.probe(), second = controller.probe();
  pending[1]({ ok: true, nativeCredentialPersistence: true }); await second;
  pending[0]({ ok: true, nativeCredentialPersistence: false, reason: 'sdk_unqualified' }); await first;
  assert.equal(controller.getState().nativePersistence, true);
  const third = controller.probe(); controller.dispose();
  pending[2]({ ok: false }); await third;
  assert.equal(controller.getState().nativePersistence, true, 'disposed probe does not publish a late failure');
});

test('a capability snapshot arriving after closing cannot reopen the dialog', async () => {
  const dom = page('dialog.js');
  let reply;
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => ({ ok: true, nativeCredentialPersistence: true }),
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  dom.window.openProviderDialog({ snapshot, item: { id: 'custom', name: 'Relay' }, api: {
    fetchProviderManagement: () => new Promise(resolve => { reply = resolve; }),
  } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(reply);
  dom.window.closeModal();
  reply({ ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger'), null);
  assert.equal(dom.window.document.querySelector('.pm-dialog-card'), null);
  dom.window.close();
});

test('IPC reconnect refreshes a live draft and a failed probe cannot use a positive old snapshot', async () => {
  const dom = page('dialog.js');
  let connected = false;
  const ready = { ...snapshot, ok: true, capabilities: { privateDesktopBridge: true, keyStaging: true, nativeCredentialPersistence: true } };
  dom.window.piGuiDesktop = { providerCredentials: {
    status: async () => connected ? { ok: true, nativeCredentialPersistence: true } : { ok: false },
    onState: () => () => {}, open: async () => ({ ok: false }), cancel: () => {},
  } };
  dom.window.openProviderDialog({ snapshot: ready, item: { id: 'custom', name: 'Relay' }, api: { fetchProviderManagement: async () => ready } });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger').disabled, true);
  connected = true;
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(dom.window.document.querySelector('.pm-credential-trigger').disabled, false);
  dom.window.closeModal(); dom.window.close();
});
