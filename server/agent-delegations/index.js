import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { check, commandOf, completion, DelegationError, digest, hash, parentScope } from './contract.js';
import { cleanupControls, confirmCleanup, needsCleanup } from './cleanup.js';
import { createLedger } from './ledger.js';

export { DelegationError };

// Local cancellation handles are never authority to send. The durable claim
// survives a crash, a lost response, and other windows with different keys.
const activeBatches = new Map();
const activeDeliveries = new Set();
const batchOf = (data, id) => data.items.find(item => item.id === id);
const complete = member => member.status === 'completed';
const pending = member => member.status === 'dispatching';
const retryableNotSent = new Set(['runtime_busy', 'stop_in_progress']);

// A dispatch without a live controller can have died at any point, including
// between the native turn and release. Its reservation is the durable fence.
function orphaned(row, member) {
  return pending(member) && !activeBatches.get(row.id)?.controllers.has(member.id);
}
function releasing(row, member) {
  return activeBatches.get(row.id)?.releasing.has(member.id) === true;
}

function availability(data) {
  const consumed = new Set(), blocked = new Set();
  for (const row of data.items) {
    if (row.previousMemberId) consumed.add(row.previousMemberId);
    for (const member of row.members) if (needsCleanup(member) || orphaned(row, member) || releasing(row, member)) {
      blocked.add(member.target);
    }
  }
  return { consumed, blocked, data };
}

