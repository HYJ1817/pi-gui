/* Unified sidebar and candidate navigation. No real Pi, network or persisted data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const until = async (fn, label) => {
    for (let n = 0; n < 50; n++) { if (fn()) return; await tick(); }
    throw Error('等待超时：' + label);
  };
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/' });
  const projectRow = dom.window.document.createElement('div');
  dom.window.document.querySelector('#projects').append(projectRow);
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.CustomEvent = dom.window.CustomEvent;

  const nav = await import('../public/runtime-nav.js');
  const sessions = await import('../public/sessions.js');
  const { S } = await import('../public/state.js');
  const { observeRuntimeFrame, onRuntimeChange, runtimeStore, seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const { runtimeSessionAction } = await import('../public/api.js');
  const { refreshRuntimeResources } = await import('../public/runtime-resources.js');
  const { createSessionFocus, createSessionSelection } = await import('../public/session-selection.js');
  const [A, B, C, foreign] = ['a', 'b', 'c', 'd'].map(last => '00000000-0000-4000-8000-00000000000' + last);
  const project = { path: '/fixture', name: 'Fixture' };
  const owner = conversationId => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'main',
    workspaceEpoch: 'epoch', conversationId, runtimeId: 'rt-' + conversationId, runtimeGeneration: 'one', sessionId: 'native-' + conversationId });
  const record = (id, day, label, ops = {}) => ({
    kind: 'project', conversationId: id, createdAt: `2026-01-0${day}T00:00:00.000Z`, revision: 1,
    nativeSessionId: owner(id).sessionId, hasHistory: true, title: label, titleRevision: 0,
    workspace: { cwd: project.path, root: project.path, branch: 'main', projectId: 'project', repoId: 'repo', workspaceId: 'main', workspaceEpoch: 'epoch' },
    owner: null, lifecycle: 'dormant', activity: 'idle', attention: false, focused: false, error: null, ...ops,
  });
  const a = record(A, 1, '会话 A'), b = record(B, 2, '会话 B');
  let items = [a, b, record(foreign, 3, '另一个工作区', {
    kind: 'worktree', hasHistory: false, workspace: { ...a.workspace, cwd: '/controlled/leaf', root: '/controlled/leaf', workspaceId: 'leaf' },
  })];
  const native = (item, id) => ({ id, sessionId: item.nativeSessionId, title: item.title, createdAt: item.createdAt,
    updatedAt: Date.parse(item.createdAt), messageCount: 2, archived: false });
  const nativeRows = [{ ...native(a, 'file-a'), updatedAt: Date.parse('2026-01-05') }, native(b, 'file-b')];
  const requests = [], reads = [], shown = [];
  let focusResponses = null;
  global.fetch = async (url, opts = {}) => ({ json: async () => {
    if (!opts.body) {
      reads.push(url);
      if (url === '/api/sessions') return { ok: true, sessions: structuredClone(nativeRows) };
      if (url === '/api/runtime-sessions') return { ok: true, backendInstance: 'backend', items: structuredClone(items) };
      return { ok: false, error: 'unexpected fixture read' };
    }
    const body = JSON.parse(opts.body); requests.push(body);
    if (url === '/api/session-titles/rename') {
      return { ok: true, title: body.title, source: 'manual', revision: body.expectedRevision + 2 };
    }
    if (body.action === 'focus' && focusResponses) return new Promise(resolve => focusResponses.set(body.owner.conversationId, resolve));
    return { ok: true };
  } });

  let focusSettled;
  const syncFocus = createSessionFocus({
    focus: owner => runtimeSessionAction({ action: 'focus', owner }),
    blur: owner => runtimeSessionAction({ action: 'blur', owner }),
  });
  const syncSelected = () => { focusSettled = syncFocus(runtimeStore.get(selection.selected)?.owner ?? null); };
  const selection = createSessionSelection({
    lookup: id => runtimeStore.get(id),
    register: () => { throw Error('opening a known session must not register or start it'); },
    present: ({ id }) => {
      shown.push(id);
      sessions.setSelectedSession(id);
      syncSelected();
    },
  });
  onRuntimeChange(syncSelected);
  sessions.setSessionOpenHandler(session => selection.select(session.conversationId));
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items });
  S.hasProject = true;
  await sessions.renderSidebarSessions(projectRow, project);
  const list = document.querySelector('#pjSessionsBox .pj-sess-list');
  const rows = () => [...list.querySelectorAll('.pj-sess[data-conversation-id]')];
  const ids = () => rows().map(row => row.dataset.conversationId);
  const row = id => rows().find(node => node.dataset.conversationId === id);
  const primary = id => row(id).querySelector('.pj-sess-primary');
  const title = id => row(id).querySelector('.pj-sess-title').textContent;
  const projected = id => sessions.projectSessionRows(nativeRows, project.path).find(item => item.conversationId === id);
  const onlyCurrent = id => rows().filter(row => row.matches('.on,[aria-current]')).length === 1
    && row(id).matches('.on[aria-current="true"]');
  const state = (id, over) => {
    const previous = runtimeStore.get(id).item;
    const item = { ...previous, ...over, revision: previous.revision + 1 };
    items = items.map(entry => entry.conversationId === id ? item : entry);
    observeRuntimeFrame({ type: 'runtime_state', owner: owner(id), item });
  };

  ok('两条会话各显示一次，不混入另一个工作区', ids().length === 2 && ids().includes(A) && ids().includes(B));
  ok('统一列表按创建时间降序，不是 id、插入或最近活动顺序', ids().join(',') === [B, A].join(','));
  ok('已落盘的 dormant 会话保留为可打开的行', [A, B].every(id => projected(id).lifecycle === 'dormant' && primary(id).matches('button:not([disabled])')));
  ok('打开列表只读一次会话列表，不查 Worktree、不发 runtime 动作', reads.length === 1 && reads[0] === '/api/sessions' && requests.length === 0);
  ok('统一列表不重复绘制专用创建、聚合或计数块', !document.querySelector('#pjRuntimeList,.pj-runtime-new,.pj-runtime-results,#pjSessionsBox .runtime-resource-count'));
  const preview = document.createElement('div'); document.body.append(preview);
  const nonGit = { ...nativeRows[0], id: 'not-git', sessionId: 'not-git' };
  sessions.renderProjectPreviewRows(preview, [nonGit], '/not-a-repo', () => {});
  ok('非 Git 项目能列普通历史且不会继承其它项目的会话或旧入口', preview.querySelectorAll('.pj-sess').length === 1
    && preview.querySelector('.pj-sess').dataset.sessionId === nonGit.sessionId && !preview.querySelector('[data-conversation-id],.pj-runtime-new'));

  const openMenu = id => { row(id).querySelector('.pj-sess-menu-trigger').click(); return document.querySelector('#actionMenu'); };
  const menuItem = (menu, text) => [...menu.querySelectorAll('[role="menuitem"]')].find(node => node.querySelector('.action-menu-label')?.textContent === text);
  ok('统一 Runtime 行提供带图标的三点入口', !!row(A).querySelector('.pj-sess-menu-trigger svg'));
  const menu = openMenu(A);
  ok('统一菜单中的 AI 生成标题和重命名都可用', ['AI 生成标题', '重命名'].every(text => menuItem(menu, text)?.disabled === false));
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ok('Escape 关闭 Runtime 标题菜单', !document.querySelector('#actionMenu'));
  const beginRename = () => {
    menuItem(openMenu(A), '重命名').click();
    return row(A).querySelector('.pj-sess-input');
  };
  const rename = async (input, value) => {
    input.value = value;
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await until(() => !row(A).querySelector('.pj-sess-input'), '改名完成');
  };
  const input = beginRename();
  ok('Runtime 行内改名聚焦、保留当前标题并全选', input?.value === a.title && document.activeElement === input
    && input.selectionStart === 0 && input.selectionEnd === input.value.length);
  await rename(input, '并行会话新标题');
  const renamed = requests[0];
  ok('Runtime 改名走统一服务、带会话 ID 和修订，不传路径', renamed?.scope === 'runtime' && renamed.conversationId === A
    && renamed.title === '并行会话新标题' && renamed.expectedRevision === 0 && !('file' in renamed) && !('path' in renamed) && !('project' in renamed));
  ok('Runtime 改名只发一个写请求，不导航、启动或重排', requests.length === 1 && !renamed.action && !renamed.command
    && shown.length === 0 && ids().join(',') === [B, A].join(','));
  ok('Runtime 改名更新对应行，不改另一行', title(A) === '并行会话新标题' && title(B) === b.title);
  await rename(beginRename(), '并行会话二次改名');
  ok('连续第二次改名使用第一次返回的新修订', requests[1]?.conversationId === A && requests[1].expectedRevision === 2
    && requests[1].title === '并行会话二次改名' && title(A) === requests[1].title);

  requests.length = 0;
  primary(A).click(); await tick();
  ok('dormant 行点击可导航，不发 focus、不 spawn', selection.selected === A && requests.length === 0 && onlyCurrent(A));
  state(B, { owner: owner(B), lifecycle: 'ready', focused: true });
  ok('后台 focused 状态不能替代用户选中', onlyCurrent(A) && requests.length === 0);

  primary(B).click(); await focusSettled;
  ok('切换后只有 B 选中，行位置不变', onlyCurrent(B) && ids().join(',') === [B, A].join(','));
  ok('已选 live 会话由组合根发送一次 focus，带后端完整 owner', requests.length === 1
    && requests[0].action === 'focus' && JSON.stringify(requests[0].owner) === JSON.stringify(owner(B)));
  state(A, { owner: owner(A), lifecycle: 'ready', focused: false, attention: true });
  ok('归并行投影保留完整就绪生命周期', [A, B].every(id => projected(id)?.lifecycle === 'ready'));
  ok('后台完成的未读状态保留且不抢选中项', projected(A).attention === true && onlyCurrent(B) && requests.length === 1);
  primary(A).click(); await focusSettled;
  state(A, { focused: true, attention: false });
  ok('点击正确会话，再由后端回帧清除该会话未读', requests.at(-1).owner.conversationId === A && projected(A).attention === false && onlyCurrent(A));
  state(B, { activity: 'running' });
  ok('运行中的统一行显示双星并保留可访问运行态', row(B).dataset.activity === 'running'
    && row(B).querySelector('.session-orbit')?.children.length === 2 && !row(B).textContent.includes('运行中')
    && primary(B).getAttribute('aria-label').includes('运行中'));
  state(B, { lifecycle: 'error', activity: 'idle' });
  ok('错误状态仍由真实统一行及可访问名称区分', row(B).textContent.includes('错误') && primary(B).getAttribute('aria-label').includes('错误'));

  // Drain the lifecycle count refresh before measuring discovery and text SSE.
  // Neither should read a second sidebar membership list.
  await refreshRuntimeResources();
  const readsBefore = reads.length, requestsBefore = requests.length;
  const c = record(C, 3, '新会话 C', { hasHistory: false, provisional: true, owner: owner(C), lifecycle: 'ready' });
  ok('注册前没有虚构的新会话行', !row(C));
  items.push(c);
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items });
  ok('共享快照里的新会话立即出现在统一列表', ids().join(',') === [C, B, A].join(','));
  ok('临时草稿可返回且明确尚未发送', primary(C).matches('button:not([disabled])')
    && row(C).textContent.includes('未发送') && row(C).title.includes('首次发送'));
  const delta = eventSequence => observeRuntimeFrame({ type: 'runtime_event', owner: owner(A), eventSequence,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '.' } } });
  primary(A).focus();
  for (let n = 1; n <= 50; n++) delta(n);
  await tick();
  ok('50 次文本 SSE 不创建重复归属读取或资源动作', reads.length === readsBefore && requests.length === requestsBefore);
  ok('文本 SSE 不替换当前焦点按钮', document.activeElement === primary(A));
  state(A, { activity: 'running' });
  ok('影响侧栏的后台状态重画后保留同行键盘焦点', document.activeElement === primary(A));
  const outside = document.querySelector('#input'); outside.focus();
  delta(51);
  state(A, { activity: 'idle' });
  ok('后台状态和文本 SSE 都不从输入框抢焦点', document.activeElement === outside);

  // Only the composition root may select a candidate or synchronize resource focus.
  requests.length = 0;
  await nav.focusRuntimeById(B);
  ok('未装配桥接不激活会话或后台资源', onlyCurrent(A) && requests.length === 0);
  const candidates = [];
  nav.setRuntimeFocusHandler(id => { candidates.push(id); return selection.select(id); });
  await nav.focusRuntimeById(B, { isCurrent: () => false });
  ok('陈旧候选入口不调用选择器，也不发送后台 focus', candidates.length === 0 && onlyCurrent(A) && requests.length === 0);

  focusResponses = new Map();
  primary(B).click();
  await until(() => focusResponses.has(B), 'B 的资源焦点请求');
  const pending = focusSettled;
  const openedCandidate = nav.focusRuntimeById(C);
  ok('有效候选立即导航，不等待旧资源焦点回执', candidates.join(',') === C && onlyCurrent(C) && requests.length === 1);
  assert.equal(await openedCandidate, true);
  focusResponses.get(B)({ ok: false, code: 'stale_runtime' });
  await until(() => focusResponses.has(C), 'C 的资源焦点请求');
  focusResponses.get(C)({ ok: true });
  await pending;
  ok('迟到的旧 focus 拒绝不改变选中，资源侧按完整 owner 收敛到最新会话', onlyCurrent(C)
    && requests.length === 2 && requests.every(req => req.action === 'focus')
    && JSON.stringify(requests[1].owner) === JSON.stringify(owner(C)));
  ok('普通行与候选导航都没有隐式 prompt、abort 或 start', requests.every(req => req.action === 'focus' && !req.command));
  state(C, { provisional: false });
  ok('首次发送提升后原行移除临时草稿提示且保持选中', !row(C).textContent.includes('未发送') && onlyCurrent(C));
  const old = record('legacy', 6, '新会话', { unstartedProjectSession: true, hasHistory: false, titleRevision: 0 });
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items: [...items, old] });
  const recovery = () => sessions.projectSessionRows(nativeRows, project.path).find(item => item.conversationId === old.conversationId);
  ok('无历史旧记录默认收起，展开后仍可选中同一条记录',
    recovery()?.withoutHistory === true && !row(old.conversationId) && Boolean(list.querySelector('.pj-sess-no-history')));
  list.querySelector('.pj-sess-no-history').click();
  ok('无历史旧记录可通过侧栏展开', Boolean(primary(old.conversationId)));
  ok('原生列表证明有会话时继续显示在普通组',
    sessions.projectSessionRows([...nativeRows, { id: 'legacy-native-row', sessionId: old.nativeSessionId }], project.path)
      .find(item => item.conversationId === old.conversationId)?.withoutHistory === false);
  runtimeStore.get(old.conversationId).draft = 'retained legacy draft';
  ok('旧记录含待发送草稿时可从普通组返回', recovery()?.withoutHistory === false);

  // A project can stay mounted throughout draft → first send → background
  // close. Its last native scan predates the new file. Re-read that project
  // once on retirement, including if only a reconnect snapshot saw the close.
  focusResponses = null;
  await selection.select(A);
  state(C, { hasHistory: true });
  const beforeClose = reads.filter(url => url === '/api/sessions').length;
  nativeRows.push(native(c, 'file-c'));
  const closeItem = id => {
    const item = { ...runtimeStore.get(id).item, lifecycle: 'dormant', owner: null,
      revision: runtimeStore.get(id).item.revision + 1 };
    items = items.map(entry => entry.conversationId === id ? item : entry);
    return item;
  };
  const closed = closeItem(C);
  observeRuntimeFrame({ type: 'runtime_closed', backendInstance: 'backend', conversationId: C, owner: owner(C), item: closed });
  await tick(); await tick();
  ok('同一项目关闭新落盘的后台会话后，按原生扫描保留唯一可打开行',
    onlyCurrent(A) && ids().filter(id => id === C).length === 1 && primary(C).matches('button:enabled')
      && reads.filter(url => url === '/api/sessions').length === beforeClose + 1);
  state(C, { owner: owner(C), lifecycle: 'ready' });
  nativeRows.pop();
  closeItem(C);
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items });
  await tick(); await tick();
  ok('断线只收到关闭快照时重新核实归属，已删除的历史不会被旧投影复活', !row(C) && onlyCurrent(A));
  const verifiedReads = reads.length;
  seedRuntimeSnapshot({ ok: true, backendInstance: 'backend', items });
  await tick();
  ok('相同休眠快照不重复扫描', reads.length === verifiedReads);
  const children = Array.from({ length: 7 }, (_, n) => record(crypto.randomUUID(), 8, '新会话', {
    kind: 'subagent', hasHistory: n === 0, nativeSessionId: n === 1 ? null : crypto.randomUUID(),
  }));
  const sameTitle = record(crypto.randomUUID(), 7, '新会话', { hasHistory: false, nativeSessionId: null });
  const otherProject = record(crypto.randomUUID(), 7, '无关项目', {
    kind: 'subagent', workspace: { ...a.workspace, cwd: '/elsewhere' }, nativeSessionId: a.nativeSessionId,
  });
  const staleScan = [...nativeRows, native(children[0], 'child-file'), native(children[4], 'unbound-child-file')];
  const projection = () => sessions.projectSessionRows(staleScan, project.path);
  const verifyChildren = () => {
    const ordinary = projection();
    return ordinary.some(item => item.conversationId === A) && ordinary.some(item => item.conversationId === B)
      && ordinary.some(item => item.conversationId === sameTitle.conversationId)
      && !ordinary.some(item => item.id === 'child-file' || item.id === 'unbound-child-file'
        || children.some(child => child.conversationId === item.conversationId));
  };
  const snapshot = { ok: true, backendInstance: 'backend', items: [...items, sameTitle, ...children, otherProject] };
  seedRuntimeSnapshot(snapshot);
  await tick();
  ok('7 个子代理和过期的原生扫描都不占普通会话位置，保留同名无历史普通行及跨项目同 UUID 行', verifyChildren());
  ok('任务详情仍可按身份取回全部子代理，旧导航意图不能切到子代理或顶掉主会话',
    children.every(child => runtimeStore.get(child.conversationId)) && !selection.select(children[0].conversationId) && selection.selected === A);
  sessions.renderProjectPreviewRows(preview, staleScan, project.path, () => {});
  ok('非当前项目预览不重列子代理且普通主会话可操作',
    preview.querySelector('[data-conversation-id="' + A + '"] .pj-sess-primary') && !preview.querySelector('[data-session-id="' + children[0].nativeSessionId + '"]')
    && !children.some(child => preview.querySelector('[data-conversation-id="' + child.conversationId + '"]')));
  seedRuntimeSnapshot({ ...snapshot, backendInstance: 'restarted', items: snapshot.items.map(item => ({ ...item, owner: null, lifecycle: 'dormant' })) });
  ok('刷新并跨后端恢复仍按持久身份区分子代理和空白普通会话', verifyChildren());
  console.log(`Runtime nav: ${checks}/${checks}`);
  dom.window.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
