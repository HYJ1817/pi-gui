/* Resolve GUI references through existing session/Registry authorities. No path
 * supplied by a renderer reaches the native reader, and viewing never starts Pi. */
import { createHash } from 'node:crypto';
import { readSubagentNativeHistory } from './native-history.js';

const fail = () => { throw Object.assign(Error('Native task history unavailable.'), { code: 'history_unavailable' }); };
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameOwner = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);
const targetIdentity = target => fingerprint([target?.sessionId, target?.cwd, target?.sessionLocator || target?.file,
  target?.sessionIdentity || null, target?.locator || null]);

export function createSubagentDisplaySources({ getRegistry, classic } = {}) {
  async function runtimeSource(conversationId, taskId = null) {
    const registry = getRegistry();
    const target = registry.historyTarget(conversationId);
    if (!target?.sessionId) fail();
    const legacyClassicHistory = !taskId && target.locator?.workspaceId?.startsWith('project-') === true;
    if (taskId && registry.findByRequestId(taskId)?.conversationId !== conversationId) fail();
    const identity = targetIdentity(target), owner = registry.getOwner(conversationId);
    let branchEpoch;
    const isCurrent = () => {
      try {
        const now = registry.historyTarget(conversationId);
        return now && targetIdentity(now) === identity
          && (owner ? sameOwner(owner, registry.getOwner(conversationId)) : !registry.getOwner(conversationId))
          && (branchEpoch === undefined || registry.isExecutionBranchCurrent(owner, branchEpoch) === true)
          && (!taskId || registry.findByRequestId(taskId)?.conversationId === conversationId);
      } catch { return false; }
    };
    if (owner?.sessionId) {
      let native = null;
      const branch = await registry.executionBranch(owner, null, (entries, witness) => {
        native = { entries: structuredClone(entries), leafId: witness.leafId };
      });
      branchEpoch = branch?.branchEpoch;
      if (!branch || !native || owner.sessionId !== target.sessionId || !isCurrent()) fail();
      return { ...native, sessionId: target.sessionId, identity, isCurrent, legacyClassicHistory,
        followupScope() {
          if (taskId || target.restricted || !isCurrent()) fail();
          return registry.getAdapter(owner).followupScope(owner.sessionId);
        },
        canControl: !taskId && !target.restricted && Number.isSafeInteger(branchEpoch) && branchEpoch >= 0 };
    }
    const native = readSubagentNativeHistory(target.sessionLocator, target);
    if (!isCurrent()) fail();
    return { ...native, sessionId: target.sessionId, identity, isCurrent, legacyClassicHistory, canControl: false };
  }
  async function classicSource(nativeSessionId) {
    const witness = classic.capture();
    const scopeCurrent = () => classic.isCurrent(witness) === true;
    if (!scopeCurrent()) fail();
    // A live in-memory navigation may not yet have a persisted append. Use its
    // proved native branch rather than enumerating persisted sessions first.
    // The private RPC proof owns the live session, branch and owner epochs;
    // a disk locator is neither necessary nor authoritative for that branch.
    if (classic.readLive) {
      const live = await classic.readLive(nativeSessionId);
      if (live) {
        if (!scopeCurrent() || typeof live.isCurrent !== 'function' || !live.isCurrent()) fail();
        return { ...live, sessionId: nativeSessionId, canControl: true,
          isCurrent: () => scopeCurrent() && live.isCurrent() };
      }
    }
    if (!scopeCurrent()) fail();
    const resolve = classic.resolveSessionAsync || classic.resolveSession;
    const target = await resolve(nativeSessionId);
    if (!scopeCurrent() || !target?.file || target.sessionId !== nativeSessionId) fail();
    const identity = targetIdentity(target);
    const isCurrentAsync = async () => {
      try {
        if (!scopeCurrent()) return false;
        const current = await resolve(nativeSessionId);
        return scopeCurrent() && current && targetIdentity(current) === identity;
      } catch { return false; }
    };
    // Only the live proof above grants control. Keep synchronous compatibility
    // for legacy in-process callers; an async-only disk source cannot authorize
    // a synchronous mutation callback. HTTP read boundaries await the full proof.
    const isCurrent = () => {
      if (classic.resolveSessionAsync) return false;
      try {
        const current = classic.resolveSession(nativeSessionId);
        return scopeCurrent() && current && targetIdentity(current) === identity;
      } catch { return false; }
    };
    if (!await isCurrentAsync()) fail();
    const native = readSubagentNativeHistory(target.file, target);
    if (!await isCurrentAsync()) fail();
    return { ...native, sessionId: nativeSessionId, isCurrent, isCurrentAsync };
  }
  return Object.freeze({
    resolveParent: parent => parent.kind === 'runtime' ? runtimeSource(parent.conversationId) : classicSource(parent.nativeSessionId),
    resolveChild: task => runtimeSource(task.childConversationId, task.taskId),
  });
}
