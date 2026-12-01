import { randomUUID } from 'node:crypto';
import { createSubagentBridge } from './bridge.js';
import { activePath } from '../session-edit-target.js';

const fail = code => { throw Object.assign(Error('Native task parent unavailable.'), { code }); };

// This object belongs to one RPC launch owner, not UI focus. Only backend
// callbacks can capture a witness or create a scope; wire JSON cannot recreate it.
export function createSubagentParent({ launch, kind, conversationId = null, workspace = null, capture,
  isCurrent, read, readPersisted, getToolGuard, engine, supported } = {}) {
  const scopes = new Map();
  let active = null, disposed = false;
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
      read: type => nativeRead(scope,type), getToolGuard,
      readPersisted: () => readPersisted(scope,witness),
      check: () => checked(scope), kind, conversationId, workspace });
    return scope;
  }
  async function nativeRead(scope, type) {
    checked(scope);
    const value = await read(type);
    checked(scope);
    if (!value || value.__error || type === 'get_state' && value.sessionId !== scope.nativeSessionId) fail('stale_scope');
    return value;
  }
  function invalidateScope(scope, info = {}) {
    const record = scopes.get(scope);
    if (!record || record.closed) return;
    record.closed = true;
    if (active === record) active = null;
    // Service freeze is synchronous and precedes every cleanup await.
    engine.invalidateParent(scope, info);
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
    invalidate(reason) { bridge.invalidate(reason); },
    pause() { bridge.suspend('parent_stopped'); },
    resume:bridge.resume,
    sessionChanged:bridge.sessionChanged,
    async stop(stopOriginal) {
      const record = active;
      // Revoke delivery/spawn before starting either parent's or children's Stop.
      bridge.suspend('parent_stopped');
      if (!record) return {parent:await Promise.resolve().then(stopOriginal).then(value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason})),children:[],closure:null};
      let followups = Promise.resolve([]);
      try { followups = Promise.resolve(engine.stopConversations?.(record.scope.parentAnchor)); } catch { /* No anchored followups. */ }
      const [result, conversations] = await Promise.all([engine.service.stopScope(record.scope,stopOriginal),followups]);
      return { ...result, conversations };
    },
    reconcileDelivery:bridge.reconcileDelivery,
    async dispose() {
      if (disposed) return;
      disposed = true;
      const pending = [...scopes.keys()].map(scope=>engine.service.stopScope(scope));
      await bridge.dispose();
      await Promise.allSettled(pending);
      scopes.clear(); active = null;
    },
  });
}
