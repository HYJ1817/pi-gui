'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const html = fs.readFileSync(path.resolve(__dirname, '../public/index.html'), 'utf8');
const source = bundle(path.resolve(__dirname, '../public/project-task-model.js')).code;
const uuid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const workspace = { cwd: 'C:/fixture/A', projectId: 'project-a', workspaceId: 'ws-a', workspaceEpoch: 'epoch-a' };
const scope = { workspace, conversationId: uuid(1) };
const copy = value => JSON.parse(JSON.stringify(value));

function load(t) {
  const { window } = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  window.fetch = () => assert.fail('projection must not fetch');
  window.eval(source);
  return window;
}

function runtime(w, n = 1, ws = workspace, props = {}) {
  const conversationId = uuid(n), nativeSessionId = 'native-' + n;
  const { projectId, workspaceId, workspaceEpoch } = ws;
  const owner = { backendInstance: 'backend', projectId, workspaceId, workspaceEpoch, repoId: 'repo',
    conversationId, sessionId: nativeSessionId, runtimeId: 'runtime-' + n, runtimeGeneration: 'gen-1' };
  const item = { conversationId, workspace: ws, nativeSessionId, owner, kind: 'project', title: '同名会话',
    lifecycle: 'ready', activity: 'idle', hasHistory: false, execution: { branchEpoch: 1, startSequence: 0 }, ...props };
  assert.equal(w.runtimeStore.seed({ backendInstance: owner.backendInstance, items: [item] }), true);
  return w.runtimeStore.get(conversationId);
}

const parentOf = (w, record) => w.runtimeTaskParent(record, w.runtimeStore.backendInstance());
const attempt = (n, outcomeStatus = 'success', review = 'pending', verification = null) => ({
  attempt: n, outcomeStatus, success: outcomeStatus === 'success', review: { status: review },
  verification: { status: verification }, startedAt: 100, finishedAt: 200,
});
const plan = (id, task = {}) => ({ id, title: '同名计划', projectRoot: workspace.cwd, status: 'completed', createdAt: 1,
  tasks: [{ id: 'task', title: '同名工作', agent: 'pi', status: 'success', attempt: 1, attempts: [attempt(1)], ...task }] });
const step = { version: 1, turnId: 'turn', revision: 1, tasks: [{ id: 'check', title: '检查范围', status: 'in_progress' }] };
async function child() {
  const { projectTask } = await import('../server/subagents/protocol.js');
  return { ...projectTask({ taskId: uuid(100), rootJobId: uuid(101), childConversationId: uuid(102), revision: 1,
    name: '原生工作', task: 'secret instruction', state: 'completed', cleanup: 'confirmed',
    result: { summary: '结果摘要', truncated: true } }), receipt: { state: 'recorded', revision: 1 } };
}

test('501 plans, duplicate titles and exact historical attempts retain distinct navigation and verdicts', t => {
  const w = load(t);
  const plans = Array.from({ length: 500 }, (_, i) => plan('p' + i, { attempts: [attempt(1, 'success', 'accepted')] }));
  plans.push(plan('p500', { attempt: 3, attempts: [attempt(1, 'success', 'accepted'), attempt(2, 'failed'),
    { ...attempt(3), verification: { status: 'passed', confirmed: true }, agent: 'codex', startedAt: 300, finishedAt: 410 }] }));
  const before = copy(plans);
  const rows = w.projectTaskPlans(plans);
  assert.equal(rows.length, 503);
  assert.equal(new Set(rows.map(row => row.key)).size, 503);
  const todo = rows.filter(row => row.lane === 'todo');
  assert.equal(todo.length, 1);
  assert.deepEqual(copy(todo.map(r => [r.planId, r.taskId, r.attempt, r.status])), [['p500', 'task', 3, '待审阅']]);
  assert.match(todo[0].source, /第 3 次.*codex/);
  assert.deepEqual([todo[0].startedAt, todo[0].finishedAt], [300, 410]);
  assert.deepEqual([rows.at(-2).startedAt, rows.at(-2).finishedAt], [100, 200]);
  assert.match(todo[0].fact, /执行成功.*待审阅.*验证通过/);
  assert.match(rows.at(-2).fact, /执行失败/);
  assert.match(rows.at(-1).fact, /已接受/);
  assert.doesNotMatch(rows.at(-1).source, /pi/i, 'historical agent must not be inferred from current assignment');
  assert.deepEqual(plans, before);
  w.setUiLanguage('en');
  const en = w.projectTaskPlans(plans.slice(-1))[0];
  assert.equal(en.key, todo[0].key);
  assert.match(en.status, /review/i);
  assert.match(en.fact, /Verification passed/);
});

