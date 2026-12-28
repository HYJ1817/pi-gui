const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
async function main() {
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const { createEventBus } = await import('../server/sse.js');
  const { sanitizeModelEvent } = await import('../server/provider-auth-sdk.js');
  const privateLabel = 'p4-bridge-' + randomUUID();
  const sessionFile = path.join(os.tmpdir(), privateLabel, 'bridge-session.jsonl');
  let cwd = 'fixture-workspace', shutdown = false, child, dependencies = false, launches = 0;
  const events = [], nativeArgs = [];
  let establishedNative = null, nativeAtReady = null;
  const rpc = createRpcBridge({ runtime: { getCurrentCwd: () => cwd, isShuttingDown: () => shutdown },
    observeReadySession: id => { establishedNative = id; },
    publish: e => { if (e.state === 'ready') nativeAtReady = establishedNative; events.push(e); }, piBin: 'fixture-pi', isWin: false, hasRuntimeDependencies: () => dependencies,
    spawnProcess: (_file, args) => {
      launches++;
      nativeArgs.push(args);
      child = new EventEmitter(); child.pid = 42;
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      child.stdin = { on() {}, write(line) { child.command = JSON.parse(line); }, end() {} };
      child.kill = () => {};
      return child;
    } });
  let n = 0;
  function check(value, label) { assert.ok(value, label); n++; console.log('ok', label); }
  await rpc.start();
  await rpc.restart();
  check(rpc.getState().bridgeState === 'environment-required' && launches === 0, 'missing environment defers startup and manual restart');
  check(events.every(e => e.state !== 'error' && e.state !== 'exited'), 'deferral does not report a process fault');
  dependencies = true;
  cwd = '';
  await rpc.start();
  check(rpc.getState().bridgeState === 'no-project' && launches === 0, 'ready environment with no workspace still defers launch');
  cwd = 'fixture-workspace';
  rpc.start();
  rpc.start();
  check(launches === 1, 'environment completion and concurrent activation start one Pi');
  check(rpc.getState().bridgeState === 'starting', 'authoritative starting snapshot');
  child.emit('spawn');
  const firstReadyId = child.command.id;
  check(rpc.getState().bridgeState === 'starting', 'shell spawn and PID do not prove Pi ready');
  child.stdout.emit('data', JSON.stringify({ type: 'response', id: child.command.id - 1, command: 'get_state', success: true, data: { sessionId: 'foreign' } }) + '\n');
  check(rpc.getState().bridgeState === 'starting' && establishedNative === null, 'nonmatching response cannot establish ready owner');
  events.length = 0; // The separately published unrelated response is not the private handshake.

  child.stdout.emit('data', JSON.stringify({ type: 'response', id: child.command.id, command: 'get_state', success: true, data: { sessionId: 'fixture' } }) + '\n');
  await new Promise(r => setImmediate(r));
  check(rpc.getState().bridgeState === 'ready', 'private RPC handshake proves ready');
  check(nativeAtReady === 'fixture', 'private handshake binds native owner before publishing ready');
  check(!events.some(e => e.type === 'response' || e.sessionId), 'internal handshake never enters Renderer stream');
  // Exercise the production SSE wiring. The HTTP status snapshot can contain
  // extra fields, and is not fetched again for every reconnect.
  const { createPiActivity } = await import('../server/pi-activity.js');
  const piActivity = createPiActivity();
  const primaryOwner = () => ({ runtimeId: rpc.getState().bridgeInstance,
    runtimeGeneration: String(rpc.getState().bridgeRun), sessionId: establishedNative });
  const bus = require('./fixtures/classic-event-bus.cjs')({ createEventBus, rpc, piActivity, primaryOwner });
  piActivity.observe({ type: 'agent_start' });
  const turnId = piActivity.turnState().classicTurnId;
  bus.publish(events.at(-1));
  for (let i = 0; i < 805; i++) bus.publish({ type: 'fixture_event', i });
  check(!bus.backlog().some(e => e.state === 'ready'), 'original ready evicted from bounded backlog');
  for (const [command, success] of [['get_state', true], ['get_session_stats', true], ['set_session_name', false]]) {
    bus.publish(sanitizeModelEvent({ type: 'response', command, success, bridgeRun: rpc.getState().bridgeRun,
      data: { sessionId: 'fixture-session', sessionFile }, error: success ? undefined : sessionFile }));
  }
  const req = new EventEmitter(), frames = [];
  bus.subscribe(req, { writeHead() {}, write(s) { if (s.startsWith('data:')) frames.push(JSON.parse(s.slice(6))); }, end() {} });
  req.emit('close');
  check(frames.at(-1).type === 'bridge_snapshot' && frames.at(-1).bridgeState === 'ready', 'fresh SSE gets current ready after replay');
  check(frames.at(-1).legacyOwner?.sessionId === nativeAtReady && frames.at(-1).legacyOwner.runtimeId === rpc.getState().bridgeInstance,
    'SSE snapshot carries the current Classic owner after ready was evicted');
  check(frames.length === 801 && !('_seq' in frames.at(-1)), 'snapshot is not a historical business event');
  check(frames.at(-1).classicRunActive === true, 'SSE snapshot retains activity when agent_start has left the backlog');
  check(typeof turnId === 'string' && frames.at(-1).classicTurnId === turnId, 'reconnect binds additional input to the current turn');
  piActivity.observe({ type: 'agent_settled' });
  establishedNative = 'next-session';
  const next = new EventEmitter();
  let latest;
  bus.subscribe(next, { writeHead() {}, write(s) { if (s.startsWith('data:')) latest = JSON.parse(s.slice(6)); }, end() {} });
  next.emit('close'); bus.closeAll();
  check(latest.classicRunActive === false, 'each reconnect reads the current Classic activity');
  check(latest.classicTurnId === null, 'a settled run has no usable turn id');
  check(latest.legacyOwner.sessionId === 'next-session', 'a second connection reads the latest native session in the same run');
  establishedNative = 'fixture';
  const replayed = frames.filter(e => e.type === 'response');
  check(replayed.length === 3 && replayed.every(e => e._replay) && !JSON.stringify(replayed).includes(privateLabel), 'SSE reconnect replays only projected session data and safe errors');
  check(!events.some(e => e.type === 'bridge_status' && Object.hasOwn(e, 'args'))
    && !Object.hasOwn(frames.at(-1), 'args'), 'F-16 bridge status and reconnection snapshot omit launch argv');
  rpc.restart();
  check(rpc.getState().piRunning && rpc.getState().bridgeState === 'restarting', 'child presence during restart does not mean ready');
  shutdown = true; child.emit('exit', 0, null);
  check(rpc.getState().bridgeState === 'exited', 'exited snapshot survives refresh');
  child.stdout.emit('data', JSON.stringify({ type: 'response', id: firstReadyId, command: 'get_state', success: true, data: { sessionId: 'stale-run' } }) + '\n');
  check(establishedNative === 'fixture' && rpc.getState().bridgeState === 'exited', 'retired child cannot rebind readiness owner');
  shutdown = false;
  await rpc.start();
  child.emit('spawn');
  child.stdout.emit('data', JSON.stringify({ type: 'response', id: child.command.id, command: 'get_state', success: true, data: {} }) + '\n');
  check(rpc.getState().bridgeState === 'ready' && establishedNative === 'fixture', 'missing native ID preserves readiness without creating owner evidence');
  shutdown = true; child.emit('exit', 0, null);

  cwd = ''; shutdown = false; rpc.start();
  check(rpc.getState().bridgeState === 'no-project' && !rpc.getState().hasProject, 'no-project snapshot');
  const broken = createRpcBridge({ runtime: { getCurrentCwd: () => 'fixture', isShuttingDown: () => false }, publish() {}, piBin: 'fixture', isWin: false,
    spawnProcess() { throw Error('SECRET fixture launch path'); } });
  const brokenStart = await broken.start();
  check(brokenStart.ok === false && brokenStart.code === 'runtime_start_failed' && broken.getState().bridgeState === 'error'
    && !JSON.stringify(broken.getState()).includes('SECRET'), 'launch failure returns a safe structured startup result');
  cwd = 'fixture-workspace';
  await rpc.restart({ sessionPath: sessionFile });
  const pinned = nativeArgs.at(-1);
  check(pinned[pinned.indexOf('--session') + 1] === sessionFile, 'trusted pinned restart still passes the real locator to Pi');
  check(!JSON.stringify([events, rpc.getState()]).includes(privateLabel), 'pinned restart events and status contain no locator');
  shutdown = true; child.emit('exit', 0, null);
  function outputFixture(limit, stopTimeoutMs) {
    let worker, stopped = 0;
    const observed = [], bridge = createRpcBridge({ runtime: { getCurrentCwd: () => 'fixture', isShuttingDown: () => false },
      publish: e => observed.push(e), piBin: 'fixture', isWin: false, autoRestart: false, stopTimeoutMs,
      ...(limit === undefined ? {} : { maxOutputLineBytes: limit }),
      spawnProcess() {
        worker = new EventEmitter();worker.stdout = new EventEmitter();worker.stderr = new EventEmitter();
        worker.stdout.setEncoding = worker.stderr.setEncoding = () => {};
        worker.stdin = { on() {}, write(line) { worker.command = JSON.parse(line); }, end() {} };
        worker.kill = () => { stopped++;worker.emit('exit', 0, null); };return worker;
      } });
    bridge.start();worker.emit('spawn');
    worker.stdout.emit('data', JSON.stringify({ type: 'response', id: worker.command.id, command: 'get_state', success: true, data: {} }) + '\n');
    return { bridge, worker, observed, stopped: () => stopped };
  }
  for (const first of ['shutdown', 'user']) {
    const { bridge, worker, observed } = outputFixture(256);
    try {
      const acknowledge = (type, data) => {
        assert.equal(worker.command.type, type);
        worker.stdout.emit('data', JSON.stringify({ type: 'response', id: worker.command.id, command: type, success: true, data }) + '\n');
      };
      const interactive = () => bridge.abortAndWait({ type: 'abort' });
      const earlier = first === 'user' ? interactive() : bridge.prepareShutdown();
      const queueId = worker.command.id;
      const later = first === 'user' ? bridge.prepareShutdown() : interactive();
      assert.equal(worker.command.id, queueId);
      worker.stdout.emit('data', JSON.stringify({ type: 'stop_state', state: 'stopped', pending: false, stopOrigin: 'user' }) + '\n');
      assert.equal(observed.filter(event => event.type === 'stop_state').length, 1);
      assert.equal(bridge.stopState().pending, true, 'only the bridge can confirm its stop barrier');
      acknowledge('clear_queue', { steering: [], followUp: [] });
      await new Promise(resolve => setImmediate(resolve));
      acknowledge('abort');
      const [user, shutdown] = await Promise.all(first === 'user' ? [earlier, later] : [later, earlier]);
      check(user.ok && shutdown, 'overlapping Stop and exit share confirmation: ' + first);
      const stops = observed.filter(event => event.type === 'stop_state');
      assert.deepEqual(stops.map(event => event.state), ['stopping', 'stopped']);
      check(stops.every(event => event.stopOrigin === first), 'first stop origin survives overlap: ' + first);
    } finally { await bridge.stop(); }
  }
  const dying = outputFixture(256, 60), independent = outputFixture(256);
  const receipt = dying.bridge.prepareShutdown();
  const reply = ({id, type}) => dying.worker.stdout.emit('data', JSON.stringify({ type: 'response', id, command: type, success: true, data: {} }) + '\n');
  check(receipt === dying.bridge.prepareShutdown() && dying.worker.command.type === 'clear_queue', 'shutdown is coalesced and attempts queue cancellation first');
  reply(dying.worker.command);
  await new Promise(resolve => setImmediate(resolve));
  const late = dying.worker.command;
  check(late.type === 'abort' && await receipt === false && dying.bridge.stopState()?.pending, 'a missing abort reply is not a stop receipt');
  reply(late);
  dying.bridge.restart();
  assert.throws(() => dying.bridge.send({type:'prompt',message:'unused'}), {code:'stale_runtime'});
  check(await dying.bridge.prepareShutdown() === false && !dying.stopped(), 'late reply cannot reopen or restart a shutting-down generation');
  await dying.bridge.stop();
  check(dying.stopped() === 1 && !independent.stopped() && !independent.bridge.stopState(), 'shutdown leaves independent bridge and worker alone');
  await independent.bridge.stop();
  const stalled = outputFixture(256);
  const existing = stalled.bridge.abortAndWait(), queueId = stalled.worker.command.id;
  const draining = stalled.bridge.prepareShutdown();
  const limit = Date.now() + 1500;
  while (stalled.worker.command.id === queueId && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 10));
  try {
    check(stalled.worker.command.type === 'abort', 'on exit, an unanswered clear_queue cannot prevent the same turn from being aborted');
    stalled.worker.stdout.emit('data', JSON.stringify({ type: 'response', id: stalled.worker.command.id, command: 'abort', success: true, data: {} }) + '\n');
    check(!await draining && !(await existing).ok, 'an unconfirmed queue cannot be reported as a complete shutdown');
  } finally { await stalled.bridge.stop(); }
  const packed = outputFixture(256);
  packed.worker.stdout.emit('data', Array.from({ length: 6 }, (_, i) => JSON.stringify({ type: 'fixture_output', i, text: '中🙂'.repeat(5) }) + '\n').join(''));
  check(packed.stopped() === 0 && packed.observed.filter(e => e.type === 'fixture_output').length === 6, 'stdout limit applies per line, not aggregate transport chunk');packed.bridge.stop();
  const exact = outputFixture(256), base = JSON.stringify({ type: 'fixture_output', text: '中🙂' });
  const exactLine = JSON.stringify({ type: 'fixture_output', text: '中🙂' + 'x'.repeat(256 - Buffer.byteLength(base)) });
  check(Buffer.byteLength(exactLine) === 256, 'Unicode stdout fixture uses byte-exact boundary');
  exact.worker.stdout.emit('data', exactLine.slice(0, 100));exact.worker.stdout.emit('data', exactLine.slice(100) + '\n');
  check(exact.stopped() === 0 && exact.observed.some(e => e.type === 'fixture_output'), 'byte-limit JSON line accepts LF delimiter outside payload budget');exact.bridge.stop();
  const crlf = outputFixture(256);crlf.worker.stdout.emit('data', exactLine + '\r\n');
  check(crlf.stopped() === 0 && crlf.observed.some(e => e.type === 'fixture_output'), 'byte-limit JSON line accepts complete CRLF outside payload budget');crlf.bridge.stop();
  const splitCrlf = outputFixture(256);splitCrlf.worker.stdout.emit('data', exactLine + '\r');splitCrlf.worker.stdout.emit('data', '\n');
  check(splitCrlf.stopped() === 0 && splitCrlf.observed.some(e => e.type === 'fixture_output'), 'split CRLF transport preserves exact payload boundary');splitCrlf.bridge.stop();
  const flooded = outputFixture(256);flooded.worker.stdout.emit('data', 'PRIVATE_FIXTURE_' + 'x'.repeat(256 - Buffer.byteLength('PRIVATE_FIXTURE_')));
  check(flooded.stopped() === 0, 'stdout incomplete line remains accepted at exact byte limit');
  flooded.worker.stdout.emit('data', 'x');
  check(flooded.stopped() === 1 && flooded.observed.some(e => e.type === 'bridge_status' && e.state === 'error'), 'stdout no-LF overflow fails closed and terminates owned child');
  check(!JSON.stringify(flooded.observed).includes('PRIVATE_FIXTURE'), 'stdout overflow emits fixed safe error, never buffered payload');
  const completeOverflow = outputFixture(256);completeOverflow.worker.stdout.emit('data', exactLine.replace('中🙂', '中🙂x') + '\n');
  check(completeOverflow.stopped() === 1 && !completeOverflow.observed.some(e => e.type === 'fixture_output'), 'complete oversized JSON line is rejected before publish');
  const larger = outputFixture();larger.worker.stdout.emit('data', JSON.stringify({ type: 'fixture_output', text: '中🙂'.repeat(170000) }) + '\n');
  check(larger.stopped() === 0 && larger.observed.some(e => e.type === 'fixture_output' && e.text.length === 510000), 'default stdout budget accepts existing responses above one MiB');larger.bridge.stop();
  const { JSDOM } = require('jsdom');
  const fs = require('node:fs');
  const { bundle } = require('./esm-bundle.cjs');
  const pub = path.resolve(__dirname, '../public');
  const app = bundle(path.join(pub, 'app.js')).code;
  async function browser(state, { status, pendingHistory, historyTimers } = {}) {
    const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://fixture', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window, calls = [], recoveryTimers = new Map();
    const nativeTimer = w.setTimeout.bind(w), cancelTimer = w.clearTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => {
      if (historyTimers && ms === 5000) historyTimers.push(fn);
      if (ms === 10000 || ms === 20000) {
        const id = nativeTimer(() => {}, 60000);
        recoveryTimers.set(id, { ms, run: () => fn(...args) });
        return id;
      }
      return nativeTimer(fn, ms, ...args);
    };
    w.clearTimeout = id => { recoveryTimers.delete(id); cancelTimer(id); };
    // Other requests have 10 s AbortSignals too. Advance the deadline,
    // not a particular registration index, and leave the 20 s probe alone.
    const advanceRecovery = ms => {
      for (const [id, timer] of [...recoveryTimers]) {
        if (timer.ms !== ms || !recoveryTimers.has(id)) continue;
        w.clearTimeout(id);
        timer.run();
      }
    };
    let current = { ok: true, cwd: 'C:\\fixture', hasProject: true, bridgeInstance: 'fixture-server-1', bridgeRun: 5, bridgeRevision: 10,
      bridgeState: state, piRunning: true, maintenance: state === 'maintenance' ? { reason: 'pi-update' } : null,
      bridgeError: state === 'error' ? 'safe launch failure' : '', bridgeHint: 'safe hint', ...status };
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.EventSource = class { constructor() { w.events = this; } close() { this.closed = true; } emit(e) { this.onmessage({ data: JSON.stringify(e) }); } };
    w.fetch = async (url, opts = {}) => {
      calls.push([String(url), opts]);
      if (pendingHistory && url === '/api/command' && JSON.parse(opts.body).type === 'get_messages') await pendingHistory;
      let value = { ok: true };
      if (url === '/api/status') value = state === null ? { ok: false } : current;
      else if (url === '/api/projects') value = { ok: true, active: current.cwd, items: [] };
      else if (url === '/api/sessions') value.sessions = [];
      else if (url === '/api/provider-auth') value = { ok: true, capability: {}, providers: [], sync: {} };
      return { ok: true, json: async () => value };
    };
    w.eval(app); await new Promise(r => setTimeout(r, 20));
    return { dom, w, calls, advanceRecovery, setStatus: x => { current = { ...current, ...x }; } };
  }
  // Match primaryOwner() and publishClassicExecution(). All of these sessions
  // and branches can share one bridge run, including the stale backlog.
  const owner = { backendInstance: 'fixture-backend', projectId: 'workspace', repoId: null,
    workspaceId: 'workspace', workspaceEpoch: '1', conversationId: 'classic-chat',
    runtimeId: 'fixture-server-1', runtimeGeneration: '5', sessionId: 'native' };
  const currentBranch = { sessionId: owner.sessionId, branchEpoch: 3 };
  function bootFrame(w, event, replay, branch = currentBranch) {
    w.events.emit({ bridgeRun: 5, _seq: w.S.seq + 1, _replay: replay,
      legacyOwner: { ...owner, sessionId: branch.sessionId },
      executionClassic: { ...branch, observedAt: Date.now() }, ...event });
  }
  for (const mode of ['timeout', 'early settlement', 'frame limit', 'size limit', 'read failure', 'superseded',
    'late backlog', 'full backlog', 'settled before state', 'next turn', 'steer', 'healthy history', 'replay suffix']) {
    const historyTimers = [];
    const { w, dom, calls } = await browser('ready', {
      status: { classicRunActive: true, legacyOwner: owner }, historyTimers,
    });
    try {
      const commands = calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const reply = (command, data, success = true) => bootFrame(w, { type: 'response', command, success, data,
        id: commands.find(request => request.type === command).id }, false);
      const delta = text => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } });
      const emit = event => bootFrame(w, event, false);
      const expire = () => historyTimers.forEach(fn => fn());
      const answer = { role: 'assistant', content: [{ type: 'text', text: 'final answer' }], stopReason: 'stop' };
      const finish = (replay = false) => {
        bootFrame(w, { type: 'message_end', message: answer }, replay);
        bootFrame(w, { type: 'agent_settled' }, replay);
      };
      if (mode === 'late backlog' || mode === 'full backlog') {
        if (mode === 'late backlog') expire();
        const old = { sessionId: 'previous', branchEpoch: 2 };
        if (mode === 'full backlog') {
          // The server adds _replay after measuring its 8 MiB backlog.
          const bus = createEventBus();
          const frame = { ...delta('foreign'), bridgeRun: 5, legacyOwner: { ...owner, sessionId: old.sessionId }, executionClassic: old };
          const budget = 8 * 1024 * 1024;
          for (let i = 1; i <= 100; i++) {
            const size = Math.floor(budget / 100) + Number(i <= budget % 100);
            const overhead = JSON.stringify({ ...frame, padding: '', _seq: i }).length + 8;
            bus.publish({ ...frame, padding: 'x'.repeat(size - overhead) });
          }
          try {
            bus.subscribe({ on() {} }, { writeHead() {}, end() {}, write(line) {
              if (line.startsWith('data: ')) w.events.onmessage({ data: line.slice(6, -2) });
            } });
          } finally { bus.closeAll(); }
        }
        bootFrame(w, delta('foreign'), true, old);
        bootFrame(w, delta('foreign'), true, { ...currentBranch, branchEpoch: 2 });
        check(w.S.legacyOwner.sessionId === owner.sessionId && !w.S.current, `${mode} isolates the entire initial replay`);
        w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10 });
        reply('get_state', { sessionId: owner.sessionId, isStreaming: true });
        reply('get_messages', { messages: [{ role: 'user', content: 'current history' }] });
        emit(delta('live'));
        check(w.S.blocks.get(0)?.text === 'live' && w.S.thread.textContent.includes('current history') === (mode === 'full backlog'),
          `${mode} keeps the live stream and respects the original read deadline`);
        continue;
      }
      bootFrame(w, delta('foreign'), true, { ...currentBranch, branchEpoch: 2 });
      bootFrame(w, delta('prefix'), true);
      if (mode === 'settled before state') {
        finish(true);
        reply('get_state', { sessionId: owner.sessionId, isStreaming: false });
        expire();
        check(!w.S.streaming && w.S.thread.textContent.includes('final answer'), 'replayed settlement survives until state confirms its branch');
        continue;
      }
      reply('get_state', { sessionId: owner.sessionId, isStreaming: true });
      reply('get_available_thinking_levels', { levels: [] });
      if (mode === 'replay suffix') {
        reply('get_messages', { messages: [{ role: 'user', content: 'current history' }] });
        bootFrame(w, delta(' suffix'), true);
        check(w.S.blocks.get(0)?.text === 'prefix suffix', 'authenticated replay continues after a successful native read');
        continue;
      }
      emit(delta(' suffix'));
      if (mode === 'next turn' || mode === 'steer') {
        emit({ type: 'message_end', message: answer });
        if (mode === 'next turn') {
          emit({ type: 'agent_settled' });
          emit({ type: 'agent_start' });
        }
        emit({ type: 'message_start', message: { role: 'user', content: 'new input' } });
        expire();
        check(w.S.thread.textContent.includes('final answer') && w.S.thread.textContent.includes('new input'), `${mode} preserves the previous answer`);
        continue;
      }
      if (mode === 'healthy history') {
        finish();
        await new Promise(resolve => setTimeout(resolve, 300));
        reply('get_messages', { messages: [{ role: 'user', content: 'current history' }, answer] });
        expire();
        check(w.S.thread.textContent.includes('current history') && !w.S.thread.textContent.includes('读取超时')
          && w.S.thread.querySelectorAll('.msg.assistant').length === 1, 'healthy history replaces the provisional answer once');
        continue;
      }
      if (mode === 'superseded') {
        w.document.dispatchEvent(new w.CustomEvent('pi-gui:reload-classic-history'));
        historyTimers[0]();
        check(!w.S.current && !w.S.thread.textContent.includes('无法读取'), 'retired timer cannot flush into the next boot');
        continue;
      }
      if (mode === 'early settlement') {
        finish();
        check(w.S.thread.textContent.includes('final answer'), 'fast settlement preserves the committed output before the read deadline');
      } else {
        let expected = 'prefix suffix';
        if (mode === 'timeout') expire();
        if (mode === 'read failure') reply('get_messages', null, false);
        if (mode === 'frame limit') {
          for (let i = 0; i < 800; i++) emit(delta('x'));
          expected += 'x'.repeat(800);
        }
        if (mode === 'size limit') {
          emit({ ...delta('!'), message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(8 * 1024 * 1024) }] } });
          expected += '!';
        }
        check(w.S.streaming && !w.el.btnStop.hidden && w.S.blocks.get(0)?.text === expected
          && !w.S.thread.textContent.includes('正在恢复执行记录'), `${mode} drains only current output once and keeps Stop`);
        emit(delta(' live'));
        check(w.S.blocks.get(0)?.text === expected + ' live', `${mode} accepts subsequent live output`);
        finish();
      }
      expire();
      if (mode !== 'read failure') {
        check(w.S.thread.textContent.includes('无法读取历史消息') && !w.el.toasts.textContent.includes('请刷新重试'),
          `${mode} reports the recovery limit inline without covering the answer`);
      }
      reply('get_messages', { messages: [{ role: 'user', content: 'stale history' }] });
      check(!w.S.streaming && w.S.thread.querySelectorAll('.msg.assistant').length === 1
        && w.S.thread.textContent.includes('final answer') && !w.S.thread.textContent.includes('stale history'),
      `${mode} ignores late history after settlement`);
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  {
    const pending = Promise.withResolvers();
    const { w, dom, calls } = await browser('ready', { status: { classicRunActive: true, legacyOwner: owner }, pendingHistory: pending.promise });
    try {
      const commands = () => calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const first = commands();
      check(w.events && first.length === 3 && first.some(cmd => cmd.type === 'get_messages'),
        'active boot leaves connections available for the event stream and Stop');
      check(!w.document.getElementById('btnStop').hidden && w.document.getElementById('title').textContent === '当前会话'
        && w.S.working && !w.S.working.hidden && w.S.working.textContent === '正在恢复执行记录…',
      'active reload identifies the pending history while Stop is available');
      for (const [command, data] of [['get_state', { isStreaming: true, sessionId: owner.sessionId }],
        ['get_messages', [{ role: 'user', content: 'active request', timestamp: 1000 }]]]) {
        bootFrame(w, { type: 'response', command, success: true, data, id: first.find(cmd => cmd.type === command).id }, false);
      }
      check(w.S.thread.textContent.includes('active request') && !w.S.thread.textContent.includes('正在恢复执行记录'),
        'native history replaces the recovery hint before the command HTTP response');
      pending.resolve();
      await new Promise(resolve => setImmediate(resolve));
      check(['get_tree', 'get_session_stats', 'get_available_models'].every(type => commands().some(cmd => cmd.type === type)),
        'secondary reads still run when the event stream wins the HTTP race');
    } finally { pending.resolve(); dom.window.close(); }
  }
  // A new SSE subscription can begin before the first native read finishes.
  // Its backlog may contain an older session in the same bridge generation.
  for (const cut of ['before connection', 'within backlog', 'after snapshot', 'between native replies']) {
    const { w, dom, calls } = await browser('ready');
    try {
      const commands = calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const reply = (command, data) => bootFrame(w, { type: 'response', command, success: true, data,
        id: commands.find(request => request.type === command).id }, false);
      const snapshot = () => w.events.emit({ type: 'bridge_snapshot', bridgeInstance: owner.runtimeId,
        bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10, legacyOwner: owner });
      const reconnect = () => { w.events.onerror(); w.events.onopen(); };
      const user = text => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1000 });
      const old = { sessionId: 'previous', branchEpoch: 2 };
      if (cut === 'before connection') reconnect();
      bootFrame(w, { type: 'agent_start' }, true, old);
      if (cut === 'within backlog') reconnect();
      bootFrame(w, { type: 'message_start', message: user('previous input') }, true, old);
      bootFrame(w, { type: 'agent_settled' }, true, old);
      bootFrame(w, { type: 'agent_start' }, true);
      bootFrame(w, { type: 'message_start', message: { role: 'assistant', content: [] } }, true);
      const delta = text => bootFrame(w, { type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }, true);
      delta('prefix');
      snapshot();
      const state = { sessionId: owner.sessionId, isStreaming: true };
      if (cut === 'between native replies') reply('get_state', state);
      const resumedAfterSnapshot = cut === 'after snapshot' || cut === 'between native replies';
      if (resumedAfterSnapshot) {
        reconnect();
        delta(' suffix');
        snapshot();
      }
      if (cut !== 'between native replies') reply('get_state', state);
      reply('get_messages', { messages: [user('current input')] });
      reply('get_available_thinking_levels', { levels: ['off', 'low'] });
      await new Promise(resolve => setImmediate(resolve));
      check(w.S.state.sessionId === owner.sessionId && w.S.thread.querySelectorAll('.msg.user').length === 1
        && w.S.thread.textContent.includes('current input') && !w.S.thread.textContent.includes('previous input'),
        `${cut} reconnect keeps only the active native input`);
      const expected = resumedAfterSnapshot ? 'prefix suffix' : 'prefix';
      check(w.S.current && w.S.blocks.get(0)?.text === expected, `${cut} reconnect joins the in-flight answer exactly once`);
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  for (const mode of ['replayed reply', 'live reply', 'live race', 'streaming', 'command']) {
    const { w, dom, calls } = await browser('ready');
    try {
      const commands = () => calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const id = type => commands().find(command => command.type === type).id;
      const emit = (event, replay = true) => bootFrame(w, event, replay);
      const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
      const response = (command, data) => emit({ type: 'response', command, id: id(command), success: true, data }, mode !== 'live reply');
      emit({ type: 'response', command: 'get_messages', id: 'classic-history-1', success: true, data: { messages: [user('old reply')] } });
      emit({ type: 'agent_start' });
      emit({ type: 'message_start', message: user('discarded branch') });
      emit({ type: 'agent_settled' });
      const messages = [user('native branch')];
      const active = mode === 'streaming' || mode === 'command';
      if (active) emit({ type: 'agent_start' });
      if (mode === 'streaming') {
        emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
        emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'partial' } });
      }
      if (mode === 'command') {
        messages.push({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'job', arguments: { command: 'echo ok' } }] });
        emit({ type: 'tool_execution_start', toolCallId: 'job', toolName: 'bash', args: { command: 'echo ok' } });
      }
      if (mode === 'live reply') w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10 });
      if (mode === 'live race') emit({ type: 'message_start', message: user('new input') }, false);
      response('get_state', { sessionId: 'native', isStreaming: active });
      response('get_available_thinking_levels', { levels: [] });
      response('get_messages', { messages });
      await new Promise(resolve => setImmediate(resolve)); // allow the optional P5 history read to settle
      check(w.S.thread.querySelectorAll('.msg.user').length === 1 && w.S.thread.textContent.includes(mode === 'live race' ? 'new input' : 'native branch'),
        `${mode} keeps only the current path and protects live input`);
      check(commands().filter(command => command.type === 'get_state').length === 1, `${mode} past settlements issue no extra RPC`);
      if (mode === 'streaming') {
        emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' output' } }, false);
        check(w.S.current && w.S.blocks.get(0).text === 'partial output', 'current partial survives boot and receives next delta');
      }
      if (mode === 'command') {
        check(w.S.tools.get('job')?.entry.status === 'running' && w.S.thread.querySelectorAll('.tl-item').length === 1, 'boot joins in-flight tool with native declaration once');
        emit({ type: 'tool_execution_end', toolCallId: 'job', result: { content: [{ type: 'text', text: 'ok' }] } }, false);
        check(w.S.tools.get('job')?.entry.status === 'success', 'boot tool accepts the real end');
      }
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  for (const mode of ['live delta', 'live end', 'live settlement', 'late levels', 'wrong session', 'wrong branch', 'completed tool']) {
    const { w, dom, calls } = await browser('ready');
    try {
      const commands = calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const reply = (command, data) => bootFrame(w, { type: 'response', command, success: true, data,
        id: commands.find(request => request.type === command).id }, false);
      const messages = [{ role: 'user', content: [{ type: 'text', text: 'current question' }] }];
      const start = { type: 'tool_execution_start', toolCallId: 'job', toolName: 'bash', args: { command: 'echo fixture' } };
      const result = { content: [{ type: 'text', text: 'fixture' }] };
      const end = { type: 'tool_execution_end', toolCallId: 'job', result, isError: false };
      const delta = (text, type = 'text_delta') => ({ type: 'message_update',
        assistantMessageEvent: { type, contentIndex: 0, delta: text } });
      const wrong = mode === 'wrong session' || mode === 'wrong branch';
      const source = mode === 'wrong session' ? { ...currentBranch, sessionId: 'previous' }
        : mode === 'wrong branch' ? { ...currentBranch, branchEpoch: 2 } : currentBranch;
      const replay = event => bootFrame(w, event, true, source);
      replay({ type: 'agent_start' });
      if (mode === 'live end' || mode === 'completed tool') {
        messages.push({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'job', arguments: start.args }] });
        replay(start);
        if (mode === 'live end') messages.push({ role: 'toolResult', toolCallId: 'job', toolName: 'bash', isError: false, ...result });
        // A bounded backlog can omit an end already present in native history.
        else messages.push({ role: 'toolResult', toolCallId: 'job', toolName: 'bash', isError: true, ...result });
      } else {
        if (wrong) replay(start);
        replay({ type: 'message_start', message: { role: 'assistant', content: [] } });
        replay(delta('prefix', mode === 'late levels' ? 'thinking_delta' : 'text_delta'));
      }
      w.events.emit({ type: 'bridge_snapshot', bridgeInstance: owner.runtimeId, bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10 });
      reply('get_state', { sessionId: owner.sessionId, isStreaming: true });
      if (mode !== 'late levels') reply('get_available_thinking_levels', { levels: [] });
      if (mode === 'live delta') bootFrame(w, delta(' suffix'), false);
      if (mode === 'live end') bootFrame(w, end, false);
      if (mode === 'live settlement') bootFrame(w, { type: 'agent_settled' }, false);
      reply('get_messages', { messages });
      if (mode === 'late levels') reply('get_available_thinking_levels', { levels: [] });
      await new Promise(resolve => setImmediate(resolve));
      check(w.S.thread?.querySelectorAll('.msg.user').length === 1 && w.S.thread.textContent.includes('current question'),
        `${mode} retains the committed current input once`);
      if (wrong) {
        check(!w.S.current && !w.S.blocks.size && !w.S.tools.size && !w.S.thread.querySelector('.tl-item, .msg.assistant'),
          `${mode} cannot restore a foreign tool or assistant tail`);
      } else if (mode === 'live end' || mode === 'completed tool') {
        const rows = w.S.thread.querySelectorAll('.tl-item');
        check(rows.length === 1 && rows[0].dataset.status === (mode === 'live end' ? 'success' : 'error')
          && w.S.tools.get('job')?.entry.status !== 'running', `${mode} never revives a finished tool`);
      } else if (mode === 'live settlement') {
        check(!w.S.streaming && !w.S.current && !w.S.blocks.size && !w.S.thread.querySelector('.working'),
          'live settlement supersedes the earlier streaming snapshot');
      } else if (mode === 'late levels') {
        check(w.S.streaming && w.S.thinkingActive && w.S.blocks.get(0)?.text === 'prefix',
          'late levels preserve the active Thinking block and animation');
      } else {
        check(w.S.current && w.S.blocks.get(0)?.text === 'prefix suffix', 'live delta extends the replay prefix during initial history read');
      }
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  // The native reads travel independently. A delta can follow get_messages
  // before get_state, and the levels reply may lag behind agent_settled.
  for (const mode of ['messages first', 'replayed settlement', 'settled before levels']) {
    const { w, dom, calls } = await browser('ready');
    try {
      const commands = calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const replay = mode === 'replayed settlement';
      const snapshot = () => w.events.emit({ type: 'bridge_snapshot', bridgeInstance: owner.runtimeId,
        bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10, legacyOwner: owner });
      const reply = (command, data) => bootFrame(w, { type: 'response', command, success: true, data,
        id: commands.find(request => request.type === command).id }, replay);
      const user = { role: 'user', content: [{ type: 'text', text: 'current question' }], timestamp: Date.now() };
      const assistant = { role: 'assistant', content: [], stopReason: 'stop', timestamp: Date.now() };
      const answer = { ...assistant, content: [{ type: 'text', text: 'prefix' }] };
      const delta = (text, fromReplay) => bootFrame(w, { type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }, fromReplay);
      bootFrame(w, { type: 'agent_start' }, true);
      bootFrame(w, { type: 'message_start', message: assistant }, true);
      delta('prefix', true);
      if (!replay) snapshot();
      const state = { sessionId: owner.sessionId, isStreaming: true };
      if (mode === 'messages first') {
        reply('get_messages', { messages: [user] });
        delta(' suffix', false);
        reply('get_state', state);
      } else {
        reply('get_state', state);
        if (!replay) reply('get_messages', { messages: [user] });
        bootFrame(w, { type: 'message_end', message: answer }, replay);
        bootFrame(w, { type: 'agent_end', messages: [user, answer] }, replay);
        bootFrame(w, { type: 'agent_settled', aborted: false }, replay);
        if (replay) reply('get_messages', { messages: [user, answer] });
      }
      reply('get_available_thinking_levels', { levels: ['off', 'low'] });
      if (replay) snapshot();
      await new Promise(resolve => setImmediate(resolve));
      check(w.S.thread?.querySelectorAll('.msg.user').length === 1 && w.S.thread.textContent.includes('current question'),
        `${mode} keeps the committed input exactly once`);
      if (mode === 'messages first') {
        check(w.S.streaming && w.S.current && w.S.blocks.get(0)?.text === 'prefix suffix',
          'out-of-order state preserves both sides of the get_messages boundary');
      } else {
        check(w.S.thread.querySelectorAll('.msg.assistant').length === 1 && w.S.thread.textContent.includes('prefix'),
          `${mode} keeps the finished answer exactly once`);
        check(!w.S.streaming && !w.S.current && !w.S.blocks.size && !w.S.thread.querySelector('.working'),
          `${mode} supersedes the streaming snapshot even when the levels reply arrives last`);
      }
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  // Pi's executeToolCallsParallel emits each end immediately, but writes the
  // toolResult messages in declaration order only after the whole batch ends.
  for (const mode of ['messages before live end', 'replayed parallel end']) {
    const { w, dom, calls } = await browser('ready');
    try {
      const commands = calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
      const emit = (event, replay = false) => bootFrame(w, event, replay);
      const reply = (command, data) => emit({ type: 'response', command, success: true, data,
        id: commands.find(request => request.type === command).id });
      const user = { role: 'user', content: [{ type: 'text', text: 'run both commands' }], timestamp: Date.now() };
      const tools = ['slow', 'quick'].map(id => ({ type: 'toolCall', id, name: 'bash', arguments: { command: `echo ${id}` } }));
      const assistant = { role: 'assistant', timestamp: Date.now(), stopReason: 'toolUse', content: tools };
      const finish = toolCallId => ({ type: 'tool_execution_end', toolCallId, toolName: 'bash', isError: false,
        result: { content: [{ type: 'text', text: `${toolCallId} output` }] } });
      emit({ type: 'agent_start' }, true);
      for (const tool of tools) emit({ type: 'tool_execution_start', toolCallId: tool.id, toolName: tool.name, args: tool.arguments }, true);
      if (mode === 'replayed parallel end') emit(finish('quick'), true);
      w.events.emit({ type: 'bridge_snapshot', bridgeInstance: owner.runtimeId, bridgeState: 'ready',
        bridgeRun: 5, bridgeRevision: 10, legacyOwner: owner });
      const state = { sessionId: owner.sessionId, isStreaming: true };
      if (mode === 'replayed parallel end') reply('get_state', state);
      reply('get_messages', { messages: [user, assistant] });
      if (mode === 'messages before live end') {
        emit(finish('quick'));
        reply('get_state', state);
      }
      reply('get_available_thinking_levels', { levels: ['off', 'low'] });
      const rows = () => [...w.S.thread.querySelectorAll('.tl-item')];
      const [slow, quick] = rows();
      check(w.S.thread.querySelectorAll('.msg.user').length === 1 && rows().length === 2
        && slow.dataset.status === 'running' && quick.dataset.status === 'success' && quick.textContent.includes('quick output'),
        `${mode} restores both tools in order with the early result visible`);
      emit(finish('slow'));
      const results = tools.map(tool => ({ role: 'toolResult', toolCallId: tool.id, toolName: tool.name,
        timestamp: Date.now(), isError: false, ...finish(tool.id).result }));
      for (const message of results) {
        emit({ type: 'message_start', message });
        emit({ type: 'message_end', message });
      }
      const answer = { role: 'assistant', timestamp: Date.now(), stopReason: 'stop', content: [{ type: 'text', text: 'both done' }] };
      emit({ type: 'message_start', message: { ...answer, content: [] } });
      emit({ type: 'message_end', message: answer });
      emit({ type: 'agent_end', messages: [user, assistant, ...results, answer] });
      emit({ type: 'agent_settled', aborted: false });
      await new Promise(resolve => setImmediate(resolve));
      check(rows().length === 2 && rows().every((row, i) => row.dataset.status === 'success'
        && row.textContent.includes(`${tools[i].id} output`)), `${mode} retains both outputs exactly once after settlement`);
      const outcome = w.S.thread.querySelector('.turn-outcome');
      check(!w.S.streaming && outcome?.dataset.state === 'completed' && outcome.textContent.includes('2 次工具')
        && !outcome.textContent.includes('未完成'), `${mode} counts the pair once and completes the turn`);
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      dom.window.close();
    }
  }
  // Complete the real app entry with fetch returning a permanently pending
  // JSON body. A manual recheck must neither reopen SSE nor issue commands.
  {
    const { w, dom } = await browser('ready');
    const original = w.fetch, requests = [];
    const snapshot = { ok: true, backendInstance: 'p5-fixture', items: [] };
    let late;
    w.fetch = async (url, options = {}) => {
      if (url !== '/api/runtime-sessions') return original(url, options);
      requests.push(options);
      if (requests.length === 1) return { ok: true, json: () => new Promise(resolve => { late = resolve; }) };
      return { ok: true, json: async () => snapshot };
    };
    const source = w.events;
    source.onopen();
    await new Promise(resolve => setTimeout(resolve, 420));
    const button = () => w.document.querySelector('#runtime-reconnection button');
    check(button()?.textContent === '结束等待' && w.S.transportRecovering && !!late, 'P5 app exposes a real exit during JSON parsing');
    button().focus(); button().click();
    await new Promise(resolve => setImmediate(resolve));
    check(requests[0].signal.aborted && w.document.activeElement === button() && button().textContent === '重新核对',
      'P5 cancellation releases the waiter while JSON remains pending, preserving retry focus');
    check(w.S.transportOnline && !w.S.transportRecovering, 'P5 failed Runtime does not freeze Classic');
    button().click();
    await new Promise(resolve => setTimeout(resolve, 25));
    check(w.events === source && !button() && requests.length === 2 && requests.every(o => !o.body),
      'P5 same SSE retries with a single GET and no Runtime write');
    late({ ok: false, code: 'registry_unavailable' });
    await new Promise(resolve => setImmediate(resolve));
    check(!button() && requests.length === 2, 'P5 late parsed error cannot reopen retry');
    dom.window.close();
  }
  for (const state of ['ready', 'starting', 'restarting', 'maintenance', 'exited', 'error', 'environment-required']) {
    const b = await browser(state);
    check(b.w.S.bridgeState === state, `refresh independently restores ${state}`);
    check(b.w.el.input.disabled === !['ready', 'maintenance'].includes(state), `composer follows authoritative ${state}, not piRunning`);
    b.w.events.onopen();
    check(state === 'ready' ? b.w.el.connText.textContent === '已连接' : b.w.el.connText.textContent !== '已连接', `SSE open does not invent ready during ${state}`);
    b.dom.window.close();
  }
  {
    const { w, dom } = await browser('ready');
    const generation = w.S.workspaceGeneration;
    const ready = { type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true,
      bridgeInstance: 'fixture-server-1', bridgeRun: 5, bridgeRevision: 10 };
    const tools = [
      ['browser_navigate', w.browserObservation], ['mcp__fixture__read', w.snapshotMcpObservation],
      ['web_search', w.webObservation], ['memory_search', w.memoryObservation],
      ['subagent', w.subagentObservation], ['gui_browser_status', w.guiBrowserObservation],
    ];
    const observed = () => tools.filter(([, read]) => read()?.any).map(([name]) => name);
    function emitTools(runtimeId, replay = false) {
      for (const [toolName] of tools) {
        w.events.emit({ type: 'tool_execution_start', toolName, toolCallId: runtimeId + toolName,
          ...(replay ? { _replay: true, _seq: w.S.seq + 1 } : {}),
          bridgeRun: 5, legacyOwner: { runtimeId, runtimeGeneration: '5' } });
      }
    }
    try {
      emitTools(ready.bridgeInstance);
      w.events.emit(ready);
      check(observed().length === tools.length, 'duplicate ready keeps all current tool observations');
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-2', bridgeRevision: 1 });
      check(w.S.workspaceGeneration === generation && w.S.bridgeRun === 5 && w.S.bridgeInstance === 'fixture-server-2',
        'replacement backend can become ready without starting or a generation/run change');
      const retained = observed();
      check(!retained.length && w.guiBrowserObservation() === null,
        'replacement ready clears old tool observations' + (retained.length ? ': ' + retained.join(', ') : ''));
      emitTools(ready.bridgeInstance);
      check(!observed().length, 'late tools from retired Classic owner cannot repopulate observations');
      w.events.emit({ type: 'tool_execution_end', toolName: 'browser_navigate', bridgeRun: 5,
        bridgeInstance: ready.bridgeInstance, toolCallId: 'late-browser' });
      check(!w.browserObservation().any, 'explicit old bridge identity cannot repopulate Browser observations');
      const late = { type: 'tool_execution_update', bridgeRun: 5, legacyOwner: { runtimeId: ready.bridgeInstance } };
      w.observeMcpEvent({ ...late, toolName: 'mcp__fixture__read' });
      w.observeGuiBrowserEvent({ ...late, toolName: 'gui_browser_status' });
      check(!w.snapshotMcpObservation().any && w.guiBrowserObservation() === null,
        'observers independently reject late updates outside the SSE entry guard');
      emitTools('fixture-server-2');
      check(observed().length === tools.length, 'replacement backend can record its own tool observations');
      w.events.onerror();
      w.events.onopen();
      w.events.emit({ type: 'tool_execution_start', toolName: 'mcp__replacement__read', toolCallId: 'new-mcp',
        _replay: true, _seq: w.S.seq + 1, bridgeRun: 5, legacyOwner: { runtimeId: 'fixture-server-3', runtimeGeneration: '5' } });
      check(w.snapshotMcpObservation().names.join() === 'mcp__fixture', 'pending replay never changes active observations');
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-3' });
      check(w.snapshotMcpObservation().names.join() === 'mcp__replacement' && !w.browserObservation().any,
        'replacement snapshot promotes matching replay and retires previous observations');
      emitTools('fixture-server-2', true);
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-3' });
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-2' });
      check(!observed().length, 'a mismatched replay is discarded and cannot revive at a later snapshot');
      emitTools('fixture-server-4', true);
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-4' });
      check(observed().length === tools.length, 'all six features keep confirmed replay on a replacement backend');
      w.S.seq = 100;
      w.events.emit({ type: 'tool_execution_end', toolName: 'mcp__newrun__read', bridgeRun: 5,
        _replay: true, _seq: 1, legacyOwner: { runtimeId: 'fixture-server-5', runtimeGeneration: '5' } });
      check(w.S.seq === 100 && w.snapshotMcpObservation().names.join() === 'mcp__fixture',
        'new instance replay leaves current sequence and observations untouched');
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-5' });
      check(w.snapshotMcpObservation().names.join() === 'mcp__newrun' && w.S.seq === 0,
        'restarted sequence can contribute tool observations without replaying duplicate messages');
      emitTools('fixture-server-6', true);
      w.events.onerror();
      w.events.onopen();
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-6' });
      check(!observed().length, 'an interrupted replay cannot cross SSE connections');
      emitTools('fixture-server-7', true);
      w.events.emit({ ...ready, bridgeInstance: 'fixture-server-7', bridgeRun: 6 });
      check(!observed().length, 'matching instance with a different run discards pending replay');
    } finally {
      await new Promise(r => setImmediate(r));
      dom.window.close();
    }
  }
  {
    // The first SSE connection may precede any usable /api/status response.
    const { w, dom } = await browser(null);
    try {
      w.events.onopen();
      w.events.emit({ type: 'tool_execution_start', toolName: 'browser_navigate', toolCallId: 'first-browser',
        _seq: 1, _replay: true, bridgeRun: 5, legacyOwner: { runtimeId: 'first', runtimeGeneration: '5' } });
      check(!w.browserObservation().any, 'first replay awaits an authoritative backend instance');
      w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true,
        bridgeInstance: 'first', bridgeRun: 5, bridgeRevision: 1 });
      check(w.browserObservation().names.join() === 'browser_navigate', 'first snapshot preserves matching tool replay');
    } finally {
      await new Promise(r => setImmediate(r));
      dom.window.close();
    }
  }
  const b = await browser('ready');
  check(b.w.el.input.placeholder !== '等待 pi 就绪…', 'fresh ready Browser needs no historical ready');
  const stateEvent = sanitizeModelEvent({ type: 'response', command: 'get_state', success: true,
    bridgeInstance: 'fixture-server-1', bridgeRun: 5, cwd: 'C:\\fixture',
    data: { sessionId: 'fixture-session', sessionFile, model: null } });
  b.w.events.emit(stateEvent);
  check(b.w.S.state?.sessionId === 'fixture-session' && !JSON.stringify(b.w.S.state).includes(privateLabel), 'Classic Renderer receives session identity without its private directory');
  b.w.events.emit({ ...stateEvent, bridgeRun: 4, data: { ...stateEvent.data, sessionId: 'old-session' } });
  check(b.w.S.state?.sessionId === 'fixture-session', 'late state from a retired bridge run cannot replace the current session');
  const d = b.w.document, bell = d.getElementById('sidebarNotifications'), home = d.getElementById('sidebarNoticeHome');
  bell.getBoundingClientRect = () => ({ left: 80, right: 108, top: 500, bottom: 528 });
  check(bell.parentElement.classList.contains('sidebar-preferences') && !bell.hidden && !bell.parentElement.contains(b.w.el.connText), 'bell replaces the connection label and is present with zero notifications');
  const beforeOpen = b.calls.length;
  bell.click();
  const panel = d.getElementById(bell.getAttribute('aria-controls'));
  check(b.calls.length === beforeOpen && !panel.querySelector('[aria-live], [role="alert"], button, a'), 'opening the inbox only reads existing state and does not replay feedback or offer commands');
  check(panel.matches('[data-material="glass"][data-material-kind="composer"]'), 'the notification panel uses the input material without becoming an input');
  const list = d.getElementById('sidebarNoticeList'), empty = d.getElementById('sidebarNoticeEmpty');
  check(panel && !panel.contains(b.w.el.connText) && !panel.contains(b.w.el.footName) && d.activeElement === panel, 'focused application inbox contains neither the active connection nor the session name');
  check(panel.textContent.replace(/\s/g, '') === '通知暂无通知' && !empty.hidden && list.hidden, 'healthy application has a two-line empty state');
  b.w.handleExtensionNotification({ message: '<b>fixture</b>', notifyType: 'warning', bridgeRun: 5 });
  const diagnostics = d.createElement('div');
  b.w.renderExtensionNotices(diagnostics);
  check(diagnostics.querySelector('.extension-notice')?.textContent === '<b>fixture</b>' && !diagnostics.querySelector('b') && !panel.textContent.includes('fixture') && !empty.hidden, 'run-specific inert text stays in extension diagnostics, not the global inbox');
  panel.dispatchEvent(new b.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check(bell.getAttribute('aria-expanded') === 'false' && d.activeElement === bell && home.contains(b.w.el.connText) && !d.querySelector('.sidebar-notice-panel'), 'Escape restores focus and preserves the live connection projection');
  check(!b.calls.slice(beforeOpen).some(([, opts]) => opts.method === 'POST' && !String(opts.body).includes('ui.notification')), 'reading notices issues no preference or command write');
  const commands = () => b.calls.filter(([u]) => u === '/api/command').length;
  const before = commands(); b.w.el.input.value = '正在输入的草稿';
  b.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true, bridgeRun: 5, bridgeRevision: 10 });
  check(commands() === before && b.w.el.input.value === '正在输入的草稿', 'duplicate ready does not reboot or overwrite draft');
  b.w.events.emit({ type: 'bridge_status', state: 'exited', bridgeRun: 4, bridgeRevision: 9 });
  check(b.w.S.bridgeState === 'ready', 'stale run rejected');
  b.w.events.emit({ type: 'bridge_status', state: 'exited', bridgeRun: 5, bridgeRevision: 9 });
  check(b.w.S.bridgeState === 'ready', 'stale same-run revision rejected');
  b.w.events.emit({ type: 'bridge_status', state: 'exited', bridgeRun: 5, _replay: true });
  check(b.w.S.bridgeState === 'ready', 'historical lifecycle never overwrites status');
  b.w.events.onerror();
  check(b.w.S.bridgeState === 'ready' && b.w.S.transportOnline === false && b.w.el.connText.textContent.includes('后端连接断开'), 'transport loss preserves Pi lifecycle');
  check(bell.hasAttribute('data-connection-issue') && bell.getAttribute('aria-label').includes('连接断开'), 'offline bell signals transport loss without inventing an unread count');
  b.w.events.onopen(); b.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeRun: 5, bridgeRevision: 10 });
  check(b.w.el.connText.textContent === '已连接' && commands() === before, 'reconnect restores ready idempotently');
  b.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true, bridgeInstance: 'fixture-server-2', bridgeRun: 1, bridgeRevision: 2 });
  check(b.w.S.bridgeRun === 1 && commands() > before, 'new backend instance accepts reset counters and boots once');
  b.w.events.emit({ type: 'bridge_status', state: 'exited', bridgeInstance: 'fixture-server-1', bridgeRun: 6, bridgeRevision: 12 });
  check(b.w.S.bridgeState === 'ready' && b.w.S.bridgeInstance === 'fixture-server-2', 'old instance live event cannot revive previous epoch');
  bell.click();
  b.w.handleExtensionNotification({ message: 'old instance', bridgeInstance: 'fixture-server-2', bridgeRun: 1 });
  check(b.w.extensionNotices().some(item => item.text === 'old instance') && !empty.hidden, 'current run notice reaches only its own diagnostics');
  b.w.renderExtensionNotices(diagnostics);
  d.addEventListener('pi-gui:extension-notices', () => b.w.renderExtensionNotices(diagnostics), { once: true });
  b.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'starting', cwd: 'C:\\fixture', hasProject: true, bridgeInstance: 'fixture-server-3', bridgeRun: 1, bridgeRevision: 1 });
  check(diagnostics.hidden && !diagnostics.textContent, 'an open diagnostics view clears on the authoritative snapshot even before another extension event');
  b.w.handleExtensionNotification({ message: 'late previous instance', bridgeInstance: 'fixture-server-2', bridgeRun: 1 });
  check(!b.w.extensionNotices().length && !empty.hidden && list.hidden, 'a replacement backend reusing the run number clears run diagnostics and rejects late old events without notifying globally');
  b.w.events.onerror(); const firstRow = list.firstElementChild;
  b.w.events.onerror();
  check(!list.hidden && empty.hidden && list.children.length === 1 && list.firstElementChild === firstRow && list.textContent === '与 Pi GUI 后端连接断开', 'repeat transport failures project one stable global row');
  d.dispatchEvent(new b.w.CustomEvent('pi-gui:workspace-view', { detail: { view: 'runtime' } }));
  check(!d.querySelector('.sidebar-notice-panel') && bell.hasAttribute('data-has-notices'), 'changing view closes the popup, not application alerts');
  bell.click();
  check(list.textContent === '与 Pi GUI 后端连接断开' && !list.hidden && empty.hidden, 'the same global alert is readable after a view change');
  b.w.events.onopen();
  check(!empty.hidden && list.hidden && !bell.hasAttribute('data-connection-issue'), 'recovery withdraws the application alert without leaving stale text');
  await new Promise(r => setTimeout(r, 20));
  b.dom.window.close();
  {
    const active = await browser('ready', { status: { classicRunActive: true, legacyOwner: owner } });
    active.w.events.emit({ type: 'agent_start', bridgeRun: 5, _seq: 1, legacyOwner: owner });
    check(active.w.S.streaming, 'active Classic execution starts its timer');
    active.w.onToolStart({ type: 'tool_execution_start', toolCallId: 'synthetic-read',
      toolName: 'read', args: { path: 'fixture.txt' } });
    const tool = active.w.S.tools.get('synthetic-read');
    check(tool?.node.dataset.status === 'running', 'Classic fixture initially presents the active tool as live');
    active.w.el.input.value = 'keep this draft';
    active.w.el.input.dispatchEvent(new active.w.Event('input', { bubbles: true }));
    const commandCount = () => active.calls.filter(([url]) => url === '/api/command').length;
    const beforeDisconnect = commandCount();
    const beforeOffline = active.w.events;
    let online = false;
    Object.defineProperty(active.w.navigator, 'onLine', { get: () => online });
    active.w.dispatchEvent(new active.w.Event('offline')); // Existing SSE may not emit error.
    check(beforeOffline.closed === true, 'browser offline explicitly retires an SSE socket kept open by Chromium');
    beforeOffline.onopen?.();
    beforeOffline.emit({ type: 'bridge_snapshot', bridgeState: 'exited', bridgeRun: 5, bridgeRevision: 11 });
    check(active.w.S.bridgeState === 'ready' && active.w.S.transportOnline === false,
      'late open and frames from the retired socket cannot reconcile state');
    check(active.w.S.streaming && active.w.el.input.value === 'keep this draft'
      && active.w.el.btnSend.disabled && active.w.el.btnStop.disabled
      && active.w.document.querySelector('#stageNotice')?.textContent.includes('执行状态未知'),
    'Classic transport loss keeps the draft, locks send and stop, and reports unknown execution');
    active.w.el.btnSend.click(); active.w.el.btnStop.click();
    check(commandCount() === beforeDisconnect, 'Classic direct submit and stop handlers cannot write while disconnected');
    const frozenAt = active.w.S.transportFrozenAt;
    check(Number.isFinite(frozenAt), 'Classic live timing records a finite transport cutoff');
    const frozenDuration = tool.node._tlEntry.durationMs;
    check(tool.node.dataset.status === 'unknown' && tool.entry.status === 'running'
      && frozenDuration === Math.max(0, frozenAt - tool.entry.startedAt),
    'Classic tool projection freezes elapsed time without settling the underlying tool');
    online = true;
    active.w.dispatchEvent(new active.w.Event('online'));
    check(active.w.events !== beforeOffline && active.w.el.btnSend.disabled && active.w.el.btnStop.disabled
      && active.w.S.transportFrozenAt === frozenAt && tool.node._tlEntry.durationMs === frozenDuration,
    'browser online does not create a second stream, unlock, or thaw execution');
    const next = active.w.events;
    active.w.dispatchEvent(new active.w.Event('online'));
    check(next === active.w.events, 'duplicate browser online does not replace the new stream');
    next.onopen();
    await new Promise(resolve => setImmediate(resolve));
    active.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true,
      bridgeInstance: 'fixture-server-1', bridgeRun: 5, bridgeRevision: 11, classicRunActive: true, legacyOwner: owner });
    check(active.w.S.streaming && !active.w.document.querySelector('#stageNotice')?.textContent.includes('执行状态未知'),
      'authoritative live snapshot clears uncertainty and keeps the active Classic timer running');
    active.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true,
      bridgeInstance: 'fixture-server-1', bridgeRun: 5, bridgeRevision: 12, classicRunActive: false, legacyOwner: owner });
    check(!active.w.S.streaming && active.w.document.querySelector('#stageNotice')?.textContent.includes('执行状态未同步'),
      'authoritative idle snapshot ends a stale Classic run without inventing an interruption result');
    await new Promise(resolve => setImmediate(resolve));
    active.dom.window.close();
  }
  {
    const active = await browser('ready', { status: { classicRunActive: false, legacyOwner: owner } });
    const { w } = active;
    try {
      w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeInstance: 'fixture-server-1',
        bridgeRun: 5, bridgeRevision: 11, classicRunActive: true });
      check(w.S.streaming, 'same-generation reconnect restores an active turn when its start was missed');
      w.events.emit({ type: 'extension_ui_request', id: 'pending-before-restart', method: 'confirm',
        title: 'Confirm tool execution', bridgeRun: 5, _seq: 10, legacyOwner: owner });
      check(w.approvalSnapshot().pending.length === 1, 'fixture has a live confirmation before replacement');
      w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeInstance: 'replacement-backend',
        bridgeRun: 5, bridgeRevision: 1, classicRunActive: false });
      check(!w.S.streaming && w.approvalSnapshot().pending.length === 0, 'same counter in a new backend expires the previous confirmation');
      w.events.emit({ type: 'extension_ui_request', id: 'pending-before-restart', method: 'confirm',
        title: 'Replacement request', bridgeRun: 5, _seq: 1 });
      check(w.approvalSnapshot().pending.length === 1, 'the replacement backend can reuse the expired request ID');
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      active.dom.window.close();
    }
  }
  {
    const active = await browser('ready', { status: { classicRunActive: true, legacyOwner: owner } });
    const { w } = active;
    w.events.emit({ type: 'agent_start', bridgeRun: 5, _seq: 1, legacyOwner: owner });
    w.events.onerror();
    w.events.onopen();
    await new Promise(resolve => setImmediate(resolve));
    const commands = active.calls.filter(([url]) => url === '/api/command').map(([, opts]) => JSON.parse(opts.body));
    const stateCommand = [...commands].reverse().find(command => command.type === 'get_state');
    check(Boolean(stateCommand), 'reconnect starts a bounded state read before replay settlement');
    bootFrame(w, { type: 'response', command: 'get_state', success: true,
      data: { sessionId: owner.sessionId, isStreaming: true }, id: stateCommand.id }, false);
    await new Promise(resolve => setImmediate(resolve));
    bootFrame(w, { type: 'agent_settled', aborted: false }, true);
    w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeInstance: 'fixture-server-1',
      bridgeRun: 5, bridgeRevision: 11, classicRunActive: false });
    const notice = w.document.querySelector('#stageNotice');
    check(!w.S.streaming && (notice.hidden || !/执行状态未知|执行状态未同步/.test(notice.textContent)),
      'replayed settlement resolves uncertainty before the idle snapshot');
    await new Promise(resolve => setImmediate(resolve));
    active.dom.window.close();
  }
  {
    const active = await browser('ready', { status: { classicRunActive: true, legacyOwner: owner } });
    const { w } = active;
    try {
      w.events.emit({ type: 'agent_start', bridgeRun: 5, _seq: 1, legacyOwner: owner });
      w.events.onerror();
      w.events.onopen();
      await new Promise(resolve => setImmediate(resolve));
      w.events.emit({ type: 'agent_settled', bridgeRun: 5, _seq: 2, _replay: true,
        legacyOwner: { ...owner, sessionId: 'foreign-session' },
        executionClassic: { ...currentBranch, sessionId: 'foreign-session' } });
      check(w.S.streaming && w.document.querySelector('#stageNotice')?.textContent.includes('执行状态未知'),
        'foreign replayed settlement cannot clear the current execution uncertainty');
    } finally {
      await new Promise(resolve => setImmediate(resolve));
      active.dom.window.close();
    }
  }
  {
    const active = await browser('ready', { status: { classicRunActive: true, legacyOwner: owner } });
    active.w.events.emit({ type: 'agent_start', bridgeRun: 5, _seq: 1, legacyOwner: owner });
    active.w.events.emit({ type: 'bridge_snapshot', bridgeState: 'ready', cwd: 'C:\\fixture', hasProject: true,
      bridgeInstance: 'fixture-server-2', bridgeRun: 1, bridgeRevision: 1, classicRunActive: false });
    check(!active.w.S.streaming && active.w.document.querySelector('#stageNotice')?.textContent.includes('执行已中断'),
      'replacement backend confirms the prior Classic execution was interrupted');
    await new Promise(resolve => setImmediate(resolve));
    active.dom.window.close();
  }
  const delayedBrowser = await browser('starting');
  const initialReads = delayedBrowser.calls.filter(([u]) => u === '/api/status').length;
  delayedBrowser.advanceRecovery(10000); await new Promise(r => setTimeout(r, 20));
  check(delayedBrowser.calls.filter(([u]) => u === '/api/status').length === initialReads + 1, 'first recovery deadline performs one status probe');
  check(delayedBrowser.w.document.querySelector('#stageNotice').textContent.includes('Pi 状态同步时间过长'), 'overdue notice is visible in real Renderer state machine');
  const buttons = [...delayedBrowser.w.document.querySelectorAll('#stageNotice button')];
  /* 先验证「重启 Pi」仍走确认框。重新同步成功后 notice 会正确消失，
   * 那时按钮已经脱离 DOM —— 脱离节点的点击不再执行（UI-4C）。
   * 所以必须在同步成功之前点，否则测到的是过期引用。 */
  buttons.find(e => e.textContent === '重启 Pi').click();
  check(!delayedBrowser.w.document.querySelector('#confirmLayer').hidden && !delayedBrowser.calls.some(([u]) => u === '/api/restart'), 'recovery restart uses existing confirmed restartPi');
  [...delayedBrowser.w.document.querySelectorAll('#confirmCard .modal-actions .btn')].find(e => e.textContent === '取消')?.click();
  const readBefore = delayedBrowser.calls.filter(([u]) => u === '/api/status').length;
  delayedBrowser.setStatus({ bridgeState: 'ready', bridgeRevision: 11 });
  buttons.find(e => e.textContent === '重新同步状态').click(); await new Promise(r => setTimeout(r, 20));
  check(delayedBrowser.w.S.bridgeState === 'ready' && delayedBrowser.calls.filter(([u]) => u === '/api/status').length === readBefore + 1 && !delayedBrowser.calls.some(([u]) => u === '/api/restart'), 'resync button restores ready without restart');
  delayedBrowser.dom.window.close();
  const { createBridgeRecovery } = await import('../public/bridge-recovery.js');
  let status = { state: 'ready', hasProject: true, bridgeRun: 2 }, reads = 0, reconciled, delayed = false;
  const jobs = new Map(); let id = 0;
  const recovery = createBridgeRecovery({ readStatus: async () => { reads++; return status; }, reconcile: s => { reconciled = s; recovery.observe(s); }, overdue: v => { delayed = v; }, schedule: fn => { jobs.set(++id, fn); return id; }, cancel: i => jobs.delete(i) });
  recovery.observe({ state: 'starting', hasProject: true, bridgeRun: 2 });
  recovery.observe({ state: 'starting', hasProject: true, bridgeRun: 2 });
  check(jobs.size === 2, 'duplicates do not extend watchdog or add polling');
  [...jobs.values()][0](); await new Promise(r => setImmediate(r));
  check(reads === 1 && reconciled.state === 'ready' && !delayed && jobs.size === 0, 'watchdog status ready self-heals without restart');
  status = { state: 'starting', hasProject: true, bridgeRun: 3 }; recovery.observe(status);
  const callbacks = [...jobs.values()]; callbacks[0](); await new Promise(r => setImmediate(r)); callbacks[1](); await new Promise(r => setImmediate(r));
  check(reads === 3 && reconciled.state === 'starting' && delayed, 'two bounded probes never fake ready');
  await recovery.probe(); check(reads === 4, 'manual resync only reads status'); recovery.dispose();
  console.log(`${n}/${n} bridge-state-recovery passed`);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
