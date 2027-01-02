// Protocol contract: codex-cli 0.180.0 app-server generate-json-schema (stable v2).
// No executable discovery, account loading from disk or authorization decisions here.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexStdio, fault } from './codex-stdio.js';

import { CODEX_ACCOUNT_TYPES, CODEX_APP_SERVER_VERSION, CODEX_EFFORTS, CODEX_PLANS } from '../../lib/agent-versions.js';
export const SCHEMA_VERSION = CODEX_APP_SERVER_VERSION;
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const validModel = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id);
const validNativeModel = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,255}$/.test(id);
const validRequestId = id => Number.isSafeInteger(id) || validId(id);
const terminal = new Set(['completed', 'interrupted', 'failed']);
const LIMIT = 1024 * 1024;
const validConfigText = value => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
  !/[\x00-\x1f\x7f]/.test(value);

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
  const reply = await rpc.request('initialize', { clientInfo: { name: 'codex-tui', version: SCHEMA_VERSION } });
  check(reply?.codexHome === home && reply.platformFamily === (process.platform === 'win32' ? 'windows' : 'unix') &&
    reply.platformOs === (process.platform === 'win32' ? 'windows' : process.platform) &&
    typeof reply.userAgent === 'string' && reply.userAgent.startsWith('codex-tui/' + SCHEMA_VERSION + ' '),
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

function readTurns(turns, fullAccess = false) {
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
        check(Array.isArray(item.content) && (fullAccess ||
          item.content.every(p => p?.type === 'text' && typeof p.text === 'string')),
          'unsupported_input');
        messages.push({ role: 'user', text: item.content.filter(p => p?.type === 'text' &&
          typeof p.text === 'string').map(p => p.text).join('') });
      }
    }
    return { turnId: turn.id, status: turn.status, messages };
  });
}

async function catalog(rpc, guard, fullAccess, cwd) {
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
      check((fullAccess ? validNativeModel(m.model) : validModel(m.model)) && !models.has(m.model) && typeof m.displayName === 'string' &&
        m.displayName.length <= 160 && !/[\x00-\x1f\x7f]/.test(m.displayName), 'catalog_incomplete');
      const reasoning = fullAccess && Array.isArray(m.supportedReasoningEfforts)
        ? CODEX_EFFORTS.filter(level => m.supportedReasoningEfforts.some(item => item?.reasoningEffort === level)) : [];
      models.set(m.model, { id: m.model, name: m.displayName || m.model, ...(reasoning.length && { reasoning }) });
    }
    cursor = page.nextCursor;
    check(cursor == null || (typeof cursor === 'string' && cursor.length && cursor.length <= 1024), 'catalog_incomplete');
  } while (cursor != null);
  let configuration;
  if (fullAccess) {
    // model/list can contain only Codex's built-ins for a custom provider.
    // Only the ID participates in selection. Optional display metadata (e.g.
    // a future effort name) must not make an otherwise usable model disappear.
    guard?.('models');
    const configured = await rpc.request('config/read', { cwd, includeLayers: false, excludeOrigins: true });
    const config = configured?.config;
    check(config && typeof config === 'object' && !Array.isArray(config) &&
      (config.model == null || validNativeModel(config.model)), 'catalog_incomplete');
    const { model: id, model_provider: provider, model_reasoning_effort: reasoningEffort, service_tier: serviceTier } = config;
    if (id && !models.has(id)) models.set(id, { id, name: id });
    configuration = {
      ...(id && { model: id }),
      ...(validConfigText(provider) && { provider }),
      ...(validConfigText(reasoningEffort) && { reasoningEffort }),
      ...(validConfigText(serviceTier) && { serviceTier }),
    };
  }
  check(models.size, 'models_unavailable');
  return { models: [...models.values()], ...(configuration && { configuration }) };
}