test('I1 a passed command without matching evidence is not verification of the result', t => {
  const w = load(t);
  const p = plan('p', { attempt: 2, attempts: [attempt(1, 'success', 'accepted', 'passed'),
    { ...attempt(2), verification: { status: 'passed', confirmed: false } }] });
  const rows = w.projectTaskPlans([p]);
  for (const row of rows) {
    assert.doesNotMatch(row.fact, /验证通过/);
    assert.match(row.fact, /命令通过，结果版本待核对/);
  }
  assert.equal(rows[0].status, '待审阅');
  assert.match(rows[1].fact, /已接受/);
  w.setUiLanguage('en');
  for (const row of w.projectTaskPlans([p])) {
    assert.doesNotMatch(row.fact, /Verification passed/);
    assert.match(row.fact, /Command passed.*unconfirmed/i);
  }
});

test('retry, save failure, missing attempt, verification and review do not imply each other', t => {
  const w = load(t);
  const rows = task => w.projectTaskPlans([plan('p', task)]);
  for (const status of ['ready', 'running', 'blocked']) {
    const [current, history] = rows({ status, attempt: status === 'running' ? 2 : 1 });
    assert.equal(current.attempt, null);
    assert.equal(current.startedAt, undefined);
    assert.equal(current.finishedAt, undefined);
    assert.equal(current.lane, status === 'running' ? 'doing' : 'todo');
    assert.equal(history.attempt, 1);
    assert.equal(history.lane, 'done');
  }
  assert.equal(rows({ attempt: 2 })[0].status, '缺少执行记录');
  assert.equal(rows({ attempts: [attempt(1), attempt(1)] })[0].attempt, null);
  const failed = rows({ attempts: [attempt(1, 'success', 'accepted', 'failed')] })[0];
  assert.equal(failed.lane, 'todo');
  assert.match(failed.fact, /已接受.*验证失败/);
  assert.equal(rows({ attempts: [attempt(1, 'success', 'needs_changes')] })[0].status, '需修改');
  assert.equal(rows({ attempts: [attempt(1, 'success', 'accepted', 'running')] })[0].lane, 'doing');
  assert.equal(rows({ attempts: [{ ...attempt(1), outcomeStatus: null }] })[0].status, '待审阅');
  assert.equal(w.projectTaskPlans([{ ...plan('p'), persistenceIssue: { pending: true } }])[0].status, '保存未确认');
});

test('peek is read-only; cold, interrupted, paged and confirmed empty inventories remain distinct', t => {
  const w = load(t), record = runtime(w);
  const parent = parentOf(w, record), read = () => copy(w.projectTaskSources(scope));
  const board = () => w.projectBoardSession(w.boardSession(record, workspace, 'backend'), record);
  assert.deepEqual(read(), { rows: [], partial: true, unknown: true });
  assert.equal(board().partial, true);
  assert.equal(w.nativeSubagentStore.peek(parent), undefined);
  const inventory = w.nativeSubagentStore.get(parent);
  assert.equal(board().partial, true, 'an allocated record does not mean inventory was read');
  inventory.error = 'read';
  assert.deepEqual(read(), { rows: [], partial: true, unknown: false });
  Object.assign(inventory, { error: '', loaded: true, cursor: 'next' });
  assert.equal(read().partial, true);
  Object.assign(inventory, { cursor: null, pending: true });
  assert.equal(read().partial, true);
  inventory.pending = false;
  assert.deepEqual(read(), { rows: [], partial: false, unknown: false });
  assert.equal(board().partial, false);
  record.needsNativeHistory = true;
  assert.equal(read().unknown, true);
  record.needsNativeHistory = false;
  record.truncated = true;
  assert.equal(read().partial, true);
  w.setRuntimeTransport({ online: false });
  assert.equal(read().unknown, true);
});

