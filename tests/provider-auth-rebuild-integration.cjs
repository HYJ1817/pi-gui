/* Cross-owner regression: production router/controller/worker/management/store.
 * SDK and runtime readback are explicitly offline doubles; no real OAuth/Pi.
 */
'use strict';
const strict = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { createWorld, until, SECRET } = require('./fixtures/provider-auth-rebuild-world.cjs');
const { sourceIdentity } = require('./fixtures/provider-auth-rebuild-evidence.cjs');
const { replaceFixtureFile, DELAYS } = require('./fixtures/provider-auth-rebuild-atomic.cjs');
const { pathToFileURL } = require('node:url');
const sourceBefore = sourceIdentity();
let assertions = 0;
const assert = new Proxy(strict, { get(target, key) {
  return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args); } : target[key];
} });
const results = [];
function scenario(name, run) {
  test(name, async t => {
    const before = assertions;
    const start = performance.now();
    const row = { name, state: 'running' };
    results.push(row);
    try { await run(t); row.state = 'passed'; }
    catch (error) { row.state = 'failed'; row.code = error.code || 'failure'; throw error; }
    finally { row.assertions = assertions - before; row.durationMs = Math.round(performance.now() - start); }
  });
}
async function fixture(t, options) { const f = await createWorld(options); t.after(() => f.close()); return f; }
const authGet = f => f.request('/api/provider-auth');
const managementGet = f => f.request('/api/provider-management');
const post = (f, action, body = {}) => f.request('/api/provider-auth/' + action, { method: 'POST', body });
const credential = type => type === 'api_key' ? { type, key: SECRET } : { type: 'oauth', access: SECRET, refresh: SECRET, expires: 4_102_444_800_000 };
function noLeaks(f) {
  for (const [label, value] of [['HTTP', f.responses], ['worker', f.workerMessages], ['SDK diagnostic metadata', f.sdkEvents()]]) {
    assert.ok(!JSON.stringify(value).includes(SECRET), label + ' excludes private sentinel');
  }
  assert.ok(f.workerEnvironments.every(keys => !keys.includes('PI_GUI_TOKEN')), 'worker excludes renderer access token');
}

scenario('all auth POST routes are application scoped while token, Host, Origin and chat-owner gates remain intact', async t => {
  const f = await fixture(t, { control: { scenario: 'manual' } });
  assert.equal((await authGet(f)).status, 200);
  assert.equal((await f.request('/api/provider-auth', { noToken: true })).status, 401);
  assert.equal((await f.request('/api/provider-auth', { headers: { Host: 'attacker.invalid' } })).status, 403);
  assert.equal((await post(f, 'login', { providerId: 'openai', authType: 'oauth' })).status, 200);
  const waiting = await f.state('waiting-input');
  assert.equal((await post(f, 'respond', { flowId: waiting.flow.id, promptId: waiting.flow.prompt.id, value: 'fixture-only-authorization-code' })).status, 200);
  await f.settled();
  assert.equal((await post(f, 'sync')).status, 200);
  assert.equal((await post(f, 'logout', { providerId: 'openai' })).status, 200);
  await f.settled();
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const active = await f.state('waiting-input');
  assert.equal((await post(f, 'cancel', { flowId: active.flow.id })).status, 200);
  await f.settled();
  assert.equal((await f.request('/api/provider-auth/sync', { method: 'POST', body: {}, headers: { Origin: 'https://attacker.invalid' } })).status, 403);
  assert.equal((await f.request('/api/command', { method: 'POST', body: { type: 'get_state' } })).body.code, 'stale_runtime');
  assert.equal(f.runtimeCalls.length, 0, 'auth does not restart or send chat commands');
  assert.equal(f.calls.filter(call => call.route.startsWith('/api/provider-auth/') && call.hasOwner).length, 0);
  noLeaks(f);
});

scenario('cold empty configuration projects native CLI OAuth once, dynamic discovery and zero models without manufacturing API configuration', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth') } });
  const bytes = fs.readFileSync(f.modelsPath);
  const result = await managementGet(f);
  assert.equal(result.status, 200);
  assert.equal(result.body.readbackFresh, true); assert.equal(result.body.auth.readbackFresh, true);
  const account = result.body.services.find(service => service.providerId === 'openai');
  assert.ok(account, 'cold native account is visible without warming /provider-auth');
  assert.equal(account.serviceId, 'openai');
  assert.equal(account.source, 'native-oauth');
  assert.equal(account.connection, null);
  assert.deepEqual(account.models, []);
  assert.deepEqual(account.authentication, { credentialStored: true, configured: true, remoteVerified: null });
  assert.equal(result.body.services.filter(service => service.providerId === 'openai').length, 1);
  assert.ok(result.body.catalog.some(item => item.providerId === 'extension-subscription' && item.category === 'subscription'));
  assert.deepEqual(fs.readFileSync(f.modelsPath), bytes);
  assert.equal(f.sdkEvents().filter(event => event.kind === 'login').length, 0);
  noLeaks(f);
});

