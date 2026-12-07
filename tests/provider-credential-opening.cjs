'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { test } = require('node:test');
const { createProviderCredentialDesktop } = require('../electron/provider-credentials.cjs');

const request = { draftId: 'fixture-draft', draftRevision: 1, action: 'set' };

async function fixture(t) {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const windows = new Set();
  let peak = 0;
  class Window extends EventEmitter {
    constructor() {
      super();
      windows.add(this);
      peak = Math.max(peak, windows.size);
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: 'https://fixture.invalid/' },
        getURL: () => this.webContents.mainFrame.url,
        setWindowOpenHandler() {},
        loadURL: async url => { this.webContents.mainFrame.url = url; },
        send() {},
      });
    }
    static getAllWindows() { return [...windows]; }
    isDestroyed() { return !windows.has(this); }
    destroy() { windows.delete(this); this.emit('closed'); }
    focus() {}
    getContentBounds() { return { width: 800 }; }
  }
  const main = new Window();
  const handlers = new Map();
  const session = { fromPartition: () => ({
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {},
    protocol: { handle() {} },
  }) };
  function backend() {
    const draft = { ...request, providerId: 'fixture', connectionRevision: 1, expires: Infinity,
      connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' } };
    const sdk = { qualified: async () => true,
      inspect: async () => ({ present: false, type: null }),
      disposeDraft: async () => {} };
    const bridge = createProviderCredentialBridge({ sdk, draftLookup: () => draft, nativePersistence: () => true, enabled: true });
    const child = new EventEmitter();
    child.connected = true;
    t.after(() => { child.connected = false; child.emit('disconnect'); });
    const calls = [];
    child.send = ({ id, ...frame }, callback) => {
      const result = bridge.handle(frame);
      calls.push({ frame, result, reply: async () => {
        const response = await result;
        child.emit('message', { type: frame.type, id, ...response });
        return response;
      } });
      if (frame.action === 'cancel') void calls.at(-1).reply();
      callback(null);
    };
    t.after(() => bridge.dispose());
    return { child, bridge, sdk, calls };
  }
  let current = backend();
  const desktop = createProviderCredentialDesktop({
    BrowserWindow: Window, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn),
      removeHandler: channel => handlers.delete(channel) },
    protocol: { handle() {} }, session, getMainWindow: () => main, getBackend: () => current.child,
    isDesktopQualified: () => true,
  });
  t.after(() => desktop.dispose());
  const invoke = (action, payload) => handlers.get(`pi-gui:provider-credential-${action}`)({
    sender: main.webContents, senderFrame: main.webContents.mainFrame,
  }, payload);
  return {
    open: () => invoke('open', request),
    status: () => invoke('status'),
    cancel: () => invoke('cancel'),
    get backend() { return current; },
    get peak() { return peak - 1; },
    get sheets() { return [...windows].filter(window => window !== main); },
    destroyMain: () => main.destroy(),
    restart() {
      const previous = current;
      current = backend();
      desktop.resetHandshake('fixture_restart');
      return previous;
    },
  };
}

async function replyTo(backend, action) {
  await nextTurn();
  const call = backend.calls.findLast(item => item.frame.action === action);
  assert.ok(call, `expected ${action} on the selected backend`);
  return call.reply();
}

test('FIX-09: cancel during handshake discards late capability without preparing', async t => {
  const f = await fixture(t);
  const pending = f.open();
  assert.equal(f.cancel().ok, true);
  await replyTo(f.backend, 'capability');
  // Complete prepare if an unfixed controller wrongly sends it so the test stays bounded.
  await nextTurn();
  await f.backend.calls.find(call => call.frame.action === 'prepare')?.reply();
  assert.equal((await pending).ok, false);
  assert.deepEqual(f.backend.calls.map(call => call.frame.action), ['capability']);
  assert.equal(f.peak, 0);
  assert.equal(f.backend.child.listenerCount('message'), 0);
});

