import { createHash } from 'node:crypto';
import { confirmedVerification } from '../../lib/verification-evidence.js';
import { attemptVersion } from './review.js';
import { PLAN_SCHEMA_VERSION } from './store.js';
import { MAX_TASK_ID, PLAN_STATUS, TASK_STATUS, VERIFICATION_STATUS, normalizeAttempt } from './model.js';

const PAGE = 500;
const fields = ['cwd', 'projectId', 'workspaceId', 'workspaceEpoch'];

export function matchesTaskScope(header, scope) {
  if (header === undefined) return true;
  try {
    if (typeof header !== 'string') return false;
    const expected = JSON.parse(decodeURIComponent(header));
    return expected && typeof expected === 'object' && !Array.isArray(expected)
      && Object.entries(expected).every(([key, value]) => fields.includes(key)
        && (value == null || value === '' || (typeof value === 'string' && value === scope[key])));
  } catch { return false; }
}

// Do not go through workspace admission here. In particular neither resolving a
// Git root nor validating Worktree health is a read-only operation.
export function createTaskScope({ runtime, getRegistry, projectDirectory, worktrees }) {
  return conversationId => {
    let scope;
    if (!conversationId) {
      const cwd = runtime.getCurrentCwd();
      if (!cwd) return null;
      scope = { cwd, projectId: null, workspaceId: null, workspaceEpoch: String(runtime.getWorkspaceGeneration()) };
    } else {
      const registry = getRegistry();
      const identity = registry.workspaceIdentityOf(conversationId); // includes the draft witness
      const target = identity && registry.historyTarget(conversationId);
      if (!target || target.restricted || target.locator.conversationId !== conversationId
        || identity.id !== target.locator.workspaceId || identity.epoch !== target.locator.workspaceEpoch) return null;
      const { projectId, workspaceId, workspaceEpoch } = target.locator;
      scope = { cwd: target.cwd, projectId, workspaceId, workspaceEpoch };
      if (workspaceId.startsWith('project-')) {
        const current = projectDirectory(scope.cwd);
        if (fields.some(key => scope[key] !== current[key])) return null;
      }
    }
    const snapshot = worktrees.taskSnapshot(scope.cwd, conversationId ? scope : null);
    return snapshot && { scope, workspaceUnverified: snapshot.managed };
  };
}

const planStates = new Set(Object.values(PLAN_STATUS));
const taskStates = new Set(Object.values(TASK_STATUS));
const timestamp = value => Number.isFinite(value) ? value : null;

// Never trim, truncate or synthesize a link to an existing task. Dot segments
// disappear in URL parsing and unpaired surrogates cannot be encoded.
function linkableTaskId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_TASK_ID && id === id.trim()
    && id !== '.' && id !== '..' && !/[\p{Cc}\p{Cs}]/u.test(id);
}

