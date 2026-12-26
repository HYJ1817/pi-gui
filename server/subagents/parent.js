import { randomUUID } from 'node:crypto';
import { createSubagentBridge } from './bridge.js';
import { activePath } from '../session-edit-target.js';

const fail = code => { throw Object.assign(Error('Native task parent unavailable.'), { code }); };

// This object belongs to one RPC launch owner, not UI focus. Only backend
// callbacks can capture a witness or create a scope; wire JSON cannot recreate it.
export function createSubagentParent({ launch, kind, conversationId = null, workspace = null, capture,
  isCurrent, read, readPersisted, getToolGuard, engine, supported } = {}) {
  const scopes = new Map(), stopping = new Set();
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
    let anchor = null;
    const scope = Object.freeze({ id: randomUUID(), nativeSessionId,
      get parentAnchor() { if (!anchor) fail('parent_anchor_unavailable'); return anchor; } });
    const record = { scope, witness, closed: false, setAnchor(value) { anchor ||= Object.freeze(value); } };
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
    scopes.delete(scope);
    const cleanup = engine.invalidateParent(scope, info);
    if (cleanup) {
      stopping.add(cleanup);
      void cleanup.finally(() => stopping.delete(cleanup)).catch(() => {});
    }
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
      if (!record) return {parent:await Promise.resolve().then(stopOriginal).then(value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason})),children:[],closure};
      let followups = Promise.resolve([]);
      try { followups = Promise.resolve(engine.stopConversations?.(record.scope.parentAnchor)); } catch { /* No anchored followups. */ }
      const [result, conversations] = await Promise.all([engine.service.stopScope(record.scope,stopOriginal),followups]);
      return { ...result, closure: closure || result.closure, conversations };
    },
    reconcileDelivery:bridge.reconcileDelivery,
    async dispose() {
      if (disposed) return;
      disposed = true;
      const pending = [...scopes.keys(), ...(paused ? [paused.scope] : [])].map(scope=>engine.service.stopScope(scope));
      paused = null;
      await bridge.dispose();
      await Promise.allSettled([...pending, ...stopping]);
      scopes.clear(); active = null;
    },
  });
}
