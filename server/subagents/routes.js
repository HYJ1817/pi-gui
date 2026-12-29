/* GUI reads are rooted in a backend-resolved native parent branch. A persisted
 * anchor is history, never an executable scope; cancellation re-enters the
 * orchestration engine's private, still-current parent capability. */
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { json, readRawBody } from '../http-utils.js';
import { activePath } from '../session-edit-target.js';
import { timelineFromMessages } from '../../public/runtime-timeline.js';
import { projectTask, needsTaskStop, isTaskCleanupRetry, TERMINAL_TASK_STATES } from './protocol.js';
import { deliveryIndex, projectDelivery } from './receipts.js';

const fail = code => { throw Object.assign(Error('Native task operation unavailable.'), { code }); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const closed = (value, keys, required = []) => object(value)
  && Object.keys(value).every(key => keys.includes(key)) && required.every(key => Object.hasOwn(value, key));
const id = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(value)) fail('invalid_task_cursor');
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'base64url')));
    if (encode(parsed) !== value) fail('invalid_task_cursor');
    return parsed;
  } catch { fail('invalid_task_cursor'); }
};
const codes = new Set(['invalid_request', 'invalid_task_cursor', 'task_not_found', 'stale_parent_scope',
  'native_history_unavailable', 'history_unavailable', 'subagent_storage_unavailable', 'subagent_storage_corrupt', 'subagent_storage_inside_project',
  'subagent_invalid_query', 'subagent_input_too_large', 'subagent_operation_unavailable', 'conversation_busy',
  'stale_conversation', 'subagent_idempotency_conflict', 'cleanup_pending']);

function parentInput(value) {
  if (closed(value, ['kind', 'nativeSessionId'], ['kind', 'nativeSessionId']) && value.kind === 'classic' && id(value.nativeSessionId)) {
    return { kind: 'classic', nativeSessionId: value.nativeSessionId };
  }
  if (closed(value, ['kind', 'conversationId'], ['kind', 'conversationId']) && value.kind === 'runtime' && id(value.conversationId)) {
    return { kind: 'runtime', conversationId: value.conversationId };
  }
  fail('invalid_request');
}

const current = async source => Boolean(source && (typeof source.isCurrentAsync === 'function'
  ? await source.isCurrentAsync() === true : typeof source.isCurrent === 'function' && source.isCurrent() === true));

async function verifiedParent(value, request) {
  if (!value || !id(value.sessionId) || !Array.isArray(value.entries)
    || !await current(value)
    || request.kind === 'classic' && value.sessionId !== request.nativeSessionId) fail('stale_parent_scope');
  const path = activePath(value.entries, value.leafId);
  if (!path) fail('native_history_unavailable');
  return { ...value, path, request };
}

function ownsAnchor(parent, anchor) {
  if (!anchor || anchor.nativeSessionId !== parent.sessionId) return false;
  const legacy = parent.request.kind === 'runtime' && parent.legacyClassicHistory === true && anchor.kind === 'classic';
  if (!legacy && (anchor.kind !== parent.request.kind
    || anchor.kind === 'runtime' && anchor.conversationId !== parent.request.conversationId)) return false;
  const index = parent.path.findIndex(entry => entry.id === anchor.branchId && entry.type === 'message'
    && entry.message?.role === 'assistant' && Array.isArray(entry.message.content)
    && entry.message.content.some(part => part?.type === 'toolCall' && /^gui_subagent_(spawn|status|wait|cancel)$/.test(part.name)));
  if (index < 0) return false;
  const turn = parent.path.slice(0, index + 1).findLast(entry => entry.type === 'message' && entry.message?.role === 'user');
  return anchor.turnId === (turn?.id || parent.path[index].id);
}

function historyGroups(path) {
  const groups = [];
  for (const entry of path) {
    if (entry.type !== 'message') continue;
    if (['user', 'assistant'].includes(entry.message?.role)) groups.push({ entry, messages: [entry.message] });
    else if (entry.message?.role === 'toolResult' && groups.at(-1)?.entry.message.role === 'assistant') {
      groups.at(-1).messages.push(entry.message);
    }
  }
  return groups;
}

