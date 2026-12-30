// Read existing projections only. A row identifies a source, never a grant.
import { approvalSnapshot } from './approval.js';
import { classicExecutionBranchEpoch, getClassicExecutionTimeline } from './execution-timeline-state.js';
import { getRuntimeTransport, runtimeStore } from './runtime-state.js';
import {
  boardSession, boardStepRow, projectBoardChildren, projectBoardSession, sameBoardWorkspace,
} from './session-board-model.js';
import { S } from './state.js';
import { subagentParentKey } from './subagent-model.js';
import { taskDisplayScope } from './subagent-scope.js';
import { uiText as t } from './ui-language.js';

const present = value => typeof value === 'string' && !!value.trim();
const positive = n => Number.isSafeInteger(n) && n > 0;
const join = (...parts) => parts.filter(Boolean).join(' · ');
const unconfirmed = () => t('尚未核实', 'Unconfirmed');
const label = (map, key) => Object.hasOwn(map, key) ? t(...map[key]) : unconfirmed();
const states = {
  running: ['执行中', 'Running'], success: ['执行成功', 'Run succeeded'], failed: ['执行失败', 'Run failed'],
  cancelled: ['已取消', 'Cancelled'], interrupted: ['已中断', 'Interrupted'], skipped: ['已跳过', 'Skipped'],
  blocked: ['被阻塞', 'Blocked'], ready: ['就绪', 'Ready'], pending: ['等待执行', 'Pending'],
};
const reviews = {
  pending: ['待审阅', 'Awaiting review'], accepted: ['已接受', 'Accepted'], needs_changes: ['需修改', 'Changes requested'],
};
const checks = {
  running: ['验证中', 'Verifying'], passed: ['验证通过', 'Verification passed'],
  failed: ['验证失败', 'Verification failed'], interrupted: ['验证中断', 'Verification interrupted'],
};

function attemptState(task, record, historical, unsaved) {
  const outcome = record?.outcomeStatus ?? (record?.success === true ? 'success' : null);
  const review = record?.review?.status, check = record?.verification?.status;
  const success = outcome === 'success';
  const execution = !record ? label(states, task.status) : !outcome && record.success === false
    ? t('执行未成功', 'Run unsuccessful') : label(states, outcome);
  const verdict = review === 'needs_changes' || success && Object.hasOwn(reviews, review)
    ? label(reviews, review) : '';
  const verification = check === 'passed' && record.verification.confirmed !== true
    ? t('命令通过，结果版本待核对', 'Command passed, result version unconfirmed')
    : Object.hasOwn(checks, check) ? label(checks, check) : t('验证未确认', 'Verification unconfirmed');
  const fact = record ? join(execution, verdict, verification) : execution;
  const taskLink = t('查看任务', 'View task');
  const state = (lane, status, action = taskLink) => ({ lane, status, action, fact });
  if (unsaved && !historical) return { ...state('todo', t('保存未确认', 'Save unconfirmed')),
    fact: t('请在计划中核对最近一次保存', 'Check the last save in Planner') };
  if (check === 'running') return state('doing', verification, t('查看验证', 'View verification'));
  if (historical) return state('done', t('历史尝试', 'Past attempt'), t('查看记录', 'View record'));
  if (!record) {
    if (task.status === 'running') return state('doing', execution, t('查看进度', 'View progress'));
    if (['cancelled', 'skipped'].includes(task.status)) return state('done', execution);
    return state('todo', task.status === 'success' ? t('缺少执行记录', 'Run record missing') : execution);
  }
  if (outcome && task.status !== outcome) return state('todo', t('执行状态待核对', 'Check run status'));
  if (review === 'needs_changes') return state('todo', verdict, t('查看意见', 'View feedback'));
  if (['failed', 'interrupted'].includes(check)) return state('todo', verification, t('查看验证', 'View verification'));
  if (!success) return state(outcome === 'cancelled' ? 'done' : 'todo', execution);
  if (review === 'accepted') return state('done', verdict, t('查看记录', 'View record'));
  return state('todo', verdict || t('审阅未确认', 'Review unconfirmed'), t('查看审阅', 'View review'));
}

