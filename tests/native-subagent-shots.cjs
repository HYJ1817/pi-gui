/* Production app/Classic/Runtime renderer + offline HTTP/SSE fixtures.
 * Actual Chromium/CDP keyboard/pointer/screenshots; every write stays in TEMP.
 * node tests/native-subagent-shots.cjs — no Pi/model/network downloads. */
'use strict';
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = n => '10000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const chromePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-subagent-ui-'));
let browser, harness, socket, sseServer, browserVersion, projectTask, timelineFromMessages, sourceDigestsAtStart;
let fixtureCount = 6, revision = 1, historyUnavailable = false, cancelFailure = false, queryFailure = false, holdHistory = false, holdQuery = false;
let cleanupVisual = null;
let holdChildHistory = false, childHistoryUnavailable = false, holdConversation = false, holdSend = false, failSend = false;
let sseConnections = 0, snapshotFirst = 'running', coverageGroup = 'retained-list-and-regressions';
const heldHistory = [], heldQueries = [], heldChildHistory = [], heldConversations = [], heldSends = [];
const childItems = new Map(), childTasks = new Map(), conversationStatuses = new Map(), continuations = new Map();
const clients = new Set(), calls = [], checks = [], screenshots = [], metrics = [], errors = [], fixtureViolations = [];
const check = (name, ok, detail = null) => { checks.push({ name, group: coverageGroup, pass: Boolean(ok), detail }); if (!ok) console.error('FAIL ' + name, detail); };
const runtimeId = id(800);
const runtimeOwner = { backendInstance: 'native-fixture', projectId: 'fixture', repoId: 'fixture', workspaceId: 'fixture', workspaceEpoch: 'e1', conversationId: runtimeId, runtimeId: 'r1', runtimeGeneration: 1, sessionId: 'native-runtime' };
const runtimeItem = { conversationId: runtimeId, owner: runtimeOwner, nativeSessionId: 'native-runtime', revision: 1, lifecycle: 'ready', activity: 'idle', title: '原生子代理 Runtime 父会话', workspace: { projectId: 'fixture', workspaceId: 'fixture', workspaceEpoch: 'e1', cwd: 'C:/fixture' } };
const parent = mode => mode === 'runtime' ? { kind: 'runtime', conversationId: runtimeId } : { kind: 'classic', nativeSessionId: 'native-parent' };
const rootFor = mode => mode === 'runtime' ? '#runtimeView .native-subagent-tasks' : '.thread .native-subagent-tasks';
const childFor = task => `.subagent-conversation-surface:not([hidden]) .runtime-conversation[data-channel="subagent"][data-conversation-id="${task.childConversationId}"]`;
const childTabFor = task => `.work-surface-tab[data-surface="subagent-chat:${task.childConversationId}"]`;
const baseHistory = () => [
  { role: 'user', content: '只读审查任务：检查取消与会话边界。', timestamp: 1000 },
  { role: 'assistant', content: [{ type: 'thinking', thinking: '先核对现有状态所有者，再读取受信协议。' },
    { type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'SYNTHETIC_TOOL_ARGS_MUST_NOT_RENDER' } }], timestamp: 1100 },
  { role: 'toolResult', toolCallId: 'read-1', toolName: 'read', content: [{ type: 'text', text: 'SYNTHETIC_TOOL_OUTPUT_MUST_NOT_RENDER' }], isError: false, timestamp: 1220 },
  { role: 'assistant', content: [{ type: 'text', text: '## 核对结果\n\n- 父会话继续运行。\n- 仅取消所选任务。\n\n```js\nconst result = { safe: true };\n```\n\n<img src=x onerror="window.BAD=true">' }], timestamp: 1300 },
];
function rememberChild(task, source) {
  childTasks.set(task.taskId, { task, parent: { ...source } });
  if (!childItems.has(task.childConversationId)) childItems.set(task.childConversationId, {
    conversationId: task.childConversationId, title: task.name, nativeSessionId: 'native-' + task.childConversationId,
    workspace: { ...runtimeItem.workspace }, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1,
    createdAt: '2026-12-01T00:00:00.000Z', error: null, focused: false,
  });
  return task;
}
function conversationStatus(taskId) {
  if (conversationStatuses.has(taskId)) return conversationStatuses.get(taskId);
  const task = childTasks.get(taskId)?.task;
  if (!task) return { ok: false, code: 'task_not_found' };
  const terminal = ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.state);
  const state = terminal ? task.cleanup === 'confirmed' ? 'idle' : 'cleanup_pending' : 'task_running';
  return { ok: true, version: 1, taskId, conversationId: task.childConversationId, state, canSend: state === 'idle', canStop: false, attemptId: null };
}
function setConversationStatus(task, state, attemptId = null) {
  const status = { ok: true, version: 1, taskId: task.taskId, conversationId: task.childConversationId, state,
    canSend: state === 'idle', canStop: ['accepted', 'preparing', 'starting', 'running', 'stopping'].includes(state), attemptId };
  conversationStatuses.set(task.taskId, status); return status;
}
function childHistory(conversationId) {
  const item = childItems.get(conversationId);
  if (!item) return { ok: false, code: 'history_unavailable' };
  const messages = [...baseHistory(), ...(continuations.get(conversationId) || [])];
  const projected = timelineFromMessages(messages);
  // The wire locator is the backend-proven stable identity from the child
  // registry fixture, exactly as the conversation UI contract requires.
  return { ok: true, sessionId: item.nativeSessionId, locator: { projectId: item.workspace.projectId,
    workspaceId: item.workspace.workspaceId, workspaceEpoch: item.workspace.workspaceEpoch,
    conversationId: item.conversationId, nativeSessionId: item.nativeSessionId },
    messages: messages.filter(m => m.role === 'user' || m.role === 'assistant').map(m => ({ role: m.role, text: typeof m.content === 'string' ? m.content : m.content.filter(p => p.type === 'text').map(p => p.text).join('\n') })),
    execution: { timeline: projected.blocks, truncated: projected.truncated }, truncated: projected.truncated };
}
function tasks(source) {
  const lateOffsets = { 'native-late-pinned-success': 30000, 'native-late-reading-success': 40000, 'native-late-pinned-failure': 50000, 'native-late-reading-failure': 60000, 'native-cleanup-visual': 70000 };
  const offset = source?.kind === 'runtime' ? 10000 : source?.nativeSessionId === 'native-paging' ? 20000 : lateOffsets[source?.nativeSessionId] || 0;
  // The actual backend projection, not an independently invented wire schema.
  return Array.from({ length: fixtureCount }, (_, i) => projectTask({ taskId: id(offset + i + 1), rootJobId: id(offset + 900), childConversationId: id(offset + 200 + i), parentTaskId: null,
    revision, name: ['检查原生子代理的工作区与权限边界，核对非常长的中文任务名称', 'ReviewLongEnglishModuleNamesAndIndependentCancellationBoundaryWithoutChangingParent', '回归既有时间线与外部扩展', 'Verify model selection and startup readiness', '取消中的独立任务', '恢复来源不确定的历史任务'][i % 6],
    task: '核对现有模块的事实与调用边界。Read the current implementation without changing user data.',
    state: i === 0 ? snapshotFirst : ['running', 'completed', 'failed', 'cancelled', 'cancelling', 'interrupted'][i % 6],
    errorCode: i === 2 ? 'child_rate_limited' : null,
    actualModel: { provider: 'fixture-provider', modelId: 'long-actual-model-selection-for-Chinese-and-English-layout' }, requestedModel: null,
    result: i % 6 === 1 ? { summary: '已核对模型与隔离边界；完整过程包含多页安全执行记录。', truncated: true } : null,
    cleanup: source?.nativeSessionId === 'native-cleanup-visual' && i === 1 ? cleanupVisual : i % 6 >= 4 ? 'unknown' : 'confirmed', recoveryRequired: i % 6 === 5,
    // Synthetic execution facts pass through the actual backend allowlist.
    // Never introduce raw arguments, credentials or token estimates.
    progress: i % 6 === 0 ? { currentTool: 'read', toolCount: 0, turnCount: 2, durationMs: 1200 } : {},
  })).map((task, index) => rememberChild(source?.nativeSessionId === 'native-cleanup-visual' && index === 1
    ? { ...task, canCancel: cleanupVisual !== 'confirmed' } : task, source));
}
const emit = frame => { for (const client of clients) client.write('data: ' + JSON.stringify(frame) + '\n\n'); };
const nativeFrame = (task, source) => ({ type: 'subagent_task', version: 1, origin: 'app_owned', parent: source, rootJobId: task.rootJobId, taskId: task.taskId, revision: task.revision, task });
const evidenceSources = ['public/subagent-model.js', 'public/subagent-tasks.js', 'public/subagent-history.js', 'public/subagent-conversation.js', 'public/subagent-tasks.css', 'public/api.js', 'public/index.html', 'public/tool-view.js', 'public/app.js', 'public/messages.js', 'public/runtime-conversation.js', 'public/runtime-conversation.css', 'public/runtime-timeline.js', 'public/ui/secondary-surface.js', 'public/right-pane.js', 'public/tokens.css', 'public/styles.css', 'public/ui/primitives.css', 'public/ui/surface-materials.css', 'public/ui/modal.js', 'server/subagents/protocol.js', 'tests/native-subagent-ui.cjs', 'tests/native-subagent-conversation-ui.cjs', 'tests/native-subagent-shots.cjs'];
const sourceDigests = () => Object.fromEntries(evidenceSources.map(file => [file, require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex')]));
function saveEvidence() {
  const summary = { sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(), sourceDirty: true,
    sourceDigests: sourceDigests(), sourceDigestsAtStart,
    coverage: { productionEntry: 'Classic/Runtime task details -> restricted right child Surface',
      independentLegacyRenderer: 'Direct module entry only; preserved full readonly Modal matrix, pagination, unavailable, loading and focus contracts',
      matrix: { modes: ['classic', 'runtime'], sizes: [[1320, 820], [700, 600]], themes: ['dark', 'light'], fontScales: [1, 1.5] } },
    browser: browserVersion || chromePath, platform: process.platform, output: OUT, checks: checks.length, passed: checks.filter(c => c.pass).length, failed: checks.filter(c => !c.pass).length,
    screenshots, metrics,
    assertionGroups: checks.reduce((groups, item) => { const group = groups[item.group] ||= { passed: 0, total: 0 }; group.total++; group.passed += Number(item.pass); return groups; }, {}),
    // Persist request structure only. In-memory synthetic bodies are used for
    // routing assertions, never copied into a shareable diagnostics report.
    calls: calls.map(({ route, method, body, hasOwner }) => ({ route, method, hasOwner, keys: Object.keys(body).sort(), parentKeys: body.parent ? Object.keys(body.parent).sort() : [], taskCount: Array.isArray(body.taskIds) ? body.taskIds.length : null, hasCursor: typeof body.cursor === 'string' })),
    sseConnections, fixtureViolations, errors, results: checks, scope: 'Offline production app + HTTP/SSE fixtures; 100/150% product font scaling, not native DPI/browser zoom; no real Pi/model or packaged Electron qualification' };
  fs.writeFileSync(path.join(OUT, 'measurements.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ output: OUT, passed: summary.passed, total: summary.checks, failed: summary.failed, screenshots: screenshots.length, errors: errors.length }));
  if (summary.failed || errors.length) process.exitCode = 1;
}
async function main() {
  console.log('Evidence: ' + OUT);
  sourceDigestsAtStart = sourceDigests();
  if (!chromePath) throw Error('No offline Chromium available');
  ({ projectTask } = await import(pathToFileURL(path.join(ROOT, 'server/subagents/protocol.js')).href));
  ({ timelineFromMessages } = await import(pathToFileURL(path.join(ROOT, 'public/runtime-timeline.js')).href));
  for (const mode of ['classic', 'runtime']) tasks(parent(mode));
  // A real EventSource reconnect triggers production onopen/snapshot recovery.
  sseServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
    res.write('retry: 100\n\n'); sseConnections++; clients.add(res); req.on('close', () => clients.delete(res));
  });
  await new Promise(resolve => sseServer.listen(0, '127.0.0.1', resolve));
  const eventUrl = 'http://127.0.0.1:' + sseServer.address().port + '/events';
  harness = spawn(process.execPath, [path.join(ROOT, 'tests/visual-harness.cjs')], { cwd: OUT, env: { ...process.env, HARNESS_PORT: '0', VISUAL_PUBLIC_ROOT: path.join(ROOT, 'public'), VISUAL_UPLOAD_DIR: path.join(OUT, 'uploads') }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const url = await new Promise((resolve, reject) => { let buf = ''; const timer = setTimeout(() => reject(Error('Harness timeout')), 15000); harness.stdout.on('data', c => { buf += c; const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\//); if (m) { clearTimeout(timer); resolve(m[0]); } }); harness.once('exit', c => reject(Error('Harness exit ' + c))); });
  const profile = path.join(OUT, 'browser'); fs.mkdirSync(profile);
  browser = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-component-update', '--disable-background-networking', '--disable-default-apps', '--metrics-recording-only', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try { const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(p => p.type === 'page'); } catch { await sleep(100); }
  }
  if (!target) throw Error('Chromium CDP unavailable');
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let seq = 0; const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++seq; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
  const fulfill = (requestId, payload) => send('Fetch.fulfillRequest', { requestId, responseCode: payload.ok === false ? 409 : 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(payload)).toString('base64') });
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) { const callback = pending.get(message.id); if (callback) { pending.delete(message.id); message.error ? callback.reject(Error(JSON.stringify(message.error))) : callback.resolve(message.result); } return; }
    if (message.method !== 'Fetch.requestPaused') return;
    void (async () => {
      const { requestId, request } = message.params;
      const requestUrl = new URL(request.url), route = requestUrl.pathname;
      if (route === '/api/events') { await send('Fetch.continueRequest', { requestId, url: eventUrl }); return; }
      const body = JSON.parse(request.postData || '{}');
      const hasOwner = Object.keys(request.headers).some(key => key.toLowerCase() === 'x-pi-gui-owner');
      calls.push({ route, method: request.method, body, hasOwner });
      let payload;
      if (route === '/api/runtime-sessions') {
        if (request.method === 'GET' && !requestUrl.search) payload = { ok: true, backendInstance: 'native-fixture', items: [runtimeItem, ...childItems.values()] };
        else if (request.method === 'GET' && childItems.has(requestUrl.searchParams.get('conversationId'))) {
          const conversationId = requestUrl.searchParams.get('conversationId');
          payload = childHistoryUnavailable ? { ok: false, code: 'history_unavailable' } : childHistory(conversationId);
          if (holdChildHistory) { heldChildHistory.push(() => fulfill(requestId, payload)); return; }
        } else if (request.method === 'GET') payload = { ok: true, sessionId: 'native-runtime',
          locator: { conversationId: runtimeId, projectId: 'fixture', workspaceId: 'fixture', workspaceEpoch: 'e1', nativeSessionId: 'native-runtime' },
          messages: [{ role: 'user', text: '只读父会话历史' }], truncated: false };
        else if (body.action === 'events') payload = { ok: true, owner: runtimeOwner, events: [], cursor: 0, approvals: [] };
        else if (body.action === 'read') payload = { ok: true, data: { messages: [{ role: 'user', content: 'Review independent task boundaries.' }] } };
        else if (['focus', 'blur'].includes(body.action) && body.owner?.conversationId === runtimeId) payload = { ok: true };
        else { fixtureViolations.push({ kind: 'unexpected_runtime_action', action: ['focus', 'blur', 'execution-history', 'command', 'resume', 'restart', 'close', 'process'].includes(body.action) ? body.action : 'unknown', parentTarget: body.owner?.conversationId === runtimeId }); payload = { ok: false, code: 'invalid_request' }; }
      } else if (['/api/subagents/conversation', '/api/subagents/conversation-send', '/api/subagents/conversation-stop'].includes(route)) {
        const operation = route.split('/').at(-1), binding = childTasks.get(body.taskId);
        const expected = operation === 'conversation' ? ['parent', 'taskId'] : operation === 'conversation-send' ? ['message', 'parent', 'requestId', 'taskId'] : ['attemptId', 'parent', 'taskId'];
        const validParent = binding && JSON.stringify(body.parent) === JSON.stringify(binding.parent);
        const validExtra = operation === 'conversation-send' ? typeof body.message === 'string' && body.message.trim() && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)
          : operation === 'conversation-stop' ? body.attemptId === conversationStatus(body.taskId).attemptId && typeof body.attemptId === 'string' : true;
        if (request.method !== 'POST' || Object.keys(body).sort().join(',') !== expected.join(',') || !validParent || !validExtra || hasOwner) {
          fixtureViolations.push('invalid_' + operation); payload = { ok: false, code: 'invalid_request' };
        } else if (operation === 'conversation') {
          payload = conversationStatus(body.taskId);
          if (holdConversation) { heldConversations.push(() => fulfill(requestId, payload)); return; }
        } else if (operation === 'conversation-send') {
          if (failSend) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' }); return; }
          if (conversationStatus(body.taskId).canSend !== true) payload = { ok: false, code: 'conversation_busy' };
          else {
            payload = { ...setConversationStatus(binding.task, 'accepted', body.requestId), accepted: true, requestId: body.requestId };
            if (holdSend) { heldSends.push(() => fulfill(requestId, payload)); return; }
          }
        } else payload = setConversationStatus(binding.task, 'stopping', body.attemptId);
      } else if (route.endsWith('/query')) {
        const start = body.cursor ? Number(body.cursor.slice(1)) : 0, list = tasks(body.parent);
        payload = queryFailure ? { ok: false, code: 'unavailable' } : Array.isArray(body.taskIds)
          ? { version: 1, tasks: list.filter(task => body.taskIds.includes(task.taskId)), cursor: null }
          : { version: 1, tasks: list.slice(start, start + body.limit), cursor: start + body.limit < list.length ? 'p' + (start + body.limit) : null };
        if (holdQuery) { heldQueries.push(() => fulfill(requestId, payload)); return; }
      } else if (route.endsWith('/cancel')) {
        if (body.parent.nativeSessionId === 'native-cleanup-visual') {
          if (body.taskIds.length !== 1 || body.taskIds[0] !== id(70002)) throw Error('wrong cleanup task');
          if (!cancelFailure) cleanupVisual = 'confirmed';
          revision++;
          payload = { version: 1, tasks: [tasks(body.parent)[1]] };
        } else payload = cancelFailure ? { ok: false, code: 'scope_changed' } : { version: 1, tasks: [{ ...tasks(body.parent)[0], revision: ++revision, state: 'cancelling', capabilities: { cancel: false, details: true } }] };
      } else if (route === '/api/subagents/history') {
        // Independent legacy read-only renderer coverage, NOT the task opener.
        const entries = body.cursor ? [{ id: 'entry:4', kind: 'assistant', text: '第二页：核对完成。可用执行记录已经全部读取。', state: 'complete' }]
          : timelineFromMessages(baseHistory()).blocks.map((block, i) => ({ ...block, id: 'entry:' + i }));
        payload = historyUnavailable ? { ok: false, code: 'history_unavailable' } : { ok: true, version: 1, taskId: body.taskId,
          entries, execution: { timeline: entries, truncated: false }, cursor: body.cursor ? null : 'h2', truncated: false };
        if (holdHistory) { heldHistory.push(() => fulfill(requestId, payload)); return; }
      } else { fixtureViolations.push('unknown_route'); payload = { ok: false, code: 'invalid_request' }; }
      await fulfill(requestId, payload);
    })().catch(error => errors.push(error.message));
  };
  const js = async expression => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result?.value; };
  // As in the existing P4-A runner: Enter needs its character; both events need
  // the virtual key. A key label alone did not activate native buttons in Chrome.
  const key = async (value, modifiers = 0) => {
    const vk = { Tab: 9, Enter: 13, Escape: 27, Delete: 46, ' ': 32 }[value];
    const fields = { key: value, code: value === ' ' ? 'Space' : value, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    const text = value === 'Enter' ? '\r' : value === ' ' ? ' ' : '';
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...fields, ...(text ? { text, unmodifiedText: text } : {}) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...fields });
  };
  const screenshot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); const file = path.join(OUT, name + '.png'); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); screenshots.push(file); };
  const fill = async (selector, text) => { await focus(selector); await js(`document.querySelector(${JSON.stringify(selector)}).select()`); await send('Input.insertText', { text }); };
  const waitHeld = async (queue, label) => { for (let i = 0; i < 120 && !queue.length; i++) await sleep(50); if (!queue.length) throw Error(label + ' request was not intercepted'); };
  const waitFor = async expression => { for (let i = 0; i < 120; i++) { if (await js(expression)) return; await sleep(50); } throw Error('Timeout: ' + expression); };
  const focus = selector => js(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.scrollIntoView({block:'center'});n.focus();return document.activeElement===n})()`);
  const pointer = async (selector, type = 'click') => {
    // Expansion and scroll anchoring can move a row under a stationary
    // pointer. Recheck the real hit target after hover, before pressing.
    let point;
    for (let attempt = 0; attempt < 20; attempt++) {
      point = await js(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.scrollIntoView({block:'center',behavior:'instant'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      // Other scenarios intentionally click disabled controls through their
      // hit-test suppression, e.g. a second send while awaiting a receipt.
      if (!selector.endsWith('.native-subagent-details')) break;
      if (await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(document.querySelector(${JSON.stringify(selector)})?.contains(document.elementFromPoint(${point.x},${point.y}))))))`)) break;
      if (attempt === 19) throw Error('Pointer missed ' + selector);
    }
    if (type === 'hover') return;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    if (type !== 'pressed') await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  };
  await send('Page.enable'); await send('Runtime.enable'); browserVersion = await send('Browser.getVersion');
  await send('Fetch.enable', { patterns: ['/api/subagents/*', '/api/events', '/api/runtime-sessions*'].map(route => ({ urlPattern: '*' + route, requestStage: 'Request' })) });
  await send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url }); await waitFor('document.readyState === "complete"'); await sleep(1000);
  await js(`(async()=>{const {S}=await import('/state.js');const m=await import('/messages.js');S.hasProject=true;S.switching=false;S.legacyOwner={sessionId:'native-parent'};m.rebuildFromMessages([{role:'user',content:'请分别核对协议、安全与回归。'},{role:'assistant',content:[{type:'text',text:'将独立检查委派给原生子代理，父会话可继续工作。'}]}],'native-parent');return true;})()`);
  await waitFor('document.querySelectorAll(".thread .tl-native-subagent").length===6');
  await js(`(async()=>{const {seedRuntimeSnapshot,runtimeStore}=await import('/runtime-state.js');const {focusRuntimeById}=await import('/runtime-nav.js');seedRuntimeSnapshot({backendInstance:'native-fixture',items:${JSON.stringify([runtimeItem, ...childItems.values()])}});runtimeStore.history(${JSON.stringify(runtimeId)},[{role:'user',content:'Review independent task boundaries.'},{role:'assistant',content:[{type:'text',text:'Independent native tasks remain attached to this parent.'}]}],${JSON.stringify(runtimeOwner)},0);window.nativeShowRuntime=()=>focusRuntimeById(${JSON.stringify(runtimeId)});return true;})()`);
  function measureGeometry() {
    const visible = n => n.getClientRects().length && !n.closest('[hidden]');
    const nodes = [...document.querySelectorAll('.native-subagent-tasks button,.native-subagent-history button,.subagent-conversation-surface button,#workPanelTabs button')].filter(visible);
    const active = document.activeElement, r = active.getBoundingClientRect(), style = getComputedStyle(active);
    const clipping = [];
    for (let p = active.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p), b = p.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX + s.overflowY)) clipping.push({ owner: p.className, left: b.left, right: b.right, top: b.top, bottom: b.bottom });
    }
    return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'), overflow: document.documentElement.scrollWidth > innerWidth,
      buttons: nodes.map(n => { const b = n.getBoundingClientRect(); return { label: n.getAttribute('aria-label') || n.textContent, x: b.x, right: b.right, width: b.width, height: b.height, outline: getComputedStyle(n).outlineStyle }; }),
      count: [...document.querySelectorAll('.native-subagent-tasks .tl-native-subagent')].filter(visible).length,
      focus: { label: active.getAttribute('aria-label') || active.textContent, keyboard: active.matches(':focus-visible'), outline: style.outlineStyle, color: style.outlineColor,
        inside: r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight && clipping.every(b => r.x >= b.left && r.right <= b.right && r.y >= b.top && r.bottom <= b.bottom), clipping } };
  }
  function measureContrast(selectors) {
    // Chromium resolves OKLCH/color(srgb)/color-mix to sRGB. Parsing their
    // numeric coordinates as RGB was the old runner's false contrast failure.
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); const p = [...ctx.getImageData(0, 0, 1, 1).data]; return [p[0], p[1], p[2], p[3] / 255]; };
    const blend = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
    const lum = c => c.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
    return selectors.flatMap(selector => [...document.querySelectorAll(selector)].filter(n => n.getClientRects().length && !n.closest('[hidden]')).slice(0, 6).map(n => {
      const chain = []; for (let p = n; p; p = p.parentElement) chain.unshift(p);
      let opacity = 1;
      const paint = initial => chain.reduce((bg, p) => {
        // The actual Dialog veil is painted by this pseudo-element, not by
        // modal.backgroundColor. Bound all possible backdrops (black/white),
        // including texture/text behind glass, rather than assuming opacity.
        if (p.classList.contains('modal')) bg = blend(rgba(getComputedStyle(p, '::before').backgroundColor), initial);
        return blend(rgba(getComputedStyle(p).backgroundColor), bg);
      }, initial);
      for (const p of chain) opacity *= Number(getComputedStyle(p).opacity);
      const style = getComputedStyle(n), color = rgba(style.color); color[3] *= opacity;
      const backgrounds = n.closest('.modal') ? [paint([0, 0, 0, 1]), paint([255, 255, 255, 1])] : [paint([255, 255, 255, 1])];
      const focus = n.matches(':focus-visible') && style.outlineStyle !== 'none' ? rgba(style.outlineColor) : null;
      return { selector, label: (n.getAttribute('aria-label') || n.textContent).slice(0, 100), cssColor: style.color, foreground: color, backgrounds,
        ratio: Math.min(...backgrounds.map(bg => ratio(blend(color, bg), bg))),
        ...(focus ? { focus: { color: focus, ratio: Math.min(...backgrounds.map(bg => ratio(blend(focus, bg), bg))) } } : {}) };
    }));
  }
  const colors = async (label, selectors) => {
    const values = await js(`(${measureContrast.toString()})(${JSON.stringify(selectors)})`);
    metrics.push({ colors: label, values });
    check(label + ' contrast samples exist', values.length > 0);
    for (const [i, item] of values.entries()) {
      check(label + ' AA ' + item.selector + '/' + i, Number.isFinite(item.ratio) && item.ratio >= 4.5, item);
      if (item.focus) check(label + ' focus contrast/' + i, item.focus.ratio >= 3, item);
    }
  };
  const setView = async (mode, width = 700, height = 600, theme = 'dark', scale = 1) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    if (await js('!document.querySelector("#rightPane").hidden')) { await focus('#workPanelClose'); await key('Enter'); }
    await js(`(async()=>{document.documentElement.dataset.theme=${JSON.stringify(theme)};document.documentElement.style.setProperty('--font-scale',${JSON.stringify(String(scale))});if(${JSON.stringify(mode)}==='runtime'){await window.nativeShowRuntime()}else{const {showChat}=await import('/ui/workspace-surface.js');showChat()}return true})()`);
    await waitFor(`document.querySelector(${JSON.stringify(rootFor(mode))})?.getClientRects().length&&document.querySelectorAll(${JSON.stringify(rootFor(mode) + ' .tl-native-subagent')}).length>=6`);
  };
  const errorIsVisible = async selector => js(`(()=>{const n=document.querySelector(${JSON.stringify(selector)}),r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.width>0&&r.height>0&&r.x>=0&&r.right<=innerWidth&&r.y>=0&&r.bottom<=innerHeight&&(hit===n||n.contains(hit))})()`);
  const openProcess = async (mode, index = 0, pointerEntry = false, wait = true) => {
    const task = tasks(parent(mode))[index], row = rootFor(mode) + ` .tl-native-subagent:nth-child(${index + 1})`;
    const toggle = row + ' .tl-toggle', details = row + ' .native-subagent-details';
    await focus(toggle);
    if (await js(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded')==='false'`)) await key('Enter');
    if (pointerEntry) {
      // A freshly expanded bottom row can still be clipped while the list scrolls.
      await waitFor(`(()=>{const n=document.querySelector(${JSON.stringify(details)});if(!n)return false;
        n.scrollIntoView({block:'center',behavior:'instant'});const r=n.getBoundingClientRect();
        return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`);
      await pointer(details);
    } else { await focus(details); await key('Enter'); }
    if (!wait) return task;
    await waitFor(`document.querySelector(${JSON.stringify(childFor(task) + ' .rtc-output')})?.textContent.includes('核对结果')`);
    await waitFor(`document.querySelector(${JSON.stringify(childFor(task) + ' .rtc-state')})?.textContent.includes(${JSON.stringify(index === 0 ? '原任务运行中' : '可以继续对话')})`);
    return task;
  };
  const closeChild = async task => { await focus(childTabFor(task) + ' .work-surface-tab-select'); await key('Delete'); };
  const legacyProcess = async mode => {
    // Direct module entry is deliberately isolated. Production details never
    // call this renderer; its historic pagination/focus contracts still apply.
    const task = tasks(parent(mode))[0];
    await js(`(async()=>{const {openSubagentHistory}=await import('/subagent-history.js');openSubagentHistory({parent:${JSON.stringify(parent(mode))},task:${JSON.stringify(task)}});return true})()`);
  };
  function measureChild(selector) {
    const root = document.querySelector(selector), output = root.querySelector('.rtc-output'), input = root.querySelector('textarea'), composer = root.querySelector('.rtc-composer');
    const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    return { root: rect(root), output: rect(output), input: rect(input), composer: rect(composer), outputScrollHeight: output.scrollHeight,
      outputClientHeight: output.clientHeight, overflow: root.scrollWidth > root.clientWidth + 1, mode: document.querySelector('#rightPane').dataset.mode };
  }
  for (const mode of ['classic', 'runtime']) for (const [width, height] of [[1320, 820], [700, 600]]) for (const theme of ['dark', 'light']) for (const scale of [1, 1.5]) {
    coverageGroup = 'retained-list-and-regressions';
    const label = [mode, width, theme, scale === 1 ? '100' : '150-font'].join('-'); console.log('Render ' + label);
    await setView(mode, width, height, theme, scale);
    await focus(rootFor(mode) + ' .tl-native-subagent .tl-toggle'); await key('Tab'); await key('Tab');
    const measured = await js(`(${measureGeometry.toString()})()`); metrics.push({ label, ...measured });
    check(label + ' no horizontal page overflow', !measured.overflow);
    check(label + ' controls inside viewport', measured.buttons.every(b => b.x >= 0 && b.right <= width));
    check(label + ' native list remains complete', measured.count === 6);
    check(label + ' collapsed failure shows normalized cause', await js(`document.querySelector(${JSON.stringify(rootFor(mode) + ' .tl-native-subagent:nth-child(3) .tl-arg')}).textContent.includes('限流')`));
    check(label + ' actual keyboard focus visible and unclipped', measured.focus.keyboard && measured.focus.outline === 'solid' && measured.focus.inside, measured.focus);
    await screenshot(label);
    if (scale === 1) await colors(label, [rootFor(mode) + ' .tl-label', rootFor(mode) + ' .tl-status', rootFor(mode) + ' .tl-arg', rootFor(mode) + ' button:focus-visible']);
    // Actual details entry creates a restricted child chat, never a Modal.
    coverageGroup = 'production-child-entry-matrix';
    const task = await openProcess(mode), child = childFor(task);
    check(label + ' details preserves parent keyboard focus', await js('document.activeElement.classList.contains("native-subagent-details")'));
    check(label + ' actual details opens right child Surface not Modal', await js(`!document.querySelector('#rightPane').hidden&&!document.querySelector('.native-subagent-history')&&document.querySelector(${JSON.stringify(child)})?.closest('[role="tabpanel"]')!==null`));
    await focus(childTabFor(task) + ' .work-surface-tab-select'); await key('Tab');
    const childMeasure = await js(`(${measureGeometry.toString()})()`), layout = await js(`(${measureChild.toString()})(${JSON.stringify(child)})`);
    metrics.push({ label: label + '-child-surface', ...childMeasure, layout });
    check(label + ' child controls inside viewport', childMeasure.buttons.every(b => b.x >= 0 && b.right <= width));
    check(label + ' child keyboard focus unclipped', childMeasure.focus.keyboard && childMeasure.focus.outline === 'solid' && childMeasure.focus.inside, childMeasure.focus);
    check(label + ' child transcript and Composer have usable height', layout.output.height >= 80 && layout.input.height >= 40 && layout.composer.bottom <= height && !layout.overflow, layout);
    check(label + ' running child readable with draft but cannot send', await js(`(()=>{const n=document.querySelector(${JSON.stringify(child)});return !n.querySelector('textarea').disabled&&n.querySelector('.rtc-send').disabled&&n.querySelector('.rtc-composer-note').textContent.includes('原任务结束')})()`));
    check(label + ' child history safe and generic authority absent', await js(`(()=>{const n=document.querySelector(${JSON.stringify(child)});return !n.querySelector('.rtc-output textarea,.rtc-output input,.rtc-output img,.rtc-approval,.native-subagent-tasks,.message-edit,.message-regenerate')&&!n.querySelector('.rtc-models:not([hidden])')&&!/SYNTHETIC_TOOL_(ARGS|OUTPUT)_MUST_NOT_RENDER/.test(n.textContent)&&!window.BAD&&!['恢复会话','重启','关闭会话'].some(label=>[...n.querySelectorAll('button')].some(b=>b.textContent===label))})()`));
    await screenshot(label + '-child-surface');
    if (scale === 1) await colors(label + '-child-surface', [child + ' .rtc-title', child + ' .rtc-state', child + ' .rtc-composer-note', child + ' .rtc-markdown', '#rightPane button:focus-visible']);
    await focus(child + ' .rtc-controls button'); await key('Tab');
    check(label + ' child forward Tab reaches next actual control', await js(`document.activeElement===document.querySelector(${JSON.stringify(child + ' .rtc-controls button:nth-child(2)')})`));
    await key('Tab', 8);
    check(label + ' child reverse Tab returns without modal trap', await js(`document.activeElement===document.querySelector(${JSON.stringify(child + ' .rtc-controls button')})`));
    const stopsBeforeHide = calls.filter(c => c.route.endsWith('/conversation-stop')).length;
    await key('Escape');
    check(label + ' Escape hides pane with work-panel focus and no Stop', await js('document.querySelector("#rightPane").hidden&&document.activeElement.id==="btnWorkPanel"') && calls.filter(c => c.route.endsWith('/conversation-stop')).length === stopsBeforeHide);
    // Retain the entire old visual/focus matrix as an explicitly independent
    // read-only renderer contract, not as evidence of the production opener.
    coverageGroup = 'retained-independent-readonly-matrix';
    await focus(rootFor(mode) + ' .native-subagent-details'); await legacyProcess(mode);
    await waitFor('document.querySelectorAll(".native-subagent-history-output [data-native-history-id]").length===4');
    const modal = await js(`(${measureGeometry.toString()})()`); metrics.push({ label: label + '-legacy-readonly', ...modal });
    check(label + ' independent readonly initial return focus', await js('document.activeElement.classList.contains("native-subagent-return")'));
    check(label + ' independent readonly controls inside viewport', modal.buttons.every(b => b.x >= 0 && b.right <= width));
    check(label + ' independent readonly focus unclipped', modal.focus.inside, modal.focus);
    check(label + ' independent readonly renderer is safe', await js('!document.querySelector(".native-subagent-history textarea,.native-subagent-history input,.native-subagent-history img")&&!window.BAD'));
    await screenshot(label + '-legacy-readonly');
    if (scale === 1) await colors(label + '-legacy-readonly', ['.native-subagent-history-head h2', '.native-subagent-history-note', '.native-subagent-history-message .msg-body', '.native-subagent-history-thinking>summary', '.native-subagent-return']);
    await key('Tab', 8);
    check(label + ' independent readonly reverse Tab wraps', await js('document.activeElement.classList.contains("native-subagent-history-more")'));
    await key('Tab');
    check(label + ' independent readonly forward Tab wraps', await js('document.activeElement.classList.contains("native-subagent-return")'));
    await key('Escape');
    check(label + ' independent readonly Escape restores details focus', await js('document.activeElement.classList.contains("native-subagent-details")'));
  }
  // Writable continuation is a separate explicit authority from viewing the
  // still-running original task. Exercise both parent modes and both themes.
  coverageGroup = 'production-child-continuation';
  for (const mode of ['classic', 'runtime']) for (const theme of ['dark', 'light']) {
    const label = mode + '-' + theme + '-continuation';
    await setView(mode, 700, 600, theme, 1.5);
    const task = tasks(parent(mode))[1], child = childFor(task), input = child + ' .rtc-composer textarea';
    setConversationStatus(task, 'idle');
    const parentInput = mode === 'classic' ? '#input' : '#runtimeView .rtc-composer textarea';
    await fill(parentInput, 'parent draft remains independent');
    const parentToggle = rootFor(mode) + ' .tl-native-subagent:nth-child(2) .tl-toggle';
    await focus(parentToggle);
    if (await js(`document.querySelector(${JSON.stringify(parentToggle)}).getAttribute('aria-expanded')==='false'`)) await key('Enter');
    const parentBefore = await js(`(async()=>{const {gitConversationScope}=await import('/api.js');return{scope:gitConversationScope(),text:document.querySelector(${JSON.stringify(mode === 'classic' ? '.thread' : '#runtimeView .rtc-output')}).textContent,draft:document.querySelector(${JSON.stringify(parentInput)}).value}})()`);
    const startCalls = calls.length;
    await openProcess(mode, 1, true);
    check(label + ' pointer details opens independent child tab', await js(`document.querySelector(${JSON.stringify(childTabFor(task))})?.querySelector('[role="tab"]').getAttribute('aria-selected')==='true'`));
    check(label + ' opening only reads child status and native history', !calls.slice(startCalls).some(c => /conversation-(send|stop)$|\/history$/.test(c.route)));
    check(label + ' terminal child exposes editable ready Composer', await js(`!document.querySelector(${JSON.stringify(input)}).disabled&&!document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`));
    await fill(input, 'explicit child continuation ' + label);
    await screenshot(label + '-ready');
    holdSend = true;
    await key('Enter'); await waitHeld(heldSends, label);
    const submitted = calls.filter(c => c.route.endsWith('/conversation-send')).at(-1), sends = calls.filter(c => c.route.endsWith('/conversation-send')).length;
    await pointer(child + ' .rtc-send');
    check(label + ' actual Enter plus repeated pointer submits once', calls.filter(c => c.route.endsWith('/conversation-send')).length === sends);
    check(label + ' pending receipt retains original draft', await js(`document.querySelector(${JSON.stringify(input)}).value===${JSON.stringify('explicit child continuation ' + label)}`));
    check(label + ' send uses only stable parent task request and message', Object.keys(submitted.body).sort().join(',') === 'message,parent,requestId,taskId' && submitted.body.taskId === task.taskId && JSON.stringify(submitted.body.parent) === JSON.stringify(parent(mode)) && !submitted.hasOwner);
    await fill(input, 'newer draft survives receipt');
    holdSend = false; for (const release of heldSends.splice(0)) await release();
    await waitFor(`document.querySelector(${JSON.stringify(child + ' .rtc-state')}).textContent.includes('等待启动')`);
    check(label + ' accepted is not completion and keeps newer draft', await js(`document.querySelector(${JSON.stringify(input)}).value==='newer draft survives receipt'&&document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`));
    check(label + ' HTTP receipt never invents transcript messages', await js(`!document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent.includes(${JSON.stringify(submitted.body.message)})`));
    await screenshot(label + '-accepted');
    const owner = { ...runtimeOwner, conversationId: task.childConversationId, runtimeId: 'child-' + mode + '-' + theme, sessionId: childItems.get(task.childConversationId).nativeSessionId };
    const liveItem = { ...childItems.get(task.childConversationId), owner, lifecycle: 'ready', activity: 'running', revision: childItems.get(task.childConversationId).revision + 1 };
    childItems.set(task.childConversationId, liveItem); setConversationStatus(task, 'running', submitted.body.requestId);
    emit({ type: 'runtime_state', owner, item: liveItem });
    emit({ type: 'runtime_event', owner, eventSequence: 1, event: { type: 'agent_start' } });
    emit({ type: 'runtime_event', owner, eventSequence: 2, event: { type: 'message_start', message: { role: 'user', content: submitted.body.message } } });
    emit({ type: 'runtime_event', owner, eventSequence: 3, event: { type: 'message_start', message: { role: 'assistant', content: [] } } });
    emit({ type: 'runtime_event', owner, eventSequence: 4, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ONE-LIVE-DELTA-' + label } } });
    emit({ type: 'subagent_conversation', taskId: task.taskId, conversationId: task.childConversationId });
    await waitFor(`document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent.includes(${JSON.stringify('ONE-LIVE-DELTA-' + label)})`);
    check(label + ' SSE reaches child renderer exactly once with proven history prefix', await js(`(()=>{const text=document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent;return text.includes('只读审查任务')&&text.split(${JSON.stringify('ONE-LIVE-DELTA-' + label)}).length===2&&text.split(${JSON.stringify(submitted.body.message)}).length===2})()`));
    check(label + ' shared reducer consumes child delta only once', await js(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');return runtimeStore.get(${JSON.stringify(task.childConversationId)}).text.trim()===${JSON.stringify('ONE-LIVE-DELTA-' + label)}})()`));
    const scroll = await js(`(async()=>{const output=document.querySelector(${JSON.stringify(child + ' .rtc-output')});output.scrollTop=output.scrollHeight;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return{scrollTop:output.scrollTop,gap:output.scrollHeight-output.clientHeight-output.scrollTop,scrollHeight:output.scrollHeight,clientHeight:output.clientHeight}})()`);
    metrics.push({ label: label + '-child-scroll', ...scroll });
    check(label + ' child owns a usable transcript scroller', scroll.scrollHeight > scroll.clientHeight && scroll.scrollTop > 0 && scroll.gap <= 2, scroll);
    await focus(input); await key('Tab');
    check(label + ' real Tab reaches scoped Stop', await js(`document.activeElement===document.querySelector(${JSON.stringify(child + ' .rtc-stop')})`));
    const stopFocus = await js(`(${measureGeometry.toString()})()`); metrics.push({ label: label + '-stop-focus', ...stopFocus });
    check(label + ' Stop has visible unclipped keyboard focus', stopFocus.focus.keyboard && stopFocus.focus.outline === 'solid' && stopFocus.focus.inside, stopFocus.focus);
    await screenshot(label + '-running');
    await key('Enter');
    await waitFor(`document.querySelector(${JSON.stringify(child + ' .rtc-state')}).textContent.includes('正在停止')`);
    const stopped = calls.filter(c => c.route.endsWith('/conversation-stop')).at(-1);
    check(label + ' Stop binds exact child attempt without owner capability', Object.keys(stopped.body).sort().join(',') === 'attemptId,parent,taskId' && stopped.body.taskId === task.taskId && stopped.body.attemptId === submitted.body.requestId && !stopped.hasOwner);
    check(label + ' Stop acknowledgement never claims completed', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-state')}).textContent.includes('正在停止')`));
    await screenshot(label + '-stopping');
    continuations.set(task.childConversationId, [{ role: 'user', content: submitted.body.message }, { role: 'assistant', content: [{ type: 'text', text: 'settled continuation ' + label }] }]);
    const retiredItem = { ...liveItem, owner: null, lifecycle: 'dormant', activity: 'idle', revision: liveItem.revision + 1 };
    childItems.set(task.childConversationId, retiredItem); setConversationStatus(task, 'idle');
    emit({ type: 'runtime_closed', backendInstance: 'native-fixture', conversationId: task.childConversationId, owner, item: retiredItem });
    emit({ type: 'subagent_conversation', taskId: task.taskId, conversationId: task.childConversationId });
    await waitFor(`!document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`);
    failSend = true; await pointer(child + ' .rtc-send');
    await waitFor(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent.includes('不会自动重试')`); failSend = false;
    check(label + ' unknown send retains draft and persistent explanation', await js(`document.querySelector(${JSON.stringify(input)}).value==='newer draft survives receipt'&&document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent.includes('草稿已保留')`));
    const failedSends = calls.filter(c => c.route.endsWith('/conversation-send')).length;
    emit({ type: 'subagent_conversation', taskId: task.taskId, conversationId: task.childConversationId }); await sleep(100);
    check(label + ' status refresh never automatically replays failed send', calls.filter(c => c.route.endsWith('/conversation-send')).length === failedSends);
    await colors(label + '-send-error', [child + ' .rtc-notice']); await screenshot(label + '-send-error');
    const parentAfter = await js(`(async()=>{const {gitConversationScope}=await import('/api.js');return{scope:gitConversationScope(),text:document.querySelector(${JSON.stringify(mode === 'classic' ? '.thread' : '#runtimeView .rtc-output')}).textContent,draft:document.querySelector(${JSON.stringify(parentInput)}).value}})()`);
    check(label + ' child activity preserves parent scope transcript and draft', JSON.stringify(parentAfter) === JSON.stringify(parentBefore));
    // Explicit retry is held across a real tab close; a late accepted receipt
    // must neither resurrect the view nor erase its still-owned draft.
    holdSend = true; await pointer(child + ' .rtc-send'); await waitHeld(heldSends, label + '-late');
    check(label + ' explicit retry creates a fresh requestId', calls.filter(c => c.route.endsWith('/conversation-send')).at(-1).body.requestId !== submitted.body.requestId);
    const stopCount = calls.filter(c => c.route.endsWith('/conversation-stop')).length;
    await closeChild(task); holdSend = false;
    for (const release of heldSends.splice(0)) await release(); await sleep(100);
    check(label + ' closing tab discards late receipt and never Stops', !await js(`Boolean(document.querySelector(${JSON.stringify(childTabFor(task))}))`) && calls.filter(c => c.route.endsWith('/conversation-stop')).length === stopCount);
    check(label + ' closed child retains independent newer draft', await js(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');return runtimeStore.get(${JSON.stringify(task.childConversationId)}).draft==='newer draft survives receipt'})()`));
    setConversationStatus(task, 'idle');
    await setView(mode, 700, 600, theme, 1.5); await openProcess(mode, 1, true);
    check(label + ' reopening preserves draft without replaying send', await js(`document.querySelector(${JSON.stringify(input)}).value==='newer draft survives receipt'`) && calls.filter(c => c.route.endsWith('/conversation-send')).length === failedSends + 1);
    await closeChild(task);
  }
  // Real child loading/error/retry paths and late response isolation. The
  // historic Modal tests below remain additional coverage, never substitutes.
  coverageGroup = 'production-child-read-and-scope';
  for (const mode of ['classic', 'runtime']) for (const theme of ['dark', 'light']) {
    const label = mode + '-' + theme + '-child-read';
    await setView(mode, 700, 600, theme, 1.5);
    const task = tasks(parent(mode))[1], child = childFor(task), stateButton = child + ' .rtc-controls button:first-child', historyButton = child + ' .rtc-controls button:nth-child(2)';
    setConversationStatus(task, 'idle'); await openProcess(mode, 1);
    holdConversation = true; holdChildHistory = true;
    await focus(stateButton); await key('Enter'); await focus(historyButton); await key('Enter');
    await waitHeld(heldConversations, label + '-status'); await waitHeld(heldChildHistory, label + '-history');
    check(label + ' pending history disables only its scoped action', await js(`document.querySelector(${JSON.stringify(historyButton)}).disabled&&!document.querySelector(${JSON.stringify(child + ' textarea')}).disabled`));
    check(label + ' pending authoritative status prevents sends', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`));
    await screenshot(label + '-loading');
    holdConversation = false; holdChildHistory = false;
    for (const release of heldConversations.splice(0)) await release(); for (const release of heldChildHistory.splice(0)) await release();
    await waitFor(`!document.querySelector(${JSON.stringify(historyButton)}).disabled&&!document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`);
    check(label + ' child history response renders original safe timeline', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent.includes('核对结果')`));
    conversationStatuses.set(task.taskId, { ok: false, code: 'unavailable' });
    await focus(stateButton); await key('Enter');
    await waitFor(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent.includes('状态读取失败')`);
    check(label + ' failed status keeps draft possible but fails send closed', await js(`!document.querySelector(${JSON.stringify(child + ' textarea')}).disabled&&document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`));
    await colors(label + '-status-error', [child + ' .rtc-notice']); await screenshot(label + '-status-error');
    setConversationStatus(task, 'idle'); await focus(stateButton); await key('Enter');
    await waitFor(`!document.querySelector(${JSON.stringify(child + ' .rtc-send')}).disabled`);
    check(label + ' explicit status retry clears status error', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent===''`));
    childHistoryUnavailable = true; await focus(historyButton); await key('Enter');
    await waitFor(`!document.querySelector(${JSON.stringify(historyButton)}).disabled&&Boolean(document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent)`);
    metrics.push({ label: label + '-history-failure', notice: await js(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent`), historyFailureCode: 'history_unavailable', stableRegistryIdentity: true });
    check(label + ' unavailable history never looks like successful empty content', await js(`!document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent.includes('核对结果')&&Boolean(document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent)`));
    check(label + ' unavailable child history directs retry without invalidating the conversation', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent==='暂时无法读取子会话历史，请刷新记录重试。'`));
    check(label + ' child history failure leaves explicit retry usable', await js(`!document.querySelector(${JSON.stringify(historyButton)}).disabled`));
    await colors(label + '-history-error', [child + ' .rtc-notice']); await screenshot(label + '-history-error');
    childHistoryUnavailable = false; await focus(historyButton); await key('Enter');
    await waitFor(`!document.querySelector(${JSON.stringify(historyButton)}).disabled&&document.querySelector(${JSON.stringify(child + ' .rtc-output')}).textContent.includes('核对结果')`);
    metrics.push({ label: label + '-history-recovered', notice: await js(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent`), successfulHistoryVisible: true });
    check(label + ' successful history retry clears stale failure notice', await js(`document.querySelector(${JSON.stringify(child + ' .rtc-notice')}).textContent===''`));
    await screenshot(label + '-history-recovered');
    holdConversation = true; holdChildHistory = true;
    await focus(stateButton); await key('Enter'); await focus(historyButton); await key('Enter');
    await waitHeld(heldConversations, label + '-late-status'); await waitHeld(heldChildHistory, label + '-late-history');
    const beforeSwitch = calls.filter(c => /conversation-(send|stop)$/.test(c.route)).length;
    await js(mode === 'classic' ? 'window.nativeShowRuntime()' : `(async()=>{const {showChat}=await import('/ui/workspace-surface.js');showChat()})()`);
    holdConversation = false; holdChildHistory = false;
    for (const release of heldConversations.splice(0)) await release(); for (const release of heldChildHistory.splice(0)) await release(); await sleep(100);
    check(label + ' parent scope switch retires old child Surface', await js(`!document.querySelector(${JSON.stringify(childTabFor(task))})&&!document.querySelector(${JSON.stringify(child)})`));
    check(label + ' late old-scope status and history never gain executable authority', calls.filter(c => /conversation-(send|stop)$/.test(c.route)).length === beforeSwitch);
    await screenshot(label + '-scope-switched');
    await setView(mode, 700, 600, theme, 1.5);
    const unclean = await openProcess(mode, 5, false, false), restricted = childFor(unclean);
    try {
      await waitFor(`document.querySelector(${JSON.stringify(restricted + ' .rtc-state')})?.textContent.includes('清理未确认')`);
    } catch (error) {
      await screenshot(label + '-cleanup-pending-failed');
      throw error;
    }
    check(label + ' terminal task with unknown cleanup cannot gain send or Stop', await js(`document.querySelector(${JSON.stringify(restricted + ' .rtc-send')}).disabled&&document.querySelector(${JSON.stringify(restricted + ' .rtc-stop')}).disabled`));
    check(label + ' cleanup-pending child preserves readable history and editable draft', await js(`!document.querySelector(${JSON.stringify(restricted + ' textarea')}).disabled&&document.querySelector(${JSON.stringify(restricted + ' .rtc-composer-note')}).textContent.includes('尚未确认')`));
    await screenshot(label + '-cleanup-pending'); await closeChild(unclean);
  }
  coverageGroup = 'retained-list-and-regressions';
  await setView('classic');
  const toggle = '.thread .tl-native-subagent .tl-toggle';
  // Retain the original explicit keyboard assertion, independently of setup.
  if (await js(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded')==='true'`)) { await focus(toggle); await key('Enter'); }
  await focus(toggle); await key('Enter');
  check('real Enter expands native row', await js(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded')==='true'`));
  check('expanded row includes complete Chinese and English identifiers', await js('document.querySelector(".thread .tl-more").textContent.includes("核对非常长的中文任务名称")&&document.querySelector(".thread .tl-more").textContent.includes("long-actual-model-selection-for-Chinese-and-English-layout")'));
  check('expanded optional progress shows zero and verified units without tokens', await js('document.querySelector(".thread .tl-more").textContent.includes("当前工具 read · 工具 0 · 轮次 2 · 耗时 1.2s")&&!document.querySelector(".thread .tl-more").textContent.includes("Token")'));
  await screenshot('classic-keyboard-expanded');
  await focus('.thread .native-subagent-details'); await legacyProcess('classic');
  await waitFor('document.querySelectorAll(".native-subagent-history-output [data-native-history-id]").length===4');
  check('independent readonly process view starts on return-parent button', await js('document.activeElement.classList.contains("native-subagent-return")'));
  check('child process is safe read-only view', await js('!document.querySelector(".native-subagent-history textarea,.native-subagent-history input,.native-subagent-history img")&&!window.BAD'));
  await screenshot('process-page-one-dark');
  await focus('.native-subagent-history-more'); await key('Enter');
  await waitFor('document.querySelectorAll(".native-subagent-history-output [data-native-history-id]").length===5');
  check('complete process next page renders', await js('document.querySelector(".native-subagent-history-output").textContent.includes("第二页")'));
  await js("document.documentElement.dataset.theme='light'"); await screenshot('process-page-two-light'); await key('Escape');
  check('Escape returns focus to parent detail control', await js('document.activeElement.classList.contains("native-subagent-details")'));
  for (const theme of ['dark', 'light']) {
    await setView('classic', 700, 600, theme); cancelFailure = true;
    await focus('.thread .native-subagent-cancel:not([hidden])'); await key('Enter');
    await waitFor('document.querySelector(".thread .native-subagent-error").textContent.includes("未获确认")');
    check(theme + ' cancel failure stays visible and does not claim cancelled', await js('document.querySelector(".thread .tl-native-subagent .tl-status").textContent==="运行中"'));
    check(theme + ' cancel failure is visible above composer', await errorIsVisible('.thread .native-subagent-error'));
    await colors(theme + '-cancel-error', ['.thread .native-subagent-error']); await screenshot('cancel-error-' + theme);
    historyUnavailable = true;
    await focus('.thread .native-subagent-details'); await legacyProcess('classic');
    await waitFor('document.querySelector(".native-subagent-history")?.textContent.includes("执行记录不可用")');
    check(theme + ' missing history offers retry rather than success', await js('document.querySelector(".native-subagent-history-more").textContent==="重试"'));
    await screenshot('process-unavailable-' + theme); await key('Escape'); historyUnavailable = false;
  }
  cancelFailure = false;
  await focus('.thread .native-subagent-cancel:not([hidden])'); await key('Enter');
  await waitFor('document.querySelector(".thread .tl-native-subagent .tl-status").textContent==="取消中"');
  check('cancel acknowledgment is not fabricated as cancelled', await js('document.querySelector(".thread .tl-native-subagent .tl-status").textContent!=="已取消"'));
  check('focused cancel node survives capability update', await js('document.activeElement.classList.contains("native-subagent-cancel")&&document.activeElement.getAttribute("aria-disabled")==="true"'));
  check('cancel sends only selected task and stable parent', calls.filter(c => c.route.endsWith('/cancel')).every(c => Object.keys(c.body).sort().join(',') === 'parent,taskIds' && c.body.taskIds.length === 1));
  check('native capabilities never originate from tool receipts', !calls.some(c => /command|launch/.test(c.route)));
  await setView('runtime');
  holdHistory = true;
  await focus(rootFor('runtime') + ' .native-subagent-details'); await legacyProcess('runtime');
  await waitFor('document.querySelector(".native-subagent-history-more")?.getAttribute("aria-busy")==="true"');
  check('history pending disables only affected action', await js('document.querySelector(".native-subagent-history-more").disabled&&!document.querySelector(".native-subagent-return").disabled'));
  await screenshot('process-loading'); holdHistory = false;
  for (const release of heldHistory.splice(0)) await release();
  await waitFor('document.querySelectorAll(".native-subagent-history-output [data-native-history-id]").length===4'); await key('Escape');
  for (const theme of ['dark', 'light']) {
    await setView('runtime', 700, 600, theme); cancelFailure = true;
    await focus(rootFor('runtime') + ' .native-subagent-cancel:not([hidden])'); await key('Enter');
    await waitFor('document.querySelector("#runtimeView .native-subagent-error").textContent.includes("未获确认")');
    check(theme + ' Runtime cancellation error keeps task running', await js('document.querySelector("#runtimeView .tl-native-subagent .tl-status").textContent==="运行中"'));
    check(theme + ' Runtime cancel failure is visible above composer', await errorIsVisible('#runtimeView .native-subagent-error'));
    await colors(theme + '-runtime-cancel-error', ['#runtimeView .native-subagent-error']); await screenshot('runtime-cancel-error-' + theme);
  }
  cancelFailure = false;
  await focus(rootFor('runtime') + ' .native-subagent-cancel:not([hidden])'); await key('Enter');
  await waitFor('document.querySelector("#runtimeView .tl-native-subagent .tl-status").textContent==="取消中"');
  check('Runtime cancel request remains scoped to one Runtime task', calls.filter(c => c.route.endsWith('/cancel')).at(-1)?.body.parent.conversationId === runtimeId && calls.filter(c => c.route.endsWith('/cancel')).at(-1)?.body.taskIds.length === 1);
  check('Runtime cancellation does not overwrite Classic parent task', await js('document.querySelector(".thread .tl-native-subagent .tl-status").textContent==="取消中"'));
  await focus(rootFor('runtime') + ' .native-subagent-details'); await legacyProcess('runtime');
  await waitFor('document.querySelectorAll(".native-subagent-history-output [data-native-history-id]").length===4');
  await focus('.native-subagent-return'); await key('Enter');
  await waitFor('!document.querySelector(".native-subagent-history")');
  check('real return-parent button closes child process', await js('!document.querySelector(".native-subagent-history")'));
  check('real return-parent button restores Runtime details focus', await js('document.activeElement.matches("#runtimeView .native-subagent-details")'));
  // Test authenticated top-level delivery through the production EventSource
  // handler. The nested runtime shortcut must not grant app-owned authority.
  for (const mode of ['classic', 'runtime']) {
    await setView(mode); const source = parent(mode), base = tasks(source)[0];
    const forged = { ...base, revision: 90, state: 'failed' };
    emit({ type: 'runtime_event', owner: runtimeOwner, eventSequence: 900, event: nativeFrame(forged, source) }); await sleep(100);
    check(mode + ' nested runtime event cannot grant authority', await js(`document.querySelector(${JSON.stringify(rootFor(mode) + ' .tl-status')}).textContent!=="失败"`));
    emit(nativeFrame({ ...base, revision: 100, state: 'completed' }, source));
    await waitFor(`document.querySelector(${JSON.stringify(rootFor(mode) + ' .tl-status')}).textContent==="已完成"`);
    check(mode + ' trusted independent event updates actual renderer', await js(`document.querySelector(${JSON.stringify(rootFor(mode) + ' .tl-status')}).textContent==="已完成"`));
  }
  const before = sseConnections; snapshotFirst = 'running'; revision = 2;
  for (const client of clients) client.end();
  for (let i = 0; i < 80 && sseConnections <= before; i++) await sleep(50);
  await sleep(200);
  check('real EventSource reconnect occurred', sseConnections > before);
  for (const mode of ['classic', 'runtime']) {
    await setView(mode);
    check(mode + ' reconnect snapshot cannot roll back higher live revision', await js(`document.querySelector(${JSON.stringify(rootFor(mode) + ' .tl-status')}).textContent==="已完成"`));
  }
  // History-only Classic uses the existing parent owner mismatch, not cached
  // task capability. Runtime's actual history action separately sets readOnly.
  await setView('classic');
  await js(`(async()=>{const {S}=await import('/state.js');S.legacyOwner={sessionId:'different-current-session'};document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-context'));return true})()`);
  check('Classic history keeps its native inventory visible', await js('document.querySelectorAll(".thread .tl-native-subagent").length===6'));
  check('Classic history cached task capabilities cannot cancel', await js('[...document.querySelectorAll(".thread .native-subagent-cancel")].every(n=>n.hidden||n.getAttribute("aria-disabled")==="true")'));
  await screenshot('classic-history-readonly');
  await js(`(async()=>{const {S}=await import('/state.js');S.legacyOwner={sessionId:'native-parent'};document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-context'));return true})()`);
  await setView('runtime');
  check('Runtime live owner cannot open closed-session history', await js(`(async()=>{
    const {runtimeStore}=await import('/runtime-state.js');
    return !!runtimeStore.get(${JSON.stringify(runtimeId)})?.owner
      && ![...document.querySelectorAll('#runtimeView button:enabled')].some(n=>n.textContent==='打开历史')
      && !document.querySelector('#runtimeView .rtc-output').textContent.includes('只读父会话历史');
  })()`));
  // The unified composer automatically loads the verified history after
  // retirement. Exercise the real SSE transition without the old toolbar.
  Object.assign(runtimeItem, { owner: null, revision: 2, lifecycle: 'dormant', activity: 'idle' });
  emit({ type: 'runtime_closed', backendInstance: 'native-fixture', conversationId: runtimeId, owner: runtimeOwner, item: runtimeItem });
  await waitFor(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');const r=runtimeStore.get(${JSON.stringify(runtimeId)});return r?.item.lifecycle==='dormant'&&!r.owner})()`);
  await waitFor('document.querySelector("#runtimeView .rtc-output").textContent.includes("只读父会话历史")');
  check('Runtime history keeps its native inventory visible', await js('document.querySelectorAll("#runtimeView .tl-native-subagent").length===6'));
  check('Runtime history cached task capabilities cannot cancel', await js('[...document.querySelectorAll("#runtimeView .native-subagent-cancel")].every(n=>n.hidden||n.getAttribute("aria-disabled")==="true")'));
  await screenshot('runtime-history-readonly');
  // 60-task inventory, query failures and actual pointer feedback.
  fixtureCount = 60; revision = 110;
  await js(`(async()=>{const {showChat}=await import('/ui/workspace-surface.js');const {S}=await import('/state.js');const {rebuildFromMessages}=await import('/messages.js');showChat();S.legacyOwner={sessionId:'native-paging'};rebuildFromMessages([{role:'user',content:'核对超过24项的分页清单'}],'native-paging');return true})()`);
  await waitFor('document.querySelectorAll(".thread .tl-native-subagent").length===25');
  for (let page = 0; page < 2; page++) { await pointer('.thread .native-subagent-more'); await waitFor(`document.querySelectorAll('.thread .tl-native-subagent').length===${page ? 60 : 50}`); }
  check('real renderer paginates all 60 tasks', await js('document.querySelectorAll(".thread .tl-native-subagent").length===60'));
  await focus('.thread .native-subagent-group-toggle'); await screenshot('sixty-task-inventory');
  queryFailure = true;
  await pointer('.thread [aria-label="刷新原生子任务"]'); await waitFor('document.querySelector(".thread .native-subagent-notice").textContent.includes("读取失败")');
  check('query failure retains all visible tasks', await js('document.querySelectorAll(".thread .tl-native-subagent").length===60'));
  await screenshot('query-error'); queryFailure = false;
  for (const theme of ['dark', 'light']) {
    await js(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
    const selector = '.thread .native-subagent-group-toggle';
    await pointer(selector, 'hover');
    check(theme + ' actual pointer hover style', await js(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor!=='rgba(0, 0, 0, 0)'`));
    await colors(theme + '-pointer-hover', [selector]); await screenshot(theme + '-pointer-hover');
    await pointer(selector, 'pressed');
    check(theme + ' actual pointer pressed state', await js(`document.querySelector(${JSON.stringify(selector)}).matches(':active')`));
    await colors(theme + '-pointer-pressed', [selector]); await screenshot(theme + '-pointer-pressed');
    const point = await js(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    check(theme + ' pointer disclosure closes group', await js('document.querySelector(".thread .native-subagent-group-toggle").getAttribute("aria-expanded")==="false"'));
    await focus(selector); await key(' ');
    check(theme + ' Space reopens group with all tasks retained', await js('document.querySelector(".thread .native-subagent-group-toggle").getAttribute("aria-expanded")==="true"&&document.querySelectorAll(".thread .tl-native-subagent").length===60'));
  }
  // A native query can finish after the parent's follow frame. Hold the real
  // HTTP response until an actual pinned/reading position is established.
  // Both an inventory and a 404/error notice used to add 90+px below it.
  fixtureCount = 6; revision = 200;
  for (const failure of [false, true]) for (const pinned of [true, false]) {
    const label = 'late-' + (pinned ? 'pinned' : 'reading') + '-' + (failure ? 'failure' : 'success');
    const sessionId = 'native-' + label; holdQuery = true; queryFailure = failure;
    await js(`(async()=>{const {showChat}=await import('/ui/workspace-surface.js');const {S}=await import('/state.js');const M=await import('/messages.js');showChat();S.legacyOwner={sessionId:${JSON.stringify(sessionId)}};const messages=Array.from({length:40},(_,i)=>[{role:'user',content:'滚动回归 '+i+'：阅读较早消息时不得被迟到的子任务响应拉走。'},{role:'assistant',content:[{type:'text',text:'Synthetic long history keeps a stable reading anchor. 仅使用临时离线夹具。'}]}]).flat();M.rebuildFromMessages(messages,${JSON.stringify(sessionId)});await M.waitForClassicRenderIdle();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return true})()`);
    for (let attempt = 0; attempt < 120 && !heldQueries.length; attempt++) await sleep(50);
    if (!heldQueries.length) throw Error(label + ' did not intercept its real query');
    const before = await js(`(async()=>{const s=document.querySelector('#stream'),a=s.querySelectorAll('.msg.user')[10];s.scrollTop=${pinned ? 's.scrollHeight' : 's.scrollTop+a.getBoundingClientRect().top-s.getBoundingClientRect().top-60'};await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return{gap:s.scrollHeight-s.clientHeight-s.scrollTop,scrollTop:s.scrollTop,anchorTop:a.getBoundingClientRect().top-(getComputedStyle(a).transform==='none'?0:new DOMMatrixReadOnly(getComputedStyle(a).transform).m42)}})()`);
    check(label + ' starts in intended reading position', pinned ? before.gap <= 2 : before.gap > 160, before);
    holdQuery = false;
    for (const release of heldQueries.splice(0)) await release();
    await waitFor(failure ? 'document.querySelector(".thread .native-subagent-notice")?.textContent.includes("读取失败")' : 'document.querySelectorAll(".thread .tl-native-subagent").length===6');
    const after = await js(`(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const s=document.querySelector('#stream'),a=s.querySelectorAll('.msg.user')[10];return{gap:s.scrollHeight-s.clientHeight-s.scrollTop,scrollTop:s.scrollTop,anchorTop:a.getBoundingClientRect().top-(getComputedStyle(a).transform==='none'?0:new DOMMatrixReadOnly(getComputedStyle(a).transform).m42),messages:s.querySelectorAll('.msg').length}})()`);
    metrics.push({ label, before, after });
    check(label + ' asynchronous response preserves viewport', pinned ? after.gap <= 2 : Math.abs(after.anchorTop-before.anchorTop)<=1&&Math.abs(after.scrollTop-before.scrollTop)<=1, { before, after });
    check(label + ' asynchronous response retains parent messages', after.messages === 80, after);
    await screenshot(label); queryFailure = false;
  }
  coverageGroup = 'terminal-cleanup';
  cleanupVisual = 'unknown'; fixtureCount = 2; revision++;
  await js("(async()=>{const {S}=await import('/state.js');const M=await import('/messages.js');S.legacyOwner={sessionId:'native-cleanup-visual'};M.rebuildFromMessages([{role:'user',content:'复核已完成任务的资源清理'}],'native-cleanup-visual');return true})()");
  const completed = '.thread .tl-native-subagent:nth-child(2)';
  const cleanupButton = completed + ' .native-subagent-cancel';
  const cleanupError = completed + ' .native-subagent-error';
  const nodeFor = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  await waitFor(nodeFor(cleanupButton) + "?.textContent==='重试清理'");
  cancelFailure = true;
  await focus(cleanupButton); await key('Enter');
  await waitFor(nodeFor(cleanupError) + "?.textContent.includes('资源清理未获确认')");
  check('unconfirmed cleanup preserves completed state and available retry', await js(nodeFor(completed + ' .tl-status') + ".textContent==='已完成' && !" + nodeFor(cleanupButton) + '.hidden'));
  await screenshot('terminal-cleanup-retry');
  cancelFailure = false;
  await focus(cleanupButton); await key('Enter');
  await waitFor(nodeFor(cleanupButton) + "?.getAttribute('aria-disabled')==='true'");
  check('confirmed cleanup preserves completed state', await js(nodeFor(completed + ' .tl-status') + ".textContent==='已完成'"));
  await focus('.thread .native-subagent-group-toggle');
  await waitFor(nodeFor(cleanupButton) + '?.hidden===true');
  await screenshot('terminal-cleanup-confirmed');
  fixtureCount = 0;
  await js(`(async()=>{const {S}=await import('/state.js');const {rebuildFromMessages}=await import('/messages.js');S.legacyOwner={sessionId:'native-empty'};rebuildFromMessages([{role:'user',content:'没有原生子任务的普通父会话'}],'native-empty');return true})()`);
  await waitFor('!document.querySelector(".thread .native-subagent-tasks")');
  check('empty query never fabricates native task rows', await js('document.querySelectorAll(".thread .tl-native-subagent").length===0'));
  for (const theme of ['dark', 'light']) { await js(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`); await screenshot('empty-parent-' + theme); }
  coverageGroup = 'fixture-and-evidence-integrity';
  check('strict fixtures accepted every child wire request without generic authority', fixtureViolations.length === 0, fixtureViolations);
  const finalDigests = sourceDigests();
  check('visual run used one unchanged source state', Object.keys(finalDigests).every(file => finalDigests[file] === sourceDigestsAtStart[file]), Object.keys(finalDigests).filter(file => finalDigests[file] !== sourceDigestsAtStart[file]));
  await send('Browser.close').catch(() => {});
}
main().catch(error => { console.error(error); errors.push(error.stack || error.message); process.exitCode = 1; }).finally(() => {
  saveEvidence(); socket?.close(); browser?.kill(); harness?.kill();
  for (const client of clients) client.end(); sseServer?.closeAllConnections(); sseServer?.close();
});
