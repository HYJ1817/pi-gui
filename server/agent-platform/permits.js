import { isDeepStrictEqual as same } from 'node:util';
import { check, digest } from './journal.js';

// Short-lived user permission for one selected reviewer. Never reconstructed
// from the transcript or from a project file, never inherited on restart.
export function createReviewPermits({ createHook, commandOf, requestId, now = Date.now }) {
  const sessions = new Map();
  function attach(context, adapter) {
    const id = context.owner.conversationId;
    const session = { context, adapter, issued: new Set() };
    sessions.set(id, session);
    return {
      observe(event) {
        if (event.type !== 'tool_execution_end' && event.type !== 'agent_settled') return;
        const pending = session.pending;
        if (pending && !pending.claimed) return pending.hook.observe(event).catch(() => {}).finally(() => {
          if (pending.claimed) pending.close();
        });
      },
      dispose() {
        session.pending?.close();
        if (sessions.get(id) === session) sessions.delete(id);
      },
    };
  }
  function available(owner) {
    const session = sessions.get(owner.conversationId);
    return !!session && session.context.isCurrent() && same(session.context.getOwner(), owner)
      && session.adapter.getState()?.state === 'ready';
  }
  // This is a projection of the existing grant, never a capability check.
  // In particular, do not call valid(): it can run profile qualification.
  function peek(owner) {
    const session = sessions.get(owner.conversationId);
    const pending = session?.pending;
    if (!pending || pending.claimed || !same(pending.owner, owner) || !available(owner) ||
        session.adapter.getState().bridgeRun !== pending.bridgeRun || now() >= pending.receipt.expiresAt) return null;
    const { requestId, expiresAt } = pending.receipt;
    const summary = { requestId, expiresAt, target: pending.target, model: pending.model };
    if (pending.onBranch?.() !== true) summary.branchChanged = true;
    return summary;
  }
  function revoke(owner, id) {
    check(requestId(id) && available(owner), 'stale_parent');
    const pending = sessions.get(owner.conversationId).pending;
    check(pending?.id === id && !pending.claimed && same(pending.owner, owner), 'not_found');
    pending.close();
    return { ok: true };
  }
  function permit({ parent, owner, params, material, current, onBranch, verify, service, profiles }) {
    const { commandId: id, members } = params;
    check(requestId(id) && Array.isArray(members) && members.length === 1);
    const cmd = commandOf({ type: 'delegate', commandId: id, members, material });
    const member = cmd.members[0];
    check(profiles.some(p => p.id === member.target && p.viaPi && p.available &&
      p.models.some(m => m.id === member.model)), 'qualification_required');
    check(available(owner) && current(), 'stale_parent');
    const session = sessions.get(owner.conversationId);
    const { adapter } = session, bridgeRun = adapter.getState().bridgeRun;
    const prior = session.pending, fingerprint = digest([parent, cmd]);
    if (prior && !prior.valid()) prior.close();
    if (session.pending) {
      check(!prior.claimed && prior.id === id && prior.fingerprint === fingerprint, 'conflict');
      return prior.receipt;
    }
    // Late duplicate HTTP requests must not rearm a revoked or expired ID.
    check(!session.issued.has(id) && !service.read(parent).items.some(row => row.commandId === id), 'command_conflict');
    check(session.issued.size < 4096, 'capacity');
    const expiresAt = now() + 300000;
    const receipt = Object.freeze({ ok: true, requestId: id, expiresAt });
    const grant = Object.freeze({ requestId: id, ...member, materialDigest: material.digest });
    const valid = () => session.pending?.hook === hook && now() < expiresAt &&
      available(owner) && adapter.getState().bridgeRun === bridgeRun && current();
    function close() {
      clearTimeout(timer);
      hook.revoke();
      if (session.pending?.hook === hook) delete session.pending;
    }
    const hook = createHook({ scope: parent, bridgeRun, isCurrent: valid,
      read: type => type === 'get_state' ? adapter.readBranchState()
        : adapter.readInitialEntries({ maxResponseBytes: 24 * 1024 * 1024 }),
      resolveGrant: (_, key) => key === id ? grant : null,
      authorize: (_, witness, approved) => witness.requestId === id && same(approved, grant) && valid(),
      verifyMaterial: verify,
      act(scope, command) {
        check(valid() && !session.pending.claimed && same(scope, parent) &&
          digest([scope, command]) === fingerprint, 'stale_parent');
        // Claim synchronously. The ledger owns all subsequent stop and replay
        // decisions. Retirement prevents another tool event claiming the grant.
        session.pending.claimed = true;
        return service.act(scope, command);
      },
    });
    const timer = setTimeout(close, 300000);
    timer.unref();
    session.issued.add(id);
    session.pending = { id, hook, valid, close, fingerprint, receipt, claimed: false,
      owner: { ...owner }, bridgeRun, onBranch, target: member.target, model: member.model };
    return receipt;
  }
  return { attach, available, permit, peek, revoke };
}
