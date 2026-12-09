/* Cross-owner UI behavior, not layout: production modules and API callers in
 * jsdom drive real loopback router/controller/worker/store, with a TEMP SDK.
 * Actual CSS/keyboard/layout evidence belongs to the separate Chromium driver.
 */
'use strict';
const strict = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const { createWorld, until, SECRET, ROOT } = require('./fixtures/provider-auth-rebuild-world.cjs');
const { sourceIdentity, sha256 } = require('./fixtures/provider-auth-rebuild-evidence.cjs');
const sourceBefore = sourceIdentity();
const results = [];
let assertions = 0;
const assert = new Proxy(strict, { get(target, key) {
  return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args); } : target[key];
} });
function scenario(name, run) {
  test(name, async t => {
    const before = assertions, start = performance.now();
    const result = { name, state: 'running' }; results.push(result);
    try { await run(t, result); result.state = 'passed'; }
    catch (error) { result.state = 'failed'; result.code = error.code || 'failure'; throw error; }
    finally { result.assertions = assertions - before; result.durationMs = Math.round(performance.now() - start); }
  });
}
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
async function boot(t, options = {}) {
  const f = await createWorld(options);
  let dom;
  const handles = new Set(), pending = new Set();
  async function waitFetches() {
    // A fetch's downstream json/render continuation can enqueue another fetch.
    // Observe two idle turns, not just the first HTTP promise becoming empty.
    let idle = 0;
    while (idle < 2) {
      if (pending.size) { idle = 0; await Promise.allSettled([...pending]); }
      else idle++;
      await tick();
    }
  }
  t.after(async () => {
    try {
      if (dom) {
        for (const handle of handles) await handle.close();
        dom.window.closeModal?.();
        if (f.controller.inFlight()) await f.controller.cancel(f.controller.snapshot().flow.id);
        await f.settled();
        await waitFetches();
        dom.window.close();
      }
    } finally { await f.close(); }
  });
  const consoleMessages = [];
  const virtualConsole = new VirtualConsole();
  for (const kind of ['error', 'warn', 'log', 'jsdomError']) virtualConsole.on(kind, value => {
    consoleMessages.push({ kind, text: String(value?.message || value) });
  });
  dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), {
    runScripts: 'outside-only', pretendToBeVisual: true, url: f.baseUrl + '/', virtualConsole,
  });
  const { window } = dom;
  const opens = [], requests = [];
  let responseTransform = null;
  // Intercept the production web fallback at the browser boundary, without
  // pretending to have an Electron credential/private-input bridge.
  window.document.addEventListener('click', event => {
    const link = event.target?.closest?.('a[target="_blank"]');
    if (!link) return;
    event.preventDefault();
    const target = new URL(link.href);
    if (target.hostname !== '127.0.0.1' || target.pathname.indexOf('/provider-auth-rebuild-fixture/') !== 0) {
      throw Error('fixture denied non-loopback authorization open');
    }
    opens.push({ kind: link.closest('.pm-oauth-url') ? 'manual' : 'automatic', url: target.href });
  }, true);
  window.fetch = (url, init = {}) => {
    const target = new URL(String(url), f.baseUrl);
    if (target.origin !== f.baseUrl || !target.pathname.startsWith('/api/')) return Promise.reject(Error('fixture denied unexpected fetch'));
    const headers = Object.fromEntries(Object.entries(init.headers || {}));
    requests.push({ method: init.method || 'GET', route: target.pathname,
      hasOwner: Object.keys(headers).some(key => key.toLowerCase() === 'x-pi-gui-owner') });
    const request = f.request(target.pathname + target.search, { method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : undefined, headers }).then(async original => {
      // Explicit protocol-fault injection into a clone of an actual HTTP DTO.
      // f.responses remains the unmodified production reply, not a fake backend.
      const reply = responseTransform ? await responseTransform(structuredClone(original),
        { method: init.method || 'GET', route: target.pathname }) : original;
      return { status: reply.status, ok: reply.status >= 200 && reply.status < 300,
        json: async () => window.JSON.parse(JSON.stringify(reply.body)) };
    });
    pending.add(request);
    // Both branches are handled: an ignored finally() would create a second,
    // unhandled rejection if a failing test closes the loopback fixture.
    request.then(() => pending.delete(request), () => pending.delete(request));
    return request;
  };
  // The actual dependency graph must exist; never fill in missing product
  // modules or patch source/DOM to make an unfinished owner look complete.
  window.eval(bundle(path.join(__dirname, 'fixtures/provider-auth-rebuild-ui-entry.mjs')).code);
  window.S.legacyOwner = { id: 'other-conversation', epoch: 99 };
  return { ...f, dom, window, doc: window.document, opens, requests, consoleMessages, waitFetches,
    setResponseTransform(transform) { responseTransform = transform; },
    login(options) { const handle = window.openProviderOAuthLogin(options); handles.add(handle); return handle; },
    logout(options) { const handle = window.startProviderOAuthLogout(options); handles.add(handle); return handle; },
    account(options) { const handle = window.openProviderAccountDialog(options); if (handle) handles.add(handle); return handle; },
  };
}
function noLeaks(f) {
  for (const [name, value] of [['DOM', f.doc.documentElement.outerHTML], ['console', f.consoleMessages],
    ['HTTP', f.responses], ['worker', f.workerMessages], ['SDK diagnostics', f.sdkEvents()]]) {
    assert.ok(!JSON.stringify(value).includes(SECRET), name + ' omits private SDK sentinel');
  }
  assert.ok(f.workerEnvironments.every(keys => !keys.includes('PI_GUI_TOKEN')));
}
async function pickOAuth(f, providerId = 'openai') {
  const snapshot = (await f.request('/api/provider-management')).body;
  const item = snapshot.catalog.find(item => item.authMode === 'oauth' && item.providerId === providerId);
  assert.ok(item, 'SDK-discovered subscription catalog entry exists');
  await f.window.openAddProvider({ snapshot: f.window.JSON.parse(JSON.stringify(snapshot)) });
  const tile = [...f.doc.querySelectorAll('.pm-service-tile')].find(node => node.dataset.serviceId === item.id);
  assert.ok(tile, 'chooser renders the actual catalog identity');
  assert.equal(tile.getAttribute('aria-disabled'), 'false');
  tile.click();
  await until(() => f.doc.querySelector('.pm-oauth-dialog'), 'targeted OAuth dialog');
  return f.doc.querySelector('.pm-oauth-dialog');
}
function answer(f, value = 'fixture-only-manual-code') {
  const input = f.doc.querySelector('.pm-oauth-answer input');
  assert.ok(input, 'current public prompt has an input');
  input.value = value; input.dispatchEvent(new f.window.Event('input', { bubbles: true }));
  input.form.dispatchEvent(new f.window.Event('submit', { bubbles: true, cancelable: true }));
}
async function managementPage(f, { legacyDestination = false } = {}) {
  // Reproduce the composition root's actual public presenter wiring. The page
  // remains mounted under the independently owned account/OAuth modal.
  const surface = f.window.initSettingsSurface();
  f.doc.getElementById('navProviders').onclick = () => f.window.openProvidersPanel({
    present: (build, dispose, options) => surface.presentDetail(legacyDestination ? 'navProviderAuth' : 'navProviders', build, dispose, options),
  });
  f.doc.getElementById('navGlobalMore').click();
  f.doc.getElementById('navProviders').click();
  await until(() => f.doc.querySelector('.pm-service-row[data-service-id="openai"]'), 'fresh native account row');
  return surface;
}
async function accountFromRow(f) {
  const row = f.doc.querySelector('.pm-service-row[data-service-id="openai"]');
  assert.ok(row, 'native account has one production management row');
  row.focus(); row.click();
  await until(() => f.doc.querySelector('.pm-account-dialog[data-account-provider="openai"]'), 'actual account editor');
  return f.doc.querySelector('.pm-account-dialog');
}
const nativeCredentials = () => ({
  openai: { type: 'oauth', access: SECRET, refresh: SECRET, expires: 4_102_444_800_000 },
  deepseek: { type: 'api_key', key: SECRET },
});
function terminalReadFault(mode, operation) {
  let reads = 0, altered = 0;
  return {
    get reads() { return reads; },
    get altered() { return altered; },
    transform(reply, request) {
      if (request.method !== 'GET' || request.route !== '/api/provider-auth'
        || reply.body.flow?.operation !== operation || reply.body.flow?.state !== 'success') return reply;
      // First observe the actual terminal flow, then damage only its separate
      // confirmation GET. These are explicit bad-wire DTOs, not SDK fixtures.
      if (++reads === 1) return reply;
      altered++;
      if (mode === 'read-error') throw Error('fixture_read_unavailable');
      const value = reply.body, flow = value.flow;
      if (mode === 'fresh-false') value.readbackFresh = false;
      else if (mode === 'fresh-missing') delete value.readbackFresh;
      else if (mode === 'foreign-provider') flow.providerId = 'ordinary-oauth';
      else if (mode === 'foreign-operation') flow.operation = operation === 'login' ? 'logout' : 'login';
      else if (mode === 'foreign-flow') flow.id += '-foreign';
      else if (mode === 'foreign-generation') flow.generation++;
      else if (mode === 'older-revision') flow.revision = Math.max(0, flow.revision - 1);
      else if (mode === 'only-foreign-slot') {
        value.providers = value.providers.filter(item => item.providerId !== 'openai').map(item => item.providerId === 'deepseek'
          ? { ...item, credentialStored: operation === 'login' } : item);
      } else {
        const target = value.providers.find(item => item.providerId === 'openai');
        if (mode === 'contrary-slot') target.credentialStored = operation !== 'login';
        else if (mode === 'unknown-slot') target.credentialStored = null;
        else throw Error('fixture_unknown_protocol_fault');
      }
      return reply;
    },
  };
}