export function createSubagentRoutes({ store, resolveParent, resolveChild, canCancelTask = () => false,
  cancelTasks = async () => fail('stale_parent_scope'), conversations = null } = {}) {
  async function inventory(request, selected = null) {
    const parent = await verifiedParent(await resolveParent(request), request);
    const rows = [];
    for (const root of store.listRoots()) {
      if (!ownsAnchor(parent, root.parentAnchor)) continue;
      const readOnly = request.kind !== root.parentAnchor.kind || parent.canControl !== true;
      const deliveries = deliveryIndex(root);
      for (const task of root.tasks) {
        if (!selected || selected.has(task.taskId)) rows.push({ task, anchor: root.parentAnchor, readOnly,
          delivery: task.rootJobId === root.rootJobId ? deliveries.get(task.taskId) : null });
      }
    }
    if (!await current(parent)) fail('stale_parent_scope');
    if (!selected) rows.sort((a, b) => String(a.task.createdAt).localeCompare(String(b.task.createdAt)) || a.task.taskId.localeCompare(b.task.taskId));
    return { parent, rows };
  }
  function view({ task, readOnly, delivery }) {
    const projected = projectTask(task);
    const receipt = projectDelivery(task, delivery);
    // A dormant/recovered nonterminal record is not proof of a live process.
    // Preserve its durable state, but make interrupted recovery explicit.
    const canCancel = !readOnly && needsTaskStop(task) && canCancelTask(task) === true;
    const recoveryRequired = !TERMINAL_TASK_STATES.includes(task.state) && !canCancel;
    return { ...projected, ...(receipt ? { receipt } : {}), ...(recoveryRequired ? { state: 'interrupted', recoveryRequired: true } : {}),
      canCancel, canViewDetails: Boolean(projected.childConversationId),
      capabilities: { ...projected.capabilities, cancel: canCancel } };
  }
  async function query(body) {
    if (!closed(body, ['parent', 'cursor', 'limit', 'taskIds', 'recentFirst'], ['parent'])
      || Object.hasOwn(body, 'recentFirst') && (body.recentFirst !== true || Object.hasOwn(body, 'taskIds'))) fail('invalid_request');
    const request = parentInput(body.parent);
    if (Object.hasOwn(body, 'taskIds')) {
      if (Object.hasOwn(body, 'cursor') || Object.hasOwn(body, 'limit') || !Array.isArray(body.taskIds)
        || body.taskIds.length < 1 || body.taskIds.length > 100
        || body.taskIds.some(taskId => typeof taskId !== 'string' || !UUID.test(taskId))) fail('invalid_request');
      const selected = new Set(body.taskIds.map(taskId => taskId.toLowerCase()));
      if (selected.size !== body.taskIds.length) fail('invalid_request');
      // Use the exact same scoped inventory and projection as pagination.
      // IDs outside this parent's current path are indistinguishable from missing IDs.
      const { rows } = await inventory(request, selected);
      return { ok: true, version: 1, tasks: rows.map(view), cursor: null };
    }
    const limit = body.limit === undefined ? 25 : body.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('invalid_request');
    const { parent, rows } = await inventory(request);
    // Cold panels need the latest wave even when older tasks fill a page.
    // Keep the immutable creation order for cursors, independent of progress.
    if (body.recentFirst) rows.reverse();
    const scope = hash(body.recentFirst ? [request, parent.sessionId, 'recent'] : [request, parent.sessionId]);
    let offset = 0;
    if (body.cursor !== undefined) {
      const cursor = decode(body.cursor);
      if (!closed(cursor, ['scope', 'after'], ['scope', 'after']) || cursor.scope !== scope) fail('invalid_task_cursor');
      offset = rows.findIndex(row => row.task.taskId === cursor.after) + 1;
      if (!offset) fail('invalid_task_cursor');
    }
    const page = rows.slice(offset, offset + limit);
    return { ok: true, version: 1, tasks: page.map(view),
      cursor: offset + page.length < rows.length ? encode({ scope, after: page.at(-1).task.taskId }) : null };
  }
  async function cancel(body) {
    if (!closed(body, ['parent', 'taskIds'], ['parent', 'taskIds'])) fail('invalid_request');
    const request = parentInput(body.parent);
    if (!Array.isArray(body.taskIds) || !body.taskIds.length || body.taskIds.some(taskId => !UUID.test(taskId))
      || new Set(body.taskIds.map(taskId => taskId.toLowerCase())).size !== body.taskIds.length) fail('invalid_request');
    const taskIds = body.taskIds.map(taskId => taskId.toLowerCase());
    const { parent, rows } = await inventory(request);
    const selected = taskIds.map(taskId => rows.find(row => row.task.taskId === taskId));
    if (selected.some(row => !row)) fail('task_not_found');
    if (selected.some(row => row.readOnly || needsTaskStop(row.task) && !canCancelTask(row.task))) fail('stale_parent_scope');
    const groups = new Map();
    for (const row of selected) {
      if (!needsTaskStop(row.task)) continue;
      const key = hash([row.anchor, row.task.rootJobId, isTaskCleanupRetry(row.task)]);
      if (!groups.has(key)) groups.set(key, { anchor: row.anchor, ids: [], tasks: [] });
      groups.get(key).ids.push(row.task.taskId);
      groups.get(key).tasks.push(row.task);
    }
    if (!await current(parent)) fail('stale_parent_scope');
    await Promise.all([...groups.values()].map(group => cancelTasks(group.anchor, group.ids, group.tasks)));
    if (!await current(parent)) fail('stale_parent_scope');
    const latest = await inventory(request);
    return { ok: true, version: 1, tasks: taskIds.map(taskId => {
      const row = latest.rows.find(item => item.task.taskId === taskId);
      if (!row) fail('task_not_found');
      return view(row);
    }) };
  }
  async function history(body) {
    if (!closed(body, ['parent', 'taskId', 'cursor', 'limit'], ['parent', 'taskId']) || !UUID.test(body.taskId)) fail('invalid_request');
    const limit = body.limit === undefined ? 25 : body.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('invalid_request');
    const { parent, rows } = await inventory(parentInput(body.parent));
    const row = rows.find(item => item.task.taskId === body.taskId);
    if (!row || !row.task.childConversationId) fail('task_not_found');
    const source = await resolveChild(row.task);
    if (!await current(parent) || !await current(source)
      || typeof source.identity !== 'string') fail('history_unavailable');
    let path = activePath(source.entries, source.leafId);
    if (!path) fail('history_unavailable');
    let offset = 0;
    if (body.cursor !== undefined) {
      const cursor = decode(body.cursor);
      if (!closed(cursor, ['taskId', 'identity', 'leafId', 'offset'], ['taskId', 'identity', 'leafId', 'offset'])
        || cursor.taskId !== row.task.taskId || cursor.identity !== source.identity
        || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) fail('invalid_task_cursor');
      const tip = path.findIndex(entry => entry.id === cursor.leafId);
      if (tip < 0) fail('invalid_task_cursor');
      // Appends may continue while a user pages. Keep the original branch tip;
      // a branch replacement cannot silently splice a different transcript.
      path = path.slice(0, tip + 1);
      offset = cursor.offset;
    }
    const groups = historyGroups(path);
    if (offset > groups.length) fail('invalid_task_cursor');
    const entries = [];
    let truncated = false, count = 0, bytes = 0;
    for (const group of groups.slice(offset, offset + limit)) {
      const projected = timelineFromMessages(group.messages, {
        nativePath: true, messageMeta: group.messages.map(() => ({ messageId: group.entry.id })),
      });
      const blocks = projected.blocks.map((block, index) => ({ ...block, id: `${group.entry.id}:${index}` }));
      const size = Buffer.byteLength(JSON.stringify(blocks));
      if (count && bytes + size > 2 * 1024 * 1024) break;
      entries.push(...blocks); bytes += size; count++; truncated ||= projected.truncated;
    }
    if (!await current(parent) || !await current(source)) fail('history_unavailable');
    return { ok: true, version: 1, taskId: row.task.taskId, entries,
      execution: { timeline: entries, truncated }, truncated,
      cursor: offset + count < groups.length ? encode({ taskId: row.task.taskId, identity: source.identity,
        leafId: path.at(-1).id, offset: offset + count }) : null };
  }
  async function conversationOperation(body, operation) {
    const extra = operation === 'send' ? ['requestId','message'] : operation === 'stop' ? ['attemptId'] : [];
    if (!conversations || !closed(body, ['parent','taskId',...extra], ['parent','taskId',...extra]) || !UUID.test(body.taskId)) fail('invalid_request');
    const { parent, rows } = await inventory(parentInput(body.parent));
    const row = rows.find(value => value.task.taskId === body.taskId);
    if (!row?.task.childConversationId) fail('task_not_found');
    if (row.readOnly && operation !== 'query') fail('stale_parent_scope');
    if (operation === 'send') {
      const child = await resolveChild(row.task);
      if (!await current(parent) || !await current(child) || !activePath(child.entries,child.leafId)) fail('history_unavailable');
      const capture = parent.request.kind === 'runtime' ? () => parent.followupScope?.() : null;
      return conversations.send(row.task, body, () => parent.isCurrent(), capture);
    }
    if (!await current(parent)) fail('stale_parent_scope');
    if (operation === 'stop') return conversations.stop(row.task, body.attemptId);
    const status = await conversations.query(row.task);
    return row.readOnly ? { ...status, canSend: false, canStop: false } : status;
  }
  const conversation = body => conversationOperation(body,'query');
  const conversationSend = body => conversationOperation(body,'send');
  const conversationStop = body => conversationOperation(body,'stop');
  const operations = { query, cancel, history, conversation, 'conversation-send':conversationSend, 'conversation-stop':conversationStop };
  return { query, cancel, history, conversation, conversationSend, conversationStop, async handle(req, res, url = new URL(req.url, 'http://127.0.0.1')) {
    if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await readRawBody(req, 64 * 1024));
      const body = JSON.parse(text);
      const action = url.pathname.slice('/api/subagents/'.length);
      if (!Object.hasOwn(operations, action)) fail('invalid_request');
      const operation = operations[action];
      return json(res, 200, await operation(body));
    } catch (error) {
      const code = codes.has(error?.code) ? error.code : 'subagent_operation_unavailable';
      return json(res, 409, { ok: false, code });
    }
  } };
}
