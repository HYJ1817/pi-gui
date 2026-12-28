/* Reconnect/reload only reads captured owners. Replayed approvals are reconciled
 * against backend pending state; no response, Stop, resume or prompt is sent. */
import { hasRuntimeStartupGap, isRuntimeCompacting } from './runtime-store.js';

import { recoveryRead } from './recovery-read.js';

export function createRuntimeRecovery({ readSnapshot, read, seed, store, observe, executionCursor = () => null,
  executionReplay = () => {}, changed = () => {}, failed = () => {}, readTimeoutMs = 8000, roundTimeoutMs = 20000 }) {
  /* A reconnect is a new authority boundary.  Calls belonging to different
   * EventSource generations must not share a snapshot promise, otherwise an
   * older read can report success to the new connection and keep it blocked. */
  let activeGeneration = 0;
  let pending = null, latest = null;
  let activeInvalidated = false;
  const reads = new Map();
  // A sibling can fail for several retries. Keep only a witness to an
  // installed native body, never a successful transport/approval decision.
  let retryCuts = new WeakMap();
  const same = (a, b) => a && b && Object.keys(a).every(key => a[key] === b[key]) && Object.keys(b).every(key => a[key] === b[key]);
  const generationActive = generation => generation === activeGeneration && !activeInvalidated;
  const validGeneration = generation => Number.isSafeInteger(generation) && generation >= 0;
  const cleanupOnly = record => record?.item?.lifecycle === 'disposing';
  function retire(entry, reason) {
    if (reads.get(entry.record) === entry) reads.delete(entry.record);
    entry.controller?.abort(reason);
  }
  function endRound(round, reason) {
    if (!round || pending !== round) return;
    pending = null;
    clearTimeout(round.timer);
    round.reason = reason;
    round.controller?.abort(reason);
    for (const entry of reads.values()) {
      if (entry.round === round) retire(entry, reason);
    }
  }
  function changeGeneration(generation, invalidated) {
    activeGeneration = generation;
    activeInvalidated = invalidated;
    retryCuts = new WeakMap();
    endRound(pending, 'disconnected');
    for (const entry of reads.values()) retire(entry, 'disconnected');
  }
  function currentRound(round) {
    if (pending !== round || !generationActive(round.generation)) return false;
    if (performance.now() >= round.deadline) endRound(round, 'round_timeout');
    return pending === round;
  }
  function currentRead(entry) {
    const { record, owner, generation, backend, round } = entry;
    return reads.get(record) === entry && generationActive(generation) && (!round || currentRound(round))
      && store.backendEpoch?.() === backend && store.get(owner.conversationId) === record && same(record.owner, owner);
  }
  async function request(entry, body) {
    if (!currentRead(entry)) throw new Error('stale');
    const controller = entry.controller = new AbortController();
    const result = await recoveryRead(controller, readTimeoutMs, signal => read(body, { signal }));
    if (!currentRead(entry) || result?.aborted || result?.cancelled) throw new Error('cancelled');
    return result;
  }
  function restore(record, generation, round = null) {
    /* A Registry that failed disposal deliberately keeps its owner and emits a
     * disposing row so the user can retry cleanup. Its action/event endpoint
     * is stale by contract while resources are being retired. Treat that row
     * as an observed cleanup state and leave it in the store. It must not make
     * a healthy sibling fail the whole reconnect. */
    if (cleanupOnly(record)) return Promise.resolve(true);
    const owner = { ...record.owner };
    const existing = reads.get(record);
    if (existing && currentRead(existing)) {
      // Joining an independent read does not restart its request deadline.
      if (round) existing.round = round;
      return existing.promise;
    }
    if (existing) retire(existing, 'stale');
    const entry = { record, generation, owner, backend: store.backendEpoch?.(), round };
    reads.set(record, entry);
    entry.promise = Promise.resolve().then(async () => {
      if (!currentRead(entry)) return false;
      const cursor = record.cursor, revision = record.item.revision;
      const branchEpoch = record.item.execution?.branchEpoch;
      const requiresHistory = () => record.needsNativeHistory || hasRuntimeStartupGap(record);
      const wasMissingHistory = requiresHistory();
      const canRetryFreshCut = () => currentRead(entry) && wasMissingHistory && requiresHistory()
        && store.get(owner.conversationId) === record && same(record.owner, owner) && record.cursor === cursor
        && record.item.execution?.branchEpoch === branchEpoch && record.item.revision !== revision
        && record.item.lifecycle === 'ready' && record.item.activity === 'idle'
        && !record.approvals.length && !record.pendingEdit;
      const firstRead = await readHistoryCut(entry);
      // Focus and native title confirmation can advance the item revision while
      // an idle history cut is in flight. A rejected cut due only to that
      // metadata revision is equally eligible for one fresh authoritative cut.
      if (canRetryFreshCut()) return readHistoryCut(entry);
      return firstRead;
    }).catch(reason => {
      if (reason === 'read_timeout' && entry.round) entry.round.readTimeout = true;
      return false;
    }).finally(() => {
      if (reads.get(record) === entry) reads.delete(record);
    });
    return entry.promise;
  }
  async function readHistoryCut(entry) {
    if (!currentRead(entry)) return false;
    const { record, owner } = entry;
    const cuts = entry.round ? retryCuts : null;
    const cut = cuts?.get(record);
    cuts?.delete(record); // Failure or a newly pending approval consumes the proof.
    const fresh = record.cursor === 0 || record.needsNativeHistory;
    const id = owner.conversationId;
    if (!same(store.get(id)?.owner, owner)) return false;
    const readers = store.captureHistoryReaders?.(record);
    const p5Cursor = executionCursor(owner);
    const result = await request(entry, { action: 'events', owner, cursor: p5Cursor === null ? record.cursor : Math.min(record.cursor, p5Cursor) });
    if (!currentRead(entry) || !result?.ok || !same(store.get(id)?.owner, owner) || !same(result.owner, owner)) return false;
    for (const frame of result.events || []) {
      if (!currentRead(entry)) return false;
      observe(frame);
    }
    if (!currentRead(entry) || !same(store.get(id)?.owner, owner)) return false;
    try { executionReplay(result); } catch { /* observation only */ }
    if (!currentRead(entry) || !store.reconcileApprovals(owner, result.approvals, result.cursor)) return false;
    // If the bounded event ring missed body chunks, use Pi's native messages.
    // Cursor equality refuses a history response overtaken by newer streaming.
    const current = store.get(id);
    if (!currentRead(entry) || !current || !same(current.owner, owner)) return false;
    // A reserved runtime can replay owner-scoped events, but its native
    // session is not yet known. Leave hydration pending until binding.
    if (owner.sessionId && (fresh || result.historyRequired || current.truncated)) {
      const cursor = current.cursor;
      const branchEpoch = current.item.execution?.branchEpoch;
      if (Number.isSafeInteger(branchEpoch)) {
        const serverCursor = result.cursor;
        const expected = { owner, cursor, serverCursor, branchEpoch, revision: current.item.revision,
          idleItem: Array.isArray(result.approvals) && !result.approvals.length ? result.item : null };
        if (store.canRecoverExecutionHistory(current, expected)) {
          // A fresh events response must prove *the same* idle owner and cut.
          // Any event, approval, revision, branch, gap or replacement invalidates
          // reuse, as does an independent recover.one or transport generation.
          const item = expected.idleItem;
          const unchanged = () => cuts && same(item?.owner, owner) && item.lifecycle === 'ready' && item.activity === 'idle'
            && !item.stop?.pending && !item.compacting && !isRuntimeCompacting(current)
            && Number.isSafeInteger(expected.revision) && item.revision === expected.revision
            && item.execution?.branchEpoch === branchEpoch && item.eventSequence === serverCursor
            && current.item.eventSequence === serverCursor && current.cursor === serverCursor
            && Array.isArray(result.events) && !result.events.length
            && !current.needsNativeHistory && !hasRuntimeStartupGap(current);
          if (cut && current.recoveredExecution === cut.installed && same(cut.owner, owner)
              && cut.cursor === cursor && cut.branchEpoch === branchEpoch
              && cut.revision === expected.revision && unchanged()) {
            cuts.set(current, cut);
            changed();
            return true;
          }
          const history = await request(entry, { action: 'execution-history', owner });
          if (!currentRead(entry)) return false;
          let recovered = store.recoverExecutionHistory(current, expected, history, readers);
          if (recovered && current.recoveredExecution && unchanged()) {
            cuts.set(current, { owner, cursor: serverCursor, branchEpoch, revision: expected.revision,
              installed: current.recoveredExecution });
          }
          if (!recovered && store.canRecoverExecutionHistory(current, expected)) {
            const legacy = await request(entry, { action: 'read', owner, command: { type: 'get_messages' } });
            if (currentRead(entry) && legacy?.ok && Array.isArray(legacy.data?.messages) && store.canRecoverExecutionHistory(current, expected)) {
              // get_messages has no cursor of its own. Recheck the authoritative
              // cut before using the legacy body so in-flight work cannot be replaced.
              const confirmed = await request(entry, { action: 'events', owner, cursor: serverCursor });
              if (currentRead(entry) && confirmed?.ok && same(confirmed.owner, owner) && confirmed.cursor === serverCursor
                  && confirmed.item?.execution?.branchEpoch === branchEpoch
                  && confirmed.item.lifecycle === 'ready' && confirmed.item.activity === 'idle'
                  && Array.isArray(confirmed.approvals) && !confirmed.approvals.length) {
                recovered = store.recoverLegacyExecutionHistory(current, { ...expected, idleItem: confirmed.item }, legacy.data.messages);
              }
            }
          }
          if (!recovered) return false;
        }
      } else {
        const history = await request(entry, { action: 'read', owner, command: { type: 'get_messages' } });
        if (!currentRead(entry)) return false;
        if (!history?.ok || !Array.isArray(history.data?.messages)
          || !store.history(id, history.data.messages, owner, cursor)) return false;
      }
    }
    if (!currentRead(entry)) return false;
    changed();
    return true;
  }
  async function run(round) {
    const backend = store.backendEpoch?.();
    const snapshot = await recoveryRead(round.controller, readTimeoutMs, signal => readSnapshot({ signal }));
    if (!currentRound(round) || store.backendEpoch?.() !== backend) return false;
    if (snapshot?.ok === false || snapshot?.aborted || !Array.isArray(snapshot?.items)) {
      if (snapshot?.code === 'registry_unavailable') round.reason = snapshot.code;
      return false;
    }
    if (seed(snapshot) === false || !currentRound(round)) return false;
    const epoch = store.backendEpoch?.();
    const participants = store.values().filter(record => record.owner)
      .map(record => ({ record, owner: { ...record.owner } }));
    const results = await Promise.allSettled(participants.map(({ record }) => restore(record, round.generation, round)));
    // A finished sibling can be rebuilt while the rest are still pending.
    return currentRound(round) && epoch === store.backendEpoch?.()
      && results.every(result => result.status === 'fulfilled' && result.value === true)
      && participants.every(({ record, owner }) => store.get(owner.conversationId) === record && same(record.owner, owner));
  }
  function recover(generation = activeGeneration) {
    if (!validGeneration(generation) || generation < activeGeneration
      || generation === activeGeneration && activeInvalidated) return Promise.resolve(false);
    if (generation > activeGeneration) changeGeneration(generation, false);
    if (pending) return pending.promise;
    const round = latest = pending = { generation, controller: new AbortController(), deadline: performance.now() + roundTimeoutMs };
    round.timer = setTimeout(() => endRound(round, 'round_timeout'), roundTimeoutMs);
    round.promise = run(round).catch(reason => {
      if (reason === 'read_timeout') round.readTimeout = true;
      return false;
    }).then(ok => {
      clearTimeout(round.timer);
      if (!generationActive(generation) || latest !== round) return false;
      const accepted = ok && currentRound(round);
      if (pending === round) pending = null;
      if (accepted) retryCuts = new WeakMap();
      else {
        if (round.readTimeout) round.reason ||= 'read_timeout';
        try { failed(round.reason); } catch { /* presentation only */ }
      }
      return accepted;
    });
    return round.promise;
  }
  recover.failure = () => latest?.reason;
  recover.cancel = () => endRound(pending, 'cancelled');
  recover.invalidate = (generation = activeGeneration) => {
    if (!validGeneration(generation)) return false;
    if (generation >= activeGeneration) changeGeneration(generation, true);
    return true;
  };
  recover.one = async (id, owner) => {
    const record = store.get(id);
    if (record && same(record.owner, owner) && generationActive(activeGeneration)) {
      return restore(record, activeGeneration);
    }
    return false;
  };
  return recover;
}
