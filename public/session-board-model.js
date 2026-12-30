/* This is a projection, not a new scheduler. Only the registry, the parent's
 * native task store and saved Planner attempts can supply board facts. */
import { normalizePlan } from './plan-model.js';
import { extractStableLocator, sameStableLocator } from './runtime-draft.js';
import { runtimeDisplayTitle } from './session-title.js';
import { nativeSubagentStore, projectNativeTask, subagentParentKey } from './subagent-model.js';
import { runtimeTaskParent } from './subagent-scope.js';
import { taskReceiptFacts } from './subagent-receipts.js';
import { uiText as t } from './ui-language.js';
import { sameProjectPath } from './util.js';
import { isRuntimePlanCurrent } from './runtime-store.js';

const workspaceKeys = ['projectId', 'workspaceId', 'workspaceEpoch'];
const hasIdentity = value => typeof value === 'string' && !!value.trim();
export const sameBoardWorkspace = (a, b) => workspaceKeys.every(key => hasIdentity(a?.[key]) && a[key] === b?.[key])
  && hasIdentity(a.cwd) && hasIdentity(b?.cwd) && sameProjectPath(a.cwd, b.cwd);

export function boardSession(record, workspace, backend = null) {
  const item = record?.item;
  if (!['project', 'worktree'].includes(item?.kind) || item.projectDraft || item.provisional
      || item.draftUnavailable || item.unstartedProjectSession || item.archived || item.deleted
      || !sameBoardWorkspace(workspace, item.workspace) || !hasIdentity(item.nativeSessionId)
      || backend && record.owner && record.owner.backendInstance !== backend) return null;
  const locator = extractStableLocator(item, record.owner);
  if (!locator) return null;
  const unnamed = t('未命名会话', 'Untitled session');
  const title = runtimeDisplayTitle(item, item.title || item.sessionName || unnamed, unnamed);
  const parent = runtimeTaskParent(record, backend);
  if (!parent) return null;
  const scopeKey = subagentParentKey(parent);
  if (!scopeKey) return null;
  const key = JSON.stringify([scopeKey, 'session']);
  return { kind: 'session', key, locator, title, sessionTitle: title, editable: true, parent, scopeKey };
}

export function matchesBoardRoot(plan, cwd) {
  // Server filtering is authoritative. Reject a conflicting response as well.
  const normalize = path => /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('/', '\\') : path;
  return hasIdentity(plan?.projectRoot) && hasIdentity(cwd)
    && sameProjectPath(normalize(plan.projectRoot), normalize(cwd));
}

export function boardStepRow(session, task, { turnId, revision, running, provisional }) {
  const key = JSON.stringify([session.scopeKey, 'step', turnId, task.id, turnId ? null : task.title]);
  const active = task.status === 'in_progress' && running && !provisional;
  const status = provisional ? t('步骤待确认', 'Unconfirmed step')
    : active ? t('进行中', 'Running') : task.status === 'in_progress' ? t('未完成', 'Unfinished')
    : task.status === 'failed' ? t('失败', 'Failed') : t('待处理', 'Pending');
  return { ...session, kind: 'step', key, title: task.title, status, taskId: task.id, turnId,
    lane: active ? 'doing' : 'todo', editable: !provisional, revision };
}

// A full gui_plan snapshot replaces the earlier one in the same turn. In old
// histories without turnId, identical step IDs and titles are coalesced.
// Apply completed/cancelled replacements before filtering unfinished steps.
function sessionSteps(session, record, history) {
  const byTurn = new Map();
  const collect = (raw, live) => {
    const plan = normalizePlan(raw);
    if (!plan) return;
    const key = plan.turnId || JSON.stringify(plan.tasks.map(task => [task.id, task.title]));
    const prior = byTurn.get(key)?.plan;
    if (prior && plan.turnId && prior.revision != null && plan.revision != null && prior.revision > plan.revision) return;
    byTurn.set(key, { plan, live });
  };
  for (const block of history || record.timeline) {
    if (block.kind === 'plan' && (history || isRuntimePlanCurrent(record, block.plan))) {
      collect(block.plan, !history && block === record.planBlock);
    }
  }
  if (!history && record.plan && isRuntimePlanCurrent(record, record.plan)) collect(record.plan, true);
  const running = record.item.lifecycle === 'starting' || record.item.lifecycle === 'ready'
    && (record.item.activity === 'running' || record.approvals.length > 0);
  const rows = new Map();
  for (const { plan, live } of byTurn.values()) {
    for (const task of plan.tasks) {
      const row = boardStepRow(session, task, { turnId: plan.turnId, revision: plan.revision,
        running: live && running, provisional: live && record.planCalls.size > 0 });
      if (['completed', 'cancelled'].includes(task.status)) rows.delete(row.key);
      else rows.set(row.key, row);
    }
  }
  return [...rows.values()];
}