scenario('production API callers keep all five auth mutations independent of conversation-owner headers', async t => {
  const f = await boot(t, { control: { scenario: 'manual' } });
  const w = f.window;
  assert.equal((await w.loginProviderAuth('openai')).ok, true);
  const pending = await f.state('waiting-input');
  assert.equal((await w.respondProviderAuth(pending.flow.id, pending.flow.prompt.id, 'fixture-code')).ok, true);
  assert.equal((await f.settled()).flow.state, 'success');
  assert.equal((await w.syncProviderAuth()).ok, true);
  assert.equal((await w.logoutProviderAuth('openai')).ok, true);
  await f.settled();
  await w.loginProviderAuth('openai');
  const waiting = await f.state('waiting-input');
  assert.equal((await w.cancelProviderAuth(waiting.flow.id)).ok, true);
  await f.settled();
  const writes = f.requests.filter(call => call.method === 'POST' && call.route.startsWith('/api/provider-auth/'));
  assert.deepEqual([...new Set(writes.map(call => call.route.split('/').pop()))].sort(), ['cancel', 'login', 'logout', 'respond', 'sync']);
  assert.equal(writes.some(call => call.hasOwner), false);
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('ChatGPT chooser selection directly opens only the targeted browser login and opens external URL once automatically plus once manually', async t => {
  const f = await boot(t, { control: { scenario: 'browser', duplicateNotify: true } });
  const card = await pickOAuth(f);
  await until(() => f.opens.length === 1, 'automatic loopback authorization open');
  assert.match(card.querySelector('.pm-oauth-title').textContent, /ChatGPT/u);
  assert.equal(card.querySelector('.provider-auth'), null, 'no global authentication list');
  assert.equal(/DeepSeek|OpenCode/u.test(card.textContent), false);
  assert.equal(card.querySelector('input[type="password"]'), null);
  assert.equal(card.querySelectorAll('.pm-oauth-answer input').length, 0, 'browser wait does not invent a code prompt');
  const link = card.querySelector('.pm-oauth-url a');
  assert.equal(link.rel, 'noopener noreferrer'); link.click();
  assert.deepEqual(f.opens.map(open => open.kind), ['automatic', 'manual']);
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'login').map(event => event.providerId), ['openai']);
  f.patchControl({ release: true });
  await until(() => !f.doc.querySelector('.pm-oauth-dialog'), 'backend-confirmed success closes dialog');
  assert.equal((await f.settled()).flow.state, 'success');
  assert.equal(f.opens.length, 2, 'terminal polling never auto-opens again');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsPath, 'utf8')).providers, {});
  noLeaks(f);
});

