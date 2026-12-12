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
  const rpc = createRpcBridge({ runtime: { getCurrentCwd: () => cwd, isShuttingDown: () => shutdown },
    publish: e => events.push(e), piBin: 'fixture-pi', isWin: false, hasRuntimeDependencies: () => dependencies,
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
  check(rpc.getState().bridgeState === 'starting', 'shell spawn and PID do not prove Pi ready');
  child.stdout.emit('data', JSON.stringify({ type: 'response', id: child.command.id, command: 'get_state', success: true, data: { sessionId: 'fixture' } }) + '\n');
  await new Promise(r => setImmediate(r));
  check(rpc.getState().bridgeState === 'ready', 'private RPC handshake proves ready');
  check(!events.some(e => e.type === 'response'), 'internal handshake never enters Renderer stream');
  const bus = createEventBus({ getBridgeSnapshot: () => rpc.getState() });
  bus.publish(events.at(-1));
  for (let i = 0; i < 805; i++) bus.publish({ type: 'fixture_event', i });
  check(!bus.backlog().some(e => e.state === 'ready'), 'original ready evicted from bounded backlog');
  for (const [command, success] of [['get_state', true], ['get_session_stats', true], ['set_session_name', false]]) {
    bus.publish(sanitizeModelEvent({ type: 'response', command, success, bridgeRun: rpc.getState().bridgeRun,
      data: { sessionId: 'fixture-session', sessionFile }, error: success ? undefined : sessionFile }));
  }
  const req = new EventEmitter(), frames = [];
  bus.subscribe(req, { writeHead() {}, write(s) { if (s.startsWith('data:')) frames.push(JSON.parse(s.slice(6))); }, end() {} });
  check(frames.at(-1).type === 'bridge_snapshot' && frames.at(-1).bridgeState === 'ready', 'fresh SSE gets current ready after replay');
  check(frames.length === 801 && !('_seq' in frames.at(-1)), 'snapshot is not a historical business event');
  req.emit('close'); bus.closeAll();
  const replayed = frames.filter(e => e.type === 'response');
  check(replayed.length === 3 && replayed.every(e => e._replay) && !JSON.stringify(replayed).includes(privateLabel), 'SSE reconnect replays only projected session data and safe errors');
  check(!events.some(e => e.type === 'bridge_status' && Object.hasOwn(e, 'args'))
    && !Object.hasOwn(frames.at(-1), 'args'), 'F-16 bridge status and reconnection snapshot omit launch argv');
  rpc.restart();
  check(rpc.getState().piRunning && rpc.getState().bridgeState === 'restarting', 'child presence during restart does not mean ready');
  shutdown = true; child.emit('exit', 0, null);
  check(rpc.getState().bridgeState === 'exited', 'exited snapshot survives refresh');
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
  function outputFixture(limit) {
    let worker, stopped = 0;
    const observed = [], bridge = createRpcBridge({ runtime: { getCurrentCwd: () => 'fixture', isShuttingDown: () => false },
      publish: e => observed.push(e), piBin: 'fixture', isWin: false, autoRestart: false,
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
  async function browser(state) {
    const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://fixture', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window, calls = [], recoveryTimers = [];
    const nativeTimer = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...args) => {
      if (ms === 10000 || ms === 20000) { recoveryTimers.push(fn); return nativeTimer(() => {}, 60000); }
      return nativeTimer(fn, ms, ...args);
    };
    let current = { ok: true, cwd: 'C:\\fixture', hasProject: true, bridgeInstance: 'fixture-server-1', bridgeRun: 5, bridgeRevision: 10,
      bridgeState: state, piRunning: true, maintenance: state === 'maintenance' ? { reason: 'pi-update' } : null,
      bridgeError: state === 'error' ? 'safe launch failure' : '', bridgeHint: 'safe hint' };
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.EventSource = class { constructor() { w.events = this; } close() {} emit(e) { this.onmessage({ data: JSON.stringify(e) }); } };
    w.fetch = async (url, opts = {}) => {
      calls.push([String(url), opts]);
      let value = { ok: true };
      if (url === '/api/status') value = state === null ? { ok: false } : current;
      else if (url === '/api/projects') value = { ok: true, active: current.cwd, items: [] };
      else if (url === '/api/sessions') value.sessions = [];
      else if (url === '/api/provider-auth') value = { ok: true, capability: {}, providers: [], sync: {} };
      return { ok: true, json: async () => value };
    };
    w.eval(app); await new Promise(r => setTimeout(r, 20));
    return { dom, w, calls, recoveryTimers, setStatus: x => { current = { ...current, ...x }; } };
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
  const delayedBrowser = await browser('starting');
  delayedBrowser.recoveryTimers[0](); await new Promise(r => setTimeout(r, 20));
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