function view(batch, includeText, local, scope, cleanup, { consumed, blocked, data }) {
  const item = structuredClone(batch);
  for (const member of item.members) {
    const recovery = cleanup.recovery(scope, item, member);
    if (recovery) {
      // Project validated but as yet unwritten results only to their owner.
      // Read never writes, grants a delivery or advances the revision.
      settle(data, item, member.id, recovery.result, false, recovery.reason, true);
      item.revision = batch.revision;
      item.receipt = { ...batch.receipt, state: 'withheld' };
      member.settlementPending = true;
    } else if (orphaned(item, member) || pending(member) && releasing(item, member)) member.cleanupPending = true;
    delete member.resultReserved;
    delete member.profileIdentity;
    delete member.inputDigest;
    if (!includeText) delete member.text;
    cleanup.describe(scope, item, member, local?.has(member.id));
    member.canFollowUp = !item.stopRequested && !member.stopRequested && complete(member) && member.target === 'codex' &&
      !consumed.has(member.id) && !blocked.has(member.target);
    if (pending(member) && !local?.has(member.id)) {
      member.status = 'unknown';
      member.reason = 'dispatch_unconfirmed';
    }
  }
  if (item.receipt.state === 'sending' && !activeDeliveries.has(item.receipt.deliveryId)) item.receipt.state = 'unknown';
  if (item.receipt.state === 'unknown') item.receipt.reason = 'delivery_unconfirmed';
  const count = item.members.filter(m => complete(m) && !m.stopRequested).length;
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
  const { consumed, blocked } = availability(data);
  const materialDigest = cmd.material.digest, materialProof = digest(cmd.material);
  let requests = cmd.members, parent = null;
  if (follow) {
    const { batch, member } = priorMember(data, cmd.id);
    check(!batch.stopRequested && !member.stopRequested && complete(member), 'followup_unavailable');
    // Pi reviewers run with --no-session. A new process cannot resume them.
    check(member.target === 'codex', 'followup_unavailable');
    check(materialProof === batch.materialProof, 'material_changed');
    // A thread advances only from its last proven turn. Two windows cannot
    // both append to an old turn, even with different command IDs.
    check(!consumed.has(member.id), 'turn_consumed');
    parent = member;
    // A native thread ID alone cannot prove that the resumed transcript
    // belongs to this child. Keep only digests on the server side.
    const history = data.items.flatMap(row => row.members.filter(m => complete(m)
      && m.threadId === member.threadId && m.target === member.target)
      .map(({ turnId, resultDigest, inputDigest, profileIdentity }) =>
        ({ turnId, resultDigest, inputDigest, profileIdentity })));
    requests = [{ target: member.target, model: member.model, prompt: cmd.prompt, history, role: member.role }];
  }
  // A new command key must not bypass a pending release on this branch.
  check(requests.every(request => !blocked.has(request.target)), 'cleanup_pending');
  const id = randomUUID();
  const members = requests.map(({ target, model, prompt, role }) => ({
    ...(role && { role }),
    id: randomUUID(), commandId: randomUUID(), target, model, promptDigest: hash(prompt),
    status: 'dispatching', threadId: parent?.threadId ?? null, resultReserved: true,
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

function settle(data, batch, id, result, current, reason, cleanupPending) {
  const member = batch.members.find(m => m.id === id);
  check(pending(member), 'conflict');
  if (result) {
    // A provider turn cannot be used as evidence twice within this parent.
    const reused = data.items.some(other => other.members.some(m => complete(m)
      && m.target === member.target && m.threadId === result.threadId
      && (m.turnId === result.turnId || !batch.previousMemberId)));
    if (reused) { result = null; reason = 'duplicate_result'; }
  }
  delete member.resultReserved;
  Object.assign(member, result ?? { status: 'unknown', reason });
  if (cleanupPending) member.cleanupPending = true;
  else if (result || reason === 'stopped') confirmCleanup(member);
  if (!current) batch.autoReturn = false;
  if (!batch.members.some(pending)) {
    const results = batch.members.filter(m => complete(m) && !m.stopRequested);
    batch.receipt.state = results.length && !batch.stopRequested ? 'pending' : 'withheld';
    batch.receipt.memberRefs = results.map(m => ({ id: m.id, resultDigest: m.resultDigest }));
  }
  batch.revision++;
}

// Serialize the frozen order, identities and partial status. No caller-provided
// replacement body, alternate subset, or truncation can create a second claim.
function deliveryText(item) {
  return JSON.stringify({ batchId: item.id, materialDigest: item.materialDigest,
    members: item.members.map(({ id, target, model, status, resultDigest, text, stopRequested }) =>
      stopRequested ? { id, target, model, status: 'stop_requested' } : { id, target, model, status, resultDigest, text }) });
}

/**
 * Server-only. Inject only qualified, read-only adapters. The host resolves
 * permissions, live owner and automatic-wakeup consent before calling act.
 * Missing runtime adapters disable their own actions without losing history.
 * All callbacks must check the captured binding again at their effect boundary.
 */
export function createDelegations({ dataDir, createStoreDisk, ledger = createLedger(dataDir, createStoreDisk),
  dispatch, deliver, isCurrent, stopBinding, roleCurrent } = {}) {
  const cleanup = cleanupControls(ledger, structuredClone(stopBinding), current);
  function current(scope) {
    try {
      if (typeof isCurrent !== 'function') return false;
      const verdict = isCurrent(scope);
      if (verdict?.then) Promise.resolve(verdict).catch(() => {});
      return verdict === true;
    } catch { return false; }
  }
  function requireCurrent(scope) { check(current(scope), 'stale_parent'); }

  function ownsFlight(flight) {
    if (!flight?.controllers.size) return false;
    // Direct service callers without a runtime binding use the durable scope
    // verified by ledger.read/update. They cannot operate on a bound flight.
    if (stopBinding === undefined) return flight.binding === undefined;
    return flight.ledger === ledger && same(flight.binding, stopBinding);
  }

  function itemView(scope, item, includeText, available) {
    const flight = activeBatches.get(item.id);
    const local = ownsFlight(flight) && same(flight.scope, scope) ? flight.controllers : null;
    return view(item, includeText, local, scope, cleanup, available);
  }

  function read(input) {
    const scope = parentScope(input);
    requireCurrent(scope);
    const data = ledger.read(scope);
    requireCurrent(scope);
    const available = availability(data);
    return { items: data.items.map(item => itemView(scope, item, true, available)) };
  }

  async function runMember(scope, batch, member, request, material, controllers) {
    const controller = controllers.get(member.id);
    let result = null, reason = 'dispatch_unconfirmed', retry, retryable, failureCode;
    let checkpointed = false, cleanupPending = false;
    function publish(cleanupPending) {
      ledger.update(scope, data => {
        const row = batchOf(data, batch.id);
        check(row, 'ledger_corrupt');
        settle(data, row, member.id, result, current(scope), reason, cleanupPending);
        return true;
      });
    }
    function validate(output) {
      reason = 'result_unverified';
      result = completion(output, member.threadId);
    }
    function releasingMember() {
      activeBatches.get(batch.id)?.releasing.add(member.id);
    }
    function checkpoint(output) {
      releasingMember();
      validate(output);
      try { publish(true); }
      catch (error) {
        // A rename may have succeeded before the write acknowledgement
        // was lost. Never settle that same native turn a second time.
        const saved = batchOf(ledger.read(scope), batch.id)?.members.find(m => m.id === member.id);
        if (saved?.commandId !== member.commandId || !needsCleanup(saved)) throw error;
      }
      checkpointed = true;
    }
    try {
      const before = ledger.read(scope);
      const reserved = batchOf(before, batch.id);
      if (controller.signal.aborted || reserved?.members.find(m => m.id === member.id)?.stopRequested) {
        reason = 'stopped';
      } else if (member.role && (!roleCurrent?.(member) || availability(before).blocked.has(member.target))) {
        reason = 'permission_denied';
      } else if (reserved && !reserved.stopRequested && reserved.members.some(m => m.id === member.id && pending(m))
        && current(scope)) {
        const output = await dispatch(scope, {
          id: member.id, target: member.target, model: member.model, prompt: request.prompt,
          material: structuredClone(material), threadId: member.threadId, commandId: member.commandId,
          ...(request.history && { history: request.history }),
        }, {
          signal: controller.signal,
          onResult: checkpoint,
          onReleaseStart: releasingMember,
          onCleanup(release, code, canRetry) {
            check(!retry && typeof release === 'function', 'conflict');
            retry = release;
            retryable = canRetry;
            failureCode = code;
          },
        });
        cleanupPending = output?.cleanupPending === true;
        if (!checkpointed) validate(output);
      } else reason = reserved?.stopRequested ? 'stop_requested' : 'stale_parent';
    } catch (error) {
      cleanupPending ||= error?.code === 'cleanup_pending';
      const code = cleanupPending && retry ? failureCode : error?.code;
      if (controller.signal.aborted || code === 'stopped') {
        reason = code === 'stopped' && !retry ? 'stopped' : 'cancel_unconfirmed';
      } else if (safeReasons.has(code)) reason = code;
    }
    try {
      if (!checkpointed) {
        try { publish(!!retry || cleanupPending); }
        catch (error) {
          // The host still owns the original reservation. Preserve the
          // sanitized outcome through a storage outage, even if release
          // also failed. No raw prompt or driver exception is retained.
          cleanup.retain(scope, batch, member, retry ?? null,
            !retry && cleanupPending ? () => false : retryable, { result, reason });
          throw error;
        }
      }
      if (retry) cleanup.retain(scope, batch, member, retry, retryable);
      else if (checkpointed && !cleanupPending) cleanup.confirm(scope, batch, member);
    } finally {
      controllers.delete(member.id);
      activeBatches.get(batch.id)?.releasing.delete(member.id);
    }
  }

  async function dispatchBatch(scope, batch, requests, material) {
    const controllers = new Map(batch.members.map(member => [member.id, new AbortController()]));
    activeBatches.set(batch.id, { scope, ledger, binding: structuredClone(stopBinding), controllers, releasing: new Set() });
    try {
      // A qualified Codex profile owns one cwd. Register queued cancellation
      // handles up front, then wait for that lease to settle before reuse.
      let codex;
      const outcomes = await Promise.allSettled(batch.members.map((member, i) => {
        const start = () => runMember(scope, batch, member, requests[i], material, controllers);
        if (!member.role || member.target !== 'codex') return start();
        codex = codex ? codex.then(start, start) : start();
        return codex;
      }));
      const failure = outcomes.find(outcome => outcome.status === 'rejected');
      if (failure) throw failure.reason;
    } finally { activeBatches.delete(batch.id); }
  }

  async function send(scope, item, text) {
    const { deliveryId } = item.receipt;
    activeDeliveries.add(deliveryId);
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
    } finally { activeDeliveries.delete(deliveryId); }
  }

  async function act(input, raw, { resolvedRoles = false } = {}) {
    const scope = parentScope(input);
    requireCurrent(scope);
    return apply(scope, commandOf(raw, resolvedRoles), () => requireCurrent(scope));
  }

  // Do not publish ledger rows when the native branch history cannot be read.
  function activeStops() {
    const items = [];
    for (const [id, flight] of activeBatches) {
      if (stopBinding && ownsFlight(flight) && [...flight.controllers.entries()]
        .some(([memberId, { signal }]) => !signal.aborted && !flight.releasing.has(memberId))) items.push({ id });
    }
    return { items };
  }

  // Use the branch already verified when this host admitted the dispatch.
  // This entry point can only stop live controllers under that exact binding.
  function stopInFlight(raw, isBindingCurrent) {
    const cmd = commandOf(raw);
    check(cmd.type === 'stop');
    const flight = activeBatches.get(cmd.id);
    if (!stopBinding || !ownsFlight(flight)) return null;
    const requireBinding = () => {
      check(activeBatches.get(cmd.id) === flight && isBindingCurrent() === true, 'stale_parent');
    };
    requireBinding();
    return apply(flight.scope, cmd, requireBinding);
  }

  async function apply(scope, cmd, requireBinding) {
    const { type, commandId } = cmd;
    const requestDigest = digest([scope, cmd]);
    let item, requests, text, replayed = false, stopFlight, retryCleanup;
    function checkStopOwner() {
      const flight = activeBatches.get(item.id);
      if (!flight?.controllers.size) {
        // After a failed checkpoint the disk can still say "dispatching"
        // while the original host holds a verified answer. A stale runtime
        // button cannot withdraw it. A durable Stop can still be replayed,
        // and standalone callers can record a Stop for another process.
        check(replayed || stopBinding === undefined &&
          !item.members.some(member => cleanup.recovery(scope, item, member)), 'conflict');
        return undefined;
      }
      // A durable branch can reopen with a new owner. It may read history
      // but may not stop a batch whose local controllers belong to an older binding.
      check(ownsFlight(flight) && same(flight.scope, scope), 'stale_parent');
      check(replayed || [...flight.controllers.keys()].some(id => !flight.releasing.has(id)), 'cleanup_pending');
      return flight;
    }
    function applyCommand(data) {
      requireBinding();
      if (type === 'cleanup') {
        // One bounded receipt per member. A failed attempt can be resumed
        // after reopening the panel without consuming ordinary command slots.
        for (const batch of data.items) {
          const member = batch.members.find(m => m.cleanupClaim?.commandId === commandId);
          if (!member) continue;
          check(member.cleanupClaim.requestDigest === requestDigest && member.id === cmd.id, 'command_conflict');
          item = batch;
          replayed = true;
          if (needsCleanup(member) && !member.cleanupClaim.publicationOnly) {
            retryCleanup = cleanup.prepare(scope, item, member);
          }
          return false;
        }
      }
      const prior = data.commands.find(row => row.type === type && row.commandId === commandId);
      if (prior) {
        check(prior.requestDigest === requestDigest, 'command_conflict');
        item = batchOf(data, prior.batchId);
        check(item, 'ledger_corrupt');
        replayed = true;
        // A lost response may replay a durable Stop while this process still
        // owns live reviewer controllers.
        if (type === 'stop') {
          check(item.id === cmd.id, 'ledger_corrupt');
          stopFlight = checkStopOwner();
        }
        return false;
      }

      if (type === 'delegate' || type === 'followup') {
        check(typeof dispatch === 'function', 'dispatch_unavailable');
        if (type === 'followup') {
          const { member } = priorMember(data, cmd.id);
          if (member.role) check(roleCurrent?.(member) === true, 'profile_changed');
        }
        ({ item, requests } = reserve(data, cmd, requestDigest));
      } else if (type === 'cleanup') {
        const { batch, member } = priorMember(data, cmd.id);
        item = batch;
        check(!cmd.revision || item.revision === cmd.revision, 'conflict');
        const recovery = cleanup.recovery(scope, batch, member);
        if (recovery) settle(data, item, member.id, recovery.result, false, recovery.reason, true);
        retryCleanup = cleanup.prepare(scope, item, member, !!recovery);
        check(!member.cleanupClaim, 'conflict');
        member.cleanupClaim = { commandId, requestDigest, revision: cmd.revision };
        if (!retryCleanup) member.cleanupClaim.publicationOnly = true;
        return true;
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
          const flight = checkStopOwner();
          // A sibling may settle while the user presses Stop. Membership is
          // immutable, so the same batch can still cancel its remaining work.
          check(!cmd.revision || item.revision === cmd.revision ||
            cmd.revision < item.revision && !item.stopRequested && item.members.some(pending), 'conflict');
          check(!['sending', 'accepted', 'unknown'].includes(receipt.state), 'already_claimed');
          check(item.members.some(pending) || !item.members.some(complete), 'conflict');
          if (cmd.memberId) {
            const member = item.members.find(m => m.id === cmd.memberId);
            check(member && pending(member) && !member.stopRequested && !item.stopRequested &&
              flight?.controllers.has(member.id) && !flight.releasing.has(member.id), 'conflict');
            member.stopRequested = true;
            item.autoReturn = false;
          } else {
            item.stopRequested = true;
            delete receipt.reason;
            receipt.state = 'withheld';
          }
          item.revision++;
          stopFlight = flight;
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
      if (stopFlight && activeBatches.get(item.id) === stopFlight && ownsFlight(stopFlight) && same(stopFlight.scope, scope)) {
        for (const [id, controller] of stopFlight.controllers) {
          if ((!cmd.memberId || id === cmd.memberId) && !stopFlight.releasing.has(id)) controller.abort();
        }
      }
    }

    if (retryCleanup) await retryCleanup(requireBinding);
    if (requests) await dispatchBatch(scope, item, requests, cmd.material);
    if (text) await send(scope, item, text);
    // Completion belongs to the original branch even if it left the screen.
    // Suppress the response to a stale caller, without erasing the evidence.
    requireBinding();
    const data = ledger.read(scope);
    const latest = batchOf(data, item.id);
    check(latest, 'ledger_corrupt');
    requireBinding();
    // Keep command responses reference-only, including for a competing tool.
    // The winner's only path for the body is the injected delivery adapter.
    return { ok: true, replayed, item: itemView(scope, latest, false, availability(data)) };
  }

  return { read, act, activeStops, stopInFlight };
}
