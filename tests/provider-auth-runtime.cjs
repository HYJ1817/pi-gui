/* P25 offline bridge/runtime lifecycle fixtures. No real Pi or user data. */
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log('  ok  ' + name); }
const load = file => import(pathToFileURL(path.resolve(__dirname, '..', file)).href);
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function fixture(createAuthRuntimeSync, options = {}) {
  let cwd = 'fixture-A', run = 7, busy = false;
  const listeners = new Set(), calls = [], restarts = [];
  const rpc = {
    getState: () => ({ bridgeRun: run }),
    request: async cmd => { calls.push(cmd.type); return options.request ? options.request(cmd, calls.length) : cmd.type === 'get_state' ? { sessionFile: 'fixture-session.jsonl' } : {}; },
    restart: opts => { restarts.push(opts); options.restart?.(); if (!options.manualReady) { run++; queueMicrotask(() => emit({ type: 'bridge_status', state: 'ready', bridgeRun: run })); } },
  };
  function emit(event) { for (const fn of [...listeners]) fn(event); }
  return { rpc, calls, restarts, listeners, emit, setCwd: value => { cwd = value; }, setRun: value => { run = value; }, setBusy: value => { busy = value; },
    sync: createAuthRuntimeSync({ rpc, getCwd: () => cwd, busyReason: () => busy ? 'busy' : null, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, timeoutMs: 35 }) };
}