test('a managed tree cannot attest to its own health, an invalid anchor cannot expose peers, and corrupt steps stay partial', t => {
  const w = load(t), record = runtime(w, 1, workspace, { kind: 'worktree' });
  w.nativeSubagentStore.get(parentOf(w, record)).loaded = true;
  assert.deepEqual(copy(w.projectTaskSources(scope)), { rows: [], partial: true, unknown: true });
  const { locator } = w.boardSession(record, workspace, 'backend');
  const history = w.boardSavedHistory({ ok: true, locator, sessionId: locator.nativeSessionId,
    execution: { timeline: [{ kind: 'plan', plan: { tasks: [] } }] } }, locator);
  assert.equal(history.partial, true);
  runtime(w, 2, workspace, { kind: 'worktree', activity: 'running' });
  assert.equal(w.projectTaskSources(scope).rows.length, 1);
  record.owner = { ...record.owner, workspaceEpoch: 'stale' };
  assert.deepEqual(copy(w.projectTaskSources(scope)), { rows: [], partial: true, unknown: true });
});

test('only the anchored workspace contributes registered runtime steps, outcomes and current requests', t => {
  const w = load(t), record = runtime(w, 1, workspace, { activity: 'running', hasHistory: true });
  const other = { ...workspace, projectId: 'project-b', workspaceId: 'ws-b', cwd: 'C:/fixture/B' };
  runtime(w, 2, other, { title: 'B secret', activity: 'running' });
  runtime(w, 3, { ...workspace, workspaceEpoch: 'stale' }, { title: 'old epoch', activity: 'running' });
  runtime(w, 4, workspace, { title: 'archived', archived: true, activity: 'running' });
  runtime(w, 5, workspace, { title: 'draft', projectDraft: true, activity: 'running' });
  runtime(w, 6, workspace, { title: 'subagent session', kind: 'subagent', activity: 'running' });
  runtime(w, 7, workspace, { outcome: { kind: 'interrupted', sequence: 4 } });
  assert.equal(w.runtimeStore.history(uuid(1), [], record.owner, record.cursor,
    { timeline: [{ kind: 'plan', plan: step }], truncated: false }), true);
  const read = () => w.projectTaskSources(scope);
  const rows = read().rows;
  assert.equal(rows.length, 3);
  const first = rows.find(r => r.kind === 'step');
  assert.equal(first.taskId, 'check');
  assert.equal(first.lane, 'doing');
  assert.equal(rows.find(r => r.status === '已中断').locator.conversationId, uuid(7));
  assert.equal(rows.find(r => r.kind === 'session' && r.lane === 'doing').locator.conversationId, uuid(1));
  assert.doesNotMatch(JSON.stringify(rows), /B secret|old epoch|archived|draft|subagent session/);
  assert.equal(w.projectTaskSources({ ...scope, workspace: other }).rows.length, 0);
  assert.equal(w.projectTaskSources({ conversationId: uuid(2), workspace: other }).rows.length, 1);
  const deadline = Date.now() + 60000;
  assert.equal(w.runtimeStore.reconcileApprovals(record.owner, [
    { id: 'request', method: 'confirm', title: 'secret command', message: 'secret', approvalDeadline: deadline },
    { id: 'expired', method: 'select', approvalDeadline: Date.now() - 1 },
  ], record.cursor), true);
  const approval = read().rows.find(r => r.kind === 'approval');
  assert.equal(approval.requestId, 'request');
  assert.equal(approval.approvalDeadline, deadline);
  assert.equal(approval.locator.conversationId, uuid(1));
  assert.doesNotMatch(JSON.stringify(read()), /secret|expired/);
  assert.equal(w.runtimeStore.apply({ type: 'runtime_event', owner: record.owner, eventSequence: record.cursor + 1,
    execution: { branchEpoch: 2, startSequence: 0 }, event: { type: 'execution_branch' } }), true);
  assert.equal(read().rows.some(r => r.key === first.key || r.key === approval.key), false);
  assert.equal(w.runtimeStore.history(uuid(1), [], record.owner, record.cursor,
    { timeline: [{ kind: 'plan', plan: step }], truncated: false }), true);
  assert.notEqual(read().rows.find(r => r.kind === 'step').key, first.key);
});

