/* Exercise the real project menu, session selection, modal and renderer together.
 * Only HTTP and EventSource are fixtures. Hold POST replies until the next intent. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('../esm-bundle.cjs');

module.exports = async function checkManagedOpen(ok) {
  const pub = path.resolve(__dirname, '../../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  let source;
  w.EventSource = class { constructor() { source = this; } close() {} };
  const project = { path: '/fixture/original', name: '原项目' };
  const row = { id: 'wt', epoch: 'epoch', kind: 'managed', health: 'healthy', current: false,
    cwd: '/fixture/managed', branch: 'feature/target' };
  const items = ['A', 'B'].map(id => ({ conversationId: id, kind: 'project', title: '原会话 ' + id,
    projectDraft: true, provisional: true, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1,
    workspace: { cwd: project.path, projectId: 'fixture', workspaceId: 'draft-' + id, workspaceEpoch: 'one' } }));
  let cwd = project.path, pending, statusReads = 0, launches = 0, inventories = 0;
  const posts = [], commands = [], prompts = [];
  let requestSignal = null, holdDraft = false, releaseDraft, holdList = false, holdStatus = false;
  let releaseStatus, releaseList;
  const json = (body, status = 200) => ({ status, ok: status === 200, json: async () => body });
  w.fetch = async (url, opts = {}) => {
    const route = new URL(url, w.location.href).pathname;
    if (route === '/api/projects') return json({ ok: true, items: [project], active: project.path, cwd });
    if (route === '/api/status') {
      statusReads++;
      if (holdStatus) return new Promise(resolve => { releaseStatus = resolve; });
      return json({ ok: true, cwd, hasProject: true });
    }
    if (route === '/api/runtime-sessions') {
      if (opts.body) launches++;
      if (holdDraft && opts.body && JSON.parse(opts.body).action === 'open-session') {
        return new Promise(resolve => { releaseDraft = () => {
          const item = { ...items[0], conversationId: w.crypto.randomUUID(), title: '迟到的会话' };
          items.push(item);
          resolve(json({ ok: true, backendInstance: 'fixture', conversationId: item.conversationId, item }));
        }; });
      }
      return json({ ok: true, backendInstance: 'fixture', items, liveCount: 0 });
    }
    if (route === '/api/sessions') return json({ ok: true, sessions: [], hasProject: true });
    if (route === '/api/upload') return json({ ok: true, id: 'fixture-upload', kind: 'text', text: 'old-worktree-file', chars: 17 });
    if (route === '/api/command') commands.push(JSON.parse(opts.body));
    if (route === '/api/command' && commands.at(-1).type === 'prompt') {
      prompts.push({ body: commands.at(-1), owner: JSON.parse(opts.headers['X-Pi-Gui-Owner']) });
      return json({ ok: false, code: 'fixture_complete' }, 409);
    }
    if (route === '/api/worktrees') {
      if (!opts.body && holdList) return new Promise(resolve => { releaseList = resolve; });
      if (!opts.body) { inventories++; return json({ ok: true, contextGeneration: 17, items: [row] }); }
      posts.push(JSON.parse(opts.body));
      requestSignal = opts.signal || null;
      return new Promise(resolve => { pending = reply => { pending = null; resolve(reply); }; });
    }
    return json({ ok: true });
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));
  async function until(predicate) {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await tick(); }
    throw Error('Worktree open state not reached');
  }
  const composer = () => d.querySelector('#runtimeView .rtc-composer textarea');
  const button = () => d.querySelector('.wt-row .btn');
  const notice = () => d.querySelector('#modalCard .wt-notice')?.textContent;
  const manager = async () => {
    d.querySelector('.pj-row-menu-trigger').click();
    d.querySelector('#actionMenu .action-menu-item').click();
    await until(button);
  };
  const submit = async () => { button().click(); await until(() => pending); };
  const denied = json({ ok: false, code: 'active_sessions', error: '独立会话尚未关闭，请选择「关闭会话」后重试。' }, 409);
  const success = json({ ok: true, cwd: row.cwd, workspace: row });
  const escape = () => d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const respond = (command, data, extra = {}) => source.onmessage({ data: JSON.stringify({ type: 'response', command: command.type,
    id: command.id, success: true, bridgeRun: command.__bridgeRun, data, ...extra }) });
  async function beginEarlierDraft() {
    holdDraft = true;
    releaseDraft = null;
    d.querySelector('.pj-header-action').click();
    await until(() => releaseDraft);
    holdDraft = false;
  }
  async function completeBoot(run, history) {
    const current = type => commands.findLast(command => command.type === type && command.__bridgeRun === run);
    await until(() => current('get_state'));
    const owner = { ...w.S.legacyOwner, sessionId: 'classic-' + run };
    assert.equal(owner.runtimeGeneration, String(run));
    respond(current('get_state'), { sessionId: owner.sessionId, isStreaming: false }, { legacyOwner: owner });
    await until(() => current('get_messages') && current('get_available_thinking_levels'));
    respond(current('get_messages'), { messages: [{ role: 'user', content: [{ type: 'text', text: history }], timestamp: 1 }] },
      { legacyOwner: owner, executionClassic: { sessionId: owner.sessionId, branchEpoch: 1 } });
    respond(current('get_available_thinking_levels'), { levels: [] }, { legacyOwner: owner });
    await until(() => !w.S.switching && $('stream').textContent.includes(history));
    return w.classicThreadSessionId() === 'classic-' + run && w.S.state?.sessionId === 'classic-' + run
      && !$('input').disabled && !$('chatView').hidden && $('welcomeNoProj').hidden;
  }
  try {
    w.eval(bundle(path.join(pub, 'app.js')).code);
    await until(() => w.runtimeStore.get('A') && d.querySelector('.pj-row-menu-trigger'));
    w.S.bridgeState = 'ready';
    w.S.state = { sessionId: 'classic' };
    w.applyProjectState();
    await w.focusRuntimeById('A');
    const draft = composer(), classic = w.S.state;
    draft.value = '不要丢失的草稿';
    draft.dispatchEvent(new w.Event('input', { bubbles: true }));
    const title = $('title').textContent, subtitle = $('titleProject').textContent;
    const generation = w.S.workspaceGeneration, reads = statusReads, actions = launches;
    const preserved = () => w.S.cwd === project.path && w.S.workspaceGeneration === generation
      && w.S.state === classic && w.S.bridgeState === 'ready' && !w.S.switching
      && w.workspaceView() === 'runtime' && !$('runtimeView').hidden && $('chatView').hidden
      && w.gitConversationScope() === 'A' && composer() === draft && draft.value === '不要丢失的草稿'
      && $('title').textContent === title && $('titleProject').textContent === subtitle;
    await manager();
    await submit();
    ok('打开请求在途时保留原工作区、Runtime、标题和草稿，禁止重复提交', preserved() && button()?.disabled);
    button().click();
    assert.deepEqual(posts, [{ action: 'open', id: row.id, epoch: row.epoch, contextGeneration: 17 }]);
    pending(denied);
    await until(() => notice()?.includes('关闭会话'));
    ok('409 原位提示关闭独立会话，未发起切换、重读状态或关闭会话', preserved() && !button().disabled
      && statusReads === reads && launches === actions && !$('modal').hidden);
    await submit();
    pending(denied);
    await until(() => !button()?.disabled && notice()?.includes('关闭会话'));
    escape();
    ok('连续拒绝后关闭窗口无需刷新，原会话输入仍可继续', preserved() && $('modal').hidden && !draft.disabled);

    await manager();
    await submit();
    const lists = inventories, sent = posts.length;
    pending({ status: 502, ok: false, json: async () => { throw Error('invalid JSON'); } });
    await until(() => notice()?.includes('结果未知') && !button()?.disabled);
    ok('打开回执丢失时只重读一次库存，不改当前会话或自动重发', preserved() && inventories === lists + 1
      && posts.length === sent && statusReads === reads && launches === actions);
    escape();

    await manager();
    const posted = posts.length;
    button().click();
    escape();
    await tick();
    ok('尚在队列中可取消，不发送打开请求', $('modal').hidden && posts.length === posted && preserved());
    await manager();
    await submit();
    escape();
    $('modal').click();
    const close = d.querySelector('.wt-manager .wt-head button:last-child');
    close?.click();
    ok('已发送时锁住关闭、Escape 和遮罩，避免丢弃后端确认', !$('modal').hidden && close?.disabled
      && $('modalCard').getAttribute('aria-busy') === 'true' && preserved());
    pending(denied);
    await until(() => !close.disabled && notice()?.includes('关闭会话'));
    $('modal').click();
    ok('拒绝后重新允许点击遮罩关闭并原位继续编辑', $('modal').hidden && preserved());

    await manager();
    await submit();
    w.closeModal(); // A replacement surface can retire the manager even during a POST.
    await manager();
    pending(success);
    await tick();
    ok('已被替换的管理器收到迟到成功，不夺回视图、不关闭新窗口', preserved() && !$('modal').hidden && !notice());
    await submit();
    await w.focusRuntimeById('B');
    await w.focusRuntimeById('A');
    pending(denied);
    await tick();
    ok('同项目 A→B→A 之后旧拒绝不改选择、不显示过时错误', w.workspaceView() === 'runtime'
      && w.gitConversationScope() === 'A' && !notice() && w.S.workspaceGeneration === generation);
    if (!$('modal').hidden) escape();
    await manager();
    await submit();
    await w.focusRuntimeById('B');
    const newInput = composer();
    newInput.value = 'B 的新输入';
    newInput.dispatchEvent(new w.Event('input', { bubbles: true }));
    pending(success);
    await tick();
    ok('同项目较新的会话与草稿不受迟到成功影响', w.gitConversationScope() === 'B' && composer() === newInput
      && newInput.value === 'B 的新输入' && w.workspaceView() === 'runtime' && w.S.workspaceGeneration === generation);
    if (!$('modal').hidden) escape();
    await manager();
    await submit();
    cwd = row.cwd;
    const attachment = { id: 'attachment-from-classic-42', serverId: 'fixture-upload-42', name: 'old-context.txt' };
    w.S.attachments = [attachment];
    const timers = [], schedule = w.setTimeout;
    w.setTimeout = (fn, ms, ...args) => ms === 12000 ? timers.push(fn) : schedule(fn, ms, ...args);
    const provisional = { backendInstance: 'fixture', projectId: 'fixture', repoId: null, workspaceId: 'fixture',
      workspaceEpoch: 'one', conversationId: 'classic-chat', runtimeId: 'classicbridge', runtimeGeneration: '42', sessionId: null };
    w.reconcileBridgeSnapshot({ type: 'bridge_status', state: 'ready', cwd, bridgeInstance: 'classicbridge', bridgeRun: 42,
      hasProject: true, legacyOwner: provisional });
    assert.equal(w.S.attachments.length, 0, 'authoritative target switch must retire old attachments');
    const firstState = commands.findLast(command => command.type === 'get_state');
    respond({ ...firstState, id: `${firstState.id}-retired` }, { sessionId: 'retired-session', isStreaming: false });
    respond({ type: 'get_messages', id: 'classic-history-retired', __bridgeRun: 42 },
      { messages: [{ role: 'user', content: 'retired history' }] });
    await tick();
    ok('旧 request ID 的 state/history 回包不能解除目标同步或污染内容', w.S.switching && $('input').disabled
      && !w.S.state?.sessionId && !$('stream').textContent.includes('retired history'));
    pending(success);
    await until(() => w.S.workspaceGeneration > generation && statusReads > reads);
    ok('目标工作区切换同步清空 Classic 42 的附件，避免旧文件进入 43 的消息', w.S.attachments.length === 0);
    w.setTimeout = schedule;
    assert.equal(timers.length, 1, 'early ready must retain the project sync timeout');
    const rebound = await completeBoot(42, '目标树的历史');
    const firstHistory = commands.findLast(command => command.type === 'get_messages');
    respond(firstHistory, { messages: [{ role: 'user', content: '旧工作区的迟到消息' }] });
    ok('确认打开后仅切换一次，早到 ready 的状态与历史重新绑定到新工作区', $('modal').hidden
      && w.workspaceView() === 'chat' && w.S.cwd === cwd && w.S.workspaceGeneration === generation + 1
      && rebound && $('stream').textContent.includes('目标树的历史') && !$('stream').textContent.includes('旧工作区的迟到消息'));

    Object.assign(row, { id: 'second', epoch: 'other', cwd: '/fixture/second', branch: 'feature/second' });
    const originalInput = $('input');
    originalInput.value = 'Classic 未发送草稿';
    originalInput.dispatchEvent(new w.Event('input', { bubbles: true }));
    const previousTitle = $('title').textContent;
    for (const draftFirst of [true, false]) {
      await beginEarlierDraft();
      await manager();
      await submit();
      if (draftFirst) { releaseDraft(); await tick(); }
      pending(denied);
      await until(() => notice()?.includes('关闭会话'));
      if (!draftFirst) { releaseDraft(); await tick(); }
      ok('旧草稿登记' + (draftFirst ? '先' : '后') + '返回不抢走打开失败的工作区和提示',
        !$('modal').hidden && notice()?.includes('关闭会话') && w.workspaceView() === 'chat'
        && w.S.workspaceGeneration === generation + 1 && originalInput.value === 'Classic 未发送草稿');
      escape();
    }
    await manager();
    await submit();
    pending(json({ ok: false, code: 'workspace_busy', error: '当前任务仍在执行。' }, 409));
    await until(() => notice()?.includes('当前任务'));
    ok('Classic 拒绝保留消息、会话身份、标题和可编辑的草稿，显示正确阻断原因',
      w.S.cwd === cwd && w.S.workspaceGeneration === generation + 1 && w.classicThreadSessionId() === 'classic-42'
      && $('stream').textContent.includes('目标树的历史') && $('title').textContent === previousTitle
      && $('input') === originalInput && !originalInput.disabled && originalInput.value === 'Classic 未发送草稿');
    await submit();
    cwd = row.cwd;
    pending(json({ ok: true, cwd, workspace: row }));
    w.reconcileBridgeSnapshot({ type: 'bridge_status', state: 'restarting', cwd, bridgeRun: 43, hasProject: true });
    await until(() => w.S.workspaceGeneration === generation + 2 && $('modal').hidden);
    ready(43);
    timers[0]();
    ok('旧工作区的超时回调不能提前解锁正在同步的新选择', w.S.switching && $('input').disabled);
    const opened = await completeBoot(43, '第二棵树的历史');
    ok('成功回执先于 ready 时也能打开，刷新历史、解锁输入且不串旧草稿', opened
      && w.S.cwd === row.cwd && !originalInput.value && !$('stream').textContent.includes('目标树的历史'));

    Object.assign(row, { id: 'stalled', epoch: 'stalled-epoch', cwd: '/fixture/stalled', branch: 'feature/stalled', current: false });
    await manager();
    const nativeTimeout = w.setTimeout, deadlines = [];
    w.setTimeout = (fn, ms, ...args) => ms === 10000 ? (deadlines.push(() => fn(...args)), 987654) : nativeTimeout(fn, ms, ...args);
    await submit();
    assert.equal(deadlines.length, 1, 'open request has one bounded deadline');
    deadlines[0]();
    await until(() => notice()?.includes('结果未知') && !button()?.disabled);
    ok('等待响应头到达期限后标为未知、可关闭且不重试写请求', deadlines.length === 1
      && requestSignal?.aborted === true && posts.filter(post => post.action === 'open').length >= 1
      && $('modalCard').getAttribute('aria-busy') === null && !$('modal').hidden);
    const openCountAtTimeout = posts.filter(post => post.action === 'open').length;
    escape();
    w.setTimeout = nativeTimeout;
    ok('超时后关闭管理器不补发工作区打开请求', $('modal').hidden
      && posts.filter(post => post.action === 'open').length === openCountAtTimeout);
    pending(success);
    await tick();
    assert.equal(w.S.cwd, cwd, 'late POST must not authorize a switch after the deadline');

    // A response can stall *after* the headers. The fallback inventory may also
    // stall, so the receipt and exit path cannot depend on its completion.
    await manager();
    let finishBody;
    const alarm = [];
    w.setTimeout = (fn, ms, ...args) => ms === 10000 ? (alarm.push(() => fn(...args)), 987653) : nativeTimeout(fn, ms, ...args);
    await submit();
    pending({ status: 200, ok: true, json: () => new Promise(resolve => { finishBody = resolve; }) });
    await until(() => finishBody);
    holdList = true;
    alarm[0]();
    await until(() => releaseList);
    w.setTimeout = nativeTimeout;
    ok('响应头已到但 JSON 和核对列表都挂起时仍显示结果未知并允许退出',
      requestSignal.aborted && notice()?.includes('结果未知') && !d.querySelector('.wt-head button:last-child').disabled
      && !$('modalCard').hasAttribute('aria-busy'));
    escape();
    holdList = false;
    finishBody({ ok: true, cwd: row.cwd, workspace: row });
    releaseList(json({ ok: true, contextGeneration: 18, items: [row] }));
    await tick();
    ok('关闭后迟到的 JSON 及核对列表不能重开窗口、重发或切换',
      $('modal').hidden && w.S.cwd === cwd && posts.length === openCountAtTimeout + 1);

    function ownerFor(run) {
      return { ...provisional, workspaceId: row.id, workspaceEpoch: row.epoch,
        runtimeGeneration: String(run), sessionId: 'classic-' + run };
    }
    function ready(run, owner = ownerFor(run)) {
      source.onmessage({ data: JSON.stringify({ type: 'bridge_status', state: 'ready', cwd,
        bridgeInstance: 'classicbridge', bridgeRun: run, hasProject: true, legacyOwner: owner }) });
    }
    const currentCommand = (type, run) => commands.findLast(cmd => cmd.type === type && cmd.__bridgeRun === run);
    const setTarget = run => Object.assign(row, { id: 'wt-' + run, epoch: 'epoch-' + run,
      cwd: '/fixture/managed-' + run, branch: 'feature/' + run, current: false });
    // Assert the actual outbound prompt and its owner, not just an empty tray.
    let run = 43;
    for (const mode of ['draft-first', 'draft-last', 'lost-first', 'lost-last', 'empty', 'null', 'superseded', 'wrong-cwd']) {
      setTarget(++run);
      const before = w.S.workspaceGeneration, promptCount = prompts.length;
      await w.handleFiles([new w.File(['old-worktree-file'], 'old.txt', { type: 'text/plain' })]);
      assert.ok(w.buildMessage('before').includes('old-worktree-file'));
      const draftPending = mode.startsWith('draft-');
      if (draftPending) await beginEarlierDraft();
      await manager();
      await submit();
      if (mode === 'draft-first') { releaseDraft(); await tick(); }
      const lost = { status: 502, ok: false, json: async () => { throw Error('incomplete'); } };
      if (mode === 'lost-last' || mode === 'draft-last') {
        cwd = row.cwd;
        ready(run);
        pending(mode === 'lost-last' ? lost : json({ ok: true, cwd, workspace: row }));
      } else {
        if (mode === 'draft-first') {
          cwd = row.cwd;
          holdStatus = true;
          pending(json({ ok: true, cwd, workspace: row }));
          await until(() => releaseStatus);
        } else {
          const invalid = { empty: json({}), null: json(null), 'wrong-cwd': json({ ok: true, cwd: '/fixture/not-requested' }) };
          pending(invalid[mode] || lost);
          await tick();
          assert.equal(w.S.workspaceGeneration, before, 'unconfirmed receipt must not switch: ' + mode);
          await until(() => notice()?.includes('结果未知'));
          if (mode === 'superseded') {
            escape();
            const delayed = { ...row };
            setTarget(run + 1);
            await manager();
            await submit();
            pending(denied);
            await until(() => notice()?.includes('关闭会话'));
            escape();
            Object.assign(row, delayed);
          }
          cwd = row.cwd;
        }
        ready(run);
      }
      if (mode === 'draft-last') { releaseDraft(); await tick(); }
      assert.equal(await completeBoot(run, '已切换 ' + run), true, mode);
      if (mode === 'draft-first') {
        holdStatus = false; // leave its old read pending through the next POST
      } else if (mode === 'draft-last') {
        releaseStatus(json({ ok: true, cwd: project.path, hasProject: true }));
        await tick();
      }
      $('input').value = 'new-worktree-message';
      $('input').dispatchEvent(new w.Event('input', { bubbles: true }));
      await w.submit();
      const prompt = prompts.at(-1);
      ok('工作区回执 ' + mode + '，新会话只发送本次输入，旧附件不越界',
        prompts.length === promptCount + 1 && prompt.body.__bridgeRun === run && prompt.body.message === 'new-worktree-message'
        && prompt.owner.sessionId === 'classic-' + run && prompt.owner.workspaceId === row.id
        && w.S.workspaceGeneration === before + 1 && !w.S.attachments.length && w.S.cwd === row.cwd
        && w.workspaceView() === 'chat' && commands.filter(cmd => cmd.__bridgeRun === run && cmd.type === 'get_state').length === 1);
    }

    // Reconnect in the same workspace. The previous timer and boot responses
    // must not unlock this run, even when state and history arrive out of order.
    setTarget(++run);
    await manager();
    await submit();
    const syncTimers = [];
    w.setTimeout = (fn, ms, ...args) => ms === 12000 ? (syncTimers.push(() => fn(...args)), 87650 + syncTimers.length) : nativeTimeout(fn, ms, ...args);
    cwd = row.cwd;
    ready(run);
    pending(json({ ok: true, cwd, workspace: row }));
    await tick();
    ready(++run);
    syncTimers[0]();
    ok('同工作区重启，上一轮计时器不能解锁新进程', w.S.switching && $('input').disabled);
    const late = ['get_state', 'get_messages', 'get_available_thinking_levels'].map(type => currentCommand(type, run));
    d.dispatchEvent(new w.CustomEvent('pi-gui:reload-classic-history'));
    const stale = ['get_state', 'get_messages'].map(type => currentCommand(type, run));
    d.dispatchEvent(new w.CustomEvent('pi-gui:reload-classic-history'));
    syncTimers[1]();
    ok('同一进程重读，上一批次超时不结束本次同步', w.S.switching && $('input').disabled);
    const owner = ownerFor(run), retired = { ...owner, sessionId: 'retired' };
    const state = currentCommand('get_state', run), messages = currentCommand('get_messages', run);
    assert.notEqual(state.id, stale[0].id);
    assert.notEqual(messages.id, stale[1].id);
    respond(stale[1], { messages: [] }, { legacyOwner: retired });
    respond(stale[0], { sessionId: retired.sessionId }, { legacyOwner: retired });
    ok('同进程老批次的真实回包不替换已确认的会话、不解锁',
      w.S.legacyOwner.sessionId === owner.sessionId && w.S.switching && $('input').disabled);
    respond(messages, { messages: [] }, { legacyOwner: owner });
    respond(state, { sessionId: owner.sessionId }, { legacyOwner: owner });
    ok('状态和历史已到但草稿身份仍未绑定时不开放输入', w.S.switching && $('input').disabled);
    syncTimers.at(-1)();
    ok('本次同步超时亦不能把输入写到临时草稿键', w.S.switching && $('input').disabled);
    respond(currentCommand('get_available_thinking_levels', run), { levels: [] }, { legacyOwner: owner });
    ok('当前批次身份绑定后恢复输入', !w.S.switching && !$('input').disabled && w.S.state?.sessionId === owner.sessionId);
    w.setTimeout = nativeTimeout;
    for (const command of late) {
      const data = command.type === 'get_state' ? { sessionId: retired.sessionId }
        : command.type === 'get_messages' ? { messages: [] } : { levels: [] };
      respond(command, data, { legacyOwner: retired });
      ok('已解锁后，旧批次 ' + command.type + ' 不能改写下一条消息的归属',
        w.S.legacyOwner.sessionId === owner.sessionId && w.S.state.sessionId === owner.sessionId
        && w.classicThreadSessionId() === owner.sessionId && !$('input').disabled);
    }

    // HTTP status may have been sampled while the owner was still provisional
    // but reach this page after native get_state has already identified it.
    setTarget(++run);
    await manager();
    await submit();
    cwd = row.cwd;
    const bound = ownerFor(run), provisionalOwner = { ...bound, sessionId: null };
    ready(run, provisionalOwner);
    pending(json({ ok: true, cwd, workspace: row }));
    await tick();
    assert.equal(currentCommand('get_messages', run), undefined);
    respond(currentCommand('get_state', run), { sessionId: bound.sessionId }, { legacyOwner: bound });
    await until(() => currentCommand('get_messages', run));
    w.reconcileBridgeSnapshot({ bridgeState: 'ready', cwd, bridgeInstance: 'classicbridge', bridgeRun: run,
      hasProject: true, legacyOwner: provisionalOwner });
    respond(currentCommand('get_available_thinking_levels', run), { levels: [] }, { legacyOwner: bound });
    respond(currentCommand('get_messages', run), { messages: [] }, { legacyOwner: bound });
    ok('较早采集的空身份快照晚到，不撤销本批状态绑定或阻断历史',
      !w.S.switching && !$('input').disabled && w.S.state?.sessionId === bound.sessionId
      && w.S.legacyOwner?.sessionId === bound.sessionId && w.classicThreadSessionId() === bound.sessionId);

    const lastState = currentCommand('get_state', run);
    respond({ type: 'new_session', __bridgeRun: run }, { cancelled: false }, { legacyOwner: bound });
    await until(() => currentCommand('get_state', run) !== lastState);
    const next = { ...bound, sessionId: 'new-session' };
    respond(currentCommand('get_state', run), { sessionId: next.sessionId }, { legacyOwner: next });
    respond(currentCommand('get_messages', run), { messages: [] }, { legacyOwner: next });
    respond(currentCommand('get_available_thinking_levels', run), { levels: [] }, { legacyOwner: next });
    ok('主动新建会话后，允许同一进程正常交接身份和草稿',
      w.S.legacyOwner?.sessionId === next.sessionId && w.classicThreadSessionId() === next.sessionId
      && w.S.state?.sessionId === next.sessionId && !$('input').disabled);
  } finally {
    // Allow ready's asynchronous badge reads to finish before discarding the DOM.
    await new Promise(resolve => setImmediate(resolve));
    dom.window.close();
  }
};