async function main() {
  const { createAuthRuntimeSync } = await load('server/provider-auth-runtime.js');
  {
    const fx = fixture(createAuthRuntimeSync);
    const result = await fx.sync();
    (await check('real readback confirms new runtime', async () => assert.equal(result.ok, true)));
    (await check('restart receives authoritative current session', async () => assert.deepEqual(fx.restarts, [{ sessionPath: 'fixture-session.jsonl' }])));
    (await check('new state models and thinking levels all read back', async () => assert.deepEqual(fx.calls, ['get_state', 'get_state', 'get_available_models', 'get_available_thinking_levels'])));
    (await check('lifecycle subscription removed after ready', async () => assert.equal(fx.listeners.size, 0)));
  }
  for (const bad of [null, { __error: 'fixture' }, {}, { sessionFile: null }, { sessionFile: '' }, { sessionFile: 'invalid\npath' }]) {
    const fx = fixture(createAuthRuntimeSync, { request: () => bad });
    const result = await fx.sync();
    (await check('failed initial state readback refuses restart', async () => { assert.equal(result.ok, false); assert.equal(fx.restarts.length, 0); }));
  }
  {
    const gate = deferred(); const fx = fixture(createAuthRuntimeSync, { request: () => gate.promise });
    const operation = fx.sync(); fx.setCwd('fixture-B'); gate.resolve({ sessionFile: 'fixture-A-session' });
    const result = await operation;
    (await check('cwd change during initial read does not restart new workspace', async () => { assert.equal(result.ok, false); assert.equal(fx.restarts.length, 0); }));
  }
  {
    const gate = deferred(); const fx = fixture(createAuthRuntimeSync, { request: () => gate.promise });
    const operation = fx.sync(); fx.setBusy(true); gate.resolve({ sessionFile: 'fixture-A-session' });
    const result = await operation;
    (await check('busy check rejects restart after state read', async () => { assert.equal(result.ok, false); assert.equal(fx.restarts.length, 0); }));
  }
  {
    const fx = fixture(createAuthRuntimeSync, { manualReady: true });
    const operation = fx.sync(); await tick(); fx.setCwd('fixture-B'); fx.emit({ type: 'bridge_status', state: 'ready', bridgeRun: 8 });
    const result = await operation;
    (await check('cwd change during restart fails old synchronization', async () => assert.equal(result.ok, false)));
    (await check('changed workspace receives no old follow-up RPC reads', async () => assert.deepEqual(fx.calls, ['get_state'])));
    (await check('changed workspace removes lifecycle listener', async () => assert.equal(fx.listeners.size, 0)));
  }
  for (const state of ['error', 'exited', 'no-project']) {
    const fx = fixture(createAuthRuntimeSync, { manualReady: true }); const operation = fx.sync(); await tick();
    fx.emit({ type: 'bridge_status', state, bridgeRun: 8 });
    const result = await operation;
    (await check('failed restart has no false success: ' + state, async () => { assert.equal(result.ok, false); assert.equal(fx.calls.length, 1); }));
  }
  {
    const fx = fixture(createAuthRuntimeSync, { request: (cmd, n) => n === 1 ? { sessionFile: 'fixture-session.jsonl' } : cmd.type === 'get_available_models' ? { __error: 'fixture' } : {} });
    const result = await fx.sync();
    (await check('spawn ready cannot conceal failed model readback', async () => assert.equal(result.ok, false)));
  }
  {
    const gate = deferred();
    const fx = fixture(createAuthRuntimeSync, { request: (_cmd, n) => n === 1 ? { sessionFile: 'fixture-session.jsonl' } : gate.promise });
    const operation = fx.sync(); await tick(); fx.setRun(9); gate.resolve({});
    const result = await operation;
    (await check('late RPC results from replaced bridge cannot confirm synchronization', async () => assert.equal(result.ok, false)));
  }
  {
    const fx = fixture(createAuthRuntimeSync, { manualReady: true });
    const result = await fx.sync();
    (await check('missing ready event times out rather than reporting success', async () => assert.equal(result.ok, false)));
    (await check('timeout removes lifecycle subscriber', async () => assert.equal(fx.listeners.size, 0)));
  }
  {
    const fx = fixture(createAuthRuntimeSync, { manualReady: true }); const operation = fx.sync(); await tick();
    fx.emit({ type: 'bridge_status', state: 'ready', bridgeRun: 7 });
    (await check('old bridge ready cannot complete restart', async () => assert.equal(fx.listeners.size, 1)));
    fx.setRun(8); fx.emit({ type: 'bridge_status', state: 'ready', bridgeRun: 8 });
    const result = await operation;
    (await check('new bridge ready followed by readback completes', async () => assert.equal(result.ok, true)));
  }
  await bridgeCases(createAuthRuntimeSync);
  await asyncLaunchCases();
  await mutationLedgerCases();
  await singleFlightCases();
  const { createProviderConfigSync, runtimeSessionWitness, runtimeSessionWitnessAsync } = await load('server/provider-config-sync.js');
  await check('async native session lookup retains final object identity for model readback', async () => {
    const fs = require('node:fs'), os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-async-model-witness-'));
    try {
      const file = path.join(dir, 'session.jsonl'); fs.writeFileSync(file, '{"type":"session"}\n');
      const stat = fs.statSync(file), identity = { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs };
      const state = { sessionId: 'fixture-session', sessionFile: file }, target = { file };
      const expected = runtimeSessionWitness(state, () => target, identity), gate = deferred();
      const pending = runtimeSessionWitnessAsync(state, async () => { await gate.promise; return target; }, identity);
      let settled = false; pending.finally(() => { settled = true; }); await tick();
      assert.equal(settled, false); gate.resolve(); assert.equal(await pending, expected);
      fs.renameSync(file, file + '.old'); fs.writeFileSync(file, '{"type":"session"}\n');
      assert.equal(await runtimeSessionWitnessAsync(state, async () => target, identity), null);
      assert.equal(await runtimeSessionWitnessAsync(state, async () => null, identity), null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  let live = false, active = false;
  let intent = { generation: null, unconfirmed: false };
  const coordinator = createProviderConfigSync({ store: { readAuthSyncIntent: () => intent, read: () => ({ metadata: {} }) },
    hasLiveRuntime: () => live, authMutationActive: () => active });
  (await check('a fresh coordinator with no committed change is idle', async () => assert.deepEqual((await coordinator.snapshot()), { state: 'idle', reason: null })));
  (await check('a saved configuration awaits a normal Runtime lifecycle', async () => assert.deepEqual((await coordinator.snapshot({ syncRequired: true })), { state: 'pending', reason: 'no_live_runtime' })));
  intent = { generation: 'fixture-generation', unconfirmed: false };
  live = true;
  (await check('an existing Runtime cannot prove it loaded the new auth generation', async () => assert.deepEqual((await coordinator.snapshot()), { state: 'pending', reason: 'runtime_sync_pending' })));
  intent.unconfirmed = true;
  active = true;
  (await check('active OAuth write remains pending', async () => assert.equal((await coordinator.oauthSnapshot()).state, 'pending')));
  active = false;
  (await check('orphaned OAuth write evidence cannot report success', async () => assert.deepEqual((await coordinator.snapshot()), { state: 'error', reason: 'credential_unconfirmed' })));
  let version = 'before', busy = false, targets = [];
  const expected = [{ provider: 'fixture', id: 'model-a', fields: { maxTokens: 100 } }];
  const sync = createProviderConfigSync({ store: { readSyncEvidence: () => ({ revision: version, native: version, required: true, expected }) }, targets: () => targets });
  const first = (await sync.capture({ identity: 'pi', version: '1.5.0', agent: 'fixture' }));
  version = 'after';
  const current = (await sync.capture({ identity: 'pi', version: '1.5.0', agent: 'fixture' }));
  let reads = 0, token = 'owner-file', modelGate = null, modelFailure = false;
  function target(id, launch) {
    return { id, kind: id === 'classic' ? 'classic' : 'runtime', key: id + '-1', launch, ready: true, busy: () => busy,
      current: () => targets.some(item => item.id === id && item.launch === launch), session: async () => token,
      request: async type => { reads++;
        if (type === 'get_state') return { sessionId: 'fixture', sessionFile: 'fixture-private.jsonl', model: { provider: 'fixture', id: 'model-a' }, thinkingLevel: 'low',
          isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
        if (type === 'get_available_thinking_levels') return { levels: ['off', 'low'] };
        return modelGate ?? (modelFailure ? { __error: 'private fixture error' } : { models: [{ provider: 'fixture', id: 'model-a', maxTokens: 100 }] });
      } };
  }
  targets = [target('classic', first), target('second', current)];
  await sync.retry();
  (await check('only the Runtime born under the desired configuration may become applied', async () => {
    assert.equal(reads, 4);
    assert.deepEqual((await sync.snapshot()).runtimes.map(item => item.state), ['pending', 'applied']);
    assert.equal((await sync.oauthSnapshot()).state, 'pending');
  }));
  targets = [target('classic', current)];
  busy = true;
  await sync.retry();
  (await check('busy Runtime receives zero background readback commands', async () => { assert.equal(reads, 4); assert.equal((await sync.snapshot()).state, 'pending'); }));
  busy = false; modelFailure = true;
  await sync.retry();
  (await check('native RPC error is projected as a fixed failure', async () => { assert.equal((await sync.snapshot()).state, 'error'); assert.ok(!JSON.stringify((await sync.snapshot())).includes('private fixture error')); }));
  modelFailure = false;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  modelGate = { then(resolve, reject) { entered.resolve(); return release.promise.then(resolve, reject); } };
  const late = sync.retry(); await entered.promise;
  token = 'replaced-file'; release.resolve({ models: [{ provider: 'fixture', id: 'model-a', maxTokens: 100 }] });
  await late;
  (await check('file replacement invalidates an in-flight Runtime readback', async () => assert.equal((await sync.snapshot()).state, 'pending')));
  modelGate = null;
  await sync.retry();
  (await check('explicit retry can confirm the current stable native instance', async () => { assert.equal((await sync.snapshot()).state, 'applied'); assert.equal((await sync.oauthSnapshot()).state, 'synced'); }));
  await readOnlyVersionCases(createProviderConfigSync);
  console.log(`\n${passed}/${passed} 通过`);
}

async function readOnlyVersionCases(createProviderConfigSync) {
  const state = { sessionId: 'fixture', sessionFile: 'fixture-only.jsonl', model: { provider: 'fixture', id: 'model' },
    thinkingLevel: 'low', isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  async function world(version = '1.6.0', transform = (_type, data) => data) {
    const calls = []; let busy = false, owner = true, epoch = 1, native = 'credential-before';
    const source = () => ({ revision: 'fixture-revision', native, required: true, expected: [], removed: [] });
    let targets;
    const sync = createProviderConfigSync({ store: { readSyncEvidence: source }, targets: () => targets });
    const launch = (await sync.capture({ identity: 'fixture-install', agent: 'pi', version }));
    const target = { id: 'session-a', kind: 'runtime', get key() { return 'epoch-' + epoch; }, launch,
      ready: true, busy: () => busy, current: () => owner, session: async () => 'fixture-file-witness',
      request: async type => {
        calls.push(type);
        assert.ok(['get_state', 'get_available_models', 'get_available_thinking_levels'].includes(type), 'no mutation/restart RPC');
        return transform(type, type === 'get_state' ? structuredClone(state) : type === 'get_available_models'
          ? { models: [{ provider: 'fixture', id: 'model' }] } : { levels: ['off', 'low'] });
      } };
    targets = [target];
    return { sync, calls, target, source, setBusy: value => { busy = value; }, replaceOwner: () => { owner = false; },
      bumpEpoch: () => { epoch++; }, mutateCredential: () => { native = 'credential-after'; }, setTargets: value => { targets = value; } };
  }
  for (const version of ['1.5.0', '1.6.0']) {
    const f = (await world(version)); await f.sync.retry();
    (await check('explicit read-only Runtime contract is supported: ' + version, async () => { assert.equal((await f.sync.snapshot()).state, 'applied');
      assert.deepEqual(f.calls, ['get_state', 'get_available_models', 'get_available_thinking_levels', 'get_state']); }));
  }
  for (const version of ['1.6.1', '1.6.0-beta.1', '2.0.0', null]) {
    const f = (await world(version)); await f.sync.retry();
    (await check('unreviewed read-only Runtime version remains pending: ' + version, async () => { assert.equal(f.target.launch, null); assert.equal((await f.sync.snapshot()).state, 'pending'); assert.deepEqual(f.calls, []); }));
  }
  for (const [label, type, malformed] of [
    ['model directory', 'get_available_models', { models: [{}] }],
    ['thinking levels', 'get_available_thinking_levels', { levels: [1] }],
    ['native error', 'get_available_models', { __error: 'sensitive-fixture' }],
  ]) {
    const f = (await world('1.6.0', (command, data) => command === type ? malformed : data)); await f.sync.retry();
    (await check('Pi 1.6 malformed ' + label + ' cannot report applied', async () => { assert.equal((await f.sync.snapshot()).state, 'error'); assert.ok(!JSON.stringify((await f.sync.snapshot())).includes('sensitive-fixture')); }));
  }
  {
    const f = (await world()); f.setBusy(true); await f.sync.retry();
    (await check('Pi 1.6 busy session receives zero background commands', async () => { assert.deepEqual(f.calls, []); assert.equal((await f.sync.snapshot()).state, 'pending'); }));
  }
  for (const change of ['owner', 'epoch', 'credential']) {
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    const f = (await world('1.6.0', async (type, data) => { if (type === 'get_available_models') { entered.resolve(); await gate.promise; } return data; }));
    const pending = f.sync.retry(); await entered.promise;
    if (change === 'owner') f.replaceOwner(); else if (change === 'epoch') f.bumpEpoch(); else f.mutateCredential();
    gate.resolve(); await pending;
    (await check('Pi 1.6 ' + change + ' replacement invalidates in-flight readback', async () => assert.equal((await f.sync.snapshot()).state, 'pending')));
  }
  {
    const f = (await world()); f.setTargets([f.target, { ...f.target, id: 'session-b', key: 'epoch-b', busy: () => true }]);
    await f.sync.retry();
    (await check('one ready Pi 1.6 session cannot apply on behalf of another busy owner', async () => {
      assert.deepEqual((await f.sync.snapshot()).runtimes.map(item => item.state), ['applied', 'pending']); assert.equal((await f.sync.oauthSnapshot()).state, 'pending');
    }));
  }
}

async function bridgeCases(createAuthRuntimeSync) {
  const { createRpcBridge } = await load('server/rpc-bridge.js');
  const { createRuntime } = await load('server/runtime.js');
  const runtime = createRuntime({ initialCwd: 'fixture-A' });
  const children = [], launches = [], listeners = new Set(), responses = [];
  let launchRevision = 'revision-one', holdSwitch = false, heldSwitch = null;
  const bridge = createRpcBridge({ runtime, isWin: false, piBin: 'fixture-pi', env: { PI_NO_CONTINUE: '1' }, publish: event => { if (event.type === 'response') responses.push(event); for (const fn of [...listeners]) fn(event); },
    captureProviderLaunch: async ({ cwd }) => ({ cwd, revision: launchRevision }),
    spawnProcess: (_bin, args) => {
      launches.push(args);
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      child.stdin = new EventEmitter(); child.stdin.end = () => {};
      child.stdin.write = line => { const cmd = JSON.parse(line);
        if (holdSwitch && cmd.type === 'switch_session') { heldSwitch = { child, cmd }; return; }
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: cmd.type === 'fixture_unqualified' ? undefined : true, data: cmd.type === 'get_state' ? { sessionFile: 'fixture-current-session.jsonl' } : {} }) + '\n')); };
      child.kill = () => { queueMicrotask(() => child.emit('exit', 0, null)); return true; };
      children.push(child); queueMicrotask(() => child.emit('spawn')); return child;
    } });
  try {
    bridge.start(); await tick();
    const unqualified = await bridge.request({ type: 'fixture_unqualified' }, { strict: true });
    (await check('strict private RPC refuses a missing native success marker', async () => assert.equal(unqualified, null)));
    const priorEpoch = bridge.providerSessionEpoch();
    await bridge.request({ type: 'switch_session', sessionPath: 'fixture-next-session.jsonl' });
    (await check('private session switch dispatch and completion both invalidate the Classic owner epoch', async () => assert.equal(bridge.providerSessionEpoch(), priorEpoch + 2)));
    holdSwitch = true;
    const switching = bridge.request({ type: 'switch_session', sessionPath: 'fixture-pending-session.jsonl' }, { timeoutMs: 20 });
    (await check('already dispatched private session mutation remains visible without refreshing the owner cache', async () => {
      assert.equal(bridge.providerSessionChanging(), true); assert.equal(bridge.providerSessionPending(), true);
    }));
    await Promise.all([switching, new Promise(resolve => setTimeout(resolve, 30))]);
    (await check('private mutation timeout cannot prove that native identity stayed unchanged', async () => {
      assert.equal(bridge.providerSessionChanging(), true); assert.equal(bridge.providerSessionPending(), false);
    }));
    heldSwitch.child.stdout.emit('data', JSON.stringify({ id: heldSwitch.cmd.id, type: 'response', command: 'switch_session', success: true, data: {} }) + '\n');
    (await check('late authoritative private mutation response settles the existing command ledger', async () => {
      assert.equal(bridge.providerSessionChanging(), false); assert.equal(bridge.providerSessionPending(), false);
    }));
    bridge.send({ id: 'public-switch', type: 'switch_session', sessionPath: 'fixture-public-session.jsonl' });
    (await check('public session mutation uses the same pending authority as private requests', async () => {
      assert.equal(bridge.providerSessionChanging(), true); assert.equal(bridge.providerSessionPending(), true);
    }));
    heldSwitch.child.stdout.emit('data', JSON.stringify({ id: heldSwitch.cmd.id, type: 'response', command: 'switch_session', success: true, data: {} }) + '\n');
    (await check('public authoritative mutation response releases only its matching command', async () => {
      assert.equal(bridge.providerSessionChanging(), false); assert.equal(bridge.providerSessionPending(), false);
    }));
    (await check('only the public mutation response is broadcast, never the private or expired request', async () => assert.deepEqual(responses.map(event => event.id), ['public-switch'])));
    responses.length = 0; // The following auth synchronization has its own no-broadcast interval.
    holdSwitch = false;
    launchRevision = 'revision-two';
    (await check('launch witness remains bound to the actual spawned run', async () => assert.deepEqual(bridge.providerLaunch(), { cwd: 'fixture-A', revision: 'revision-one' })));
    const sync = createAuthRuntimeSync({ rpc: bridge, getCwd: runtime.getCurrentCwd, busyReason: () => null, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, timeoutMs: 1000 });
    const result = await sync();
    (await check('actual bridge fake RPC session reload succeeds', async () => assert.equal(result.ok, true)));
    (await check('auth readback uses Promise results without broadcasting SSE responses', async () => assert.equal(responses.length, 0)));
    (await check('actual bridge passes exact current session launch argv', async () => assert.deepEqual(launches[1], ['--mode', 'rpc', '--session', 'fixture-current-session.jsonl'])));
    (await check('new bridge run captures its own launch witness', async () => assert.deepEqual(bridge.providerLaunch(), { cwd: 'fixture-A', revision: 'revision-two' })));
    runtime.setCurrentCwd('fixture-B'); bridge.restart(); await new Promise(resolve => setTimeout(resolve, 15));
    (await check('session override consumed once and never leaks to next cwd', async () => assert.deepEqual(launches[2], ['--mode', 'rpc'])));
    (await check('fake bridge spawned exactly three runs', async () => assert.equal(children.length, 3)));
    runtime.setCurrentCwd(null); bridge.restart(); await new Promise(resolve => setTimeout(resolve, 15));
    (await check('no-project auth synchronization succeeds without restarting a workspace', async () => assert.equal(children.length, 3)));
    const empty = await sync();
    (await check('no-project needs no chat readback for user-level auth', async () => assert.equal(empty.ok, true)));
  } finally { runtime.setShuttingDown(true); bridge.stop(); }
}

async function asyncLaunchCases() {
  const { createRpcBridge } = await load('server/rpc-bridge.js');
  const { createRuntime } = await load('server/runtime.js');
  function world() {
    const runtime = createRuntime({ initialCwd: 'fixture-A' });
    const captures = [], children = [], events = [];
    const bridge = createRpcBridge({ runtime, isWin: false, piBin: 'fixture-pi', autoRestart: false,
      env: { PI_NO_CONTINUE: '1' }, publish: event => events.push(event),
      captureProviderLaunch({ cwd }) {
        const gate = deferred(); captures.push({ cwd, gate }); return gate.promise;
      },
      spawnProcess(_bin, _args, options) {
        const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        child.stdout.setEncoding = child.stderr.setEncoding = () => {};
        child.stdin = new EventEmitter(); child.stdin.end = () => {};
        child.stdin.write = line => {
          const command = JSON.parse(line);
          queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: command.id, type: 'response',
            command: command.type, success: true, data: {} }) + '\n'));
        };
        child.kill = () => { queueMicrotask(() => child.emit('exit', 0, null)); return true; };
        children.push({ child, cwd: options.cwd });
        // Deliberately emit before an awaited spawn Promise could resume. The
        // bridge must attach readiness listeners in the same turn as spawn.
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    });
    return { runtime, bridge, captures, children, events,
      close() { runtime.setShuttingDown(true); bridge.stop(); } };
  }
  {
    const f = world();
    try {
      const pending = f.bridge.start(); await tick();
      await f.bridge.start();
      await check('delayed provider capture blocks spawning and duplicate starts share the launch guard', () => {
        assert.equal(f.captures.length, 1); assert.equal(f.children.length, 0);
      });
      f.captures[0].gate.resolve({ cwd: 'fixture-A', revision: 'qualified' });
      await pending; await tick();
      await check('async provider capture preserves the native spawn readiness event and launch witness', () => {
        assert.equal(f.children.length, 1);
        assert.equal(f.events.filter(event => event.type === 'bridge_status' && event.state === 'ready').length, 1);
        assert.deepEqual(f.bridge.providerLaunch(), { cwd: 'fixture-A', revision: 'qualified' });
      });
    } finally { f.close(); }
  }
  {
    const f = world();
    try {
      const pending = f.bridge.start(); await tick();
      f.bridge.stop();
      f.captures[0].gate.resolve({ cwd: 'fixture-A', revision: 'revoked' });
      await pending; await tick();
      await check('stop revokes a delayed provider capture before any native process starts', () => {
        assert.equal(f.children.length, 0); assert.equal(f.bridge.providerLaunch(), null);
      });
    } finally { f.close(); }
  }
  for (const olderFirst of [true, false]) {
    const f = world();
    try {
      const pending = f.bridge.start(); await tick();
      f.runtime.setCurrentCwd('fixture-B'); f.bridge.restart(); await tick();
      await check('restart takes a distinct provider capture for the new workspace', () => {
        assert.deepEqual(f.captures.map(item => item.cwd), ['fixture-A', 'fixture-B']);
      });
      if (olderFirst) {
        f.captures[0].gate.resolve({ cwd: 'fixture-A', revision: 'old' });
        await pending; await tick(); await f.bridge.start();
        await check('a revoked old capture cannot spawn or clear the newer pending launch guard', () => {
          assert.equal(f.children.length, 0); assert.equal(f.captures.length, 2);
        });
      }
      f.captures[1].gate.resolve({ cwd: 'fixture-B', revision: 'new' }); await tick();
      if (!olderFirst) { f.captures[0].gate.resolve({ cwd: 'fixture-A', revision: 'old' }); await pending; await tick(); }
      await check('restart keeps only the current workspace process and witness: ' + (olderFirst ? 'older capture first' : 'newer capture first'), () => {
        assert.deepEqual(f.children.map(item => item.cwd), ['fixture-B']);
        assert.deepEqual(f.bridge.providerLaunch(), { cwd: 'fixture-B', revision: 'new' });
        assert.equal(f.events.filter(event => event.type === 'bridge_status' && event.state === 'ready').length, 1);
      });
    } finally { f.close(); }
  }
}

