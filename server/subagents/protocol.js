import { randomUUID } from 'node:crypto';
import { isModelId, isProviderId } from '../../public/provider-management/contract.js';

export const PROTOCOL_VERSION = 1;
export const MAX_INPUT_BYTES = 64 * 1024;
export const TASK_STATES = Object.freeze([
  'queued', 'preparing', 'starting', 'running', 'waiting', 'cancelling',
  'completed', 'failed', 'cancelled', 'interrupted', 'unknown',
]);
export const TERMINAL_TASK_STATES = Object.freeze([
  'completed', 'failed', 'cancelled', 'interrupted', 'unknown',
]);

export const needsTaskStop = task => !TERMINAL_TASK_STATES.includes(task.state)
  || ['pending', 'unknown'].includes(task.cleanup);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_CURSOR = /^[A-Za-z0-9._~-]{1,1024}$/;
const BUILTIN_TOOLS = new Set(['read', 'ls', 'find', 'grep', 'edit', 'write', 'bash']);
const READ_TOOLS = new Set(['read', 'ls', 'find', 'grep']);
export const SUBAGENT_THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, allowed, required = []) => {
  if (!isObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string' || !allowed.includes(key))) return false;
  if (required.some(key => !Object.hasOwn(value, key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value') && descriptor.enumerable;
  });
};
const boundedText = (value, maxBytes, { multiline = false, trim = false } = {}) => {
  if (typeof value !== 'string' || !value || (trim && !value.trim())) return false;
  if (Buffer.byteLength(value, 'utf8') > maxBytes) return false;
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) return false;
  return multiline ? !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)
    : !/[\u0000-\u001F\u007F-\u009F]/u.test(value);
};
const validUuid = value => typeof value === 'string' && UUID.test(value);

// A failed Stop keeps the task cancelling until its original owner confirms
// cleanup. Never treat an ordinary in-flight cancel as a retryable failure.
export const isTaskCleanupRetry = task => task.state === 'cancelling'
  ? task.cleanup === 'unknown' && task.errorCode === 'child_stop_unconfirmed' && validUuid(task.childConversationId)
  : task.state !== 'unknown' && TERMINAL_TASK_STATES.includes(task.state) && needsTaskStop(task);

// SessionRuntime strips wire-supplied generation fields. Only the matching
// host generation can turn a prompt response into a terminal preflight error.
export const isRejectedPrompt = (event, id) => typeof id === 'string' && event?.type === 'response'
  && event.command === 'prompt' && event.success === false && event.id === id
  && event.generationResult?.requestId === id && event.generationResult.outcome === 'failed';

export function createTaskId() {
  const id = randomUUID();
  return `${id.slice(0, 14)}8${id.slice(15)}`;
}

/** Backend-captured capability snapshot. This is never accepted from model input. */
export function validateExecutionPolicy(value, access = null) {
  if (value === null) return null;
  if (!exactKeys(value, ['version', 'leaf', 'builtinTools']) || value.version !== 1 || value.leaf !== true
    || !Array.isArray(value.builtinTools) || value.builtinTools.some(tool => !BUILTIN_TOOLS.has(tool))
    || new Set(value.builtinTools).size !== value.builtinTools.length
    || access === 'read' && value.builtinTools.some(tool => !READ_TOOLS.has(tool))) fail('subagent_invalid_policy');
  return { version: 1, leaf: true, builtinTools: [...value.builtinTools] };
}

function assertJsonInput(value) {
  const seen = new Set();
  function visit(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number') { if (!Number.isFinite(item)) fail('subagent_invalid_input'); return; }
    if (typeof item !== 'object' || seen.has(item)) fail('subagent_invalid_input');
    seen.add(item);
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail('subagent_invalid_input');
        visit(descriptor.value);
      }
      if (Reflect.ownKeys(item).some(key => typeof key === 'symbol'
        || (key !== 'length' && !/^(0|[1-9]\d*)$/.test(key)))) fail('subagent_invalid_input');
    } else {
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) fail('subagent_invalid_input');
      for (const key of Reflect.ownKeys(item)) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (typeof key !== 'string' || !descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail('subagent_invalid_input');
        visit(descriptor.value);
      }
    }
    seen.delete(item);
  }
  try { visit(value); }
  catch (error) {
    if (error?.code === 'subagent_invalid_input') throw error;
    fail('subagent_invalid_input');
  }
  let serialized;
  try { serialized = JSON.stringify(value); } catch { fail('subagent_invalid_input'); }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_INPUT_BYTES) fail('subagent_input_too_large');
}

