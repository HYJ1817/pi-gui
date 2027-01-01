import { isDeepStrictEqual as same } from 'node:util';
import { check } from './contract.js';

// A ledger instance lives for one host. Reopening the same files in a
// different host never grants access to a driver or its workspace.
const hosts = new WeakMap();

export function needsCleanup(member) {
  // A v1 failure has no recoverable release or validated answer.
  return member.cleanupPending === true || member.reason === 'cleanup_pending' && !member.cleanupConfirmed;
}

export function confirmCleanup(member) {
  delete member.cleanupPending;
  member.cleanupConfirmed = true;
}

export function cleanupControls(ledger, binding, current) {
  if (!hosts.has(ledger)) hosts.set(ledger, new Map());
  const handles = hosts.get(ledger);

  function retain(scope, batch, member, retry, retryable, settlement) {
    check((retry === null || typeof retry === 'function') && !handles.has(member.id), 'conflict');
    handles.set(member.id, { scope, binding, batchId: batch.id, commandId: member.commandId, retry, retryable, settlement });
  }

  function owned(scope, batch, member) {
    const entry = handles.get(member.id);
    if (entry && entry.batchId === batch.id && entry.commandId === member.commandId &&
        same(scope, entry.scope) && same(binding, entry.binding)) return entry;
  }

  function recovery(scope, batch, member) {
    if (member.status === 'dispatching') return owned(scope, batch, member)?.settlement;
  }

  function describe(scope, batch, member, running) {
    const claim = member.cleanupClaim;
    delete member.cleanupClaim;
    const entry = owned(scope, batch, member);
    if (!needsCleanup(member)) {
      // A lost acknowledgement can leave an already confirmed handle.
      if (entry && member.cleanupConfirmed) handles.delete(member.id);
      return;
    }
    member.cleanupPending = true;
    member.cleanupRetryable = !!entry && !entry.busy && entry.retryable?.() !== false;
    if (member.cleanupRetryable && claim) {
      member.cleanupRequest = { commandId: claim.commandId, revision: claim.revision };
    }
    if (!member.cleanupRetryable) {
      member.cleanupReason = running || entry?.busy ? 'cleanup_in_progress' : 'cleanup_unconfirmed';
      if (entry && !entry.busy && !member.settlementPending) handles.delete(member.id);
    }
  }

  // Publish only against the original reservation. A successful release
  // followed by a failed write leaves a publication-only retry (null).
  function confirm(scope, batch, member) {
    const entry = owned(scope, batch, member);
    try {
      ledger.update(scope, data => {
        const row = data.items.find(item => item.id === batch.id);
        const saved = row?.members.find(m => m.id === member.id);
        check(saved?.commandId === member.commandId && needsCleanup(saved), 'conflict');
        confirmCleanup(saved);
        if (!current(scope)) row.autoReturn = false;
        row.revision++;
        return true;
      });
      if (entry) handles.delete(member.id);
    } catch (error) {
      if (!entry) retain(scope, batch, member, null);
      throw error;
    }
  }

  function prepare(scope, batch, member, publishing = false) {
    const entry = owned(scope, batch, member);
    check(needsCleanup(member) && entry, 'not_found');
    check(!entry.busy, 'conflict');
    // A terminal unknown close cannot be retried. We can still persist
    // a validated answer and leave the original reservation fenced.
    if (entry.retryable?.() === false) {
      check(publishing && entry.settlement, 'not_found');
      return null;
    }
    return async requireBinding => {
      requireBinding();
      check(owned(scope, batch, member) === entry && !entry.busy && entry.retryable?.() !== false, 'conflict');
      entry.busy = true;
      try {
        if (entry.retry) {
          try { await entry.retry(); }
          catch { check(false, 'cleanup_pending'); }
          // A failed ledger acknowledgement can only retry publication.
          // Do not touch the released instance or any replacement.
          entry.retry = null;
        }
        confirm(scope, batch, member);
      } finally { entry.busy = false; }
    };
  }

  return { retain, describe, prepare, confirm, recovery };
}
