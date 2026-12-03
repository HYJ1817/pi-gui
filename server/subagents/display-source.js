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
    const isCurrent = () => {
      try {
        const now = registry.historyTarget(conversationId);
        return now && targetIdentity(now) === identity
          && (owner ? sameOwner(owner, registry.getOwner(conversationId)) : !registry.getOwner(conversationId))
          && (!taskId || registry.findByRequestId(taskId)?.conversationId === conversationId);
      } catch { return false; }
    };
    if (owner?.sessionId) {
      let native = null;
      const branch = await registry.executionBranch(owner, null, (entries, witness) => {
        native = { entries: structuredClone(entries), leafId: witness.leafId };
      });
      if (!branch || !native || !isCurrent()) fail();
      return { ...native, sessionId: target.sessionId, identity, isCurrent, legacyClassicHistory };
    }
    const native = readSubagentNativeHistory(target.sessionLocator, target);
    if (!isCurrent()) fail();
    return { ...native, sessionId: target.sessionId, identity, isCurrent, legacyClassicHistory };
  }
  async function classicSource(nativeSessionId) {
    const witness = classic.capture();
    const target = classic.resolveSession(nativeSessionId);
    if (!target?.file || target.sessionId !== nativeSessionId) fail();
    const identity = targetIdentity(target);
    const isCurrent = () => {
      try {
        const current = classic.resolveSession(nativeSessionId);
        return classic.isCurrent(witness) === true && current && targetIdentity(current) === identity;
      } catch { return false; }
    };
    if (!isCurrent()) fail();
    // A live in-memory navigation may not yet have a persisted append. Use its
    // proved native branch rather than claiming the last disk leaf is current.
    if (classic.readLive) {
      const live = await classic.readLive(nativeSessionId);
      if (live) {
        if (!isCurrent() || typeof live.isCurrent !== 'function' || !live.isCurrent()) fail();
        return { ...live, sessionId: nativeSessionId, identity, canControl: true,
          isCurrent: () => isCurrent() && live.isCurrent() };
      }
    }
    const native = readSubagentNativeHistory(target.file, target);
    if (!isCurrent()) fail();
    return { ...native, sessionId: nativeSessionId, isCurrent };
  }
  return Object.freeze({
    resolveParent: parent => parent.kind === 'runtime' ? runtimeSource(parent.conversationId) : classicSource(parent.nativeSessionId),
    resolveChild: task => runtimeSource(task.childConversationId, task.taskId),
  });
}