// Retry resets task.status but preserves the counter and all prior attempts.
// A new run has no review target until its exact attempt is recorded.
export function projectTaskPlans(plans) {
  const rows = [];
  for (const plan of plans) {
    if (!present(plan?.id) || !Array.isArray(plan.tasks)) continue;
    for (const task of plan.tasks) {
      if (!present(task?.id)) continue;
      const byNumber = new Map();
      for (const record of Array.isArray(task.attempts) ? task.attempts : []) {
        if (positive(record?.attempt)) byNumber.set(record.attempt, byNumber.has(record.attempt) ? null : record);
      }
      const numbers = [...byNumber.keys()].sort((a, b) => b - a);
      const terminal = ['success', 'failed', 'interrupted', 'cancelled'].includes(task.status);
      const latest = terminal && (task.attempt ?? numbers[0]) === numbers[0] && byNumber.get(numbers[0]);
      function add(record, historical) {
        const attempt = record?.attempt ?? null;
        const key = JSON.stringify(['planner', plan.projectRoot, plan.id, task.id, attempt]);
        const ordinal = attempt ? t(`第 ${attempt} 次`, `Attempt ${attempt}`) : '';
        const agent = record ? record.agent : task.agent;
        const source = join('Planner', plan.title || plan.id, ordinal,
          present(agent) && agent !== 'auto' ? agent : '');
        rows.push({ key, kind: 'planner', title: task.title || task.id, source,
          planId: plan.id, taskId: task.id, attempt, historical,
          startedAt: record?.startedAt, finishedAt: record?.finishedAt,
          ...attemptState(task, record, historical, plan.persistenceIssue?.pending) });
      }
      add(latest || null, false);
      for (const number of numbers) {
        const record = byNumber.get(number);
        if (record && record !== latest) add(record, true);
      }
    }
  }
  return rows;
}

function sourceRow(row) {
  if (row.kind === 'step') {
    const revision = row.revision == null ? '' : t(`版本 ${row.revision}`, `Revision ${row.revision}`);
    return { ...row, source: join(t('会话步骤', 'Session step'), row.sessionTitle),
      action: t('查看会话', 'View session'), fact: join(row.status, revision) };
  }
  const source = join(t('原生子代理', 'Native subagent'), row.sessionTitle);
  let action = row.restricted ? t('查看父会话', 'View parent') : t('查看记录', 'View record');
  let { status, lane } = row;
  if (row.state === 'unknown') {
    lane = 'todo';
    status = unconfirmed();
  } else if (row.state === 'completed') {
    lane = row.decision === 'accepted' ? 'done' : 'todo';
    if (!row.restricted && !row.decision) {
      action = row.recorded ? t('查看待验收结果', 'Review result') : t('核对收录状态', 'Check receipt');
    }
    if (row.decision === 'rejected') status = t('本页需修改', 'Changes requested here');
    if (row.decision === 'accepted') status = t('本页已通过', 'Accepted here');
  } else if (row.state === 'cancelled') lane = 'done';
  else if (row.state === 'waiting' && row.waitReason === 'approval') {
    lane = 'todo';
    status = t('等待审批', 'Awaiting approval');
  }
  // Keep the board's editable description and any task instructions out of
  // the read-only detail view. A summary is subject to the board's guard.
  return { key: row.key, kind: 'child', parent: row.parent, locator: row.locator, scopeKey: row.scopeKey,
    rootJobId: row.rootJobId, taskId: row.taskId, revision: row.revision, title: row.title,
    restricted: row.restricted, summary: row.summary, truncated: row.truncated,
    source, action, lane, status, fact: join(row.receiptText || status,
      row.restricted && t('详情不可用', 'Details unavailable')) };
}

function sessionActivity(session, approvals, activity, outcome, error) {
  const rows = [];
  const source = session.parent.kind === 'classic' ? 'Classic' : t('普通会话', 'Session');
  for (const request of approvals) {
    const requestId = request.requestId ?? request.id, approvalDeadline = request.approvalDeadline ?? null;
    if (!present(requestId) || approvalDeadline !== null && approvalDeadline <= Date.now()) continue;
    const key = JSON.stringify([session.scopeKey, 'approval', requestId, approvalDeadline]);
    const input = ['input', 'editor'].includes(request.kind ?? request.method);
    // The extension title and selectable values can contain command arguments.
    rows.push({ ...session, key, kind: 'approval', requestId, approvalDeadline, source, lane: 'todo',
      status: input ? t('等待输入', 'Awaiting input') : t('待审批', 'Awaiting approval'),
      action: t('查看请求', 'View request'), fact: t('请在原会话中处理', 'Respond in the original session') });
  }
  if (rows.length) return rows;
  const active = { starting: ['启动中', 'Starting'], running: ['运行中', 'Running'], stopping: ['正在停止', 'Stopping'] };
  const ended = { completed: ['执行结束', 'Run finished'], interrupted: states.interrupted,
    failed: states.failed, cancelled: states.cancelled, unknown: ['结果未确认', 'Outcome unknown'] };
  const live = Object.hasOwn(active, activity);
  if (!live && !error && !Object.hasOwn(ended, outcome)) return rows;
  const status = live ? label(active, activity) : Object.hasOwn(ended, outcome) ? label(ended, outcome)
    : t('会话异常', 'Session error');
  const lane = live ? 'doing' : !error && ['completed', 'cancelled'].includes(outcome) ? 'done' : 'todo';
  rows.push({ ...session, lane, source, status, action: t('查看会话', 'View session'),
    fact: error ? t('请核对会话状态', 'Check session status') : join(t('最近运行', 'Latest run'), status) });
  return rows;
}

