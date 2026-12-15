/* Exercise real app wiring, menus and commands. No Pi, external requests or user writes. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..');
let passed = 0;
const tick = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
async function check(name, run) { await run(); passed++; console.log('PASS ' + name); }
const ids = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222' };
const owner = id => ({ backendInstance: 'app-fixture', projectId: 'project', repoId: null,
  workspaceId: 'project-fixture', workspaceEpoch: 'epoch', conversationId: ids[id] || id,
  runtimeId: 'runtime-' + id, runtimeGeneration: 'generation-1', sessionId: 'native-' + id });
const item = id => ({ conversationId: ids[id] || id, kind: 'project', title: 'Title ' + id, titleRevision: 1,
  nativeSessionId: 'native-' + id, hasHistory: false, revision: 1, lifecycle: 'ready', activity: 'idle',
  workspace: { projectId: 'project', repoId: null, workspaceId: 'project-fixture', workspaceEpoch: 'epoch', cwd: '/fixture/project' }, owner: owner(id) });
(async () => {
  const errors = [], calls = [], downloads = [], pending = [], pendingRestarts = [];
  let items = [], deferStats = false, deferRestarts = false, resolvePlanRelations;
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window, d = w.document;
  w.addEventListener('error', event => errors.push(event.error?.stack || event.message));
  w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class { addEventListener() {} removeEventListener() {} close() {} };
  w.HTMLElement.prototype.scrollTo = function ({ top = 0 } = {}) { this.scrollTop = top; };
  w.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  w.URL.createObjectURL = () => 'blob:http://127.0.0.1/session-fixture'; w.URL.revokeObjectURL = () => {};
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (input, options = {}) => {
    const url = new URL(input, w.location.href), body = options.body ? JSON.parse(options.body) : null;
    const call = { path: url.pathname, method: options.method || 'GET', body, headers: options.headers || {} }; calls.push(call);
    if (url.pathname === '/api/status') return json({ ok: true, cwd: '', hasProject: false });
    if (url.pathname === '/api/projects') return json({ ok: true, active: '', items: [] });
    if (url.pathname === '/api/plans/relations') {
      call.sessionId = url.searchParams.get('sessionId');
      return new Promise(resolve => { resolvePlanRelations = title => resolve(json({ ok: true, matches: [
        { planId: 'plan', planTitle: title, taskId: 'task', taskTitle: 'Linked task', attempt: 1 },
      ] })); });
    }
    if (url.pathname === '/api/runtime-sessions') {
      if (!body) return json({ ok: true, backendInstance: 'app-fixture', items });
      if (body.action === 'restart' && deferRestarts) return new Promise(resolve => pendingRestarts.push(() => resolve(json({ ok: true }))));
      if (body.command?.type === 'get_session_stats') {
        const response = json({ ok: true, data: { sessionId: body.owner.sessionId,
          userMessages: 101, assistantMessages: 102, toolCalls: 103,
          tokens: { input: 104, output: 105 }, cost: 0.1234 } });
        if (deferStats) return new Promise(resolve => pending.push(() => resolve(response)));
        return response;
      }
      if (body.action === 'read') return json({ ok: true, data: body.command?.type === 'get_state'
        ? { sessionId: body.owner.sessionId, model: { provider: 'fixture', id: 'fixture', name: 'fixture', input: ['text'] } }
        : body.command?.type === 'get_messages' ? { messages: [] } : { models: [] } });
      return json({ ok: true });
    }
    if (url.pathname === '/api/session-titles/rename') return json({ ok: true, title: body.title, revision: 2,
      source: 'manual', conversationId: body.conversationId, sessionId: 'native-' + body.conversationId });
    if (url.pathname === '/api/session-export') return { ok: true, blob: async () => new w.Blob(['fixture']) };
    if (url.pathname === '/api/session-titles') return json({ ok: true, settings: { enabled: false }, capability: { supported: false } });
    return json({ ok: true, items: [], sessions: [], files: [], providers: [], models: [], isRepo: false, capabilities: {} });
  };
  const find = text => [...d.querySelectorAll('#modalCard button')].find(button => button.textContent === text);
  const menu = () => d.getElementById('btnMore').click();
  try {
    w.eval(bundle(path.join(root, 'public/app.js')).code);
    await tick();
    items = [item('A'), item('B')]; w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items });
    const select = id => { w.focusRuntimeById(ids[id] || id); };
    await check('ordinary task relations capture their project and discard a late response after switching', async () => {
      const hint = d.getElementById('sessionPlans');
      const foreign = { ...item('Foreign'), workspace: { ...item('Foreign').workspace, cwd: '/fixture/other' } };
      items.push(foreign); w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items });
      w.S.cwd = '/fixture/project'; w.S.hasProject = true;
      select('A'); await tick();
      assert.equal(calls.filter(call => call.path === '/api/plans/relations').at(-1)?.sessionId, 'native-A');
      resolvePlanRelations('Plan A'); await tick();
      assert.ok(!hint.hidden && hint.textContent.includes('Plan A'));
      select('B'); await tick();
      const finishB = resolvePlanRelations;
      select('Foreign'); await tick();
      const foreignCall = calls.filter(call => call.path === '/api/plans/relations').at(-1);
      assert.equal(foreignCall?.sessionId, 'native-Foreign');
      assert.equal(foreignCall.headers['X-Pi-Gui-Planner-Conversation'], foreign.conversationId);
      finishB('Plan B'); await tick();
      assert.ok(hint.hidden && !hint.textContent.includes('Plan B'));
      resolvePlanRelations('Foreign Plan'); await tick();
      assert.ok(!hint.hidden && hint.textContent.includes('Foreign Plan'));
      w.S.cwd = ''; w.S.hasProject = false;
    });
    await check('More-menu compact captures A even when selection changes to B before click', async () => {
      select('A'); await tick(); menu(); const compact = find('压缩上下文'); assert.ok(compact);
      select('B'); compact.click(); await tick();
      const sent = calls.filter(call => call.body?.command?.type === 'compact');
      assert.equal(sent.length, 1); assert.deepEqual(sent[0].body.owner, owner('A'));
      assert.ok(!calls.some(call => call.path === '/api/command' && call.body?.type === 'compact'));
    });
    await check('More-menu export uses captured Runtime owner, never Classic or the new selection', async () => {
      select('A'); await tick(); menu(); const exp = find('导出会话 HTML'); assert.ok(exp);
      select('B'); exp.click(); await tick();
      const sent = calls.filter(call => call.path === '/api/session-export'); assert.equal(sent.length, 1);
      assert.deepEqual(JSON.parse(sent[0].headers['X-Pi-Gui-Runtime-Owner']), owner('A'));
      assert.equal(sent[0].headers['X-Pi-Gui-Owner'], undefined); assert.equal(downloads.length, 1);
    });
    await check('Rename validates an empty or whitespace title visibly and never submits an IME confirmation', async () => {
      select('A'); await tick(); menu(); find('重命名会话').click();
      const input = d.querySelector('#modalCard input'), save = find('保存');
      const type = value => { input.value = value; input.dispatchEvent(new w.Event('input', { bubbles: true })); };
      for (const bad of ['', '   ', '\u3000\t\u00a0']) {
        type(bad);
        assert.equal(save.disabled, true);
        assert.equal(input.getAttribute('aria-invalid'), 'true');
        const error = d.getElementById(input.getAttribute('aria-describedby'));
        assert.ok(error && !error.hidden && error.textContent.includes('不能为空'));
        save.click(); input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await tick(); assert.ok(!d.getElementById('modal').hidden);
        assert.equal(w.runtimeStore.get(ids.A).item.title, 'Title A');
      }
      type('可修改的标题');
      assert.equal(save.disabled, false);
      assert.ok(!input.hasAttribute('aria-invalid'));
      assert.ok(!input.hasAttribute('aria-describedby'));
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
      await tick();
      assert.equal(calls.filter(call => call.path === '/api/session-titles/rename').length, 0);
      find('取消').click();
    });
    await check('More-menu rename keeps captured conversation and nonempty title after switching', async () => {
      select('A'); await tick(); menu(); const rename = find('重命名会话'); select('B'); rename.click();
      const input = d.querySelector('#modalCard input'); assert.equal(input.value, 'Title A'); input.value = 'Renamed A';
      find('保存').click(); await tick();
      const sent = calls.filter(call => call.path === '/api/session-titles/rename'); assert.equal(sent.length, 1);
      assert.equal(sent[0].body.scope, 'runtime'); assert.equal(sent[0].body.conversationId, ids.A);
      assert.equal(sent[0].body.title, 'Renamed A'); assert.equal(sent[0].body.expectedRevision, 1);
      assert.equal(w.runtimeStore.get(ids.A).item.title, 'Renamed A'); assert.equal(w.runtimeStore.get(ids.B).item.title, 'Title B');
    });
    await check('late stats for A cannot populate B or a replacement modal', async () => {
      select('A'); await tick(); deferStats = true; menu(); find('会话统计').click(); await tick();
      assert.equal(pending.length, 1); deferStats = false; select('B'); menu(); pending.shift()(); await tick();
      assert.equal(d.querySelector('#modalCard h3').textContent, '更多');
      assert.ok(!d.getElementById('modalCard').textContent.includes('101'));
      find('关闭').click(); deferStats = false;
    });
    await check('Runtime stats do not borrow Classic context, reasoning tokens or provider quota', async () => {
      w.S.stats = { contextUsage: { tokens: 765432, contextWindow: 1000000 } };
      w.S.localUsage = { lastTurn: { reasoningTokens: 987654 } };
      w.S.remoteQuota = { status: 'ok', providerId: 'classic-provider-only', balance: { amount: 876.54, currency: 'USD' } };
      select('A'); await tick(); menu(); find('会话统计').click(); await tick();
      const text = d.getElementById('modalCard').textContent;
      assert.ok(text.includes('101')); assert.ok(text.includes('104')); assert.ok(text.includes('$0.1234'));
      assert.ok(!text.includes('classic-provider-only')); assert.ok(!text.includes('987654')); assert.ok(!text.includes('876.54'));
      const contextRow = [...d.querySelectorAll('#modalCard .stat-rows > div')].find(row => row.firstElementChild.textContent === '上下文占用');
      assert.equal(contextRow.lastElementChild.textContent, '—');
      assert.equal(w.el.uPct.textContent, '—', 'sidebar does not borrow Classic context');
      assert.match(w.el.uTok.textContent, /104.*105/, 'sidebar shows selected Runtime token totals');
      assert.ok(!w.el.uQuota.textContent.includes('876.54'), 'sidebar does not borrow Classic quota');
      find('关闭').click();
    });
    await check('command and sidebar restart share one lifecycle flight in both directions', async () => {
      select('A'); await tick(); deferRestarts = true;
      const restart = w.registeredCommands().find(command => command.id === 'session.restart');
      assert.ok(restart.when());
      const before = calls.filter(call => call.body?.action === 'restart').length;
      const commandFlight = restart.run(); await tick();
      const duplicate = restart.run(); await tick();
      assert.equal(pendingRestarts.length, 1);
      const current = w.runtimeStore.get(ids.A).item;
      const row = w.createSidebarPreviewRow({ ...current, sessionId: current.nativeSessionId, runtimeOwner: current.owner, messageCount: 0 }, () => {}, '/fixture/project');
      d.body.appendChild(row); row.querySelector('.pj-sess-menu-trigger').click();
      const menuRestart = () => [...d.querySelectorAll('#actionMenu button')].find(button => button.textContent.includes('重启会话'));
      assert.ok(menuRestart()); assert.equal(menuRestart().disabled, true);
      pendingRestarts.shift()(); await Promise.all([commandFlight, duplicate]); await tick();
      assert.equal(w.runtimeLifecyclePending(ids.A), false);
      w.closeActionMenu(); row.querySelector('.pj-sess-menu-trigger').click();
      assert.equal(menuRestart().disabled, false); menuRestart().click(); await tick();
      const sidebarDuplicate = restart.run(); await tick(); assert.equal(pendingRestarts.length, 1);
      assert.equal(calls.filter(call => call.body?.action === 'restart').length, before + 2);
      pendingRestarts.shift()(); await sidebarDuplicate; await tick();
      assert.equal(w.runtimeLifecyclePending(ids.A), false); row.remove(); deferRestarts = false;
    });
    await check('owner generation replacement rejects a stale captured menu command', async () => {
      select('A'); await tick(); menu(); const compact = find('压缩上下文');
      items = items.map(entry => entry.conversationId === ids.A
        ? { ...entry, revision: 2, owner: { ...entry.owner, runtimeGeneration: 'generation-2' } } : entry);
      w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items });
      const before = calls.filter(call => call.body?.command?.type === 'compact').length;
      compact.click(); await tick(); assert.equal(calls.filter(call => call.body?.command?.type === 'compact').length, before);
    });
    await check('Classic chat detaches the runtime scope; planner and badge share one source', async () => {
      select('A'); await tick();
      assert.equal(w.gitConversationScope(), ids.A);
      w.showChat(); await tick();
      assert.equal(w.gitConversationScope(), null, 'entering classic chat must release the runtime scope');
      w.S.cwd = '/fixture/project'; w.S.hasProject = true;
      const before = calls.length;
      d.getElementById('navPlanner').click(); await tick();
      const plannerCalls = calls.slice(before).filter(call => ['/api/plans', '/api/plans/generate'].some(p => call.path.startsWith(p)));
      assert.ok(plannerCalls.every(call => !call.headers?.['X-Pi-Gui-Planner-Conversation']),
        'classic planner must never carry a runtime conversation scope');
      w.S.cwd = ''; w.S.hasProject = false; w.showChat(); await tick();
    });
    await check('planner opened from runtime keeps its scope while the surface is open', async () => {
      select('A'); await tick();
      const before = calls.length;
      d.getElementById('navPlanner').click(); await tick();
      assert.equal(w.gitConversationScope(), ids.A, 'runtime overlay pages must preserve the scope');
      const plannerCalls = calls.slice(before).filter(call => call.path.startsWith('/api/plans') && call.method === 'GET');
      assert.ok(plannerCalls.some(call => call.headers?.['X-Pi-Gui-Planner-Conversation'] === ids.A),
        'runtime planner reads must carry the conversation scope');
      w.showChat(); await tick();
      assert.equal(w.gitConversationScope(), null, 'returning to classic chat releases the scope again');
    });
    assert.deepEqual(errors, []);
    global.console.log(`Session actions: ${passed}/${passed}; failed=0; skipped=0; jsdom not pixel acceptance`);
  } finally { dom.window.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