scenario('dynamic SDK subscription follows the same chooser path and select-to-device flow without another provider list', async t => {
  const f = await boot(t, { control: { scenario: 'method' } });
  const card = await pickOAuth(f, 'extension-subscription');
  await until(() => card.querySelectorAll('.pm-oauth-choices .btn').length === 2, 'actual SDK method selection');
  assert.equal(card.querySelector('.provider-auth'), null);
  assert.equal(card.querySelectorAll('.pm-oauth-answer input').length, 0);
  const device = [...card.querySelectorAll('.pm-oauth-choices .btn')].find(button => /device/u.test(button.textContent));
  assert.ok(device); device.click();
  await until(() => card.querySelector('.pm-oauth-code')?.textContent === 'TEST-ONLY', 'device code');
  assert.equal(card.querySelector('.pm-oauth-device').hidden, false);
  assert.equal(card.querySelector('.pm-oauth-prompt').hidden, true);
  assert.equal(f.controller.snapshot().flow.providerId, 'extension-subscription');
  f.patchControl({ release: true });
  await until(() => !f.doc.querySelector('.pm-oauth-dialog'), 'device credential confirmed');
  assert.equal((await f.settled()).flow.state, 'success');
  noLeaks(f);
});

scenario('uncommitted SDK completion never calls authenticated; explicit retry succeeds only after native readback and keeps pending synchronization', async t => {
  const f = await boot(t, { control: { scenario: 'no-commit' } });
  const authenticated = [], readbacks = [];
  const handle = f.login({ providerId: 'openai', providerName: 'ChatGPT',
    onAuthenticated: event => authenticated.push(plain(event)), onReadback: event => readbacks.push(plain(event)), pollInterval: 20 });
  await until(() => readbacks.some(event => event.state === 'failed'), 'unconfirmed terminal readback');
  assert.equal(authenticated.length, 0);
  assert.equal(f.doc.querySelector('.pm-oauth-actions button:not([hidden])').disabled, false);
  assert.ok(f.doc.querySelector('.pm-oauth-dialog'), 'failure keeps recoverable dialog');
  f.patchControl({ scenario: 'manual' });
  await handle.retry();
  await until(() => f.doc.querySelector('.pm-oauth-answer input'), 'retry manual prompt');
  answer(f);
  const ended = await handle.finished;
  assert.equal(ended.state, 'success');
  assert.equal(ended.readbackFresh, true); assert.equal(ended.snapshot.readbackFresh, true);
  assert.equal(authenticated.length, 1);
  assert.equal(authenticated[0].providerId, 'openai');
  assert.equal(authenticated[0].operation, 'login');
  assert.equal(authenticated[0].snapshot.sync.state, 'pending');
  assert.deepEqual(readbacks.map(event => event.state), ['failed', 'success']);
  assert.equal(new Set(readbacks.map(event => event.flowId)).size, 2);
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('Escape cancels actual native flow, discards stale prompt, restores trigger focus and never reports authentication', async t => {
  const f = await boot(t, { control: { scenario: 'manual' } });
  const trigger = f.doc.getElementById('navGlobalMore'); trigger.focus();
  const authenticated = [], readbacks = [];
  const handle = f.login({ providerId: 'openai', providerName: 'ChatGPT', pollInterval: 20,
    onAuthenticated: event => authenticated.push(event), onReadback: event => readbacks.push(event) });
  await until(() => f.doc.querySelector('.pm-oauth-answer input'), 'native manual prompt');
  const old = f.controller.snapshot().flow;
  f.doc.dispatchEvent(new f.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const ended = await handle.finished;
  await f.settled();
  assert.equal(ended.state, 'cancelled');
  assert.equal(authenticated.length, 0);
  assert.deepEqual(readbacks.map(event => event.state), ['cancelled']);
  assert.equal(f.doc.getElementById('modal').hidden, true);
  assert.equal(f.doc.activeElement, trigger);
  assert.equal((await f.window.respondProviderAuth(old.id, old.prompt.id, 'late-code')).code, 'stale');
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
  noLeaks(f);
});

scenario('replacing an active OAuth modal with the real service chooser cancels only old native work and cannot close the replacement', async t => {
  const f = await boot(t, { control: { scenario: 'browser' } });
  const authenticated = [];
  const handle = f.login({ providerId: 'openai', providerName: 'ChatGPT', pollInterval: 20,
    onAuthenticated: event => authenticated.push(event) });
  await f.state('waiting-browser');
  await f.window.openAddProvider({ snapshot: f.window.JSON.parse(JSON.stringify((await f.request('/api/provider-management')).body)) });
  await handle.finished; await f.settled();
  const chooser = f.doc.querySelector('.pm-chooser');
  assert.ok(chooser);
  f.patchControl({ release: true }); await tick();
  assert.equal(f.doc.getElementById('modal').hidden, false);
  assert.equal(chooser.isConnected, true);
  assert.equal(authenticated.length, 0);
  assert.equal(f.controller.snapshot().flow.state, 'cancelled');
  assert.equal(f.sdkEvents().filter(event => event.kind === 'stored').length, 0);
  noLeaks(f);
});

for (const entry of [
  { id: 'ordinary-oauth', category: 'oauth-account', isSubscription: false },
  { id: 'unknown-classification-oauth', category: 'oauth', isSubscription: null },
]) scenario(`dynamic ${entry.category} method is selectable without a fake subscription claim and starts only the target native OAuth`, async t => {
  const f = await boot(t, { control: { scenario: 'manual' } });
  const snapshot = (await f.request('/api/provider-management')).body;
  const item = snapshot.catalog.find(value => value.providerId === entry.id && value.authMode === 'oauth');
  assert.ok(item); assert.equal(item.category, entry.category);
  assert.equal(snapshot.auth.providers.find(value => value.providerId === entry.id).methods.find(value => value.type === 'oauth').isSubscription, entry.isSubscription);
  assert.equal(snapshot.catalog.some(value => value.providerId === 'misleading-key-only' && value.authMode === 'oauth'), false);
  await f.window.openAddProvider({ snapshot: f.window.JSON.parse(JSON.stringify(snapshot)) });
  const tile = f.doc.querySelector(`.pm-service-tile[data-service-id="${item.id}"]`);
  assert.ok(tile); assert.equal(tile.getAttribute('aria-disabled'), 'false');
  assert.equal(tile.dataset.serviceCategory, entry.category);
  assert.equal(/订阅账户|provider subscription|subscription account/iu.test(tile.textContent), false, 'ordinary or unknown classification stays neutral');
  assert.equal(f.sdkEvents().some(event => event.kind === 'login'), false, 'querying/rendering the selector does not start authentication');
  tile.click(); await until(() => f.doc.querySelector('.pm-oauth-answer input'), 'dynamic public OAuth prompt');
  assert.equal(f.controller.snapshot().flow.providerId, entry.id);
  assert.equal(f.doc.querySelector('.provider-auth'), null);
  answer(f, 'fixture-only-dynamic-oauth-code');
  await until(() => !f.doc.querySelector('.pm-oauth-dialog'), 'native readback confirms dynamic OAuth');
  assert.equal((await f.settled()).flow.state, 'success');
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'login').map(event => event.providerId), [entry.id]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsPath, 'utf8')).providers, {});
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('mixed OAuth and API-key provider keeps its API-key tile on the existing configuration path without starting login', async t => {
  const f = await boot(t);
  const snapshot = (await f.request('/api/provider-management')).body;
  const oauthItem = snapshot.catalog.find(item => item.providerId === 'openai' && item.authMode === 'oauth');
  // Static API catalog identities use id; providerId belongs to runtime OAuth entries.
  const apiItem = snapshot.catalog.find(item => item.id === 'openai' && item.authMode !== 'oauth' && item.connection);
  assert.ok(oauthItem); assert.ok(apiItem); assert.notEqual(oauthItem.id, apiItem.id);
  await f.window.openAddProvider({ snapshot: f.window.JSON.parse(JSON.stringify(snapshot)) });
  const tile = f.doc.querySelector(`.pm-service-tile[data-service-id="${apiItem.id}"]`);
  assert.ok(tile); tile.click();
  await until(() => f.doc.querySelector('.pm-connection-fields [aria-label="Base URL"]'), 'mixed provider API-key configuration');
  assert.equal(f.doc.querySelector('[aria-label="服务名称"]').value, apiItem.name);
  assert.equal(f.doc.querySelector('[aria-label="Base URL"]').value, apiItem.connection.baseUrl);
  assert.match(f.doc.querySelector('.pm-connection-fields .ds-picker-trigger').textContent, /OpenAI Responses/u);
  assert.equal(f.doc.querySelector('.pm-connection-fields .pm-env-input'), null, 'references are optional advanced settings');
  f.doc.querySelector('.pm-advanced-entry').click();
  assert.equal(f.doc.querySelector('[data-advanced-field="providerId"]').value, 'openai-api', 'the API service uses a separate slot from native OAuth');
  assert.equal(f.doc.querySelector('[data-advanced-field="envReference"]').value, '', 'manual key setup does not assume an environment credential');
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  assert.equal(f.requests.some(call => call.route === '/api/provider-auth/login'), false);
  assert.equal(f.sdkEvents().some(event => event.kind === 'login'), false);
  assert.equal(f.doc.querySelector('#modalCard input[type="password"]'), null);
  noLeaks(f);
});

scenario('API-key service chooser still opens configuration fields, not native OAuth or an insecure raw-key input', async t => {
  const f = await boot(t);
  await f.window.openAddProvider({ snapshot: f.window.JSON.parse(JSON.stringify((await f.request('/api/provider-management')).body)) });
  const tile = f.doc.querySelector('.pm-service-tile[data-service-id="deepseek"]');
  assert.ok(tile); tile.click();
  await until(() => f.doc.querySelector('.pm-connection-fields [aria-label="Base URL"]'), 'existing API key configuration form');
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  assert.equal(f.doc.querySelector('[aria-label="服务名称"]').value, 'DeepSeek');
  assert.equal(f.doc.querySelector('[aria-label="Base URL"]').value, 'https://api.deepseek.com');
  assert.match(f.doc.querySelector('.pm-connection-fields .ds-picker-trigger').textContent, /OpenAI Chat Completions/u);
  assert.equal(f.doc.querySelector('.pm-connection-fields .pm-env-input'), null, 'references are optional advanced settings');
  f.doc.querySelector('.pm-advanced-entry').click();
  assert.equal(f.doc.querySelector('[data-advanced-field="providerId"]').value, 'deepseek-api');
  assert.equal(f.doc.querySelector('[data-advanced-field="envReference"]').value, '', 'manual key setup does not assume an environment credential');
  assert.equal(f.doc.querySelector('#modalCard input[type="password"]'), null);
  assert.equal(f.requests.some(call => call.route === '/api/provider-auth/login'), false);
  assert.equal(f.sdkEvents().filter(event => event.kind === 'login').length, 0);
  noLeaks(f);
});

for (const operation of ['login', 'logout']) for (const fault of [
  'fresh-false', 'fresh-missing', 'read-error', 'foreign-provider', 'foreign-operation',
  'foreign-flow', 'foreign-generation', 'older-revision', 'contrary-slot', 'unknown-slot', 'only-foreign-slot',
]) scenario(`${operation} refuses ${fault} in its dedicated terminal GET despite actual backend success and never replays the native write`, async t => {
  const f = await boot(t, { credentials: nativeCredentials(), control: { scenario: 'manual' } });
  const readbacks = [], authenticated = [], probe = terminalReadFault(fault, operation);
  f.setResponseTransform(probe.transform);
  const options = { providerId: 'openai', providerName: 'ChatGPT', pollInterval: 20,
    onReadback: event => readbacks.push(plain(event)), onAuthenticated: event => authenticated.push(plain(event)) };
  const handle = operation === 'login' ? f.login(options) : f.logout(options);
  if (operation === 'login') {
    await until(() => f.doc.querySelector('.pm-oauth-answer input'), 'native prompt before terminal protocol fault');
    answer(f, 'fixture-only-terminal-read-code');
  }
  await until(() => readbacks.some(event => event.state === 'unconfirmed'), 'terminal read explicitly unconfirmed');
  const event = readbacks.find(item => item.state === 'unconfirmed');
  assert.equal(event.providerId, 'openai'); assert.equal(event.operation, operation);
  assert.equal(event.readbackFresh, false); assert.equal(authenticated.length, 0);
  assert.equal(readbacks.some(item => item.state === 'success'), false);
  assert.ok(probe.reads >= 2 && probe.altered >= 1, 'actual terminal observation is followed by the faulted confirmation GET');
  const actual = await f.settled();
  assert.equal(actual.flow.state, 'success'); assert.equal(actual.readbackFresh, true, 'wire corruption is not misreported as a backend failure');
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), operation === 'login');
  if (operation === 'login') {
    assert.ok(f.doc.querySelector('.pm-oauth-dialog'), 'unconfirmed login remains recoverable rather than showing success');
    await handle.close();
  }
  const ended = await handle.finished;
  assert.equal(ended.state, 'unconfirmed'); assert.equal(ended.readbackFresh, false);
  assert.deepEqual(f.sdkEvents().filter(item => ['login', 'logout'].includes(item.kind)).map(item => item.kind), [operation]);
  assert.deepEqual(f.runtimeCalls, []); await f.waitFetches(); noLeaks(f);
});

