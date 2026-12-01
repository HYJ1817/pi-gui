import { createHash } from 'node:crypto';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:/#|-]{1,160}$/.test(value);
const digestOf = value => createHash('sha256').update(value, 'utf8').digest('hex');
const fail = code => { throw Object.assign(Error('Native subagent authority unavailable.'), { code }); };

function snapshot(native, resolveActivePath) {
  if (!object(native) || native.__error || !Array.isArray(native.entries)
    || native.entries.length > 100_000 || !Object.hasOwn(native, 'leafId')) fail('native_history_unavailable');
  const path = resolveActivePath(native.entries, native.leafId);
  if (!path || path.some(entry => !identifier(entry.id)
    || entry.parentId !== null && entry.parentId !== undefined && !identifier(entry.parentId))) fail('native_history_unavailable');
  try {
    // Keep evidence immutable across awaits, including tool calls and custom
    // content. A structural id/parent signature alone misses content changes.
    const serialized = JSON.stringify(path);
    return { leafId: native.leafId, path: JSON.parse(serialized), signature: digestOf(serialized) };
  } catch { fail('native_history_unavailable'); }
}

const sameBranch = (a, b) => a.leafId === b.leafId && a.signature === b.signature;

function deliveryInPath(path, deliveryId, digest) {
  let found = null;
  for (const entry of path) {
    if (entry?.type !== 'custom_message' || entry.customType !== 'pi-gui-subagent-delivery'
      || typeof entry.content !== 'string') continue;
    try {
      const message = JSON.parse(entry.content);
      if (!object(message) || message.deliveryId !== deliveryId) continue;
      if (found || Object.keys(message).length !== 3 || message.digest !== digest
        || typeof message.summary !== 'string' || digestOf(message.summary) !== digest) return null;
      found = { entryId: entry.id };
    } catch { /* A malformed custom entry is not delivery evidence. */ }
  }
  return found;
}

/**
 * Scope is opaque: capture/validate close over the backend's private launch,
 * owner, native session, source/branch/workspace epoch witness. They must not
 * authorize from a public primary-owner cache. sessionFromScope is optional.
 *
 * readState(scope) -> {sessionId}; readEntries(scope) -> {entries, leafId}.
 * readPersistedEntries(scope) independently resolves a trusted native-session
 * locator and verifies file identity -> {entries, leafId, identity}. Memory
 * get_entries and Extension ACKs cannot substitute for this durable boundary.
 */
