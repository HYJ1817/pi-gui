/* P4-E：后台会话完成/失败/中断提示。
 *
 * 这里钉住两件事：
 *   1. 终态只来自真实生命周期证据（generationResult / assistant stopReason /
 *      bridge 在一次运行中退出 / 用户 Stop 成功），并且每轮只记一次；
 *   2. 统一侧栏按会话区分终态，后台更新不切会话、不抢焦点，点击才定位。
 *
 * 全部使用 fixture：不启 Pi、不发真实网络、不写用户数据。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const waitFor = async (fn, label) => {
    for (let i = 0; i < 80; i++) { if (fn()) return true; await tick(); }
    throw new Error('等待超时：' + label);
  };

  /* ---------- 后端：终态归一、去重与焦点竞态 ---------- */
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4e-runtime-'));
  const cwd = path.join(dir, 'A');
  fs.mkdirSync(cwd);
  const workspace = { projectId: 'project', repoId: 'repo', workspaceId: 'A', workspaceEpoch: 'epoch-A', cwd, root: cwd, branch: 'A' };
  const published = [];
  let adapter = null;
  let focusGate = null;
  let failFocus = false;
  let abortOk = true;
  let abortThrows = false;
  const registry = createRuntimeRegistry({
    dataDir: dir,
    publish: event => published.push(event),
    resolveWorkspace: async () => ({ ...workspace }),
    validateWorkspace: async () => {},
    onFocus: async () => { if (failFocus) throw new Error('focus failed'); if (focusGate) await focusGate; },
    factory: async (context, emit) => {
      adapter = {
        context, emit,
        start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
        getState: () => ({ state: 'ready', stop: null }),
        send: () => {},
        abortAndWait: async () => {
          if (abortThrows) throw new Error('abort crashed');
          return abortOk ? { ok: true, evidence: 'abort-response' } : { ok: false, code: 'stop_unconfirmed' };
        },
        request: async cmd => cmd.type === 'get_state' ? { sessionId: 'native-A', isStreaming: false } : { messages: [] },
        dispose: async () => {},
      };
      return adapter;
    },
  });

  try {
    const started = await registry.start({ id: 'A', epoch: 'epoch-A' });
    await tick();
    const id = started.conversationId;
    let owner = registry.getOwner(id);
    const item = () => registry.snapshot().items.find(entry => entry.conversationId === id);
    let bridgeRun = 1;
    const emit = event => adapter.emit({ bridgeRun, ...event });
    const settle = (generationResult, extra = {}) => emit({ type: 'agent_settled', ...(generationResult ? { generationResult } : {}), ...extra });

    ok('初始没有终态', item().outcome === null);

    emit({ type: 'agent_start' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    settle({ requestId: 'r1', outcome: 'success', hasVisibleOutput: true });
    ok('成功 generationResult → 已完成，且仍保留 attention', item().outcome?.kind === 'completed'
      && item().outcome.reason === 'generation_completed' && item().outcome.sequence === 1
      && item().attention === true && item().activity === 'idle');

    await registry.focus(owner);
    ok('聚焦该会话后终态被读掉', item().outcome === null && item().attention === false);
    await registry.blur(owner);
    settle({ requestId: 'r1', outcome: 'success', hasVisibleOutput: true });
    ok('已读掉的终态不会被迟到的重复 settled 重新点亮', item().outcome === null
      && item().attention === false);

    emit({ type: 'agent_start' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    settle(null);
    ok('没有 generationResult 时退回真实 assistant stopReason', item().outcome?.kind === 'completed');
    const fallbackSequence = item().outcome.sequence;

    emit({ type: 'agent_start' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } });
    settle(null);
    ok('assistant stopReason=error → 失败', item().outcome?.kind === 'failed'
      && item().outcome.reason === 'generation_failed' && item().outcome.sequence === fallbackSequence + 1);

    emit({ type: 'agent_start' });
    await registry.command(owner, { type: 'abort' });
    const abortSequence = item().outcome?.sequence;
    ok('运行中用户 Stop 成功 → 已中断（用户取消）并标记未读', item().outcome?.kind === 'interrupted'
      && item().outcome.reason === 'user_cancelled' && item().activity === 'idle' && item().attention === true);
    settle({ requestId: 'r-abort', outcome: 'success', hasVisibleOutput: true });
    ok('随后迟到的成功 settled 不覆盖用户中断，也不重复计数', item().outcome?.kind === 'interrupted'
      && item().outcome.sequence === abortSequence);

    emit({ type: 'agent_start' });
    abortOk = false;
    const failedAbort = await registry.command(owner, { type: 'abort' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    settle(null);
    ok('Stop 未被确认时，后续正常完成不会误报为已中断', failedAbort.ok === false
      && item().outcome?.kind === 'completed');
    abortOk = true;
    emit({ type: 'stop_state', pending: false });

    emit({ type: 'agent_start' });
    abortThrows = true;
    await assert.rejects(() => registry.command(owner, { type: 'abort' }));
    abortThrows = false;
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    settle(null);
    ok('Stop 请求异常也不会把后续正常完成误报为中断', item().outcome?.kind === 'completed');
    emit({ type: 'stop_state', pending: false });

    emit({ type: 'agent_start' });
    settle(null);
    ok('没有可确认证据时只报未知终态', item().outcome?.kind === 'unknown'
      && item().outcome.reason === 'unconfirmed');

    emit({ type: 'agent_start' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse' } });
    settle(null, { aborted: true });
    ok('真实 aborted settled → 已中断，不由 toolUse 误判为未知', item().outcome?.kind === 'interrupted'
      && item().outcome.reason === 'user_cancelled');

    emit({ type: 'agent_start' });
    settle({ requestId: 'aborted-success', outcome: 'success', hasVisibleOutput: true }, { aborted: true });
    ok('aborted 优先于迟到的成功摘要', item().outcome?.kind === 'interrupted'
      && item().outcome.reason === 'user_cancelled');

    emit({ type: 'agent_start' });
    emit({ type: 'bridge_status', state: 'error', bridgeRun: 1 });
    const crashSequence = item().outcome?.sequence;
    ok('运行中 bridge 退出 → 已中断（运行不可用）', item().outcome?.kind === 'interrupted'
      && item().outcome.reason === 'runtime_unavailable' && item().lifecycle === 'error');
    settle(null);
    ok('bridge 崩溃后的空 settled 不覆盖已记录的中断', item().outcome?.kind === 'interrupted'
      && item().outcome.sequence === crashSequence);

    emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });
    await registry.command(owner, { type: 'prompt', id: 'preflight', message: 'fixture' });
    emit({ type: 'response', command: 'prompt', id: 'preflight', success: false,
      generationResult: { requestId: 'preflight', outcome: 'failed', failure: { class: 'model_unavailable' }, hasVisibleOutput: false } });
    ok('prompt preflight 失败也记录真实终态', item().outcome?.kind === 'failed'
      && item().outcome.reason === 'generation_failed' && item().error === 'generation_failed');

    await registry.focus(owner);
    emit({ type: 'bridge_status', state: 'error', bridgeRun: 1 });
    ok('空闲时 bridge 断开不伪造任务终态', item().outcome === null);
    emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });

    await registry.blur(owner);
    emit({ type: 'agent_start' });
    settle({ requestId: 'race-1', outcome: 'success', hasVisibleOutput: true });
    const seen = item().outcome;
    ok('后台完成先记下一条终态', seen?.kind === 'completed');

    let releaseFocus;
    focusGate = new Promise(resolve => { releaseFocus = resolve; });
    const focusing = registry.focus(owner);
    await tick();
    emit({ type: 'agent_start' });
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } });
    settle(null);
    const duringFocus = item().outcome;
    releaseFocus();
    focusGate = null;
    await focusing;
    ok('聚焦期间新到的终态不被这次聚焦吞掉', duringFocus?.kind === 'failed'
      && item().outcome?.sequence === duringFocus.sequence && item().focused === true);
    await registry.focus(owner);
    ok('再次聚焦才清掉当前终态', item().outcome === null);

    emit({ type: 'agent_start' });
    settle({ requestId: 'focused-run', outcome: 'success', hasVisibleOutput: true });
    ok('用户正看着的会话不生成后台提示', item().outcome === null);

    await registry.blur(owner);
    emit({ type: 'agent_start' });
    settle({ requestId: 'fail-focus', outcome: 'success', hasVisibleOutput: true });
    const beforeFailedFocus = item().outcome?.sequence;
    failFocus = true;
    await assert.rejects(() => registry.focus(owner));
    failFocus = false;
    ok('聚焦失败不会丢掉已有终态', item().outcome?.sequence === beforeFailedFocus && item().focused === false);

    bridgeRun = 2;
    emit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 });
    owner = registry.getOwner(id);
    ok('bridge generation 变化后旧终态作废', item().outcome === null);

    emit({ type: 'agent_start' });
    settle({ requestId: 'clear-on-prompt', outcome: 'success', hasVisibleOutput: true });
    ok('新一轮结束仍能记录', item().outcome?.kind === 'completed');
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    await registry.command(owner, { type: 'prompt', id: 'next', message: 'next' });
    ok('提交新任务立即清掉上一轮终态', item().outcome === null && item().activity === 'running');

    /* 复审回归：失败结果也必须走 recordOutcome 的一次性收口。 */
    emit({ type: 'agent_start' });
    settle({ requestId: 'dup-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('后台失败同时记录终态、错误与未读', item().outcome?.kind === 'failed'
      && item().error === 'generation_failed' && item().attention === true);

    await registry.focus(owner);
    ok('聚焦读掉失败终态与未读点，但保留详情错误', item().outcome === null
      && item().attention === false && item().error === 'generation_failed');

    settle({ requestId: 'dup-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('同一轮重复失败 settled 不重新点亮终态或 attention', item().outcome === null
      && item().attention === false);

    emit({ type: 'agent_start' });
    settle({ requestId: 'focused-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('用户正看着的会话失败只记录详情错误，不产生未读点', item().outcome === null
      && item().attention === false && item().error === 'generation_failed');

    await registry.blur(owner);
    emit({ type: 'agent_start' });
    settle({ requestId: 'retry-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('后台失败在下一轮开始前保持可见', item().error === 'generation_failed'
      && item().outcome?.kind === 'failed');

    emit({ type: 'agent_start' });
    ok('自动重试的新 agent_start 清掉上一轮失败错误', item().error === null
      && item().outcome === null);

    settle({ requestId: 'retry-success', outcome: 'success', hasVisibleOutput: true });
    ok('自动重试成功后不再保留上次失败错误', item().error === null
      && item().outcome?.kind === 'completed');

    settle({ requestId: 'retry-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('新轮成功后迟到的旧失败帧不覆盖终态或 error', item().outcome?.kind === 'completed'
      && item().error === null);

    await registry.focus(owner);
    settle({ requestId: 'retry-fail', outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false });
    ok('已读后迟到的失败帧不重新点亮 attention', item().outcome === null
      && item().attention === false && item().error === null);
  } finally {
    try { await registry.dispose(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  /* ---------- 前端：实际统一侧栏、独立会话面板、状态与点击定位 ---------- */
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.CustomEvent = dom.window.CustomEvent;

  const sessions = await import('../public/sessions.js');
  const { configureRuntimeSessions, openRuntimeSessions } = await import('../public/runtime-sessions.js');
  const { observeRuntimeFrame, observeRecoveredRuntimeFrame, onRuntimeChange, runtimeStore, seedRuntimeSnapshot, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const { runtimeSessionAction } = await import('../public/api.js');
  const { createSessionFocus, createSessionSelection } = await import('../public/session-selection.js');
  const { S } = await import('../public/state.js');
  const project = { path: '/fixture' };
  const workspaceAt = { cwd: project.path, root: project.path, branch: 'main', projectId: 'project', repoId: 'repo', workspaceId: 'main', workspaceEpoch: 'epoch' };
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'main',
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'one', sessionId: 's-' + id });
  const record = (id, createdAt, over = {}) => ({ kind: 'project', conversationId: id, createdAt, revision: 1, title: `会话 ${id}`,
    workspace: workspaceAt, owner: null, nativeSessionId: over.owner?.sessionId ?? null,
    lifecycle: 'dormant', activity: 'idle', hasHistory: false,
    attention: false, focused: false, error: null, stop: null, outcome: null, ...over });
  const outcome = (kind, sequence) => ({ kind, reason: kind === 'completed' ? 'generation_completed'
    : kind === 'failed' ? 'generation_failed' : kind === 'interrupted' ? 'user_cancelled' : 'unconfirmed', sequence });

  let items = [
    record('A', '2026-01-01T00:00:01.000Z', { owner: owner('A'), lifecycle: 'ready', attention: true, outcome: outcome('completed', 1), revision: 10 }),
    record('B', '2026-01-01T00:00:02.000Z', { owner: owner('B'), lifecycle: 'ready', attention: true, error: 'generation_failed', outcome: outcome('failed', 1), revision: 11 }),
    record('C', '2026-01-01T00:00:03.000Z', { owner: owner('C'), lifecycle: 'ready', attention: true, outcome: outcome('interrupted', 1), revision: 12 }),
    record('D', '2026-01-01T00:00:04.000Z'),
  ];
  const snapshot = () => ({ ok: true, backendInstance: 'backend', items: structuredClone(items) });
  const requests = [], switches = [], legacySwitches = [];
  const syncFocus = createSessionFocus({
    focus: owner => runtimeSessionAction({ action: 'focus', owner }),
    blur: owner => runtimeSessionAction({ action: 'blur', owner }),
  });
  const syncSelected = () => syncFocus(runtimeStore.get(selection.selected)?.owner ?? null);
  const selection = createSessionSelection({
    lookup: id => runtimeStore.get(id),
    present: ({ id }) => {
      switches.push(id);
      sessions.setSelectedSession(id);
      syncSelected();
    },
  });
  onRuntimeChange(syncSelected);
  sessions.setSessionOpenHandler(session => selection.select(session.conversationId));
  configureRuntimeSessions({ focusView: id => legacySwitches.push(id) });
  global.fetch = async (url, options = {}) => ({ json: async () => {
    if (!options.body) return url === '/api/sessions' ? { ok: true, sessions: [] } : snapshot();
    const body = JSON.parse(options.body);
    requests.push(body);
    if (body.action === 'restart-impact') return { ok: true, version: 'a'.repeat(64), impact: {
      turn: false, compaction: false, approvals: 0, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false,
    } };
    if (body.action === 'focus') {
      const target = body.owner.conversationId;
      const row = items.find(entry => entry.conversationId === target);
      if (!row?.owner || JSON.stringify(row.owner) !== JSON.stringify(body.owner)) return { ok: false, code: 'stale_runtime' };
      items = items.map(entry => entry === row
        ? { ...entry, focused: true, attention: false, outcome: null, revision: entry.revision + 1 }
        : { ...entry, focused: false });
      const updated = items.find(entry => entry.conversationId === target);
      /* 用实际后端帧的形状验证：请求回执不是读取终态的来源。 */
      setImmediate(() => observeRuntimeFrame({ type: 'runtime_state', owner: body.owner, item: updated }));
      return { ok: true, item: updated };
    }
    return { ok: true, data: { messages: [] } };
  } });

  const projectRow = document.createElement('div');
  document.querySelector('#projects').append(projectRow);
  const outside = document.createElement('input'); document.body.append(outside); outside.focus();
  S.hasProject = true;
  seedRuntimeSnapshot(snapshot());
  await sessions.renderSidebarSessions(projectRow, project);
  const list = document.querySelector('#pjSessionsBox .pj-sess-list');
  const rows = () => [...list.querySelectorAll('.pj-sess[data-conversation-id]')];
  const row = id => rows().find(entry => entry.dataset.conversationId === id);
  const primary = id => row(id).querySelector('.pj-sess-primary');
  const hasStatus = (id, kind, text) => row(id).dataset.outcome === kind
    && row(id).querySelector('.pj-sess-time').textContent === text
    && primary(id).getAttribute('aria-label').split('，').includes(text);
  const modal = document.querySelector('#modal');
  const modalRow = id => modal.querySelector(`.runtime-list [data-conversation-id="${id}"]`);
  const modalButton = text => [...modal.querySelectorAll('button')].find(entry => entry.textContent === text);

  ok('完成/失败/中断/休眠各占统一列表一行', rows().length === 4);
  ok('完成终态有独立文案和可访问名称', hasStatus('A', 'completed', '已完成')
    && primary('A').getAttribute('aria-label').includes('，未读'));
  ok('失败与中断分别由统一行状态和可访问名称表达', hasStatus('B', 'failed', '失败') && hasStatus('C', 'interrupted', '已中断'));
  ok('dormant 行不冒充终态且仍能打开', !row('D').dataset.outcome && primary('D').matches('button:not([disabled])'));
  ok('载入不抢焦点、不选中会话、不发送资源 focus', document.activeElement === outside
    && !rows().some(entry => entry.classList.contains('on')) && switches.length === 0 && requests.length === 0);

  /* 这些仍是显式独立会话列表的行为，不再由聚合入口打开。 */
  primary('D').focus();
  openRuntimeSessions(project);
  await waitFor(() => modalRow('D'), '显式打开独立会话列表');
  ok('独立会话列表仅在显式打开后显示，不导航、不发 focus', !modal.hidden && requests.length === 0 && legacySwitches.length === 0);
  ok('独立会话列表显示尚未启动的已关闭会话', modalRow('D').textContent.includes('已关闭') && !modalRow('D').dataset.outcome);
  modalButton('关闭').click();
  ok('关闭独立列表后回到原侧栏焦点', modal.hidden && document.activeElement === primary('D'));

  const liveD = record('D', '2026-01-01T00:00:04.000Z', {
    owner: owner('D'), lifecycle: 'ready', attention: true, outcome: outcome('unknown', 1), revision: 13,
  });
  items = items.map(entry => entry.conversationId === 'D' ? liveD : entry);
  observeRuntimeFrame({ type: 'runtime_state', owner: owner('D'), item: liveD });
  ok('未知终态与其它状态区分', hasStatus('D', 'unknown', '已结束'));
  ok('后台更新不加聚合行、不弹窗，保留用户焦点和导航目标', rows().length === 4
    && !list.querySelector('.pj-runtime-results') && modal.hidden && document.activeElement === primary('D')
    && switches.length === 0 && requests.length === 0);

  openRuntimeSessions(project);
  await waitFor(() => modalRow('D'), '显示更新后的终态');
  ok('显式 Runtime 列表行区分失败与未确认并保留未读提示', modalRow('B').textContent.includes('失败 · 未读')
    && modalRow('D').textContent.includes('已结束 · 未读')
    && modalRow('B').dataset.outcome === 'failed' && modalRow('D').dataset.outcome === 'unknown');
  modalRow('C').click();
  const details = () => modal.querySelector('.runtime-body .modal-desc').textContent;
  ok('显式选择的详情把中断与生成失败区分开', details().includes('已中断') && !details().includes('生成失败'));
  await waitFor(() => legacySwitches.includes('C') && !modalRow('C')?.dataset.outcome, '显式列表打开 C');
  ok('点击独立列表具体结果才发一次 focus 给正确的 owner，并清除未读', requests.filter(request => request.action === 'focus').length === 1
    && requests[0].owner.conversationId === 'C' && !modalRow('C').textContent.includes('未读') && details().includes('就绪'));
  const restart = modalButton('重启');
  restart.click();
  await waitFor(() => requests.some(request => request.action === 'restart') && !restart.disabled, '显式列表刷新');
  ok('独立列表刷新仍保留用户选中的会话', modalRow('C').getAttribute('aria-pressed') === 'true'
    && modalRow('D').getAttribute('aria-pressed') === 'false');
  modalButton('关闭').click();
  ok('关闭既有列表后仍返回侧栏', modal.hidden && document.activeElement === primary('D'));

  // A clicked result always uses its real row, regardless of how many results are currently unread.
  requests.length = 0;
  primary('B').focus(); primary('B').click();
  ok('有多条终态时，点 B 仍直接选中 B 而不是打开聚合列表', switches.join(',') === 'B'
    && row('B').matches('.on[aria-current="true"]') && modal.hidden);
  await waitFor(() => !row('B').dataset.outcome, 'B 终态被实际回执帧读掉');
  ok('焦点请求只发给 B；读掉 B 不清除其它会话的终态', requests.length === 1 && requests[0].action === 'focus'
    && requests[0].owner.conversationId === 'B' && runtimeStore.get('B').item.attention === false
    && hasStatus('A', 'completed', '已完成') && hasStatus('D', 'unknown', '已结束'));
  ok('B 行状态更新后仍保留键盘焦点', document.activeElement === primary('B'));

  items = items.map(entry => entry.conversationId === 'D'
    ? { ...entry, outcome: null, attention: false, revision: entry.revision + 1 } : entry);
  seedRuntimeSnapshot(snapshot());
  ok('只剩一条结果时仍只保留普通会话行，没有聚合副本', rows().length === 4
    && rows().filter(entry => entry.dataset.outcome).length === 1 && hasStatus('A', 'completed', '已完成'));
  requests.length = 0;
  primary('A').focus(); primary('A').click();
  await waitFor(() => !row('A').dataset.outcome, 'A 终态被读掉');
  ok('单条结果也直接导航，不弹窗、不改变其它行的状态', switches.join(',') === 'B,A' && modal.hidden
    && row('A').matches('.on[aria-current="true"]') && !row('B').dataset.outcome && !row('D').dataset.outcome);
  ok('点击该结果只向 A 发 focus，不发 prompt / abort / start', requests.length === 1
    && requests[0].action === 'focus' && requests[0].owner.conversationId === 'A' && !requests[0].command);
  ok('A 行的终态消失后仍保留同行键盘焦点，不掉到 body', document.activeElement === primary('A'));

  items.push(record('E', '2026-01-01T00:00:05.000Z', {
    owner: owner('E'), lifecycle: 'error', error: 'runtime_unavailable',
    attention: true, outcome: outcome('completed', 1), revision: 20,
  }));
  seedRuntimeSnapshot(snapshot());
  ok('统一行保留正确终态，且可访问名称不隐藏当前错误', row('E').dataset.outcome === 'completed'
    && primary('E').getAttribute('aria-label').includes('错误') && runtimeStore.get('E').item.error === 'runtime_unavailable');
  openRuntimeSessions(project);
  await waitFor(() => modalRow('E'), '已完成但当前出错的独立会话');
  modalRow('E').click();
  ok('独立会话详情同时显示上一轮完成和当前运行异常', details().includes('已完成') && details().includes('运行异常'));
  await waitFor(() => legacySwitches.includes('E') && !modalRow('E').dataset.outcome, 'E 的结果被读掉');
  modalButton('关闭').click();

  /* BUG-V100-29：即使目标行在折叠区或视口外，仍有不抢焦点、可定位的应用内通知。 */
  const { initSidebarNotifications } = await import('../public/sidebar-notifications.js');
  const { setRuntimeFocusHandler } = await import('../public/runtime-nav.js');
  const bell = document.querySelector('#sidebarNotifications');
  bell.getBoundingClientRect = () => ({ left: 80, right: 108, top: 500, bottom: 528 });
  const notice = () => document.querySelector('.sidebar-notice-panel button');
  const toasts = () => [...document.querySelectorAll('.ui4-feedback-toast:not([data-leaving])')];
  let hidden = false, blurred = false;
  Object.defineProperty(document, 'hidden', { get: () => hidden });
  Object.defineProperty(document, 'hasFocus', { value: () => !hidden && !blurred });
  const picks = [];
  setRuntimeFocusHandler(id => picks.push(id));
  outside.focus();
  let selectedId = 'A';
  let fallbackStatus = null;
  let due = [];
  const notifications = initSidebarNotifications({ selected: () => selectedId,
    reminders: { entries: () => due },
    fallbackState: (owner, cursor) => owner?.conversationId === 'B' && cursor === 44 ? fallbackStatus : null });
  let revision = 30;
  const publish = (id, result, over = {}) => {
    const item = record(id, '2026-01-01T00:00:00.000Z', { owner: owner(id), lifecycle: 'ready',
      revision: ++revision, title: 'private-session-title', attention: Boolean(result), outcome: result, ...over });
    return observeRuntimeFrame({ type: 'runtime_state', owner: item.owner, item });
  };
  const baselineToasts = toasts().length;
  items.push(record('child', '2026-01-01T00:00:06.000Z', { kind: 'subagent', owner: owner('child'), lifecycle: 'ready' }));
  seedRuntimeSnapshot(snapshot());
  publish('child', outcome('completed', 1), { kind: 'subagent' });
  refreshRuntimeViews();
  ok('子代理终态保留在任务视图，不经普通会话通知提供错误的查看入口',
    runtimeStore.get('child')?.item.outcome?.kind === 'completed' && !bell.hasAttribute('data-has-notices') && toasts().length === baselineToasts);
  publish('B', outcome('completed', 2));
  ok('后台任务收尾后，铃铛和非阻断轻提示均可见，编辑焦点不动', bell.hasAttribute('data-has-notices')
    && toasts().length === baselineToasts + 1 && toasts().at(-1).textContent.includes('已完成')
    && document.activeElement === outside && !picks.length);
  const firstToastAction = toasts().at(-1).querySelector('button');
  publish('B', outcome('completed', 2));
  publish('B', outcome('failed', 1), { revision: 1 });
  ok('重复与过期 revision 不产生新提醒', toasts().length === baselineToasts + 1);
  bell.click();
  ok('通知不暴露会话名、路径、原生 ID，打开后键盘可操作', notice()?.textContent.includes('已完成')
    && !/private-session|fixture|s-B/.test(notice().textContent + toasts().at(-1).textContent)
    && document.activeElement === notice() && !picks.length);
  notice().click();
  ok('点击铃铛里的单条结果只导航到原 owner', picks.join(',') === 'B' && !notice());
  publish('B', null, { focused: true });
  ok('读掉结果后铃铛自动撤下', !bell.hasAttribute('data-has-notices'));
  publish('B', outcome('completed', 2), { owner: { ...owner('B'), runtimeGeneration: 'two' } });
  firstToastAction.click();
  ok('同会话换代复用终态序号，旧轻提示也不能导航到新 owner', picks.length === 1);
  publish('C', outcome('failed', 2));
  bell.click();
  ok('同时有多条未读结果，铃铛按结果组逐条提供入口', notice()?.textContent.includes('失败')
    && document.querySelectorAll('.sidebar-notice-panel .sidebar-notice-action').length === 2
    && document.querySelector('.sidebar-notice-panel').textContent.includes('已完成'));
  const taskButtons = () => [...document.querySelectorAll('.sidebar-notice-panel .sidebar-notice-action')];
  const tab = shiftKey => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',
    { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
  tab(false);
  ok('Tab 能从第一条进入第二条通知', taskButtons().length === 2 && document.activeElement === taskButtons()[1]);
  refreshRuntimeViews();
  ok('刷新保持原通知的键盘焦点', taskButtons().length === 2 && document.activeElement === taskButtons()[1]);
  tab(true);
  ok('Shift Tab 回到上一条通知', document.activeElement === notice());
  if (!notice()) bell.click();
  notice().click();
  ok('点击失败组的单条提醒只打开对应未读会话', picks.join(',') === 'B,C');
  const previousPicks = picks.length;
  due = [{ id: 'A', open: () => picks.push('A') }];
  notifications.openNext();
  notifications.openNext();
  ok('下一个待处理跳过当前提醒，从失败组起按组导航，无须展开铃铛', picks.slice(previousPicks).join(',') === 'C,B' && !notice());
  due = [];
  picks.length = previousPicks;
  publish('C', null);
  publish('B', null, { owner: { ...owner('B'), runtimeGeneration: 'two' } });
  const priorCount = toasts().length;
  const prior = record('D', '2026-01-01T00:00:00.000Z', { owner: owner('D'), lifecycle: 'ready',
    attention: true, outcome: outcome('interrupted', 3), revision: ++revision });
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [prior] });
  publish('D', prior.outcome);
  ok('快照恢复未读摘要但不重放轻提示，包括恢复后的重复状态', bell.hasAttribute('data-has-notices')
    && toasts().length === priorCount);
  publish('D', null);
  hidden = true;
  publish('D', outcome('unknown', 4));
  ok('窗口隐藏期间不让轻提示过期', bell.hasAttribute('data-has-notices') && toasts().length === priorCount);
  hidden = false;
  window.dispatchEvent(new window.Event('focus'));
  document.dispatchEvent(new window.Event('visibilitychange'));
  ok('恢复窗口后提示一次，未确认结果不冒充成功', toasts().length === priorCount + 1
    && toasts().at(-1).textContent.includes('未确认'));
  bell.click();
  ok('未知结果单列，不能误报失败或中断', notice()?.textContent.includes('未确认')
    && !document.querySelector('.sidebar-notice-panel').textContent.includes('失败或中断'));
  bell.click();
  publish('D', null);
  const beforeClose = toasts().length;
  hidden = true;
  publish('D', outcome('failed', 5));
  observeRuntimeFrame({ type: 'runtime_closed', backendInstance: 'backend', conversationId: 'D',
    owner: owner('D'), item: record('D', prior.createdAt, { revision: ++revision }) });
  hidden = false;
  window.dispatchEvent(new window.Event('focus'));
  ok('关闭会话会撤销尚未展示的提醒', !bell.hasAttribute('data-has-notices') && toasts().length === beforeClose);

  const newerB = { owner: { ...owner('B'), runtimeGeneration: 'two' } };
  publish('C', outcome('completed', 90));
  publish('B', outcome('completed', 3), newerB);
  const bAction = toasts().at(-1).querySelector('.ui4-feedback-toast-action');
  publish('C', outcome('completed', 90)); // 同一结果的后续状态并非新终态。
  refreshRuntimeViews();
  bell.click(); notice().click();
  ok('无新帧刷新不按创建顺序、局部终态序号或非终态更新重排已知提醒', picks.at(-1) === 'B');
  publish('B', null, newerB);
  publish('B', outcome('completed', 4), newerB);
  const nextAction = toasts().at(-1).querySelector('.ui4-feedback-toast-action');
  picks.length = 0;
  bAction.click(); nextAction.click();
  ok('30 秒内同会话新一轮完成有新的可用按钮，上一轮已撤下', bAction !== nextAction
    && (!bAction.isConnected || bAction.disabled) && picks.join(',') === 'B');
  publish('C', null);
  publish('B', null, newerB);
  const older = record('C', prior.createdAt, { owner: owner('C'), lifecycle: 'ready', attention: true,
    outcome: outcome('completed', 91), revision: ++revision });
  const later = record('B', prior.createdAt, { ...newerB, lifecycle: 'ready', attention: true,
    outcome: outcome('completed', 5), revision: ++revision });
  const beforeRestore = toasts().length;
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [later, older] });
  bell.click(); notice().click();
  ok('新恢复的未读按同一后端全局 revision 定序且不补发历史轻提示', picks.join(',') === 'B,B'
    && toasts().length === beforeRestore);
  publish('C', null);
  publish('B', null, newerB);

  let sequence = runtimeStore.get('A').cursor;
  const activeFrame = event => observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: ++sequence, event });
  const activeState = (activity, over = {}) => publish('A', null, { focused: true, activity, eventSequence: sequence, ...over });
  const settleHidden = (generationResult = { outcome: 'success' }) => {
    hidden = true;
    activeState('running');
    assert.ok(activeFrame({ type: 'agent_start' }));
    const event = { type: 'agent_settled', generationResult };
    assert.ok(activeFrame(event));
    notifications.settledWhileAway(owner('A'), event);
  };
  const wake = () => {
    hidden = false;
    blurred = false;
    window.dispatchEvent(new window.Event('focus'));
    document.dispatchEvent(new window.Event('visibilitychange'));
  };
  const settleAway = () => {
    settleHidden();
    wake();
  };
  const beforeWake = toasts().length;
  settleAway();
  ok('窗口先于 idle 帧恢复时不提前宣告完成', toasts().length === beforeWake);
  activeState('idle'); refreshRuntimeViews();
  window.dispatchEvent(new window.Event('focus'));
  ok('匹配的 idle 帧到达后仅补发一次当前会话完成提醒', toasts().length === beforeWake + 1
    && toasts().at(-1).textContent.includes('当前会话已完成'));

  const failure = { outcome: 'failed', failure: { class: 'server_error' }, hasVisibleOutput: false };
  for (const backgroundFirst of [false, true]) {
    const before = toasts().length;
    const result = outcome('completed', backgroundFirst ? 7 : 6);
    hidden = true;
    if (backgroundFirst) publish('B', result, newerB);
    settleHidden(failure);
    activeState('idle', { error: 'generation_failed' });
    if (!backgroundFirst) publish('B', result, newerB);
    refreshRuntimeViews();
    ok('窗口隐藏时保留后台铃铛，延后显示两条提示', toasts().length === before && bell.hasAttribute('data-has-notices'));
    wake();
    publish('B', result, newerB);
    wake();
    const added = toasts().slice(before);
    const current = added.find(node => node.textContent === '当前会话失败');
    const background = added.find(node => node.textContent === '后台会话已完成查看');
    ok((backgroundFirst ? '后台先完成' : '当前先失败') + '，回到窗口后各提示一次，仅后台可查看',
      added.length === 2 && current && !current.querySelector('.ui4-feedback-toast-action')
      && background?.querySelector('.ui4-feedback-toast-action:enabled'));
    publish('B', null, newerB);
    ok('读掉后台结果仅撤回对应提示', toasts().includes(current) && !toasts().includes(background));
    current.querySelector('.ui4-feedback-toast-close').click();
  }

  const beforePendingIdle = toasts().length;
  settleHidden(failure);
  publish('B', outcome('completed', 8), newerB);
  wake();
  ok('当前会话还在等 idle 帧时，后台结果可以先出现', toasts().length === beforePendingIdle + 1
    && toasts().at(-1).textContent === '后台会话已完成查看');
  publish('B', null, newerB);
  activeState('idle', { error: 'generation_failed' });
  ok('撤回后台结果后仍能补发已确认的当前会话失败', toasts().length === beforePendingIdle + 1
    && toasts().at(-1).textContent === '当前会话失败');
  toasts().at(-1).querySelector('.ui4-feedback-toast-close').click();

  const beforeGroup = toasts().length;
  settleHidden(failure);
  activeState('idle', { error: 'generation_failed' });
  publish('B', outcome('completed', 9), newerB);
  publish('C', outcome('interrupted', 92));
  publish('B', outcome('completed', 9), newerB);
  refreshRuntimeViews();
  wake(); wake();
  const group = toasts().slice(beforeGroup);
  ok('失焦期间多个后台结果只补发最近一条，铃铛保留全部，当前会话另行提示',
    bell.title.includes('2 个后台会话') && group.length === 2 && group.some(node => node.textContent === '当前会话失败')
    && group.some(node => node.textContent === '后台会话已中断查看'));
  group.find(node => node.textContent === '后台会话已中断查看').querySelector('.ui4-feedback-toast-action').click();
  ok('聚合轻提示的查看动作导航到最近一次实际收尾的会话', picks.at(-1) === 'C');
  publish('C', null);
  wake();
  ok('本批已提示后读掉最近一条，不重播较早的后台结果', toasts().length === beforeGroup + 1
    && bell.title.includes('后台会话已完成'));
  publish('B', null, newerB);
  toasts().at(-1).querySelector('.ui4-feedback-toast-close').click();

  settleHidden(failure);
  activeState('idle', { error: 'generation_failed' });
  publish('B', outcome('completed', 10), newerB);
  selectedId = 'C';
  refreshRuntimeViews();
  wake();
  ok('失焦时已切换会话，旧会话的当前提示作废，后台结果仍有效', toasts().length === beforeGroup + 1
    && toasts().at(-1).textContent === '后台会话已完成查看');
  publish('B', null, newerB);
  selectedId = 'A';
  blurred = true;
  publish('B', outcome('completed', 11), newerB);
  publish('C', outcome('failed', 93));
  publish('C', null, { activity: 'running' });
  ok('窗口可见但失焦时暂缓展示，运行中的后台会话进入待处理中心',
    toasts().length === beforeGroup && bell.title.includes('待我处理'));
  wake(); wake();
  ok('最新后台结果换轮失效，补发本批仍未读的上一条一次', toasts().length === beforeGroup + 1
    && toasts().at(-1).textContent === '后台会话已完成查看');
  publish('B', null, newerB);
  publish('C', null);

  settleAway();
  activeState('idle', { eventSequence: sequence + 1 });
  settleAway();
  activeState('idle', { owner: { ...owner('A'), runtimeGeneration: 'other' } });
  ok('新序号或 owner 已取代待确认的结束帧，不补发过期提醒', toasts().length === beforeWake + 1);
  publish('B', null, newerB);
  const beforeFallback = toasts().length;
  const retryState = { ...newerB, eventSequence: 44 };
  fallbackStatus = 'retrying';
  publish('B', outcome('failed', 12), retryState);
  refreshRuntimeViews();
  ok('自动备用尚在进行，首个失败不产生全局误报', toasts().length === beforeFallback && !bell.hasAttribute('data-has-notices'));
  fallbackStatus = null;
  notifications.fallbackChanged('B');
  ok('备用终止且原错误仍未读时只恢复一次失败提醒', toasts().length === beforeFallback + 1
    && toasts().at(-1).textContent === '后台会话失败查看');
  publish('B', null, newerB);
  fallbackStatus = 'completed';
  publish('B', outcome('completed', 13), retryState);
  publish('B', outcome('completed', 13), { ...newerB, eventSequence: 45 });
  ok('同一备用结果的后续状态只保留一条匿名可操作通知', toasts().length === beforeFallback + 1
    && toasts().at(-1).textContent === '后台会话已由备用模型完成查看'
    && bell.title.includes('后台会话已由备用模型完成'));
  publish('B', outcome('completed', 14), { ...newerB, eventSequence: 46 });
  ok('下一次普通结果不继承备用说明', toasts().length === beforeFallback + 1
    && toasts().at(-1).textContent === '后台会话已完成查看');
  publish('B', null, newerB);
  items.push(record('F', '2026-01-01T00:00:07.000Z'));
  seedRuntimeSnapshot(snapshot());
  publish('F', null, { activity: 'running' });
  bell.click();
  ok('运行中的后台会话进入运行中分组且不暴露会话身份',
    document.querySelector('.sidebar-notice-panel')?.textContent.includes('运行中')
    && taskButtons().some(entry => entry.textContent.includes('打开运行中会话'))
    && !/会话 F|s-F|private-session/.test(document.querySelector('.sidebar-notice-panel')?.textContent || ''));
  taskButtons().find(entry => entry.textContent.includes('打开运行中会话')).click();
  ok('运行中分组逐条导航到对应 owner', picks.at(-1) === 'F');
  const { setGitConversationScope } = await import('../public/api.js');
  const beforeSwitch = toasts().length;
  selectedId = 'F';
  setGitConversationScope('F');
  ok('同一 Runtime 视图切到 F，无需新状态帧即可移除前台运行项', !bell.title.includes('运行中'));
  selectedId = 'A';
  setGitConversationScope('A');
  ok('切回 A 后重新显示 F 且不为运行中任务弹提示', bell.title.includes('运行中') && toasts().length === beforeSwitch);
  setGitConversationScope(null);
  publish('F', null, { activity: 'idle' });
  const approvalItem = { id: 'approval-fixture', method: 'confirm', title: 'secret approval title', message: 'secret approval body' };
  items.push(record('G', '2026-01-01T00:00:08.000Z'));
  seedRuntimeSnapshot(snapshot());
  publish('G', null);
  runtimeStore.reconcileApprovals(owner('G'), [approvalItem], 0);
  refreshRuntimeViews();
  bell.click();
  const panelText = document.querySelector('.sidebar-notice-panel')?.textContent || '';
  ok('待审批进入最高优先级分组且全局面板不暴露审批内容', panelText.includes('待审批')
    && panelText.includes('打开待审批会话') && !/secret approval|approval-fixture|s-G/.test(panelText));
  taskButtons().find(entry => entry.textContent.includes('打开待审批会话')).click();
  ok('待审批分组只导航到对应 owner，不在通知中心直接执行审批', picks.at(-1) === 'G'
    && !requests.some(request => request.command?.type === 'extension_ui_response'));
  runtimeStore.reconcileApprovals(owner('G'), [], 0);
  refreshRuntimeViews();
  const live = (eventSequence, event) => observeRuntimeFrame({ type: 'runtime_event', owner: owner('G'), eventSequence, event });
  const beforeApproval = toasts().length;
  assert.ok(live(1, { type: 'extension_ui_request', ...approvalItem }));
  bell.click();
  ok('仅实时请求帧也会立即显示审批入口', notice()?.textContent.includes('待审批')
    && toasts().length === beforeApproval + 1);
  assert.ok(live(2, { type: 'message_start', message: { role: 'assistant' } }));
  const beforePick = picks.length;
  notice()?.click();
  ok('无关事件推进游标不应让审批入口失效或重复弹出', picks.length === beforePick + 1
    && picks.at(-1) === 'G' && toasts().length === beforeApproval + 1);
  assert.ok(live(3, { type: 'extension_ui_expired', id: approvalItem.id }));
  ok('审批过期事件立即撤回通知和提示', !bell.title.includes('待审批')
    && !toasts().some(t => t.textContent.includes('待审批')));
  assert.ok(observeRecoveredRuntimeFrame({ type: 'runtime_event', owner: owner('G'), eventSequence: 4,
    event: { type: 'extension_ui_request', ...approvalItem } }));
  ok('重连恢复审批只点亮铃铛，不重放实时提示', bell.title.includes('待审批')
    && !toasts().some(t => t.textContent.includes('待审批')));
  assert.ok(live(5, { type: 'extension_ui_request', ...approvalItem, id: 'second' }));
  const lastApproval = toasts().at(-1);
  assert.ok(live(6, { type: 'extension_ui_expired', id: 'second' }));
  ok('部分审批过期仍保留入口，不为剩余请求重新弹出提示', bell.title.includes('待审批')
    && toasts().every(t => !t.textContent.includes('待审批') || t === lastApproval));
  selectedId = 'G';
  setGitConversationScope('G');
  ok('当前会话的审批不会被标成后台会话', bell.title.includes('当前会话待审批'));
  setGitConversationScope(null);
  notifications.dispose();
  setRuntimeFocusHandler(null);

  console.log(`\nSession UX P4-E: ${checks}/${checks}`);
  dom.window.close();
})().catch(error => { console.error(error); process.exitCode = 1; });