for (const fault of [
  'none', 'management-fresh-false', 'management-fresh-missing', 'management-read-error',
  'management-still-stored', 'management-unknown', 'management-only-foreign-absent',
  'auth-fresh-false', 'auth-fresh-missing', 'auth-read-error',
]) scenario(`account logout ${fault} accepts success only when the real session and separate same-provider management absence are both fresh`, async t => {
  const f = await boot(t, { credentials: nativeCredentials() });
  const initial = f.window.JSON.parse(JSON.stringify((await f.request('/api/provider-management')).body));
  const service = initial.services.find(item => item.providerId === 'openai');
  assert.ok(service); assert.equal(initial.readbackFresh, true); assert.equal(initial.auth.readbackFresh, true);
  const modelsBefore = fs.readFileSync(f.modelsPath), other = plain(f.readCredentials().deepseek), readbacks = [];
  const authProbe = fault.startsWith('auth-') ? terminalReadFault(fault.slice(5), 'logout') : null;
  let managementReads = 0;
  f.setResponseTransform((reply, request) => {
    if (authProbe && request.route === '/api/provider-auth') return authProbe.transform(reply, request);
    if (request.method !== 'GET' || request.route !== '/api/provider-management') return reply;
    managementReads++;
    if (fault === 'management-read-error') throw Error('fixture_management_read_unavailable');
    const value = reply.body;
    if (fault === 'management-fresh-false') value.readbackFresh = false;
    if (fault === 'management-fresh-missing') delete value.readbackFresh;
    if (['management-still-stored', 'management-unknown'].includes(fault)) {
      // Reuse an actual account row shape to represent a stale/unknown read;
      // never construct a second fictional management DTO or paint the DOM.
      value.services = value.services.filter(item => item.providerId !== 'openai');
      value.services.push({ ...plain(service), authentication: {
        credentialStored: fault === 'management-still-stored' ? true : null,
        configured: fault === 'management-still-stored' ? true : null, remoteVerified: null,
      } });
    }
    if (fault === 'management-only-foreign-absent') {
      value.services = value.services.filter(item => item.providerId !== 'openai');
      value.auth.providers = value.auth.providers.filter(item => item.providerId !== 'openai').map(item => item.providerId === 'deepseek'
        ? { ...item, credentialStored: false, authConfigured: false } : item);
    }
    return reply;
  });
  f.account({ snapshot: initial, service,
    startLogout: options => f.logout({ ...options, pollInterval: 20 }),
    onReadback: event => readbacks.push(plain(event)) });
  const card = f.doc.querySelector('.pm-account-dialog'); assert.ok(card);
  card.querySelector('[data-account-action="logout"]').click();
  await until(() => !f.doc.getElementById('confirmLayer').hidden, 'actual account confirmation before independent read');
  f.doc.getElementById('confirmCard').querySelector('.btn.danger').click();
  await until(() => readbacks.length > 0, 'account event after session and management reads');
  const event = readbacks.at(-1), success = fault === 'none';
  assert.equal(event.providerId, 'openai'); assert.equal(event.operation, 'logout');
  assert.equal(event.state, success ? 'success' : 'unconfirmed');
  assert.equal(card.querySelector('.pm-account-status').classList.contains('is-success'), success);
  assert.equal(managementReads, 1, 'one distinct management GET corroborates the session outcome');
  if (success) {
    assert.equal(event.readbackFresh, true);
    assert.equal(card.querySelector('[data-account-credential]').dataset.accountCredential, 'absent', 'same-provider auth descriptor may confirm absence when the native row disappears');
  } else if (authProbe || fault.startsWith('management-fresh-') || fault === 'management-read-error') {
    assert.equal(event.readbackFresh, false);
  }
  if (authProbe) assert.ok(authProbe.altered > 0, 'session failure was injected into its real dedicated terminal GET');
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false, 'uncertain feedback never pretends the actual logout rolled back');
  assert.deepEqual(f.readCredentials().deepseek, other); assert.deepEqual(fs.readFileSync(f.modelsPath), modelsBefore);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null); assert.equal(card.isConnected, true);
  assert.deepEqual(f.sdkEvents().filter(item => ['login', 'logout'].includes(item.kind)).map(item => item.kind), ['logout']);
  assert.deepEqual(f.runtimeCalls, []); await f.waitFetches(); noLeaks(f);
});

