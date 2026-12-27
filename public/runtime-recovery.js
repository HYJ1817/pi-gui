/* Reconnect/reload only reads captured owners. Replayed approvals are reconciled
 * against backend pending state; no response, Stop, resume or prompt is sent. */
import { hasRuntimeStartupGap, isRuntimeCompacting } from './runtime-store.js';

export function createRuntimeRecovery({ readSnapshot, read, seed, store, observe, executionCursor = () => null,
  executionReplay = () => {}, changed = () => {}, failed = () => {} }) {
  /* A reconnect is a new authority boundary.  Calls belonging to different
   * EventSource generations must not share a snapshot promise, otherwise an
   * older read can report success to the new connection and keep it blocked. */
  let activeGeneration = 0;
  const pending = new Map();
  let activeInvalidated = false;
  const reads = new WeakMap();
  // A sibling can fail for several retries. Keep only a witness to an
  // installed native body, never a successful transport/approval decision.
  let retryCuts = new WeakMap();
  const same = (a, b) => a && b && Object.keys(a).every(key => a[key] === b[key]) && Object.keys(b).every(key => a[key] === b[key]);
  const generationActive = generation => generation === activeGeneration && !activeInvalidated;
  const validGeneration = generation => Number.isSafeInteger(generation) && generation >= 0;
  const cleanupOnly = record => record?.item?.lifecycle === 'disposing';
  const notifyFailure = (generation, code) => {
    if (!generationActive(generation)) return;
    try { failed(code); } catch { /* recovery status must remain a settled false result */ }
  };
  function restore(record, generation, cuts = null) {
    /* A Registry that failed disposal deliberately keeps its owner and emits a
     * disposing row so the user can retry cleanup. Its action/event endpoint
     * is stale by contract while resources are being retired. Treat that row
     * as an observed cleanup state and leave it in the store. It must not make
     * a healthy sibling fail the whole reconnect. */
    if (cleanupOnly(record)) return Promise.resolve(true);
    const owner = { ...record.owner };
    let byGeneration = reads.get(record);
    if (!byGeneration) { byGeneration = new Map(); reads.set(record, byGeneration); }
    const existing = byGeneration.get(generation);
    if (same(existing?.owner, owner)) return existing.promise;
    const promise = Promise.resolve().then(async () => {
      if (!generationActive(generation)) return false;
      const cursor = record.cursor, revision = record.item.revision;
      const branchEpoch = record.item.execution?.branchEpoch;
      const requiresHistory = () => record.needsNativeHistory || hasRuntimeStartupGap(record);
      const wasMissingHistory = requiresHistory();
      const canRetryFreshCut = () => generationActive(generation) && wasMissingHistory && requiresHistory()
        && store.get(owner.conversationId) === record && same(record.owner, owner) && record.cursor === cursor
        && record.item.execution?.branchEpoch === branchEpoch && record.item.revision !== revision
        && record.item.lifecycle === 'ready' && record.item.activity === 'idle'
        && !record.approvals.length && !record.pendingEdit;
      const firstRead = await readHistoryCut(record, owner, generation, cuts);
      // Focus and native title confirmation can advance the item revision while
      // an idle history cut is in flight. A rejected cut due only to that
      // metadata revision is equally eligible for one fresh authoritative cut.
      if (canRetryFreshCut()) return readHistoryCut(record, owner, generation, cuts);
      return firstRead;
    }).finally(() => {
      if (reads.get(record)?.get(generation)?.promise === promise) {
        byGeneration.delete(generation);
        if (!byGeneration.size) reads.delete(record);
      }
    });
    byGeneration.set(generation, { owner, promise });
    return promise;
  }
  async function readHistoryCut(record, owner, generation, cuts) {
    if (!generationActive(generation)) return false;
    const cut = cuts?.get(record);
    cuts?.delete(record); // Failure or a newly pending approval consumes the proof.
    const fresh = record.cursor === 0 || record.needsNativeHistory;
    const id = owner.conversationId;
    if (!same(store.get(id)?.owner, owner)) return false;
    const readers = store.captureHistoryReaders?.(record);
    const p5Cursor = executionCursor(owner);
    const result = await read({ action: 'events', owner, cursor: p5Cursor === null ? record.cursor : Math.min(record.cursor, p5Cursor) });
    if (!generationActive(generation) || !result?.ok || !same(store.get(id)?.owner, owner) || !same(result.owner, owner)) return false;
    for (const frame of result.events || []) observe(frame);
    if (!generationActive(generation) || !same(store.get(id)?.owner, owner)) return false;
    try { executionReplay(result); } catch { /* observation only */ }
    if (!store.reconcileApprovals(owner, result.approvals, result.cursor)) return false;
    // If the bounded event ring missed body chunks, use Pi's native messages.
    // Cursor equality refuses a history response overtaken by newer streaming.
    const current = store.get(id);
    if (!generationActive(generation) || !current || !same(current.owner, owner)) return false;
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
          const history = await read({ action: 'execution-history', owner });
          if (!generationActive(generation)) return false;
          let recovered = store.recoverExecutionHistory(current, expected, history, readers);
          if (recovered && current.recoveredExecution && unchanged()) {
            cuts.set(current, { owner, cursor: serverCursor, branchEpoch, revision: expected.revision,
              installed: current.recoveredExecution });
          }
          if (!recovered && store.canRecoverExecutionHistory(current, expected)) {
            const legacy = await read({ action: 'read', owner, command: { type: 'get_messages' } });
            if (generationActive(generation) && legacy?.ok && Array.isArray(legacy.data?.messages) && store.canRecoverExecutionHistory(current, expected)) {
              // get_messages has no cursor of its own. Recheck the authoritative
              // cut before using the legacy body so in-flight work cannot be replaced.
              const confirmed = await read({ action: 'events', owner, cursor: serverCursor });
              if (generationActive(generation) && confirmed?.ok && same(confirmed.owner, owner) && confirmed.cursor === serverCursor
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
        const history = await read({ action: 'read', owner, command: { type: 'get_messages' } });
        if (!generationActive(generation)) return false;
        if (!history?.ok || !Array.isArray(history.data?.messages)
          || !store.history(id, history.data.messages, owner, cursor)) return false;
      }
    }
    if (!generationActive(generation)) return false;
    changed();
    return true;
  }
  const recover = (generation = undefined) => {
    /* Undefined preserves the historical same-generation dedupe used by
     * background hydration. EventSource callers pass an explicit epoch. */
    if (generation === undefined) generation = activeGeneration;
    if (!validGeneration(generation)
      || generation < activeGeneration || generation === activeGeneration && activeInvalidated) return Promise.resolve(false);
    if (generation > activeGeneration) { activeGeneration = generation; activeInvalidated = false; retryCuts = new WeakMap(); }
    if (pending.has(generation)) return pending.get(generation);
    const promise = (async () => {
      let snapshot;
      try { snapshot = await readSnapshot(); } catch {
        notifyFailure(generation); return false;
      }
      if (!generationActive(generation)) return false;
      if (snapshot?.ok === false || !Array.isArray(snapshot?.items)) {
        notifyFailure(generation, snapshot?.code === 'registry_unavailable' ? snapshot.code : undefined);
        return false;
      }
      /* seed is the authority gate. A rejected/stale snapshot must not turn
       * recovery green or let its old records proceed to hydration. */
      try {
        if (seed(snapshot) === false) { notifyFailure(generation); return false; }
      } catch {
        notifyFailure(generation); return false;
      }
      const results = await Promise.allSettled(store.values().filter(record => record.owner).map(record => restore(record, generation, retryCuts)));
      if (results.some(result => result.status === 'rejected' || result.value !== true)) {
        notifyFailure(generation); return false;
      }
      if (generationActive(generation)) retryCuts = new WeakMap();
      return generationActive(generation);
    })().catch(() => { notifyFailure(generation); return false; });
    pending.set(generation, promise);
    void promise.then(() => {
      if (pending.get(generation) === promise) pending.delete(generation);
    }, () => {
      if (pending.get(generation) === promise) pending.delete(generation);
    });
    return promise;
  };
  recover.invalidate = (generation = activeGeneration) => {
    if (!validGeneration(generation)) return false;
    if (generation >= activeGeneration) {
      if (generation > activeGeneration) activeGeneration = generation;
      activeInvalidated = true;
      retryCuts = new WeakMap();
      pending.delete(generation);
    }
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
