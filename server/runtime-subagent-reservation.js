import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Ordinary GUI request IDs are v4. Reserve a durable, unambiguous namespace
// without adding task/parent/policy fields to the conversation v1 schema.
export const SUBAGENT_EXECUTION_PROFILE_KIND = 'subagent';
export const isSubagentRequestId = value => typeof value === 'string'
  && /^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value);
export function createSubagentRequestId() {
  const id = randomUUID();
  return id.slice(0, 14) + '8' + id.slice(15);
}

// These shapes are backend-only. A task owns its payload/policy in the task
// store; the existing v1 conversation record owns only workspace + requestId.
const WORKSPACE_KEYS = ['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd', 'root', 'branch'];
const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));
const invalid = () => { throw Object.assign(Error('invalid_request'), { code: 'invalid_request' }); };
const pathKey = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
export const reservationId = value => typeof value === 'string' && /^[\da-f-]{36}$/.test(value);

export function reservationInput(args) {
  if (!closed(args, ['requestId', 'workspace']) || !isSubagentRequestId(args.requestId)) invalid();
  const workspace = args.workspace;
  if (!closed(workspace, WORKSPACE_KEYS)
    || !WORKSPACE_KEYS.filter(key => key !== 'branch').every(key => typeof workspace[key] === 'string' && workspace[key])
    || (workspace.branch !== undefined && typeof workspace.branch !== 'string')
    || !path.isAbsolute(workspace.cwd) || !path.isAbsolute(workspace.root)) invalid();
  // Copy before any queued/awaited work: callers cannot change the identity
  // while admission is proving it, or mutate a record after reserve returned.
  return { requestId: args.requestId, workspace: { ...workspace } };
}

export function validateSubagentExecutionProfile(value, requestId) {
  const readTools = ['read', 'ls', 'find', 'grep'];
  const allowed = value?.access === 'read' ? readTools : [...readTools, 'bash', 'edit', 'write'];
  if (!closed(value, ['kind', 'taskId', 'access', 'builtinTools', 'leaf'])
    || value.kind !== SUBAGENT_EXECUTION_PROFILE_KIND || value.taskId !== requestId || value.leaf !== true
    || !['read', 'write'].includes(value.access) || !Array.isArray(value.builtinTools) || !value.builtinTools.length
    || !value.builtinTools.every(tool => allowed.includes(tool))
    || new Set(value.builtinTools).size !== value.builtinTools.length) {
    throw Object.assign(Error('execution_profile_unavailable'), { code: 'execution_profile_unavailable' });
  }
  return Object.freeze({ ...value, builtinTools: Object.freeze([...value.builtinTools]) });
}

export function reservedLaunchInput(args) {
  if (!closed(args, ['requestId', 'conversationId'])
    || !isSubagentRequestId(args.requestId) || !reservationId(args.conversationId)) invalid();
  return { requestId: args.requestId, conversationId: args.conversationId };
}

export function sameReservationWorkspace(expected, current) {
  return WORKSPACE_KEYS.every(key => ['cwd', 'root'].includes(key)
    ? typeof current?.[key] === 'string' && pathKey(expected[key]) === pathKey(current[key])
    : expected[key] === current?.[key]);
}
