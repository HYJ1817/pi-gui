const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');

const key = 'fixture-key-must-not-be-projected';
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-http-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const modelsJson = path.join(root, 'models.json');
  const metadataPath = path.join(root, 'provider-management.json');
  const { createProviders } = await import('../server/providers.js');
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const native = new Map();
  const inspect = id => Promise.resolve(native.get(id) ?? { present: false, builtIn: false });
  const legacy = createProviders({ modelsJson, metadataPath, inspectCredential: inspect });
  const make = (enabled = true, nativeCredentials, fault, discovery, runtimeSync, desktopCapabilities) => createProviderManagement({
    store: fault ? createProviderConfigStore({ modelsJson, metadataPath, fault }) : legacy.store,
    inspectCredential: inspect, enabled, nativeCredentials, discovery, now: discovery?.now, runtimeSync, desktopCapabilities });
  fs.writeFileSync(modelsJson, JSON.stringify({ misc: { a: true }, providers: { example: {
    baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions', apiKey: key,
    headers: { Authorization: key }, unknown: { value: key },
    models: [{ id: 'model-a', name: 'Before', unknown: { value: key }, headers: { Authorization: key } }],
  } } }));
  return { make, legacy, native, modelsJson, metadataPath };
}
function http(handler, method, url, data, headers = {}, transport = {}) {
  return new Promise(resolve => {
    const request = Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]);
    request.method = method;
    request.url = url;
    request.headers = { host: 'localhost:12345', ...headers };
    Object.assign(request, transport.request);
    let status;
    const response = Object.assign(new EventEmitter(), { writeHead(code) { status = code; }, end(body) {
      this.writableEnded = true; resolve({ status, body: JSON.parse(body) });
    } });
    transport.capture?.(request, response);
    handler(request, response, new URL(url, 'http://localhost:12345'));
  });
}
const root = '/api/provider-management';
const draft = (providerId = 'example', baseUrl = 'https://fixture.invalid/v1') => ({ providerId,
  displayName: 'Example', authMode: 'none', connection: { baseUrl, api: 'openai-completions' }, enabled: true,
  selectedModelIds: ['model-a'], modelOrder: ['model-a'], modelPatches: [{ modelId: 'model-a', operation: 'upsert', set: { name: 'After' } }] });

async function inlineHttpFixture(t, nativeCredentials) {
  const f = await setup(t);
  const management = f.make(true, nativeCredentials);
  const snapshot = (await http(management.handle, 'GET', root)).body;
  const form = (await http(management.handle, 'POST', root + '/drafts', { requestId: 'inline-http-form', expectedRevision: snapshot.revision,
    draft: { ...draft('inline-fixture'), authMode: 'pi-credential' } })).body;
  return { ...f, management, request: { requestId: 'inline-http-stage', draftId: form.draftId, draftRevision: form.draftRevision,
    mode: 'set', input: 'INLINE_HTTP_SENTINEL' }, revision: snapshot.revision };
}

test('inline HTTP staging coalesces request ids in memory, rejects cross-operation reuse and never persists Key', async t => {
  const stage = Promise.withResolvers(), entered = Promise.withResolvers();
  const native = { stageInline: t.mock.fn(() => { entered.resolve(); return stage.promise; }) };
  const f = await inlineHttpFixture(t, native);
  const first = http(f.management.handle, 'POST', root + '/credential-stage', f.request);
  await entered.promise;
  const retry = http(f.management.handle, 'POST', root + '/credential-stage', f.request);
  stage.resolve({ ok: true, credentialState: 'staged', input: f.request.input });
  const [a, b] = await Promise.all([first, retry]);
  assert.equal(a.body.ok, true); assert.deepEqual(b, a);
  assert.equal(native.stageInline.mock.callCount(), 1);
  assert.deepEqual(await http(f.management.handle, 'POST', root + '/credential-stage', f.request), a);
  assert.equal(native.stageInline.mock.callCount(), 1);
  assert.equal((await http(f.management.handle, 'POST', root + '/credential-stage', { ...f.request, input: 'DIFFERENT_SENTINEL' })).body.code, 'request_id_conflict');
  assert.equal((await http(f.management.handle, 'POST', root + '/drafts', { requestId: f.request.requestId,
    expectedRevision: f.revision, draft: draft('another') })).body.code, 'request_id_conflict');
  assert.equal(JSON.stringify(a).includes(f.request.input), false);
  assert.equal(fs.readFileSync(f.modelsJson, 'utf8').includes(f.request.input), false);
  assert.equal(fs.existsSync(f.metadataPath), false, 'inline receipt lives only in process memory');
});

test('inline HTTP replies whitelist stage outcomes and sanitize worker error messages', async t => {
  let outcome = { ok: false, code: 'oauth_conflict', message: 'INLINE_HTTP_SENTINEL', credentialState: 'INLINE_HTTP_SENTINEL', oauthConflict: true };
  const f = await inlineHttpFixture(t, { stageInline: async () => outcome });
  const result = await http(f.management.handle, 'POST', root + '/credential-stage', f.request);
  assert.equal(result.body.code, 'oauth_conflict'); assert.equal(result.body.oauthConflict, true);
  assert.equal(result.status, 409);
  assert.equal(JSON.stringify(result).includes(f.request.input), false);
  outcome = { ok: true, credentialState: f.request.input, message: f.request.input };
  const malformed = await http(f.management.handle, 'POST', root + '/credential-stage', { ...f.request, requestId: 'inline-malformed-outcome' });
  assert.equal(malformed.body.ok, false);
  assert.equal(JSON.stringify(malformed).includes(f.request.input), false);
});

test('inline HTTP discard waits for cleanup and passes the complete draft binding', async t => {
  const cleanup = Promise.withResolvers(), entered = Promise.withResolvers();
  const native = { stageInline: async () => ({ ok: true, credentialState: 'staged' }), discardInline: t.mock.fn(request => {
    entered.resolve(request); return cleanup.promise;
  }) };
  const f = await inlineHttpFixture(t, native);
  const { input, ...request } = { ...f.request, mode: 'discard' };
  let finished = false;
  const pending = http(f.management.handle, 'POST', root + '/credential-stage', request).then(result => { finished = true; return result; });
  const binding = await entered.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  assert.deepEqual(binding, { draftId: request.draftId, draftRevision: request.draftRevision });
  cleanup.resolve({ ok: true, credentialState: 'none' });
  assert.equal((await pending).body.credentialState, 'none');
});

test('inline HTTP cancellation reaches private staging when a response closes early', async t => {
  const stage = Promise.withResolvers(), entered = Promise.withResolvers();
  let signal, response;
  const f = await inlineHttpFixture(t, { stageInline: (_request, options) => {
    signal = options?.signal; entered.resolve(); return stage.promise;
  } });
  const pending = http(f.management.handle, 'POST', root + '/credential-stage', f.request, {}, {
    capture: (_request, res) => { response = res; },
  });
  await entered.promise;
  response.emit('close');
  stage.resolve({ ok: false, code: 'credential_conflict' });
  assert.equal((await pending).body.ok, false);
  assert.equal(signal?.aborted, true);
});

test('inline pending request identity survives bounded draft-receipt eviction', async t => {
  const stage = Promise.withResolvers(), entered = Promise.withResolvers();
  const native = { stageInline: t.mock.fn(() => { entered.resolve(); return stage.promise; }) };
  const f = await inlineHttpFixture(t, native);
  const first = http(f.management.handle, 'POST', root + '/credential-stage', f.request);
  await entered.promise;
  let revision = f.request.draftRevision;
  for (let index = 0; index < 130; index++) {
    const updated = await http(f.management.handle, 'POST', root + '/drafts', { requestId: 'receipt-pressure-' + index,
      expectedRevision: f.revision, draftId: f.request.draftId, expectedDraftRevision: revision,
      draft: { ...draft('inline-fixture'), authMode: 'pi-credential', displayName: 'Rename ' + index } });
    assert.equal(updated.body.ok, true);
    revision = updated.body.draftRevision;
  }
  const retry = http(f.management.handle, 'POST', root + '/credential-stage', f.request);
  stage.resolve({ ok: false, code: 'credential_conflict' });
  const [a, b] = await Promise.all([first, retry]);
  assert.deepEqual(b, a, 'the pending operation retains its identity even while other receipts age out');
  assert.equal(native.stageInline.mock.callCount(), 1);
});

test('management sync is revision-bound, idempotent and exposes a read-only operation receipt', async t => {
  const f = await setup(t);
  const pending = { state: 'pending', reason: 'no_live_runtime', runtimes: [] };
  const deferred = Promise.withResolvers();
  const retry = t.mock.fn(() => deferred.promise);
  const { handle } = f.make(true, null, null, null, { retry, snapshot: () => pending });
  const snapshot = (await http(handle, 'GET', root)).body;
  assert.equal(snapshot.capabilities?.syncMode, 'deferred');
  assert.equal(retry.mock.callCount(), 0);
  const request = { requestId: 'sync-fixture', revision: snapshot.revision };
  const stale = await http(handle, 'POST', `${root}/sync`, { ...request, revision: 'stale' });
  assert.equal(stale.status, 409);
  assert.equal(retry.mock.callCount(), 0);
  const results = await Promise.all([http(handle, 'POST', `${root}/sync`, request), http(handle, 'POST', `${root}/sync`, request)]);
  assert.equal(results[0].status, 202);
  assert.deepEqual(results[0], results[1]);
  assert.equal(retry.mock.callCount(), 1);
  const { operationId } = results[0].body;
  assert.equal((await http(handle, 'GET', `${root}/operations/${operationId}`)).body.state, 'running');
  deferred.resolve(pending);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await http(handle, 'GET', `${root}/operations/${operationId}`)).body,
    { ok: true, kind: 'sync', state: 'success', revision: request.revision, result: { sync: pending } });
  const reuse = await http(handle, 'POST', `${root}/drafts`, { requestId: request.requestId, expectedRevision: snapshot.revision, draft: draft() });
  assert.equal(reuse.body.code, 'request_id_conflict');
});

test('management snapshot does not mix configuration revisions across desktop qualification', async t => {
  const f = await setup(t);
  const desktop = Promise.withResolvers(), entered = Promise.withResolvers();
  const { handle } = f.make(true, null, null, null, {
    snapshot: (_metadata, revision) => { assert.equal(revision, f.legacy.store.read().revision); return { state: 'pending' }; },
  }, () => { entered.resolve(); return desktop.promise; });
  const pending = http(handle, 'GET', root);
  await entered.promise;
  const saved = (await f.legacy.store.transact({ apply({ config }) { config.providers.example.models[0].name = 'Changed'; } }));
  desktop.resolve(null);
  const snapshot = await pending;
  assert.equal(snapshot.body.revision, saved.revision);
  assert.equal(snapshot.body.services[0].models[0].effectiveValues.name, 'Changed');
});

