import { randomUUID } from 'node:crypto';
import { check, commandOf, completion, DelegationError, digest, hash, parentScope } from './contract.js';
import { createLedger } from './ledger.js';

export { DelegationError };

// Local cancellation handles are never authority to send. The durable claim
// survives a crash, a lost response, and other windows with different keys.
const active = new Map();
const batchOf = (data, id) => data.items.find(item => item.id === id);
const complete = member => member.status === 'completed';
const pending = member => member.status === 'dispatching';
const retryableNotSent = new Set(['runtime_busy', 'stop_in_progress']);

function view(batch, includeText) {
  const item = structuredClone(batch);
  const local = active.get(item.id);
  for (const member of item.members) {
    delete member.profileIdentity;
    delete member.inputDigest;
    if (!includeText) delete member.text;
    if (pending(member) && !local?.has(member.id)) {
      member.status = 'unknown';
      member.reason = 'dispatch_unconfirmed';
    }
  }
  if (item.receipt.state === 'sending' && !active.has(item.receipt.deliveryId)) item.receipt.state = 'unknown';
  if (item.receipt.state === 'unknown') item.receipt.reason = 'delivery_unconfirmed';
  const count = item.members.filter(complete).length;
  item.status = item.stopRequested ? 'stop_requested'
    : item.members.some(pending) ? 'dispatching'
    : count === item.members.length ? 'completed' : count ? 'partial' : 'unknown';
  if (item.receipt.state === 'waiting' && item.status !== 'dispatching') item.receipt.state = 'withheld';
  return item;
}

function priorMember(data, id) {
  for (const batch of data.items) {
    const member = batch.members.find(m => m.id === id);
    if (member) return { batch, member };
  }
  throw new DelegationError('not_found');
}

function reserve(data, cmd, requestDigest) {
  const follow = cmd.type === 'followup';
  const materialDigest = cmd.material.digest, materialProof = digest(cmd.material);
  let requests = cmd.members, parent = null;
  if (follow) {
    const { batch, member } = priorMember(data, cmd.id);
    check(!batch.stopRequested && complete(member), 'followup_unavailable');
    // Pi reviewers run with --no-session. A new process cannot resume them.
    check(member.target !== 'pi', 'followup_unavailable');
    check(materialProof === batch.materialProof, 'material_changed');
    // A thread advances only from its last proven turn. Two windows cannot
    // both append to an old turn, even with different command IDs.
    check(!data.items.some(row => row.previousMemberId === member.id), 'turn_consumed');
    parent = member;
    // A native thread ID alone cannot prove that the resumed transcript
    // belongs to this child. Keep only digests on the server side.
    const history = data.items.flatMap(row => row.members.filter(m => complete(m)
      && m.threadId === member.threadId && m.target === member.target)
      .map(({ turnId, resultDigest, inputDigest, profileIdentity }) =>
        ({ turnId, resultDigest, inputDigest, profileIdentity })));
    requests = [{ target: member.target, model: member.model, prompt: cmd.prompt, history }];
  }
  const id = randomUUID();
  const members = requests.map(({ target, model, prompt }) => ({
    id: randomUUID(), commandId: randomUUID(), target, model, promptDigest: hash(prompt),
    status: 'dispatching', threadId: parent?.threadId ?? null,
  }));
  const item = {
    id, revision: 1, commandId: cmd.commandId, requestDigest, previousMemberId: parent?.id ?? null,
    materialDigest, materialProof, members, autoReturn: cmd.autoReturn, stopRequested: false,
    receipt: { deliveryId: randomUUID(), state: 'waiting' },
  };
  data.items.push(item);
  return { item, requests };
}

// A driver may supply a bounded reason, never arbitrary text, arguments or
// stack traces. A reason cannot establish that a request was never written.
const safeReasons = new Set(['isolation_unverified', 'target_unavailable', 'dispatch_unavailable',
  'permission_denied', 'stale_parent', 'sensitive_input', 'thread_mismatch', 'history_mismatch',
  'input_limit', 'cleanup_pending', 'cancel_unconfirmed', 'stopped']);

