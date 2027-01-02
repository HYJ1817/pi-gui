'use strict';

// Exercise the real work surface, Planner and session header. The transport
// is read-only and in memory. No session activation, Pi or verification.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const html = fs.readFileSync(path.resolve(__dirname, '../public/index.html'), 'utf8');
const source = bundle(path.resolve(__dirname, '../public/session-plans.js')).code;
const tick = () => new Promise(resolve => setImmediate(resolve));
const target = { planId: 'p501', taskId: 'same', attempt: 1, conversationId: null };
const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function change(w, field, text) {
  field.value = text;
  field.dispatchEvent(new w.Event('input', { bubbles: true }));
}

function fixture(t) {
  const { window: w } = new JSDOM(html, { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => w.close());
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  const calls = [], scroll = [];
  w.HTMLElement.prototype.scrollIntoView = function () { scroll.push(this); };
  const task = { id: 'same', title: '同名任务', status: 'success', agent: 'batch', attempt: 2,
    attempts: [1, 2].map(attempt => ({ attempt, success: true, sessionId: attempt === 1 ? sessionId : 'other',
      review: { status: 'pending', revision: 0 } })) };
  const plan = { id: target.planId, projectRoot: '/fixture/A', title: '同名计划', status: 'completed', tasks: [task] };
  const list = { ok: true, hasProject: true, plans: [plan] };
  const agents = { ok: true, agents: [{ id: 'batch', name: 'Batch', available: true, capabilities: { resume: true } }] };
  const links = { ok: true, hasProject: true, sessionId, matches: [{ ...target, planTitle: plan.title, taskTitle: task.title }] };
  const routes = { '/api/plans': () => list, '/api/agents': () => agents,
    '/api/plans/relations': () => links, '/api/plans/p501': () => ({ ok: true, plan }) };
  w.fetch = async (url, options = {}) => {
    const key = url.split('?')[0];
    calls.push({ key, method: options.method || 'GET', id: options.headers?.['X-Pi-Gui-Planner-Conversation'] });
    const body = await routes[key]?.();
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  w.eval(source);
  Object.assign(w.S, { hasProject: true, cwd: '/fixture/A' });
  const find = selector => w.document.querySelector(selector);
  w.mountSessionPlans(find('#sessionPlans'));
  t.after(() => assert.deepEqual(calls.filter(c => c.method !== 'GET' || !routes[c.key]), []));
  return { w, find, plan, task, list, links, agents, calls, routes, scroll };
}

test('第 501 个同名计划直达历史尝试，返回仅触发一次，未额外读取计数', async t => {
  const { w, find, list, calls, scroll } = fixture(t);
  list.plans = Array.from({ length: 501 }, (_, i) => ({ id: 'p' + (i + 1), title: '同名计划', projectRoot: '/fixture/A' }));
  let returned = 0;
  w.openPlanner({ ...target, isScopeCurrent: () => true, returnToTasks: () => { returned++; w.showChat(); } });
  await tick();
  assert.equal(find('.planner-list .on').textContent.includes('同名计划'), true);
  const toggle = find('[data-attempt="1"] .planner-attempt-toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(w.document.activeElement, toggle);
  assert.ok(scroll.some(node => node.closest('[data-attempt="1"]')));
  assert.equal(calls.filter(c => c.key === '/api/plans').length, 1);
  const back = find('.planner-return-tasks');
  back.click();
  back.click();
  assert.equal(returned, 1);
});

test('返回按钮与命令共享确认，目标、计划、任务、折叠的审阅草稿均可取消保留或明确放弃', async t => {
  const { w, find, calls } = fixture(t);
  let returned = 0;
  const open = () => w.openPlanner({ ...target, returnToTasks() { returned++; w.showChat(); } });
  assert.equal(w.requestPlannerReturn(), false);
  w.openPlanner(target);
  await tick();
  assert.equal(w.requestPlannerReturn(), false);
  for (const selector of ['.planner-goal', '.planner-title', '.planner-task-desc', '.planner-rv-note-in']) {
    open();
    await tick();
    const before = calls.length;
    if (selector === '.planner-rv-note-in') find('[data-attempt="1"] .planner-rv-acts .primary').click();
    change(w, find(selector), '未保存的内容');
    if (selector === '.planner-rv-note-in') find('[data-attempt="1"] .planner-attempt-toggle').click();
    const back = find('.planner-return-tasks');
    back.focus();
    back.click();
    assert.equal(find('#confirmLayer').hidden, false);
    const cancel = find('#confirmCard .btn:not(.danger)');
    assert.equal(w.requestPlannerReturn(), true);
    assert.equal(find('#confirmCard .btn:not(.danger)'), cancel);
    cancel.click();
    await tick();
    assert.equal(find(selector).value, '未保存的内容');
    assert.equal(w.document.activeElement, back);
    assert.equal(w.requestPlannerReturn(), true);
    find('#confirmCard .danger').click();
    await tick();
    assert.equal(find('.planner-return-tasks'), null);
    assert.equal(w.requestPlannerReturn(), false);
    assert.equal(calls.length, before);
  }
  assert.equal(returned, 4);
});

test('旧确认不能放弃新输入、替换后的实例或已切换的工作区', async t => {
  const { w, find } = fixture(t);
  let returned = 0, valid = true;
  const open = () => w.openPlanner({ ...target, isScopeCurrent: () => valid, returnToTasks: () => returned++ });
  open();
  await tick();
  change(w, find('.planner-title'), '第一版');
  find('[data-attempt="1"] .planner-rv-acts .primary').click();
  for (const selector of ['.planner-goal', '.planner-task-title', '.planner-rv-note-in', '.planner-rv-opt:not(.on)']) {
    assert.equal(w.requestPlannerReturn(), true);
    const input = find(selector);
    if (input.tagName === 'BUTTON') input.click();
    else change(w, input, '更新后的内容');
    find('#confirmCard .danger').click();
    await tick();
    assert.equal(returned, 0);
    assert.equal(find('.planner-title').value, '第一版');
  }
  w.requestPlannerReturn();
  const stale = find('#confirmCard .danger');
  open();
  await tick();
  assert.equal(find('#confirmLayer').hidden, true);
  stale.click();
  await tick();
  assert.equal(returned, 0);
  change(w, find('.planner-goal'), '新目标');
  w.requestPlannerReturn();
  valid = false;
  find('#confirmCard .danger').click();
  await tick();
  assert.equal(returned, 0);
});

test('确认期间同一计划收到详情回执或原地执行更新，旧确认不能丢弃草稿', async t => {
  const { w, find, plan, routes, calls } = fixture(t);
  let returned = 0;
  w.openPlanner({ ...target, returnToTasks: () => returned++ });
  await tick();
  change(w, find('.planner-title'), '本地标题');
  find('[data-attempt="1"] .planner-rv-acts .primary').click();
  change(w, find('.planner-rv-note-in'), '本地审阅');
  const held = Promise.withResolvers();
  routes['/api/plans/p501'] = () => held.promise;
  const refresh = [...w.document.querySelectorAll('.planner-detail .ext-acts button')].find(b => b.textContent === '刷新');
  refresh.click();
  const before = calls.length;
  for (const update of [
    () => held.resolve({ ok: true, plan: { ...plan, title: '服务端标题' } }),
    () => w.onExecutionEvent({ kind: 'task_start', planId: target.planId, taskId: target.taskId, data: { attempt: 3 } }),
  ]) {
    assert.equal(w.requestPlannerReturn(), true);
    update();
    await tick();
    find('#confirmCard .danger').click();
    await tick();
    assert.equal(returned, 0);
    assert.equal(find('.planner-title').value, '本地标题');
    assert.equal(find('.planner-rv-note-in').value, '本地审阅');
  }
  assert.equal(calls.length, before);
  assert.equal(w.requestPlannerReturn(), true);
  w.setGitConversationScope('B');
  assert.equal(find('#confirmLayer').hidden, true);
  assert.equal(w.requestPlannerReturn(), false);
  assert.equal(returned, 0);
});

test('目标缺失、重复、跨项目或关联会话变化不落到最新尝试', async t => {
  const { w, plan, task, find } = fixture(t);
  const attempts = task.attempts;
  for (const [root, records] of [['/fixture/B', attempts], ['/fixture/A', attempts.slice(1)],
    ['/fixture/A', [...attempts, attempts[0]]], ['/fixture/A', [{ attempt: 1, sessionId: 'wrong' }]]]) {
    plan.projectRoot = root;
    task.attempts = records;
    w.openPlanner({ ...target, nativeSessionId: sessionId, isScopeCurrent: () => true });
    await tick();
    assert.equal(find('.planner-task'), null);
    assert.match(find('.planner-detail').textContent, /核对|变化/);
  }
});

test('关联任务带原生会话和尝试号，部分读取不冒充完整，旧按钮失效', async t => {
  const { w, find, links, calls } = fixture(t);
  links.partial = true;
  await w.refreshSessionPlans(sessionId);
  assert.match(find('#sessionPlans').textContent, /部分/);
  find('.sp-open').click();
  await tick();
  assert.equal(find('[data-attempt="1"] .planner-attempt-toggle').getAttribute('aria-expanded'), 'true');
  w.showChat();
  const before = calls.length;
  w.S.workspaceGeneration++;
  find('.sp-open').click();
  await tick();
  assert.equal(calls.length, before);
});

test('范围失效时拒绝挂载、迟到的列表、Agent 和返回回调', async t => {
  const { w, find, calls, routes, list, agents } = fixture(t);
  let valid = false, returned = 0;
  const focus = { ...target, isScopeCurrent: () => valid, returnToTasks: () => returned++ };
  w.openPlanner(focus);
  await tick();
  assert.equal(calls.length, 0);
  const gate = Promise.withResolvers();
  routes['/api/plans'] = async () => { await gate.promise; return list; };
  routes['/api/agents'] = async () => { await gate.promise; return agents; };
  valid = true;
  w.openPlanner(focus);
  const back = find('.planner-return-tasks');
  valid = false;
  gate.resolve();
  await tick();
  back.click();
  assert.equal(returned, 0);
  assert.equal(find('.agent-card,.planner-list .ext-item,.planner-title'), null);
  assert.ok(!calls.some(c => c.key === '/api/plans/p501'));
});

test('部分、空和读取失败分别呈现。Agent 重试区分安装、批处理、交互和未适配', async t => {
  const { w, find, list, agents, routes } = fixture(t);
  list.partial = true;
  list.plans = [];
  routes['/api/agents'] = () => ({ ok: false });
  w.openPlanner();
  await tick();
  assert.match(find('.planner-list').textContent, /部分/);
  assert.doesNotMatch(find('.planner-list').textContent, /还没有计划|（0）/);
  find('#plannerTabAgents').click();
  assert.match(find('.planner-agents').textContent, /失败/);
  assert.doesNotMatch(find('.planner-agents').textContent, /0 个/);
  agents.agents.push({ id: 'missing', name: 'Missing', available: false, reason: 'not-installed' },
    { id: 'unsupported', name: 'Unsupported', available: false, reason: 'not-adapted' },
    { id: 'error', name: 'Error', available: false, reason: 'detect-failed' });
  routes['/api/agents'] = () => agents;
  find('.planner-agents button').click();
  await tick();
  const text = find('.planner-agents').textContent;
  for (const word of ['批处理', '交互', '未安装', '未适配', '探测失败']) assert.ok(text.includes(word), word);
  assert.match(find('.agent-cap').textContent, /批处理续跑/);
  list.partial = false;
  w.openPlanner();
  await tick();
  assert.match(find('.planner-list').textContent, /还没有计划/);
});

test('无法确认归属的坏文件仍提示读取不全，好计划可打开和编辑，修复后重试清除提示', async t => {
  const { w, find, plan, list } = fixture(t);
  // Store deliberately returns a generic issue for files whose project owner
  // cannot be read. Its array length is not a verified broken-file count.
  list.broken = [{ error: '部分计划无法读取，请核对本地记录。' }];
  w.openPlanner();
  await tick();
  const warning = find('.planner-list [role="status"]');
  assert.ok(warning);
  assert.match(warning.textContent, /计划.*读取|读取.*计划/);
  assert.match(find('.planner-list .ext-item').textContent, new RegExp(plan.title));
  assert.doesNotMatch(warning.textContent, /1 个|（1）/);
  find('.planner-list .ext-item').click();
  await tick();
  assert.equal(find('.planner-title').value, plan.title);
  assert.equal(find('.planner-title').disabled, false);
  change(w, find('.planner-title'), '本地修改仍可编辑');
  list.broken = [];
  find('.planner-list [role="status"] button').click();
  await tick();
  assert.equal(find('.planner-list [role="status"]'), null);
  assert.equal(find('.planner-title').value, '本地修改仍可编辑');
  assert.match(find('.planner-list').textContent, /当前项目的计划（1）/);
});

test('无坏文件不留提示；无项目即使收到旧坏文件标记也不展示计划或诊断', async t => {
  const { w, find, list } = fixture(t);
  list.broken = [];
  w.openPlanner();
  await tick();
  assert.equal(find('.planner-list [role="status"]'), null);
  list.hasProject = false;
  list.broken = [{ error: '部分计划无法读取，请核对本地记录。' }];
  Object.assign(w.S, { hasProject: false, cwd: null });
  w.openPlanner();
  await tick();
  assert.equal(find('.planner-list .ext-item'), null);
  assert.equal(find('.planner-list [role="status"]'), null);
  assert.match(find('.planner-list').textContent, /尚未选择项目/);
  assert.doesNotMatch(find('.planner-list').textContent, /同名计划|未能读取/);
});

test('坏文件提示只导航到本机存储详情，检查仍需用户单独触发', async t => {
  const { w, find, list, calls } = fixture(t);
  list.broken = [{ error: '部分计划无法读取，请核对本地记录。' }];
  let opened = 0, inspected = 0;
  find('#navSystem').onclick = () => {
    opened++;
    const details = w.document.createElement('details');
    details.id = 'system-storage-details';
    const inspect = w.document.createElement('button');
    inspect.id = 'system-plan-inspect';
    inspect.onclick = () => inspected++;
    details.append(inspect);
    w.document.body.append(details);
  };
  w.openPlanner();
  await tick();
  const before = calls.length;
  [...w.document.querySelectorAll('.planner-list [role="status"] button')]
    .find(button => button.textContent === '检查本机计划存储').click();
  assert.equal(opened, 1);
  assert.equal(inspected, 0);
  assert.equal(calls.length, before);
  assert.equal(find('#system-storage-details').open, true);
  assert.equal(w.document.activeElement, find('#system-plan-inspect'));
});

test('A → B → A 两种详情返回顺序，旧实例不能改写选择或回焦', async t => {
  const { w, routes, find, plan } = fixture(t);
  for (const order of [[0, 1], [1, 0]]) {
    const held = [Promise.withResolvers(), Promise.withResolvers()];
    let requests = 0;
    routes['/api/plans/p501'] = () => held[requests++].promise;
    w.openPlanner(target);
    await tick();
    w.setGitConversationScope('B');
    w.setGitConversationScope(null);
    assert.match(find('.planner-detail').textContent, /已切换/);
    w.openPlanner(target);
    await tick();
    assert.equal(requests, 2);
    for (const i of order) {
      held[i].resolve({ ok: true, plan: { ...plan, title: i ? 'current' : 'obsolete' } });
      await tick();
      assert.notEqual(find('.planner-title')?.value, 'obsolete');
    }
    assert.equal(find('.planner-title').value, 'current');
    assert.equal(w.document.activeElement, find('[data-attempt="1"] .planner-attempt-toggle'));
  }
});

test('A → B 清空旧计数和提示，切回 A 也不接收迟到的 badge，切换不发请求', async t => {
  const { w, routes, calls, find, list } = fixture(t);
  const badge = find('#planCount');
  const cleared = () => {
    assert.equal(badge.textContent, '');
    assert.equal(badge.title, '');
  };
  w.setGitConversationScope('A');
  list.activePlanId = target.planId;
  await w.loadPlannerBadge();
  assert.equal(badge.textContent, '1');
  assert.match(badge.title, /正在执行/);
  const gate = Promise.withResolvers();
  routes['/api/plans'] = () => gate.promise;
  const late = w.loadPlannerBadge();
  w.setGitConversationScope('B');
  cleared();
  w.setGitConversationScope('A');
  gate.resolve(list);
  await late;
  cleared();
  assert.deepEqual(calls.map(c => [c.key, c.id]), [['/api/plans', 'A'], ['/api/plans', 'A']]);
  routes['/api/plans'] = () => list;
  w.setGitConversationScope(null);
  w.openPlanner();
  await tick();
  assert.equal(badge.textContent, '1');
  const before = calls.length;
  w.beginWorkspaceSwitch('/fixture/B');
  cleared();
  assert.equal(calls.length, before);
});

test('同一会话 ID 更换 workspaceEpoch 时撤下旧 badge，无重读', async t => {
  const { w, find, calls } = fixture(t);
  const id = '11111111-1111-4111-8111-111111111111';
  const snapshot = workspaceEpoch => w.seedRuntimeSnapshot({ backendInstance: 'fixture', items: [{
    kind: 'project', conversationId: id, nativeSessionId: sessionId, lifecycle: 'dormant', activity: 'idle',
    revision: Number(workspaceEpoch), hasHistory: true, title: 'same', owner: null,
    workspace: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch, cwd: '/fixture/A' },
  }] });
  snapshot('1');
  assert.equal(w.runtimeStore.get(id).item.workspace.workspaceEpoch, '1');
  w.setGitConversationScope(id);
  await w.loadPlannerBadge();
  const badge = find('#planCount');
  assert.equal(badge.textContent, '1');
  snapshot('2');
  assert.equal(w.runtimeStore.get(id).item.workspace.workspaceEpoch, '2');
  assert.equal(badge.textContent, '');
  assert.equal(badge.title, '');
  assert.equal(calls.length, 1);
});

test('部分清单保留目标，匿名占用不解锁执行，迟到的 Agent 结果不替换编辑器', async t => {
  const { w, routes, list, find, plan, task, agents } = fixture(t);
  const held = Promise.withResolvers();
  routes['/api/agents'] = () => held.promise;
  list.partial = true;
  list.plans = [];
  plan.busy = true;
  task.status = 'failed';
  task.attempts[0].verificationSnapshot = { command: 'fixture-only' };
  w.openPlanner(target);
  await tick();
  const exact = find('[data-attempt="1"] .planner-attempt-toggle');
  const picker = find('.planner-task-row .ds-picker-trigger');
  assert.ok(picker.disabled);
  for (const label of ['开始执行', '重试', '运行验证']) {
    const buttons = [...w.document.querySelectorAll('.planner-detail button')].filter(b => b.textContent === label);
    assert.ok(buttons.length && buttons.every(b => b.disabled), label);
  }
  held.resolve(agents);
  await tick();
  assert.equal(picker.disabled, false);
  assert.equal(picker.dataset.value, 'batch');
  assert.equal(w.document.activeElement, exact);
  find('.planner-list button').click();
  await tick();
  assert.equal(find('.planner-title').value, plan.title);
  assert.equal(find('#planCount').textContent, '…');
});

test('无项目不读取目标，关联响应身份冲突时不能点击', async t => {
  const { w, calls, list, links, find } = fixture(t);
  list.hasProject = false;
  w.openPlanner(target);
  await tick();
  assert.equal(find('.planner-list .ext-item'), null);
  assert.match(find('.planner-list').textContent, /尚未选择项目/);
  assert.ok(!calls.some(c => c.key === '/api/plans/p501'));
  links.sessionId = 'different';
  await w.refreshSessionPlans(sessionId);
  assert.equal(find('.sp-open'), null);
});

// Load the actual lazy import used by delivery (the jsdom test bundler
// intentionally does not rewrite dynamic imports).
test('交付详情到 Planner 的第二次读取重新核对原生会话，不接受替换的同号尝试', async t => {
  const { w, find, routes, links, task, calls } = fixture(t);
  const globals = { window: w, document: w.document, localStorage: w.localStorage, sessionStorage: w.sessionStorage,
    MutationObserver: w.MutationObserver, CustomEvent: w.CustomEvent, fetch: w.fetch,
    requestAnimationFrame: w.requestAnimationFrame.bind(w), cancelAnimationFrame: w.cancelAnimationFrame.bind(w) };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
  }
  const { showSessionDelivery } = await import('../public/session-delivery.js');
  const { S } = await import('../public/state.js');
  Object.assign(S, { cwd: '/fixture/A', hasProject: true });
  routes['/api/git/status'] = () => ({ ok: true, isRepo: false });
  const host = w.document.createElement('div');
  w.document.body.append(host);
  links.partial = true;
  await showSessionDelivery(host, { conversationId: 'classic-chat', sessionId }, null, () => true);
  assert.match(host.textContent, /部分关联记录/);
  const open = host.querySelector('.delivery-attempt button');
  task.attempts[0].sessionId = 'different-native';
  await open.onclick();
  await tick();
  assert.match(find('.planner-detail').textContent, /无法核对/);
  assert.equal(find('.planner-task'), null);
  task.attempts[0].sessionId = sessionId;
  await open.onclick();
  await tick();
  assert.equal(w.document.activeElement, find('[data-attempt="1"] .planner-attempt-toggle'));
  assert.equal(calls.filter(c => c.key === '/api/plans/p501').length, 3);
});