scenario('runtime OAuth discovery includes subscription true, ordinary false and unknown classification without guessing names or admitting API-key-only methods', async t => {
  const f = await fixture(t, { control: { scenario: 'manual' } });
  const first = (await managementGet(f)).body;
  const expected = [
    { id: 'extension-subscription', subscription: true, category: 'subscription' },
    { id: 'ordinary-oauth', subscription: false, category: 'oauth-account' },
    { id: 'unknown-classification-oauth', subscription: null, category: 'oauth' },
  ];
  for (const entry of expected) {
    const provider = first.auth.providers.find(item => item.providerId === entry.id);
    assert.ok(provider, 'public Runtime provider exists');
    assert.equal(provider.methods.find(method => method.type === 'oauth').isSubscription, entry.subscription);
    assert.equal(provider.canLogin, true);
    const items = first.catalog.filter(item => item.providerId === entry.id && item.authMode === 'oauth');
    assert.equal(items.length, 1, 'one OAuth option per actual provider method');
    assert.equal(items[0].category, entry.category);
    assert.equal(items[0].enabled, true);
  }
  for (const id of ['misleading-key-only', 'deepseek', 'opencode']) {
    const provider = first.auth.providers.find(item => item.providerId === id);
    assert.equal(provider.canLogin, false);
    assert.equal(provider.methods.some(method => method.type === 'oauth'), false);
    assert.equal(first.catalog.some(item => item.providerId === id && item.authMode === 'oauth'), false);
  }
  assert.ok(first.catalog.some(item => item.providerId === 'ordinary-oauth' && item.authMode === 'oauth'));
  assert.ok(f.sdkEvents().some(event => event.kind === 'providers'));
  assert.ok(f.sdkEvents().filter(event => event.kind === 'create').every(event => event.network === false && event.explicitPaths === true));
  assert.equal(f.sdkEvents().some(event => ['login', 'logout', 'stored'].includes(event.kind)), false, 'catalog GET does not start authentication');
  assert.deepEqual(f.runtimeCalls, [], 'catalog GET does not send runtime commands');
  await post(f, 'login', { providerId: 'ordinary-oauth', authType: 'oauth' });
  const waiting = await f.state('waiting-input');
  assert.equal(waiting.flow.providerId, 'ordinary-oauth');
  await post(f, 'respond', { flowId: waiting.flow.id, promptId: waiting.flow.prompt.id, value: 'fixture-only-ordinary-oauth-code' });
  assert.equal((await f.settled()).flow.state, 'success');
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'login').map(event => event.providerId), ['ordinary-oauth']);
  await post(f, 'login', { providerId: 'misleading-key-only', authType: 'oauth' });
  const rejected = await f.settled();
  assert.equal(rejected.flow.state, 'failed'); assert.equal(rejected.flow.errorCode, 'unsupported');
  assert.equal(f.sdkEvents().filter(event => event.kind === 'login').length, 1, 'API-key-only never reaches SDK OAuth login');
  noLeaks(f);
});

scenario('management GET freshly observes external CLI login/logout and never collapses unknown credentials to false', async t => {
  const f = await fixture(t, { config: { providers: { openai: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-responses', models: [] } } } });
  const first = await managementGet(f);
  assert.equal(first.body.services.length, 1);
  f.setCredentials({ openai: credential('oauth') });
  const loggedIn = await managementGet(f);
  assert.equal(loggedIn.body.services.length, 1, 'config and native OAuth share provider identity');
  assert.equal(loggedIn.body.services[0].authentication.credentialStored, true);
  assert.equal(loggedIn.body.services[0].source, 'configuration');
  f.patchControl({ unknown: ['openai'] });
  const unknown = await managementGet(f);
  assert.equal(unknown.body.auth.providers.find(provider => provider.providerId === 'openai').credentialStored, null);
  assert.equal(unknown.body.services[0].authentication.credentialStored, null);
  assert.equal(unknown.body.services[0].authentication.configured, null);
  assert.equal(unknown.body.services[0].authentication.remoteVerified, null);
  f.patchControl({ unknown: [] });
  f.setCredentials({});
  const loggedOut = await managementGet(f);
  assert.equal(loggedOut.body.services.length, 1, 'configured service survives logout');
  assert.equal(loggedOut.body.services[0].authentication.credentialStored, false);
  noLeaks(f);
});

scenario('native account metadata update remains metadata-only, survives restart and keeps target identity', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth') } });
  const snapshot = (await managementGet(f)).body;
  const saved = await f.request('/api/provider-management/drafts', { method: 'POST', body: {
    requestId: 'native-account-draft', serviceId: 'openai', expectedRevision: snapshot.revision,
    draft: { providerId: 'openai', displayName: 'Long local account label / 本机订阅账户', authMode: 'oauth', connection: null,
      enabled: true, selectedModelIds: [], modelOrder: [], modelPatches: [] },
  } });
  assert.equal(saved.body.ok, true, 'native account accepts metadata-only draft');
  const committed = await f.request('/api/provider-management/commit', { method: 'POST', body: {
    requestId: 'native-account-save', action: 'update', serviceId: 'openai', expectedRevision: snapshot.revision,
    draftId: saved.body.draftId, draftRevision: saved.body.draftRevision,
  } });
  assert.equal(committed.body.ok, true, `metadata-only commit must succeed; closed code=${committed.body.code || 'none'}`);
  assert.equal(committed.body.sync.state, 'idle', 'metadata-only save is not an auth/model sync operation');
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.modelsPath, 'utf8')).providers, 'openai'), false);
  await f.close({ preserve: true });
  const restarted = await createWorld({ world: f.world });
  t.after(() => restarted.close());
  const row = (await managementGet(restarted)).body.services.find(service => service.providerId === 'openai');
  assert.equal(row.displayName, 'Long local account label / 本机订阅账户');
  assert.equal(row.source, 'native-oauth');
  assert.equal(row.connection, null);
  assert.deepEqual(row.models, []);
  assert.equal(row.authentication.remoteVerified, null);
  noLeaks(restarted);
});