function settle(data, batch, id, result, current, reason) {
  const member = batch.members.find(m => m.id === id);
  check(pending(member), 'conflict');
  if (result) {
    // A provider turn cannot be used as evidence twice within this parent.
    const reused = data.items.some(other => other.members.some(m => complete(m)
      && m.target === member.target && m.threadId === result.threadId
      && (m.turnId === result.turnId || !batch.previousMemberId)));
    if (reused) { result = null; reason = 'duplicate_result'; }
  }
  Object.assign(member, result ?? { status: 'unknown', reason });
  if (!current) batch.autoReturn = false;
  if (!batch.members.some(pending)) {
    const results = batch.members.filter(complete);
    batch.receipt.state = results.length && !batch.stopRequested ? 'pending' : 'withheld';
    batch.receipt.memberRefs = results.map(m => ({ id: m.id, resultDigest: m.resultDigest }));
  }
  batch.revision++;
}

// Serialize the frozen order, identities and partial status. No caller-provided
// replacement body, alternate subset, or truncation can create a second claim.
function deliveryText(item) {
  return JSON.stringify({ batchId: item.id, materialDigest: item.materialDigest,
    members: item.members.map(({ id, target, model, status, resultDigest, text }) =>
      ({ id, target, model, status, resultDigest, text })) });
}

function response(item, replayed) {
  // Keep command responses reference-only, including for a competing tool.
  // The winner's only path for the body is the injected delivery adapter.
  return { ok: true, replayed, item: view(item, false) };
}

/**
 * Server-only. Inject only qualified, read-only adapters. The host resolves
 * permissions, live owner and automatic-wakeup consent before calling act.
 * Missing runtime adapters disable their own actions without losing history.
 * All callbacks must check the captured binding again at their effect boundary.
 */
