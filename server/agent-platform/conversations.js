import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { check, digest, uniqueId } from './journal.js';
import { CODEX_ACCOUNT_TYPES, CODEX_EFFORTS, CODEX_PLANS, MAGPIE_MODELS } from '../../lib/agent-versions.js';
import { codexModel, nativeCodexModel, selectionFor, selectionOf, validExecution } from './catalog.js';
import { agentOf, checkSegments, executionAt, finishBinding, reserveBinding, segmentFor } from './segments.js';
import { handoffKey, handoffPlan, nativeInputBytes, requestText, verifyRelay } from './handoff.js';
import { runFreshChat } from './pi-chat.js';

const nativeId = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const terminal = v => ['completed', 'interrupted', 'failed'].includes(v);
const keyOf = scope => digest([scope.projectId, scope.workspaceId, scope.workspaceEpoch]);
const originKey = (scope, origin) => digest([keyOf(scope), scope.conversationId, scope.owner, origin?.branchEpoch]);
// A profile that never reached the Registry has no lease to attest its
// owner. Keep its disposer private to the original host conversation.
const canRelease = (entry, scope, key) => entry?.key === key &&
  (!entry.binding || isDeepStrictEqual(entry.binding, scope));
const lookup = (state, id) => state.chats.find(item => item.id === id);
const receipt = (state, commandId) => state.commands.find(item => item.commandId === commandId);
const reasons = new Set(('invalid_request unavailable permission_denied cli_not_sent qualification_required model_unavailable login_required '
  + 'version_mismatch unsupported_platform not_installed profile_changed history_mismatch scope_changed catalog_incomplete models_unavailable account_unverified invalid_installation '
  + 'account_changed handshake_mismatch request_timeout '
  + 'stale_workspace conflict workspace_in_use unknown stopped storage capacity cleanup_pending privacy_unavailable native_rejected input_limit handoff_limit').split(' '));
const reason = (value, fallback = 'unavailable') => reasons.has(value) ? value : fallback;

const handoffRecord = turn => digest([turn.handoff, turn.execution, turn.status, turn.inputDigest, turn.wireBytes,
  turn.materialDigest, turn.prompt, turn.text, turn.turnId, turn.driverScope, turn.restoredBytes,
  ...(turn.contextDigest === undefined ? [] : [turn.contextDigest])]);

// A primary-chat service may supply a verified native-history prefix. This is
// an intra-server hook on origin, never a renderer field or a native Pi entry.
function conversationInput(prompt, material, origin, fullAccess = false) {
  const input = requestText(prompt, material, { fullAccess });
  if (origin?.contextText === undefined) return input;
  check(typeof origin.contextText === 'string' && !origin.contextText.includes('\0') &&
    !/[\ud800-\udfff]/u.test(origin.contextText), 'invalid_request');
  check(Buffer.byteLength(origin.contextText + input) <= (fullAccess ? nativeInputBytes : 64000), 'input_limit');
  return origin.contextText + input;
}

function validModel(row) {
  try { return selectionFor(agentOf(row), row.model, row.permission).model === row.model; }
  catch { return false; }
}