test('discovery requires exact authorization and limits the real transport to the consented base path', async t => {
  const f = await setup(t);
  const sockets = [];
  let time = Date.now();
  const lookup = t.mock.fn(async () => [{ address: '93.184.216.34' }]);
  const requester = options => {
    sockets.push(options);
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      Object.assign(response, { statusCode: 200, headers: {}, destroy() {} });
      req.emit('response', response);
      response.emit('data', Buffer.from(JSON.stringify({ data: [{ id: 'fixture-model', name: 'Fixture model' }] })));
      response.emit('end');
    });
    return req;
  };
  const { handle } = f.make(true, null, null, { now: () => time, io: { requester, lookup } });
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const form = (await http(handle, 'POST', root + '/drafts', { requestId: 'discovery-draft', expectedRevision,
    draft: draft('no-key-fixture', 'https://fixture.invalid/tenant-a/v1') })).body;
  const body = { requestId: 'discover-no-grant', draftId: form.draftId, draftRevision: form.draftRevision,
    consentId: 'unknown', dialogGeneration: 1, requestSeq: 1, force: false };
  const denied = await http(handle, 'POST', root + '/discover', body);
  assert.equal(denied.body.code, 'invalid_target');
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(sockets.length, 0);
  const grant = (await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'authorize-fixture',
    draftId: form.draftId, draftRevision: form.draftRevision, confirm: true, rememberTarget: true })).body;
  assert.equal(grant.ok, true);
  assert.equal(sockets.length, 0);
  const start = async (requestId, force = false, requestSeq = 1) => http(handle, 'POST', root + '/discover',
    { ...body, requestId, force, requestSeq, consentId: grant.consentId });
  const result = accepted => http(handle, 'GET', `${root}/operations/${accepted.body.operationId}`);
  const accepted = await start('discover-with-grant');
  assert.equal(accepted.status, 202);
  await new Promise(resolve => setImmediate(resolve));
  const first = await result(accepted);
  assert.equal(first.body.result.sourceKind, 'remote');
  assert.equal(first.body.result.models[0].modelId, 'fixture-model');
  assert.deepEqual(sockets.map(o => o.path), ['/tenant-a/v1/models']);
  assert.equal(sockets[0].headers.authorization, undefined);
  assert.deepEqual(await start('discover-with-grant'), accepted);
  const fromCache = await start('discover-cache', false, 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await result(fromCache)).body.result.sourceKind, 'cache');
  assert.equal(sockets.length, 1);
  assert.equal((await start('old-discover', true, 1)).body.code, 'config_conflict');
  await start('discover-forced', true, 3);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 2);
  time += 60_000;
  await start('discover-cache-expired', false, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 3);
  assert.equal((await http(handle, 'POST', root + '/discovery-authorizations/revoke', { requestId: 'revoke-fixture', consentId: grant.consentId })).body.revoked, true);
  assert.equal((await result(accepted)).body.result, undefined);
  assert.equal((await start('discover-revoked')).body.code, 'invalid_target');
  assert.equal(sockets.length, 3);
});

test('explicit cancel aborts the requester, rejects conflicting cancel IDs and drops late models', async t => {
  const f = await setup(t);
  const started = Promise.withResolvers();
  let complete;
  let transportSignal;
  const requester = t.mock.fn(options => {
    transportSignal = options.signal;
    const req = new EventEmitter();
    req.end = () => {
      complete = () => {
        const response = new EventEmitter();
        Object.assign(response, { statusCode: 200, headers: {}, destroy() {} });
        req.emit('response', response);
        response.emit('data', Buffer.from('{"data":[{"id":"late-model"}]}'));
        response.emit('end');
      };
      started.resolve();
    };
    return req;
  });
  const { handle } = f.make(true, null, null, { io: { requester, lookup: async () => [{ address: '93.184.216.34' }] } });
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const { body: form } = await http(handle, 'POST', root + '/drafts', { requestId: 'cancel-draft', expectedRevision, draft: draft('cancel-provider') });
  const { draftId, draftRevision } = form;
  const { body: grant } = await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'cancel-auth', draftId,
    draftRevision, confirm: true, rememberTarget: false });
  const { body: accepted } = await http(handle, 'POST', root + '/discover', { requestId: 'cancel-discover', draftId, draftRevision,
    consentId: grant.consentId, dialogGeneration: 1, requestSeq: 1, force: false });
  await started.promise;
  const operation = `${root}/operations/${accepted.operationId}`;
  const cancel = { requestId: 'cancel-operation' };
  const stopped = await http(handle, 'POST', `${operation}/cancel`, cancel);
  assert.deepEqual(stopped.body, { ok: true, state: 'cancelled' });
  assert.equal(transportSignal.aborted, true);
  complete();
  assert.deepEqual(await http(handle, 'POST', `${operation}/cancel`, cancel), stopped);
  assert.equal((await http(handle, 'POST', `${root}/operations/another/cancel`, cancel)).body.code, 'request_id_conflict');
  const after = await http(handle, 'GET', operation);
  assert.equal(after.body.state, 'cancelled');
  assert.equal(after.body.result, undefined);
  assert.equal(requester.mock.callCount(), 1);
});

test('closing a draft and changing its endpoint both revoke an in-flight discovery', async t => {
  const f = await setup(t);
  for (const action of ['close', 'rebind']) {
    const entered = Promise.withResolvers();
    const dns = Promise.withResolvers();
    const requester = t.mock.fn(() => { throw new Error('unexpected socket'); });
    const { handle, forgetDraft } = f.make(true, null, null, { io: { requester, lookup: () => { entered.resolve(); return dns.promise; } } });
    const expectedRevision = (await http(handle, 'GET', root)).body.revision;
    const { body: form } = await http(handle, 'POST', root + '/drafts', { requestId: `draft-${action}`, expectedRevision, draft: draft('rotating-provider') });
    const { draftId, draftRevision } = form;
    const { body: grant } = await http(handle, 'POST', root + '/discovery-authorizations', { requestId: `grant-${action}`, draftId,
      draftRevision, confirm: true, rememberTarget: false });
    const { body: accepted } = await http(handle, 'POST', root + '/discover', { requestId: `discover-${action}`, draftId,
      draftRevision, consentId: grant.consentId, dialogGeneration: 1, requestSeq: 1, force: false });
    await entered.promise;
    if (action === 'close') forgetDraft(draftId);
    else {
      const edit = await http(handle, 'POST', root + '/drafts', { requestId: 'new-endpoint', expectedRevision, draftId,
        expectedDraftRevision: draftRevision, draft: draft('rotating-provider', 'https://fixture.invalid/rebound/v1') });
      assert.equal(edit.body.consentState, 'unapproved');
      assert.deepEqual(edit.body.cachedModels, []);
    }
    dns.resolve([{ address: '93.184.216.34' }]);
    await new Promise(resolve => setImmediate(resolve));
    const old = (await http(handle, 'GET', `${root}/operations/${accepted.operationId}`)).body;
    assert.equal(old.error.code, 'invalid_target');
    assert.equal(old.result, undefined);
    assert.equal(requester.mock.callCount(), 0);
  }
});

