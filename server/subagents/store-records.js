import { isDeepStrictEqual } from 'node:util';
import { isModelId, isProviderId } from '../../public/provider-management/contract.js';
import { createTaskId, TASK_STATES, TERMINAL_TASK_STATES, validateExecutionPolicy, validateParentAnchor, projectTaskProgress } from './protocol.js';

export const fail = code => { throw Object.assign(new Error(code), { code }); };
export const validUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const uuidV8 = value => validUuid(value) && value[14] === '8';
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, required, optional = []) => plain(value)
  && Reflect.ownKeys(value).every(key => typeof key === 'string' && [...required, ...optional].includes(key)
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) || {}, 'value')
    && Object.getOwnPropertyDescriptor(value, key).enumerable)
  && required.every(key => Object.hasOwn(value, key));
const text = (value, max, multiline = false) => typeof value === 'string' && Boolean(value.trim()) && Buffer.byteLength(value, 'utf8') <= max
  && Buffer.from(value, 'utf8').toString('utf8') === value
  && !(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u : /[\u0000-\u001F\u007F-\u009F]/u).test(value);
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9._:~-]{1,600}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;
const date = value => typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
const terminal = new Set(TERMINAL_TASK_STATES);
const TASK_KEYS = ['version', 'taskId', 'rootJobId', 'parentTaskId', 'parentAnchor', 'requestKey', 'requestDigest', 'childConversationId',
  'workspaceRef', 'access', 'isolation', 'name', 'task', 'requestedModel', 'actualModel', 'state', 'revision', 'result', 'cleanup', 'errorCode',
  'waitReason', 'createdAt', 'updatedAt', 'supersedes'];
const DELIVERY_KEYS = ['version', 'deliveryId', 'taskId', 'state', 'revision', 'contentDigest', 'createdAt', 'updatedAt'];
const DELIVERY_NEXT = {
  pending: ['pending', 'inflight', 'recorded', 'delivery_unknown', 'disposed'],
  inflight: ['inflight', 'recorded', 'delivery_unknown', 'disposed'],
  // A trusted service may reconcile later native-record proof. Unknown is never
  // a permission to enqueue again; neither pending nor inflight is reachable.
  delivery_unknown: ['delivery_unknown', 'recorded', 'disposed'], recorded: ['recorded'], disposed: ['disposed'],
};
const TASK_NEXT = {
  queued: ['queued', 'preparing', 'waiting', 'cancelling', 'cancelled', 'failed', 'interrupted', 'unknown'],
  preparing: ['preparing', 'starting', 'waiting', 'cancelling', 'cancelled', 'failed', 'interrupted', 'unknown'],
  starting: ['starting', 'running', 'waiting', 'cancelling', 'completed', 'failed', 'interrupted', 'unknown'],
  running: ['running', 'waiting', 'cancelling', 'completed', 'failed', 'interrupted', 'unknown'],
  waiting: ['waiting', 'preparing', 'starting', 'running', 'cancelling', 'completed', 'cancelled', 'failed', 'interrupted', 'unknown'],
  cancelling: ['cancelling', 'cancelled', 'failed', 'interrupted', 'unknown'],
};
const CLEANUP_NEXT = { not_started: ['not_started', 'pending', 'confirmed', 'unknown'], pending: ['pending', 'confirmed', 'unknown'],
  unknown: ['unknown', 'confirmed'], confirmed: ['confirmed'] };
