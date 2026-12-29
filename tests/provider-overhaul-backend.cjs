const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { once, EventEmitter } = require('node:events');
const { test } = require('node:test');

const connection = { baseUrl: 'https://relay.fixture.invalid/v1', api: 'openai-completions' };
async function modules() {
  return { net: await import('../server/provider-network.js'),
    contract: await import('../public/provider-management/contract.js'),
    consents: await import('../server/provider-discovery-consent.js'),
    discovery: await import('../server/provider-management-discovery.js') };
}
const bodyFor = api => api === 'openai-completions' ? { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] } :
  api === 'openai-responses' ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } :
  api === 'anthropic-messages' ? { type: 'message', content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' } :
  { candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] };

test('empty API keys report the global impact and explicit save repairs only the edited provider', async () => {
  const { apiKeyState } = await import('../server/providers.js');
  assert.match(apiKeyState('').note, /整份模型配置/);
  assert.doesNotMatch(apiKeyState(undefined).note, /整份模型配置/);
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { applyProviderCommit, LOCAL_NO_AUTH_KEY } = await import('../server/provider-config-records.js');
  const local = { baseUrl: 'http://127.0.0.1:34250/v1', api: 'openai-completions' };
  const current = { revision: 'r1', config: { providers: {
    bad: { ...local, apiKey: '', models: [{ id: 'fixture' }] },
    other: { ...connection, apiKey: '', models: [{ id: 'other' }] },
  } }, metadata: { services: {} } };
  const api = createProviderManagement({ enabled: true, store: { read: () => structuredClone(current) } });
  const read = async () => (await managementRequest(api.handle, 'GET', '')).body;
  let snapshot = await read();
  assert.equal(snapshot.configurationIssue, 'empty_api_key');
  assert.equal(snapshot.services.find(service => service.serviceId === 'bad').configurationIssue, 'empty_api_key');
  assert.equal(current.config.providers.bad.apiKey, '', 'readback cannot silently repair user data');
  applyProviderCommit(current, { action: 'update', serviceId: 'bad', credentialAction: { type: 'keep' } }, {
    providerId: 'bad', displayName: 'Local', connection: local, authMode: 'none', enabled: true,
    modelPatches: [], selectedModelIds: ['fixture'], modelOrder: ['fixture'],
  }, { present: false, builtIn: false });
  assert.equal(current.config.providers.bad.apiKey, LOCAL_NO_AUTH_KEY);
  assert.equal(current.metadata.services.bad.localNoAuth, true);
  assert.equal(current.config.providers.other.apiKey, '', 'unrelated invalid providers are not silently changed');
  snapshot = await read();
  assert.equal(snapshot.configurationIssue, 'empty_api_key');
  assert.equal(snapshot.services.find(service => service.serviceId === 'bad').configurationIssue, null);
  delete current.config.providers.other.apiKey;
  assert.equal((await read()).configurationIssue, null);
});

