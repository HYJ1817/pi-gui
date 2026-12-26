/* Offline control-plane fixtures only: no Pi, provider, or user data. */
const test = require('node:test');
const baseAssert = require('node:assert/strict');
let assertions = 0;
const assert = new Proxy(baseAssert, { get(target, name) {
  if (typeof target[name] !== 'function') return target[name];
  return (...args) => { const result = target[name](...args); assertions++; return result; };
} });
test.after(() => console.log(`native-subagent-service: ${assertions} assertions passed`));
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) { if (Date.now() > deadline) throw Error('fixture_condition_timeout'); await turn(); }
}
async function fixture(t, overrides = {}) {
  const [{ createSubagentStore }, { createSubagentService }] = await Promise.all([
    import('../server/subagents/store.js'), import('../server/subagents/service.js'),
  ]);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-service-'));
  const diskStore = createSubagentStore({ dataDir });
  const { wrapStore, ...injected } = overrides;
  const store = wrapStore ? wrapStore({ ...diskStore }) : diskStore;
  const scope = { id: randomUUID(), parentAnchor: { kind: 'runtime', nativeSessionId: randomUUID(),
    branchId: 'branch-a', turnId: 'assistant-a', conversationId: randomUUID() } };
  const events = [], steps = [], prompted = [], stopped = [];
  let active = true, selection = { provider: 'fixture', modelId: 'model-a', thinkingLevel: 'high' };
  let service;
  const options = {
    store, validateScope: value => value === scope && active,
    captureSelection: async () => ({ ...selection }),
    capturePolicy: async (_scope, item) => ({ version: 1, leaf: true,
      builtinTools: item.access === 'read' ? ['read', 'ls', 'find', 'grep'] : ['read', 'edit', 'write'] }),
    prepareWorkspace: async () => { steps.push('prepare'); return { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' }; },
    reserveChild: async ({ requestId }) => {
      const task = store.listRoots().flatMap(root => root.tasks).find(item => item.taskId === requestId);
      assert.ok(task, 'intent is durable before Registry reserve');
      steps.push('reserve'); return { conversationId: randomUUID() };
    },
    launchChild: async ({ requestId, conversationId }) => {
      const task = store.listRoots().flatMap(root => root.tasks).find(item => item.taskId === requestId);
      assert.equal(task.childConversationId, conversationId, 'task back-reference commits before launch');
      const profile = service.resolveExecutionProfile({ requestId, conversationId,
        workspace: { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' } });
      assert.equal(profile.taskId, requestId); assert.equal(profile.leaf, true);
      steps.push('launch'); return { conversationId };
    },
    configureChild: async (_scope, task) => { steps.push('configure'); return { actualModel: task.requestedModel }; },
    promptChild: async (_scope, task) => {
      const persisted = store.listRoots().flatMap(root => root.tasks).find(item => item.taskId === task.taskId);
      assert.deepEqual(persisted.actualModel, task.requestedModel, 'actual model is durable before prompt');
      steps.push('prompt'); prompted.push(task.task);
    },
    stopChild: async task => { stopped.push(task.taskId); return { confirmed: true, cleanup: 'confirmed' }; },
    releaseWorkspace: async () => ({ confirmed: true, cleanup: 'confirmed' }),
    publish: event => events.push(event), ...injected,
  };
  service = createSubagentService(options);
  t.after(async () => { await service.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { store, scope, service, steps, prompted, stopped, events,
    deactivate: () => { active = false; }, select: value => { selection = value; },
    task: id => store.listRoots().flatMap(root => root.tasks).find(item => item.taskId === id) };
}
const input = (key = 'research') => ({ tasks: [{ key, task: `Explicit task ${key}` }] });
const spawn = (f, data = input(), toolCallId = 'tool-call-a') => f.service.spawn(f.scope, { toolCallId, input: data });

test('shared tasks retain max from parent and explicit target through persistence and launch', async t => {
  const f = await fixture(t);
  const model = { provider: 'fixture', modelId: 'model-a', thinkingLevel: 'max' };
  f.select(model);
  for (const key of ['parent', 'explicit']) {
    const result = await spawn(f, { tasks: [{ key, task: key, access: 'read', workspace: 'shared',
      ...(key === 'explicit' ? { target: model } : {}) }] }, key);
    await until(() => f.prompted.includes(key));
    assert.deepEqual(f.task(result.tasks[0].taskId).actualModel, model);
    assert.deepEqual(result.tasks[0].requestedModel, model);
  }
});

test('a valid parallel batch is not rejected after defaults expand the internal representation', async t => {
  const f = await fixture(t);
  const data = { tasks: Array.from({ length: 16 }, (_, i) => ({ key: 'item-' + i, task: 'a'.repeat(4020) })) };
  assert.equal(Buffer.byteLength(JSON.stringify(data)), 64769);
  const result = await spawn(f, data);
  f.service.freeze(f.scope);
  assert.equal(result.acceptedCount, 16);
  assert.equal(f.store.listRoots()[0].tasks.length, 16);
});

test('parallel wait ignores startup and progress, returns all outcomes without another confirmation poll', async t => {
  const f = await fixture(t);
  const { tasks } = await spawn(f, { tasks: ['a','b','c'].map(key => ({ key, task: key, access: 'read' })) });
  const taskIds = tasks.map(task => task.taskId);
  const waiting = f.service.wait(f.scope, { taskIds, timeoutMs: 10000 });
  await until(() => f.prompted.length === 3);
  for (const id of taskIds) {
    f.service.markRunning(f.scope, id);
    f.service.recordProgress(f.scope, id, { turnCount: 1 });
    f.service.settle(f.scope, id, id === taskIds[1]
      ? { state: 'failed', errorCode: 'child_generation_failed', cleanup: 'confirmed' }
      : { state: 'completed', result: { summary: 'Done' }, cleanup: 'confirmed' });
    await turn();
  }
  assert.deepEqual((await waiting).tasks.map(task => task.state), ['completed', 'failed', 'completed']);
});

test('durable intent, reserve, back-reference, model confirmation and prompt stay ordered', async t => {
  const f = await fixture(t), receipt = await spawn(f), id = receipt.tasks[0].taskId;
  assert.equal(id[14], '8');
  await until(() => f.prompted.length === 1);
  assert.deepEqual(f.steps, ['prepare', 'reserve', 'launch', 'configure', 'prompt']);
  assert.equal(f.task(id).state, 'starting', 'prompt accepted does not mean settled or completed');
  f.service.markRunning(f.scope, id);
  assert.equal(f.task(id).state, 'running');
  f.service.settle(f.scope, id, { state: 'completed', result: { summary: 'Verified fixture result' }, cleanup: 'pending' });
  assert.equal(f.task(id).state, 'completed');
  assert.equal(f.store.listRoots()[0].deliveries.length, 1);
  assert.equal(f.store.listRoots()[0].deliveries[0].state, 'pending');
  assert.ok(f.events.every(event => !JSON.stringify(event).includes('executionPolicy')));
});

test('workspace queue notifications expose waiting and resume preparation before launch', async t => {
  const gate = deferred(); let notify;
  const f = await fixture(t, { prepareWorkspace: async (_scope, _task, { onWaiting }) => {
    notify = onWaiting; onWaiting(true); await gate.promise; onWaiting(false);
    return { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' };
  } });
  const id = (await spawn(f)).tasks[0].taskId;
  await until(() => f.task(id).state === 'waiting');
  assert.equal(f.task(id).waitReason, 'workspace');
  assert.equal(f.steps.length, 0);
  gate.resolve(); await until(() => f.prompted.length === 1);
  assert.ok(f.events.some(event => event.task.state === 'preparing' && event.task.waitReason === null && event.revision > 2));
  assert.equal(f.task(id).state, 'starting'); assert.equal(f.task(id).waitReason, null);
  f.service.freeze(f.scope);
  assert.throws(() => notify(true), { code: 'stale_parent_scope' });
});

test('all terminal outcomes clear waiting facts and reject late state changes', async t => {
  const f = await fixture(t), states = ['completed', 'failed', 'interrupted', 'cancelled'];
  const receipt = await spawn(f, { tasks: states.map(key => ({ key, task: key })) });
  await until(() => f.prompted.length === states.length);
  for (let i = 0; i < states.length; i++) {
    const id = receipt.tasks[i].taskId, state = states[i];
    f.service.markRunning(f.scope, id);
    f.service.recordWaiting(f.scope, id, { waiting: true, reason: 'resource' });
    assert.equal(f.task(id).state, 'waiting'); assert.equal(f.task(id).waitReason, 'resource');
    if (state === 'cancelled') await f.service.cancel(f.scope, { taskIds: [id] });
    else f.service.settle(f.scope, id, { state, result: state === 'completed' ? { summary: 'verified' } : null, cleanup: 'confirmed' });
    assert.equal(f.task(id).state, state); assert.equal(f.task(id).waitReason, null);
    assert.equal(f.service.status(f.scope, { taskIds: [id] }).tasks[0].waitReason, null);
    const revision = f.task(id).revision;
    f.service.recordWaiting(f.scope, id, { waiting: false });
    f.service.recordWaiting(f.scope, id, { waiting: true });
    assert.equal(f.task(id).revision, revision);
  }
});

test('progress persists only whitelisted monotonic facts and never changes terminal tasks', async t => {
  const f = await fixture(t), id = (await spawn(f)).tasks[0].taskId;
  await until(() => f.prompted.length === 1); f.service.markRunning(f.scope, id);
  f.service.recordProgress(f.scope, id, { currentTool: 'read', toolCount: 1, turnCount: 2, durationMs: 3,
    token: 'private-fixture', args: { path: 'private-fixture' }, tokens: 900 });
  assert.deepEqual(f.task(id).progress, { currentTool: 'read', toolCount: 1, turnCount: 2, durationMs: 3 });
  assert.ok(!JSON.stringify(f.events.filter(event => event.task.progress)).includes('private-fixture'));
  assert.throws(() => f.service.recordProgress(f.scope, id, { toolCount: 0, turnCount: 2, durationMs: 4 }), { code: 'invalid_task_progress' });
  f.service.recordProgress(f.scope, id, { toolCount: 1, turnCount: 2, durationMs: 4 });
  assert.equal(f.task(id).progress.currentTool, undefined);
  await f.service.cancel(f.scope, { taskIds: [id] }); const revision = f.task(id).revision;
  f.service.recordProgress(f.scope, id, { toolCount: 2, turnCount: 3, durationMs: 5 });
  assert.equal(f.task(id).revision, revision);
});

test('maximum task text stays durable while spawn/status tool projections fit the nested output budget', async t => {
  const f = await fixture(t), taskText = '汉'.repeat(16_000);
  const receipt = await spawn(f, { tasks: [{ key: 'large', task: taskText }] });
  const id = receipt.tasks[0].taskId;
  assert.equal(receipt.acceptedCount, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(receipt), 'utf8') <= 24 * 1024);
  assert.ok(Buffer.byteLength(receipt.tasks[0].task, 'utf8') <= 256);
  assert.equal(f.task(id).task, taskText, 'the full task remains in private durable storage');
  const status = f.service.status(f.scope, { taskIds: [id] });
  assert.ok(Buffer.byteLength(JSON.stringify(status), 'utf8') <= 24 * 1024);
  assert.ok(Buffer.byteLength(status.tasks[0].task, 'utf8') <= 256);
  const second = await spawn(f, input('second'), 'tool-call-b');
  assert.equal(second.acceptedCount, 1);
  assert.equal(second.tasks.length, 1);
  assert.equal(second.tasks[0].task, 'Explicit task second');
  await until(() => f.prompted.length === 2);
});

test('same native call replays its original selection after the parent switches model', async t => {
  const f = await fixture(t), a = await spawn(f);
  await until(() => f.prompted.length === 1);
  f.select({ provider: 'fixture', modelId: 'model-b', thinkingLevel: 'low' });
  const b = await spawn(f);
  assert.equal(a.tasks[0].taskId, b.tasks[0].taskId);
  assert.equal(f.task(a.tasks[0].taskId).requestedModel.modelId, 'model-a');
  await turn(); assert.equal(f.prompted.length, 1);
  await assert.rejects(spawn(f, { tasks: [{ key: 'research', task: 'Changed payload' }] }), { code: 'idempotency_conflict' });
});

test('simultaneous retries of one native tool call join one acceptance and preserve original selection', async t => {
  const gate = deferred(); let selectionReads = 0;
  const f = await fixture(t, { captureSelection: async () => { selectionReads++; await gate.promise;
    return { provider: 'fixture', modelId: 'model-a', thinkingLevel: 'high' }; } });
  const first = spawn(f), second = spawn(f);
  await assert.rejects(spawn(f, { tasks: [{ key: 'research', task: 'different' }] }), { code: 'idempotency_conflict' });
  assert.equal(selectionReads, 1); gate.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b); assert.equal(f.store.listRoots()[0].tasks.length, 1);
  a.tasks[0].name = 'caller mutation'; assert.notEqual(a.tasks[0].name, b.tasks[0].name);
  await until(() => f.prompted.length === 1); assert.equal(selectionReads, 1);
});

test('whole batch schema rejection has no root, task, workspace or runtime side effects', async t => {
  const f = await fixture(t);
  await assert.rejects(spawn(f, { tasks: [{ key: 'same', task: 'a' }, { key: 'same', task: 'b' }] }));
  assert.equal(f.store.listRoots().length, 0); assert.equal(f.steps.length, 0);
  await assert.rejects(spawn(f, { ...input(), cwd: '/untrusted' }));
  assert.equal(f.store.listRoots().length, 0);
});

test('an invalid read-only policy cannot start a runtime or silently grant a tool', async t => {
  const f = await fixture(t, { capturePolicy: async () => ({ version: 1, leaf: true, builtinTools: ['bash'] }) });
  await assert.rejects(spawn(f, { tasks: [{ ...input().tasks[0], access: 'read' }] }), { code: 'task_policy_unavailable' });
  assert.equal(f.store.listRoots().length, 0); assert.equal(f.steps.length, 0);
});

test('freeze during workspace preparation prevents a late reservation and automatic wake', async t => {
  const gate = deferred(); let preparing = false;
  const f = await fixture(t, { prepareWorkspace: async () => { preparing = true; await gate.promise;
    return { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' }; } });
  const receipt = await spawn(f), id = receipt.tasks[0].taskId;
  await until(() => preparing);
  f.service.freeze(f.scope); gate.resolve();
  await until(() => f.task(id).state === 'cancelled');
  assert.equal(f.steps.length, 0); assert.equal(f.prompted.length, 0);
  assert.equal(f.store.listRoots()[0].closed, true);
  assert.deepEqual(f.store.listRoots()[0].deliveries, [], 'closed root cannot create a new automatic wake');
  await assert.rejects(f.service.getDeliveries(f.scope), { code: 'stale_parent_scope' });
  await assert.rejects(spawn(f, input('late'), 'late-call'), { code: 'stale_parent_scope' });
});

test('concurrent cancellation joins one stop and never stops a sibling', async t => {
  const gate = deferred(); let stopCalls = 0;
  const f = await fixture(t, { stopChild: async () => { stopCalls++; await gate.promise;
    return { confirmed: true, cleanup: 'confirmed' }; } });
  const receipt = await spawn(f, { tasks: [{ key: 'a', task: 'a' }, { key: 'b', task: 'b' }] });
  await until(() => f.prompted.length === 2);
  const [a, b] = receipt.tasks;
  const first = f.service.cancel(f.scope, { taskIds: [a.taskId] });
  const second = f.service.cancel(f.scope, { taskIds: [a.taskId] });
  await until(() => stopCalls === 1); gate.resolve(); await Promise.all([first, second]);
  assert.equal(stopCalls, 1); assert.equal(f.task(a.taskId).state, 'cancelled');
  assert.equal(f.task(b.taskId).state, 'starting');
});

test('unconfirmed stop remains cancelling with unknown cleanup', async t => {
  const f = await fixture(t, { stopChild: async () => ({ confirmed: false }) });
  const receipt = await spawn(f); await until(() => f.prompted.length === 1);
  await f.service.cancel(f.scope, { taskIds: [receipt.tasks[0].taskId] });
  const task = f.task(receipt.tasks[0].taskId);
  assert.equal(task.state, 'cancelling'); assert.equal(task.cleanup, 'unknown');
  assert.equal(f.store.listRoots()[0].deliveries.length, 0);
});

test('a model mismatch fails explicitly and never sends the task prompt', async t => {
  const f = await fixture(t, { configureChild: async () => ({ actualModel: { provider: 'fixture', modelId: 'wrong' } }) });
  const receipt = await spawn(f), id = receipt.tasks[0].taskId;
  await until(() => f.task(id).state === 'failed');
  assert.equal(f.task(id).errorCode, 'child_model_mismatch'); assert.equal(f.prompted.length, 0);
});

test('one child preparation failure does not stop another accepted batch item', async t => {
  const f = await fixture(t, { prepareWorkspace: async (_scope, task) => {
    if (task.task === 'fail') throw Object.assign(Error('private'), { code: 'isolation_unavailable' });
    return { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' };
  } });
  const receipt = await spawn(f, { tasks: [{ key: 'a', task: 'fail' }, { key: 'b', task: 'continue' }] });
  await until(() => f.prompted.length === 1);
  assert.equal(f.task(receipt.tasks[0].taskId).state, 'failed');
  assert.deepEqual(f.prompted, ['continue']);
});

test('delivery ACK is not proof; unknown is visible and is not automatically requeued', async t => {
  let proven = false;
  const f = await fixture(t, { verifyDelivery: async () => ({ state: proven ? 'recorded' : 'unknown' }) });
  const receipt = await spawn(f); await until(() => f.prompted.length === 1);
  f.service.settle(f.scope, receipt.tasks[0].taskId, { state: 'completed', result: { summary: 'result' }, cleanup: 'confirmed' });
  const deliveries = f.service.claimDeliveries(f.scope);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(Object.keys(deliveries[0]).sort(), ['contentDigest', 'deliveryId', 'digest', 'summary']);
  assert.equal(f.store.listRoots()[0].deliveries[0].state, 'inflight');
  const ack = { deliveryId: deliveries[0].deliveryId, contentDigest: deliveries[0].contentDigest };
  assert.deepEqual(await f.service.confirmDelivery(f.scope, ack), { state: 'delivery_unknown' });
  assert.deepEqual(f.service.claimDeliveries(f.scope), []);
  proven = true;
  assert.deepEqual(await f.service.confirmDelivery(f.scope, ack), { state: 'recorded' });
});

test('native child cannot be resumed outside its one backend launch permit', async t => {
  const f = await fixture(t), receipt = await spawn(f); await until(() => f.prompted.length === 1);
  await turn();
  const task = f.task(receipt.tasks[0].taskId);
  assert.throws(() => f.service.resolveExecutionProfile({ requestId: task.taskId,
    conversationId: task.childConversationId, workspace: { workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' } }),
  { code: 'execution_profile_unavailable' });
});

test('delivery claims exactly the bounded returned IDs and never strands later rows', async t => {
  const f = await fixture(t), tasks = Array.from({ length: 6 }, (_, i) => ({ key: `result-${i}`, task: `result ${i}` }));
  const receipt = await spawn(f, { tasks }); await until(() => f.prompted.length === 6);
  for (const task of receipt.tasks) f.service.settle(f.scope, task.taskId,
    { state: 'completed', result: { summary: 'bounded result' }, cleanup: 'confirmed' });
  const first = await f.service.getDeliveries(f.scope, { limit: 4 });
  assert.equal(first.length, 4);
  assert.deepEqual(f.store.listRoots()[0].deliveries.map(row => row.state), ['inflight', 'inflight', 'inflight', 'inflight', 'pending', 'pending']);
  const second = f.service.claimDeliveries(f.scope, { limit: 4 });
  assert.equal(second.length, 2);
  assert.equal(new Set([...first, ...second].map(row => row.deliveryId)).size, 6);
  assert.deepEqual(f.service.claimDeliveries(f.scope), []);
  assert.throws(() => f.service.claimDeliveries(f.scope, { limit: 5 }), { code: 'invalid_delivery_limit' });
});

test('JSON escaping is budgeted before claiming and oversized rows remain pending', async t => {
  const f = await fixture(t), receipt = await spawn(f, { tasks: Array.from({ length: 4 }, (_, i) => ({ key: `escaped-${i}`, task: 'fixture' })) });
  await until(() => f.prompted.length === 4);
  for (const task of receipt.tasks) f.service.settle(f.scope, task.taskId,
    { state: 'completed', result: { summary: 'R' + '\t'.repeat(8191) }, cleanup: 'confirmed' });
  assert.throws(() => f.service.claimDeliveries(f.scope, { maxBytes: 1024 }), { code: 'delivery_response_too_large' });
  assert.equal(f.store.listRoots()[0].deliveries.filter(row => row.state === 'pending').length, 4);
  const first = await f.service.getDeliveries(f.scope);
  assert.equal(first.length, 3);
  assert.ok(Buffer.byteLength(JSON.stringify({ ok: true, deliveries: first })) < 64 * 1024);
  assert.equal(f.store.listRoots()[0].deliveries.filter(row => row.state === 'pending').length, 1);
  assert.equal(f.service.claimDeliveries(f.scope).length, 1);
});

test('byte-bounded Unicode result and body digests survive disk and receipt round trips', async t => {
  let proofCalls = 0;
  const f = await fixture(t, { verifyDelivery: async () => { proofCalls++; return { state: 'recorded' }; } });
  const receipt = await spawn(f); await until(() => f.prompted.length === 1);
  const id = receipt.tasks[0].taskId;
  assert.throws(() => f.service.settle(f.scope, id, { state: 'completed', result: { summary: '' } }), { code: 'invalid_task_result' });
  f.service.settle(f.scope, id, { state: 'completed', result: { summary: '汉😀'.repeat(4000) }, cleanup: 'confirmed' });
  assert.equal(f.task(id).result.truncated, true);
  assert.ok(Buffer.byteLength(f.task(id).result.summary) <= 8192);
  assert.equal(Buffer.from(f.task(id).result.summary).toString('utf8'), f.task(id).result.summary);
  const [row] = f.service.claimDeliveries(f.scope);
  assert.ok(Buffer.byteLength(row.summary) <= 12 * 1024);
  const digest = require('node:crypto').createHash('sha256').update(row.summary, 'utf8').digest('hex');
  assert.equal(row.digest, digest); assert.equal(row.contentDigest, digest);
  await assert.rejects(f.service.confirmDelivery(f.scope, { deliveryId: row.deliveryId, digest, summaryDigest: '0'.repeat(64) }), { code: 'delivery_not_found' });
  assert.equal(proofCalls, 0);
  assert.deepEqual(await f.service.confirmDelivery(f.scope, { deliveryId: row.deliveryId, digest, contentDigest: digest, summaryDigest: digest }), { state: 'recorded' });
  assert.equal(proofCalls, 1);
});

test('status pages obey serialized bytes and flag compacted result summaries', async t => {
  const f = await fixture(t), tasks = Array.from({ length: 14 }, (_, i) => ({ key: `page-${i}`, task: `task ${i}` }));
  const receipt = await spawn(f, { tasks });
  await until(() => f.prompted.length === tasks.length);
  const ids = f.store.listRoots()[0].tasks.map(task => task.taskId);
  for (const id of ids) f.service.settle(f.scope, id,
    { state: 'completed', result: { summary: 'R' + '\t'.repeat(3999) }, cleanup: 'confirmed' });
  let page = f.service.status(f.scope, { limit: 100 });
  assert.ok(page.cursor, 'byte budget may end the page before the protocol row limit');
  assert.ok(Buffer.byteLength(JSON.stringify(page), 'utf8') <= 24 * 1024);
  assert.equal(page.tasks[0].result.truncated, true);
  const seen = [...page.tasks.map(task => task.taskId)];
  while (page.cursor) {
    page = f.service.status(f.scope, { limit: 100, cursor: page.cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(page), 'utf8') <= 24 * 1024);
    seen.push(...page.tasks.map(task => task.taskId));
  }
  assert.equal(new Set(seen).size, tasks.length);
  assert.equal(receipt.acceptedCount, tasks.length);
  const selected = f.service.status(f.scope, { taskIds: ids });
  assert.ok(Buffer.byteLength(JSON.stringify(selected), 'utf8') <= 24 * 1024);
  assert.equal(selected.tasks.length + selected.omittedCount, ids.length);
  const cancelled = await f.service.cancel(f.scope, { taskIds: ids });
  assert.ok(Buffer.byteLength(JSON.stringify(cancelled), 'utf8') <= 24 * 1024);
  assert.equal(cancelled.tasks.length + cancelled.omittedCount, ids.length);
});

test('delivery digest mismatch is refused before any claim commits', async t => {
  let corrupt = false;
  const f = await fixture(t, { wrapStore: store => ({ ...store, readRoot(id) {
    const root = store.readRoot(id);
    if (corrupt && root?.deliveries[0]) root.deliveries[0].contentDigest = '0'.repeat(64);
    return root;
  } }) });
  const receipt = await spawn(f); await until(() => f.prompted.length === 1);
  f.service.settle(f.scope, receipt.tasks[0].taskId, { state: 'completed', result: { summary: 'result' }, cleanup: 'confirmed' });
  corrupt = true;
  assert.throws(() => f.service.claimDeliveries(f.scope), { code: 'delivery_digest_mismatch' });
  assert.deepEqual(f.store.listRoots()[0].deliveries.map(row => row.state), ['pending']);
  corrupt = false;
});

test('long polling before first spawn creates no disk root and aborts promptly', async t => {
  const f = await fixture(t), controller = new AbortController();
  assert.deepEqual(f.service.status(f.scope), { version: 1, tasks: [], cursor: null });
  const waiting = f.service.getDeliveries(f.scope, { signal: controller.signal, waitMs: 45000 });
  assert.equal(f.store.listRoots().length, 0);
  controller.abort(); await assert.rejects(waiting, { code: 'stale_parent_scope' });
  assert.equal(f.store.listRoots().length, 0);
});

test('freeze during asynchronous acceptance cannot create a late root or launch', async t => {
  const gate = deferred();
  const f = await fixture(t, { captureSelection: async () => { await gate.promise; return { provider: 'fixture', modelId: 'model-a' }; } });
  const accepting = spawn(f); f.service.freeze(f.scope); gate.resolve();
  await assert.rejects(accepting, { code: 'stale_parent_scope' });
  assert.equal(f.store.listRoots().length, 0); assert.equal(f.steps.length, 0);
});

test('Stop still attempts the original parent and every child if ledger access fails', async t => {
  let broken = false;
  const f = await fixture(t, { wrapStore: store => new Proxy(store, { get(target, key) {
    if (['readRoot', 'closeRoot', 'transact'].includes(key)) return (...args) => {
      if (broken) throw Object.assign(Error('private raw path'), { code: 'subagent_storage_write_failed' });
      return target[key](...args);
    };
    return target[key];
  } }) });
  const receipt = await spawn(f, { tasks: [{ key: 'a', task: 'a' }, { key: 'b', task: 'b' }] });
  await until(() => f.prompted.length === 2);
  broken = true; let parentStops = 0;
  const result = await f.service.stopScope(f.scope, async () => { parentStops++; throw Error('parent failure'); });
  assert.equal(parentStops, 1); assert.equal(result.parent.status, 'rejected');
  assert.equal(result.children.length, 2);
  assert.equal(result.closure.code, 'subagent_storage_write_failed');
  assert.deepEqual(new Set(f.stopped), new Set(receipt.tasks.map(task => task.taskId)));
  await assert.rejects(spawn(f, input('late'), 'late'), { code: 'stale_parent_scope' });
  broken = false;
});

test('parent Stop cleans settled runtimes without changing their terminal task result', async t => {
  const f = await fixture(t), receipt = await spawn(f); await until(() => f.prompted.length === 1);
  const id = receipt.tasks[0].taskId;
  f.service.settle(f.scope, id, { state: 'completed', result: { summary: 'completed data' }, cleanup: 'pending' });
  const result = await f.service.stopScope(f.scope);
  assert.equal(result.children.length, 1); assert.deepEqual(f.stopped, [id]);
  assert.equal(f.task(id).state, 'completed'); assert.equal(f.task(id).result.summary, 'completed data');
  assert.equal(f.task(id).cleanup, 'confirmed'); assert.equal(f.store.listRoots()[0].deliveries[0].state, 'disposed');
});

test('more than the old display window remains accessible through scope-bound pagination', async t => {
  const f = await fixture(t), tasks = Array.from({ length: 26 }, (_, i) => ({ key: `task-${i}`, task: `task ${i}` }));
  const receipt = await spawn(f, { tasks }); assert.equal(receipt.tasks.length, 26);
  const seen = []; let cursor;
  do {
    const page = f.service.status(f.scope, { limit: 10, ...(cursor ? { cursor } : {}) });
    seen.push(...page.tasks.map(task => task.taskId)); cursor = page.cursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 26);
  assert.throws(() => f.service.status({ ...f.scope }, {}), { code: 'stale_parent_scope' });
});

// Production Registry, ledger, scanner and routes. Only the adapters are peers
// in this process. A new Registry and ledger read the files after retirement.
async function recoveryFixture(t, { rejectAt, failDispose = false, failSave, holdHistory = false, holdSelection = false, holdLaunch } = {}) {
  const [{ createNativeSubagents }, { createSubagentStore }, { createRuntimeRegistry },
    { createSubagentDisplaySources }, { createSubagentRoutes }, { createSessions },
    { createModelGeneration }, { projectRuntimeEvent }] = await Promise.all([
    import('../server/subagents/orchestration.js'), import('../server/subagents/store.js'),
    import('../server/runtime-registry.js'), import('../server/subagents/display-source.js'),
    import('../server/subagents/routes.js'), import('../server/sessions.js'),
    import('../server/model-generation.js'), import('../server/session-runtime.js'),
  ]);
  const dir = require('./fixtures/test-temp.cjs').testTemp('pi-native-recovery-');
  const dataDir = path.join(dir, 'data'), cwd = path.join(dir, 'project'), agent = path.join(dir, 'agent');
  const sessions = path.join(agent, 'sessions', 'fixture');
  for (const folder of [dataDir, cwd, sessions]) fs.mkdirSync(folder, { recursive: true });
  const workspace = { projectId: 'project', repoId: 'repo', workspaceId: 'project-test', workspaceEpoch: 'epoch', cwd, root: cwd, branch: '' };
  const parentId = randomUUID(), childId = randomUUID(), timestamp = new Date().toISOString();
  const entry = (id, parentId, role, content) => ({ type: 'message', id, parentId, timestamp,
    message: { role, content, ...(role === 'assistant' ? { stopReason: 'stop' } : {}) } });
  const text = text => [{ type: 'text', text }];
  const parentPath = [entry('user', null, 'user', text('delegate')),
    entry('anchor', 'user', 'assistant', [{ type: 'toolCall', id: 'call', name: 'gui_subagent_spawn', arguments: {} }])];
  const childPath = [entry('task', null, 'user', text('Explicit task research')), entry('answer', 'task', 'assistant', text('verified'))];
  const file = id => path.join(sessions, timestamp.replace(/[:.]/g, '-') + '_' + id + '.jsonl');
  function persist(id, entries) {
    fs.writeFileSync(file(id), [{ type: 'session', version: 3, id, cwd, timestamp }, ...entries]
      .map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
  }
  persist(parentId, parentPath);
  const store = createSubagentStore({ dataDir }), releases = [], commands = [], generation = createModelGeneration();
  const proof = deferred(), facts = { attempts: 0, writesFailed: 0 }, cold = [];
  let child, blocked = false, saving = false, branch = parentPath, registry;
  if (failSave) {
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (source, target) => {
      if (saving && target === path.join(dataDir, 'conversations.json') && (failSave === 'persistent'
        || failSave === 'both' && facts.writesFailed < 2
        || failSave === 'final' && facts.writesFailed === 0 && fs.existsSync(file(childId)))) {
        facts.writesFailed++;
        throw Object.assign(Error('fixture write failed'), { code: 'EIO' });
      }
      return rename(source, target);
    });
  }
  const engine = createNativeSubagents({ store, getRegistry: () => registry,
    prepareWorkspace: async (_scope, task) => ({ ...workspace, taskLease: { release() { releases.push(task.taskId); return true; } } }) });
  registry = createRuntimeRegistry({ dataDir, publish: engine.observe, resolveExecutionProfile: engine.resolveExecutionProfile,
    async validateWorkspace() {
      if (holdLaunch === 'validate' && child && !facts.holding) { facts.holding = true; await proof.promise; }
    },
    sharedAdmission: async () => () => true, beforeStart: () => blocked ? 'maintenance' : null,
    factory: async (context, emit) => {
      const isChild = Boolean(context.executionProfile), sessionId = isChild ? childId : parentId;
      const adapter = {
        async start() {
          if (isChild && holdLaunch === 'start') { facts.holding = true; await proof.promise; }
          if (isChild && rejectAt === 'start') throw Object.assign(Error(), { code: 'runtime_start_failed' });
          emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });
        },
        getState: () => ({ state: 'ready' }), request: async () => ({ sessionId, sessionFile: file(sessionId) }),
        async sessionLocator() {
          if (!fs.existsSync(file(sessionId))) return null;
          if (isChild && holdHistory) { facts.verifying = true; await proof.promise; }
          return file(sessionId);
        },
        async executionBranch(_scope, branchEpoch, _detail, use) {
          const entries = isChild ? childPath : branch, witness = { branchEpoch, leafId: entries.at(-1).id };
          use(entries, witness);
          if (isChild) facts.branchRead = true;
          return witness;
        },
        async configureTaskSelection(model) {
          if (holdSelection) { facts.configuring = true; await proof.promise; }
          if (rejectAt === 'model') throw Object.assign(Error(), { code: 'model_selection_unavailable' });
          return model;
        },
        send(cmd, { beforeSend }) {
          beforeSend(); commands.push(cmd); generation.noteCommandAccepted(cmd);
          if (rejectAt === 'send') adapter.emit({ type: 'response', command: 'prompt', id: cmd.id,
            success: false, error: '429 PRIVATE_FIXTURE' });
        },
        async dispose() {
          if (!isChild) return;
          facts.attempts++;
          if (failDispose) throw Error('fixture disposal unconfirmed');
        },
        emit: event => emit(projectRuntimeEvent(generation.observe({ ...event, bridgeRun: 1 }))),
      };
      if (isChild) { child = adapter; saving = true; blocked = rejectAt === 'maintenance'; }
      return adapter;
    } });
  t.after(async () => {
    saving = blocked = failDispose = false; proof.resolve();
    await engine.dispose(); await registry.dispose();
    for (const reader of cold) await reader.dispose();
  });
  const open = () => registry.openProjectSession({ workspace, sessionId: parentId, sessionLocator: file(parentId) });
  const { conversationId } = await open();
  await until(() => registry.getOwner(conversationId)?.sessionId === parentId);
  const parent = { kind: 'runtime', conversationId }, original = registry.getOwner(conversationId);
  const scope = { id: randomUUID(), nativeSessionId: parentId,
    parentAnchor: { ...parent, nativeSessionId: parentId, turnId: 'user', branchId: 'anchor' } };
  engine.registerParent(scope, { valid: () => registry.getOwner(conversationId)?.runtimeId === original.runtimeId,
    witness: { owner: original }, read: async () => ({ model: { provider: 'fixture', id: 'model-a' }, thinkingLevel: 'high' }),
    getToolGuard: () => ({ captureParentBuiltins: () => ['read'] }) });
  const receipt = await engine.service.spawn(scope, { toolCallId: 'call', input: {
    tasks: [{ key: 'research', task: 'Explicit task research', access: 'read', workspace: 'shared' }],
  } });
  const taskId = receipt.tasks[0].taskId, body = { parent, taskIds: [taskId] };
  const root = () => store.readRoot(receipt.rootJobId), task = () => root().tasks[0];
  await until(() => facts.holding || commands.length || facts.configuring || ['confirmed', 'unknown'].includes(task().cleanup));
  const routesFor = (reader, ledger, live) => createSubagentRoutes({ store: ledger,
    ...createSubagentDisplaySources({ getRegistry: () => reader }),
    ...(live ? { canCancelTask: engine.canCancelTask, cancelTasks: engine.cancelFromUi } : {}) });
  const routes = routesFor(registry, store, true);
  const list = async reader => {
    const scanner = createSessions({ runtime: { getCurrentCwd: () => cwd }, dataDir,
      env: { HOME: agent, PI_CODING_AGENT_DIR: agent }, subagentSessionIds: project => reader.subagentSessionIds(project) });
    const result = await scanner.list();
    if (process.platform !== 'win32') assert.equal(result.nativeHistoryIssue, 'secure_files_unsupported');
    return result.sessions.map(value => value.sessionId);
  };
  return { dataDir, engine, registry, taskId, childId, parentId, root, task, body, routes, scope, facts, releases, commands, list, open,
    history: { parent, taskId }, emit: child.emit, childFile: file(childId),
    settle() { persist(childId, childPath); child.emit({ type: 'agent_settled', aborted: false }); },
    stop: () => { engine.invalidateParent(scope, { reason: 'parent_stopped' }); return engine.service.stopScope(scope); },
    closeParent: () => registry.close(original), restore: () => { saving = blocked = failDispose = false; },
    switchBranch: () => { branch = [parentPath[0]]; }, releaseProof: proof.resolve,
    readCold() {
      const ledger = createSubagentStore({ dataDir }), reader = createRuntimeRegistry({ dataDir });
      cold.push(reader);
      return { reader, routes: routesFor(reader, ledger, false), task: ledger.readRoot(receipt.rootJobId).tasks[0] };
    },
  };
}

for (const holdLaunch of ['validate', 'start']) for (const mode of ['parent Stop', 'single cancel']) {
  test('review I-A: ' + mode + ' owns cleanup during final ' + holdLaunch, async t => {
    const f = await recoveryFixture(t, { holdLaunch, failDispose: true });
    assert.equal(f.facts.holding, true);
    const stopping = mode === 'parent Stop' ? f.stop() : f.routes.cancel(f.body);
    await until(() => f.facts.attempts === 1 && f.task().cleanup === 'unknown');
    const child = f.task().childConversationId, retained = f.registry.getOwner(child);
    assert.ok(retained);
    f.restore(); f.releaseProof(); await stopping; await turn();
    assert.deepEqual([f.facts.attempts, f.commands.length, f.releases.length], [1, 0, 0]);
    assert.deepEqual(f.registry.getOwner(child), retained);
    const pending = f.readCold().task;
    assert.deepEqual([pending.state, pending.cleanup, pending.errorCode], ['cancelling', 'unknown', 'child_stop_unconfirmed']);
    assert.equal((await f.routes.query(f.body)).tasks[0].canCancel, true);
    await f.routes.cancel(f.body);
    const cold = f.readCold();
    assert.deepEqual([cold.task.state, cold.task.cleanup, f.facts.attempts], ['cancelled', 'confirmed', 2]);
    assert.equal((await cold.routes.query(f.body)).tasks[0].state, 'cancelled');
    assert.equal(f.registry.getOwner(child), null); assert.deepEqual(f.releases, [f.taskId]);
    assert.equal(f.root().deliveries.length, mode === 'parent Stop' ? 0 : 1);
  });
}

for (const event of ['success', 'preflight']) for (const fault of ['read-1', 'read-2', 'busy']) {
  test('review I-B: terminal ' + event + ' survives a transient ledger ' + fault, async t => {
    const f = await recoveryFixture(t), open = fs.openSync;
    const folder = path.join(f.dataDir, 'subagent-tasks'), id = f.root().rootJobId;
    let reads = 0, locks = 0, injected = false;
    const hook = t.mock.method(fs, 'openSync', (file, flags, ...args) => {
      if (f.releases.length === 1 && typeof file === 'string' && path.dirname(file) === folder) {
        if (path.basename(file) === id + '.json' && fault === 'read-' + ++reads) {
          injected = true;
          throw Object.assign(Error('fixture read'), { code: 'EIO' });
        }
        if (flags === 'wx' && path.basename(file) === '.writer-' + id + '.lock' && ++locks === 1 && fault === 'busy') {
          const fd = open(file, flags, ...args);
          try { injected = true; return open(file, flags, ...args); }
          finally { fs.closeSync(fd); fs.unlinkSync(file); }
        }
      }
      return open(file, flags, ...args);
    });
    if (event === 'success') { f.emit({ type: 'agent_start' }); f.settle(); }
    else f.emit({ type: 'response', command: 'prompt', id: f.commands[0].id, success: false, error: '429 fixture' });
    await turn(); await turn();
    hook.mock.restore();
    assert.equal(injected, true);
    const { task } = f.readCold();
    assert.deepEqual([task.state, task.errorCode, task.cleanup], event === 'success'
      ? ['completed', null, 'confirmed'] : ['failed', 'child_rate_limited', 'confirmed']);
    if (event === 'success') assert.equal(task.result.summary, 'verified');
    assert.ok(locks > 0 && locks <= 2);
    assert.deepEqual(f.releases, [f.taskId]); assert.equal(f.facts.attempts, 1);
    assert.equal(f.engine.canCancelTask(task), false);
    assert.equal(f.engine.service.claimDeliveries(f.scope).length, 1);
    assert.deepEqual(f.engine.service.claimDeliveries(f.scope), []);
    assert.equal(f.root().deliveries.length, 1);
  });
}

for (const event of ['success', 'preflight']) for (const fault of ['before', 'after', 'retry-ack']) {
  test('review I-B: terminal ' + event + ' survives a write failure ' + fault, async t => {
    const f = await recoveryFixture(t), rename = fs.renameSync;
    const ledger = path.join(f.dataDir, 'subagent-tasks', f.root().rootJobId + '.json');
    const writes = [];
    t.mock.method(fs, 'renameSync', (source, target) => {
      if (target !== ledger || f.releases.length !== 1) return rename(source, target);
      const next = JSON.parse(fs.readFileSync(source, 'utf8'));
      if (next.deliveries[0]?.state !== 'pending') return rename(source, target);
      writes.push(next.deliveries[0].deliveryId);
      if (writes.length === 1 || fault === 'retry-ack' && writes.length === 2) {
        if (fault === 'after' || writes.length === 2) rename(source, target);
        throw Object.assign(Error('fixture terminal EIO'), { code: 'EIO' });
      }
      return rename(source, target);
    });
    if (event === 'success') { f.emit({ type: 'agent_start' }); f.settle(); }
    else f.emit({ type: 'response', command: 'prompt', id: f.commands[0].id, success: false, error: '429 fixture' });
    await turn();
    assert.ok(writes.length > 0);
    const { task } = f.readCold();
    assert.deepEqual([task.state, task.errorCode, task.cleanup], event === 'success'
      ? ['completed', null, 'confirmed'] : ['failed', 'child_rate_limited', 'confirmed']);
    if (event === 'success') assert.equal(task.result.summary, 'verified');
    assert.equal(writes.length, fault === 'after' ? 1 : 2);
    assert.equal(new Set(writes).size, 1);
    assert.equal(f.facts.attempts, 1); assert.deepEqual(f.releases, [f.taskId]);
    assert.equal(f.registry.getOwner(task.childConversationId), null);
    assert.equal(f.engine.canCancelTask(task), false);
    assert.equal(f.root().deliveries.length, 1);
    const deliveries = f.engine.service.claimDeliveries(f.scope);
    assert.deepEqual(deliveries.map(row => row.deliveryId), [writes[0]]);
    assert.ok(deliveries[0].summary.includes(task.errorCode || task.result.summary));
    assert.deepEqual(f.engine.service.claimDeliveries(f.scope), []);
    assert.equal(f.root().deliveries.length, 1);
  });
}

for (const code of ['subagent_storage_unavailable', 'subagent_storage_busy']) {
  test('review I-B: a persistent ' + code + ' preserves the exact outcome for explicit recovery', async t => {
    let blocked = false, failures = 0;
    const reject = () => { failures++; throw Object.assign(Error(), { code }); };
    const f = await fixture(t, { wrapStore: store => ({ ...store,
      readRoot: id => blocked && code === 'subagent_storage_unavailable' ? reject() : store.readRoot(id),
      transact: (...args) => blocked && code === 'subagent_storage_busy' ? reject() : store.transact(...args),
    }) });
    const receipt = await spawn(f), id = receipt.tasks[0].taskId;
    await until(() => f.prompted.length === 1);
    blocked = true;
    assert.throws(() => f.service.settle(f.scope, id, {
      state: 'completed', result: { summary: 'original answer' }, cleanup: 'confirmed',
    }), { code });
    blocked = false;
    assert.equal(failures, 2);
    assert.equal(f.store.listRoots()[0].deliveries.length, 0);
    await f.service.cancel(f.scope, { taskIds: [id] });
    assert.equal(f.task(id).state, 'completed'); assert.equal(f.task(id).result.summary, 'original answer');
    assert.deepEqual(f.stopped, []);
    assert.equal(f.service.claimDeliveries(f.scope).length, 1);
    assert.deepEqual(f.service.claimDeliveries(f.scope), []);
  });
}

test('review I-B: a revoked parent cannot authorize another terminal write or delivery', async t => {
  let inject = false, attempts = 0;
  const f = await fixture(t, { wrapStore: store => ({ ...store,
    transact(...args) {
      if (!inject) return store.transact(...args);
      attempts++; f.deactivate();
      throw Object.assign(Error(), { code: 'subagent_storage_write_failed' });
    },
  }) });
  const receipt = await spawn(f), id = receipt.tasks[0].taskId;
  await until(() => f.prompted.length === 1);
  inject = true;
  assert.throws(() => f.service.settle(f.scope, id, { state: 'completed', result: { summary: 'verified' }, cleanup: 'confirmed' }),
    { code: 'subagent_storage_write_failed' });
  inject = false; assert.equal(attempts, 1);
  await f.service.stopScope(f.scope);
  assert.deepEqual(f.stopped, []); assert.equal(f.task(id).state, 'completed');
  assert.equal(f.store.listRoots()[0].closed, true); assert.deepEqual(f.store.listRoots()[0].deliveries, []);
});

test('review I-B: an uncertain replacement and transient readback cannot duplicate the outbox or leave stale control', async t => {
  let inject = false, unreadable = false, transactions = 0;
  const f = await fixture(t, { wrapStore: store => ({ ...store,
    transact(...args) {
      const root = store.transact(...args);
      if (!inject) return root;
      transactions++; unreadable = true;
      throw Object.assign(Error(), { code: 'subagent_storage_write_failed' });
    },
    readRoot(id) {
      if (unreadable) { unreadable = false; throw Object.assign(Error(), { code: 'subagent_storage_unavailable' }); }
      return store.readRoot(id);
    },
  }) });
  const receipt = await spawn(f), id = receipt.tasks[0].taskId;
  await until(() => f.prompted.length === 1);
  inject = true;
  const outcome = { state: 'completed', result: { summary: 'verified' }, cleanup: 'confirmed' };
  try { f.service.settle(f.scope, id, outcome); } finally { inject = false; }
  assert.equal(transactions, 1);
  assert.equal(f.service.canStopFromUi(f.task(id)), false);
  assert.equal(f.events.filter(event => event.task.state === 'completed').length, 1);
  assert.equal(f.service.claimDeliveries(f.scope).length, 1);
  assert.deepEqual(f.service.claimDeliveries(f.scope), []);
  assert.equal(f.store.listRoots()[0].deliveries.length, 1);
});

test('review I-B: repeated storage failure is bounded and later cancellation cannot replace a verified result', async t => {
  const f = await recoveryFixture(t), rename = fs.renameSync;
  const ledger = path.join(f.dataDir, 'subagent-tasks', f.root().rootJobId + '.json');
  const writes = [];
  let blocked = true;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === ledger && f.releases.length) {
      const next = JSON.parse(fs.readFileSync(source, 'utf8'));
      writes.push(next.deliveries[0]?.deliveryId);
      if (blocked) throw Object.assign(Error('fixture EIO'), { code: 'EIO' });
    }
    return rename(source, target);
  });
  f.emit({ type: 'agent_start' }); f.settle(); await turn(); await turn();
  assert.equal(writes.length, 2); assert.equal(f.root().deliveries.length, 0);
  assert.equal(f.facts.attempts, 1); assert.deepEqual(f.releases, [f.taskId]);
  assert.equal(f.readCold().task.state, 'running');
  blocked = false; await f.routes.cancel(f.body);
  const { task } = f.readCold();
  assert.equal(task.state, 'completed'); assert.equal(task.result.summary, 'verified');
  assert.equal(task.cleanup, 'confirmed'); assert.equal(f.root().deliveries.length, 1);
  assert.deepEqual(writes, [writes[0], writes[0], writes[0]]);
  assert.equal(f.facts.attempts, 1); assert.deepEqual(f.releases, [f.taskId]);
});

for (const mode of ['online', 'closed', 'reopened', 'other branch']) {
  test('recovery B2: failed Stop with Runtime parent ' + mode, async t => {
    const f = await recoveryFixture(t, { failDispose: true });
    await f.stop();
    assert.equal(f.task().cleanup, 'unknown'); assert.equal(f.facts.attempts, 1);
    if (mode === 'closed' || mode === 'reopened') await f.closeParent();
    if (mode === 'reopened') {
      await f.open();
      await until(() => f.registry.getOwner(f.body.parent.conversationId)?.sessionId === f.parentId);
    }
    if (mode === 'other branch') f.switchBranch();
    f.restore();
    const [row] = (await f.routes.query(f.body)).tasks;
    if (mode === 'online') {
      assert.equal(row.canCancel, true);
      const [cleaned] = (await f.routes.cancel(f.body)).tasks;
      assert.equal(cleaned.state, 'cancelled'); assert.equal(cleaned.cleanup, 'confirmed');
      assert.deepEqual(f.releases, [f.taskId]); assert.equal(f.facts.attempts, 2);
    } else {
      if (mode === 'other branch') assert.equal(row, undefined);
      else {
        assert.equal(row.canCancel, false); assert.equal(row.state, 'interrupted');
        assert.equal(f.engine.canCancelTask(f.task()), false);
        await assert.rejects(f.engine.cancelFromUi(f.task().parentAnchor, [f.taskId], [f.task()]), { code: 'stale_parent_scope' });
      }
      await assert.rejects(f.routes.cancel(f.body), { code: mode === 'other branch' ? 'task_not_found' : 'stale_parent_scope' });
      assert.equal(f.facts.attempts, 1); assert.deepEqual(f.releases, []);
    }
  });
}

for (const mode of ['parent Stop', 'single cancel']) {
  test('recovery I4: late history proof cannot repeat ' + mode, async t => {
    const f = await recoveryFixture(t, { failDispose: true, holdHistory: true });
    f.settle();
    await until(() => f.facts.branchRead && f.facts.verifying);
    if (mode === 'parent Stop') await f.stop(); else await f.routes.cancel(f.body);
    assert.equal(f.facts.attempts, 1); assert.equal(f.task().cleanup, 'unknown');
    f.restore(); f.releaseProof(); await turn();
    assert.deepEqual([f.facts.attempts, f.releases.length, f.task().state, f.task().cleanup], [1, 0, 'cancelling', 'unknown']);
    assert.ok(f.registry.getOwner(f.task().childConversationId));
    assert.equal((await f.routes.query(f.body)).tasks[0].canCancel, true);
    await f.routes.cancel(f.body);
    const { task } = f.readCold();
    assert.deepEqual([task.state, task.cleanup, f.facts.attempts], ['cancelled', 'confirmed', 2]);
    assert.deepEqual(f.releases, [f.taskId]); assert.equal(f.registry.getOwner(task.childConversationId), null);
    assert.equal(f.root().deliveries.length, mode === 'parent Stop' ? 0 : 1);
  });
}

test('recovery I4: late model configuration cannot take cleanup back from cancellation', async t => {
  const f = await recoveryFixture(t, { failDispose: true, holdSelection: true });
  await f.routes.cancel(f.body);
  assert.equal(f.facts.attempts, 1); assert.equal(f.task().cleanup, 'unknown');
  f.restore(); f.releaseProof(); await turn();
  assert.deepEqual([f.facts.attempts, f.releases.length, f.commands.length], [1, 0, 0]);
  await f.routes.cancel(f.body);
  assert.equal(f.task().state, 'cancelled'); assert.equal(f.task().cleanup, 'confirmed');
  assert.deepEqual(f.releases, [f.taskId]);
});

for (const rejectAt of ['maintenance', 'start', 'model']) for (const failDispose of [false, true]) {
  test('recovery I5/I6: ' + rejectAt + (failDispose ? ' with cleanup retry' : ' with direct cleanup'), async t => {
    const f = await recoveryFixture(t, { rejectAt, failDispose });
    const code = { maintenance: 'maintenance', start: 'runtime_start_failed', model: 'model_selection_unavailable' }[rejectAt];
    assert.equal(f.commands.length, 0); assert.equal(f.facts.attempts, 1);
    if (failDispose) {
      assert.deepEqual([f.task().state, f.task().errorCode], ['failed', code]);
      const delivery = f.root().deliveries[0];
      assert.equal(delivery.state, 'pending');
      assert.equal(f.task().cleanup, 'unknown'); assert.deepEqual(f.releases, []);
      assert.ok(f.registry.getOwner(f.task().childConversationId));
      f.restore();
      const [row] = (await f.routes.query(f.body)).tasks;
      assert.equal(row.canCancel, true);
      const getOwner = f.registry.getOwner;
      f.registry.getOwner = id => id === row.childConversationId ? { ...getOwner(id), runtimeGeneration: randomUUID() } : getOwner(id);
      try { await assert.rejects(f.routes.cancel(f.body), { code: 'stale_parent_scope' }); }
      finally { f.registry.getOwner = getOwner; }
      assert.equal(f.facts.attempts, 1);
      await f.routes.cancel(f.body);
      assert.deepEqual(f.root().deliveries, [delivery]);
    }
    const { task } = f.readCold();
    assert.deepEqual([task.state, task.errorCode, task.cleanup], ['failed', code, 'confirmed']);
    const deliveries = f.engine.service.claimDeliveries(f.scope);
    assert.equal(deliveries.length, 1); assert.ok(deliveries[0].summary.includes('State: failed'));
    assert.ok(deliveries[0].summary.includes(code));
    await f.closeParent();
    assert.equal(f.registry.liveCount(), 0); assert.deepEqual(f.releases, [f.taskId]);
    assert.equal(f.commands.length, 0); assert.equal(f.facts.attempts, failDispose ? 2 : 1);
  });
}

test('recovery P3: only a correlated generation preflight rejection finishes without agent_settled', async t => {
  const f = await recoveryFixture(t), id = f.commands[0].id;
  const rejection = { type: 'response', command: 'prompt', success: false, error: '429 PRIVATE_FIXTURE' };
  f.emit({ ...rejection, id: randomUUID() });
  await turn(); assert.equal(f.task().state, 'starting'); assert.equal(f.facts.attempts, 0);
  f.emit({ ...rejection, id }); await turn();
  const task = f.task();
  assert.deepEqual([task.state, task.errorCode, task.cleanup], ['failed', 'child_rate_limited', 'confirmed']);
  assert.deepEqual(f.releases, [f.taskId]); assert.equal(f.registry.getOwner(task.childConversationId), null);
  const deliveries = f.engine.service.claimDeliveries(f.scope);
  assert.equal(deliveries.length, 1); assert.match(deliveries[0].summary, /child_rate_limited/);
  assert.doesNotMatch(JSON.stringify(f.root()), /PRIVATE_FIXTURE/);
});

test('recovery P3: failure before command returns still owns the only task outcome', async t => {
  const f = await recoveryFixture(t, { rejectAt: 'send', failDispose: true });
  const { task } = f.readCold();
  assert.deepEqual([task.state, task.errorCode, task.cleanup], ['failed', 'child_rate_limited', 'unknown']);
  assert.equal(f.facts.attempts, 1); assert.equal(f.root().deliveries.length, 1);
  f.restore(); await f.routes.cancel(f.body);
  assert.equal(f.task().errorCode, 'child_rate_limited'); assert.equal(f.task().cleanup, 'confirmed');
  assert.deepEqual(f.releases, [f.taskId]);
});

for (const failSave of [null, 'final', 'both', 'persistent']) {
  test('recovery P4: verified native binding and history across reload, save failure ' + failSave, async t => {
    const f = await recoveryFixture(t, { failSave });
    f.settle(); await until(() => f.task().state === 'completed');
    const expected = process.platform === 'win32' ? [f.parentId] : [];
    assert.deepEqual(await f.list(f.registry), expected);
    if (failSave === 'persistent') {
      const item = f.registry.findByRequestId(f.taskId).item;
      assert.equal(item.error, 'metadata_write_failed'); assert.equal(f.task().cleanup, 'unknown');
      assert.equal((await f.routes.query(f.body)).tasks[0].canCancel, true);
      assert.deepEqual(f.releases, []); assert.ok(f.facts.writesFailed >= 3);
      const before = f.readCold();
      assert.equal(before.reader.historyTarget(f.task().childConversationId).sessionId, null);
      await assert.rejects(before.routes.history(f.history), { code: 'history_unavailable' });
      const [retry] = (await f.routes.cancel(f.body)).tasks;
      assert.equal(retry.cleanup, 'unknown'); assert.equal(retry.canCancel, true);
      assert.equal(f.facts.attempts, 1); assert.deepEqual(f.releases, []);
      f.restore(); await f.routes.cancel(f.body);
    } else assert.equal(f.facts.writesFailed, failSave === 'both' ? 2 : failSave === 'final' ? 1 : 0);
    assert.equal(f.task().cleanup, 'confirmed'); assert.deepEqual(f.releases, [f.taskId]);
    assert.equal(f.facts.attempts, 1); assert.equal(f.commands.length, 1);
    assert.equal((await f.routes.history(f.history)).entries.length, 2);
    const { reader, routes, task } = f.readCold();
    assert.deepEqual(await f.list(reader), expected);
    assert.equal((await routes.history(f.history)).entries.length, 2);
    const target = reader.historyTarget(task.childConversationId);
    assert.equal(target.sessionId, f.childId); assert.equal(target.sessionLocator, f.childFile);
    assert.equal(target.sessionIdentity.ino, fs.statSync(f.childFile).ino);
    assert.equal(task.result.summary, 'verified'); assert.equal(f.root().deliveries.length, 1);
  });
}

test('recovery P4: retry preserves the original file identity even if the same path and header reappear', async t => {
  const f = await recoveryFixture(t, { failSave: 'persistent' });
  f.settle(); await until(() => f.task().state === 'completed');
  const original = fs.statSync(f.childFile), backup = f.childFile + '.original';
  fs.renameSync(f.childFile, backup); fs.copyFileSync(backup, f.childFile);
  assert.notEqual(fs.statSync(f.childFile).ino, original.ino);
  f.restore(); await f.routes.cancel(f.body);
  const { reader, routes, task } = f.readCold();
  assert.equal(reader.historyTarget(task.childConversationId).sessionIdentity.ino, original.ino);
  await assert.rejects(routes.history(f.history), { code: 'native_history_unavailable' });
  assert.equal(task.cleanup, 'confirmed'); assert.deepEqual(f.releases, [f.taskId]);
});

test('recovery P4: shutdown flushes a pending binding when storage recovers before disposal', async t => {
  const f = await recoveryFixture(t, { failSave: 'persistent' });
  f.settle(); await until(() => f.task().state === 'completed');
  assert.equal(f.task().cleanup, 'unknown');
  f.restore(); await f.registry.dispose();
  const { routes } = f.readCold();
  assert.equal((await routes.history(f.history)).entries.length, 2);
  assert.equal(f.facts.attempts, 1); assert.equal(f.commands.length, 1);
});
