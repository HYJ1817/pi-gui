'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const source = bundle(path.resolve(__dirname, '../public/session-board-model.js')).code;

function load() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  dom.window.eval(source);
  return { dom, model: dom.window };
}

const workspace = {
  cwd: 'C:/fixture',
  projectId: 'project-1',
  workspaceId: 'workspace-1',
  workspaceEpoch: 'epoch-1',
};

function record(overrides = {}) {
  return {
    item: {
      conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      nativeSessionId: 'native-1',
      kind: 'project',
      title: '会话 A',
      workspace: { ...workspace },
      lifecycle: 'ready',
      activity: 'idle',
      hasHistory: true,
      ...overrides.item,
    },
    owner: null,
    timeline: [],
    timelineTruncated: false,
    truncated: false,
    needsNativeHistory: false,
    plan: null,
    planBlock: null,
    planCalls: new Map(),
    approvals: [],
    ...overrides,
  };
}

function loadedRecord(model, timeline) {
  const item = record().item;
  const owner = { ...workspace, repoId: 'repo-1', backendInstance: 'board-fixture',
    conversationId: item.conversationId, sessionId: item.nativeSessionId,
    runtimeId: 'runtime-1', runtimeGeneration: 'generation-1' };
  const store = model.createRuntimeStore();
  store.seed({ backendInstance: owner.backendInstance,
    items: [{ ...item, owner, execution: { branchEpoch: 1, startSequence: 0 } }] });
  const current = store.get(item.conversationId);
  const load = blocks => store.history(item.conversationId, [], owner, current.cursor,
    { timeline: blocks, truncated: false });
  assert.equal(load(timeline), true);
  const emit = (event, branchEpoch = current.branchEpoch) => store.apply({
    type: 'runtime_event', owner, eventSequence: current.cursor + 1,
    execution: { branchEpoch, startSequence: 0 }, event,
  });
  return { store, current, load, emit };
}

test('只接受同一工作区的已登记会话，并排除草稿', () => {
  const { dom, model } = load();
  const current = model.boardSession(record(), workspace);
  assert.equal(current.title, '会话 A');
  assert.equal(current.locator.nativeSessionId, 'native-1');
  assert.equal(model.boardSession(record({ item: { projectDraft: true } }), workspace), null);
  assert.equal(model.boardSession(record({ item: { workspace: { ...workspace, workspaceEpoch: 'other' } } }), workspace), null);
  dom.window.close();
});

test('同一 gui_plan 回合以最新结构化步骤为准，完成步骤不会进入未完成看板', () => {
  const { dom, model } = load();
  const first = {
    version: 1,
    turnId: 'turn-1',
    revision: 1,
    tasks: [
      { id: 'inspect', title: '检查现状', status: 'in_progress' },
      { id: 'old', title: '旧步骤', status: 'pending' },
    ],
  };
  const latest = {
    ...first,
    revision: 2,
    tasks: [
      { id: 'inspect', title: '检查现状', status: 'completed' },
      { id: 'fix', title: '修复问题', status: 'pending' },
    ],
  };
  const { current } = loadedRecord(model, [{ kind: 'plan', plan: first }, { kind: 'plan', plan: latest }]);
  const item = model.boardSession(current, workspace);
  const projected = model.projectBoardSession(item, current);
  assert.deepEqual(JSON.parse(JSON.stringify(projected.rows.map(row => row.title))), ['修复问题']);
  assert.equal(projected.rows[0].lane, 'todo');
  dom.window.close();
});

test('计划来源绑定分支，失败的乐观更新不能恢复旧来源，核实历史后才能重新展示', () => {
  const { dom, model } = load();
  const plan = { version: 1, turnId: 'turn-1', revision: 1,
    tasks: [{ id: 'old', title: '旧分支步骤', status: 'pending' }] };
  const { current, load: readHistory, emit } = loadedRecord(model, [{ kind: 'plan', plan }]);
  const project = () => model.projectBoardSession(model.boardSession(current, workspace), current);
  assert.equal(project().rows[0].title, '旧分支步骤');
  assert.equal(emit({ type: 'execution_branch' }, 2), true);
  assert.equal(project().rows.length, 0);
  assert.equal(project().partial, true);
  const next = { ...plan, turnId: 'turn-2',
    tasks: [{ id: 'new', title: '新分支步骤', status: 'pending' }] };
  assert.equal(emit({ type: 'tool_execution_start', toolName: 'gui_plan', toolCallId: 'new-plan', plan: next }), true);
  assert.equal(project().rows[0].editable, false);
  assert.equal(emit({ type: 'tool_execution_end', toolName: 'gui_plan', toolCallId: 'new-plan', isError: true }), true);
  assert.equal(project().rows.length, 0, 'rollback must retain the previous plan origin');
  assert.equal(emit({ type: 'tool_execution_end', toolName: 'gui_plan', toolCallId: 'confirmed', plan: next }), true);
  assert.equal(project().rows[0].title, '新分支步骤');
  assert.equal(project().rows[0].editable, true);
  assert.equal(readHistory([{ kind: 'plan', plan }]), true);
  assert.equal(project().rows[0].title, '旧分支步骤', 'a verified branch read may prove a retained ancestor');
  dom.window.close();
});

test('Planner 执行成功仍待验收，只有人工接受才进入完成区', () => {
  const { dom, model } = load();
  const base = {
    id: 'plan-1',
    title: '计划',
    tasks: [{
      id: 'task-1', title: '补测试', status: 'success',
      attempts: [{ attempt: 1, outcomeStatus: 'success', sessionId: 'native-1', sessionAvailable: true }],
    }],
  };
  assert.equal(model.projectBoardPlan(base)[0].lane, 'review');
  base.tasks[0].attempts[0].review = { status: 'accepted' };
  assert.equal(model.projectBoardPlan(base)[0].lane, 'done');
  base.tasks[0].attempts[0].review = { status: 'needs_changes' };
  assert.equal(model.projectBoardPlan(base)[0].lane, 'todo');
  dom.window.close();
});

test('子代理完成结果进入待验收，未知状态和无详情权限保持受限', () => {
  const { dom, model } = load();
  const item = model.boardSession(record(), workspace);
  const parent = { kind: 'runtime', conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', nativeSessionId: 'native-1',
    projectId: workspace.projectId, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch };
  model.nativeSubagentStore.merge(parent, [{
    version: 1, origin: 'app_owned', taskId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    rootJobId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', revision: 2, state: 'completed',
    name: '子任务', task: '执行检查', cleanup: 'confirmed',
    canViewDetails: false, result: { summary: '不应展示', truncated: false },
  }]);
  const result = model.projectBoardSession(item, record());
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].lane, 'review');
  assert.equal(result.rows[0].restricted, true);
  assert.equal(result.rows[0].summary, '');
  dom.window.close();
});

test('创建草稿只保留可编辑文本，不携带来源身份或执行字段', () => {
  const { dom, model } = load();
  const draft = model.boardDraft('  新任务  ', '  先核对现状  ');
  assert.deepEqual(JSON.parse(JSON.stringify(draft)), {
    title: '新任务',
    tasks: [{
      id: 'task-1', title: '新任务', description: '先核对现状',
      workingDirectory: '.', dependsOn: [], agent: 'auto',
    }],
  });
  assert.equal(Object.hasOwn(draft.tasks[0], 'sessionId'), false);
  dom.window.close();
});