test('native task navigation remains parent-bound; receipt, local decision and detail authority are independent', async t => {
  const w = load(t), record = runtime(w), parent = parentOf(w, record);
  const native = w.nativeSubagentStore, release = native.retain(parent);
  t.after(release);
  const task = await child();
  assert.equal(native.merge(parent, [task]), true);
  const inventory = native.peek(parent);
  const read = () => w.projectTaskSources(scope).rows.find(row => row.kind === 'child');
  const row = read();
  assert.equal(row.taskId, task.taskId);
  assert.equal(row.rootJobId, task.rootJobId);
  assert.equal(row.parent.scope.workspaceEpoch, workspace.workspaceEpoch);
  assert.equal(row.parent.scope.branchEpoch, 1);
  assert.equal(row.summary, '结果摘要');
  assert.equal(row.truncated, true);
  assert.equal(row.lane, 'todo');
  assert.match(row.fact, /已收录.*待验证.*待验收/);
  assert.doesNotMatch(JSON.stringify(row), /secret instruction|childConversationId|canCancel/);
  assert.equal(native.review(parent, inventory.tasks.get(task.taskId), 'accepted'), true);
  assert.equal(read().lane, 'done');
  assert.match(read().fact, /待验证.*本页意见.*已通过/);
  inventory.unverified.add(task.taskId);
  assert.equal(read().summary, '');
  assert.equal(read().lane, 'todo');
  assert.doesNotMatch(read().fact, /已通过|已收录/);
  inventory.unverified.clear();
  inventory.error = 'read';
  assert.equal(read().restricted, true);
  assert.equal(read().summary, '');
  inventory.error = '';
  assert.equal(native.merge(parent, [{ ...task, result: { summary: '替换摘要', truncated: false } }],
    { snapshotAfter: inventory.eventSequence }), true);
  assert.equal(read().summary, '替换摘要');
  assert.equal(read().truncated, false);
  assert.equal(read().lane, 'todo');
  assert.equal(native.merge(parent, [{ ...task, canViewDetails: false }], { snapshotAfter: inventory.eventSequence }), true);
  assert.equal(read().revision, row.revision);
  assert.equal(read().restricted, true);
  assert.equal(read().summary, '');
  assert.match(read().fact, /详情不可用/);
  assert.equal(native.merge(parent, [{ ...task, revision: 3, state: 'failed' }]), true);
  assert.equal(read().lane, 'todo');
  assert.match(read().fact, /执行记录已收录/);
  assert.doesNotMatch(read().fact, /通过|验收/);
  record.branchEpoch++;
  assert.equal(read(), undefined);
  assert.equal(w.projectTaskSources(scope).unknown, true);
});

function classic(w) {
  const owner = { projectId: 'classic', workspaceId: 'classic', workspaceEpoch: '13', backendInstance: 'backend',
    conversationId: 'classic-chat', runtimeId: 'bridge', runtimeGeneration: '3', sessionId: 'native' };
  Object.assign(w.S, { cwd: workspace.cwd, hasProject: true, workspaceGeneration: 91,
    legacyOwner: owner, state: { sessionId: owner.sessionId }, bridgeRun: 3, bridgeInstance: owner.runtimeId,
    bridgeState: 'ready', streaming: true });
  const target = { workspace: { cwd: workspace.cwd, workspaceEpoch: owner.workspaceEpoch }, conversationId: '' };
  let sequence = 0;
  const emit = event => w.observeClassicExecution({ ...event, legacyOwner: owner, _seq: ++sequence,
    executionClassic: { sessionId: owner.sessionId, branchEpoch: 7, observedAt: 1000 + sequence } });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'secret user text' } });
  return { emit, target, read: () => w.projectTaskSources(target) };
}