// Select scalars from v1. Do not clone task inputs, evidence, output, session
// links, verification commands, review notes or unconfirmed scheduler outcomes.
function projectPlan(plan, scheduler, verifier) {
  // generate and relations already have special single-segment routes.
  if (plan.schemaVersion !== PLAN_SCHEMA_VERSION || !planStates.has(plan.status) || typeof plan.title !== 'string'
    || ['.', '..', 'generate', 'relations'].includes(plan.id) || !Array.isArray(plan.tasks) || !plan.tasks.length
    || !Number.isFinite(plan.createdAt)) throw Error('invalid_plan');
  const ids = new Set();
  let partial = false;
  const tasks = plan.tasks.map(task => {
    if (!linkableTaskId(task?.id) || ids.has(task.id) || !taskStates.has(task.status) || typeof task.title !== 'string'
      || !Number.isSafeInteger(task.attempt) || task.attempt < 0 || !Array.isArray(task.attempts)) throw Error('invalid_task');
    ids.add(task.id);
    if (task.reviewGate !== undefined && typeof task.reviewGate !== 'boolean') partial = true;
    let last = 0;
    const attempts = task.attempts.map(a => {
      if (!Number.isSafeInteger(a?.attempt) || a.attempt <= last || a.attempt > task.attempt) throw Error('invalid_attempt');
      if (a.attempt !== last + 1) partial = true;
      last = a.attempt;
      // scanProject reads raw records. Match Planner's normalized version
      // inputs without processing unrelated file lists or diff contents.
      const attempt = normalizeAttempt({ ...a, filesChanged: null, changeEvidence: null });
      const { review, outcomeStatus, verificationResult: verification } = attempt;
      let status = verification?.status ?? null;
      if (status === VERIFICATION_STATUS.RUNNING && !verifier?.isRunning?.(plan.id, task.id, a.attempt)) {
        status = null;
        partial = true;
      }
      const check = { status };
      if (status === VERIFICATION_STATUS.PASSED) {
        check.confirmed = !!verification.resultVersion && !verifier?.unconfirmed?.(plan.id, task.id, a.attempt)
          && confirmedVerification(attempt, attemptVersion(plan, task, attempt));
      }
      const invalidReview = a.review != null && a.review.status !== review.status;
      const invalidOutcome = a.outcomeStatus != null && !outcomeStatus;
      if (invalidReview || invalidOutcome || (a.verificationResult != null && !verification)) partial = true;
      return {
        attempt: a.attempt, agent: typeof a.agent === 'string' ? a.agent : null, outcomeStatus,
        success: !invalidOutcome && typeof a.success === 'boolean' ? a.success : null,
        review: { status: invalidReview ? null : review.status }, verification: check,
        startedAt: timestamp(a.startedAt), finishedAt: timestamp(a.endedAt),
      };
    });
    if (task.attempt > last && task.status !== TASK_STATUS.RUNNING) partial = true;
    return { id: task.id, title: task.title, agent: typeof task.agent === 'string' ? task.agent : null,
      status: task.status, attempt: task.attempt, attempts };
  });
  const issue = scheduler.persistenceIssue?.(plan);
  const { id, title, projectRoot, createdAt, status } = plan;
  return { id, createdAt, updatedAt: timestamp(plan.updatedAt), partial,
    item: { id, title, projectRoot, createdAt, status, tasks,
      ...(issue ? { persistenceIssue: { pending: issue.pending === true, code: issue.code } } : {}) } };
}

export function createProjectTasks({ taskScope, store, scheduler, verifier }) {
  return async function page(conversationId, header, params, cancelled) {
    const conflict = { ok: false, code: 'stale_cursor', error: '项目任务已变化，请刷新。' };
    const stale = { ok: false, code: 'stale_workspace', workspaceUnverified: true, error: '项目工作区无法核实，请重新选择。' };
    function readScope() {
      try { return taskScope(conversationId); } catch { return null; }
    }
    const before = readScope();
    if (!before || !matchesTaskScope(header, before.scope)) return stale;
    const { scope, workspaceUnverified } = before;
    const cursor = params.get('cursor');
    const match = cursor && /^([a-f0-9]{64})\.([1-9]\d{0,12})$/.exec(cursor);
    if (cursor !== null && (!match || params.getAll('cursor').length !== 1 || Number(match[2]) % PAGE)) return conflict;

    let scan;
    try { scan = await store.scanProject(scope.cwd, raw => projectPlan(raw, scheduler, verifier), cancelled); }
    catch { return { ok: false, code: 'plans_unavailable', error: '无法读取项目任务，请重试。' }; }
    if (JSON.stringify(readScope()) !== JSON.stringify(before)) return stale;
    if (scan.changed) return conflict;

    const partial = scan.partial || scan.items.some(row => row.partial);
    // No global revision or filenames. A change to an unrelated project's
    // history must not be observable through this cursor.
    const hash = createHash('sha256').update(JSON.stringify([conversationId, scope, workspaceUnverified, partial]));
    for (const row of scan.items) hash.update(JSON.stringify(row));
    const scopeRevision = hash.digest('hex');
    const offset = match ? Number(match[2]) : 0;
    if (match && (match[1] !== scopeRevision || offset >= scan.items.length)) return conflict;
    const items = scan.items.slice(offset, offset + PAGE).map(row => row.item);
    const hasMore = offset + items.length < scan.items.length;
    return { ok: true, items, hasMore, nextCursor: hasMore ? scopeRevision + '.' + (offset + PAGE) : null,
      scopeRevision, partial, busy: Boolean(scheduler.activePlanId() || verifier?.hasRunning?.() || verifier?.activeVerification?.()),
      workspaceUnverified, scope };
  };
}