async function mutationLedgerCases() {
  const { createRpcBridge } = await load('server/rpc-bridge.js');
  const { createRuntime } = await load('server/runtime.js');
  const runtime = createRuntime({ initialCwd: 'fixture-A' });
  const children = [], writes = [], responses = [];
  let failure = null;
  const reply = (child, cmd, extra = {}) => child.stdout.emit('data', JSON.stringify({
    type: 'response', id: cmd.id, command: cmd.type, success: true, data: {}, ...extra,
  }) + '\n');
  const rpc = createRpcBridge({ runtime, isWin: false, piBin: 'fixture', autoRestart: false,
    env: { PI_NO_CONTINUE: '1' }, publish: event => { if (event.type === 'response') responses.push(event); },
    spawnProcess() {
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      child.stdin = new EventEmitter(); child.stdin.end = () => {};
      child.stdin.write = (line, callback) => {
        const cmd = JSON.parse(line); writes.push({ child, cmd });
        if (failure) {
          const current = failure; failure = null;
          const error = Object.assign(Error('private transport failure'), { code: current.code });
          if (current.throw) throw error;
          if (current.delay) setTimeout(() => callback?.(error), current.delay);
          else queueMicrotask(() => callback?.(error));
        } else if (cmd.type === 'get_state') queueMicrotask(() => reply(child, cmd));
        return true;
      };
      child.kill = () => { queueMicrotask(() => child.emit('exit', 0, null)); return true; };
      children.push(child); queueMicrotask(() => child.emit('spawn')); return child;
    },
  });
  const lastMutation = () => writes.findLast(row => row.cmd.type === 'switch_session');
  try {
    rpc.start(); await tick();
    for (const transport of [{ code: 'ERR_STREAM_WRITE_AFTER_END', throw: true }, { code: 'ERR_STREAM_WRITE_AFTER_END' }]) {
      failure = transport;
      const result = await rpc.request({ type: 'switch_session', sessionPath: 'fixture-session' });
      (await check('known unqueued mutation write failure releases only its ledger entry', async () => {
        assert.equal(result?.__code, 'pi_command_not_sent'); assert.equal(rpc.providerSessionChanging(), false);
        assert.equal(rpc.providerSessionPending(), false); assert.equal(rpc.updateBusy(), false);
      }));
    }
    const circular = {}; circular.self = circular;
    const beforeWrites = writes.length, beforeEpoch = rpc.providerSessionEpoch();
    const unencoded = await rpc.request({ type: 'switch_session', sessionPath: circular });
    (await check('serialization failure is definitely not sent and creates no mutation authority', async () => {
      assert.equal(unencoded?.__code, 'pi_command_not_sent'); assert.equal(writes.length, beforeWrites);
      assert.equal(rpc.providerSessionEpoch(), beforeEpoch); assert.equal(rpc.providerSessionChanging(), false);
    }));
    failure = { code: 'ERR_STREAM_WRITE_AFTER_END', delay: 30 };
    const lateFailure = rpc.request({ type: 'switch_session', sessionPath: 'fixture-session' }, { timeoutMs: 5 });
    await Promise.all([lateFailure, new Promise(resolve => setTimeout(resolve, 40))]);
    (await check('late proof of an unqueued write clears mutation even after the request timed out', async () => assert.equal(rpc.providerSessionChanging(), false)));
    failure = { code: 'EPIPE' };
    const partial = await rpc.request({ type: 'switch_session', sessionPath: 'fixture-session' });
    const unknown = lastMutation();
    (await check('ambiguous pipe failure preserves unknown mutation rather than declaring not sent', async () => {
      assert.equal(partial, null); assert.equal(rpc.providerSessionChanging(), true);
      assert.equal(rpc.providerSessionPending(), false);
    }));
    reply(unknown.child, unknown.cmd, { command: 'get_state' });
    (await check('wrong-command response cannot clear unknown mutation', async () => assert.equal(rpc.providerSessionChanging(), true)));
    reply(unknown.child, unknown.cmd, { success: undefined });
    (await check('unqualified response cannot clear unknown mutation', async () => assert.equal(rpc.providerSessionChanging(), true)));
    reply(unknown.child, unknown.cmd, { success: false });
    (await check('late matching authoritative failure closes the unknown mutation', async () => assert.equal(rpc.providerSessionChanging(), false)));
    rpc.send({ id: 'reused-public-id', type: 'switch_session', sessionPath: 'first' });
    const first = lastMutation(); reply(first.child, first.cmd);
    const completedEpoch = rpc.providerSessionEpoch();
    reply(first.child, first.cmd);
    (await check('duplicate authoritative response neither changes epoch nor broadcasts twice', async () => {
      assert.equal(rpc.providerSessionEpoch(), completedEpoch); assert.equal(responses.length, 1);
      assert.equal(responses[0].id, 'reused-public-id');
    }));
    rpc.send({ id: 'reused-public-id', type: 'switch_session', sessionPath: 'second' });
    const second = lastMutation(); reply(first.child, first.cmd);
    (await check('late response cannot close a newer public mutation that reused its caller id', async () => {
      assert.notEqual(second.cmd.id, first.cmd.id); assert.equal(rpc.providerSessionChanging(), true);
    }));
    reply(second.child, second.cmd);
    (await check('public mutation still broadcasts exactly its caller id on completion', async () => {
      assert.equal(rpc.providerSessionChanging(), false); assert.deepEqual(responses.map(event => event.id), ['reused-public-id', 'reused-public-id']);
    }));
    rpc.send({ id: 'bash-command-field', type: 'bash', command: 'synthetic-echo' });
    const bash = writes.at(-1);
    (await check('Bash command text is payload, not the command identity in the ledger', async () => {
      assert.equal(rpc.updateBusy(), true); reply(bash.child, bash.cmd);
      assert.equal(rpc.updateBusy(), false);
    }));
    for (const type of ['switch_session', 'new_session', 'fork', 'clone']) {
      rpc.send({ id: 'extra-command-' + type, type, command: 'get_state', sessionPath: 'fixture-session' });
      const mutation = writes.at(-1), sentEpoch = rpc.providerSessionEpoch();
      reply(mutation.child, mutation.cmd, { command: 'get_state' });
      (await check('extra command payload cannot authorize a wrong response to close ' + type, async () => {
        assert.equal(rpc.providerSessionChanging(), true); assert.equal(rpc.updateBusy(), true);
        assert.equal(rpc.providerSessionEpoch(), sentEpoch);
        reply(mutation.child, mutation.cmd);
        assert.equal(rpc.providerSessionChanging(), false); assert.equal(rpc.updateBusy(), false);
        assert.equal(rpc.providerSessionEpoch(), sentEpoch + 1);
      }));
    }
    const { createClassicBranch } = await load('server/classic-branch.js');
    const source = { backendInstance: 'backend', projectId: 'project', repoId: null, workspaceId: 'work',
      workspaceEpoch: 'one', conversationId: 'classic-chat', runtimeId: 'fixture', sessionId: 'source',
      runtimeGeneration: String(rpc.getState().bridgeRun) };
    let activeSource = { ...source };
    const branch = createClassicBranch({ rpc, owner: () => ({ ...activeSource }) });
    const published = [];
    const confirm = event => branch.confirm(event, (result, owner) => published.push({ result, owner }));
    async function startClone(id, data) {
      branch.send({ type: 'clone', id });
      const sent = writes.at(-1);
      assert.equal(sent.cmd.type, 'clone'); assert.notEqual(sent.cmd.id, id);
      assert.throws(() => branch.send({ type: 'clone', id: 'again' }), { code: 'runtime_busy' });
      reply(sent.child, sent.cmd, { data });
      const event = responses.at(-1);
      assert.equal(event.id, id);
      return event;
    }
    await check('Classic recovery retires an unsent copy before delayed HTTP admission', async () => {
      branch.send({ type: 'get_state', id: 'model-before-network' });
      const revision = branch.revision(), count = writes.length;
      const request = { id: 'offline', revision };
      assert.equal(branch.recover(request, { ...source, workspaceEpoch: 'wrong' }).ok, false);
      assert.equal(branch.revision(), revision);
      assert.equal(branch.recover(request, source).code, 'not_dispatched');
      assert.throws(() => branch.send({ type: 'clone', id: 'offline', __cloneRevision: revision }), { code: 'stale_runtime' });
      assert.equal(writes.length, count);
      assert.equal(branch.reconcile({ type: 'response', command: 'get_state', id: 'model-before-network',
        bridgeRun: rpc.getState().bridgeRun, success: true, data: { sessionId: 'source' } }), null);
    });
    await check('Classic keeps only the verified reply for its source and discards old state reads', async () => {
      branch.send({ type: 'get_state', id: 'prior-state' });
      const request = { id: 'disconnected', revision: branch.revision() };
      const event = await startClone(request.id, {});
      assert.equal(branch.recover(request, source).pending, true);
      const completion = confirm(event), state = writes.at(-1);
      reply(state.child, state.cmd, { data: { sessionId: 'copy', sessionFile: 'private.jsonl' } });
      await completion;
      activeSource = { ...source, sessionId: 'copy' };
      assert.equal(branch.reconcile({ type: 'response', command: 'get_state', id: 'prior-state', bridgeRun: event.bridgeRun,
        success: true, data: { sessionId: 'source' } }), false);
      const proof = branch.recover(request, source);
      assert.equal(proof.success, true); assert.equal(proof.data.sessionId, 'copy');
      assert.deepEqual(proof.legacyOwner, activeSource);
      assert.ok(!JSON.stringify(proof).includes('private.jsonl'));
      assert.equal(branch.recover({ ...request, id: 'foreign' }, source).ok, false);
      activeSource = { ...source };
      assert.equal(branch.recover(request, source).ok, false);
    });
    await check('Classic cancellation does not read a new identity or revoke the original', async () => {
      branch.send({ type: 'get_state', id: 'model-before-cancel' });
      const event = await startClone('cancelled', { cancelled: true });
      assert.equal(branch.reconcile({ type: 'response', command: 'get_state', id: 'model-before-cancel',
        bridgeRun: event.bridgeRun, success: true, data: { sessionId: 'source' } }), null);
      const count = writes.length; await confirm(event);
      assert.equal(writes.length, count);
      assert.equal(published.at(-1).result.data.cancelled, true);
    });
    await check('Classic clone awaits private readback, returns only verified identity and blocks an overlapping writer', async () => {
      const event = await startClone('confirmed', {});
      const completion = confirm(event);
      assert.throws(() => branch.send({ type: 'new_session' }), { code: 'runtime_busy' });
      const state = writes.at(-1); assert.equal(state.cmd.type, 'get_state');
      reply(state.child, state.cmd, { data: { sessionId: 'copy', sessionName: 'Title', sessionFile: 'private.jsonl' } });
      await completion;
      assert.equal(published.at(-1).result.success, true);
      assert.deepEqual(published.at(-1).result.data, { sessionId: 'copy', sessionName: 'Title' });
      assert.deepEqual(published.at(-1).owner, source);
      const count = published.length; await confirm(event); assert.equal(published.length, count);
    });
    for (const race of ['owner', 'mutation', 'unchanged']) {
      await check('Classic clone rejects a different source or insufficient evidence: ' + race, async () => {
        const event = await startClone('race-' + race, {});
        const completion = confirm(event), state = writes.at(-1);
        if (race === 'owner') activeSource.workspaceEpoch = 'new';
        if (race === 'mutation') {
          rpc.send({ type: 'new_session', id: 'independent' });
          const competing = writes.at(-1); reply(competing.child, competing.cmd);
        }
        reply(state.child, state.cmd, { data: { sessionId: race === 'unchanged' ? 'source' : 'other' } });
        await completion;
        assert.equal(published.at(-1).result.success, false);
        assert.equal(published.at(-1).result.code, 'branch_unconfirmed');
        activeSource = { ...source };
      });
    }
    await check('missing Classic identity keeps submissions locked until an explicit fresh readback', async () => {
      const event = await startClone('unknown', {});
      branch.send({ type: 'get_state', id: 'before-private-proof' });
      await confirm(event); // fixture returns {} by default, not a session identity
      assert.equal(published.at(-1).result.code, 'branch_unconfirmed');
      assert.equal(branch.pending(), true);
      assert.throws(() => branch.send({ type: 'clone', id: 'again' }), { code: 'runtime_busy' });
      assert.throws(() => branch.send({ type: 'prompt', message: 'blocked' }), { code: 'runtime_busy' });
      const state = { type: 'response', command: 'get_state', id: 'fresh-read', bridgeRun: event.bridgeRun,
        success: true, data: { sessionId: 'copy' } };
      assert.equal(branch.reconcile({ ...state, id: 'before-private-proof', data: { sessionId: 'source' } }), false);
      assert.equal(branch.pending(), true);
      assert.equal(branch.reconcile(state), null);
      assert.equal(branch.pending(), true);
      branch.send({ type: 'get_state', id: state.id });
      assert.deepEqual(branch.reconcile(state), source);
      assert.equal(branch.pending(), false);
    });
    for (const first of ['a', 'b']) {
      await check('concurrent copy readbacks retire the original once, first reply ' + first, async () => {
        const event = await startClone('paired-' + first, {});
        await confirm(event);
        const state = id => ({ type: 'response', command: 'get_state', id, bridgeRun: event.bridgeRun,
          success: true, data: { sessionId: 'copy' } });
        for (const id of ['a', 'b']) branch.send({ type: 'get_state', id });
        activeSource = { ...source, sessionId: 'copy' };
        assert.deepEqual(branch.reconcile(state(first)), source);
        assert.equal(branch.pending(), false);
        assert.equal(branch.reconcile({ ...state(first === 'a' ? 'b' : 'a'), data: { sessionId: 'source' } }), false);
        activeSource = { ...source };
      });
    }
    await check('public state observed ahead of the clone confirmation survives a missing private readback', async () => {
      const event = await startClone('early-copy', {});
      branch.send({ type: 'get_state', id: 'early-read' });
      assert.equal(branch.reconcile({ type: 'response', command: 'get_state', id: 'early-read', bridgeRun: event.bridgeRun,
        success: true, data: { sessionId: 'copy' } }), null);
      activeSource = { ...source, sessionId: 'copy' };
      await confirm(event);
      assert.equal(published.at(-1).result.data.sessionId, 'copy');
      assert.deepEqual(published.at(-1).owner, source);
      assert.equal(branch.pending(), false);
      activeSource = { ...source };
    });
    await check('only a host-verified unconfirmed clone retains the safe code after model projection', async () => {
      const { sanitizeModelEvent } = await load('server/provider-auth-sdk.js');
      const event = await startClone('project-unknown', {});
      await confirm(event);
      const result = { ...published.at(-1).result, error: 'raw-secret', data: { sessionFile: 'raw-secret' } };
      assert.equal(sanitizeModelEvent(result).code, undefined);
      assert.equal(sanitizeModelEvent(result, null, 'raw-secret').code, undefined);
      const safe = sanitizeModelEvent(result, null, result.code);
      assert.equal(safe.code, 'branch_unconfirmed'); assert.doesNotMatch(JSON.stringify(safe), /raw-secret|重试/);
      branch.reset();
    });
    const pending = rpc.request({ type: 'switch_session', sessionPath: 'next' }, { timeoutMs: 1000 });
    const interrupted = lastMutation();
    const epoch = rpc.providerSessionEpoch();
    reply(interrupted.child, interrupted.cmd, { command: 'get_state' });
    (await check('wrong private response cannot resolve a pending mutation', async () => {
      assert.equal(rpc.providerSessionChanging(), true); assert.equal(rpc.providerSessionEpoch(), epoch);
    }));
    children[0].emit('exit', 1, null); await pending;
    (await check('child exit clears pending mutation and update authority', async () => {
      assert.equal(rpc.providerSessionChanging(), false); assert.equal(rpc.updateBusy(), false);
    }));
    rpc.start(); await tick();
    const next = rpc.request({ type: 'switch_session', sessionPath: 'next' });
    const current = lastMutation(); reply(interrupted.child, interrupted.cmd);
    (await check('retired child late response cannot close the new process mutation', async () => assert.equal(rpc.providerSessionChanging(), true)));
    reply(current.child, current.cmd); await next;
    (await check('new process matching response closes only its own mutation', async () => assert.equal(rpc.providerSessionChanging(), false)));
  } finally { runtime.setShuttingDown(true); rpc.stop(); }
}

