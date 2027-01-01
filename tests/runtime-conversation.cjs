/* P32.4-B：中央 focused conversation 的隔离与生命周期契约。
 *
 * 只测**契约**（草稿/滚动/owner/历史 vs 恢复/关闭/重启），不测像素。所有数据是
 * fixture：不发真实网络、不启 Pi。真实 Electron 闭环见 runtime-electron.cjs。 */
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };

  const dom = new JSDOM(require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8')
    + '<div id="host"></div>', { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
  /* 浏览器模块直接 import 进 Node 时，裸 `CustomEvent` 解析到 Node 原生类，
   * jsdom 的 dispatchEvent 拒收 —— 统一成页面 realm 的事件构造器。 */
  global.CustomEvent = dom.window.CustomEvent;

  const ownedViews = new Set();
  const { stopThinkingDotsCycle } = await import('../public/thinking-dots.js');
  try {
  const { runtimeStore, observeRuntimeFrame, seedRuntimeSnapshot, onRuntimeChange, refreshRuntimeViews,
    setRuntimeTransport, runtimeSubmissionPending } = await import('../public/runtime-state.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
  const { createRuntimeConversation: createView } = await import('../public/runtime-conversation.js');
  const { defineCommands } = await import('../public/palette-model.js');
  const { openRuntimeSessions } = await import('../public/runtime-sessions.js');
  const { getUiLanguage, setUiLanguage } = await import('../public/ui-language.js');
  const { closeModal } = await import('../public/ui/modal.js');
  const createRuntimeConversation = options => { const view = createView(options); ownedViews.add(view); return view; };
  const sidebar = await import('../public/sessions.js');
  const { createSessionSelection, createSessionFocus } = await import('../public/session-selection.js');
  const { runtimeSessionAction } = await import('../public/api.js');

  {
    const { md, updateMessageMarkdown } = await import('../public/markdown.js');
    const streaming = document.createElement('div');
    const fence = ['```diff', '+<tag>', '-old', '```'].join('\n');
    updateMessageMarkdown(streaming, fence, { streaming: true });
    assert.equal(streaming.querySelector('.msg-code-copy'), null);
    const code = streaming.querySelector('pre code');
    updateMessageMarkdown(streaming, fence);
    const button = streaming.querySelector('.msg-code-copy');
    ok('settled message fence offers an accessible copy without replacing code',
      Boolean(button?.getAttribute('aria-label')) && streaming.querySelector('pre code') === code && !streaming.querySelector('tag'));
    const writes = [];
    const clip = Object.getOwnPropertyDescriptor(dom.window.navigator, 'clipboard');
    Object.defineProperty(dom.window.navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { writes.push(text); },
    } });
    try { button.click(); await Promise.resolve(); }
    finally { if (clip) Object.defineProperty(dom.window.navigator, 'clipboard', clip); else delete dom.window.navigator.clipboard; }
    ok('fence copies only original code text including diff and angle brackets', writes.length === 1
      && writes[0] === '+<tag>\n-old' && streaming.querySelectorAll('.msg-code-copy').length === 1
      && !/msg-code-copy/.test(md(fence)));
  }

  const owner = (id, gen = 'one') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: gen, sessionId: 's-' + id });

  const locator = id => ({ conversationId: id, nativeSessionId: 's-' + id, projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch' });
  const workspace = id => ({ branch: 'branch-' + id, projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch' });
  let sidebarRow;
  const sidebarMenu = (target, label) => {
    sidebarRow?.remove();
    sidebarRow = sidebar.createSidebarPreviewRow({ conversationId: target, sessionId: 's-' + target, title: target }, () => {}, '/fixture');
    document.body.append(sidebarRow); sidebarRow.querySelector('.pj-sess-menu-trigger').click();
    return [...document.querySelectorAll('#actionMenu button')].find(button => button.textContent === label);
  };
  const requests = [];
  function acceptPrompt({ owner, command }) {
    if (command?.type !== 'prompt') return;
    const record = runtimeStore.get(owner.conversationId);
    observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: record.cursor + 1,
      event: { type: 'response', command: 'prompt', id: command.id, success: true, data: { disposition: 'started' } } });
  }
  let historyResult = { ok: true, messages: [{ role: 'user', text: '历史问题' }, { role: 'assistant', text: '历史回答' }] };
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    const u = String(url);
    if (!opts.body) return u.includes('conversationId=')
      ? { ok: true, sessionId: 's-' + new URL(u, 'http://fixture.invalid').searchParams.get('conversationId'),
        locator: locator(new URL(u, 'http://fixture.invalid').searchParams.get('conversationId')), messages: historyResult.messages, truncated: false }
      : { ok: true, backendInstance: 'backend', items: [] };
    const body = JSON.parse(opts.body); requests.push(body);
    if (body.command?.type === 'abort') return new Promise(resolve => { global.__stopResolve = resolve; });
    acceptPrompt(body);
    return { ok: true };
  } });

  const host = document.querySelector('#host');
  const view = createRuntimeConversation({ host });
  const output = () => host.querySelector('.rtc-output');
  const input = () => host.querySelector('textarea');
  const btn = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  const stateLine = () => host.querySelector('.rtc-state').textContent;
  const historyDescription = () => output().getAttribute('aria-description') || '';
  const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
  const frame = (id, seq, text, gen = 'one') => observeRuntimeFrame({ type: 'runtime_event', owner: owner(id, gen), eventSequence: seq,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } } });
  defineCommands([{ id: 'view.chat', title: '对话', group: '视图', keywords: 'chat home', run() {} }]);

  runtimeStore.seed({ backendInstance: 'backend', items: [
    { conversationId: 'A', createdAt: '2026-01-01T00:00:00.000Z', workspace: { branch: 'branch-A', projectId: 'project' }, owner: owner('A'), lifecycle: 'ready', activity: 'running', attention: false, error: null, stop: null },
    { conversationId: 'B', createdAt: '2026-01-02T00:00:00.000Z', workspace: { branch: 'branch-B', projectId: 'project' }, owner: owner('B'), lifecycle: 'ready', activity: 'running', attention: false, error: null, stop: null },
    { conversationId: 'C', createdAt: '2026-01-03T00:00:00.000Z', workspace: { branch: 'branch-C', projectId: 'project' }, owner: owner('C'), lifecycle: 'ready', activity: 'idle', attention: false, error: null, stop: null },
    { conversationId: 'D', nativeSessionId: 's-D', createdAt: '2026-01-03T00:00:00.000Z', workspace: workspace('D'), owner: null, lifecycle: 'dormant', activity: 'idle', attention: false, error: null, stop: null },
    { conversationId: 'E', nativeSessionId: 's-E', createdAt: '2026-01-04T00:00:00.000Z', workspace: workspace('E'), owner: null, lifecycle: 'dormant', activity: 'idle', attention: false, error: null, stop: null },
  ] });

  /* 行内模糊候选在 Escape 关闭后，Enter 与发送按钮都必须保留完整普通正文。 */
  {
    const sendHost = document.createElement('div'); document.body.append(sendHost);
    const sendView = createRuntimeConversation({ host: sendHost });
    sendView.show('C');
    const sendInput = () => sendHost.querySelector('textarea');
    const sendButton = () => [...sendHost.querySelectorAll('button')].find(button => button.textContent.includes('发送'));
    const promptCalls = () => requests.filter(request => request.command?.type === 'prompt');
    const openMenu = () => document.querySelector('.ui3-inline-menu:not([hidden])');
    const message = '参考路径\n/home';
    sendInput().focus(); sendInput().value = message; sendInput().setSelectionRange(message.length, message.length);
    sendInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    ok('Runtime 显示正文末尾的模糊命令候选', Boolean(openMenu()));
    sendInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    ok('Runtime Escape 只关闭候选菜单', !openMenu());
    sendInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    await tick();
    ok('Runtime Escape 后 Enter 原样发送完整正文一次', promptCalls().length === 1 && promptCalls()[0].command.message === message);

    sendInput().focus(); sendInput().value = message; sendInput().setSelectionRange(message.length, message.length);
    sendInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    sendInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    sendButton().click(); await tick();
    ok('Runtime Escape 后点击发送原样提交第二次正文', promptCalls().length === 2 && promptCalls()[1].command.message === message);
    const { configurePrimaryAgentRouting } = await import('../public/primary-agent-routing.js');
    const wait = Promise.withResolvers();
    let attempts = 0;
    configurePrimaryAgentRouting({ snapshot: target => target === 'C' ? { key: 'C', selectionRevision: 1 } : null,
      project() {}, async preparePi(text) { attempts++; await wait.promise; return { message: text }; } });
    try {
      sendInput().value = 'keep C';
      sendInput().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      sendButton().click();
      await tick();
      sendView.show('A');
      wait.resolve();
      await tick();
      sendView.show('C');
      ok('切换会话时取消尚在核对历史的发送，并保留原草稿',
        attempts === 1 && promptCalls().length === 2 && sendInput().value === 'keep C');
      const item = runtimeStore.get('C').item;
      const kind = item.kind;
      item.kind = 'worktree';
      configurePrimaryAgentRouting({ snapshot: () => null, project() {}, preparePi() { throw Error('not a project'); } });
      sendButton().click();
      await tick();
      ok('受管工作树继续使用原生 Pi 发送', promptCalls().length === 3 && promptCalls()[2].command.message === 'keep C');
      item.kind = kind;
    } finally { configurePrimaryAgentRouting(null); }
    sendView.dispose(); sendHost.remove(); requests.length = 0;
  }

  {
    let selecting = false;
    const handoffHost = document.createElement('div'); document.body.append(handoffHost);
    const handoffView = createRuntimeConversation({ host: handoffHost, navigationPending: () => selecting });
    handoffView.show('C');
    const field = handoffHost.querySelector('.rtc-composer textarea');
    const sendButton = handoffHost.querySelector('.rtc-send');
    const oldText = 'keep with C until user returns';
    field.value = oldText; field.dispatchEvent(new dom.window.Event('input'));
    assert.equal(sendButton.disabled, false, 'before navigation the old composer is usable');
    selecting = true; handoffView.draw();
    field.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    sendButton.click(); await tick();
    ok('Runtime 更换输入目标期间，Enter 和发送按钮均不能投给旧会话',
      field.readOnly && sendButton.disabled && field.value === oldText && runtimeStore.get('C').draft === oldText
      && !requests.some(request => request.command?.type === 'prompt' || request.command?.type === 'steer'));
    selecting = false; handoffView.show('B');
    ok('Runtime 切换完成后新会话不会继承旧正文或重放提交',
      field.value === '' && !field.readOnly && runtimeStore.get('C').draft === oldText
      && !requests.some(request => request.command?.type === 'prompt' || request.command?.type === 'steer'));
    handoffView.show('C');
    assert.equal(field.value, oldText, 'going back restores the original draft');
    field.value = ''; field.dispatchEvent(new dom.window.Event('input'));
    handoffView.dispose(); handoffHost.remove();
  }

  {
    let selecting = true;
    const handoffHost = document.createElement('div'); document.body.append(handoffHost);
    const handoffView = createRuntimeConversation({ host: handoffHost, navigationPending: () => selecting });
    handoffView.show('A');
    const input = handoffHost.querySelector('.rtc-composer textarea');
    const stopButton = handoffHost.querySelector('.rtc-stop');
    const aborts = () => requests.filter(request => request.command?.type === 'abort');
    const before = aborts().length;
    assert.ok(input.readOnly && !stopButton.hidden && !stopButton.disabled, 'pending navigation must leave explicit Stop available');
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick();
    ok('Runtime 等待新对话时旧输入框的 Escape 不会停止旧任务', aborts().length === before);
    stopButton.click(); await tick();
    ok('Runtime 等待新对话时显式点击停止仍只作用于原会话',
      aborts().length === before + 1 && aborts().at(-1).owner.conversationId === 'A');
    global.__stopResolve?.({ ok: true });
    await tick();
    selecting = false; handoffView.draw();
    handoffView.dispose(); handoffHost.remove(); requests.length = 0;
  }

  frame('A', 1, 'A-output'); frame('B', 1, 'B-output');
  view.show('A');
  ok('切到 A 显示 A 自己的输出', output().textContent === 'A-output');
  {
    const priorRequests = requests.length;
    input().value = '断线期间保留的草稿'; input().dispatchEvent(new dom.window.Event('input'));
    setRuntimeTransport({ online: false, recovering: false }); view.draw();
    ok('Runtime 断线静默重连并禁用发送和停止，草稿仍可编辑',
      !host.querySelector('.rtc-notice').textContent.includes('执行状态未知') && !input().disabled
        && btn('发送').disabled && btn('停止').disabled);
    btn('发送').click(); btn('停止').click(); await tick();
    ok('Runtime 断线期间不发送或停止且保留草稿',
      requests.length === priorRequests && runtimeStore.get('A').draft === '断线期间保留的草稿');
    setRuntimeTransport({ online: false, recovering: true }); view.draw();
    ok('Runtime 权威同步期间仍锁住操作且不显示技术提示',
      !host.querySelector('.rtc-notice').textContent && btn('发送').disabled && btn('停止').disabled);
    setRuntimeTransport({ online: true, recovering: false }); view.draw();
    ok('Runtime 权威同步成功后恢复操作且草稿保留', !input().disabled && !btn('停止').disabled
      && input().value === '断线期间保留的草稿');
  }

  {
    view.show('A');
    requests.length = 0;
    setRuntimeTransport({ online: false, recovering: false }); view.draw();
    view.show('D'); await tick();
    ok('断线时选择休眠会话不会提前发送 resume', !requests.some(request => request.action === 'resume'));
    setRuntimeTransport({ online: false, recovering: true }); view.draw();
    view.show('D'); await tick();
    ok('权威同步未完成时选择休眠会话仍不会发送 resume',
      !requests.some(request => request.action === 'resume'));
    view.show('A');
    setRuntimeTransport({ online: true, recovering: false }); await tick();
    ok('同步恢复后只对当前休眠会话自动恢复，不补发已切走的目标',
      !requests.some(request => request.action === 'resume' && request.conversationId === 'D'));
    requests.length = 0;
  }

  /* 独立会话面板与中央视图共用同一传输守卫。断线或权威同步期间，本地
   * 选择仍可发生，但不得发出 focus/read、进程控制、重启、关闭、浏览器
   * 或弹窗关闭 blur。在线请求跨越 epoch 的迟到结果也不能再派发后续写。 */
  {
    const { configureRuntimeSessions } = await import('../public/runtime-sessions.js');
    const previousFetch = global.fetch, previousDesktop = window.piGuiDesktop;
    const sessionRequests = [], focusCalls = [];
    let browserCalls = 0, heldFocus = null, heldStatus = null;
    const respond = data => ({ json: async () => data });
    window.piGuiDesktop = { ...(previousDesktop || {}), runtimeBrowser: {} };
    configureRuntimeSessions({ pane: document.body, focusView: () => focusCalls.push('focus'), openBrowser: async () => { browserCalls++; } });
    global.fetch = async (url, options = {}) => {
      if (String(url) === '/api/runtime-sessions' && !options.body) {
        return respond({ ok: true, backendInstance: 'backend', items: runtimeStore.values().map(record => record.item) });
      }
      if (String(url) === '/api/runtime-sessions' && options.body) {
        const body = JSON.parse(options.body); sessionRequests.push(body);
        if (body.action === 'focus' && heldFocus) return new Promise(resolve => { heldFocus.resolve = () => resolve(respond({ ok: true })); });
        if (body.action === 'read') return respond({ ok: true, data: { messages: [] } });
        if (body.action === 'process' && body.args?.action === 'status') {
          const status = { ok: true, available: true, enabled: true, generation: 4,
            processes: [{ id: 'dev-1', name: 'dev', state: 'running', revision: 2 }] };
          return heldStatus ? new Promise(resolve => { heldStatus.resolve = () => resolve(respond(status)); }) : respond(status);
        }
        return respond({ ok: true });
      }
      return previousFetch(url, options);
    };
    const dialog = () => document.querySelector('#modalCard');
    const control = label => [...dialog().querySelectorAll('.runtime-controls button')].find(item => item.textContent === label);
    const processButtons = () => [...dialog().querySelectorAll('.runtime-processes button')];
    try {
      setRuntimeTransport({ online: true, recovering: false });
      openRuntimeSessions({}, null, { selectedId: 'A' }); await tick(12);
      control('开发进程').click(); await tick(10);
      ok('独立会话面板在线可读取进程并生成操作按钮', processButtons().length === 4);

      setRuntimeTransport({ online: false, recovering: false }); await tick(6);
      const offlineBefore = sessionRequests.length;
      ok('独立会话面板断线禁用重启、关闭、进程与浏览器入口', control('重启').disabled && control('关闭会话').disabled
        && control('开发进程').disabled && control('Browser').disabled && processButtons().every(button => button.disabled));
      dialog().querySelector('[data-conversation-id="B"]').click(); await tick(8);
      for (const label of ['开发进程', 'Browser', '重启', '关闭会话']) control(label).click();
      for (const button of processButtons()) button.click();
      await tick(8);
      ok('独立会话面板断线仍本地切选且不发 focus、read、进程或生命周期写',
        dialog().querySelector('[data-conversation-id="B"]').getAttribute('aria-pressed') === 'true'
          && sessionRequests.length === offlineBefore
          && sessionRequests.slice(offlineBefore).length === 0);
      dialog().querySelector('.wt-head button').click(); await tick(8);
      ok('独立会话面板断线关闭不补发 blur', sessionRequests.length === offlineBefore
        && !sessionRequests.some(body => body.action === 'blur'));

      setRuntimeTransport({ online: false, recovering: true });
      openRuntimeSessions({}, null, { selectedId: 'A' }); await tick(12);
      const recoveringBefore = sessionRequests.length;
      dialog().querySelector('[data-conversation-id="B"]').click(); await tick(8);
      for (const label of ['重启', '关闭会话', '开发进程', 'Browser']) control(label).click();
      await tick(8);
      ok('权威同步期间独立会话面板选择与操作全部保持只读', control('重启').disabled && control('关闭会话').disabled
        && control('开发进程').disabled && control('Browser').disabled && sessionRequests.length === recoveringBefore);
      dialog().querySelector('.wt-head button').click(); await tick(8);
      ok('权威同步期间关闭独立会话面板不补发 blur', sessionRequests.length === recoveringBefore
        && !sessionRequests.some(body => body.action === 'blur'));

      setRuntimeTransport({ online: true, recovering: false }); await tick(4);
      openRuntimeSessions({}, null, { selectedId: 'A' }); await tick(12);
      heldFocus = {}; dialog().querySelector('[data-conversation-id="B"]').click(); await tick(10);
      assert.equal(typeof heldFocus.resolve, 'function');
      const focusRequests = sessionRequests.filter(body => body.action === 'focus').length;
      setRuntimeTransport({ online: false, recovering: false }); await tick(4);
      heldFocus.resolve(); await tick(10); heldFocus = null;
      ok('在线 focus 响应跨越断线 epoch 后不续发 read 或切中央视图',
        sessionRequests.filter(body => body.action === 'focus').length === focusRequests
          && !sessionRequests.some(body => body.action === 'read') && focusCalls.length === 0);

      setRuntimeTransport({ online: true, recovering: false }); await tick(4);
      heldStatus = {}; control('开发进程').click(); await tick(10);
      assert.equal(typeof heldStatus.resolve, 'function');
      const statusesBefore = sessionRequests.filter(body => body.action === 'process' && body.args?.action === 'status').length;
      setRuntimeTransport({ online: false, recovering: false }); await tick(4);
      heldStatus.resolve(); await tick(10); heldStatus = null;
      ok('在线进程查询响应跨越断线 epoch 后不渲染过期操作',
        sessionRequests.filter(body => body.action === 'process' && body.args?.action === 'status').length === statusesBefore
          && processButtons().length === 0 && !sessionRequests.some(body => body.action === 'process' && body.args?.action !== 'status'));
    } finally {
      setRuntimeTransport({ online: true, recovering: false });
      closeModal(); await tick();
      global.fetch = previousFetch;
      configureRuntimeSessions({ pane: null, focusView: null, openBrowser: null });
      window.piGuiDesktop = previousDesktop;
    }
  }

  /* ---- 7：草稿分离 ---- */
  input().value = 'draft A'; input().dispatchEvent(new dom.window.Event('input'));
  view.show('B');
  ok('切到 B 后不显示 A 的输出', output().textContent === 'B-output');
  ok('切到 B 后输入框为空（草稿不串）', input().value === '');
  input().value = 'draft B'; input().dispatchEvent(new dom.window.Event('input'));
  view.show('A');
  ok('切回 A 草稿仍在', input().value === 'draft A');
  view.show('B');
  ok('切回 B 草稿仍在', input().value === 'draft B');

  /* ---- 8：滚动分离 ---- */
  view.show('A'); output().scrollTop = 42; view.show('B'); output().scrollTop = 7;
  view.show('A');
  ok('A 的滚动位置被恢复（不串到 B）', output().scrollTop === 42);
  view.show('B');
  ok('B 的滚动位置被恢复', output().scrollTop === 7);

  /* ---- 9/10：A streaming 时切 B，A 的 delta 不进 B DOM ---- */
  view.show('A');
  view.show('B');
  const beforeB = output().textContent;
  frame('A', 2, '-late-A');
  ok('切到 B 后 A 的新 delta 不进 B 的 DOM', output().textContent === beforeB && !output().textContent.includes('late-A'));
  view.show('A');
  ok('切回 A 能看到 A 的迟到 delta（后台确实继续在跑）', output().textContent.includes('-late-A'));

  /* ---- 12：A 的 Stop 响应不修改 B ---- */
  view.show('A'); btn('停止').click(); await tick();
  ok('Stop 请求未完成时立刻显示当前会话正在停止', /正在停止/.test(stateLine()) && host.querySelector('.rtc-state').hidden === false);
  const stopCall = requests.find(r => r.command?.type === 'abort');
  ok('Stop 带 A 的完整 owner', stopCall && stopCall.owner.conversationId === 'A' && stopCall.owner.runtimeGeneration === 'one');
  view.show('B'); ok('切到 B 不继承 A 的停止状态', !/正在停止/.test(stateLine())); input().value = 'draft B2'; input().dispatchEvent(new dom.window.Event('input'));
  global.__stopResolve({ ok: true }); await tick();
  ok('迟到的 A Stop 响应不改 B 的草稿', input().value === 'draft B2');
  ok('迟到的 A Stop 响应不改 B 的输出', output().textContent === 'B-output');

  /* ---- 13：同 approval id 按 owner 隔离 ---- */
  const sharedApprovalDeadline = Date.now() + 10000;
  const approval = (id, gen = 'one') => observeRuntimeFrame({ type: 'runtime_event', owner: owner(id, gen), eventSequence: 9,
    event: { type: 'extension_ui_request', id: 'shared-approval', method: 'confirm', title: 'Approve ' + id,
      approvalDeadline: sharedApprovalDeadline } });
  view.show('A'); approval('A'); await tick();
  const approvalCountdown = host.querySelector('.rtc-approval-deadline');
  ok('显示 Pi 当前审批的剩余时间', approvalCountdown && /约 [0-9]+ 秒/.test(approvalCountdown.textContent));
  const initialCountdown = approvalCountdown?.textContent;
  await new Promise(resolve => setTimeout(resolve, 1100));
  ok('审批剩余时间持续刷新', Boolean(initialCountdown && initialCountdown !== approvalCountdown.textContent));
  const capturedA = btn('允许一次');
  ok('A 的审批出现在 A 的视图里', Boolean(capturedA) && host.textContent.includes('Approve A'));
  ok('Runtime 审批持续说明一次性与取消的拒绝语义，且不伪造总是允许',
    host.querySelector('.rtc-approval-note')?.textContent.includes('取消会拒绝本次请求')
      && !/总是允许|Always allow/i.test(host.querySelector('.rtc-approval').textContent));
  view.show('B'); approval('B'); await tick();
  ok('切到 B 后显示的是 B 的审批', host.textContent.includes('Approve B'));
  requests.length = 0;
  capturedA.click(); await tick();
  const answered = requests.filter(r => r.command?.type === 'extension_ui_response');
  ok('捕获 A 的审批后切 B，应答仍只发给 A 的完整 owner',
    answered.length === 1 && answered[0].owner.conversationId === 'A' && answered[0].command.id === 'shared-approval'
      && answered[0].command.approvalDeadline === sharedApprovalDeadline);
  ok('A 的审批应答不清掉 B 自己的审批', host.textContent.includes('Approve B'));

  /* ---- 13-F5：审批输入在语言往返和 A→B→A 时按请求保留 ---- */
  {
    const previousLanguage = getUiLanguage();
    const methods = ['input', 'editor'];
    const addApproval = (approvalOwner, method, requestId, sequence) => observeRuntimeFrame({ type: 'runtime_event', owner: approvalOwner,
      eventSequence: sequence, event: { type: 'extension_ui_request', id: requestId, method, title: `Fixture ${method}` } });
    const fields = (container, selector) => [...container.querySelectorAll(`${selector} textarea`)];
    const values = (container, selector) => fields(container, selector).map(field => field.value);
    const approvalRow = (container, selector, title) => [...container.querySelectorAll(selector)]
      .find(row => row.querySelector('p')?.textContent === title);
    const enterValues = (container, selector, prefix) => fields(container, selector).forEach((field, index) => {
      field.value = `${prefix}-${methods[index]}-draft`;
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const chooseInDialog = async (dialog, conversationId) => {
      dialog.querySelector(`[data-conversation-id="${conversationId}"]`).click();
      await tick();
    };

    try {
      setUiLanguage('zh-CN');
      for (const conversationId of ['A', 'B']) {
        const record = runtimeStore.get(conversationId);
        addApproval(record.owner, 'input', 'f5-input', record.cursor + 1);
        addApproval(record.owner, 'editor', 'f5-editor', record.cursor + 2);
        addApproval(record.owner, 'confirm', 'f5-confirm', record.cursor + 3);
      }

      const primaryValues = () => values(host, '.rtc-approval');
      view.show('A'); await tick();
      enterValues(host, '.rtc-approval', 'A');
      const expectedPrimaryA = primaryValues();
      setUiLanguage('en');
      assert.deepEqual(primaryValues(), expectedPrimaryA);
      assert.equal(approvalRow(host, '.rtc-approval', 'Fixture confirm')?.querySelector('button')?.textContent.trim(), 'Allow once');
      setUiLanguage('zh-CN');
      assert.deepEqual(primaryValues(), expectedPrimaryA);
      view.show('B'); await tick();
      assert.deepEqual(primaryValues(), ['', '']);
      enterValues(host, '.rtc-approval', 'B');
      const expectedPrimaryB = primaryValues();
      setUiLanguage('en'); setUiLanguage('zh-CN');
      assert.deepEqual(primaryValues(), expectedPrimaryB);
      view.show('A'); await tick();
      assert.deepEqual(primaryValues(), expectedPrimaryA);
      view.show('B'); await tick();
      assert.deepEqual(primaryValues(), expectedPrimaryB);
      ok('中央会话审批的 input/editor 草稿在语言往返和 A→B→A 后仍按请求保留', true);

      const fetchBeforeSessions = global.fetch;
      global.fetch = async (_url, options = {}) => {
        if (!options.body) return { json: async () => ({ ok: true, backendInstance: 'backend',
          items: runtimeStore.values().map(record => record.item) }) };
        const body = JSON.parse(options.body);
        requests.push(body);
        return { ok: true, json: async () => body.action === 'read' ? { ok: true, data: { messages: [] } } : { ok: true } };
      };
      try {
        openRuntimeSessions({}, null, { selectedId: 'A' });
        await tick();
        const dialog = document.querySelector('#modalCard');
        const sessionValues = () => values(dialog, '.runtime-approval');
        const sessionInputRow = () => approvalRow(dialog, '.runtime-approval', 'Fixture input');
        const sessionConfirmRow = () => approvalRow(dialog, '.runtime-approval', 'Fixture confirm');
        enterValues(dialog, '.runtime-approval', 'A');
        const expectedSessionA = sessionValues();
        setUiLanguage('en');
        assert.deepEqual(sessionValues(), expectedSessionA);
        assert.equal(sessionInputRow()?.querySelector('button')?.textContent.trim(), 'Submit');
        assert.equal(sessionInputRow()?.querySelectorAll('button')[1]?.textContent.trim(), 'Cancel');
        assert.equal(sessionConfirmRow()?.querySelector('button')?.textContent.trim(), 'Allow once');
        assert.equal(sessionConfirmRow()?.querySelectorAll('button')[1]?.textContent.trim(), 'Reject');
        assert.equal(sessionConfirmRow()?.querySelectorAll('button')[2]?.textContent.trim(), 'Cancel');
        assert.match(sessionConfirmRow()?.querySelector('.rtc-approval-note')?.textContent || '', /Cancel rejects this request/);
        setUiLanguage('zh-CN');
        assert.deepEqual(sessionValues(), expectedSessionA);
        await chooseInDialog(dialog, 'B');
        assert.deepEqual(sessionValues(), ['', '']);
        enterValues(dialog, '.runtime-approval', 'B');
        const expectedSessionB = sessionValues();
        setUiLanguage('en'); setUiLanguage('zh-CN');
        assert.deepEqual(sessionValues(), expectedSessionB);
        await chooseInDialog(dialog, 'A');
        assert.deepEqual(sessionValues(), expectedSessionA);
        await chooseInDialog(dialog, 'B');
        assert.deepEqual(sessionValues(), expectedSessionB);
        ok('独立会话审批输入保留 A/B 草稿且所有固定按钮随界面语言切换', true);

        await chooseInDialog(dialog, 'A');
        view.show('A'); await tick();
        enterValues(host, '.rtc-approval', 'old-owner');
        enterValues(dialog, '.runtime-approval', 'old-owner');
        const changedOwner = owner('A', 'replacement-generation');
        const snapshotItems = runtimeStore.values().map(record => record.item.conversationId === 'A'
          ? { ...record.item, owner: changedOwner, revision: (record.item.revision || 0) + 1 } : record.item);
        assert.equal(runtimeStore.seed({ backendInstance: 'backend', items: snapshotItems }), true);
        for (const method of methods) {
          const record = runtimeStore.get('A');
          addApproval(record.owner, method, `f5-${method}`, record.cursor + 1);
        }
        await tick();
        assert.deepEqual(values(host, '.rtc-approval'), ['', '']);
        assert.deepEqual(sessionValues(), ['', '']);
        ok('owner 替换后同 ID 的新审批不继承旧 owner 草稿', true);

        enterValues(host, '.rtc-approval', 'old-request');
        enterValues(dialog, '.runtime-approval', 'old-request');
        const responsesBeforeReplacement = requests.filter(body => body.command?.type === 'extension_ui_response').length;
        const record = runtimeStore.get('A');
        assert.equal(runtimeStore.reconcileApprovals(record.owner, [], record.cursor), true);
        refreshRuntimeViews();
        for (const method of methods) {
          const current = runtimeStore.get('A');
          addApproval(current.owner, method, `f5-${method}`, current.cursor + 1);
        }
        await tick();
        setUiLanguage('en'); setUiLanguage('zh-CN');
        assert.deepEqual(values(host, '.rtc-approval'), ['', '']);
        assert.deepEqual(sessionValues(), ['', '']);
        assert.equal(requests.filter(body => body.command?.type === 'extension_ui_response').length, responsesBeforeReplacement);
        ok('同 owner 的请求以相同 ID 替换后草稿隔离且不自动应答', true);
      } finally {
        closeModal();
        global.fetch = fetchBeforeSessions;
      }
    } finally {
      setUiLanguage(previousLanguage);
      /* Leave the later select/recovery cases on their original A generation.
       * The F5 owner-replacement probe intentionally advances A to a new owner. */
      const cleanupItems = runtimeStore.values().map(record => record.item.conversationId === 'A'
        ? { ...record.item, owner: owner('A'), lifecycle: 'ready', activity: 'running', revision: (record.item.revision || 0) + 1 }
        : record.item);
      seedRuntimeSnapshot({ backendInstance: 'backend', items: cleanupItems });
    }
  }

  const selectPrefix = 'p'.repeat(80);
  const selectValues = [selectPrefix + '000', ...Array.from({ length: 98 }, (_, index) => selectPrefix + String(index + 1).padStart(3, '0')),
    selectPrefix + 'last-' + 'z'.repeat(1800)];
  const selectRequest = (id, options) => ({ type: 'extension_ui_request', id, method: 'select', title: 'Choose an option', options });
  const clickRuntimeOption = async (index, label) => {
    await tick();
    const row = host.querySelector('.rtc-approval');
    assert.ok(row, 'Runtime select approval is rendered');
    const buttons = [...row.querySelectorAll('button')];
    assert.equal(buttons.length, 101, '100 options plus cancel');
    assert.equal(buttons[index].textContent, label);
    requests.length = 0;
    buttons[index].click();
    await tick();
    const response = requests.find(item => item.command?.type === 'extension_ui_response');
    assert.equal(response?.command?.value, selectValues[index]);
  };
  view.show('A');
  const liveCursor = runtimeStore.get('A').cursor + 1;
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: liveCursor,
    event: selectRequest('runtime-select-live', selectValues) });
  const liveLabels = runtimeStore.get('A').approvals.find(item => item.id === 'runtime-select-live').optionLabels;
  ok('Runtime live select labels disambiguate matching prefixes', liveLabels.length === 100 && new Set(liveLabels).size === 100);
  await clickRuntimeOption(99, liveLabels[99]);
  ok('Runtime live click responds with the exact 100th value', requests.some(item => item.command?.value === selectValues[99]));

  const recoveryRecord = runtimeStore.get('A');
  const recoveredApproval = { id: 'runtime-select-recovered', method: 'select', title: 'Recovered select', options: selectValues };
  const recoverApprovals = createRuntimeRecovery({ store: runtimeStore, seed: snapshot => seedRuntimeSnapshot(snapshot),
    observe: observeRuntimeFrame, changed: refreshRuntimeViews, readSnapshot: async () => ({ ok: true, items: [] }),
    read: async args => {
      if (args.action === 'events') return { ok: true, owner: owner('A'), cursor: recoveryRecord.cursor, events: [], approvals: [recoveredApproval] };
      if (args.action === 'execution-history') return { ok: false, code: 'history_unavailable' };
      if (args.action === 'read') return { ok: true, data: { messages: [] } };
      throw new Error('unexpected recovery read ' + args.action);
    } });
  await recoverApprovals.one('A', owner('A'));
  const recoveredLabels = runtimeStore.get('A').approvals.find(item => item.id === recoveredApproval.id).optionLabels;
  ok('Runtime recovery restores all uniquely labeled select choices', recoveredLabels.length === 100 && new Set(recoveredLabels).size === 100);
  await clickRuntimeOption(20, recoveredLabels[20]);
  ok('Runtime recovered click responds with the exact original value', requests.some(item => item.command?.value === selectValues[20]));

  /* Runtime recovery is an authority-bound read. A failed events read must
   * settle false so the caller can retry, and a disconnected generation must
   * not apply a late snapshot or history response. */
  {
    const recoveryOwner = { ...owner('RECOVERY-EPOCH'), sessionId: 'native-recovery-epoch' };
    const recoveryRecord = { owner: recoveryOwner,
      item: { conversationId: recoveryOwner.conversationId, revision: 1, lifecycle: 'ready', activity: 'running' },
      cursor: 1, needsNativeHistory: false, truncated: false, approvals: [], pendingEdit: null };
    const recoveryStore = {
      get: id => id === recoveryOwner.conversationId ? recoveryRecord : null,
      values: () => [recoveryRecord],
      reconcileApprovals: () => true,
    };
    let eventsMode = 'failed', failedReads = 0, changedReads = 0, eventsGate;
    const epochRecovery = createRuntimeRecovery({
      store: recoveryStore,
      seed: () => true,
      observe: () => {},
      changed: () => { changedReads++; },
      failed: () => { failedReads++; },
      readSnapshot: async () => ({ ok: true, items: [] }),
      read: async args => {
        assert.equal(args.action, 'events');
        if (eventsMode === 'failed') return { ok: false, code: 'events_unavailable' };
        if (eventsMode === 'gate') return new Promise(resolve => { eventsGate = resolve; });
        return { ok: true, owner: recoveryOwner, cursor: 1, events: [], approvals: [] };
      },
    });
    assert.equal(await epochRecovery(5), false);
    ok('Runtime events 失败向 recover 传播 false 并触发失败回调', failedReads === 1 && changedReads === 0);
    eventsMode = 'ok';
    assert.equal(await epochRecovery(5), true);
    ok('同一代次失败后可重试并恢复成功', changedReads === 1);

    eventsMode = 'gate';
    const pendingRecovery = epochRecovery(6);
    await tick(2);
    assert.equal(typeof eventsGate, 'function');
    assert.equal(epochRecovery.invalidate(6), true);
    eventsGate({ ok: true, owner: recoveryOwner, cursor: 1, events: [], approvals: [] });
    assert.equal(await pendingRecovery, false);
    ok('断线 invalidate 立即使在途恢复失效且不落地迟到结果', changedReads === 1 && failedReads === 1);
    assert.equal(await epochRecovery(6), false);
    eventsMode = 'ok';
    assert.equal(await epochRecovery(7), true);
    ok('新连接代次可恢复，旧代次调用不会重新打开请求', changedReads === 2 && await epochRecovery(5) === false);
  }

  /* ---- 14/15：打开 dormant 历史会话立即呈现历史并自动在后台恢复，不发 prompt，无旧恢复占位文案 ---- */
  /* Backend restart history fixture. The owner:null/revision=0 bridge
   * transition must preserve only the visible summary and draft until the new
   * owner can read native history at its fresh revision. */
  {
    const restartStore = createRuntimeStore();
    const restartWorkspace = { projectId: 'restart-project', workspaceId: 'restart-ws', workspaceEpoch: 'restart-epoch' };
    const restartOwner = { backendInstance: 'restart-before', projectId: restartWorkspace.projectId,
      workspaceId: restartWorkspace.workspaceId, workspaceEpoch: restartWorkspace.workspaceEpoch,
      conversationId: 'RESTART-HISTORY', runtimeId: 'restart-old', runtimeGeneration: 'restart-old-gen', sessionId: 'native-restart' };
    const resumedOwner = { ...restartOwner, backendInstance: 'restart-after', runtimeId: 'restart-new', runtimeGeneration: 'restart-new-gen' };
    const restartItem = { conversationId: restartOwner.conversationId, nativeSessionId: restartOwner.sessionId,
      workspace: restartWorkspace, owner: restartOwner, lifecycle: 'ready', activity: 'running', revision: 42 };
    restartStore.seed({ backendInstance: restartOwner.backendInstance, items: [restartItem] });
    const restartRecord = restartStore.get(restartOwner.conversationId);
    restartRecord.draft = 'unsent draft';
    restartStore.apply({ type: 'runtime_event', owner: restartOwner, eventSequence: 2,
      event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'old output' } } });
    let restartPhase = 'dormant', restartHistoryReads = 0;
    const restartRecovery = createRuntimeRecovery({
      store: restartStore,
      seed: snapshot => restartStore.seed(snapshot),
      observe: frame => restartStore.apply(frame),
      changed: () => {},
      readSnapshot: async () => ({ ok: true, backendInstance: 'restart-after', items: [{
        conversationId: restartOwner.conversationId, nativeSessionId: restartOwner.sessionId, workspace: restartWorkspace,
        owner: restartPhase === 'dormant' ? null : resumedOwner,
        lifecycle: restartPhase === 'dormant' ? 'dormant' : 'ready', activity: 'idle', revision: restartPhase === 'dormant' ? 0 : 1,
      }] }),
      read: async args => {
        if (args.action === 'events') return { ok: true, owner: resumedOwner, cursor: 0, events: [], approvals: [],
          item: { conversationId: restartOwner.conversationId, owner: resumedOwner, lifecycle: 'ready', activity: 'idle', revision: 1 } };
        if (args.action === 'read') {
          restartHistoryReads++;
          return { ok: true, data: { messages: [
            { role: 'user', content: [{ type: 'text', text: 'history prompt' }] },
            { role: 'assistant', content: [{ type: 'text', text: 'history answer' }] },
          ] } };
        }
        throw new Error('unexpected restart recovery read ' + args.action);
      },
    });
    assert.equal(await restartRecovery(20), true);
    ok('backend restart retains old summary and draft without owner', restartRecord.owner === null
      && restartRecord.text === 'old output' && restartRecord.draft === 'unsent draft'
      && restartRecord.backendHandoff === true);
    restartPhase = 'ready';
    assert.equal(await restartRecovery(21), true);
    ok('new owner revision restores authoritative native history', restartRecord.owner?.runtimeGeneration === resumedOwner.runtimeGeneration
      && restartRecord.item.revision === 1 && restartHistoryReads === 1
      && restartRecord.text.includes('history prompt') && restartRecord.text.includes('history answer')
      && restartRecord.draft === 'unsent draft');
  }

  requests.length = 0;
  view.show('D'); await tick();
  ok('切到 dormant 立即呈现历史并自动后台恢复（去重、不发 prompt）',
    output().textContent.includes('历史问题') && output().textContent.includes('历史回答')
    && requests.filter(r => r.action === 'resume' && r.conversationId === 'D').length === 1
    && !requests.some(r => r.command?.type === 'prompt'));
  ok('普通历史会话不再显示「输入消息以恢复会话」旧文案且不重复中央管理栏',
    !input().placeholder.includes('恢复会话') && !host.querySelector('.rtc-head,.rtc-controls') && !btn('打开历史'));
  ok('重复选择同一会话进行启动去重，不重复发送 resume', (() => {
    const before = requests.filter(r => r.action === 'resume' && r.conversationId === 'D').length;
    view.show('D');
    return requests.filter(r => r.action === 'resume' && r.conversationId === 'D').length === before;
  })());
  ok('历史证据不含旧名额文案', !historyDescription().includes('名额'));
  ok('历史正文只读但恢复期间保留阅读和编辑草稿能力', !input().disabled && !output().querySelector('[contenteditable="true"]'));
  ok('恢复失败时不无限重试且保留历史、草稿与轻量失败提示',
    host.querySelector('.rtc-notice').textContent.includes('会话恢复失败')
    && output().textContent.includes('历史问题'));
  requests.length = 0;
  sidebarMenu('D', '恢复会话').click(); await tick();
  ok('侧栏显式「恢复会话」仍可手动触发一次 resume', requests.length === 1 && requests[0].action === 'resume' && requests[0].conversationId === 'D');

  /* ---- 16/17：close → dormant；restart → 新 runtime identity 且旧 owner 不再命中 ---- */
  requests.length = 0;
  view.show('A'); sidebarMenu('A', '关闭会话').click(); await tick();
  ok('确认前不会关闭当前会话', requests.length === 0);
  document.querySelector('#confirmCard button.danger').click(); await tick();
  ok('关闭会话带 A 的 captured owner', requests[0]?.action === 'close' && requests[0].owner.conversationId === 'A' && requests[0].owner.runtimeGeneration === 'one');
  observeRuntimeFrame({ type: 'runtime_state', owner: owner('A'), item: { conversationId: 'A', createdAt: '2026-01-01T00:00:00.000Z',
    workspace: { branch: 'branch-A', projectId: 'project' }, owner: null, lifecycle: 'dormant', activity: 'idle', attention: false, focused: false, error: null, stop: null } });
  await tick();
  ok('关闭后保留会话与侧栏恢复入口，不遗留旧中央管理栏', runtimeStore.get('A').item.lifecycle === 'dormant' && !sidebarMenu('A', '恢复会话').disabled && !host.querySelector('.rtc-controls'));

  /* ---- 11：stale（旧 generation）事件不作用于重启后的 A ---- */
  const restarted = { ...owner('A', 'two') };
  observeRuntimeFrame({ type: 'runtime_state', owner: restarted, item: { conversationId: 'A', createdAt: '2026-01-01T00:00:00.000Z',
    workspace: { branch: 'branch-A', projectId: 'project' }, owner: restarted, lifecycle: 'ready', activity: 'idle', attention: false, focused: false, error: null, stop: null } });
  await tick();
  const afterRestart = output().textContent;
  frame('A', 3, '-stale-old-gen', 'one');
  ok('旧 generation 的 delta 不进入重启后的 A', output().textContent === afterRestart && !output().textContent.includes('-stale-old-gen'));
  frame('A', 4, '-fresh-new-gen', 'two');
  ok('新 generation 的 delta 正常进入', output().textContent.includes('-fresh-new-gen'));

  /* ---------- 异步串线：历史与动作都必须按 captured target 归属 ----------
   *
   * 这一节盯住两个真实缺陷（都曾被上一个版本写出来）：
   *   1) loadHistory() 用模块级的 id 归属结果 —— 请求在飞时切走，A 的历史会画到 B 上；
   *   2) busy/notice 是模块级单值 —— A 的 Stop pending 会让 B 的控件被禁用，
   *      而且 A 的迟到响应会写进 B 的提示条。
   * 用「可控的门」把响应压在手里，精确构造乱序返回。 */
  view.dispose();
  const calls = [];
  const gates = new Map();
  const gate = label => { let g = gates.get(label); if (!g) { g = {}; g.promise = new Promise(r => { g.open = r; }); gates.set(label, g); } return g; };
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    const u = String(url);
    if (!opts.body) {
      const m = /conversationId=([^&]+)/.exec(u);
      if (m) { const key = decodeURIComponent(m[1]); calls.push({ history: key }); return gate('history:' + key).promise; }
      return { ok: true, backendInstance: 'backend', items: [] };
    }
    const body = JSON.parse(opts.body); calls.push({ body });
    if (body.action === 'resume') return gate('resume:' + body.conversationId).promise;
    if (body.command?.type === 'abort') return gate('abort:' + body.owner.conversationId).promise;
    return { ok: true };
  } });

  const view2 = createRuntimeConversation({ host });
  const out2 = () => host.querySelector('.rtc-output');
  const input2 = () => host.querySelector('textarea');
  const btn2 = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  const notice2 = () => host.querySelector('.rtc-notice').textContent;
  const state2 = () => host.querySelector('.rtc-state').textContent;

  /* 1–4：dormant D 的历史延迟返回，中途切到 dormant E */
  view2.show('D'); await tick(); view2.show('D'); await tick();
  ok('dormant D 重复选择复用一个自动历史请求', calls.filter(c => c.history === 'D').length === 1);
  view2.show('E'); await tick();
  const pendingEState = state2();
  gate('history:D').open({ ok: true, locator: locator('D'), messages: [{ role: 'user', text: 'D-历史' }], truncated: false });
  await tick(4);
  ok('D 的历史返回后，当前会话 E 不显示 D 的历史', !out2().textContent.includes('D-历史'));
  ok('D 的历史返回不改 E 自己的读取状态', state2() === pendingEState && state2() === '');
  ok('D 的历史返回不改 E 的 notice', notice2() === '');
  view2.show('D'); await tick();
  ok('切回 D 能看到自己的历史', out2().textContent.includes('D-历史'));

  /* 5：D/E 同时各发一次历史请求，**乱序**返回也不能串 */
  view2.dispose();
  const view3 = createRuntimeConversation({ host });
  const out3 = () => host.querySelector('.rtc-output');
  const btn3 = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  gates.clear();
  view3.show('D'); await tick();
  view3.show('E'); await tick();
  gate('history:E').open({ ok: true, locator: locator('E'), messages: [{ role: 'user', text: 'E-历史' }], truncated: false });
  await tick();
  gate('history:D').open({ ok: true, locator: locator('D'), messages: [{ role: 'user', text: 'D-历史' }], truncated: false });
  await tick(4);
  ok('后回的 D 历史不覆盖当前 E 的历史', out3().textContent.includes('E-历史') && !out3().textContent.includes('D-历史'));
  view3.show('D'); await tick();
  ok('切到 D 看到的是 D 自己的历史', out3().textContent.includes('D-历史'));

  /* 6–7：Stop A pending 时切 B —— B 必须完全可操作，且不受 A 的迟到响应影响 */
  /* 前面那一节把 A 关成 dormant 了；这里把四个会话都重设成已知状态（seed 直接覆盖 item），
   * 让这一节的起点确定，不再受前面用例的副作用影响。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [
    { conversationId: 'A', createdAt: '2026-01-01T00:00:00.000Z', workspace: { branch: 'branch-A', projectId: 'project' }, owner: owner('A'), lifecycle: 'ready', activity: 'running', attention: false, error: null, stop: null },
    { conversationId: 'B', createdAt: '2026-01-02T00:00:00.000Z', workspace: { branch: 'branch-B', projectId: 'project' }, owner: owner('B'), lifecycle: 'ready', activity: 'running', attention: false, error: null, stop: null },
  ] });
  await tick();
  view3.show('A');
  btn3('停止').click(); await tick(2);
  ok('A 的 Stop 已发出且仍未完成', calls.some(c => c.body?.command?.type === 'abort' && c.body.owner.conversationId === 'A'));
  view3.show('B'); await tick();
  ok('A pending 时切到 B，B 的停止与侧栏管理控件不被 A 禁用', !btn3('停止').disabled && !sidebarMenu('B', '重启会话').disabled && !sidebarMenu('B', '关闭会话').disabled);
  input2().value = 'draft-B3'; input2().dispatchEvent(new dom.window.Event('input'));
  const bNotice = notice2();
  const bBefore = { notice: bNotice, draft: 'draft-B3', output: out3().textContent, state: state2() };
  gate('abort:A').open({ ok: false, error: '会话操作未完成', code: 'runtime_not_ready' });
  await tick(4);
  ok('A 的 Stop 失败响应不改 B 的 notice', notice2() === bBefore.notice);
  ok('A 的 Stop 失败响应不改 B 的 state', state2() === bBefore.state);
  ok('A 的 Stop 失败响应不改 B 的 output', out3().textContent === bBefore.output);
  ok('A 的 Stop 失败响应不改 B 的草稿', input2().value === bBefore.draft);
  ok('A 的 Stop 失败响应不禁用 B 的控件', !btn3('停止').disabled);
  view3.show('A'); await tick();
  ok('A 的迟到失败只记在 A 自己身上', notice2().includes('操作未完成') || notice2().includes('运行'));
  view3.show('B'); await tick();
  ok('切回 B 后 B 的 notice 仍为空（A 的错误不跟过来）', notice2() === bNotice && bNotice === '');

  view3.dispose();
  const focusCalls = [];
  global.fetch = async (_url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend', items: [] };
    const body = JSON.parse(opts.body); focusCalls.push(body);
    return body.action === 'resume' ? { ok: true, owner: owner(body.conversationId, 'resumed') } : { ok: true };
  } });
  const view4 = createRuntimeConversation({ host });
  let selectedView = view4, runtimeViewActive = true;
  // Use the same selection/focus owners and workspace-view gate as app.js.
  // Menu resume is not navigation; leaving Runtime does not forget the selected id.
  const syncFocus = createSessionFocus({ focus: owner => runtimeSessionAction({ action: 'focus', owner }), blur: owner => runtimeSessionAction({ action: 'blur', owner }) });
  const syncSelected = () => { const current = runtimeViewActive ? runtimeStore.get(selection.selected)?.owner : null; return syncFocus(current?.sessionId ? current : null); };
  const selection = createSessionSelection({ lookup: id => runtimeStore.get(id), register: async () => { throw Error('unexpected registration'); },
    present: target => { runtimeViewActive = Boolean(target); if (target) selectedView.show(target.id); else selectedView.leave(); syncSelected(); } });
  const pick = target => {
    const row = sidebar.createSidebarPreviewRow({ conversationId: target, title: target }, () => selection.select(target), '/fixture');
    document.body.append(row); row.querySelector('.pj-sess-primary').click(); row.remove();
  };
  const stopFocusSubscription = onRuntimeChange(syncSelected);
  try {
  pick('D'); sidebarMenu('D', '恢复会话').click(); await tick();
  ok('恢复请求接收确认时还不 focus 未就绪的 owner', !focusCalls.some(c => c.action === 'focus'));
  const unboundD = { ...owner('D', 'resumed'), sessionId: null };
  observeRuntimeFrame({ type: 'runtime_state', owner: unboundD, item: { conversationId: 'D', revision: 99, owner: unboundD, lifecycle: 'ready', activity: 'idle' } }); await tick();
  ok('ready 尚未绑定原生 sessionId 时不消耗 focus 意图', !focusCalls.some(c => c.action === 'focus'));
  observeRuntimeFrame({ type: 'runtime_state', owner: owner('D', 'resumed'), item: { conversationId: 'D', revision: 100, owner: owner('D', 'resumed'), lifecycle: 'ready', activity: 'idle' } }); await tick();
  ok('当前历史会话恢复就绪后由统一 selection focus 完整 owner', focusCalls.some(c => c.action === 'focus' && c.owner.conversationId === 'D' && c.owner.runtimeGeneration === 'resumed'));
  pick('E'); sidebarMenu('E', '恢复会话').click(); await tick();
  pick('B');
  observeRuntimeFrame({ type: 'runtime_state', owner: owner('E', 'resumed'), item: { conversationId: 'E', revision: 101, owner: owner('E', 'resumed'), lifecycle: 'ready', activity: 'idle' } }); await tick();
  ok('切走后的恢复就绪不会抢走 B 焦点', !focusCalls.some(c => c.action === 'focus' && c.owner.conversationId === 'E') && selection.selected === 'B');
  view4.dispose();
  for (const [target, leave] of [['F', false], ['G', true]]) {
    runtimeStore.seed({ backendInstance: 'backend', items: [{ conversationId: target, owner: null, lifecycle: 'dormant', revision: 1 }] });
    let finishResume;
    global.fetch = async (_url, opts = {}) => ({ json: async () => {
      if (!opts.body) return { ok: true, backendInstance: 'backend', items: [] };
      const body = JSON.parse(opts.body); focusCalls.push(body);
      if (body.action === 'resume') return new Promise(resolve => { finishResume = resolve; });
      return { ok: true };
    } });
    const returningView = createRuntimeConversation({ host }); selectedView = returningView; pick(target);
    sidebarMenu(target, '恢复会话').click(); await tick();
    if (leave) {
      selection.cancelPending(); runtimeViewActive = false; returningView.leave(); syncSelected();
    } else pick('B');
    finishResume({ ok: true, owner: owner(target, 'resumed') }); await tick();
    observeRuntimeFrame({ type: 'runtime_state', owner: owner(target, 'resumed'), item: { conversationId: target, revision: 100, owner: owner(target, 'resumed'), lifecycle: 'ready', activity: 'idle' } }); await tick();
    ok(leave ? '离开 Runtime 保留选中 id 时迟到恢复仍不重建 focus' : '切走后迟到恢复不重新选择旧目标', !focusCalls.some(c => c.action === 'focus' && c.owner.conversationId === target)
      && selection.selected === (leave ? target : 'B'));
    if (leave) {
      pick(target); await tick();
      ok('用户显式返回 Runtime 后统一 selection 只 focus 当前完整 owner', focusCalls.filter(c => c.action === 'focus' && c.owner.conversationId === target).length === 1
        && focusCalls.find(c => c.action === 'focus' && c.owner.conversationId === target).owner.runtimeGeneration === 'resumed');
    }
    returningView.dispose();
  }
  } finally { stopFocusSubscription(); }

  /* 普通历史的输入没有被禁用，不等于提前发给未就绪 owner。
   * 用生产 recovery 回读原生消息，验证首次显式 Send 的完整冷恢复边界。 */
  const coldId = 'COLD', coldOwner = owner(coldId, 'cold'), reservedColdOwner = { ...coldOwner, sessionId: null };
  const coldLocator = locator(coldId);
  let coldItem = { conversationId: coldId, nativeSessionId: 's-' + coldId, workspace: workspace(coldId), hasHistory: true,
    owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 };
  const coldCalls = [];
  let releaseColdHistory;
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) return String(url).includes('conversationId=') ? new Promise(resolve => { releaseColdHistory = resolve; })
      : { ok: true, backendInstance: 'backend', items: [coldItem] };
    const body = JSON.parse(opts.body); coldCalls.push(body);
    acceptPrompt(body);
    if (body.action === 'resume') {
      coldItem = { ...coldItem, owner: reservedColdOwner, lifecycle: 'starting', revision: 2 };
      return { ok: true, conversationId: coldId, owner: reservedColdOwner };
    }
    if (body.action === 'events') return { ok: true, owner: coldOwner, cursor: 0, approvals: [], events: [], item: coldItem };
    if (body.action === 'read') return { ok: true, data: { messages: [
      { role: 'user', content: [{ type: 'text', text: '冷恢复前的原生问题' }] },
      { role: 'assistant', content: [{ type: 'text', text: '冷恢复前的原生回答' }], stopReason: 'stop' },
    ] } };
    return { ok: true };
  } });
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items: [coldItem] });
  let coldView;
  const coldRecovery = createRuntimeRecovery({ store: runtimeStore, read: runtimeSessionAction,
    readSnapshot: async () => ({ ok: true, backendInstance: 'backend', items: [coldItem] }),
    seed: seedRuntimeSnapshot, observe: observeRuntimeFrame, changed: refreshRuntimeViews });
  coldView = createRuntimeConversation({ host, hydrate: coldRecovery.one });
  coldView.show(coldId);
  await tick();
  coldItem = { ...coldItem, lifecycle: 'ready', revision: 3 };
  observeRuntimeFrame({ type: 'runtime_state', owner: reservedColdOwner, item: coldItem });
  input().value = '显式继续冷会话'; input().dispatchEvent(new dom.window.Event('input'));
  ok('自动恢复已收到桥就绪但 native owner 未绑定时依然接受发送意图', !btn('发送').disabled);
  btn('发送').click(); btn('发送').click(); await tick();
  ok('冷历史读取期间自动后台恢复已去重，且尚未提前提交 prompt（草稿保留）',
    coldCalls.filter(c => c.action === 'resume').length === 1
    && !coldCalls.find(c => c.action === 'resume').args
    && !coldCalls.some(c => c.command?.type === 'prompt') && input().value === '显式继续冷会话');
  releaseColdHistory({ ok: true, locator: coldLocator, messages: [{ role: 'user', text: '冷恢复前的原生问题' }] });
  await tick();
  ok('冷会话双击 Send 与自动恢复去重为一次 resume 且使用原 conversationId', coldCalls.filter(c => c.action === 'resume').length === 1 && coldCalls.find(c => c.action === 'resume').conversationId === coldId);
  ok('启动收据与未绑定的 owner 不能作为 prompt 目标', !coldCalls.some(c => c.command?.type === 'prompt') && input().value === '显式继续冷会话');
  coldItem = { ...coldItem, owner: coldOwner, lifecycle: 'ready', revision: 4 };
  observeRuntimeFrame({ type: 'runtime_state', owner: coldOwner, item: coldItem }); await tick();
  const coldPrompts = coldCalls.filter(c => c.command?.type === 'prompt');
  ok('完整 native owner 就绪后才恰好提交一次原草稿', coldPrompts.length === 1 && JSON.stringify(coldPrompts[0].owner) === JSON.stringify(coldOwner) && coldPrompts[0].command.message === '显式继续冷会话');
  ok('冷恢复复用生产只读回读而不是猜测历史已同步', coldCalls.filter(c => c.action === 'read' && c.command?.type === 'get_messages').length === 1 && !runtimeStore.get(coldId).needsNativeHistory);
  ok('回读后的历史正文不因 dormant 前缀再次拼接而重复', output().textContent.split('冷恢复前的原生问题').length === 2 && output().textContent.includes('冷恢复前的原生回答'));
  ok('冷恢复 prompt ACK 才清除原草稿且不重发 resume', input().value === '' && coldCalls.filter(c => c.action === 'resume').length === 1);
  coldView.dispose();

  // A proven Pi exit keeps a safe dormant failure marker, not a ghost
  // Owner. This differs from normal cold history, which may auto-resume.
  const crashId = 'PI-EXIT', crashOwner = owner(crashId), resumedCrashOwner = owner(crashId, 'recovered');
  let crashItem = { conversationId: crashId, kind:'project', nativeSessionId: crashOwner.sessionId,
    workspace: workspace(crashId), hasHistory: true, owner: crashOwner, lifecycle: 'ready', activity:'running', revision: 1 };
  const crashCalls = [], beforeCrashFetch = global.fetch;
  global.fetch = async (_url, opts = {}) => ({ json: async () => {
    if (!opts.body) return {ok:true, backendInstance:'backend', items:[crashItem]};
    const body = JSON.parse(opts.body); crashCalls.push(body);
    if (body.action === 'resume') return {ok:true, conversationId:body.conversationId, owner:owner(body.conversationId,'recovered')};
    return {ok:true, data:{messages:[]}};
  } });
  seedRuntimeSnapshot({ok:true, backendInstance:'backend', items:[crashItem]});
  const crashedView = createRuntimeConversation({host});
  crashedView.show(crashId);
  input().value = '退出后的新草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  crashItem = { ...crashItem, owner:null, lifecycle:'dormant', activity:'idle', error:'runtime_unavailable', revision:2 };
  const closedCrashFrame = { type:'runtime_closed', backendInstance:'backend', owner:crashOwner, conversationId:crashId, item:crashItem };
  observeRuntimeFrame(closedCrashFrame);
  await tick();
  ok('进程退出静默恢复，保留草稿', !host.querySelector('.rtc-notice').textContent
    && host.querySelector('.rtc-retry-resume').hidden && input().value === '退出后的新草稿');
  ok('自动重新连接只请求恢复自己的会话，不重发输入',
    crashCalls.filter(c=>c.action==='resume' && c.conversationId===crashId && !c.args).length===1 && !crashCalls.some(c=>c.command?.type==='prompt'));
  crashItem = { ...crashItem, owner:resumedCrashOwner, lifecycle:'ready', error:null, revision:3 };
  observeRuntimeFrame({type:'runtime_state', owner:resumedCrashOwner, item:crashItem}); await tick();
  assert.equal(observeRuntimeFrame(closedCrashFrame), false, 'late closure cannot replace the resumed generation');
  ok('新实例就绪清除遗留错误，旧内容和新草稿不重发',
    host.querySelector('.rtc-retry-resume').hidden && !/会话进程已退出/.test(host.querySelector('.rtc-notice').textContent)
    && input().value === '退出后的新草稿' && !crashCalls.some(c=>c.command?.type==='prompt'));
  crashItem = { ...crashItem, owner:null, lifecycle:'dormant', error:'runtime_unavailable', revision:4 };
  observeRuntimeFrame({...closedCrashFrame,owner:resumedCrashOwner,item:crashItem}); await tick();
  ok('恢复后再次空闲退出只提示一次，不循环启动', crashCalls.filter(c=>c.action==='resume').length===1
    && !host.querySelector('.rtc-retry-resume').hidden && host.querySelector('.rtc-notice').textContent==='会话恢复失败');
  input().value='z'.repeat(131073); input().dispatchEvent(new dom.window.Event('input'));
  ok('草稿超限时仅显示持久化风险', !host.querySelector('.rtc-draft-notice').hidden
    && host.querySelector('.rtc-retry-resume').hidden && host.querySelector('.rtc-notice').hidden);
  input().value='退出后的新草稿'; input().dispatchEvent(new dom.window.Event('input'));
  assert.equal(host.querySelector('.rtc-retry-resume').hidden,false);
  crashedView.dispose();
  // An earlier ordinary auto-resume must recheck after a queued sidebar
  // action. The same durable row may have failed in that meantime.
  const { runRuntimeLifecycleAction: queueCrashLifecycle } = await import('../public/runtime-resources.js');
  const queuedCrashId = 'PI-EXIT-DURING-RESUME', queuedCrashOwner = owner(queuedCrashId);
  crashItem = { ...crashItem, conversationId:queuedCrashId, workspace:workspace(queuedCrashId), nativeSessionId:queuedCrashOwner.sessionId,
    owner:null, lifecycle:'dormant', error:null, revision:1 };
  seedRuntimeSnapshot({ok:true, backendInstance:'backend', items:[crashItem]});
  const queuedCrashGate = Promise.withResolvers(), queuedCrashAction = queueCrashLifecycle(queuedCrashId, () => queuedCrashGate.promise);
  const racedView = createRuntimeConversation({host});
  racedView.show(queuedCrashId);
  await tick();
  crashItem = { ...crashItem, owner:queuedCrashOwner, lifecycle:'starting', revision:2 };
  observeRuntimeFrame({type:'runtime_state', owner:queuedCrashOwner, item:crashItem});
  crashItem = { ...crashItem, owner:null, lifecycle:'dormant', error:'runtime_unavailable', revision:3 };
  observeRuntimeFrame({type:'runtime_closed', backendInstance:'backend', owner:queuedCrashOwner, conversationId:queuedCrashId, item:crashItem});
  queuedCrashGate.resolve({ok:true}); await queuedCrashAction; await tick();
  ok('已排队的后台恢复遇到新退出标记，只恢复一次',
    crashCalls.filter(c=>c.action==='resume' && c.conversationId===queuedCrashId).length === 1 && host.querySelector('.rtc-retry-resume').hidden);
  racedView.dispose();
  // A delayed failure from an old window's automatic request cannot make
  // a subsequently recovered and normally closed generation look crashed.
  const delayedExitId='LATE-EXIT-409', otherWindowOwner=owner(delayedExitId,'other-window-ready');
  crashItem={conversationId:delayedExitId, kind:'project', nativeSessionId:otherWindowOwner.sessionId,
    workspace:workspace(delayedExitId), hasHistory:true, owner:null, lifecycle:'dormant', activity:'idle', error:null, revision:1};
  const oldResponse=Promise.withResolvers(), oldDispatch=Promise.withResolvers(), crashFetch=global.fetch;
  global.fetch=async (url,opts={})=>{
    if (opts.body && JSON.parse(opts.body).action==='resume') {
      oldDispatch.resolve();
      return {ok:false,status:409,json:()=>oldResponse.promise};
    }
    return crashFetch(url,opts);
  };
  seedRuntimeSnapshot({ok:true, backendInstance:'backend', items:[crashItem]});
  const delayedView=createRuntimeConversation({host});
  delayedView.show(delayedExitId);
  await oldDispatch.promise;
  crashItem={...crashItem, owner:otherWindowOwner, lifecycle:'ready', revision:2};
  observeRuntimeFrame({type:'runtime_state',owner:otherWindowOwner,item:crashItem});
  oldResponse.resolve({ok:false,code:'workspace_in_use'}); await tick();
  crashItem={...crashItem, owner:null, lifecycle:'dormant', error:null, revision:3};
  observeRuntimeFrame({type:'runtime_closed',backendInstance:'backend',owner:otherWindowOwner,conversationId:delayedExitId,item:crashItem});
  await tick();
  ok('另一窗口恢复后迟到的退出回执，不会让之后正常关闭的新实例继承旧错误',
    host.querySelector('.rtc-retry-resume').hidden && !/会话进程已退出/.test(host.querySelector('.rtc-notice').textContent));
  delayedView.dispose();
  global.fetch=crashFetch;

  // A ready instance may exit before the HTTP receipt for its launch.
  for (const status of [409, 200]) {
    const target = 'EXIT-BEFORE-' + status, bound = owner(target, 'early');
    const receipt = Promise.withResolvers(), dispatched = Promise.withResolvers();
    let launches = 0;
    global.fetch = async (url, opts = {}) => {
      if (opts.body && JSON.parse(opts.body).action === 'resume' && ++launches === 1) {
        dispatched.resolve();
        return { ok: status === 200, status, json: () => receipt.promise };
      }
      return crashFetch(url, opts);
    };
    crashItem = { ...crashItem, conversationId: target, workspace: workspace(target),
      nativeSessionId: bound.sessionId, revision: 1, error: null };
    seedRuntimeSnapshot({ok:true, backendInstance:'backend', items:[crashItem]});
    const early = createRuntimeConversation({host});
    early.show(target);
    await dispatched.promise;
    crashItem = {...crashItem, owner:bound, lifecycle:'ready', revision:2};
    observeRuntimeFrame({type:'runtime_state', owner:bound, item:crashItem});
    crashItem = {...crashItem, owner:null, lifecycle:'dormant', error:'runtime_unavailable', revision:3};
    observeRuntimeFrame({type:'runtime_closed', backendInstance:'backend', owner:bound, conversationId:target, item:crashItem});
    receipt.resolve(status === 200 ? {ok:true, conversationId:target, owner:bound} : {ok:false, code:'workspace_in_use'});
    await tick(); await tick();
    ok('已绑定实例在恢复回执前退出，仅重新拉起一次 ' + status, launches === 2);
    early.dispose();
    global.fetch = crashFetch;
  }

  const crashedDraftId = 'DRAFT-EXIT-BEFORE-BINDING';
  crashItem = { conversationId:crashedDraftId, kind:'project', provisional:true, projectDraft:true, nativeSessionId:null,
    workspace:workspace(crashedDraftId), hasHistory:false, owner:null, lifecycle:'dormant', activity:'idle',
    error:'runtime_unavailable', revision:1 };
  seedRuntimeSnapshot({ok:true, backendInstance:'backend', items:[crashItem]});
  const failedDraftView = createRuntimeConversation({host});
  failedDraftView.show(crashedDraftId);
  input().value = '未绑定的输入';
  input().dispatchEvent(new dom.window.Event('input'));
  await tick();
  await tick();
  ok('原生身份绑定前崩溃的草稿，会话可以显式恢复而不会发送输入',
    crashCalls.filter(c=>c.action==='resume'&&c.conversationId===crashedDraftId&&!c.args).length===1
    && !crashCalls.some(c=>c.command?.type==='prompt') && input().value==='未绑定的输入');
  failedDraftView.dispose();
  // A failed startup of this very attempt can also advance the dormant
  // revision. It never produced a healthy native owner, so show retry.
  const ownFailureId='CURRENT-FACTORY-FAILURE', factoryOwner={...owner(ownFailureId),sessionId:null};
  crashItem={conversationId:ownFailureId,kind:'project',nativeSessionId:'s-'+ownFailureId,
    workspace:workspace(ownFailureId),hasHistory:true,owner:null,lifecycle:'dormant',activity:'idle',error:null,revision:1};
  const factoryReply=Promise.withResolvers(), factoryDispatch=Promise.withResolvers();
  global.fetch=async (url,opts={})=>{
    if (opts.body && JSON.parse(opts.body).action==='resume') {
      factoryDispatch.resolve();
      return {ok:false,status:409,json:()=>factoryReply.promise};
    }
    return crashFetch(url,opts);
  };
  seedRuntimeSnapshot({ok:true,backendInstance:'backend',items:[crashItem]});
  const failedFactoryView=createRuntimeConversation({host});
  failedFactoryView.show(ownFailureId);
  await factoryDispatch.promise;
  crashItem={...crashItem,owner:factoryOwner,lifecycle:'starting',revision:2};
  observeRuntimeFrame({type:'runtime_state',owner:factoryOwner,item:crashItem});
  crashItem={...crashItem,owner:null,lifecycle:'dormant',error:null,revision:3};
  observeRuntimeFrame({type:'runtime_closed',backendInstance:'backend',owner:factoryOwner,conversationId:ownFailureId,item:crashItem});
  factoryReply.resolve({ok:false,code:'tool_guard_unavailable'}); await tick();
  ok('本次启动未曾就绪就失败，即使修订号变化也保留真实失败及重试按钮',
    !host.querySelector('.rtc-retry-resume').hidden && /^会话恢复失败$/.test(host.querySelector('.rtc-notice').textContent));
  failedFactoryView.dispose();
  const loopId = 'START-FAIL-EXIT', startOwner = {...owner(loopId),sessionId:null};
  let launches = 0;
  crashItem={...crashItem,conversationId:loopId,nativeSessionId:'s-'+loopId,workspace:workspace(loopId),revision:1};
  global.fetch=async (url,opts={})=>{
    if (opts.body && JSON.parse(opts.body).action==='resume') {
      launches++;
      crashItem={...crashItem,owner:startOwner,lifecycle:'starting',revision:2};
      return {ok:true,json:async()=>({ok:true,owner:startOwner})};
    }
    return crashFetch(url,opts);
  };
  seedRuntimeSnapshot({ok:true,backendInstance:'backend',items:[crashItem]});
  const loopView=createRuntimeConversation({host});loopView.show(loopId);await tick();
  crashItem={...crashItem,lifecycle:'error',error:'runtime_unavailable',revision:3};
  observeRuntimeFrame({type:'runtime_state',owner:startOwner,item:crashItem});await tick();
  crashItem={...crashItem,lifecycle:'dormant',owner:null,revision:4};
  observeRuntimeFrame({type:'runtime_closed',backendInstance:'backend',owner:startOwner,conversationId:loopId,item:crashItem});
  await tick();
  ok('未绑定就退出，延迟清理后不再自启动',launches===1 && !host.querySelector('.rtc-retry-resume').hidden);
  loopView.dispose();
  global.fetch = beforeCrashFetch;

  // Pi can report its bridge ready before the registry binds the native session.
  const freshId = 'FRESH-BIND', freshOwner = owner(freshId);
  const unboundOwner = { ...freshOwner, sessionId: null };
  const freshItem = { conversationId: freshId, workspace: workspace(freshId),
    owner: unboundOwner, lifecycle: 'ready', activity: 'idle', revision: 1 };
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items: [freshItem] });
  const freshView = createRuntimeConversation({ host });
  freshView.show(freshId);
  input().value = '新会话正在绑定时输入的草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  const firstSend = btn('发送');
  const freshCallStart = coldCalls.length;
  firstSend.click();
  await tick();
  ok('桥已就绪但原生身份未绑定时保留草稿并禁用发送', firstSend.disabled
    && coldCalls.length === freshCallStart && input().value === '新会话正在绑定时输入的草稿');
  observeRuntimeFrame({ type: 'runtime_state', owner: freshOwner,
    item: { ...freshItem, owner: freshOwner, nativeSessionId: freshOwner.sessionId, revision: 2 } });
  ok('原生身份绑定后保留草稿并启用显式发送', !firstSend.disabled && input().value === '新会话正在绑定时输入的草稿');
  firstSend.click();
  await tick();
  const freshCalls = coldCalls.slice(freshCallStart);
  ok('绑定后只向完整 owner 发送一次并在 ACK 后清理草稿', freshCalls.length === 1
    && freshCalls[0].action === 'command' && freshCalls[0].command.type === 'prompt'
    && JSON.stringify(freshCalls[0].owner) === JSON.stringify(freshOwner) && input().value === '');
  freshView.dispose();

  /* ---- R1: 输入法及 Enter 发送保护 ---- */
  const imeView = createRuntimeConversation({ host });
  const imeOwner = owner('IME-1');
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend', items: [] };
    const body = JSON.parse(opts.body); requests.push(body);
    acceptPrompt(body);
    return { ok: true };
  } });
  runtimeStore.seed({ backendInstance: 'backend', items: [
    { conversationId: 'IME-1', createdAt: '2026-01-01T00:00:00.000Z', workspace: { branch: 'branch-ime', projectId: 'project' }, owner: imeOwner, lifecycle: 'ready', activity: 'idle', attention: false, error: null, stop: null },
    { conversationId: 'IME-2', createdAt: '2026-01-01T00:00:00.000Z', workspace: { branch: 'branch-ime-2', projectId: 'project' }, owner: owner('IME-2'), lifecycle: 'ready', activity: 'idle', attention: false, error: null, stop: null },
  ] });
  imeView.show('IME-1');
  const imeInput = input();
  const imeSend = btn('发送');
  ok('初始状态发送按钮启用', !imeSend.disabled);

  requests.length = 0;
  // 1. keyCode=229 (即使 key 是 Enter, isComposing 是 false) 不发送
  imeInput.value = '测试输入法';
  imeInput.dispatchEvent(new dom.window.Event('input'));
  const ev229 = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true, cancelable: true });
  imeInput.dispatchEvent(ev229);
  await tick();
  ok('keyCode=229 不发送', requests.length === 0);

  // 2. isComposing=true 不发送
  const evComposing = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: true, bubbles: true, cancelable: true });
  imeInput.dispatchEvent(evComposing);
  await tick();
  ok('isComposing=true 不发送', requests.length === 0);

  // 3. compositionstart 后的兼容 Enter 不发送
  imeInput.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  const evCompEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true });
  imeInput.dispatchEvent(evCompEnter);
  await tick();
  ok('compositionstart 后的兼容 Enter 不发送', requests.length === 0);

  // 4. compositionend 后下一次正常 Enter 可以发送
  imeInput.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true }));
  const evNormalEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true });
  imeInput.dispatchEvent(evNormalEnter);
  await tick();
  ok('compositionend 后下一次正常 Enter 发送恰好一次', requests.length === 1 && requests[0].command?.message === '测试输入法');

  // 5. Shift+Enter 只换行不发送
  requests.length = 0;
  imeInput.value = '第二行前缀';
  imeInput.dispatchEvent(new dom.window.Event('input'));
  let shiftPrevented = false;
  const evShiftEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, shiftKey: true, isComposing: false, bubbles: true, cancelable: true });
  imeInput.dispatchEvent(evShiftEnter);
  await tick();
  ok('Shift+Enter 不发送且不 preventDefault', requests.length === 0 && !evShiftEnter.defaultPrevented);

  // 6. 切换 A/B 会话不继承错误 composition 状态
  imeInput.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  imeView.show('IME-2');
  input().value = 'B 正常输入';
  input().dispatchEvent(new dom.window.Event('input'));
  const evBEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true });
  input().dispatchEvent(evBEnter);
  await tick();
  ok('切换 A/B 会话不继承错误 composition 状态且能正常发送', requests.length === 1 && requests[0].command?.message === 'B 正常输入');

  // 7. busy / history / disabled 状态不产生误发送
  requests.length = 0;
  imeView.show('IME-1');
  const rIme1 = runtimeStore.get('IME-1');
  rIme1.item.activity = 'running'; // busy
  imeView.draw();
  imeInput.value = 'busy 时不发';
  imeInput.dispatchEvent(new dom.window.Event('input'));
  imeInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true }));
  await tick();
  ok('busy 状态按 Enter 不产生误发送', requests.length === 0);

  imeView.dispose();

  // D4-1: a transport receipt does not certify a native flush. Losing the
  // backend must preserve plain input for review, never a live approval.
  {
    const target = 'D4restart', old = owner(target);
    const row = { conversationId: target, kind: 'project', workspace: workspace(target),
      owner: old, nativeSessionId: old.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: false, revision: 1 };
    runtimeStore.seed({ backendInstance: old.backendInstance, items: [row] });
    const currentView = createRuntimeConversation({ host });
    currentView.show(target);
    requests.length = 0;
    input().value = 'first input';
    input().dispatchEvent(new dom.window.Event('input'));
    btn('发送').click(); await tick();
    const emit = (eventSequence, event) => observeRuntimeFrame({ type: 'runtime_event', owner: old, eventSequence, event });
    emit(1, { type: 'agent_start' });
    emit(2, { type: 'extension_ui_request', method: 'confirm', id: 'expired-secret', title: 'private confirmation' });
    ok('D4-1 真实输入框发送，仅保留已提交的原文、不保存审批内容',
      requests.filter(r => r.command?.type === 'prompt').length === 1
      && !JSON.stringify(localStorage).includes('expired-secret') && !JSON.stringify(localStorage).includes('private confirmation'));
    currentView.dispose();
    const fresh = { ...old, backendInstance: 'new-backend', runtimeId: 'new-writer' };
    runtimeStore.seed({ backendInstance: fresh.backendInstance, items: [{ ...row, owner: fresh }] });
    requests.length = 0;
    const restarted = createRuntimeConversation({ host });
    restarted.show(target);
    await tick();
    ok('重启无核对或旧审批，不自动填回或重发', !host.querySelector('.rtc-run-review,.rtc-approval')
      && !input().value && !requests.some(r => r.command?.type === 'extension_ui_response' || r.command?.type === 'prompt'));
    sidebar.setSelectedSession(target);
    const discard = sidebarMenu(target, '丢弃暂存输入');
    assert.ok(discard, 'a genuinely submitted prompt remains explicitly discardable after restart');
    input().value = 'new draft after restart'; input().dispatchEvent(new dom.window.Event('input'));
    discard.click(); await tick();
    document.querySelector('#confirmCard button.danger').click(); await tick();
    ok('真实发送→后端重启→确认丢弃只清除暂存副本', !host.querySelector('.rtc-recovery-record') && input().value === 'new draft after restart'
      && !requests.some(r => r.command?.type === 'prompt' || r.command?.type === 'extension_ui_response'));
    restarted.dispose();
    const reopened = createRuntimeConversation({ host });
    reopened.show(target); await tick();
    ok('丢弃后重建会话视图不再恢复旧输入，独立草稿仍在', !host.querySelector('.rtc-recovery-record') && input().value === 'new draft after restart');
    reopened.dispose(); sidebar.setSelectedSession(null);
  }

  {
    const { markPendingRun, settlePendingRun, syncApprovalNotice } = await import('../public/runtime-draft.js');
    const { setRuntimeApprovalObserver } = await import('../public/runtime-state.js');
    setRuntimeApprovalObserver(syncApprovalNotice); // Same wiring as app.js.
    const id = 'warm-restart', prior = owner(id);
    const item = { conversationId: id, kind: 'project', workspace: workspace(id), owner: prior,
      nativeSessionId: prior.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: true, revision: 1 };
    seedRuntimeSnapshot({ backendInstance: prior.backendInstance, items: [item] });
    const view = createRuntimeConversation({ host });
    view.show(id);
    const origin = { item, owner: prior };
    assert.ok(markPendingRun(origin, 'private follow-up', 'queued'));
    document.querySelector('#toasts').replaceChildren();
    seedRuntimeSnapshot({ backendInstance: 'warm-new', items: [{ ...item, owner: null, lifecycle: 'dormant', focused: false }] });
    await tick();
    assert.match(document.querySelector('#toasts').textContent, /复制暂存输入/);
    assert.doesNotMatch(document.querySelector('#toasts').textContent, /private follow-up|未自动重发/);
    const saved = host.querySelector('.rtc-output .rtc-recovery-record');
    assert.ok(saved && !saved.hidden, 'after a backend restart original input is accessible in this session');
    assert.equal(host.querySelector('.rtc-recovered-inputs'), null, 'composer must not duplicate the recovery card');
    assert.match(saved.textContent, /private follow-up/);
    assert.equal(host.querySelectorAll('.rtc-recovery-record').length, 1);
    assert.equal(host.textContent.split('未自动重发').length, 2, 'delivery warning appears once');
    assert.equal(input().value, '');
    const beforeHistory = global.fetch;
    try {
      global.fetch = async () => ({ json: async () => ({ ok:true, locator:locator(id), sessionId:prior.sessionId,
        messages:[{role:'user',text:'search target',messageId:'search-id'}] }) });
      assert.equal(await view.openHistory(locator(id), {messageId:'search-id', userIndex:0}), true);
      assert.equal(host.querySelector('.rtc-output').dataset.historyMatchState, 'found');
      assert.match(host.querySelector('.rtc-recovery-record')?.textContent || '', /private follow-up/,
        'locating a match in this session must not hide the only recovered copy');
      view.leave();
      view.show(id, {autoResume:false});
      assert.equal(host.querySelectorAll('.rtc-recovery-record').length, 1);
    } finally { global.fetch = beforeHistory; }
    settlePendingRun(origin, 'queued');
    view.draw();
    assert.equal(host.querySelector('.rtc-recovery-record'), null, 'settling a copy refreshes the open view');
    view.dispose();
  }

  {
    const { markPendingRun, recoveredInputTexts, interruptPendingRun } = await import('../public/runtime-draft.js');
    const { dismissConfirm } = await import('../public/ui/modal.js');
    const { closeActionMenu } = await import('../public/ui/action-menu.js');
    for (const mode of ['cancel', 'confirm', 'append', 'same-text-writer', 'switch-back', 'restart', 'storage-failure', 'storage-read-failure', 'marker-read-failure', 'storage-event', 'marker-event']) {
      const target = 'discard-saved-' + mode, peer = target + '-peer', prior = owner(target);
      const row = { conversationId: target, kind: 'project', workspace: workspace(target), owner: prior,
        nativeSessionId: prior.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: true, revision: 1 };
      const origin = { item: row, owner: prior };
      assert.ok(markPendingRun(origin, '<private saved input>', 'old'));
      const fresh = { ...prior, backendInstance: 'discard-backend' };
      seedRuntimeSnapshot({ backendInstance: fresh.backendInstance, items: [{ ...row, owner: fresh },
        { ...row, conversationId: peer, workspace: workspace(peer), nativeSessionId: 's-' + peer, owner: owner(peer) }] });
      let current = createRuntimeConversation({ host });
      current.show(target); sidebar.setSelectedSession(target);
      await tick();
      input().value = 'keep composer'; input().dispatchEvent(new dom.window.Event('input'));
      const record = runtimeStore.get(target);
      assert.ok(markPendingRun(record, 'keep live pending', 'live'));
      current.draw();
      const before = requests.length;
      const discard = sidebarMenu(target, '丢弃暂存输入');
      ok('恢复暂存输入可从侧栏明确丢弃: ' + mode, Boolean(discard));
      discard.click(); await tick();
      assert.equal(document.querySelector('#confirmLayer').hidden, false);
      assert.match(document.querySelector('#confirmCard').textContent, /<private saved input>/);
      assert.match(document.querySelector('#confirmCard').textContent, /原始本地记录可能继续保留/);
      assert.equal(document.querySelector('#confirmCard private'), null, 'saved input is text, never markup');
      assert.ok(host.querySelector('.rtc-recovery-record'));
      if (mode === 'append') assert.ok(markPendingRun(origin, 'later saved input', 'later'));
      if (mode === 'same-text-writer') {
        const { settlePendingRun } = await import('../public/runtime-draft.js');
        assert.ok(settlePendingRun(origin, 'old'));
        assert.ok(markPendingRun(origin, '<private saved input>', 'replacement'));
      }
      if (mode === 'switch-back') {
        current.show(peer); sidebar.setSelectedSession(peer);
        current.show(target); sidebar.setSelectedSession(target);
      }
      if (mode === 'restart') seedRuntimeSnapshot({ backendInstance: 'discard-newer', items: [{ ...row, owner: null }] });
      if (mode === 'storage-event' || mode === 'marker-event') {
        const { settlePendingRun, captureRecoveredInputs, discardRecoveredInputs } = await import('../public/runtime-draft.js');
        const scope = (await import('../public/runtime-draft.js')).textDraftKey(record) + ':unsettled';
        const slot = Object.keys(localStorage).find(name => name.startsWith(scope + ':input:'));
        assert.ok(slot);
        let key = slot;
        if (mode === 'storage-event') assert.ok(settlePendingRun(origin, 'old'));
        else {
          assert.equal(discardRecoveredInputs(record, fresh.backendInstance, captureRecoveredInputs(record, fresh.backendInstance)), 'discarded');
          key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).find(key => key.startsWith(scope + ':discarded:'));
          assert.ok(key);
          assert.ok(JSON.parse(localStorage.getItem(slot)).some(row => row.texts.includes('<private saved input>')), 'marker event must refresh without changing the journal');
        }
        window.dispatchEvent(new dom.window.StorageEvent('storage', { key, storageArea: localStorage }));
        await tick();
        assert.equal(host.querySelector('.rtc-recovery-record'), null, 'other-window cleanup refreshes the open card');
        dismissConfirm();
      } else if (mode === 'cancel') {
        document.querySelector('#confirmCard .modal-actions .btn:not(.danger)').click();
      } else {
        const proto = dom.window.Storage.prototype, get = proto.getItem, set = proto.setItem, remove = proto.removeItem;
        try {
          if (mode === 'storage-read-failure') proto.getItem = function(key) {
            if (key.endsWith(':unsettled')) throw new Error('unreadable');
            return get.call(this, key);
          };
          if (mode === 'marker-read-failure') {
            const marker = (await import('../public/runtime-draft.js')).textDraftKey(record) + ':unsettled:discarded:unreadable-marker';
            localStorage.setItem(marker, '{}');
            proto.getItem = function(key) {
              if (key === marker) throw new Error('marker unreadable');
              return get.call(this, key);
            };
          }
          if (mode === 'storage-failure') {
            proto.setItem = function(key, value) { if (key.endsWith(':unsettled') || key.includes(':unsettled:discarded:')) throw new Error('quota'); return set.call(this, key, value); };
            proto.removeItem = function(key) { if (key.endsWith(':unsettled') || key.includes(':unsettled:discarded:')) throw new Error('denied'); return remove.call(this, key); };
          }
          document.querySelector('#confirmCard button.danger').click(); await tick();
          if (mode.startsWith('storage-') || mode === 'marker-read-failure') {
            assert.equal(document.querySelector('#confirmLayer').hidden, false);
            assert.ok(host.querySelector('.rtc-recovery-record'), 'an unreadable store cannot erase the displayed copy');
            assert.match(document.querySelector('#confirmCard').textContent, /未能丢弃/);
          }
          if (mode === 'marker-read-failure') {
            current.dispose();
            current = createRuntimeConversation({ host });
            current.show(peer);
            assert.equal(host.querySelector('.rtc-recovery-record'), null, 'a peer never inherits the unreadable scope');
            current.show(target); await tick();
            assert.match(host.querySelector('.rtc-recovery-record')?.textContent || '', /<private saved input>/,
              'a fresh view still displays the readable journal when discard markers cannot be read');
            ok('标记不可读时重新打开会话仍展示原始暂存输入且不串会话', true);
          }
        } finally { proto.getItem = get; proto.setItem = set; proto.removeItem = remove; }
      }
      await tick();
      if (mode === 'confirm' || mode === 'storage-event' || mode === 'marker-event') {
        assert.deepEqual(recoveredInputTexts(record, fresh.backendInstance), []);
        assert.equal(host.querySelector('.rtc-recovery-record'), null);
        assert.equal(sidebarMenu(target, '丢弃暂存输入'), undefined);
      } else {
        assert.ok(recoveredInputTexts(record, fresh.backendInstance).includes('<private saved input>'));
        assert.ok(host.querySelector('.rtc-recovery-record'));
      }
      assert.equal(input().value, 'keep composer');
      assert.equal(record.draft, 'keep composer');
      assert.equal(requests.length, before, 'discarding never sends or resumes a prompt');
      interruptPendingRun({ item: row, owner: fresh }, 'live');
      assert.ok(recoveredInputTexts(record, fresh.backendInstance).includes('keep live pending'));
      dismissConfirm(); closeActionMenu({ immediate: true }); current.dispose();
    }
    sidebar.setSelectedSession(null);
  }

  // An active turn can start before this renderer subscribes. Its first visible
  // frame may be an approval; use the server's exact turn ID, never mere idle.
  {
    const { interruptedRuns } = await import('../public/runtime-draft.js');
    for (const [phase, receipt, terminal, outcome, remains] of [
      ['settled', 'approval-turn', 'approval-turn', 'success', false],
      ['unrelated', 'approval-turn', 'another-turn', 'success', true],
      ['anonymous', undefined, 'another-turn', 'success', true],
      ['unknown', 'approval-turn', 'approval-turn', 'unknown', true],
      ['aborted', 'approval-turn', 'approval-turn', 'success', true],
      ['interrupted', 'approval-turn', undefined, undefined, true],
      ['notification', undefined, undefined, undefined, false],
    ]) {
      const id = 'restored-approval-' + phase, prior = owner(id);
      const row = { conversationId: id, kind: 'project', workspace: workspace(id),
        owner: prior, nativeSessionId: prior.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: true, revision: 1 };
      runtimeStore.seed({ backendInstance: prior.backendInstance, items: [row] });
      const current = createRuntimeConversation({ host });
      current.show(id);
      const emit = (eventSequence, event) => assert.equal(observeRuntimeFrame({
        type: 'runtime_event', owner: prior, eventSequence, event,
      }), true);
      if (phase === 'notification') {
        // Unsupported extension UI requests project to a bare frame; these are
        // not approvals and must never create a recovery record.
        emit(1, { type: 'extension_ui_request' });
        assert.equal(interruptedRuns(runtimeStore.get(id), 'fresh-backend'), null);
      } else {
        emit(1, { type: 'extension_ui_request', method: 'confirm', id: 'approval-id',
          title: 'Fixture approval', ...(receipt ? { generationRequestId: receipt } : {}) });
        assert.equal(interruptedRuns(runtimeStore.get(id), 'fresh-backend'), null, 'approval is live only');
      }
      if (terminal) emit(2, { type: 'agent_settled', generationRequestId: terminal, aborted: phase === 'aborted',
        generationResult: { requestId: terminal, outcome, hasVisibleOutput: true } });
      current.dispose();
      const fresh = { ...prior, backendInstance: 'fresh-backend', runtimeId: 'fresh-writer' };
      runtimeStore.seed({ backendInstance: fresh.backendInstance, items: [{ ...row, owner: fresh }] });
      const reopened = createRuntimeConversation({ host });
      reopened.show(id);
      ok('restored approval after missed start respects exact terminal: ' + phase,
        !host.querySelector('.rtc-run-review,.rtc-approval'));
      if (phase === 'interrupted') {
        assert.match(host.querySelector('.rtc-state').textContent, /待审批请求已失效/);
        seedRuntimeSnapshot({ backendInstance: fresh.backendInstance, items: [{ ...row, owner: fresh, revision: 2,
          lifecycle: 'error', error: 'cleanup_pending' }] });
        assert.match(host.querySelector('.rtc-state').textContent, /清理未完成/);
        assert.equal(host.querySelector('.rtc-state').hidden, false);
      }
      reopened.dispose();
    }
  }

  // Two local gates make the three stale-settlement windows deterministic.
  // The transport may acknowledge before native persistence or after settlement.
  {
    const { interruptedRuns } = await import('../public/runtime-draft.js');
    const previous = global.fetch;
    const outcomes = {};
    try {
      for (const phase of ['prepare', 'dispatch', 'stored', 'early-done', 'done', 'failed']) {
        const target = 'D4lease-' + phase, old = owner(target), text = 'next-' + phase;
        const row = { conversationId: target, kind: 'project', workspace: workspace(target),
          owner: old, nativeSessionId: old.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: false, revision: 1 };
        runtimeStore.seed({ backendInstance: old.backendInstance, items: [row] });
        const commands = [];
        let releaseModel, releaseHttp, seq = 0;
        global.fetch = async (url, options = {}) => {
          const command = options.body && JSON.parse(options.body).command;
          if (!['prompt', 'steer'].includes(command?.type)) return previous(url, options);
          commands.push(command);
          return new Promise(resolve => { releaseHttp = () => resolve({ json: async () => ({ ok: true,
            ...(command.type === 'steer' ? { disposition: 'queued' } : {}) }) }); });
        };
        const models = { get: () => null, refresh: async () => true,
          captureSendIntent: () => ({ current: () => true, confirm: () => new Promise(resolve => { releaseModel = resolve; }) }) };
        const armed = phase === 'stored' ? { snapshot: () => null,
          arm: async (_id, command) => ({ ...command, id: 'armed-prompt' }) } : null;
        const current = createRuntimeConversation({ host, models, fallback: armed });
        current.show(target);
        const emit = event => assert.equal(observeRuntimeFrame({
          type: 'runtime_event', owner: old, eventSequence: ++seq, event,
        }), true);
        const stale = () => emit({ type: 'agent_settled', generationRequestId: 'older', aborted: true });
        input().value = text; input().dispatchEvent(new dom.window.Event('input')); btn('发送').click();
        assert.equal(typeof releaseModel, 'function');
        assert.equal(commands.length, 0);
        if (phase === 'prepare') {
          emit({ type: 'execution_submission', command: 'prompt', id: 'older' });
          emit({ type: 'agent_start', generationRequestId: 'older' }); stale();
        }
        releaseModel(true); await tick();
        assert.equal(commands.length, 1);
        const id = commands[0].id;
        if (phase === 'dispatch') {
          stale();
          emit({ type: 'execution_submission', command: 'prompt', id });
          emit({ type: 'extension_ui_request', method: 'confirm', id: 'old-approval', title: 'other-window' });
          assert.equal(interruptedRuns(runtimeStore.get(target), 'restarted'), null,
            'an anonymous approval cannot activate a newer admitted prompt');
          emit({ type: 'agent_settled' });
        }
        emit({ type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
        if (phase === 'early-done') emit({ type: 'agent_settled', generationRequestId: id });
        releaseHttp(); await tick();
        assert.equal(input().value, '');
        if (phase !== 'early-done') {
          if (phase !== 'dispatch') emit({ type: 'execution_submission', command: 'prompt', id });
          emit({ type: 'agent_start', generationRequestId: id });
          if (phase === 'failed') {
            assert.equal(host.querySelector('.rtc-recovery-record'), null);
            emit({ type: 'agent_settled', generationRequestId: id, generationResult: { requestId: id, outcome: 'error', hasVisibleOutput: true } });
            assert.ok(host.querySelector('.rtc-recovery-record-text'), 'failed input available without reopening');
          }
          if (phase === 'stored') {
            stale();
            emit({ type: 'agent_settled' });
            assert.deepEqual(interruptedRuns(runtimeStore.get(target), 'restarted')?.texts, [text],
              'even an observed B start cannot identify a late anonymous A terminal');
          }
          if (phase === 'done') {
            observeRuntimeFrame({ type: 'runtime_state', owner: old,
              item: { ...row, revision: 2, eventSequence: seq, activity: 'running' } });
            emit({ type: 'message_start', message: { role: 'user', content: text }, generationRequestId: id });
            input().value = 'follow-up'; input().dispatchEvent(new dom.window.Event('input'));
            host.querySelector('.rtc-send').click(); releaseModel(true); await tick();
            assert.equal(commands[1]?.type, 'steer');
            emit({ type: 'execution_submission', command: 'steer', id: 'native-steer' });
            emit({ type: 'queue_update', count: 2 });
            releaseHttp(); await tick();
            assert.match(host.querySelector('.rtc-queue')?.textContent || '', /2 条.*Esc/);
            assert.match(host.querySelector('.rtc-queue-items').textContent, /follow-up/);
            assert.equal(host.querySelector('.rtc-sent')?.textContent, '已发送');
            assert.match(host.querySelector('.rtc-state').textContent, /^追加指令已排队$/);
            assert.doesNotMatch(document.querySelector('#toasts').textContent, /追加指令已排队/);
            assert.ok(!host.querySelector('.rtc-notice').textContent.includes('追加指令已排队'),
              'queued follow-up feedback is transient instead of occupying the persistent status line');
            assert.match(host.querySelector('.rtc-stop').title, /清空全部排队消息/);
            assert.deepEqual(interruptedRuns(runtimeStore.get(target), 'restarted')?.texts, [text, 'follow-up']);
            emit({ type: 'stop_state', state: 'stopping', pending: true, stopOrigin: 'user' });
            emit({ type: 'queue_update', count: 0 });
            emit({ type: 'stop_state', state: 'stopped', pending: false, stopOrigin: 'user', queue: 'cleared', clearedCount: 1 });
            assert.match(host.querySelector('.rtc-queue').textContent, /已清空/);
            assert.doesNotMatch(host.querySelector('.rtc-queue-items').textContent, /follow-up/);
            emit({ type: 'agent_settled' });
            assert.doesNotMatch(host.querySelector('.rtc-state').textContent, /追加指令已排队/);
            assert.equal(interruptedRuns(runtimeStore.get(target), 'restarted'), null,
              'paired stop and queue clearance retire this run even when steering revokes terminal attribution');
            emit({ type: 'agent_settled', generationRequestId: id }); // No UI failure detail required.
          }
        }
        current.dispose();
        const fresh = { ...old, backendInstance: 'restarted', runtimeId: 'fresh' };
        runtimeStore.seed({ backendInstance: fresh.backendInstance, items: [{ ...row, owner: fresh }] });
        const reopened = createRuntimeConversation({ host });
        reopened.show(target); await tick();
        const review = interruptedRuns(runtimeStore.get(target), fresh.backendInstance);
        outcomes[phase] = review?.texts ?? null;
        assert.equal(host.querySelector('.rtc-run-review'), null);
        assert.equal(input().value, '');
        assert.equal(commands.length, phase === 'done' ? 2 : 1, 'the new backend must not replay the accepted draft');
        if (phase === 'stored') assert.equal(id, 'armed-prompt');
        reopened.dispose();
      }
      assert.deepEqual(outcomes, { prepare: ['next-prepare'], dispatch: ['next-dispatch'], stored: ['next-stored'],
        'early-done': null, done: null, failed: ['next-failed'] });
      ok('D4-1 同 owner 旧终态不消费新提交或核对副本，只有本轮终态清理，换代不自动重发',
        Object.values(outcomes).filter(Boolean).length === 4);
    } finally { global.fetch = previous; }
  }

  {
    const { markPendingRun, recoveredInputTexts, interruptPendingRun } = await import('../public/runtime-draft.js');
    const previous = global.fetch;
    try {
      for (const mode of ['button', 'escape', 'queued', 'reset', 'gap', 'other', 'unknown-queue', 'in-flight', 'worktree',
        'direct-cleared', 'direct-unknown', 'steer-only', 'late-start', 'other-start', 'worktree-unknown',
        'worktree-anonymous-unknown', 'worktree-anonymous-cleared']) {
        const target = 'stop-recovery-' + mode, who = owner(target);
        const item = { owner: who, kind: mode.startsWith('worktree') ? 'worktree' : 'project', conversationId: target, workspace: workspace(target),
          nativeSessionId: who.sessionId, lifecycle: 'ready', activity: 'running', revision: 1 };
        runtimeStore.seed({ backendInstance: who.backendInstance, items: [item] });
        const record = runtimeStore.get(target), commands = [];
        const steer = Promise.withResolvers();
        global.fetch = async (_, options) => {
          const command = options?.body && JSON.parse(options.body).command;
          if (command) commands.push(command);
          if ((mode === 'in-flight' || mode.startsWith('direct-')) && command?.type === 'steer') await steer.promise;
          return { json: async () => ({ ok: true, ...(command?.type === 'steer' ? { disposition: 'queued' } : {}) }) };
        };
        const current = createRuntimeConversation({ host });
        current.show(target);
        let seq = 0;
        const emit = event => assert.ok(observeRuntimeFrame({
          type: 'runtime_event', owner: who, eventSequence: ++seq, event,
        }));
        emit({ type: 'agent_start', generationRequestId: 'run' });
        emit({ type: 'message_start', message: { role: 'user', content: 'original' }, generationRequestId: 'run' });
        assert.ok(markPendingRun(record, 'earlier failure', 'old'));
        interruptPendingRun(record, 'old');
        if (mode !== 'steer-only') assert.ok(markPendingRun(record, 'original', 'run'));
        const press = key => input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        const adding = mode === 'in-flight' || mode.startsWith('worktree');
        const direct = mode.startsWith('direct-') || mode === 'steer-only';
        if (direct) {
          input().value = 'direct'; input().dispatchEvent(new dom.window.Event('input'));
          btn('发送').click(); await tick();
        }
        if (mode === 'queued' || adding) {
          input().value = 'locally queued'; input().dispatchEvent(new dom.window.Event('input')); press('Enter');
          assert.ok(host.querySelector('.rtc-queue-cancel'));
          if (adding) { host.querySelector('.rtc-queue-now').click(); await tick(); }
        }
        if (mode === 'unknown-queue') assert.ok(markPendingRun(record, 'steered', 'run'));
        if (mode === 'button') host.querySelector('.rtc-stop').click();
        else { input().focus(); press('Escape'); }
        assert.deepEqual(commands.map(c => c.type), adding || direct ? ['steer', 'abort'] : ['abort']);
        emit({ type: 'stop_state', state: 'stopping', pending: true, stopOrigin: 'user' });
        if (mode === 'gap') seq++;
        if (mode === 'other') emit({ type: 'execution_submission', command: 'prompt', id: 'newer' });
        if (mode.endsWith('-start')) emit({ type: 'agent_start', generationRequestId: mode === 'late-start' ? 'run' : 'different' });
        if (mode.startsWith('worktree-anonymous')) emit({ type: 'agent_start' });
        const aborted = { type: 'agent_settled', aborted: true,
          ...(['worktree-unknown', 'worktree-anonymous-unknown'].includes(mode) ? {} : { generationRequestId: 'run' }) };
        const lateAbort = mode === 'escape' || mode === 'direct-cleared';
        if (!lateAbort) emit(aborted);
        emit({ type: 'stop_state', state: mode === 'reset' ? 'reset' : 'stopped', pending: false, stopOrigin: 'user',
          queue: ['unknown-queue', 'in-flight', 'direct-unknown', 'steer-only', 'worktree-unknown', 'worktree-anonymous-unknown'].includes(mode) ? 'unknown' : 'cleared' });
        steer.resolve();
        if (lateAbort) emit(aborted);
        await tick();
        const expected = ['button', 'escape', 'queued', 'worktree', 'direct-cleared', 'late-start', 'worktree-anonymous-cleared'].includes(mode) ? ['earlier failure']
          : ['worktree-unknown', 'worktree-anonymous-unknown'].includes(mode) ? ['earlier failure', 'original', 'locally queued']
          : direct ? ['earlier failure', 'direct']
          : mode === 'in-flight' ? ['earlier failure', 'locally queued']
          : mode === 'unknown-queue' ? ['earlier failure', 'original', 'steered'] : ['earlier failure', 'original'];
        assert.deepEqual(recoveredInputTexts(record, 'after-restart'), expected, mode);
        assert.deepEqual([...host.querySelectorAll('.rtc-recovery-record-text')].map(n => n.textContent), expected);
        current.dispose();
        ok('停止仅清理已确认的当前请求及排队副本 ' + mode, true);
      }
    } finally { global.fetch = previous; }
  }

  {
    const targetA = 'steer-switch-A', targetB = 'steer-switch-B';
    const ownerA = owner(targetA), ownerB = owner(targetB);
    const rows = [[targetA, ownerA], [targetB, ownerB]].map(([target, targetOwner]) => ({
      conversationId: target, kind: 'project', workspace: workspace(target),
      owner: targetOwner, nativeSessionId: targetOwner.sessionId,
      lifecycle: 'ready', activity: 'running', hasHistory: false, revision: 1,
    }));
    runtimeStore.seed({ backendInstance: 'backend', items: rows });
    const previousFetch = global.fetch;
    let releaseSteer;
    const queuedCommands = [];
    global.fetch = async (url, options = {}) => {
      if (!options.body) return { json: async () => ({ ok: true, backendInstance: 'backend', items: rows }) };
      const body = JSON.parse(options.body);
      if (body.command?.type === 'steer') {
        queuedCommands.push(body);
        return new Promise(resolve => {
          releaseSteer = () => resolve({ json: async () => ({ ok: true, disposition: 'queued' }) });
        });
      }
      return { json: async () => ({ ok: true }) };
    };
    const current = createRuntimeConversation({ host });
    try {
      document.querySelector('#toasts').replaceChildren();
      current.show(targetA);
      const emitA = (eventSequence, event) => assert.equal(observeRuntimeFrame({
        type: 'runtime_event', owner: ownerA, eventSequence, event,
      }), true);
      emitA(1, { type: 'agent_start', generationRequestId: 'active-a' });
      emitA(2, { type: 'message_start', message: { role: 'user', content: 'original A task' },
        generationRequestId: 'active-a' });
      input().value = 'A follow-up';
      input().dispatchEvent(new dom.window.Event('input'));
      btn('发送').click();
      await tick();
      assert.equal(queuedCommands.length, 1);
      assert.equal(queuedCommands[0].command?.type, 'steer');

      current.show(targetB);
      const bNoticeBefore = host.querySelector('.rtc-notice').textContent;
      releaseSteer();
      await tick(12);
      assert.equal(document.querySelector('#toasts').textContent.includes('停止或 Esc 会清空全部排队消息'), false,
        'A 的迟到排队回执不能显示在 B 当前上下文');
      assert.equal(host.querySelector('.rtc-notice').textContent, bNoticeBefore);
      current.show(targetA);
      assert.equal(input().value, '', 'A 的 steer 仍完成其自身草稿清理');
    } finally {
      current.dispose();
      global.fetch = previousFetch;
    }
  }

  await require('./fixtures/runtime-queue-recovery.cjs')({
    createRuntimeConversation, runtimeStore, observeRuntimeFrame, owner, workspace, host, dom, tick, ok,
  });

  for (const first of ['<img onerror=alert(1)>', '长'.repeat(5462)]) {
    const target = 'cancellable-queue-' + first.length, who = owner(target), other = owner('queue-peer');
    const items = [who, other].map(owner => ({ owner, kind: 'project', conversationId: owner.conversationId,
      workspace: workspace(owner.conversationId), nativeSessionId: owner.sessionId, lifecycle: 'ready',
      activity: 'running', hasHistory: false, revision: 1 }));
    runtimeStore.seed({ backendInstance: who.backendInstance, items });
    const previous = global.fetch, commands = [];
    let releaseSecond;
    const second = new Promise(resolve => { releaseSecond = resolve; });
    global.fetch = async (_, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.command) commands.push(body.command);
      if (body?.command?.message === 'second pending') await second;
      return { json: async () => ({ ok: true, disposition: 'queued' }) };
    };
    const current = createRuntimeConversation({ host });
    let seq = 0;
    const emit = event => observeRuntimeFrame({ type: 'runtime_event', owner: who, eventSequence: ++seq, event });
    const type = value => { input().value = value; input().dispatchEvent(new dom.window.Event('input')); };
    const stage = value => {
      type(value);
      input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert.equal(input().value, '');
    };
    try {
      current.show(target);
      emit({ type: 'agent_start', generationRequestId: 'turn-a' });
      emit({ type: 'message_start', message: { role: 'user', content: 'original' }, generationRequestId: 'turn-a' });
      const { recoveredInputTexts } = await import('../public/runtime-draft.js');
      stage('cancel despite removal failure');
      const storage = Object.getPrototypeOf(localStorage), originalRemove = storage.removeItem;
      try {
        storage.removeItem = () => { throw Error('storage failure'); };
        host.querySelector('.rtc-queue-cancel').click();
      } finally { storage.removeItem = originalRemove; }
      assert.deepEqual(recoveredInputTexts(runtimeStore.get(target), 'restart'), []);
      stage('cancel only this');
      stage(first);
      const rows = () => [...host.querySelectorAll('.rtc-queue-item')];
      assert.equal(rows().length, 2);
      assert.equal(rows()[1].querySelector('img'), null);
      assert.deepEqual(commands, []);
      rows()[0].querySelector('.rtc-queue-cancel').click();
      assert.equal(rows().length, 1);
      const { interruptedRuns } = await import('../public/runtime-draft.js');
      assert.deepEqual(interruptedRuns(runtimeStore.get(target), 'restart').texts, [first]);
      current.show(other.conversationId);
      assert.equal(rows().length, 0);
      current.show(target);
      type('still editing');
      rows()[0].querySelector('.rtc-queue-now').click();
      await tick();
      assert.deepEqual(commands.map(c => [c.type, c.message]), [['steer', first]]);
      assert.equal(input().value, 'still editing');
      assert.equal(rows()[0].querySelector('.rtc-queue-cancel'), null);
      stage('second pending');
      rows().find(row => row.querySelector('.rtc-queue-now')).querySelector('.rtc-queue-now').click();
      await tick();
      emit({ type: 'queue_update', count: 2 });
      emit({ type: 'queue_update', count: 1 });
      emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: first }] } });
      releaseSecond();
      await tick();
      assert.deepEqual(rows().map(row => row.querySelector('.rtc-queue-text').textContent), ['second pending']);
      stage('third pending');
      rows().find(row => row.querySelector('.rtc-queue-now')).querySelector('.rtc-queue-now').click();
      await tick();
      emit({ type: 'queue_update', count: 2 });
      emit({ type: 'queue_update', count: 1 });
      emit({ type: 'message_start', message: { role: 'user', content: 'second pending' } });
      assert.deepEqual(rows().map(row => row.querySelector('.rtc-queue-text').textContent), ['third pending']);
      emit({ type: 'queue_update', count: 0 });
      const choose = index => {
        host.querySelector('.composer-delivery').click();
        document.querySelectorAll('#composerPopover .pop-item')[index].click();
      };
      choose(1);
      stage('after work');
      choose(0);
      rows()[0].querySelector('.rtc-queue-now').click(); await tick();
      emit({ type: 'queue_update', count: 1 });
      assert.equal(commands.at(-1).type, 'follow_up', 'a held row keeps its original delivery mode');
      type('steer first'); host.querySelector('.rtc-send').click(); await tick();
      assert.equal(commands.at(-1).type, 'steer');
      emit({ type: 'queue_update', count: 2 });
      emit({ type: 'queue_update', count: 1 });
      emit({ type: 'message_start', message: { role: 'user', content: 'steer first' } });
      assert.deepEqual(rows().map(row => row.querySelector('.rtc-queue-text').textContent), ['after work']);
      assert.match(rows()[0].textContent, /已交给 Pi.*本轮结束后/);
      emit({ type: 'message_start', message: { role: 'user', content: 'after work' } });
      assert.equal(rows().length, 0);
      emit({ type: 'queue_update', count: 0 });
      stage('keep on stop');
      const late = rows()[0].querySelector('.rtc-queue-now');
      const originalSet = storage.setItem;
      try {
        storage.setItem = () => { throw Error('quota exceeded'); };
        emit({ type: 'stop_state', state: 'stopping', pending: true });
        assert.match(host.querySelector('.rtc-recovery-record-text')?.textContent || '', /keep on stop/);
        assert.deepEqual(recoveredInputTexts(runtimeStore.get(target), who.backendInstance), ['keep on stop']);
      } finally { storage.setItem = originalSet; }
      late.click();
      await tick();
      assert.deepEqual(commands.map(c => c.message), [first,'second pending','third pending','after work','steer first']);
      assert.equal(rows().length, 0);
      assert.ok(interruptedRuns(runtimeStore.get(target), 'restart').texts.includes('keep on stop'));
      ok('排队原文逐条撤回、立即追加、切换隔离及停止不重发', true);
    } finally { current.dispose(); global.fetch = previous; }
  }

  {
    const target = 'two-step-approval', who = owner(target);
    runtimeStore.seed({ backendInstance: who.backendInstance, items: [{ owner: who, kind: 'project',
      conversationId: target, workspace: workspace(target), nativeSessionId: who.sessionId,
      lifecycle: 'ready', activity: 'running', hasHistory: false, revision: 1 }] });
    const previous = global.fetch, commands = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    global.fetch = async (_, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.command?.type === 'extension_ui_response') {
        commands.push(body.command);
        if (commands.length === 1) await gate;
      }
      return { json: async () => ({ ok: true }) };
    };
    const current = createRuntimeConversation({ host });
    let seq = 0;
    const emit = event => observeRuntimeFrame({ type: 'runtime_event', owner: who, eventSequence: ++seq, event });
    try {
      current.show(target);
      const reject = '拒绝 / Reject', inspect = '查看参数 / View arguments', once = '允许一次 / Allow once';
      const remember = '本会话始终允许相同参数 / Always allow identical arguments this session';
      emit({ ...selectRequest('summary', [reject, inspect, once]), title: 'read · 读取文件 · 路径范围未知 / path unknown' });
      const choose = label => [...host.querySelectorAll('.rtc-approval button')].find(b => b.textContent === label).click();
      choose('查看参数');
      await tick();
      emit({ ...selectRequest('details', [reject, once, remember]), title: 'read · {"path":"src/demo.js","limit":12}' });
      assert.match(host.querySelector('.approval-arguments').textContent, /src\/demo.js/);
      assert.doesNotMatch(host.querySelector('.rtc-approvals').textContent, /Always allow|一次性决定/);
      assert.ok(host.querySelector('.rtc-approval-actions'), '审批动作应集中在独立操作区');
      assert.equal([...host.querySelectorAll('.rtc-approval button')].find(b => b.textContent === '允许一次')?.classList.contains('primary'), true,
        '本会话授权路径仍以允许一次作为当前区域主动作');
      assert.equal([...host.querySelectorAll('.rtc-approval button')].find(b => b.textContent === '本会话始终允许')?.classList.contains('primary'), false,
        '扩大授权范围的动作不能抢主按钮层级');
      choose('本会话始终允许');
      await tick();
      assert.deepEqual(commands.map(c => [c.id, c.value]), [['summary', inspect], ['details', remember]]);
      release();
      await tick();
      assert.equal(host.querySelector('.rtc-approval'), null);
      ok('首步回执延迟时仍可以提交参数页决定，界面本地化且保留原协议值', true);
    } finally { release(); current.dispose(); global.fetch = previous; }
  }

  {
    const { applyPromptSuggestionSettings, resetPromptSuggestionSettings } = await import('../public/prompt-suggestion-settings.js');
    const target = 'natural-conversation', who = owner(target);
    const item = { owner: who, kind: 'project', conversationId: target, workspace: workspace(target),
      nativeSessionId: who.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: false, revision: 1,
      execution: { branchEpoch: 2, startSequence: 1, observedAt: Date.now() } };
    seedRuntimeSnapshot({ backendInstance: who.backendInstance, items: [item] });
    const previous = global.fetch, calls = [];
    global.fetch = async (_, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.action === 'prompt-suggestion') calls.push(body.cursor);
      return { json: async () => ({ ok: true, suggestion: '再换个例子。' }) };
    };
    const current = createRuntimeConversation({ host });
    let seq = 0, revision = 1;
    const state = activity => observeRuntimeFrame({ type: 'runtime_state', owner: who,
      item: { ...item, activity, revision: ++revision, eventSequence: seq } });
    const emit = event => observeRuntimeFrame({ type: 'runtime_event', owner: who, eventSequence: ++seq, execution: item.execution, event });
    try {
      current.show(target);
      applyPromptSuggestionSettings({ ok:true, instance:'2d9a9341-873e-402d-b811-abf9d0176ebf', revision:1, enabled:true, changedAt:item.execution.observedAt-1 });
      for (let turn = 1; turn <= 4; turn++) {
        const generationRequestId = 'natural-' + turn;
        state('running');
        emit({ type: 'execution_submission', command: 'prompt', id: generationRequestId });
        emit({ type: 'agent_start', generationRequestId });
        emit({ type: 'message_start', generationRequestId, message: { role:'user', content:'解释一下彩虹。' } });
        emit({ type: 'message_end', generationRequestId, message: { role:'assistant', content:[{ type:'text', text:'光线经过水滴时会发生折射和反射。' }], stopReason:'stop' } });
        emit({ type: 'agent_settled', generationRequestId, generationResult: { requestId:generationRequestId, outcome:'success', hasVisibleOutput:true } });
        state('idle');
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.equal(calls.length, turn, 'each enabled natural turn reaches the suggestion API');
        assert.equal(host.querySelector('.rtc-prompt-suggestion').hidden, false);
      }
      ok('连续四轮自然对话各触发一次预测并显示建议', true);
    } finally { current.dispose(); resetPromptSuggestionSettings(); global.fetch = previous; }
  }

  /* ---- R2: Runtime 未发送纯文本草稿持久化与安全恢复集成测试 ---- */
  localStorage.clear();
  const draftView1 = createRuntimeConversation({ host });
  const draftOwnerA = {
    backendInstance: 'backend',
    projectId: 'p-draft',
    repoId: 'r-draft',
    workspaceId: 'ws-draft-a',
    workspaceEpoch: 'epoch-1',
    conversationId: 'DRAFT-A',
    runtimeId: 'rt-a',
    runtimeGeneration: 'g-a',
    sessionId: 'native-draft-a',
  };
  const draftOwnerB = {
    backendInstance: 'backend',
    projectId: 'p-draft',
    repoId: 'r-draft',
    workspaceId: 'ws-draft-b',
    workspaceEpoch: 'epoch-1',
    conversationId: 'DRAFT-B',
    runtimeId: 'rt-b',
    runtimeGeneration: 'g-b',
    sessionId: 'native-draft-b',
  };
  runtimeStore.seed({ backendInstance: 'backend', items: [
    { conversationId: 'DRAFT-A', nativeSessionId: 'native-draft-a', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-a', workspaceEpoch: 'epoch-1' }, owner: draftOwnerA, lifecycle: 'ready', activity: 'idle', revision: 1 },
    { conversationId: 'DRAFT-B', nativeSessionId: 'native-draft-b', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-b', workspaceEpoch: 'epoch-1' }, owner: draftOwnerB, lifecycle: 'ready', activity: 'idle', revision: 1 },
  ] });

  // 1. A/B 会话分别输入草稿，离开时 flush 到持久存储
  draftView1.show('DRAFT-A');
  input().value = '持久草稿 A';
  input().dispatchEvent(new dom.window.Event('input'));
  draftView1.show('DRAFT-B');
  ok('切到 B 后输入框为空', input().value === '');
  input().value = '持久草稿 B';
  input().dispatchEvent(new dom.window.Event('input'));
  draftView1.leave();
  draftView1.dispose();

  // 2. 模拟重开：相同稳定 locator 重新 seed
  runtimeStore.seed({ backendInstance: 'backend-new', items: [
    { conversationId: 'DRAFT-A', nativeSessionId: 'native-draft-a', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-a', workspaceEpoch: 'epoch-1' }, owner: { ...draftOwnerA, backendInstance: 'backend-new', runtimeId: 'rt-a2' }, lifecycle: 'ready', activity: 'idle', revision: 2 },
    { conversationId: 'DRAFT-B', nativeSessionId: 'native-draft-b', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-b', workspaceEpoch: 'epoch-1' }, owner: { ...draftOwnerB, backendInstance: 'backend-new', runtimeId: 'rt-b2' }, lifecycle: 'ready', activity: 'idle', revision: 2 },
  ] });

  requests.length = 0;
  const draftView2 = createRuntimeConversation({ host });
  draftView2.show('DRAFT-A');
  ok('重开后自动恢复 A 草稿', input().value === '持久草稿 A');
  ok('恢复草稿绝不自动触发网络发送', requests.length === 0);

  draftView2.show('DRAFT-B');
  ok('切到 B 后自动恢复 B 草稿', input().value === '持久草稿 B');

  // 3. 发送成功 ACK 清除草稿
  let finishSend;
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend-new', items: [] };
    const body = JSON.parse(opts.body); requests.push(body);
    return new Promise(resolve => { finishSend = result => { if (result.ok) acceptPrompt(body); resolve(result); }; });
  } });

  requests.length = 0;
  draftView2.show('DRAFT-A');
  const originalMotion = dom.window.matchMedia;
  dom.window.matchMedia = q => ({ matches: q.includes('no-preference'), addEventListener() {} });
  let flights = 0;
  const plane = btn('发送').querySelector('[data-icon="paperPlane"]');
  plane.getAnimations = () => []; plane.animate = () => { flights++; };
  btn('发送').click();
  ok('Runtime 有效点击当场起飞，尚未收到 ACK 也不清草稿', flights === 1 && input().value === '持久草稿 A');
  btn('发送').click();
  ok('等待 ACK 的第二次点击不重播飞机', flights === 1);
  await tick();
  ok('点击发送发出 prompt', requests.length === 1 && requests[0].command?.message === '持久草稿 A');

  // 3.1 用户在等待 ACK 期间输入新文本
  input().value = '发送后的新思考';
  input().dispatchEvent(new dom.window.Event('input'));

  // ACK 此时返回
  finishSend({ ok: true });
  await tick();
  ok('旧 ACK 不清除用户新输入的草稿', input().value === '发送后的新思考');
  ok('Runtime 迟到的接受应答不再播放动画', flights === 1);

  // 3.2 正常发送并成功清除
  requests.length = 0;
  btn('发送').click();
  await tick();
  finishSend({ ok: true });
  await tick();
  ok('成功发送后草稿被清除', input().value === '');

  // 验证重新打开 A 时也是空的
  draftView2.leave();
  draftView2.show('DRAFT-A');
  ok('清空后再次打开草稿为空', input().value === '');

  // Coordinator rejection is not a model submission ACK. Recovery snapshots
  // preserve the draft, but never replay it; only another explicit Send may do so.
  let submitCode = 'tool_guard_unavailable';
  const submissions = [];
  global.fetch = async (_url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend-new', items: [] };
    const body = JSON.parse(opts.body);
    if (body.action === 'command' && body.command?.type === 'prompt') {
      submissions.push(body);
      if (!submitCode) acceptPrompt(body);
      return submitCode ? { ok: false, code: submitCode } : { ok: true };
    }
    return { ok: true };
  } });
  input().value = '协调恢复后由用户决定提交';
  input().dispatchEvent(new dom.window.Event('input'));
  btn('发送').click(); await tick();
  ok('协调器拒绝只提交一次且带原 owner', submissions.length === 1 && submissions[0].owner.runtimeId === 'rt-a2');
  ok('协调器拒绝保留输入和内存草稿', input().value === '协调恢复后由用户决定提交' && runtimeStore.get('DRAFT-A').draft === input().value);
  ok('Runtime 显式重试会起飞，被拒时不重播也不当作成功', flights === 3);
  dom.window.matchMedia = originalMotion; delete plane.animate; delete plane.getAnimations;
  ok('协调器错误只提示重启受影响会话', /手动重启受影响会话/.test(host.querySelector('.rtc-notice').textContent) && !/重启应用/.test(host.querySelector('.rtc-notice').textContent));
  const recoveredOwner = { ...draftOwnerA, backendInstance: 'backend-new', runtimeId: 'rt-a3', runtimeGeneration: 'g-a3' };
  runtimeStore.seed({ backendInstance: 'backend-new', items: [
    { conversationId: 'DRAFT-A', nativeSessionId: 'native-draft-a', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-a', workspaceEpoch: 'epoch-1' }, owner: recoveredOwner, lifecycle: 'ready', activity: 'idle', revision: 3 },
    { conversationId: 'DRAFT-B', nativeSessionId: 'native-draft-b', workspace: { projectId: 'p-draft', workspaceId: 'ws-draft-b', workspaceEpoch: 'epoch-1' }, owner: { ...draftOwnerB, backendInstance: 'backend-new', runtimeId: 'rt-b2' }, lifecycle: 'ready', activity: 'idle', revision: 3 },
  ] });
  draftView2.draw(); await tick();
  ok('新代次恢复就绪不自动重发且保留草稿', submissions.length === 1 && input().value === '协调恢复后由用户决定提交');
  draftView2.show('DRAFT-B'); submitCode = null;
  btn('发送').click(); await tick();
  ok('A 协调器错误不阻断 B 原有草稿提交', submissions.length === 2 && submissions[1].owner.conversationId === 'DRAFT-B' && submissions[1].command.message === '持久草稿 B');
  draftView2.show('DRAFT-A');
  ok('切回 A 保留被拒输入且不重发', submissions.length === 2 && input().value === '协调恢复后由用户决定提交');
  btn('发送').click(); await tick();
  ok('用户显式重发只一次并使用恢复后的 owner', submissions.length === 3 && submissions[2].owner.runtimeId === recoveredOwner.runtimeId && input().value === '');
  submitCode = 'acceptance_unknown';
  input().value = '已提交结果未知不得重放';
  input().dispatchEvent(new dom.window.Event('input'));
  btn('发送').click(); await tick();
  ok('结果未知同样保留草稿且没有自动重试', submissions.length === 4 && input().value === '已提交结果未知不得重放');
  draftView2.leave(); draftView2.show('DRAFT-A'); draftView2.draw(); await tick();
  ok('视图恢复和状态重绘不重放结果未知任务', submissions.length === 4 && input().value === '已提交结果未知不得重放');

  // 4. 大稿持久化 & 超限内联提示
  const draftStorageKey = 'pi-gui.draft.v1:runtime:p-draft:ws-draft-a:epoch-1:DRAFT-A:native-draft-a';
  ok('BUG-21 Runtime：旧稿确实已持久化', JSON.parse(localStorage.getItem(draftStorageKey))?.text === input().value);
  const longDraft = '中文🌱'.repeat(12800);
  input().value = longDraft;
  input().dispatchEvent(new dom.window.Event('input'));
  dom.window.dispatchEvent(new dom.window.Event('beforeunload'));
  const persistedLongDraft = JSON.parse(localStorage.getItem(draftStorageKey));
  ok('BUG-21 Runtime：刷新前按稳定身份保存 51200 UTF-16 码元的完整 Unicode 草稿',
    persistedLongDraft?.text === longDraft);
  const hugeText = 'H'.repeat(128 * 1024 + 1);
  input().value = hugeText;
  input().dispatchEvent(new dom.window.Event('input'));
  const noticeEl = host.querySelector('.rtc-draft-notice');
  ok('超限显示内联提示', !noticeEl.hidden && noticeEl.textContent.includes('超过本地恢复上限'));
  ok('BUG-21 Runtime：超限立即清除旧快照', localStorage.getItem(draftStorageKey) === null);
  draftView2.show('DRAFT-B');
  ok('BUG-21 Runtime：切换不串草稿和提示', input().value === '' && noticeEl.hidden);
  draftView2.show('DRAFT-A');
  ok('BUG-21 Runtime：切回有完整草稿和提示', input().value === hugeText && !noticeEl.hidden);

  // 缩短后提示消失
  input().value = '缩短后的安全草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  ok('缩短后内联提示隐藏', noticeEl.hidden);

  /* ---- R2-Bug1: 清空草稿后，400ms防抖前状态重绘不得恢复旧草稿 ---- */
  const clearOwner = {
    backendInstance: 'backend-new',
    projectId: 'p-clear',
    repoId: 'r-clear',
    workspaceId: 'ws-clear',
    workspaceEpoch: 'epoch-1',
    conversationId: 'CLEAR-1',
    runtimeId: 'rt-c1',
    runtimeGeneration: 'g-c1',
    sessionId: 'native-clear-1',
  };
  runtimeStore.seed({ backendInstance: 'backend-new', items: [
    { conversationId: 'CLEAR-1', nativeSessionId: 'native-clear-1', workspace: { projectId: 'p-clear', workspaceId: 'ws-clear', workspaceEpoch: 'epoch-1' }, owner: clearOwner, lifecycle: 'ready', activity: 'idle', revision: 1 },
  ] });
  draftView2.show('CLEAR-1');
  input().value = '即将被清空的旧草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  await new Promise(r => setTimeout(r, 450)); // 确保已防抖持久化
  ok('旧草稿已持久化', localStorage.getItem('pi-gui.draft.v1:runtime:p-clear:ws-clear:epoch-1:CLEAR-1:native-clear-1')?.includes('即将被清空的旧草稿'));

  // 用户主动清空输入框并派发 input 事件
  input().value = '';
  input().dispatchEvent(new dom.window.Event('input'));
  ok('清空后输入框立即为空', input().value === '');
  ok('清空后内存草稿立即为空', runtimeStore.get('CLEAR-1').draft === '');

  // 关键步骤：在400ms防抖删除完成前，后台推来一帧事件触发 draw()
  observeRuntimeFrame({ type: 'runtime_event', owner: clearOwner, eventSequence: 1,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'live' } } });
  draftView2.draw();

  // 此时预期草稿仍然保持为空，绝不能被旧持久副本反向冲刷复活！
  ok('防抖期间触发 draw 绝不恢复旧草稿到输入框', input().value === '');
  ok('防抖期间触发 draw 绝不恢复旧草稿到 store', runtimeStore.get('CLEAR-1').draft === '');

  // 验证后续重新输入仍能正常保存
  input().value = '清空后重新输入的有效草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  await new Promise(r => setTimeout(r, 450));
  ok('清空后重新输入的草稿能正常持久化保存', localStorage.getItem('pi-gui.draft.v1:runtime:p-clear:ws-clear:epoch-1:CLEAR-1:native-clear-1')?.includes('清空后重新输入的有效草稿'));

  // 再次清空，验证持久副本被立即删除
  input().value = '';
  input().dispatchEvent(new dom.window.Event('input'));
  ok('清空后持久副本被立即删除', localStorage.getItem('pi-gui.draft.v1:runtime:p-clear:ws-clear:epoch-1:CLEAR-1:native-clear-1') === null);

  // 验证旧会话存在草稿，随后切换到不同稳定 locator 时，UI 立即移走旧草稿
  input().value = '发生身份变化前的草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  const newSessionOwner = { ...clearOwner, sessionId: 'native-clear-2' };
  runtimeStore.seed({ backendInstance: 'backend-new', items: [
    { conversationId: 'CLEAR-1', nativeSessionId: 'native-clear-2', workspace: { projectId: 'p-clear', workspaceId: 'ws-clear', workspaceEpoch: 'epoch-1' }, owner: newSessionOwner, lifecycle: 'ready', activity: 'idle', revision: 2 },
  ] });
  draftView2.draw();
  ok('会话切换到不同稳定 locator 后输入框移走旧草稿', input().value === '');
  ok('新身份下 store 草稿为空', runtimeStore.get('CLEAR-1').draft === '');

  // BUG-21：尚未获稳定 locator，不允许降级到公共 key，也不能静默丢掉超限提示。
  const unboundDraftOwner = { ...clearOwner, sessionId: null, conversationId: 'UNBOUND' };
  runtimeStore.seed({ backendInstance: 'backend-new', items: [
    { conversationId: 'UNBOUND', nativeSessionId: null, workspace: { projectId: 'p-clear', workspaceId: 'ws-clear', workspaceEpoch: 'epoch-1' }, owner: unboundDraftOwner, lifecycle: 'ready', activity: 'idle', revision: 1 },
  ] });
  draftView2.show('UNBOUND');
  const savedKeys = () => Object.keys(localStorage).filter(k => k.startsWith('pi-gui.draft.')).sort().map(k => [k, localStorage.getItem(k)]);
  const beforeUnbound = JSON.stringify(savedKeys());
  input().value = hugeText;
  input().dispatchEvent(new dom.window.Event('input'));
  ok('BUG-21 无稳定身份的超限草稿立即警告且原文完整', !noticeEl.hidden && noticeEl.textContent.includes('超过本地恢复上限')
    && runtimeStore.get('UNBOUND').draft === input().value && input().value === hugeText);
  input().value = '缩短后的内存草稿';
  input().dispatchEvent(new dom.window.Event('input'));
  draftView2.leave();
  ok('BUG-21 无身份缩短后清除超限提示，不写公共 key', noticeEl.hidden && JSON.stringify(savedKeys()) === beforeUnbound);
  draftView2.dispose();

  // 配额不足时窗口内存仍有新稿；重新挂载视图不能把它表现为可持久恢复。
  {
    const target = 'QUOTA-21';
    runtimeStore.seed({ backendInstance: 'backend', items: [
      { conversationId: target, nativeSessionId: 's-' + target, workspace: workspace(target), owner: owner(target), lifecycle: 'ready', activity: 'idle', revision: 1 },
    ] });
    const setItem = dom.window.Storage.prototype.setItem;
    let view = createRuntimeConversation({ host });
    try {
      dom.window.Storage.prototype.setItem = () => { throw Error('fixture: quota'); };
      view.show(target);
      input().value = '只保留在本窗口的草稿';
      input().dispatchEvent(new dom.window.Event('input'));
      view.dispose();
      view = createRuntimeConversation({ host });
      view.show(target);
      const notice = host.querySelector('.rtc-draft-notice');
      ok('BUG-21 配额不足重建视图仍恢复内存全文并明确提示', input().value === '只保留在本窗口的草稿'
        && !notice.hidden && notice.textContent.includes('仅在本次窗口保留'));
    } finally {
      dom.window.Storage.prototype.setItem = setItem;
      view.dispose();
    }
  }

  /* ---- R2-Bug3: 旧 ACK 尚未返回，用户清空草稿，相同 Owner/locator 快照插入其间，
   * 用户随后输入与先前完全相同的文本，旧 ACK 到达时绝不能清除新草稿！ ---- */
  const raceOwner = {
    backendInstance: 'backend-new',
    projectId: 'p-race',
    repoId: 'r-race',
    workspaceId: 'ws-race',
    workspaceEpoch: 'epoch-1',
    conversationId: 'RACE-1',
    runtimeId: 'rt-race-1',
    runtimeGeneration: 'g1',
    sessionId: 'native-race-1',
  };
  const raceItem = {
    conversationId: 'RACE-1',
    nativeSessionId: 'native-race-1',
    workspace: { projectId: 'p-race', workspaceId: 'ws-race', workspaceEpoch: 'epoch-1' },
    owner: raceOwner,
    lifecycle: 'ready',
    activity: 'idle',
    revision: 1,
  };
  runtimeStore.seed({ backendInstance: 'backend-new', items: [raceItem] });

  let finishRaceSend;
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, backendInstance: 'backend-new', items: [] };
    const body = JSON.parse(opts.body); requests.push(body);
    return new Promise(resolve => { finishRaceSend = result => { if (result.ok) acceptPrompt(body); resolve(result); }; });
  } });

  requests.length = 0;
  const draftView3 = createRuntimeConversation({ host });
  draftView3.show('RACE-1');

  // 1. 首次输入文本 A 并点击发送（捕获 draftRevision = 1, draft = "文本A"）
  input().value = '文本A';
  input().dispatchEvent(new dom.window.Event('input'));
  btn('发送').click();
  await tick();
  ok('文本A已发出待ACK', requests.length === 1 && requests[0].command?.message === '文本A');

  // 2. 用户清空输入框（draftRevision 增至 2）
  input().value = '';
  input().dispatchEvent(new dom.window.Event('input'));

  // 3. 相同 Owner、相同稳定 locator 的状态快照插入其间
  // （在有 Bug 的实现中，因 draft 为空导致 draftRevision 被错误重置为 0）
  runtimeStore.seed({ backendInstance: 'backend-new', items: [{ ...raceItem, revision: 2 }] });

  // 4. 用户重新输入完全相同的文本 A
  // （在有 Bug 的实现中，0++ 导致 draftRevision 重新变为 1，与旧 ACK 捕获的 revision=1 碰撞）
  input().value = '文本A';
  input().dispatchEvent(new dom.window.Event('input'));

  // 5. 迟到的旧 ACK 此时到达
  finishRaceSend({ ok: true });
  await tick();

  // 验证新输入的文本 A 绝不能被旧 ACK 清除！
  ok('相同文本与Owner下状态快照插入后旧ACK绝不清空新草稿', input().value === '文本A');
  ok('store中新草稿同样完整保留', runtimeStore.get('RACE-1').draft === '文本A');

  draftView3.dispose();

  /* ========================================================================
   * ---- Z5-3B: 历史工具摘要 UI 集成与回归测试 ----
   * ======================================================================== */
  let z53bView = createRuntimeConversation({ host });
  const reopenZHistory = async target => {
    z53bView.dispose(); z53bView = createRuntimeConversation({ host });
    const row = sidebar.createSidebarPreviewRow({ conversationId: target, title: target }, () => z53bView.show(target), '/fixture');
    document.body.append(row); row.querySelector('.pj-sess-primary').click(); row.remove();
    await tick();
  };
  const z53bOwner = id => ({
    backendInstance: 'backend-z53b', projectId: 'p-z53b', repoId: 'r-z53b',
    workspaceId: 'ws-' + id, workspaceEpoch: 'epoch-1', conversationId: id,
    runtimeId: 'rt-' + id, runtimeGeneration: 'g1', sessionId: 'native-' + id
  });
  runtimeStore.seed({ backendInstance: 'backend-z53b', items: [
    { conversationId: 'Z-1', nativeSessionId: 'native-Z-1', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' }, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 },
    { conversationId: 'Z-2', nativeSessionId: 'native-Z-2', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-2', workspaceEpoch: 'epoch-1' }, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 },
    { conversationId: 'Z-LIVE', nativeSessionId: 'native-Z-LIVE', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-LIVE', workspaceEpoch: 'epoch-1' }, owner: z53bOwner('Z-LIVE'), lifecycle: 'ready', activity: 'idle', revision: 1 }
  ] });

  const zLocator = id => ({
    conversationId: id,
    nativeSessionId: 'native-' + id,
    projectId: 'p-z53b',
    workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch-1'
  });

  let zHistoryMock = null;
  global.fetch = async (url, opts = {}) => ({
    json: async () => {
      const u = String(url);
      if (!opts.body) {
        if (u.includes('conversationId=')) {
          const matchId = u.match(/conversationId=([^&]+)/)?.[1] || 'Z-1';
          const mock = typeof zHistoryMock === 'function' ? await zHistoryMock(u) : zHistoryMock;
          if (mock && !Object.hasOwn(mock, 'locator')) {
            return { locator: zLocator(matchId), ...mock };
          }
          return mock;
        }
        return { ok: true, backendInstance: 'backend-z53b', items: [] };
      }
      const body = JSON.parse(opts.body);
      requests.push(body);
      return { ok: true };
    }
  });

  // 1 & 7. 正文之间正确插入工具行，及 completed/error/unknown 状态文案
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [
      { role: 'user', text: '问题1', messageId: 'm-u1' },
      { role: 'assistant', text: '回答1', messageId: 'm-a1' }
    ],
    truncated: false,
    toolSummary: {
      items: [
        { toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: 1 },
        { toolName: 'bash', status: 'error', source: 'confirmed', messagePosition: 1 },
        { toolName: 'write', status: 'unknown', source: 'unconfirmed', messagePosition: 1 }
      ],
      returned: 3, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: true
    }
  };
  z53bView.show('Z-1');
  await tick();

  const toolRows = () => [...host.querySelectorAll('.rtc-history-tool')];
  const msgRows = () => [...host.querySelectorAll('.rtc-history-message')];
  ok('1. 正文之间正确插入工具行', toolRows().length === 3 && msgRows().length === 2);
  ok('7. completed/error/unknown 状态文案映射准确',
    toolRows()[0].textContent === 'read · 已记录完成' && toolRows()[0].dataset.status === 'completed' &&
    toolRows()[1].textContent === 'bash · 结果报错' && toolRows()[1].dataset.status === 'error' &&
    toolRows()[2].textContent === 'write · 状态未知' && toolRows()[2].dataset.status === 'unknown');
  ok('5. 新版 API 的历史无障碍说明包含只读工具摘要及不完整提示',
    historyDescription().includes('历史正文与只读工具摘要；不含思考及用量') && historyDescription().includes('状态证据不完整'));

  // 2. 多个工具共享一个位置，严格保持后端顺序
  const outputChildren = [...output().children];
  const toolIndices = toolRows().map(r => outputChildren.indexOf(r));
  const u1Index = outputChildren.indexOf(msgRows()[0]);
  const a1Index = outputChildren.indexOf(msgRows()[1]);
  ok('2. 多个工具共享一个位置并保持后端顺序插在正文之间',
    u1Index < toolIndices[0] && toolIndices[0] < toolIndices[1] && toolIndices[1] < toolIndices[2] && toolIndices[2] < a1Index);

  // 3 & 4. messagePosition=0 与 messagePosition=messages.length
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [
      { role: 'user', text: '首条正文', messageId: 'm-u' },
      { role: 'assistant', text: '末条正文', messageId: 'm-a' }
    ],
    truncated: false,
    toolSummary: {
      items: [
        { toolName: 'find', status: 'completed', source: 'confirmed', messagePosition: 0 },
        { toolName: 'edit', status: 'completed', source: 'confirmed', messagePosition: 2 }
      ],
      returned: 2, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  const currentChildren = [...output().children];
  const headTool = host.querySelector('.rtc-history-tool[data-tool-name="find"]');
  const tailTool = host.querySelector('.rtc-history-tool[data-tool-name="edit"]');
  const currentMsgs = msgRows();
  ok('3. messagePosition=0 插入在首条正文之前', headTool && currentChildren.indexOf(headTool) < currentChildren.indexOf(currentMsgs[0]));
  ok('4. messagePosition=messages.length 插入在正文末尾', tailTool && currentChildren.indexOf(tailTool) > currentChildren.indexOf(currentMsgs[1]));

  // 5. messagePosition=null 放在独立的“位置未确认”只读区域
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '单条正文', messageId: 'm-single' }],
    truncated: false,
    toolSummary: {
      items: [
        { toolName: 'ls', status: 'unknown', source: 'unconfirmed', messagePosition: null }
      ],
      returned: 1, limit: 100, truncated: false, historyTruncated: true, unavailableReason: null, uncertain: true
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  const unconfirmedZone = host.querySelector('.rtc-history-unconfirmed');
  ok('5. messagePosition=null 位于独立的“位置未确认”只读区域',
    unconfirmedZone && unconfirmedZone.textContent.includes('ls · 状态未知') && unconfirmedZone.textContent.includes('位置未确认'));

  // 6. 非法位置安全降级
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '正文', messageId: 'm-valid' }],
    truncated: false,
    toolSummary: {
      items: [
        { toolName: 'grep', status: 'completed', source: 'confirmed', messagePosition: -1 },
        { toolName: 'bash', status: 'completed', source: 'confirmed', messagePosition: 999 },
        { toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: 'not_a_number' }
      ],
      returned: 3, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  const degradedZone = host.querySelector('.rtc-history-unconfirmed');
  ok('6. 非法位置安全降级至未确认区域，正文正常显示',
    msgRows().length === 1 && degradedZone && degradedZone.querySelectorAll('.rtc-history-tool').length === 3);

  // 8. 旧 API 不含 toolSummary
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '旧版问题' }],
    truncated: false
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('8. 旧 API 不含 toolSummary 时保持正文-only 兼容提示且无工具行',
    historyDescription().includes('历史只含正文（无工具、思考、用量）') && toolRows().length === 0);

  // 9. 空摘要不产生多余元素
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '仅正文' }],
    truncated: false,
    toolSummary: {
      items: [],
      returned: 0, limit: 100, truncated: false, historyTruncated: false, unavailableReason: 'no_tool_calls', uncertain: false
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('9. 空摘要不产生多余元素，历史证据说明正常',
    toolRows().length === 0 && !host.querySelector('.rtc-history-unconfirmed') &&
    historyDescription().includes('历史正文与只读工具摘要；不含思考及用量') && !historyDescription().includes('无法解析'));

  // 10. 100项摘要容量边界
  const hundredItems = Array.from({ length: 100 }, (_, i) => ({
    toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: i % 2
  }));
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '轮次1' }, { role: 'assistant', text: '轮次2' }],
    truncated: false,
    toolSummary: {
      items: hundredItems,
      returned: 100, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('10. 100项摘要容量边界正常渲染且数量完全吻合', toolRows().length === 100);

  // 11. 正文800项与摘要100项分别截断
  const eightHundredMessages = Array.from({ length: 800 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant', text: 'msg ' + i, messageId: 'm-' + i, userIndex: i % 2 === 0 ? i / 2 : undefined
  }));
  const hundredTruncatedItems = [
    { toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: null },
    ...Array.from({ length: 99 }, (_, i) => ({
      toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: 701 + i
    }))
  ];
  zHistoryMock = {
    ok: true,
    sessionId: 'native-Z-1',
    messages: eightHundredMessages,
    truncated: true,
    toolSummary: {
      items: hundredTruncatedItems,
      returned: 100, limit: 100, truncated: true, historyTruncated: true, unavailableReason: null, uncertain: true
    }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('11. 正文800项截断与摘要100项截断并存时提示清晰且未确认区域正常隔离',
    msgRows().length === 800 && toolRows().length === 100 &&
    historyDescription().includes('800 条（仅显示最近部分）') && historyDescription().includes('仅显示部分工具') &&
    Boolean(host.querySelector('.rtc-history-unconfirmed')));

  // 12 & 13. 历史搜索按 messageId 与 userIndex 精确定位，不受插入的工具行干扰（P2-C：限定在 rtc-output 内滚动，不使用 scrollIntoView）
  const getScrolledElements = () => [...host.querySelectorAll('[data-history-scrolled="true"]')];
  const clearScrolledElements = () => host.querySelectorAll('[data-history-scrolled]').forEach(el => delete el.dataset.historyScrolled);
  try {
    zHistoryMock = {
      ok: true,
      sessionId: 'native-Z-1',
      messages: [
        { role: 'user', text: '搜索问', messageId: 'search-u', userIndex: 0 },
        { role: 'assistant', text: '搜索答', messageId: 'search-a' }
      ],
      truncated: false,
      toolSummary: {
        items: [
          { toolName: 'read', status: 'completed', source: 'confirmed', messagePosition: 0 },
          { toolName: 'bash', status: 'completed', source: 'confirmed', messagePosition: 1 },
          { toolName: 'write', status: 'completed', source: 'confirmed', messagePosition: 2 }
        ],
        returned: 3, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false
      }
    };
    clearScrolledElements();
    await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' }, { messageId: 'search-a' });
    await tick();

    const scrolled1 = getScrolledElements();
    ok('12. 历史搜索按 messageId 精确定位到正文行而非工具行',
      scrolled1.length === 1 && scrolled1[0].dataset.historyMessageId === 'search-a' &&
      scrolled1[0].classList.contains('rtc-history-message'));

    clearScrolledElements();
    await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' }, { userIndex: 0 });
    await tick();

    const scrolled2 = getScrolledElements();
    ok('13. 历史搜索按 userIndex 精确定位到正文行而非工具行',
      scrolled2.length === 1 && scrolled2[0].dataset.historyUserIndex === '0' &&
      scrolled2[0].classList.contains('rtc-history-message'));
  } finally {
    clearScrolledElements();
  }

  // 14. A 请求迟到不能覆盖 B
  let finishGateA;
  const gateAPromise = new Promise(r => { finishGateA = r; });
  zHistoryMock = url => {
    if (url.includes('conversationId=Z-1')) return gateAPromise;
    return {
      ok: true,
      sessionId: 'native-Z-2',
      messages: [{ role: 'user', text: 'B正文' }],
      truncated: false,
      toolSummary: { items: [{ toolName: 'find', status: 'completed', source: 'confirmed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
    };
  };
  z53bView.show('Z-1');
  const aPromise = z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  z53bView.show('Z-2');
  await z53bView.openHistory({ conversationId: 'Z-2', nativeSessionId: 'native-Z-2', projectId: 'p-z53b', workspaceId: 'ws-Z-2', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('切到 B 显示 B 自己的历史与工具', toolRows().length === 1 && toolRows()[0].dataset.toolName === 'find');
  finishGateA({
    ok: true,
    sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: 'A正文' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'bash', status: 'completed', source: 'confirmed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  });
  await aPromise;
  await tick();

  ok('14. A 请求迟到不覆盖当前会话 B 的工具摘要与正文',
    toolRows().length === 1 && toolRows()[0].dataset.toolName === 'find' && output().textContent.includes('B正文'));

  // 15. 显式搜索的旧响应不能覆盖新响应（代次保护）。
  // Start with a fresh search surface: automatic ordinary history intentionally
  // singleflights reads of the same native cut and is covered separately above.
  z53bView.dispose(); z53bView = createRuntimeConversation({ host });
  let finishOld, finishNew;
  const pOld = new Promise(r => { finishOld = r; });
  const pNew = new Promise(r => { finishNew = r; });
  let reqCount = 0;
  zHistoryMock = () => {
    reqCount++;
    return reqCount === 1 ? pOld : pNew;
  };
  z53bView.show('Z-1', { automaticHistory: false });
  const call1 = z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  // 会话状态更新使代次推进且允许新请求
  seedRuntimeSnapshot({ backendInstance: 'backend-z53b', items: [
    { conversationId: 'Z-1', nativeSessionId: 'native-Z-1', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' }, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 2 },
    { conversationId: 'Z-2', nativeSessionId: 'native-Z-2', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-2', workspaceEpoch: 'epoch-1' }, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 },
    { conversationId: 'Z-LIVE', nativeSessionId: 'native-Z-LIVE', workspace: { projectId: 'p-z53b', workspaceId: 'ws-Z-LIVE', workspaceEpoch: 'epoch-1' }, owner: z53bOwner('Z-LIVE'), lifecycle: 'ready', activity: 'idle', revision: 1 }
  ] });
  await tick();

  const call2 = z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  finishNew({
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '新响应' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'write', status: 'completed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  });
  await call2; await tick();
  ok('新响应正常呈现', toolRows()[0]?.dataset.toolName === 'write');

  finishOld({
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '旧响应' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'read', status: 'completed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  });
  await call1; await tick();
  ok('15. 同一会话较旧响应因代次被丢弃，不覆盖新响应',
    toolRows()[0]?.dataset.toolName === 'write' && output().textContent.includes('新响应'));

  // 16. locator 变化拒绝显示旧摘要
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    locator: { conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-DIFF' },
    messages: [{ role: 'user', text: '陈旧定位' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'grep', status: 'completed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  };
  await z53bView.openHistory({ conversationId: 'Z-1', nativeSessionId: 'native-Z-1', projectId: 'p-z53b', workspaceId: 'ws-Z-1', workspaceEpoch: 'epoch-1' });
  await tick();

  ok('16. locator 变化拒绝显示旧摘要并给出 notice',
    toolRows().length === 0 && host.querySelector('.rtc-notice').textContent.includes('会话历史身份已变化'));

  // 17. 返回实时会话后不残留历史工具行
  z53bView.show('Z-LIVE');
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-LIVE',
    messages: [{ role: 'user', text: 'LIVE历史' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'bash', status: 'completed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  };
  await z53bView.openHistory(zLocator('Z-LIVE'));
  await tick();
  ok('LIVE 会话已显示历史工具行', toolRows().length === 1);
  observeRuntimeFrame({ type: 'runtime_event', owner: z53bOwner('Z-LIVE'), eventSequence: 1,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '原生实时正文' } } });
  await tick();
  ok('17. 原生实时帧到达后历史工具行与未确认区域完全清除，不显示旧等待占位',
    toolRows().length === 0 && !host.querySelector('.rtc-history-unconfirmed') && output().textContent === '原生实时正文' && !btn('返回实时会话'));

  // 18. 显式恢复不把收据冒充运行证据，权威 owner 切换后不继承旧摘要
  z53bView.show('Z-1');
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '待恢复历史' }],
    truncated: false,
    toolSummary: { items: [{ toolName: 'read', status: 'completed', messagePosition: 0 }], returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false }
  };
  await reopenZHistory('Z-1');
  ok('恢复前历史工具已呈现', toolRows().length === 1);
  requests.length = 0;
  sidebarMenu('Z-1', '恢复会话').click();
  await tick();
  ok('18. 显式侧栏恢复只发 resume，启动收据不冒充新的历史证据',
    requests.length === 1 && requests[0].action === 'resume' && toolRows().length === 1 && output().textContent.includes('待恢复历史'));
  const resumedZItem = { ...runtimeStore.get('Z-1').item, owner: z53bOwner('Z-1'), lifecycle: 'ready', revision: 3 };
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend-z53b', items: [resumedZItem] }); await tick();
  ok('18b. 权威 ready owner 回读后不继承陈旧历史摘要或虚构等待任务', toolRows().length === 0 && !output().textContent.includes('待恢复历史') && !output().textContent.includes('等待任务'));

  // 19. 恶意工具名称或状态无法注入 HTML
  z53bView.show('Z-2');
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-2',
    messages: [{ role: 'user', text: '注入测试' }],
    truncated: false,
    toolSummary: {
      items: [
        { toolName: '<img src=x onerror=alert(1)>', status: '<script>alert(2)</script>', messagePosition: 0 }
      ],
      returned: 1, limit: 100, truncated: false, historyTruncated: false, unavailableReason: null, uncertain: false
    }
  };
  await reopenZHistory('Z-2');
  ok('19. 恶意工具名称及状态转义为纯文本，无 HTML 标签注入',
    host.querySelector('img, script') === null && toolRows().length === 1 &&
    toolRows()[0].textContent.includes('<img src=x onerror=alert(1)>'));

  // 20. 只读历史操作绝不调用工具、审批或 prompt
  requests.length = 0;
  ok('只读历史不会编辑原记录，继续任务输入仍可用', !btn('发送').disabled && !input().disabled && !output().querySelector('[contenteditable="true"]'));
  toolRows()[0]?.click();
  await tick();
  ok('20. 只读历史界面交互绝不产生工具、审批或 prompt 动作', requests.length === 0);

  /* P4-D D-1：搜索目标被历史窗口裁掉时，不能把「历史已打开」当成「定位成功」。 */
  const locateNote = () => host.querySelector('.rtc-history-locate');
  const scrolledRows = () => [...host.querySelectorAll('.rtc-history-message[data-history-scrolled="true"]')];
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '窗口内保留的问题', messageId: 'kept-u', userIndex: 120 }],
    truncated: true,
    toolSummary: null
  };
  await z53bView.openHistory(zLocator('Z-1'), { messageId: 'trimmed-a' });
  await tick();
  ok('21. 命中被历史窗口裁剪时不滚动，并明确说明无法定位',
    scrolledRows().length === 0 && output().dataset.historyMatchState === 'trimmed' &&
    locateNote().textContent.includes('已裁剪') && locateNote().textContent.includes('无法定位'));

  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '仍保留的问题', messageId: 'kept-u', userIndex: 120 }],
    truncated: true,
    toolSummary: null
  };
  await z53bView.openHistory(zLocator('Z-1'), { messageId: 'kept-u' });
  await tick();
  ok('22. 历史虽被裁剪但命中仍在窗口内时精确定位且清除失败提示',
    scrolledRows().length === 1 && scrolledRows()[0].dataset.historyMessageId === 'kept-u' &&
    output().dataset.historyMatchState === 'found' && locateNote().textContent === '');

  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    messages: [{ role: 'user', text: '没有命中的历史', messageId: 'only-u' }],
    truncated: false,
    toolSummary: null
  };
  await z53bView.openHistory(zLocator('Z-1'), { messageId: 'missing-a' });
  await tick();
  ok('23. 未裁剪但目标不存在时说明可能已改写，不标记定位成功',
    scrolledRows().length === 0 && output().dataset.historyMatchState === 'missing' &&
    locateNote().textContent.includes('找不到') && !locateNote().textContent.includes('已裁剪'));

  /* 执行时间线里的 assistant 正文同样带原始 messageId，否则搜索命中 assistant
   * 文本时永远定位不到（即使内容仍在窗口内）。 */
  zHistoryMock = {
    ok: true, sessionId: 'native-Z-1',
    messages: [],
    truncated: false,
    execution: {
      timeline: [
        { id: 'h1', kind: 'user', text: '时间线问题', messageId: 'tl-u', userIndex: 7 },
        { id: 'h2', kind: 'assistant', text: '时间线回答', messageId: 'tl-a', state: 'complete' }
      ],
      truncated: false
    },
    toolSummary: null
  };
  await z53bView.openHistory(zLocator('Z-1'), { messageId: 'tl-a' });
  await tick();
  ok('24. 时间线 assistant 正文按 messageId 定位，不再落到缺失目标',
    scrolledRows().length === 1 && scrolledRows()[0].dataset.historyMessageId === 'tl-a' &&
    scrolledRows()[0].classList.contains('rtc-timeline-message') &&
    output().dataset.historyMatchState === 'found' && locateNote().textContent === '');

  z53bView.dispose();

  // Refined renders one truthful live assistant surface, never invents turns.
  runtimeStore.seed({ backendInstance: 'backend', items: [{ conversationId: 'MD', owner: owner('MD'), lifecycle: 'ready', activity: 'idle' }] });
  const markdownView = createRuntimeConversation({ host });
  runtimeStore.get('MD').text = '# Native output\n\n**Confirmed** and `code`\n\n- first\n- second\n\n```js\nconst value = 1;\n```\n\n<img src=x onerror=alert(1)> [unsafe](javascript:alert(1))';
  markdownView.show('MD');
  ok('Runtime output uses semantic Markdown headings, lists and code without fabricated live roles',
    output().tagName === 'DIV' && output().querySelector('h4')?.textContent === 'Native output' && output().querySelector('strong')?.textContent === 'Confirmed' && output().querySelectorAll('li').length === 2 && output().querySelector('pre.code code')?.textContent.includes('const value = 1;') && !output().querySelector('.rtc-history-message'));
  ok('Runtime Markdown keeps raw HTML inert and rejects unsafe links', !output().querySelector('img,script,a[href^="javascript:"]') && output().textContent.includes('<img src=x onerror=alert(1)>'));
  markdownView.dispose();

  /* A failed automatic read is not a successful cache. Only a new explicit
   * selection may retry it; background state notifications must never spin. */
  {
    const retryA='33333333-3333-4333-8333-333333333333',retryB='44444444-4444-4444-8444-444444444444';
    const retryItem=target=>({conversationId:target,nativeSessionId:'s-'+target,workspace:workspace(target),owner:null,lifecycle:'dormant',activity:'idle',revision:1});
    const reads=new Map(),mutations=[];let available=false;
    global.fetch=async(url,opts={})=>({json:async()=>{
      if(opts.body){mutations.push(JSON.parse(opts.body));return {ok:true,items:[]};}
      const target=new URL(String(url),'http://fixture.invalid').searchParams.get('conversationId');
      if(!target)return {ok:true,items:[]};
      const count=(reads.get(target)||0)+1;reads.set(target,count);
      if(!available||target===retryB&&count===1)return {ok:false,code:'temporary_history_failure'};
      return {ok:true,sessionId:'s-'+target,locator:locator(target),messages:[{role:'user',text:'Recovered history '+target}]};
    }});
    seedRuntimeSnapshot({backendInstance:'backend-retry',items:[retryItem(retryA),retryItem(retryB)]});
    const retryView=createRuntimeConversation({host});retryView.show(retryA);await tick();
    input().value='keep retry draft';input().dispatchEvent(new dom.window.Event('input'));
    ok('自动历史首次失败明确提示且只读一次',reads.get(retryA)===1&&host.querySelector('.rtc-notice').textContent.includes('会话恢复失败'));
    available=true;for(let i=0;i<12;i++)refreshRuntimeViews();await tick();
    ok('历史失败后后台重画不形成自动请求忙循环',reads.get(retryA)===1);
    retryView.show(retryA);await tick();
    ok('服务恢复后显式重新选择同一会话会只读重试',reads.get(retryA)===2&&output().textContent.includes('Recovered history '+retryA));
    ok('历史重试成功后保留该会话草稿',input().value==='keep retry draft'&&runtimeStore.get(retryA).draft==='keep retry draft');
    retryView.show(retryA);for(let i=0;i<8;i++)refreshRuntimeViews();await tick();
    ok('成功历史继续复用缓存，不因重复选择或后台帧重读',reads.get(retryA)===2);
    retryView.show(retryB);await tick();
    ok('另一会话的首次历史失败不会继承A的成功缓存',reads.get(retryB)===1&&host.querySelector('.rtc-notice').textContent.includes('会话恢复失败'));
    retryView.show(retryA);retryView.show(retryB);await tick();
    ok('A到B再返回B的明确导航也能重试并呈现B历史',reads.get(retryB)===2&&output().textContent.includes('Recovered history '+retryB)&&!output().textContent.includes(retryA));
    ok('所有历史失败恢复都不自动发送 prompt 或其它写命令', !mutations.some(body => body.action === 'command'));
    retryView.dispose();
  }

  /* ---- 附件草稿冷启动恢复。托盘占位与迟到响应都归逐会话身份。 ---- */
  {
    const { TINY_PNG_BASE64 } = require('./fixtures/attachment-files.cjs');
    const hex = 'a1b2c3d4e5f60718293a4b5c';
    const attachKey = target => 'pi-gui.attach-draft.v1:runtime:pi-gui.draft.v1:runtime:project:ws-' + target + ':epoch:' + target + ':s-' + target;
    const persist = (target, serverIds) => localStorage.setItem(attachKey(target),
      JSON.stringify({ v: 1, items: serverIds.map(serverId => ({ serverId, name: serverId.slice(25), size: 10, mimeType: '', kind: 'binary' })) }));
    const dormant = target => ({ conversationId: target, nativeSessionId: 's-' + target, workspace: workspace(target),
      owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 });
    const rehydrateCalls = [];
    const commands = [];
    const deleted = [];
    const pickedImages = [];
    let rehydrateResponse = () => ({ ok: true, results: [] });
    let holdImageReceipt = false;
    let readImage = async () => new dom.window.Blob([Buffer.from(TINY_PNG_BASE64, 'base64')], { type: 'image/png' });
    global.File = dom.window.File;
    global.FileReader = dom.window.FileReader;
    global.fetch = async (url, opts = {}) => {
      if (String(url).includes('/api/upload/content?')) return { ok: true, blob: readImage };
      return { json: async () => {
      const u = String(url);
      if (u.includes('/api/upload/rehydrate')) {
        const body = JSON.parse(opts.body);
        const scope = JSON.parse(opts.headers['X-Pi-Gui-Upload-Conversation']);
        rehydrateCalls.push({ items: body.items, scope, signal: opts.signal, legacyOwner: opts.headers['X-Pi-Gui-Owner'] });
        return rehydrateResponse(body.items, scope);
      }
      if (u.includes('/api/upload?')) {
        if (opts.method === 'DELETE') {
          deleted.push(new URL(u, 'http://fixture.invalid').searchParams.get('serverId'));
          return { ok: true };
        }
        if (opts.body.type === 'image/png') {
          const name = new URL(u, 'http://fixture.invalid').searchParams.get('name');
          pickedImages.push({ name, scope: JSON.parse(opts.headers['X-Pi-Gui-Upload-Conversation']),
            legacyOwner: opts.headers['X-Pi-Gui-Owner'] });
          return { ok: true, id: hex + '_' + name, name, kind: 'image', mimeType: 'image/png',
            path: 'C:/fixture/.uploads/' + name, size: opts.body.size };
        }
        return { ok: true, id: hex + '_新附件.txt', name: '新附件.txt', kind: 'text', text: '新正文',
          chars: 3, path: 'C:/fixture/.uploads/new', size: opts.body.size };
      }
      if (!opts.body) {
        const target = new URL(u, 'http://fixture.invalid').searchParams.get('conversationId');
        return { ok: true, sessionId: 's-' + target, locator: locator(target), messages: [{ role: 'user', text: '历史 ' + target }], truncated: false };
      }
      const payload = JSON.parse(opts.body);
      if (payload.command?.type === 'prompt') {
        commands.push(payload);
        if (!holdImageReceipt) acceptPrompt(payload);
      }
      return { ok: true };
      } };
    };
    const settle = async () => { for (let i = 0; i < 14; i++) await new Promise(r => setImmediate(r)); };
    const tray = () => host.querySelector('.rtc-attachment-tray');
    seedRuntimeSnapshot({ backendInstance: 'backend-p2', items: [dormant('RA'), dormant('RB'), dormant('RC'), dormant('RD')] });
    const oldFallbacks = new Set();
    const p2View = createRuntimeConversation({ host, fallback: {
      active: target => oldFallbacks.has(target), snapshot: () => null,
      arm: async () => null, cancel: target => oldFallbacks.delete(target),
    } });

    persist('RA', [hex + '_图纸.png', hex + '_说明.md']);
    rehydrateResponse = () => ({ ok: true, results: [
      { ok: true, serverId: hex + '_图纸.png', name: '图纸.png', size: Buffer.from(TINY_PNG_BASE64, 'base64').length,
        kind: 'image', mimeType: 'image/png', path: 'C:/server/.uploads/x' },
      { ok: true, serverId: hex + '_说明.md', name: '说明.md', size: 20, kind: 'text', text: '# 正文', chars: 4, truncated: false, path: 'C:/server/.uploads/y' },
    ] });
    p2View.show('RA'); await settle();
    ok('P2 冷启动后已上传附件按 serverId 恢复进托盘', tray().querySelectorAll('.att').length === 2);
    ok('P2 恢复请求携带全部 serverId', rehydrateCalls.length === 1 && rehydrateCalls[0].items.length === 2
      && rehydrateCalls[0].items.every(item => typeof item.serverId === 'string'));
    ok('P2 恢复走会话守卫而非 Classic owner 身份', rehydrateCalls[0].scope.conversationId === 'RA'
      && rehydrateCalls[0].scope.workspaceId === 'ws-RA' && rehydrateCalls[0].scope.workspaceEpoch === 'epoch'
      && rehydrateCalls[0].legacyOwner === undefined);
    ok('恢复的图片类型正确，可按需读取预览', !tray().querySelector('[data-file-type="image"] .att-preview').disabled);
    ok('恢复完整时无失败条目', !tray().querySelector('.att.err'));

    persist('RB', [hex + '_存在.md', hex + '_已清理.md']);
    rehydrateResponse = () => ({ ok: true, results: [
      { ok: true, serverId: hex + '_存在.md', name: '存在.md', size: 9, kind: 'text', text: '在', chars: 1, truncated: false, path: 'C:/server/.uploads/z' },
      { ok: false, serverId: hex + '_已清理.md', code: 'upload_unavailable' },
    ] });
    p2View.show('RB'); await settle();
    ok('部分恢复保留完整顺序与失败条目', tray().querySelectorAll('.att').length === 2 && tray().querySelectorAll('.att.err').length === 1);
    ok('部分失败有对应明确提示，并禁止发送不完整的草稿', tray().textContent.includes('附件无法恢复') && btn('发送').disabled);

    persist('RC', [hex + '_全丢.md']);
    rehydrateResponse = () => ({ ok: true, results: [{ ok: false, serverId: hex + '_全丢.md', code: 'upload_unavailable' }] });
    p2View.show('RC'); await settle();
    ok('全部失败时仍可明确移除失效附件，发送保持禁用', tray().querySelectorAll('.att.err').length === 1
      && tray().textContent.includes('请移除后重新添加') && btn('发送').disabled);

    const beforeRD = rehydrateCalls.length;
    p2View.show('RD'); await settle();
    ok('P2 无持久元数据的会话完全不发起恢复请求', rehydrateCalls.length === beforeRD);

    /* 网络层失败（根本没问到服务端）不烧掉恢复机会：下次选择同一会话会重试。
     * 用独立会话 RE，第一次 fetch 抛错，第二次放行。 */
    seedRuntimeSnapshot({ backendInstance: 'backend-p2', items: [dormant('RA'), dormant('RB'), dormant('RC'), dormant('RD'), dormant('RE')] });
    persist('RE', [hex + '_重试.md']);
    let reCalls = 0;
    const baseRehydrate = rehydrateResponse;
    rehydrateResponse = () => { reCalls++; return { ok: true, results: [{ ok: true, serverId: hex + '_重试.md', name: '重试.md', size: 5, kind: 'text', text: '回', chars: 1, truncated: false, path: 'C:/server/.uploads/w' }] }; };
    const realFetch = global.fetch;
    let failOnce = true;
    global.fetch = async (url, opts = {}) => {
      if (String(url).includes('/api/upload/rehydrate') && failOnce) { failOnce = false; throw new Error('socket hang up'); }
      return realFetch(url, opts);
    };
    p2View.show('RE'); await settle();
    ok('网络失败保留待重试附件并明确报告状态', tray().querySelectorAll('.att.err').length === 1
      && tray().textContent.includes('重新进入会话可重试') && btn('发送').disabled);
    p2View.show('RA'); p2View.show('RE'); await settle();
    ok('P2 网络恢复后重新选择会话完成恢复', reCalls >= 1 && tray().querySelectorAll('.att').length === 1 && tray().textContent.includes('重试.md'));
    rehydrateResponse = baseRehydrate;

    const ready = (target, generation = 'one', revision = 1) => ({
      ...dormant(target), owner: owner(target, generation), lifecycle: 'ready', revision,
    });
    const target = 'RF', peer = 'RG', late = 'RH', firstBind = 'RI';
    const unbound = { ...ready(firstBind), nativeSessionId: null, owner: { ...owner(firstBind), sessionId: null } };
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [ready(target), ready(peer), ready(late), unbound] });
    const twelve = Array.from({ length: 12 }, (_, i) => hex + '_批量-' + i + '.txt');
    const imageId = hex + '_待发.png';
    persist(target, [...twelve, imageId]);
    persist(late, [hex + '_迟到.txt']);
    const fixtureResult = ids => ({ ok: true, results: ids.map(({ serverId }) => serverId === imageId
      ? { serverId, ok: true, kind: 'image', name: '待发.png', mimeType: 'image/png',
        size: Buffer.from(TINY_PNG_BASE64, 'base64').length, path: 'C:/fixture/.uploads/image' }
      : { serverId, ok: true, kind: 'text', name: serverId.slice(25), text: '恢复正文',
        chars: 4, size: 12, path: 'C:/fixture/.uploads/text' }) });
    const deferred = [];
    rehydrateResponse = (ids, scope) => new Promise(resolve => deferred.push({ ids, scope, resolve }));
    const typeDraft = text => { input().value = text; input().dispatchEvent(new dom.window.Event('input')); };
    const pressEnter = () => input().dispatchEvent(new dom.window.KeyboardEvent('keydown', {
      key: 'Enter', keyCode: 13, bubbles: true, cancelable: true,
    }));
    p2View.show(target);
    typeDraft('保留这段正文');
    btn('发送').click(); pressEnter(); await settle();
    ok('超过八个附件都先占位，冷恢复延迟时按钮和 Enter 都不能发出正文',
      commands.length === 0 && btn('发送').disabled && tray().querySelectorAll('.att.loading').length === 13);
    p2View.show(peer); typeDraft('另一会话正常发送'); pressEnter(); await settle();
    ok('其他会话正常发送，不继承冷恢复的阻塞或附件',
      commands.length === 1 && commands[0].owner.conversationId === peer && !commands[0].command.images);
    p2View.show(target); p2View.show(target);
    ok('快速切换和重复进入复用同一个正在进行的恢复请求', deferred.length === 1);
    [...tray().querySelectorAll('.att-x')].find(button => button.dataset.attachmentId === 'attachment-restored-' + twelve[0]).click();
    const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new dom.window.File(['新正文'], '新附件.txt', { type: 'text/plain' })] } });
    host.querySelector('.rtc-composer').dispatchEvent(drop);
    await settle();
    ok('恢复中删除和追加只修改目标条目，保留未恢复的记录且仍禁止发送',
      deleted.includes(twelve[0]) && tray().querySelectorAll('.att').length === 13
      && tray().textContent.includes('新附件.txt') && btn('发送').disabled
      && JSON.parse(localStorage.getItem(attachKey(target))).items.length === 13);
    deferred[0].resolve(fixtureResult(deferred[0].ids)); await settle();
    ok('迟到响应不会复活已经删除的条目，剩余原始附件与新增附件都能发送',
      !btn('发送').disabled && !tray().textContent.includes('批量-0.txt') && tray().querySelectorAll('.att').length === 13);
    oldFallbacks.add(target); oldFallbacks.add(peer);
    const originalReadImage = readImage;
    let finishRead;
    readImage = () => new Promise(resolve => { finishRead = resolve; });
    pressEnter(); await settle();
    ok('新发送在图片读取等待前取消本会话旧备用，其他会话备用继续',
      typeof finishRead === 'function' && !oldFallbacks.has(target) && oldFallbacks.has(peer) && commands.length === 1);
    finishRead(await originalReadImage());
    for (let i = 0; commands.length < 2 && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    ok('恢复后原生图片正文及全部文件一次发送，且真正成功后才清除本地草稿',
      commands.length === 2 && commands[1].owner.conversationId === target
      && commands[1].command.images?.[0]?.data === TINY_PNG_BASE64
      && commands[1].command.message.includes('保留这段正文') && commands[1].command.message.includes('新正文')
      && commands[1].command.message.includes('批量-11.txt') && localStorage.getItem(attachKey(target)) === null);

    p2View.show(late); await settle();
    const lateCall = deferred.at(-1), lateSignal = rehydrateCalls.at(-1).signal;
    const restarted = ready(late, 'two', 2);
    observeRuntimeFrame({ type: 'runtime_state', owner: restarted.owner, item: restarted }); await settle();
    const replacement = deferred.at(-1);
    ok('重启后取消旧代恢复请求，并在新 owner 下继续未完成的草稿', lateSignal.aborted && replacement !== lateCall);
    lateCall.resolve({ ok: true, results: [{ ...fixtureResult(lateCall.ids).results[0], name: '旧代不可进入托盘' }] });
    await settle();
    ok('旧代完成响应仍不能解禁发送或覆盖新代占位', btn('发送').disabled && !tray().textContent.includes('旧代不可进入托盘'));
    replacement.resolve(fixtureResult(replacement.ids)); await settle();
    ok('新代完成后才能发送，仍保留正确附件', !btn('发送').disabled && tray().textContent.includes('迟到.txt'));

    p2View.show(firstBind);
    host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
    ok('原生会话首次绑定前，成功上传的附件留在当前草稿内', tray().textContent.includes('新附件.txt')
      && btn('发送').disabled && localStorage.getItem(attachKey(firstBind)) === null);
    ok('没有稳定身份也不属于后端已登记新草稿时，立即提示刷新后需重新添加附件',
      host.querySelector('.rtc-notice').textContent.includes('刷新后需重新添加'));
    const bound = ready(firstBind, 'one', 2);
    observeRuntimeFrame({ type: 'runtime_state', owner: bound.owner, item: bound }); await settle();
    ok('原生身份绑定时立即保存已经上传的附件，无需再编辑草稿', !btn('发送').disabled
      && JSON.parse(localStorage.getItem(attachKey(firstBind))).items[0]?.serverId === hex + '_新附件.txt');
    ok('身份绑定并保存成功后移除降级警告', !host.querySelector('.rtc-notice').textContent.includes('刷新后需重新添加'));

    const handoff = 'RJ';
    persist(handoff, [hex + '_换代.txt']);
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [dormant(handoff)] });
    p2View.show(handoff); await settle();
    const handoffRecord = runtimeStore.get(handoff), handoffCall = deferred.at(-1), handoffSignal = rehydrateCalls.at(-1).signal;
    seedRuntimeSnapshot({ backendInstance: 'attachment-replacement', items: [dormant(handoff)] }); await settle();
    const postHandoff = deferred.at(-1);
    ok('无 owner 后端换代复用草稿记录但重启附件恢复请求',
      runtimeStore.get(handoff) === handoffRecord && handoffSignal.aborted && postHandoff !== handoffCall);
    handoffCall.resolve({ ok: true, results: [{ ...fixtureResult(handoffCall.ids).results[0], name: '换代前不可恢复' }] });
    await settle();
    ok('无 owner 后端换代拒绝旧恢复响应且保持草稿存储', !tray().textContent.includes('换代前不可恢复')
      && JSON.parse(localStorage.getItem(attachKey(handoff))).items[0].serverId === hex + '_换代.txt');
    postHandoff.resolve(fixtureResult(postHandoff.ids)); await settle();
    ok('无 owner 后端换代之后仍可恢复合法附件', tray().textContent.includes('换代.txt') && !tray().querySelector('.att.loading'));

    // BUG-V100-36: F5 recreates the renderer, not the unsubmitted project
    // conversation in the backend. No native Pi owner or session file yet.
    const freshId = '00000000-0000-4000-8000-000000000036';
    const another = '00000000-0000-4000-8000-000000000037';
    const unsubmitted = { ...dormant(freshId), kind: 'project', nativeSessionId: null,
      hasHistory: false, provisional: true, projectDraft: true };
    const sibling = { ...unsubmitted, conversationId: another };
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [unsubmitted, sibling] });
    const storage = dom.window.sessionStorage;
    const freshKeys = () => Object.keys(storage).filter(k => k.includes(freshId));
    const fileId = hex + '_新附件.txt';
    p2View.show(freshId);
    host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
    ok('首发前上传完成就保存本窗口可恢复的收据，不保存正文、路径或文件字节',
      freshKeys().length === 1 && storage.getItem(freshKeys()[0]).includes(fileId)
      && !/新正文|fixture|uploads|data:|blob:/.test(storage.getItem(freshKeys()[0])));
    const beforeReload = rehydrateCalls.length, beforeSend = commands.length;
    p2View.dispose();
    const reload = () => createRuntimeConversation({ host });
    let reopened = reload();
    reopened.show(another); await settle();
    ok('同项目另一个空会话既不展示附件，也不尝试借用原会话收据', tray().hidden && rehydrateCalls.length === beforeReload);
    rehydrateResponse = fixtureResult;
    reopened.show(freshId); await settle();
    ok('刷新后按原未发送会话重新授权恢复，零自动发送',
      tray().textContent.includes('新附件.txt') && rehydrateCalls.length === beforeReload + 1
      && rehydrateCalls.at(-1).scope.conversationId === freshId && commands.length === beforeSend);
    const freshOwner = { ...unsubmitted, owner: owner(freshId), nativeSessionId: 's-' + freshId, lifecycle: 'ready', revision: 2 };
    observeRuntimeFrame({ type: 'runtime_state', owner: freshOwner.owner, item: freshOwner }); await settle();
    ok('首发绑定原生身份后迁移完整附件，保留托盘且不重复上传或恢复',
      freshKeys().length === 0 && JSON.parse(localStorage.getItem(attachKey(freshId))).items[0].serverId === fileId
      && tray().querySelectorAll('.att').length === 1 && rehydrateCalls.length === beforeReload + 1);
    pressEnter(); await settle();
    ok('发送成功后只清理本次附件，刷新不会恢复已发送副本',
      commands.length === beforeSend + 1 && commands.at(-1).owner.conversationId === freshId
      && localStorage.getItem(attachKey(freshId)) === null && freshKeys().length === 0 && tray().hidden);
    reopened.dispose(); reopened = reload(); reopened.show(freshId); await settle();
    ok('再次打开没有已发送附件', tray().hidden && rehydrateCalls.length === beforeReload + 1);
    reopened.show(another); host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
    const deleteCount = deleted.length;
    tray().querySelector('.att-x').click(); await settle(); reopened.dispose();
    reopened = reload(); reopened.show(another); await settle();
    ok('未发送会话移除附件后不再恢复，且原授权撤销一次', tray().hidden && deleted.length === deleteCount + 1);
    // No receipt exists while an upload is unfinished. A reload must not
    // silently send the remaining text or resurrect an old in-flight result.
    const originalUpload = global.fetch;
    let finishUpload;
    global.fetch = (url, opts) => String(url).includes('/api/upload?') && opts.method !== 'DELETE'
      ? new Promise(resolve => { finishUpload = () => resolve(originalUpload(url, opts)); })
      : originalUpload(url, opts);
    host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
    reopened.dispose(); global.fetch = originalUpload;
    reopened = reload(); reopened.show(another); await settle();
    finishUpload(); await settle();
    ok('上传中刷新用可移除占位说明未保存，旧上传不回填，禁止缺附件发送',
      tray().querySelectorAll('.att.err').length === 1 && tray().textContent.includes('未保存') && btn('发送').disabled);
    tray().querySelector('.att-x').click(); await settle();
    ok('未完成附件可移除，不撤销无关文件', tray().hidden && deleted.length === deleteCount + 1);
    const write = dom.window.Storage.prototype.setItem;
    dom.window.Storage.prototype.setItem = function(key, value) {
      if (this === storage) throw new dom.window.DOMException('fixture quota', 'QuotaExceededError');
      return write.call(this, key, value);
    };
    try {
      host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
      ok('窗口存储拒绝时原文件仍在，刷新前告知无法保存',
        tray().textContent.includes('新附件.txt') && host.querySelector('.rtc-notice').textContent.includes('刷新前请保留原文件'));
    } finally { dom.window.Storage.prototype.setItem = write; }
    tray().querySelector('.att-x').click(); await settle();
    reopened.dispose();
    for (const key of ['RA', 'RB', 'RC', 'RD', 'RE', target, peer, late, firstBind, handoff]) localStorage.removeItem(attachKey(key));

    seedRuntimeSnapshot({ backendInstance: 'backend', items: [ready(target), ready(peer)] });
    const { createRuntimeFallback } = await import('../public/runtime-fallback.js');
    const { interruptedRuns } = await import('../public/runtime-draft.js');
    const choices = ['a','b','c'].map(id => ({ provider: 'fixture', id, input: ['text'] }));
    holdImageReceipt = true;
    for (const mode of ['accepted', 'edited', 'switch', 'exhausted', 'stop', 'restart', 'early', 'generation', 'generation-chain', 'same-text']) {
      const key = 'retry-' + mode, original = 'original ' + mode, start = commands.length;
      seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...ready(key), kind: 'project' }, ready(peer)] });
      const emit = event => observeRuntimeFrame({ type: 'runtime_event', owner: owner(key),
        eventSequence: runtimeStore.get(key).cursor + 1, event });
      const reject = id => emit({ type: 'response', command: 'prompt', id, success: false,
        generationResult: { requestId: id, outcome: 'failed', hasVisibleOutput: false,
          failure: { class: 'rate_limited', retryable: true, reason: '限流', source: 'pi-prompt-preflight', statusCode: 429 } } });
      let chosen = choices[0], release;
      const fallback = createRuntimeFallback({
        store: runtimeStore, subscribe: onRuntimeChange,
        config: async () => ({ ok: true, config: { fallback: { enabled: true, chain: choices.slice(1) } } }),
        models: { get: () => ({ model: chosen, models: choices, readStatus: 'success' }), refresh: async () => true },
        action: async payload => {
          const { command } = payload;
          if (command.type === 'set_model') {
            chosen = choices.find(m => m.id === command.modelId);
            emit({ type: 'response', command: 'set_model', id: command.id, success: true });
          } else {
            commands.push(payload);
            if (mode === 'early') return new Promise(resolve => { release = () => resolve({ ok: true }); });
          }
          return { ok: true };
        },
      });
      const view = createRuntimeConversation({ host, fallback });
      try {
        view.show(key); await settle(); typeDraft(original);
        host.querySelector('.rtc-composer').dispatchEvent(drop); await settle();
        pressEnter(); await settle();
        assert.equal(commands.length, start + 1);
        const first = commands.at(-1);
        if (mode.startsWith('generation')) {
          const id = first.command.id;
          emit({ type: 'execution_submission', command: 'prompt', id });
          acceptPrompt(first);
          emit({ type: 'agent_start', generationRequestId: id }); await settle();
          emit({ type: 'agent_settled', generationRequestId: id, generationResult: { requestId: id,
            outcome: 'failed', hasVisibleOutput: false, failure: { class: 'rate_limited', retryable: true, statusCode: 429 } } });
        } else reject(first.command.id);
        await settle();
        assert.equal(commands.length, start + 2, mode);
        assert.equal(commands.at(-1).command.__fallbackOwner, first.command.id);
        assert.ok(commands.at(-1).command.message.includes('新正文'));
        if (mode.startsWith('generation')) {
          assert.equal(input().value, '');
          assert.equal(localStorage.getItem(attachKey(key)), null);
          emit({ type: 'execution_submission', command: 'prompt', id: commands.at(-1).command.id, fallbackOf: first.command.id });
          emit({ type: 'agent_start', generationRequestId: commands.at(-1).command.id });
        } else {
          assert.equal(input().value, original);
          assert.ok(localStorage.getItem(attachKey(key)));
        }
        if (mode === 'generation-chain') {
          const retry = commands.at(-1);
          acceptPrompt(retry); await settle();
          const id = retry.command.id;
          emit({ type: 'agent_settled', generationRequestId: id, generationResult: { requestId: id,
            outcome: 'failed', hasVisibleOutput: false, failure: { class: 'rate_limited', retryable: true, statusCode: 429 } } });
          await settle();
          assert.equal(commands.length, start + 3);
          assert.equal(commands.at(-1).command.__fallbackOwner, id);
          emit({ type: 'execution_submission', command: 'prompt', id: commands.at(-1).command.id, fallbackOf: id });
          emit({ type: 'agent_start', generationRequestId: commands.at(-1).command.id });
        }
        if (mode === 'edited') typeDraft('edited during fallback');
        if (mode === 'same-text') { typeDraft('replacement'); typeDraft(original); }
        if (mode === 'switch') { view.show(peer); typeDraft('other conversation'); }
        if (mode === 'restart') seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...ready(key, 'next', 2), kind: 'project' }, ready(peer)] });
        if (mode === 'stop') fallback.observeOperation({ action: 'command', owner: owner(key), command: { type: 'abort' } });
        if (mode === 'exhausted' || mode === 'edited') {
          reject(commands.at(-1).command.id); await settle();
          assert.equal(commands.length, start + 3);
        }
        const last = commands.at(-1);
        if (mode === 'exhausted') reject(last.command.id);
        else {
          acceptPrompt(last);
          if (mode === 'early') { await settle(); assert.equal(input().value, original); release(); }
          await settle();
          emit({ type: 'agent_settled', generationRequestId: last.command.id,
            generationResult: { requestId: last.command.id, outcome: 'success', hasVisibleOutput: true } });
        }
        await settle();
        if (mode === 'switch') { assert.equal(input().value, 'other conversation'); view.show(key); await settle(); }
        const retained = ['stop','restart','exhausted'].includes(mode);
        assert.equal(input().value, retained || mode === 'same-text' ? original : mode === 'edited' ? 'edited during fallback' : '', mode);
        assert.equal(Boolean(localStorage.getItem(attachKey(key))), retained, mode);
        if (!retained) {
          assert.equal(tray().hidden, true);
          assert.doesNotMatch(host.querySelector('.rtc-notice').textContent, /发送未获确认/);
          assert.equal(interruptedRuns(runtimeStore.get(key), 'restart'), null);
        }
        assert.equal(commands.length - start, ['edited','exhausted','generation-chain'].includes(mode) ? 3 : 2);
        ok('备用回执、原文和附件归属 ' + mode, true);
      } finally { view.dispose(); fallback.dispose(); }
    }
    holdImageReceipt = false;
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [ready(target), ready(peer)] });
    const pickerView = createRuntimeConversation({ host, onNotice: () => {} });
    // File selection can emit change without an earlier button click. It must
    // use the visible draft. A dialog already opened in A still belongs to A.
    const picker = host.querySelector('.rtc-composer input[type=file]');
    const selectPng = name => {
      const file = new dom.window.File([Buffer.from(TINY_PNG_BASE64, 'base64')], name, { type: 'image/png' });
      Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
      picker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    };
    pickerView.show(peer); typeDraft('图片是什么？');
    selectPng('photo.png'); await settle();
    ok('直接选择 ASCII PNG 即在当前会话显示就绪预览，只上传到该工作区一次',
      !tray().hidden && tray().querySelector('.att-preview')?.title.includes('photo.png')
      && !tray().querySelector('.att.loading,.att.err') && !btn('发送').disabled
      && pickedImages.length === 1 && pickedImages[0].scope.conversationId === peer
      && pickedImages[0].scope.workspaceId === 'ws-' + peer && pickedImages[0].scope.workspaceEpoch === 'epoch'
      && pickedImages[0].legacyOwner === undefined);
    holdImageReceipt = true;
    const beforeRejected = commands.length;
    pressEnter();
    for (let i = 0; commands.length === beforeRejected && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    await settle();
    const denied = commands.at(-1);
    assert.equal(denied.owner.conversationId, peer);
    assert.equal(input().value, '图片是什么？');
    assert.equal(tray().hidden, false, 'HTTP dispatch alone must not consume an upload');
    const reject = id => observeRuntimeFrame({ type: 'runtime_event', owner: denied.owner,
      eventSequence: runtimeStore.get(peer).cursor + 1, event: { type: 'response', command: 'prompt', id, success: false } });
    reject('another-window'); await settle();
    assert.ok(btn('发送').disabled, 'an unrelated window cannot settle the request');
    reject(denied.command.id); await settle();
    ok('派发后拒绝且无回显时，原文与图片仍可手动重试', !tray().hidden && !btn('发送').disabled
      && input().value === '图片是什么？' && commands.length === beforeRejected + 1);
    holdImageReceipt = false;
    const beforePrompt = commands.length;
    pressEnter();
    for (let i = 0; commands.length === beforePrompt && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
    const last = commands.at(-1);
    ok('已建立会话的原生 prompt 携带准确图像字节而非本地路径，发送成功清空托盘',
      commands.length === beforePrompt + 1 && last.owner.conversationId === peer && last.command.images?.length === 1
      && last.command.images[0].type === 'image' && last.command.images[0].mimeType === 'image/png'
      && last.command.images[0].data === TINY_PNG_BASE64 && last.command.message.includes('图片是什么？')
      && !JSON.stringify(last.command).includes('C:/fixture') && tray().hidden);
    host.querySelector('.rtc-attach').click();
    pickerView.show(target); selectPng('late.png'); await settle();
    ok('选择文件期间切到另一会话，迟到结果仍按打开时归属上传且不出现在新会话',
      tray().hidden && pickedImages.length === 2 && pickedImages[1].scope.conversationId === peer);
    pickerView.show(peer);
    ok('返回原会话才显示迟到图片', !tray().hidden && tray().querySelector('.att-preview')?.title.includes('late.png'));
    host.querySelector('.rtc-attach').click();
    seedRuntimeSnapshot({ backendInstance: 'replacement', items: [{ ...ready(target),
      owner: { ...owner(target), backendInstance: 'replacement' } }] });
    pickerView.show(target); selectPng('retired.png'); await settle();
    ok('选择器原会话已退出 Registry 时丢弃结果，不得转投当前会话', pickedImages.length === 2 && tray().hidden);
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [unsubmitted] });
    pickerView.show(freshId);
    host.querySelector('.rtc-attach').click();
    observeRuntimeFrame({ type: 'runtime_state', owner: freshOwner.owner, item: freshOwner }); await settle();
    selectPng('中文附件🌱.png'); await settle();
    ok('同一草稿在原生选文件期间首次绑定，不静默丢弃中文文件',
      pickedImages.length === 3 && pickedImages.at(-1).name === '中文附件🌱.png'
      && pickedImages.at(-1).scope.conversationId === freshId && !tray().hidden);
    host.querySelector('.rtc-attach').click();
    seedRuntimeSnapshot({ backendInstance: 'next', items: [{ ...freshOwner, owner: { ...freshOwner.owner, backendInstance: 'next' } }] });
    pickerView.show(freshId); selectPng('stale.png'); await settle();
    ok('后端重启即使复用相同稳定身份也不能接收旧选择器文件', pickedImages.length === 3);
    seedRuntimeSnapshot({ backendInstance: 'next', items: [{ ...sibling, independentDraft: true, draftUnavailable: true }] });
    pickerView.show(another);
    const unavailable = host.querySelector('.rtc-attach');
    ok('附件不可用时可访问名称说明禁用原因', unavailable.disabled && unavailable.getAttribute('aria-label').includes('草稿'));
    localStorage.removeItem(attachKey(freshId));
    pickerView.dispose();
    for (const key of [target, peer]) localStorage.removeItem(attachKey(key));
  }

  const pristineId = '00000000-0000-4000-8000-000000000099';
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ conversationId: pristineId, owner: owner(pristineId),
    workspace: workspace(pristineId), lifecycle: 'ready', activity: 'idle', provisional: true, hasHistory: false }] });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner(pristineId), eventSequence: 3,
    event: { type: 'bridge_status', state: 'ready' } });
  const pristineHost = document.createElement('div'); document.body.append(pristineHost);
  let draftHydrations = 0;
  const pristineView = createRuntimeConversation({ host: pristineHost, hydrate: async (target, expectedOwner) => {
    draftHydrations++;
    runtimeStore.history(target, [], expectedOwner, runtimeStore.get(target).cursor);
    refreshRuntimeViews();
  } });
  requests.length = 0; pristineView.show(pristineId); await tick();
  ok('未发送普通草稿不查询尚不存在的子任务分支', !requests.some(request => request.parent?.conversationId === pristineId));
  ok('未发送普通草稿没有子任务加载或读取错误面板', !pristineHost.querySelector('.native-subagent-tasks'));
  ok('就绪空草稿的事件缺口触发受守卫回读而非永久截断提示', draftHydrations === 1
    && runtimeStore.get(pristineId).truncated === false && !pristineHost.querySelector('.rtc-state').textContent.includes('仅显示最近输出'));
  const oldId = '00000000-0000-4000-8000-000000000101';
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ conversationId: oldId, owner: owner(oldId),
    workspace: workspace(oldId), lifecycle: 'ready', activity: 'idle', provisional: false, hasHistory: false }] });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner(oldId), eventSequence: 3,
    event: { type: 'bridge_status', state: 'ready' } });
  pristineView.show(oldId); await tick();
  ok('无正文的旧会话启动缺口也会回读，避免空白截断提示', draftHydrations === 2
    && runtimeStore.get(oldId).truncated === false && !pristineHost.querySelector('.rtc-state').textContent.includes('仅显示最近输出'));

  const longId = '00000000-0000-4000-8000-000000000100';
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ conversationId: longId, owner: owner(longId),
    workspace: workspace(longId), lifecycle: 'ready', activity: 'idle', provisional: false }] });
  runtimeStore.history(longId, [{ role: 'assistant', content: 'a'.repeat(1024 * 1024 + 1) }], owner(longId), 0);
  pristineView.show(longId); await tick();
  ok('已发送的长会话记录截断且不在输入区提示，切入时不重复回读', draftHydrations === 2
    && runtimeStore.get(longId).truncated && !pristineHost.querySelector('.rtc-state').textContent.includes('仅显示最近输出'));
  pristineView.dispose(); pristineHost.remove();

  // Lose the response after Pi admitted the first prompt, then re-open a new
  // project draft with the same browser storage and a durable old identity.
  const draftA = '00000000-0000-4000-8000-000000000102', draftB = '00000000-0000-4000-8000-000000000103';
  const draftWorkspace = workspace(draftA), draftOwner = { ...owner(draftA), workspaceId: draftWorkspace.workspaceId };
  const itemA = { conversationId: draftA, kind: 'project', workspace: draftWorkspace, nativeSessionId: draftOwner.sessionId,
    owner: draftOwner, lifecycle: 'ready', activity: 'idle', provisional: true, projectDraft: true, hasHistory: false, revision: 1 };
  const itemB = { ...itemA, conversationId: draftB, owner: null, nativeSessionId: null, lifecycle: 'dormant' };
  const promoted = { ...itemA, provisional: false, projectDraft: false, revision: 2 };
  const recoveredSnapshot = { ok: true, backendInstance: 'backend', items: [promoted, itemB] };
  const priorFetch = global.fetch, promptTargets = [];
  let loseReply;
  global.fetch = async (url, opts = {}) => {
    if (!opts.body && String(url) === '/api/runtime-sessions') return { ok: true, json: async () => ({ ...recoveredSnapshot }) };
    if (opts.body && String(url) === '/api/runtime-sessions') {
      const body = JSON.parse(opts.body);
      if (body.command?.type === 'prompt') {
        promptTargets.push(body.owner.conversationId);
        return { ok: true, json: () => new Promise(resolve => { loseReply = resolve; }) };
      }
    }
    return priorFetch(url, opts);
  };
  try {
    seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items: [itemA] });
    const hostA = document.createElement('div'); document.body.append(hostA);
    const sender = createRuntimeConversation({ host: hostA });
    sender.show(draftA);
    const draftInput = hostA.querySelector('textarea');
    draftInput.value = 'once only'; draftInput.dispatchEvent(new dom.window.Event('input'));
    const pasteFile = new dom.window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteFile, 'clipboardData', { value: { files: [new dom.window.File(['新正文'], '新附件.txt')] } });
    draftInput.dispatchEvent(pasteFile); await tick();
    ok('首发前正文与附件均在原草稿', hostA.querySelector('.rtc-attachment-tray').textContent.includes('新附件.txt'));
    hostA.querySelector('.rtc-send').click(); await tick();
    ok('首条消息已交给唯一目标且回执仍在飞', JSON.stringify(promptTargets) === JSON.stringify([draftA]));
    sender.dispose();
    loseReply({ ok:false, network:true }); await tick();
    seedRuntimeSnapshot(recoveredSnapshot);
    const { pendingProjectDraftSend } = await import('../public/runtime-draft.js');
    const hostB = document.createElement('div'); document.body.append(hostB);
    const reopened = createRuntimeConversation({ host: hostB });
    reopened.show(draftA);
    await tick();
    ok('旧版首发回执丢失时自动归还原会话草稿和附件', hostB.querySelector('textarea').value === 'once only'
      && hostB.querySelector('.rtc-attachment-tray').textContent.includes('新附件.txt')
      && !hostB.querySelector('.rtc-draft-review') && !pendingProjectDraftSend(itemA));
    reopened.show(draftB);
    await tick();
    ok('新草稿可编辑且没有继承旧首发正文或附件', !hostB.querySelector('textarea').readOnly
      && hostB.querySelector('textarea').value === '' && hostB.querySelector('.rtc-attachment-tray').hidden);
    reopened.show(draftA);
    assert.equal(hostB.querySelector('textarea').value, 'once only');
    assert.deepEqual(promptTargets, [draftA]);
    reopened.dispose();
  } finally {
    global.fetch = priorFetch;
    loseReply?.({ ok: false, network: true });
  }

  {
    const { createRuntimeModels } = await import('../public/runtime-models.js');
    const draftHost = document.createElement('div'); document.body.append(draftHost);
    const draftId = 'model-preview-draft', previewReads = [], previewWrites = [];
    const draftRecord = { conversationId: draftId, owner: null, provisional: true, lifecycle: 'dormant', activity: 'idle', workspace: workspace(draftId) };
    seedRuntimeSnapshot({ ok: true, backendInstance: 'draft-preview', items: [draftRecord] });
    let previewView;
    const previewModels = createRuntimeModels({ request: async payload => { previewWrites.push(payload); return { ok: false }; }, draftRequest: async scope => {
      previewReads.push(scope);
      return { ok: true, scope, models: [{ provider: 'demo', id: 'm1', name: '默认模型', previewThinkingLevels: ['off', 'low'] },
        { provider: 'demo', id: 'm2', name: '用户选择', previewThinkingLevels: ['off', 'high', 'future'] }],
        defaultModel: { provider: 'demo', id: 'm1' }, thinkingLevel: 'low', catalogRevision: 'preview' };
    }, onChange: () => previewView?.draw() });
    const beforePreview = requests.length;
    previewView = createRuntimeConversation({ host: draftHost, models: previewModels });
    previewView.show(draftId); await tick();
    const draftInput = draftHost.querySelector('textarea'); draftInput.value = '保持草稿'; draftInput.dispatchEvent(new dom.window.Event('input')); draftInput.focus();
    ok('新草稿主动准备模型默认偏好且不启动 Runtime', previewReads.length === 1 && previewWrites.length === 0 && requests.length === beforePreview && !runtimeStore.get(draftId).owner);
    ok('新草稿使用同一模型芯片并标注偏好语义', draftHost.querySelector('.rtc-model-trigger .model-chip-text').textContent === '默认模型' && draftHost.querySelector('.rtc-model-trigger').getAttribute('aria-label').includes('偏好'));
    draftHost.querySelector('.rtc-model-trigger').click(); await tick();
    const previewMenu = document.querySelector('#composerPopover');
    ok('草稿在模型弹层原位显示 SDK 推理候选，不启动 Runtime', !previewMenu.hidden && !previewMenu.querySelector('.model-thinking').hidden
      && [...previewMenu.querySelectorAll('[data-level]')].map(item => item.dataset.level).join(',') === 'off,low');
    [...previewMenu.querySelectorAll('.model-rail-item')].find(button => button.textContent.includes('demo')).click();
    const recentBeforePreference = dom.window.localStorage.getItem('pi-gui.recent-models.v1');
    [...previewMenu.querySelectorAll('.ui3-model-item')].find(button => button.textContent.includes('用户选择')).click(); await tick();
    ok('草稿主动选择模型只修改此会话偏好并保留输入', previewModels.get(draftId).model.modelId === 'm2' && draftInput.value === '保持草稿' && previewWrites.length === 0 && requests.length === beforePreview);
    ok('草稿模型偏好未经 Pi 确认前不写入最近使用', dom.window.localStorage.getItem('pi-gui.recent-models.v1') === recentBeforePreference);
    const level = previewMenu.querySelector('[data-level="future"]');
    level.focus(); level.click();
    ok('首发前可点击非预设档位，立即选中且不会等待 Runtime', previewModels.get(draftId).thinkingLevel === 'future'
      && previewMenu.querySelector('[data-level="future"]').getAttribute('aria-checked') === 'true' && !previewWrites.length);
    previewModels.invalidate(); await previewModels.prepareDraft(draftId); await tick();
    ok('目录重读不覆盖用户草稿模型选择', previewModels.get(draftId).model.modelId === 'm2' && draftInput.value === '保持草稿');
    previewView.dispose(); previewModels.dispose(); draftHost.remove();
  }

  {
    const { createRuntimeModels } = await import('../public/runtime-models.js');
    const intentId = 'first-model-intent', intentOwner = owner(intentId);
    const intentHost = document.createElement('div'); document.body.append(intentHost);
    const dormant = { conversationId: intentId, owner: null, provisional: true, lifecycle: 'dormant', activity: 'idle', workspace: workspace(intentId), hasHistory: false };
    const ready = { ...dormant, owner: intentOwner, nativeSessionId: intentOwner.sessionId, lifecycle: 'ready', revision: 2 };
    const native = { model: { provider: 'demo', id: 'a', reasoning: true }, thinkingLevel: 'low' };
    const catalog = ['a', 'b', 'c'].map(id => ({ provider: 'demo', id, reasoning: true }));
    const modelWrites = [], prompts = [];
    let intentView, started = false, rejectModel = true, eventSequence = 0, launches = 0;
    const priorFetch = global.fetch;
    global.fetch = async (url, opts = {}) => ({ json: async () => {
      if (!opts.body) {
        const cid = new URL(String(url), 'http://fixture.invalid').searchParams.get('conversationId');
        return cid ? { ok: true, sessionId: intentOwner.sessionId, locator: locator(intentId), messages: [], truncated: false }
          : { ok: true, backendInstance: 'backend', items: [started ? ready : dormant] };
      }
      const body = JSON.parse(opts.body);
      if (body.action === 'resume') {
        if (++launches === 1) return { ok: false, code: 'tool_guard_unavailable', error: 'fixture-detail' };
        started = true; return { ok: true, owner: intentOwner };
      }
      if (body.command?.type === 'prompt') { prompts.push({ ...body, model: native.model.id }); acceptPrompt(body); return { ok: true }; }
      return { ok: true };
    } });
    const intentModels = createRuntimeModels({ onChange: () => intentView?.draw(), draftRequest: async scope => ({
      ok: true, scope, models: catalog, defaultModel: catalog[0], modelOverride: false,
    }), request: async payload => {
      if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(native)
        : payload.command.type === 'get_available_models' ? { models: catalog } : { levels: ['off', 'low', 'high'] } };
      modelWrites.push(payload);
      if (!rejectModel) native.model = catalog.find(model => model.id === payload.command.modelId);
      queueMicrotask(() => observeRuntimeFrame({ type: 'runtime_event', owner: payload.owner, eventSequence: ++eventSequence,
        event: { type: 'response', id: payload.command.id, command: payload.command.type, success: !rejectModel } }));
      return { ok: true };
    } });
    try {
      seedRuntimeSnapshot({ backendInstance: 'backend', items: [dormant] });
      intentView = createRuntimeConversation({ host: intentHost, models: intentModels, hydrate: async (cid, captured) => {
        runtimeStore.history(cid, [], captured, runtimeStore.get(cid).cursor); refreshRuntimeViews();
      } });
      intentView.show(intentId); await tick();
      await intentModels.setModel(intentId, { providerId: 'demo', modelId: 'b' });
      const composer = intentHost.querySelector('textarea'), send = intentHost.querySelector('.rtc-send');
      composer.value = '保留首次模型意图'; composer.dispatchEvent(new dom.window.Event('input'));
      send.click(); await tick(16);
      const launchNotice = intentHost.querySelector('.rtc-notice').textContent;
      ok('新草稿启动被拒时指向原发送入口，不要求重启不存在的会话或自动重试',
        launches === 1 && !started && !send.disabled && !modelWrites.length && !prompts.length
        && composer.value === '保留首次模型意图' && /未发送/.test(launchNotice) && /再次发送/.test(launchNotice)
        && !/重启|fixture-detail/.test(launchNotice));
      send.click(); await tick(16);
      ok('首发原生模型失败只保留 ready Runtime 与原草稿，绝不发送 prompt', started && modelWrites.length === 1
        && native.model.id === 'a' && prompts.length === 0 && composer.value === '保留首次模型意图');
      send.click(); await tick(16);
      console.log('  first-send failure retry probe ' + JSON.stringify({ modelWrites: modelWrites.length, prompts: prompts.length, nativeModel: native.model.id }));
      ok('ready Runtime 上重试仍确认草稿选中的 B，失败时不以 A 发送', modelWrites.length === 2 && prompts.length === 0
        && composer.value === '保留首次模型意图');
      rejectModel = false;
      send.click(); await tick(16);
      ok('故障解除后仅一次 prompt 使用原生确认的 B 与完整 owner', prompts.length === 1 && prompts[0].model === 'b'
        && JSON.stringify(prompts[0].owner) === JSON.stringify(intentOwner) && composer.value === '');
    } finally {
      intentView?.dispose(); intentModels.dispose(); intentHost.remove(); global.fetch = priorFetch;
    }
  }

  /* ---- P0：多历史会话并行自动恢复、恢复后直接切模型/思考、失败隔离、不抢焦点 ---- */
  {
    const { createRuntimeModels } = await import('../public/runtime-models.js');
    const p0A = 'p0-hist-A', p0B = 'p0-hist-B', p0C = 'p0-hist-C';
    const p0Item = (cid, over = {}) => ({
      conversationId: cid, nativeSessionId: 's-' + cid, workspace: workspace(cid),
      hasHistory: true, owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1, ...over,
    });
    const p0Gates = new Map();
    const p0Gate = key => { let g = p0Gates.get(key); if (!g) { g = {}; g.promise = new Promise(r => { g.open = r; }); p0Gates.set(key, g); } return g; };
    const p0ResumeCalls = [];
    const p0ModelCommands = [];
    const p0SnapshotItems = new Map([[p0A, p0Item(p0A)], [p0B, p0Item(p0B)], [p0C, p0Item(p0C)]]);
    const prevFetch = global.fetch;
    global.fetch = async (url, opts = {}) => ({ json: async () => {
      const u = String(url);
      if (!opts.body) {
        const cid = new URL(u, 'http://fixture.invalid').searchParams.get('conversationId');
        if (cid) return { ok: true, sessionId: 's-' + cid, locator: locator(cid),
          messages: [{ role: 'user', text: '历史-' + cid }, { role: 'assistant', text: '回答-' + cid }], truncated: false };
        return { ok: true, backendInstance: 'backend-p0', items: [...p0SnapshotItems.values()] };
      }
      const body = JSON.parse(opts.body);
      if (body.action === 'resume') {
        p0ResumeCalls.push(body.conversationId);
        if (body.conversationId === p0C) return { ok: false, code: 'runtime_start_failed', error: '启动失败' };
        return p0Gate('resume:' + body.conversationId).promise;
      }
      if (body.action === 'read') {
        if (body.command?.type === 'get_state') return { ok: true, data: {
          model: { provider: 'demo', id: 'm1', name: 'Demo M1', reasoning: true },
          thinkingLevel: 'medium', sessionName: '',
        } };
        if (body.command?.type === 'get_available_models') return { ok: true, data: {
          models: [
            { provider: 'demo', id: 'm1', name: 'Demo M1', reasoning: true },
            { provider: 'demo', id: 'm2', name: 'Demo M2', reasoning: true },
          ],
        } };
        if (body.command?.type === 'get_available_thinking_levels') return { ok: true, data: { levels: ['off', 'low', 'medium', 'high'] } };
        if (body.command?.type === 'get_messages') return { ok: true, data: {
          messages: [{ role: 'user', content: [{ type: 'text', text: '历史-' + body.owner.conversationId }] }],
        } };
      }
      if (body.action === 'command') {
        p0ModelCommands.push(body);
        return { ok: true };
      }
      if (body.action === 'events') return { ok: true, owner: body.owner, cursor: 0, approvals: [], events: [], item: p0SnapshotItems.get(body.owner.conversationId) };
      return { ok: true };
    } });
    try {
      seedRuntimeSnapshot({ ok: true, backendInstance: 'backend-p0', items: [...p0SnapshotItems.values()] });
      let p0View;
      const p0Models = createRuntimeModels({ onChange: cid => { if (p0View?.conversationId === cid) p0View.draw(); } });
      const p0Recovery = createRuntimeRecovery({
        store: runtimeStore, read: runtimeSessionAction,
        readSnapshot: async () => ({ ok: true, backendInstance: 'backend-p0', items: [...p0SnapshotItems.values()] }),
        seed: seedRuntimeSnapshot, observe: observeRuntimeFrame, changed: refreshRuntimeViews,
      });
      const p0Host = document.createElement('div'); document.body.append(p0Host);
      p0View = createRuntimeConversation({ host: p0Host, models: p0Models, hydrate: p0Recovery.one });
      // 打开慢恢复 A，保留草稿并立即切到 B，再切到会失败的 C，再切回 B
      p0View.show(p0A); await tick();
      const p0Input = () => p0Host.querySelector('textarea');
      p0Input().value = 'A 草稿'; p0Input().dispatchEvent(new dom.window.Event('input'));
      p0View.show(p0C); await tick();
      p0Input().value = 'C 草稿'; p0Input().dispatchEvent(new dom.window.Event('input'));
      ok('P0: 恢复失败的 C 保留历史、草稿、轻量失败提示与重试入口且不循环重试',
        p0Host.querySelector('.rtc-output').textContent.includes('历史-' + p0C)
        && p0Input().value === 'C 草稿'
        && p0Host.querySelector('.rtc-notice').textContent.includes('会话恢复失败')
        && !p0Host.querySelector('.rtc-retry-resume').hidden
        && p0ResumeCalls.filter(c => c === p0C).length === 1);
      p0View.show(p0B); await tick();
      ok('P0: 并行触发 A/B/C 自动恢复，慢 A 与失败 C 不阻塞 B',
        p0ResumeCalls.includes(p0A) && p0ResumeCalls.includes(p0B) && p0ResumeCalls.includes(p0C)
        && p0Host.querySelector('.rtc-output').textContent.includes('历史-' + p0B));
      // B 率先恢复就绪 -> 无需发送消息即可直接切换模型和思考等级
      const ownerB = { ...owner(p0B, 'p0'), backendInstance: 'backend-p0', workspaceId: workspace(p0B).workspaceId };
      const readyB = p0Item(p0B, { owner: ownerB, lifecycle: 'ready', revision: 2 });
      p0SnapshotItems.set(p0B, readyB);
      p0Gate('resume:' + p0B).open({ ok: true, conversationId: p0B, owner: ownerB });
      observeRuntimeFrame({ type: 'runtime_state', owner: ownerB, item: readyB });
      await tick(12);
      ok('P0: 历史会话 B 自动恢复就绪后无需发消息即可使用模型与思考控制',
        p0View.conversationId === p0B
        && !p0Host.querySelector('.rtc-model-trigger').disabled
        && p0Models.get(p0B)?.model?.modelId === 'm1'
        && p0Models.get(p0B)?.thinkingLevel === 'medium');
      // 慢 A 后来恢复完成 -> 归属于 A，绝不抢走当前焦点 B
      const ownerA = { ...owner(p0A, 'p0'), backendInstance: 'backend-p0', workspaceId: workspace(p0A).workspaceId };
      const readyA = p0Item(p0A, { owner: ownerA, lifecycle: 'ready', revision: 2 });
      p0SnapshotItems.set(p0A, readyA);
      p0Gate('resume:' + p0A).open({ ok: true, conversationId: p0A, owner: ownerA });
      observeRuntimeFrame({ type: 'runtime_state', owner: ownerA, item: readyA });
      await tick(12);
      ok('P0: 慢恢复 A 异步完成后不抢占当前会话 B 的焦点',
        p0View.conversationId === p0B && p0Host.querySelector('.rtc-output').textContent.includes('历史-' + p0B));
      p0View.show(p0A); await tick(12);
      ok('P0: 切回 A 时已就绪，草稿保留且不重复发起 resume',
        p0Input().value === 'A 草稿' && p0ResumeCalls.filter(c => c === p0A).length === 1
        && !p0Host.querySelector('.rtc-model-trigger').disabled);
      // Func I-6: leave() 和 show(null) 立即停掉底部滚动按钮动画
      observeRuntimeFrame({ type: 'runtime_state', owner: ownerA, item: { ...readyA, activity: 'running', revision: 3 } });
      observeRuntimeFrame({ type: 'runtime_event', owner: ownerA, eventSequence: 1,
        event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
      ok('Func I-6: 真实思考态下底部滚动按钮点亮动画', p0Host.querySelector('.scroll-bottom').dataset.running === 'true');
      p0View.leave();
      await new Promise(r => setTimeout(r, 20));
      ok('Func I-6 / R2-I-2: leave() 后含异步 sync 帧仍保持底部滚动按钮动画关闭', p0Host.querySelector('.scroll-bottom').dataset.running === 'false');
      p0View.show(p0A);
      ok('Func I-6: 重新进入思考中会话恢复底部动画', p0Host.querySelector('.scroll-bottom').dataset.running === 'true');
      p0View.show(null);
      await new Promise(r => setTimeout(r, 20));
      ok('Func I-6 / R2-I-2: show(null) 后含异步 sync 帧仍保持底部滚动按钮动画关闭', p0Host.querySelector('.scroll-bottom').dataset.running === 'false');
      // B-1 / Func I-1: 侧栏在途生命周期动作（如 close 回读）期间切入 dormant 会话不会永久卡死 autoResuming
      const { runRuntimeLifecycleAction } = await import('../public/runtime-resources.js');
      const b1Id = 'p0-b1-close-race';
      const b1Item = p0Item(b1Id);
      p0SnapshotItems.set(b1Id, b1Item);
      seedRuntimeSnapshot({ ok: true, backendInstance: 'backend-p0', items: [...p0SnapshotItems.values()] });
      let releasePriorLifecycle;
      const priorTask = runRuntimeLifecycleAction(b1Id, () => new Promise(r => { releasePriorLifecycle = r; }));
      p0View.show(b1Id); await tick(4);
      releasePriorLifecycle({ ok: true });
      await priorTask;
      const b1Owner = { ...owner(b1Id, 'b1'), backendInstance: 'backend-p0', workspaceId: workspace(b1Id).workspaceId };
      const b1Ready = p0Item(b1Id, { owner: b1Owner, lifecycle: 'ready', revision: 2 });
      p0SnapshotItems.set(b1Id, b1Ready);
      p0Gate('resume:' + b1Id).open({ ok: true, conversationId: b1Id, owner: b1Owner });
      observeRuntimeFrame({ type: 'runtime_state', owner: b1Owner, item: b1Ready });
      await tick(12);
      ok('B-1: 侧栏在途动作结束后自动恢复不卡死且顺利就绪',
        p0Host.querySelector('.rtc-state').textContent === ''
        && runtimeStore.get(b1Id).item.lifecycle === 'ready');
      // Sec I-2 #1: 两段式 ready(sessionId: null) -> ready(sessionId: uuid) 不清空原生历史造成闪白
      const s2Id = 'p0-two-stage';
      p0SnapshotItems.set(s2Id, p0Item(s2Id));
      seedRuntimeSnapshot({ ok: true, backendInstance: 'backend-p0', items: [...p0SnapshotItems.values()] });
      const s2Host = document.createElement('div'); document.body.append(s2Host);
      const s2View = createRuntimeConversation({ host: s2Host }); // no hydrate -> stays needsNativeHistory=true
      s2View.show(s2Id); await tick(6);
      const s2Unbound = { ...owner(s2Id, 's2'), backendInstance: 'backend-p0', workspaceId: workspace(s2Id).workspaceId, sessionId: null };
      const s2Bound = { ...s2Unbound, sessionId: 's-' + s2Id };
      observeRuntimeFrame({ type: 'runtime_state', owner: s2Unbound, item: p0Item(s2Id, { owner: s2Unbound, lifecycle: 'ready', revision: 2 }) });
      observeRuntimeFrame({ type: 'runtime_state', owner: s2Bound, item: p0Item(s2Id, { owner: s2Bound, lifecycle: 'ready', revision: 3 }) });
      await tick(4);
      ok('Sec I-2: 两段式 ready(sessionId:null -> uuid) 绑定期间保留历史正文不闪白',
        s2Host.querySelector('.rtc-output').textContent.includes('历史-' + s2Id));
      // P1: 普通会话 Composer 不渲染「Enter 发送 · Shift+Enter 换行」与「正在读取当前模型支持的思考等级」
      ok('P1: 普通会话输入区不渲染常驻快捷键提示 .rtc-composer-note',
        p0Host.querySelector('.rtc-composer-note') === null
        && !p0Host.querySelector('.rtc-composer').textContent.includes('Enter 发送'));
      const pendingModelHost = document.createElement('div'); document.body.append(pendingModelHost);
      const pendingModelState = { model: null, models: [], thinkingLevel: null, levels: [], readStatus: 'pending', pending: true, notice: '' };
      const pendingModels = {
        get: () => ({ ...pendingModelState, availability: { state: 'pending', levels: [], usable: [], label: '思考同步中…', detail: '正在读取当前模型支持的思考等级' } }),
        refresh: async () => true, setModel: async () => true, setThinking: async () => true,
      };
      const p1View = createRuntimeConversation({ host: pendingModelHost, models: pendingModels });
      p1View.show(p0A); await tick();
      const noticeEl = pendingModelHost.querySelector('.rtc-model-notice');
      ok('P1: 模型思考同步中不在输入区显示「正在读取当前模型支持的思考等级」且节点隐藏无占位',
        noticeEl.textContent === '' && noticeEl.hidden === true
        && !pendingModelHost.querySelector('.rtc-composer').textContent.includes('正在读取当前模型支持的思考等级'));
      pendingModelState.pending = false;
      pendingModelState.readStatus = 'error';
      pendingModelState.notice = '未能确认当前模型，请重试。';
      p1View.draw();
      ok('P1: 真正的模型错误提示仍保留可见',
        noticeEl.hidden === false && noticeEl.textContent.includes('未能确认当前模型'));
      p1View.dispose(); pendingModelHost.remove();
      s2View.dispose(); s2Host.remove();
      p0Models.dispose();
      p0View.dispose();
      p0Host.remove();
    } finally {
      global.fetch = prevFetch;
    }
  }

  // Rejection before launch and an accepted launch awaiting its first native
  // snapshot are separate cases. Neither permits resending a prompt.
  for (const mode of ['temporary', 'persistent', 'edited', 'network', 'bound-first', 'different-native']) {
    const target = global.crypto.randomUUID(), bound = owner(target), reserved = { ...bound, sessionId: null };
    let item = { conversationId: target, kind: 'project', projectDraft: true, provisional: true,
      workspace: workspace(target), hasHistory: false, activity: 'idle', revision: 1,
      lifecycle: 'dormant', owner: null, nativeSessionId: null };
    const text = '请核对首条消息内容和发送次数。\n'.repeat(1400).trim(), requests = [], prior = global.fetch;
    let launches = 0;
    const snapshot = () => ({ ok: true, backendInstance: 'backend', items: [item] });
    global.fetch = async (_, options = {}) => ({ json: async () => {
      if (!options.body) return snapshot();
      const body = JSON.parse(options.body);
      if (body.action === 'resume') {
        launches++;
        if (mode === 'network') return { ok: false, network: true };
        if (mode === 'persistent' || launches === 1 && ['temporary', 'edited'].includes(mode)) {
          return { ok: false, code: 'maintenance' };
        }
        const live = mode === 'temporary' ? bound : reserved;
        item = { ...item, owner: live, lifecycle: 'ready', revision: 2, nativeSessionId: live.sessionId };
        return { ok: true, owner: bound };
      }
      if (body.command?.type === 'prompt') { requests.push(body); acceptPrompt(body); }
      return { ok: true };
    } });
    seedRuntimeSnapshot(snapshot());
    const view = createRuntimeConversation({ host });
    try {
      view.show(target);
      input().value = text; input().dispatchEvent(new dom.window.Event('input'));
      input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      await tick();
      if (mode === 'edited') { input().value = 'new draft'; input().dispatchEvent(new dom.window.Event('input')); }
      if (mode === 'bound-first' || mode === 'different-native') {
        const live = mode === 'bound-first' ? bound : { ...bound, sessionId: 'different' };
        item = { ...item, owner: live, nativeSessionId: live.sessionId, revision: 3 };
        observeRuntimeFrame({ type: 'runtime_state', owner: live, item });
      }
      const deadline = Date.now() + 5000;
      while (runtimeSubmissionPending(target) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(runtimeSubmissionPending(target), false, mode);
      await tick();
      const sent = mode === 'temporary' || mode === 'bound-first';
      assert.equal(launches, ['temporary', 'persistent'].includes(mode) ? 2 : 1, mode);
      assert.deepEqual(requests.map(body => body.command.message), sent ? [text] : [], mode);
      assert.equal(input().value, sent ? '' : mode === 'edited' ? 'new draft' : text);
      if (mode === 'persistent' || mode === 'network') assert.match(host.querySelector('.rtc-notice').textContent, /草稿已保留/);
      ok('长首条只按一次 Enter，启动结果可见且不重发 ' + mode, true);
    } finally { view.dispose(); global.fetch = prior; }
  }

  // Saved search ordinals are only eligible for mixed history after the
  // active runtime independently verifies the same retained messages.
  {
    const { configurePrimaryAgentRouting } = await import('../public/primary-agent-routing.js');
    const { projectPrimaryAgentTimeline } = await import('../public/primary-agent-timeline.js');
    const target = 'mixed-search', who = owner(target), prior = global.fetch;
    const item = { conversationId: target, kind: 'project', workspace: workspace(target), owner: who,
      nativeSessionId: who.sessionId, lifecycle: 'ready', activity: 'idle', hasHistory: true, revision: 1,
      execution: { branchEpoch: 3, startSequence: 0 } };
    const messages = [{ messageId: 'first', userIndex: 0, role: 'user', text: 'before' },
      { messageId: 'last', userIndex: 0, role: 'assistant', text: 'reply' }];
    const local = document.createElement('div'); document.body.append(local);
    let active = messages, reads = 0, mixed;
    const state = { key: 'mixed-search', turns: [{ turnId: 'external', prompt: 'follow up', text: 'verified answer',
      status: 'completed', execution: { agent: 'claude', model: 'model' },
      anchor: { nativeSessionId: who.sessionId, nativeUserCount: 1, afterEntryId: 'last' } }] };
    try {
      seedRuntimeSnapshot({ backendInstance: 'backend', items: [item] });
      configurePrimaryAgentRouting({ snapshot: () => ({ restored: true }), project(container, id, mode, history) {
        if (id === target) projectPrimaryAgentTimeline(container, state, { mode, history });
      } });
      global.fetch = async (_, options = {}) => ({ json: async () => {
        const packet = { ok: true, locator: locator(target), sessionId: who.sessionId, messages, truncated: false };
        if (!options.body) return packet;
        assert.equal(JSON.parse(options.body).action, 'branch-history');
        reads++;
        return { ...packet, owner: who, cursor: 0, branchEpoch: 3, execution: { timeline: [] }, messages: active };
      } });
      mixed = createRuntimeConversation({ host: local });
      await mixed.openHistory(locator(target), { userIndex: 0 });
      await tick();
      ok('具体搜索命中核实分支后同页保留外部问答', reads === 1 &&
        local.querySelector('[data-primary-turn]')?.textContent.includes('verified answer'));
      active = [messages[0], { ...messages[1], text: 'different branch' }];
      await mixed.openHistory(locator(target), { messageId: 'first' });
      await tick();
      ok('搜索命中相同但分支不同的快照不显示当前外部问答', reads === 2 &&
        !local.querySelector('[data-primary-turn]') && local.querySelector('.rtc-output').textContent.includes('reply'));
    } finally { mixed?.dispose(); local.remove(); global.fetch = prior; configurePrimaryAgentRouting(null); }
  }

  // A project draft may already be starting when its composer receives Enter.
  for (const phase of ['starting', 'ready-unbound', 'reading', 'dormant', 'replaced']) {
    const { configurePrimaryAgentRouting } = await import('../public/primary-agent-routing.js');
    const { primaryAgentBindingKey } = await import('../public/primary-agent-chat.js');
    const { createRuntimeModels } = await import('../public/runtime-models.js');
    const target = global.crypto.randomUUID(), bound = owner(target);
    const reserved = { ...bound, sessionId: null };
    const item = { conversationId: target, kind: 'project', projectDraft: true, provisional: true,
      workspace: workspace(target), hasHistory: false, activity: 'idle', revision: 1,
      lifecycle: phase === 'dormant' ? 'dormant' : phase === 'starting' ? 'starting' : 'ready',
      owner: phase === 'dormant' ? null : phase === 'reading' ? bound : reserved,
      nativeSessionId: phase === 'reading' ? bound.sessionId : null };
    const host = document.createElement('div'); document.body.append(host);
    const requests = [], prior = global.fetch, read = Promise.withResolvers(), reply = Promise.withResolvers();
    let view, launches = 0;
    const models = createRuntimeModels({ onChange: () => view?.draw(),
      draftRequest: async scope => ({ ok: true, scope, models: [] }),
      request: async ({ command }) => {
        await read.promise;
        return { ok: true, data: command.type === 'get_state' ? { model: { provider: 'demo', id: 'a' } }
          : command.type === 'get_available_models' ? { models: [] } : { levels: ['off'] } };
      } });
    global.fetch = async (_url, options = {}) => ({ json: async () => {
      if (!options.body) return { ok: true, backendInstance: 'backend', items: [item] };
      const body = JSON.parse(options.body);
      if (body.action === 'resume') { launches++; return { ok: true, owner: reserved }; }
      if (body.command?.type === 'prompt') { requests.push(body); return reply.promise; }
      return { ok: true };
    } });
    try {
      seedRuntimeSnapshot({ backendInstance: 'backend', items: [item] });
      configurePrimaryAgentRouting({
        snapshot(id) {
          const record = runtimeStore.get(id);
          return record && { restored: true, selectionRevision: 0, key: primaryAgentBindingKey({
            conversationId: id, owner: record.owner, branchEpoch: record.branchEpoch,
            workspace: record.item.workspace, current: () => true,
          }) };
        },
        preparePi: async message => ({ message }), project() {},
      });
      view = createRuntimeConversation({ host, models }); view.show(target);
      const editor = host.querySelector('textarea'), send = host.querySelector('.rtc-send');
      const enter = () => editor.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      editor.value = '只发送一次'; editor.dispatchEvent(new dom.window.Event('input'));
      enter(); await tick(); enter();
      const waiting = send.getAttribute('aria-busy') === 'true' && send.disabled && !requests.length
        && !host.querySelector('.rtc-notice').textContent.includes('正在确认上次发送');
      const next = phase === 'replaced' ? owner(target, 'two') : bound;
      observeRuntimeFrame({ type: 'runtime_state', owner: next, item: { ...item, owner: next,
        nativeSessionId: next.sessionId, lifecycle: 'ready', revision: 2 } });
      read.resolve(); await tick();
      if (phase === 'replaced') {
        ok('首发等待绑定时更换代次不沿用旧提交', waiting && !requests.length && !launches && editor.value === '只发送一次');
        continue;
      }
      ok('一次 Enter 在原会话绑定和模型回读后仅派发一次 ' + phase, requests.length === 1
        && requests[0].command.message === '只发送一次' && JSON.stringify(requests[0].owner) === JSON.stringify(bound)
        && launches === Number(phase === 'dormant'));
      enter();
      ok('首发同一草稿重复 Enter 不误报上次发送 ' + phase, waiting && send.disabled
        && !host.querySelector('.rtc-notice').textContent.includes('正在确认上次发送'));
      if (phase === 'reading') reply.resolve({ ok: false, network: true });
      else { acceptPrompt(requests[0]); reply.resolve({ ok: true }); }
      await tick(); view.draw(); await tick();
      ok('首发只在接纳后清稿，结果未知不自动重放 ' + phase, requests.length === 1 && !send.disabled
        && editor.value === (phase === 'reading' ? '只发送一次' : ''));
    } finally {
      configurePrimaryAgentRouting(null);
      read.resolve(); reply.resolve({ ok: false, network: true });
      view?.dispose(); models.dispose(); host.remove(); global.fetch = prior;
    }
  }

  {
    const target = 'handoff-during-send-preflight';
    const dormant = { conversationId: target, owner: null, provisional: true, lifecycle: 'dormant',
      activity: 'idle', workspace: workspace(target), hasHistory: false };
    const replacementOwner = { ...owner(target), backendInstance: 'send-preflight-replacement' };
    const scopedHost = document.createElement('div'); document.body.append(scopedHost);
    let deferPrepare = false, releasePrepare, captured = 0;
    const modelStub = {
      get: () => null, refresh: async () => true,
      prepareDraft: () => deferPrepare ? new Promise(resolve => { releasePrepare = resolve; }) : Promise.resolve(true),
      captureSendIntent() { captured++; return { confirm: async () => true, current: () => true }; },
    };
    const scoped = createRuntimeConversation({ host: scopedHost, models: modelStub });
    ownedViews.add(scoped);
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [dormant] });
    scoped.show(target); await tick();
    const composer = scopedHost.querySelector('textarea');
    composer.value = '换代时仍保留这条草稿';
    composer.dispatchEvent(new dom.window.Event('input'));
    const before = requests.length;
    deferPrepare = true;
    scopedHost.querySelector('.rtc-send').click();
    ok('首发在模型准备期间挂起，尚未捕获拥有者或发请求', typeof releasePrepare === 'function' && captured === 0);
    const launchStatus = () => scopedHost.querySelector('.rtc-composer .rtc-state')?.textContent;
    ok('新会话模型准备的第一个 await 前已有启动反馈，顶部没有状态栏',
      /正在启动/.test(launchStatus()) && !scopedHost.querySelector('.runtime-conversation > .rtc-state'));
    deferPrepare = false;
    seedRuntimeSnapshot({ backendInstance: replacementOwner.backendInstance, items: [
      { ...dormant, owner: replacementOwner, nativeSessionId: replacementOwner.sessionId, lifecycle: 'ready' },
    ] });
    ok('后端换代立即移除旧启动提示，不等待之前的模型请求', !/正在启动/.test(launchStatus()));
    releasePrepare(true); await tick();
    ok('无 transport 变化的后端换代阻止旧发送预检捕获新 owner，草稿仍在',
      captured === 0 && requests.length === before && runtimeStore.get(target).draft === '换代时仍保留这条草稿');
    scoped.dispose(); scopedHost.remove();
  }

  console.log(`Runtime conversation: ${checks}/${checks}`);
  } finally {
    for (const view of ownedViews) { view.element.querySelectorAll('.thinking-dots').forEach(stopThinkingDotsCycle); view.dispose(); }
    dom.window.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
