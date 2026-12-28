const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
(async () => {
  const dom = new JSDOM(require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8')
    + '<div id="central"></div>', { url: 'http://127.0.0.1', runScripts: 'outside-only' });
  const ownedViews = new Set();
  try {
  global.window = dom.window; global.document = dom.window.document;
  const { createResourceLauncher, refreshRuntimeResources, flushDeferredRuntimeResources, resourceText, runtimeActionNotice } = await import('../public/runtime-resources.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const snapshot = (totalCount, liveCount = totalCount) => ({ ok: true, backendInstance: 'b', items: [], totalCount, liveCount });
  for (const count of [0, 1, 2, 3, 4, 5, 100]) ok(`${count} authority projection without denominator`, resourceText(snapshot(count)) === `${count} 个会话正在运行`);
  ok('legacy limits are ignored in count text', resourceText({ ...snapshot(100), limit: 2, hardLimit: 3 }) === '100 个会话正在运行');
  ok('unknown count does not claim zero', resourceText({}) === '运行数量暂不可用');
  ok('invalid count does not claim a running total', resourceText({ totalCount: -1 }) === '运行数量暂不可用');
  ok('external classic count uses totalCount', resourceText(snapshot(2, 1)) === '2 个会话正在运行');
  const store = createRuntimeStore(); store.seed(snapshot(2, 1));
  store.seed({ backendInstance: 'b', items: [] });
  ok('partial state seed preserves resource metadata', store.resources().totalCount === 2);
  store.seed({ backendInstance: 'new', items: [] });
  ok('backend replacement clears stale resource metadata', store.resources() === null);
  let count = 2, confirms = 0, requests = [], reads = 0, failure = null, failRead = false;
  const order = [];
  const launch = createResourceLauncher({
    read: async () => { reads++; order.push('read'); if (failRead) throw Error('fixture_read_failed'); return snapshot(count); },
    seed: s => store.seed(s),
    confirm: async () => { confirms++; return false; },
    send: async p => { requests.push(p); order.push('send'); if (failure) return failure; count++; return { ok: true, conversationId: 'fixture' }; },
  });
  const start = { action: 'start', args: { id: 'ws', epoch: 'e' } };
  let result = await launch(start);
  ok('third start is sent once without confirmation or a preflight read', result.ok && count === 3 && requests.length === 1 && confirms === 0 && order.join(',') === 'send,read');
  ok('captured start payload is sent without mutation or admission fields', requests[0] === start && JSON.stringify(start) === '{"action":"start","args":{"id":"ws","epoch":"e"}}');
  result = await launch({ action: 'resume', conversationId: 'fourth' });
  ok('fourth resume succeeds once without confirmation', result.ok && count === 4 && requests.length === 2 && confirms === 0);
  result = await launch({ action: 'open-session', args: { project: '/fixture', requestId: 'fifth' } });
  ok('fifth ordinary session succeeds without extra admission fields', result.ok && count === 5 && requests.length === 3 && !('allowThird' in requests[2].args));
  count = 100; result = await launch({ action: 'resume', conversationId: 'later' });
  ok('subsequent sessions are not capped by count', result.ok && count === 101 && requests.length === 4 && confirms === 0);
  ok('no implicit kill stop close archive or restart', requests.every(p => ['start', 'resume', 'open-session'].includes(p.action)));
  const historyFailure = { code: 'session_unavailable', error: 'fixture-path' };
  const restartNotice = runtimeActionNotice(historyFailure, 'restart');
  ok('restart explains missing history without exposing paths or promising the child survived',
    /历史.*重启/.test(restartNotice) && !/fixture-path|已保留/.test(restartNotice));
  ok('opening historical sessions keeps its own guidance', runtimeActionNotice(historyFailure) === null);
  const guardNotice = runtimeActionNotice({ code: 'tool_guard_unavailable' });
  ok('guard recovery notice preserves input and targets only the affected session', /输入已保留/.test(guardNotice) && /手动重启受影响会话/.test(guardNotice) && !/重启应用/.test(guardNotice));
  ok('busy notice still preserves the current draft', /草稿已保留/.test(runtimeActionNotice({ code: 'runtime_busy' })));
  ok('cleanup notice reports the actual pending cleanup without quota wording', runtimeActionNotice({ code: 'cleanup_pending' }) === '清理未完成。请等待清理完成后再试。');
  failure = { ok: false, code: 'spawn_failed', error: 'fixture launch failed' };
  const beforeFailure = requests.length; result = await launch(start);
  ok('actual backend error is returned unchanged exactly once', result === failure && requests.length === beforeFailure + 1 && confirms === 0);
  failure = { ok: false, code: 'runtime_limit', error: 'legacy backend rejection' };
  const beforeLegacy = requests.length; result = await launch(start);
  ok('legacy error is not confirmed retried or replaced with a quota message', result === failure && requests.length === beforeLegacy + 1 && runtimeActionNotice(result) === null);
  failRead = true; failure = null; result = await launch(start);
  ok('failed readback cannot hide an accepted launch or trigger a retry', result.ok && requests.length === beforeLegacy + 2);
  failure = { ok: false, code: 'workspace_in_use', error: 'fixture workspace conflict' }; result = await launch(start);
  ok('failed readback cannot hide the actual rejected launch', result === failure && requests.length === beforeLegacy + 3);
  ok('every completed launch has one outcome readback and no confirmation', reads === requests.length && confirms === 0);
  store.seed(snapshot(2)); store.seed({ backendInstance: 'b', items: [{ conversationId: 'pending', owner: null, lifecycle: 'error', error: 'cleanup_pending' }] });
  ok('cleanup pending cannot infer a lower count from an item', store.resources().totalCount === 2);
  store.seed(snapshot(1)); ok('only authoritative snapshot updates running count', store.resources().totalCount === 1);

  // Exercise the real view handlers; no count may open the confirmation layer.
  const state = await import('../public/runtime-state.js');
  const { createRuntimeConversation: createView } = await import('../public/runtime-conversation.js');
  const createRuntimeConversation = options => { const view = createView(options); ownedViews.add(view); return view; };
  const { openWorktreeManager } = await import('../public/worktrees.js');
  const sessions = await import('../public/runtime-sessions.js');
  const project = { path: '/fixture', name: 'Fixture' };
  const main = { id: 'main', kind: 'main', cwd: project.path, health: 'healthy', current: true };
  const created = { id: 'created', epoch: 'e', projectId: 'project', kind: 'managed', cwd: '/controlled/created',
    branch: 'pi-gui/explicit-fixture', health: 'healthy', current: false, archived: false };
  const workspaces = [main];
  let worktreeError = null, includeLegacyLimits = false;
  const owner = id => ({ backendInstance: 'ui', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id, workspaceEpoch: 'e', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'g', sessionId: 's-' + id });
  let revision = 1;
  const locator = id => ({ conversationId: id, nativeSessionId: 's-' + id, projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'e' });
  const item = (id, live = false) => ({ conversationId: id, nativeSessionId: 's-' + id, createdAt: '2026-01-01', revision,
    workspace: { branch: 'branch-' + id, projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'e' },
    owner: live ? owner(id) : null, lifecycle: live ? 'ready' : 'dormant', activity: 'idle', error: null });
  let items = [item('history')], total = 2, posts = [], gets = 0, historyReads = 0, launchError = null;
  const uiSnapshot = () => ({ ...snapshot(total, total - 1), backendInstance: 'ui', items: structuredClone(items),
    ...(includeLegacyLimits ? { limit: 2, hardLimit: 3 } : {}) });
  global.fetch = async (url, options = {}) => ({ json: async () => {
    if (String(url).startsWith('/api/worktrees') && !options.body) return { ok: true, projectId: 'project', contextGeneration: 1, items: workspaces };
    if (String(url).includes('/api/runtime-sessions?')) { historyReads++; return { ok: true, locator: locator('history'), messages: [{ role: 'user', text: 'safe historical fixture' }] }; }
    if (!options.body) { gets++; return uiSnapshot(); }
    const p = JSON.parse(options.body); posts.push(p);
    if (p.action === 'restart-impact') return { ok: true, version: 'a'.repeat(64), impact: {
      turn: false, compaction: false, approvals: 0, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false,
    } };
    if (p.action === 'prepare') return worktreeError?.action === 'prepare' ? worktreeError.result
      : { ok: true, nonce: 'fixture-nonce', plan: { branch: p.branch || 'generated-branch', sourceHash: 'e'.repeat(40), mainDirty: false } };
    if (p.action === 'create') {
      if (worktreeError?.action === 'create') return worktreeError.result;
      workspaces.push(created);
      return { ok: true, workspace: created };
    }
    if (p.action === 'close') { total--; revision++; items = items.map(i => i.conversationId === p.owner.conversationId ? { ...i, owner: null, lifecycle: 'dormant', revision } : i); return { ok: true }; }
    if (['start', 'resume'].includes(p.action)) {
      if (launchError) return launchError;
      total++; revision++; const id = p.action === 'start' ? p.args.id : p.conversationId;
      items = [...items.filter(i => i.conversationId !== id), item(id, true)]; return { ok: true, conversationId: id };
    }
    return { ok: true };
  } });
  const until = async test => { for (let n = 0; n < 100; n++) { if (test()) return; await new Promise(r => setImmediate(r)); } throw Error('resource_ui_timeout'); };
  const btn = (host, text) => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  const centralHost = document.querySelector('#central'), layer = document.querySelector('#confirmLayer');
  const central = createRuntimeConversation({ host: centralHost });
  const sidebar = await import('../public/sessions.js');
  let row;
  const menu = label => {
    row?.remove();
    row = sidebar.createSidebarPreviewRow({ conversationId: 'history', sessionId: 's-history', title: 'History' }, () => central.show('history'), project.path);
    document.body.append(row); row.querySelector('.pj-sess-menu-trigger').click();
    return btn(document.querySelector('#actionMenu'), label);
  };
  const settled = async label => { await until(() => Boolean(menu(label)) && !btn(document.querySelector('#actionMenu'), label).disabled); };
  state.seedRuntimeSnapshot(uiSnapshot()); sidebar.setSelectedSession('history');
  ok('dormant on restart never auto-spawns before user opens it', posts.length === 0);
  central.show('history');
  await settled('关闭会话');
  ok('opening historical session loads history and auto-resumes once without confirmation or quota wording',
    historyReads === 1 && posts.filter(p => p.action === 'resume').length === 1 && layer.hidden && !centralHost.textContent.includes('名额'));
  ok('auto-resume sends only its captured conversation without a command or approval',
    JSON.stringify(posts.find(p => p.action === 'resume')) === '{"action":"resume","conversationId":"history"}');
  ok('third readback updates the authoritative count without a duplicate central counter', state.runtimeStore.resources().totalCount === 3 && !centralHost.querySelector('.runtime-resource-count'));
  menu('关闭会话').click(); await until(() => !layer.hidden);
  layer.querySelector('button.danger').click(); await settled('恢复会话');
  await until(() => centralHost.textContent.includes('safe historical fixture'));
  ok('close preserves dormant conversation and reads back actual count without auto-restarting',
    state.runtimeStore.get('history').item.lifecycle === 'dormant' && state.runtimeStore.resources().totalCount === 2
    && posts.filter(p => p.action === 'resume').length === 1);
  total = 3; state.seedRuntimeSnapshot(uiSnapshot());
  const fourthResume = menu('恢复会话'); fourthResume.click(); fourthResume.click();
  await settled('关闭会话');
  ok('sidebar fourth succeeds once without duplicate clicks and retains live composer', state.runtimeStore.resources().totalCount === 4 && posts.filter(p => p.action === 'resume').length === 2 && !btn(centralHost, '发送').disabled && layer.hidden);
  ok('explicit sidebar resume does not send the automatic recovery flag',
    JSON.stringify(posts.filter(p => p.action === 'resume')[1]) === '{"action":"resume","conversationId":"history"}');
  menu('关闭会话').click(); await until(() => !layer.hidden);
  layer.querySelector('button.danger').click(); await settled('恢复会话');
  launchError = { ok: false, error: 'fixture launch failed', code: 'spawn_failed' };
  menu('恢复会话').click(); await settled('恢复会话');
  await until(() => document.querySelector('#toasts').textContent.includes('fixture launch failed'));
  ok('sidebar displays actual launch failure without retry or hiding history', posts.filter(p => p.action === 'resume').length === 3 && centralHost.textContent.includes('safe historical fixture') && layer.hidden);
  row.remove(); launchError = null;

  // Provisioning a Worktree and starting its session now require two distinct user actions.
  const modal = document.querySelector('#modalCard'), confirm = document.querySelector('#confirmCard');
  const actions = () => posts.map(p => p.action).join(',');
  const create = () => btn(modal, '创建工作区');
  const branch = () => modal.querySelector('.wt-form label:last-of-type input');
  const notice = () => modal.querySelector('.wt-notice').textContent;
  const requestCreate = branchName => { branch().value = branchName; create().click(); };
  const propose = async branchName => { requestCreate(branchName); await until(() => !layer.hidden); };
  total = 4; posts = [];
  openWorktreeManager(project);
  await until(() => modal.querySelector('[data-workspace-id="main"]'));
  ok('explicit manager opens an editable optional branch field without provisioning', branch().value === '' && !branch().disabled && posts.length === 0);
  await propose('fixture/cancel');
  btn(confirm, '取消').click(); await until(() => layer.hidden && !create().disabled);
  ok('cancel confirmation allows only preflight, no create or start', actions() === 'prepare');
  posts = [];
  await propose('fixture/escape');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => layer.hidden && !create().disabled);
  ok('Escape cancels confirmation without creating or starting', actions() === 'prepare');
  posts = []; worktreeError = { action: 'prepare', result: { ok: false, error: 'branch_conflict' } };
  requestCreate('fixture/conflict'); await until(() => notice() === 'branch_conflict' && !create().disabled);
  ok('failed preflight is surfaced and never proceeds to confirmation, create or start', actions() === 'prepare' && layer.hidden);
  posts = []; worktreeError = { action: 'create', result: { ok: false, error: 'partial_creation' } };
  await propose('fixture/partial');
  btn(confirm, '创建工作区').click(); await until(() => notice() === 'partial_creation' && !create().disabled);
  ok('failed create is surfaced and cannot start a session', actions() === 'prepare,create' && !modal.querySelector('[data-workspace-id="created"]'));
  posts = []; worktreeError = null;
  branch().value = created.branch;
  modal.querySelector('.wt-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => !layer.hidden);
  ok('explicit form submit preflights the actual entered branch and project context, then waits for confirmation',
    actions() === 'prepare' && JSON.stringify(posts[0]) === JSON.stringify({ action: 'prepare', project: project.path, source: 'HEAD', branch: created.branch, contextGeneration: 1 })
    && confirm.textContent.includes(created.branch));
  btn(confirm, '创建工作区').click();
  await until(() => modal.querySelector('[data-workspace-id="created"]') && !create().disabled);
  ok('confirmed create sends only the nonce and context, shows the created workspace, never auto-starts', layer.hidden
    && actions() === 'prepare,create' && JSON.stringify(posts[1]) === '{"action":"create","nonce":"fixture-nonce","contextGeneration":1}'
    && modal.querySelector('[data-workspace-id="created"]').textContent.includes(created.branch));

  sessions.configureRuntimeSessions({ focusView: () => {} });
  const openCreatedSession = async () => {
    modal.querySelector('[data-workspace-id="created"] .row-action-trigger').click();
    btn(document.querySelector('#actionMenu'), '独立会话').click();
    await until(() => modal.querySelector('.runtime-list [data-conversation-id]'));
  };
  await openCreatedSession();
  ok('explicit session controls do not start a created workspace on open', actions() === 'prepare,create');
  launchError = { ok: false, error: 'fixture start failed', code: 'spawn_failed' };
  btn(modal, '启动此工作区').click(); await until(() => notice().includes('fixture start failed'));
  await new Promise(resolve => setImmediate(resolve));
  ok('explicit start failure shows the backend error once without reporting a running session',
    actions() === 'prepare,create,start' && layer.hidden && total === 4);
  btn(modal, '关闭').click();
  openWorktreeManager(project);
  await until(() => modal.querySelector('[data-workspace-id="created"]'));
  await openCreatedSession();
  ok('the created workspace stays reachable in the manager and retry remains explicit',
    actions() === 'prepare,create,start' && !btn(modal, '启动此工作区').disabled);
  launchError = null; posts = [];
  btn(modal, '启动此工作区').click();
  await until(() => modal.querySelector('.runtime-resource-count').textContent === '5 个会话正在运行' && !btn(modal, '关闭会话').disabled);
  ok('subsequent explicit start succeeds once, with no runtime count confirmation', actions() === 'start' && layer.hidden);
  ok('start only sends the created workspace identity, not guessed identifiers', JSON.stringify(posts[0].args) === '{"id":"created","epoch":"e"}');
  btn(modal, '关闭').click();

  posts = []; sessions.openRuntimeSessions(project, { id: 'legacy', epoch: 'e', projectId: 'project' });
  await until(() => modal.querySelector('[data-conversation-id]'));
  btn(modal, '启动此工作区').click();
  await until(() => modal.querySelector('.runtime-resource-count').textContent === '6 个会话正在运行' && !btn(modal, '关闭会话').disabled);
  ok('legacy workspace starts subsequent session once without confirmation', posts.filter(p => p.action === 'start').length === 1 && layer.hidden);
  ok('legacy workspace start sends no admission fields', JSON.stringify(posts.find(p => p.action === 'start').args) === '{"id":"legacy","epoch":"e"}');
  posts = []; btn(modal, '关闭会话').click(); confirm.querySelector('button.danger').click(); await until(() => btn(modal, '恢复会话'));
  ok('legacy close keeps the captured full owner', JSON.stringify(posts.find(p => p.action === 'close')?.owner) === JSON.stringify(owner('legacy')));
  btn(modal, '恢复会话').click(); await until(() => !btn(modal, '重启').disabled);
  ok('legacy resume is allowed at count five without confirmation', posts.filter(p => p.action === 'resume').length === 1 && !('allowThird' in posts.find(p => p.action === 'resume')) && layer.hidden);
  btn(modal, '重启').click(); await until(() => posts.some(p => p.action === 'restart') && !btn(modal, '重启').disabled);
  ok('legacy restart checks only the captured workspace before an idle restart', layer.hidden && posts.filter(p => p.action === 'restart-impact').length === 1
    && JSON.stringify(posts.find(p => p.action === 'restart-impact').owner) === JSON.stringify(owner('legacy')) && posts.find(p => p.action === 'restart').args.confirmed === false);
  ok('legacy restart retains its captured owner and sends once', posts.filter(p => p.action === 'restart').length === 1 && JSON.stringify(posts.find(p => p.action === 'restart').owner) === JSON.stringify(owner('legacy')));
  revision++; items = items.map(i => i.conversationId === 'history' ? { ...i, revision, error: 'cleanup_pending' } : i);
  state.seedRuntimeSnapshot(uiSnapshot()); central.show('history');
  modal.querySelector('[data-conversation-id="history"]').click();
  ok('ordinary and explicit workspace cleanup states retain failure semantics without quota wording', centralHost.querySelector('.rtc-state').textContent === '清理未完成' && [...modal.querySelectorAll('.modal-desc')].some(n => n.textContent === '清理未完成') && !modal.textContent.includes('名额'));
  btn(modal, '关闭').click(); central.dispose();

  // Text deltas never ask for snapshots. Lifecycle transitions use one in-flight
  // read plus a trailing read when newer lifecycle events arrive during it.
  let releaseRead, held = false; const baseFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (String(url) === '/api/runtime-sessions' && !options.body && held) { gets++; return { json: () => new Promise(resolve => { releaseRead = () => { held = false; resolve(uiSnapshot()); }; }) }; }
    return baseFetch(url, options);
  };
  // Startup recovery owns the first authoritative registry read. Lifecycle
  // notifications observed during that read must not start a competing GET.
  const startupOwner = owner('created');
  state.setRuntimeTransport({ online: true, recovering: true });
  const beforeStartupGets = gets;
  state.observeRuntimeFrame({ type: 'runtime_state', owner: startupOwner,
    item: { ...item('created', true), lifecycle: 'starting', revision: revision + 1 } });
  state.observeRuntimeFrame({ type: 'runtime_state', owner: startupOwner,
    item: { ...item('created', true), lifecycle: 'ready', revision: revision + 2 } });
  state.observeRuntimeFrame({ type: 'runtime_closed', backendInstance: 'ui', conversationId: 'created', owner: startupOwner,
    item: { ...item('created'), lifecycle: 'dormant', revision: revision + 3 } });
  await new Promise(resolve => setImmediate(resolve));
  ok('startup lifecycle transitions do not compete with recovery registry read', gets === beforeStartupGets);
  state.setRuntimeTransport({ online: true, recovering: false });
  await flushDeferredRuntimeResources();
  ok('registry read resumes once after recovery owns startup', gets === beforeStartupGets + 1);
  held = true;
  const priorTransport = refreshRuntimeResources();
  await until(() => releaseRead);
  held = false;
  state.setRuntimeTransport({ online: false, recovering: true });
  await refreshRuntimeResources({ afterMutation: true });
  state.setRuntimeTransport({ online: true, recovering: false });
  const tail = flushDeferredRuntimeResources();
  await new Promise(resolve => setImmediate(resolve));
  const startedTail = gets === beforeStartupGets + 3;
  releaseRead();
  await Promise.all([priorTransport, tail]);
  ok('old transport GET cannot absorb a new lifecycle read after recovery', startedTail && gets === beforeStartupGets + 3);
  releaseRead = null;
  state.seedRuntimeSnapshot(uiSnapshot()); const beforeGets = gets;
  for (let n = 1; n <= 100; n++) state.observeRuntimeFrame({ type: 'runtime_event', owner: owner('created'), eventSequence: n, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x' } } });
  ok('100 deltas trigger zero resource reads', gets === beforeGets);
  held = true;
  for (let n = 1; n <= 20; n++) state.observeRuntimeFrame({ type: 'runtime_state', owner: owner('created'), item: { ...item('created', true), revision: revision + n, lifecycle: n % 2 ? 'starting' : 'ready' } });
  await until(() => releaseRead);
  ok('20 lifecycle changes share one in-flight snapshot', gets === beforeGets + 1);
  releaseRead(); await until(() => gets === beforeGets + 2);
  ok('one trailing refresh reconciles latest lifecycle', gets === beforeGets + 2);
  await new Promise(r => setImmediate(r));
  // Cross-view snapshot requests have no backend revision for resource counts.
  // A delayed earlier response must never roll back the newer readback.
  const { fetchRuntimeSessions } = await import('../public/api.js');
  let finishOld;
  global.fetch = async () => ({ json: () => new Promise(resolve => { finishOld = resolve; }) });
  const oldRead = fetchRuntimeSessions(); await until(() => finishOld);
  global.fetch = async () => ({ json: async () => ({ ...uiSnapshot(), totalCount: 100, liveCount: 99 }) });
  state.seedRuntimeSnapshot(await fetchRuntimeSessions());
  finishOld({ ...uiSnapshot(), totalCount: 2, liveCount: 1 }); state.seedRuntimeSnapshot(await oldRead);
  ok('late older snapshot cannot roll resource count back', state.runtimeStore.resources().totalCount === 100);
  state.seedRuntimeSnapshot(null); state.seedRuntimeSnapshot({ ok: true });
  ok('malformed snapshot preserves confirmed running count', state.runtimeStore.resources().totalCount === 100);

  const { launchRuntimeSession, stopRuntimeCompaction, compactionStopPending } = await import('../public/runtime-resources.js');
  const stale = [];
  for (const operation of ['resume', 'stop-compaction']) for (const phase of ['action', 'readback']) {
    const gate = Promise.withResolvers();
    const id = operation + '-' + phase, compact = operation === 'stop-compaction';
    const active = { ...item(id, true), compacting: compact, compactionId: compact ? 'compact-' + id : null };
    state.seedRuntimeSnapshot({ ...uiSnapshot(), items: [compact ? active : item(id)] });
    const record = state.runtimeStore.get(id);
    let reads = 0;
    global.fetch = async (_, options = {}) => {
      if (options.body) {
        if (phase === 'action') await gate.promise;
        return Response.json({ ok: true, conversationId: id, owner: active.owner });
      }
      reads++;
      await gate.promise;
      return Response.json({ ...uiSnapshot(), totalCount: 999, items: [
        { ...active, revision: active.revision + 1, compacting: false, compactionId: null },
      ] });
    };
    const action = compact ? stopRuntimeCompaction(record) : launchRuntimeSession({ action: 'resume', conversationId: id });
    if (phase === 'readback') await until(() => reads === 1);
    state.setRuntimeTransport({ online: false, recovering: true });
    gate.resolve();
    const receipt = await action;
    if (reads !== Number(phase === 'readback') || state.runtimeStore.resources().totalCount === 999
      || (compact ? !record.item.compacting || compactionStopPending(record) : record.owner || !receipt?.ok)) stale.push(id);
    state.setRuntimeTransport({ online: true, recovering: false });
  }
  ok('neither an old receipt nor an old GET can race recovery: ' + stale.join(', '), !stale.length);

  global.fetch = baseFetch;
  includeLegacyLimits = true;
  for (const count of [2, 3, 4, 100]) {
    const workspace = { ...created, id: `explicit-${count}`, epoch: `epoch-${count}`, branch: `fixture/${count}` };
    total = count; posts = [];
    sessions.openRuntimeSessions(project, workspace);
    await until(() => modal.querySelector('.runtime-resource-count').textContent === `${count} 个会话正在运行`);
    const startButton = btn(modal, '启动此工作区');
    ok(`${count} running: explicit start stays enabled and displays no legacy limits`, !startButton.disabled
      && modal.querySelector('.runtime-resource-count').textContent === `${count} 个会话正在运行`);
    startButton.click(); startButton.click();
    await until(() => modal.querySelector('.runtime-resource-count').textContent === `${count + 1} 个会话正在运行` && !btn(modal, '关闭会话').disabled);
    ok(`${count + 1} running: explicit start sends only workspace id and epoch once without a quota prompt`, layer.hidden
      && JSON.stringify(posts) === JSON.stringify([{ action: 'start', args: { id: workspace.id, epoch: workspace.epoch } }]));
    btn(modal, '关闭').click();
  }
  console.log(`\n${checks}/${checks} runtime-resources assertions passed`);
  } finally { for (const view of ownedViews) view.dispose(); dom.window.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
