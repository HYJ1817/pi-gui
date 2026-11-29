/* Offline frontend lifetime tests. Fixtures mirror server/provider-auth.js snapshots. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const modulePromise = import(pathToFileURL(path.resolve(__dirname, '../public/provider-management/oauth-session.js')).href);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setTimeout(r, 2));
async function until(fn) { for (let n = 0; n < 100; n++) { if (fn()) return; await tick(); } assert.fail('fixture did not settle'); }
function flow(patch = {}) { return { id: 'flow-1', generation: 1, revision: 1, providerId: 'fixture', operation: 'login', state: 'waiting-browser', url: 'https://auth.example.test/login', userCode: null, prompt: null, errorCode: null, ...patch }; }
function snapshot(f = null, sync = { state: 'idle' }) {
  const stored = f?.state === 'success' && f.operation !== 'logout';
  return { ok: true, readbackFresh: true, capability: { sdkAvailable: true },
    providers: [{ providerId: f?.providerId || 'fixture', credentialStored: stored, authConfigured: stored,
      authenticated: stored, status: stored ? 'connected' : 'disconnected', authType: stored ? 'oauth' : null }], flow: f, sync };
}
async function fixture(options = {}) {
  const { createProviderOAuthSession } = await modulePromise;
  let current = options.initial || snapshot(); let starts = 0; const cancellations = []; const responses = []; const terminals = [];
  const api = {
    read: async () => structuredClone(current),
    start: async () => { starts++; current = snapshot(flow()); return structuredClone(current); },
    cancel: async id => {
      cancellations.push(id);
      if (current.flow?.id !== id) return { ok: false, code: 'stale' };
      current = snapshot({ ...current.flow, revision: current.flow.revision + 1, state: 'cancelled', url: null, prompt: null });
      return structuredClone(current);
    },
    respond: async (...args) => { responses.push(args); current = snapshot(flow({ revision: 4, state: 'verifying', prompt: null })); return structuredClone(current); },
    ...options.api,
  };
  const session = createProviderOAuthSession({ providerId: 'fixture', api, pollInterval: 5, releaseAttempts: 8, onTerminal: event => terminals.push(event) });
  return { session, api, terminals, cancellations, responses, starts: () => starts, set: value => { current = value; } };
}

test('one start, subscriber bound before start result, early terminal processed once', async () => {
  const fx = await fixture(); const seen = []; fx.session.subscribe(view => seen.push(view.state));
  await Promise.all([fx.session.start(), fx.session.start()]);
  assert.equal(fx.starts(), 1); assert.ok(seen.includes('waiting-browser'));
  fx.set(snapshot(flow({ state: 'success', revision: 5, url: null }), { state: 'pending' }));
  await until(() => fx.terminals.length === 1); await fx.session.refresh();
  assert.equal(fx.terminals.length, 1); assert.equal(fx.terminals[0].snapshot.sync.state, 'pending');
  fx.session.dispose();
});

test('same provider active login resumes without starting another native operation', async () => {
  const fx = await fixture({ initial: snapshot(flow()) }); await fx.session.start();
  assert.equal(fx.starts(), 0); assert.equal(fx.session.getState().flow.id, 'flow-1');
  await fx.session.cancel(); fx.session.dispose();
});

test('different provider or logout flow is busy, never adopted or cancelled', async () => {
  for (const patch of [{ providerId: 'other' }, { operation: 'logout' }]) {
    const fx = await fixture({ initial: snapshot(flow(patch)) }); await fx.session.start();
    assert.equal(fx.starts(), 0); assert.equal(fx.session.getState().errorCode, 'busy');
    await fx.session.cancel(); assert.deepEqual(fx.cancellations, []); fx.session.dispose();
  }
});

test('close before start response cancels its late flow and suppresses late success', async () => {
  const begun = deferred(); const result = deferred();
  const fx = await fixture({ api: { start: async () => { begun.resolve(); return result.promise; } } });
  const starting = fx.session.start(); await begun.promise;
  const closing = fx.session.cancel(); fx.set(snapshot(flow())); result.resolve(snapshot(flow())); await starting; await closing;
  assert.deepEqual(fx.cancellations, ['flow-1']); assert.equal(fx.terminals.length, 1);
  assert.equal(fx.terminals[0].state, 'cancelled'); fx.session.dispose();
});

test('old revision and foreign generation cannot replace current prompt', async () => {
  const fx = await fixture(); await fx.session.start();
  const prompt = { id: 'prompt-current', type: 'manual_code', options: [] };
  fx.set(snapshot(flow({ revision: 8, state: 'waiting-input', prompt }))); await fx.session.refresh();
  for (const patch of [{ revision: 2, state: 'success' }, { generation: 2, revision: 10, state: 'success' }, { id: 'foreign', revision: 10 }]) {
    fx.set(snapshot(flow(patch))); await fx.session.refresh();
    assert.equal(fx.session.getState().flow.prompt.id, 'prompt-current');
  }
  fx.set(snapshot(flow({ revision: 8, state: 'waiting-input', prompt }))); await fx.session.cancel(); fx.session.dispose();
});

test('callback cancels manual prompt, old response cannot clear newer prompt', async () => {
  const reply = deferred();
  const fx = await fixture({ initial: snapshot(flow({ revision: 2, state: 'waiting-input', prompt: { id: 'p1', type: 'manual_code', options: [] } })), api: { respond: async () => reply.promise } });
  await fx.session.start(); const pending = fx.session.respond('p1', 'fixture-code');
  fx.set(snapshot(flow({ revision: 6, state: 'waiting-input', prompt: { id: 'p2', type: 'text', options: [] } }))); await fx.session.refresh();
  reply.resolve(snapshot(flow({ revision: 4, state: 'verifying', prompt: null }))); await pending;
  assert.equal(fx.session.getState().flow.prompt.id, 'p2');
  assert.equal((await fx.session.respond('p1', 'stale-code')).ok, false);
  fx.set(snapshot(flow({ revision: 7, state: 'verifying', prompt: null }))); await fx.session.refresh();
  assert.equal((await fx.session.respond('p2', 'too-late')).ok, false);
  await fx.session.cancel(); fx.session.dispose();
});

test('respond duplicate click sends once and matching select option id only', async () => {
  const reply = deferred(); let sends = 0;
  const fx = await fixture({ initial: snapshot(flow({ state: 'waiting-input', prompt: { id: 'select-1', type: 'select', options: [{ id: 'browser', label: 'Browser' }] } })), api: { respond: async () => { sends++; return reply.promise; } } });
  await fx.session.start(); assert.equal((await fx.session.respond('select-1', 'other')).ok, false);
  const first = fx.session.respond('select-1', 'browser'); const duplicate = await fx.session.respond('select-1', 'browser');
  assert.equal(duplicate.ok, false); assert.equal(sends, 1);
  fx.set(snapshot(flow({ state: 'verifying', revision: 4 }))); reply.resolve(snapshot(flow({ state: 'verifying', revision: 4 }))); await first;
  await fx.session.cancel(); fx.session.dispose();
});

test('secret prompt fails closed and is never submitted', async () => {
  const fx = await fixture({ initial: snapshot(flow({ state: 'waiting-input', prompt: { id: 'secret', type: 'secret', options: [] } })) });
  await fx.session.start(); await until(() => fx.cancellations.length === 1);
  assert.equal(fx.session.getState().errorCode, 'secret-input-not-supported'); assert.deepEqual(fx.responses, []);
  await fx.session.cancel(); fx.session.dispose();
});

test('failed, timeout, cancelled remain nonsuccess with real terminal readback', async () => {
  for (const [state, errorCode] of [['failed', 'timeout'], ['failed', 'unconfirmed'], ['cancelled', null]]) {
    const fx = await fixture(); await fx.session.start();
    fx.set(snapshot(flow({ revision: 9, state, errorCode, url: null }), { state: 'error' })); await fx.session.refresh();
    await until(() => fx.terminals.length === 1);
    assert.equal(fx.terminals[0].state, state); assert.equal(fx.terminals[0].operation, 'login');
    assert.equal(fx.terminals[0].snapshot.sync.state, 'error'); fx.session.dispose();
  }
});

test('read errors never become empty state or start a duplicate flow', async () => {
  const fx = await fixture({ api: { read: async () => ({ ok: false, error: 'fixture-raw-secret' }) } });
  await fx.session.start(); assert.equal(fx.starts(), 0); assert.equal(fx.session.getState().state, 'unconfirmed');
  assert.ok(!JSON.stringify(fx.session.getState()).includes('fixture-raw-secret')); fx.session.dispose();
});

test('reopen during cleanup waits for late start/cancel and starts only after predecessor drains', async () => {
  const { createProviderOAuthSession } = await modulePromise;
  const begin = deferred(); const cancelReply = deferred(); let current = snapshot(); let calls = 0; let cancels = 0;
  const api = {
    read: async () => structuredClone(current),
    start: async () => { calls++; if (calls === 1) return begin.promise; current = snapshot(flow({ id: 'reopened', generation: 2, revision: 30 })); return current; },
    cancel: async id => { cancels++; if (id === 'flow-1') await cancelReply.promise; current = snapshot({ ...current.flow, state: 'cancelled', revision: 40 }); return current; },
    respond: async () => ({ ok: false, code: 'stale' }),
  };
  const first = createProviderOAuthSession({ providerId: 'fixture', api, pollInterval: 5 });
  const second = createProviderOAuthSession({ providerId: 'fixture', api, pollInterval: 5 });
  const starting = first.start(); await until(() => calls === 1); const closing = first.cancel(); const reopening = second.start();
  await tick(); assert.equal(calls, 1);
  current = snapshot(flow()); begin.resolve(current); await starting; await until(() => cancels === 1);
  assert.equal(calls, 1); cancelReply.resolve(); await closing; await reopening;
  assert.equal(calls, 2); assert.equal(second.getState().flow.id, 'reopened');
  first.dispose(); await second.cancel(); second.dispose();
});

test('early poll terminal is recovered after delayed POST response and delivered once', async () => {
  const begin = deferred(); let current = snapshot(); let calls = 0;
  const fx = await fixture({ api: { read: async () => current, start: async () => { calls++; return begin.promise; } } });
  const starting = fx.session.start(); await until(() => calls === 1);
  current = snapshot(flow({ revision: 15, state: 'success', url: null }), { state: 'error' }); await tick(); await tick();
  begin.resolve(snapshot(flow({ state: 'starting', url: null }))); await starting;
  await until(() => fx.terminals.length === 1); assert.equal(fx.terminals[0].state, 'success'); assert.equal(fx.terminals[0].snapshot.sync.state, 'error');
  await fx.session.refresh(); assert.equal(fx.terminals.length, 1); fx.session.dispose();
});

test('cancel network failure remains unconfirmed, never cancels a different flow', async () => {
  const fx = await fixture({ api: { cancel: async () => ({ ok: false, error: 'fixture-sensitive-value' }) } }); await fx.session.start();
  const result = await fx.session.cancel(); assert.equal(result.state, 'unconfirmed'); assert.equal(fx.session.getState().errorCode, 'cancel-failed');
  assert.equal(fx.terminals.length, 0); assert.ok(!JSON.stringify(fx.session.getState()).includes('fixture-sensitive-value')); fx.session.dispose();
});

test('busy race after preflight refuses a different provider without a cancel', async () => {
  let reads = 0; const foreign = snapshot(flow({ providerId: 'foreign' }));
  const fx = await fixture({ api: { read: async () => ++reads === 1 ? snapshot() : foreign, start: async () => ({ ok: false, code: 'busy' }) } });
  await fx.session.start(); assert.equal(fx.session.getState().errorCode, 'busy'); assert.equal(fx.session.getState().flow, null);
  await fx.session.cancel(); assert.deepEqual(fx.cancellations, []); fx.session.dispose();
});

test('unsafe authorization URL triggers exact-flow cancellation', async () => {
  const { createProviderOAuthSession } = await modulePromise; const cancelled = [];
  let current = snapshot(flow({ url: 'javascript:fixture()' }));
  const session = createProviderOAuthSession({ providerId: 'fixture', pollInterval: 5, validateUrl: () => false,
    api: { read: async () => current, cancel: async id => { cancelled.push(id); current = snapshot(flow({ state: 'cancelled', revision: 5, url: null })); return current; } } });
  await session.start(); await until(() => cancelled.length === 1); assert.deepEqual(cancelled, ['flow-1']);
  assert.equal(session.getState().errorCode, 'unsafe-url'); await session.cancel(); session.dispose();
});

test('logout uses the same identity/poller and reports its real operation and sync', async () => {
  const { createProviderOAuthSession } = await modulePromise; let starts = 0; const terminals = [];
  let current = snapshot();
  const session = createProviderOAuthSession({ providerId: 'fixture', operation: 'logout', pollInterval: 5,
    onTerminal: event => terminals.push(event), api: { read: async () => current,
      start: async () => { starts++; current = snapshot(flow({ operation: 'logout', state: 'starting', url: null })); return current; } } });
  await session.start(); assert.equal(starts, 1);
  current = snapshot(flow({ operation: 'logout', state: 'success', revision: 12, url: null }), { state: 'pending' });
  await session.refresh(); assert.equal(terminals.length, 1); assert.equal(terminals[0].operation, 'logout');
  assert.equal(terminals[0].state, 'success'); assert.equal(terminals[0].snapshot.sync.state, 'pending'); session.dispose();
});

test('logout resumes only existing logout, not the same provider login flow', async () => {
  const { createProviderOAuthSession } = await modulePromise;
  for (const operation of ['logout', 'login']) {
    let starts = 0; let cancels = 0; const current = snapshot(flow({ operation, state: 'starting', url: null }));
    const session = createProviderOAuthSession({ providerId: 'fixture', operation: 'logout', pollInterval: 5,
      api: { read: async () => current, start: async () => { starts++; }, cancel: async () => { cancels++; return { ok: false }; } } });
    await session.start(); assert.equal(starts, 0);
    if (operation === 'logout') assert.equal(session.getState().flow.operation, 'logout');
    else { assert.equal(session.getState().errorCode, 'busy'); await session.cancel(); assert.equal(cancels, 0); }
    session.dispose();
  }
});

test('logout rejects renderer prompt answers even if malformed native flow offers a prompt', async () => {
  const { createProviderOAuthSession } = await modulePromise; let sends = 0;
  const current = snapshot(flow({ operation: 'logout', state: 'waiting-input', prompt: { id: 'unexpected', type: 'text', options: [] } }));
  const session = createProviderOAuthSession({ providerId: 'fixture', operation: 'logout', pollInterval: 5,
    api: { read: async () => current, respond: async () => { sends++; } } });
  await session.start(); assert.equal((await session.respond('unexpected', 'fixture')).ok, false); assert.equal(sends, 0); session.dispose();
});

test('retry waits for own cancelled operation to drain, not a foreign provider', async () => {
  let calls = 0; let current = snapshot();
  const fx = await fixture({ api: {
    read: async () => structuredClone(current),
    start: async () => { calls++; if (calls === 2 || calls === 3) return { ok: false, code: 'busy' }; current = snapshot(flow({ id: 'flow-' + calls, generation: calls, revision: calls * 10 })); return structuredClone(current); },
    cancel: async id => {
      if (current.flow?.id !== id) return { ok: false, code: 'stale' };
      current = snapshot({ ...current.flow, state: 'cancelled', revision: current.flow.revision + 1 }); return structuredClone(current);
    },
  } });
  await fx.session.start(); await fx.session.retry();
  assert.equal(calls, 4); assert.equal(fx.session.getState().flow.id, 'flow-4');
  current = snapshot(flow({ providerId: 'other', id: 'foreign', generation: 8, revision: 99 }));
  await fx.session.cancel(); assert.notEqual(fx.session.getState().flow?.id, 'foreign');
  assert.equal(current.flow.id, 'foreign'); assert.equal(current.flow.state, 'waiting-browser'); fx.session.dispose();
});

test('login and logout require an explicit fresh matching GET, never their successful POST', async t => {
  const { createProviderOAuthSession } = await modulePromise;
  for (const operation of ['login', 'logout']) await t.test(operation, async () => {
    const readback = deferred(); let reads = 0, starts = 0; const terminals = [];
    const done = flow({ operation, state: 'success', revision: 8, url: null });
    const session = createProviderOAuthSession({ providerId: 'fixture', operation, pollInterval: 1000,
      onTerminal: event => terminals.push(event), api: {
        read: async () => ++reads === 1 ? snapshot() : readback.promise,
        start: async () => { starts++; return snapshot(done); },
      } });
    try {
      assert.equal(session.getState().readbackFresh, false);
      await session.start();
      assert.equal(session.getState().state, 'verifying'); assert.equal(session.getState().readbackFresh, false);
      assert.equal(terminals.length, 0);
      readback.resolve(snapshot(done)); await until(() => terminals.length === 1);
      assert.equal(terminals[0].state, 'success'); assert.equal(terminals[0].readbackFresh, true);
      assert.equal(terminals[0].snapshot.readbackFresh, true);
      await session.refresh(); assert.equal(terminals.length, 1); assert.equal(starts, 1);
    } finally { readback.resolve(snapshot(done)); session.dispose(); }
  });
});

test('terminal readback rejects missing freshness, errors, timeouts and mismatched facts or identities', async t => {
  const { createProviderOAuthSession } = await modulePromise;
  const cases = {
    missing: value => { delete value.readbackFresh; return value; },
    false: value => ({ ...value, readbackFresh: false }),
    http: () => ({ ok: false, status: 503, error: 'fixture-sensitive-value' }),
    throws: () => { throw new Error('fixture-sensitive-value'); },
    timeout: () => new Promise(() => {}),
    absentFlow: value => ({ ...value, flow: null }),
    foreignProvider: value => ({ ...value, flow: { ...value.flow, providerId: 'foreign' } }),
    foreignOperation: value => ({ ...value, flow: { ...value.flow, operation: value.flow.operation === 'login' ? 'logout' : 'login' } }),
    foreignGeneration: value => ({ ...value, flow: { ...value.flow, generation: 2 } }),
    olderRevision: value => ({ ...value, flow: { ...value.flow, revision: 1 } }),
    stillRunning: value => ({ ...value, flow: { ...value.flow, state: 'verifying' } }),
    oppositeCredential: value => ({ ...value, providers: value.providers.map(item => ({ ...item, credentialStored: !item.credentialStored })) }),
    unknownCredential: value => ({ ...value, providers: value.providers.map(item => ({ ...item, credentialStored: null })) }),
    missingProvider: value => ({ ...value, providers: [] }),
  };
  for (const operation of ['login', 'logout']) for (const [name, mutate] of Object.entries(cases)) {
    await t.test(`${operation}/${name}`, async () => {
      let reads = 0; const terminals = [];
      const done = flow({ operation, state: 'success', revision: 8, url: null });
      const session = createProviderOAuthSession({ providerId: 'fixture', operation, pollInterval: 1000, readTimeout: 10,
        onTerminal: event => terminals.push(event), api: {
          read: async () => ++reads === 1 ? snapshot() : mutate(snapshot(done)),
          start: async () => snapshot(done),
        } });
      try {
        await session.start(); await until(() => terminals.length === 1);
        assert.equal(terminals[0].state, 'unconfirmed'); assert.equal(terminals[0].readbackFresh, false);
        assert.equal(session.getState().readbackFresh, false); assert.equal(session.getState().state, 'unconfirmed');
        assert.ok(!JSON.stringify(terminals).includes('fixture-sensitive-value'));
      } finally { session.dispose(); }
    });
  }
});

test('a timed-out GET cannot later authenticate; an explicit refresh retries only readback', async () => {
  const { createProviderOAuthSession } = await modulePromise;
  const late = deferred(); const terminals = []; let reads = 0, starts = 0;
  const done = flow({ state: 'success', revision: 8, url: null });
  const session = createProviderOAuthSession({ providerId: 'fixture', pollInterval: 1000, readTimeout: 10,
    onTerminal: event => terminals.push(event), api: {
      read: async () => ++reads === 1 ? snapshot() : reads === 2 ? late.promise : snapshot(done),
      start: async () => { starts++; return snapshot(done); },
    } });
  try {
    await session.start(); await until(() => terminals.length === 1);
    assert.equal(terminals[0].readbackFresh, false); assert.equal(terminals[0].state, 'unconfirmed');
    late.resolve(snapshot(done)); await tick(); assert.equal(terminals.length, 1);
    assert.equal(session.getState().state, 'unconfirmed');
    await session.refresh(); assert.equal(terminals.length, 2);
    assert.equal(terminals[1].readbackFresh, true); assert.equal(terminals[1].state, 'success'); assert.equal(starts, 1);
  } finally { late.resolve(snapshot(done)); session.dispose(); }
});