function validate(state) {
  const ids = new Set(), commands = new Set(), threads = new Set();
  const transfers = new Map();
  for (const c of state.commands) {
    check(uniqueId(c?.commandId) && !commands.has(c.commandId) && hash(c.key) && uniqueId(c.id) &&
      (c.error === undefined || reasons.has(c.error)) &&
      (c.execution === undefined || validExecution(c.execution)) &&
      (c.revision === undefined || Number.isSafeInteger(c.revision) && c.revision > 0), 'storage');
    commands.add(c.commandId);
    if (c.handoffRecord !== undefined) {
      const key = c.id + ':' + c.revision;
      check(c.revision && !transfers.has(key) && hash(c.handoffRecord), 'storage');
      transfers.set(key, c.handoffRecord);
    }
  }
  for (const row of state.chats) {
    check(uniqueId(row?.id) && !ids.has(row.id) && validModel(row) && typeof row.title === 'string' &&
      row.title.length <= 72 && Number.isSafeInteger(row.updatedAt) && Number.isSafeInteger(row.revision) &&
      Array.isArray(row.turns) && row.revision === row.turns.length && row.turns.length <= 2000 &&
      (row.pending == null || uniqueId(row.pending) && receipt(state, row.pending)?.id === row.id) &&
      (row.unknown === undefined || typeof row.unknown === 'boolean') &&
      (row.cleanupPending === undefined || typeof row.cleanupPending === 'boolean') &&
      (row.pending || row.unknown || row.threadId || row.cleanupPending) && (!row.turns.length || row.threadId), 'storage');
    ids.add(row.id);
    if (row.suspended !== undefined || row.turns.some(turn => turn?.handoff !== undefined)) {
      check(state.version === 2 && Array.isArray(row.suspended), 'storage');
    }
    if (row.threadId) {
      check(nativeId(row.threadId) && hash(row.identity) &&
        ['dedicated', 'native', 'simulation'].includes(row.driverScope), 'storage');
    }
    checkSegments(row, threads);
    const seen = new Set();
    for (const [index, turn] of row.turns.entries()) {
      const key = row.id + ':' + (index + 1);
      if (turn.handoff === undefined && turn.materialDigest === undefined && turn.contextDigest === undefined) {
        check(digest(turn.prompt) === turn.inputDigest, 'storage');
      }
      if (turn.handoff !== undefined) {
        check(transfers.get(key) === handoffRecord(turn), 'storage');
        transfers.delete(key);
      }
      check(nativeId(turn?.turnId) && !seen.has(turn.turnId) && terminal(turn.status) &&
        typeof turn.prompt === 'string' && typeof turn.text === 'string' && hash(turn.inputDigest) &&
        (turn.wireBytes === undefined || Number.isSafeInteger(turn.wireBytes) && turn.wireBytes > 0) &&
        (turn.restoredBytes === undefined || Number.isSafeInteger(turn.restoredBytes) && turn.restoredBytes >= 0) &&
        (turn.materialDigest === undefined || hash(turn.materialDigest)) &&
        (turn.contextDigest === undefined || hash(turn.contextDigest)) &&
        Number.isSafeInteger(turn.denied) && turn.denied >= 0, 'storage');
      seen.add(turn.turnId);
    }
  }
  check(!transfers.size, 'storage');
  return state;
}

function matchHistory(chat, history) {
  check(history?.threadId === chat.threadId && Array.isArray(history.turns) &&
    history.turns.length === chat.turns.length && history.turns.every((turn, i) => {
      const saved = chat.turns[i];
      const [input, ...answers] = turn.messages;
      return turn.turnId === saved.turnId && turn.status === saved.status &&
        input?.role === 'user' && digest(input.text) === saved.inputDigest &&
        answers.every(m => m.role === 'assistant' && typeof m.text === 'string') &&
        answers.map(m => m.text).join('\n') === saved.text;
    }), 'history_mismatch');
}

