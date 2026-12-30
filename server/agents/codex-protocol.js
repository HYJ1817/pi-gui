// Protocol contract: codex-cli 0.180.0 app-server generate-json-schema (stable v2).
// No executable discovery, account loading from disk or authorization decisions here.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexStdio, fault } from './codex-stdio.js';

import { CODEX_APP_SERVER_VERSION } from '../../lib/agent-versions.js';
export const SCHEMA_VERSION = CODEX_APP_SERVER_VERSION;
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const validModel = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id);
const validRequestId = id => Number.isSafeInteger(id) || validId(id);
const terminal = new Set(['completed', 'interrupted', 'failed']);
const LIMIT = 1024 * 1024;

function check(value, code = 'protocol_mismatch') {
  if (!value) throw fault(code);
}

function identity(dir) {
  try {
    if (path.isAbsolute(dir) && fs.realpathSync(dir) === dir) {
      const stat = fs.lstatSync(dir, { bigint: true });
      if (stat.isDirectory() && stat.ino) return [stat.dev, stat.ino, stat.birthtimeNs].join('.');
    }
  } catch { /* Missing or inaccessible roots are no longer the admitted workspace. */ }
  throw fault('scope_changed');
}

async function initializeCodex(rpc, home) {
  const reply = await rpc.request('initialize', { clientInfo: { name: 'pi_gui', version: '1.0.0' } });
  check(reply?.codexHome === home && reply.platformFamily === (process.platform === 'win32' ? 'windows' : 'unix') &&
    reply.platformOs === (process.platform === 'win32' ? 'windows' : process.platform) &&
    typeof reply.userAgent === 'string' && reply.userAgent.startsWith('pi_gui/' + SCHEMA_VERSION + ' '),
  'handshake_mismatch');
  rpc.send({ method: 'initialized' });
}

function visibleText(item) {
  check(typeof item.text === 'string' && item.text.length <= LIMIT);
  if (item.moderation != null) {
    check(item.moderation.moderated === false &&
      (item.moderation.display == null || item.moderation.display.mode === 'show'), 'display_restricted');
  }
  return item.text;
}

function readTurns(turns) {
  check(Array.isArray(turns) && turns.length <= 2000, 'history_incomplete');
  const seen = new Set();
  return turns.map(turn => {
    check(validId(turn?.id) && !seen.has(turn.id) && terminal.has(turn.status) &&
      (!turn.error || turn.status === 'failed') && Array.isArray(turn.items) &&
      (turn.itemsView === undefined || turn.itemsView === 'full'), 'history_incomplete');
    seen.add(turn.id);
    const messages = [];
    for (const item of turn.items) {
      if (item.type === 'agentMessage') messages.push({ role: 'assistant', text: visibleText(item) });
      if (item.type === 'userMessage') {
        check(Array.isArray(item.content) && item.content.every(p => p?.type === 'text' && typeof p.text === 'string'),
          'unsupported_input');
        messages.push({ role: 'user', text: item.content.map(p => p.text).join('') });
      }
    }
    return { turnId: turn.id, status: turn.status, messages };
  });
}

async function catalog(rpc, guard) {
  const models = new Map();
  const seen = new Set();
  let cursor = null;
  do {
    check(!seen.has(cursor) && seen.size < 10, 'catalog_incomplete');
    seen.add(cursor);
    guard?.('models');
    const page = await rpc.request('model/list', { cursor, limit: 100, includeHidden: false });
    check(Array.isArray(page?.data) && page.data.length <= 100, 'catalog_incomplete');
    for (const m of page.data) {
      if (m?.hidden !== false) continue;
      check(validModel(m.model) && !models.has(m.model) && typeof m.displayName === 'string' &&
        m.displayName.length <= 160 && !/[\x00-\x1f\x7f]/.test(m.displayName), 'catalog_incomplete');
      models.set(m.model, { id: m.model, name: m.displayName || m.model });
    }
    cursor = page.nextCursor;
    check(cursor == null || (typeof cursor === 'string' && cursor.length && cursor.length <= 1024), 'catalog_incomplete');
  } while (cursor != null);
  check(models.size, 'models_unavailable');
  return [...models.values()];
}

