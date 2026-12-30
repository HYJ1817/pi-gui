'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const scope = { projectId: 'project', workspaceId: 'project-1', workspaceEpoch: 'epoch',
  conversationId: 'parent', nativeSessionId: 'session', branchEpoch: 3 };
const material = { digest: 'a'.repeat(64), included: ['file.md'], excluded: [], truncated: false, text: 'approved material' };

test('HTTP permission requires explicit approval, native intent and unchanged material on the original branch', async t => {
  const { fixture } = require('./fixtures/agent-platform.cjs');
  const { createPiDelegationHook } = require('../server/agents/pi-delegation.js');
  const { createReviewPermits } = require('../server/agent-platform/permits.js');
  const { requestId, marker, tool } = require('../server/agents/pi-delegation-extension.js');
  const { activePath } = require('../server/session-edit-target.js');
  const { commandOf, parentScope, digest } = require('../server/agent-delegations/contract.js');
  const { createDelegations } = require('../server/agent-delegations/index.js');
  let now = Date.now(), native, bridgeRun = 1, sent = 0;
  const permits = createReviewPermits({ now: () => now, requestId, commandOf, createHook: options =>
    createPiDelegationHook({ ...options, digest, activePath, commandOf, parentScope }) });
  const member = { target: 'pi', model: 'fixture/reader', prompt: 'check' };
  const f = await fixture({ compose: () => ({ permits, qualification: { delegation: () => true,
    profiles: () => [{ id: 'pi', available: true, models: [{ id: member.model }] }] },
    createDelegations: options => createDelegations({ ...options, dispatch: async (_, task) => {
      sent++;
      assert.equal(task.prompt, member.prompt);
      assert.ok(task.material.text.includes('Example 0'));
      return { status: 'completed', threadId: randomUUID(), turnId: randomUUID(), text: 'done' };
    } }) }) });
  const { a, b, request } = f;
  const sessionId = a.owner.sessionId;
  const session = permits.attach({ owner: a.owner, isCurrent: () => true, getOwner: () => a.owner }, {
    getState: () => ({ state: 'ready', bridgeRun }),
    readBranchState: () => ({ sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }),
    readInitialEntries: () => native,
  });
  t.after(async () => { session.dispose(); await f.close(); });
  const act = cmd => request(a, 'delegations', 'act', cmd);
  const selection = { files: ['notice.txt'] };
  const preview = (await request(a, 'material', 'preview', { selection })).result;
  const permit = () => ({ type: 'permit', members: [member], commandId: randomUUID(),
    material: { selection, digest: preview.digest } });
  const revoke = cmd => act({ type: 'revoke', commandId: cmd.commandId });
  async function intent({ commandId: requestId }) {
    const toolCallId = randomUUID();
    native = { leafId: 'r', entries: [
      { id: 'c', parentId: null, type: 'message', message: { role: 'assistant', content: [
        { type: 'toolCall', id: toolCallId, name: tool, arguments: { requestId } }] } },
      { id: 'r', parentId: 'c', type: 'message', message: { role: 'toolResult', toolName: tool, toolCallId,
        isError: false, details: { toolCallId, marker, sessionId, requestId } } },
    ] };
    await session.observe({ type: 'tool_execution_end', bridgeRun, toolName: tool, toolCallId, isError: false });
    return session.observe({ type: 'agent_settled', aborted: false, bridgeRun });
  }
  assert.equal((await request(a, 'delegations', 'profiles')).result.profiles[0].viaPi, true);
  assert.equal((await request(b, 'delegations', 'profiles')).result.profiles[0].viaPi, undefined);
  assert.equal((await request(b, 'delegations', 'act', permit())).ok, false);
  const first = permit();
  await intent(first);
  const grant = await act(first);
  assert.deepEqual(grant.result, { ok: true, requestId: first.commandId, expiresAt: now + 300000 });
  assert.deepEqual(await act(first), grant);
  assert.equal((await act(permit())).code, 'conflict');
  await intent(permit());
  assert.ok((await request({ ...a, branchEpoch: 99 }, 'delegations', 'act',
    { type: 'revoke', commandId: first.commandId })).ok);
  assert.equal((await act(first)).code, 'command_conflict');
  await intent(first);
  const file = path.join(a.workspace.cwd, 'notice.txt');
  for (const change of [() => { now += 300001; }, () => { bridgeRun++; }, () => { a.branchEpoch++; },
    () => fs.writeFileSync(file, 'modified')]) {
    const cmd = permit();
    assert.ok((await act(cmd)).ok);
    change();
    await intent(cmd);
    await revoke(cmd);
    if (fs.readFileSync(file, 'utf8') === 'Example 0') assert.equal((await act(cmd)).code, 'command_conflict');
    assert.equal(sent, 0);
  }
  fs.writeFileSync(file, 'Example 0');
  const last = permit();
  last.material.digest = (await request(a, 'material', 'preview', { selection })).result.digest;
  assert.ok((await act(last)).ok);
  assert.equal(sent, 0);
  assert.deepEqual(await intent(last), [{ status: 'recorded', requestId: last.commandId }]);
  await intent(last);
  assert.equal(sent, 1);
  const [row] = (await request(a, 'delegations', 'read')).result.items;
  assert.equal(row.receipt.state, 'pending');
  assert.equal(row.members[0].text, 'done');
  assert.equal((await act(last)).code, 'command_conflict');
  assert.equal((await revoke(last)).code, 'not_found');
  assert.equal((await act({ ...last, type: 'delegate' })).result.replayed, true);
  assert.equal(sent, 1);
});