export const same = isDeepStrictEqual;
export function clone(value) { return structuredClone(value); }
function model(value) {
  return exactKeys(value, ['provider', 'modelId'], ['thinkingLevel']) && isProviderId(value.provider) && isModelId(value.modelId)
    && (value.thinkingLevel === undefined || ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(value.thinkingLevel));
}
function workspace(value) {
  // Ordinary sessions use project-<digest>, managed worktrees use UUIDs. This
  // remains an opaque reference, not a path or authority to resolve a workspace.
  return value === null || exactKeys(value, ['id', 'epoch']) && typeof value.id === 'string' && /^[A-Za-z0-9._~-]{1,256}$/.test(value.id)
    && (typeof value.epoch === 'string' && /^[A-Za-z0-9._~-]{1,128}$/.test(value.epoch) || Number.isSafeInteger(value.epoch) && value.epoch >= 0);
}
function result(value) {
  return value === null || exactKeys(value, ['summary', 'detailRef', 'truncated']) && text(value.summary, 8192, true)
    && (value.detailRef === null || typeof value.detailRef === 'string' && /^[A-Za-z0-9._~-]{1,512}$/.test(value.detailRef))
    && typeof value.truncated === 'boolean';
}
function validateTask(task, rootId) {
  if (!exactKeys(task, TASK_KEYS, ['executionPolicy','progress']) || task.version !== 1 || task.rootJobId !== rootId || !validUuid(task.taskId)
    || !(task.parentTaskId === null || validUuid(task.parentTaskId)) || !text(task.requestKey, 2048) || !digest(task.requestDigest)
    || !(task.childConversationId === null || validUuid(task.childConversationId)) || !workspace(task.workspaceRef)
    || !['read', 'write'].includes(task.access) || !['shared', 'worktree'].includes(task.isolation)
    || !text(task.name, 512) || !text(task.task, 48 * 1024, true) || !model(task.requestedModel)
    || !(task.actualModel === null || model(task.actualModel)) || !TASK_STATES.includes(task.state) || !revision(task.revision)
    || !result(task.result) || !Object.hasOwn(CLEANUP_NEXT, task.cleanup)
    || !(task.errorCode === null || typeof task.errorCode === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(task.errorCode))
    || !(task.waitReason === null || ['resource', 'workspace', 'approval'].includes(task.waitReason))
    || !date(task.createdAt) || !date(task.updatedAt) || !(task.supersedes === null || validUuid(task.supersedes))) fail('subagent_storage_corrupt');
  validateParentAnchor(task.parentAnchor);
  validateExecutionPolicy(task.executionPolicy ?? null, task.access);
  if (task.progress !== undefined && (!projectTaskProgress(task.progress) || !same(projectTaskProgress(task.progress),task.progress))) fail('subagent_storage_corrupt');
  if (task.state === 'completed' && task.result === null) fail('subagent_storage_corrupt');
  if (task.state === 'cancelled' && task.childConversationId !== null && task.cleanup !== 'confirmed') fail('subagent_storage_corrupt');
}
export function validateRoot(root, expectedId = null) {
  if (!exactKeys(root, ['version', 'rootJobId', 'parentAnchor', 'revision', 'closed', 'tasks', 'deliveries']) || root.version !== 1
    || !validUuid(root.rootJobId) || expectedId !== null && root.rootJobId !== expectedId || !revision(root.revision)
    || typeof root.closed !== 'boolean' || !Array.isArray(root.tasks) || !Array.isArray(root.deliveries)) fail('subagent_storage_corrupt');
  validateParentAnchor(root.parentAnchor);
  const tasks = new Map(), keys = new Set();
  for (const task of root.tasks) {
    validateTask(task, root.rootJobId);
    if (tasks.has(task.taskId) || keys.has(task.requestKey) || !same(task.parentAnchor, root.parentAnchor)) fail('subagent_storage_corrupt');
    tasks.set(task.taskId, task); keys.add(task.requestKey);
  }
  for (const task of root.tasks) {
    const parents = new Set([task.taskId]);
    let parent = task.parentTaskId;
    while (parent !== null) {
      if (parents.has(parent) || !tasks.has(parent)) fail('subagent_storage_corrupt');
      parents.add(parent); parent = tasks.get(parent).parentTaskId;
    }
  }
  const deliveryKeys = new Set(), ids = new Set(), deliveredTasks = new Set();
  for (const item of root.deliveries) {
    if (!exactKeys(item, DELIVERY_KEYS) || item.version !== 1 || !opaque(item.deliveryId) || !tasks.has(item.taskId)
      || !terminal.has(tasks.get(item.taskId).state) || !Object.hasOwn(DELIVERY_NEXT, item.state) || !revision(item.revision)
      || !digest(item.contentDigest) || !date(item.createdAt) || !date(item.updatedAt)) fail('subagent_storage_corrupt');
    const key = `${item.taskId}:${item.contentDigest}`;
    if (deliveryKeys.has(key) || ids.has(item.deliveryId)) fail('subagent_storage_corrupt');
    deliveryKeys.add(key); ids.add(item.deliveryId); deliveredTasks.add(item.taskId);
  }
  if (!root.closed && root.tasks.some(task => terminal.has(task.state) && task.result !== null && !deliveredTasks.has(task.taskId))) fail('subagent_outbox_required');
}
export function decodeRoot(snapshot, id) {
  if (!snapshot) return null;
  const textValue = snapshot.bytes.toString('utf8');
  if (!Buffer.from(textValue, 'utf8').equals(snapshot.bytes)) fail('subagent_storage_corrupt');
  let value;
  try { value = JSON.parse(textValue); } catch { fail('subagent_storage_corrupt'); }
  if (value?.version !== 1) fail('subagent_storage_schema_unsupported');
  validateRoot(value, id);
  // Older records without an execution snapshot remain readable; a service may
  // not launch/recover them until a separate trusted proof flow exists.
  for (const task of value.tasks) task.executionPolicy ??= null;
  return value;
}
export function normalizeIntent(intent, root) {
  const required = ['requestKey', 'requestDigest', 'access', 'isolation', 'name', 'task', 'requestedModel'];
  const optional = ['taskId', 'parentTaskId', 'parentAnchor', 'childConversationId', 'workspaceRef', 'executionPolicy', 'actualModel',
    'state', 'result', 'cleanup', 'errorCode', 'waitReason', 'supersedes', 'createdAt', 'updatedAt'];
  if (!exactKeys(intent, required, optional)) fail('subagent_invalid_intent');
  const now = new Date().toISOString();
  const task = {
    version: 1, taskId: intent.taskId ?? createTaskId(), rootJobId: root.rootJobId,
    parentTaskId: intent.parentTaskId ?? null, parentAnchor: validateParentAnchor(intent.parentAnchor ?? root.parentAnchor),
    requestKey: intent.requestKey, requestDigest: intent.requestDigest, childConversationId: intent.childConversationId ?? null,
    workspaceRef: intent.workspaceRef ?? null, access: intent.access, isolation: intent.isolation, name: intent.name, task: intent.task,
    requestedModel: clone(intent.requestedModel), executionPolicy: validateExecutionPolicy(intent.executionPolicy ?? null, intent.access),
    actualModel: intent.actualModel ?? null, state: intent.state ?? 'queued', revision: 1, result: intent.result ?? null,
    cleanup: intent.cleanup ?? 'not_started', errorCode: intent.errorCode ?? null, waitReason: intent.waitReason ?? null,
    createdAt: intent.createdAt ?? now, updatedAt: intent.updatedAt ?? now, supersedes: intent.supersedes ?? null,
  };
  if (!uuidV8(task.taskId) || task.state !== 'queued' || task.childConversationId !== null || task.workspaceRef !== null
    || task.actualModel !== null || task.result !== null || task.cleanup !== 'not_started') fail('subagent_invalid_intent');
  validateTask(task, root.rootJobId);
  return task;
}
export function sameRequestPayload(a, b) {
  return ['parentTaskId', 'parentAnchor', 'access', 'isolation', 'name', 'task', 'requestedModel', 'executionPolicy', 'supersedes']
    .every(key => same(a[key] ?? null, b[key] ?? null));
}
export function reviseDraft(current, draft) {
  if (draft.version !== current.version || draft.rootJobId !== current.rootJobId || draft.revision !== current.revision
    || !same(draft.parentAnchor, current.parentAnchor) || current.closed && draft.closed !== true
    || typeof draft.closed !== 'boolean' || !Array.isArray(draft.tasks) || draft.tasks.length !== current.tasks.length
    || !Array.isArray(draft.deliveries)) fail('subagent_invalid_transaction');
  const now = new Date().toISOString();
  for (let i = 0; i < current.tasks.length; i++) {
    const old = current.tasks[i], next = draft.tasks[i];
    if (!next || next.version !== old.version || next.taskId !== old.taskId || next.rootJobId !== old.rootJobId
      || next.requestKey !== old.requestKey || next.requestDigest !== old.requestDigest || !sameRequestPayload(old, next)
      || next.revision !== old.revision || next.createdAt !== old.createdAt || next.updatedAt !== old.updatedAt) fail('subagent_invalid_transaction');
    if (terminal.has(old.state) ? next.state !== old.state : !TASK_NEXT[old.state]?.includes(next.state)) fail('subagent_terminal');
    if (!CLEANUP_NEXT[old.cleanup]?.includes(next.cleanup) || old.result !== null && !same(old.result, next.result)
      || old.childConversationId !== null && old.childConversationId !== next.childConversationId
      || old.workspaceRef !== null && !same(old.workspaceRef, next.workspaceRef)
      || old.actualModel !== null && !same(old.actualModel, next.actualModel)) fail('subagent_invalid_transaction');
    if (terminal.has(old.state) && !same(old.progress,next.progress)) fail('subagent_invalid_transaction');
    for (const key of ['toolCount','turnCount','durationMs']) if ((next.progress?.[key] ?? 0) < (old.progress?.[key] ?? 0)) fail('subagent_invalid_transaction');
    if (!same(old, next)) { next.revision = old.revision + 1; next.updatedAt = now; }
  }
  const oldDeliveries = new Map(current.deliveries.map(item => [item.deliveryId, item])), seen = new Set();
  for (const item of draft.deliveries) {
    if (!item || seen.has(item.deliveryId)) fail('subagent_invalid_transaction');
    seen.add(item.deliveryId);
    const old = oldDeliveries.get(item.deliveryId);
    if (old) {
      if (item.taskId !== old.taskId || item.contentDigest !== old.contentDigest || item.version !== old.version
        || !DELIVERY_NEXT[old.state]?.includes(item.state) || item.revision !== old.revision
        || item.createdAt !== old.createdAt || item.updatedAt !== old.updatedAt) fail('subagent_delivery_terminal');
      if ((current.closed || draft.closed) && item.state !== old.state && !['recorded', 'delivery_unknown', 'disposed'].includes(item.state)) fail('subagent_root_closed');
      if (item.state !== old.state) { item.revision = old.revision + 1; item.updatedAt = now; }
    } else {
      if ((current.closed || draft.closed) && item.state !== 'disposed') fail('subagent_root_closed');
      if (!['pending', 'disposed'].includes(item.state)) fail('subagent_invalid_transaction');
      item.version ??= 1; item.revision ??= 1; item.createdAt ??= now; item.updatedAt ??= now;
    }
  }
  if ([...oldDeliveries.keys()].some(id => !seen.has(id))) fail('subagent_invalid_transaction');
  if (same(current, draft)) return current;
  draft.revision = current.revision + 1;
  validateRoot(draft, current.rootJobId);
  return draft;
}
