/* This is a projection, not a new scheduler. Only the registry, the parent's
 * native task store and saved Planner attempts can supply board facts. */
import { normalizePlan } from './plan-model.js';
import { extractStableLocator, sameStableLocator } from './runtime-draft.js';
import { runtimeDisplayTitle } from './session-title.js';
import { nativeSubagentStore, projectNativeTask, subagentParentKey } from './subagent-model.js';
import { runtimeTaskParent } from './subagent-scope.js';
import { uiText as t } from './ui-language.js';
import { sameProjectPath } from './util.js';
import { isRuntimePlanCurrent } from './runtime-store.js';

const workspaceKeys = ['projectId', 'workspaceId', 'workspaceEpoch'];
const hasIdentity = value => typeof value === 'string' && !!value.trim();
const sameWorkspace = (a, b) => workspaceKeys.every(key => hasIdentity(a?.[key]) && a[key] === b?.[key])
  && hasIdentity(a.cwd) && hasIdentity(b?.cwd) && sameProjectPath(a.cwd, b.cwd);

export function boardSession(record, workspace, backend = null) {
  const item = record?.item;
  if (!['project', 'worktree'].includes(item?.kind) || item.projectDraft || item.provisional
      || item.draftUnavailable || item.unstartedProjectSession || item.archived || item.deleted
      || !sameWorkspace(workspace, item.workspace) || !hasIdentity(item.nativeSessionId)) return null;
  const locator = extractStableLocator(item, record.owner);
  if (!locator) return null;
  const unnamed = t('未命名会话', 'Untitled session');
  const title = runtimeDisplayTitle(item, item.title || item.sessionName || unnamed, unnamed);
  const key = JSON.stringify([locator, 'session']);
  const parent = runtimeTaskParent(record, backend);
  if (!parent) return null;
  return { kind: 'session', key, locator, title, sessionTitle: title, editable: true, parent,
    scopeKey: subagentParentKey(parent) };
}

export function matchesBoardRoot(plan, cwd) {
  // Server filtering is authoritative. Reject a conflicting response as well.
  const normalize = path => /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('/', '\\') : path;
  return hasIdentity(plan?.projectRoot) && hasIdentity(cwd)
    && sameProjectPath(normalize(plan.projectRoot), normalize(cwd));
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
      const key = JSON.stringify([session.locator, 'step', plan.turnId, task.id, plan.turnId ? null : task.title]);
      if (['completed', 'cancelled'].includes(task.status)) { rows.delete(key); continue; }
      const active = task.status === 'in_progress' && live && running;
      const provisional = live && record.planCalls.size > 0;
      const status = provisional ? t('步骤待确认', 'Unconfirmed step')
        : active ? t('进行中', 'Running') : task.status === 'in_progress' ? t('未完成', 'Unfinished')
        : task.status === 'failed' ? t('失败', 'Failed') : t('待处理', 'Pending');
      rows.set(key, { ...session, kind: 'step', key, title: task.title, status,
        lane: active ? 'doing' : 'todo', editable: !provisional, revision: plan.revision });
    }
  }
  return [...rows.values()];
}

function childRow(session, task, unverified, scopeVerified) {
  const unknown = unverified || task.recoveryRequired || task.state === 'unknown';
  const lane = unknown ? 'todo' : task.state === 'completed' ? 'review'
    : ['preparing', 'starting', 'running', 'waiting', 'cancelling'].includes(task.state) ? 'doing' : 'todo';
  const status = unknown ? t('状态未确认', 'Unconfirmed') : ({
    completed: t('执行结束', 'Run finished'), queued: t('排队中', 'Queued'),
    preparing: t('准备中', 'Preparing'), starting: t('启动中', 'Starting'),
    running: t('运行中', 'Running'), waiting: t('等待中', 'Waiting'),
    cancelling: t('取消中', 'Cancelling'), cancelled: t('已取消', 'Cancelled'),
    interrupted: t('已中断', 'Interrupted'), failed: t('失败', 'Failed'),
  })[task.state];
  const key = JSON.stringify([session.locator, 'child', task.rootJobId, task.taskId]);
  // Details are not a capability to operate on a child. Never route to its
  // conversation, pass its ID as a Planner scope, or inherit its controls.
  const allowed = task.canViewDetails && scopeVerified && !unknown;
  const summary = allowed ? task.result?.summary || '' : '';
  return { ...session, key, kind: 'child', title: task.name, lane, status, revision: task.revision,
    restricted: !allowed, editable: allowed,
    summary, truncated: !!summary && task.result.truncated, description: summary || (allowed ? task.task : '') };
}

export function projectBoardSession(session, record, saved = null) {
  const parent = runtimeTaskParent(record, session.parent.scope.backendInstance);
  if (!parent || subagentParentKey(parent) !== session.scopeKey) return { rows: [], partial: true };
  const inventory = nativeSubagentStore.peek(parent);
  const scopeVerified = inventory?.scopeVerified && !inventory.error;
  const rows = sessionSteps(session, record, saved?.blocks);
  if (inventory) {
    for (const value of inventory.tasks.values()) {
      const task = projectNativeTask(value);
      if (task) rows.push(childRow(session, task, inventory.unverified.has(task.taskId), scopeVerified));
    }
  }
  return { rows, partial: Boolean(saved ? saved.partial : record.timelineTruncated || record.truncated || record.needsNativeHistory)
    || !saved && record.timeline.some(block => block.kind === 'plan' && !isRuntimePlanCurrent(record, block.plan))
    || Boolean(inventory?.cursor || inventory?.pending || inventory?.error || inventory?.unverified.size || inventory && !scopeVerified) };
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
  return { blocks: result.execution.timeline.filter(b => b?.kind === 'plan').map(b => ({ kind: 'plan', plan: normalizePlan(b.plan) })),
    partial: Boolean(result.truncated || result.execution.truncated) };
}
