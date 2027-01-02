'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');

const root = testTemp('pi-codex-stdio-');
const model = 'demo-small';
const threadId = '01933333-0000-7000-8000-000000000001';
const secret = 'PRIVATE_FIXTURE_VALUE';
const protocol = import('../server/agents/codex-protocol.js');
const cli = import('../server/agents/cli.js');

function scope() {
  const dir = fs.mkdtempSync(path.join(root, 'scope-'));
  const cwd = path.join(dir, 'work space');
  const home = path.join(dir, 'home');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(cwd, 'sentinel'), 'untouched');
  return { cwd, home };
}

async function fixture(t, mode = 'normal', dirs = scope(), options = {}) {
  const { spawnAgentStdio } = await cli;
  const { createCodexProtocol } = await protocol;
  const events = [];
  const { cwd, home } = dirs;
  const calls = () => {
    try { return fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n'); }
    catch { return []; }
  };
  const child = spawnAgentStdio({
    executable: process.execPath,
    args: [path.join(__dirname, 'fixtures', 'codex-interactive-server.cjs'), mode], cwd,
    env: { SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home, HOME: home, USERPROFILE: home, CODEX_HOME: home },
  });
  const session = createCodexProtocol({ child, cwd, home, instanceId: 'test-' + mode, ...options,
    onEvent(event) { events.push(event); options.onEvent?.(event); } });
  t.after(async () => {
    const receipt = await session.close();
    assert.equal(receipt.exited, true);
    assert.equal(receipt.cleanup, 'unknown');
    assert.equal(receipt.instanceId, 'test-' + mode);
    assert.equal(JSON.stringify(events).includes(secret), false);
    if (fs.existsSync(path.join(cwd, 'sentinel'))) {
      assert.deepEqual(fs.readdirSync(cwd), ['sentinel']);
      assert.equal(fs.readFileSync(path.join(cwd, 'sentinel'), 'utf8'), 'untouched');
    }
    assert.equal(child.exitCode, 0, 'fixture exited abnormally');
  });
  return { session, calls, events, child };
}

for (const mode of ['queue-full', 'not-writable', 'write-throws', 'write-error']) {
  test(mode + ' distinguishes local turn rejection from an attempted pipe write', async t => {
    let child;
    const result = await fixture(t, 'normal', scope(), {
      expectedAccount: 'user-test',
      guard(stage) {
        if (stage !== 'turn') return;
        if (mode === 'queue-full') Object.defineProperty(child.stdin, 'writableLength', { value: 512 * 1024 });
        if (mode === 'not-writable') Object.defineProperty(child.stdin, 'writable', { value: false });
        if (mode === 'write-throws') child.stdin.write = () => { throw Error('fixture pipe write failure'); };
        if (mode === 'write-error') child.stdin.write = () => {
          queueMicrotask(() => child.stdin.emit('error', Error('fixture pipe write failure')));
          return false;
        };
      },
    });
    child = result.child;
    await result.session.start({ model });
    const local = mode === 'queue-full' || mode === 'not-writable';
    await assert.rejects(result.session.turn({ text: 'must not replay this turn' }), {
      code: local ? 'transport_blocked' : 'transport_error', acceptance: local ? 'not_sent' : 'unknown',
    });
    await result.session.close();
    assert.equal(result.calls().filter(name => name === 'turn/start').length, 0);
  });
}

test('read-only input remains capped before any turn request', async t => {
  const { session, calls } = await fixture(t);
  await session.start({ model });
  await assert.rejects(session.turn({ text: 'q'.repeat(64001) }), { code: 'invalid_input', acceptance: 'not_sent' });
  assert(!calls().includes('turn/start'));
  assert.equal((await session.turn({ text: 'still usable' })).status, 'completed');
});

test('production actions remain closed without a qualified owner, regardless of untrusted flags', async () => {
  const { createCodexInteractive } = await import('../server/agents/codex-interactive.js');
  const driver = createCodexInteractive({ ...scope(), available: true, qualified: true, env: process.env, instanceId: 'own' });
  for (const method of ['start', 'turn', 'history', 'interrupt']) {
    await assert.rejects(driver[method]({ model, threadId, text: 'x' }), { code: 'qualification_required', acceptance: 'not_sent' });
  }
  assert.deepEqual(await driver.close(), { instanceId: 'own', exited: true, cleanup: 'confirmed', launched: false });
  assert.equal((await driver.probe()).reason, 'closed');
});

test('stdio handshake, paged model slug, two turns, split UTF-8, owner and replay isolation', async t => {
  const { session, events, calls } = await fixture(t);
  assert.deepEqual(await session.probe(), { available: false, reason: 'qualification_required', models: [{ id: model, name: 'Small' }] });
  assert.deepEqual(await session.start({ model }), { model, threadId });
  for (let i = 1; i <= 2; i++) {
    const promise = session.turn({ text: 'q' + i });
    await assert.rejects(session.turn({ text: 'second' }), { code: 'busy' });
    assert.deepEqual(await promise, { status: 'completed', turnId: 'turn-' + i, text: '你好🌿' + i });
  }
  assert.deepEqual(events.map(e => e.type), [...Array(2)].flatMap(() => ['accepted', 'unsupported', 'delta', 'delta', 'terminal']));
  assert(events.every((e, i) => e.threadId === threadId && e.instanceId === 'test-normal' &&
    e.source === 'codex' && e.seq === i + 1 && e.turnId === (i < 5 ? 'turn-1' : 'turn-2')));
  assert.equal(calls().filter(v => v === 'turn/start').length, 2);
  assert.deepEqual(calls().slice(0, 5), ['initialize', 'initialized', 'account/read', 'model/list', 'model/list']);
});

test('restart reads only bound text history before resume, then continues with a fresh turn', async t => {
  const dirs = scope();
  const first = await fixture(t, 'normal', dirs);
  await first.session.start({ model });
  await first.session.turn({ text: 'first' });
  await first.session.close();
  const { session, calls } = await fixture(t, 'normal', dirs, { resumeThreadId: threadId });
  assert.deepEqual(await session.history({ threadId }), { threadId, turns: [
    { turnId: 'turn-1', status: 'completed', messages: [
      { role: 'user', text: 'first' }, { role: 'assistant', text: '你好🌿1' },
    ] },
  ] });
  assert(!calls().includes('thread/resume'));
  await session.start({ model, threadId });
  assert.equal((await session.turn({ text: 'second' })).turnId, 'turn-2');
  assert.equal(calls().filter(v => v === 'thread/start').length, 1);
});

test('paginated native history requires all full pages before and after resume', async t => {
  const dirs = scope();
  const first = await fixture(t, 'page-full', dirs);
  await first.session.start({ model });
  for (const text of ['first', 'next']) await first.session.turn({ text });
  await first.session.close();
  const { session, calls } = await fixture(t, 'page-full', dirs, { resumeThreadId: threadId });
  const { turns } = await session.history({ threadId });
  assert.deepEqual(turns.map(t => t.messages[0].text), ['first', 'next']);
  await session.start({ model, threadId });
  assert.equal(calls().filter(v => v === 'thread/turns/list').length, 6);
  assert.equal((await session.turn({ text: 'third' })).turnId, 'turn-3');
});

test('declines early, replayed and expired requests exactly once, no grants or raw data', async t => {
  const { session, events, calls } = await fixture(t, 'deny');
  await session.start({ model });
  await session.turn({ text: 'q' });
  await session.close();
  assert.deepEqual(calls().filter(v => v.startsWith('deny-')), ['deny-1', 'deny-2', 'deny-3', 'deny-4', 'deny-5']);
  assert.equal(events.filter(e => e.type === 'approval_denied').length, 4);
});

for (const [mode, code] of Object.entries({
  version: 'handshake_mismatch', 'wrong-client': 'handshake_mismatch', 'old-client': 'handshake_mismatch',
  'auto-review': 'permission_mismatch',
  login: 'login_required', cursor: 'catalog_incomplete', 'wrong-home': 'handshake_mismatch',
  'bad-json': 'invalid_frame', 'invalid-utf8': 'invalid_frame', oversize: 'frame_limit', silent: 'request_timeout',
  write: 'permission_mismatch', network: 'permission_mismatch', approval: 'permission_mismatch', 'wrong-model': 'binding_mismatch',
})) {
  test(mode + ' blocks start', async t => {
    const { session, calls } = await fixture(t, mode, scope(), mode === 'silent' ? { timeoutMs: 350 } : {});
    await assert.rejects(session.start({ model }), { code });
    assert(!calls().includes('turn/start'));
    if (mode === 'login') assert(!calls().includes('model/list'));
  });
}

for (const [mode, code] of Object.entries({
  'wrong-thread': 'thread_mismatch', 'old-cwd': 'thread_mismatch', 'resume-swap': 'thread_mismatch',
  paginated: 'history_incomplete', 'page-cycle': 'history_incomplete',
  partial: 'history_incomplete', 'changed-history': 'history_mismatch',
})) {
  test(mode + ' cannot resume or fall back to a fresh thread', async t => {
    const dirs = scope();
    fs.writeFileSync(path.join(dirs.home, 'turns.json'), '[{"id":"old","status":"completed","items":[]}]');
    const { session, calls } = await fixture(t, mode, dirs, { resumeThreadId: threadId });
    await assert.rejects(session.start({ model, threadId }), { code });
    assert(!calls().includes('thread/start'));
    if (!['changed-history', 'resume-swap'].includes(mode)) assert(!calls().includes('thread/resume'));
  });
}

for (const [mode, code, acceptance] of [
  ['lost', 'disconnected', 'unknown'], ['disconnect', 'disconnected', 'accepted'],
  ['rejected', 'native_rejected', 'rejected'], ['switch', 'account_changed', 'not_sent'],
  ['removed', 'model_unavailable', 'not_sent'], ['switch-event', 'account_changed', 'accepted'],
  ['rerouted', 'binding_changed', 'accepted'], ['tool', 'tool_not_allowed', 'accepted'],
  ['unknown-request', 'unsupported_request', 'unknown'],
]) {
  test(mode + ' invalidates the binding, no replay', async t => {
    const { session, calls } = await fixture(t, mode);
    await session.start({ model });
    await assert.rejects(session.turn({ text: 'q' }), { code, acceptance });
    await assert.rejects(session.turn({ text: 'do not retry' }));
    await session.close();
    assert.equal(calls().filter(s => s === 'turn/start').length, acceptance === 'not_sent' ? 0 : 1);
    if (mode === 'unknown-request') assert(calls().includes('deny-11'));
  });
}

test('profile directory replaced at the same path invalidates the old binding', async t => {
  const dirs = scope();
  const { session } = await fixture(t, 'normal', dirs);
  await session.start({ model });
  fs.renameSync(dirs.home, dirs.home + '-old');
  fs.mkdirSync(dirs.home);
  await assert.rejects(session.turn({ text: 'q' }), { code: 'scope_changed', acceptance: 'not_sent' });
  assert(!fs.existsSync(path.join(dirs.home, 'calls')));
  assert(!fs.readFileSync(path.join(dirs.home + '-old', 'calls'), 'utf8').includes('turn/start'));
});

test('failed is not completed even with answer content', async t => {
  const { session } = await fixture(t, 'failed');
  await session.start({ model });
  assert.equal((await session.turn({ text: 'q' })).status, 'failed');
});

for (const mode of ['wait', 'late-start', 'no-terminal']) {
  test(mode + ' interrupt requires a terminal, not just acknowledgement', async t => {
    let ready;
    const accepted = new Promise(resolve => { ready = resolve; });
    const { session, calls } = await fixture(t, mode, scope(), {
      interruptTimeoutMs: 500, onEvent(e) { if (e.type === 'accepted') ready(); },
    });
    await session.start({ model });
    const turn = session.turn({ text: 'q' });
    await Promise.race([accepted, turn]);
    const stops = [turn, session.interrupt(), session.interrupt()];
    if (mode !== 'no-terminal') {
      const [result, a, b] = await Promise.all(stops);
      if (mode === 'late-start') {
        assert(calls().indexOf('admitted') >= 0 && calls().indexOf('admitted') < calls().indexOf('turn/interrupt'));
      }
      assert.equal(result.status, 'interrupted');
      assert.deepEqual(a, { turnId: 'turn-1', status: 'interrupted' });
      assert.deepEqual(a, b);
    } else {
      for (const result of await Promise.allSettled(stops)) assert.equal(result.reason?.code, 'interrupt_unconfirmed');
    }
    assert.equal(calls().filter(v => v === 'turn/interrupt').length, 1);
  });
}

test('concurrent close awaits asynchronous exit and keeps cleanup evidence separate', async t => {
  const { session, calls } = await fixture(t, 'async-exit');
  await session.start({ model });
  const [first, second] = await Promise.all([session.close(), session.close()]);
  assert.deepEqual(first, second);
  assert.equal(calls().at(-1), 'exited');
});

test('the production protocol ceiling allows only initialize and initialized', async t => {
  const { session, calls } = await fixture(t, 'normal', scope(), { handshakeOnly: true });
  assert.deepEqual(await session.probe(), { available: false, reason: 'qualification_required', models: [] });
  for (const action of ['start', 'turn', 'history', 'interrupt']) {
    await assert.rejects(session[action]({ threadId, model, text: 'q' }), { code: 'qualification_required' });
  }
  await session.close();
  assert.deepEqual(calls(), ['initialize', 'initialized']);
});

test('a thread from another owner cannot be read or resumed', async t => {
  for (const name of ['start', 'history']) {
    const { session, calls } = await fixture(t, 'normal', scope(), { resumeThreadId: 'different' });
    await assert.rejects(session[name]({ threadId, model }), { code: 'thread_mismatch' });
    await session.close();
    assert(!calls().some(call => call.startsWith('thread/')));
  }
});

test('stop between local write and native acknowledgement targets only that turn', async t => {
  const dirs = scope();
  const { session, calls } = await fixture(t, 'stop-early', dirs);
  await session.start({ model });
  const turn = session.turn({ text: 'q' });
  const deadline = Date.now() + 5000;
  while (!calls().includes('turn/start') && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  assert(calls().includes('turn/start'));
  const stop = session.interrupt();
  fs.writeFileSync(path.join(dirs.home, 'ack'), '');
  assert.equal((await turn).status, 'interrupted');
  assert.deepEqual(await stop, { status: 'interrupted', turnId: 'turn-1' });
  assert.equal(calls().filter(v => v === 'turn/interrupt').length, 1);
});

test('stop before dispatch does not send any turn', async t => {
  const { session, calls } = await fixture(t);
  await session.start({ model });
  const results = await Promise.allSettled([session.turn({ text: 'q' }), session.interrupt()]);
  for (const result of results) {
    assert.equal(result.reason?.code, 'cancelled_before_send');
    assert.equal(result.reason?.acceptance, 'not_sent');
  }
  assert(!calls().some(v => v.startsWith('turn/')));
});

test('registry keeps the explicit stdio factory separate from batch detection', async () => {
  const { createAgentRegistry } = await import('../server/agents/index.js');
  const { createCodexInteractive } = await import('../server/agents/codex-interactive.js');
  const registry = createAgentRegistry({ env: {} });
  assert.equal(registry.get('codex').createInteractive, createCodexInteractive);
  assert.equal(typeof registry.get('codex').start, 'function');
  assert.equal(registry.get('pi').createInteractive, undefined);
  const session = registry.get('codex').createInteractive({ cwd: scope().cwd });
  assert.equal((await session.close()).launched, false);
});