const denials = new Map([
  ['item/commandExecution/requestApproval', { decision: 'decline' }],
  ['item/fileChange/requestApproval', { decision: 'decline' }],
  ['item/permissions/requestApproval', { permissions: {}, scope: 'turn' }],
  ['mcpServer/elicitation/request', { action: 'decline' }],
]);

// Owner supplies a pre-isolated duplex child. This layer cannot launch Codex or
// confer production eligibility. resumeThreadId comes ONLY from the owner's index.
export function createCodexProtocol({ child, cwd, home, onEvent, resumeThreadId, instanceId = randomUUID(),
  handshakeOnly = false, guard, expectedAccount, scope, relay, timeoutMs, turnTimeoutMs = 180000, interruptTimeoutMs = 10000 }) {
  const provider = relay ? 'magpie' : 'openai';
  const modelsForOwner = () => relay ? relay.catalog() : catalog(rpc, guard);
  let sequence = 0;
  let root, namespace, account, connection, binding, active;
  let handshake = 'unknown';
  let locked = false;
  let opening = false;
  const knownTurns = new Set();
  const serverRequests = new Set();
  const rpc = createCodexStdio(child, { instanceId, timeoutMs, onMessage, onFailure });

  function emit(type, data) {
    try {
      const delivered = onEvent?.({ source: 'codex', ...(scope && { scope }), instanceId, seq: ++sequence, threadId: binding.threadId,
        turnId: active.id, type, ...data });
      if (delivered?.then) Promise.resolve(delivered).catch(() => rpc.stop('event_failed'));
    } catch { rpc.stop('event_failed'); }
  }

  function onFailure(reason) {
    if (active) {
      clearTimeout(active.timer);
      active.reject(fault(reason, active.id ? 'accepted' : active.sent ? 'unknown' : 'not_sent'));
      active = null;
    }
  }

  function verifyScope() {
    rpc.check();
    guard?.('current');
    check(root === identity(cwd) && namespace === identity(home), 'scope_changed');
  }

  async function verifyAccount() {
    verifyScope();
    guard?.('account');
    const status = await rpc.request('account/read', { refreshToken: false });
    if (relay) {
      check(expectedAccount === 'magpie-local' && scope === 'dedicated' && status?.requiresOpenaiAuth === false
        && status.account === null, 'account_unverified');
      verifyScope();
      return;
    }
    check(status?.account, 'login_required');
    check(status.requiresOpenaiAuth === true && status.account.type === 'chatgpt' &&
      validId(status.userId), 'account_unverified');
    if (guard) check(expectedAccount && status.userId === expectedAccount, 'account_changed');
    if (account) check(account === status.userId, 'account_changed');
    account = status.userId;
    verifyScope();
  }

  async function connect() {
    if (!connection) {
      root = identity(cwd);
      namespace = identity(home);
      check(root !== namespace && !cwd.startsWith(home + path.sep) && !home.startsWith(cwd + path.sep), 'scope_changed');
      guard?.('handshake');
      connection = initializeCodex(rpc, home);
    }
    await connection;
    handshake = 'yes';
    verifyScope();
    if (!handshakeOnly) await verifyAccount();
  }

  async function exclusive(work) {
    rpc.check();
    check(!locked && !active, 'busy');
    locked = true;
    try {
      return await work();
    } catch (error) {
      const reason = error?.acceptance ? error : fault('protocol_mismatch');
      rpc.stop(reason.code);
      throw reason;
    } finally {
      locked = false;
    }
  }

  async function probe() {
    try {
      return await exclusive(async () => {
        await connect();
        const models = handshakeOnly ? [] : await modelsForOwner();
        verifyScope();
        if (guard && !handshakeOnly) {
          guard('interactive');
          return { available: true, reason: '', models, evidence: {
            source: 'codex', transport: 'stdio', version: SCHEMA_VERSION, scope,
            handshake: 'yes', account: relay ? 'local' : 'yes', catalog: 'yes', production: scope === 'dedicated',
          } };
        }
        return { available: false, reason: 'qualification_required', models };
      });
    } catch (error) {
      const result = { available: false, reason: error.code, models: [] };
      if (guard) result.evidence = {
        source: 'codex', transport: 'stdio', version: SCHEMA_VERSION, scope,
        handshake, account: error.code === 'login_required' ? 'no' : 'unknown',
        catalog: 'unknown', production: false,
      };
      return result;
    }
  }

  function verifyThread(thread, expected) {
    check(validId(thread?.id) && (!expected || thread.id === expected) &&
      thread.cwd === cwd && thread.modelProvider === provider && thread.ephemeral === false &&
      ['idle', 'notLoaded'].includes(thread.status?.type), 'thread_mismatch');
    check(thread.historyMode === undefined || ['legacy', 'paginated'].includes(thread.historyMode), 'history_incomplete');
  }

  // A paginated thread can have an empty or summarized inline timeline.
  // Request full items anew on both sides of resume, never reuse a page.
  async function transcript(thread) {
    if (thread.historyMode !== 'paginated') return readTurns(thread.turns);
    const turns = [], seen = new Set();
    let cursor = null, bytes = 0;
    do {
      check(!seen.has(cursor) && seen.size < 128, 'history_incomplete');
      seen.add(cursor);
      guard?.('history');
      const page = await rpc.request('thread/turns/list', {
        threadId: thread.id, cursor, limit: 32, sortDirection: 'asc', itemsView: 'full',
      });
      verifyScope();
      check(Array.isArray(page?.data) && page.data.length <= 32 &&
        (page.data.length || (!turns.length && page.nextCursor == null)), 'history_incomplete');
      bytes += Buffer.byteLength(JSON.stringify(page.data));
      check(bytes <= 8 * LIMIT && turns.length + page.data.length <= 2000, 'history_incomplete');
      turns.push(...page.data);
      cursor = page.nextCursor;
      check(cursor == null || (typeof cursor === 'string' && cursor.length && cursor.length <= 4096), 'history_incomplete');
    } while (cursor != null);
    return readTurns(turns);
  }

  async function read(threadId) {
    check(validId(threadId) && threadId === (binding?.threadId ?? resumeThreadId), 'thread_mismatch');
    guard?.('history');
    const result = await rpc.request('thread/read', { threadId, includeTurns: true });
    verifyScope();
    verifyThread(result?.thread, threadId);
    return { threadId, turns: await transcript(result.thread) };
  }

  async function history({ threadId } = {}) {
    check(!handshakeOnly, 'qualification_required');
    return exclusive(async () => {
      await connect();
      return read(threadId);
    });
  }

  async function start({ model, threadId } = {}) {
    check(!handshakeOnly, 'qualification_required');
    return exclusive(async () => {
      check(!binding, 'already_started');
      check(relay ? relay.supports(model) : validModel(model), 'invalid_model');
      const resume = threadId != null;
      check(resume ? validId(threadId) && threadId === resumeThreadId : resumeThreadId == null, 'thread_mismatch');
      await connect();
      guard?.('interactive');
      check((await modelsForOwner()).some(m => m.id === model), 'model_unavailable');
      verifyScope();
      const previous = resume ? await read(threadId) : null;
      await verifyAccount();
      guard?.(resume ? 'resume' : 'start');
      opening = true;
      const params = { cwd, model, modelProvider: provider, sandbox: 'read-only',
        approvalPolicy: 'never', approvalsReviewer: 'user' };
      const reply = resume
        ? await rpc.request('thread/resume', { ...params, threadId, excludeTurns: false })
        : await rpc.request('thread/start', { ...params, ephemeral: false });
      verifyScope();
      verifyThread(reply?.thread, threadId);
      check(reply.cwd === cwd && reply.model === model && reply.modelProvider === provider &&
        (reply.thread.model == null || reply.thread.model === model), 'binding_mismatch');
      check(reply.approvalPolicy === 'never' && reply.approvalsReviewer === 'user' &&
        reply.sandbox?.type === 'readOnly' &&
        reply.sandbox.networkAccess === false && Object.keys(reply.sandbox).every(k => k === 'type' || k === 'networkAccess'),
      'permission_mismatch');
      const restored = resume ? await transcript(reply.thread) : readTurns(reply.thread.turns);
      check((resume && reply.thread.historyMode === 'paginated' ||
        !reply.turnsBackwardsCursor && !reply.itemsBackwardsCursor) &&
        JSON.stringify(restored) === JSON.stringify(previous?.turns ?? []), 'history_mismatch');
      for (const t of restored) knownTurns.add(t.turnId);
      relay?.restore(restored);
      binding = { model, threadId: reply.thread.id };
      opening = false;
      return { ...binding };
    });
  }

  function onMessage(message) {
    const { id, method, params: p } = message;
    if (method === 'serverRequest/resolved' && !Object.hasOwn(message, 'id')) {
      if (!validRequestId(p?.requestId) || serverRequests.size >= 4096) return rpc.stop('invalid_request');
      serverRequests.add(p.requestId);
      return;
    }
    if (Object.hasOwn(message, 'id')) {
      if (handshakeOnly) return rpc.stop('unexpected_request');
      if (!validRequestId(id) || serverRequests.size >= 4096) return rpc.stop('invalid_request');
      if (serverRequests.has(id)) return; // A replay cannot trigger a second decision.
      serverRequests.add(id);
      const result = denials.get(method);
      if (!result) {
        rpc.send({ id, error: { code: -32601, message: 'Unsupported request' } });
        return rpc.stop('unsupported_request');
      }
      // Decline even when the request races the turn/start response. Never send
      // a grant, including for a stale, foreign or malformed request.
      rpc.send({ id, result });
    }
    if (['account/updated', 'account/login/completed', 'account/gatewayOAuth/changed'].includes(method)) {
      return rpc.stop('account_changed');
    }
    if (!opening && (!binding || p?.threadId !== binding.threadId)) return;
    if (['model/rerouted', 'thread/settings/updated', 'thread/environment/connected',
      'thread/environment/disconnected', 'thread/closed', 'thread/deleted', 'thread/reverted'].includes(method)) {
      return rpc.stop('binding_changed');
    }
    if (!active?.sent) return;
    const turnId = method === 'turn/completed' || method === 'turn/started' ? p.turn?.id : p.turnId;
    if (!validId(turnId) || knownTurns.has(turnId)) return;
    if (!active.id) {
      active.earlyBytes += Buffer.byteLength(JSON.stringify(message));
      if (active.early.length >= 256 || active.earlyBytes > LIMIT) return rpc.stop('early_event_limit');
      active.early.push(message);
    } else if (turnId === active.id) {
      consume(message);
    }
  }

  function itemText(itemId) {
    check(validId(itemId) && (active.items.has(itemId) || active.items.size < 512));
    if (!active.items.has(itemId)) active.items.set(itemId, { text: '', done: false });
    return active.items.get(itemId);
  }

  function append(itemId, text) {
    const part = itemText(itemId);
    check(!part.done && typeof text === 'string');
    active.bytes += Buffer.byteLength(text);
    check(active.bytes <= LIMIT, 'output_limit');
    part.text += text;
    if (text) emit('delta', { itemId, text });
  }

  function itemEvent(item, completed) {
    if (item?.type === 'agentMessage') {
      const part = itemText(item.id);
      const text = visibleText(item);
      if (!completed) return;
      if (part.done) return check(part.text === text);
      check(text.startsWith(part.text), 'stream_mismatch');
      if (text.length > part.text.length) append(item.id, text.slice(part.text.length));
      part.done = true;
    } else if (!['userMessage', 'reasoning', 'plan', 'contextCompaction'].includes(item?.type)) {
      rpc.stop('tool_not_allowed');
    }
  }

  function consume({ method, params: p, id }) {
    verifyScope();
    if (id !== undefined) {
      emit('approval_denied', { reason: 'read_only' });
      return;
    }
    switch (method) {
      case 'item/agentMessage/delta':
        append(p.itemId, p.delta);
        break;
      case 'item/started':
      case 'item/completed':
        itemEvent(p.item, method === 'item/completed');
        break;
      case 'turn/started':
        check(p.turn.status === 'inProgress');
        active.started = true;
        if (active.interrupt) sendInterrupt(active);
        break;
      case 'turn/completed': {
        const { turn } = p;
        check(terminal.has(turn.status) && Array.isArray(turn.items) && (!turn.error || turn.status === 'failed'));
        for (const item of turn.items) {
          if (!active) return;
          itemEvent(item, true);
        }
        if (!active) return;
        const parts = [...active.items.values()];
        const text = parts.map(part => part.text).join('\n');
        check(turn.status !== 'completed' || (text.trim() && parts.every(part => part.done)), 'incomplete_answer');
        const result = { text, turnId: active.id, status: turn.status };
        knownTurns.add(active.id);
        clearTimeout(active.timer);
        emit('terminal', { status: turn.status });
        active?.resolve(result);
        active = null;
        break;
      }
      case 'turn/diff/updated':
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
        rpc.stop('tool_not_allowed');
        break;
      case 'error':
        if (p.willRetry !== true) rpc.stop('native_error');
        break;
      default:
        if (!active.unsupported) {
          active.unsupported = true;
          emit('unsupported', {});
        }
    }
  }

  async function submit(work, text) {
    await verifyAccount();
    check((await modelsForOwner()).some(m => m.id === binding.model), 'model_unavailable');
    verifyScope();
    check(active === work && !work.interrupt, 'cancelled_before_send');
    guard?.('interactive');
    guard?.('turn');
    relay?.admit(binding.model, text);
    work.sent = true;
    await rpc.request('turn/start', {
      ...binding, cwd, input: [{ type: 'text', text, text_elements: [] }],
      approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly', networkAccess: false },
    }, reply => acceptTurn(work, reply));
  }

  function acceptTurn(work, reply) {
    if (active !== work) return;
    verifyScope();
    check(validId(reply?.turn?.id) && !knownTurns.has(reply.turn.id) &&
      reply.turn.status === 'inProgress' && !reply.turn.error, 'turn_mismatch');
    work.id = reply.turn.id;
    emit('accepted', {});
    for (const message of work.early) {
      if (active !== work) return;
      const { method, params } = message;
      const id = ['turn/started', 'turn/completed'].includes(method) ? params.turn.id : params.turnId;
      if (id === work.id) consume(message);
    }
    work.early = [];
    if (active === work && work.interrupt) sendInterrupt(work);
  }

  async function turn({ text } = {}) {
    check(!handshakeOnly, 'qualification_required');
    rpc.check();
    check(binding, 'not_started');
    check(!locked && !active, 'busy');
    check(typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= 64000, 'invalid_input');
    check(knownTurns.size < 2000, 'turn_limit');
    const work = { items: new Map(), bytes: 0, early: [], earlyBytes: 0 };
    work.done = new Promise((resolve, reject) => {
      work.resolve = resolve;
      work.reject = reject;
    });
    active = work;
    work.timer = setTimeout(() => rpc.stop('turn_timeout'), turnTimeoutMs);
    submit(work, text).catch(error => {
      if (active !== work) return;
      clearTimeout(work.timer);
      active = null;
      const code = error?.acceptance ? error.code : 'protocol_mismatch';
      const acceptance = work.id ? 'accepted' : !work.sent ? 'not_sent' :
        error.acceptance === 'rejected' ? 'rejected' : 'unknown';
      work.reject(fault(code, acceptance));
      rpc.stop(code);
    });
    return work.done;
  }

  function sendInterrupt(work) {
    // The turn/start reply can precede admission by the native worker.
    // Keep the stop latched until turn/started proves the worker owns it.
    if (work.stopping || !work.started) return;
    work.stopping = true;
    rpc.request('turn/interrupt', { threadId: binding.threadId, turnId: work.id }).catch(() => {
      if (active === work) rpc.stop('interrupt_unconfirmed');
    });
  }

  async function interrupt() {
    check(!handshakeOnly, 'qualification_required');
    rpc.check();
    const work = active;
    if (!work) return { status: 'idle' };
    if (!work.interrupt) {
      work.interrupt = true;
      clearTimeout(work.timer);
      work.timer = setTimeout(() => rpc.stop('interrupt_unconfirmed'), interruptTimeoutMs);
      if (work.id) sendInterrupt(work);
    }
    // The RPC acknowledgement is not a stop receipt. A completion may win.
    const { status, turnId } = await work.done;
    return { status, turnId };
  }

  return { probe, history, start, turn, interrupt, close: rpc.close };
}