export function createSubagentAuthority({ captureScope, validateScope, readState, readEntries,
  readPersistedEntries, sessionFromScope, resolveActivePath } = {}) {
  if (typeof captureScope !== 'function' || typeof validateScope !== 'function'
    || typeof readState !== 'function' || typeof readEntries !== 'function'
    || typeof resolveActivePath !== 'function') {
    throw new TypeError('Subagent authority requires private scope and native-read callbacks.');
  }

  function current(scope, nativeSessionId) {
    if (!scope || validateScope(scope, nativeSessionId) !== true
      || typeof sessionFromScope === 'function' && sessionFromScope(scope) !== nativeSessionId) fail('stale_scope');
  }

  async function readOnce(scope, nativeSessionId, reconcile) {
    current(scope, nativeSessionId);
    const state = await readState(scope);
    current(scope, nativeSessionId);
    if (!object(state) || state.__error) fail(reconcile ? 'native_history_unavailable' : 'stale_scope');
    if (state.sessionId !== nativeSessionId) fail('stale_scope');
    const native = await readEntries(scope);
    current(scope, nativeSessionId);
    return snapshot(native, resolveActivePath);
  }

  async function readLive(scope, nativeSessionId, { reconcile = false } = {}) {
    const first = await readOnce(scope, nativeSessionId, reconcile);
    const second = await readOnce(scope, nativeSessionId, reconcile);
    if (!sameBranch(first, second)) fail(reconcile ? 'native_history_changed' : 'stale_scope');
    return second;
  }

  async function readDurable(scope, nativeSessionId, live, resolveActivePath) {
    if (typeof readPersistedEntries !== 'function') return null;
    current(scope, nativeSessionId);
    const persisted = await readPersistedEntries(scope);
    current(scope, nativeSessionId);
    if (!identifier(persisted?.identity)) return null;
    const first = snapshot(persisted, resolveActivePath);
    if (!sameBranch(first, live)) return null;
    const again = await readPersistedEntries(scope);
    current(scope, nativeSessionId);
    if (again?.identity !== persisted.identity) return null;
    const second = snapshot(again, resolveActivePath);
    if (!sameBranch(first, second)) return null;
    return { ...second, identity: persisted.identity };
  }

  async function verifyHello(nativeSessionId) {
    if (!identifier(nativeSessionId)) fail('invalid_request');
    const scope = captureScope(nativeSessionId);
    current(scope, nativeSessionId);
    await readLive(scope, nativeSessionId);
    current(scope, nativeSessionId);
    return scope;
  }

  async function verifyToolCall(scope, nativeSessionId, { messageId, toolCallId, tool }) {
    if (!identifier(messageId) || !identifier(toolCallId)
      || !['gui_subagent_spawn', 'gui_subagent_status', 'gui_subagent_wait', 'gui_subagent_cancel'].includes(tool)) {
      fail('invalid_request');
    }
    const branch = await readLive(scope, nativeSessionId);
    const index = branch.path.findIndex(entry => entry?.type === 'message' && entry.id === messageId);
    const entry = branch.path[index];
    const calls = entry?.message?.role === 'assistant' && Array.isArray(entry.message.content)
      ? entry.message.content.filter(part => part?.type === 'toolCall' && part.id === toolCallId) : [];
    const declarations = branch.path.flatMap(row => row.type === 'message'
      && row.message?.role === 'assistant' && Array.isArray(row.message.content)
      ? row.message.content.filter(part => part?.type === 'toolCall' && part.id === toolCallId) : []);
    if (calls.length !== 1 || calls[0].name !== tool || declarations.length !== 1
      || branch.path.slice(index + 1).some(row => row?.type === 'message'
        && (['assistant', 'user'].includes(row.message?.role)
          || row.message?.role === 'toolResult' && row.message.toolCallId === toolCallId))) fail('stale_scope');
    current(scope, nativeSessionId);
    return true;
  }

  async function reconcileDelivery(scope, nativeSessionId, receipt, ack) {
    if (!object(receipt) || !identifier(receipt.deliveryId) || !/^[a-f0-9]{64}$/.test(receipt.digest)
      || !/^[a-f0-9]{64}$/.test(receipt.contentDigest) || typeof ack !== 'function'
      || typeof readPersistedEntries !== 'function') return { state: 'unknown' };
    const { deliveryId, digest: summaryDigest, contentDigest } = receipt;
    try {
      const live = await readLive(scope, nativeSessionId, { reconcile: true });
      const durable = await readDurable(scope, nativeSessionId, live, resolveActivePath);
      if (!durable) return { state: 'unknown' };
      const finalLive = await readLive(scope, nativeSessionId, { reconcile: true });
      if (!sameBranch(durable, finalLive)) return { state: 'unknown' };
      const match = deliveryInPath(durable.path, deliveryId, summaryDigest);
      if (!match || deliveryInPath(finalLive.path, deliveryId, summaryDigest)?.entryId !== match.entryId) return { state: 'unknown' };
      current(scope, nativeSessionId);
      // Service digest identifies its durable outbox content; summaryDigest
      // independently binds the exact native custom_message summary.
      const committed = await ack(scope, { deliveryId, digest: contentDigest, contentDigest,
        summaryDigest, nativeSessionId,
        proof: Object.freeze({ sourceIdentity: durable.identity, leafId: durable.leafId, entryId: match.entryId }) });
      current(scope, nativeSessionId);
      return { state: committed === true ? 'recorded' : 'unknown' };
    } catch (error) {
      // A changing history invalidates this proof only. A retired owner or
      // native session still revokes the parent's authority.
      if (error?.code === 'stale_scope') throw error;
      return { state: 'unknown' };
    }
  }

  return Object.freeze({ verifyHello, verifyToolCall, reconcileDelivery, isCurrent: current });
}

export { digestOf as subagentDeliveryDigest };