test('native cancellation times out without a stop acknowledgement and leaves the provider reserved', async t => {
  const f = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const consentStore = createDiscoveryConsentStore({ strict: true });
  t.after(() => consentStore.dispose());
  const start = Promise.withResolvers();
  const acknowledgement = Promise.withResolvers();
  let signal;
  const executeNative = t.mock.fn((_grant, _draft, options) => {
    signal = options.signal;
    start.resolve();
    return acknowledgement.promise;
  });
  const { handle, draftSnapshot } = f.make(true, null, null, { consentStore, executeNative, nativeCurrent: () => true, verifyNative: async () => true });
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const { body: form } = await http(handle, 'POST', root + '/drafts', { requestId: 'native-cancel-draft', expectedRevision,
    draft: { ...draft('native-discovery'), authMode: 'pi-credential' } });
  const { draftId, draftRevision } = form;
  const bound = draftSnapshot(draftId);
  const grant = consentStore.issue({ ...bound, api: bound.connection.api, credentialSource: 'staged', credentialRevision: 'stage-epoch', workerEpoch: 'worker-epoch' });
  const body = { requestId: 'native-cancel-discover', draftId, draftRevision, consentId: grant.consentId,
    dialogGeneration: 1, requestSeq: 1, force: false };
  const { body: accepted } = await http(handle, 'POST', root + '/discover', body);
  await start.promise;
  const operation = `${root}/operations/${accepted.operationId}`;
  const cancel = http(handle, 'POST', `${operation}/cancel`, { requestId: 'native-cancel-op' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(signal.aborted, true);
  t.mock.timers.tick(2000);
  assert.equal((await cancel).body.code, 'timeout');
  assert.equal((await http(handle, 'POST', root + '/discover', { ...body, requestId: 'new-before-ack' })).body.code, 'config_busy');
  acknowledgement.resolve({ ok: true, models: [{ id: 'must-not-publish' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await http(handle, 'GET', operation)).body.result, undefined);
  assert.equal(executeNative.mock.callCount(), 1);
});

test('connection evidence distinguishes HTTP outcomes without proving authentication or inference', async t => {
  const f = await setup(t);
  let statusCode = 200;
  let payload = '{"data":[]}';
  const requester = t.mock.fn(options => {
    assert.equal(options.method, 'GET');
    assert.match(options.path, /\/models$/);
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      Object.assign(response, { statusCode, headers: { 'retry-after': '20' }, destroy() {} });
      req.emit('response', response);
      response.emit('data', Buffer.from(payload));
      response.emit('end');
    });
    return req;
  });
  const env = { OPENAI_API_KEY: 'fixture-env-only', PI_GUI_TOKEN: 'must-not-use-renderer-token' };
  const { handle } = f.make(true, null, null, { env, io: { requester, lookup: async () => [{ address: '93.184.216.34' }] } });
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const custom = (await http(handle, 'POST', root + '/drafts', { requestId: 'test-custom', expectedRevision,
    draft: { ...draft('custom-env'), authMode: 'environment' } })).body;
  assert.equal((await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'test-custom-auth', draftId: custom.draftId,
    draftRevision: custom.draftRevision, confirm: true, rememberTarget: false })).body.code, 'environment_target_unsupported');
  assert.equal(requester.mock.callCount(), 0);
  const { body: form } = await http(handle, 'POST', root + '/drafts', { requestId: 'test-preset', expectedRevision,
    draft: { ...draft('openai', 'https://api.openai.com/v1'), authMode: 'environment', environmentReference: '$OPENAI_API_KEY',
      connection: { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' } } });
  const { draftId, draftRevision } = form;
  const { body: grant } = await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'test-preset-auth',
    draftId, draftRevision, confirm: true, rememberTarget: false });
  let seq = 0;
  for (const [status, code] of [[200, undefined], [401, 'http_401'], [403, 'http_403'], [404, 'http_404'], [429, 'http_429'], [402, 'http_error'], [200, 'not_json']]) {
    statusCode = status;
    payload = code ? 'untrusted raw response fixture-env-only' : '{"data":[]}';
    const { body: accepted } = await http(handle, 'POST', root + '/test', { requestId: `test-${++seq}`, draftId,
      draftRevision, consentId: grant.consentId, dialogGeneration: 1, requestSeq: seq, force: false });
    await new Promise(resolve => setImmediate(resolve));
    const { body: result } = await http(handle, 'GET', `${root}/operations/${accepted.operationId}`);
    assert.equal(result.error?.code, code);
    if (code === 'http_error') assert.equal(result.error?.status, 402, '非标准映射的 HTTP 状态必须透传给前端');
    assert.equal(result.result.reachability, true);
    assert.equal(result.result.modelListAccess, !code);
    assert.equal(result.result.credentialAccepted, [401, 403].includes(status) ? false : null);
    assert.equal(result.result.inferenceVerified, false);
    assert.equal(Number.isFinite(result.result.retryAt), status === 429);
    assert.ok(!JSON.stringify(result).includes('fixture-env-only'));
  }
  assert.equal(requester.mock.calls[0].arguments[0].headers.authorization, 'Bearer fixture-env-only');
  env.OPENAI_API_KEY = 'rotated-fixture';
  const stale = await http(handle, 'POST', root + '/test', { requestId: 'test-rotated', draftId, draftRevision,
    consentId: grant.consentId, dialogGeneration: 1, requestSeq: seq + 1, force: true });
  assert.equal(stale.body.code, 'invalid_target');
});

for (const loopback of ['http://127.0.0.1:3425/v1', 'http://localhost:3425/v1', 'http://[::1]:3425/v1']) {
  test(`a loopback plaintext endpoint accepts native key persistence (${loopback})`, async t => {
    const f = await setup(t);
    let persisted = 0;
    const nativeCredentials = { authorize: binding => binding, persist() {
      persisted++;
      return { ok: true, credentialSaved: true, credentialState: 'saved' };
    } };
    const { handle } = f.make(true, nativeCredentials);
    const expectedRevision = (await http(handle, 'GET', root)).body.revision;
    const d = await http(handle, 'POST', root + '/drafts', { requestId: `loop-draft-${persisted}-${loopback.includes('::1') ? 'v6' : loopback.includes('localhost') ? 'name' : 'v4'}`, expectedRevision,
      draft: { ...draft(`loop-fixture-${loopback.includes('::1') ? 'v6' : loopback.includes('localhost') ? 'name' : 'v4'}`, loopback), authMode: 'pi-credential' } });
    assert.equal(d.status, 200);
    const saved = await http(handle, 'POST', root + '/commit', { requestId: `loop-commit-${loopback.includes('::1') ? 'v6' : loopback.includes('localhost') ? 'name' : 'v4'}`,
      action: 'create', expectedRevision, draftId: d.body.draftId, draftRevision: d.body.draftRevision,
      credentialAction: { type: 'apply-staged' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.saved, true);
    assert.equal(saved.body.credentialSaved, true);
    assert.equal(saved.body.credentialState, 'saved');
    assert.equal(persisted, 1);
    const config = JSON.parse(fs.readFileSync(f.modelsJson, 'utf8'));
    const entry = config.providers[`loop-fixture-${loopback.includes('::1') ? 'v6' : loopback.includes('localhost') ? 'name' : 'v4'}`];
    assert.equal(entry.baseUrl, loopback);
    assert.ok(!Object.hasOwn(entry, 'apiKey'));
  });
}

test('a non-loopback plaintext endpoint still refuses native key persistence with a distinct code', async t => {
  const f = await setup(t);
  let persisted = 0;
  const nativeCredentials = { authorize: binding => binding, persist() {
    persisted++;
    return { ok: true, credentialSaved: true, credentialState: 'saved' };
  } };
  const { handle } = f.make(true, nativeCredentials);
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  for (const target of ['http://192.168.1.10:9999/v1', 'http://relay.example.internal/v1']) {
    const id = `lan-fixture-${target.includes('192') ? 'ip' : 'name'}`;
    const d = await http(handle, 'POST', root + '/drafts', { requestId: `lan-draft-${id}`, expectedRevision,
      draft: { ...draft(id, target), authMode: 'pi-credential' } });
    const refused = await http(handle, 'POST', root + '/commit', { requestId: `lan-commit-${id}`,
      action: 'create', expectedRevision, draftId: d.body.draftId, draftRevision: d.body.draftRevision,
      credentialAction: { type: 'apply-staged' } });
    assert.equal(refused.body.code, 'credential_transport_unsupported');
    assert.ok(!JSON.stringify(refused).includes('credential_target_conflict'));
  }
  assert.equal(persisted, 0);
  assert.equal(fs.existsSync(f.modelsJson) && JSON.parse(fs.readFileSync(f.modelsJson, 'utf8')).providers['lan-fixture-ip'], undefined);
});

test('duplicate native commits share one config-first dispatch and a durable partial failure', async t => {
  const f = await setup(t);
  let calls = 0;
  const nativeCredentials = {
    authorize: binding => binding,
    async persist(approval) {
      calls++;
      assert.equal(approval.providerId, 'native-fixture');
      const config = JSON.parse(fs.readFileSync(f.modelsJson, 'utf8'));
      assert.equal(config.providers['native-fixture'].baseUrl, 'https://fixture.invalid/v1');
      assert.equal(config.misc.a, true);
      return { ok: false, credentialSaved: false, code: 'native_write_failed', message: key };
    },
  };
  const { handle } = f.make(true, nativeCredentials);
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const d = await http(handle, 'POST', root + '/drafts', { requestId: 'native-draft', expectedRevision,
    draft: { ...draft('native-fixture'), authMode: 'pi-credential' } });
  const request = { requestId: 'native-commit', action: 'create', expectedRevision, draftId: d.body.draftId,
    draftRevision: d.body.draftRevision, credentialAction: { type: 'apply-staged' } };
  const [first, second] = await Promise.all([http(handle, 'POST', root + '/commit', request), http(handle, 'POST', root + '/commit', request)]);
  assert.equal(first.status, 200);
  assert.equal(first.body.saved, true);
  assert.equal(first.body.credentialSaved, false);
  assert.equal(first.body.credentialState, 'saved-credential-error');
  assert.ok(!JSON.stringify(first).includes(key));
  assert.deepEqual(second, first);
  assert.deepEqual(await http(f.make(true, nativeCredentials).handle, 'POST', root + '/commit', request), first);
  const conflict = await http(handle, 'POST', root + '/commit', { ...request, credentialAction: { type: 'clear-native' } });
  assert.equal(conflict.body.code, 'request_id_conflict');
  assert.equal(calls, 1);
});

for (const [checkpoint, callsExpected, credentialState] of [
  ['before-credential-dispatch', 0, 'saved-credential-error'],
  ['before-credential-finish', 1, 'credential-unconfirmed'],
]) {
  test(`a restart at ${checkpoint} recovers config and never replays a credential write`, async t => {
    const f = await setup(t);
    let calls = 0;
    const nativeCredentials = { authorize: binding => binding, persist() {
      calls++;
      return { ok: true, credentialSaved: true, credentialState: 'saved' };
    } };
    const { handle } = f.make(true, nativeCredentials, stage => {
      if (stage === checkpoint) throw new Error('simulated crash');
    });
    const expectedRevision = (await http(handle, 'GET', root)).body.revision;
    const d = await http(handle, 'POST', root + '/drafts', { requestId: 'crash-draft', expectedRevision,
      draft: { ...draft('crash-fixture'), authMode: 'pi-credential' } });
    const request = { requestId: 'crash-commit', action: 'create', expectedRevision, draftId: d.body.draftId,
      draftRevision: d.body.draftRevision, credentialAction: { type: 'apply-staged' } };
    const interrupted = await http(handle, 'POST', root + '/commit', request);
    assert.notEqual(interrupted.body.credentialSaved, true);
    assert.equal(calls, callsExpected);
    const config = fs.readFileSync(f.modelsJson);
    assert.ok(JSON.parse(config).providers['crash-fixture']);
    const { handle: reopened } = f.make(true, nativeCredentials);
    const recovered = await http(reopened, 'POST', root + '/commit', request);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.saved, true);
    assert.equal(recovered.body.credentialState, credentialState);
    assert.equal(recovered.body.credentialSaved, callsExpected ? null : false);
    assert.deepEqual(await http(reopened, 'POST', root + '/commit', request), recovered);
    assert.deepEqual(fs.readFileSync(f.modelsJson), config);
    assert.equal(calls, callsExpected);
  });
}

test('a native call that ignores cancellation releases the config lock but remains isolated', async t => {
  const f = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let sent, finish, signal, onQuiesced;
  const started = new Promise(resolve => { sent = resolve; });
  const native = new Promise(resolve => { finish = resolve; });
  const nativeCredentials = { authorize: binding => binding, qualifyAfter: () => true, persist(_approval, options) {
    signal = options?.signal;
    onQuiesced = options?.onQuiesced;
    sent();
    return native;
  } };
  const { handle } = f.make(true, nativeCredentials);
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const d = await http(handle, 'POST', root + '/drafts', { requestId: 'timeout-draft', expectedRevision,
    draft: { ...draft('timeout-fixture'), authMode: 'pi-credential' } });
  const request = { requestId: 'timeout-commit', action: 'create', expectedRevision, draftId: d.body.draftId,
    draftRevision: d.body.draftRevision, credentialAction: { type: 'apply-staged' } };
  const pending = http(handle, 'POST', root + '/commit', request);
  await started;
  t.mock.timers.tick(30_000);
  assert.equal(signal?.aborted, true);
  const result = await pending;
  assert.equal(result.body.credentialState, 'credential-unconfirmed');
  const change = await http(f.legacy.handle, 'POST', '/api/providers', { name: 'timeout-fixture',
    config: { baseUrl: 'https://elsewhere.invalid', api: 'openai-completions', models: [{ id: 'model-a' }] } });
  assert.equal(change.body.code, 'config_busy');
  const other = await http(f.legacy.handle, 'POST', '/api/providers', { name: 'unrelated-fixture',
    config: { baseUrl: 'https://elsewhere.invalid', api: 'openai-completions', models: [{ id: 'model-a' }] } });
  assert.equal(other.status, 200);
  finish({ ok: true, credentialSaved: true, credentialState: 'saved' });
  assert.deepEqual(await http(handle, 'POST', root + '/commit', request), result);
  await onQuiesced();
  const recovered = await http(f.legacy.handle, 'POST', '/api/providers', { name: 'timeout-fixture',
    config: { baseUrl: 'https://elsewhere.invalid', api: 'openai-completions', models: [{ id: 'model-a' }] } });
  assert.equal(recovered.status, 200);
  assert.deepEqual(await http(handle, 'POST', root + '/commit', request), result);
});

test('draft edit commits losslessly with durable receipt and protects the live credential target', async t => {
  const f = await setup(t);
  const { handle } = f.make();
  const snapshot = await http(handle, 'GET', root);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.capabilities.rawKeyInput, false);
  assert.ok(!JSON.stringify(snapshot).includes(key));
  const expectedRevision = snapshot.body.revision;
  const pending = await http(handle, 'POST', root + '/drafts', { requestId: 'd1', serviceId: 'example', expectedRevision, draft: draft() });
  assert.equal(pending.status, 200);
  const request = { requestId: 'c1', action: 'update', serviceId: 'example', expectedRevision, draftId: pending.body.draftId, draftRevision: pending.body.draftRevision };
  const saved = await http(handle, 'POST', root + '/commit', request);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.sync.state, 'pending');
  assert.deepEqual(await http(f.make().handle, 'POST', root + '/commit', request), saved);
  const config = JSON.parse(fs.readFileSync(f.modelsJson));
  assert.equal(config.misc.a, true);
  assert.equal(config.providers.example.unknown.value, key);
  assert.equal(config.providers.example.models[0].headers.Authorization, key);
  assert.equal(config.providers.example.models[0].name, 'After');
  assert.ok(!JSON.stringify(saved).includes(key));
  const changed = await http(f.legacy.handle, 'POST', '/api/providers', { name: 'example', config: { ...draft().connection, baseUrl: 'https://other.invalid', models: [{ id: 'model-a' }] } });
  assert.equal(changed.status, 409);
  assert.equal(JSON.parse(fs.readFileSync(f.modelsJson)).providers.example.baseUrl, 'https://fixture.invalid/v1');
});

test('legacy route still supports update and create while management is disabled', async t => {
  const f = await setup(t);
  const listed = await http(f.legacy.handle, 'GET', '/api/providers');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.providers.example.apiKey, undefined);
  const updated = await http(f.legacy.handle, 'POST', '/api/providers', {
    name: 'example',
    config: {
      baseUrl: 'https://fixture.invalid/v1',
      api: 'openai-completions',
      models: [{ id: 'model-a', name: 'After' }, { id: 'model-b' }],
    },
  });
  assert.equal(updated.status, 200);
  const afterUpdate = JSON.parse(fs.readFileSync(f.modelsJson));
  assert.equal(afterUpdate.providers.example.apiKey, key, 'omitting apiKey must preserve the existing value');
  assert.equal(afterUpdate.providers.example.headers.Authorization, key);
  assert.equal(afterUpdate.providers.example.models[0].name, 'After');
  assert.equal(afterUpdate.providers.example.models[0].unknown.value, key);
  assert.ok(afterUpdate.providers.example.models.some(model => model.id === 'model-b'));

  const created = await http(f.legacy.handle, 'POST', '/api/providers', {
    name: 'legacy-custom',
    config: { baseUrl: 'https://legacy.invalid/v1', api: 'openai-completions', apiKey: '$LEGACY_KEY', models: [{ id: 'legacy-model' }] },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.keyState.kind, 'env');
  const afterCreate = JSON.parse(fs.readFileSync(f.modelsJson));
  assert.equal(afterCreate.providers['legacy-custom'].apiKey, '$LEGACY_KEY');
  assert.equal(afterCreate.misc.a, true);
});

test('clone strips credentials; deleting the copy preserves source and rejects stale revision', async t => {
  const f = await setup(t);
  const { handle } = f.make();
  const revision = (await http(handle, 'GET', root)).body.revision;
  const d = await http(handle, 'POST', root + '/drafts', { requestId: 'd2', serviceId: 'example', expectedRevision: revision, draft: draft('new-copy', 'https://other.invalid') });
  const clone = await http(handle, 'POST', root + '/commit', { requestId: 'c2', action: 'clone', serviceId: 'example', expectedRevision: revision, draftId: d.body.draftId, draftRevision: d.body.draftRevision });
  assert.equal(clone.status, 200);
  const config = JSON.parse(fs.readFileSync(f.modelsJson));
  assert.ok(config.providers['new-copy']);
  assert.ok(!JSON.stringify(config.providers['new-copy']).includes(key));
  assert.equal(config.providers['new-copy'].apiKey, undefined);
  assert.equal(config.providers['new-copy'].headers, undefined);
  const remove = { requestId: 'c3', action: 'delete', serviceId: 'new-copy', expectedRevision: revision };
  assert.equal((await http(handle, 'POST', root + '/commit', remove)).status, 409);
  assert.equal((await http(handle, 'POST', root + '/commit', { ...remove, expectedRevision: clone.body.revision })).status, 200);
  const remaining = JSON.parse(fs.readFileSync(f.modelsJson)).providers;
  assert.equal(remaining['new-copy'], undefined);
  assert.equal(remaining.example.apiKey, key);
});

test('forged desktop approval and reserved network actions are rejected before any write', async t => {
  const f = await setup(t);
  const { handle } = f.make();
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const original = fs.readFileSync(f.modelsJson);
  const d = (await http(handle, 'POST', root + '/drafts', { requestId: 'd3', expectedRevision, draft: draft('new') })).body;
  const apply = { requestId: 'c4', action: 'create', expectedRevision, draftId: d.draftId, draftRevision: d.draftRevision, credentialAction: { type: 'apply-staged' } };
  assert.equal((await http(handle, 'POST', root + '/commit', apply)).body.code, 'unsupported');
  assert.equal((await http(handle, 'POST', root + '/commit', { ...apply, input: key })).status, 400);
  assert.equal((await http(handle, 'POST', root + '/discover', { requestId: 'd4', draftId: d.draftId, draftRevision: d.draftRevision, consentId: 'forged', dialogGeneration: 1, requestSeq: 1, force: false })).body.code, 'unsupported');
  assert.equal(fs.existsSync(f.metadataPath), false);
  assert.deepEqual(fs.readFileSync(f.modelsJson), original);
});

test('router authenticates application-scope writes without a Runtime owner and rejects foreign Host and Origin', async t => {
  const f = await setup(t);
  const { createRouter } = await import('../server/router.js');
  const { createAuth } = await import('../server/auth.js');
  const auth = createAuth({ token: 'fixture-http-token', port: 12345 });
  const route = createRouter({ auth, providers: f.legacy, providerManagement: f.make(), requireLegacyScope: () => true });
  const headers = { 'x-pi-gui-token': 'fixture-http-token' };
  const off = createRouter({ auth, providers: f.legacy, providerManagement: f.make(false), requireLegacyScope: () => true });
  assert.equal((await http(off, 'GET', root, undefined, headers)).body.code, 'unsupported');
  assert.equal((await http(off, 'GET', '/api/providers', undefined, headers)).status, 200);
  assert.equal((await http(route, 'GET', root)).status, 401);
  assert.equal((await http(route, 'GET', root, undefined, { ...headers, host: 'foreign.invalid' })).status, 403);
  assert.equal((await http(route, 'GET', root, undefined, { ...headers, origin: 'https://foreign.invalid' })).status, 403);
  const revision = (await http(route, 'GET', root, undefined, headers)).body.revision;
  assert.equal((await http(route, 'POST', root + '/drafts', { requestId: 'http-auth', expectedRevision: revision, draft: draft('new') }, headers)).status, 200);
});

test('legacy delete removes a model-only native override but cannot rebind an authenticated endpoint', async t => {
  const f = await setup(t);
  f.native.set('example', { present: true, builtIn: true });
  const before = fs.readFileSync(f.modelsJson);
  const blocked = await http(f.legacy.handle, 'DELETE', '/api/providers/example');
  assert.equal(blocked.body.code, 'credential_target_conflict');
  assert.deepEqual(fs.readFileSync(f.modelsJson), before);
  f.native.set('example', { present: null, builtIn: null });
  const { handle } = f.make();
  const revision = (await http(handle, 'GET', root)).body.revision;
  const removal = { requestId: 'native-removal', expectedRevision: revision, action: 'delete', serviceId: 'example' };
  assert.equal((await http(handle, 'POST', root + '/commit', removal)).body.code, 'credential_target_conflict');
  f.native.set('example', { present: false, builtIn: true });
  assert.equal((await http(f.legacy.handle, 'DELETE', '/api/providers/example')).body.code, 'credential_target_conflict');
  assert.equal((await http(handle, 'POST', root + '/commit', removal)).body.saved, true);
  assert.deepEqual(fs.readFileSync(f.modelsJson), before);
  assert.equal((await http(handle, 'GET', root)).body.services[0].enabled, false);
  fs.writeFileSync(f.modelsJson, JSON.stringify({ misc: { a: true }, providers: { example: { modelOverrides: { 'model-a': { name: 'Renamed' } } } } }));
  const response = await http(f.legacy.handle, 'DELETE', '/api/providers/example');
  assert.equal(response.status, 200);
  const after = JSON.parse(fs.readFileSync(f.modelsJson, 'utf8'));
  assert.equal(after.providers.example, undefined);
  assert.deepEqual(after.misc, { a: true });
  assert.equal((await http(f.legacy.handle, 'DELETE', '/api/providers/example')).status, 404);
});

test('preset labels do not override SDK identity and unknown new registrations fail closed', async t => {
  const f = await setup(t);
  const { handle } = f.make();
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  const unknown = (await http(handle, 'POST', root + '/drafts', { requestId: 'd-unknown', expectedRevision, draft: draft('opaque-native-id') })).body;
  const request = { requestId: 'c-unknown', expectedRevision, action: 'create', draftId: unknown.draftId, draftRevision: unknown.draftRevision };
  const before = fs.readFileSync(f.modelsJson);
  for (const evidence of [{ present: false, builtIn: null }, { present: null, builtIn: false }, { present: null, builtIn: null }]) {
    f.native.set('opaque-native-id', evidence);
    const rejected = await http(handle, 'POST', root + '/commit', request);
    assert.equal(rejected.status, 503);
    assert.equal(rejected.body.code, 'credential_unavailable');
    assert.equal(rejected.body.retryable, true);
    assert.deepEqual(fs.readFileSync(f.modelsJson), before);
  }
  const legacy = await http(f.legacy.handle, 'POST', '/api/providers', { name: 'opaque-native-id',
    config: { ...draft().connection, models: [] } });
  assert.equal(legacy.status, 409);
  assert.equal(legacy.body.code, 'credential_conflict');
  assert.deepEqual(fs.readFileSync(f.modelsJson), before);
  assert.equal(fs.existsSync(f.metadataPath), false);
  const custom = (await http(handle, 'POST', root + '/drafts', { requestId: 'd-preset', expectedRevision, draft: { ...draft('siliconflow'), authMode: 'environment' } })).body;
  const response = await http(handle, 'POST', root + '/commit', { ...request, requestId: 'c-preset', draftId: custom.draftId,
    draftRevision: custom.draftRevision, credentialAction: { type: 'env', reference: '$SILICONFLOW_FIXTURE' } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(f.modelsJson)).providers.siliconflow.apiKey, '$SILICONFLOW_FIXTURE');
});

test('builtin API-key provider accepts an environment reference with the legacy guards', async t => {
  const f = await setup(t);
  f.native.set('openai', { present: false, builtIn: true });
  f.native.set('deepseek', { present: false, builtIn: true });
  f.native.set('anthropic', { present: true, builtIn: true, type: 'oauth' });
  const { handle } = f.make(true);
  const snapshot = (await http(handle, 'GET', root)).body;
  const connection = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' };
  const draftFor = providerId => ({ providerId, displayName: providerId, authMode: 'environment', connection,
    enabled: true, modelPatches: [], selectedModelIds: [], modelOrder: [] });
  const create = (requestId, providerId, over = {}) => http(handle, 'POST', root + '/drafts', { requestId, expectedRevision: snapshot.revision,
    draft: { ...draftFor(providerId), ...over } });

  // 预设端点 + 无原生凭据：创建成功并写入 env 引用（与旧入口同一语义）。
  const form = (await create('builtin-env-draft', 'openai')).body;
  assert.equal(form.ok, true);
  const commit = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-env-commit', expectedRevision: snapshot.revision,
    action: 'create', draftId: form.draftId, draftRevision: form.draftRevision, credentialAction: { type: 'env', reference: '$OPENAI_API_KEY' } });
  assert.equal(commit.status, 200, JSON.stringify(commit.body));
  assert.equal(commit.body.saved, true);
  const saved = JSON.parse(fs.readFileSync(f.modelsJson, 'utf8'));
  assert.deepEqual(saved.providers.openai, { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', models: [], apiKey: '$OPENAI_API_KEY' });
  assert.deepEqual(saved.misc, { a: true }, 'unknown top-level fields stay untouched');

  // 非预设端点：拒绝（换端点必须复制为新标识）。
  const proxy = await http(handle, 'POST', root + '/drafts', { requestId: 'builtin-proxy-draft', expectedRevision: commit.body.revision,
    draft: { ...draftFor('deepseek'), connection: { baseUrl: 'https://proxy.invalid/v1', api: 'openai-completions' } } });
  assert.equal(proxy.status, 200);
  const proxyCommit = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-proxy-commit', expectedRevision: commit.body.revision,
    action: 'create', draftId: proxy.body.draftId, draftRevision: proxy.body.draftRevision, credentialAction: { type: 'env', reference: '$DEEPSEEK_API_KEY' } });
  assert.equal(proxyCommit.status, 409);
  assert.equal(proxyCommit.body.code, 'credential_target_conflict');

  // 原生凭据不可证明为空：拒绝（与旧入口一致）。
  const occupied = await http(handle, 'POST', root + '/drafts', { requestId: 'builtin-oauth-draft', expectedRevision: commit.body.revision,
    draft: { ...draftFor('anthropic'), connection: { baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' } } });
  assert.equal(occupied.status, 200);
  const occupiedCommit = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-oauth-commit', expectedRevision: commit.body.revision,
    action: 'create', draftId: occupied.body.draftId, draftRevision: occupied.body.draftRevision, credentialAction: { type: 'env', reference: '$ANTHROPIC_API_KEY' } });
  assert.equal(occupiedCommit.status, 409);
  assert.equal(occupiedCommit.body.code, 'credential_conflict');

  // 原生化对内置仍不开放（没有精确的 Endpoint 证据）。
  const nativeCommit = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-native-commit', expectedRevision: commit.body.revision,
    action: 'create', draftId: form.draftId, draftRevision: form.draftRevision, credentialAction: { type: 'apply-staged' } });
  assert.equal(nativeCommit.status, 422);
  assert.equal(nativeCommit.body.code, 'unsupported');
});

