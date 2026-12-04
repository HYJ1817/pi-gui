/* Reconnect/reload only reads captured owners. Replayed approvals are reconciled
 * against backend pending state; no response, Stop, resume or prompt is sent. */
import { hasRuntimeStartupGap } from './runtime-store.js';

export function createRuntimeRecovery({ readSnapshot, read, seed, store, observe, executionCursor = () => null,
  executionReplay = () => {}, changed = () => {}, failed = () => {} }) {
  let pending = null;
  const reads = new WeakMap();
  const same = (a, b) => a && b && Object.keys(a).every(key => a[key] === b[key]) && Object.keys(b).every(key => a[key] === b[key]);
  function restore(record) {
    const owner = { ...record.owner };
    const existing = reads.get(record);
    if (same(existing?.owner, owner)) return existing.promise;
    const promise = Promise.resolve().then(async () => {
      const cursor = record.cursor, revision = record.item.revision;
      const branchEpoch = record.item.execution?.branchEpoch;
      const requiresHistory = () => record.needsNativeHistory || hasRuntimeStartupGap(record);
      const wasMissingHistory = requiresHistory();
      await readHistoryCut(record, owner);
      // Focus and native title confirmation can advance the item revision while
      // an idle history cut is in flight. Acquire one fresh cut with all guards.
      if (wasMissingHistory && requiresHistory() && store.get(owner.conversationId) === record
        && same(record.owner, owner) && record.cursor === cursor
        && record.item.execution?.branchEpoch === branchEpoch && record.item.revision !== revision
        && record.item.lifecycle === 'ready' && record.item.activity === 'idle'
        && !record.approvals.length && !record.pendingEdit) await readHistoryCut(record, owner);
    }).finally(() => {
      if (reads.get(record)?.promise === promise) reads.delete(record);
    });
    reads.set(record, { owner, promise });
    return promise;
  }
  async function readHistoryCut(record, owner) {
    const fresh = record.cursor === 0 || record.needsNativeHistory;
    const id = owner.conversationId;
    if (!same(store.get(id)?.owner, owner)) return;
    const p5Cursor = executionCursor(owner);
    const result = await read({ action: 'events', owner, cursor: p5Cursor === null ? record.cursor : Math.min(record.cursor, p5Cursor) });
    if (!result?.ok || !same(store.get(id)?.owner, owner) || !same(result.owner, owner)) return;
    for (const frame of result.events || []) observe(frame);
    if (!same(store.get(id)?.owner, owner)) return;
    try { executionReplay(result); } catch { /* observation only */ }
    store.reconcileApprovals(owner, result.approvals, result.cursor);
    // If the bounded event ring missed body chunks, use Pi's native messages.
    // Cursor equality refuses a history response overtaken by newer streaming.
    const current = store.get(id);
    if (!current || !same(current.owner, owner)) return;
    if (fresh || result.historyRequired || current?.truncated) {
      const cursor = current.cursor;
      const branchEpoch = current.item.execution?.branchEpoch;
      if (Number.isSafeInteger(branchEpoch) && owner.sessionId) {
        const serverCursor = result.cursor;
        const expected = { owner, cursor, serverCursor, branchEpoch, revision: current.item.revision,
          idleItem: Array.isArray(result.approvals) && !result.approvals.length ? result.item : null };
        if (store.canRecoverExecutionHistory(current, expected)) {
          const history = await read({ action: 'execution-history', owner });
          if (!store.recoverExecutionHistory(current, expected, history) && store.canRecoverExecutionHistory(current, expected)) {
            const legacy = await read({ action: 'read', owner, command: { type: 'get_messages' } });
            if (legacy?.ok && Array.isArray(legacy.data?.messages) && store.canRecoverExecutionHistory(current, expected)) {
              // get_messages has no cursor of its own. Recheck the authoritative
              // cut before using the legacy body so in-flight work cannot be replaced.
              const confirmed = await read({ action: 'events', owner, cursor: serverCursor });
              if (confirmed?.ok && same(confirmed.owner, owner) && confirmed.cursor === serverCursor
                  && confirmed.item?.execution?.branchEpoch === branchEpoch
                  && confirmed.item.lifecycle === 'ready' && confirmed.item.activity === 'idle'
                  && Array.isArray(confirmed.approvals) && !confirmed.approvals.length) {
                store.recoverLegacyExecutionHistory(current, { ...expected, idleItem: confirmed.item }, legacy.data.messages);
              }
            }
          }
        }
      } else {
        const history = await read({ action: 'read', owner, command: { type: 'get_messages' } });
        if (history?.ok && Array.isArray(history.data?.messages)) store.history(id, history.data.messages, owner, cursor);
      }
    }
    changed();
  }
  const recover = () => {
    if (pending) return pending;
    pending = (async () => {
      const snapshot = await readSnapshot();
      if (snapshot?.ok === false || !Array.isArray(snapshot?.items)) return;
      seed(snapshot);
      const results = await Promise.allSettled(store.values().filter(record => record.owner).map(restore));
      if (results.some(result => result.status === 'rejected')) failed();
    })().catch(failed).finally(() => { pending = null; });
    return pending;
  };
  recover.one = async (id, owner) => {
    const record = store.get(id);
    if (record && same(record.owner, owner)) await restore(record);
  };
  return recover;
}