// Catalog evidence describes this exact driver, never a grant for another
// driver. In particular an offline peer cannot qualify a dedicated profile.
function catalog(result, discovery = false) {
  const e = result?.evidence;
  const scope = discovery ? 'empty_home' : e?.scope;
  const valid = e?.source === 'codex' && e.transport === 'stdio' && e.scope === scope &&
    ['empty_home', 'dedicated', 'native', 'simulation'].includes(scope);
  const native = scope === 'native' || scope === 'simulation' && e?.fullAccess === true;
  const production = scope === 'dedicated' || scope === 'native';
  const local = (scope === 'dedicated' || native) && e?.account === 'local';
  const ready = !discovery && valid && scope !== 'empty_home' && result.available === true &&
    e.handshake === 'yes' && (local || e.account === 'yes') && e.catalog === 'yes' && e.production === production &&
    Array.isArray(result.models) && result.models.length > 0 && result.models.length <= 1000 &&
    result.models.every(m => (native ? nativeCodexModel(m?.id) : codexModel(m?.id)) && (native || local === MAGPIE_MODELS.includes(m.id)) &&
      typeof m.name === 'string' && m.name.length <= 160) &&
    new Set(result.models.map(m => m.id)).size === result.models.length;
  const fact = v => ['yes', 'no'].includes(v) ? v : 'unknown';
  // Only publish display fields from a successful native probe. Never pass
  // the driver's configuration object through to the HTTP response.
  const configuration = {};
  if (ready && native) {
    for (const key of ['model', 'provider', 'reasoningEffort', 'serviceTier']) {
      const value = result.configuration?.[key];
      if (typeof value === 'string' && value) configuration[key] = value;
    }
    for (const key of ['command', 'configDirectory']) {
      const value = result.configuration?.[key];
      if (typeof value === 'string' && value.length <= 4096 && path.isAbsolute(value) &&
          !/[\x00-\x1f\x7f]/.test(value)) configuration[key] = value;
    }
  }
  const accountType = ready && native && !local && CODEX_ACCOUNT_TYPES.includes(e.accountType) && e.accountType;
  return { available: !!ready, reason: ready ? '' : reason(result?.reason, 'qualification_required'),
    models: ready ? result.models.map(({ id, name, reasoning }) => ({ id, name,
      ...(native && Array.isArray(reasoning) && { reasoning: CODEX_EFFORTS.filter(level => reasoning.includes(level)) }) })) : [],
    ...(valid && { evidence: { source: 'codex', transport: 'stdio', scope,
      ...(/^\d+\.\d+\.\d+$/.test(e.version) && { version: e.version }),
      handshake: fact(e.handshake), account: discovery ? 'unknown' : local ? 'local' : fact(e.account),
      catalog: discovery ? 'unknown' : fact(e.catalog), production: !!ready && production,
      ...(native && { fullAccess: true }), ...(accountType && { accountType }),
      ...(accountType === 'chatgpt' && typeof e.planType === 'string' && Object.hasOwn(CODEX_PLANS, e.planType) &&
        { planType: e.planType }) } }),
    ...(Object.keys(configuration).length && { configuration }) };
}