scenario('logout sibling confirms target-slot removal through production API and worker without login modal or authenticated callback', async t => {
  const f = await boot(t, { credentials: {
    openai: { type: 'oauth', access: SECRET, refresh: SECRET, expires: 4_102_444_800_000 },
    deepseek: { type: 'api_key', key: SECRET },
  } });
  const other = f.readCredentials().deepseek, modelsBefore = fs.readFileSync(f.modelsPath);
  let authenticated = 0;
  const readbacks = [];
  const handle = f.logout({ providerId: 'openai', pollInterval: 20,
    onAuthenticated: () => { authenticated++; }, onReadback: value => readbacks.push(plain(value)) });
  const ended = await handle.finished;
  await f.settled(); await f.waitFetches();
  assert.equal(ended.operation, 'logout'); assert.equal(ended.state, 'success');
  assert.equal(ended.readbackFresh, true); assert.equal(ended.snapshot.readbackFresh, true);
  assert.equal(ended.providerId, 'openai'); assert.ok(ended.flowId);
  assert.equal(ended.snapshot.providers.find(row => row.providerId === 'openai').credentialStored, false);
  assert.equal(ended.snapshot.sync.state, 'pending');
  assert.equal(readbacks.length, 1); assert.equal(authenticated, 0);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  assert.equal(f.doc.getElementById('modal').hidden, true);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
  assert.deepEqual(f.readCredentials().deepseek, other);
  assert.deepEqual(fs.readFileSync(f.modelsPath), modelsBefore);
  const snapshot = (await f.request('/api/provider-management')).body;
  assert.equal(snapshot.readbackFresh, true); assert.equal(snapshot.auth.readbackFresh, true);
  assert.equal(snapshot.auth.providers.find(item => item.providerId === 'openai').credentialStored, false);
  assert.equal(snapshot.services.some(service => service.source === 'native-oauth' && service.providerId === 'openai'), false);
  assert.deepEqual(f.sdkEvents().filter(event => ['login', 'logout'].includes(event.kind)).map(event => event.kind), ['logout']);
  assert.equal(f.requests.filter(call => call.route === '/api/provider-auth/logout').length, 1);
  assert.equal(f.requests.some(call => call.hasOwner), false);
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('logout sibling observes a foreign active login as busy and never takes over or cancels it', async t => {
  const f = await boot(t, { control: { scenario: 'manual' }, credentials: {
    openai: { type: 'oauth', access: SECRET, refresh: SECRET, expires: 4_102_444_800_000 },
  } });
  await f.request('/api/provider-auth/login', { method: 'POST', body: { providerId: 'extension-subscription', authType: 'oauth' } });
  const original = (await f.state('waiting-input')).flow;
  const ended = await f.logout({ providerId: 'openai', pollInterval: 20 }).finished;
  assert.equal(ended.state, 'unconfirmed'); assert.equal(ended.operation, 'logout');
  assert.equal(f.controller.snapshot().flow.id, original.id);
  assert.equal(f.controller.snapshot().flow.state, 'waiting-input');
  assert.equal(f.requests.some(call => /\/(?:logout|cancel)$/u.test(call.route)), false);
  assert.equal(f.sdkEvents().some(event => event.kind === 'logout'), false);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), true);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  noLeaks(f);
});