scenario('persisted native metadata marker is only a cross-restart identity hint and never replaces fresh true false or unknown credential facts', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth') } });
  const initial = (await managementGet(f)).body;
  const draft = await f.request('/api/provider-management/drafts', { method: 'POST', body: {
    requestId: 'identity-marker-draft', expectedRevision: initial.revision, serviceId: 'openai',
    draft: { providerId: 'openai', displayName: 'Persisted native identity hint', authMode: 'oauth', connection: null,
      enabled: true, selectedModelIds: [], modelOrder: [], modelPatches: [] },
  } });
  assert.equal(draft.body.ok, true);
  const commit = await f.request('/api/provider-management/commit', { method: 'POST', body: {
    requestId: 'identity-marker-commit', expectedRevision: initial.revision, action: 'update', serviceId: 'openai',
    draftId: draft.body.draftId, draftRevision: draft.body.draftRevision, credentialAction: { type: 'keep' },
  } });
  assert.equal(commit.body.ok, true); assert.equal(commit.body.sync.state, 'idle');
  const metadata = JSON.parse(fs.readFileSync(f.metadataPath, 'utf8'));
  assert.equal(metadata.services.openai.source, 'native-oauth');
  const markerBytes = fs.readFileSync(f.metadataPath);
  await f.close({ preserve: true });
  const restarted = await createWorld({ world: f.world }); t.after(() => restarted.close());
  for (const state of [true, false, null]) {
    restarted.setCredentials(state === true ? { openai: credential('oauth') } : {});
    restarted.patchControl({ unknown: state === null ? ['openai'] : [] });
    const snapshot = (await managementGet(restarted)).body;
    assert.equal(snapshot.readbackFresh, state !== null); assert.equal(snapshot.auth.readbackFresh, state !== null);
    const rows = snapshot.services.filter(item => item.providerId === 'openai');
    assert.equal(rows.length, 1, 'known identity survives without fabricating a second account');
    assert.equal(rows[0].source, 'native-oauth');
    assert.equal(rows[0].displayName, 'Persisted native identity hint');
    assert.equal(rows[0].connection, null); assert.deepEqual(rows[0].models, []);
    assert.deepEqual(rows[0].authentication, { credentialStored: state, configured: state, remoteVerified: null });
    assert.equal(snapshot.auth.providers.find(item => item.providerId === 'openai').credentialStored, state);
    assert.deepEqual(fs.readFileSync(restarted.metadataPath), markerBytes, 'readback does not rewrite the hint as a credential fact');
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(restarted.modelsPath, 'utf8')).providers, 'openai'), false);
    if (state !== true) {
      const nextDraft = await restarted.request('/api/provider-management/drafts', { method: 'POST', body: {
        requestId: state === false ? 'marker-absent-draft' : 'marker-unknown-draft', expectedRevision: snapshot.revision, serviceId: 'openai',
        draft: { providerId: 'openai', displayName: 'Do not authorize from an identity hint', authMode: 'oauth', connection: null,
          enabled: true, selectedModelIds: [], modelOrder: [], modelPatches: [] },
      } });
      assert.equal(nextDraft.body.ok, true);
      const credentialsBefore = fs.readFileSync(restarted.authPath);
      const denied = await restarted.request('/api/provider-management/commit', { method: 'POST', body: {
        requestId: state === false ? 'marker-absent-commit' : 'marker-unknown-commit', expectedRevision: snapshot.revision,
        action: 'update', serviceId: 'openai', draftId: nextDraft.body.draftId, draftRevision: nextDraft.body.draftRevision,
        credentialAction: { type: 'keep' },
      } });
      assert.equal(denied.body.ok, false, 'persisted source marker cannot authorize metadata-only credential-bound writes');
      assert.equal(denied.body.code, 'credential_conflict');
      assert.deepEqual(fs.readFileSync(restarted.metadataPath), markerBytes);
      assert.deepEqual(fs.readFileSync(restarted.authPath), credentialsBefore);
      assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(restarted.modelsPath, 'utf8')).providers, 'openai'), false);
    }
  }
  assert.equal(restarted.sdkEvents().some(event => ['login', 'logout', 'stored'].includes(event.kind)), false);
  assert.ok(restarted.sdkEvents().filter(event => event.kind === 'create').every(event => event.network === false));
  assert.deepEqual(restarted.runtimeCalls, []);
  noLeaks(restarted);
});