export function createDelegations({ dataDir, createStoreDisk, ledger = createLedger(dataDir, createStoreDisk),
  dispatch, deliver, isCurrent } = {}) {
  function current(scope) {
    try {
      if (typeof isCurrent !== 'function') return false;
      const verdict = isCurrent(scope);
      if (verdict?.then) Promise.resolve(verdict).catch(() => {});
      return verdict === true;
    } catch { return false; }
  }
  function requireCurrent(scope) { check(current(scope), 'stale_parent'); }

  function read(input) {
    const scope = parentScope(input);
    requireCurrent(scope);
    const data = ledger.read(scope);
    requireCurrent(scope);
    return { items: data.items.map(item => view(item, true)) };
  }

  async function runMember(scope, batch, member, request, material, controllers) {
    const controller = new AbortController();
    controllers.set(member.id, controller);
    let result = null, reason = 'dispatch_unconfirmed';
    try {
      const reserved = batchOf(ledger.read(scope), batch.id);
      if (reserved && !reserved.stopRequested && reserved.members.some(m => m.id === member.id && pending(m))
        && current(scope)) {
        const output = await dispatch(scope, {
          id: member.id, target: member.target, model: member.model, prompt: request.prompt,
          material: structuredClone(material), threadId: member.threadId, commandId: member.commandId,
          ...(request.history && { history: request.history }),
        }, { signal: controller.signal });
        reason = 'result_unverified';
        result = completion(output, member.threadId);
      } else reason = reserved?.stopRequested ? 'stop_requested' : 'stale_parent';
    } catch (error) {
      if (controller.signal.aborted && !['cleanup_pending', 'stopped'].includes(error?.code)) reason = 'cancel_unconfirmed';
      else if (safeReasons.has(error?.code)) reason = error.code;
    }
    try {
      ledger.update(scope, data => {
        const row = batchOf(data, batch.id);
        check(row, 'ledger_corrupt');
        settle(data, row, member.id, result, current(scope), reason);
        return true;
      });
    } finally { controllers.delete(member.id); }
  }

  async function dispatchBatch(scope, batch, requests, material) {
    const controllers = new Map();
    active.set(batch.id, controllers);
    try {
      const outcomes = await Promise.allSettled(batch.members.map((member, i) =>
        runMember(scope, batch, member, requests[i], material, controllers)));
      const failure = outcomes.find(outcome => outcome.status === 'rejected');
      if (failure) throw failure.reason;
    } finally { active.delete(batch.id); }
  }

  async function send(scope, item, text) {
    const { deliveryId } = item.receipt;
    active.set(deliveryId, true);
    let state = 'unknown';
    let refusalReason;
    try {
      if (!current(scope)) state = 'withheld';
      else {
        try {
          const result = await deliver(scope, { text, deliveryId });
          // Acceptance is not proof of durable Pi history, review or adoption.
          if (result?.accepted === true) state = 'accepted';
          // Only the host can prove admission failed before any write.
          else if (result?.accepted === false && result.notSent === true && retryableNotSent.has(result.reason)) {
            state = 'pending';
            refusalReason = result.reason;
          }
        } catch { /* Lost acknowledgement: retain the single claim forever. */ }
      }
      ledger.update(scope, data => {
        const row = batchOf(data, item.id);
        check(row?.receipt.deliveryId === deliveryId && row.receipt.state === 'sending', 'conflict');
        row.receipt.state = state;
        if (state === 'pending') row.receipt.reason = refusalReason;
        row.revision++;
        return true;
      });
    } finally { active.delete(deliveryId); }
  }

  async function act(input, raw) {
    const scope = parentScope(input);
    requireCurrent(scope);
    const cmd = commandOf(raw), { type, commandId } = cmd;
    const requestDigest = digest([scope, cmd]);
    let item, requests, text, replayed = false, stop = false;
    function applyCommand(data) {
      requireCurrent(scope);
      const prior = data.commands.find(row => row.type === type && row.commandId === commandId);
      if (prior) {
        check(prior.requestDigest === requestDigest, 'command_conflict');
        item = batchOf(data, prior.batchId);
        check(item, 'ledger_corrupt');
        replayed = true;
        // A lost response may replay a durable Stop while this process still
        // owns live reviewer controllers.
        if (type === 'stop') stop = true;
        return false;
      }

      if (type === 'delegate' || type === 'followup') {
        check(typeof dispatch === 'function', 'dispatch_unavailable');
        ({ item, requests } = reserve(data, cmd, requestDigest));
      } else {
        item = batchOf(data, cmd.id);
        check(item, 'not_found');
        const receipt = item.receipt;
        if (type === 'deliver') {
          check(typeof deliver === 'function', 'delivery_unavailable');
          check(!item.stopRequested && !['waiting', 'withheld'].includes(receipt.state), 'delivery_unavailable');
          check(cmd.mode !== 'auto' || item.autoReturn && item.members.every(complete), 'auto_not_authorized');
          if (receipt.state === 'pending') {
            // A refused attempt consumes its command key. Only an explicit
            // manual retry may claim the same frozen result again.
            check(!retryableNotSent.has(receipt.reason) || cmd.mode === 'manual', 'delivery_unavailable');
            check(!cmd.revision || item.revision === cmd.revision, 'conflict');
            text = deliveryText(item);
            delete receipt.reason;
            Object.assign(receipt, { state: 'sending', mode: cmd.mode, deliveryDigest: hash(text) });
            item.revision++;
          } else replayed = true;
        } else {
          // A sibling may settle while the user presses Stop. Membership is
          // immutable, so the same batch can still cancel its remaining work.
          check(!cmd.revision || item.revision === cmd.revision ||
            cmd.revision < item.revision && !item.stopRequested && item.members.some(pending), 'conflict');
          check(!['sending', 'accepted', 'unknown'].includes(receipt.state), 'already_claimed');
          item.stopRequested = true;
          delete receipt.reason;
          receipt.state = 'withheld';
          item.revision++;
          stop = true;
        }
      }
      data.commands.push({ commandId, type, requestDigest, batchId: item.id });
      return true;
    }
    try { ledger.update(scope, applyCommand); }
    finally {
      // Once the bound Stop has passed all checks, cancel live work even if
      // publication fails or its acknowledgement is lost. Still report the
      // storage error to the caller. No other command may abort this batch.
      if (stop) for (const controller of active.get(item.id)?.values() ?? []) controller.abort();
    }

    if (requests) await dispatchBatch(scope, item, requests, cmd.material);
    if (text) await send(scope, item, text);
    // Completion belongs to the original branch even if it left the screen.
    // Suppress the response to a stale caller, without erasing the evidence.
    requireCurrent(scope);
    const latest = batchOf(ledger.read(scope), item.id);
    check(latest, 'ledger_corrupt');
    requireCurrent(scope);
    return response(latest, replayed);
  }

  return { read, act };
}
