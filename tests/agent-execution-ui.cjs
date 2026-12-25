/* Agent 执行过程 UI：任务列表、工具折叠文案、回到底部按钮。
 *
 * 分三层：
 *   1. 纯契约：Pi 扩展的校验/保留规则、服务端 Runtime 窄投影、前端历史归并；
 *   2. 真实模块 + jsdom：Classic 实时/历史、Runtime store/view、多会话隔离、
 *      滚动按钮只操作传入的容器；
 *   3. CSS 契约：默认折叠、长标题换行、44px 圆钮、hover 箭头、reduced-motion。
 *
 * jsdom 不做布局也不跑动画，所以像素级验收不在这里假装完成；真实截图由
 * 浏览器验收集另行产出。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ROOT, PUB, url, text, tick: flush, runSessionSuite } = require('./fixtures/session-ux.cjs');

const serverUrl = rel => pathToFileURL(path.join(ROOT, rel)).href;

runSessionSuite(async ({ ok, equal, deep, stats, mountPage }) => {
  const ext = await import(pathToFileURL(path.join(ROOT, 'extensions/pi-gui-plan/index.js')).href);
  const projection = await import(serverUrl('server/plan-projection.js'));

  /* ================= 1. 扩展：真实状态机 ================= */
  console.log('Pi 扩展契约');
  const tasks = (...items) => ({ tasks: items.map(([id, status, title = id]) => ({ id, title, status })) });

  function extensionHarness(branch = []) {
    const handlers = new Map(), tools = new Map();
    const pi = { on: (name, fn) => handlers.set(name, fn), registerTool: tool => tools.set(tool.name, tool) };
    ext.default(pi);
    const ctx = { sessionManager: { getBranch: () => branch } };
    const exec = tools.get('gui_plan').execute;
    const fire = (name, event = {}) => handlers.get(name)?.(event, ctx);
    return { tools, exec, fire, ctx };
  }

  deep(ext.normalizePlanInput({ tasks: [{ id: 'a', title: 'A', status: 'running' }] }).tasks[0].status,
    'in_progress', '扩展把 running 归一成 in_progress');
  ok('扩展拒绝空列表', ext.normalizePlanInput({ tasks: [] }).ok === false);
  ok('扩展拒绝重复 id', ext.normalizePlanInput(tasks(['a', 'pending'], ['a', 'completed'])).ok === false);
  ok('扩展拒绝未知状态', ext.normalizePlanInput(tasks(['a', 'finished'])).ok === false);
  ok('扩展拒绝无标题任务', ext.normalizePlanInput({ tasks: [{ id: 'a', title: '  ', status: 'pending' }] }).ok === false);

  {
    const h = extensionHarness();
    await h.fire('session_start');
    await h.fire('before_agent_start', { messageType: 'user' });
    const first = await h.exec('c1', tasks(['a', 'in_progress'], ['b', 'pending']));
    equal(first.details.counts.total, 2, '首次调用建立完整任务列表');
    equal(first.details.counts.completed, 0, '首次调用不伪造完成数');
    ok('首次调用带真实运行 id', typeof first.details.turnId === 'string' && first.details.turnId.length > 0);
    const second = await h.exec('c2', tasks(['a', 'completed'], ['b', 'in_progress']));
    equal(second.details.turnId, first.details.turnId, '同一 run 内的计划更新复用 turnId');
    const replanned = await h.exec('c3', tasks(['b', 'pending'], ['c', 'pending']));
    deep(replanned.details.tasks.map(t => [t.id, t.status, t.retained === true]),
      [['b', 'pending', false], ['c', 'pending', false], ['a', 'completed', true]],
      '重新规划漏掉已完成任务时保留真实完成记录');
    await h.fire('agent_settled');
    await h.fire('before_agent_start', { messageType: 'user' });
    const nextTurn = await h.exec('c4', tasks(['d', 'pending']));
    deep(nextTurn.details.tasks.map(t => t.id), ['d'], '新一轮不复用上一轮完成记录');
    ok('真正的新任务生成新的 turnId',
      typeof nextTurn.details.turnId === 'string' && nextTurn.details.turnId !== first.details.turnId);
    const bad = await h.exec('c5', tasks(['x', 'pending'], ['x', 'pending']));
    ok('非法更新返回 isError，而不是静默修数据', bad.isError === true && bad.details.error === 'invalid_plan');
  }

  {
    const branch = [{ type: 'message', message: { role: 'toolResult', toolName: 'gui_plan', details: {
      version: 1, tool: 'gui_plan', tasks: [{ id: 'done', title: '已完成', status: 'completed' }],
      counts: { total: 1, completed: 1 }, revision: 4, updatedAt: 1,
    } } }];
    const h = extensionHarness(branch);
    await h.fire('session_start');
    const next = await h.exec('c1', tasks(['todo', 'pending']));
    deep(next.details.tasks.map(t => [t.id, t.retained === true]), [['todo', false], ['done', true]],
      '扩展重启后从真实 toolResult details 重建并保留完成项');
  }

  /* ================= 2. 服务端 Runtime 窄投影 ================= */
  console.log('Runtime 计划投影');
  const planArgs = { tasks: [
    { id: 'a', title: 'A', status: 'in_progress', secret: 'drop-me' },
    { id: 'b', title: 'B', status: 'completed' },
  ], explanation: 'note', extra: 'drop-me' };
  const projected = projection.projectPlanArgs('gui_plan', planArgs);
  equal(projected.tasks.length, 2, '只投影白名单任务字段');
  ok('未知字段被丢弃', !('extra' in projected) && !('secret' in projected.tasks[0]) && !('explanation' in projected.tasks[0]));
  equal(projected.counts.completed, 1, '投影重算完成数');
  ok('非计划工具不投影', projection.projectPlanArgs('bash', planArgs) === null);
  ok('非法状态整体拒绝', projection.projectPlanArgs('gui_plan', tasks(['a', 'finished'])) === null);
  ok('超过 100 项整体拒绝', projection.projectPlanArgs('gui_plan', { tasks: Array.from({ length: 101 }, (_, i) => ({ id: 't' + i, title: 'T', status: 'pending' })) }) === null);
  equal(projection.projectPlanArgs('gui_plan', { tasks: [{ id: 'a', title: 'x'.repeat(500), status: 'pending' }] }).tasks[0].title.length,
    300, '长标题按上限截断而不是无限转发');
  ok('结果投影必须带 tool + version', projection.projectPlanResult({ details: { version: 1, tasks: planArgs.tasks } }) === null
    && projection.projectPlanResult({ details: { tool: 'gui_plan', version: 2, tasks: planArgs.tasks } }) === null);
  equal(projection.projectPlanResult({ details: { tool: 'gui_plan', version: 1, tasks: planArgs.tasks, revision: 7 } }).revision,
    7, '合法结果投影保留真实 revision');
  equal(projection.projectPlanResult({ details: { tool: 'gui_plan', version: 1, tasks: planArgs.tasks, turnId: 'run-1' } }).turnId,
    'run-1', '结果投影保留真实 turnId');
  equal(projection.projectPlanResult({ details: { tool: 'gui_plan', version: 1, tasks: planArgs.tasks, turnId: 'not valid!' } }).turnId,
    null, '非法 turnId 不进入 Runtime 投影');

  /* ================= 3. Runtime 出站边界 ================= */
  console.log('Runtime 事件出站边界');
  const { projectRuntimeEvent } = await import(serverUrl('server/session-runtime.js'));
  const startProjected = projectRuntimeEvent({ type: 'tool_execution_start', toolCallId: 'p', toolName: 'gui_plan',
    args: planArgs, bridgeRun: 1 });
  ok('gui_plan start 只带白名单计划，不带原始 args', startProjected.plan?.tasks?.length === 2 && !('args' in startProjected));
  const readProjected = projectRuntimeEvent({ type: 'tool_execution_start', toolCallId: 't', toolName: 'read',
    args: { path: '/private/secret.txt' }, bridgeRun: 1 });
  ok('其它工具的 args 仍然被剥掉，也不产生 plan', !('args' in readProjected) && !('plan' in readProjected));
  const endProjected = projectRuntimeEvent({ type: 'tool_execution_end', toolCallId: 'p', isError: false,
    result: { details: { version: 1, tool: 'gui_plan', tasks: planArgs.tasks } }, bridgeRun: 1 });
  ok('gui_plan end 按 details 契约投影，不带原始 result', endProjected.plan?.counts?.completed === 1 && !('result' in endProjected));

  /* ================= 4. 前端历史归并 ================= */
  console.log('计划历史归并');
  const PM = await import(url('plan-model.js'));
  const norm = PM.normalizePlan({ tasks: [
    { id: 'a', title: 'A', status: 'completed' },
    { id: 'b', title: 'B', status: 'running', retained: true },
  ] });
  equal(norm.tasks[1].status, 'in_progress', '前端同样归一 running');
  equal(norm.completed, 1, '前端按真实状态重算完成数');
  ok('前端拒绝重复 id', PM.normalizePlan(tasks(['a', 'pending'], ['a', 'pending'])) === null);
  const entryDetails = { name: 'gui_plan', args: tasks(['a', 'pending']), details: {
    version: 1, tool: 'gui_plan', tasks: [{ id: 'a', title: 'A', status: 'completed' }],
  } };
  equal(PM.planFromToolEntry(entryDetails).tasks[0].status, 'completed', 'details 优先于 args（结束后的权威状态）');
  equal(PM.planFromToolEntry({ name: 'gui_plan', details: {
    version: 1, tool: 'gui_plan', tasks: [{ id: 'a', title: 'A', status: 'completed' }], turnId: 'run-1',
  } }).turnId, 'run-1', '计划 details 的真实 turnId 被保留');
  equal(PM.planFromToolEntry({ name: 'gui_plan', details: {
    version: 1, tool: 'gui_plan', tasks: [{ id: 'a', title: 'A', status: 'completed' }], turnId: 'not valid!',
  } }).turnId, null, '非法 turnId 不进入计划模型');
  equal(PM.planFromToolEntry({ name: 'gui_plan', args: tasks(['a', 'in_progress']), details: null }).tasks[0].status,
    'in_progress', '未完成调用退回 args（模型确实提交过）');
  ok('非计划 entry 不产生计划', PM.planFromToolEntry({ name: 'read', args: planArgs }) === null);
  ok('结束结果明确拒绝时不回退到 args',
    PM.planFromToolEntry({ name: 'gui_plan', args: planArgs,
      details: { version: 1, tool: 'gui_plan', error: 'invalid_plan' } }) === null);

  /* ================= 5. jsdom：Classic / Runtime / 按钮 ================= */
  const { w, d } = mountPage(async () => ({ ok: true, files: [], isRepo: false }));

  const M = await import(url('messages.js'));
  const T = await import(url('tools.js'));
  const P = await import(url('plan-live.js'));
  const { S } = await import(url('state.js'));
  const tick = (n = 10) => flush(n);

  console.log('Classic 历史');
  const planCall = (id, value) => ({ type: 'toolCall', id, name: 'gui_plan', arguments: value });
  const planResult = (id, value) => ({ role: 'toolResult', toolCallId: id, toolName: 'gui_plan',
    content: [text('ok')], details: { version: 1, tool: 'gui_plan', ...value } });
  const userMsg = value => ({ role: 'user', content: [text(value)] });
  const assistantTools = (...calls) => ({ role: 'assistant', content: calls, stopReason: 'stop' });
  const fullPlan = status => ({ tasks: [
    { id: 'inspect', title: '检查现有实现', status: 'completed' },
    { id: 'build', title: '实现并验证', status },
  ], counts: { total: 2, completed: 1 } });

  M.rebuildFromMessages([
    userMsg('做一个复杂任务'),
    assistantTools(planCall('p1', fullPlan('in_progress'))),
    planResult('p1', fullPlan('in_progress')),
  ]);
  equal(d.querySelectorAll('#stream .plan-card').length, 1, '历史里一张计划卡');
  equal(d.querySelectorAll('#stream .plan-item').length, 2, '计划行来自真实 details');
  equal(d.querySelector('#stream .plan-count').textContent, '1/2', '历史计数来自真实状态');
  equal(d.querySelectorAll('#stream .tl-item').length, 0, 'gui_plan 不再重复占据工具时间线');
  equal(d.querySelector('#stream .plan-head').getAttribute('aria-expanded'), 'true', '计划默认展开');

  M.rebuildFromMessages([
    userMsg('同一回合重新规划'),
    assistantTools(planCall('p1', fullPlan('in_progress'))),
    planResult('p1', fullPlan('in_progress')),
    assistantTools(planCall('p2', { tasks: [
      { id: 'inspect', title: '检查现有实现', status: 'completed' },
      { id: 'build', title: '实现并验证', status: 'completed' },
      { id: 'early', title: '早期完成项', status: 'completed', retained: true },
    ] })),
    planResult('p2', { tasks: [
      { id: 'inspect', title: '检查现有实现', status: 'completed' },
      { id: 'build', title: '实现并验证', status: 'completed' },
      { id: 'early', title: '早期完成项', status: 'completed', retained: true },
    ] }),
  ]);
  equal(d.querySelectorAll('#stream .plan-card').length, 1, '同一用户回合只显示一张计划卡');
  equal(d.querySelector('#stream .plan-count').textContent, '3/3', '卡内容取该回合最后一次有效更新');
  equal(d.querySelectorAll('#stream .plan-item[data-status="completed"]').length, 3, '保留的真实完成项全部显示');

  M.rebuildFromMessages([
    userMsg('第一回合'), assistantTools(planCall('p1', fullPlan('completed'))), planResult('p1', fullPlan('completed')),
    userMsg('第二回合'), assistantTools(planCall('p2', { tasks: [{ id: 'next', title: '下一件事', status: 'pending' }] })),
    planResult('p2', { tasks: [{ id: 'next', title: '下一件事', status: 'pending' }] }),
  ]);
  equal(d.querySelectorAll('#stream .plan-card').length, 2, '不同用户回合各自保留计划卡');
  equal(d.querySelectorAll('#stream .tl-item').length, 0, '两回合的计划工具都不进工具行');

  M.rebuildFromMessages([
    userMsg('非法计划不应画卡'),
    assistantTools(planCall('bad', { tasks: [{ id: 'x', title: 'X', status: 'finished' }] })),
    { role: 'toolResult', toolCallId: 'bad', toolName: 'gui_plan', content: [text('invalid')], isError: true,
      details: { version: 1, tool: 'gui_plan', error: 'invalid_plan' } },
  ]);
  equal(d.querySelectorAll('#stream .plan-card').length, 0, '失败/非法计划不画任务列表');

  M.rebuildFromMessages([
    userMsg('有合法 args 但扩展拒绝'),
    assistantTools(planCall('rejected', fullPlan('in_progress'))),
    { role: 'toolResult', toolCallId: 'rejected', toolName: 'gui_plan', content: [text('invalid')], isError: true,
      details: { version: 1, tool: 'gui_plan', error: 'invalid_plan' } },
  ]);
  equal(d.querySelectorAll('#stream .plan-card').length, 0, '扩展明确拒绝的结果不能回退 args 画卡');

  console.log('Classic 实时');
  M.clearThread();
  M.onMessageStart({ message: userMsg('实时任务') });
  T.onToolStart({ toolCallId: 'live-p1', toolName: 'gui_plan', args: fullPlan('in_progress') });
  equal(d.querySelectorAll('#stream .plan-card').length, 1, 'gui_plan start 立即出现任务列表');
  equal(S.tools.has('live-p1'), false, 'gui_plan 不注册工具条目');
  T.onToolEnd({ toolCallId: 'live-p1', isError: false, result: { details: { version: 1, tool: 'gui_plan', ...fullPlan('completed') } } });
  equal(d.querySelector('#stream .plan-count').textContent, '2/2', 'tool end 后按权威 details 更新');
  ok('完成后不留下 in_progress 文案', !d.querySelector('#stream .plan-state') || d.querySelector('#stream .plan-state').textContent === '');

  /* 运行中的补充指令是 steer：Pi 不会发新的 agent_start，所以它**不是**新任务。
   * 同一张卡继续更新，不能被误清空或另开一张。 */
  M.onMessageStart({ message: userMsg('运行中的补充指令') });
  T.onToolStart({ toolCallId: 'live-p2', toolName: 'gui_plan', args: { tasks: [{ id: 'n', title: '补充后的步骤', status: 'in_progress' }] } });
  equal(d.querySelectorAll('#stream .plan-card').length, 1, '运行中 steer 不新开卡');
  equal([...d.querySelectorAll('#stream .plan-card')].at(-1).querySelector('.plan-title')?.textContent || '',
    '任务列表', 'steer 后仍更新同一张当前卡');
  ok('steer 后当前卡显示补充后的真实任务', d.querySelector('#stream .plan-list')?.textContent.includes('补充后的步骤') === true);

  /* 真正的新任务：上一轮已经 settled，app.js 在随后的 agent_start 上打边界，
   * 再由用户消息消费。这里直接调用同一个边界钩子，避免把 app.js 的整棵
   * DOM 初始化搬进单测；顺序与真实事件一致：settled → agent_start → user。 */
  P.beginPlanTaskBoundary();
  M.onMessageStart({ message: userMsg('第二个实时任务') });
  T.onToolStart({ toolCallId: 'live-p3', toolName: 'gui_plan', args: { tasks: [{ id: 'n2', title: '新回合步骤', status: 'in_progress' }] } });
  equal(d.querySelectorAll('#stream .plan-card').length, 2, '真实新回合开新卡，旧卡保留');
  ok('旧卡保留的是上一轮真实任务，不被新回合覆盖',
    d.querySelectorAll('#stream .plan-card')[0].textContent.includes('补充后的步骤'));
  ok('新卡显示新回合的真实任务', d.querySelectorAll('#stream .plan-card')[1].textContent.includes('新回合步骤'));
  M.interruptActive();
  equal([...d.querySelectorAll('#stream .plan-card')].at(-1).querySelector('.plan-state').textContent,
    '未完成', '中断后 in_progress 显示「未完成」而不是继续转');

  M.clearThread();
  M.onMessageStart({ message: userMsg('非法实时计划') });
  T.onToolStart({ toolCallId: 'bad-p', toolName: 'gui_plan', args: { tasks: [] } });
  T.onToolEnd({ toolCallId: 'bad-p', isError: true, result: { details: { version: 1, tool: 'gui_plan', error: 'invalid_plan' } } });
  equal(d.querySelectorAll('#stream .plan-card').length, 0, '首次调用就非法时不留下空卡');

  console.log('Runtime store');
  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame } = await import(url('runtime-state.js'));
  const owner = (id, gen = 'one') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: gen, sessionId: 's-' + id });
  const item = (id, over = {}) => ({ conversationId: id, createdAt: '2026-01-01T00:00:00.000Z',
    workspace: { branch: 'branch-' + id, projectId: 'project' }, owner: owner(id), lifecycle: 'ready',
    activity: 'idle', attention: false, error: null, stop: null, revision: 1, ...over });
  runtimeStore.seed({ backendInstance: 'backend', items: [item('A'), item('B')] });
  const frame = (id, seq, event) => observeRuntimeFrame({ type: 'runtime_event', owner: owner(id), eventSequence: seq, event });

  /* 一个完整 run：agent_start → plan → 运行中 steer → 自动重试 → settled →
   * 新的 agent_start（真正的新任务）→ 新 plan。回合边界只由 Pi 的协议事件决定。 */
  frame('A', 1, { type: 'agent_start' });
  frame('A', 2, { type: 'tool_execution_start', toolCallId: 'p', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'a', title: 'A 步骤', status: 'in_progress' },
  ], counts: { total: 1, completed: 0 } } });
  equal(runtimeStore.get('A').plan.tasks[0].id, 'a', 'Runtime store 接收按白名单投影的计划');
  equal(runtimeStore.get('A').tools.length, 0, 'Runtime 工具行不收录 gui_plan');
  frame('A', 3, { type: 'tool_execution_end', toolCallId: 'p', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'a', title: 'A 步骤', status: 'completed' },
  ], counts: { total: 1, completed: 1 } } });
  equal(runtimeStore.get('A').plan.tasks[0].status, 'completed', 'Runtime end 用权威 details 覆盖');
  frame('A', 4, { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '运行中补充' }] } });
  equal(runtimeStore.get('A').plan.tasks[0].status, 'completed', '运行中 steer 的用户消息不清当前计划');
  frame('A', 5, { type: 'agent_start' });
  equal(runtimeStore.get('A').plan.tasks[0].status, 'completed', '自动重试/压缩的 agent_start 不清当前计划');
  frame('A', 6, { type: 'agent_settled' });
  equal(runtimeStore.get('A').plan.tasks[0].status, 'completed', 'settled 不清掉真实计划');
  frame('A', 7, { type: 'agent_start' });
  equal(runtimeStore.get('A').plan, null, '已 settled 后的 agent_start 才是新任务边界');
  equal(runtimeStore.get('A').timeline.filter(block => block.kind === 'plan').length, 1,
    '切换新任务时上一轮计划块仍留在时间线里');
  frame('A', 8, { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '第二个任务' }] } });
  frame('A', 9, { type: 'tool_execution_start', toolCallId: 'p2', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'b', title: 'A 新计划', status: 'pending' },
  ], counts: { total: 1, completed: 0 } } });
  frame('B', 1, { type: 'tool_execution_start', toolCallId: 'q', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'c', title: 'B 计划', status: 'pending' },
  ], counts: { total: 1, completed: 0 } } });
  equal(runtimeStore.get('A').plan.tasks[0].title, 'A 新计划', 'A 的计划不被 B 覆盖');
  equal(runtimeStore.get('B').plan.tasks[0].title, 'B 计划', 'B 的计划独立保存');
  equal(runtimeStore.get('A').timeline.filter(block => block.kind === 'plan').length, 2,
    '新回合的新计划是第二张卡，不是覆盖旧卡');

  const { createRuntimeConversation } = await import(url('runtime-conversation.js'));
  const { nativeConversationChildren } = await import(url('conversation-work-log.js'));
  const host = d.createElement('div'); host.id = 'agent-plan-runtime'; d.body.appendChild(host);
  const view = createRuntimeConversation({ host });
  view.show('A'); await tick();
  equal(host.querySelectorAll('.ui2-runtime-plan .plan-card').length, 2, 'Runtime 时间线保留两轮各自的计划卡');
  ok('Runtime 计划卡显示当前会话自己的任务', host.textContent.includes('A 步骤')
    && host.textContent.includes('A 新计划') && !host.textContent.includes('B 计划'));
  view.show('B'); await tick();
  ok('切到 B 只显示 B 的计划', host.textContent.includes('B 计划') && !host.textContent.includes('A 新计划'));
  view.show('A'); await tick();
  ok('切回 A 恢复 A 的两轮计划', host.textContent.includes('A 步骤') && host.textContent.includes('A 新计划')
    && !host.textContent.includes('B 计划'));
  /* 扩展明确拒绝的更新（end 不带 plan）：start 时乐观显示的列表必须退回，
   * 不能留在界面上冒充「已被接受的计划」。与 Classic plan-live 同一语义。 */
  frame('A', 10, { type: 'tool_execution_start', toolCallId: 'rejected', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'c', title: 'A 被拒绝的新计划', status: 'pending' },
  ], counts: { total: 1, completed: 0 } } });
  equal(runtimeStore.get('A').plan.tasks[0].title, 'A 被拒绝的新计划', 'Runtime start 先乐观显示提交的列表');
  frame('A', 11, { type: 'tool_execution_end', toolCallId: 'rejected', isError: true });
  equal(runtimeStore.get('A').plan.tasks[0].title, 'A 新计划', '被拒绝的 Runtime 计划更新回退到上一张');
  await tick();
  ok('被拒绝的列表没有留在 Runtime 视图', host.textContent.includes('A 新计划') && !host.textContent.includes('A 被拒绝的新计划'));
  equal(host.querySelectorAll('.ui2-runtime-plan .plan-card').length, 2, '被拒绝的更新不新增也不删除计划卡');

  /* 运行中的 steer 用户消息：同一回合，计划块必须保持可见，不能被隐藏。 */
  frame('A', 12, { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '运行中补充' }] } });
  await tick();
  ok('运行中 steer 后 Runtime 计划块保持可见', host.querySelector('.ui2-runtime-plan')?.hidden === false
    && host.querySelectorAll('.ui2-runtime-plan .plan-card').length === 2
    && [...host.querySelectorAll('.ui2-runtime-plan')].at(-1).textContent.includes('A 新计划'));
  equal(runtimeStore.get('A').plan.tasks[0].title, 'A 新计划', 'steer 不切换当前计划');

  frame('A', 13, { type: 'message_start', message: { role: 'assistant' } });
  frame('A', 14, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '可显示的思考' } });
  await tick();
  ok('Runtime 思考标题在流式中标「生成中」', host.querySelector('.ui2-runtime-thinking-head')?.textContent.includes('生成中') === true);
  frame('A', 15, { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted',
    content: [{ type: 'thinking', thinking: '可显示的思考' }] } });
  await tick();
  ok('Runtime 思考被真实中断后标「已中断」，内容保留',
    host.querySelector('.ui2-runtime-thinking-head')?.textContent.includes('已中断') === true
    && host.querySelector('.ui2-runtime-thinking-body')?.textContent === '可显示的思考');
  ok('思考结束不挤掉计划块', host.querySelectorAll('.ui2-runtime-plan .plan-card').length === 2);

  /* 旧 Runtime 代次的迟到计划事件必须被挡住，不能覆盖新计划。 */
  const stalePlan = observeRuntimeFrame({ type: 'runtime_event', owner: owner('A', 'old'), eventSequence: 99,
    event: { type: 'tool_execution_start', toolCallId: 'stale', toolName: 'gui_plan', plan: { version: 1, tasks: [
      { id: 'stale', title: '旧代次计划', status: 'pending' },
    ], counts: { total: 1, completed: 0 } } } });
  await tick();
  ok('旧代次计划事件被拒绝且不进入视图', stalePlan === false
    && runtimeStore.get('A').plan.tasks[0].title === 'A 新计划'
    && !host.textContent.includes('旧代次计划')
    && host.querySelectorAll('.ui2-runtime-plan .plan-card').length === 2);

  /* 再来一次真正的新任务：settled → agent_start → user → plan。
   * 两张旧卡必须都还在，第三张卡承载新计划。 */
  frame('A', 16, { type: 'agent_settled' });
  frame('A', 17, { type: 'agent_start' });
  equal(runtimeStore.get('A').plan, null, '新任务边界清掉当前计划指针');
  await tick();
  equal(host.querySelectorAll('.ui2-runtime-plan .plan-card').length, 2, '新任务边界不删除历史计划卡');
  frame('A', 18, { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '第三个任务' }] } });
  frame('A', 19, { type: 'tool_execution_start', toolCallId: 'p3', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'd', title: 'A 第三计划', status: 'in_progress' },
  ], counts: { total: 1, completed: 0 } } });
  await tick();
  const planCards = [...host.querySelectorAll('.ui2-runtime-plan .plan-card')];
  ok('第三轮新计划开第三张卡，前两轮真实计划都保留', planCards.length === 3
    && planCards[0].textContent.includes('A 步骤') && planCards[1].textContent.includes('A 新计划')
    && planCards[2].textContent.includes('A 第三计划'));
  view.dispose();

  console.log('Runtime 工具折叠与真实顺序');
  runtimeStore.seed({ backendInstance: 'backend', items: [item('T', { activity: 'running' }), item('U')] });
  const toolsHost = d.createElement('div'); d.body.appendChild(toolsHost);
  const toolsView = createRuntimeConversation({ host: toolsHost });
  const startTool = (id, name) => frame('T', ++toolSeq, { type: 'tool_execution_start', toolCallId: id, toolName: name });
  const endTool = (id, name, isError, durationMs) => frame('T', ++toolSeq, { type: 'tool_execution_end', toolCallId: id, toolName: name, isError, durationMs });
  let toolSeq = 0;
  frame('T', ++toolSeq, { type: 'agent_start' });
  frame('T', ++toolSeq, { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: '执行任务' }] } });
  frame('T', ++toolSeq, { type: 'message_start', message: { role: 'assistant' } });
  frame('T', ++toolSeq, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '先想想' } });
  startTool('t1', 'bash'); startTool('t2', 'read');
  toolsView.show('T'); await tick();
  const toolGroup = () => toolsHost.querySelector('.ui2-runtime-tools .tl-group');
  const toolWork = () => toolGroup().closest('[data-conversation-work]');
  const toolHead = () => toolWork().querySelector('.conversation-work-head');
  const toolList = () => toolWork().querySelector('.conversation-work-list');
  const toolRows = () => [...toolsHost.querySelectorAll('.ui2-runtime-tool')];
  deep(toolRows().slice(0, 2).map(node => node.dataset.toolName), ['bash', 'read'], '组内工具保持真实调用顺序');
  equal(toolGroup().querySelector('.tl-group-head').textContent, '工具调用 · 2 次', '工具组标题显示真实次数');
  equal(toolGroup().querySelector('.ui2-tool-state').textContent, '运行中 2', '运行中的组摘要来自真实状态');
  equal(toolList().hidden, false, '运行中的工作记录默认展开');
  equal(toolHead().getAttribute('aria-expanded'), 'true', '运行中展开时 aria-expanded=true');
  equal(toolGroup().querySelectorAll('.ui2-runtime-tool[data-tool-name="gui_plan"]').length, 0, 'gui_plan 不进入工具行');
  endTool('t2', 'read', false, 1200); endTool('t1', 'bash', true, 300);
  await tick();
  equal(toolGroup().querySelector('.ui2-tool-state').textContent, '失败 1 · 成功 1', '组摘要区分失败与成功，不靠工具调用数猜进度');
  equal(toolList().hidden, false, '有失败的工作记录不自动隐藏错误');

  toolHead().click();
  await tick();
  equal(toolList().hidden, true, '用户仍可显式收起工作记录');
  toolHead().click();
  await tick();
  equal(toolHead().getAttribute('aria-expanded'), 'true', '重新展开后 aria-expanded=true');
  startTool('t3', 'write');
  await tick();
  equal(toolGroup().querySelector('.tl-group-head').textContent, '工具调用 · 3 次', '新工具到达后组标题按真实次数更新');
  equal(toolList().hidden, false, '新工具到达不打断用户已展开的工作记录');
  equal(toolRows().at(-1).querySelector('.tl-more').hidden, true, '单条工具详情默认折叠（不伪造参数）');
  /* 正文在工具之后到达时另起一段，不能并回更早的位置而改变真实顺序。 */
  frame('T', ++toolSeq, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '阶段结论' } });
  await tick();
  const outputNodes = nativeConversationChildren(toolsHost.querySelector('.rtc-output')).filter(node => node.nodeType === 1);
  const kindOf = node => node.dataset?.role || (node.classList.contains('ui2-runtime-thinking') ? 'thinking'
    : node.classList.contains('ui2-runtime-tools') ? 'tools' : node.className);
  deep(outputNodes.map(kindOf), ['user', 'thinking', 'tools', 'assistant'],
    'Runtime 时间线按真实到达顺序排列 user → thinking → 工具 → 正文');

  /* 单工具组不摆「1 次」标题；详细信息仍默认收起。 */
  frame('T', ++toolSeq, { type: 'message_start', message: { role: 'assistant' } });
  startTool('s1', 'grep');
  await tick();
  const singleGroup = [...toolsHost.querySelectorAll('.ui2-runtime-tools .tl-group')].at(-1);
  equal(singleGroup.querySelector('.tl-group-head').hidden, true, '只有一项工具时不显示「工具调用 · 1 次」');
  equal(singleGroup.querySelector('.tl-list').hidden, false, '单工具行本身可见，详情默认折叠');
  equal(singleGroup.querySelector('.ui2-runtime-tool .tl-more').hidden, true, '单工具详情默认折叠');

  /* gui_plan 只呈现为计划卡，不重复出现在工具组。 */
  frame('T', ++toolSeq, { type: 'tool_execution_start', toolCallId: 'plan-t', toolName: 'gui_plan', plan: { version: 1, tasks: [
    { id: 'pt', title: '工具折叠验证', status: 'in_progress' },
  ], counts: { total: 1, completed: 0 } } });
  await tick();
  equal(toolsHost.querySelectorAll('.ui2-runtime-tool[data-tool-name="gui_plan"]').length, 0, 'gui_plan 不重复进入 Runtime 工具折叠');
  equal(toolsHost.querySelectorAll('.ui2-runtime-plan .plan-card').length, 1, 'gui_plan 只以计划卡出现一次');

  /* 展开状态按会话保存：切到 U 再切回 T，T 的组仍展开。 */
  frame('U', 1, { type: 'message_start', message: { role: 'assistant' } });
  frame('U', 2, { type: 'tool_execution_start', toolCallId: 'u1', toolName: 'bash' });
  frame('U', 3, { type: 'tool_execution_start', toolCallId: 'u2', toolName: 'read' });
  toolsView.show('U'); await tick();
  const uGroup = toolsHost.querySelector('.ui2-runtime-tools .tl-group');
  equal(uGroup.querySelector('.tl-list').hidden, false, '切到另一会话时该会话自己的运行中组按默认规则展开');
  toolsView.show('T'); await tick();
  equal(toolList().hidden, false, '切回原会话恢复用户自己的工作记录展开状态');
  toolsView.dispose();

  console.log('Runtime message_end 权威顺序');
  const endHost = d.createElement('div'); d.body.appendChild(endHost);
  const endView = createRuntimeConversation({ host: endHost });
  const endSeqs = new Map();
  const endFrame = (id, event) => {
    const seq = (endSeqs.get(id) || 0) + 1;
    endSeqs.set(id, seq);
    return frame(id, seq, event);
  };
  const endKinds = () => nativeConversationChildren(endHost.querySelector('.rtc-output')).filter(node => node.nodeType === 1).map(node => node.dataset?.role
    || (node.classList.contains('ui2-runtime-thinking') ? 'thinking'
      : node.classList.contains('ui2-runtime-tools') ? 'tools'
        : node.classList.contains('ui2-runtime-plan') ? 'plan' : node.className));
  const endText = () => [...endHost.querySelectorAll('.rtc-assistant-text')].map(node => node.textContent).join('\n');
  const endThinking = () => [...endHost.querySelectorAll('.ui2-runtime-thinking-body')].map(node => node.textContent);
  const showEnd = async id => { endView.show(id); await tick(); };

  /* 1. 只有 message_end：content 顺序就是最终 DOM 顺序，不能先补正文。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('M')] });
  endFrame('M', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('M', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '分析过程' },
    { type: 'text', text: '最终回答' },
  ] } });
  await showEnd('M');
  deep(endKinds(), ['thinking', 'assistant'], 'message_end 只有完整内容时按 content 顺序创建 Thinking → 正文');
  equal(endText(), '最终回答', 'message_end 的正文来自权威 content');
  deep(endThinking(), ['分析过程'], 'message_end 的 Thinking 来自权威 content');

  /* 2. 正文在 Thinking 之前，同样按 content 顺序。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('N')] });
  endFrame('N', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('N', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'text', text: '先回答' },
    { type: 'thinking', thinking: '后思考' },
  ] } });
  await showEnd('N');
  deep(endKinds(), ['assistant', 'thinking'], '正文在 Thinking 之前时保持 content 顺序');
  equal(endText(), '先回答', '正文在 Thinking 之前的正文内容正确');
  deep(endThinking(), ['后思考'], '正文在 Thinking 之前的 Thinking 内容正确');

  /* 3. 多次交错：每个真实段各自成块，顺序不合并、不前移。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('O')] });
  endFrame('O', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('O', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考二' },
    { type: 'text', text: '正文二' },
  ] } });
  await showEnd('O');
  deep(endKinds(), ['thinking', 'assistant', 'thinking', 'assistant'], 'Thinking 与正文多次交错时保持真实 content 顺序');
  deep(endThinking(), ['思考一', '思考二'], '交错场景的两个 Thinking 段都保留且不合并');
  equal(endText(), '正文一\n正文二', '交错场景的两个正文段都保留且不合并');

  /* 4. 已有流式正文：message_end 覆盖权威文本，不重复显示旧 delta。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Q')] });
  endFrame('Q', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Q', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '流式草稿' } });
  await showEnd('Q');
  endFrame('Q', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '权威正文' }] } });
  await tick();
  equal(endHost.querySelectorAll('.rtc-assistant-text').length, 1, 'message_end 不重复创建流式正文');
  equal(endText(), '权威正文', 'message_end 用权威正文覆盖流式草稿');

  /* 5. 用户展开 Thinking 后收到权威内容：复用原节点，展开状态不丢。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('R')] });
  endFrame('R', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('R', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '流式思考' } });
  await showEnd('R');
  const thinkingNode = endHost.querySelector('.ui2-runtime-thinking');
  thinkingNode.open = true;
  thinkingNode.dispatchEvent(new w.Event('toggle'));
  endFrame('R', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '权威思考' },
    { type: 'text', text: '答案' },
  ] } });
  await tick();
  ok('message_end 复用已展开的 Thinking 节点', endHost.querySelector('.ui2-runtime-thinking') === thinkingNode);
  equal(thinkingNode.open, true, 'message_end 不收回用户已展开的 Thinking');
  equal(thinkingNode.querySelector('.ui2-runtime-thinking-body').textContent, '权威思考', '复用的 Thinking 被权威文本覆盖');
  deep(endKinds(), ['thinking', 'assistant'], '流式 Thinking 之后补正文时保持 Thinking 在前');

  /* 6. 中断与空正文：保留真实流式内容，只标真实状态。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('S')] });
  endFrame('S', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('S', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '已输出' } });
  await showEnd('S');
  endFrame('S', { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [] } });
  await tick();
  equal(endText(), '已输出', '中断且 content 为空时保留真实流式正文');
  equal(endHost.querySelector('.rtc-timeline-message[data-role="assistant"]')?.dataset.state, 'interrupted', '中断正文标 interrupted');

  runtimeStore.seed({ backendInstance: 'backend', items: [item('W')] });
  endFrame('W', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('W', { type: 'tool_execution_start', toolCallId: 'w1', toolName: 'read' });
  endFrame('W', { type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', content: [
    { type: 'thinking', thinking: '中断前的思考' },
  ] } });
  await showEnd('W');
  deep(endKinds(), ['tools', 'thinking'], '已发生的工具事件位置不被 message_end 内容移动到后面');
  equal(endHost.querySelector('.ui2-runtime-thinking')?.dataset.state, 'interrupted', '仅 Thinking 的中断消息标 interrupted');

  /* 7. 没有 message_start，只有 message_end：仍按权威 content 建块。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('X')] });
  endFrame('X', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '无流式思考' },
    { type: 'text', text: '无流式正文' },
  ] } });
  await showEnd('X');
  deep(endKinds(), ['thinking', 'assistant'], '没有 message_start 时仍按 message_end 顺序建块');

  /* 8. message_end 里的 toolCall 不伪造成已执行的工具节点。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Y')] });
  endFrame('Y', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Y', { type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'text', text: '准备调用' },
    { type: 'toolCall', id: 'y1', name: 'read', arguments: { path: 'SECRET' } },
  ] } });
  await showEnd('Y');
  deep(endKinds(), ['assistant'], 'message_end 不创建尚未执行的工具节点');
  equal(endHost.querySelectorAll('.ui2-runtime-tool').length, 0, '没有 tool_execution_start 就不显示工具行');

  console.log('Runtime message_end 补建顺序');
  const endBlocks = id => runtimeStore.get(id).timeline;
  const endDataKinds = id => endBlocks(id).map(block => block.kind);
  const endDataTexts = id => endBlocks(id).map(block => block.text ?? '');
  const { contentSegments: segmentsOf, MAX_CONTENT_SEGMENTS } = await import(url('runtime-timeline.js'));
  deep(segmentsOf([{ type: 'thinking', thinking: '甲' }, { type: 'thinking', thinking: '乙' }]).map(segment => [segment.kind, segment.text]),
    [['thinking', '甲\n\n乙']], '连续同类型 Thinking 合并为一段');
  deep(segmentsOf([{ type: 'text', text: '甲' }, { type: 'thinking', thinking: '乙' }, { type: 'text', text: '丙' }]).map(segment => segment.text),
    ['甲', '乙', '丙'], '正文与 Thinking 交错时按真实顺序分段');
  deep(segmentsOf([{ type: 'text', text: '甲' }, { type: 'toolCall', id: 'c1', name: 'read' }, { type: 'text', text: '乙' }]).map(segment => segment.text),
    ['甲', '乙'], '工具调用是 content 分段边界，两侧正文不合并');
  deep(segmentsOf([]), [], '空 content 不产生分段');
  deep(segmentsOf([null, 'bad', { type: 'image' }, { type: 'text', text: '' }]), [], '未知 content 类型与空文本被安全忽略');
  const manySegments = [];
  for (let i = 0; i < MAX_CONTENT_SEGMENTS + 20; i++) {
    manySegments.push(i % 2 ? { type: 'text', text: 't' + i } : { type: 'thinking', thinking: 'k' + i });
  }
  equal(segmentsOf(manySegments).length, MAX_CONTENT_SEGMENTS, 'content 分段数受 MAX_CONTENT_SEGMENTS 限制');

  /* 9. 用户报告的倒序场景：已有第一段 Thinking，最终补建正文与第二段 Thinking。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z1')] });
  endFrame('Z1', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z1', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  await showEnd('Z1');
  const z1FirstId = endBlocks('Z1')[0].id;
  const z1ThinkingNode = endHost.querySelector('.ui2-runtime-thinking');
  z1ThinkingNode.open = true;
  z1ThinkingNode.dispatchEvent(new w.Event('toggle'));
  const z1End = { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考二' },
  ] } };
  endFrame('Z1', z1End);
  await tick();
  deep(endDataKinds('Z1'), ['thinking', 'assistant', 'thinking'], '已有第一段 Thinking 时补建两段仍保持 content 顺序');
  deep(endDataTexts('Z1'), ['思考一', '正文一', '思考二'], '补建节点按 content 顺序携带权威文本');
  equal(endBlocks('Z1')[0].id, z1FirstId, '第一段 Thinking 复用流式节点，id 稳定');
  deep(endKinds(), endDataKinds('Z1'), '补建后的 DOM 顺序与数据层时间线顺序一致');
  ok(endHost.querySelector('.ui2-runtime-thinking') === z1ThinkingNode, '补建后续段时复用同一个 Thinking DOM 节点');
  equal(z1ThinkingNode.open, true, '补建后续段不收起用户已展开的 Thinking');
  const z1Ids = endBlocks('Z1').map(block => block.id);
  endFrame('Z1', z1End);
  await tick();
  deep(endBlocks('Z1').map(block => block.id), z1Ids, '重复/迟到的 message_end 不制造重复节点');
  deep(endDataTexts('Z1'), ['思考一', '正文一', '思考二'], '重复 message_end 不改变权威文本与顺序');

  /* 10. 已有第一段正文，最终补建 Thinking 与第二段正文。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z2')] });
  endFrame('Z2', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z2', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正文一' } });
  await showEnd('Z2');
  const z2FirstId = endBlocks('Z2')[0].id;
  endFrame('Z2', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文二' },
  ] } });
  await tick();
  deep(endDataKinds('Z2'), ['assistant', 'thinking', 'assistant'], '已有第一段正文时补建的 Thinking 与正文按 content 顺序定位');
  deep(endDataTexts('Z2'), ['正文一', '思考一', '正文二'], '补建节点文本正确');
  equal(endBlocks('Z2')[0].id, z2FirstId, '第一段正文复用流式节点，id 稳定');
  deep(endKinds(), endDataKinds('Z2'), 'DOM 与数据层顺序一致（正文 → Thinking → 正文）');

  /* 11. 两个已有节点之间补建多个缺失节点：插入后的前驱参与后续定位。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z3')] });
  endFrame('Z3', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z3', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  endFrame('Z3', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正文二' } });
  await showEnd('Z3');
  const z3Ids = endBlocks('Z3').map(block => block.id);
  equal(z3Ids.length, 2, '补建前已有 Thinking 与正文两个节点');
  endFrame('Z3', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考二' },
    { type: 'text', text: '正文二' },
  ] } });
  await tick();
  deep(endDataKinds('Z3'), ['thinking', 'assistant', 'thinking', 'assistant'], '两个已有节点之间补建多段仍按 content 顺序');
  deep(endDataTexts('Z3'), ['思考一', '正文一', '思考二', '正文二'], '中间补建段的文本与权威 content 一致');
  equal(endBlocks('Z3')[0].id, z3Ids[0], '首段 Thinking 的 id 保持不变');
  equal(endBlocks('Z3')[1].id, z3Ids[1], '第二个已有节点（正文）的 id 保持不变');
  deep(endKinds(), endDataKinds('Z3'), 'DOM 与数据层顺序一致（四段交错）');

  /* 12. 多个缺失节点全部排在最后一个已有节点之后（连续补建的链式定位）。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z4')] });
  endFrame('Z4', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z4', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  await showEnd('Z4');
  const z4FirstId = endBlocks('Z4')[0].id;
  endFrame('Z4', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考二' },
    { type: 'text', text: '正文二' },
  ] } });
  await tick();
  deep(endDataKinds('Z4'), ['thinking', 'assistant', 'thinking', 'assistant'], '全部缺失段接在已有节点之后时仍保持 content 顺序');
  deep(endDataTexts('Z4'), ['思考一', '正文一', '思考二', '正文二'], '三连补建不出现思考一 → 思考二 → 正文一的倒序');
  equal(endBlocks('Z4')[0].id, z4FirstId, '被复用的首段 Thinking id 稳定');
  deep(endKinds(), endDataKinds('Z4'), 'DOM 与数据层顺序一致（链式补建）');

  /* 13. 已有工具节点夹在正文与 Thinking 之间：不移动工具、不新建工具节点。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z5')] });
  endFrame('Z5', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z5', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正文一' } });
  endFrame('Z5', { type: 'tool_execution_start', toolCallId: 'z5t', toolName: 'read' });
  await showEnd('Z5');
  const z5Text = endBlocks('Z5').find(block => block.kind === 'assistant');
  const z5Tool = endBlocks('Z5').find(block => block.kind === 'tools');
  endFrame('Z5', { type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考一' },
  ] } });
  await tick();
  deep(endDataKinds('Z5'), ['assistant', 'thinking', 'tools'], '工具之前的正文与其后的 Thinking 按 content 顺序补齐');
  equal(endBlocks('Z5').filter(block => block.kind === 'tools').length, 1, 'message_end 不新建工具组');
  equal(endBlocks('Z5').find(block => block.kind === 'tools').id, z5Tool.id, '已有工具组的 block id 不变');
  ok(endBlocks('Z5').indexOf(z5Text) < endBlocks('Z5').indexOf(z5Tool), '正文仍然在工具组之前（不移动真实工具事件位置）');
  deep(endKinds(), endDataKinds('Z5'), 'DOM 与数据层顺序一致（含工具组）');

  /* 14. 流式已有 Thinking 与正文，最终内容再次交错：全部复用已有节点。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z6')] });
  endFrame('Z6', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z6', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  endFrame('Z6', { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正文一' } });
  await showEnd('Z6');
  const z6Ids = endBlocks('Z6').map(block => block.id);
  endFrame('Z6', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [
    { type: 'thinking', thinking: '思考一' },
    { type: 'text', text: '正文一' },
    { type: 'thinking', thinking: '思考二' },
    { type: 'text', text: '正文二' },
  ] } });
  await tick();
  deep(endDataKinds('Z6'), ['thinking', 'assistant', 'thinking', 'assistant'], '部分内容已流式出现时补齐剩余段保持顺序');
  deep(endBlocks('Z6').slice(0, 2).map(block => block.id), z6Ids, '已流式的 Thinking 与正文节点 id 保持不变');
  deep(endDataTexts('Z6'), ['思考一', '正文一', '思考二', '正文二'], '复用节点被权威文本覆盖，新增段文本正确');
  deep(endKinds(), endDataKinds('Z6'), 'DOM 与数据层顺序一致（部分流式）');

  /* 15. 错误消息携带不完整 content：保留真实流式 Thinking，正文补在其后。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z7')] });
  endFrame('Z7', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z7', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  await showEnd('Z7');
  endFrame('Z7', { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom', content: [
    { type: 'text', text: '部分正文' },
  ] } });
  await tick();
  deep(endDataKinds('Z7'), ['thinking', 'assistant'], '错误消息的流式 Thinking 保留，缺失正文补在其后');
  deep(endDataTexts('Z7'), ['思考一', '部分正文'], '错误消息的权威正文正确');
  equal(endBlocks('Z7')[0].state, 'error', '错误消息的 Thinking 标 error');
  equal(endBlocks('Z7')[1].state, 'error', '错误消息补建的正文标 error');

  /* 16. content 为空或只含未知类型：不补造空节点，已出现的流式内容保留。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('Z8')] });
  endFrame('Z8', { type: 'message_start', message: { role: 'assistant' } });
  endFrame('Z8', { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考一' } });
  await showEnd('Z8');
  endFrame('Z8', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop',
    content: [null, { type: 'image' }, { type: 'text', text: '' }] } });
  await tick();
  deep(endDataKinds('Z8'), ['thinking'], '空/未知 content 不产生空 block');
  deep(endDataTexts('Z8'), ['思考一'], '空/未知 content 不删除已出现的流式内容');
  equal(endBlocks('Z8')[0].state, 'complete', '丢弃未知 content 后仍按真实 stopReason 收尾');

  endView.dispose(); endHost.remove();

  console.log('历史执行时间线');
  const { timelineFromMessages, boundTimeline, MAX_BLOCKS } = await import(url('runtime-timeline.js'));
  const nativeHistory = [
    { role: 'user', timestamp: 1000, content: [{ type: 'text', text: '检查并修复' }] },
    { role: 'assistant', timestamp: 1100, stopReason: 'toolUse', content: [
      { type: 'thinking', thinking: '先看代码' },
      { type: 'text', text: '我先检查' },
      { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'SECRET_PATH', apiKey: 'SECRET_KEY' } },
      { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'SECRET_CMD' } },
      { type: 'toolCall', id: 'p1', name: 'gui_plan', arguments: { tasks: [{ id: 'x', title: '修复', status: 'in_progress' }] } },
    ] },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read', timestamp: 2300, isError: false,
      content: [{ type: 'text', text: 'SECRET_RESULT' + 'LONG_RAW_'.repeat(5000) }] },
    { role: 'toolResult', toolCallId: 'c2', toolName: 'bash', timestamp: 1400, isError: true, content: [{ type: 'text', text: 'SECRET_OUTPUT' }] },
    { role: 'toolResult', toolCallId: 'p1', toolName: 'gui_plan', content: [{ type: 'text', text: 'ok' }],
      details: { version: 1, tool: 'gui_plan', tasks: [{ id: 'x', title: '修复', status: 'completed' }] } },
    { role: 'assistant', timestamp: 2500, stopReason: 'stop', content: [{ type: 'text', text: '最终回答' }] },
  ];
  const recovered = timelineFromMessages(nativeHistory);
  deep(recovered.blocks.map(block => block.kind), ['user', 'thinking', 'assistant', 'tools', 'plan', 'assistant'],
    '历史按原生 message/content 顺序恢复，不按类别重排');
  deep(recovered.blocks[3].tools.map(tool => [tool.name, tool.state, tool.durationMs]),
    [['read', 'success', 1200], ['bash', 'error', 300]], '历史工具状态与耗时来自真实 toolResult');
  equal(recovered.blocks[4].plan.tasks[0].status, 'completed', '历史计划取最终 toolResult details 的真实状态');
  equal(recovered.blocks[2].text, '我先检查', '历史正文保留真实 assistant 文本');
  equal(recovered.blocks[5].text, '最终回答', '历史最终回答按真实位置恢复');
  /* content part 的真实交错顺序：工具之后的正文不能被并回工具之前。 */
  const interleaved = timelineFromMessages([
    { role: 'assistant', timestamp: 3100, stopReason: 'toolUse', content: [
      { type: 'text', text: '先说明' },
      { type: 'toolCall', id: 'i1', name: 'read', arguments: { path: 'SECRET_I1' } },
      { type: 'text', text: '工具之后' },
      { type: 'toolCall', id: 'i2', name: 'bash', arguments: { command: 'SECRET_I2' } },
    ] },
  ]);
  deep(interleaved.blocks.map(block => block.kind), ['assistant', 'tools', 'assistant', 'tools'],
    '历史保留一条 assistant 消息内 content 的真实交错顺序');
  deep(interleaved.blocks.filter(block => block.kind === 'assistant').map(block => block.text),
    ['先说明', '工具之后'], '后到的正文另起一段，不并回工具之前');

  /* 真实运行边界：扩展写入 details.turnId。同一 turnId 内跨 steer 的更新归并，
   * 不同 turnId 即使复用相同任务 id 也必须分开。 */
  const historyPlanResult = (id, turnId, tasks) => ({ role: 'toolResult', toolCallId: id, toolName: 'gui_plan', content: [{ type: 'text', text: 'ok' }],
    details: { version: 1, tool: 'gui_plan', tasks, counts: { total: tasks.length, completed: tasks.filter(t => t.status === 'completed').length },
      revision: 1, updatedAt: 1, ...(turnId ? { turnId } : {}) } });
  const historyPlanCall = (id, tasks) => ({ role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'toolCall', id, name: 'gui_plan', arguments: { tasks } },
  ] });
  const runHistory = timelineFromMessages([
    { role: 'user', content: [{ type: 'text', text: '任务一' }] },
    historyPlanCall('e1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    historyPlanResult('e1', 'run-1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    { role: 'user', content: [{ type: 'text', text: '执行中补充指令' }] },
    historyPlanCall('e2', [{ id: 'a', title: 'A', status: 'completed' }, { id: 'b', title: 'B', status: 'in_progress' }]),
    historyPlanResult('e2', 'run-1', [{ id: 'a', title: 'A', status: 'completed' }, { id: 'b', title: 'B', status: 'in_progress' }]),
    { role: 'user', content: [{ type: 'text', text: '新任务' }] },
    historyPlanCall('e3', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    historyPlanResult('e3', 'run-2', [{ id: 'a', title: 'A', status: 'in_progress' }]),
  ]);
  const runPlans = runHistory.blocks.filter(block => block.kind === 'plan');
  equal(runPlans.length, 2, '同一 turnId 的 steer 更新归并，新 turnId 另开卡');
  equal(runPlans[0].plan.tasks.find(task => task.id === 'a').status, 'completed', '归并卡保留同一任务的最新真实状态');
  equal(runPlans[1].plan.tasks[0].id, 'a', '不同真实任务可以复用相同任务 id');
  equal(runPlans[1].plan.tasks[0].status, 'in_progress', '新任务的相同 id 不继承上一任务状态');
  equal(runHistory.planBoundary, 'verified', '带 turnId 的历史标记为已验证运行边界');

  const legacyPlans = timelineFromMessages([
    { role: 'user', content: [{ type: 'text', text: '任务一' }] },
    historyPlanCall('l1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    historyPlanResult('l1', null, [{ id: 'a', title: 'A', status: 'in_progress' }]),
    { role: 'user', content: [{ type: 'text', text: '执行中补充指令' }] },
    historyPlanCall('l2', [{ id: 'a', title: 'A', status: 'completed' }]),
    historyPlanResult('l2', null, [{ id: 'a', title: 'A', status: 'completed' }]),
  ]);
  equal(legacyPlans.blocks.filter(block => block.kind === 'plan').length, 2,
    '缺少 turnId 时保守地按用户消息保留两张真实卡');
  equal(legacyPlans.planBoundary, 'unknown', '缺少 turnId 时明确标记计划归属未知');

  const mixed = timelineFromMessages([
    { role: 'user', content: [{ type: 'text', text: '任务一' }] },
    historyPlanCall('m1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    historyPlanResult('m1', 'run-1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
    { role: 'user', content: [{ type: 'text', text: '补充' }] },
    historyPlanCall('m2', [{ id: 'a', title: 'A', status: 'completed' }]),
    historyPlanResult('m2', null, [{ id: 'a', title: 'A', status: 'completed' }]),
  ]);
  equal(mixed.planBoundary, 'mixed', '新旧边界记录混用时标记为部分未知');
  equal(mixed.blocks.filter(block => block.kind === 'plan').length, 2, '旧记录不强行并入新运行');
  ok('历史投影不包含工具原始参数/输出/凭据（含超长输出）', !JSON.stringify(recovered.blocks).includes('SECRET')
    && !JSON.stringify(recovered.blocks).includes('SECRET_RESULT')
    && !JSON.stringify(recovered.blocks).includes('LONG_RAW_'));
  const manyBlocks = Array.from({ length: MAX_BLOCKS + 12 }, (_, index) => ({
    kind: 'assistant', text: 'block-' + index, state: 'complete', truncated: false,
  }));
  const boundedHistory = boundTimeline(manyBlocks);
  ok('超长历史时间线有界并标记截断，保留最近记录', boundedHistory.blocks.length <= MAX_BLOCKS
    && boundedHistory.truncated === true
    && boundedHistory.blocks.at(-1).text === 'block-' + (MAX_BLOCKS + 11)
    && !boundedHistory.blocks.some(block => block.text === 'block-0'));

  /* 历史接口的 execution 走同一条投影；截断时必须明确说明，不能静默少显示。 */
  const historyLocator = key => ({ conversationId: key, projectId: 'project', workspaceId: 'ws-' + key,
    workspaceEpoch: 'epoch', nativeSessionId: 's-' + key });
  const historicalItem = key => item(key, { owner: null, lifecycle: 'dormant', activity: 'idle',
    nativeSessionId: 's-' + key, workspace: { projectId: 'project', workspaceId: 'ws-' + key, workspaceEpoch: 'epoch' } });
  // Pi bash appends this status to any partial output. The next aborted
  // assistant may have no content, so no assistant bubble survives reload.
  const abortHistory = [
    { role: 'user', timestamp: 1000, content: [text('执行检查')] },
    { role: 'assistant', timestamp: 1100, stopReason: 'toolUse', content: [
      { type: 'toolCall', id: 'cmd', name: 'bash', arguments: { command: 'SECRET_CMD' } },
    ] },
    { role: 'toolResult', timestamp: 2100, toolName: 'bash', toolCallId: 'cmd', isError: true,
      content: [text('SECRET_OUTPUT\n\nCommand aborted')], details: {} },
    { role: 'assistant', timestamp: 2200, stopReason: 'aborted', content: [] },
  ];
  const interrupted = timelineFromMessages(abortHistory);
  deep(interrupted.blocks.map(block => block.kind), ['user', 'tools'], '中断恢复不添加空助手气泡');
  equal(interrupted.blocks[1].tools[0].state, 'interrupted', 'Pi 命令中断在刷新后仍为中断');
  ok('中断恢复不传递工具结果与参数', !JSON.stringify(interrupted).includes('SECRET'));
  const [request, calls, abortedResult, abortedResponse] = abortHistory;
  const { planHistory } = await import('../public/tool-history.js');
  const classicTool = rows => planHistory(rows).find(row => row.kind === 'tools').entries[0];
  equal(classicTool(abortHistory).status, 'interrupted', 'Classic 刷新与 Runtime 共用中断证据');
  equal(classicTool([request, calls, abortedResult, request, abortedResponse]).status, 'error', 'Classic 不跨用户回合改写失败');
  const recoveredStates = messages => timelineFromMessages(messages).blocks
    .flatMap(block => (block.tools || []).map(tool => tool.state));
  deep(recoveredStates([request, { ...calls, content: [{ ...calls.content[0], name: 'powershell' }] },
    { ...abortedResult, toolName: 'powershell' }, abortedResponse]), ['interrupted'], 'PowerShell 停止与 Bash 同样保留中断');
  deep(recoveredStates([request, calls, abortedResult, { ...abortedResponse, stopReason: 'stop' }]),
    ['error'], '工具输出本身不能证明中断');
  deep(recoveredStates([request, calls, abortedResult, request, abortedResponse]),
    ['error'], '下一轮中断不改写上一轮工具错误');
  deep(recoveredStates([request, { ...calls, content: [...calls.content,
    { type: 'toolCall', id: 'other', name: 'bash', arguments: {} }] }, abortedResult,
    { ...abortedResult, toolCallId: 'other', content: [text('Command aborted\n\nCommand exited with code 1')] },
    abortedResponse]), ['interrupted', 'error'], '同一批命令中真实失败保留，普通输出中的中断字样无效');
  runtimeStore.seed({ backendInstance: 'backend', items: [historicalItem('H'), historicalItem('K'), historicalItem('Stopped')] });
  global.fetch = async (requestUrl, options) => ({ ok: true, json: async () => {
    if (options?.body && JSON.parse(options.body).action === 'resume') return { ok: false, code: 'session_unavailable' };
    if (String(requestUrl).includes('conversationId=Stopped')) return {
      ok: true, locator: historyLocator('Stopped'), messages: [{ role: 'user', text: '执行检查' }],
      execution: { timeline: interrupted.blocks, truncated: false },
    };
    const isK = String(requestUrl).includes('conversationId=K');
    return isK
      ? { ok: true, locator: historyLocator('K'), messages: [{ role: 'user', text: 'K 的历史' }], truncated: false,
        execution: { timeline: [{ id: 'k1', kind: 'user', text: 'K 的历史', truncated: false }], truncated: false } }
      : { ok: true, locator: historyLocator('H'), messages: [{ role: 'user', text: '检查并修复' }, { role: 'assistant', text: '最终回答' }], truncated: true,
        execution: { timeline: recovered.blocks, truncated: true, planBoundary: 'unknown' } };
  } });
  const historyHost = d.createElement('div'); d.body.appendChild(historyHost);
  const historyView = createRuntimeConversation({ host: historyHost });
  historyView.show('H', { autoResume: false }); await tick();
  await tick(20);
  const historyKinds = nativeConversationChildren(historyHost.querySelector('.rtc-output')).filter(node => node.nodeType === 1).map(node => node.dataset?.historyPage || node.dataset?.role
    || (node.classList.contains('ui2-runtime-thinking') ? 'thinking'
      : node.classList.contains('ui2-runtime-tools') ? 'tools'
        : node.classList.contains('ui2-runtime-plan') ? 'plan' : node.className));
  deep(historyKinds, ['earlier', 'user', 'thinking', 'assistant', 'tools', 'plan', 'assistant', 'turn-outcome'],
    '截断历史提供更早消息入口，随后按真实顺序渲染并在轮次末尾显示终态');
  ok('历史轮次终态来自真实工具/回答状态', historyHost.querySelector('.turn-outcome')?.textContent.includes('已完成')
    && historyHost.querySelector('.turn-outcome')?.textContent.includes('1 次工具失败'));
  ok('历史恢复 Thinking 可见内容', historyHost.querySelector('.ui2-runtime-thinking-body')?.textContent === '先看代码');
  ok('历史恢复工具名/状态摘要', [...historyHost.querySelectorAll('.ui2-runtime-tool')].map(node => node.dataset.toolName).join(',') === 'read,bash');
  ok('历史恢复计划与最终回答', historyHost.textContent.includes('修复') && historyHost.textContent.includes('最终回答'));
  const historyDescription = historyHost.querySelector('.rtc-output').getAttribute('aria-description');
  ok('历史缺少运行边界时明确说明计划归属不确定', historyDescription.includes('归属不确定'));
  ok('历史截断说明留在历史区，不占用输入框', historyHost.querySelector('.rtc-state').hidden
    && !historyHost.querySelector('.rtc-state').textContent.includes('仅显示最近输出')
    && historyDescription.includes('仅显示最近部分') && historyDescription.includes('更早的执行记录已截断'));
  ok('历史视图不展示工具原始输出或参数', !historyHost.textContent.includes('SECRET'));

  historyView.show('Stopped', { autoResume: false }); await tick(20);
  const stoppedTitle = historyHost.querySelector('.conversation-work-title')?.textContent;
  ok('停止后刷新有中断证据但没有用户归属，不误报一项失败', () => assert.match(stoppedTitle, /^已中断(?: · 用时[^·]+)?$/));
  equal(historyHost.querySelector('.turn-outcome-label')?.textContent, '已中断', '停止后刷新保留中断终态');
  equal(historyHost.querySelector('.conversation-work-icon')?.dataset.icon, 'stop', '中断记录使用停止图标');

  historyView.show('K', { autoResume: false }); await tick(20);
  await tick(20);
  ok('切换会话后只显示 K 自己的历史，不串 H 的内容', historyHost.textContent.includes('K 的历史')
    && !historyHost.textContent.includes('最终回答') && !historyHost.textContent.includes('先看代码'));
  historyView.show('H'); await tick(20);
  ok('恢复失败只显示重试，历史截断说明仍可访问',
    historyHost.querySelector('.rtc-notice').textContent === '会话恢复失败'
    && !historyHost.querySelector('.rtc-retry-resume').hidden && historyHost.querySelector('.rtc-state').hidden
    && historyHost.querySelector('.rtc-output').getAttribute('aria-description').includes('更早的执行记录已截断'));
  historyView.dispose();
  global.fetch = w.fetch;

  console.log('统一会话视图');
  const dormantItem = key => item(key, { owner: null, lifecycle: 'dormant', nativeSessionId: 's-' + key, hasHistory: true,
    workspace: { projectId: 'project', workspaceId: 'ws-' + key, workspaceEpoch: 'epoch' } });
  const readyItem = (key, gen = 'one', over = {}) => item(key, { ...dormantItem(key), owner: owner(key, gen), lifecycle: 'ready', revision: 3, ...over });
  const locatorFor = key => ({ conversationId: key, projectId: 'project', workspaceId: 'ws-' + key,
    workspaceEpoch: 'epoch', nativeSessionId: 's-' + key });
  const A = dormantItem('UA'), B = readyItem('UB', 'one', { hasHistory: false }), C = dormantItem('UC');
  const blank = { ...dormantItem('UD'), nativeSessionId: null, hasHistory: false };
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [A, B, C, blank] });
  const commands = [], hydration = [], resumed = [], uploadReleases = [];
  let items = [A, B, C, blank], releasePrompt, releaseUpload, titleDraws = 0;
  global.fetch = async (requestUrl, options) => {
    const target = new URL(requestUrl, 'http://127.0.0.1').searchParams.get('conversationId');
    if (String(requestUrl).startsWith('/api/upload?')) return new Promise(resolve => {
      const finish = () => resolve({ ok: true, json: async () => ({ ok: true, id: 'uploaded', kind: 'text', chars: 7, text: '附件真实内容' }) });
      uploadReleases.push({ name: new URL(requestUrl, 'http://127.0.0.1').searchParams.get('name'), finish,
        conversation: JSON.parse(options.headers['X-Pi-Gui-Upload-Conversation']) });
      releaseUpload = finish;
    });
    const request = options?.body ? JSON.parse(options.body) : null;
    if (!request && target) return { ok: true, json: async () => ({ ok: true, locator: locatorFor(target), sessionId: 's-' + target,
      messages: [{ role: 'user', text: '归档任务 ' + target }], execution: { timeline: [
        { id: 'h1', kind: 'user', text: '归档任务 ' + target },
        { id: 'h2', kind: 'assistant', text: '归档答复 ' + target, state: 'complete' }
      ] } }) };
    if (request) commands.push(request);
    if (request?.action === 'resume') {
      const prior = items.find(entry => entry.conversationId === request.conversationId);
      const starting = { ...prior, lifecycle: 'starting', revision: 2, owner: { ...owner(prior.conversationId), sessionId: null } };
      items = items.map(entry => entry === prior ? starting : entry);
      return { ok: true, json: async () => ({ ok: true, owner: starting.owner, item: starting }) };
    }
    if (request?.command?.type === 'prompt') return new Promise(resolve => {
      releasePrompt = () => {
        const { owner, command } = request;
        const record = runtimeStore.get(owner.conversationId);
        const accepted = observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: record.cursor + 1,
          event: { type: 'response', id: command.id, command: 'prompt', success: true, data: { disposition: 'started' } } });
        assert.equal(accepted, true);
        resolve({ ok: true, json: async () => ({ ok: true }) });
      };
    });
    return { ok: true, json: async () => ({ ok: true, backendInstance: 'backend', items }) };
  };
  const unifiedHost = d.createElement('div'); d.body.appendChild(unifiedHost);
  const unifiedView = createRuntimeConversation({ host: unifiedHost, onTitle: () => { titleDraws++; },
    hydrate: async (id, expected) => {
      const record = runtimeStore.get(id);
      if (!record.needsNativeHistory) return;
      hydration.push(id);
      runtimeStore.history(id, [
        { role: 'user', content: [text('归档任务 ' + id)] },
        { role: 'assistant', content: [text('归档答复 ' + id)] },
      ], expected, record.cursor);
    }, onResume: (id, currentOwner) => resumed.push([id, currentOwner]) });
  unifiedView.show('UA'); await tick(20);
  const unifiedInput = unifiedHost.querySelector('.rtc-composer > textarea');
  const unifiedSend = unifiedHost.querySelector('.rtc-send');
  const unifiedOutput = unifiedHost.querySelector('.rtc-output');
  const typeUnified = value => { unifiedInput.value = value; unifiedInput.dispatchEvent(new w.Event('input')); };
  ok('普通会话不再重复显示并行操作栏、会话名或计数', !unifiedHost.querySelector('.rtc-head, .rtc-title, .rtc-controls, .runtime-resource-count'));
  ok('打开休眠会话直接显示归档并自动在后台恢复（不提前发 prompt）',
    unifiedOutput.textContent.includes('归档答复 UA')
    && commands.filter(c => c.action === 'resume' && c.conversationId === 'UA').length === 1
    && !commands.some(c => c.command?.type === 'prompt'));
  ok('休眠会话允许填写草稿', !unifiedInput.disabled);
  unifiedInput.focus(); typeUnified('历史会话的本地草稿');
  unifiedInput.blur(); unifiedView.show('UA'); await tick();
  equal(unifiedInput.value, '历史会话的本地草稿', '失焦并重选同一历史会话时未发送草稿不变');
  equal(runtimeStore.get('UA').draft, unifiedInput.value, '历史会话草稿写回自己的 store 记录');
  typeUnified('休眠会话新任务'); unifiedSend.click(); unifiedSend.click(); await tick(20);
  deep(commands.map(command => command.action), ['resume'], '重复点击只恢复一次，尚未就绪时不提交任务');
  unifiedView.show('UB'); await tick();
  ok('切到空会话没有等待占位文案', !unifiedOutput.textContent.includes('等待任务'));
  typeUnified('B 独立草稿');
  items = [readyItem('UA'), B, C, blank]; seedRuntimeSnapshot({ backendInstance: 'backend', items }); await tick(20);
  equal(commands.filter(command => command.command?.type === 'prompt').length, 1, '等待精确所有者就绪后只发送一次');
  deep(commands.find(command => command.command?.type === 'prompt')?.owner, owner('UA'), '切到 B 后发送仍使用 A 的已绑定所有者');
  deep(hydration, ['UA'], '发送前先读取 A 的已验证恢复记录');
  deep(resumed, [], '切到 B 后 A 的就绪结果不更改前台');
  equal(unifiedInput.value, 'B 独立草稿', '后台发送操作不覆盖 B 的草稿');
  releasePrompt?.(); await tick(20);
  const drawsBeforeBackgroundEvent = titleDraws;
  assert.equal(frame('UA', 2, { type: 'message_start', message: { role: 'user', content: [text('休眠会话新任务')] } }), true);
  equal(titleDraws, drawsBeforeBackgroundEvent, '后台输出不重画无关会话');
  unifiedView.show('UA'); await tick(20);
  ok('回到 A 看到归档前缀和一次实时消息', unifiedOutput.textContent.includes('归档答复 UA')
    && unifiedOutput.textContent.split('休眠会话新任务').length === 2 && !unifiedOutput.textContent.includes('归档答复 UC'));
  equal(unifiedInput.value, '', '确认发送后只清空 A 提交的草稿版本');
  unifiedView.show('UC'); await tick(20);
  typeUnified('不能发给替代进程'); unifiedSend.click(); await tick(20);
  items = [readyItem('UA'), B, readyItem('UC', 'replacement'), blank]; seedRuntimeSnapshot({ backendInstance: 'backend', items }); await tick(20);
  equal(commands.filter(command => command.command?.type === 'prompt').length, 1, '替代代次不能收到旧提交');
  equal(unifiedInput.value, '不能发给替代进程', '替代代次到达时保留未确认草稿');
  unifiedView.show('UD'); await tick(20);
  typeUnified('空白会话首条消息'); unifiedSend.click(); await tick(20);
  equal(commands.at(-1)?.conversationId, 'UD', '没有原生 ID 的空白会话可以启动');
  items = [readyItem('UA'), B, readyItem('UC', 'replacement'), readyItem('UD', 'one', { hasHistory: false })]; seedRuntimeSnapshot({ backendInstance: 'backend', items }); await tick(20);
  equal(commands.at(-1)?.command?.message, '空白会话首条消息', '初次绑定原生 ID 后发送一次');
  deep(resumed, [['UD', owner('UD')]], '当前空白会话就绪后只绑定自己的已确认所有者');
  releasePrompt?.(); await tick(20);
  equal(unifiedInput.value, '', '空白会话首次发送确认后清理草稿');
  const file = new w.File(['fixture'], '证据.txt', { type: 'text/plain' });
  const paste = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
  unifiedInput.dispatchEvent(paste); await tick(20);
  ok('普通会话复用文件上传入口且加载时禁用发送', Boolean(releaseUpload) && unifiedSend.disabled && paste.defaultPrevented);
  unifiedView.show('UB'); releaseUpload?.(); await tick(20);
  ok('A 的延迟上传不会出现于 B 的附件托盘', !unifiedHost.textContent.includes('证据.txt'));
  unifiedView.show('UD'); await tick(20);
  ok('切回 A 恢复上传成功的待发送附件', unifiedHost.querySelector('.ui3-attachment-card')?.textContent.includes('证据.txt'));
  unifiedSend.click(); await tick(20);
  ok('仅发送附件时复用原生文本文件格式和精确运行所有者', commands.at(-1)?.owner?.conversationId === 'UD'
    && commands.at(-1)?.command?.message?.includes('<pi-file name="证据.txt"') && commands.at(-1)?.command?.message?.includes('附件真实内容'));
  releasePrompt?.(); await tick(20);
  ok('确认后只移除已提交附件', !unifiedHost.querySelector('.ui3-attachment-card'));

  unifiedView.show('UA'); await tick(20);
  const attachButton = unifiedHost.querySelector('.rtc-attach');
  const pasteFile = name => {
    const event = new w.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files: [new w.File(['fixture'], name, { type: 'text/markdown' })] } });
    unifiedInput.dispatchEvent(event); return event;
  };
  pasteFile('A-owned.md'); await tick(20);
  unifiedView.show('UB'); await tick(20);
  pasteFile('B-owned.md'); await tick(20);
  const aUpload = uploadReleases.find(upload => upload.name === 'A-owned.md');
  const bUpload = uploadReleases.find(upload => upload.name === 'B-owned.md');
  const finishBUpload = bUpload?.finish;
  ok('普通会话拥有既有附件按钮，且两个会话的上传可并行等待', Boolean(attachButton) && uploadReleases.length === 3
    && aUpload?.conversation.conversationId === 'UA' && bUpload?.conversation.conversationId === 'UB' && Boolean(finishBUpload));
  aUpload?.finish(); await tick(20);
  ok('切走期间 A 上传完成不会画到 B 的附件托盘', () => {
    const pendingBCards = [...unifiedHost.querySelectorAll('.rtc-attachment-tray .ui3-attachment-card')];
    assert.equal(pendingBCards.length, 1, 'B 的托盘只保留自己的一张卡');
    assert.ok(pendingBCards[0].textContent.includes('B-owned.md'), 'B 的卡仍归 B');
    assert.deepEqual({ state: pendingBCards[0].dataset.state, busy: pendingBCards[0].getAttribute('aria-busy'),
      loadingClass: pendingBCards[0].classList.contains('loading'), meta: pendingBCards[0].querySelector('.att-meta')?.textContent,
      sendDisabled: unifiedSend.disabled },
    { state: 'loading', busy: 'true', loadingClass: true, meta: '上传并解析中…', sendDisabled: true });
    assert.ok(!unifiedHost.textContent.includes('A-owned.md'), 'A 的文件名不出现在 B');
  });
  unifiedView.show('UA'); await tick(20);
  ok('切回 A 可见 A 的独立附件', unifiedHost.querySelector('.ui3-attachment-card')?.textContent.includes('A-owned.md'));
  unifiedView.show('UB'); await tick(20);
  finishBUpload?.(); await tick(20);
  ok('B 上传独立完成后只显示 B 的附件', unifiedHost.querySelector('.ui3-attachment-card')?.textContent.includes('B-owned.md')
    && !unifiedHost.textContent.includes('A-owned.md'));
  unifiedView.show('UA'); await tick(20);
  unifiedInput.focus(); typeUnified('A 的任务'); unifiedSend.click(); await tick(20);
  const finishAPrompt = releasePrompt;
  unifiedView.show('UB'); await tick(20);
  ok('A 提交期间切到 B 后仍能独立操作 B', !unifiedSend.disabled);
  typeUnified('B 暂存任务'); unifiedSend.click(); await tick(20);
  const finishBPrompt = releasePrompt;
  ok('A/B 提交携带各自捕获的 Runtime owner 与附件内容', commands.filter(command => command.command?.type === 'prompt').slice(-2).every(command =>
    command.owner?.conversationId === (command.command.message.includes('A-owned.md') ? 'UA' : 'UB'))
    && commands.find(command => command.command?.message?.includes('A-owned.md'))?.command.message.includes('附件真实内容')
    && commands.find(command => command.command?.message?.includes('B-owned.md'))?.command.message.includes('附件真实内容'));
  finishAPrompt?.(); await tick(20);
  ok('A 的迟到确认不清除 B 的草稿或附件', unifiedInput.value === 'B 暂存任务'
    && unifiedHost.querySelector('.ui3-attachment-card')?.textContent.includes('B-owned.md'));
  finishBPrompt?.(); await tick(20);
  ok('B 自己确认后才清除 B 的草稿和附件', unifiedInput.value === '' && !unifiedHost.querySelector('.ui3-attachment-card'));
  pasteFile('before-pagehide.md'); await tick(20);
  const abandonedUpload = uploadReleases.find(upload => upload.name === 'before-pagehide.md');
  w.dispatchEvent(new w.Event('pagehide')); w.dispatchEvent(new w.Event('pageshow'));
  abandonedUpload?.finish(); await tick(20);
  ok('页面恢复后迟到上传不能复活已取消附件或解除发送屏障', () => {
    const card = unifiedHost.querySelector('.rtc-attachment-tray .ui3-attachment-card');
    assert.ok(abandonedUpload); assert.equal(card?.dataset.state, 'error');
    assert.ok(card.textContent.includes('页面已离开')); assert.equal(unifiedSend.disabled, true);
    card.querySelector('.att-x').click();
    assert.equal(unifiedHost.querySelector('.rtc-attachment-tray .ui3-attachment-card'), null);
    assert.equal(unifiedSend.disabled, false);
  });
  unifiedView.dispose(); global.fetch = w.fetch;

  /* 回到底部按钮内的原有思考动画严格绑定当前会话的真实思考态，而非任意 running 状态；
   * MutationObserver / resize 触发的 sync() 必须复用同一个 running() 回调，
   * 思考中保持动画、非思考（普通运行/回复/工具/空闲）立即恢复下箭头。 */
  runtimeStore.seed({ backendInstance: 'backend', items: [item('RT-THINK', { activity: 'running', revision: 2 }), item('B')] });
  const runningHost = d.createElement('div'); d.body.appendChild(runningHost);
  const runningView = createRuntimeConversation({ host: runningHost });
  await new Promise(resolve => setTimeout(resolve, 60));
  runningView.show('RT-THINK');
  await new Promise(resolve => setTimeout(resolve, 60));
  const runtimeButton = runningHost.querySelector('.scroll-bottom');
  equal(runtimeButton?.dataset.running, 'false', 'Runtime 非思考运行态保持向下箭头');
  frame('RT-THINK', 1, { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } });
  await new Promise(resolve => setTimeout(resolve, 60));
  equal(runtimeButton?.dataset.running, 'true', 'Runtime 真实思考态按钮展示原有思考动画');
  runningView.draw();
  await new Promise(resolve => setTimeout(resolve, 60));
  equal(runtimeButton?.dataset.running, 'true', 'Runtime 重画/同步后仍保持思考动画');
  frame('RT-THINK', 2, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '开始回复' } });
  await new Promise(resolve => setTimeout(resolve, 60));
  equal(runtimeButton?.dataset.running, 'false', 'Runtime 转为回复生成后立即恢复下箭头');
  frame('RT-THINK', 3, { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '再次思考' } });
  await new Promise(resolve => setTimeout(resolve, 60));
  equal(runtimeButton?.dataset.running, 'true', 'Runtime 再次进入思考态恢复动画');
  runningView.show('B');
  await new Promise(resolve => setTimeout(resolve, 60));
  equal(runtimeButton?.dataset.running, 'false', 'Runtime 切到空闲会话立即恢复下箭头');
  runningView.dispose();

  console.log('回到底部按钮');
  const { createScrollButton } = await import(url('scroll-button.js'));
  function fakeScroller() {
    const node = d.createElement('div');
    let top = 600;
    Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(node, 'scrollTop', { configurable: true, get: () => top, set: value => { top = value; } });
    node.scrollTo = ({ top: value }) => { top = value; };
    d.body.appendChild(node);
    return node;
  }
  const scrollerA = fakeScroller(), scrollerB = fakeScroller();
  const hostA = d.createElement('div'), hostB = d.createElement('div'); d.body.append(hostA, hostB);
  const buttonA = createScrollButton({ host: hostA, scroller: scrollerA });
  const buttonB = createScrollButton({ host: hostB, scroller: scrollerB });
  const paint = () => new Promise(resolve => setTimeout(resolve, 40));
  await paint();
  ok('贴底时按钮隐藏', !buttonA.element.classList.contains('is-visible'));
  scrollerA.scrollTop = 100;
  scrollerA.dispatchEvent(new w.Event('scroll'));
  await paint();
  ok('离开底部超过 160px 时出现', buttonA.element.classList.contains('is-visible'));
  ok('另一个容器/会话的按钮不受影响', !buttonB.element.classList.contains('is-visible'));
  buttonA.setRunning(true);
  equal(buttonA.element.dataset.running, 'true', '运行中按钮标记 running');
  buttonA.element.click();
  equal(scrollerA.scrollTop, 1000, '点击只滚当前容器到真实底部');
  equal(d.documentElement.scrollTop, 0, '不触碰 document 滚动');
  scrollerA.dispatchEvent(new w.Event('scroll'));
  await paint();
  ok('到达底部后按钮隐藏', !buttonA.element.classList.contains('is-visible'));
  buttonA.setRunning(false);
  equal(buttonA.element.dataset.running, 'false', '非运行态恢复下箭头');
  buttonA.dispose(); buttonB.dispose();
  ok('dispose 移除节点', !hostA.querySelector('.scroll-bottom') && !hostB.querySelector('.scroll-bottom'));

  /* ================= 6. CSS 契约 ================= */
  console.log('视觉契约（CSS，不是像素验收）');
  const css = fs.readFileSync(path.join(PUB, 'agent-execution.css'), 'utf8');
  ok('按钮 44px 圆形、居中悬浮在 composer 上方',
    /\.scroll-bottom\s*\{[^}]*top:\s*-54px[^}]*width:\s*44px[^}]*height:\s*44px[^}]*border-radius:\s*var\(--radius-full\)/s.test(css));
  ok('运行中 hover 才换成下箭头，且两个图标叠在同一格（不产生尺寸跳变）',
    /\.scroll-bottom\s*>\s*\*\s*\{\s*grid-area:\s*1\s*\/\s*1/.test(css)
    && /\.scroll-bottom\[data-running="false"\]\s*\.scroll-arrow\s*\{\s*display:\s*block/.test(css)
    && /\.scroll-bottom\[data-running="true"\]:hover\s+\.scroll-arrow[\s\S]*?display:\s*block/.test(css));
  ok('任务标题长文本换行', /\.plan-text\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/.test(css));
  ok('五类状态都有独立视觉', ['pending', 'completed', 'in_progress', 'failed', 'cancelled']
    .every(status => new RegExp(`\\.plan-item\\[data-status="${status}"\\]`).test(css)));
  ok('reduced-motion 下关掉呼吸与过渡', /prefers-reduced-motion:\s*reduce[\s\S]*?\.plan-pulse-dot\s*\{\s*animation:\s*none/.test(css)
    && /prefers-reduced-motion:\s*reduce[\s\S]*?\.scroll-bottom[^{]*\{\s*transition:\s*none/.test(css));
  const baseCss = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  ok('工具动作名不收缩，长参数吸收截断', /\.tl-label\{[^}]*flex:0 0 auto[^}]*max-inline-size:45%[^}]*text-overflow:ellipsis/s.test(baseCss)
    && /\.tl-arg\{[^}]*flex:1 1 0[^}]*min-width:0[^}]*text-overflow:ellipsis/s.test(baseCss));
  ok('助手操作栏在正常流内，悬停/聚焦才显现，且不用负偏移',
    /:is\(#stream,#runtimeView\) \.message-actions\{[^}]*display:flex[^}]*min-height:24px[^}]*margin-top:6px[^}]*opacity:0/s.test(baseCss)
    && /:is\(:hover,:focus-within\)[\s\S]{0,200}\.message-actions,[\s\S]{0,120}opacity:1;pointer-events:auto/s.test(baseCss)
    && !/\.message-actions\{[^}]*(?:margin-top|top):\s*-/s.test(baseCss));
  ok('用量弹层固定定位、内部滚动，打开不改变消息高度',
    /\.ui-usage-pop\s*\{[^}]*position:\s*fixed[^}]*max-block-size:[^}]*overflow:\s*auto/s.test(baseCss));
  ok('用量字段两列等宽数字，标题与耗时两端对齐',
    /\.usage-pop-breakdown,\.usage-pop-extras\s*\{[^}]*grid-template-columns:[^}]*font-variant-numeric:\s*tabular-nums/s.test(baseCss)
    && /\.usage-pop-value\s*\{[^}]*text-align:\s*end[^}]*font-variant-numeric:\s*tabular-nums/s.test(baseCss)
    && /\.usage-pop-head\s*\{[^}]*justify-content:\s*space-between/s.test(baseCss)
    && /\.usage-pop-total\s*\{[^}]*font-variant-numeric:\s*tabular-nums/s.test(baseCss));
  ok('比例条极小非零区段可收缩且至少 2px，不用边框或轨道背景',
    /\.usage-pop-segment\s*\{[^}]*flex:\s*0 1 auto[^}]*min-inline-size:\s*2px/s.test(baseCss)
    && !/\.usage-pop-bar\s*\{[^}]*(?:background|border\s*:)/s.test(baseCss));
  ok('折叠头图标/箭头固定，标题与摘要按主次分配', /\.conversation-work-icon,[\s\S]*?flex:\s*0 0 24px/.test(css)
    && /\.conversation-work-chevron,[\s\S]*?flex:\s*0 0 16px/.test(css)
    && /\.conversation-work-title,\s*\.execution-activity-group > \.execution-head > \.execution-head-title \{\s*flex:\s*0 0 auto/.test(css)
    && /\.execution-activity-summary\) \{\s*flex:\s*0 1 auto[^}]*text-overflow:\s*ellipsis/.test(css));
  ok('工作行动作名不让位给参数，参数吸收剩余宽度',
    /\.execution-activity-item > \.execution-head > \.execution-head-title \{[^}]*flex:\s*0 0 auto[^}]*max-inline-size:\s*45%/s.test(css)
    && /\.execution-activity-item > \.execution-head > \.execution-activity-facts \{[^}]*flex:\s*1 1 0[^}]*min-inline-size:\s*0/s.test(css));
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  ok('新样式在 thinking-dots 之后加载', html.indexOf('href="/agent-execution.css"') > html.indexOf('href="/thinking-dots.css"'));

  const { passed, failed } = stats();
  console.log(`Agent execution UI: ${passed}/${passed + failed}; failed=${failed}; skipped=0; jsdom not pixel acceptance`);
});