scenario('logout failure preserves native account and reports a real nonlogin terminal result, never a green authentication event', async t => {
  const f = await boot(t, { control: { logoutFails: true }, credentials: {
    openai: { type: 'oauth', access: SECRET, refresh: SECRET, expires: 4_102_444_800_000 },
  } });
  let authenticated = 0;
  const readbacks = [];
  const ended = await f.logout({ providerId: 'openai', pollInterval: 20,
    onAuthenticated: () => { authenticated++; }, onReadback: value => readbacks.push(plain(value)) }).finished;
  assert.equal(ended.operation, 'logout'); assert.equal(ended.state, 'failed');
  assert.equal(ended.snapshot.flow.errorCode, 'native-auth-failed');
  assert.equal(readbacks.length, 1); assert.equal(authenticated, 0);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), true);
  const snapshot = (await f.request('/api/provider-management')).body;
  assert.equal(snapshot.services.find(service => service.providerId === 'openai').authentication.credentialStored, true);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('real settings legacy destination mounts the single provider page and native account metadata saves without a fabricated configuration or credential mutation', async t => {
  const f = await boot(t, { credentials: nativeCredentials() });
  const credentialsBefore = fs.readFileSync(f.authPath), configBefore = JSON.parse(fs.readFileSync(f.modelsPath, 'utf8'));
  assert.equal(f.window.resolveSettingsDestination('navProviderAuth'), 'navProviders');
  assert.equal(f.doc.getElementById('navProviderAuth'), null, 'old duplicate navigation item is removed');
  await managementPage(f, { legacyDestination: true });
  assert.equal(f.doc.getElementById('navProviders').getAttribute('aria-current'), 'page');
  assert.equal(f.doc.querySelector('.pm-settings-page .settings-page-title').textContent, '模型供应商');
  assert.equal(f.doc.querySelector('.provider-auth'), null);
  const card = await accountFromRow(f);
  assert.equal(f.doc.querySelectorAll('.pm-account-dialog').length, 1);
  assert.equal(card.querySelector('[data-account-credential]').dataset.accountCredential, 'stored');
  assert.equal(card.querySelector('[data-account-action="edit-models"]'), null, 'native-only account does not invent connection/model configuration');
  const name = card.querySelector('[data-account-name]');
  name.value = 'Native display name / 很长的本机订阅账户显示名称';
  name.dispatchEvent(new f.window.Event('input', { bubbles: true }));
  card.querySelector('[data-account-enabled]').click();
  card.querySelector('[data-account-action="save"]').click();
  // Fresh native projection inherits selection (selectedModelIds=null). Respect
  // the existing explicit-selection confirmation rather than bypassing it.
  await until(() => !f.doc.getElementById('confirmLayer').hidden, 'inherited selection confirmation');
  assert.equal(f.doc.getElementById('ui4ConfirmTitle').textContent, '固定当前模型选择？');
  assert.equal(f.requests.some(call => call.route === '/api/provider-management/drafts'), false);
  f.doc.getElementById('confirmCard').querySelector('.btn.primary').click();
  await until(() => !f.doc.querySelector('.pm-account-dialog'), 'confirmed metadata save closes the editor');
  await f.waitFetches();
  const snapshot = (await f.request('/api/provider-management')).body;
  const service = snapshot.services.find(item => item.providerId === 'openai');
  assert.equal(service.displayName, 'Native display name / 很长的本机订阅账户显示名称');
  assert.equal(service.enabled, false); assert.equal(service.source, 'native-oauth');
  assert.equal(service.connection, null); assert.deepEqual(service.models, []);
  assert.deepEqual(fs.readFileSync(f.authPath), credentialsBefore);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsPath, 'utf8')), configBefore);
  const receipt = f.responses.filter(item => item.serviceId === 'openai' && item.saved === true).at(-1);
  assert.ok(receipt); assert.equal(receipt.sync.state, 'idle');
  assert.equal(f.requests.filter(call => call.route === '/api/provider-management/commit').length, 1);
  assert.equal(f.sdkEvents().some(event => ['login', 'logout'].includes(event.kind)), false);
  assert.deepEqual(f.runtimeCalls, []);
  assert.ok(f.doc.querySelector('.pm-settings-page'), 'independent settings page survives account modal lifetime');
  noLeaks(f);
});

