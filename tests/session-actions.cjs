/* Exercise real app wiring, menus and commands. No Pi, external requests or user writes. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
const tick = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
async function check(name, run) {
  try { await run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.stack); }
}
const ids = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222' };
const owner = id => ({ backendInstance: 'app-fixture', projectId: 'project', repoId: null,
  workspaceId: 'project-fixture', workspaceEpoch: 'epoch', conversationId: ids[id] || id,
  runtimeId: 'runtime-' + id, runtimeGeneration: 'generation-1', sessionId: 'native-' + id });
const item = id => ({ conversationId: ids[id] || id, kind: 'project', title: 'Title ' + id, titleRevision: 1,
  nativeSessionId: 'native-' + id, hasHistory: false, revision: 1, lifecycle: 'ready', activity: 'idle',
  workspace: { projectId: 'project', repoId: null, workspaceId: 'project-fixture', workspaceEpoch: 'epoch', cwd: '/fixture/project' }, owner: owner(id) });
(async () => {
  const errors = [], calls = [], downloads = [], pending = [], pendingRestarts = [];
  let items = [], deferStats = false, deferRestarts = false, resolvePlanRelations, runtimeMessageCount = 2;
  let restartApprovals = 0;
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window, d = w.document;
  w.addEventListener('error', event => errors.push(event.error?.stack || event.message));
  w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class {
    constructor() { setImmediate(() => this.onopen?.()); }
    addEventListener() {} removeEventListener() {} close() {}
  };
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
      if (body.action === 'restart-impact') return json({ ok: true, version: 'a'.repeat(64), impact: {
        turn: false, compaction: false, approvals: restartApprovals, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false,
      } });
      if (body.action === 'restart' && deferRestarts) return new Promise(resolve => pendingRestarts.push(() => resolve(json({ ok: true }))));
      if (body.command?.type === 'get_session_stats') {
        const response = json({ ok: true, data: { sessionId: body.owner.sessionId,
          userMessages: 101, assistantMessages: 102, toolCalls: 103,
          tokens: { input: 104, output: 105 }, cost: 0.1234 } });
        if (deferStats) return new Promise(resolve => pending.push(() => resolve(response)));
        return response;
      }
      if (body.action === 'read') return json({ ok: true, data: body.command?.type === 'get_state'
        ? { sessionId: body.owner.sessionId, sessionFileName: 'runtime.jsonl', messageCount: runtimeMessageCount,
          model: { provider: 'fixture', id: 'fixture', name: 'fixture', input: ['text'] } }
        : body.command?.type === 'get_messages' ? { messages: [] } : { models: [] } });
      return json({ ok: true });
    }
    if (url.pathname === '/api/session-titles/rename') return json({ ok: true, title: body.title, revision: 2,
      source: 'manual', conversationId: body.conversationId, sessionId: 'native-' + body.conversationId });
    if (url.pathname === '/api/session-export') return { ok: true, blob: async () => new w.Blob(['fixture']) };
    if (url.pathname === '/api/files') return json({ ok: true, workspace: { id: 'fixture', generation: 1 }, files: [] });
    if (url.pathname === '/api/files/search') return json({ ok: true, matches: [{ path: 'docs/hello.md', type: 'file' }] });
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
    await check('Runtime refreshes authoritative context on settlement and successful reconnect; stale or failed reads are not current', async () => {
      select('A'); await tick();
      const fetch = w.fetch;
      let stats, reads = 0;
      const settle = () => w.observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'),
        eventSequence: w.runtimeStore.get(ids.A).cursor + 1, event: { type: 'agent_settled' } });
      w.fetch = async (url, opts) => {
        if (url === '/api/runtime-sessions' && opts?.body && JSON.parse(opts.body).command?.type === 'get_session_stats') {
          reads++;
          return stats;
        }
        return fetch(url, opts);
      };
      const sample = tokens => json({ ok: true, data: { sessionId: 'native-A', contextUsage: { tokens, contextWindow: 100000 } } });
      try {
        stats = sample(7000);
        settle(); await tick();
        assert.equal(w.el.uPct.textContent, '7%');
        const late = Promise.withResolvers();
        stats = late.promise; settle(); await tick();
        stats = json({ ok: false, network: true });
        settle(); await tick();
        assert.equal(w.el.uPct.textContent, '—');
        assert.match(w.el.uNote.textContent, /读取失败/);
        assert.equal(w.el.uTok.textContent, '—');
        stats = sample(31000);
        w.setRuntimeTransport({ online: false, recovering: true }); await tick();
        assert.equal(reads, 3);
        w.setRuntimeTransport({ online: true, recovering: false }); await tick();
        assert.equal(reads, 4);
        assert.equal(w.el.uPct.textContent, '31%');
        late.resolve(json({ ok: false })); await tick();
        assert.equal(w.el.uPct.textContent, '31%', 'late failed read cannot clear a newer result');
        for (const sessionId of [undefined, 'native-B']) {
          stats = json({ ok: true, data: { sessionId, contextUsage: { tokens: 91000, contextWindow: 100000 }, cost: 909 } });
          settle(); await tick();
          assert.equal(w.el.uPct.textContent, '—', 'unverified stats must neither replace nor preserve the previous percentage');
          assert.equal(w.el.uCost.textContent, '—');
          assert.match(w.el.uNote.textContent, /读取失败/);
          stats = sample(31000); settle(); await tick();
          assert.equal(w.el.uPct.textContent, '31%');
        }
        const foreign = Promise.withResolvers();
        stats = foreign.promise; settle(); await tick();
        w.fetch = fetch;
        select('B'); await tick();
        foreign.resolve(json({ ok: false })); await tick();
        assert.match(w.el.uTok.textContent, /104.*105/, 'late A failure cannot clear B');
      } finally { w.fetch = fetch; }
    });
    await check('restart from commands honours pending approvals and withdraws on selection change', async () => {
      select('A'); await tick(); restartApprovals = 1;
      const restart = w.registeredCommands().find(command => command.id === 'session.restart');
      const before = calls.length, decision = restart.run(); await tick();
      const layer = d.getElementById('confirmLayer'), old = layer.querySelector('button.danger');
      assert.ok(!layer.hidden && layer.textContent.includes('1 个待审批'));
      select('B'); await tick();
      assert.ok(layer.hidden);
      old.click(); assert.ok((await decision).cancelled);
      assert.equal(calls.slice(before).filter(c => c.body?.action === 'restart-impact').length, 1);
      assert.equal(calls.slice(before).filter(c => c.body?.action === 'restart' || c.path === '/api/restart'
        || c.body?.command?.type === 'extension_ui_response').length, 0);
      restartApprovals = 0;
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
    await check('Planner restores listed selections per workspace and blocks only incomplete task placeholders', async () => {
      const fetch = w.fetch, panel = d.getElementById('workSurface');
      const field = selector => panel.querySelector(selector);
      const selected = () => field('.planner-title')?.value;
      const task = { id: 'task-1', title: '第一个任务', description: '　 ', status: 'ready', attempt: 0,
        agent: 'auto', workingDirectory: '.', dependsOn: [], attempts: [] };
      const plan = id => ({ id, title: id, status: 'ready', tasks: [{ ...task }] });
      const a = plan('plan-a'), b = plan('plan-b');
      const plans = [a, b], requests = [];
      const open = async (focus = {}) => { w.openPlanner({ conversationId: ids.A, ...focus }); await tick(); };
      const click = selector => field(selector).click();
      const edit = (selector, value) => {
        const input = field(selector);
        input.value = value;
        input.dispatchEvent(new w.Event('input', { bubbles: true }));
      };
      w.fetch = async (url, opts = {}) => {
        if (!String(url).startsWith('/api/plans') || String(url).includes('/relations')) return fetch(url, opts);
        const [, , , id, action] = String(url).split('/');
        const method = opts.method || 'GET';
        requests.push({ method, id, action, scope: opts.headers?.['X-Pi-Gui-Planner-Conversation'] });
        const found = plans.find(entry => entry.id === id);
        if (method === 'PUT') Object.assign(found, JSON.parse(opts.body));
        return json(structuredClone(id ? { ok: true, plan: found } : { ok: true, plans }));
      };
      try {
        await open();
        click('.planner-list .ext-item:last-child'); await tick();
        assert.equal(selected(), b.title);
        edit('.planner-title', 'not saved');
        await open({ conversationId: ids.B });
        assert.equal(selected(), b.title, 'same workspace, fresh server detail');
        assert.equal(requests.at(-1).scope, ids.B);
        await open({ planId: a.id });
        assert.equal(selected(), a.title, 'explicit focus wins');
        assert.ok(requests.every(r => r.method === 'GET'));
        const other = item('33333333-3333-4333-8333-333333333333');
        other.workspace.workspaceEpoch = other.owner.workspaceEpoch = 'epoch-2';
        w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items: [...items, other] });
        requests.length = 0;
        await open({ conversationId: other.conversationId });
        assert.equal(selected(), undefined);
        assert.ok(!requests.some(r => r.id), 'different workspace cannot consume prior selection');
        plans.shift();
        await open();
        assert.equal(selected(), undefined);
        assert.ok(!requests.some(r => r.id), 'missing plan is not fetched');
        assert.ok(requests.every(r => r.method === 'GET'));

        await open({ planId: b.id });
        requests.length = 0;
        const start = '.planner-detail .ext-acts button';
        for (const selector of [start, '.planner-next button']) {
          click(selector); await tick();
          assert.equal(d.activeElement, field('.planner-task-desc'));
          assert.match(field('.planner-instruction').textContent, /任务描述/);
          assert.ok(requests.every(r => r.method === 'GET'));
        }
        edit('.planner-task-title', '检查示例数据');
        assert.equal(field('.planner-instruction'), null);
        click('.planner-detail .ext-acts button:nth-child(2)'); await tick();
        click('.planner-detail > .btn.ghost'); await tick();
        click(start); await tick();
        assert.equal(d.activeElement, panel.querySelectorAll('.planner-task-desc')[1], 'new placeholder');
        assert.ok(!requests.some(r => r.action === 'start'));
        click('.planner-detail .ext-acts button:nth-child(2)'); await tick();
        assert.equal(b.tasks.length, 2, 'draft can still be saved');
        edit('.planner-task:last-child .planner-task-desc', '整理示例');
        click('.planner-detail .ext-acts button:nth-child(2)'); await tick();
        click(start); await tick();
        assert.equal(requests.filter(r => r.action === 'start' && r.method === 'POST').length, 1, 'title or description is sufficient');
      } finally { w.fetch = fetch; w.showChat(); }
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
    await check('project task browse and return reuse the same runtime without stats or workspace admission', async () => {
      select('A'); await tick();
      for (const entry of ['projectTasks', 'navPlanner']) {
        const before = calls.length;
        d.getElementById(entry).click(); await tick();
        d.querySelector('.project-tasks-refresh').click(); await tick();
        d.querySelector('.project-tasks-back').click(); await tick();
        assert.equal(w.gitConversationScope(), ids.A);
        assert.equal(d.getElementById('workSurface').childElementCount, 0);
        const round = calls.slice(before);
        assert.equal(round.filter(c => c.path === '/api/plans/project-tasks/list').length, 2);
        assert.deepEqual(round.filter(c => c.path.startsWith('/api/git')
          || c.path === '/api/runtime-sessions' && !['focus', 'blur'].includes(c.body?.action)), []);
      }
      w.showChat(); await tick();
    });
    await check('task return after a failed relation read does not retry workspace admission', async () => {
      const fetch = w.fetch;
      let reads = 0;
      w.fetch = (url, opts) => {
        if (!String(url).includes('/plans/relations')) return fetch(url, opts);
        reads++;
        return Promise.resolve({ ok: false, status: 503, json: async () => ({ ok: false }) });
      };
      try {
        select('B'); await tick();
        assert.equal(reads, 1);
        d.getElementById('projectTasks').click(); await tick();
        d.querySelector('.project-tasks-back').click(); await tick();
        w.observeRuntimeFrame({ type: 'runtime_event', owner: owner('B'),
          eventSequence: w.runtimeStore.get(ids.B).cursor + 1, event: { type: 'agent_start' } });
        await tick();
        assert.equal(reads, 1);
      } finally { w.fetch = fetch; w.showChat(); await tick(); }
    });
    await check('covered settlement invalidates usage without reading on return or accepting late stats', async () => {
      const fetch = w.fetch;
      let reads = 0, late;
      w.fetch = (url, opts) => {
        if (!opts?.body || JSON.parse(opts.body).command?.type !== 'get_session_stats') return fetch(url, opts);
        const sample = tokens => json({ ok: true, data: { sessionId: 'native-B', contextUsage: { tokens, contextWindow: 100000 } } });
        if (++reads === 2) return new Promise(resolve => { late = () => resolve(sample(15000)); });
        return Promise.resolve(sample(reads === 1 ? 7000 : 31000));
      };
      const settle = () => w.observeRuntimeFrame({ type: 'runtime_event', owner: owner('B'),
        eventSequence: w.runtimeStore.get(ids.B).cursor + 1, event: { type: 'agent_settled' } });
      try {
        select('B'); await tick();
        assert.equal(w.el.uPct.textContent, '7%');
        settle(); await tick();
        d.getElementById('navPlanner').click(); await tick();
        settle(); await tick();
        late(); await tick();
        d.getElementById('settingsReturn').click(); await tick();
        assert.equal(reads, 2);
        assert.equal(w.el.uPct.textContent, '—');
        settle(); await tick();
        assert.equal(w.el.uPct.textContent, '31%');
      } finally { w.fetch = fetch; w.showChat(); await tick(); }
    });
    await check('replacement and sleeping owners return from settings search without reads or resume', async () => {
      const probe = item('ReturnProbe');
      items.push(probe);
      w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items });
      for (const asleep of [false, true]) {
        select(probe.conversationId); await tick();
        d.getElementById('navPlanner').click(); await tick();
        items = items.map(entry => entry.conversationId !== probe.conversationId ? entry : { ...entry,
          revision: entry.revision + 1, lifecycle: asleep ? 'dormant' : 'ready', hasHistory: true,
          owner: asleep ? null : { ...entry.owner, runtimeGeneration: 'generation-3' } });
        w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items }); await tick();
        const before = calls.length;
        const search = d.getElementById('settingsSearchInput');
        search.focus();
        search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await tick();
        assert.equal(w.workspaceView(), 'runtime');
        assert.equal(w.gitConversationScope(), probe.conversationId);
        assert.deepEqual(calls.slice(before).filter(c => c.body?.action === 'resume'
          || c.body?.command?.type === 'get_session_stats' || c.path === '/api/plans/relations'), []);
        w.showChat(); await tick();
      }
    });
    await check('settings return and chat command protect the dirty Planner reached from tasks', async () => {
      select('A'); await tick();
      d.getElementById('navPlanner').click(); await tick();
      d.querySelector('.pt-manage').click(); await tick();
      const goal = d.querySelector('.planner-goal');
      goal.value = '保留这个草稿';
      goal.dispatchEvent(new w.Event('input', { bubbles: true }));
      for (const button of ['settingsReturn', 'navHome']) {
        d.getElementById(button).click(); await tick();
        assert.equal(d.getElementById('confirmLayer').hidden, false);
        d.querySelector('#confirmCard .btn:not(.danger)').click(); await tick();
        assert.equal(d.querySelector('.planner-goal').value, '保留这个草稿');
      }
      d.getElementById('settingsReturn').click(); await tick();
      d.querySelector('#confirmCard .danger').click(); await tick();
      assert.equal(w.workspaceView(), 'runtime');
      w.showChat(); await tick();
    });
    await check('production Classic composer completes @ after Chinese punctuation without sending', async () => {
      w.showChat(); await tick(); w.S.hasProject = true; w.S.cwd = '/fixture/project';
      const input = d.getElementById('input'), before = calls.length;
      try {
        input.value = '请看：@hel'; input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new w.Event('input', { bubbles: true })); await tick();
        assert.ok(calls.slice(before).some(call => call.path === '/api/files/search'));
        assert.ok([...d.querySelectorAll('.ui3-inline-title')].some(node => node.textContent === 'docs/hello.md'));
        const event = new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        input.dispatchEvent(event); await tick();
        assert.equal(event.defaultPrevented, true);
        assert.equal(input.value, '请看：docs/hello.md ');
        assert.ok(!calls.slice(before).some(call => call.body?.type === 'prompt' || call.body?.command?.type === 'prompt'));
      } finally { input.value = ''; input.dispatchEvent(new w.Event('input', { bubbles: true })); w.S.hasProject = false; }
    });
    await check('unsent Classic hides export in More and palette and explains direct invocation', async () => {
      w.showChat(); await tick();
      const state = w.S.state, before = calls.filter(call => call.path === '/api/session-export').length;
      w.S.hasProject = true; w.S.bridgeState = 'ready';
      w.S.state = { sessionId: 'unsent-classic', sessionFileName: 'unsent.jsonl', messageCount: 0 };
      try {
        menu(); assert.equal(find('导出会话 HTML'), undefined); find('关闭').click();
        assert.ok(!w.allCommands({ query: '' }).some(command => command.id === 'session.export'));
        await w.registeredCommands().find(command => command.id === 'session.export').run(); await tick();
        assert.match(d.getElementById('toasts').textContent, /先发送.*消息.*导出/);
        assert.equal(calls.filter(call => call.path === '/api/session-export').length, before);
      } finally { w.closeModal(); w.S.state = state; w.S.hasProject = false; }
    });
    await check('unsent Runtime without owner hides export without borrowing Classic', async () => {
      const draft = { ...item('Draft'), owner: null, nativeSessionId: null, lifecycle: 'draft' };
      items.push(draft); w.seedRuntimeSnapshot({ backendInstance: 'app-fixture', items });
      select('Draft'); await tick();
      const before = calls.filter(call => call.path === '/api/session-export').length;
      try {
        menu(); assert.equal(find('导出会话 HTML'), undefined); find('关闭').click();
        await w.registeredCommands().find(command => command.id === 'session.export').run(); await tick();
        assert.match(d.getElementById('toasts').textContent, /先发送.*消息.*导出/);
        assert.equal(calls.filter(call => call.path === '/api/session-export').length, before);
      } finally { w.closeModal(); select('B'); }
    });
    await check('Runtime started by model selection with zero native messages asks for a first send', async () => {
      select('B'); await tick(); runtimeMessageCount = 0;
      const before = calls.filter(call => call.path === '/api/session-export').length;
      try {
        menu(); find('导出会话 HTML').click(); await tick();
        assert.match(d.getElementById('toasts').textContent, /先发送.*消息.*导出/);
        assert.equal(calls.filter(call => call.path === '/api/session-export').length, before);
      } finally { runtimeMessageCount = 2; }
    });
    await check('Classic with native messages retains menu export and the normal download', async () => {
      w.showChat(); await tick(); const state = w.S.state;
      w.S.hasProject = true; w.S.bridgeState = 'ready';
      w.S.state = { sessionId: 'sent-classic', sessionFileName: 'sent.jsonl', messageCount: 2 };
      const before = downloads.length;
      try {
        menu(); assert.ok(find('导出会话 HTML')); find('导出会话 HTML').click(); await tick();
        assert.equal(downloads.length, before + 1);
        const call = calls.filter(call => call.path === '/api/session-export').at(-1);
        assert.equal(call.headers['X-Pi-Gui-Runtime-Owner'], undefined);
      } finally { w.S.state = state; w.S.hasProject = false; }
    });
    await check('real Registry focus feedback after task return never admits a native query or Git', async () => {
      const { verifyTaskFocus } = require('./fixtures/project-task-focus.cjs');
      await verifyTaskFocus({ w, d, tick, json });
    });
    assert.deepEqual(errors, []);
    global.console.log(`Session actions: ${passed}/${passed + failed}; failed=${failed}; skipped=0; jsdom not pixel acceptance`);
    assert.equal(failed, 0);
  } finally { dom.window.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
