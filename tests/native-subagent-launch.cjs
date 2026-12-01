const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
let checks = 0;
const check = async (name, fn) => { await fn(); checks++; console.log('  ok  ' + name); };
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function until(fn) {
  const end = Date.now() + 3000;
  while (!fn()) { if (Date.now() > end) throw Error('fixture_timeout'); await new Promise(r => setTimeout(r, 5)); }
}

(async () => {
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-subagent-launch-'));
  const active = new Set();
  function fixture({ slot = undefined, env = {}, failSpawn = false, heldAbort = false, failReadiness = false } = {}) {
    let cwd = root, shuttingDown = false;
    const children = [], events = [], trace = [], specs = [];
    const runtime = { getCurrentCwd: () => cwd, isShuttingDown: () => shuttingDown };
    function respond(child, cmd, data = {}, success = true) {
      child.stdout.emit('data', JSON.stringify({ type: 'response', id: cmd.id, command: cmd.type, success, data }) + '\n');
    }
    const bridge = createRpcBridge({ runtime, publish: event => events.push(event), piBin: 'fixture-pi', isWin: false,
      env: { PI_NO_CONTINUE: '1', ...env }, subagentLaunch: slot, autoRestart: false, stopTimeoutMs: 100,
      spawnProcess(command, args, options) {
        specs.push({ command, args, options });
        if (failSpawn) throw Error('fixture-private-spawn-error');
        const child = new EventEmitter(); child.pid = children.length + 100;
        child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
        child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {};
        child.commands = [];
        child.stdin = new EventEmitter(); child.stdin.writable = true; child.stdin.writableEnded = false;
        child.stdin.write = (line, done) => {
          const cmd = JSON.parse(line); child.commands.push(cmd); trace.push(cmd.type);
          if (!(heldAbort && cmd.type === 'abort')) queueMicrotask(() => respond(child, cmd,
            cmd.type === 'get_state' ? { sessionId: 'fixture-native', isStreaming: false } : {}, !(failReadiness && cmd.type === 'get_state')));
          done?.(); return true;
        };
        child.stdin.end = () => { child.stdin.writableEnded = true; };
        child.kill = () => { child.emit('exit', 0, null); return true; };
        children.push(child); queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    });
    const f = { bridge, children, events, trace, specs, respond, setCwd: value => { cwd = value; },
      shutdown() { shuttingDown = true; bridge.stop(); active.delete(f); } };
    active.add(f); return f;
  }
  function makeSlot(trace = [], overrides = {}) {
    let invalidated = 0;
    return {
      available: () => true,
      prepare: async () => ({ args: ['--extension', 'fixture-orchestration.js'], extensionPaths: ['fixture-orchestration.js'],
        env: { PI_GUI_SUBAGENT_URL: 'http://127.0.0.1:12345', PI_GUI_SUBAGENT_TOKEN: 'fixture-current' } }),
      invalidate() { invalidated++; trace.push('invalidate'); },
      pause() { trace.push('pause'); }, resume() { trace.push('resume'); },
      revoked: () => invalidated, ...overrides,
    };
  }
  async function ready(f) { await f.bridge.start(); await until(() => f.bridge.getState().state === 'ready'); }
  try {
    await check('no orchestration slot preserves ordinary args and adds no extension', async () => {
      const f = fixture(); await ready(f);
      assert.deepEqual(f.specs[0].args, ['--mode', 'rpc']); assert.equal(f.children.length, 1); f.shutdown();
    });
    await check('prepare is awaited once; only this launch capability is injected after central scrubbing', async () => {
      const pending = defer(), slot = makeSlot([], { prepare: () => pending.promise });
      const f = fixture({ slot, env: { pi_gui_subagent_token: 'fixture-inherited', PI_GUI_SUBAGENT_URL: 'fixture-old' } });
      const start = f.bridge.start(); assert.equal(f.children.length, 0);
      const spec = await makeSlot().prepare(); pending.resolve(spec); await start; await until(() => f.bridge.getState().state === 'ready');
      assert.deepEqual(f.specs[0].args, ['--mode', 'rpc', ...spec.args]);
      assert.equal(f.specs[0].options.env.PI_GUI_SUBAGENT_TOKEN, spec.env.PI_GUI_SUBAGENT_TOKEN);
      assert.equal(f.specs[0].options.env.PI_GUI_SUBAGENT_URL, spec.env.PI_GUI_SUBAGENT_URL);
      assert.equal(f.specs[0].options.env.pi_gui_subagent_token, undefined); f.shutdown();
    });
    await check('unavailable slot neither prepares nor leaks an inherited orchestration capability', async () => {
      const f = fixture({ slot: makeSlot([], { available: () => false, prepare: () => assert.fail('must not prepare') }),
        env: { PI_GUI_SUBAGENT_TOKEN: 'fixture-old', Pi_Gui_Subagent_Url: 'fixture-old-url' } });
      await ready(f); assert.deepEqual(f.specs[0].args, ['--mode', 'rpc']);
      assert.ok(!Object.keys(f.specs[0].options.env).some(key => key.toUpperCase().startsWith('PI_GUI_SUBAGENT_'))); f.shutdown();
    });
    await check('prepare failure revokes the capability while ordinary chat starts without raw error details', async () => {
      const slot = makeSlot([], { prepare: async () => { throw Error('fixture-private-prepare-error'); } });
      const f = fixture({ slot }); await ready(f);
      assert.deepEqual(f.specs[0].args, ['--mode', 'rpc']); assert.equal(slot.revoked(), 1);
      assert.equal(f.children.length, 1); assert.equal(f.bridge.getState().state, 'ready');
      assert.ok(!JSON.stringify(f.events).includes('fixture-private-prepare-error')); f.shutdown();
    });
    await check('synchronous spawn failure revokes a successfully prepared capability', async () => {
      const slot = makeSlot(), f = fixture({ slot, failSpawn: true });
      assert.equal((await f.bridge.start()).ok, false); assert.equal(slot.revoked(), 1); f.shutdown();
    });
    await check('Stop during preparation discards the late spec without spawning', async () => {
      const pending = defer(), slot = makeSlot([], { prepare: () => pending.promise }), f = fixture({ slot });
      const start = f.bridge.start(); f.bridge.stop(); pending.resolve(await makeSlot().prepare()); await start;
      assert.equal(f.children.length, 0); assert.equal(slot.revoked(), 1); f.shutdown();
    });
    await check('cwd change during preparation revokes the old spec', async () => {
      const pending = defer(), slot = makeSlot([], { prepare: () => pending.promise }), f = fixture({ slot });
      const start = f.bridge.start(); f.setCwd(path.join(root, 'other')); pending.resolve(await makeSlot().prepare()); await start;
      assert.equal(f.children.length, 0); assert.equal(slot.revoked(), 1); f.shutdown();
    });
    await check('old prepare cannot invalidate a newer binding after restart', async () => {
      const first = defer(), second = defer(); let calls = 0;
      const slot = makeSlot([], { prepare: () => (++calls === 1 ? first : second).promise }), f = fixture({ slot });
      const old = f.bridge.start(); f.bridge.restart(); assert.equal(calls, 2);
      second.resolve(await makeSlot().prepare()); await until(() => f.bridge.getState().state === 'ready');
      first.resolve(await makeSlot().prepare()); await old;
      assert.equal(f.children.length, 1); assert.equal(slot.revoked(), 1); assert.equal(f.bridge.getState().state, 'ready'); f.shutdown();
    });
    await check('late null prepare cannot revoke the newer launch after restart', async () => {
      const first = defer(), second = defer(); let calls = 0;
      const slot = makeSlot([], { prepare: () => (++calls === 1 ? first : second).promise }), f = fixture({ slot });
      const old = f.bridge.start(); f.bridge.restart(); assert.equal(calls, 2);
      second.resolve(await makeSlot().prepare()); await until(() => f.bridge.getState().state === 'ready');
      first.resolve(null); await old;
      assert.equal(f.children.length, 1); assert.equal(slot.revoked(), 1);
      assert.equal(f.bridge.getState().state, 'ready'); f.shutdown();
    });
    await check('Stop pauses synchronously before queue clear and never resumes through the barrier', async () => {
      const f = fixture({ heldAbort: true }); let closedRoot = false, oldRootResumed = false;
      const slot = makeSlot(f.trace, { pause() { f.trace.push('pause'); closedRoot = true; }, resume() {
        f.trace.push('resume'); if (closedRoot) oldRootResumed = false;
      } });
      // A separate fixture injects this exact lifecycle object; no business bridge is mocked into rpc-bridge.
      f.shutdown(); const g = fixture({ heldAbort: true, slot }); await ready(g); f.trace.length = 0;
      const stop = g.bridge.abortAndWait(); assert.equal(f.trace[0], 'pause');
      assert.throws(() => g.bridge.send({ type: 'prompt', message: 'blocked' }), error => error.code === 'stop_in_progress');
      assert.equal((await g.bridge.request({ type: 'prompt', message: 'blocked' })).__code, 'stop_in_progress');
      await until(() => g.children[0].commands.some(cmd => cmd.type === 'abort'));
      assert.deepEqual(g.children[0].commands.filter(cmd => ['clear_queue', 'abort'].includes(cmd.type)).map(cmd => cmd.type), ['clear_queue', 'abort']);
      assert.deepEqual(f.trace, ['pause']);
      const abort = g.children[0].commands.find(cmd => cmd.type === 'abort'); g.respond(g.children[0], abort);
      assert.equal((await stop).ok, true); g.bridge.send({ type: 'prompt', message: 'new-root' });
      assert.deepEqual(f.trace, ['pause', 'resume']); assert.equal(oldRootResumed, false); g.shutdown();
    });
    await check('backend request(prompt) uses the same resume hook after admission', async () => {
      const trace = [], slot = makeSlot(trace), f = fixture({ slot }); await ready(f);
      assert.deepEqual(await f.bridge.request({ type: 'prompt', message: 'new-task' }), {}); assert.deepEqual(trace, ['resume']); f.shutdown();
    });
    await check('a failed delivery fence revocation never writes a native session mutation', async () => {
      let revoked = false;
      const f = fixture({ slot: makeSlot([], { sessionChanged: () => revoked }) });
      await ready(f);
      assert.throws(() => f.bridge.send({ type: 'navigate_tree', targetId: 'fixture-leaf' }),
        { code: 'subagent_stop_fence_unconfirmed' });
      await f.bridge.request({ type: 'switch_session', sessionPath: 'fixture-session' });
      assert.equal(f.trace.includes('navigate_tree'), false);
      assert.equal(f.trace.includes('switch_session'), false);
      assert.equal((await f.bridge.request({ type: 'get_state' })).sessionId, 'fixture-native');
      revoked = true;
      await f.bridge.request({ type: 'navigate_tree', targetId: 'fixture-leaf' });
      assert.equal(f.trace.includes('navigate_tree'), true);
      f.shutdown();
    });
    await check('process error and exit revoke the current capability', async () => {
      const slot = makeSlot(), f = fixture({ slot }); await ready(f);
      f.children[0].emit('error', Error('fixture-private-process-error')); assert.equal(slot.revoked(), 1);
      f.children[0].emit('exit', 1, null); assert.equal(slot.revoked(), 2); assert.equal(f.bridge.getState().piRunning, false); f.shutdown();
    });
    await check('readiness failure revokes even when the process has not exited', async () => {
      const slot = makeSlot(), f = fixture({ slot, failReadiness: true }); await f.bridge.start();
      await until(() => f.bridge.getState().state === 'error'); assert.equal(slot.revoked(), 1); f.shutdown();
    });
    await check('maintenance revokes a pending preparation and a resume creates only a fresh launch', async () => {
      const pending = defer(); let first = true;
      const slot = makeSlot([], { prepare: () => { if (first) { first = false; return pending.promise; } return makeSlot().prepare(); } });
      const f = fixture({ slot }), old = f.bridge.start(); assert.equal((await f.bridge.pauseForMaintenance()).ok, true);
      pending.resolve(await makeSlot().prepare()); await old; assert.equal(f.children.length, 0); assert.equal(slot.revoked(), 1);
      f.bridge.resumeFromMaintenance(); await until(() => f.bridge.getState().state === 'ready'); assert.equal(f.children.length, 1); f.shutdown();
    });
    await check('slot pause failure cannot skip the original clear_queue/abort sequence or claim confirmed cancellation', async () => {
      const f = fixture({ slot: makeSlot([], { pause() { throw Error('fixture-pause-failure'); } }) }); await ready(f);
      const result = await f.bridge.abortAndWait(); assert.equal(result.ok, false); assert.equal(result.code, 'subagent_cancel_unconfirmed');
      await until(() => f.children[0].commands.some(cmd => cmd.type === 'abort'));
      assert.deepEqual(f.children[0].commands.filter(cmd => ['clear_queue', 'abort'].includes(cmd.type)).map(cmd => cmd.type), ['clear_queue', 'abort']); f.shutdown();
    });
    await check('slot invalidation failure does not prevent original process teardown', async () => {
      const f = fixture({ slot: makeSlot([], { invalidate() { throw Error('fixture-revoke-failure'); } }) }); await ready(f);
      f.shutdown(); assert.equal(f.bridge.getState().piRunning, false);
    });
    await check('all launch hooks are optional, including prepare/pause/resume/dispose', async () => {
      const f = fixture({ slot: {} }); await ready(f);
      f.bridge.send({ type: 'prompt', message: 'ordinary' });
      assert.deepEqual(await f.bridge.request({ type: 'prompt', message: 'ordinary-request' }), {});
      assert.equal((await f.bridge.abortAndWait()).ok, true);
      await f.bridge.stop(); assert.equal(f.bridge.getState().piRunning, false); f.shutdown();
    });
    await check('null prepared spec revokes partial capability and falls back to ordinary chat', async () => {
      const slot = makeSlot([], { prepare: async () => null }), f = fixture({ slot }); await ready(f);
      assert.deepEqual(f.specs[0].args, ['--mode', 'rpc']); assert.equal(slot.revoked(), 1); f.shutdown();
    });
    await check('dispose starts synchronously once, revokes first, and stop returns its completion', async () => {
      const pending = defer(), trace = [], slot = makeSlot(trace, { dispose() { trace.push('dispose'); return pending.promise; } });
      const f = fixture({ slot }); await ready(f);
      const stopping = f.bridge.stop(), again = f.bridge.stop();
      assert.deepEqual(trace.slice(0, 2), ['invalidate', 'dispose']); assert.equal(stopping, again);
      assert.equal(trace.filter(item => item === 'dispose').length, 1);
      let finished = false; stopping.then(() => { finished = true; }); await Promise.resolve(); assert.equal(finished, false);
      pending.resolve(); await stopping; assert.equal(finished, true); assert.equal(f.bridge.getState().piRunning, false); f.shutdown();
    });
    await check('dispose rejection is observable without preventing process teardown', async () => {
      const original = Error('fixture-cleanup-failure'), f = fixture({ slot: makeSlot([], { dispose() { throw original; } }) });
      await ready(f); await assert.rejects(() => f.bridge.stop(), error => error === original);
      assert.equal(f.bridge.getState().piRunning, false); f.shutdown();
    });
    await check('restart hook runs before invalidation and a fresh capability is prepared', async () => {
      const trace = [], slot = makeSlot(trace, { restart() { trace.push('restart-hook'); } }), f = fixture({ slot });
      await ready(f); trace.length = 0; f.bridge.restart();
      await until(() => f.children.length === 2 && f.bridge.getState().state === 'ready');
      assert.deepEqual(trace.slice(0, 2), ['restart-hook', 'invalidate']); assert.equal(f.children.length, 2); f.shutdown();
    });
  } finally {
    for (const f of active) f.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`Native subagent launch: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
