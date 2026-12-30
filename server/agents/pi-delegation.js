import { tool, marker, requestId } from './pi-delegation-extension.js';

function check(ok) {
  if (!ok) throw Object.assign(Error('review_unverified'), { code: 'review_unverified' });
}

function syncTrue(value) {
  if (value?.then) Promise.resolve(value).catch(() => {});
  return value === true;
}

function intent(entries, leafId, nativeSessionId, callId, activePath, digest) {
  check(Array.isArray(entries) && entries.length <= 100000);
  const branch = activePath(entries, leafId);
  check(branch?.length);
  const calls = [], results = [];
  for (const [index, row] of branch.entries()) {
    if (row.type !== 'message') continue;
    const msg = row.message;
    if (msg?.role === 'assistant' && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part?.type === 'toolCall' && part.id === callId) calls.push({ index, part });
      }
    }
    if (msg?.role === 'toolResult' && msg.toolCallId === callId) results.push({ index, msg });
  }
  check(calls.length === 1 && results.length === 1 && calls[0].index < results[0].index);
  const { part, index } = calls[0], { msg } = results[0];
  const id = part.arguments?.requestId;
  check(part.name === tool && requestId(id) && Object.keys(part.arguments).length === 1
    && msg.toolName === tool && msg.isError === false && msg.details?.marker === marker
    && msg.details.sessionId === nativeSessionId && msg.details.toolCallId === callId && msg.details.requestId === id
    && !branch.slice(index + 1).some(row => row.type === 'message' && row.message?.role === 'user'));
  return Object.freeze({ requestId: id, toolCallId: callId, messageId: branch[index].id,
    resultId: branch[results[0].index].id, leafId, signature: digest(branch) });
}

// Bind exactly once per parent launch/branch, never to a selected UI tab.
// resolveGrant retrieves a previously confirmed, server-owned immutable
// { requestId, target, model, prompt, materialDigest }. authorize rechecks
// the exact grant, native tool source, parent owner, expiry and permission.
// No transport input is allowed to choose dispatch arguments or auto-return.
export function createPiDelegationHook({ scope: input, bridgeRun, isCurrent, read,
  resolveGrant, authorize, verifyMaterial, act, activePath, digest, commandOf, parentScope } = {}) {
  const scope = parentScope(input);
  check(Number.isSafeInteger(bridgeRun) && bridgeRun > 0
    && [isCurrent, read, resolveGrant, authorize, verifyMaterial, act].every(fn => typeof fn === 'function'));
  let revoked = false;
  const pending = new Set();
  function current() { check(!revoked && syncTrue(isCurrent(scope, bridgeRun))); }

  async function readIntent(callId) {
    current();
    const state = await read('get_state');
    current();
    check(state?.sessionId === scope.nativeSessionId && state.isStreaming === false
      && state.isCompacting === false && state.pendingMessageCount === 0);
    const history = await read('get_entries');
    current();
    return intent(history?.entries, history?.leafId, scope.nativeSessionId, callId, activePath, digest);
  }

  async function dispatch(callId) {
    const witness = await readIntent(callId);
    const grant = await resolveGrant(scope, witness.requestId);
    current();
    check(grant?.requestId === witness.requestId && typeof grant.materialDigest === 'string'
      && /^[a-f0-9]{64}$/.test(grant.materialDigest));
    const approved = Object.freeze({ requestId: witness.requestId, target: grant.target, model: grant.model,
      prompt: grant.prompt, materialDigest: grant.materialDigest });
    check(syncTrue(authorize(scope, witness, approved)));
    const material = await verifyMaterial(scope, approved);
    current();
    check(material?.digest === approved.materialDigest);
    const command = commandOf({ type: 'delegate', commandId: approved.requestId, material,
      target: approved.target, model: approved.model, prompt: approved.prompt, autoReturn: false });
    const final = await readIntent(callId);
    check(final.signature === witness.signature && final.requestId === witness.requestId
      && syncTrue(authorize(scope, witness, approved)));
    current();
    // The existing delegation ledger is the only idempotency owner, including
    // competing UI confirmation with the same requestId and frozen arguments.
    await act(scope, command);
    current();
    return { requestId: approved.requestId, status: 'recorded' };
  }

  async function observe(event) {
    if (revoked || event?.bridgeRun !== bridgeRun) return [];
    if (event.type === 'tool_execution_end' && event.toolName === tool && event.isError === false
      && typeof event.toolCallId === 'string' && /^[\w.:/#|-]{1,160}$/.test(event.toolCallId)) {
      if (pending.size >= 16) { revoked = true; pending.clear(); }
      else pending.add(event.toolCallId);
    }
    if (event.type !== 'agent_settled') return [];
    const ids = [...pending];
    pending.clear();
    if (event.aborted !== false) return [];
    return Promise.all(ids.map(async id => {
      try { return await dispatch(id); }
      catch { return { status: 'unconfirmed' }; }
    }));
  }
  return Object.freeze({ observe, revoke() { revoked = true; pending.clear(); } });
}
