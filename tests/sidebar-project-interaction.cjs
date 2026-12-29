/* 侧栏项目 / 会话交互专项（jsdom + 链接后的真实前端模块）。
 *
 * 覆盖三件事：
 *   1. 项目标题只展开 / 收起会话 —— 点名称、文件夹图标、箭头、空白都同一语义；
 *      不切项目、不碰对话、不影响正在跑的任务；空项目、读取失败、迟到响应都有路。
 *   2. 搜索图标是 toggle：第一次打开并聚焦，第二次真正关闭（清关键词、
 *      取消 debounce、作废在途请求、恢复列表、焦点还给入口），再开是干净的。
 *   3. 每个项目都有加号；加号 / 三点与折叠互不影响。统一运行时合同：
 *      加号只在 /api/runtime-sessions 上发 open-session（独立 Runtime 会话，
 *      不发 Classic new_session）；非当前项目的加号同样直接开会话，
 *      **不切换工作区** —— Runtime 会话不与 Classic cwd 绑定，激活会把
 *      当前聊天清掉。
 *
 * 全部 fixture 都是假的路径与假的会话，不读真实项目、不碰真实 Pi。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

let passed = 0;
let failed = 0;
async function check(name, run) {
  try {
    await run();
    passed++;
    console.log(' ok ' + name);
  } catch (e) {
    failed++;
    console.error(' FAIL ' + name + ': ' + e.message);
  }
}
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const pub = path.resolve(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://localhost:7788',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const d = w.document;
  const $ = (id) => d.getElementById(id);
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class { constructor() { w.fixtureEvents = this; setImmediate(() => this.onopen?.()); } close() {} };

  const A = 'C:\\fixture-project-a';
  const B = 'C:\\fixture-project-b';
  const C = 'C:\\fixture-project-c-empty';
  const D = 'C:\\fixture-project-d-failing';
  const LONG = 'C:\\fixture-project-with-a-very-long-name-that-must-not-push-actions-out';
  const session = (id, title, current = false) => ({
    id, sessionId: 'sid-' + id, title, current, archived: false, messageCount: 2, updatedAt: 1,
  });
  const fixtureSessions = {
    [A]: [session('a1', 'A 的会话', true)],
    [B]: [session('b1', 'B 的会话')],
    [C]: [],
    [D]: [session('d1', 'D 的会话')],
    [LONG]: [session('l1', '长名称项目的会话')],
  };
  const projects = () => [
    { path: A, name: '项目 A' },
    { path: B, name: '项目 B' },
    { path: C, name: '空项目 C' },
    { path: D, name: '读取失败 D' },
    { path: LONG, name: '这是一个很长很长很长很长很长很长很长很长的项目名称' },
  ];

  let active = A;
  const activations = [];
  const commands = [];
  const runtimePosts = [];
  const searchCalls = [];
  let failPreviewOnce = false;
  let holdPreviewPath = null;
  let heldPreview = null;
  let holdSearch = false;
  let heldSearch = null;
  let hideLong = false;
  let manifestMissing = false;
  let unsupportedConfig = false;
  let nativeHistoryUnsupported = false;
  let openFailure = null;
  let registerRuntimeRows = false;
  let holdRuntimePost = false;
  let heldRuntimePost = null;
  const runtimeItems = [];
  let runtimeBackend = 'fixture-backend';

  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://localhost');
    if (u.pathname === '/api/status') return json({ ok: true, cwd: active, hasProject: true });
    if (u.pathname === '/api/project-config' && unsupportedConfig) {
      return json({ ok: true, hasProject: true, config: { thinking: null, instructions: '', ignore: [], commands: [] },
        configReadIssue: 'secure_files_unsupported', warnings: ['当前平台不支持安全读取项目配置，已使用默认值。请在 Windows 端管理项目设置。'] });
    }
    if (u.pathname === '/api/projects' && (!opts.method || opts.method === 'GET')) {
      if (manifestMissing) return json({ ok: true, active: '', items: [], manifestMissing: true });
      return json({ ok: true, active, items: projects().filter((p) => !(hideLong && p.path === LONG)) });
    }
    if (u.pathname === '/api/projects/activate') {
      const body = JSON.parse(opts.body);
      activations.push(body.path);
      active = body.path;
      return json({ ok: true, cwd: body.path });
    }
    if (u.pathname === '/api/sessions') {
      const project = u.searchParams.get('project') || active;
      if (nativeHistoryUnsupported) return json({ ok: true, hasProject: true, sessions: [], nativeHistoryIssue: 'secure_files_unsupported' });
      if (project === holdPreviewPath) {
        holdPreviewPath = null;
        return new Promise((resolve) => { heldPreview = () => resolve(json({ ok: true, hasProject: true, sessions: fixtureSessions[project] })); });
      }
      if (project === D && failPreviewOnce) {
        failPreviewOnce = false;
        return { ok: true, status: 200, json: async () => { throw new Error('fixture read failure'); } };
      }
      return json({ ok: true, hasProject: true, sessions: fixtureSessions[project] || [] });
    }
    if (u.pathname === '/api/sessions/search') {
      searchCalls.push({ q: u.searchParams.get('q'), scope: u.searchParams.get('scope') });
      if (nativeHistoryUnsupported) return json({ ok: true, nativeHistoryIssue: 'secure_files_unsupported', results: [] });
      if (holdSearch) {
        holdSearch = false;
        return new Promise((resolve) => {
          heldSearch = () => resolve(json({
            ok: true,
            results: [{ id: 'b1', title: 'B 的会话', updatedAt: 1, matchCount: 1, messageCount: 2, matches: [{ type: 'title', snippet: 'B 的会话' }] }],
          }));
        });
      }
      return json({
        ok: true,
        results: [{ id: 'b1', title: 'B 的会话', updatedAt: 1, matchCount: 1, messageCount: 2, matches: [{ type: 'title', snippet: 'B 的会话' }] }],
      });
    }
    if (u.pathname === '/api/runtime-sessions') {
      if (opts.body) {
        const post = JSON.parse(opts.body);
        runtimePosts.push(post);
        const conversationId = 'fixture-conv-' + runtimePosts.length;
        if (post.action === 'open-session' && openFailure) return json(openFailure);
        if (post.action === 'open-session' && registerRuntimeRows) {
          if (holdRuntimePost) {
            holdRuntimePost = false;
            await new Promise(resolve => { heldRuntimePost = resolve; });
          }
          runtimeItems.push({ conversationId, kind: 'project', title: '真实注册 fixture',
            workspace: { cwd: post.args.project, projectId: 'fixture-project', workspaceId: conversationId, workspaceEpoch: 'one' },
            lifecycle: 'closed', activity: 'idle', provisional: true, hasHistory: false,
            createdAt: new Date(Date.now() + runtimeItems.length).toISOString(), revision: 1, titleRevision: 0 });
        }
        return json({ ok: true, conversationId });
      }
      return json({ ok: true, backendInstance: runtimeBackend, items: runtimeItems, liveCount: 0, totalCount: 0 });
    }
    if (u.pathname === '/api/command') {
      commands.push(JSON.parse(opts.body));
      return json({ ok: true });
    }
    if (u.pathname === '/api/git/status') return json({ ok: true, isRepo: false, files: [] });
    return json({ ok: true });
  };

  w.piGuiDesktop = undefined;
  const api = w.eval(bundle(path.join(pub, 'app.js')).code);
  await tick();
  w.S.hasProject = true;
  w.S.bridgeState = 'ready';
  w.S.restoring = false;
  w.applyProjectState();
  await w.loadProjects();
  await tick(80);
  await w.refreshSidebarSessions();
  await tick(80);

  const rows = () => [...d.querySelectorAll('#projects .project')];
  const rowOf = (p) => rows().find((r) => r.dataset.projectPath === p) || null;
  const selectOf = (p) => rowOf(p)?.querySelector('.pj-select') || null;
  const chevOf = (p) => rowOf(p)?.querySelector('.pj-chev') || null;
  const plusOf = (p) => rowOf(p)?.querySelector('.pj-header-action') || null;
  const boxOf = (p) => rowOf(p)?.nextElementSibling || null;
  const click = (node) => node.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  const activeBox = () => $('pjSessionsBox');

  await check('B-3: 会话提示区分未知计数、确定零条和多条消息', async () => {
    const original = fixtureSessions[A][0].messageCount;
    try {
      for (const count of [undefined, null, -1, 1.5, 0, 7]) {
        fixtureSessions[A][0].messageCount = count;
        await w.refreshSidebarSessions(); await tick(30);
        const row = activeBox().querySelector('.pj-sess');
        assert.ok(row);
        if (Number.isSafeInteger(count) && count >= 0) assert.match(row.title, new RegExp(`^${count} 条消息`));
        else { assert.match(row.title, /消息数未知/); assert.doesNotMatch(row.title, /0 条消息|undefined/); }
      }
    } finally { fixtureSessions[A][0].messageCount = original; await w.refreshSidebarSessions(); }
  });

  await check('B-3: Runtime 缺少计数时保持未知，合并原生历史后显示真实消息数', async () => {
    const item = { conversationId: '10f4a233-efbb-41dc-a51b-3220d1c19502', kind: 'project', title: 'Runtime count', lifecycle: 'closed',
      owner: null, activity: 'idle', nativeSessionId: 'count-native', hasHistory: false, revision: 1,
      createdAt: new Date().toISOString(), workspace: { cwd: A, projectId: 'p', workspaceId: 'count', workspaceEpoch: 'one' } };
    try {
      w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: [item] });
      await w.refreshSidebarSessions(); await tick(30);
      const find = () => activeBox().querySelector(`[data-conversation-id="${item.conversationId}"]`);
      assert.match(find().title, /消息数未知/);
      fixtureSessions[A].push({ ...session('count-file', 'Count'), sessionId: item.nativeSessionId, messageCount: 9 });
      await w.refreshSidebarSessions(); await tick(30);
      assert.match(find().title, /^9 条消息/);
    } finally {
      fixtureSessions[A] = fixtureSessions[A].filter(row => row.id !== 'count-file');
      w.observeRuntimeFrame({ type: 'runtime_draft_discarded', backendInstance: runtimeBackend, conversationId: item.conversationId });
      w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: runtimeItems });
      await w.refreshSidebarSessions();
    }
  });

  await check('目录切换期间、失败和迟到响应均不能误提交父目录', async () => {
    const original = w.fetch;
    const waits = new Map();
    w.fetch = (url, options) => {
      const u = new URL(url, w.location.href);
      if (u.pathname !== '/api/fs') return original(url, options);
      const name = u.searchParams.get('path');
      if (!name) return Promise.resolve(json({ ok: true, path: A, dirs: [{ name: 'B', path: B }, { name: 'C', path: C }] }));
      return new Promise(resolve => waits.set(name, data => resolve(json(data))));
    };
    try {
      $('btnAddProject').click(); await tick();
      const confirm = d.querySelector('#modalCard .primary');
      const selected = d.querySelector('#modalCard .selected-path');
      const children = d.querySelectorAll('#modalCard .dir-item');
      assert.equal(confirm.disabled, false);
      children[0].click();
      assert.equal(confirm.disabled, true, '加载子目录时不能提交父目录');
      waits.get(B)({ ok: false, error: 'read failed' }); await tick();
      assert.equal(confirm.disabled, true);
      assert.ok(!selected.textContent.includes(A));
      children[0].click(); children[1].click();
      waits.get(C)({ ok: true, path: C, dirs: [] }); await tick();
      waits.get(B)({ ok: true, path: B, dirs: [] }); await tick();
      assert.ok(selected.textContent.includes(C));
      assert.equal(confirm.disabled, false);
    } finally {
      w.fetch = original;
      d.querySelector('#modalCard .modal-actions button')?.click();
    }
  });

  await check('BUG-V100-02: 真正的项目切换失败只在环境未就绪时引导检查，保留具体失败', async () => {
    const originalRun = w.S.bridgeRun;
    const switchToB = async result => {
      openFailure = result;
      const before = runtimePosts.length;
      const previous = d.querySelectorAll('.ui4-feedback-toast').length;
      click(rowOf(B).querySelector('.pj-row-menu-trigger'));
      const entry = [...d.querySelectorAll('[role="menuitem"]')].find(n => n.textContent.includes('切换到此项目'));
      assert.ok(entry, 'missing project-switch menu item');
      click(entry); await tick(100);
      assert.ok(runtimePosts.length > before);
      assert.equal(runtimePosts.at(-1)?.action, 'open-session');
      assert.equal(runtimePosts.at(-1)?.args?.project, B);
      const notifications = d.querySelectorAll('.ui4-feedback-toast');
      assert.ok(notifications.length > previous);
      return notifications[notifications.length - 1];
    };
    try {
      w.S.bridgeRun = 'fixture-setup'; // isolate warning deduplication from startup
      w.S.bridgeState = 'environment-required';
      const warning = await switchToB({ ok: false, code: 'session_unavailable' });
      assert.match(warning.textContent, /环境.*未就绪/);
      assert.match(warning.querySelector('.ui4-feedback-toast-action').textContent, /环境与依赖/);
      const specific = await switchToB({ ok: false, code: 'stale_workspace', error: '项目已变更。' });
      assert.match(specific.textContent, /项目已变更/);
      assert.doesNotMatch(specific.textContent, /环境与依赖/);
      w.S.bridgeState = 'ready';
      w.S.bridgeRun = 'fixture-ready';
      const ready = await switchToB({ ok: false, code: 'session_unavailable' });
      assert.match(ready.textContent, /会话未能打开/);
      assert.doesNotMatch(ready.textContent, /环境与依赖/);
      assert.equal(activations.length, 0);
      assert.equal(active, A);
    } finally { openFailure = null; w.S.bridgeState = 'ready'; w.S.bridgeRun = originalRun; }
  });

  await check('BUG-V100-04: 项目配置平台警告跟随界面语言', async () => {
    unsupportedConfig = true;
    const card = $('modalCard');
    try {
      for (const [locale, pattern] of [['zh-CN', /当前平台.*项目配置.*Windows/],
        ['en', /platform.*project configuration.*Windows/i]]) {
        w.setUiLanguage(locale);
        await w.openProjectSettings();
        assert.match(card.textContent, pattern);
        if (locale === 'en') assert.doesNotMatch(card.textContent, /当前平台.*项目配置/);
        w.closeModal();
      }
    } finally {
      unsupportedConfig = false; w.setUiLanguage('zh-CN'); w.closeModal();
    }
  });

  await check('每个项目行都有加号与三点，标题区域只有一个语义按钮', () => {
    const all = rows();
    assert.equal(all.length, 5);
    for (const row of all) {
      assert.equal(row.querySelectorAll('.pj-header-action').length, 1, 'missing new action');
      assert.equal(row.querySelectorAll('.pj-row-menu-trigger').length, 1, 'missing menu trigger');
      const select = row.querySelector('.pj-select');
      assert.ok(select, 'missing title trigger');
      assert.equal(select.tagName, 'BUTTON');
      assert.equal(select.querySelectorAll('button').length, 0, 'nested interactive control');
      assert.equal(select.getAttribute('aria-expanded'), row.classList.contains('active') ? 'true' : 'false');
      assert.match(select.getAttribute('aria-label'), /展开或收起会话/);
      assert.equal(select.querySelector('.pj-chev').getAttribute('aria-hidden'), 'true');
      assert.equal(select.querySelector('.pj-chev').tagName, 'SPAN');
      assert.equal(row.children.length, 3, 'title + new + menu expected at row level');
      assert.equal(row.children[1], row.querySelector('.pj-header-action'));
      assert.equal(row.children[2], row.querySelector('.pj-row-menu-trigger'));
    }
  });

  await check('折叠立即隔离列表焦点，搜索展开不等待动画，也不重建行', () => {
    const box = activeBox(), trigger = selectOf(A), child = box.querySelector('button:not(:disabled)');
    assert.ok(child); child.focus(); assert.equal(d.activeElement, child);
    click(trigger);
    assert.equal(box.hidden, true); assert.equal(box.hasAttribute('inert'), true);
    assert.equal(d.activeElement, trigger); assert.equal(box.classList.contains('pj-disclosure-motion'), true);
    assert.equal(w.expandSidebarSessions(), true);
    assert.equal(box.hidden, false); assert.equal(box.hasAttribute('inert'), false);
    assert.equal(box.classList.contains('pj-disclosure-motion'), false); assert.ok(box.contains(child));
  });

  await check('名称 / 文件夹图标 / 箭头 / 标题空白：点任意一处都只切换同一项目的展开', async () => {
    const gen = w.S.workspaceGeneration;
    const activationCount = activations.length;
    const commandCount = commands.length;
    const titleBefore = $('title').textContent;
    const box = activeBox();
    const targets = [
      () => selectOf(A).querySelector('.pj-icon'),
      () => chevOf(A),
      () => selectOf(A).querySelector('.pj-name'),
      () => selectOf(A).querySelector('.pj-body'),
    ];
    for (const target of targets) {
      const wasHidden = box.hidden;
      click(target());
      await tick(20);
      assert.equal(box.hidden, !wasHidden, 'click did not toggle exactly once');
      assert.equal(selectOf(A).getAttribute('aria-expanded'), String(!box.hidden));
    }
    assert.equal(selectOf(A).getAttribute('aria-expanded'), 'true');
    assert.equal(activations.length, activationCount, 'title click activated a project');
    assert.equal(commands.length, commandCount, 'title click sent a command');
    assert.equal(w.S.workspaceGeneration, gen);
    assert.equal($('title').textContent, titleBefore);
  });

  await check('点当前项目标题不会折叠其它项目，也不改当前会话 / 工作区', async () => {
    const before = activeBox().hidden;
    const previewBefore = boxOf(B).hidden;
    click(selectOf(A));
    await tick(20);
    assert.equal(activeBox().hidden, !before);
    assert.equal(boxOf(B).hidden, previewBefore);
    assert.equal(w.S.cwd, A);
    assert.equal(activations.length, 0);
    click(selectOf(A));
    await tick(20);
  });

  await check('后台任务运行中点标题只折叠，不中断任务', async () => {
    w.setStreaming(true);
    const before = activeBox().hidden;
    click(selectOf(A));
    await tick(20);
    assert.equal(activeBox().hidden, !before);
    assert.equal(w.S.streaming, true);
    assert.equal(commands.filter((c) => c.type === 'abort' || c.type === 'switch_session' || c.type === 'new_session').length, 0);
    click(selectOf(A));
    w.setStreaming(false);
    await tick(20);
  });

  await check('非当前项目标题：展开自己的会话，不切工作区、不动当前列表与对话', async () => {
    const gen = w.S.workspaceGeneration;
    const title = $('title').textContent;
    assert.equal(boxOf(B).hidden, true);
    click(selectOf(B));
    await tick(120);
    assert.equal(boxOf(B).hidden, false);
    assert.equal(selectOf(B).getAttribute('aria-expanded'), 'true');
    assert.match(boxOf(B).textContent, /B 的会话/);
    assert.equal(boxOf(B).querySelectorAll('[aria-current]').length, 0, 'preview marked a session current');
    assert.equal(activations.length, 0);
    assert.equal(w.S.workspaceGeneration, gen);
    assert.equal($('title').textContent, title);
    assert.equal(activeBox().hidden, false, 'current project list moved');
  });

  await check('多个项目可以同时展开，当前项目标记与展开状态互相独立', async () => {
    click(selectOf(C));
    await tick(60);
    assert.equal(boxOf(C).hidden, false);
    assert.equal(boxOf(B).hidden, false);
    assert.equal(activeBox().hidden, false);
    assert.equal(rowOf(A).classList.contains('active'), true);
    assert.equal(rowOf(B).querySelector('[aria-current]'), null);
  });

  await check('空项目展开显示空态，而不是什么都看不到', async () => {
    assert.match(boxOf(C).textContent, /还没有会话/);
  });

  await check('折叠状态在项目列表重画后保留（按路径记住，不只当前项目）', async () => {
    click(selectOf(B));
    await tick(20);
    assert.equal(boxOf(B).hidden, true);
    w.renderProjects();
    await tick(80);
    assert.equal(boxOf(B).hidden, true);
    assert.equal(selectOf(B).getAttribute('aria-expanded'), 'false');
    assert.equal(rowOf(A).querySelector('.pj-select').getAttribute('aria-expanded'), 'true');
    click(selectOf(B));
    await tick(80);
    assert.equal(boxOf(B).hidden, false);
  });

  await check('迟到的预览响应不能覆盖重画后的项目状态', async () => {
    assert.equal(boxOf(LONG).hidden, true, 'long-name project should start collapsed');
    holdPreviewPath = LONG;
    click(selectOf(LONG));
    await tick(20);
    assert.equal(boxOf(LONG).hidden, false, 'preview did not open');
    assert.ok(heldPreview, 'preview request was not held');
    /* 项目从列表里消失再回来：它不再有旧的展开记录，新行应当是收起的，
     * 旧请求即使回来也只能落在已经脱离文档的旧节点上。 */
    hideLong = true;
    await w.loadProjects();
    await tick(80);
    hideLong = false;
    await w.loadProjects();
    await tick(80);
    assert.equal(boxOf(LONG).hidden, true, 'rebuilt project should start collapsed');
    heldPreview();
    heldPreview = null;
    await tick(80);
    assert.equal(boxOf(LONG).hidden, true, 'late response expanded the stale row');
    assert.equal(boxOf(LONG).querySelectorAll('.pj-sess').length, 0, 'late response painted into the new row');
  });

  await check('读取失败给出错误与重试，重试后恢复自己的会话', async () => {
    failPreviewOnce = true;
    click(selectOf(D));
    await tick(100);
    assert.match(boxOf(D).textContent, /读取会话失败/);
    const retry = boxOf(D).querySelector('.pj-sess-retry');
    assert.ok(retry, 'no retry path');
    click(retry);
    await tick(100);
    assert.doesNotMatch(boxOf(D).textContent, /读取会话失败/);
    assert.match(boxOf(D).textContent, /D 的会话/);

    // Retiring a newly saved background conversation invalidates its project
    // scan. A later row repaint must not resurrect yesterday's list on failure.
    const rows = paths => w.document.dispatchEvent(new w.CustomEvent('pi-gui:session-rows',
      { detail: { refreshProjects: paths } }));
    failPreviewOnce = true;
    rows([D]);
    await tick(80);
    rows([]);
    assert.match(boxOf(D).textContent, /读取会话失败/);
    click(boxOf(D).querySelector('.pj-sess-retry'));
    await tick(80);
    assert.match(boxOf(D).textContent, /D 的会话/);
    click(selectOf(D));
    fixtureSessions[D].push(session('d2', '已关闭的后台会话'));
    rows([D]);
    assert.equal(boxOf(D).hidden, true);
    click(selectOf(D));
    await tick(80);
    assert.match(boxOf(D).textContent, /已关闭的后台会话/);
    assert.doesNotMatch(boxOf(B).textContent, /已关闭的后台会话/);
  });

  await check('加号不触发折叠；当前项目的加号打开独立 Runtime 会话（open-session，不走 Classic new_session）', async () => {
    const before = activeBox().hidden;
    const commandCount = commands.length;
    const postCount = runtimePosts.length;
    click(plusOf(A));
    await tick(40);
    assert.equal(activeBox().hidden, before);
    /* 统一运行时：普通新对话是独立 Runtime 会话，只在 /api/runtime-sessions
     * 上发 open-session（project 路径 + requestId），绝不向 Classic 桥发
     * new_session —— 那会把新会话绑死在唯一的 Classic 工作区上。 */
    assert.equal(runtimePosts.length, postCount + 1);
    const post = runtimePosts.at(-1);
    assert.equal(post.action, 'open-session');
    assert.equal(post.args?.project, A);
    assert.equal(typeof post.args?.requestId, 'string');
    assert.equal(post.args?.session, undefined);
    assert.equal(post.args?.readOnly, true, 'opening a draft must not start Pi');
    assert.equal(post.args?.reuseDraft, true, 'repeated entry points must resolve one project draft');
    assert.equal(commands.length, commandCount, 'plus leaked a Classic new_session');
  });

  await check('三点只开菜单，不折叠、不切项目、不发命令', async () => {
    const before = activeBox().hidden;
    const gen = w.S.workspaceGeneration;
    const count = commands.length;
    click(rowOf(A).querySelector('.pj-row-menu-trigger'));
    await tick(20);
    assert.ok(d.getElementById('actionMenu'), 'menu did not open');
    assert.equal(activeBox().hidden, before);
    assert.equal(w.S.workspaceGeneration, gen);
    assert.equal(commands.length, count);
    w.closeActionMenu?.();
  });

  await check('会话列表刷新后，所有项目的加号仍在（当前项目不会丢入口）', async () => {
    await w.refreshSidebarSessions();
    await tick(80);
    w.renderProjects();
    await tick(80);
    for (const p of [A, B, C, D, LONG]) assert.ok(plusOf(p), 'missing plus after refresh: ' + p);
    assert.equal(d.querySelectorAll('#projects .pj-header-action').length, 5);
  });

  await check('非当前项目的加号：直接在该项目开独立会话，不切换工作区、不重启桥', async () => {
    /* 统一运行时的工作区纪律与普通会话的独立性是同一件事的两面：
     * Runtime 会话不与 Classic cwd 绑定，所以点 B 的加号**绝不能**激活 B
     * （激活 = Classic 桥重启、当前聊天被清掉）。会话直接在 B 的目录里
     * 独立起来，当前项目与正在跑的工作完全不受影响。 */
    const beforeActivations = activations.length;
    const beforeCommands = commands.length;
    const beforePosts = runtimePosts.length;
    const boxBefore = boxOf(B).hidden;
    click(plusOf(B));
    await tick(160);
    assert.equal(boxOf(B).hidden, boxBefore, 'plus must not toggle the project group');
    assert.equal(activations.length, beforeActivations, 'plus must not activate the other project');
    assert.equal(active, A, 'active project moved');
    assert.equal(commands.length, beforeCommands, 'plus leaked a Classic command');
    assert.equal(runtimePosts.length, beforePosts + 1);
    const post = runtimePosts.at(-1);
    assert.equal(post.action, 'open-session');
    assert.equal(post.args?.project, B, 'session must be created in the clicked project, not the active one');
    assert.equal(rowOf(A)?.classList.contains('active'), true, 'A lost its active row');
  });

  await check('加号 / 三点位于行尾，长项目名有截断容器', () => {
    const row = rowOf(LONG);
    assert.ok(row);
    const select = selectOf(LONG);
    const name = select.querySelector('.pj-name');
    assert.equal(name.textContent, '这是一个很长很长很长很长很长很长很长很长的项目名称');
    assert.ok(select.querySelector('.pj-body'), 'name has no flexible container');
    const css = fs.readFileSync(path.join(pub, 'styles.css'), 'utf8');
    assert.match(css, /\.pj-name\{[^}]*text-overflow:ellipsis/);
    assert.match(css, /\.pj-select\{[^}]*min-width:0/);
    const shell = fs.readFileSync(path.join(pub, 'app-shell.css'), 'utf8');
    assert.match(shell, /\.pj-header-action\s*\{[^}]*flex:\s*0 0 22px/);
  });

  await check('搜索第一次点击：展开侧栏 / 分组 / 当前会话，聚焦输入框，图标进入选中态', async () => {
    $('btnSidebarCollapse').click(); // 先收起侧栏，验证搜索会把它展开
    assert.equal($('projectSidebar').hidden, true);
    click($('navSearch'));
    await tick(80);
    assert.equal($('projectSidebar').hidden, false);
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'true');
    assert.equal($('navSearch').classList.contains('is-active'), true);
    assert.equal($('btnTopbarSearch').getAttribute('aria-expanded'), 'true');
    assert.equal($('btnTopbarSearch').classList.contains('is-active'), true);
    assert.equal(activeBox().hidden, false);
    const input = activeBox().querySelector('.pj-search-input');
    assert.ok(input);
    assert.equal(d.activeElement, input);
    assert.deepEqual([...activeBox().querySelectorAll('.pj-search-scope')].map((b) => b.textContent), ['活跃', '已归档', '全部']);
  });

  await check('同项目侧栏重绘复用项目、会话和搜索节点并保留搜索焦点与选区', async () => {
    const box = activeBox();
    const projectRow = rowOf(A);
    const sessionRow = box.querySelector('.pj-sess[data-row-key]');
    const input = box.querySelector('.pj-search-input');
    input.value = '草稿查询';
    input.focus();
    input.setSelectionRange(1, 3);
    w.renderProjects();
    await tick(80);
    assert.equal(rowOf(A), projectRow, 'project identity remains stable');
    assert.equal(activeBox(), box, 'same-project session/search owner remains mounted');
    assert.equal(box.querySelector('.pj-sess[data-row-key]'), sessionRow, 'session identity remains stable');
    assert.equal(box.querySelector('.pj-search-input'), input, 'search input is not recreated');
    assert.equal(d.activeElement, input);
    assert.equal(input.value, '草稿查询');
    assert.equal(input.selectionStart, 1);
    assert.equal(input.selectionEnd, 3);
  });

  await check('搜索第二次点击：真正关闭（清空输入、恢复列表、图标复原、焦点返回）', async () => {
    const input = activeBox().querySelector('.pj-search-input');
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    click($('navSearch'));
    await tick(60);
    assert.equal($('projectSidebar').classList.contains('search-open'), false);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'false');
    assert.equal($('navSearch').classList.contains('is-active'), false);
    assert.equal($('btnTopbarSearch').getAttribute('aria-expanded'), 'false');
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
    assert.equal(activeBox().querySelector('.pj-sr'), null);
    assert.equal(d.activeElement, $('navSearch'));
  });

  await check('关闭时取消 debounce：没发出去的搜索不会在关闭后再发', async () => {
    click($('navSearch'));
    await tick(40);
    const input = activeBox().querySelector('.pj-search-input');
    const before = searchCalls.length;
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    click($('navSearch')); // debounce 还没到就关闭
    await tick(400);
    assert.equal(searchCalls.length, before, 'debounced search fired after close');
  });

  await check('D4-1: 仅列出同项目、已核实同一原生历史的休眠 Runtime，不授予 Classic 操作', async () => {
    const item = { conversationId: 'recovered', kind: 'project', title: 'P', lifecycle: 'dormant',
      owner: null, activity: 'idle', nativeSessionId: 'known', hasHistory: true, revision: 1,
      workspace: { cwd: '/fixture/project', projectId: 'p', workspaceId: 'project-p', workspaceEpoch: 'e' } };
    const proof = { conversationId: 'recovered', nativeSessionId: 'known' };
    try {
      w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: [...runtimeItems, item] });
      const rows = (cwd, evidence) => api.projectSessionRows([], cwd, null, evidence);
      assert.equal(rows('/fixture/project', [proof]).length, 1);
      assert.equal(rows('/fixture/project', [proof])[0].nativeListed, false);
      assert.equal(rows('/fixture/Project', [proof]).length, 0);
      assert.equal(rows('/fixture/project', [{ ...proof, nativeSessionId: 'other' }]).length, 0);
      assert.equal(rows('/fixture/project', []).length, 0);
      assert.equal(api.sameProjectPath(A, A.toUpperCase()), true);
      const pending = { item: { ...item, hasHistory: false, unstartedProjectSession: true, titleRevision: 0 } };
      assert.equal(api.belongsToWithoutHistory(pending), true);
      assert.equal(api.markPendingRun({ ...pending, owner: { conversationId: item.conversationId,
        runtimeId: 'old-run', backendInstance: 'old', runtimeGeneration: 1 } }, 'review before sending'), true);
      assert.equal(api.belongsToWithoutHistory(pending), false);
      api.settlePendingRun({ ...pending, owner: { conversationId: item.conversationId,
        runtimeId: 'old-run', backendInstance: 'old', runtimeGeneration: 1 } });
      assert.equal(api.belongsToWithoutHistory(pending), true);
    } finally { w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: runtimeItems }); }
  });

  await check('BUG-V100-07: 不把不支持的原生历史读取误报成没有会话或没有匹配', async () => {
    nativeHistoryUnsupported = true;
    try {
      await w.refreshSidebarSessions();
      await tick(80);
      assert.match(activeBox().textContent, /当前平台.*原生历史/);
      assert.doesNotMatch(activeBox().textContent, /还没有会话/);
      click($('navSearch')); await tick(40);
      const input = activeBox().querySelector('.pj-search-input');
      input.value = '原生历史'; input.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick(360);
      assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'search');
      assert.match(activeBox().textContent, /当前平台.*原生历史/);
      assert.doesNotMatch(activeBox().textContent, /没有找到相关会话/);
      w.setUiLanguage('en');
      click($('navSearch'));
      await w.refreshSidebarSessions();
      await tick(80);
      assert.match(activeBox().textContent, /platform.*native session history.*Windows/i);
      assert.doesNotMatch(activeBox().textContent, /当前平台.*原生历史/);
      click($('navSearch')); await tick(40);
      const englishSearch = activeBox().querySelector('.pj-search-input');
      englishSearch.value = 'native history'; englishSearch.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick(360);
      assert.match(activeBox().textContent, /platform.*native session history.*Windows/i);
      assert.doesNotMatch(activeBox().textContent, /当前平台.*原生历史/);
    } finally {
      nativeHistoryUnsupported = false;
      w.setUiLanguage('zh-CN');
      if ($('navSearch').getAttribute('aria-expanded') === 'true') click($('navSearch'));
      await w.refreshSidebarSessions(); await tick(80);
    }
  });

  await check('有结果时关闭恢复到普通列表；迟到结果不能覆盖', async () => {
    click($('navSearch'));
    await tick(40);
    let input = activeBox().querySelector('.pj-search-input');
    input.value = 'B 的会话';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(320);
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'search');
    assert.match(activeBox().textContent, /B 的会话/);
    click($('navSearch'));
    await tick(60);
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
    assert.equal(activeBox().querySelector('.pj-search-input').value, '');
    assert.equal(activeBox().querySelector('.pj-sr'), null);

    // 在途请求：关闭后回来也不许把结果画回列表
    click($('navSearch'));
    await tick(40);
    holdSearch = true;
    input = activeBox().querySelector('.pj-search-input');
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(320);
    assert.ok(heldSearch, 'search request was not held');
    click($('navSearch'));
    await tick(40);
    const list = activeBox().querySelector('.pj-sess-list');
    heldSearch();
    heldSearch = null;
    await tick(80);
    assert.equal(list.dataset.view, 'list');
    assert.equal(list.querySelector('.pj-sr'), null);
  });

  await check('关闭搜索会复位范围：已归档 / 全部不会留到下一次打开', async () => {
    for (const scopeId of ['archived', 'all']) {
      click($('navSearch'));
      await tick(60);
      let scope = activeBox().querySelector(`.pj-search-scope[data-scope="${scopeId}"]`);
      click(scope);
      await tick(20);
      assert.equal(scope.classList.contains('on'), true);
      assert.equal(scope.getAttribute('aria-pressed'), 'true');

      let input = activeBox().querySelector('.pj-search-input');
      input.value = 'B 的会话';
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick(320);
      assert.equal(searchCalls.at(-1).scope, scopeId, 'scope was not applied to the request');
      assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'search');

      click($('navSearch'));
      await tick(60);
      assert.equal($('projectSidebar').classList.contains('search-open'), false);
      assert.equal(activeBox().querySelector('.pj-search-scope.on').textContent, '活跃', 'close did not reset the scope');

      click($('navSearch'));
      await tick(60);
      input = activeBox().querySelector('.pj-search-input');
      assert.equal(input.value, '');
      assert.equal(d.activeElement, input);
      assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
      assert.equal(activeBox().querySelector('.pj-search-scope.on').textContent, '活跃');
      assert.equal(activeBox().querySelector('.pj-search-scope[data-scope="archived"]').getAttribute('aria-pressed'), 'false');
      assert.equal(activeBox().querySelector('.pj-search-scope[data-scope="all"]').getAttribute('aria-pressed'), 'false');

      /* 重新打开后的新请求也必须回到默认范围，不是只把按钮画回活跃。 */
      input.value = 'B 的会话';
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick(320);
      assert.equal(searchCalls.at(-1).scope, 'active', 'reopened search reused the old scope');

      click($('navSearch'));
      await tick(40);
    }
  });

  await check('收起整个「项目」分组会真正关闭搜索，下一次点击直接打开', async () => {
    click($('navSearch'));
    await tick(60);
    const group = $('groupHead').closest('.rail-group');
    assert.equal(group.classList.contains('open'), true);
    const input = activeBox().querySelector('.pj-search-input');

    /* 先换到非默认范围，再挂起一个请求：折叠分组必须走完整关闭路径，
     * 范围复位、在途响应作废、图标复原都要一起发生。 */
    click(activeBox().querySelector('.pj-search-scope[data-scope="archived"]'));
    await tick(20);
    holdSearch = true;
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(320);
    assert.ok(heldSearch, 'search request was not held');

    $('groupHead').focus();
    click($('groupHead'));
    await tick(60);
    assert.equal(group.classList.contains('open'), false);
    assert.equal($('groupHead').getAttribute('aria-expanded'), 'false');
    assert.equal(d.activeElement, $('groupHead'), 'focus was left inside the hidden group');
    assert.equal($('projectSidebar').classList.contains('search-open'), false);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'false');
    assert.equal($('navSearch').classList.contains('is-active'), false);
    assert.equal($('btnTopbarSearch').getAttribute('aria-expanded'), 'false');
    assert.equal($('btnTopbarSearch').classList.contains('is-active'), false);
    assert.equal(input.value, '');
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
    assert.equal(activeBox().querySelector('.pj-search-scope.on').textContent, '活跃');

    heldSearch();
    heldSearch = null;
    await tick(80);
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
    assert.equal(activeBox().querySelector('.pj-sr'), null);

    /* 下一次点击必须直接重新打开，而不是先关掉一个看不见的旧搜索。 */
    click($('navSearch'));
    await tick(60);
    assert.equal(group.classList.contains('open'), true);
    assert.equal($('groupHead').getAttribute('aria-expanded'), 'true');
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'true');
    assert.equal(d.activeElement, activeBox().querySelector('.pj-search-input'));
    assert.equal(activeBox().querySelector('.pj-search-scope.on').textContent, '活跃');
    click($('navSearch'));
    await tick(40);
  });

  await check('收起整个侧栏也会关闭搜索，展开后下一次点击直接打开', async () => {
    click($('navSearch'));
    await tick(60);
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    const before = searchCalls.length;
    const input = activeBox().querySelector('.pj-search-input');
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));

    $('btnSidebarCollapse').click();
    await tick(320);
    assert.equal($('projectSidebar').hidden, true);
    assert.equal($('projectSidebar').classList.contains('search-open'), false);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'false');
    assert.equal($('btnTopbarSearch').getAttribute('aria-expanded'), 'false');
    assert.equal(input.value, '');
    assert.equal(searchCalls.length, before, 'debounced search fired after sidebar collapse');
    assert.equal(d.activeElement, $('btnSidebarExpand'));

    $('btnSidebarExpand').click();
    await tick(40);
    click($('navSearch'));
    await tick(60);
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal($('groupHead').closest('.rail-group').classList.contains('open'), true);
    assert.equal(d.activeElement, activeBox().querySelector('.pj-search-input'));
    assert.equal(activeBox().querySelector('.pj-search-scope.on').textContent, '活跃');
    click($('navSearch'));
    await tick(40);
  });

  await check('Escape 关闭搜索并归还焦点；有内容时先清空，再按一次关闭', async () => {
    click($('navSearch'));
    await tick(60);
    const input = activeBox().querySelector('.pj-search-input');
    input.value = 'abc';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick(20);
    assert.equal(input.value, '', 'first Escape should clear the query');
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal(activeBox().querySelector('.pj-sess-list').dataset.view, 'list');
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await tick(40);
    assert.equal($('projectSidebar').classList.contains('search-open'), false);
    assert.equal(d.activeElement, $('navSearch'));
  });

  await check('明确要求打开搜索的入口只开不关，并聚焦输入框', async () => {
    click($('navSearch'));
    await tick(40);
    const input = activeBox().querySelector('.pj-search-input');
    input.blur();
    assert.notEqual(d.activeElement, input);
    w.openSessionSearch(); // 命令 / 菜单用的 open-only 入口
    await tick(20);
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal(d.activeElement, input, 'open-only entry did not focus');
  });

  await check('侧栏与顶栏两个搜索入口状态一致，且都能关闭', async () => {
    click($('btnTopbarSearch'));
    await tick(60);
    assert.equal($('projectSidebar').classList.contains('search-open'), false);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'false');
    assert.equal($('btnTopbarSearch').getAttribute('aria-expanded'), 'false');
    assert.equal(d.activeElement, $('btnTopbarSearch'));

    click($('btnTopbarSearch'));
    await tick(60);
    assert.equal($('projectSidebar').classList.contains('search-open'), true);
    assert.equal($('navSearch').getAttribute('aria-expanded'), 'true');
    assert.equal(d.activeElement, activeBox().querySelector('.pj-search-input'));
    click($('navSearch'));
    await tick(40);
  });

  await check('空关键词搜索不显示结果视图，直接回到普通列表', async () => {
    click($('navSearch'));
    await tick(40);
    const input = activeBox().querySelector('.pj-search-input');
    input.value = 'a';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(60);
    // 1 个字符：提示再输入，不发请求（视图标记仍是搜索态，但没有结果行）
    assert.equal(activeBox().querySelectorAll('.pj-sr').length, 0);
    assert.match(activeBox().textContent, /再输入至少 2 个字符/);
    const before = searchCalls.length;
    await tick(300);
    assert.equal(searchCalls.length, before, 'one-character query was sent');
    click($('navSearch'));
    await tick(40);
  });

  await check('清空搜索恢复原普通会话节点且解除加载语义', async () => {
    const before = activeBox().querySelector('.pj-sess');
    click($('navSearch'));
    const input = activeBox().querySelector('.pj-search-input');
    input.value = 'identity';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.equal(activeBox().querySelector('.pj-sess-list').getAttribute('aria-busy'), 'true');
    click($('navSearch'));
    assert.equal(activeBox().querySelector('.pj-sess'), before, 'normal rows survive a temporary search view');
    assert.notEqual(activeBox().querySelector('.pj-sess-list').getAttribute('aria-busy'), 'true');
  });

  await check('显式新会话事务播放新增和补位，普通后台刷新不重播', async () => {
    const animations = [];
    w.Element.prototype.animate = function (frames, options) {
      const animation = { element: this, frames, options, cancel() { this.cancelled = true; } };
      animations.push(animation); return animation;
    };
    w.HTMLElement.prototype.getBoundingClientRect = function () {
      if (!this.matches('.pj-sess')) return { left: 0, top: 0, width: 0, height: 0 };
      return { left: 20, top: [...this.parentElement.children].indexOf(this) * 28, width: 220, height: 28 };
    };
    const before = activeBox().querySelector('.pj-sess');
    await w.withSidebarSessionMotion({ path: active }, () => {
      fixtureSessions[active].unshift(session('motion-new', '动效新增 fixture'));
      return w.refreshSidebarSessions();
    });
    assert.ok(animations.some(item => item.element.dataset.rowKey === 'motion-new'), 'new session has an entry');
    assert.ok(animations.some(item => item.element === before), 'the retained neighbor moves');
    for (const animation of animations) animation.onfinish?.();
    const count = animations.length;
    await w.refreshSidebarSessions();
    assert.equal(animations.length, count, 'ordinary refresh cannot replay entries or movement');
  });

  await check('真实加号注册与后续选中重绘保留同一入场节点至首帧', async () => {
    const animations = [];
    w.Element.prototype.animate = function (frames, options) {
      const animation = { element: this, frames, options, cancel() { this.cancelled = true; } };
      animations.push(animation); return animation;
    };
    registerRuntimeRows = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      click(plusOf(active));
      await tick(0);
      await new Promise(resolve => w.requestAnimationFrame(resolve));
      const key = runtimeItems.at(-1)?.conversationId;
      const entries = animations.filter(item => item.element.dataset.rowKey === key && item.frames[0].opacity === 0);
      assert.equal(entries.length, 1, 'one entry for the actual registered conversation');
      assert.equal(entries[0].cancelled, undefined, 'selection paint must not cancel before first frame');
      assert.equal(entries[0].element.isConnected, true, 'registered row keeps its identity');
      assert.equal(entries[0].element.getAttribute('aria-current'), 'true');
      for (const animation of animations) if (!animation.cancelled) animation.onfinish?.();
    }
  });

  await check('B 项目创建的等待期不授权 A 项目后台列表动画', async () => {
    const animations = [];
    w.Element.prototype.animate = function (frames, options) {
      const animation = { element: this, frames, options, cancel() { this.cancelled = true; } };
      animations.push(animation); return animation;
    };
    const other = active === B ? A : B;
    holdRuntimePost = true;
    click(plusOf(other));
    await tick(0);
    assert.equal(typeof heldRuntimePost, 'function', 'registration response is pending');
    fixtureSessions[active].unshift(session('background-scope', '后台新增 fixture'));
    await w.refreshSidebarSessions();
    assert.equal(animations.filter(item => item.element.dataset.rowKey === 'background-scope').length, 0,
      'another project cannot inherit the outstanding creation intent');
    heldRuntimePost();
    await tick(0);
    for (const animation of animations) if (!animation.cancelled) animation.onfinish?.();
  });

  await check('新对话登记未返回时 Enter 不会发送到仍可见的旧对话', async () => {
    w.showChat();
    w.S.hasProject = true;
    w.S.bridgeState = 'ready';
    w.S.streaming = true;
    w.S.switching = false;
    w.S.submitting = false;
    w.applyProjectState();
    const input = $('input');
    assert.ok(input && !input.disabled);
    input.value = 'old conversation draft sentinel';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.equal($('btnSend').disabled, false, 'old scope may legitimately send before New Chat');
    registerRuntimeRows = true;
    holdRuntimePost = true;
    heldRuntimePost = null;
    const isMessage = command => ['prompt', 'steer', 'follow_up', 'abort'].includes(command.type);
    const before = commands.filter(isMessage).length;
    try {
      click(plusOf(A));
      await tick(0);
      assert.equal(typeof heldRuntimePost, 'function', 'new registration response is held');
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await tick(20);
      assert.equal(commands.filter(isMessage).length, before, 'keyboard shortcuts must not target the old conversation');
      assert.equal(w.S.streaming, true, 'the prior execution continues');
      assert.equal($('btnStop').disabled, false, 'explicit Stop remains available');
      assert.equal(input.value, 'old conversation draft sentinel', 'old draft is untouched during the transition');
      assert.equal($('btnSend').disabled, true, 'send visibly disabled during the transition');
      assert.match(d.querySelector('.ui4-feedback-toast[role="status"]:not([data-leaving="true"])')?.textContent || '', /正在打开新对话/);
      heldRuntimePost();
      heldRuntimePost = null;
      await tick(40);
      const composer = d.querySelector('.rtc-composer textarea');
      assert.ok(composer && composer.value === '', 'new runtime does not inherit Classic text');
      assert.equal(d.activeElement, composer, 'new composer receives focus');
      assert.equal(commands.filter(isMessage).length, before, 'no deferred submission replays');

      // Pending navigation is cancellable, not a de facto session cap. An
      // HTTP receipt after "Stay" may update the list but never moves focus.
      w.showChat();
      holdRuntimePost = true;
      click(plusOf(B));
      await tick(0);
      assert.equal(typeof heldRuntimePost, 'function');
      const stay = [...d.querySelectorAll('.ui4-feedback-toast[role="status"]:not([data-leaving="true"]) button')]
        .find(button => button.textContent === '留在当前对话');
      click(stay);
      assert.equal(d.activeElement, input);
      assert.equal(input.value, 'old conversation draft sentinel');
      assert.equal($('btnSend').disabled, false);
      heldRuntimePost();
      heldRuntimePost = null;
      await tick(40);
      assert.equal(w.workspaceView(), 'chat', 'late registration does not hijack cancelled navigation');
      assert.equal(commands.filter(isMessage).length, before);
    } finally {
      heldRuntimePost?.();
      heldRuntimePost = null;
      registerRuntimeRows = false;
      w.showChat();
      w.S.streaming = false;
      input.value = '';
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick(20);
    }
  });

  await check('首发仍在准入时，新对话不能复用正在发送的项目草稿或阻塞别的项目', async () => {
    const a = 'fixture-pending-draft-a', b = 'fixture-pending-draft-b';
    const draft = (conversationId, cwd) => ({ conversationId, kind: 'project', projectDraft: true, provisional: true,
      workspace: { cwd, projectId: conversationId, workspaceId: 'project-' + conversationId, workspaceEpoch: 'one' },
      owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 });
    const aItem = draft(a, A), bItem = draft(b, B);
    runtimeItems.push(aItem, bItem);
    w.seedRuntimeSnapshot({ ok: true, backendInstance: 'fixture-backend', items: runtimeItems });
    const listed = () => w.projectSessionRows([], A).some(row => row.conversationId === a);
    assert.equal(listed(), false, 'a blank unselected draft has no sidebar row');
    w.runtimeStore.get(a).draft = 'saved input';
    assert.equal(listed(), true, 'a draft with text remains accessible');
    w.runtimeStore.get(a).draft = '';
    const uploadKey = 'pi-gui.attach-draft.v1:runtime:new-project:' +
      ['fixture-backend', a, 'project-' + a, 'one', a].join(':');
    w.sessionStorage.setItem(uploadKey, JSON.stringify({ v: 1, at: Date.now(), items: [], missing: true }));
    assert.equal(listed(), true, 'an interrupted upload alone keeps its draft accessible');
    w.sessionStorage.removeItem(uploadKey);
    assert.equal(listed(), false, 'removing the only attachment leaves an empty slot');
    const lease = w.beginRuntimeSubmission(a);
    assert.ok(lease?.current());
    registerRuntimeRows = true;
    try {
      const before = runtimePosts.length;
      const waiting = () => [...d.querySelectorAll('.ui4-feedback-toast[role="status"]:not([data-leaving="true"])')]
        .filter(node => node.textContent.includes('上一条消息提交后打开新对话'));
      click(plusOf(A));
      assert.equal(waiting().length, 1, 'same-project click announces waiting immediately without a dialog');
      await tick(20);
      assert.equal(runtimePosts.length, before, 'pending send must not race with project draft reuse');
      click(plusOf(B));
      assert.equal(waiting().length, 0, 'cross-project click retires the superseded notice');
      await tick(40);
      assert.deepEqual(runtimePosts.slice(before).map(post => post.args.project), [B]);
      click(plusOf(A));
      const notice = waiting()[0];
      click(plusOf(A));
      assert.deepEqual(waiting(), [notice], 'repeated same-project clicks keep one live announcement');
      await tick(20);
      assert.deepEqual(runtimePosts.slice(before).map(post => post.args.project), [B]);
      // Keep the old conversation, but mark its draft as admitted before the
      // renderer releases the send lease; the New Chat intent must still wait.
      Object.assign(aItem, { projectDraft: false, provisional: false, revision: 2 });
      w.seedRuntimeSnapshot({ ok: true, backendInstance: 'fixture-backend', items: runtimeItems });
      await tick(20);
      assert.equal(runtimePosts.length, before + 1);
      lease.release();
      await tick(40);
      assert.deepEqual(runtimePosts.slice(before).map(post => post.args.project), [B, A]);
      assert.equal(waiting().length, 0, 'successful registration clears feedback');
      assert.equal(w.runtimeStore.get(a).item.projectDraft, false, 'original identity survives new registration');
    } finally {
      lease.release();
      await tick(40);
      registerRuntimeRows = false;
      runtimeItems.splice(0);
    }
  });

  await check('后端换代放行同项目的新对话等待，旧提交回执不再控制导航', async () => {
    const old = 'fixture-retired-project-draft';
    const oldItem = { conversationId: old, kind: 'project', projectDraft: true, provisional: true,
      workspace: { cwd: A, projectId: 'fixture-old', workspaceId: 'project-old', workspaceEpoch: 'one' },
      owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1 };
    runtimeItems.push(oldItem);
    w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: runtimeItems });
    const lease = w.beginRuntimeSubmission(old);
    assert.ok(lease?.current());
    registerRuntimeRows = true;
    try {
      const before = runtimePosts.length;
      click(plusOf(A));
      await tick(20);
      assert.equal(runtimePosts.length, before, 'same backend still owns the waiting submission');
      runtimeBackend = 'fixture-restarted-backend';
      runtimeItems.splice(0);
      w.seedRuntimeSnapshot({ ok: true, backendInstance: runtimeBackend, items: [] });
      await tick(40);
      assert.equal(runtimePosts.length, before + 1, 'epoch replacement wakes old waiter without needing the old receipt');
      assert.equal(runtimePosts.at(-1).args.project, A);
      assert.ok(!w.runtimeStore.get(old));
      click(plusOf(A));
      await tick(40);
      assert.equal(runtimePosts.length, before + 2, 'a new click does not join the stale lease');
      lease.release();
      await tick(40);
      assert.equal(runtimePosts.length, before + 2, 'late finalization does not replay registration');
    } finally {
      lease.release();
      await tick(40);
      registerRuntimeRows = false;
    }
  });

  await check('PR 提示只属于含有效快照证据的 Runtime 会话，独立键盘按钮不切会话', async () => {
    const url = 'https://github.com/example/project/pull/42';
    const opened = [];
    w.piGuiDesktop = { openExternal: async value => { opened.push(value); return { ok: true }; } };
    const root = d.createElement('div');
    const backendInstance = w.runtimeStore.backendInstance() || 'pr-ui-fixture';
    const item = (conversationId, pullRequestUrl) => ({
      conversationId, pullRequestUrl, kind: 'project', title: '会话 ' + conversationId, revision: 10000,
      workspace: { cwd: A, workspaceId: 'pr-shared-workspace', workspaceEpoch: 'pr-fixture-epoch' },
      nativeSessionId: 'native-pr-' + conversationId, createdAt: '2026-12-17T00:00:00Z', hasHistory: true,
      lifecycle: 'dormant', activity: 'idle', owner: null,
    });
    w.runtimeStore.seed({ backendInstance, items: [item('pr-valid', url), item('pr-unrelated'), item('pr-unsafe', url.replace('github.com', 'github.evil'))] });
    let picks = 0;
    const runtimeHistory = ['pr-valid', 'pr-unrelated', 'pr-unsafe'].map(conversationId => ({
      conversationId, nativeSessionId: 'native-pr-' + conversationId,
    }));
    const badgeRows = w.projectSessionRows([], A, null, runtimeHistory).filter(row => row.conversationId.startsWith('pr-'));
    for (const row of badgeRows) root.append(w.createSidebarPreviewRow(row, () => picks++, A));
    d.body.append(root);
    const badge = root.querySelector('[data-conversation-id="pr-valid"] > .pj-sess-pr');
    assert.ok(badge, 'registered URL survived managed session projection and created a sibling button');
    assert.equal(root.querySelectorAll('.pj-sess-pr').length, 1);
    assert.match(badge.getAttribute('aria-label'), /#42/);
    badge.focus();
    assert.equal(d.activeElement, badge);
    badge.click();
    assert.deepEqual(opened, [url]);
    assert.equal(picks, 0);
    root.remove();
  });

  await check('项目清单丢失后重试仍显示警告，恢复有效清单后才清除', async () => {
    w.localStorage.clear();
    manifestMissing = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      await w.loadProjects();
      assert.match($('projects').textContent, /未找到原来的项目清单/);
      assert.equal($('projects').querySelector('.pj-select'), null);
    }
    manifestMissing = false;
    await w.loadProjects();
    assert.doesNotMatch($('projects').textContent, /未找到原来的项目清单/);
    assert.ok($('projects').querySelector('.pj-select'));
  });

  console.log(`\nSidebar project interaction: ${passed}/${passed + failed}; failed=${failed}`);
  dom.window.close();
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
