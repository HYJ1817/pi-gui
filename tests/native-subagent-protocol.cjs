const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
let assertions = 0;
const a = new Proxy(assert, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => { const result = target[key](...args); assertions++; return result; };
} });
const api = import('../server/subagents/protocol.js');
const bad = (fn, code) => a.throws(fn, error => error.code === code && error.message === code);
const spawn = extra => ({ tasks: [{ key: 'research', task: 'Inspect the fixtures only.', ...extra }] });
const anchor = () => ({ kind: 'classic', nativeSessionId: 'session', branchId: 'b12', turnId: 'c34' });
after(() => console.log(`native-subagent-protocol: ${assertions} assertions passed`));

test('spawn defaults to write/worktree, with explicit read and shared workspace choices', async () => {
  const { validateSpawnInput } = await api;
  a.deepEqual(validateSpawnInput(spawn()).tasks[0], { key: 'research', name: 'research', task: 'Inspect the fixtures only.', access: 'write', workspace: 'worktree' });
  a.equal(validateSpawnInput(spawn({ access: 'write' })).tasks[0].workspace, 'worktree');
  a.equal(validateSpawnInput(spawn({ access: 'write', workspace: 'shared' })).tasks[0].workspace, 'shared');
  a.equal(validateSpawnInput(spawn({ workspace: 'worktree' })).tasks[0].access, 'write');
  a.equal(validateSpawnInput(spawn({ access: 'read' })).tasks[0].workspace, 'shared');
});
test('task and target are copied, not caller-owned aliases, thinking selection survives', async () => {
  const { validateSpawnInput } = await api;
  const input = spawn({ target: { provider: 'fixture', modelId: 'test/model', thinkingLevel: 'high' } });
  const normalized = validateSpawnInput(input);
  a.deepEqual(normalized.tasks[0].target, input.tasks[0].target);
  input.tasks[0].target.modelId = 'changed';
  a.equal(normalized.tasks[0].target.modelId, 'test/model');
});
test('all unknown authority fields fail at top level, item and target', async () => {
  const { validateSpawnInput } = await api;
  for (const key of ['cwd', 'owner', 'path', 'token', 'argv', 'env', 'sessionId', 'executionPolicy']) {
    bad(() => validateSpawnInput({ ...spawn(), [key]: 'PRIVATE_MARKER' }), 'subagent_invalid_input');
    bad(() => validateSpawnInput(spawn({ [key]: 'PRIVATE_MARKER' })), 'subagent_invalid_input');
    bad(() => validateSpawnInput(spawn({ target: { provider: 'fixture', modelId: 'm', [key]: 'PRIVATE_MARKER' } })), 'subagent_invalid_input');
  }
});
test('whole batch rejects duplicate/invalid late items without returning partial work', async () => {
  const { validateSpawnInput } = await api;
  bad(() => validateSpawnInput({ tasks: [spawn().tasks[0], spawn().tasks[0]] }), 'subagent_invalid_input');
  bad(() => validateSpawnInput({ tasks: [spawn().tasks[0], { key: 'later', task: '' }] }), 'subagent_invalid_input');
  bad(() => validateSpawnInput({ tasks: [] }), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ access: 'admin' })), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ workspace: 'arbitrary' })), 'subagent_invalid_input');
});
test('64KiB total UTF-8 budget is distinct from task count', async () => {
  const { validateSpawnInput, MAX_INPUT_BYTES } = await api;
  const many = { tasks: Array.from({ length: 300 }, (_, i) => ({ key: `k${i}`, task: 'Read.' })) };
  a.equal(validateSpawnInput(many).tasks.length, 300);
  a.equal(MAX_INPUT_BYTES, 65536);
  bad(() => validateSpawnInput(spawn({ task: '汉'.repeat(20000) })), 'subagent_invalid_input');
  bad(() => validateSpawnInput({ tasks: [{ key: 'a', task: 'x'.repeat(35000) }, { key: 'b', task: 'x'.repeat(35000) }] }), 'subagent_input_too_large');
});
test('unsafe JSON shapes, accessors, prototypes, cycles, holes and controls reject without executing accessors', async () => {
  const { validateSpawnInput } = await api;
  let invoked = false;
  const input = spawn(); Object.defineProperty(input.tasks[0], 'name', { enumerable: true, get() { invoked = true; return 'bad'; } });
  bad(() => validateSpawnInput(input), 'subagent_invalid_input'); a.equal(invoked, false);
  const cycle = {}; cycle.self = cycle;
  bad(() => validateSpawnInput(cycle), 'subagent_invalid_input');
  bad(() => validateSpawnInput({ tasks: new Array(2) }), 'subagent_invalid_input');
  bad(() => validateSpawnInput(Object.assign(Object.create({ owner: 'bad' }), spawn())), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ task: 'nul\0marker' })), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ key: 'line\nkey' })), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ task: '\uD800' })), 'subagent_invalid_input');
  a.equal(validateSpawnInput(spawn({ task: 'line1\nline2\ttext' })).tasks[0].task, 'line1\nline2\ttext');
});
test('anchor has a closed stable shape and accepts short Pi entry ids', async () => {
  const { validateParentAnchor } = await api;
  a.deepEqual(validateParentAnchor(anchor()), anchor());
  const runtime = { ...anchor(), kind: 'runtime', conversationId: randomUUID() };
  a.deepEqual(validateParentAnchor(runtime), runtime);
  bad(() => validateParentAnchor({ ...anchor(), conversationId: randomUUID() }), 'subagent_invalid_anchor');
  bad(() => validateParentAnchor({ ...anchor(), kind: 'runtime' }), 'subagent_invalid_anchor');
  for (const field of ['nativeSessionId', 'branchId', 'turnId']) bad(() => validateParentAnchor({ ...anchor(), [field]: '' }), 'subagent_invalid_anchor');
  bad(() => validateParentAnchor({ ...anchor(), owner: { token: 'PRIVATE_MARKER' } }), 'subagent_invalid_anchor');
});
test('UUIDv8 task namespace preserves uniqueness and query accepts old UUIDs', async () => {
  const { createTaskId, validateTaskQuery } = await api;
  const ids = Array.from({ length: 500 }, createTaskId);
  a.equal(new Set(ids).size, 500);
  a.equal(ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)), true);
  const historicalId = randomUUID();
  a.deepEqual(validateTaskQuery({ taskIds: [historicalId, ids[0]] }).taskIds, [historicalId, ids[0]]);
});
test('query supports first-page pagination without imposing a lifetime task cap', async () => {
  const { validateTaskQuery } = await api;
  a.deepEqual(validateTaskQuery({}), { limit: 25 });
  a.deepEqual(validateTaskQuery({ cursor: 'opaque_abc.2', limit: 80 }), { cursor: 'opaque_abc.2', limit: 80 });
  a.equal(validateTaskQuery({ taskIds: Array.from({ length: 300 }, randomUUID) }).taskIds.length, 300);
  for (const limit of [0, -1, 101, '25', 1.5]) bad(() => validateTaskQuery({ limit }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({ cursor: '../PRIVATE_MARKER' }), 'subagent_invalid_query');
  const id = randomUUID();
  bad(() => validateTaskQuery({ taskIds: [id, id.toUpperCase()] }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({ taskIds: [id], cursor: 'other' }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({ taskIds: [id], owner: 'PRIVATE_MARKER' }), 'subagent_invalid_query');
});
test('wait and cancel closed schemas never turn timeout into cancellation', async () => {
  const { validateTaskQuery } = await api;
  const taskIds = [randomUUID()];
  a.deepEqual(validateTaskQuery({ taskIds }, { operation: 'wait' }), { taskIds, timeoutMs: 30000 });
  a.equal(validateTaskQuery({ taskIds, timeoutMs: 45000 }, { operation: 'wait' }).timeoutMs, 45000);
  a.equal(validateTaskQuery({ taskIds, timeoutMs: 0 }, { operation: 'wait' }).timeoutMs, 0);
  a.deepEqual(validateTaskQuery({ taskIds }, { operation: 'cancel' }), { taskIds });
  bad(() => validateTaskQuery({ taskIds, timeoutMs: 45001 }, { operation: 'wait' }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({ taskIds, timeoutMs: 1 }, { operation: 'cancel' }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({}, { operation: 'cancel' }), 'subagent_invalid_query');
});
test('policy is leaf-only, closed builtin intersection; read excludes write side doors', async () => {
  const { validateExecutionPolicy } = await api;
  const policy = { version: 1, leaf: true, builtinTools: ['read', 'grep'] };
  a.deepEqual(validateExecutionPolicy(policy, 'read'), policy);
  a.equal(validateExecutionPolicy(null), null);
  for (const tool of ['bash', 'edit', 'write', 'codemode', 'mcp', 'gui_subagent_spawn']) {
    bad(() => validateExecutionPolicy({ ...policy, builtinTools: ['read', tool] }, 'read'), 'subagent_invalid_policy');
  }
  a.deepEqual(validateExecutionPolicy({ ...policy, builtinTools: ['bash', 'edit', 'read'] }, 'write').builtinTools, ['bash', 'edit', 'read']);
  bad(() => validateExecutionPolicy({ ...policy, builtinTools: ['read', 'read'] }), 'subagent_invalid_policy');
  bad(() => validateExecutionPolicy({ ...policy, leaf: false }), 'subagent_invalid_policy');
  bad(() => validateExecutionPolicy({ ...policy, sourcePath: 'PRIVATE_MARKER' }), 'subagent_invalid_policy');
});
test('public task projection excludes private authority and nested extras', async () => {
  const { projectTask, createTaskId } = await api;
  const record = {
    taskId: createTaskId(), rootJobId: randomUUID(), parentTaskId: null, childConversationId: randomUUID(), name: 'research', task: 'Read fixture',
    state: 'running', revision: 3, cleanup: 'unknown', access: 'read', isolation: 'shared',
    requestedModel: { provider: 'fixture', modelId: 'm', thinkingLevel: 'high', token: 'PRIVATE_MARKER' }, actualModel: null,
    result: { summary: 'done', detailRef: 'detail_123', truncated: false, env: 'PRIVATE_MARKER' },
    requestKey: 'PRIVATE_MARKER', requestDigest: 'PRIVATE_MARKER', parentAnchor: { path: 'PRIVATE_MARKER' },
    executionPolicy: { version: 1, leaf: true, builtinTools: ['read'] }, owner: 'PRIVATE_MARKER', token: 'PRIVATE_MARKER',
    workspaceRef: { path: 'PRIVATE_MARKER' }, errorCode: 'recovery_required', waitReason: 'resource', createdAt: '2026-11-30T00:00:00.000Z',
  };
  const projected = projectTask(record);
  a.equal(JSON.stringify(projected).includes('PRIVATE_MARKER'), false);
  a.equal(Object.hasOwn(projected, 'executionPolicy'), false);
  a.deepEqual(projected.requestedModel, { provider: 'fixture', modelId: 'm', thinkingLevel: 'high' });
  a.equal(projected.cleanup, 'unknown');
  a.deepEqual(projected.capabilities, { details: true, cancel: true });
  a.deepEqual(projected.result, { summary: 'done', detailRef: 'detail_123', truncated: false });
});
test('explicit null types do not silently acquire task, pagination or wait defaults', async () => {
  const { validateSpawnInput, validateTaskQuery, projectTask } = await api;
  bad(() => validateSpawnInput(spawn({ access: null })), 'subagent_invalid_input');
  bad(() => validateSpawnInput(spawn({ workspace: null })), 'subagent_invalid_input');
  bad(() => validateTaskQuery({ limit: null }), 'subagent_invalid_query');
  bad(() => validateTaskQuery({ taskIds: [randomUUID()], timeoutMs: null }, { operation: 'wait' }), 'subagent_invalid_query');
  a.equal(projectTask({ state: 'running' }).capabilities.cancel, false);
  a.equal(projectTask({ errorCode: 'PRIVATE_MARKER' }).errorCode, null);
});
test('unknown state, cleanup, paths and invalid identifiers do not become success/capabilities', async () => {
  const { projectTask } = await api;
  const projected = projectTask({ state: 'future', cleanup: 'future', revision: 0, childConversationId: '../bad', result: { summary: 'done', detailRef: 'C:\\PRIVATE_MARKER', truncated: false } });
  a.equal(projected.state, 'unknown'); a.equal(projected.cleanup, 'unknown'); a.equal(projected.taskId, null);
  a.deepEqual(projected.capabilities, { details: false, cancel: false });
  a.equal(projected.result.detailRef, null);
});