function childRow(session, task, inventory, scopeVerified) {
  const unknown = inventory.unverified.has(task.taskId) || task.recoveryRequired || task.state === 'unknown';
  const lane = unknown ? 'todo' : task.state === 'completed' ? 'review'
    : ['preparing', 'starting', 'running', 'waiting', 'cancelling'].includes(task.state) ? 'doing' : 'todo';
  const status = unknown ? t('状态未确认', 'Unconfirmed') : ({
    completed: t('执行结束', 'Run finished'), queued: t('排队中', 'Queued'),
    preparing: t('准备中', 'Preparing'), starting: t('启动中', 'Starting'),
    running: t('运行中', 'Running'), waiting: t('等待中', 'Waiting'),
    cancelling: t('取消中', 'Cancelling'), cancelled: t('已取消', 'Cancelled'),
    interrupted: t('已中断', 'Interrupted'), failed: t('失败', 'Failed'),
  })[task.state];
  const key = JSON.stringify([session.scopeKey, 'child', task.rootJobId, task.taskId]);
  // Details are not a capability to operate on a child. Never route to its
  // conversation, pass its ID as a Planner scope, or inherit its controls.
  const allowed = task.canViewDetails && scopeVerified && !unknown;
  const summary = allowed ? task.result?.summary || '' : '';
  const receipt = scopeVerified && !unknown && taskReceiptFacts(task, inventory, { project: true });
  return { ...session, key, kind: 'child', title: task.name, lane, status, revision: task.revision,
    taskId: task.taskId, rootJobId: task.rootJobId, state: unknown || !scopeVerified ? 'unknown' : task.state,
    receiptText: receipt?.text || '', decision: receipt?.decision || null, waitReason: task.waitReason,
    recorded: Boolean(receipt && task.receipt?.state === 'recorded'),
    restricted: !allowed, editable: allowed,
    summary, truncated: !!summary && task.result.truncated, description: summary || (allowed ? task.task : '') };
}

export function projectBoardChildren(session) {
  const inventory = nativeSubagentStore.peek(session.parent);
  if (!inventory) return { rows: [], partial: true, unknown: true };
  const scopeVerified = inventory.scopeVerified && !inventory.error;
  const unknown = !inventory.scopeVerified || !inventory.loaded && !inventory.error;
  const rows = [];
  let partial = Boolean(unknown || inventory.cursor || inventory.pending || inventory.error || inventory.unverified.size);
  for (const value of inventory.tasks.values()) {
    const task = projectNativeTask(value);
    if (!task || task.state === 'unknown' || task.recoveryRequired) partial = true;
    if (task) rows.push(childRow(session, task, inventory, scopeVerified));
  }
  return { rows, partial, unknown };
}

export function projectBoardSession(session, record, saved = null) {
  const parent = runtimeTaskParent(record, session.parent.scope.backendInstance);
  if (!parent || subagentParentKey(parent) !== session.scopeKey) return { rows: [], partial: true, unknown: true };
  const children = projectBoardChildren(session);
  const rows = sessionSteps(session, record, saved?.blocks).concat(children.rows);
  const unknown = children.unknown || Boolean(!saved && record.needsNativeHistory);
  const partial = unknown || children.partial || Boolean(saved ? saved.partial : record.timelineTruncated
    || record.truncated || record.item.historyRequired || record.planCalls.size
    || record.timeline.some(block => block.kind === 'plan' && !isRuntimePlanCurrent(record, block.plan)));
  return { rows, partial, unknown };
}

function plannerState(task, attempt, pending) {
  if (pending) return ['todo', t('保存未确认', 'Save unconfirmed')];
  if (task.status === 'running') return ['doing', t('执行中', 'Running')];
  if (task.status === 'success') {
    const success = attempt?.outcomeStatus === 'success' || (!attempt?.outcomeStatus && attempt?.success === true);
    if (success && attempt.review?.status === 'needs_changes') return ['todo', t('需修改', 'Changes requested')];
    if (success && attempt.review?.status === 'accepted') return ['done', t('已接受', 'Accepted')];
    return ['review', success ? t('执行成功', 'Run succeeded') : t('缺少验收记录', 'Review unavailable')];
  }
  const labels = { blocked: t('被阻塞', 'Blocked'), failed: t('失败', 'Failed'), interrupted: t('已中断', 'Interrupted'),
    cancelled: t('已取消', 'Cancelled'), skipped: t('已跳过', 'Skipped'), ready: t('就绪', 'Ready'), pending: t('等待', 'Pending') };
  return ['todo', Object.hasOwn(labels, task.status) ? labels[task.status] : t('状态未知', 'Unknown')];
}

export function projectBoardPlan(plan) {
  const rows = new Map();
  for (const task of plan.tasks) {
    if (!hasIdentity(task?.id)) continue;
    const key = JSON.stringify([plan.id, task.id]);
    const attempts = Array.isArray(task.attempts) ? task.attempts : [];
    const latest = attempts.at(-1);
    const attempt = latest && Number.isSafeInteger(latest.attempt) && latest.attempt > 0
      && (task.attempt == null || task.attempt === latest.attempt) ? latest : null;
    const [lane, status] = plannerState(task, attempt, plan.persistenceIssue?.pending);
    rows.set(key, { key, lane, status, kind: 'planner', planTitle: plan.title, title: task.title || task.id,
      planId: plan.id, taskId: task.id, attempt: attempt?.sessionId && attempt.sessionAvailable === true
        && task.status !== 'running' ? attempt.attempt : null });
  }
  return [...rows.values()];
}

// Never copy a source ID, command, working directory, model, attempt, review or
// execution status into a draft. Only the displayed editable fields go on wire.
export function boardDraft(title, description) {
  return { title: title.trim(), tasks: [{ id: 'task-1', title: title.trim(), description: description.trim(),
    workingDirectory: '.', dependsOn: [], agent: 'auto' }] };
}

export function boardSavedHistory(result, locator) {
  if (!result?.ok || !sameStableLocator(result.locator, locator) || result.sessionId !== locator.nativeSessionId
      || !Array.isArray(result.execution?.timeline)) return null;
  const blocks = result.execution.timeline.filter(b => b?.kind === 'plan').map(b => ({ kind: 'plan', plan: normalizePlan(b.plan) }));
  return { blocks, partial: Boolean(result.truncated || result.execution.truncated || blocks.some(block => !block.plan)) };
}
