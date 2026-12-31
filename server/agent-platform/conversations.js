import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, digest, uniqueId } from './journal.js';
import { MAGPIE_MODELS } from '../../lib/agent-versions.js';

const modelId = v => MAGPIE_MODELS.includes(v) || typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(v);
const nativeId = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const terminal = v => ['completed', 'interrupted', 'failed'].includes(v);
const keyOf = scope => digest([scope.projectId, scope.workspaceId, scope.workspaceEpoch]);
const lookup = (state, id) => state.chats.find(item => item.id === id);
const receipt = (state, commandId) => state.commands.find(item => item.commandId === commandId);
const reasons = new Set(('invalid_request unavailable qualification_required model_unavailable login_required '
  + 'version_mismatch unsupported_platform not_installed profile_changed history_mismatch scope_changed '
  + 'stale_workspace conflict unknown stopped storage capacity cleanup_pending privacy_unavailable native_rejected').split(' '));
const reason = (value, fallback = 'unavailable') => reasons.has(value) ? value : fallback;

function validate(state) {
  const ids = new Set(), commands = new Set(), threads = new Set();
  for (const c of state.commands) {
    check(uniqueId(c?.commandId) && !commands.has(c.commandId) && hash(c.key) && uniqueId(c.id) &&
      (c.error === undefined || reasons.has(c.error)) &&
      (c.revision === undefined || Number.isSafeInteger(c.revision) && c.revision > 0), 'storage');
    commands.add(c.commandId);
  }
  for (const row of state.chats) {
    check(uniqueId(row?.id) && !ids.has(row.id) && modelId(row.model) && typeof row.title === 'string' &&
      row.title.length <= 72 && Number.isSafeInteger(row.updatedAt) && Number.isSafeInteger(row.revision) &&
      Array.isArray(row.turns) && row.revision === row.turns.length && row.turns.length <= 2000 &&
      (row.pending == null || uniqueId(row.pending) && receipt(state, row.pending)?.id === row.id) &&
      (row.unknown === undefined || typeof row.unknown === 'boolean') &&
      (row.cleanupPending === undefined || typeof row.cleanupPending === 'boolean') &&
      (row.pending || row.unknown || row.threadId || row.cleanupPending) && (!row.turns.length || row.threadId), 'storage');
    ids.add(row.id);
    if (row.threadId) {
      const binding = digest([row.identity, row.threadId]);
      check(nativeId(row.threadId) && hash(row.identity) && !threads.has(binding) &&
        ['dedicated', 'simulation'].includes(row.driverScope), 'storage');
      threads.add(binding);
    }
    const seen = new Set();
    for (const turn of row.turns) {
      check(nativeId(turn?.turnId) && !seen.has(turn.turnId) && terminal(turn.status) &&
        typeof turn.prompt === 'string' && typeof turn.text === 'string' && hash(turn.inputDigest) &&
        (turn.materialDigest === undefined || hash(turn.materialDigest)) &&
        Number.isSafeInteger(turn.denied) && turn.denied >= 0, 'storage');
      seen.add(turn.turnId);
    }
  }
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
    ['empty_home', 'dedicated', 'simulation'].includes(scope);
  const local = scope === 'dedicated' && e?.account === 'local';
  const ready = !discovery && valid && scope !== 'empty_home' && result.available === true &&
    e.handshake === 'yes' && (local || e.account === 'yes') && e.catalog === 'yes' && e.production === (scope === 'dedicated') &&
    Array.isArray(result.models) && result.models.length > 0 && result.models.length <= 1000 &&
    result.models.every(m => modelId(m?.id) && local === MAGPIE_MODELS.includes(m.id) && typeof m.name === 'string' && m.name.length <= 160) &&
    new Set(result.models.map(m => m.id)).size === result.models.length;
  const fact = v => ['yes', 'no'].includes(v) ? v : 'unknown';
  return { available: !!ready, reason: ready ? '' : reason(result?.reason, 'qualification_required'),
    models: ready ? result.models.map(({ id, name }) => ({ id, name })) : [],
    ...(valid && { evidence: { source: 'codex', transport: 'stdio', scope,
      ...(/^\d+\.\d+\.\d+$/.test(e.version) && { version: e.version }),
      handshake: fact(e.handshake), account: discovery ? 'unknown' : local ? 'local' : fact(e.account),
      catalog: discovery ? 'unknown' : fact(e.catalog), production: !!ready && scope === 'dedicated' } }) };
}