scenario('independent native inspector failure or presence/type disagreement clears all account facts and management freshness until recovery', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth') } });
  const bytes = fs.readFileSync(f.authPath), modelsBefore = fs.readFileSync(f.modelsPath);
  const initial = (await managementGet(f)).body;
  assert.equal(initial.readbackFresh, true); assert.equal(initial.auth.readbackFresh, true);
  assert.equal(initial.services.find(item => item.providerId === 'openai').authentication.credentialStored, true);
  for (const mode of ['unavailable', 'throw', 'presence-mismatch', 'type-mismatch', 'missing-type']) {
    f.patchControl({ inspector: { openai: mode } });
    const snapshot = (await managementGet(f)).body;
    const row = snapshot.services.find(item => item.providerId === 'openai');
    assert.ok(row, 'native identity survives without reusing credential facts');
    assert.equal(snapshot.readbackFresh, false, mode + ' cannot qualify a fresh management result');
    assert.equal(snapshot.auth.readbackFresh, false);
    assert.equal(snapshot.auth.providers.find(item => item.providerId === 'openai').credentialStored, null);
    assert.deepEqual(row.authentication, { credentialStored: null, configured: null, remoteVerified: null });
    assert.equal(f.inspectorCalls.at(-1).mode, mode, 'negative case actually crosses the independent inspection boundary');
    assert.deepEqual(fs.readFileSync(f.authPath), bytes); assert.deepEqual(fs.readFileSync(f.modelsPath), modelsBefore);
  }
  f.patchControl({ inspector: {} });
  const recovered = (await managementGet(f)).body;
  assert.equal(recovered.readbackFresh, true); assert.equal(recovered.auth.readbackFresh, true);
  assert.equal(recovered.services.find(item => item.providerId === 'openai').authentication.credentialStored, true);
  assert.equal(f.sdkEvents().some(event => ['login', 'logout', 'stored', 'removed'].includes(event.kind)), false);
  assert.deepEqual(f.runtimeCalls, []); noLeaks(f);
});

for (const operation of ['login', 'logout']) for (const fault of ['list-failure', 'unknown']) {
  scenario(`${operation} really mutates its native slot but ${fault} in mandatory readback cannot produce success or pretend rollback`, async t => {
    const f = await fixture(t, { credentials: { openai: credential('oauth'), deepseek: credential('api_key') },
      control: { scenario: 'manual', afterMutationRead: fault } });
    const other = f.readCredentials().deepseek, modelsBefore = fs.readFileSync(f.modelsPath);
    assert.equal((await managementGet(f)).body.readbackFresh, true, 'establish known native identity before the fault');
    const started = await post(f, operation, { providerId: 'openai', ...(operation === 'login' ? { authType: 'oauth' } : {}) });
    assert.equal(started.body.ok, true);
    if (operation === 'login') {
      const waiting = await f.state('waiting-input');
      await post(f, 'respond', { flowId: waiting.flow.id, promptId: waiting.flow.prompt.id, value: 'fixture-only-unconfirmed-commit' });
    }
    const ended = await f.settled();
    assert.equal(ended.flow.state, 'failed'); assert.equal(ended.flow.errorCode, 'unconfirmed');
    assert.equal(ended.readbackFresh, false);
    assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), operation === 'login', 'readback failure is not a rollback claim');
    assert.deepEqual(f.readCredentials().deepseek, other); assert.deepEqual(fs.readFileSync(f.modelsPath), modelsBefore);
    assert.equal(f.sdkEvents().filter(event => event.kind === (operation === 'login' ? 'stored' : 'removed')).length, 1);
    const snapshot = (await managementGet(f)).body;
    assert.equal(snapshot.readbackFresh, false); assert.equal(snapshot.auth.readbackFresh, false);
    assert.deepEqual(snapshot.services.find(item => item.providerId === 'openai').authentication,
      { credentialStored: null, configured: null, remoteVerified: null });
    f.patchControl({ listFails: false, unknown: [] });
    const recovered = (await authGet(f)).body;
    assert.equal(recovered.readbackFresh, true);
    assert.equal(recovered.providers.find(item => item.providerId === 'openai').credentialStored, operation === 'login');
    assert.equal(recovered.flow.state, 'failed', 'later recovery does not rewrite historical terminal failure');
    assert.deepEqual(f.sdkEvents().filter(event => ['login', 'logout'].includes(event.kind)).map(event => event.kind), [operation]);
    assert.deepEqual(f.runtimeCalls, []); noLeaks(f);
  });
}

scenario('historical terminal success survives as history but a failed later GET explicitly has no fresh credential evidence', async t => {
  const f = await fixture(t, { control: { scenario: 'manual' } });
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const waiting = await f.state('waiting-input');
  await post(f, 'respond', { flowId: waiting.flow.id, promptId: waiting.flow.prompt.id, value: 'fixture-only-fresh-success' });
  const ended = await f.settled();
  assert.equal(ended.flow.state, 'success'); assert.equal(ended.readbackFresh, true);
  f.patchControl({ listFails: true });
  const failedRead = (await authGet(f)).body;
  assert.equal(failedRead.flow.id, ended.flow.id); assert.equal(failedRead.flow.state, 'success');
  assert.equal(failedRead.readbackFresh, false, 'old flow success cannot qualify the new failed read');
  assert.equal(failedRead.providers.find(item => item.providerId === 'openai').credentialStored, null);
  const management = (await managementGet(f)).body;
  assert.equal(management.readbackFresh, false); assert.equal(management.auth.readbackFresh, false);
  assert.deepEqual(management.services.find(item => item.providerId === 'openai').authentication,
    { credentialStored: null, configured: null, remoteVerified: null });
  f.patchControl({ listFails: false });
  const recovered = (await authGet(f)).body;
  assert.equal(recovered.readbackFresh, true); assert.equal(recovered.flow.id, ended.flow.id);
  assert.equal(recovered.providers.find(item => item.providerId === 'openai').credentialStored, true);
  assert.equal(f.sdkEvents().filter(event => event.kind === 'login').length, 1); noLeaks(f);
});

