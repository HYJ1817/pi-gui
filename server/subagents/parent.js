import { randomUUID } from 'node:crypto';
import { createSubagentBridge } from './bridge.js';
import { activePath } from '../session-edit-target.js';

const fail = code => { throw Object.assign(Error('Native task parent unavailable.'), { code }); };

// This object belongs to one RPC launch owner, not UI focus. Only backend
// callbacks can capture a witness or create a scope; wire JSON cannot recreate it.
export function createSubagentParent({ launch, kind, conversationId = null, workspace = null, capture,
  isCurrent, read, readPersisted, getToolGuard, engine, supported, getBranchEpoch } = {}) {
  const scopes = new Map(), retained = new Map(), cleanupByScope = new Map(), stopping = new Set(), owned = new WeakSet();
  let active = null, paused = null, disposed = false;
  function valid(scope, native = scope?.nativeSessionId) {
    const record = scopes.get(scope);
    return !disposed && record && record === active && !record.closed
      && record.scope.nativeSessionId === native && isCurrent(record.witness) === true;
  }
  function checked(scope) {
    if (!valid(scope)) fail('stale_scope');
    return scopes.get(scope);
  }
  function captureScope(nativeSessionId) {
    if (active && valid(active.scope, nativeSessionId)) return active.scope;
    const witness = capture(nativeSessionId);
    if (!isCurrent(witness)) fail('stale_scope');
    if (active) invalidateScope(active.scope, {reason:'session_changed'});
    let anchor = null, displayScope = null;
    const scope = Object.freeze({ id: randomUUID(), nativeSessionId,
      get displayScope() { return displayScope; },
      get parentAnchor() { if (!anchor) fail('parent_anchor_unavailable'); return anchor; } });
    const record = { scope, witness, closed: false, get anchor() { return anchor; },
      setAnchor(value) {
        if (anchor) return;
        // Freeze the launch and branch here. A cleanup or delivery update
        // can be published long after the active branch has changed.
        const { backendInstance, projectId, workspaceId, workspaceEpoch, runtimeId, runtimeGeneration } = witness.owner ?? {};
        displayScope = Object.freeze({ nativeSessionId, branchEpoch: getBranchEpoch?.(),
          backendInstance, projectId, workspaceId, workspaceEpoch, runtimeId, runtimeGeneration });
        anchor = Object.freeze(value);
        owned.add(anchor);
      } };
    // A revoked scope may still own cleanup. Weak membership cannot keep a
    // completed scope alive or grant command authority to an old launch.
    owned.add(scope);
    active = record; scopes.set(scope, record);
    engine.registerParent(scope, { valid: () => valid(scope), witness,
      // Stop revokes command and delivery authority. Cleanup still requires
      // this same RPC launch, even if the same native session is reopened.
      launchCurrent: () => !disposed && isCurrent(witness) === true,
      read: type => nativeRead(scope,type), getToolGuard,
      readPersisted: () => readPersisted(scope,witness),
      check: () => checked(scope), kind, conversationId, workspace });
    return scope;
  }
  async function nativeRead(scope, type) {
    checked(scope);
    const value = await read(type);
    checked(scope);
    if (!value || value.__error) fail('native_history_unavailable');
    if (type === 'get_state' && value.sessionId !== scope.nativeSessionId) fail('stale_scope');
    return value;
  }
  function invalidateScope(scope, info = {}) {
    const record = scopes.get(scope);
    if (!record || record.closed) return;
    record.closed = true;
    if (active === record) active = null;
    // Service freeze is synchronous and precedes every cleanup await.
    retained.set(scope, record);
    scopes.delete(scope);
    const cleanup = engine.invalidateParent(scope, info);
    if (cleanup) {
      trackCleanup(scope, cleanup);
    }
  }
  function cleanupConfirmed(value) { return value?.confirmed === true; }
  function stopFollowups(scope) {
    if (typeof engine.stopConversationsConfirmed !== 'function') {
      return Promise.resolve({ confirmed: true, result: [] });
    }
    return Promise.resolve().then(() => engine.stopConversationsConfirmed(scope));
  }
  function trackCleanup(scope, cleanup) {
    const existing = cleanupByScope.get(scope);
    if (existing) return existing;
    let pending;
    pending = Promise.resolve(cleanup).then(result => {
      if (cleanupConfirmed(result)) retained.delete(scope);
      return result;
    }).finally(() => {
      if (cleanupByScope.get(scope) === pending) cleanupByScope.delete(scope);
    });
    cleanupByScope.set(scope, pending);
    stopping.add(pending);
    void pending.finally(() => stopping.delete(pending)).catch(() => {});
    return pending;
  }
  function beginCleanup(scope, stopOriginal = async () => null) {
    const existing = cleanupByScope.get(scope);
    if (existing) return existing;
    const pending = Promise.all([stopFollowups(scope), engine.service.stopScope(scope, stopOriginal)])
      .then(([followups, result]) => ({ ...result, conversations: followups.result,
        confirmed: followups.confirmed && result.confirmed === true }));
    return trackCleanup(scope, pending);
  }
  async function anchor(scope, command) {
    const record = checked(scope);
    const guard = getToolGuard();
    guard?.assertControlCall(command.toolCallId,command.tool);
    if (!guard) fail('tool_policy_unproven');
    const native = await nativeRead(scope,'get_entries');
    const branch = activePath(native.entries,native.leafId);
    if (!branch) fail('native_history_unavailable');
    const entry = branch.find(row => row.type === 'message' && row.message?.role === 'assistant'
      && row.message.content?.some?.(part => part.type === 'toolCall' && part.id === command.toolCallId && part.name === command.tool));
    const turn = entry && branch.slice(0,branch.indexOf(entry)+1).findLast(row => row.type === 'message' && row.message?.role === 'user');
    if (!entry) fail('invalid_tool_call');
    checked(scope); guard.assertControlCall(command.toolCallId,command.tool);
    record.setAnchor({kind,nativeSessionId:scope.nativeSessionId,branchId:entry.id,
      turnId:turn?.id || entry.id,...(kind === 'runtime' ? {conversationId} : {})});
    return record;
  }
  const bridge = createSubagentBridge({ launch, supported,
    captureScope, validateScope:valid, sessionFromScope:scope=>scope.nativeSessionId,
    readState:scope=>nativeRead(scope,'get_state'), readEntries:scope=>nativeRead(scope,'get_entries'),
    readPersistedEntries:scope=>{const record=checked(scope);return readPersisted(scope,record.witness);},
    resolveActivePath:activePath,
    dispatch:async(scope,command,signal)=>{
      await anchor(scope,command);
      return engine.dispatch(scope,command,{signal});
    },
    getDeliveries:(scope,options)=>engine.service.getDeliveries(scope,options),
    deliveryReceipt:(scope,receipt)=>engine.service.deliveryReceipt(scope,receipt),
    deliveryPermits:(scope,receipts)=>engine.service.deliveryPermits(scope,receipts),
    reconciliationReceipts:(scope,offset,limit)=>engine.service.reconciliationReceipts(scope,offset,limit),
    ack:async(scope,receipt)=>{
      checked(scope);
      const result=await engine.confirmReceipt(scope,receipt);
      return result.state === 'recorded';
    },
    onInvalidate:invalidateScope,
  });
  return Object.freeze({
    available:()=>bridge.available(),
    // The GUI can revisit a historical task before the first tool call (or
    // hello) on this launch. Never turn its old anchor into a new tool root.
    followupScope(nativeSessionId) {
      if (kind !== 'runtime' || disposed || paused || active && !valid(active.scope, nativeSessionId)) fail('stale_parent_scope');
      return captureScope(nativeSessionId);
    },
    restartImpact() {
      const impact = engine.service.restartImpact(owned, active?.anchor);
      if (stopping.size || retained.size || disposed) impact.unknown = true;
      return impact;
    },
    prepare:bridge.prepare, revision:bridge.revision, status:bridge.status,
    invalidate(reason) {
      bridge.invalidate(reason);
      if (active) invalidateScope(active.scope, { reason });
    },
    pause() {
      paused ||= active;
      const revoked = bridge.suspend('parent_stopped');
      if (active) invalidateScope(active.scope, { reason: 'parent_stopped' });
      if (revoked === false) fail('subagent_stop_fence_unconfirmed');
    },
    resume:bridge.resume,
    sessionChanged() {
      const revoked = bridge.sessionChanged();
      if (active) invalidateScope(active.scope, { reason: 'session_changed' });
      return revoked;
    },
    async stop(stopOriginal) {
      const record = active || paused;
      paused = null;
      // Revoke delivery/spawn before starting either parent's or children's Stop.
      const revoked = bridge.suspend('parent_stopped');
      const closure = revoked === false ? { code: 'subagent_stop_fence_unconfirmed' } : null;
      if (active) invalidateScope(active.scope, { reason: 'parent_stopped' });
      if (!record) {
        const parent = await Promise.resolve().then(stopOriginal)
          .then(value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
        return {parent,children:[],closure,confirmed:!closure && parent.status === 'fulfilled'};
      }
      const result = await beginCleanup(record.scope, stopOriginal);
      const finalClosure = closure || result.closure;
      return { ...result, closure: finalClosure, confirmed: !finalClosure && result.confirmed === true };
    },
    reconcileDelivery:bridge.reconcileDelivery,
    async dispose() {
      if (disposed) return;
      const records = [...new Set([...scopes.values(), ...retained.values(), ...(paused ? [paused] : [])])];
      paused = null;
      await bridge.dispose();
      const pending = records.map(record => beginCleanup(record.scope));
      const results = await Promise.allSettled([...pending, ...stopping]);
      if (results.some(result => result.status === 'rejected' || !cleanupConfirmed(result.value))) {
        throw fail('cleanup_pending');
      }
      disposed = true;
      scopes.clear(); retained.clear(); cleanupByScope.clear(); active = null;
    },
  });
}
