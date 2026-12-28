/* Real frontend modules in jsdom: lifecycle/accessibility, not layout proof. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setTimeout(r, 5));
async function until(fn) { for (let n = 0; n < 100; n++) { if (fn()) return; await tick(); } assert.fail('fixture did not settle'); }
const flow = patch => ({ id: 'login-fixture', providerId: 'fixture', operation: 'login', generation: 1, revision: 1,
  state: 'waiting-browser', url: 'https://auth.example.test/login?state=fixture', userCode: null, prompt: null, errorCode: null, ...patch });
const snapshot = (f = null, sync = { state: 'idle' }) => {
  const stored = f?.state === 'success' && f.operation !== 'logout';
  return { ok: true, readbackFresh: true, capability: { sdkAvailable: true },
    providers: [{ providerId: f?.providerId || 'fixture', credentialStored: stored, authConfigured: stored,
      authenticated: stored, status: stored ? 'connected' : 'disconnected', authType: stored ? 'oauth' : null }], flow: f, sync };
};
function boot(options = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/' });
  const { window } = dom; const doc = window.document;
  window.fetch = async () => ({ status: 200, json: async () => snapshot() });
  window.eval(bundle(path.join(pub, 'provider-management/oauth-login.js')).code);
  let current = options.initial || snapshot();
  const calls = { starts: [], cancels: [], responses: [], browser: [], copies: [], readbacks: [], authenticated: [] };
  const api = {
    read: async () => structuredClone(current),
    start: async providerId => {
      calls.starts.push(providerId); const attempt = calls.starts.length;
      current = snapshot(flow({ id: attempt === 1 ? 'login-fixture' : `login-fixture-${attempt}`, generation: attempt, revision: (current.flow?.revision || 0) + 1, ...options.started }));
      return structuredClone(current);
    },
    cancel: async id => {
      calls.cancels.push(id); if (current.flow?.id !== id) return { ok: false, code: 'stale' };
      current = snapshot({ ...current.flow, state: 'cancelled', revision: current.flow.revision + 1, url: null, prompt: null }); return structuredClone(current);
    },
    respond: async (...args) => { calls.responses.push(args); current = snapshot({ ...current.flow, state: 'verifying', revision: current.flow.revision + 1, prompt: null }); return structuredClone(current); },
    ...options.api,
  };
  const trigger = doc.createElement('button'); trigger.textContent = 'Sign in'; doc.body.append(trigger); trigger.focus();
  const handle = window.openProviderOAuthLogin({ providerId: 'fixture', providerName: 'Fixture Subscription', pollInterval: 5, api,
    t: (key, params) => key.replace('pm.oauth.', '') + (params?.provider ? ` ${params.provider}` : ''),
    openBrowser: async url => { calls.browser.push(url); return { ok: true }; },
    copyText: async value => { calls.copies.push(value); return { ok: true }; },
    onReadback: event => calls.readbacks.push(event),
    onAuthenticated: event => calls.authenticated.push({ event, modalHidden: doc.getElementById('modal').hidden }),
    ...options.open,
  });
  return { dom, window, doc, api, handle, calls, trigger, set: value => { current = value; } };
}
async function cleanup(fx) { await fx.handle.close(); fx.dom.window.close(); }
const button = (fx, text) => [...fx.doc.querySelectorAll('.pm-oauth-dialog .btn')].find(node => node.textContent === text);

test('sync handle starts once, opens browser once, copy and explicit reopen remain available', async () => {
  const fx = boot();
  try {
    assert.equal(typeof fx.handle.close, 'function'); assert.equal(typeof fx.handle.finished.then, 'function');
    await until(() => fx.calls.browser.length === 1); await tick(); await tick();
    assert.equal(fx.calls.starts.length, 1); assert.equal(fx.calls.browser.length, 1);
    button(fx, 'copyLink').click(); await until(() => fx.doc.querySelector('.pm-oauth-feedback').textContent === 'copied');
    assert.equal(fx.calls.copies.length, 1);
    button(fx, 'openAgain').click(); await until(() => fx.calls.browser.length === 2);
    assert.equal(fx.doc.querySelector('.pm-oauth-feedback').textContent, 'copied');
    assert.equal(fx.doc.querySelector('.pm-oauth-dialog').getAttribute('role'), 'dialog');
    assert.equal(fx.doc.querySelector('.pm-oauth-title').textContent, 'title Fixture Subscription');
  } finally { await cleanup(fx); }
});

test('manual prompt draft/focus survives polling; callback removes it without sending stale code', async () => {
  const prompt = { id: 'p-code', type: 'manual_code', options: [] };
  const fx = boot({ started: { state: 'waiting-input', prompt } });
  try {
    await until(() => fx.doc.querySelector('.pm-oauth-answer input'));
    const input = fx.doc.querySelector('.pm-oauth-answer input'); input.value = 'fixture-code'; input.dispatchEvent(new fx.window.Event('input'));
    input.focus(); await tick(); await tick();
    assert.equal(fx.doc.querySelector('.pm-oauth-answer input'), input); assert.equal(input.value, 'fixture-code'); assert.equal(fx.doc.activeElement, input);
    fx.set(snapshot(flow({ state: 'verifying', revision: 8, prompt: null })));
    await until(() => !fx.doc.querySelector('.pm-oauth-answer input'));
    assert.equal(fx.calls.responses.length, 0); assert.equal(fx.doc.activeElement, button(fx, 'cancel'));
  } finally { await cleanup(fx); }
});

test('select method sends exact native option id and never creates a secret field', async () => {
  const fx = boot({ started: { state: 'waiting-input', prompt: { id: 'p-method', type: 'select', options: [{ id: 'device', label: 'Device code' }, { id: 'browser', label: 'Browser' }] } } });
  try {
    await until(() => button(fx, 'Device code')); button(fx, 'Device code').click(); button(fx, 'Device code')?.click();
    await until(() => fx.calls.responses.length === 1);
    assert.deepEqual(fx.calls.responses[0], ['login-fixture', 'p-method', 'device']); assert.equal(fx.doc.querySelector('input[type="password"]'), null);
  } finally { await cleanup(fx); }
});

test('callback/code form submits actual value once and rejects empty input', async () => {
  const fx = boot({ started: { state: 'waiting-input', prompt: { id: 'p-code', type: 'text', options: [] } } });
  try {
    await until(() => fx.doc.querySelector('.pm-oauth-answer'));
    const form = fx.doc.querySelector('.pm-oauth-answer'); const input = form.querySelector('input');
    form.dispatchEvent(new fx.window.Event('submit', { cancelable: true })); assert.equal(fx.calls.responses.length, 0);
    input.value = 'http://localhost/callback?code=fixture&state=fixture'; input.dispatchEvent(new fx.window.Event('input'));
    form.dispatchEvent(new fx.window.Event('submit', { cancelable: true })); form.dispatchEvent(new fx.window.Event('submit', { cancelable: true }));
    await until(() => fx.calls.responses.length === 1); assert.equal(fx.calls.responses[0][2], input.value);
  } finally { await cleanup(fx); }
});

test('device code has its own copy action and safe authorization link', async () => {
  const fx = boot({ started: { state: 'waiting-device-code', userCode: 'ABCD-EFGH' } });
  try {
    await until(() => fx.doc.querySelector('.pm-oauth-code'));
    assert.equal(fx.doc.querySelector('.pm-oauth-code').textContent, 'ABCD-EFGH');
    button(fx, 'copyCode').click(); await until(() => fx.calls.copies.length === 1); assert.equal(fx.calls.copies[0], 'ABCD-EFGH');
    assert.equal(button(fx, 'openAgain').getAttribute('rel'), 'noopener noreferrer');
  } finally { await cleanup(fx); }
});

test('only confirmed success authenticates, closes first, preserves pending synchronization', async () => {
  const fx = boot();
  try {
    await until(() => fx.calls.starts.length === 1);
    fx.set(snapshot(flow({ state: 'success', revision: 12, url: null }), { state: 'pending', reason: 'fixture-runtime-busy' }));
    const ended = await fx.handle.finished;
    assert.equal(ended.state, 'success'); assert.equal(fx.calls.readbacks.length, 1); assert.equal(fx.calls.authenticated.length, 1);
    assert.equal(fx.calls.authenticated[0].modalHidden, true); assert.equal(ended.snapshot.sync.state, 'pending');
    assert.equal(fx.doc.activeElement, fx.trigger);
  } finally { fx.dom.window.close(); }
});

test('failed/timeout/cancelled read back but never show authenticated', async () => {
  for (const [state, errorCode] of [['failed', 'timeout'], ['failed', 'unconfirmed'], ['cancelled', null]]) {
    const fx = boot();
    try {
      await until(() => fx.calls.starts.length === 1);
      fx.set(snapshot(flow({ state, errorCode, revision: 12, url: null }), { state: 'error' }));
      await until(() => fx.calls.readbacks.length === 1);
      assert.equal(fx.calls.authenticated.length, 0); assert.equal(fx.doc.getElementById('modal').hidden, false);
      assert.equal(fx.calls.readbacks[0].snapshot.sync.state, 'error'); assert.ok(button(fx, 'retry'));
    } finally { await cleanup(fx); }
  }
});

test('Escape and backdrop share cancellation and return focus', async () => {
  for (const path of ['escape', 'backdrop']) {
    const fx = boot();
    try {
      await until(() => fx.calls.starts.length === 1);
      if (path === 'escape') fx.doc.dispatchEvent(new fx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else fx.doc.getElementById('modal').click();
      const ended = await fx.handle.finished; assert.equal(ended.state, 'cancelled'); assert.equal(fx.calls.cancels.length, 1);
      assert.equal(fx.doc.activeElement, fx.trigger); assert.equal(fx.calls.authenticated.length, 0);
    } finally { fx.dom.window.close(); }
  }
});

test('forced modal replacement during start cleans late flow without closing/focusing later modal', async () => {
  const started = deferred(); let current = snapshot(); let startCalls = 0; const cancelled = [];
  const fx = boot({ api: { read: async () => current, start: async () => { startCalls++; return started.promise; },
    cancel: async id => { cancelled.push(id); current = snapshot(flow({ state: 'cancelled', revision: 20, url: null })); return current; } } });
  try {
    await until(() => startCalls === 1);
    fx.window.openModal(card => { const later = fx.doc.createElement('button'); later.id = 'later-modal'; later.textContent = 'Later'; card.append(later); });
    started.resolve(snapshot(flow())); await fx.handle.finished;
    assert.deepEqual(cancelled, ['login-fixture']); assert.equal(fx.doc.getElementById('modal').hidden, false);
    assert.ok(fx.doc.getElementById('later-modal')); assert.equal(fx.doc.activeElement.id, 'later-modal'); assert.equal(fx.calls.browser.length, 0);
    fx.window.closeModal();
  } finally { fx.dom.window.close(); }
});

test('secret prompt and unsafe URL fail closed without raw errors, input or browser launch', async () => {
  for (const started of [{ state: 'waiting-input', prompt: { id: 'secret', type: 'secret', options: [] }, url: null }, { url: 'https://auth.example.test/?access_token=fixture-sensitive' }]) {
    const fx = boot({ started });
    try {
      await until(() => fx.calls.cancels.length === 1);
      assert.equal(fx.doc.querySelector('.pm-oauth-answer input'), null); assert.equal(fx.calls.browser.length, 0);
      assert.ok(!fx.doc.querySelector('.pm-oauth-dialog').textContent.includes('fixture-sensitive'));
      assert.equal(fx.calls.authenticated.length, 0);
    } finally { await cleanup(fx); }
  }
});

test('shared modal Tab cycle includes the safe open-again link in both directions', async () => {
  const fx = boot();
  try {
    await until(() => button(fx, 'openAgain'));
    button(fx, 'cancel').focus();
    fx.doc.dispatchEvent(new fx.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(fx.doc.activeElement, button(fx, 'openAgain'));
    fx.doc.dispatchEvent(new fx.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(fx.doc.activeElement, button(fx, 'cancel'));
  } finally { await cleanup(fx); }
});

test('retry returns the fixed result contract and failed attempt does not resolve finished', async () => {
  const fx = boot();
  try {
    await until(() => fx.calls.starts.length === 1);
    fx.set(snapshot(flow({ state: 'failed', errorCode: 'timeout', revision: 12, url: null })));
    await until(() => fx.calls.readbacks.length === 1);
    let finished = false; fx.handle.finished.then(() => { finished = true; }); await tick(); assert.equal(finished, false);
    const retried = await fx.handle.retry(); assert.equal(retried.providerId, 'fixture'); assert.equal(retried.operation, 'login');
    assert.equal(retried.flowId, 'login-fixture-2'); assert.ok(retried.snapshot); assert.equal(fx.calls.starts.length, 2);
  } finally { await cleanup(fx); }
});

test('failed cancellation stays visible and retry targets same flow with fixed error text', async () => {
  let current = snapshot(); let cancelled = 0;
  const fx = boot({ api: { read: async () => current,
    start: async () => { current = snapshot(flow()); return current; },
    cancel: async () => { cancelled++; return { ok: false, error: 'fixture-secret-error' }; } } });
  try {
    await until(() => fx.doc.querySelector('.pm-oauth-host'));
    const ended = await fx.handle.close(); assert.equal(ended.state, 'unconfirmed');
    assert.equal(fx.doc.getElementById('modal').hidden, false); assert.equal(fx.doc.querySelector('.pm-oauth-status').textContent, 'cancelFailed');
    assert.ok(!fx.doc.querySelector('.pm-oauth-dialog').textContent.includes('fixture-secret-error'));
    current = snapshot(flow({ state: 'cancelled', revision: 50, url: null }));
    await until(() => fx.doc.querySelector('.pm-oauth-status').textContent === 'cancelled');
    await fx.handle.close(); assert.equal(cancelled, 1);
  } finally { fx.dom.window.close(); }
});

test('logout sibling shares session outcomes without opening login UI or authenticating', async () => {
  const fx = boot();
  try {
    await fx.handle.close(); let current = snapshot(); let starts = 0; let authenticated = 0; const readbacks = [];
    const handle = fx.window.startProviderOAuthLogout({ providerId: 'fixture', pollInterval: 5,
      onReadback: event => readbacks.push(event), onAuthenticated: () => { authenticated++; },
      api: { read: async () => current, start: async id => { assert.equal(id, 'fixture'); starts++; current = snapshot(flow({ operation: 'logout', state: 'starting', url: null })); return current; } } });
    await until(() => starts === 1); assert.equal(fx.doc.querySelector('.pm-oauth-dialog'), null);
    current = snapshot(flow({ operation: 'logout', state: 'success', revision: 10, url: null }), { state: 'pending' });
    const ended = await handle.finished; assert.equal(ended.operation, 'logout'); assert.equal(ended.state, 'success');
    assert.equal(ended.snapshot.sync.state, 'pending'); assert.equal(readbacks.length, 1); assert.equal(authenticated, 0);
    await handle.retry(); assert.equal(starts, 1); assert.equal(fx.doc.getElementById('modal').hidden, true);
  } finally { fx.dom.window.close(); }
});

test('logout sibling does not take over another active login and resolves unconfirmed', async () => {
  const fx = boot();
  try {
    await fx.handle.close(); let mutations = 0; const readbacks = [];
    const handle = fx.window.startProviderOAuthLogout({ providerId: 'fixture', pollInterval: 5, onReadback: value => readbacks.push(value),
      api: { read: async () => snapshot(flow()), start: async () => { mutations++; }, cancel: async () => { mutations++; } } });
    const ended = await handle.finished; assert.equal(ended.operation, 'logout'); assert.equal(ended.state, 'unconfirmed');
    assert.equal(mutations, 0); assert.equal(readbacks.length, 1);
  } finally { fx.dom.window.close(); }
});

test('logout close-before-start cleans late logout and never closes account modal', async () => {
  const fx = boot();
  try {
    await fx.handle.close(); const startReply = deferred(); let current = snapshot(); let calls = 0; const cancellations = [];
    fx.window.openModal(card => { const button = fx.doc.createElement('button'); button.id = 'account-editor'; card.append(button); });
    const handle = fx.window.startProviderOAuthLogout({ providerId: 'fixture', pollInterval: 5,
      api: { read: async () => current, start: async () => { calls++; return startReply.promise; },
        cancel: async id => { cancellations.push(id); current = snapshot(flow({ operation: 'logout', state: 'cancelled', revision: 20, url: null })); return current; } } });
    await until(() => calls === 1); const closing = handle.close(); current = snapshot(flow({ operation: 'logout', state: 'starting', url: null })); startReply.resolve(current);
    const ended = await closing; assert.equal(ended.operation, 'logout'); assert.equal(ended.state, 'cancelled'); assert.equal(cancellations.length, 1);
    assert.ok(fx.doc.getElementById('account-editor')); assert.equal(fx.doc.activeElement.id, 'account-editor'); fx.window.closeModal();
  } finally { fx.dom.window.close(); }
});

test('same-provider reauthorization signals one catalog change after verified readback', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:7788/',
  });
  const { window } = dom;
  try {
    const previous = snapshot(flow({ state: 'success', id: 'previous', url: null }));
    previous.flow = null;
    const next = snapshot(flow({ state: 'success', id: 'replacement', revision: 7, url: null }));
    let started = false, changes = 0;
    window.fetch = async url => {
      if (url === '/api/provider-auth/login') started = true;
      else assert.equal(url, '/api/provider-auth');
      return { status: 200, json: async () => structuredClone(started ? next : previous) };
    };
    window.eval(bundle(path.join(pub, 'provider-management/oauth-login.js')).code);
    window.document.addEventListener('pi-gui:model-catalog-change', () => { changes++; });
    const handle = window.openProviderOAuthLogin({ providerId: 'fixture', pollInterval: 5 });
    await until(() => changes > 0);
    assert.equal((await handle.finished).state, 'success');
    assert.equal(changes, 1);
  } finally { window.close(); }
});

test('auth mutations omit workspace owner while unrelated sendJSON retains its scope', async () => {
  const fx = boot();
  try {
    await cleanup(fx);
    // Independent fixture: test all public HTTP helpers, not source regexes.
    const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { runScripts: 'outside-only', url: 'http://127.0.0.1:7788/' });
    try {
      const calls = []; dom.window.fetch = async (url, init) => { calls.push({ url, init }); return { status: 200, json: async () => ({ ok: true }) }; };
      dom.window.eval(bundle(path.join(pub, 'api.js')).code); dom.window.S.legacyOwner = { epoch: 9 };
      await dom.window.loginProviderAuth('fixture'); await dom.window.logoutProviderAuth('fixture');
      await dom.window.respondProviderAuth('f', 'p', 'fixture'); await dom.window.cancelProviderAuth('f'); await dom.window.syncProviderAuth();
      assert.equal(calls.length, 5); for (const call of calls) assert.equal(call.init.headers['X-Pi-Gui-Owner'], undefined);
      await dom.window.sendJSON('/api/fixture', { body: {} }); assert.ok(calls[5].init.headers['X-Pi-Gui-Owner']);
    } finally { dom.window.close(); }
  } finally { fx.dom.window.close(); }
});

test('login never authenticates from false, missing, failed or timed-out terminal readback', async t => {
  const cases = {
    missing: value => { delete value.readbackFresh; return value; },
    false: value => ({ ...value, readbackFresh: false }),
    failure: () => ({ ok: false, status: 503, error: 'fixture-sensitive-value' }),
    throws: () => { throw new Error('fixture-sensitive-value'); },
    timeout: () => new Promise(() => {}),
    wrongProvider: value => ({ ...value, flow: { ...value.flow, providerId: 'foreign' } }),
    wrongCredential: value => ({ ...value, providers: [{ providerId: 'fixture', credentialStored: false }] }),
  };
  for (const [name, mutate] of Object.entries(cases)) await t.test(name, async () => {
    let reads = 0;
    const done = flow({ state: 'success', revision: 12, url: null });
    const fx = boot({ open: { readTimeout: 10 }, api: {
      read: async () => ++reads === 1 ? snapshot() : mutate(snapshot(done)),
      start: async () => snapshot(done),
    } });
    try {
      await until(() => fx.calls.readbacks.length === 1);
      assert.equal(fx.calls.authenticated.length, 0);
      assert.equal(fx.calls.readbacks[0].readbackFresh, false); assert.equal(fx.calls.readbacks[0].state, 'unconfirmed');
      assert.equal(fx.doc.getElementById('modal').hidden, false);
      assert.ok(button(fx, 'retryReadback')); assert.equal(fx.doc.querySelector('.pm-oauth-status').textContent, 'unconfirmed');
      assert.ok(!fx.doc.querySelector('.pm-oauth-dialog').textContent.includes('fixture-sensitive-value'));
      const ended = await fx.handle.close(); assert.equal(ended.readbackFresh, false); assert.equal(ended.state, 'unconfirmed');
    } finally { fx.dom.window.close(); }
  });
});

test('logout sibling exposes boolean freshness and rejects stale successful writes without UI side effects', async t => {
  for (const mode of ['missing', 'false', 'failure', 'timeout', 'stillStored', 'unknown']) await t.test(mode, async () => {
    const fx = boot();
    try {
      await fx.handle.close(); let reads = 0; const readbacks = [];
      const done = flow({ operation: 'logout', state: 'success', revision: 12, url: null });
      const handle = fx.window.startProviderOAuthLogout({ providerId: 'fixture', pollInterval: 1000, readTimeout: 10,
        onReadback: event => readbacks.push(event), api: {
          read: async () => {
            if (++reads === 1) return snapshot();
            const value = snapshot(done);
            if (mode === 'missing') delete value.readbackFresh;
            if (mode === 'false') value.readbackFresh = false;
            if (mode === 'failure') return { ok: false, status: 503 };
            if (mode === 'timeout') return new Promise(() => {});
            if (mode === 'stillStored') value.providers[0].credentialStored = true;
            if (mode === 'unknown') value.providers[0].credentialStored = null;
            return value;
          }, start: async () => snapshot(done),
        } });
      const ended = await handle.finished;
      assert.equal(ended.state, 'unconfirmed'); assert.equal(ended.readbackFresh, false);
      assert.equal(ended.operation, 'logout'); assert.equal(readbacks.length, 1);
      assert.equal(fx.calls.authenticated.length, 0); assert.equal(fx.doc.querySelector('.pm-oauth-dialog'), null);
      assert.equal((await handle.retry()).readbackFresh, false);
    } finally { fx.dom.window.close(); }
  });
});