test('disable and enable are symmetric metadata-only actions for services without drafts', async t => {
  const f = await setup(t);
  const { handle } = f.make(true);
  const snapshot = (await http(handle, 'GET', root)).body;
  const disable = await http(handle, 'POST', root + '/commit', { requestId: 'disable-fixture', expectedRevision: snapshot.revision,
    action: 'disable', serviceId: 'example' });
  assert.equal(disable.status, 200, JSON.stringify(disable.body));
  assert.equal(disable.body.saved, true);
  let metadata = JSON.parse(fs.readFileSync(f.metadataPath, 'utf8'));
  assert.equal(metadata.services.example.enabled, false);
  const before = JSON.parse(fs.readFileSync(f.modelsJson, 'utf8'));
  const enable = await http(handle, 'POST', root + '/commit', { requestId: 'enable-fixture', expectedRevision: disable.body.revision,
    action: 'enable', serviceId: 'example' });
  assert.equal(enable.status, 200, JSON.stringify(enable.body));
  metadata = JSON.parse(fs.readFileSync(f.metadataPath, 'utf8'));
  assert.equal(metadata.services.example.enabled, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsJson, 'utf8')), before, 'enable/disable never touch Pi configuration');
  // 不存在的服务：404；带草稿字段的 enable：400（合同拒绝混用）。
  const missing = await http(handle, 'POST', root + '/commit', { requestId: 'enable-missing', expectedRevision: enable.body.revision,
    action: 'enable', serviceId: 'never-existed' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'not_found');
  const malformed = await http(handle, 'POST', root + '/commit', { requestId: 'enable-draft', expectedRevision: enable.body.revision,
    action: 'enable', serviceId: 'example', draftId: 'opaque-draft', draftRevision: 1 });
  assert.equal(malformed.status, 400);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
const terminal = async (handle, operationId, tries = 40) => {
  for (let index = 0; index < tries; index++) {
    const body = (await http(handle, 'GET', `${root}/operations/${operationId}`)).body;
    if (['success', 'failed', 'cancelled'].includes(body.state)) return body;
    await settle();
  }
  throw new Error('operation did not settle');
};

test('service cache endpoint is target/credential bound and never triggers network', async t => {
  const f = await setup(t);
  let time = Date.now();
  let sockets = 0;
  const requester = t.mock.fn(options => {
    sockets += 1;
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      Object.assign(response, { statusCode: 200, headers: {}, destroy() {} });
      req.emit('response', response);
      response.emit('data', Buffer.from(JSON.stringify({ data: [{ id: 'model-a', name: 'A', context_length: 32000 }] })));
      response.emit('end');
    });
    return req;
  });
  const env = { OPENAI_API_KEY: 'fixture-env-key', DEEPSEEK_API_KEY: 'fixture-env-key-2' };
  (await f.legacy.store.transact({ apply: current => {
    current.config.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', apiKey: '$OPENAI_API_KEY', models: [] };
    current.config.providers.deepseek = { baseUrl: 'https://api.deepseek.com', api: 'openai-completions', apiKey: '$DEEPSEEK_API_KEY', models: [] };
    current.metadata.services.openai = { providerId: 'openai', displayName: 'OpenAI', enabled: true, kind: 'builtin' };
    current.metadata.services.deepseek = { providerId: 'deepseek', displayName: 'DeepSeek', enabled: true, kind: 'builtin' };
  } }));
  const { handle } = f.make(true, null, null, { now: () => time, io: { requester, lookup: async () => [{ address: '93.184.216.34' }] }, env });
  const snapshot = (await http(handle, 'GET', root)).body;
  const openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' };
  const draft = (await http(handle, 'POST', root + '/drafts', { requestId: 'cache-draft', expectedRevision: snapshot.revision,
    draft: { providerId: 'openai', displayName: 'OpenAI', authMode: 'environment', environmentReference: '$OPENAI_API_KEY', connection: openai, enabled: true,
      modelPatches: [], selectedModelIds: [], modelOrder: [] } })).body;
  const grant = (await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'cache-auth', draftId: draft.draftId,
    draftRevision: draft.draftRevision, confirm: true, rememberTarget: false })).body;
  const accepted = await http(handle, 'POST', root + '/discover', { requestId: 'cache-discover', draftId: draft.draftId,
    draftRevision: draft.draftRevision, consentId: grant.consentId, dialogGeneration: 1, requestSeq: 1, force: false });
  assert.equal((await terminal(handle, accepted.body.operationId)).result.sourceKind, 'remote');
  assert.equal(sockets, 1);
  const cache = async serviceId => http(handle, 'GET', `${root}/services/${serviceId}/cache`);

  const fresh = await cache('openai');
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.sourceKind, 'cache');
  assert.deepEqual(fresh.body.cachedModels.map(model => model.modelId), ['model-a']);
  assert.equal(fresh.body.cachedModels[0].configSource, 'cache');
  assert.equal(fresh.body.cachedModels[0].effectiveValues.contextWindow, 32000);
  assert.equal(fresh.body.cacheStale, false);
  assert.equal(typeof fresh.body.cachedAt, 'number');
  assert.equal(sockets, 1, 'cache read never requests the provider');

  const otherProvider = await cache('deepseek');
  assert.equal(otherProvider.body.cachedModels.length, 0, 'different provider never shares cache');
  assert.equal(otherProvider.body.sourceKind, 'none');

  time += 61_000;
  const stale = await cache('openai');
  assert.equal(stale.body.sourceKind, 'cache');
  assert.equal(stale.body.cacheStale, true, 'cache beyond 60s is explicitly marked stale');
  assert.equal(stale.body.cachedModels[0].cacheStale, true);

  time += 15 * 60_000;
  assert.equal((await cache('openai')).body.cachedModels.length, 0, 'cache beyond retention is dropped');

  time += 1_000;
  const freshDraft = (await http(handle, 'POST', root + '/drafts', { requestId: 'cache-draft-2', expectedRevision: snapshot.revision,
    draft: { providerId: 'openai', displayName: 'OpenAI', authMode: 'environment', environmentReference: '$OPENAI_API_KEY', connection: openai, enabled: true,
      modelPatches: [], selectedModelIds: [], modelOrder: [] } })).body;
  const grant2 = (await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'cache-auth-2', draftId: freshDraft.draftId,
    draftRevision: freshDraft.draftRevision, confirm: true, rememberTarget: false })).body;
  assert.equal(grant2.ok, true);
  const rediscovered = await http(handle, 'POST', root + '/discover', { requestId: 'cache-rediscover', draftId: freshDraft.draftId,
    draftRevision: freshDraft.draftRevision, consentId: grant2.consentId, dialogGeneration: 1, requestSeq: 1, force: true });
  await terminal(handle, rediscovered.body.operationId);
  assert.equal(sockets, 2);
  assert.equal((await cache('openai')).body.sourceKind, 'cache');
  env.OPENAI_API_KEY = 'rotated-env-key';
  const rotated = await cache('openai');
  assert.equal(rotated.body.cachedModels.length, 0, 'credential generation change invalidates the display cache');
  assert.equal(sockets, 2);

  const unknown = await cache('never-existed');
  assert.equal(unknown.status, 404);
  assert.equal((await http(handle, 'POST', `${root}/services/openai/cache`, { requestId: 'cache-post' })).status, 405);
});