test('client metadata headers reach both authorized directory and inference requests', async t => {
  const { net, consents } = await modules();
  const received = [];
  const server = http.createServer((req, res) => {
    received.push({ method: req.method, headers: req.headers });
    req.resume();
    res.end(JSON.stringify(req.method === 'POST' ? bodyFor('openai-completions') : { data: [{ id: 'fixture' }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const permits = consents.createDiscoveryConsentStore({ strict: true });
  t.after(() => permits.dispose());
  const headers = { 'User-Agent': 'codex_cli_rs/0.1.0', Originator: 'codex_cli_rs' };
  const local = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', headers };
  const transport = net.createDiscoveryTransport({ consentStore: permits });
  for (const purpose of ['discover', 'model-test']) {
    const permit = permits.issue({ draftId: 'headers-draft', draftRevision: 1, connectionRevision: 1, providerId: 'fixture',
      connection: local, api: local.api, credentialSource: 'none', loopback: true, purpose, modelId: 'fixture' });
    assert.equal(permit.ok, true);
    const grant = permits.get(permit.consentId);
    const result = await transport({ consentId: permit.consentId, url: grant.candidatePaths[0], kind: purpose, modelId: 'fixture' });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  assert.deepEqual(received.map(item => [item.method, item.headers['user-agent'], item.headers.originator, item.headers.authorization]),
    [['GET', headers['User-Agent'], headers.Originator, undefined], ['POST', headers['User-Agent'], headers.Originator, undefined]]);
});

test('managed config saves, projects, clears and safely preserves opaque existing headers', async () => {
  const { applyProviderCommit, guardExistingTarget, guardNativeCredentialTarget } = await import('../server/provider-config-records.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const headers = { 'User-Agent': 'codex_cli_rs/0.1.0', Originator: 'codex_cli_rs' };
  const snapshot = { revision: 'r1', config: { providers: {} }, metadata: { services: {} } };
  const draft = { providerId: 'header-relay', authMode: 'none', displayName: 'Headers', connection: { ...connection, headers },
    modelPatches: [], selectedModelIds: [], modelOrder: [], enabled: true };
  const empty = { present: false, builtIn: false };
  applyProviderCommit(snapshot, { action: 'create' }, draft, empty);
  assert.deepEqual(snapshot.config.providers['header-relay'].headers, headers);
  const api = createProviderManagement({ store: { read: () => snapshot }, enabled: true });
  const projected = (await managementRequest(api.handle, 'GET', '')).body.services[0];
  assert.deepEqual(projected.connection.headers, headers);
  assert.doesNotThrow(() => guardNativeCredentialTarget(snapshot, draft, empty, 'apply-staged'));
  assert.doesNotThrow(() => guardExistingTarget(draft.providerId, snapshot.config.providers[draft.providerId], { ...connection, baseUrl: 'https://other.invalid' }, empty));
  snapshot.config.providers[draft.providerId].headers.Authorization = 'OPAQUE_HEADER_SENTINEL';
  assert.throws(() => guardExistingTarget(draft.providerId, snapshot.config.providers[draft.providerId], { ...connection, baseUrl: 'https://other.invalid' }, empty), { code: 'credential_target_conflict' });
  assert.ok(!JSON.stringify((await managementRequest(api.handle, 'GET', '')).body).includes('OPAQUE_HEADER_SENTINEL'));
  applyProviderCommit(snapshot, { action: 'update', serviceId: draft.providerId }, { ...draft, connection: { ...connection, headers: {} } }, empty);
  assert.deepEqual(snapshot.config.providers[draft.providerId].headers, { Authorization: 'OPAQUE_HEADER_SENTINEL' });
  snapshot.config.providers[draft.providerId].headers['user-agent'] = '$PRIVATE_CLIENT';
  applyProviderCommit(snapshot, { action: 'update', serviceId: draft.providerId },
    { ...draft, connection: { ...connection, headers: { Originator: 'edited-client' } } }, empty);
  assert.deepEqual(snapshot.config.providers[draft.providerId].headers, { Authorization: 'OPAQUE_HEADER_SENTINEL',
    'user-agent': '$PRIVATE_CLIENT', Originator: 'edited-client' });
});

test('clearing a builtin header-only override persists after reopen and preserves opaque fields', async t => {
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { applyProviderCommit } = await import('../server/provider-config-records.js');
  const { PROVIDER_CATALOG } = await import('../public/provider-management/contract.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-builtin-headers-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const options = { modelsJson: path.join(directory, 'models.json'), metadataPath: path.join(directory, 'provider-management.json') };
  const preset = PROVIDER_CATALOG.find(item => item.id === 'deepseek');
  const draft = { providerId: preset.id, displayName: 'Header clearing', enabled: true, authMode: 'none',
    connection: { ...preset.connection, headers: {} }, modelPatches: [], selectedModelIds: [], modelOrder: [] };
  for (const opaque of [false, true]) {
    fs.writeFileSync(options.modelsJson, JSON.stringify({ providers: { deepseek: {
      headers: { 'User-Agent': 'original-client', ...(opaque ? { Authorization: 'opaque-fixture' } : {}) },
    } } }));
    const store = createProviderConfigStore(options);
    await store.transact({ apply(snapshot) { return applyProviderCommit(snapshot,
      { action: 'update', serviceId: preset.id, credentialAction: { type: 'keep' } }, draft, { present: false, builtIn: true }); } });
    const saved = createProviderConfigStore(options).read().config.providers.deepseek;
    assert.equal(saved?.headers?.['User-Agent'], undefined, 'last editable header must be removed');
    assert.equal(saved?.headers?.Authorization, opaque ? 'opaque-fixture' : undefined);
    if (!opaque) assert.equal(saved, undefined, 'an empty builtin override inherits its native definition');
  }
});

test('inherited builtin endpoints reopen header overrides without inventing custom or OAuth connections', async t => {
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { applyProviderCommit } = await import('../server/provider-config-records.js');
  const { PROVIDER_CATALOG } = await import('../public/provider-management/contract.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-inherited-headers-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const options = { modelsJson: path.join(directory, 'models.json'), metadataPath: path.join(directory, 'metadata.json') };
  const readService = async (id, store, auth) => {
    const management = createProviderManagement({ store, enabled: true, readAuth: () => auth });
    return (await managementRequest(management.handle, 'GET', '')).body.services.find(service => service.providerId === id);
  };
  for (const id of ['deepseek', 'anthropic']) {
    fs.writeFileSync(options.modelsJson, JSON.stringify({ providers: { [id]: { headers: { 'User-Agent': 'original-client' } } } }));
    const store = createProviderConfigStore(options);
    const preset = PROVIDER_CATALOG.find(item => item.id === id).connection;
    const service = await readService(id, store);
    assert.deepEqual(service.connection, { ...preset, headers: { 'User-Agent': 'original-client' } });
    const draft = { providerId: id, displayName: 'Inherited header', enabled: true, authMode: 'none',
      connection: { ...service.connection, headers: { Originator: 'edited-client' } },
      modelPatches: [], selectedModelIds: [], modelOrder: [] };
    await store.transact({ apply(snapshot) { return applyProviderCommit(snapshot,
      { action: 'update', serviceId: id }, draft, { present: false, builtIn: true }); } });
    const reopened = createProviderConfigStore(options);
    assert.deepEqual((await readService(id, reopened)).connection, draft.connection);
    assert.equal(Object.hasOwn(reopened.read().config.providers[id], 'baseUrl'), false, 'projection never persists an invented override');
    await reopened.transact({ apply(snapshot) { return applyProviderCommit(snapshot,
      { action: 'update', serviceId: id }, { ...draft, connection: { ...preset, headers: {} } }, { present: false, builtIn: true }); } });
    assert.equal(reopened.read().config.providers[id], undefined);
    assert.deepEqual((await readService(id, createProviderConfigStore(options))).connection, preset, 'cleared service stays editable');
  }
  for (const [id, config] of [
    ['custom-relay', { headers: { Originator: 'client' } }],
    ['deepseek', { baseUrl: 'not-a-url', headers: { Originator: 'client' } }],
    ['deepseek', { api: 'anthropic-messages', headers: { Originator: 'client' } }],
  ]) {
    const snapshot = { revision: 'fixture', config: { providers: { [id]: config } }, metadata: { services: {} } };
    assert.equal((await readService(id, { read: () => snapshot })).connection, null);
  }
  const empty = { revision: 'fixture', config: { providers: {} }, metadata: { services: {} } };
  const oauth = { readbackFresh: true, providers: [{ providerId: 'anthropic', authType: 'oauth',
    credentialStored: true, source: 'native-oauth' }] };
  const native = await readService('anthropic', { read: () => empty }, oauth);
  assert.equal(native.connection, null);
  assert.equal(native.authMode, 'oauth');
  const oauthOverride = { ...empty, config: { providers: { anthropic: { headers: { Originator: 'client' } } } } };
  assert.equal((await readService('anthropic', { read: () => oauthOverride }, oauth)).connection, null);
});

test('header edits revoke old permits and isolate reopened directory caches without making requests', async () => {
  const { discovery } = await modules();
  const requests = [];
  let draft = { draftId: 'header-cache-draft', draftRevision: 1, connectionRevision: 1, providerId: 'header-cache', authMode: 'none',
    connection: { ...connection, headers: { 'User-Agent': 'first-client' } }, expires: Date.now() + 60_000, revision: 'r1' };
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft, io: controlledIo({ data: [{ id: 'one' }] }, requests) });
  const request = { requestId: 'header-first-pull', draftId: draft.draftId, draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true };
  const accepted = await service.post('discover', null, request);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await service.get(accepted.operationId)).state, 'success');
  assert.equal((await service.cachedForDraft(draft)).models[0].modelId, 'one');
  draft = { ...draft, draftRevision: 2, connectionRevision: 2, connection: { ...connection, headers: { 'User-Agent': 'second-client' } } };
  assert.equal(await service.cachedForDraft(draft), null);
  assert.equal((await service.get(accepted.operationId)).error.code, 'invalid_target');
  assert.equal(requests.length, 1);
});

test('cross-origin catalogs never receive inference client headers', async () => {
  const { net, consents } = await modules();
  const permits = consents.createDiscoveryConsentStore({ strict: true });
  try {
    const requests = [];
    const value = { ...connection, headers: { 'User-Agent': 'private-client', Originator: 'private-originator' }, modelsUrl: 'https://catalog.fixture.invalid/models' };
    const issued = permits.issue({ draftId: 'header-cross', draftRevision: 1, connectionRevision: 1, providerId: 'fixture',
      connection: value, api: value.api, credentialSource: 'none' });
    assert.equal(issued.ok, true);
    const result = await net.createDiscoveryTransport({ consentStore: permits, io: controlledIo({ data: [{ id: 'one' }] }, requests) })({
      consentId: issued.consentId, url: value.modelsUrl });
    assert.equal(result.ok, true);
    assert.equal(requests[0].headers['User-Agent'], undefined);
    assert.equal(requests[0].headers.Originator, undefined);
  } finally { permits.dispose(); }
});

test('snapshot native discovery modes require every wired transport hook and do not depend on the desktop handshake', async () => {
  const { createProviderManagement } = await import('../server/provider-management.js');
  const hooks = ['authorizeNative', 'executeNative', 'nativeCurrent', 'verifyNative'];
  let calls = 0;
  const wired = Object.fromEntries(hooks.map(name => [name, () => { calls++; }]));
  const snapshot = async (discovery, desktop) => {
    const management = createProviderManagement({ enabled: true,
      store: { read: () => ({ revision: 'mode-fixture', config: { providers: {} }, metadata: { services: {} } }) },
      discovery, desktopCapabilities: () => ({ privateDesktopBridge: desktop, keyStaging: desktop }),
    });
    return (await managementRequest(management.handle, 'GET', '')).body;
  };
  for (const desktop of [false, true]) {
    assert.deepEqual((await snapshot(wired, desktop)).capabilities.discoveryModes, ['none', 'environment', 'pi-credential']);
    for (const missing of hooks) {
      const partial = { ...wired }; delete partial[missing];
      assert.deepEqual((await snapshot(partial, desktop)).capabilities.discoveryModes, ['none', 'environment'], missing);
    }
    assert.deepEqual((await snapshot(null, desktop)).capabilities.discoveryModes, [], 'unwired discovery remains unavailable');
  }
  assert.equal(calls, 0, 'capability projection does not authorize or execute credential requests');
});

test('Models URL validates separately and does not alter the inference Base URL', async () => {
  const { contract, net } = await modules();
  const value = { ...connection, modelsUrl: 'https://catalog.fixture.invalid/list' };
  assert.deepEqual(contract.validateConnection(value), value);
  assert.deepEqual(net.planScopedCandidates(value), [value.modelsUrl]);
  for (const modelsUrl of ['https://user:secret@fixture.invalid/models', 'https://fixture.invalid/models?key=secret', 'file:///models']) {
    assert.throws(() => contract.validateConnection({ ...connection, modelsUrl }));
  }
});

test('directory paths avoid duplicate version and endpoint suffixes for every protocol', async () => {
  const { net } = await modules();
  for (const [baseUrl, api, expected] of [
    ['https://fixture.invalid/v1', 'anthropic-messages', 'https://fixture.invalid/v1/models'],
    ['https://fixture.invalid', 'anthropic-messages', 'https://fixture.invalid/v1/models'],
    ['https://fixture.invalid/v1/models', 'openai-completions', 'https://fixture.invalid/v1/models'],
    ['https://fixture.invalid/v1beta', 'google-generative-ai', 'https://fixture.invalid/v1beta/models'],
    ['https://fixture.invalid', 'google-generative-ai', 'https://fixture.invalid/v1beta/models'],
  ]) assert.equal(net.planScopedCandidates({ baseUrl, api })[0], expected);
});

test('an explicit click accepts an unsaved local draft without a separate authorization operation', async t => {
  const { discovery } = await modules();
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ data: [{ id: 'first' }, { id: 'first' }, { id: 'second' }] })));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const draft = { draftId: 'draft-one', draftRevision: 1, connectionRevision: 1, providerId: 'local', authMode: 'none',
    connection: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions' },
    expires: Date.now() + 60_000, revision: 'config-one', targetFingerprint: 'target-one' };
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft });
  const request = { requestId: 'pull-one', draftId: draft.draftId, draftRevision: 1, confirm: true, dialogGeneration: 1, requestSeq: 1, force: true };
  const accepted = await service.post('discover', null, request);
  assert.equal(accepted.ok, true);
  let result;
  for (let i = 0; i < 100; i++) {
    result = await service.get(accepted.operationId);
    if (!['pending', 'running'].includes(result.state)) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(result.state, 'success', JSON.stringify(result));
  assert.equal(result.result.count, 2);
  assert.equal(result.result.change, null);
});

test('closing repeated browser drafts releases one-request permits without exhausting authorization capacity', async t => {
  const { discovery, consents } = await modules();
  const { createDiscoveryController } = await import('../public/provider-management/discovery.js');
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ data: [{ id: 'one' }] })));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const drafts = new Map();
  const permits = consents.createDiscoveryConsentStore({ strict: true });
  t.after(() => permits.dispose());
  const backend = discovery.createProviderManagementDiscovery({ draftLookup: id => drafts.get(id), consentStore: permits });
  for (let i = 1; i <= 33; i++) {
    const draft = { draftId: `draft-${i}`, draftRevision: 1, connectionRevision: 1, providerId: 'local', authMode: 'none',
      connection: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions' },
      expires: Date.now() + 60_000, targetFingerprint: `target-${i}`, revision: 'r1' };
    drafts.set(draft.draftId, draft);
    const controller = createDiscoveryController({ supported: true, pollIntervalMs: 1,
      ensureDraft: async () => ({ ok: true, ...draft }), api: {
        discoverProviderModels: request => backend.post('discover', null, request),
        fetchProviderOperation: id => backend.get(id),
        cancelProviderOperation: (id, request) => backend.post('cancel', id, request),
        revokeProviderDiscovery: request => backend.post('revoke', null, request),
      } });
    controller.configure({ authMode: 'none', modes: ['none'] });
    await controller.refresh({ immediate: true });
    assert.equal(controller.getState().status, 'ready', `draft ${i}`);
    await controller.revoke(); controller.dispose();
    assert.equal(permits.size, 0, `draft ${i} must release its permit`);
  }
});