test('Classic uses the live branch for steps, native receipts and approvals; navigation cannot guess by cwd', async t => {
  const w = load(t), { emit, target, read } = classic(w);
  runtime(w, 1, workspace, { title: 'foreign runtime', activity: 'running' });
  emit({ type: 'tool_execution_start', toolName: 'gui_plan', toolCallId: 'plan-1', args: step });
  assert.equal(read().rows.find(r => r.kind === 'step').status, '步骤待确认');
  emit({ type: 'tool_execution_end', toolCallId: 'plan-1', result: { details: { ...step, tool: 'gui_plan' } } });
  const active = read().rows.find(r => r.kind === 'session');
  assert.equal(active.lane, 'doing');
  assert.equal(active.parent.kind, 'classic');
  assert.equal(active.parent.scope.branchEpoch, 7);
  assert.equal(active.parent.scope.workspaceEpoch, '13');
  assert.equal(read().rows.find(r => r.kind === 'step').lane, 'doing');
  const childTask = await child();
  w.nativeSubagentStore.merge(active.parent, [childTask]);
  const receipt = read().rows.find(r => r.kind === 'child');
  assert.equal(receipt.taskId, childTask.taskId);
  assert.equal(receipt.summary, '结果摘要');
  assert.equal(w.subagentParentKey(receipt.parent), w.subagentParentKey(active.parent));
  w.showRuntimeConversation();
  w.observeApprovalEvent({ type: 'extension_ui_request', method: 'confirm', id: 'approval',
    title: 'secret command', bridgeRun: 3 });
  const approval = read().rows.find(r => r.kind === 'approval');
  assert.equal(approval.requestId, 'approval');
  assert.equal(approval.parent.kind, 'classic');
  assert.equal(approval.status, '待审批');
  assert.doesNotMatch(JSON.stringify(read()), /foreign runtime|secret/);
  w.S.workspaceGeneration++;
  assert.equal(read().rows.some(r => r.kind === 'approval'), false);
  w.S.workspaceGeneration--;
  w.expireAll();
  w.S.streaming = false;
  emit({ type: 'agent_settled', generationResult: { outcome: 'failed' } });
  assert.equal(read().rows.find(r => r.kind === 'session').status, '执行失败');
  assert.equal(read().rows.find(r => r.kind === 'step').status, '未完成');
  for (const mismatch of [{ cwd: 'C:/fixture/B' }, { workspaceEpoch: '14' }, { workspaceId: 'wrong' }, { projectId: 'wrong' }]) {
    const result = w.projectTaskSources({ ...target, workspace: { ...target.workspace, ...mismatch } });
    assert.deepEqual(copy(result), { rows: [], partial: true, unknown: true });
  }
  for (const mismatch of [{ bridgeRun: 4 }, { bridgeInstance: 'other' }, { state: { sessionId: 'old' } },
    { switching: true }, { hasProject: false }, { legacyOwner: null }, { bridgeState: 'restarting' }]) {
    const before = { ...w.S };
    Object.assign(w.S, mismatch);
    assert.deepEqual(copy(read()), { rows: [], partial: true, unknown: true });
    Object.assign(w.S, before);
  }
});

test('repeated projections neither mutate the sources nor create subscriptions, requests or browser writes', async t => {
  const w = load(t), { read } = classic(w), record = runtime(w);
  const native = w.nativeSubagentStore, parent = parentOf(w, record);
  native.merge(parent, [await child()]);
  const inventory = native.peek(parent);
  const snapshot = () => JSON.stringify([record.item, record.timeline, record.draft, record.approvals,
    [...inventory.tasks], [...inventory.reviews], inventory.users, inventory.loaded, w.approvalSnapshot().pending]);
  const before = snapshot();
  const unexpected = () => assert.fail('unexpected side effect');
  w.Storage.prototype.setItem = w.Storage.prototype.removeItem = unexpected;
  w.document.addEventListener = w.setTimeout = w.setInterval = unexpected;
  native.subscribe = native.retain = native.merge = native.get = native.review = unexpected;
  for (let i = 0; i < 20; i++) {
    assert.equal(read().rows[0].parent.kind, 'classic');
    assert.equal(w.projectTaskSources(scope).rows[0].kind, 'child');
    assert.equal(w.projectTaskPlans([plan('one')])[0].attempt, 1);
  }
  assert.equal(before, snapshot());
});