test('FIX-09: cancelled prepare cannot reopen or clear the next opening', async t => {
  const f = await fixture(t);
  const old = f.open();
  await replyTo(f.backend, 'capability');
  await nextTurn();
  const oldPrepare = f.backend.calls.at(-1);
  assert.equal(oldPrepare.frame.action, 'prepare');
  assert.equal((await oldPrepare.result).ok, true, 'a backend nonce already exists');
  assert.equal(f.cancel().ok, true);
  const next = f.open();
  await oldPrepare.reply();
  assert.equal((await old).ok, false);
  assert.equal(f.peak, 0);
  assert.equal((await f.open()).code, 'busy', 'the old finally cannot unlock the new opening');
  const newPrepare = f.backend.calls.at(-1);
  assert.equal(newPrepare.frame.action, 'prepare');
  assert.notEqual(newPrepare, oldPrepare);
  assert.equal((await newPrepare.result).ok, true);
  assert.equal(f.backend.bridge.activeFlows, 1, 'only the new nonce survives');
  await newPrepare.reply();
  assert.equal((await next).ok, true);
  assert.equal(f.peak, 1);
  f.sheets[0].destroy();
  assert.equal(f.backend.bridge.activeFlows, 0, 'window destruction invalidates its nonce');
});

test('FIX-09: cancel and backend restart cannot install the old handshake', async t => {
  const f = await fixture(t);
  const old = f.open();
  const oldBackend = f.restart();
  assert.equal(f.cancel().ok, true);
  const next = f.open();
  await replyTo(oldBackend, 'capability');
  await nextTurn();
  await oldBackend.calls.find(call => call.frame.action === 'prepare')?.reply();
  assert.equal((await Promise.race([old, nextTurn({ ok: 'pending' })])).ok, false);
  assert.equal((await f.open()).code, 'busy');
  await replyTo(f.backend, 'capability');
  const prepared = await replyTo(f.backend, 'prepare');
  assert.equal(prepared.ok, true);
  assert.equal((await next).ok, true);
  assert.equal(f.peak, 1);
  assert.equal(oldBackend.bridge.activeFlows, 0);
  assert.equal(oldBackend.child.listenerCount('message'), 0);
});

test('FIX-09: prepare timeout while backend inspect is pending leaves no usable nonce', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inspect = Promise.withResolvers();
  f.backend.sdk.inspect = () => inspect.promise;
  const pending = f.open();
  await replyTo(f.backend, 'capability');
  await nextTurn();
  const prepare = f.backend.calls.at(-1);
  assert.equal(prepare.frame.action, 'prepare');
  t.mock.timers.tick(25_000);
  assert.equal((await pending).code, 'backend_timeout');
  inspect.resolve({ present: false, type: null });
  await prepare.reply();
  assert.equal(f.backend.bridge.activeFlows, 0);
  assert.equal(f.backend.child.listenerCount('message'), 0);
  assert.equal(f.peak, 0);
});

test('FIX-09: destroying the parent during prepare drops the backend nonce', async t => {
  const f = await fixture(t);
  const pending = f.open();
  await replyTo(f.backend, 'capability');
  await nextTurn();
  const prepare = f.backend.calls.at(-1);
  f.destroyMain();
  await prepare.reply();
  assert.equal((await pending).ok, false);
  assert.equal(f.backend.bridge.activeFlows, 0);
  assert.equal(f.peak, 0);
});

test('a failed qualification can recover on the same backend without restarting the desktop', async t => {
  const f = await fixture(t);
  f.backend.sdk.qualified = async () => false;
  const first = f.status();
  await replyTo(f.backend, 'capability');
  assert.equal((await first).nativeCredentialPersistence, false);
  f.backend.sdk.qualified = async () => true;
  const retried = f.open();
  await nextTurn();
  const refresh = f.backend.calls.filter(item => item.frame.action === 'capability');
  assert.equal(refresh.length, 2, 'a negative handshake must be requalified on the next user action');
  await refresh[1].reply();
  await replyTo(f.backend, 'prepare');
  assert.equal((await retried).ok, true);
});