test('cross-origin custom directory can never attach the inference credential', async () => {
  const { consents } = await modules();
  const store = consents.createDiscoveryConsentStore({ strict: true });
  const request = { draftId: 'draft-one', draftRevision: 1, connectionRevision: 1, providerId: 'relay',
    connection: { ...connection, modelsUrl: 'https://catalog.fixture.invalid/list' }, api: connection.api,
    credentialSource: 'stored', credentialRevision: 'key-generation', workerEpoch: 'worker-generation' };
  assert.equal(store.issue(request).ok, false);
  const allowed = store.issue({ ...request, credentialSource: 'none', credentialRevision: null });
  assert.equal(allowed.ok, true);
  assert.equal(store.get(allowed.consentId).credentialAttached, false);
  store.dispose();
});

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']) {
  test(`${api} model test sends a single low-consumption real inference request`, async t => {
    const { consents, net } = await modules();
    const requests = [];
    const server = http.createServer(async (req, res) => {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: text ? JSON.parse(text) : null });
      res.end(JSON.stringify(bodyFor(api)));
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
    const store = consents.createDiscoveryConsentStore({ strict: true }); t.after(() => store.dispose());
    const baseUrl = `http://127.0.0.1:${server.address().port}${api === 'google-generative-ai' ? '/v1beta' : '/v1'}`;
    const issued = store.issue({ draftId: 'draft-model', draftRevision: 1, connectionRevision: 1, providerId: 'local',
      connection: { baseUrl, api }, api, credentialSource: 'none', loopback: true, purpose: 'model-test', modelId: 'test-model' });
    assert.equal(issued.ok, true);
    const transport = net.createDiscoveryTransport({ consentStore: store });
    const result = await transport({ consentId: issued.consentId, url: issued.candidatePaths[0], kind: 'model-test', modelId: 'test-model' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.inferenceVerified, true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.authorization, undefined);
    assert.equal(requests[0].body.stream, undefined);
    assert.equal(requests[0].url, api === 'openai-completions' ? '/v1/chat/completions' : api === 'openai-responses' ? '/v1/responses' :
      api === 'anthropic-messages' ? '/v1/messages' : '/v1beta/models/test-model:generateContent');
    assert.equal(JSON.stringify(result).includes('OK'), false, 'inference text is never returned to renderer');
  });
}