scenario('identity change during an actual worker list invalidates the pending read and only a subsequent matching read becomes fresh', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth') } });
  assert.equal((await authGet(f)).body.readbackFresh, true);
  const waits = f.sdkEvents().filter(event => event.kind === 'list-waiting').length;
  f.patchControl({ holdList: true });
  const pending = authGet(f); pending.catch(() => {});
  try {
    await until(() => f.sdkEvents().filter(event => event.kind === 'list-waiting').length > waits, 'worker list gate');
    f.rotateIdentity();
    assert.equal(f.controller.snapshot().readbackFresh, false, 'snapshot identity cannot reuse an earlier qualification');
  } finally { f.patchControl({ holdList: false }); }
  const stale = (await pending).body;
  assert.equal(stale.readbackFresh, false); assert.equal(stale.capability.sdkAvailable, false);
  const recovered = (await authGet(f)).body;
  assert.equal(recovered.readbackFresh, true);
  assert.equal(recovered.providers.find(item => item.providerId === 'openai').credentialStored, true);
  const management = (await managementGet(f)).body;
  assert.equal(management.readbackFresh, true); assert.equal(management.auth.readbackFresh, true);
  assert.equal(f.sdkEvents().some(event => ['login', 'logout'].includes(event.kind)), false);
  assert.deepEqual(f.runtimeCalls, []); noLeaks(f);
});

scenario('targeted method discovery, device notification, duplicate start and exact prompt response share one native login', async t => {
  const f = await fixture(t, { control: { scenario: 'method' } });
  const start = await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const snapshot = await f.state('waiting-input');
  assert.equal(snapshot.flow.providerId, 'openai');
  assert.equal(snapshot.flow.prompt.type, 'select');
  assert.deepEqual(snapshot.flow.prompt.options.map(option => option.id), ['browser', 'device']);
  assert.equal((await post(f, 'login', { providerId: 'extension-subscription', authType: 'oauth' })).body.code, 'busy');
  assert.equal((await post(f, 'respond', { flowId: snapshot.flow.id, promptId: 'stale-prompt', value: 'device' })).body.code, 'stale');
  assert.equal((await post(f, 'respond', { flowId: snapshot.flow.id, promptId: snapshot.flow.prompt.id, value: 'invented-method' })).body.code, 'input');
  assert.equal((await post(f, 'respond', { flowId: snapshot.flow.id, promptId: snapshot.flow.prompt.id, value: 'device' })).body.ok, true);
  const device = await f.state('waiting-device-code');
  assert.equal(device.flow.userCode, 'TEST-ONLY');
  assert.equal(device.flow.id, start.body.flow.id);
  assert.equal(device.flow.prompt, null);
  f.patchControl({ release: true });
  const done = await f.settled();
  assert.equal(done.flow.state, 'success');
  assert.equal(done.sync.state, 'pending', 'no live runtime is not loaded');
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'login').map(event => event.providerId), ['openai']);
  noLeaks(f);
});

for (const type of ['manual', 'text']) scenario(`${type} authorization uses public SDK prompt shape and never exposes prompt instructions`, async t => {
  const f = await fixture(t, { control: { scenario: type } });
  await post(f, 'login', { providerId: 'extension-subscription', authType: 'oauth' });
  const pending = await f.state('waiting-input');
  assert.equal(pending.flow.prompt.type, type === 'manual' ? 'manual_code' : 'text');
  assert.equal((await post(f, 'respond', { flowId: pending.flow.id, promptId: pending.flow.prompt.id, value: 'fixture-only-callback' })).body.ok, true);
  const done = await f.settled();
  assert.equal(done.flow.state, 'success');
  assert.equal(done.providers.find(provider => provider.providerId === 'extension-subscription').credentialStored, true);
  assert.equal((await post(f, 'respond', { flowId: pending.flow.id, promptId: pending.flow.prompt.id, value: 'duplicate' })).body.code, 'stale');
  noLeaks(f);
});

scenario('browser callback aborts its stale manual prompt without turning callback success into cancellation', async t => {
  const f = await fixture(t, { control: { scenario: 'callback-race' } });
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const pending = await f.state('waiting-input');
  f.patchControl({ callback: true });
  const done = await f.settled();
  assert.equal(done.flow.state, 'success');
  assert.equal(done.flow.prompt, null);
  assert.equal((await post(f, 'respond', { flowId: pending.flow.id, promptId: pending.flow.prompt.id, value: 'late' })).body.code, 'stale');
  assert.equal(f.sdkEvents().filter(event => event.kind === 'callback-won').length, 1);
  noLeaks(f);
});

scenario('cancel drains native login, denies late callback and retry obtains a distinct flow without duplicate credential writes', async t => {
  const f = await fixture(t, { control: { scenario: 'browser', duplicateNotify: true } });
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const pending = await f.state('waiting-browser');
  assert.equal((await post(f, 'cancel', { flowId: pending.flow.id })).body.ok, true);
  const cancelled = await f.settled();
  assert.equal(cancelled.flow.state, 'cancelled');
  assert.equal(cancelled.sync.state, 'idle');
  assert.equal((await managementGet(f)).body.sync.state, 'idle');
  f.patchControl({ release: true });
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
  const retry = await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  assert.notEqual(retry.body.flow.id, pending.flow.id);
  const done = await f.settled();
  assert.equal(done.flow.state, 'success');
  assert.equal((await post(f, 'cancel', { flowId: pending.flow.id })).body.code, 'stale');
  assert.equal(f.sdkEvents().filter(event => event.kind === 'stored').length, 1);
  assert.equal(f.sdkEvents().filter(event => event.kind === 'login').length, 2);
  noLeaks(f);
});

