const test = require('node:test');
const assert = require('node:assert/strict');
let createSubagentAuthority, subagentDeliveryDigest, resolveActivePath;
test.before(async () => {
  ({ createSubagentAuthority, subagentDeliveryDigest } = await import('../server/subagents/authority.js'));
  ({ activePath: resolveActivePath } = await import('../server/session-edit-target.js'));
});

const callId = 'call-auth-1';
function branch({ leafId = 'assistant-1', entries = [] } = {}) {
  return { leafId, entries: [
    { type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'work' }] } },
    { type: 'message', id: 'assistant-1', parentId: 'user-1', message: { role: 'assistant', content: [
      { type: 'toolCall', id: callId, name: 'gui_subagent_spawn', arguments: {} },
    ] } },
    ...entries,
  ] };
}
function harness(options = {}) {
  const scope = Object.freeze({ sessionId: 'native-A', epoch: 4 });
  let epoch = 4, live = branch(), durable = branch(), readPersisted = options.readPersisted !== false;
  const authority = createSubagentAuthority({
    captureScope: id => id === 'native-A' ? scope : null,
    validateScope: value => value === scope && value.epoch === epoch,
    readState: async () => ({ sessionId: 'native-A' }),
    readEntries: async () => live,
    readPersistedEntries: readPersisted ? async () => ({ ...durable, identity: 'native-file-fixture-1' }) : undefined,
    resolveActivePath,
  });
  return { authority, scope, setEpoch(value) { epoch = value; }, setLive(value) { live = value; }, setDurable(value) { durable = value; } };
}

test('scope capture and post-await witness check reject stale source epochs', async () => {
  const scope = Object.freeze({ sessionId: 'native-A', epoch: 8 });
  let currentEpoch = 8, resume;
  const authority = createSubagentAuthority({
    captureScope: () => scope,
    validateScope: witness => witness === scope && witness.epoch === currentEpoch,
    readState: async () => ({ sessionId: 'native-A' }),
    readEntries: async () => new Promise(resolve => { resume = resolve; }),
    readPersistedEntries: async () => ({ ...branch(), identity: 'durable-id' }), resolveActivePath,
  });
  const hello = authority.verifyHello('native-A');
  await new Promise(resolve => setImmediate(resolve));
  currentEpoch++;
  resume(branch());
  await assert.rejects(hello, error => error.code === 'stale_scope');
});

test('tool ownership uses native nested entry.message shape on the active branch', async () => {
  const h = harness();
  const scope = await h.authority.verifyHello('native-A');
  assert.equal(await h.authority.verifyToolCall(scope, 'native-A', {
    messageId: 'assistant-1', toolCallId: callId, tool: 'gui_subagent_spawn',
  }), true);
  const fakeTopLevel = branch();
  fakeTopLevel.entries[1] = { type: 'message', id: 'assistant-1', parentId: 'user-1', role: 'assistant', content: [
    { type: 'toolCall', id: callId, name: 'gui_subagent_spawn' },
  ] };
  h.setLive(fakeTopLevel);
  await assert.rejects(h.authority.verifyToolCall(scope, 'native-A', {
    messageId: 'assistant-1', toolCallId: callId, tool: 'gui_subagent_spawn',
  }), error => error.code === 'stale_scope');
});

test('durable read absence, identity absence or active-path mismatch keeps delivery unknown', async () => {
  const summary = 'durable proof needed';
  const deliveryId = 'delivery-auth-1', digest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const custom = { type: 'custom_message', id: 'custom-1', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest, summary }) };
  let ackCalls = 0;
  const noStore = harness({ readPersisted: false });
  const noStoreScope = await noStore.authority.verifyHello('native-A');
  noStore.setLive(branch({ leafId: 'custom-1', entries: [custom] }));
  assert.deepEqual(await noStore.authority.reconcileDelivery(noStoreScope, 'native-A', { deliveryId, digest, contentDigest }, async () => {
    ackCalls++; return true;
  }), { state: 'unknown' });
  assert.equal(ackCalls, 0);

  const mismatch = harness();
  const mismatchScope = await mismatch.authority.verifyHello('native-A');
  mismatch.setLive(branch({ leafId: 'custom-1', entries: [custom] }));
  mismatch.setDurable(branch());
  assert.deepEqual(await mismatch.authority.reconcileDelivery(mismatchScope, 'native-A', { deliveryId, digest, contentDigest }, async () => {
    ackCalls++; return true;
  }), { state: 'unknown' });
  assert.equal(ackCalls, 0);
});

test('only exact durable custom_message evidence on current branch can commit recorded', async () => {
  const summary = 'persisted exact result';
  const deliveryId = 'delivery-auth-2', digest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const custom = { type: 'custom_message', id: 'custom-2', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest, summary }) };
  const h = harness();
  const scope = await h.authority.verifyHello('native-A');
  const proofBranch = branch({ leafId: 'custom-2', entries: [custom] });
  h.setLive(proofBranch); h.setDurable(proofBranch);
  let receipt;
  const outcome = await h.authority.reconcileDelivery(scope, 'native-A', { deliveryId, digest, contentDigest }, async (receivedScope, value) => {
    receipt = { receivedScope, value };
    return true;
  });
  assert.deepEqual(outcome, { state: 'recorded' });
  assert.equal(receipt.receivedScope, scope);
  assert.equal(receipt.value.digest, contentDigest);
  assert.equal(receipt.value.summaryDigest, digest);
  assert.equal(receipt.value.contentDigest, contentDigest);
  assert.deepEqual(receipt.value.proof, { sourceIdentity: 'native-file-fixture-1', leafId: 'custom-2', entryId: 'custom-2' });
});

test('sibling custom message and forged delivery digest cannot satisfy the active durable branch', async () => {
  const summary = 'not current';
  const deliveryId = 'delivery-auth-3', digest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const forged = { type: 'custom_message', id: 'sibling-custom', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest, summary: 'tampered' }) };
  const h = harness();
  const scope = await h.authority.verifyHello('native-A');
  const active = branch();
  active.entries.push(forged);
  active.entries.push({ type: 'message', id: 'active-leaf', parentId: 'assistant-1', message: {
    role: 'assistant', content: [{ type: 'text', text: 'other branch' }],
  } });
  active.leafId = 'active-leaf';
  h.setLive(active); h.setDurable(active);
  let ackCalls = 0;
  assert.deepEqual(await h.authority.reconcileDelivery(scope, 'native-A', { deliveryId, digest, contentDigest }, async () => {
    ackCalls++; return true;
  }), { state: 'unknown' });
  assert.equal(ackCalls, 0);
});