test('service cache partitions on provider target api host port and protocol; explicit revoke keeps cache display-only', async t => {
  const f = await setup(t);
  let time = Date.now();
  let sockets = 0;
  const requester = () => {
    sockets += 1;
    const req = new EventEmitter();
    req.end = () => queueMicrotask(() => {
      const response = new EventEmitter();
      Object.assign(response, { statusCode: 200, headers: {}, destroy() {} });
      req.emit('response', response);
      response.emit('data', Buffer.from(JSON.stringify({ data: [{ id: 'partition-model', name: 'Partition', context_length: 32000 }] })));
      response.emit('end');
    });
    return req;
  };
  const base = { baseUrl: 'https://fixture.invalid/tenant-a/v1', api: 'openai-completions' };
  (await f.legacy.store.transact({ apply: current => {
    current.config.providers['no-key-fixture'] = { ...base, models: [] };
    current.metadata.services['no-key-fixture'] = { providerId: 'no-key-fixture', displayName: 'No key', enabled: true, kind: 'custom' };
  } }));
  const { handle } = f.make(true, null, null, { now: () => time, io: { requester, lookup: async () => [{ address: '93.184.216.34' }] } });
  const snapshot = (await http(handle, 'GET', root)).body;
  const cache = serviceId => http(handle, 'GET', `${root}/services/${serviceId}/cache`);
  // 无凭据自定义供应商：认证来源恒为 none，可单独观测目标分区维度。
  const form = (await http(handle, 'POST', root + '/drafts', { requestId: 'partition-draft', expectedRevision: snapshot.revision,
    draft: { providerId: 'no-key-fixture', displayName: 'No key', authMode: 'none', connection: base, enabled: true,
      modelPatches: [], selectedModelIds: [], modelOrder: [] } })).body;
  const grant = (await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'partition-auth', draftId: form.draftId,
    draftRevision: form.draftRevision, confirm: true, rememberTarget: false })).body;
  const accepted = await http(handle, 'POST', root + '/discover', { requestId: 'partition-discover', draftId: form.draftId,
    draftRevision: form.draftRevision, consentId: grant.consentId, dialogGeneration: 1, requestSeq: 1, force: false });
  assert.equal((await terminal(handle, accepted.body.operationId)).result.sourceKind, 'remote');
  assert.equal(sockets, 1);
  assert.deepEqual((await cache('no-key-fixture')).body.cachedModels.map(model => model.modelId), ['partition-model']);

  const patch = async connection => (await f.legacy.store.transact({ apply: current => {
    current.config.providers['no-key-fixture'] = { ...current.config.providers['no-key-fixture'], ...connection };
  } }));
  // 同 provider 下每个维度都必须单独分区；恢复原值后必须重新命中。
  (await patch({ api: 'openai-responses' }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'none', 'different API never shares cache');
  (await patch({ api: base.api }));
  (await patch({ baseUrl: 'https://fixture.invalid/tenant-b/v1' }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'none', 'different base path never shares cache');
  (await patch({ baseUrl: base.baseUrl }));
  (await patch({ baseUrl: 'https://other.invalid/tenant-a/v1' }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'none', 'different host never shares cache');
  (await patch({ baseUrl: base.baseUrl }));
  (await patch({ baseUrl: 'https://fixture.invalid:8443/tenant-a/v1' }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'none', 'different port never shares cache');
  (await patch({ baseUrl: base.baseUrl }));
  (await patch({ baseUrl: 'http://fixture.invalid/tenant-a/v1' }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'none', 'different protocol never shares cache');
  (await patch({ baseUrl: base.baseUrl }));
  assert.equal((await cache('no-key-fixture')).body.sourceKind, 'cache', 'restoring the exact target hits the original entry');
  assert.equal(sockets, 1, 'partition checks never request the provider');

  // 显式撤销只停止联网授权；已写入的目标级元数据仍只能按 cache 展示，且不触发请求。
  const revoked = await http(handle, 'POST', root + '/discovery-authorizations/revoke', { requestId: 'partition-revoke', consentId: grant.consentId });
  assert.equal(revoked.status, 200);
  const afterRevoke = await cache('no-key-fixture');
  assert.equal(afterRevoke.body.sourceKind, 'cache');
  assert.equal(afterRevoke.body.cachedModels[0].configSource, 'cache');
  assert.equal(sockets, 1);
  const denied = await http(handle, 'POST', root + '/discover', { requestId: 'partition-after-revoke', draftId: form.draftId,
    draftRevision: form.draftRevision, consentId: grant.consentId, dialogGeneration: 1, requestSeq: 2, force: true });
  assert.equal(denied.body.code, 'invalid_target', 'revoked authorization cannot authorize a new request');
  assert.equal(sockets, 1);
});

test('environment authorization distinguishes missing variables and unsupported targets and recovers after retry', async t => {
  const f = await setup(t);
  // 变量存在但取值不能作为字面量（含换行）：用于证明错误体不会回显真实取值。
  const env = { OPENAI_API_KEY: 'secret-value\nwith-newline-7f3a' };
  const { handle } = f.make(true, null, null, { env, io: { requester: () => { throw new Error('unexpected socket'); }, lookup: async () => [{ address: '93.184.216.34' }] } });
  const snapshot = (await http(handle, 'GET', root)).body;
  const openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' };
  const draftForm = async (providerId, connection, requestId) => (await http(handle, 'POST', root + '/drafts', {
    requestId, expectedRevision: snapshot.revision,
    draft: { providerId, displayName: providerId, authMode: 'environment', environmentReference: '$OPENAI_API_KEY', connection, enabled: true,
      modelPatches: [], selectedModelIds: [], modelOrder: [] },
  })).body;
  const form = await draftForm('openai', openai, 'env-missing-draft');
  const authorize = requestId => http(handle, 'POST', root + '/discovery-authorizations', { requestId, draftId: form.draftId,
    draftRevision: form.draftRevision, confirm: true, rememberTarget: false });
  const missing = await authorize('env-missing-auth');
  assert.equal(missing.status, 422);
  assert.equal(missing.body.code, 'environment_missing');
  assert.deepEqual(missing.body.fieldErrors, { environmentReference: 'invalid' });
  assert.ok(!JSON.stringify(missing.body).includes('with-newline-7f3a'), 'the present-but-unusable env value is never echoed');

  env.OPENAI_API_KEY = 'fixture-env-key';
  const recovered = await authorize('env-recovered-auth');
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.ok, true);
  assert.equal(typeof recovered.body.consentId, 'string');

  const custom = await draftForm('example', { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' }, 'env-target-draft');
  const unsupported = await http(handle, 'POST', root + '/discovery-authorizations', { requestId: 'env-target-auth', draftId: custom.draftId,
    draftRevision: custom.draftRevision, confirm: true, rememberTarget: false });
  assert.equal(unsupported.status, 422);
  assert.equal(unsupported.body.code, 'environment_target_unsupported');
});

test('builtin updates reject endpoint changes explicitly and keep same-target edits working', async t => {
  const f = await setup(t);
  // builtIn:false + present:false：guardExistingTarget 会放行端点变化，必须由
  // FIX-05 的显式目标检查拦住；若这里用 builtIn:true，旧的 credential_target_conflict
  // 守卫会先拒绝，测试就失去鉴别力。
  f.native.set('openai', { present: false, builtIn: false });
  const { handle } = f.make(true);
  const legacy = f.legacy;
  const snapshot = (await http(handle, 'GET', root)).body;
  (await legacy.store.transact({ apply: current => {
    current.config.providers.openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', models: [] };
    current.metadata.services.openai = { providerId: 'openai', displayName: 'OpenAI', enabled: true, kind: 'builtin' };
  } }));
  const openai = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' };
  const draftFor = async (connection, requestId, providerId = 'openai', displayName = 'OpenAI') => (await http(handle, 'POST', root + '/drafts', {
    requestId, serviceId: providerId, expectedRevision: legacy.store.read().revision,
    draft: { providerId, displayName, catalogId: providerId, authMode: 'environment', connection,
      enabled: true, modelPatches: [], selectedModelIds: [], modelOrder: [] },
  })).body;
  const changed = await draftFor({ baseUrl: 'https://proxy.invalid/v1', api: 'openai-responses' }, 'builtin-target-draft');
  const rejected = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-target-commit', expectedRevision: legacy.store.read().revision,
    action: 'update', serviceId: 'openai', draftId: changed.draftId, draftRevision: changed.draftRevision,
    credentialAction: { type: 'env', reference: '$OPENAI_API_KEY' } });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, 'credential_target_conflict');
  assert.equal(legacy.store.read().config.providers.openai.baseUrl, 'https://api.openai.com/v1');

  const same = await draftFor(openai, 'builtin-same-draft');
  const accepted = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-same-commit', expectedRevision: legacy.store.read().revision,
    action: 'update', serviceId: 'openai', draftId: same.draftId, draftRevision: same.draftRevision,
    credentialAction: { type: 'env', reference: '$OPENAI_API_KEY' } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(legacy.store.read().config.providers.openai.apiKey, '$OPENAI_API_KEY');

  // 只有模型覆盖、没有端点字段的内置记录：有效目标等于目录预设，
  // 同目标改名/换环境变量引用必须放行，换端点必须显式拒绝。
  f.native.set('anthropic', { present: false, builtIn: true });
  (await legacy.store.transact({ apply: current => {
    current.metadata.services.anthropic = { providerId: 'anthropic', displayName: 'Anthropic', enabled: true, kind: 'builtin' };
  } }));
  const overrideDraft = (await http(handle, 'POST', root + '/drafts', { requestId: 'builtin-override-draft',
    serviceId: 'anthropic', expectedRevision: legacy.store.read().revision,
    draft: { providerId: 'anthropic', displayName: 'Anthropic', catalogId: 'anthropic', authMode: 'environment',
      connection: { baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' }, enabled: true,
      modelPatches: [{ modelId: 'claude-x', operation: 'upsert', set: { name: 'Claude X' } }],
      selectedModelIds: [], modelOrder: [], confirmBuiltinOverride: true } })).body;
  const overrideCommit = await http(handle, 'POST', root + '/commit', { requestId: 'builtin-override-commit',
    expectedRevision: legacy.store.read().revision, action: 'update', serviceId: 'anthropic', draftId: overrideDraft.draftId,
    draftRevision: overrideDraft.draftRevision, credentialAction: { type: 'keep' } });
  assert.equal(overrideCommit.status, 200, JSON.stringify(overrideCommit.body));
  assert.equal(legacy.store.read().config.providers.anthropic.baseUrl, undefined, '覆盖记录不写端点字段');
  f.native.set('anthropic', { present: false, builtIn: false });
  const renamed = await draftFor({ baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' }, 'override-same-draft', 'anthropic', 'Anthropic Renamed');
  const renamedCommit = await http(handle, 'POST', root + '/commit', { requestId: 'override-same-commit',
    expectedRevision: legacy.store.read().revision, action: 'update', serviceId: 'anthropic', draftId: renamed.draftId,
    draftRevision: renamed.draftRevision, credentialAction: { type: 'env', reference: '$ANTHROPIC_API_KEY' } });
  assert.equal(renamedCommit.status, 200, JSON.stringify(renamedCommit.body));
  assert.equal(legacy.store.read().config.providers.anthropic.modelOverrides['claude-x'].name, 'Claude X', '同目标更新保留覆盖');
  assert.equal(legacy.store.read().config.providers.anthropic.apiKey, '$ANTHROPIC_API_KEY');
  const overrideChanged = await draftFor({ baseUrl: 'https://proxy.invalid/anth', api: 'anthropic-messages' }, 'override-target-draft', 'anthropic');
  const overrideRejected = await http(handle, 'POST', root + '/commit', { requestId: 'override-target-commit',
    expectedRevision: legacy.store.read().revision, action: 'update', serviceId: 'anthropic', draftId: overrideChanged.draftId,
    draftRevision: overrideChanged.draftRevision, credentialAction: { type: 'env', reference: '$ANTHROPIC_API_KEY' } });
  assert.equal(overrideRejected.status, 409);
  assert.equal(overrideRejected.body.code, 'credential_target_conflict');
});

test('management resolves a stored native API key before the auth page has ever been read', async t => {
  const f = await setup(t);
  const { createProviderManagement } = await import('../server/provider-management.js');
  (await f.legacy.store.transact({ apply: current => { delete current.config.providers.example.apiKey; } }));
  let refreshes = 0;
  let current = { capability: { sdkAvailable: true, piVersion: '1.5.0' }, providers: [] };
  const management = createProviderManagement({
    store: f.legacy.store, inspectCredential: () => Promise.resolve({ present: false }), enabled: true,
    readAuth: () => current,
    refreshAuth: async () => {
      refreshes += 1;
      current = { capability: { sdkAvailable: true, piVersion: '1.5.0' }, providers: [{
        providerId: 'example', displayName: 'Example', status: 'unknown', authType: 'api-key',
        credentialStored: true, authConfigured: true, methods: [],
      }] };
      return current;
    },
  });
  const first = (await http(management.handle, 'GET', root)).body;
  const service = first.services.find(item => item.serviceId === 'example');
  assert.deepEqual(service.credentialState, { state: 'saved', source: 'pi-credential' });
  assert.equal(service.authMode, 'pi-credential');
  assert.equal(refreshes, 1);
  await http(management.handle, 'GET', root);
  assert.equal(refreshes, 2, '管理 GET 每次都重新读取认证，反映 CLI 登录/退出变化');
});

test('management projects environment references but never literal API keys', async t => {
  const f = await setup(t);
  (await f.legacy.store.transact({ apply: current => {
    current.config.providers['env-service'] = {
      baseUrl: 'https://env.invalid/v1', api: 'openai-completions', apiKey: '$FIXTURE_ENV_KEY', models: [],
    };
  } }));
  const { handle } = f.make(true);
  const body = (await http(handle, 'GET', root)).body;
  const env = body.services.find(item => item.serviceId === 'env-service');
  const literal = body.services.find(item => item.serviceId === 'example');
  assert.equal(env.envReference, '$FIXTURE_ENV_KEY');
  assert.equal(env.credentialState.source, 'env');
  assert.equal(literal.envReference, null, '字面量 Key 不进入投影');
  assert.ok(!JSON.stringify(body).includes(key));
});

const nativeDraft = (id = 'native-fixture') => ({ providerId: id, displayName: 'Native fixture', authMode: 'oauth',
  connection: null, enabled: true, selectedModelIds: [], modelOrder: [], modelPatches: [] });
async function nativeManagement(t, extra = {}, methods = [{ type: 'oauth', canLogin: true, isSubscription: true }]) {
  const f = await setup(t);
  (await f.legacy.store.transact({ apply: ({ config }) => { config.providers = {}; } }));
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { createProviderAuth } = await import('../server/provider-auth.js');
  const { authDescriptor } = await import('../server/provider-auth-sdk.js');
  let mode = 'stored';
  const descriptor = () => authDescriptor({ providerId: 'native-fixture', displayName: 'Native fixture',
    methods, storedType: mode === 'absent' ? null : 'oauth',
    checkType: mode === 'absent' ? null : 'oauth', unknown: mode === 'unknown' });
  const auth = createProviderAuth({ adapter: { identityKey: () => 'native-install', list: async () => {
    if (mode === 'failed') throw Error(key);
    return { capability: { sdkAvailable: true, piVersion: '1.6.0' }, providers: [descriptor()] };
  } } });
  t.after(() => auth.dispose());
  f.native.set('native-fixture', { present: true, type: 'oauth', builtIn: true });
  const options = { store: f.legacy.store, enabled: true, inspectCredential: async id => f.native.get(id) ?? { present: false },
    readAuth: auth.snapshot, refreshAuth: auth.read, ...extra };
  const management = createProviderManagement(options);
  return { ...f, auth, descriptor, options, management, setMode: value => { mode = value; },
    get: async () => (await http(management.handle, 'GET', root)).body };
}

test('review regression: an unrelated runtime-only unknown does not block a known OAuth login', async t => {
  const f = await setup(t);
  const { createProviderAuth } = await import('../server/provider-auth.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { authDescriptor } = await import('../server/provider-auth-sdk.js');
  const { normalizeCatalog, oauthAvailability, oauthCredentialStored } = await import('../public/provider-management/catalog.js');
  const auth = createProviderAuth({ adapter: { identityKey: () => 'eligibility-fixture', list: async () => ({
    capability: { sdkAvailable: true, piVersion: '1.6.0' }, providers: [authDescriptor({ providerId: 'known-oauth',
      methods: [{ type: 'oauth', canLogin: true, isSubscription: null }] })],
  }) }, readModels: async () => [{ provider: 'runtime-extension', id: 'extension-model' }],
  runtimeSync: () => ({ state: 'idle', reason: null }) });
  t.after(() => auth.dispose());
  const management = createProviderManagement({ store: f.legacy.store, enabled: true,
    inspectCredential: async id => f.native.get(id) ?? { present: false }, readAuth: auth.snapshot, refreshAuth: auth.read });
  const response = await http(management.handle, 'GET', root), snapshot = response.body;
  assert.equal(response.status, 200);
  assert.equal(snapshot.auth.sdkAvailable, true);
  assert.equal(snapshot.readbackFresh, false);
  assert.equal(snapshot.auth.readbackFresh, false);
  assert.equal(snapshot.auth.providers.find(p => p.providerId === 'runtime-extension').credentialStored, null);
  assert.equal(snapshot.auth.providers.find(p => p.providerId === 'known-oauth').canLogin, true);
  assert.equal(oauthCredentialStored(snapshot, 'known-oauth'), null, 'do not weaken credential confirmation to enable a method');
  const item = normalizeCatalog(snapshot).find(candidate => candidate.providerId === 'known-oauth');
  assert.equal(oauthAvailability(snapshot, item).available, true);
});

for (const action of ['enable', 'disable']) test(`review regression: first native ${action} keeps mixed-method account identity after logout`, async t => {
  const observed = t.mock.fn();
  const f = await nativeManagement(t, { runtimeSync: { observe: observed, snapshot: () => ({ state: 'idle', reason: null }) } },
    [{ type: 'oauth', canLogin: true, isSubscription: false }, { type: 'api-key' }]);
  const bytes = fs.readFileSync(f.modelsJson), first = await f.get();
  assert.equal(first.services[0].source, 'native-oauth');
  assert.equal(Object.hasOwn(f.legacy.store.read().metadata.services, 'native-fixture'), false);
  const result = await http(f.management.handle, 'POST', root + '/commit', { requestId: `first-native-${action}`,
    expectedRevision: first.revision, action, serviceId: 'native-fixture' });
  assert.equal(result.status, 200);
  assert.equal(result.body.saved, true);
  assert.deepEqual(result.body.sync, { state: 'idle', reason: null });
  assert.equal(f.legacy.store.read().metadata.services['native-fixture'].source, 'native-oauth');
  assert.equal(observed.mock.callCount(), 0);
  assert.deepEqual(f.native.get('native-fixture'), { present: true, type: 'oauth', builtIn: true });
  assert.deepEqual(fs.readFileSync(f.modelsJson), bytes);
  // Pi owns logout; simulate its next independent descriptor and slot read, not
  // a GUI metadata write or a second credential store.
  f.setMode('absent'); f.native.set('native-fixture', { present: false, type: null });
  const signedOut = await f.get(), service = signedOut.services.find(item => item.providerId === 'native-fixture');
  assert.equal(signedOut.readbackFresh, true);
  assert.equal(service.source, 'native-oauth');
  assert.equal(service.authMode, 'oauth', 'row-level editing must remain the OAuth account route');
  assert.equal(service.enabled, action === 'enable');
  assert.equal(service.connection, null);
  assert.deepEqual(service.models, []);
  assert.deepEqual(service.authentication, { credentialStored: false, configured: false, remoteVerified: null });
  const { oauthAvailability } = await import('../public/provider-management/catalog.js');
  assert.equal(oauthAvailability(signedOut, signedOut.catalog.find(item => item.providerId === 'native-fixture')).available, true);
  assert.deepEqual(fs.readFileSync(f.modelsJson), bytes);
});

test('cold native identity survives repeated auth failures without stale facts and fresh absence removes it', async t => {
  const f = await nativeManagement(t);
  const bytes = fs.readFileSync(f.modelsJson);
  const first = await f.get();
  assert.equal(first.readbackFresh, true);
  assert.equal(first.services.length, 1);
  assert.equal(first.services[0].source, 'native-oauth');
  assert.deepEqual(first.services[0].authentication, { credentialStored: true, configured: true, remoteVerified: null });
  assert.equal(first.services[0].connection, null);
  assert.deepEqual(first.services[0].models, []);
  for (const mode of ['unknown', 'failed', 'failed', 'failed']) {
    f.setMode(mode);
    const result = await f.get();
    assert.equal(result.readbackFresh, false);
    assert.equal(result.services[0].providerId, 'native-fixture');
    assert.deepEqual(result.services[0].authentication, { credentialStored: null, configured: null, remoteVerified: null });
    assert.equal(result.auth.providers[0].canLogout, false);
    assert.notEqual(result.auth.providers[0].status, 'connected');
  }
  f.setMode('absent'); f.native.set('native-fixture', { present: false, type: null });
  const absent = await f.get();
  assert.equal(absent.readbackFresh, true);
  assert.deepEqual(absent.services, []);
  assert.deepEqual(fs.readFileSync(f.modelsJson), bytes);
});

test('native inspector independently confirms presence and rejects failures or contradictory descriptors', async t => {
  let inspected = { present: true, type: 'oauth' };
  const f = await nativeManagement(t, { inspectCredential: async () => {
    if (inspected === 'throw') throw Error(key);
    return inspected;
  } });
  assert.equal((await f.get()).services[0].authentication.credentialStored, true);
  for (const evidence of [{ present: null, type: null }, { present: false, type: null }, { present: true, type: 'api_key' }, 'throw']) {
    inspected = evidence;
    const result = await f.get();
    assert.equal(result.readbackFresh, false);
    assert.equal(result.auth.readbackFresh, false);
    assert.deepEqual(result.services[0].authentication, { credentialStored: null, configured: null, remoteVerified: null });
    assert.equal(result.auth.providers[0].status, 'unknown');
    assert.equal(result.auth.providers[0].canLogout, false);
    assert.ok(!JSON.stringify(result).includes(key));
  }
  f.setMode('absent');
  inspected = { present: true, type: 'oauth' };
  // Persisted identity is needed to keep the row once the auth read says absent.
  (await f.legacy.store.transact({ apply: ({ metadata }) => { metadata.services['native-fixture'] = { source: 'native-oauth' }; } }));
  assert.equal((await f.get()).services[0].authentication.credentialStored, null);
  inspected = { present: false, type: null };
  const absent = await f.get();
  assert.equal(absent.readbackFresh, true);
  assert.equal(absent.services[0].authentication.credentialStored, false);
});

test('native metadata commit is idle, byte-preserving and source hint stays non-authoritative across reopening', async t => {
  const observed = t.mock.fn();
  const f = await nativeManagement(t, { runtimeSync: { observe: observed, snapshot: () => ({ state: 'idle', reason: null }) } });
  const bytes = fs.readFileSync(f.modelsJson), first = await f.get();
  const form = (await http(f.management.handle, 'POST', root + '/drafts', { requestId: 'native-metadata-form', expectedRevision: first.revision,
    serviceId: 'native-fixture', draft: nativeDraft() })).body;
  const saved = (await http(f.management.handle, 'POST', root + '/commit', { requestId: 'native-metadata-save', expectedRevision: first.revision,
    action: 'update', serviceId: 'native-fixture', draftId: form.draftId, draftRevision: form.draftRevision })).body;
  assert.equal(saved.saved, true);
  assert.deepEqual(saved.sync, { state: 'idle', reason: null });
  assert.equal(observed.mock.callCount(), 0);
  assert.equal(f.legacy.store.read().metadata.services['native-fixture'].source, 'native-oauth');
  assert.deepEqual(fs.readFileSync(f.modelsJson), bytes);
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const reopened = createProviderConfigStore({ modelsJson: f.modelsJson, metadataPath: f.metadataPath });
  assert.deepEqual(reopened.read().metadata.receipts['native-metadata-save'].result, saved);
  for (const mode of ['stored', 'absent', 'unknown', 'failed', 'failed']) {
    f.setMode(mode);
    f.native.set('native-fixture', mode === 'stored' ? { present: true, type: 'oauth' } : mode === 'absent' ? { present: false, type: null } : { present: null, type: null });
    const management = createProviderManagement({ ...f.options, store: reopened });
    const result = (await http(management.handle, 'GET', root)).body;
    assert.equal(result.services[0].source, 'native-oauth');
    assert.deepEqual(result.services[0].authentication, { credentialStored: mode === 'stored' ? true : mode === 'absent' ? false : null,
      configured: mode === 'stored' ? true : mode === 'absent' ? false : null, remoteVerified: null });
    assert.equal(result.readbackFresh, mode === 'stored' || mode === 'absent');
    if (mode !== 'stored') assert.notEqual(result.auth.providers[0]?.status, 'connected');
  }
  const storedMetadata = fs.readFileSync(f.metadataPath);
  assert.deepEqual(fs.readFileSync(f.modelsJson), bytes);
  await f.get();
  assert.deepEqual(fs.readFileSync(f.metadataPath), storedMetadata, 'GET never upgrades the hint');
  (await f.legacy.store.transact({ apply: ({ config }) => { config.providers['native-fixture'] = { baseUrl: 'https://fixture.invalid/v1', models: [] }; } }));
  assert.equal((await f.get()).services[0].source, 'configuration');
});

test('a valid or forged source hint cannot grant OAuth mutation authority or methods', async t => {
  const f = await nativeManagement(t);
  (await f.legacy.store.transact({ apply: ({ metadata }) => { metadata.services['native-fixture'] = { source: 'native-oauth' }; } }));
  const bytes = fs.readFileSync(f.modelsJson);
  for (const present of [false, null]) {
    f.setMode(present === false ? 'absent' : 'unknown'); f.native.set('native-fixture', { present, type: null });
    const snapshot = await f.get(), metadata = fs.readFileSync(f.metadataPath);
    const form = (await http(f.management.handle, 'POST', root + '/drafts', { requestId: 'denied-form-' + present,
      expectedRevision: snapshot.revision, serviceId: 'native-fixture', draft: nativeDraft() })).body;
    const result = await http(f.management.handle, 'POST', root + '/commit', { requestId: 'denied-save-' + present,
      expectedRevision: snapshot.revision, action: 'update', serviceId: 'native-fixture', draftId: form.draftId, draftRevision: form.draftRevision });
    assert.equal(result.body.code, 'credential_conflict');
    assert.deepEqual(fs.readFileSync(f.modelsJson), bytes); assert.deepEqual(fs.readFileSync(f.metadataPath), metadata);
  }
  const { validateMetadata } = await import('../lib/provider-management-metadata.mjs');
  for (const source of ['configuration', 'oauth', true, { credentialStored: true }]) assert.throws(() => validateMetadata({ schemaVersion: 1,
    services: { fixture: { source } }, receipts: {} }), { code: 'config_invalid' });
  const request = await http(f.management.handle, 'POST', root + '/drafts', { requestId: 'forged-marker', expectedRevision: f.legacy.store.read().revision,
    serviceId: 'native-fixture', draft: { ...nativeDraft(), source: 'native-oauth' } });
  assert.equal(request.body.code, 'invalid_request', 'source is never accepted from an HTTP draft');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const forged = createProviderManagement({ ...f.options, refreshAuth: async () => ({ readbackFresh: true, capability: { sdkAvailable: true }, providers: [] }) });
  const result = (await http(forged.handle, 'GET', root)).body;
  assert.deepEqual(result.services[0].authentication, { credentialStored: null, configured: null, remoteVerified: null });
  assert.deepEqual(result.auth.providers, []);
  assert.equal(result.catalog.filter(item => item.authMode === 'oauth').length, 0);
  assert.equal(result.readbackFresh, false);
});

test('Runtime OAuth catalog preserves true false unknown classification without name or subscription gating', async t => {
  const f = await nativeManagement(t);
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { authDescriptor } = await import('../server/provider-auth-sdk.js');
  const providers = [true, false, undefined].map((subscription, index) => authDescriptor({ providerId: 'oauth-fixture-' + index,
    methods: [{ type: 'oauth', canLogin: true, ...(subscription === undefined ? {} : { isSubscription: subscription }) }, { type: 'api-key' }] }));
  providers.push(authDescriptor({ providerId: 'misleading-name', displayName: 'ChatGPT subscription OAuth', methods: [{ type: 'api-key' }] }));
  const reads = t.mock.fn(async () => ({ readbackFresh: true, capability: { sdkAvailable: true, piVersion: '1.6.0' }, providers }));
  const management = createProviderManagement({ ...f.options, refreshAuth: reads });
  const result = (await http(management.handle, 'GET', root)).body;
  const catalog = result.catalog.filter(item => item.authMode === 'oauth');
  assert.deepEqual(catalog.map(item => item.category), ['subscription', 'oauth-account', 'oauth']);
  assert.deepEqual(catalog.map(item => item.isSubscription), [true, false, null]);
  assert.ok(catalog.every(item => item.connection === null && item.enabled === true));
  assert.ok(!catalog.some(item => item.providerId === 'misleading-name'));
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(result.capabilities.modelOverrides, true);
});

test('copy can share the source endpoint, but cannot target an existing profile, native slot or unverified ID', async t => {
  const f = await setup(t);
  const { handle } = f.make();
  const config = JSON.parse(fs.readFileSync(f.modelsJson));
  config.providers.unrelated = { baseUrl: 'https://other.invalid/v1', models: [] };
  fs.writeFileSync(f.modelsJson, JSON.stringify(config));
  const expectedRevision = (await http(handle, 'GET', root)).body.revision;
  async function save(id) {
    const saved = await http(handle, 'POST', root + '/drafts', {
      requestId: 'copy-draft-' + id, serviceId: 'example', expectedRevision, draft: draft(id),
    });
    assert.equal(saved.status, 200);
    return http(handle, 'POST', root + '/commit', {
      requestId: 'copy-commit-' + id, action: 'clone', serviceId: 'example', expectedRevision,
      credentialAction: { type: 'keep' }, draftId: saved.body.draftId, draftRevision: saved.body.draftRevision,
    });
  }
  f.native.set('occupied', { present: true, builtIn: false });
  f.native.set('unknown', { present: null, builtIn: null });
  f.native.set('reserved', { present: false, builtIn: true });
  assert.equal((await save('example')).body.code, 'provider_exists');
  assert.equal((await save('unrelated')).body.code, 'provider_exists');
  assert.equal((await save('occupied')).body.code, 'credential_conflict');
  assert.equal((await save('unknown')).body.code, 'credential_unavailable');
  assert.equal((await save('reserved')).body.code, 'provider_exists');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsJson)), config);
  assert.equal(fs.existsSync(f.metadataPath), false);
  f.native.set('available', { present: false, builtIn: false, inspectionOnly: true });
  assert.equal((await save('available')).body.saved, true);
  const { available, ...untouched } = JSON.parse(fs.readFileSync(f.modelsJson)).providers;
  assert.deepEqual(untouched, config.providers);
  assert.deepEqual(available, {
    baseUrl: config.providers.example.baseUrl, api: 'openai-completions', models: [{ id: 'model-a', name: 'After' }],
  });
});