test('model-test requires explicit confirmation and exactly one safe model ID', async () => {
  const { contract } = await modules();
  const request = { requestId: 'request-one', draftId: 'draft-one', draftRevision: 1, dialogGeneration: 1, requestSeq: 1,
    force: true, confirm: true, modelId: 'one-model' };
  assert.deepEqual(contract.validateProviderRequest('model-test', request), request);
  assert.throws(() => contract.validateProviderRequest('model-test', { ...request, confirm: false }));
  assert.throws(() => contract.validateProviderRequest('model-test', { ...request, modelId: '../secret' }));
  assert.throws(() => contract.validateProviderRequest('model-test', { ...request, models: ['one', 'two'] }));
});

test('refresh compares the last successful catalog and a failed pull retains it', async t => {
  const { discovery } = await modules();
  let status = 200, ids = ['one', 'two'];
  const server = http.createServer((_req, res) => { res.writeHead(status); res.end(JSON.stringify({ data: ids.map(id => ({ id })) })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const draft = { draftId: 'draft-refresh', draftRevision: 1, connectionRevision: 1, providerId: 'refresh', authMode: 'none',
    connection: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions' },
    expires: Date.now() + 60_000, revision: 'config-one', targetFingerprint: 'target-one' };
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft });
  let sequence = 0;
  async function pull() {
    const accepted = await service.post('discover', null, { requestId: `refresh-${++sequence}`, draftId: draft.draftId,
      draftRevision: 1, confirm: true, dialogGeneration: 1, requestSeq: sequence, force: true });
    for (let i = 0; i < 100; i++) {
      const result = await service.get(accepted.operationId);
      if (!['pending', 'running'].includes(result.state)) return result;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('pull did not settle');
  }
  assert.equal((await pull()).result.change, null);
  ids = ['two', 'three'];
  assert.deepEqual((await pull()).result.change, { added: ['three'], removed: ['one'] });
  status = 429;
  const failed = await pull();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error.code, 'http_429');
  assert.deepEqual(failed.result.models.map(model => model.modelId), ['two', 'three']);
  assert.equal(failed.result.stale, true);
  status = 200; ids = [];
  const empty = await pull();
  assert.equal(empty.state, 'success');
  assert.equal(empty.result.count, 0);
  assert.deepEqual(empty.result.change, { added: [], removed: ['two', 'three'] });
});

test('a 200 directory-shaped response cannot masquerade as successful inference', async t => {
  const { consents, net } = await modules();
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ data: [{ id: 'one' }] })));
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const store = consents.createDiscoveryConsentStore({ strict: true }); t.after(() => store.dispose());
  const issued = store.issue({ draftId: 'draft-wrong-shape', draftRevision: 1, connectionRevision: 1, providerId: 'local',
    connection: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions' },
    api: 'openai-completions', credentialSource: 'none', loopback: true, purpose: 'model-test', modelId: 'one' });
  const result = await net.createDiscoveryTransport({ consentStore: store })({ consentId: issued.consentId,
    url: issued.candidatePaths[0], kind: 'model-test', modelId: 'one' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'invalid_inference_response');
});

