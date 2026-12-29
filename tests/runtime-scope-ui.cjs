/* Runtime 页面的会话作用域回归（真实 app.js bundle + jsdom fixture）。
 *
 * 1. 扩展页重启必须重读当前 Runtime 会话，不因视图离开 runtime 而失效，也不回退 Classic。
 * 2. 插件市场的请求携带当前会话头，切换会话后重新读取，不沿用上一份安装状态。
 * 3. 技能徽标只接受当前会话、当前 owner 的最新请求，延迟响应不能覆盖新值。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const root = path.resolve(__dirname, '..');
const tick = async (ms = 20) => { await new Promise(resolve => setTimeout(resolve, ms)); };
let passed = 0, failed = 0;
async function check(name, run) {
  try { await run(); passed += 1; console.log('  ok   ' + name); }
  catch (error) { failed += 1; console.error('  FAIL ' + name + ': ' + (error && error.stack ? error.stack : error)); }
}
const ids = { A: '22222222-2222-4222-8222-222222222222', B: '33333333-3333-4333-8333-333333333333', D: '44444444-4444-4444-8444-444444444444' };
const workspace = name => ({ projectId: 'project-' + name, repoId: 'repo-' + name, workspaceId: 'project-fixture-' + name,
  workspaceEpoch: 'epoch-' + name, cwd: '/fixture/' + name, root: '/fixture/' + name, branch: '' });
const owner = (name, generation = 'generation-1') => ({ backendInstance: 'scope-fixture', projectId: workspace(name).projectId,
  repoId: workspace(name).repoId, workspaceId: workspace(name).workspaceId, workspaceEpoch: workspace(name).workspaceEpoch,
  conversationId: ids[name], runtimeId: 'runtime-' + name, runtimeGeneration: generation, sessionId: 'native-' + name });
const item = (name, live = true) => ({ conversationId: ids[name], kind: 'project', title: '会话 ' + name, titleRevision: 1,
  nativeSessionId: 'native-' + name, hasHistory: false, revision: 1, lifecycle: live ? 'ready' : 'dormant', activity: 'idle',
  workspace: workspace(name), owner: live ? owner(name) : null });

function json(data) { return { ok: true, status: 200, json: async () => data }; }
function headerOf(options, name) {
  const headers = options?.headers || {};
  return headers[name] || headers[name.toLowerCase()] || headers[Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase())];
}

async function fixture(restartImpact = {}) {
  const errors = [], calls = [];
  const items = [item('A'), item('B'), item('D', false)];
  const skills = { A: { total: 2, enabled: 2 }, B: { total: 7, enabled: 7 } };
  let heldSkills = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window, d = w.document;
  w.addEventListener('error', event => errors.push(event.error?.stack || event.message));
  w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class {
    constructor() { setTimeout(() => this.onopen?.(), 0); }
    addEventListener() {} removeEventListener() {} close() {}
  };
  w.HTMLElement.prototype.scrollTo = function ({ top = 0 } = {}) { this.scrollTop = top; };

  const marketItems = conversationId => {
    const projectScope = conversationId === ids.B ? 'project' : 'none';
    return [{
      id: 'npm:pi-web-access', name: 'pi-web-access', version: '1.2.3', maintainer: 'fixture',
      description: 'Web fixture', category: 'web', tags: ['web'],
      installed: projectScope === 'project'
        ? { state: 'installed', version: '1.2.3', scope: 'project', packageId: 'pkg_1', pinned: false, canUpdate: false, canRemove: false }
        : { state: 'none', version: null, scope: null, packageId: null, pinned: null, canUpdate: false, canRemove: false },
      install: { allowed: projectScope !== 'project', reason: projectScope === 'project' ? '当前项目已配置这个包' : '' },
    }];
  };

  w.fetch = (input, options = {}) => {
    const url = new URL(input, w.location.href);
    const method = (options.method || 'GET').toUpperCase();
    const conversationId = headerOf(options, 'X-Pi-Gui-Conversation') || null;
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push({ path: url.pathname, method, body, conversationId, queryId: url.searchParams.get('conversationId'),
      headers: options.headers || {} });
    if (url.pathname === '/api/status') return Promise.resolve(json({ ok: true, cwd: '/fixture/classic', hasProject: true, state: 'ready', bridgeRun: 1 }));
    if (url.pathname === '/api/projects') return Promise.resolve(json({ ok: true, active: '/fixture/classic', items: [{ path: '/fixture/classic', name: 'Classic' }] }));
    if (url.pathname === '/api/runtime-sessions') {
      if (!body) return Promise.resolve(json({ ok: true, backendInstance: 'scope-fixture', items }));
      if (body.action === 'restart-impact') return Promise.resolve(json({ ok: true, version: 'a'.repeat(64), impact: {
        turn: false, compaction: false, approvals: 0, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false, ...restartImpact,
      } }));
      if (body.action === 'read') {
        return Promise.resolve(json({ ok: true, data: body.command?.type === 'get_messages' ? { messages: [] } : { models: [] } }));
      }
      if (body.action === 'events') {
        const target = items.find(entry => entry.owner && entry.conversationId === body.owner.conversationId);
        if (!target) return Promise.resolve(json({ ok: false, code: 'stale_runtime' }));
        return Promise.resolve(json({ ok: true, owner: target.owner, item: target, cursor: 0, bytes: 0,
          historyRequired: false, events: [], approvals: [] }));
      }
      if (body.action === 'execution-history') return Promise.resolve(json({ ok: false, code: 'not_needed' }));
      return Promise.resolve(json({ ok: true }));
    }
    if (url.pathname === '/api/extensions') return Promise.resolve(json({ ok: true, hasProject: Boolean(conversationId || w.S.hasProject),
      piReachable: Boolean(conversationId), extensions: [], diagnostics: [], capabilityRegistry: { commands: [], tools: [], toolRegistryAvailable: false },
      actions: { install: false, toggle: false, remove: false, refresh: true, restart: true } }));
    if (url.pathname === '/api/extensions/packages') return Promise.resolve(json({ ok: true, packages: [], operations: { available: true, running: false } }));
    if (url.pathname === '/api/extensions/market') return Promise.resolve(json({
      ok: true, items: marketItems(conversationId), total: 1, catalogTotal: 1, consent: { remote: false },
      snapshot: { state: 'none' }, operations: { available: true, running: false },
      categories: [{ id: 'all', label: '全部', count: 1 }], sorts: [{ id: 'recommended', label: '推荐', available: true }],
      query: { sort: 'recommended' },
    }));
    if (url.pathname === '/api/skills') {
      if (conversationId) {
        const payload = { ok: true, hasProject: true, cwd: workspace(conversationId === ids.B ? 'B' : 'A').cwd,
          context: { project: 'project-fixture', live: true }, counts: skills[conversationId === ids.B ? 'B' : 'A'], skills: [], targets: [], projects: [] };
        const gateIndex = heldSkills.findIndex(gate => gate.match(conversationId));
        if (gateIndex >= 0) {
          const [gate] = heldSkills.splice(gateIndex, 1);
          return new Promise(resolve => { gate.resolve = override => resolve(json({ ...payload, counts: override || payload.counts })); });
        }
        return Promise.resolve(json(payload));
      }
      return Promise.resolve(json({ ok: true, counts: { total: 0, enabled: 0 }, skills: [], projects: [] }));
    }
    if (url.pathname === '/api/session-titles') return Promise.resolve(json({ ok: true, settings: { enabled: false }, capability: { supported: false } }));
    return Promise.resolve(json({ ok: true, items: [], sessions: [], files: [], providers: [], models: [], isRepo: false, capabilities: {} }));
  };
  w.eval(bundle(path.join(root, 'public/app.js')).code); await tick(30);
  w.S.hasProject = true; w.S.cwd = '/fixture/classic'; w.S.bridgeState = 'ready'; w.S.bridgeRun = 1;
  w.S.state = { model: { provider: 'classic', id: 'classic' }, thinkingLevel: 'off' };
  w.seedRuntimeSnapshot({ backendInstance: 'scope-fixture', items }); await tick();
  return {
    w, d, errors, calls, ids,
    holdSkills(match = () => true) { const gate = { match }; heldSkills.push(gate); return gate; },
    select(name) { w.focusRuntimeById(ids[name]); },
    replaceItem(name, changes) {
      const next = items.map(entry => entry.conversationId === ids[name]
        ? { ...entry, ...changes, revision: entry.revision + 1 } : entry);
      items.splice(0, items.length, ...next);
      w.seedRuntimeSnapshot({ backendInstance: 'scope-fixture', items });
    },
    async close() { heldSkills.length = 0; dom.window.close(); },
  };
}
const menuItem = (d, text) => [...d.querySelectorAll('[role="menuitem"]')].find(node => node.textContent.includes(text));

(async () => {
  await check('会话看板只读查看休眠历史，不触发恢复或发送', async () => {
    const f = await fixture();
    try {
      const { w, d, calls } = f;
      f.replaceItem('D', { hasHistory: true });
      w.setRuntimeTransport({ online: true, recovering: false });
      w.setGitConversationScope(ids.D);
      w.openPlanner({ conversationId: ids.D });
      d.getElementById('plannerTabBoard').click();
      await tick();
      const jump = [...d.querySelectorAll('.sb-tools button')].find(b => b.textContent === '查看会话');
      assert.ok(jump && !jump.disabled);
      const start = calls.length;
      jump.click();
      await tick(50);
      const requests = calls.slice(start).filter(call => call.path === '/api/runtime-sessions');
      assert.ok(requests.some(call => call.method === 'GET' && call.queryId === ids.D));
      assert.ok(!requests.some(call => ['resume', 'prompt', 'start', 'open-session'].includes(call.body?.action)));
      assert.equal(w.gitConversationScope(), ids.D);
      assert.equal(w.runtimeStore.get(ids.D).item.lifecycle, 'dormant');
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });

  await check('看板换分支即撤下旧摘要和创建弹窗，迟到事件不可恢复旧来源', async () => {
    const f = await fixture();
    try {
      const { w, d } = f;
      f.select('A'); await tick();
      const r = w.runtimeStore.get(ids.A);
      const parent = w.runtimeTaskParent(r, w.runtimeStore.backendInstance());
      const task = { version: 1, origin: 'app_owned', taskId: w.crypto.randomUUID(), rootJobId: w.crypto.randomUUID(),
        revision: 2, state: 'completed', name: '检查', task: '检查任务', cleanup: 'confirmed',
        canViewDetails: true, result: { summary: 'A-only', truncated: false } };
      const frame = { type: 'subagent_task', version: 1, origin: 'app_owned', parent,
        taskId: task.taskId, rootJobId: task.rootJobId, revision: task.revision, task };
      assert.ok(w.nativeSubagentStore.observe(frame));
      w.openPlanner({ conversationId: ids.A });
      d.getElementById('plannerTabBoard').click(); await tick();
      const board = d.getElementById('plannerPanelBoard');
      assert.match(board.textContent, /A-only/);
      board.querySelector('[data-kind="child"] .sb-actions button:last-child').click();
      assert.equal(d.querySelector('.sb-draft textarea').value, 'A-only');
      const stale = d.querySelector('.sb-draft .primary');
      r.branchEpoch++;
      w.refreshRuntimeViews();
      assert.ok(!d.querySelector('.sb-draft textarea'));
      w.nativeSubagentStore.observe({ ...frame, revision: 3, task: { ...task, revision: 3 } });
      assert.doesNotMatch(board.textContent, /A-only/);
      assert.ok(!board.querySelector('[data-kind="child"]'));
      stale.click(); await tick();
      assert.ok(!f.calls.some(c => c.path === '/api/plans' && c.method === 'POST'));
    } finally { await f.close(); }
  });

  await check('连续打开两次执行会话只接受最后一次，刷新使正在读取的跳转失效', async () => {
    const f = await fixture();
    try {
      const { w, d } = f;
      f.select('A'); await tick();
      const opened = [], pending = [], fallback = w.fetch;
      const plan = { id: 'p', projectRoot: '/fixture/A', title: '计划', status: 'completed',
        tasks: ['one', 'two'].map(id => ({ id, title: id, status: 'success', attempt: 1,
          attempts: [{ attempt: 1, outcomeStatus: 'success', sessionId: id, sessionAvailable: true }] })) };
      w.setTaskSessionViewer(result => opened.push(result.id));
      w.fetch = async (url, options) => {
        if (url === '/api/plans') return json({ ok: true, plans: [plan] });
        if (url === '/api/plans/p') return json({ ok: true, plan });
        if (url.includes('/open-session')) {
          assert.match(url, /preview=1/);
          return new Promise(resolve => pending.push(id => resolve(json({ ok: true, id }))));
        }
        return fallback(url, options);
      };
      w.openPlanner({ conversationId: ids.A });
      d.getElementById('plannerTabBoard').click(); await tick();
      const buttons = () => [...d.querySelectorAll('.session-board button')].filter(b => b.textContent === '执行会话');
      assert.equal(buttons().length, 2);
      for (const order of [[0, 1], [1, 0]]) {
        buttons()[0].click(); buttons()[1].click();
        assert.equal(pending.length, 2);
        for (const index of order) { pending[index](index); await tick(); }
        assert.deepEqual(opened.splice(0), [1]);
        pending.length = 0;
      }
      buttons()[0].click();
      [...d.querySelectorAll('.sb-tools button')].find(b => b.textContent === '刷新').click();
      pending[0](0); await tick();
      assert.deepEqual(opened, []);
    } finally { await f.close(); }
  });

  await check('刷新或离开会话看板后，迟到的任务读取不改变计划选择', async () => {
    const f = await fixture();
    try {
      const { w, d } = f;
      f.select('A'); await tick();
      const fallback = w.fetch;
      const plan = { id: 'board-plan', projectRoot: '/fixture/A', title: '看板计划', status: 'pending',
        tasks: [{ id: 'one', title: '核对任务', status: 'pending' }] };
      let hold = false, resolve;
      w.fetch = (url, options) => {
        if (url === '/api/plans') return Promise.resolve(json({ ok: true, plans: [plan] }));
        if (url === '/api/plans/board-plan') {
          if (hold) {
            hold = false;
            return new Promise(done => { resolve = () => done(json({ ok: true, plan })); });
          }
          return Promise.resolve(json({ ok: true, plan }));
        }
        return fallback(url, options);
      };
      w.openPlanner({ conversationId: ids.A });
      const boardTab = d.getElementById('plannerTabBoard');
      const plansTab = d.getElementById('plannerTabPlans');
      for (const action of ['refresh', 'leave']) {
        boardTab.click(); await tick();
        hold = true;
        [...d.querySelectorAll('.session-board button')].find(b => b.textContent === '查看任务').click();
        await tick();
        assert.equal(typeof resolve, 'function');
        if (action === 'refresh') [...d.querySelectorAll('.sb-tools button')].find(b => b.textContent === '刷新').click();
        else plansTab.click();
        await tick();
        resolve(); await tick();
        assert.equal(d.querySelector('.planner-title'), null, action + ': obsolete task read must not select a plan');
        assert.ok(!Object.values(w.localStorage).includes(plan.id), 'obsolete selection must not persist');
      }
    } finally { await f.close(); }
  });

  await check('会话分支变化后，看板不把旧时间线步骤重新归给新分支', async () => {
    const f = await fixture();
    try {
      const { w, d } = f;
      f.select('A'); await tick();
      const r = w.runtimeStore.get(ids.A);
      const plan = { version: 1, turnId: 'old-turn', revision: 1,
        tasks: [{ id: 'old-step', title: '旧分支独有步骤', status: 'pending' }] };
      const emit = (event, branchEpoch = r.branchEpoch) => w.observeRuntimeFrame({
        type: 'runtime_event', owner: owner('A'), eventSequence: r.cursor + 1,
        execution: { branchEpoch, startSequence: 0 }, event,
      });
      emit({ type: 'tool_execution_end', toolName: 'gui_plan', toolCallId: 'plan-call', plan });
      w.openPlanner({ conversationId: ids.A });
      d.getElementById('plannerTabBoard').click(); await tick();
      const board = d.getElementById('plannerPanelBoard');
      assert.match(board.textContent, /旧分支独有步骤/);
      emit({ type: 'execution_branch' }, r.branchEpoch + 1); await tick();
      assert.doesNotMatch(board.textContent, /旧分支独有步骤/);
      d.getElementById('plannerTabPlans').click();
      d.getElementById('plannerTabBoard').click(); await tick();
      assert.doesNotMatch(board.textContent, /旧分支独有步骤/);
    } finally { await f.close(); }
  });

  await check('扩展页重启 Runtime 会发出该会话的 restart，而不是提示恢复会话或重启 Classic', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick();
      f.d.getElementById('navExtensions').click(); await tick(40);
      const more = f.d.querySelector('.extensions-more');
      assert.ok(more, 'missing installed extensions menu');
      more.click(); await tick();
      const restart = menuItem(f.d, '重启 Pi');
      assert.ok(restart, 'missing restart item');
      assert.equal(restart.disabled, false, 'running Runtime should allow restart');
      restart.click(); await tick(40);
      const posts = f.calls.filter(call => call.path === '/api/runtime-sessions' && call.body?.action === 'restart');
      assert.equal(posts.length, 1, 'expected one Runtime restart');
      assert.equal(f.calls.filter(call => call.body?.action === 'restart-impact').length, 1);
      assert.deepEqual(posts[0].body.args, { version: 'a'.repeat(64), confirmed: false });
      assert.deepEqual(JSON.parse(JSON.stringify(posts[0].body.owner)), owner('A'));
      assert.equal(f.calls.some(call => call.path === '/api/restart'), false, 'must not fall into Classic restart');
    } finally { await f.close(); }
  });

  await check('扩展页重启有写入的会话只提示一次，取消后不刷新或切到 Classic', async () => {
    const f = await fixture({ writes: true });
    try {
      f.select('A'); await tick();
      f.d.getElementById('navExtensions').click(); await tick(40);
      const more = f.d.querySelector('.extensions-more');
      more.click(); await tick();
      const before = f.calls.length;
      menuItem(f.d, '重启 Pi').click(); await tick();
      const layer = f.d.getElementById('confirmLayer');
      assert.ok(!layer.hidden && layer.textContent.includes('待完成的写入'));
      assert.equal(f.d.activeElement.textContent, '取消');
      f.d.activeElement.click(); await tick();
      assert.ok(layer.hidden && more.isConnected);
      assert.deepEqual(f.calls.slice(before).filter(call => call.path === '/api/runtime-sessions'
        || call.path === '/api/restart' || call.path === '/api/extensions').map(call => call.body?.action), ['restart-impact']);
      assert.equal(f.w.runtimeLifecyclePending(f.ids.A), false);
    } finally { await f.close(); }
  });

  await check('休眠 Runtime 打开扩展页时重启被禁用，也不会回退 Classic 重启', async () => {
    const f = await fixture();
    try {
      f.select('D'); await tick();
      f.d.getElementById('navExtensions').click(); await tick(40);
      f.d.querySelector('.extensions-more').click(); await tick();
      const restart = menuItem(f.d, '重启 Pi');
      assert.ok(restart, 'missing restart item');
      assert.equal(restart.disabled, true, 'dormant Runtime has no running Pi to restart');
      restart.click(); await tick(40);
      assert.equal(f.calls.some(call => call.path === '/api/restart'), false);
      assert.equal(f.calls.some(call => call.path === '/api/runtime-sessions' && call.body?.action === 'restart'), false);
    } finally { await f.close(); }
  });

  await check('插件市场跟随当前会话请求，切换会话后重新读取安装状态', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick();
      f.d.getElementById('navExtensions').click(); await tick(40);
      f.d.getElementById('extensionsTabMarket').click(); await tick(40);
      const before = f.calls.filter(call => call.path === '/api/extensions/market' && call.method === 'GET');
      assert.ok(before.length, 'market should be read');
      assert.equal(before.at(-1).conversationId, f.ids.A);
      const cardState = () => f.d.querySelector('#extensionsTabPanel .extensions-market-card-foot')?.textContent.trim() || '';
      assert.equal(cardState(), '安装');
      f.w.setGitConversationScope(f.ids.B); await tick(60);
      const after = f.calls.filter(call => call.path === '/api/extensions/market' && call.method === 'GET');
      assert.ok(after.length > before.length, 'session switch should re-read market for the new project');
      assert.equal(after.at(-1).conversationId, f.ids.B);
      assert.equal(cardState(), '已安装');
    } finally { await f.close(); }
  });

  await check('技能页面的新数据不被同一会话的旧后台请求覆盖', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick(40);
      const old = f.holdSkills();
      const pending = f.w.loadSkillsBadge(); await tick();
      const page = f.holdSkills();
      f.d.getElementById('navSkills').click(); await tick(40);
      page.resolve({ total: 9, enabled: 9 }); await tick();
      assert.equal(f.d.getElementById('skillCount').textContent, '9');
      old.resolve({ total: 8, enabled: 8 }); await pending;
      assert.equal(f.d.getElementById('skillCount').textContent, '9');
    } finally { await f.close(); }
  });

  await check('助手消息结束、模型切换和打开上下文详情都刷新当前统计', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick(40);
      const count = () => f.calls.filter(c => c.body?.command?.type === 'get_session_stats').length;
      let before = count();
      const emit = event => f.w.observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'),
        eventSequence: f.w.runtimeStore.get(ids.A).cursor + 1, event });
      emit({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'toolUse' } });
      await tick();
      assert.equal(count(), ++before);
      emit({ type: 'response', command: 'set_model', success: true, id: 'switch' }); await tick();
      assert.equal(count(), ++before);
      f.d.getElementById('usageDetails').open = true; await tick();
      assert.equal(count(), ++before);
    } finally { await f.close(); }
  });

  await check('技能徽标只接受当前会话的最新读取：B 先返回后，A 的迟到结果不能覆盖', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick(40);
      const holdA = f.holdSkills(conversationId => conversationId === f.ids.A);
      void f.w.loadSkillsBadge(); await tick();
      f.select('B'); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '7');
      holdA.resolve({ total: 5, enabled: 5 }); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '7', 'stale A response must be ignored');
    } finally { await f.close(); }
  });

  await check('技能徽标 A→B→A 快速切换后，只写最后一次 A 的结果', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick(40);
      const firstA = f.holdSkills(conversationId => conversationId === f.ids.A);
      void f.w.loadSkillsBadge(); await tick();
      f.select('B'); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '7');
      const secondA = f.holdSkills(conversationId => conversationId === f.ids.A);
      f.select('A'); await tick(40);
      secondA.resolve({ total: 2, enabled: 2 }); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '2', 'latest A request should win');
      firstA.resolve({ total: 5, enabled: 5 }); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '2', 'older A response must not overwrite the latest A');
    } finally { await f.close(); }
  });

  await check('技能徽标在运行实例换代后丢弃旧 owner 的迟到结果', async () => {
    const f = await fixture();
    try {
      f.select('A'); await tick(40);
      const oldOwner = f.holdSkills(conversationId => conversationId === f.ids.A);
      void f.w.loadSkillsBadge(); await tick();
      f.replaceItem('A', { owner: owner('A', 'generation-2') }); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '2');
      oldOwner.resolve({ total: 5, enabled: 5 }); await tick(40);
      assert.equal(f.d.getElementById('skillCount').textContent, '2', 'old owner response must not overwrite the new instance');
    } finally { await f.close(); }
  });

  console.log(`\nruntime-scope-ui: ${passed}/${passed + failed} passed`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