export function createConversations({ journal, registry, createDriver, profileFor, enabled, current, settlementScope }) {
  const active = new Map(), blocked = new Map(), probing = new Set();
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
    const items = state.chats.map(({ id, model, title, revision, updatedAt, pending, unknown, cleanupPending, driverScope, threadId }) => {
      const job = active.get(id);
      const running = pending && job?.commandId === pending && job.key === key;
      const command = latest.get(id);
      const sendError = !pending && !unknown && command?.error;
      return { id, title, model, revision, updatedAt,
        status: running ? 'running' : pending || unknown ? 'unknown' : 'idle',
        commandId: pending || command?.commandId, ...(driverScope && { driverScope }),
        ...(sendError && { sendError }), ...(!threadId && !pending && cleanupPending && { unbound: true }),
        cleanupPending: !!cleanupPending || blocked.get(id)?.key === key,
        cleanupRetryable: blocked.get(id)?.key === key };
    });
    if (id === undefined) return { items };
    const item = items.find(row => row.id === id);
    check(item, 'missing');
    const job = item.status === 'running' && active.get(id);
    return { ...item, turns: lookup(state, id).turns, live: job
      ? { text: job.text, denied: job.denied, commandId: job.commandId } : null };
  }

  async function release(scope, id, lease) {
    try { await lease.release(); }
    catch {
      blocked.set(id, { lease, key: keyOf(scope) });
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
    const root = path.dirname(profile.cwd);
    journal.verify(scope, root);
    let driver;
    const lease = await registry.reserveExternal({ id: chat.id, cwd: profile.cwd,
      cleanup: ({ instanceId }) => driver ? driver.close() : { instanceId, cleanup: 'confirmed', exited: true } });
    try {
      const guard = () => {
        assertScope(scope);
        lease.assertCurrent();
        check(qualified(scope), 'qualification_required');
        check(!job.stopped, 'stopped');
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
        } else if (request.action === 'current' && job.stopped && job.sent) {
          assertScope(scope);
          lease.assertCurrent();
        } else guard();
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
      await release(scope, chat.id, lease);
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
        await release(scope, id, pending.lease);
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
        await release(scope, id, lease);
        assertScope(scope);
      }
    } finally { probing.delete(key); }
  }

  async function submit(scope, command, material) {
    assertScope(scope);
    const { commandId, id, prompt, model, revision } = command ?? {};
    check(uniqueId(commandId) && (id === undefined || uniqueId(id)) && command.confirm === true &&
      modelId(model) && typeof prompt === 'string' && prompt.trim() && prompt.length <= 32000 &&
      Number.isSafeInteger(revision) && revision >= 0);
    check(material == null || hash(material.digest) && typeof material.text === 'string' &&
      material.text.length && !material.truncated && !material.excluded?.length, 'invalid_material');
    const materialDigest = material?.digest;
    const text = material ? prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + material.text : prompt;
    check(Buffer.byteLength(text) <= 64000, 'input_limit');
    const key = digest([id, revision, model, prompt, digest(text), materialDigest]);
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
      return { ...row, commandId, revision: duplicate.revision, updatedAt: duplicate.updatedAt,
        turns: row.turns.slice(0, duplicate.revision), status: 'idle', live: null };
    }
    check(qualified(scope), 'qualification_required');
    const chat = id ? lookup(state, id) : { id: randomUUID(), model, title: prompt.trim().slice(0, 72),
      revision: 0, turns: [], updatedAt: Date.now() };
    check(chat && chat.revision === revision && chat.model === model && !chat.unknown &&
      !chat.pending && !active.has(chat.id), 'conflict');
    check(!chat.cleanupPending && !blocked.has(chat.id), 'cleanup_pending');
    check(chat.turns.length < 2000, 'capacity');
    const job = { key: keyOf(scope), commandId, text: '', denied: 0 };
    const change = (target, update) => journal.change(target, data => {
      const row = lookup(validate(data), chat.id);
      check(row?.pending === commandId && receipt(data, commandId)?.key === key, 'conflict');
      update(row, data, receipt(data, commandId));
      row.updatedAt = receipt(data, commandId).updatedAt ?? Date.now();
    });
    journal.change(scope, data => {
      check(data.revision === state.revision && !receipt(data, commandId), 'conflict');
      if (!id) data.chats.unshift(chat);
      lookup(data, chat.id).pending = commandId;
      data.commands.push({ commandId, key, id: chat.id });
    });
    active.set(chat.id, job);
    let result, failure;
    try {
      try {
        await session(scope, chat, job, async (driver, guard, identity) => {
          const profile = catalog(await driver.probe());
          guard();
          check(profile.available, profile.reason);
          job.driverScope = profile.evidence.scope;
          check(!id || chat.driverScope === job.driverScope, 'profile_changed');
          check(profile.models.some(m => m.id === model), 'model_unavailable');
          const verifyHistory = async () => {
            const history = await driver.history({ threadId: chat.threadId });
            guard();
            matchHistory(chat, history);
          };
          if (id) await verifyHistory();
          const binding = await driver.start({ model, threadId: chat.threadId });
          guard();
          check(binding.model === model && nativeId(binding.threadId) &&
            (!id || binding.threadId === chat.threadId), 'history_mismatch');
          // A resume has its own native read. Verify the bound snapshot too.
          if (id) await verifyHistory();
          change(scope, (row, data) => {
            check(!data.chats.some(other => other !== row && other.identity === identity &&
              other.threadId === binding.threadId), 'conflict');
            row.identity = identity;
            row.driverScope = job.driverScope;
            row.threadId = binding.threadId;
          });
          guard();
          job.threadId = binding.threadId;
          job.sent = true;
          const answer = await driver.turn({ text });
          check(terminal(answer?.status) && nativeId(answer.turnId) && answer.turnId === job.turnId &&
            typeof answer.text === 'string' && !chat.turns.some(turn => turn.turnId === answer.turnId), 'unknown');
          result = { prompt, materialDigest, inputDigest: digest(text), text: answer.text,
            turnId: answer.turnId, status: answer.status, denied: job.denied };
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
        row.pending = null;
        command.updatedAt = Date.now();
        row.cleanupPending = cleanupPending;
        if (result) {
          row.turns.push(result);
          command.revision = ++row.revision;
        } else {
          command.error = failure || 'unknown';
          row.unknown = command.error === 'unknown';
          if (!row.threadId && !cleanupPending) data.chats.splice(data.chats.indexOf(row), 1);
        }
      });
      assertScope(scope);
      check(!cleanupPending, 'cleanup_pending');
      if (failure) check(false, failure);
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
    check(uniqueId(id) && !id.startsWith('probe-') && pending?.key === keyOf(scope), 'missing');
    await release(scope, id, pending.lease);
    assertScope(scope);
    journal.change(scope, state => {
      const row = lookup(validate(state), id);
      check(row, 'missing');
      // No native thread was bound, so there is nothing to resume. Keep
      // the command receipt for replay protection, including after restart.
      if (!row.threadId && !row.pending) state.chats.splice(state.chats.indexOf(row), 1);
      else row.cleanupPending = false;
    });
    blocked.delete(id);
    return { released: true };
  }
  return { read, probe, submit, interrupt, cleanup };
}