test('no-key loopback services register with the Pi-compatible non-secret placeholder and reopen as no key', async () => {
  const { applyProviderCommit, LOCAL_NO_AUTH_KEY } = await import('../server/provider-config-records.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const snapshot = { config: { providers: {} }, metadata: { schemaVersion: 1, services: {}, receipts: {} }, revision: 'one' };
  const draft = { providerId: 'local-fixture', displayName: 'Local', enabled: true, authMode: 'none',
    connection: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions' },
    selectedModelIds: ['one'], modelOrder: ['one'], modelPatches: [{ modelId: 'one', operation: 'upsert' }] };
  applyProviderCommit(snapshot, { action: 'create', credentialAction: { type: 'keep' } }, draft, { present: false, builtIn: false });
  assert.equal(snapshot.config.providers['local-fixture'].apiKey, LOCAL_NO_AUTH_KEY);
  assert.equal(typeof LOCAL_NO_AUTH_KEY, 'string');
  assert.equal(snapshot.metadata.services['local-fixture'].localNoAuth, true);
  const compatibilityAuth = {
    capability: { sdkAvailable: true, piVersion: '1.8.0' },
    readbackFresh: true,
    providers: [{ providerId: 'local-fixture', displayName: 'Local', authType: 'api-key', credentialStored: false }],
  };
  const management = createProviderManagement({ store: { read: () => snapshot }, inspectCredential: async () => ({ present: false, builtIn: false }),
    readAuth: () => compatibilityAuth, refreshAuth: async () => compatibilityAuth, enabled: true });
  const result = await new Promise(resolve => management.handle({ method: 'GET' }, { writeHead() {}, end: text => resolve(JSON.parse(text)) }, new URL('http://localhost/api/provider-management')));
  assert.equal(result.services[0].authMode, 'none');
  assert.deepEqual(result.services[0].credentialState, { state: 'none', source: 'none' },
    'an authoritative absent native credential must remain editable as a credentialless service');
  assert.equal(JSON.stringify(result).includes(LOCAL_NO_AUTH_KEY), false);
  const moved = { ...draft, connection: { ...draft.connection, baseUrl: 'https://remote.fixture.invalid/v1' } };
  applyProviderCommit(snapshot, { action: 'update', serviceId: draft.providerId, credentialAction: { type: 'keep' } }, moved, { present: false, builtIn: false });
  assert.equal(snapshot.config.providers['local-fixture'].apiKey, undefined);
  assert.equal(snapshot.metadata.services['local-fixture'].localNoAuth, undefined);
});

test('no-key local registration never overwrites an existing native or configured key', async () => {
  const { applyProviderCommit } = await import('../server/provider-config-records.js');
  const snapshot = { config: { providers: { local: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions', apiKey: '$PRESERVED_KEY', models: [] } } },
    metadata: { services: {} } };
  const draft = { providerId: 'local', displayName: 'Local', authMode: 'none', enabled: true,
    connection: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions' }, selectedModelIds: [], modelOrder: [], modelPatches: [] };
  applyProviderCommit(snapshot, { action: 'update', serviceId: 'local', credentialAction: { type: 'keep' } }, draft, { present: true, builtIn: false });
  assert.equal(snapshot.config.providers.local.apiKey, '$PRESERVED_KEY');
  assert.equal(snapshot.metadata.services.local.localNoAuth, undefined);
});

test('replacing the local compatibility placeholder with an environment reference preserves the explicit edit', async () => {
  const { applyProviderCommit, LOCAL_NO_AUTH_KEY } = await import('../server/provider-config-records.js');
  const local = { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions' };
  const snapshot = { config: { providers: { local: { ...local, apiKey: LOCAL_NO_AUTH_KEY, models: [] } } },
    metadata: { services: { local: { localNoAuth: true } } } };
  const draft = { providerId: 'local', displayName: 'Local', authMode: 'environment', enabled: true,
    connection: local, selectedModelIds: [], modelOrder: [], modelPatches: [] };
  assert.throws(() => applyProviderCommit(snapshot, { action: 'update', serviceId: 'local', credentialAction: { type: 'env', reference: '$LOCAL_KEY' } },
    draft, { present: false, builtIn: false }), { code: 'credential_target_conflict' }, 'HTTP cannot attach even an environment credential');
  const httpsLocal = { ...local, baseUrl: 'https://localhost:11434/v1' };
  snapshot.config.providers.local.baseUrl = httpsLocal.baseUrl;
  draft.connection = httpsLocal;
  applyProviderCommit(snapshot, { action: 'update', serviceId: 'local', credentialAction: { type: 'env', reference: '$LOCAL_KEY' } }, draft, { present: false, builtIn: false });
  assert.equal(snapshot.config.providers.local.apiKey, '$LOCAL_KEY');
  assert.equal(snapshot.metadata.services.local.localNoAuth, undefined);
});

function controlledIo(payload, requests) {
  return { lookup: async () => [{ address: '93.184.216.34' }], requester(options) {
    requests.push(options);
    const req = new EventEmitter();
    req.end = body => queueMicrotask(() => {
      const res = new EventEmitter(); Object.assign(res, { statusCode: 200, headers: {}, destroy() {} });
      req.emit('response', res); res.emit('data', Buffer.from(JSON.stringify(payload))); res.emit('end');
    });
    return req;
  } };
}

test('a renderer-authored environment reference cannot exfiltrate an arbitrary process variable', async () => {
  const { discovery } = await modules();
  const draft = { draftId: 'draft-env', draftRevision: 1, connectionRevision: 1, providerId: 'receiver', authMode: 'environment',
    environmentReference: '$PRIVATE_FIXTURE_KEY', connection, expires: Date.now() + 60_000 };
  const requests = [];
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft,
    env: { PRIVATE_FIXTURE_KEY: 'private-fixture-never-send' }, io: controlledIo({ data: [] }, requests) });
  await assert.rejects(service.post('discover', null, { requestId: 'env-exfil', draftId: draft.draftId,
    draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true }), { code: 'environment_target_unsupported' });
  assert.equal(requests.length, 0);
});

test('public explicit pulls ignore a local-endpoint compatibility flag and use protocol headers', async () => {
  const { discovery } = await modules();
  const draft = { draftId: 'draft-public', draftRevision: 1, connectionRevision: 1, providerId: 'anthropic', authMode: 'environment',
    environmentReference: '$ANTHROPIC_API_KEY',
    connection: { baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' }, expires: Date.now() + 60_000 };
  const requests = [];
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft,
    env: { ANTHROPIC_API_KEY: 'fixture-public-key' }, io: controlledIo({ data: [{ id: 'one', type: 'model', created_at: '2026-01-01' }] }, requests) });
  const accepted = await service.post('discover', null, { requestId: 'public-pull', draftId: draft.draftId,
    draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true, allowLocalEndpoint: true });
  await new Promise(resolve => setImmediate(resolve));
  const result = await service.get(accepted.operationId);
  assert.equal(result.state, 'success', JSON.stringify(result));
  assert.equal(requests[0].headers['x-api-key'], 'fixture-public-key');
  assert.equal(requests[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(JSON.stringify(result).includes('fixture-public-key'), false);
});

test('preset service ID collisions preserve the finite API-service identity', async () => {
  const { contract } = await modules();
  const state = await import('../public/provider-management/state.js');
  const preset = contract.PROVIDER_CATALOG.find(item => item.id === 'openai');
  const draft = state.draftFromCatalog({}, preset, { existingIds: ['openai-api', 'openai-api-2'] });
  assert.equal(draft.providerId, 'openai-api-3');
  const payload = state.toDraftPayload(state.setEnvReference(draft, '$OPENAI_API_KEY'));
  assert.equal(payload.catalogId, 'openai');
  assert.equal(payload.environmentReference, '$OPENAI_API_KEY');
  assert.equal(state.draftFromCatalog({}, { id: 'custom', name: 'Relay' }, { existingIds: ['custom'] }).providerId, 'relay');
  assert.equal(state.draftFromCatalog({}, { id: 'openai-subscription', providerId: 'openai', name: 'Account', authMode: 'oauth' },
    { existingIds: ['openai'] }).providerId, 'account');
});

test('reviewed presets support explicit environment references with independent API service IDs', async () => {
  const { contract, discovery } = await modules();
  for (const preset of contract.PROVIDER_CATALOG.filter(item => item.suggestedEnvReference)) {
    for (const suffix of ['-api', '-api-2', '-api-999']) {
      const variable = preset.suggestedEnvReference.slice(1);
      const draft = { draftId: 'draft-preset', draftRevision: 1, connectionRevision: 1,
        providerId: preset.id + suffix, catalogId: preset.id, authMode: 'environment',
        environmentReference: `\${${variable}}`, connection: preset.connection, expires: Date.now() + 60_000 };
      const requests = [];
      const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft,
        env: { [variable]: 'env-binding-fixture-value' }, io: controlledIo(preset.connection.api === 'google-generative-ai' ? { models: [] } : { data: [] }, requests) });
      const accepted = await service.post('discover', null, { requestId: 'preset-pull', draftId: draft.draftId,
        draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await service.get(accepted.operationId)).state, 'success', `${draft.providerId} should discover`);
      const header = preset.connection.api === 'anthropic-messages' ? 'x-api-key' : preset.connection.api === 'google-generative-ai' ? 'x-goog-api-key' : 'authorization';
      assert.equal(requests[0].headers[header], header === 'authorization' ? 'Bearer env-binding-fixture-value' : 'env-binding-fixture-value');
    }
  }
});

test('environment authority requires the trusted preset identity, exact target, API and explicit reference together', async () => {
  const { discovery } = await modules();
  const valid = { draftId: 'draft-env-binding', draftRevision: 1, connectionRevision: 1, providerId: 'openai-api', catalogId: 'openai',
    authMode: 'environment', environmentReference: '$OPENAI_API_KEY',
    connection: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' }, expires: Date.now() + 60_000 };
  for (const change of [
    { catalogId: 'anthropic' }, { catalogId: 'custom' }, { catalogId: 'unknown' }, { catalogId: undefined },
    { providerId: 'arbitrary-renamed-service' }, { providerId: 'anthropic-api' },
    { providerId: 'openai-api-1' }, { providerId: 'openai-api-1000' }, { providerId: 'openai-api-extra' },
    { connection: { ...valid.connection, baseUrl: connection.baseUrl } },
    { connection: { ...valid.connection, api: 'openai-completions' } },
    { environmentReference: '$PRIVATE_FIXTURE_KEY' }, { environmentReference: undefined },
  ]) {
    const draft = { ...valid, ...change };
    const requests = [];
    const reads = [];
    const env = new Proxy({ OPENAI_API_KEY: 'unselected-env-fixture-value', PRIVATE_FIXTURE_KEY: 'private-env-fixture-value' }, {
      get(target, key) { reads.push(key); return target[key]; },
    });
    const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft, env, io: controlledIo({ data: [] }, requests) });
    await assert.rejects(service.post('discover', null, { requestId: 'binding-denied', draftId: draft.draftId,
      draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true }), { code: 'environment_target_unsupported' }, JSON.stringify(change));
    assert.deepEqual(reads, [], 'untrusted bindings must not read any process variable');
    assert.equal(requests.length, 0);
  }
});

test('legacy preset IDs without catalog metadata retain explicit approved environment references', async () => {
  const { discovery } = await modules();
  const draft = { draftId: 'draft-env-legacy', draftRevision: 1, connectionRevision: 1, providerId: 'openai', authMode: 'environment',
    environmentReference: '$OPENAI_API_KEY', connection: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' }, expires: Date.now() + 60_000 };
  const requests = [];
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft,
    env: { OPENAI_API_KEY: 'legacy-env-fixture-value' }, io: controlledIo({ data: [] }, requests) });
  const accepted = await service.post('discover', null, { requestId: 'legacy-pull', draftId: draft.draftId,
    draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await service.get(accepted.operationId)).state, 'success');
  assert.equal(requests[0].headers.authorization, 'Bearer legacy-env-fixture-value');
});

test('legacy preset IDs cannot silently substitute the preset environment variable for a missing or different choice', async () => {
  const { discovery } = await modules();
  for (const environmentReference of [undefined, '$PRIVATE_FIXTURE_KEY']) {
    const draft = { draftId: 'draft-env-choice', draftRevision: 1, connectionRevision: 1, providerId: 'openai', authMode: 'environment',
      environmentReference, connection: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' }, expires: Date.now() + 60_000 };
    const requests = [];
    const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft,
      env: { OPENAI_API_KEY: 'unselected-env-fixture-value', PRIVATE_FIXTURE_KEY: 'private-env-fixture-value' }, io: controlledIo({ data: [] }, requests) });
    await assert.rejects(service.post('discover', null, { requestId: 'choice-denied', draftId: draft.draftId,
      draftRevision: 1, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true }), { code: 'environment_target_unsupported' });
    assert.equal(requests.length, 0);
  }
});