export function createConversations({ journal, registry, createDriver, profileFor, enabled, current, settlementScope, pi, external,
  fullAccess = false }) {
  const active = new Map(), blocked = new Map(), probing = new Set();
  // An invalid update must never make a sibling conversation unreadable.
  const persist = (scope, update) => journal.change(scope, state => {
    update(validate(state));
    validate(state);
  });
  const assertScope = scope => check(current(scope) === true, 'stale_workspace');
  function receiptScope(scope) {
    const target = settlementScope ? settlementScope(scope) : scope;
    assertScope(target);
    return target;
  }
  function qualified(scope) {
    try {
      const allowed = enabled?.(scope);
      if (allowed?.then) Promise.resolve(allowed).catch(() => {});
      return allowed === true;
    } catch { return false; }
  }
  function read(scope, id) {
    assertScope(scope);
    check(id === undefined || uniqueId(id));
    const state = validate(journal.read(scope));
    const key = keyOf(scope);
    const latest = new Map(state.commands.map(c => [c.id, c]));
    const items = state.chats.map(row => {
      const { id, model, title, revision, updatedAt, pending, unknown, cleanupPending, driverScope, threadId } = row;
      const job = active.get(id);
      const running = pending && job?.commandId === pending && job.key === key;
      const command = latest.get(id);
      const sendError = !pending && !unknown && command?.error;
      return { id, title, model, revision, updatedAt,
        status: running ? 'running' : pending || unknown ? 'unknown' : 'idle',
        commandId: pending || command?.commandId, ...(driverScope && { driverScope }),
        ...(command?.execution && { execution: command.execution }),
        ...(revision && { lastExecution: executionAt(row, revision - 1) }),
        ...(sendError && { sendError }), ...(!threadId && !pending && cleanupPending && { unbound: true }),
        cleanupPending: !!cleanupPending || blocked.get(id)?.key === key,
        cleanupRetryable: canRelease(blocked.get(id), scope, key) };
    });
    if (id === undefined) return { items };
    const item = items.find(row => row.id === id);
    check(item, 'missing');
    const job = item.status === 'running' && active.get(id);
    const row = lookup(state, id);
    const turns = row.turns.map(({ wireBytes, restoredBytes, ...turn }) => turn);
    return { ...item, turns, live: job
      ? { text: job.text, denied: job.denied, commandId: job.commandId, execution: job.execution } : null };
  }

  async function release(scope, id, retry, binding) {
    try { await retry(); }
    catch {
      blocked.set(id, { retry, key: keyOf(scope), binding });
      check(false, 'cleanup_pending');
    }
  }

  async function session(scope, chat, job, work) {
    assertScope(scope);
    check(qualified(scope), 'qualification_required');
    check(!blocked.has(chat.id), 'cleanup_pending');
    const profile = profileFor?.(scope, structuredClone(chat));
    check(hash(profile?.identity) && (!chat.identity || chat.identity === profile.identity) &&
      typeof profile.claim === 'function' && path.isAbsolute(profile.cwd) &&
      fs.realpathSync.native(profile.cwd) === profile.cwd, 'profile_changed');
    const root = profile.fullAccess ? profile.root : path.dirname(profile.cwd);
    journal.verify(scope, root);
    let driver;
    const lease = await registry.reserveExternal({ id: chat.id, cwd: profile.cwd,
      ...(profile.fullAccess && { shared: true }),
      cleanup: ({ instanceId }) => driver ? driver.close() : { instanceId, cleanup: 'confirmed', exited: true } });
    try {
      const guard = (allowInterrupted = false) => {
        assertScope(scope);
        job.origin?.assertCurrent();
        lease.assertCurrent();
        check(qualified(scope), 'qualification_required');
        check(allowInterrupted || !job.stopped, 'stopped');
        return true;
      };
      guard();
      check(lease.cwd === profile.cwd, 'profile_changed');
      const authorize = request => {
        if (request.action !== 'current') journal.verify(scope, root);
        // Only a matching native acceptance can move the existing turn's
        // status checks to a replacement Pi owner. Launch, history, resume
        // and each new turn still require the original request authority.
        if (request.action === 'current' && job.sent && job.turnId) {
          check(active.get(chat.id) === job, 'stale_workspace');
          const target = receiptScope(scope);
          lease.assertCurrent();
          check(qualified(target), 'qualification_required');
        } else guard(request.action === 'current' && job.stopped && job.sent);
        check(request.identity === profile.identity && request.instanceId === lease.instanceId &&
          request.cwd === lease.cwd && request.resumeThreadId === chat.threadId, 'profile_changed');
        return true;
      };
      let last = 0;
      const onEvent = event => {
        if (active.get(chat.id) !== job || !job.sent || event.source !== 'codex' || event.scope !== job.driverScope ||
          event.instanceId !== lease.instanceId || event.threadId !== job.threadId ||
          !Number.isSafeInteger(event.seq) || event.seq <= last || !nativeId(event.turnId)) return;
        if (event.type === 'accepted' && !job.turnId) job.turnId = event.turnId;
        if (event.turnId !== job.turnId) return;
        last = event.seq;
        if (event.type === 'delta' && typeof event.text === 'string') job.text = (job.text + event.text).slice(0, 65536);
        if (event.type === 'approval_denied') job.denied++;
      };
      const claim = profile.claim({ authorize, resumeThreadId: chat.threadId });
      check(claim?.identity === profile.identity, 'profile_changed');
      driver = createDriver({ instanceId: lease.instanceId, cwd: lease.cwd, onEvent, profile: claim });
      job.driver = driver;
      return await work(driver, guard, profile.identity);
    } catch (error) {
      // Keep the original failure even if release throws independently.
      // Before turn() there is no delivery to classify as unknown.
      job.failure = error;
      throw error;
    } finally {
      job.driver = null;
      await release(scope, chat.id, () => lease.release());
    }
  }

  async function probe(scope) {
    assertScope(scope);
    journal.verify(scope);
    const key = keyOf(scope);
    const id = 'probe-' + key;
    check(!probing.has(key), 'conflict');
    probing.add(key);
    try {
      const pending = blocked.get(id);
      if (pending) {
        await release(scope, id, pending.retry);
        blocked.delete(id);
        assertScope(scope);
      }
      if (qualified(scope)) {
        const result = await session(scope, { id }, {}, async driver => catalog(await driver.probe()));
        assertScope(scope);
        check(qualified(scope), 'qualification_required');
        return result;
      }
      // No profile, workspace or implicit user credentials. Shutdown must
      // still wait for this exact process and its disposable directory.
      const instanceId = randomUUID();
      let driver;
      const lease = registry.reserveProbe(id, async () => {
        if (!driver) return;
        const closed = await driver.close();
        check(closed?.instanceId === instanceId && closed.cleanup === 'confirmed' && closed.exited === true &&
          (!closed.launched || closed.temporaryRemoved === true) && closed.temporaryRemoved !== false, 'cleanup_pending');
      });
      try {
        driver = createDriver({ instanceId });
        const result = catalog(await driver.probe(), true);
        assertScope(scope);
        return result;
      } finally {
        await release(scope, id, () => lease.release());
        assertScope(scope);
      }
    } finally { probing.delete(key); }
  }

  function prepareHandoff(scope, command, material, origin) {
    assertScope(scope);
    origin?.assertCurrent();
    const { id, revision, prompt, policy } = command ?? {};
    check(uniqueId(id) && Number.isSafeInteger(revision) && revision > 0 && command.selection);
    const selection = selectionOf(command);
    check(selection.permission !== 'full' || fullAccess, 'permission_denied');
    check(selection.permission === 'full' || selection.agent === 'codex' || !/^\s*[/!@]/.test(prompt), 'permission_denied');
    const input = conversationInput(prompt, material, origin, selection.permission === 'full');
    const chat = lookup(validate(journal.read(scope)), id);
    check(chat && chat.revision === revision && !chat.unknown && !chat.pending && !active.has(id), 'conflict');
    check(!chat.cleanupPending && !blocked.has(id), 'cleanup_pending');
    const segment = segmentFor(chat, selection, policy);
    const { receipt, text, proof } = handoffPlan(originKey(scope, origin), chat, selection, segment, input, material?.digest, policy,
      origin?.primaryHistory === true);
    assertScope(scope);
    return { ...receipt, text, proof };
  }

  async function submit(scope, command, material, origin) {
    assertScope(scope);
    const { commandId, id, prompt, model, revision } = command ?? {};
    check(uniqueId(commandId) && (id === undefined || uniqueId(id)) && command.confirm === true &&
      typeof prompt === 'string' && prompt.trim() && prompt.length <= (fullAccess ? nativeInputBytes : 32000) &&
      Number.isSafeInteger(revision) && revision >= 0);
    const selection = selectionOf(command);
    check(selection.permission !== 'full' || fullAccess, 'permission_denied');
    const isPi = selection.agent === 'pi';
    const fresh = selection.agent !== 'codex';
    check(selection.permission === 'full' || !fresh || !/^\s*[/!@]/.test(prompt), 'permission_denied');
    const materialDigest = material?.digest;
    const input = conversationInput(prompt, material, origin, selection.permission === 'full');
    const proof = command.handoff;
    check(proof === undefined || id && revision > 0 && command.selection);
    const key = digest([id, revision, model, prompt, digest(input), materialDigest,
      ...(command.selection === undefined ? [] : [selection]), ...handoffKey(proof)]);
    const state = validate(journal.read(scope));
    const duplicate = receipt(state, commandId);
    if (duplicate) {
      check(key === duplicate.key, 'conflict');
      if (duplicate.error) check(false, duplicate.error);
      const row = read(scope, duplicate.id);
      if (!duplicate.revision) {
        check(row.live?.commandId === commandId, 'unknown');
        return row;
      }
      check(row.revision >= duplicate.revision, 'storage');
      // Replaying an earlier command must not attribute a later answer to it.
      const { sendError, ...snapshot } = row;
      const execution = executionAt(row, duplicate.revision - 1);
      return { ...snapshot, commandId, revision: duplicate.revision, updatedAt: duplicate.updatedAt,
        execution, lastExecution: execution, model: execution.model, driverScope: duplicate.driverScope ?? row.driverScope,
        turns: row.turns.slice(0, duplicate.revision), status: 'idle', live: null };
    }
    const assertFresh = target => {
      if (!isPi) {
        check(external?.available(target, selection) === true, 'qualification_required');
        return;
      }
      const info = pi?.status(target);
      check(info?.available === true, 'qualification_required');
      check(info.model === model, 'model_unavailable');
    };
    origin?.assertCurrent();
    if (fresh) assertFresh(scope);
    else check(qualified(scope), 'qualification_required');
    const chat = id ? lookup(state, id) : { id: randomUUID(), agent: selection.agent, model, permission: selection.permission,
      title: prompt.trim().slice(0, 72),
      revision: 0, turns: [], updatedAt: Date.now() };
    check(chat && chat.revision === revision && (command.selection || agentOf(chat) === 'codex' && chat.model === model) && !chat.unknown &&
      !chat.pending && !active.has(chat.id), 'conflict');
    // A client that predates segments cannot confirm their context boundary.
    check(command.selection !== undefined || !chat.retired?.length, 'conflict');
    check(!chat.cleanupPending && !blocked.has(chat.id), 'cleanup_pending');
    check(chat.turns.length < 2000, 'capacity');
    // A legacy client cannot implicitly resume a context it never previewed.
    check(proof || chat.suspended === undefined, 'conflict');
    const segment = segmentFor(chat, selection, proof?.policy);
    const { execution, native } = segment;
    const plan = proof && handoffPlan(originKey(scope, origin), chat, selection, segment, input, materialDigest, proof.policy,
      origin?.primaryHistory === true);
    check(!plan || isDeepStrictEqual(proof, plan.proof), 'conflict');
    const text = (origin?.primaryHistory ? '' : plan?.text || '') + input;
    const job = { id: chat.id, key: keyOf(scope), commandId, text: '', denied: 0, execution, origin };
    const change = (target, update) => persist(target, data => {
      const row = lookup(data, chat.id);
      check(row?.pending === commandId && receipt(data, commandId)?.key === key, 'conflict');
      update(row, data, receipt(data, commandId));
      row.updatedAt = receipt(data, commandId).updatedAt ?? Date.now();
    });
    persist(scope, data => {
      check(data.revision === state.revision && !receipt(data, commandId), 'conflict');
      if (plan) data.version = 2;
      if (!id) data.chats.unshift(chat);
      lookup(data, chat.id).pending = commandId;
      data.commands.push({ commandId, key, id: chat.id, execution });
    });
    active.set(chat.id, job);
    let result, failure, binding, restoredBytes;
    function accept(answer) {
      check(terminal(answer?.status) && nativeId(answer.turnId) && answer.turnId === job.turnId &&
        typeof answer.text === 'string' && !chat.turns.some(turn => turn.turnId === answer.turnId), 'unknown');
      result = { prompt, materialDigest, inputDigest: digest(text), text: answer.text, execution,
        ...(origin?.contextText !== undefined && { contextDigest: digest(origin.contextText) }),
        ...(restoredBytes !== undefined && { restoredBytes }),
        ...(!fresh && MAGPIE_MODELS.includes(model) && { wireBytes: Buffer.byteLength(JSON.stringify({ role: 'user', content: text })) + 1 }),
        ...(plan && { handoff: plan.receipt }),
        driverScope: job.driverScope, turnId: answer.turnId, status: answer.status, denied: job.denied };
    }
    const executeFresh = async () => {
      const cleanupScope = structuredClone(scope);
      const guard = () => {
        assertScope(scope);
        origin?.assertCurrent();
        assertFresh(scope);
        check(!job.stopped, 'stopped');
        return true;
      };
      const settleGuard = () => {
        check(active.get(chat.id) === job && job.sent && job.turnId, 'stale_workspace');
        assertFresh(receiptScope(scope));
        return true;
      };
      guard();
      if (isPi) {
        const verified = await pi.catalog(scope);
        guard();
        check(verified.available && verified.model === model, 'model_unavailable');
      }
      try {
        await runFreshChat({ scope, job, model, text, registry, agent: selection.agent,
          fullAccess: selection.permission === 'full',
          createDriver: isPi ? pi.createDriver : external.drivers[selection.agent],
          profileFor: isPi ? pi.profileFor : (target, hash) => external.profileFor(target, selection, hash),
          ...(selection.permission === 'full' && { native }),
          guard, settleGuard, release: lease => release(scope, chat.id, () => lease.release()),
          releaseTemporary: dispose => release(scope, chat.id, dispose, cleanupScope),
          verifyRoot: root => journal.verify(job.sent && job.turnId ? receiptScope(scope) : scope, root) });
      } finally {
        const answer = job.freshAnswer;
        if (answer) {
          check(nativeId(answer.threadId) && hash(answer.identity), 'unknown');
          binding = { threadId: answer.threadId, identity: answer.identity, driverScope: job.driverScope };
          accept(answer);
        }
      }
    };
    try {
      try {
        if (fresh) await executeFresh();
        else await session(scope, native, job, async (driver, guard, identity) => {
          const profile = catalog(await driver.probe());
          guard();
          check(profile.available, profile.reason);
          job.driverScope = profile.evidence.scope;
          check(!native.threadId || native.driverScope === job.driverScope, 'profile_changed');
          check(profile.models.some(m => m.id === model), 'model_unavailable');
          const verifyHistory = async () => {
            const history = await driver.history({ threadId: native.threadId });
            guard();
            matchHistory(native, history);
            if (job.driverScope !== 'native') restoredBytes = verifyRelay(model, history.turns, text);
          };
          if (native.threadId) await verifyHistory();
          const started = await driver.start({ model, threadId: native.threadId });
          guard();
          check(started.model === model && nativeId(started.threadId) &&
            (!native.threadId || started.threadId === native.threadId), 'history_mismatch');
          binding = { identity, driverScope: job.driverScope, threadId: started.threadId };
          // A resume has its own native read. Verify the bound snapshot too.
          if (native.threadId) await verifyHistory();
          else change(scope, (row, data) => reserveBinding(row, data, binding));
          guard();
          job.threadId = binding.threadId;
          job.sent = true;
          accept(await driver.turn({ text, ...(selection.reasoning !== 'default' && { effort: selection.reasoning }) }));
        });
      } catch (error) {
        error = job.failure ?? error;
        const uncertain = job.sent && !result && !['not_sent', 'rejected'].includes(error?.acceptance);
        failure = uncertain ? 'unknown' : job.stopped ? 'stopped' :
          job.sent && error?.acceptance === 'rejected' ? 'native_rejected' : reason(error?.code);
      }
      const target = receiptScope(scope);
      const cleanupPending = blocked.has(chat.id);
      // Settle only this pending command. A changed project, a failed write
      // or an unconfirmed native outcome must never cause a second send.
      change(target, (row, data, command) => {
        if (fresh && result && !native.threadId) reserveBinding(row, data, binding);
        finishBinding(row, binding, execution, !!result, plan?.receipt, result?.status);
        row.pending = null;
        command.updatedAt = Date.now();
        row.cleanupPending = cleanupPending;
        if (result) {
          if (result.handoff) command.handoffRecord = handoffRecord(result);
          command.driverScope = binding.driverScope;
          row.turns.push(result);
          command.revision = ++row.revision;
        } else {
          command.error = failure || 'unknown';
          row.unknown = command.error === 'unknown';
          if (!row.threadId && !cleanupPending && !row.unknown) data.chats.splice(data.chats.indexOf(row), 1);
        }
      });
      assertScope(scope);
      check(!cleanupPending, 'cleanup_pending');
      if (failure) check(false, failure);
      if (fresh && !isPi && result?.status === 'completed') external.confirm(scope, selection);
      return read(scope, chat.id);
    } finally { active.delete(chat.id); }
  }

  async function interrupt(scope, id, commandId) {
    assertScope(scope);
    const job = active.get(id);
    check(job && job.key === keyOf(scope) && job.commandId === commandId && job.driver !== null, 'missing');
    job.stopped = true;
    if (job.sent) await job.driver.interrupt();
    assertScope(scope);
    return { requested: true };
  }

  async function cleanup(scope, id) {
    assertScope(scope);
    const pending = blocked.get(id);
    check(uniqueId(id) && !id.startsWith('probe-') && canRelease(pending, scope, keyOf(scope)), 'missing');
    check(!pending.cleaning && !active.has(id), 'cleanup_pending');
    pending.cleaning = true;
    try { await release(scope, id, pending.retry, pending.binding); }
    finally { pending.cleaning = false; }
    assertScope(scope);
    persist(scope, state => {
      const row = lookup(state, id);
      check(row, 'missing');
      // No native thread was bound, so there is nothing to resume. Keep
      // the command receipt for replay protection, including after restart.
      if (!row.threadId && !row.pending && !row.unknown) state.chats.splice(state.chats.indexOf(row), 1);
      else row.cleanupPending = false;
    });
    blocked.delete(id);
    return { released: true };
  }
  return { read, probe, prepareHandoff, submit, interrupt, cleanup };
}