async function singleFlightCases() {
  const { createProviderAuth } = await load('server/provider-auth.js');
  const { authDescriptor } = await load('server/provider-auth-sdk.js');
  const meta = { providerId: 'fixture', methods: [{ type: 'oauth', canLogin: true }], storedType: 'oauth', checkType: 'oauth' };
  const gate = deferred(); let calls = 0, controller;
  controller = createProviderAuth({ adapter: { identityKey: () => 'fixture', list: async () => ({ capability: { sdkAvailable: true }, providers: [authDescriptor(meta)] }), login: async () => {}, dispose() {} },
    synchronize: async () => { calls++; controller.observeRuntime(); await gate.promise; return { ok: true }; } });
  try {
    await controller.start('fixture', 'oauth');
    for (let n = 0; n < 20 && !calls; n++) await tick();
    (await check('auth synchronization reserves single flight before lifecycle reentry', async () => assert.equal(calls, 1)));
    (await check('synchronization exposes busy runtime state', async () => { assert.equal((await controller.snapshot()).sync.state, 'syncing'); assert.equal(controller.inFlight(), true); }));
    const login = await controller.start('fixture', 'oauth');
    (await check('second authentication cannot enter during model synchronization', async () => assert.equal(login.code, 'busy')));
    const extra = controller.sync(); gate.resolve(); await extra;
    (await check('concurrent synchronization joins existing operation', async () => assert.equal(calls, 1)));
    (await check('confirmed synchronization releases guard', async () => { assert.equal((await controller.snapshot()).sync.state, 'synced'); assert.equal(controller.inFlight(), false); }));
  } finally { gate.resolve(); controller.dispose(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
