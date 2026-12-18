/* Offline, deterministic fault regression for the opt-in live driver.
 * No Pi/SDK/browser/model/network. Writes are TEMP fixtures only. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { randomUUID, createHash } = require('node:crypto');
const { readSelectedConfig, prepareIsolatedModel } = require('./fixtures/native-subagent-live-config.cjs');
const { createRpcWaiters } = require('./fixtures/native-subagent-live-rpc.cjs');
const { known, same, descendants, desktopSnapshot, exitVerdict, createTracker, waitForVerdict, stopObserved, workloadIdentity } = require('./fixtures/native-subagent-live-process.cjs');
const { hashJson, nativeEntries, findFixtureSession, liveHoldCall, mapBatch, validatePhases, observedWaiting, coordinateCancellation, transientHistory } = require('./fixtures/native-subagent-live-evidence.cjs');
const { readLocal, scanIsolation, safeReport, writeEvidence } = require('./fixtures/native-subagent-live-privacy.cjs');
const openBrowser = require('./fixtures/native-subagent-live-browser.cjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const clone = value => structuredClone(value);
const tests = [], temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-live-driver-'));
let counter = 0;
const fixture = name => { const root = path.join(temp, ++counter + '-' + name); fs.mkdirSync(root); return root; };
const test = (name, fn) => tests.push({ name, fn });
const tick = () => new Promise(resolve => setImmediate(resolve));
function timerFixture() {
  const timers = new Map(); let id = 0;
  return { timers, setTimer(fn) { timers.set(++id, fn); return id; }, clearTimer(id) { timers.delete(id); }, fire() { for (const fn of [...timers.values()]) fn(); } };
}
function configFixture(change = value => value) {
  const root = fixture('config'), source = path.join(root, 'source'), agent = path.join(root, 'agent');
  fs.mkdirSync(source); fs.mkdirSync(agent);
  const config = change({ providers: { fixture: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '$OFFLINE_DRIVER_KEY', models: [{ id: 'offline-model', name: 'Offline', contextWindow: 8192, maxTokens: 1024 }] } } });
  const sourceModels = path.join(source, 'models.json');
  fs.writeFileSync(sourceModels, JSON.stringify(config));
  fs.writeFileSync(path.join(source, 'auth.json'), 'ORIGINAL_AUTH_MUST_NOT_BE_READ');
  return { root, source, agent, sourceModels, provider: 'fixture', modelId: 'offline-model' };
}
function sdkFixture(options = {}) {
  const calls = [], env = options.env || { OFFLINE_DRIVER_KEY: 'offline-driver-secret-key' };
  const loadSdk = async () => ({ ModelRuntime: { async create(config) {
    calls.push(config);
    const saved = JSON.parse(fs.readFileSync(config.modelsPath, 'utf8'));
    const provider = saved.providers.fixture;
    const match = /^\$(?:\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_]+))$/.exec(provider.apiKey);
    assert.ok(match, 'SDK receives an env reference, never a literal key');
    const key = env[match[1] || match[2]];
    if (options.createError) throw Error('fake_sdk_error');
    return { isUsingOAuth() { return options.oauth === true; },
      getModel(provider, id) { return options.missingModel ? null : { provider, id }; },
      async getAuth() { if (options.authError) throw Error('fake_auth_error'); return { auth: { apiKey: options.key ?? key, headers: options.headers || {} } }; } };
  } } });
  return { calls, env, loadSdk };
}
function processRow(pid, parent, birth, command) { return { pid, parent, birth, command, commandKnown: Boolean(command), commandSha256: sha(command || '') }; }
const rootProcess = processRow(101, 9, '1000', 'node server.js --owned-fixture');
const workProcess = processRow(102, 101, '2000', 'node workload.cjs D hold 1');
const leafProcess = processRow(103, 102, '3000', 'node --fixture-descendant');
function batchFixture() {
  const labels = ['A', 'B', 'C'];
  const inputs = labels.map(key => ({ key, name: 'Task ' + key, task: 'Fixture ' + key, access: 'write', workspace: 'worktree' }));
  const anchor = { kind: 'classic', nativeSessionId: 'native-parent', branchId: 'spawn-message', turnId: 'user-entry' };
  const parentEntries = [{ type: 'session', id: 'native-parent', cwd: temp },
    { type: 'message', id: 'user-entry', timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'Fixture spawn request' }] } },
    { type: 'message', id: 'spawn-message', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'spawn-call', name: 'gui_subagent_spawn', arguments: { tasks: clone(inputs) } }] } }];
  const ledgerTasks = inputs.map(input => ({ taskId: randomUUID(), childConversationId: randomUUID(), name: input.name, task: input.task,
    access: input.access, isolation: input.workspace, parentAnchor: clone(anchor), requestKey: hashJson([anchor, 'spawn-call', input.key]) }));
  // Same createdAt and deliberately shuffled task IDs: query order is not A/B/C.
  const rows = ledgerTasks.map(task => ({ ...clone(task), createdAt: '2026-01-01T00:00:00.000Z' })).reverse();
  return { labels, inputs, parentEntries, ledgerTasks, rows, beforeTaskIds: new Set() };
}
function makeNativeFixture() {
  const root = fixture('native-phases'), workload = path.join(root, 'workload.cjs');
  const source = fs.readFileSync(path.join(__dirname, 'fixtures/native-subagent-live-workload.cjs'), 'utf8');
  fs.writeFileSync(workload, source);
  const sourceDigest = sha(source), entries = [{ type: 'session', version: 3, id: randomUUID(), timestamp: new Date(1700000000000).toISOString(), cwd: root }];
  let now = 1700000000000, entryId = 0, parentId = null, finalOutput;
  const append = (message, at) => { const id = 'entry-' + ++entryId; entries.push({ type: 'message', id, parentId, timestamp: new Date(at).toISOString(), message }); parentId = id; };
  for (let phase = 1; phase <= 12; phase++) {
    const phaseStart = now;
    append({ role: 'assistant', content: [{ type: 'toolCall', id: 'bash-' + phase, name: 'bash', arguments: { command: 'node workload.cjs A soak ' + phase, timeout: 60 } }] }, phaseStart - 1000);
    let interval, stopped = false, output;
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
    const fixtureFs = { ...fs, existsSync: file => fs.existsSync(path.resolve(root, file)),
      readFileSync: (file, ...args) => fs.readFileSync(path.resolve(root, file), ...args),
      writeFileSync: (file, ...args) => fs.writeFileSync(path.resolve(root, file), ...args),
      renameSync: (from, to) => fs.renameSync(path.resolve(root, from), path.resolve(root, to)) };
    vm.runInNewContext(source, { require: name => name === 'node:fs' ? fixtureFs : require(name), __filename: workload, process: { cwd: () => root, env: { PI_GUI_NATIVE_FIXTURE_PARENT: temp }, argv: ['node', workload, 'A', 'soak', String(phase)], pid: 4321,
      exit(code) { throw Error('unexpected_workload_exit_' + code); } }, Date: Clock, console: { log(value) { output = value; } },
      setInterval(fn) { interval = fn; return 1; }, clearInterval() { stopped = true; } }, { filename: workload });
    while (!stopped) { now += 200; interval(); }
    finalOutput = JSON.parse(fs.readFileSync(path.join(root, 'result-A.json'), 'utf8'));
    assert.equal(finalOutput.phaseRuntimeMs, 26000);
    append({ role: 'toolResult', toolCallId: 'bash-' + phase, toolName: 'bash', content: [{ type: 'text', text: output }], isError: false, durationMs: 16000, timestamp: now }, now);
    append({ role: 'assistant', content: [{ type: 'toolCall', id: 'read-' + phase, name: 'read', arguments: { path: 'result-A.json' } }] }, now + 100);
    append({ role: 'toolResult', toolCallId: 'read-' + phase, toolName: 'read', content: [{ type: 'text', text: JSON.stringify(finalOutput, null, 2) + '\n' }], isError: false, durationMs: 20, timestamp: now + 120 }, now + 120);
    now = phaseStart + 47000; // controlled scheduler/other-child time, NOT inference
  }
  append({ role: 'assistant', content: [{ type: 'toolCall', id: 'write-report', name: 'write', arguments: { path: 'report-A.txt', content: 'NATIVE_A_VERIFIED\n' } }] }, now);
  append({ role: 'toolResult', toolCallId: 'write-report', toolName: 'write', content: [{ type: 'text', text: 'Successfully wrote fixture report' }], isError: false, durationMs: 1, timestamp: now + 1 }, now + 1);
  append({ role: 'assistant', content: [{ type: 'text', text: 'NATIVE_A_VERIFIED; fixture measured values checked.' }] }, now + 10);
  const file = path.join(root, 'session.jsonl'); fs.writeFileSync(file, entries.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { entries, root, file, options: { label: 'A', cwd: root, sourceDigest, workloadDigest: sourceDigest, finalOutput } };
}
const native = makeNativeFixture();
const nativeCheck = (change = () => {}, optionChange = () => {}) => { const entries = clone(native.entries), options = clone(native.options); change(entries); optionChange(options); return validatePhases(entries, options); };
test('VM workload relative fs operations stay in TEMP fixture, not repository cwd', () => {
  const repositoryRoot = path.resolve(__dirname, '..');
  assert.notEqual(native.root, repositoryRoot);
  for (const name of ['started-A.json', 'result-A.json', 'replay-A.json', 'replay-A.json.tmp']) assert.equal(fs.existsSync(path.join(repositoryRoot, name)), false);
  assert.equal(fs.existsSync(path.join(native.root, 'started-A.json')), true);
  assert.equal(fs.existsSync(path.join(native.root, 'result-A.json')), true);
});
const bashCall = (entries, n = 1) => entries.find(row => row.message?.content?.some(part => part.id === 'bash-' + n)).message.content[0];
const toolResult = (entries, id) => entries.find(row => row.message?.role === 'toolResult' && row.message.toolCallId === id).message;

// 1. Config preflight, before SDK import and without an original auth read.
test('no-opt-in guard imports/spawns/writes nothing', () => {
  const source = fs.readFileSync(path.join(__dirname, 'native-subagent-live.cjs'), 'utf8');
  const stop = {}; let code, imports = 0;
  assert.throws(() => vm.runInNewContext(source, { process: { env: {}, exit(value) { code = value; throw stop; } }, console: { log() {} }, require() { imports++; throw Error('unexpected_import'); } }), error => error === stop);
  assert.equal(code, 0); assert.equal(imports, 0);
});
for (const [name, change] of [
  ['api-key shell helper', value => { value.providers.fixture.apiKey = '!node forbidden-helper.js'; }],
  ['provider header shell helper', value => { value.providers.fixture.headers = { Authorization: '!node forbidden-helper.js' }; }],
  ['model header shell helper', value => { value.providers.fixture.models[0].headers = { 'X-Key': '!node forbidden-helper.js' }; }],
  ['override header shell helper', value => { value.providers.fixture.modelOverrides = { 'offline-model': { headers: { Authorization: '!node forbidden-helper.js' } } }; }],
  ['OAuth config', value => { value.providers.fixture.oauth = 'radius'; }],
  ['custom static header', value => { value.providers.fixture.headers = { Authorization: 'not-allowed' }; }],
  ['unknown credential shape', value => { value.providers.fixture.credentials = { command: 'must-not-execute' }; }],
  ['composite credential template', value => { value.providers.fixture.apiKey = 'literal-$OFFLINE_DRIVER_KEY'; }],
]) test('preflight rejects ' + name + ' before SDK load', async () => {
  const cfg = configFixture(value => { change(value); return value; }); let imports = 0;
  await assert.rejects(prepareIsolatedModel({ ...cfg, loadSdk: async () => { imports++; throw Error('must_not_import'); } }));
  assert.equal(imports, 0); assert.deepEqual(fs.readdirSync(cfg.agent), []);
});
test('SDK parses only isolated selected provider and has no network/refresh', async () => {
  const cfg = configFixture(), fake = sdkFixture();
  const original = fs.readFileSync(cfg.sourceModels);
  const result = await prepareIsolatedModel({ ...cfg, ...fake });
  assert.equal(result.source, 'models-json-environment-reference'); assert.equal(result.key, fake.env.OFFLINE_DRIVER_KEY);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].modelsPath, path.join(cfg.agent, 'models.json')); assert.equal(fake.calls[0].authPath, path.join(cfg.agent, 'auth.json'));
  assert.equal(fake.calls[0].allowModelNetwork, false); assert.equal(fake.calls[0].refreshOnCreate, false);
  assert.ok(original.equals(fs.readFileSync(cfg.sourceModels))); assert.equal(fs.existsSync(path.join(cfg.agent, 'auth.json')), false);
  assert.ok(!fs.readFileSync(path.join(cfg.agent, 'models.json'), 'utf8').includes(result.key));
});
test('literal key is SDK-parsed via temporary env, never called environment source or written', async () => {
  const cfg = configFixture(value => { value.providers.fixture.apiKey = 'offline-literal-private-key'; return value; });
  const fake = sdkFixture({ env: {} });
  const result = await prepareIsolatedModel({ ...cfg, ...fake });
  assert.equal(result.key, 'offline-literal-private-key'); assert.equal(result.source, 'models-json-literal');
  assert.deepEqual(fake.env, {}); assert.ok(!fs.readFileSync(path.join(cfg.agent, 'models.json'), 'utf8').includes(result.key));
});
test('non-selected command configuration never reaches SDK', async () => {
  const cfg = configFixture(value => { value.providers.other = { apiKey: '!must-not-run' }; return value; });
  const fake = sdkFixture(); await prepareIsolatedModel({ ...cfg, ...fake });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(fake.calls[0].modelsPath)).providers), ['fixture']);
});
for (const [name, options] of [['SDK create failure', { createError: true }], ['SDK auth failure', { authError: true }], ['unexpected OAuth', { oauth: true }], ['missing selected model', { missingModel: true }], ['unexpected custom headers', { headers: { 'X-Key': 'private' } }]]) test(name + ' clears temporary env and leaves reference-only config', async () => {
  const cfg = configFixture(value => { value.providers.fixture.apiKey = 'offline-literal-private-key'; return value; });
  const fake = sdkFixture({ ...options, env: {} });
  await assert.rejects(prepareIsolatedModel({ ...cfg, ...fake }));
  assert.deepEqual(fake.env, {}); assert.ok(!fs.readFileSync(path.join(cfg.agent, 'models.json'), 'utf8').includes('offline-literal-private-key'));
});
test('public provider sentinel is explicit rather than a secret claim', async () => {
  const cfg = configFixture(), fake = sdkFixture({ key: 'fixture' });
  assert.equal((await prepareIsolatedModel({ ...cfg, ...fake })).publicProviderSentinel, true);
});
test('preflight rejects malformed and oversized JSON locally', () => {
  const cfg = configFixture(); fs.writeFileSync(cfg.sourceModels, '{');
  assert.throws(() => readSelectedConfig(cfg.sourceModels, 'fixture', 'offline-model'));
  fs.writeFileSync(cfg.sourceModels, ' '.repeat(2 * 1024 * 1024 + 1));
  assert.throws(() => readSelectedConfig(cfg.sourceModels, 'fixture', 'offline-model'));
});

// 2. HTTP/RPC failures cannot leave timers, waiters, or detached rejections.
test('RPC handles synchronous response before HTTP acknowledgement', async () => {
  const time = timerFixture(), rpc = createRpcWaiters(time);
  const value = await rpc.request('a', async () => { rpc.deliver({ id: 'a', success: true, data: { fixture: true } }); return { ok: true }; });
  assert.deepEqual(value, { fixture: true }); assert.equal(rpc.size, 0); assert.equal(time.timers.size, 0);
});
for (const [name, send] of [['HTTP reject', async () => { throw Error('http_failure'); }], ['HTTP non-ok', async () => ({ ok: false })], ['HTTP synchronous throw', () => { throw Error('send_failure'); }]]) test('RPC ' + name + ' cancels waiter/timer without unhandled rejection', async () => {
  const time = timerFixture(), rpc = createRpcWaiters(time), unhandled = [];
  const onUnhandled = error => unhandled.push(error); process.on('unhandledRejection', onUnhandled);
  try { await assert.rejects(rpc.request('a', send)); time.fire(); await tick(); assert.equal(rpc.size, 0); assert.equal(time.timers.size, 0); assert.equal(unhandled.length, 0); }
  finally { process.removeListener('unhandledRejection', onUnhandled); }
});
test('RPC result rejection is handled while HTTP is still pending', async () => {
  const time = timerFixture(), rpc = createRpcWaiters(time); let finishHttp;
  const promise = rpc.request('a', () => new Promise(resolve => { finishHttp = resolve; }));
  const rejected = assert.rejects(promise, /rpc_failed/);
  await tick(); rpc.deliver({ id: 'a', success: false }); await rejected;
  finishHttp({ ok: true }); await tick(); assert.equal(time.timers.size, 0); assert.equal(rpc.size, 0);
});
test('RPC timeout aborts pending HTTP and clears all ownership', async () => {
  const time = timerFixture(), rpc = createRpcWaiters(time); let signal;
  const rejected = assert.rejects(rpc.request('a', async value => { signal = value; return new Promise(() => {}); }), /rpc_timeout/);
  await tick(); time.fire(); await rejected;
  assert.equal(signal.aborted, true); assert.equal(rpc.size, 0); assert.equal(time.timers.size, 0);
});
test('RPC close disposes outstanding waiters and timers', async () => {
  const time = timerFixture(), rpc = createRpcWaiters(time);
  const rejected = assert.rejects(rpc.request('a', async () => ({ ok: true })), /rpc_failed/);
  rpc.close(); await rejected; assert.equal(rpc.size, 0); assert.equal(time.timers.size, 0);
});

// 3/7. Browser spawn/no-CDP cleanup and captured process identities.
test('identity equality requires command, creation time, and PID', () => {
  assert.equal(known(rootProcess), true); assert.equal(same(rootProcess, clone(rootProcess)), true);
  for (const changed of [{ pid: 99 }, { birth: '9999' }, { commandSha256: sha('different') }, { commandKnown: false }]) assert.equal(same(rootProcess, { ...rootProcess, ...changed }), false);
});
test('process family captures descendants but not a reused-parent older process', () => {
  const unrelated = processRow(104, 101, '500', 'older-process');
  assert.deepEqual(descendants([rootProcess, workProcess, leafProcess, unrelated], rootProcess).map(p => p.pid), [101, 102, 103]);
    assert.deepEqual(descendants([rootProcess, { ...unrelated, commandKnown: false }], rootProcess).map(p => p.pid), [101]);
});
test('unknown descendant identity fails closed rather than disappearing from family', () => {
  assert.throws(() => descendants([rootProcess, { ...workProcess, commandKnown: false }], rootProcess), /identity_unknown/);
});
  test('a proven exited process can link known surviving descendants without being signaled', async () => {
    const exited = { ...workProcess, commandKnown: false, exited: true };
    const snapshot = () => [rootProcess, exited, leafProcess];
    assert.deepEqual(descendants(snapshot(), rootProcess).map(p => p.pid), [101, 103]);
    assert.equal(exitVerdict([workProcess], snapshot()).confirmed, true);
    const result = await stopObserved([workProcess], {snapshot,terminate:()=>assert.fail('exited process must not be signaled')});
    assert.equal(result.confirmed, true);
  });
test('desktop helper needs an exit signal and zero handles, and still links surviving children', () => {
  const retired = { ...workProcess, kind: 'pi gui.exe', commandKnown: false, drained: true, exitSignaled: true };
  const read = patch => desktopSnapshot({ snapshot: () => [rootProcess, { ...retired, ...patch }, leafProcess] });
  assert.deepEqual(descendants(read({}), rootProcess).map(p => p.pid), [101, 103]);
  for (const patch of [{ drained: false }, { exitSignaled: false }, { exitSignaled: null },
    { birth: '' }, { kind: 'other' }]) {
    assert.throws(() => descendants(read(patch), rootProcess), /process_identity_unknown/);
  }
  assert.equal(read({ commandKnown: true })[1].exited, undefined);
  assert.throws(() => desktopSnapshot({ snapshot() { throw Error('unavailable'); } }), /unavailable/);
});
test('tracker remembers orphan identities observed BEFORE abort', () => {
  const tracker = createTracker({ pid: 101, marker: '--owned-fixture' });
  tracker.capture([rootProcess, workProcess, leafProcess]);
  // Root exited and leaf reparented: a post-abort family walk alone would miss it.
  const after = [{ ...leafProcess, parent: 999 }];
  assert.deepEqual(tracker.capture(after), []);
  assert.equal(tracker.verify(after).residual, 1); assert.equal(tracker.verify(after).confirmed, false);
});
test('tracker refuses to adopt a reused root PID', () => {
  const tracker = createTracker({ pid: 101, marker: '--owned-fixture' }); tracker.capture([rootProcess]);
  const reused = { ...rootProcess, birth: '9000' };
  assert.deepEqual(tracker.capture([reused]), []); assert.equal(tracker.verify([reused]).confirmed, true); assert.equal(tracker.observed.length, 1);
});
test('unknown snapshot/identity cannot qualify process exit', () => {
  assert.equal(exitVerdict([rootProcess], [{ ...rootProcess, birth: '' }]).confirmed, false);
  assert.equal(exitVerdict([rootProcess], null).confirmed, false);
  assert.equal(exitVerdict([], []).confirmed, false);
});
test('a recycled PID with an unreadable command is not an unknown residual', () => {
  const reused = { ...rootProcess, birth: '9000', commandKnown: false, commandSha256: '' };
  assert.deepEqual(exitVerdict([rootProcess], [reused]), { confirmed: true, residual: 0, unknown: 0 });
});
test('final cleanup verdict waits out a transient unknown identity but never a residual', async () => {
  const sequence = [{ confirmed: false, residual: 0, unknown: 2 }, { confirmed: false, residual: 0, unknown: 1 }, { confirmed: true, residual: 0, unknown: 0 }];
  let calls = 0;
  const settled = await waitForVerdict(() => sequence[Math.min(calls++, sequence.length - 1)], { sleep: tick, timeoutMs: 1000 });
  assert.equal(settled.confirmed, true); assert.equal(calls, 3);
  let residualCalls = 0;
  const residual = await waitForVerdict(() => { residualCalls++; return { confirmed: false, residual: 1, unknown: 0 }; }, { sleep: tick, timeoutMs: 1000 });
  assert.equal(residual.confirmed, false); assert.equal(residualCalls, 1);
});
test('fallback never kills PID-reused or unknown identities', async () => {
  const killed = [];
  const verdict = await stopObserved([rootProcess, workProcess], { snapshot: () => [{ ...rootProcess, birth: '9999' }, { ...workProcess, commandKnown: false }], terminate: p => killed.push(p.pid), timeoutMs: 0 });
  assert.deepEqual(killed, []); assert.equal(verdict.confirmed, false); assert.ok(verdict.unknown > 0);
});
test('fallback independently confirms known descendant-first termination', async () => {
  let all = [rootProcess, workProcess, leafProcess]; const killed = [];
  const verdict = await stopObserved(all, { snapshot: () => all, terminate: p => { killed.push(p.pid); all = all.filter(item => item.pid !== p.pid); }, timeoutMs: 0 });
  assert.deepEqual(killed, [103, 102, 101]); assert.equal(verdict.confirmed, true);
});
test('failed fallback does not claim cleaned up', async () => {
  const verdict = await stopObserved([rootProcess], { snapshot: () => [rootProcess], terminate() { throw Error('fake_kill_failed'); }, timeoutMs: 0 });
  assert.equal(verdict.confirmed, false); assert.equal(verdict.errors, 1); assert.equal(verdict.residual, 1);
});
async function browserFixture(mode) {
  const world = fixture('browser'); fs.mkdirSync(path.join(world, 'evidence'));
  const child = new EventEmitter(); child.pid = mode === 'spawn-error' ? undefined : 501; child.exitCode = null;
  let all = [], snapshotCalls = 0; const killed = [];
  const deps = { executable: 'fake-browser.exe', readyAttempts: 1, exitTimeoutMs: 0, sleep: tick,
    spawn(_executable, args) {
      if (mode === 'spawn-error') process.nextTick(() => child.emit('error', Error('fake_ENOENT')));
      else {
        all = [processRow(501, 7, '1000', 'fake-browser.exe ' + args.join(' ')), processRow(502, 501, '2000', 'fake-renderer --type=renderer')];
        if (mode === 'connect-error') fs.writeFileSync(path.join(world, 'browser', 'DevToolsActivePort'), '12345\n');
      }
      return child;
    },
    snapshot() { snapshotCalls++; return all; },
    terminate(p) { killed.push(p.pid); all = all.filter(item => item.pid !== p.pid); if (p.pid === 501) { child.exitCode = 0; child.emit('exit', 0); } },
    async fetch() { return { async json() { return [{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:12345/devtools/page/fake' }]; } }; },
    WebSocket: class { constructor() { this.readyState = 0; process.nextTick(() => this.onerror?.()); } close() { this.readyState = 3; } },
  };
  return { world, deps, killed, get snapshotCalls() { return snapshotCalls; } };
}
test('browser spawn error has a listener and no PID-based fallback', async () => {
  const f = await browserFixture('spawn-error');
  await assert.rejects(openBrowser({ world: f.world, url: 'http://127.0.0.1:1' }, f.deps), error => error.message === 'browser_spawn_failed' && error.browserCleanupConfirmed === true);
  assert.deepEqual(f.killed, []);
});
test('browser that never exposes CDP is cleaned up by captured identities', async () => {
  const f = await browserFixture('no-cdp');
  await assert.rejects(openBrowser({ world: f.world, url: 'http://127.0.0.1:1' }, f.deps), error => error.message === 'browser_not_ready' && error.browserCleanupConfirmed === true);
  assert.deepEqual(f.killed, [502, 501]); assert.ok(f.snapshotCalls >= 4);
});
test('browser CDP connection error still cleans up the owned process family', async () => {
  const f = await browserFixture('connect-error');
  await assert.rejects(openBrowser({ world: f.world, url: 'http://127.0.0.1:1' }, f.deps), error => error.message === 'browser_connection_failed' && error.browserCleanupConfirmed === true);
  assert.deepEqual(f.killed, [502, 501]);
});
test('browser identity query failure is unconfirmed and does not blind-kill', async () => {
  const f = await browserFixture('no-cdp'); f.deps.snapshot = () => { throw Error('fake_query_failure'); };
  await assert.rejects(openBrowser({ world: f.world, url: 'http://127.0.0.1:1' }, f.deps), error => error.browserCleanupConfirmed === false);
  assert.deepEqual(f.killed, []);
});

// 4. Label -> request key -> task -> conversation, not query order.
test('same-time shuffled query rows map by verified label/key', () => {
  const f = batchFixture(), map = mapBatch(f.labels, f.rows, f);
  assert.deepEqual([...map.keys()], ['A', 'B', 'C']); assert.equal(map.get('A').taskId, f.ledgerTasks[0].taskId);
});
test('spawn argument order may differ without changing verified label mapping', () => {
  const f = batchFixture(); f.parentEntries[2].message.content[0].arguments.tasks.reverse();
  assert.equal(mapBatch(f.labels, f.rows, f).get('B').taskId, f.ledgerTasks[1].taskId);
});
for (const [name, change] of [
  ['duplicate label', f => { f.rows[0].name = f.rows[1].name; }],
  ['duplicate task id', f => { f.rows[0].taskId = f.rows[1].taskId; }],
  ['duplicate conversation', f => { f.rows[0].childConversationId = f.rows[1].childConversationId; f.ledgerTasks[2].childConversationId = f.rows[0].childConversationId; }],
  ['wrong request key', f => { f.ledgerTasks[0].requestKey = sha('wrong'); }],
  ['changed input key', f => { f.parentEntries[2].message.content[0].arguments.tasks[0].key = 'Z'; }],
  ['changed task text', f => { f.rows[0].task = 'wrong'; }],
  ['missing task', f => { f.rows.pop(); }],
  ['task reused from previous batch', f => { f.beforeTaskIds.add(f.rows[0].taskId); }],
]) test('batch mapping rejects ' + name, () => { const f = batchFixture(); change(f); assert.throws(() => mapBatch(f.labels, f.rows, f)); });
test('a later spawn in the same parent scope maps through the scope stable anchor', () => {
  const f = batchFixture(), laterTasks = clone(f.inputs);
  f.parentEntries.push(
    { type: 'message', id: 'later-user', timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'Second prompt' }] } },
    { type: 'message', id: 'later-spawn-message', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'later-spawn-call', name: 'gui_subagent_spawn', arguments: { tasks: laterTasks } }] } });
  for (const input of laterTasks) {
    const task = f.ledgerTasks.find(row => row.name === input.name);
    task.requestKey = hashJson([task.parentAnchor, 'later-spawn-call', input.key]);
  }
  const map = mapBatch(f.labels, f.rows, f);
  assert.equal(map.get('A').taskId, f.ledgerTasks[0].taskId);
});
for (const [name, anchorChange] of [
  ['an anchor that is not a verified control call', { branchId: 'user-entry', turnId: 'user-entry' }],
  ['an anchor from another native session', { nativeSessionId: 'other-session' }],
  ['an anchor whose turn does not own the anchor message', { turnId: 'other-turn' }],
]) test('a spawned batch rejects ' + name, () => {
  const f = batchFixture(), anchor = { ...f.ledgerTasks[0].parentAnchor, ...anchorChange };
  for (const task of f.ledgerTasks) { task.parentAnchor = clone(anchor); task.requestKey = hashJson([anchor, 'spawn-call', task.name.slice(-1)]); }
  assert.throws(() => mapBatch(f.labels, f.rows, f));
});
test('a spawned batch rejects an anchor that appears after the matched spawn call', () => {
  const f = batchFixture(), anchor = { ...f.ledgerTasks[0].parentAnchor, branchId: 'later-status', turnId: 'user-entry' };
  f.parentEntries.push({ type: 'message', id: 'later-status', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'status-call', name: 'gui_subagent_status', arguments: {} }] } });
  for (const task of f.ledgerTasks) { task.parentAnchor = clone(anchor); task.requestKey = hashJson([anchor, 'spawn-call', task.name.slice(-1)]); }
  assert.throws(() => mapBatch(f.labels, f.rows, f));
});

// 5. Real-shaped JSONL must prove each model-directed phase and matched result.
test('only transient parent history availability is retried', () => {
  assert.equal(transientHistory('history_unavailable'), true);
  assert.equal(transientHistory('native_history_unavailable'), true);
  assert.equal(transientHistory('invalid_request'), false);
  assert.equal(transientHistory(undefined), false);
});
test('a live session locator can be found uniquely in its isolated Pi session directory', () => {
  const sessions=fixture('session-locator'), one=path.join(sessions,'first'), two=path.join(sessions,'second');
  fs.mkdirSync(one); fs.mkdirSync(two);
  const id=randomUUID(), name='2026-01-01T00-00-00-000Z_'+id+'.jsonl';
  assert.equal(findFixtureSession(temp,sessions,id),null);
  fs.writeFileSync(path.join(one,name),'fixture');
  assert.equal(findFixtureSession(temp,sessions,id),path.join(one,name));
  fs.writeFileSync(path.join(two,name),'another fixture');
  assert.throws(()=>findFixtureSession(temp,sessions,id),/identity_changed/);
  assert.throws(()=>findFixtureSession(temp,sessions,'../outside'),/identity_changed/);
});
test('VM-accelerated real workload produces 12 real-shaped verified phase proofs', () => {
  const proof = nativeCheck(); assert.equal(proof.independentBashCalls, 12); assert.equal(proof.modelToolMessages, 24);
  assert.equal(proof.workloadActiveMs, 312000); assert.ok(proof.taskWallMs > 300000); assert.equal(proof.modelInferenceMs, null);
  assert.ok(native.options.finalOutput.transactions > 100000);
  const parsed = nativeEntries(temp, native.file); assert.equal(parsed.entries.length, native.entries.length); assert.equal(parsed.cwd, native.root);
});
test('one successful initial directory listing does not count as a workload phase', () => {
  const listing = { type:'message', id:'preflight', timestamp:'2026-01-01T00:00:00Z', message:{role:'assistant',
    content:[{type:'toolCall',id:'list',name:'bash',arguments:{command:'ls -la'}}]} };
  const result = { type:'message', id:'preflight-result', timestamp:'2026-01-01T00:00:01Z', message:{role:'toolResult',
    toolCallId:'list',toolName:'bash',isError:false,content:[{type:'text',text:'fixture directory'}]} };
  const withListing = entries => entries.splice(1,0,clone(listing),clone(result));
  assert.equal(nativeCheck(withListing).independentBashCalls,12);
  assert.throws(()=>nativeCheck(entries=>{withListing(entries);entries[1].message.content[0].arguments.command+=' && node workload.cjs A soak 1';}));
  assert.throws(()=>nativeCheck(entries=>{withListing(entries);entries[2].message.isError=true;}));
  assert.throws(()=>nativeCheck(entries=>{entries.push(clone(listing),clone(result));}));
});
test('multiple preflight bash calls in one assistant turn still prove twelve phases', () => {
  const callAt = 1700000000000 - 3000;
  const preflight = { type: 'message', id: 'preflight-calls', timestamp: new Date(callAt).toISOString(), message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'preflight-ls', name: 'bash', arguments: { command: 'ls -la' } },
    { type: 'toolCall', id: 'preflight-cat', name: 'bash', arguments: { command: 'cat workload.cjs 2>/dev/null | head -50' } }] } };
  const preflightResult = (id, at) => ({ type: 'message', id: 'preflight-result-' + id, timestamp: new Date(at).toISOString(),
    message: { role: 'toolResult', toolCallId: id, toolName: 'bash', isError: false, content: [{ type: 'text', text: 'fixture' }] } });
  const proof = nativeCheck(entries => entries.splice(1, 0,
    clone(preflight), preflightResult('preflight-ls', callAt + 1000), preflightResult('preflight-cat', callAt + 2000)));
  assert.equal(proof.independentBashCalls, 12);
});
test('a combined read-only preflight command still proves twelve phases', () => {
  const callAt = 1700000000000 - 3000;
  const preflight = { type: 'message', id: 'preflight-combined', timestamp: new Date(callAt).toISOString(), message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'preflight-combined-call', name: 'bash', arguments: { command: 'ls -la && cat workload.cjs 2>/dev/null | head -60' } }] } };
  const result = { type: 'message', id: 'preflight-combined-result', timestamp: new Date(callAt + 1000).toISOString(),
    message: { role: 'toolResult', toolCallId: 'preflight-combined-call', toolName: 'bash', isError: false, content: [{ type: 'text', text: 'fixture' }] } };
  const proof = nativeCheck(entries => entries.splice(1, 0, clone(preflight), clone(result)));
  assert.equal(proof.independentBashCalls, 12);
});
test('a preflight result after the first phase result cannot be trimmed from the proof', () => {
  const callAt = 1700000000000 - 3000;
  const preflight = { type: 'message', id: 'preflight-late', timestamp: new Date(callAt).toISOString(), message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'preflight-late-call', name: 'bash', arguments: { command: 'ls -la' } }] } };
  assert.throws(() => nativeCheck(entries => {
    entries.splice(1, 0, clone(preflight));
    const phaseResult = entries.findIndex(row => row.message?.role === 'toolResult' && row.message.toolCallId === 'bash-1');
    entries.splice(phaseResult + 1, 0, { type: 'message', id: 'preflight-late-result', timestamp: new Date(1700000001000).toISOString(),
      message: { role: 'toolResult', toolCallId: 'preflight-late-call', toolName: 'bash', isError: false, content: [{ type: 'text', text: 'late' }] } });
  }), /native_workload_preflight_unproven/);
});
for (const [name, change] of [
  ['single shell loop masquerading as twelve phases', entries => { bashCall(entries).arguments.command = 'for n in 1 2 3; do node workload.cjs A soak $n; done'; for (let i = entries.length - 1; i >= 0; i--) if (entries[i].message?.content?.some(part => /^bash-(?:[2-9]|1[0-2])$/.test(part.id || ''))) entries.splice(i, 1); }],
  ['combined shell command', entries => { bashCall(entries).arguments.command += ' && node workload.cjs A soak 2'; }],
  ['wrong label', entries => { bashCall(entries).arguments.command = 'node workload.cjs B soak 1'; }],
  ['shortened timeout', entries => { bashCall(entries).arguments.timeout = 1; }],
  ['duplicate toolCallId', entries => { bashCall(entries, 2).id = 'bash-1'; }],
  ['error tool result', entries => { toolResult(entries, 'bash-5').isError = true; }],
  ['missing isError proof', entries => { delete toolResult(entries, 'bash-5').isError; }],
  ['wrong toolResult id', entries => { toolResult(entries, 'bash-5').toolCallId = 'nonexistent'; }],
  ['wrong toolResult name', entries => { toolResult(entries, 'bash-5').toolName = 'read'; }],
  ['wrong intermediate read phase', entries => { toolResult(entries, 'read-4').content[0].text = toolResult(entries, 'read-3').content[0].text; }],
  ['read error', entries => { toolResult(entries, 'read-4').isError = true; }],
  ['truncated intermediate read', entries => { toolResult(entries, 'read-4').content[0].text = '{ "phase": 4'; }],
  ['missing read result', entries => { entries.splice(entries.findIndex(row => row.message?.toolCallId === 'read-4'), 1); }],
  ['next bash already in previous assistant turn', entries => { const second = entries.findIndex(row => row.message?.content?.some(part => part.id === 'bash-2')); const entry = entries.splice(second, 1)[0]; entries.splice(2, 0, entry); }],
  ['missing actual final model round', entries => { entries.pop(); }],
  ['wrong report write bytes', entries => { entries.find(row => row.message?.content?.some(part => part.id === 'write-report')).message.content[0].arguments.content = 'fake'; }],
]) test('native proof rejects ' + name, () => { assert.throws(() => nativeCheck(change)); });
test('native proof rejects changed workload source digest', () => { assert.throws(() => nativeCheck(undefined, options => { options.workloadDigest = sha('modified workload'); }), /source_changed/); });
test('native proof rejects fabricated final result JSON', () => { assert.throws(() => nativeCheck(undefined, options => { options.finalOutput.rounds++; }), /output_unproven/); });
test('resource waiting is measured separately from task wall and never called inference', () => {
  const row = (state, at, waitReason) => ({ taskId: 't', state, at: new Date(at).toISOString(), waitReason });
  assert.deepEqual(observedWaiting([row('running', 0), row('waiting', 10, 'resource'), row('running', 50), row('waiting', 60, 'approval'), row('completed', 70)], 't', new Date(70).toISOString()), { observedResourceWaitingMs: 40, observedOtherWaitingMs: 10 });
});

// 6/7. Cancel a truly started writer, then prove the other acquired the writer.
test('an exact pending hold can be attributed after an already completed shell call', () => {
  const call=(id,command,time,timeout) => ({type:'message',id,timestamp:new Date(time).toISOString(),message:{role:'assistant',
    content:[{type:'toolCall',id,name:'bash',arguments:{command,timeout}}]}});
  const result=(id,time) => ({type:'message',timestamp:new Date(time).toISOString(),message:{role:'toolResult',toolCallId:id,
    toolName:'bash',isError:false,content:[{type:'text',text:'fixture'}]}});
  const hold=call('hold','node workload.cjs D hold 1',2,960), prior=call('prior','ls -la',0);
  assert.deepEqual(liveHoldCall([prior,result('prior',1),hold],'D'),{id:'hold',completedPriorShellCalls:1});
  assert.throws(()=>liveHoldCall([prior,hold,result('prior',3)],'D'),/hold_tool_call_unproven/);
  assert.throws(()=>liveHoldCall([hold,result('hold',3)],'D'),/hold_tool_call_unproven/);
  assert.throws(()=>liveHoldCall([hold],'E'),/hold_tool_call_unproven/);
});
function coordinationFixture(first = 'E') {
  const order = []; let phase = 0;
  const options = { labels: ['D', 'E'],
    async waitAnyStarted() { order.push('started:' + first); return first; },
    async waitStarted(label) { assert.equal(phase, 1); order.push('started:' + label); },
    async capture(label) { order.push('capture:' + label); return [{ label }]; },
    async cancel(label) { assert.equal(order.at(-1), 'capture:' + label); order.push('cancel:' + label); phase = 1; },
    async cancelled(label) { order.push('cancelled:' + label); },
    async verifyExited(rows) { order.push('exited:' + rows[0].label); return { confirmed: true, observed: 1 }; },
    async stop() { assert.ok(order.at(-1).startsWith('capture:')); order.push('stop'); },
  };
  return { order, options };
}
test('serial writer cancellation accepts E first and captures each identity before its abort', async () => {
  const f = coordinationFixture(), result = await coordinateCancellation(f.options);
  assert.equal(result.cancelledLabel, 'E'); assert.equal(result.stoppedLabel, 'D');
  assert.deepEqual(f.order, ['started:E', 'capture:E', 'cancel:E', 'cancelled:E', 'exited:E', 'started:D', 'capture:D', 'stop', 'cancelled:D', 'exited:D']);
});
test('serial writer cancellation accepts D first without waiting for E concurrently', async () => {
  const f = coordinationFixture('D'), result = await coordinateCancellation(f.options);
  assert.equal(result.stoppedLabel, 'E'); assert.ok(f.order.indexOf('cancel:D') < f.order.indexOf('started:E'));
});
test('missing started marker prevents cancellation', async () => {
  const f = coordinationFixture(); f.options.waitAnyStarted = async () => { throw Error('started_marker_timeout'); };
  await assert.rejects(coordinateCancellation(f.options), /marker_timeout/); assert.deepEqual(f.order, []);
});
test('unknown first identity prevents destructive cancel and parent Stop', async () => {
  const f = coordinationFixture(); f.options.capture = async () => { throw Error('identity_unknown'); };
  await assert.rejects(coordinateCancellation(f.options), /identity_unknown/); assert.deepEqual(f.order, ['started:E']);
});
test('unconfirmed cancelled workload prevents proceeding to parent Stop', async () => {
  const f = coordinationFixture(); f.options.verifyExited = async () => ({ confirmed: false, unknown: 1 });
  await assert.rejects(coordinateCancellation(f.options), /cancel_process_exit_unconfirmed/); assert.equal(f.order.includes('stop'), false);
});
test('second writer that never starts prevents parent Stop', async () => {
  const f = coordinationFixture(); f.options.waitStarted = async () => { throw Error('started_marker_timeout'); };
  await assert.rejects(coordinateCancellation(f.options), /marker_timeout/); assert.equal(f.order.includes('stop'), false);
});
test('unconfirmed parent-stop workload remains failed', async () => {
  const f = coordinationFixture(); let calls = 0; f.options.verifyExited = async () => ({ confirmed: ++calls === 1 });
  await assert.rejects(coordinateCancellation(f.options), /stop_process_exit_unconfirmed/);
});
test('started marker must match actual workload command/process family and provenance', () => {
  const marker = { label: 'D', mode: 'hold', phase: 1, pid: 102, startedAt: new Date().toISOString(), workloadSha256: sha('fixture') };
  assert.equal(workloadIdentity([rootProcess, workProcess], [rootProcess, workProcess], marker, 'D', 'hold').pid, 102);
  for (const changed of [{ label: 'E' }, { pid: 999 }, { mode: 'soak' }, { phase: 2 }, { workloadSha256: 'bad' }]) assert.throws(() => workloadIdentity([rootProcess, workProcess], [rootProcess, workProcess], { ...marker, ...changed }, 'D', 'hold'));
  assert.throws(() => workloadIdentity([workProcess], [], marker, 'D', 'hold'));
  const forged = processRow(102, 101, '2000', 'node other.cjs D hold 1'); assert.throws(() => workloadIdentity([forged], [forged], marker, 'D', 'hold'));
});

// 8. Scan all inspectable files by bytes, refuse links/unknown, replace reports.
const secret = 'offline-driver-sensitive-key';
test('privacy scan counts actual regular files/bytes including binary artifacts', () => {
  const root = fixture('scan'); fs.mkdirSync(path.join(root, 'nested')); fs.writeFileSync(path.join(root, 'text'), 'safe'); fs.writeFileSync(path.join(root, 'nested/binary'), Buffer.from([0, 1, 2]));
  const result = scanIsolation(root, secret, 'fixture'); assert.equal(result.confirmed, true); assert.equal(result.regularFiles, 2); assert.equal(result.bytesScanned, 7); assert.equal(result.matches, 0);
});
test('privacy scan finds key spanning chunk boundary without emitting content', () => {
  const root = fixture('scan-boundary'); fs.writeFileSync(path.join(root, 'binary'), Buffer.concat([Buffer.alloc(65530), Buffer.from(secret), Buffer.alloc(20)]));
  const result = scanIsolation(root, secret, 'fixture'); assert.equal(result.matches, 1); assert.equal(result.confirmed, false); assert.ok(!JSON.stringify(result).includes(secret));
});
test('provider sentinel is explicitly classified and not counted as secret', () => {
  const root = fixture('scan-sentinel'); fs.writeFileSync(path.join(root, 'json'), '{"provider":"fixture"}');
  const result = scanIsolation(root, 'fixture', 'fixture'); assert.equal(result.publicProviderSentinel, true); assert.equal(result.matches, 0); assert.equal(result.confirmed, true);
});
test('privacy oversized file is unknown, not a pass', () => {
  const root = fixture('scan-size'); fs.writeFileSync(path.join(root, 'file'), '12345');
  const result = scanIsolation(root, secret, 'fixture', { maxFileBytes: 2 }); assert.equal(result.confirmed, false); assert.equal(result.regularFiles, 0); assert.equal(result.unknown, 1);
});
test('privacy unreadable file is unknown, not a pass', () => {
  const root = fixture('scan-unreadable'); fs.writeFileSync(path.join(root, 'file'), 'safe');
  const io = { ...fs, openSync() { throw Error('fake_EACCES'); } };
  const result = scanIsolation(root, secret, 'fixture', { io }); assert.equal(result.confirmed, false); assert.equal(result.unknown, 1);
});
test('privacy budget exhaustion remains failed', () => {
  const root = fixture('scan-budget'); fs.writeFileSync(path.join(root, 'a'), '123'); fs.writeFileSync(path.join(root, 'b'), '456');
  const result = scanIsolation(root, secret, 'fixture', { maxBytes: 4 }); assert.equal(result.confirmed, false); assert.ok(result.unknown > 0);
});
test('privacy links are rejected without reading the outside target', () => {
  const root = fixture('scan-links'), outside = fixture('outside'); fs.writeFileSync(path.join(outside, 'secret'), secret);
  fs.symlinkSync(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  const opened = [], io = { ...fs, openSync(file, flags) { opened.push(file); return fs.openSync(file, flags); } };
  const result = scanIsolation(root, secret, 'fixture', { io }); assert.equal(result.confirmed, false); assert.equal(result.linksRejected, 1); assert.deepEqual(opened, []);
  assert.throws(() => readLocal(root, path.join(root, 'link/secret')), /link_rejected/);
});
test('privacy hardlinked file cannot cause an outside-file read', () => {
  const root = fixture('scan-hardlink'), outside = fixture('hardlink-outside'); fs.writeFileSync(path.join(outside, 'file'), secret); fs.linkSync(path.join(outside, 'file'), path.join(root, 'file'));
  const result = scanIsolation(root, secret, 'fixture'); assert.equal(result.confirmed, false); assert.equal(result.regularFiles, 0); assert.equal(result.unknown, 1);
});
test('privacy detects a file changed while being scanned', () => {
  const root = fixture('scan-change'), file = path.join(root, 'file'); fs.writeFileSync(file, 'safe'); let reads = 0;
  const io = { ...fs, readSync(...args) { const result = fs.readSync(...args); if (++reads === 1) fs.appendFileSync(file, '!'); return result; } };
  const result = scanIsolation(root, secret, 'fixture', { io }); assert.equal(result.confirmed, false); assert.ok(result.unknown > 0);
});
test('secret in any report property replaces the WHOLE report with safe minimum', () => {
  const original = { completed: true, identity: { safe: true }, detail: secret, nested: { error: secret }, transitions: [secret] };
  const safe = safeReport(original, secret, 'fixture');
  assert.equal(safe.completed, false); assert.equal(safe.failure.code, 'evidence_secret_leak');
  assert.equal(safe.identity, undefined); assert.equal(safe.detail, undefined); assert.equal(safe.nested, undefined); assert.equal(safe.transitions, undefined); assert.ok(!JSON.stringify(safe).includes(secret));
});
test('summary persistence sanitizes report then scans whole isolation directory', () => {
  const root = fixture('report'); fs.mkdirSync(path.join(root, 'evidence')); fs.writeFileSync(path.join(root, 'other'), 'safe');
  const summary = writeEvidence(root, { version: 2, completed: true, detail: secret }, secret, 'fixture');
  assert.equal(summary.completed, false); assert.equal(summary.failure.code, 'evidence_secret_leak'); assert.equal(summary.privacy.scan.regularFiles, 2);
  assert.ok(!fs.readFileSync(path.join(root, 'evidence/summary.json'), 'utf8').includes(secret));
});
test('secret elsewhere in isolation forces safe minimal report', () => {
  const root = fixture('report-leak'); fs.mkdirSync(path.join(root, 'evidence')); fs.writeFileSync(path.join(root, 'session.jsonl'), secret);
  const summary = writeEvidence(root, { completed: true, identity: { safeButMustDiscard: true } }, secret, 'fixture');
  assert.equal(summary.completed, false); assert.equal(summary.failure.code, 'evidence_secret_leak'); assert.equal(summary.identity, undefined); assert.equal(summary.privacy.scan.matches, 1);
});
test('safe evidence records real scan and can remain completed', () => {
  const root = fixture('report-safe'); fs.mkdirSync(path.join(root, 'evidence'));
  const summary = writeEvidence(root, { version: 2, completed: true, passed: 1 }, secret, 'fixture');
  assert.equal(summary.completed, true); assert.equal(summary.privacy.scan.confirmed, true); assert.equal(summary.privacy.scan.regularFiles, 1);
});

(async () => {
  let passed = 0, failed = 0;
  try {
    for (const item of tests) {
      try { await item.fn(); passed++; console.log('PASS ' + item.name); }
      catch (error) { failed++; console.error('FAIL ' + item.name + '\n' + error.stack); }
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  console.log('Native subagent live driver (offline): ' + passed + '/' + tests.length + ' checks; failed=' + failed + '; skipped=0');
  if (failed) process.exitCode = 1;
})();