test('credential status distinguishes storage safety from SDK qualification without exposing internal paths', async t => {
  const f = await fixture(t);
  f.backend.sdk.qualified = async () => false;
  const pending = f.status();
  await replyTo(f.backend, 'capability');
  const status = await pending;
  assert.equal(status.reason, 'sdk_unqualified');
  assert.equal(JSON.stringify(status).includes(process.env.USERPROFILE), false);
});

test('the trusted sheet can reveal only the newly typed key and clears it after applying', async () => {
  const { JSDOM } = require('jsdom');
  const { credentialSheetPage } = require('../electron/provider-credential-page.cjs');
  let submitted;
  const dom = new JSDOM(credentialSheetPage.html, { runScripts: 'dangerously', beforeParse(window) {
    window.piGuiCredentialSheet = {
      initial: { theme: 'dark', oauthConflict: false }, getTarget: () => 'https://fixture.invalid/v1',
      getPurpose: () => 'set', onState: () => {}, cancel: () => {},
      submit: async payload => { submitted = payload; return { ok: true }; },
    };
  } });
  try {
    const { document } = dom.window;
    const key = document.getElementById('sheet-key');
    assert.equal(key.type, 'password');
    key.value = 'sk-fixture-trusted-sheet';
    const toggle = document.getElementById('sheet-reveal');
    assert.ok(toggle, 'visible newly typed input is an explicit user action');
    toggle.click();
    assert.equal(key.type, 'text');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    toggle.click();
    assert.equal(key.type, 'password');
    assert.equal(document.getElementById('allow-discovery'), null, 'model fetch owns its per-request authorization');
    assert.equal(document.getElementById('remember-target'), null);
    document.getElementById('sheet-apply').click();
    await nextTurn();
    assert.deepEqual(JSON.parse(JSON.stringify(submitted)), { input: 'sk-fixture-trusted-sheet' });
    assert.equal(key.value, '');
  } finally { dom.window.close(); }
});

test('a single explicit model request authorizes only its current draft and stored target', async () => {
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  let current = { draftId: 'draft-explicit-fetch', draftRevision: 1, connectionRevision: 1, providerId: 'fixture',
    authMode: 'pi-credential', connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' }, expires: Infinity };
  let match = true;
  const consentStore = createDiscoveryConsentStore({ strict: true, identityKey: () => 'fixture-install' });
  const bridge = createProviderCredentialBridge({ enabled: true, consentStore, nativePersistence: () => true,
    draftLookup: () => current, storedDiscoveryTarget: () => match,
    sdk: { qualified: async () => true, inspectDiscovery: async () => ({present:true,literal:true,credentialRevision:'revision-a',workerEpoch:'epoch-a'}), disposeDraft: async () => {} } });
  try {
    assert.equal((await bridge.authorizeDiscovery(current)).ok, false, 'ordinary web cannot activate the private credential authority');
    await bridge.handle({type:'provider-credential',action:'capability',requestId:'handshake-a',backendEpoch:'handshake'});
    const result = await bridge.authorizeDiscovery(current, { purpose: 'discover' });
    assert.equal(result.ok, true);
    const grant = consentStore.get(result.consent.consentId);
    assert.equal(grant.credentialSource, 'stored');
    assert.equal(grant.credentialRevision, 'revision-a');
    match = false;
    assert.equal((await bridge.authorizeDiscovery(current)).code, 'policy_rejected', 'an endpoint change cannot reuse saved credentials');
    match = true;
    const old = current;
    current = { ...current, draftRevision: 2 };
    assert.equal((await bridge.authorizeDiscovery(old)).code, 'draft_conflict');
  } finally { bridge.dispose(); }
});