async function setup() {
  const { default: install, tool } = await import('../server/agents/pi-delegation-extension.js');
  const { createPiDelegationHook } = await import('../server/agents/pi-delegation.js');
  const { createDelegations } = await import('../server/agent-delegations/index.js');
  const { createStoreDisk } = await import('../server/subagents/store-fs.js');
  let start, registered;
  const pi = {
    on(event, handler) { assert.equal(event, 'session_start'); start = handler; },
    getAllTools() { assert.ok(start); return registered ? [registered] : []; },
    registerTool(def) { assert.ok(!registered); registered = def; },
  };
  install(pi);
  assert.equal(registered, undefined);
  start(); start();
  assert.equal(registered.name, tool);
  assert.equal(registered.exposure, 'model-only');
  const request = { requestId: randomUUID() }, toolCallId = 'call-1';
  const execute = input => registered.execute(toolCallId, input, new AbortController().signal, null,
    { sessionManager: { getSessionId: () => scope.nativeSessionId } });
  const answer = await execute(request);
  const entries = [
    { id: 'a', parentId: null, type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: toolCallId, name: tool, arguments: request }] } },
    { id: 'b', parentId: 'a', type: 'message', message: { role: 'toolResult', toolCallId, toolName: tool,
      isError: false, ...answer } },
  ];
  const sent = [];
  const service = createDelegations({ dataDir: testTemp('pi-review-ledger-'), isCurrent: () => true,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }),
    async dispatch(parent, args) {
      sent.push({ parent, args });
      return { status: 'completed', threadId: randomUUID(), turnId: randomUUID(), text: 'review' };
    } });
  const grant = { ...request, target: 'pi', model: 'fixture/reader', prompt: 'review', materialDigest: material.digest };
  const options = { scope, bridgeRun: 2, isCurrent: () => true, authorize: () => true,
    read: async type => type === 'get_state'
      ? { sessionId: scope.nativeSessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }
      : { entries, leafId: entries.at(-1).id },
    resolveGrant: () => grant, verifyMaterial: async () => material, act: service.act };
  const { activePath } = await import('../server/session-edit-target.js');
  const { commandOf, digest, parentScope } = await import('../server/agent-delegations/contract.js');
  const hook = extra => createPiDelegationHook({ ...options, activePath, commandOf, digest, parentScope, ...extra });
  const call = { type: 'tool_execution_end', toolName: tool, toolCallId, isError: false, bridgeRun: 2 };
  const settled = { type: 'agent_settled', aborted: false, bridgeRun: 2 };
  async function run(extra) {
    const listener = hook(extra);
    await listener.observe(call);
    return listener.observe(settled);
  }
  return { execute, call, settled, request, entries, hook, run, sent, service, grant };
}

test('explicit extension intention uses the same durable request as GUI, never delivers the result', async () => {
  const { run, sent, request, service, execute, grant } = await setup();
  await assert.rejects(execute({ ...request, cwd: 'foreign' }));
  await assert.rejects(execute({ requestId: 'unapproved' }));
  assert.deepEqual(await run(), [{ ...request, status: 'recorded' }]);
  await run();
  await service.act(scope, { type: 'delegate', commandId: request.requestId, material, target: grant.target,
    model: grant.model, prompt: grant.prompt });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].parent, scope);
  assert.deepEqual(sent[0].args.material, material);
  const [batch] = service.read(scope).items;
  assert.equal(batch.autoReturn, false);
  assert.equal(batch.receipt.state, 'pending');
});

test('tool events alone, aborted or stale runs, shadow tools and changed native evidence cannot dispatch', async () => {
  const { run, sent, entries, call, settled, hook } = await setup();
  const listener = hook();
  assert.deepEqual(await listener.observe(settled), []);
  await listener.observe({ ...call, bridgeRun: 1 });
  assert.deepEqual(await listener.observe(settled), []);
  await listener.observe(call);
  assert.deepEqual(await listener.observe({ ...settled, aborted: true }), []);
  assert.deepEqual(await listener.observe(settled), []);
  for (const override of [
    { authorize: async () => true }, { authorize: () => false }, { isCurrent: () => false },
    { resolveGrant: () => null }, { verifyMaterial: () => ({ ...material, digest: 'b'.repeat(64) }) },
    { read: () => ({ sessionId: 'other' }) },
    { verifyMaterial: () => { entries[0].message.content[0].arguments.requestId = randomUUID(); return material; } },
  ]) assert.deepEqual(await run(override), [{ status: 'unconfirmed' }]);
  entries[0].message.content[0].name = 'other';
  assert.deepEqual(await run(), [{ status: 'unconfirmed' }]);
  assert.equal(sent.length, 0);
});

test('revocation during material verification blocks stale handoff', async () => {
  const { hook, call, settled, sent } = await setup();
  const listener = hook({ verifyMaterial() { listener.revoke(); return material; } });
  await listener.observe(call);
  assert.deepEqual(await listener.observe(settled), [{ status: 'unconfirmed' }]);
  assert.equal(sent.length, 0);
});