for (const mode of ['unchanged', 'already-pending', 'write-before-cancel']) {
  scenario('cancelled OAuth sync evidence survives reopening: ' + mode, async t => {
    const f = await fixture(t, { control: { scenario: 'browser' } });
    if (mode === 'already-pending') await (await f.store.acquireOAuthWrite('other'))(true, true);
    const before = await f.store.readAuthSyncIntent();
    await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
    const pending = await f.state('waiting-browser');
    if (mode === 'write-before-cancel') f.setCredentials({ openai: credential('oauth') });
    await post(f, 'cancel', { flowId: pending.flow.id });
    // The dialog reads immediately after Cancel, while the worker and the
    // operations journal can still be draining. Do not pre-wait for settled().
    const expected = mode === 'unchanged' ? 'idle' : 'pending';
    const terminal = (await authGet(f)).body;
    assert.equal(terminal.flow.id, pending.flow.id);
    assert.equal(terminal.readbackFresh, true);
    assert.equal(terminal.sync.state, expected);
    assert.equal((await managementGet(f)).body.sync.state, expected);
    assert.equal((await f.settled()).flow.state, 'cancelled');
    const after = await f.store.readAuthSyncIntent();
    if (mode === 'write-before-cancel') assert.ok(after.generation && !after.unconfirmed);
    else assert.deepEqual(after, before);
    noLeaks(f);
    await f.close({ preserve: true });
    const restarted = await fixture(t, { world: f.world });
    assert.equal((await managementGet(restarted)).body.sync.state, expected);
    assert.deepEqual(await restarted.store.readAuthSyncIntent(), after);
    noLeaks(restarted);
  });
}

scenario('cancel arriving during OAuth lock release keeps an unchanged native login idle', async t => {
  const f = await fixture(t, { control: { scenario: 'no-commit', release: true, holdOAuthRelease: true } });
  const before = await f.store.readAuthSyncIntent();
  const started = await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  await f.waitOAuthRelease();
  try { await post(f, 'cancel', { flowId: started.body.flow.id }); }
  finally { f.releaseOAuth(); }
  const done = await f.settled();
  assert.equal(done.flow.state, 'cancelled');
  assert.deepEqual(await f.store.readAuthSyncIntent(), before);
  assert.deepEqual(f.readCredentials(), {});
  noLeaks(f);
});

for (const noCommit of [true, false]) scenario('cancel arriving during forced OAuth readback preserves ' + (noCommit ? 'idle' : 'a saved credential'), async t => {
  const f = await fixture(t, { control: { scenario: 'browser', noCommit } });
  const before = await f.store.readAuthSyncIntent();
  const started = await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  await f.state('waiting-browser');
  const waits = f.sdkEvents().filter(event => event.kind === 'list-waiting').length;
  f.patchControl({ holdList: true, release: true });
  try {
    await until(() => f.sdkEvents().filter(event => event.kind === 'list-waiting').length > waits, 'forced OAuth readback gate');
    await post(f, 'cancel', { flowId: started.body.flow.id });
  } finally { f.patchControl({ holdList: false }); }
  const done = await f.settled();
  assert.equal(done.flow.state, 'cancelled');
  const after = await f.store.readAuthSyncIntent();
  const expected = noCommit ? 'idle' : 'pending';
  assert.equal(done.sync.state, expected);
  if (noCommit) assert.deepEqual(after, before);
  else assert.ok(after.generation && !after.unconfirmed);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), !noCommit);
  noLeaks(f);
  await f.close({ preserve: true });
  const restarted = await fixture(t, { world: f.world });
  assert.equal((await managementGet(restarted)).body.sync.state, expected);
  assert.deepEqual(await restarted.store.readAuthSyncIntent(), after);
  noLeaks(restarted);
});

scenario('timeout releases prompt and native write authority, then explicit retry can succeed', async t => {
  const f = await fixture(t, { timeoutMs: 3_000, control: { scenario: 'manual' } });
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const waiting = await f.state('waiting-input');
  const done = await f.settled();
  assert.equal(done.flow.state, 'failed');
  assert.equal(done.flow.errorCode, 'timeout');
  assert.equal(done.flow.prompt, null);
  assert.equal((await post(f, 'respond', { flowId: waiting.flow.id, promptId: waiting.flow.prompt.id, value: 'late' })).body.code, 'stale');
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const second = await f.state('waiting-input');
  await post(f, 'respond', { flowId: second.flow.id, promptId: second.flow.prompt.id, value: 'fixture-code' });
  const retry = await f.settled();
  assert.equal(retry.flow.state, 'success');
  assert.equal((await f.store.readAuthSyncIntent()).unconfirmed, false);
  noLeaks(f);
});

for (const [mode, code] of [['failure', 'native-auth-failed'], ['secret', 'secret-input-not-supported'], ['unsafe-url', 'unsafe-url'], ['no-commit', 'unconfirmed']]) {
  scenario(`${mode} fails closed, preserves unknown remote validity and produces no false authenticated state`, async t => {
    const f = await fixture(t, { control: { scenario: mode } });
    await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
    const done = await f.settled();
    assert.equal(done.flow.state, 'failed');
    assert.equal(done.flow.errorCode, code);
    assert.equal(done.flow.prompt, null);
    assert.equal(done.flow.url, null);
    assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
    assert.notEqual(done.providers.find(provider => provider.providerId === 'openai').authenticated, true);
    noLeaks(f);
  });
}