scenario('account relogin replaces only its modal with a targeted native flow and fresh success never claims runtime or remote verification', async t => {
  const f = await boot(t, { credentials: nativeCredentials(), control: { scenario: 'manual' } });
  await managementPage(f); const card = await accountFromRow(f);
  card.querySelector('[data-account-action="login"]').click();
  await until(() => f.doc.querySelector('.pm-oauth-answer input'), 'account-targeted public manual prompt');
  assert.equal(f.doc.querySelector('.pm-account-dialog'), null);
  assert.ok(f.doc.querySelector('.pm-settings-page'));
  assert.equal(f.controller.snapshot().flow.providerId, 'openai');
  assert.equal(f.controller.snapshot().flow.operation, 'login');
  assert.equal(f.doc.querySelector('.provider-auth'), null);
  assert.equal(f.doc.querySelector('.pm-oauth-answer button').disabled, true);
  answer(f, 'fixture-only-account-relogin-code');
  await until(() => !f.doc.querySelector('.pm-oauth-dialog'), 'fresh credential confirmation');
  assert.equal((await f.settled()).flow.state, 'success'); await f.waitFetches();
  const snapshot = (await f.request('/api/provider-management')).body;
  const service = snapshot.services.find(item => item.providerId === 'openai');
  assert.equal(snapshot.readbackFresh, true); assert.equal(snapshot.auth.readbackFresh, true);
  assert.equal(service.authentication.credentialStored, true);
  assert.equal(service.authentication.remoteVerified, null);
  assert.equal(snapshot.sync.state, 'pending');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.modelsPath, 'utf8')).providers, {});
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'login').map(event => event.providerId), ['openai']);
  assert.deepEqual(f.runtimeCalls, []);
  noLeaks(f);
});

