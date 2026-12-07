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