function validateTarget(value) {
  if (!exactKeys(value, ['provider', 'modelId', 'thinkingLevel'], ['provider', 'modelId'])
    || !isProviderId(value.provider) || !isModelId(value.modelId)
    || value.thinkingLevel !== undefined && !SUBAGENT_THINKING_LEVELS.includes(value.thinkingLevel)) fail('subagent_invalid_input');
  return {
    provider: value.provider,
    modelId: value.modelId,
    ...(value.thinkingLevel === undefined ? {} : { thinkingLevel: value.thinkingLevel }),
  };
}

/** Validate the complete model-provided batch before the caller performs any side effect. */
export function validateSpawnInput(input) {
  assertJsonInput(input);
  if (!exactKeys(input, ['tasks'], ['tasks']) || !Array.isArray(input.tasks) || input.tasks.length === 0) fail('subagent_invalid_input');
  const keys = new Set();
  const tasks = input.tasks.map(item => {
    if (!exactKeys(item, ['key', 'name', 'task', 'access', 'workspace', 'target'], ['key', 'task'])) fail('subagent_invalid_input');
    if (!boundedText(item.key, 128, { trim: true }) || keys.has(item.key)
      || !boundedText(item.task, 48 * 1024, { multiline: true, trim: true })) fail('subagent_invalid_input');
    keys.add(item.key);
    const access = Object.hasOwn(item, 'access') ? item.access : 'write';
    if (access !== 'read' && access !== 'write') fail('subagent_invalid_input');
    const workspace = Object.hasOwn(item, 'workspace') ? item.workspace : (access === 'write' ? 'worktree' : 'shared');
    if (workspace !== 'shared' && workspace !== 'worktree') fail('subagent_invalid_input');
    if (item.name !== undefined && !boundedText(item.name, 512, { trim: true })) fail('subagent_invalid_input');
    return {
      key: item.key,
      name: item.name ?? item.key,
      task: item.task,
      access,
      workspace,
      ...(item.target === undefined ? {} : { target: validateTarget(item.target) }),
    };
  });
  return { tasks };
}

/** Strictly validate the stable, non-executable origin anchor persisted with a root/task. */
export function validateParentAnchor(anchor) {
  if (!isObject(anchor) || (anchor.kind !== 'classic' && anchor.kind !== 'runtime')) fail('subagent_invalid_anchor');
  const required = ['kind', 'nativeSessionId', 'branchId', 'turnId'];
  const allowed = [...required, ...(anchor.kind === 'runtime' ? ['conversationId'] : [])];
  if (!exactKeys(anchor, allowed, [...required, ...(anchor.kind === 'runtime' ? ['conversationId'] : [])])
    || !boundedText(anchor.nativeSessionId, 512, { trim: true })
    || !boundedText(anchor.branchId, 512, { trim: true })
    || !boundedText(anchor.turnId, 512, { trim: true })
    || (anchor.kind === 'runtime' && !boundedText(anchor.conversationId, 256, { trim: true }))) fail('subagent_invalid_anchor');
  return {
    kind: anchor.kind,
    nativeSessionId: anchor.nativeSessionId,
    branchId: anchor.branchId,
    turnId: anchor.turnId,
    ...(anchor.kind === 'runtime' ? { conversationId: anchor.conversationId } : {}),
  };
}

/** Query operations share one closed schema; a cursor is opaque and never a filesystem locator. */
export function validateTaskQuery(input, { operation = 'status' } = {}) {
  assertJsonInput(input);
  if (!['status', 'wait', 'cancel'].includes(operation)) fail('subagent_invalid_query');
  const allowed = operation === 'status'
    ? ['taskIds', 'cursor', 'limit']
    : operation === 'wait' ? ['taskIds', 'timeoutMs'] : ['taskIds'];
  if (!exactKeys(input, allowed)) fail('subagent_invalid_query');
  const output = {};
  if (Object.hasOwn(input, 'taskIds')) {
    if (!Array.isArray(input.taskIds) || input.taskIds.length === 0) fail('subagent_invalid_query');
    const ids = input.taskIds.map(id => {
      if (!validUuid(id)) fail('subagent_invalid_query');
      return id.toLowerCase();
    });
    if (new Set(ids).size !== ids.length) fail('subagent_invalid_query');
    output.taskIds = ids;
  }
  if (operation === 'status') {
    if (!output.taskIds) {
      if (Object.hasOwn(input, 'cursor') && (typeof input.cursor !== 'string' || !SAFE_CURSOR.test(input.cursor))) fail('subagent_invalid_query');
      if (input.cursor !== undefined) output.cursor = input.cursor;
      const limit = Object.hasOwn(input, 'limit') ? input.limit : 25;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('subagent_invalid_query');
      output.limit = limit;
    } else if (Object.hasOwn(input, 'cursor') || Object.hasOwn(input, 'limit')) fail('subagent_invalid_query');
  } else if (operation === 'wait') {
    if (!output.taskIds) fail('subagent_invalid_query');
    const timeoutMs = Object.hasOwn(input, 'timeoutMs') ? input.timeoutMs : 30000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 45000) fail('subagent_invalid_query');
    output.timeoutMs = timeoutMs;
  } else if (!output.taskIds) fail('subagent_invalid_query');
  return output;
}