test('a real inference response proves no fact about a failing Models URL', async t => {
  const { discovery } = await modules();
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/missing-models') { res.writeHead(404); res.end('{}'); }
    else res.end(JSON.stringify(bodyFor('openai-completions')));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const draft = { draftId: 'draft-separated', draftRevision: 1, connectionRevision: 1, providerId: 'local', authMode: 'none',
    connection: { baseUrl: `${origin}/v1`, modelsUrl: `${origin}/missing-models`, api: 'openai-completions' }, expires: Date.now() + 60_000 };
  const service = discovery.createProviderManagementDiscovery({ draftLookup: () => draft });
  async function run(kind, seq) {
    const accepted = await service.post(kind, null, { requestId: `separate-${seq}`, draftId: draft.draftId,
      draftRevision: 1, dialogGeneration: 1, requestSeq: seq, force: true, confirm: true, ...(kind === 'model-test' ? { modelId: 'one' } : {}) });
    for (let i = 0; i < 100; i++) {
      const result = await service.get(accepted.operationId);
      if (!['pending', 'running'].includes(result.state)) return result;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('operation did not settle');
  }
  const directory = await run('test', 1);
  assert.equal(directory.state, 'failed');
  assert.equal(directory.result.modelListAccess, false);
  const inference = await run('model-test', 2);
  assert.equal(inference.state, 'success');
  assert.equal(inference.result.modelListAccess, null);
  assert.equal(inference.result.inferenceVerified, true);
  assert.deepEqual(requests, ['/missing-models', '/v1/chat/completions']);
});

test('standard OpenRouter catalog metadata is parsed without guessing or exposing unused fields', async () => {
  const { net } = await modules();
  const response = { data: [{ id: 'vendor/model-one', name: 'Model One', created: 1720000000, description: 'Not projected',
    canonical_slug: 'vendor/model-one', hugging_face_id: null, context_length: 32000,
    architecture: { modality: 'text+image->text', tokenizer: 'Other', instruct_type: null, input_modalities: ['text', 'image'], output_modalities: ['text'] },
    pricing: { prompt: '0.001', completion: '0.002' }, per_request_limits: null,
    top_provider: { context_length: 32000, max_completion_tokens: 4096, is_moderated: false },
    supported_parameters: ['tools', 'reasoning'] }] };
  const result = net.pickModelList(response, [], 'openai-completions');
  assert.equal(result.ok, true);
  assert.deepEqual(result.models[0], { id: 'vendor/model-one', name: 'Model One', contextWindow: 32000, maxTokens: 4096,
    input: ['text', 'image'], reasoning: true, toolCalling: true, chatCapable: true });
  assert.equal(JSON.stringify(result).includes('Not projected'), false);
});

function managementRequest(handler, method, route, data) {
  return new Promise(resolve => {
    const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
    Object.assign(req, { method, headers: {} });
    let status;
    handler(req, { writeHead(value) { status = value; }, end(text) { resolve({ status, body: JSON.parse(text) }); } },
      new URL(`http://localhost/api/provider-management${route}`));
  });
}

test('independent preset environment identity survives draft projection, save, reopen and service cache', async t => {
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const state = await import('../public/provider-management/state.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-env-preset-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modelsJson = path.join(directory, 'models.json');
  fs.writeFileSync(modelsJson, JSON.stringify({ providers: {} }));
  const store = createProviderConfigStore({ modelsJson, metadataPath: path.join(directory, 'provider-management.json') });
  const requests = [];
  const management = createProviderManagement({ store, enabled: true, inspectCredential: async () => ({ present: false, builtIn: false }),
    discovery: { env: { OPENAI_API_KEY: 'preset-chain-fixture-value' }, io: controlledIo({ data: [{ id: 'preset-model' }] }, requests) } });
  const snapshot = (await managementRequest(management.handle, 'GET', '')).body;
  const preset = snapshot.catalog.find(item => item.id === 'openai');
  const local = state.setEnvReference(state.draftFromCatalog(snapshot, preset), '$OPENAI_API_KEY');
  const draft = state.toDraftPayload(local);
  const form = (await managementRequest(management.handle, 'POST', '/drafts', { requestId: 'preset-chain-draft', expectedRevision: snapshot.revision, draft })).body;
  assert.equal(management.draftSnapshot(form.draftId).catalogId, 'openai');
  const accepted = await managementRequest(management.handle, 'POST', '/discover', { requestId: 'preset-chain-discover', draftId: form.draftId,
    draftRevision: form.draftRevision, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await managementRequest(management.handle, 'GET', `/operations/${accepted.body.operationId}`)).body.state, 'success');
  const saved = await managementRequest(management.handle, 'POST', '/commit', { requestId: 'preset-chain-save', expectedRevision: snapshot.revision,
    action: 'create', draftId: form.draftId, draftRevision: form.draftRevision,
    credentialAction: { type: 'env', reference: '$OPENAI_API_KEY' } });
  assert.equal(saved.body.saved, true, JSON.stringify(saved.body));
  assert.equal(store.read().metadata.services['openai-api'].catalogId, 'openai');
  const fresh = (await managementRequest(management.handle, 'GET', '')).body;
  const service = fresh.services.find(item => item.providerId === 'openai-api');
  assert.equal(service.envReference, '$OPENAI_API_KEY');
  const cached = (await managementRequest(management.handle, 'GET', '/services/openai-api/cache')).body;
  assert.equal(cached.sourceKind, 'cache');
  assert.equal(cached.cachedModels[0].modelId, 'preset-model');
  const reopened = (await managementRequest(management.handle, 'POST', '/drafts', { requestId: 'preset-chain-reopen', serviceId: 'openai-api',
    expectedRevision: fresh.revision, draft: state.toDraftPayload(state.draftFromService(service, fresh)) })).body;
  assert.equal(reopened.sourceKind, 'cache');
  assert.equal(reopened.cachedModels[0].modelId, 'preset-model');
  const rebound = await managementRequest(management.handle, 'POST', '/drafts', { requestId: 'preset-chain-rebind', serviceId: 'openai-api',
    expectedRevision: fresh.revision, draftId: reopened.draftId, expectedDraftRevision: reopened.draftRevision,
    draft: { ...draft, catalogId: 'anthropic' } });
  assert.equal(rebound.body.connectionRevision, reopened.connectionRevision + 1);
  assert.equal(rebound.body.cachedModels.length, 0);
  assert.equal(requests.length, 1, 'save, reopen, cache and identity changes are offline');
});

test('saving and reopening a custom environment reference cannot elevate it into network authority', async t => {
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-env-chain-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modelsJson = path.join(directory, 'models.json');
  fs.writeFileSync(modelsJson, JSON.stringify({ providers: {} }));
  const store = createProviderConfigStore({ modelsJson, metadataPath: path.join(directory, 'provider-management.json') });
  const requests = [];
  const management = createProviderManagement({ store, enabled: true, inspectCredential: async () => ({ present: false, builtIn: false }),
    discovery: { env: { PRIVATE_FIXTURE_KEY: 'private-fixture-chain' }, io: controlledIo({ data: [] }, requests) } });
  const snapshot = await managementRequest(management.handle, 'GET', '');
  const draft = { providerId: 'custom-env', displayName: 'Custom environment', authMode: 'environment', environmentReference: '$PRIVATE_FIXTURE_KEY',
    connection, enabled: true, selectedModelIds: [], modelOrder: [], modelPatches: [] };
  const savedDraft = await managementRequest(management.handle, 'POST', '/drafts', { requestId: 'chain-draft', expectedRevision: snapshot.body.revision, draft });
  const saved = await managementRequest(management.handle, 'POST', '/commit', { requestId: 'chain-save', expectedRevision: snapshot.body.revision,
    action: 'create', draftId: savedDraft.body.draftId, draftRevision: savedDraft.body.draftRevision,
    credentialAction: { type: 'env', reference: '$PRIVATE_FIXTURE_KEY' } });
  assert.equal(saved.body.saved, true);
  const reopened = await managementRequest(management.handle, 'POST', '/drafts', { requestId: 'chain-edit', expectedRevision: saved.body.revision,
    serviceId: draft.providerId, draft });
  const result = await managementRequest(management.handle, 'POST', '/discover', { requestId: 'chain-exfil', draftId: reopened.body.draftId,
    draftRevision: reopened.body.draftRevision, dialogGeneration: 1, requestSeq: 1, force: true, confirm: true });
  assert.equal(result.body.code, 'environment_target_unsupported');
  assert.equal(requests.length, 0);
  assert.equal(JSON.stringify(result).includes('private-fixture-chain'), false);
});

test('Models URL and no-key local configuration persist without changing Pi inference fields', async t => {
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { applyProviderCommit, LOCAL_NO_AUTH_KEY } = await import('../server/provider-config-records.js');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-models-url-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modelsJson = path.join(directory, 'models.json');
  const metadataPath = path.join(directory, 'provider-management.json');
  const store = createProviderConfigStore({ modelsJson, metadataPath });
  const draft = { providerId: 'local-persist', displayName: 'Local', authMode: 'none', enabled: true,
    connection: { baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai-completions', modelsUrl: 'https://catalog.fixture.invalid/list',
      headers: { 'User-Agent': 'codex_cli_rs/0.1.0', Originator: 'codex_cli_rs' } },
    selectedModelIds: ['one'], modelOrder: ['one'], modelPatches: [{ modelId: 'one', operation: 'upsert' }] };
  (await store.transact({ apply(snapshot) { return applyProviderCommit(snapshot, { action: 'create' }, draft, { present: false, builtIn: false }); } }));
  const reopened = createProviderConfigStore({ modelsJson, metadataPath }).read();
  assert.equal(reopened.metadata.services[draft.providerId].modelsUrl, draft.connection.modelsUrl);
  assert.equal(reopened.metadata.services[draft.providerId].localNoAuth, true);
  assert.equal(reopened.config.providers[draft.providerId].baseUrl, draft.connection.baseUrl);
  assert.equal(reopened.config.providers[draft.providerId].modelsUrl, undefined);
  assert.equal(reopened.config.providers[draft.providerId].apiKey, LOCAL_NO_AUTH_KEY);
  assert.deepEqual(reopened.config.providers[draft.providerId].headers, draft.connection.headers);
});