const unavailable = () => ({ rows: [], partial: true, unknown: true });

function classicSources(workspace) {
  const owner = S.legacyOwner;
  // Classic's query scope contains only cwd and the server epoch. Its
  // project/workspace IDs belong to the live bridge, not to Runtime.
  const requested = { projectId: owner?.projectId, workspaceId: owner?.workspaceId, ...workspace };
  if (!S.hasProject || S.switching || !owner?.sessionId || !owner.runtimeId || !owner.backendInstance
      || owner.conversationId !== 'classic-chat' || S.bridgeState !== 'ready'
      || !sameBoardWorkspace(requested, { ...owner, cwd: S.cwd })
      || owner.runtimeId !== S.bridgeInstance || Number(owner.runtimeGeneration) !== S.bridgeRun
      || S.state?.sessionId && S.state.sessionId !== owner.sessionId
      || runtimeStore.backendInstance() && owner.backendInstance !== runtimeStore.backendInstance()) return unavailable();
  const epoch = classicExecutionBranchEpoch(owner);
  const snapshot = epoch === null ? null : getClassicExecutionTimeline();
  const parent = { kind: 'classic', nativeSessionId: owner.sessionId,
    scope: taskDisplayScope(owner, owner.sessionId, epoch) };
  const scopeKey = subagentParentKey(parent);
  if (!scopeKey) return unavailable();
  const title = S.state?.sessionId === owner.sessionId && S.state.sessionName || t('经典会话', 'Classic session');
  const session = { kind: 'session', key: JSON.stringify([scopeKey, 'session']), parent, scopeKey,
    title, sessionTitle: title };
  const children = projectBoardChildren(session);
  const approvals = approvalSnapshot().pending.filter(request => request.workspaceGeneration === S.workspaceGeneration
    && request.bridgeInstance === S.bridgeInstance && request.bridgeRun === S.bridgeRun);
  const activity = S.stopping ? 'stopping' : S.streaming ? 'running' : null;
  const rows = sessionActivity(session, approvals, activity, snapshot?.turns.at(-1)?.status);
  // This stream contains observed turns only. An empty live stream cannot
  // certify that a previously populated native history had no steps.
  const unknown = children.unknown || !snapshot || !snapshot.turns.length && S.state?.messageCount !== 0;
  let partial = unknown || children.partial || snapshot?.completeness !== 'complete';
  for (const turn of snapshot?.turns || []) {
    const plan = turn.plan;
    if (!plan) continue;
    const provisional = plan.state === 'provisional';
    partial ||= provisional;
    for (const item of plan.items) {
      if (['completed', 'cancelled'].includes(item.status)) continue;
      const step = boardStepRow(session, { ...item, id: item.producerId }, {
        turnId: turn.id, revision: plan.revision, provisional,
        running: S.streaming && ['running', 'waiting'].includes(turn.status) && plan.state !== 'stalled',
      });
      rows.push(sourceRow(step));
    }
  }
  return { rows: rows.concat(children.rows.map(sourceRow)), partial, unknown };
}

export function projectTaskSources({ workspace, conversationId }) {
  if (!conversationId) {
    if (!S.transportOnline || S.transportRecovering) return unavailable();
    return classicSources(workspace);
  }
  const transport = getRuntimeTransport(), backend = runtimeStore.backendInstance();
  const current = runtimeStore.get(conversationId), anchor = current?.item;
  if (!backend || !transport.online || transport.recovering || transport.failed || transport.readOnly
      || !sameBoardWorkspace(workspace, anchor?.workspace) || anchor.archived || anchor.deleted
      || !['project', 'worktree'].includes(anchor.kind)
      || !anchor.projectDraft && !anchor.unstartedProjectSession && !boardSession(current, workspace, backend)) return unavailable();
  const rows = [];
  // Registry metadata identifies a managed tree, but cannot prove disk health.
  let unknown = anchor.kind === 'worktree', partial = unknown;
  for (const record of runtimeStore.values()) {
    const { item, owner } = record;
    if (!sameBoardWorkspace(workspace, item.workspace) || item.archived || item.deleted || item.kind === 'subagent'
        || item.projectDraft || item.unstartedProjectSession) continue;
    const session = boardSession(record, workspace, backend);
    if (!session) { partial = unknown = true; continue; }
    const data = projectBoardSession(session, record);
    partial ||= data.partial;
    unknown ||= data.unknown;
    const activity = item.lifecycle === 'starting' ? 'starting' : item.lifecycle === 'ready' && item.activity;
    rows.push(...sessionActivity(session, owner ? record.approvals : [], activity, item.outcome?.kind, item.error));
    for (const row of data.rows) rows.push(sourceRow(row));
  }
  return { rows, partial, unknown };
}