const publicText = (value, max) => typeof value === 'string' && boundedText(value, max, { multiline: true }) ? value : null;
const publicOpaque = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{1,512}$/.test(value) ? value : null;
const publicModel = value => isObject(value) && isProviderId(value.provider) && isModelId(value.modelId)
  && (value.thinkingLevel === undefined || SUBAGENT_THINKING_LEVELS.includes(value.thinkingLevel))
  ? { provider: value.provider, modelId: value.modelId, ...(value.thinkingLevel === undefined ? {} : { thinkingLevel: value.thinkingLevel }) }
  : null;

/** Progress contains facts only, never raw arguments, transcript or usage payloads. */
export function projectTaskProgress(value) {
  if (!isObject(value)) return null;
  const progress = {};
  if (typeof value.currentTool === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(value.currentTool)) progress.currentTool = value.currentTool;
  for (const key of ['toolCount','turnCount','durationMs']) if (Number.isSafeInteger(value[key]) && value[key] >= 0) progress[key] = value[key];
  return Object.keys(progress).length ? progress : null;
}

/** Return only display-safe task facts. Unknown states and cleanup remain explicitly unknown. */
export function projectTask(task) {
  const state = TASK_STATES.includes(task?.state) ? task.state : 'unknown';
  const cleanup = ['not_started', 'pending', 'confirmed', 'unknown'].includes(task?.cleanup) ? task.cleanup : 'unknown';
  const result = isObject(task?.result) && typeof task.result.truncated === 'boolean'
    ? { summary: publicText(task.result.summary, 8192), detailRef: publicOpaque(task.result.detailRef), truncated: task.result.truncated }
    : null;
  return {
    version: PROTOCOL_VERSION,
    origin: 'app_owned',
    taskId: validUuid(task?.taskId) ? task.taskId.toLowerCase() : null,
    rootJobId: validUuid(task?.rootJobId) ? task.rootJobId.toLowerCase() : null,
    parentTaskId: task?.parentTaskId === null ? null : validUuid(task?.parentTaskId) ? task.parentTaskId.toLowerCase() : null,
    childConversationId: task?.childConversationId === null ? null : validUuid(task?.childConversationId) ? task.childConversationId.toLowerCase() : null,
    name: publicText(task?.name, 512),
    task: publicText(task?.task, 48 * 1024),
    access: task?.access === 'write' ? 'write' : task?.access === 'read' ? 'read' : null,
    isolation: task?.isolation === 'worktree' ? 'worktree' : task?.isolation === 'shared' ? 'shared' : null,
    requestedModel: publicModel(task?.requestedModel),
    actualModel: task?.actualModel === null ? null : publicModel(task?.actualModel),
    state,
    revision: Number.isSafeInteger(task?.revision) && task.revision > 0 ? task.revision : null,
    result,
    ...(projectTaskProgress(task?.progress) ? {progress:projectTaskProgress(task.progress)} : {}),
    cleanup,
    errorCode: typeof task?.errorCode === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(task.errorCode) ? task.errorCode : null,
    waitReason: ['resource', 'workspace', 'approval'].includes(task?.waitReason) ? task.waitReason : null,
    createdAt: publicText(task?.createdAt, 64),
    updatedAt: publicText(task?.updatedAt, 64),
    capabilities: {
      details: validUuid(task?.taskId) && validUuid(task?.childConversationId),
      cancel: validUuid(task?.taskId) && validUuid(task?.rootJobId) && !TERMINAL_TASK_STATES.includes(state) && state !== 'unknown',
    },
  };
}