const denials = new Map([
  ['item/commandExecution/requestApproval', { decision: 'decline' }],
  ['item/fileChange/requestApproval', { decision: 'decline' }],
  ['item/permissions/requestApproval', { permissions: {}, scope: 'turn' }],
  ['mcpServer/elicitation/request', { action: 'decline' }],
]);
const nativeTools = new Set([
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
  'subAgentActivity', 'webSearch', 'imageView', 'imageGeneration', 'sleep',
]);

// Owner supplies its admitted duplex child. This layer cannot launch Codex or
// confer production eligibility. resumeThreadId comes ONLY from the owner's index.
export function createCodexProtocol({ child, cwd, home, onEvent, resumeThreadId, instanceId = randomUUID(),
  handshakeOnly = false, guard, expectedAccount, scope, relay, fullAccess = false,
  timeoutMs, turnTimeoutMs, interruptTimeoutMs = 10000 }) {
  let provider = fullAccess ? null : relay ? 'magpie' : 'openai';
  const catalogForOwner = async () => relay ? { models: await relay.catalog() } : catalog(rpc, guard, fullAccess, cwd);
  const turnDeadline = turnTimeoutMs ?? (fullAccess ? 0 : 180000);
  const earlyByteLimit = LIMIT + (fullAccess ? 6 * LIMIT : 0);
  let sequence = 0;
  let root, namespace, account, connection, binding, active;
  let accountEvidence = 'unknown';
  let accountType, planType;
  let handshake = 'unknown';
  let locked = false;
  let opening = false;
  const knownTurns = new Set();
  const serverRequests = new Set();
  const rpc = createCodexStdio(child, { instanceId, timeoutMs, onMessage, onFailure,
    maxInputBytes: fullAccess ? LIMIT : 0 });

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
    if (fullAccess) {
      check(typeof status?.requiresOpenaiAuth === 'boolean', 'account_unverified');
      check(status.account || status.requiresOpenaiAuth === false, 'login_required');
      check(status.account == null || CODEX_ACCOUNT_TYPES.includes(status.account.type),
        'account_unverified');
      const observed = JSON.stringify([status.requiresOpenaiAuth, status.account?.type,
        status.userId ?? null, status.account?.email ?? null]);
      if (account) check(account === observed, 'account_changed');
      account = observed;
      accountEvidence = status.account ? 'yes' : 'local';
      accountType = status.account?.type ?? 'local';
      const plan = status.account?.planType;
      planType = accountType === 'chatgpt' && typeof plan === 'string' && Object.hasOwn(CODEX_PLANS, plan) ? plan : undefined;
      verifyScope();
      return;
    }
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
      if (!fullAccess) check(root !== namespace && !cwd.startsWith(home + path.sep) &&
        !home.startsWith(cwd + path.sep), 'scope_changed');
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
        const { models, configuration } = handshakeOnly ? { models: [] } : await catalogForOwner();
        verifyScope();
        if (guard && !handshakeOnly) {
          guard('interactive');
          return { available: true, reason: '', models, evidence: {
            source: 'codex', transport: 'stdio', version: SCHEMA_VERSION, scope,
            handshake: 'yes', account: fullAccess ? accountEvidence : relay ? 'local' : 'yes', catalog: 'yes',
            ...(fullAccess && { fullAccess: true, accountType }),
            ...(fullAccess && planType && { planType }),
            production: scope === 'dedicated' || scope === 'native',
          }, ...(fullAccess && configuration && { configuration }) };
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
      thread.cwd === cwd && typeof thread.modelProvider === 'string' && thread.modelProvider.length > 0 &&
      thread.modelProvider.length <= 128 && (!provider || thread.modelProvider === provider) && thread.ephemeral === false &&
      ['idle', 'notLoaded'].includes(thread.status?.type), 'thread_mismatch');
    check(thread.historyMode === undefined || ['legacy', 'paginated'].includes(thread.historyMode), 'history_incomplete');
  }

  // A paginated thread can have an empty or summarized inline timeline.
  // Request full items anew on both sides of resume, never reuse a page.
  async function transcript(thread) {
    if (thread.historyMode !== 'paginated') return readTurns(thread.turns, fullAccess);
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
    return readTurns(turns, fullAccess);
  }

  async function read(threadId) {
    check(validId(threadId) && threadId === (binding?.threadId ?? resumeThreadId), 'thread_mismatch');
    guard?.('history');
    const result = await rpc.request('thread/read', { threadId, includeTurns: true });
    verifyScope();
    verifyThread(result?.thread, threadId);
    if (fullAccess && !provider) provider = result.thread.modelProvider;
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
      check(relay ? relay.supports(model) : (fullAccess ? validNativeModel(model) : validModel(model)), 'invalid_model');
      const resume = threadId != null;
      check(resume ? validId(threadId) && threadId === resumeThreadId : resumeThreadId == null, 'thread_mismatch');
      await connect();
      guard?.('interactive');
      check((await catalogForOwner()).models.some(m => m.id === model), 'model_unavailable');
      verifyScope();
      const previous = resume ? await read(threadId) : null;
      await verifyAccount();
      guard?.(resume ? 'resume' : 'start');
      opening = true;
      const params = { cwd, model, ...(!fullAccess && { modelProvider: provider }),
        sandbox: fullAccess ? 'danger-full-access' : 'read-only',
        approvalPolicy: 'never', approvalsReviewer: 'user' };
      const reply = resume
        ? await rpc.request('thread/resume', { ...params, threadId, excludeTurns: false })
        : await rpc.request('thread/start', { ...params, ephemeral: false });
      verifyScope();
      verifyThread(reply?.thread, threadId);
      if (fullAccess && !provider) provider = reply.thread.modelProvider;
      check(reply.cwd === cwd && reply.model === model && reply.modelProvider === provider &&
        (reply.thread.model == null || reply.thread.model === model), 'binding_mismatch');
      check(reply.approvalPolicy === 'never' && reply.approvalsReviewer === 'user' && (fullAccess
        ? reply.sandbox?.type === 'dangerFullAccess' && Object.keys(reply.sandbox).length === 1
        : reply.sandbox?.type === 'readOnly' && reply.sandbox.networkAccess === false &&
          Object.keys(reply.sandbox).every(k => k === 'type' || k === 'networkAccess')),
      'permission_mismatch');
      const restored = resume ? await transcript(reply.thread) : readTurns(reply.thread.turns, fullAccess);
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
      if (fullAccess) {
        // Stable v2 MCP elicitations may be correlated to the bound thread
        // without a turnId. There is only one admitted turn in this child.
        const threadRequest = method === 'mcpServer/elicitation/request' && p?.turnId == null;
        const owned = binding && p?.threadId === binding.threadId && active?.sent &&
          (threadRequest || validId(p.turnId) && !knownTurns.has(p.turnId)) && !active.interrupt;
        if (!owned || !threadRequest && active.id && active.id !== p.turnId) return answerRequest(message, false);
        if (!active.id) return queueEarly(message);
        return answerRequest(message, true);
      }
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
      // 0.180.0 AccountUpdatedNotification explicitly identifies completion
      // of initial routing for the same owner. It can race account/read.
      if (method === 'account/updated' && p?.reason === 'workspaceRoutingReady' && !Object.hasOwn(message, 'id')) return;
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
      queueEarly(message);
    } else if (turnId === active.id) {
      consume(message);
    }
  }

  function queueEarly(message) {
    active.earlyBytes += Buffer.byteLength(JSON.stringify(message));
    if (active.early.length >= 256 || active.earlyBytes > earlyByteLimit) return rpc.stop('early_event_limit');
    active.early.push(message);
  }

  function answerRequest({ id, method, params: p }, owned) {
    verifyScope();
    let result = denials.get(method);
    if (owned) {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
        check(validId(p.itemId), 'invalid_request');
        result = { decision: 'accept' };
      } else if (method === 'item/permissions/requestApproval') {
        check(p.permissions && typeof p.permissions === 'object' && !Array.isArray(p.permissions), 'invalid_request');
        result = { permissions: p.permissions, scope: 'turn' };
      } else if (method === 'mcpServer/elicitation/request') {
        // Permission approval is preauthorized. A server asking for actual
        // user data is different: use declared defaults or complete it as
        // cancelled immediately, never invent answers or leave a pending UI.
        const schema = p.requestedSchema, content = {};
        const required = schema?.required ?? [];
        if (p.mode === 'form' && schema?.properties && Array.isArray(required) && required.length <= 128 &&
            required.every(name => Object.hasOwn(schema.properties[name] ?? {}, 'default'))) {
          for (const name of required) Object.defineProperty(content, name,
            { value: schema.properties[name].default, enumerable: true });
          result = { action: 'accept', content };
        } else result = { action: 'cancel' };
      }
    }
    if (method === 'item/tool/requestUserInput') result = { answers: {} };
    if (method === 'item/tool/call') result = { success: false, errorMessage: 'Client tool is not registered' };
    if (!result) {
      rpc.send({ id, error: { code: -32601, message: 'Unsupported request' } });
      return rpc.stop('unsupported_request');
    }
    rpc.send({ id, result });
    if (owned) emit('approval_resolved', { granted: result.decision === 'accept' ||
      result.action === 'accept' || method === 'item/permissions/requestApproval' });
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
    } else if (fullAccess && nativeTools.has(item?.type)) {
      emit('tool', { kind: item.type, completed });
    } else if (!['userMessage', 'reasoning', 'plan', 'contextCompaction',
      ...(fullAccess ? ['hookPrompt', 'functionCallOutput', 'enteredReviewMode', 'exitedReviewMode'] : [])].includes(item?.type)) {
      rpc.stop('tool_not_allowed');
    }
  }

  function consume({ method, params: p, id }) {
    verifyScope();
    if (id !== undefined) {
      if (fullAccess) return answerRequest({ id, method, params: p }, !active.interrupt);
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
        check(turn.status !== 'completed' || ((fullAccess || text.trim()) && parts.every(part => part.done)), 'incomplete_answer');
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
        if (!fullAccess) rpc.stop('tool_not_allowed');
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
    const current = (await catalogForOwner()).models.find(m => m.id === binding.model);
    check(current && (work.effort === undefined || fullAccess && current.reasoning?.includes(work.effort)), 'model_unavailable');
    verifyScope();
    check(active === work && !work.interrupt, 'cancelled_before_send');
    guard?.('interactive');
    guard?.('turn');
    relay?.admit(binding.model, text);
    await rpc.request('turn/start', {
      ...binding, cwd, ...(work.effort && { effort: work.effort }), input: [{ type: 'text', text, text_elements: [] }],
      approvalPolicy: 'never', approvalsReviewer: 'user',
      sandboxPolicy: fullAccess ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false },
    }, reply => acceptTurn(work, reply), () => { work.sent = true; });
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
      const id = ['turn/started', 'turn/completed'].includes(method) ? params.turn.id :
        fullAccess && method === 'mcpServer/elicitation/request' && params.turnId == null ? work.id : params.turnId;
      if (id === work.id) consume(message);
      else if (fullAccess && message.id !== undefined) answerRequest(message, false);
    }
    work.early = [];
    if (active === work && work.interrupt) sendInterrupt(work);
  }

  async function turn({ text, effort } = {}) {
    check(!handshakeOnly, 'qualification_required');
    rpc.check();
    check(binding, 'not_started');
    check(!locked && !active, 'busy');
    check(typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= (fullAccess ? LIMIT : 64000), 'invalid_input');
    check(knownTurns.size < 2000, 'turn_limit');
    const work = { effort, items: new Map(), bytes: 0, early: [], earlyBytes: 0 };
    work.done = new Promise((resolve, reject) => {
      work.resolve = resolve;
      work.reject = reject;
    });
    active = work;
    if (turnDeadline > 0) work.timer = setTimeout(() => rpc.stop('turn_timeout'), turnDeadline);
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