scenario('account refresh preserves unknown facts and native logout confirmation cancels safely before a provider-local failure then success', async (t, evidence) => {
  const f = await boot(t, { credentials: nativeCredentials(), control: { logoutFails: true } });
  const other = plain(f.readCredentials().deepseek), modelsBefore = fs.readFileSync(f.modelsPath);
  await managementPage(f); let card = await accountFromRow(f);
  f.patchControl({ unknown: ['openai'] }); card.querySelector('[data-account-action="refresh"]').click();
  await until(() => card.querySelector('[data-account-credential]')?.dataset.accountCredential === 'unknown', 'unknown native credential fact');
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), true, 'unknown does not delete the native slot');
  f.patchControl({ unknown: [] });
  await until(() => !card.querySelector('[data-account-action="refresh"]').disabled, 'refresh controls released');
  card.querySelector('[data-account-action="refresh"]').click();
  await until(() => card.querySelector('[data-account-credential]')?.dataset.accountCredential === 'stored', 'fresh stored fact restored');
  await until(() => !card.querySelector('[data-account-action="logout"]').disabled, 'account actions ready');
  card.querySelector('[data-account-action="logout"]').click();
  await until(() => !f.doc.getElementById('confirmLayer').hidden, 'real logout confirmation');
  f.doc.getElementById('confirmCard').querySelector('.modal-actions .btn:not(.danger)').click();
  await until(() => !card.querySelector('[data-account-action="logout"]').disabled, 'cancel releases account controls');
  assert.equal(f.sdkEvents().some(event => event.kind === 'logout'), false);
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), true);
  card.querySelector('[data-account-action="logout"]').click();
  await until(() => !f.doc.getElementById('confirmLayer').hidden, 'second provider-local logout confirmation');
  f.doc.getElementById('confirmCard').querySelector('.btn.danger').click();
  await until(() => card.querySelector('.pm-account-status')?.textContent === '退出未完成；请刷新本机状态后重试。', 'real failed logout feedback');
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), true);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null, 'logout stays embedded in account editor');
  f.patchControl({ logoutFails: false });
  const previous = f.controller.snapshot().flow;
  const started = performance.now(), upperBoundMs = 30000;
  const trace = [], phases = [];
  evidence.retryConfirmation = { upperBoundMs, phases, trace };
  const flowKey = flow => sha256(JSON.stringify([flow.id, flow.providerId, flow.operation, flow.generation]));
  // Observe actual replies without changing them. One mutation needs a terminal
  // observation, a dedicated auth GET and a separate management confirmation.
  f.setResponseTransform((reply, request) => {
    if (request.method === 'GET' && ['/api/provider-auth', '/api/provider-management'].includes(request.route)) {
      const value = reply.body;
      trace.push({ elapsedMs: Math.round(performance.now() - started), route: request.route, status: reply.status,
        flowKey: value.flow ? flowKey(value.flow) : null, state: value.flow?.state || null, revision: value.flow?.revision ?? null,
        readbackFresh: value.readbackFresh === true, nestedFresh: value.auth?.readbackFresh === true,
        targetStored: (Array.isArray(value.providers) ? value.providers : value.auth?.providers)?.find(item => item.providerId === 'openai')?.credentialStored ?? null,
        authGetsIssued: f.requests.filter(call => call.method === 'GET' && call.route === '/api/provider-auth').length });
    }
    return reply;
  });
  async function phase(name, predicate) {
    const begin = performance.now(), remaining = upperBoundMs - (begin - started);
    let passed = false;
    try { if (remaining <= 0) throw Error('logout confirmation total deadline');
      await until(predicate, name, Math.min(15000, remaining)); passed = true;
    } finally { phases.push({ name, passed, durationMs: Math.round(performance.now() - begin), elapsedMs: Math.round(performance.now() - started) }); }
  }
  card.querySelector('[data-account-action="logout"]').click();
  await phase('retry logout confirmation', () => !f.doc.getElementById('confirmLayer').hidden);
  f.doc.getElementById('confirmCard').querySelector('.btn.danger').click();
  await phase('retry binds a new target flow', () => {
    const flow = f.controller.snapshot().flow;
    return flow?.id !== previous.id && flow?.providerId === 'openai' && flow.operation === 'logout' && flow.generation > previous.generation;
  });
  const targetKey = flowKey(f.controller.snapshot().flow);
  await phase('new backend flow terminal and fresh', () => {
    const value = f.controller.snapshot();
    return !f.controller.inFlight() && value.flow && flowKey(value.flow) === targetKey && value.flow.state === 'success' && value.readbackFresh === true;
  });
  await f.settled();
  const terminalReplies = () => trace.filter(item => item.route === '/api/provider-auth' && item.flowKey === targetKey && item.state === 'success');
  await phase('dedicated terminal GET issued', () => terminalReplies().length > 0
    && f.requests.filter(call => call.method === 'GET' && call.route === '/api/provider-auth').length > terminalReplies()[0].authGetsIssued);
  await phase('dedicated terminal GET completed and absent', () => terminalReplies().length >= 2
    && terminalReplies().slice(0, 2).every(item => item.status === 200 && item.readbackFresh && item.targetStored === false)
    && terminalReplies()[0].revision === terminalReplies()[1].revision);
  await phase('independent management GET fresh and absent', () => trace.some(item => item.route === '/api/provider-management'
    && item.elapsedMs >= terminalReplies()[1].elapsedMs && item.status === 200 && item.readbackFresh && item.nestedFresh && item.targetStored === false));
  await phase('backend-confirmed logout feedback', () => card.querySelector('.pm-account-status')?.textContent === '已确认退出此供应商的本机登录。');
  evidence.retryConfirmation.elapsedMs = Math.round(performance.now() - started);
  await f.waitFetches();
  assert.equal(Object.hasOwn(f.readCredentials(), 'openai'), false);
  assert.deepEqual(f.readCredentials().deepseek, other);
  assert.deepEqual(fs.readFileSync(f.modelsPath), modelsBefore);
  assert.equal(f.doc.querySelector('.pm-oauth-dialog'), null);
  assert.deepEqual(f.sdkEvents().filter(event => event.kind === 'logout').map(event => event.providerId), ['openai', 'openai']);
  assert.deepEqual(f.runtimeCalls, []);
  assert.equal(f.requests.filter(call => call.route === '/api/provider-auth/logout').some(call => call.hasOwner), false);
  card.querySelector('[data-account-action="close"]').click();
  await until(() => !f.doc.querySelector('.pm-account-dialog'), 'account close preserves settings page');
  assert.ok(f.doc.querySelector('.pm-settings-page'));
  noLeaks(f);
});

after(() => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-ui-results-'));
  const sourceAfter = sourceIdentity();
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({
    evidence: 'production UI/API callers in jsdom + real HTTP/controller/worker; fake SDK',
    sourceBefore, sourceAfter, sourceStable: sourceBefore.digest === sourceAfter.digest,
    node: process.version, assertions, results,
    limitations: ['not CSS/layout evidence', 'not complete canonical', 'not real OAuth/Pi/model', 'not Electron qualification'],
  }, null, 2) + '\n');
  console.log(`provider-auth-rebuild UI: ${assertions} assertions; evidence ${output}`);
});