scenario('logout deletes only native target slot and preserves other credentials, config, current model and environment fallback', async t => {
  const f = await fixture(t, { credentials: { openai: credential('oauth'), deepseek: credential('api_key') },
    control: { environment: ['openai'] }, config: { providers: { openai: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-responses', apiKey: '$FIXTURE_KEY', models: [{ id: 'current-model' }] } } } });
  const bytes = fs.readFileSync(f.modelsPath);
  const other = f.readCredentials().deepseek;
  (await f.runtime({ fresh: false, model: { provider: 'openai', id: 'current-model' } }));
  await post(f, 'logout', { providerId: 'openai' });
  const done = await f.settled();
  assert.equal(done.flow.state, 'success');
  assert.equal(done.flow.operation, 'logout');
  assert.deepEqual(f.readCredentials().deepseek, other);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
  assert.deepEqual(fs.readFileSync(f.modelsPath), bytes);
  const provider = done.providers.find(item => item.providerId === 'openai');
  assert.equal(provider.credentialStored, false);
  assert.equal(provider.authConfigured, true);
  assert.equal(provider.source, 'environment');
  assert.notEqual(provider.status, 'disconnected');
  assert.deepEqual(f.runtimeCalls, [], 'old runtime remains pending; neither restart nor set_model is sent');
  assert.equal(f.sdkEvents().filter(event => event.kind === 'check' && event.providerId === 'deepseek').length, 0, 'stored API key is never resolved during enumeration');
  noLeaks(f);
});

scenario('sync retry is read-only, distinguishes failure/pending and never repairs an invalid current-model reference by selecting another', async t => {
  const f = await fixture(t, { control: { scenario: 'no-commit' } });
  // Persist an auth generation through a confirmed native login.
  f.patchControl({ scenario: 'manual' });
  await post(f, 'login', { providerId: 'openai', authType: 'oauth' });
  const pending = await f.state('waiting-input');
  await post(f, 'respond', { flowId: pending.flow.id, promptId: pending.flow.prompt.id, value: 'fixture-code' });
  await f.settled();
  (await f.runtime({ fresh: false }));
  assert.equal((await post(f, 'sync')).body.sync.state, 'pending');
  assert.equal(f.runtimeCalls.length, 0, 'old launch is not claimed as loaded');
  (await f.runtime({ fail: true }));
  assert.equal((await post(f, 'sync')).body.sync.state, 'error');
  (await f.runtime({ model: { provider: 'openai', id: 'removed-model' }, availableModels: [] }));
  assert.equal((await post(f, 'sync')).body.sync.state, 'error');
  assert.ok(f.runtimeCalls.every(type => ['get_state', 'get_available_models', 'get_available_thinking_levels'].includes(type)));
  (await f.runtime({ model: null, availableModels: [] }));
  assert.equal((await post(f, 'sync')).body.sync.state, 'synced');
  assert.equal((await managementGet(f)).body.sync.state, 'applied');
  noLeaks(f);
});

function atomicFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-atomic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 }));
  const file = path.join(root, 'control.json'), pending = file + '.next';
  const original = JSON.stringify({ generation: 1, values: ['original'] });
  const replacement = JSON.stringify({ generation: 2, values: ['complete', 'x'.repeat(8192)] });
  fs.writeFileSync(file, original); fs.writeFileSync(pending, replacement);
  return { file, pending, original, replacement };
}
for (const code of ['EPERM', 'EBUSY']) scenario(`fixture atomic ${code} retries only identical rename, preserves old JSON and completely replaces it`, async t => {
  const f = atomicFixture(t), diagnostics = [], delays = [];
  const sourceIdentity = fs.statSync(f.pending).ino, targetIdentity = fs.statSync(f.file).ino;
  let calls = 0;
  replaceFixtureFile(f.pending, f.file, { platform: 'win32', observe: value => diagnostics.push(value),
    wait: ms => { delays.push(ms); assert.equal(fs.readFileSync(f.file, 'utf8'), f.original); },
    io: { ...fs, renameSync(from, to) {
      calls++; assert.equal(from, f.pending); assert.equal(to, f.file);
      assert.equal(fs.statSync(from).ino, sourceIdentity); assert.equal(fs.statSync(to).ino, targetIdentity);
      assert.equal(fs.readFileSync(from, 'utf8'), f.replacement);
      assert.deepEqual(JSON.parse(fs.readFileSync(to, 'utf8')), JSON.parse(f.original));
      if (calls <= 2) throw Object.assign(Error('injected-sharing'), { code });
      fs.renameSync(from, to);
    } } });
  assert.equal(calls, 3); assert.deepEqual(delays, DELAYS.slice(0, 2));
  assert.equal(fs.readFileSync(f.file, 'utf8'), f.replacement);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), JSON.parse(f.replacement));
  assert.equal(fs.existsSync(f.pending), false);
  assert.deepEqual(diagnostics, [{ attempts: 3, retries: 2, waitMs: 35, codes: [code, code], state: 'replaced' }]);
});
scenario('fixture atomic non-allowlisted errors including EACCES fail immediately with the original error and original JSON', async t => {
  for (const code of ['EACCES', 'ENOENT', 'EIO', 'ENOSPC', 'EXDEV', 'EEXIST', 'EMFILE', 'UNKNOWN']) {
    const f = atomicFixture(t), failure = Object.assign(Error('injected-non-transient'), { code });
    let calls = 0, waits = 0, diagnostic;
    assert.throws(() => replaceFixtureFile(f.pending, f.file, { platform: 'win32', wait: () => waits++, observe: value => { diagnostic = value; },
      io: { ...fs, renameSync() { calls++; throw failure; } } }), error => error === failure);
    assert.equal(calls, 1); assert.equal(waits, 0); assert.equal(diagnostic.retries, 0); assert.equal(diagnostic.state, 'failed');
    assert.equal(fs.readFileSync(f.file, 'utf8'), f.original); assert.equal(fs.readFileSync(f.pending, 'utf8'), f.replacement);
  }
});
scenario('fixture atomic exhausted sharing retries fail with the original error and retain both complete JSON files', async t => {
  const f = atomicFixture(t), failure = Object.assign(Error('injected-persistent-sharing'), { code: 'EPERM' });
  const delays = []; let calls = 0, diagnostic;
  assert.throws(() => replaceFixtureFile(f.pending, f.file, { platform: 'win32', observe: value => { diagnostic = value; }, wait: ms => delays.push(ms),
    io: { ...fs, renameSync() { calls++; throw failure; } } }), error => error === failure);
  assert.equal(calls, DELAYS.length + 1); assert.deepEqual(delays, DELAYS);
  assert.equal(diagnostic.waitMs, 385); assert.equal(diagnostic.retries, 5); assert.equal(diagnostic.state, 'failed');
  assert.equal(fs.readFileSync(f.file, 'utf8'), f.original); assert.equal(fs.readFileSync(f.pending, 'utf8'), f.replacement);
});
scenario('fixture atomic non-Windows EPERM is not treated as transient', async t => {
  const f = atomicFixture(t), failure = Object.assign(Error('injected-permission'), { code: 'EPERM' });
  let calls = 0, waits = 0;
  assert.throws(() => replaceFixtureFile(f.pending, f.file, { platform: 'linux', wait: () => waits++,
    io: { ...fs, renameSync() { calls++; throw failure; } } }), error => error === failure);
  assert.equal(calls, 1); assert.equal(waits, 0); assert.equal(fs.readFileSync(f.file, 'utf8'), f.original);
});
for (const changed of ['pending', 'file']) scenario(`fixture atomic refuses ${changed} identity or content drift rather than overwriting a changed fixture`, async t => {
  const f = atomicFixture(t), failure = Object.assign(Error('injected-sharing'), { code: 'EPERM' });
  let calls = 0, diagnostic;
  assert.throws(() => replaceFixtureFile(f.pending, f.file, { platform: 'win32', observe: value => { diagnostic = value; },
    wait: () => fs.writeFileSync(f[changed], JSON.stringify({ changed: true })),
    io: { ...fs, renameSync() { calls++; throw failure; } } }), error => error === failure);
  assert.equal(calls, 1); assert.equal(diagnostic.state, 'identity-changed');
  assert.deepEqual(JSON.parse(fs.readFileSync(f[changed], 'utf8')), { changed: true });
  assert.equal(fs.readFileSync(changed === 'pending' ? f.file : f.pending, 'utf8'), changed === 'pending' ? f.original : f.replacement);
});
scenario('fixture atomic world and SDK afterMutation use the same copied replacement helper without any login or logout', async t => {
  const f = await fixture(t);
  f.patchControl({ afterMutationRead: 'list-failure' });
  assert.equal(f.atomicWrites.at(-1).target, 'control.json'); assert.equal(f.atomicWrites.at(-1).state, 'replaced');
  assert.deepEqual(fs.readFileSync(path.join(f.packageDir, 'provider-auth-rebuild-atomic.cjs')),
    fs.readFileSync(path.join(__dirname, 'fixtures/provider-auth-rebuild-atomic.cjs')));
  const { ModelRuntime } = await import(pathToFileURL(path.join(f.packageDir, 'index.mjs')).href);
  new ModelRuntime(f.authPath, f.controlPath).afterMutation('openai');
  assert.equal(f.control().afterMutationRead, null); assert.equal(f.control().listFails, true);
  const diagnostic = f.sdkEvents().find(event => event.kind === 'fixture-rename');
  assert.equal(diagnostic.state, 'replaced'); assert.equal(diagnostic.attempts, 1); assert.equal(diagnostic.retries, 0);
  assert.equal(f.sdkEvents().filter(event => ['login', 'logout', 'stored', 'removed'].includes(event.kind)).length, 0);
});

after(() => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-integration-results-'));
  const sourceAfter = sourceIdentity();
  const summary = { evidence: 'offline production HTTP/controller/worker; fake SDK and runtime',
    sourceBefore, sourceAfter, sourceStable: sourceBefore.digest === sourceAfter.digest,
    node: process.version, platform: process.platform, assertions, results,
    limitations: ['not complete canonical', 'not real OAuth', 'not real Pi or model', 'not GUI/Electron sandbox qualification'] };
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`provider-auth-rebuild integration: ${assertions} assertions; evidence ${output}`);
});
