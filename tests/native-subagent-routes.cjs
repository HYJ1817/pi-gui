/* Offline GUI authority/history fixtures. No Pi, model, user session or network. */
const test = require('node:test');
const baseAssert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
let assertions = 0;
const assert = new Proxy(baseAssert, { get(target, key) { return typeof target[key] === 'function'
  ? (...args) => { const value = target[key](...args); assertions++; return value; } : target[key]; } });
test.after(() => console.log(`native-subagent-routes: ${assertions} assertions passed`));

async function fixture({ kind = 'classic', count = 1, active = true } = {}) {
  const { createSubagentRoutes } = await import('../server/subagents/routes.js');
  const sessionId = randomUUID(), conversationId = randomUUID();
  const parent = kind === 'classic' ? { kind, nativeSessionId: sessionId } : { kind, conversationId };
  const anchor = { kind, nativeSessionId: sessionId, branchId: 'assistant-anchor', turnId: 'user-anchor',
    ...(kind === 'runtime' ? { conversationId } : {}) };
  const rootJobId = randomUUID();
  const tasks = Array.from({ length: count }, (_, index) => ({ version: 1, taskId: randomUUID(), rootJobId,
    parentTaskId: null, parentAnchor: anchor, childConversationId: randomUUID(), name: `task-${index}`,
    task: `Explicit task ${index}`, access: 'read', isolation: 'shared',
    state: 'running', revision: 1, cleanup: 'pending', result: null,
    requestedModel: { provider: 'fixture', modelId: 'model' }, actualModel: null,
    createdAt: new Date(1700000000000 + index).toISOString(), executionPolicy: { secret: 'DO_NOT_EXPOSE_POLICY' } }));
  const entries = [{ id: 'user-anchor', parentId: null, type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Parent' }] } },
    { id: 'assistant-anchor', parentId: 'user-anchor', type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'spawn-call', name: 'gui_subagent_spawn', arguments: { secret: 'DO_NOT_EXPOSE_ARGS' } }] } }];
  let current = true, sourceCurrent = true;
  const childEntries = [];
  for (let i = 0; i < 63; i++) childEntries.push({ id: `entry-${i}`, parentId: i ? `entry-${i - 1}` : null,
    type: 'message', message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `Record ${i}` }] } });
  const roots = [{ rootJobId, parentAnchor: anchor, tasks }], cancelled = [];
  const options = { store: { listRoots: () => structuredClone(roots) },
    resolveParent: async () => ({ sessionId, entries, leafId: entries.at(-1)?.id ?? null, canControl: true, isCurrent: () => current }),
    resolveChild: async () => ({ entries: childEntries, leafId: childEntries.at(-1).id, identity: 'fixture-file-identity', isCurrent: () => sourceCurrent }),
    canCancelTask: () => active,
    cancelTasks: async (proven, ids) => {
      cancelled.push({ proven, ids });
      for (const task of tasks) if (ids.includes(task.taskId)) { task.state = 'cancelled'; task.cleanup = 'confirmed'; task.revision++; }
    } };
  return { routes: createSubagentRoutes(options), options, parent, anchor, tasks, entries, childEntries, roots, cancelled,
    stale: () => { current = false; }, staleChild: () => { sourceCurrent = false; },
    build: changes => createSubagentRoutes({ ...options, ...changes }) };
}

function conversationProbe() {
  const calls = { query: [], send: [], stop: [] };
  let attemptId = null;
  const status = task => ({ ok: true, version: 1, taskId: task.taskId, conversationId: task.childConversationId,
    state: attemptId ? 'running' : 'idle', canSend: !attemptId, canStop: Boolean(attemptId), attemptId });
  return { calls, startAttempt() { attemptId = randomUUID(); return attemptId; }, conversations: {
    query: async task => { calls.query.push(task.taskId); return status(task); },
    send: async (task, body, current) => {
      assert.equal(current(), true); calls.send.push({ taskId: task.taskId, requestId: body.requestId, message: body.message });
      attemptId = body.requestId;
      return { ...status(task), accepted: true, requestId: body.requestId };
    },
    stop: async (task, expected) => { calls.stop.push({ taskId: task.taskId, attemptId: expected }); attemptId = null; return status(task); },
  } };
}

async function assertReadOnlyTask(routes, parent, task, probe, cancelled) {
  const page = await routes.query({ parent });
  assert.equal(page.tasks.length, 1); assert.equal(page.tasks[0].taskId, task.taskId);
  assert.equal(page.tasks[0].canCancel, false); assert.equal(page.tasks[0].capabilities.cancel, false);
  const exact = await routes.query({ parent, taskIds: [task.taskId] });
  assert.deepEqual(exact.tasks, page.tasks, 'exact refresh preserves the same read-only projection as pagination');
  await assert.rejects(routes.cancel({ parent, taskIds: [task.taskId] }), { code: 'stale_parent_scope' });
  const idle = await routes.conversation({ parent, taskId: task.taskId });
  assert.equal(idle.ok, true); assert.equal(idle.canSend, false); assert.equal(idle.canStop, false);
  await assert.rejects(routes.conversationSend({ parent, taskId: task.taskId, requestId: randomUUID(), message: 'Must not dispatch' }), { code: 'stale_parent_scope' });
  const attemptId = probe.startAttempt();
  const active = await routes.conversation({ parent, taskId: task.taskId });
  assert.equal(active.canSend, false); assert.equal(active.canStop, false);
  await assert.rejects(routes.conversationStop({ parent, taskId: task.taskId, attemptId }), { code: 'stale_parent_scope' });
  assert.deepEqual(probe.calls.send, []); assert.deepEqual(probe.calls.stop, []); assert.equal(cancelled.length, 0);
}

test('Classic and Runtime task queries require a proved native tool anchor', async () => {
  for (const kind of ['classic', 'runtime']) {
    const f = await fixture({ kind });
    const page = await f.routes.query({ parent: f.parent });
    assert.equal(page.tasks.length, 1); assert.equal(page.tasks[0].canCancel, true);
    assert.equal(page.tasks[0].origin, 'app_owned');
    assert.equal(JSON.stringify(page).includes('DO_NOT_EXPOSE'), false);
    f.entries[1].message.content[0].name = 'external_subagent';
    assert.deepEqual((await f.routes.query({ parent: f.parent })).tasks, []);
  }
});

test('parent selection is a closed reference, never a caller supplied path/owner/scope', async () => {
  const f = await fixture();
  for (const parent of [null, {}, { ...f.parent, path: 'private.jsonl' }, { ...f.parent, owner: {} },
    { ...f.parent, nativeSessionId: '../foreign' }, { kind: 'runtime', conversationId: 'id', scope: {} }]) {
    await assert.rejects(f.routes.query({ parent }), { code: 'invalid_request' });
  }
  await assert.rejects(f.routes.query({ parent: f.parent, scope: {} }), { code: 'invalid_request' });
});

test('opening a verified ordinary native branch retains Classic child history with no Classic control', async () => {
  const f = await fixture();
  const parent = { kind: 'runtime', conversationId: randomUUID() };
  const promoted = f.build({
    resolveParent: async () => ({ ...await f.options.resolveParent(), legacyClassicHistory: true }),
  });
  const page = await promoted.query({ parent });
  assert.equal(page.tasks[0].taskId, f.tasks[0].taskId);
  assert.equal(page.tasks[0].canCancel, false);
  await assert.rejects(promoted.cancel({ parent, taskIds: [f.tasks[0].taskId] }), { code: 'stale_parent_scope' });
  assert.equal(f.cancelled.length, 0);
  f.entries[1].id = 'changed-branch';
  assert.deepEqual((await promoted.query({ parent })).tasks, []);
});

for (const kind of ['classic', 'runtime']) test(kind + ' control requires affirmative boolean proof, not missing or truthy canControl metadata', async () => {
  for (const canControl of [undefined, null, false, 0, 1, 'true', {}]) {
    const f = await fixture({ kind }), probe = conversationProbe();
    const routes = f.build({ conversations: probe.conversations, resolveParent: async request => {
      const source = await f.options.resolveParent(request);
      delete source.canControl;
      return canControl === undefined ? source : { ...source, canControl };
    } });
    await assertReadOnlyTask(routes, f.parent, f.tasks[0], probe, f.cancelled);
    const history = await routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, limit: 1 });
    assert.equal(history.entries[0].text, 'Record 0'); assert.equal(f.tasks[0].state, 'running');
  }
});

test('affirmative Classic control reaches mutations only for its matching anchor kind', async () => {
  const f = await fixture(), probe = conversationProbe();
  const routes = f.build({ conversations: probe.conversations });
  const query = await routes.query({ parent: f.parent });
  assert.equal(query.tasks[0].canCancel, true); assert.equal(query.tasks[0].capabilities.cancel, true);
  assert.equal((await routes.conversation({ parent: f.parent, taskId: f.tasks[0].taskId })).canSend, true);
  const requestId = randomUUID();
  const sent = await routes.conversationSend({ parent: f.parent, taskId: f.tasks[0].taskId, requestId, message: 'Explicit follow-up' });
  assert.equal(sent.accepted, true); assert.equal(sent.requestId, requestId);
  assert.equal((await routes.conversation({ parent: f.parent, taskId: f.tasks[0].taskId })).canStop, true);
  await routes.conversationStop({ parent: f.parent, taskId: f.tasks[0].taskId, attemptId: requestId });
  assert.deepEqual(probe.calls.send, [{ taskId: f.tasks[0].taskId, requestId, message: 'Explicit follow-up' }]);
  assert.deepEqual(probe.calls.stop, [{ taskId: f.tasks[0].taskId, attemptId: requestId }]);
  await routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] });
  assert.equal(f.cancelled.length, 1); assert.deepEqual(f.cancelled[0].proven, f.anchor);

  const old = await fixture(), deniedProbe = conversationProbe();
  const runtimeParent = { kind: 'runtime', conversationId: randomUUID() };
  const promoted = old.build({ conversations: deniedProbe.conversations,
    resolveParent: async request => ({ ...await old.options.resolveParent(request), canControl: true, legacyClassicHistory: true }) });
  await assertReadOnlyTask(promoted, runtimeParent, old.tasks[0], deniedProbe, old.cancelled);
  assert.equal((await promoted.history({ parent: runtimeParent, taskId: old.tasks[0].taskId, limit: 1 })).entries[0].text, 'Record 0');
  old.anchor.kind = 'runtime'; old.anchor.conversationId = randomUUID();
  assert.deepEqual((await promoted.query({ parent: old.parent })).tasks, [], 'Classic cannot inherit a Runtime anchor despite canControl:true');
  await assert.rejects(promoted.cancel({ parent: old.parent, taskIds: [old.tasks[0].taskId] }), { code: 'task_not_found' });
  await assert.rejects(promoted.conversationSend({ parent: old.parent, taskId: old.tasks[0].taskId, requestId: randomUUID(), message: 'Wrong anchor kind' }), { code: 'task_not_found' });
  await assert.rejects(promoted.conversationStop({ parent: old.parent, taskId: old.tasks[0].taskId, attemptId: randomUUID() }), { code: 'task_not_found' });
  assert.equal(old.cancelled.length, 0); assert.deepEqual(deniedProbe.calls.send, []); assert.deepEqual(deniedProbe.calls.stop, []);
});

test('task listing pages beyond the old 24-row display window without truncating inventory', async () => {
  const f = await fixture({ count: 61 });
  let cursor, seen = [];
  do {
    const page = await f.routes.query({ parent: f.parent, ...(cursor ? { cursor } : {}) });
    assert.ok(page.tasks.length <= 25); seen.push(...page.tasks.map(task => task.taskId)); cursor = page.cursor;
  } while (cursor);
  assert.equal(seen.length, 61); assert.equal(new Set(seen).size, 61);
  assert.deepEqual(seen, f.tasks.map(task => task.taskId));
});

test('fresh panel sees recent failures even without a child conversation, with stable older pages', async () => {
  for (const kind of ['classic','runtime']) {
    const f = await fixture({ kind, count: 28 });
    for (const task of f.tasks.slice(-3)) Object.assign(task, { state: 'failed', errorCode: 'isolation_unavailable',
      childConversationId: null, cleanup: 'confirmed' });
    const body = { parent: f.parent, recentFirst: true };
    const first = await f.routes.query(body);
    assert.equal(first.tasks.filter(task => task.state === 'failed' && task.errorCode === 'isolation_unavailable' && !task.canViewDetails).length, 3);
    const next = await f.routes.query({ ...body, cursor: first.cursor });
    assert.deepEqual([...first.tasks,...next.tasks].map(t => t.taskId), f.tasks.map(t => t.taskId).reverse());
    await assert.rejects(f.routes.query({ parent: f.parent, cursor: first.cursor }), { code: 'invalid_task_cursor' });
  }
});

test('exact inventory refreshes already-known tasks without paging or disclosing foreign anchors', async () => {
  for (const kind of ['classic', 'runtime']) {
    const f = await fixture({ kind, count: 80 }), other = await fixture({ kind });
    const last = f.tasks.at(-1);
    const page = await f.routes.query({ parent: f.parent, taskIds: [last.taskId, other.tasks[0].taskId] });
    assert.equal(page.cursor, null);
    assert.deepEqual(page.tasks.map(task => task.taskId), [last.taskId]);
    assert.equal(page.tasks[0].canCancel, true);
    assert.doesNotMatch(JSON.stringify(page), /DO_NOT_EXPOSE/);
    assert.equal(f.cancelled.length, 0);
    for (const body of [{ taskIds: [] }, { taskIds: [last.taskId, last.taskId.toUpperCase()] },
      { taskIds: [last.taskId], cursor: 'unused' }, { taskIds: [last.taskId], limit: 1 },
      { taskIds: Array.from({ length: 101 }, () => randomUUID()) }]) {
      await assert.rejects(f.routes.query({ parent: f.parent, ...body }), { code: 'invalid_request' });
    }
  }
});
test('cursors cannot be transferred to another native parent or forged into a path', async () => {
  const f = await fixture({ count: 2 });
  const page = await f.routes.query({ parent: f.parent, limit: 1 });
  assert.ok(page.cursor);
  const other = await fixture({ count: 2 });
  await assert.rejects(other.routes.query({ parent: other.parent, cursor: page.cursor }), { code: 'invalid_task_cursor' });
  for (const cursor of ['../file', '__proto__', Buffer.from(JSON.stringify({ scope: 'fake', after: f.tasks[0].taskId })).toString('base64url')]) {
    await assert.rejects(f.routes.query({ parent: f.parent, cursor }), { code: 'invalid_task_cursor' });
  }
});

test('dormant nonterminal history never claims a live cancellable process or restarts it', async () => {
  const f = await fixture({ active: false });
  const page = await f.routes.query({ parent: f.parent });
  assert.equal(page.tasks[0].state, 'interrupted'); assert.equal(page.tasks[0].recoveryRequired, true);
  assert.equal(page.tasks[0].canCancel, false); assert.equal(page.tasks[0].capabilities.cancel, false);
  assert.equal(f.tasks[0].state, 'running', 'read-only projection does not rewrite the ledger');
  await assert.rejects(f.routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] }), { code: 'stale_parent_scope' });
  assert.equal(f.cancelled.length, 0);
});

test('single-task cancellation uses the exact verified anchor and leaves its sibling alone', async () => {
  const f = await fixture({ count: 2 });
  const result = await f.routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] });
  assert.equal(result.tasks[0].state, 'cancelled'); assert.equal(f.tasks[1].state, 'running');
  assert.equal(f.cancelled.length, 1); assert.deepEqual(f.cancelled[0].proven, f.anchor);
  assert.deepEqual(f.cancelled[0].ids, [f.tasks[0].taskId]);
  const again = await f.routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] });
  assert.equal(again.tasks[0].state, 'cancelled'); assert.equal(f.cancelled.length, 1);
});

test('a mixed request routes a failed child Stop to cleanup separately from live sibling cancellation', async () => {
  const f = await fixture({ kind: 'runtime', count: 2 });
  const [failed, running] = f.tasks;
  Object.assign(failed, { state: 'cancelling', cleanup: 'unknown', errorCode: 'child_stop_unconfirmed' });
  await f.routes.cancel({ parent: f.parent, taskIds: [failed.taskId, running.taskId] });
  assert.deepEqual(f.cancelled, [failed, running].map(task => ({ proven: f.anchor, ids: [task.taskId] })));
});

test('a failed cleanup reply cannot restore control when the parent is now read-only history', async () => {
  const f = await fixture({ kind: 'classic', count: 1 });
  const [task] = f.tasks;
  Object.assign(task, { state: 'cancelling', cleanup: 'unknown', errorCode: 'child_stop_unconfirmed' });
  let live = true;
  const routes = f.build({
    resolveParent: async request => ({ ...await f.options.resolveParent(request), canControl: live }),
    cancelTasks: async () => { live = false; },
  });
  const body = { parent: f.parent, taskIds: [task.taskId] };
  assert.equal((await routes.query(body)).tasks[0].canCancel, true);
  const [reply] = (await routes.cancel(body)).tasks;
  assert.equal(reply.canCancel, false);
  assert.deepEqual(reply, (await routes.query(body)).tasks[0]);
  await assert.rejects(routes.cancel(body), { code: 'stale_parent_scope' });
  assert.equal(task.state, 'cancelling');
});

test('a foreign task in the same cancel batch rejects before any task is touched', async () => {
  const f = await fixture();
  await assert.rejects(f.routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId, randomUUID()] }), { code: 'task_not_found' });
  assert.equal(f.cancelled.length, 0); assert.equal(f.tasks[0].state, 'running');
  f.entries[0].id = 'different-user';
  await assert.rejects(f.routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] }));
  assert.equal(f.cancelled.length, 0);
});

test('terminal cleanup uses the existing action and preserves the outcome', async () => {
  const f = await fixture({ count: 2 });
  const [task, sibling] = f.tasks;
  Object.assign(task, { state: 'completed', cleanup: 'unknown', result: { summary: 'durable result', truncated: false } });
  const calls = [];
  const routes = f.build({ cancelTasks: async (_anchor, ids) => {
    calls.push(ids);
    if (calls.length === 2) { task.cleanup = 'confirmed'; task.revision++; }
  } });
  const body = { parent: f.parent, taskIds: [task.taskId] };
  assert.equal((await routes.query({ parent: f.parent })).tasks[0].canCancel, true);
  assert.equal((await routes.cancel(body)).tasks[0].cleanup, 'unknown');
  const result = (await routes.cancel(body)).tasks[0];
  assert.equal(result.state, 'completed');
  assert.equal(result.result.summary, 'durable result');
  assert.equal(result.cleanup, 'confirmed');
  assert.equal(result.canCancel, false);
  await routes.cancel(body);
  assert.deepEqual(calls, [[task.taskId], [task.taskId]]);
  assert.equal(sibling.state, 'running');
  const restarted = f.build({ canCancelTask: () => false });
  task.cleanup = 'unknown';
  assert.equal((await restarted.query({ parent: f.parent })).tasks[0].canCancel, false);
  await assert.rejects(restarted.cancel(body), { code: 'stale_parent_scope' });
});

test('parent identity is checked after asynchronous source resolution and before mutation', async () => {
  const f = await fixture();
  const routes = f.build({ resolveParent: async request => { const value = await f.options.resolveParent(request); f.stale(); return value; } });
  await assert.rejects(routes.query({ parent: f.parent }), { code: 'stale_parent_scope' });
  await assert.rejects(routes.cancel({ parent: f.parent, taskIds: [f.tasks[0].taskId] }), { code: 'stale_parent_scope' });
  assert.equal(f.cancelled.length, 0);
});

test('complete stored child process pages retain every available message in native order', async () => {
  const f = await fixture();
  let cursor, entries = [];
  do {
    const page = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, limit: 7, ...(cursor ? { cursor } : {}) });
    assert.equal(page.truncated, false); assert.deepEqual(page.execution.timeline, page.entries);
    entries.push(...page.entries); cursor = page.cursor;
  } while (cursor);
  assert.equal(entries.length, 63); assert.equal(new Set(entries.map(entry => entry.id)).size, 63);
  for (let i = 0; i < 63; i++) { assert.equal(entries[i].text, `Record ${i}`); assert.equal(entries[i].id, `entry-${i}:0`); }
});

test('tool result pairing crosses the page boundary as one response group, without raw args/details', async () => {
  const f = await fixture();
  f.childEntries.splice(0, f.childEntries.length,
    { id: 'a', parentId: null, type: 'message', message: { role: 'assistant', content: [
      { type: 'text', text: 'Before tool' }, { type: 'toolCall', id: 'call', name: 'read', arguments: { token: 'PRIVATE_ARGUMENT' } }] } },
    { id: 'b', parentId: 'a', type: 'message', message: { role: 'toolResult', toolCallId: 'call', toolName: 'read',
      content: [{ type: 'text', text: 'PRIVATE_OUTPUT' }], details: { secret: 'PRIVATE_DETAILS' }, isError: false } },
    { id: 'c', parentId: 'b', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'After tool' }] } });
  const first = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, limit: 1 });
  assert.equal(first.entries[1].kind, 'tools'); assert.equal(first.entries[1].tools[0].name, 'read');
  assert.equal(first.entries[1].tools[0].state, 'success');
  assert.equal(JSON.stringify(first).includes('PRIVATE_'), false); assert.ok(first.cursor);
  const second = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, cursor: first.cursor });
  assert.equal(second.entries.length, 1); assert.equal(second.entries[0].text, 'After tool'); assert.equal(second.cursor, null);
});

test('history cursor pins its original branch tip across appends and rejects replacement', async () => {
  const f = await fixture();
  const first = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, limit: 1 });
  f.childEntries.push({ id: 'later', parentId: 'entry-62', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'New turn' }] } });
  const rest = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, cursor: first.cursor, limit: 100 });
  assert.equal(rest.entries.length, 62); assert.equal(rest.entries.at(-1).text, 'Record 62'); assert.equal(rest.cursor, null);
  f.childEntries.splice(0, f.childEntries.length, { id: 'replacement', parentId: null, type: 'message', message: { role: 'user', content: [] } });
  await assert.rejects(f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, cursor: first.cursor }), { code: 'invalid_task_cursor' });
});

test('history cannot read a foreign task, substituted file identity or stale parent', async () => {
  const f = await fixture();
  await assert.rejects(f.routes.history({ parent: f.parent, taskId: randomUUID() }), { code: 'task_not_found' });
  const first = await f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId, limit: 1 });
  const changed = f.build({ resolveChild: async task => ({ ...await f.options.resolveChild(task), identity: 'different-file' }) });
  await assert.rejects(changed.history({ parent: f.parent, taskId: f.tasks[0].taskId, cursor: first.cursor }), { code: 'invalid_task_cursor' });
  f.staleChild();
  await assert.rejects(f.routes.history({ parent: f.parent, taskId: f.tasks[0].taskId }), { code: 'history_unavailable' });
});

test('display sources resolve dormant history without launching Pi and bind child request identity', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-display-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.jsonl'), sessionId = randomUUID(), conversationId = randomUUID(), taskId = randomUUID();
  fs.writeFileSync(file, [
    { type: 'session', version: 3, id: sessionId, cwd: dir, timestamp: new Date().toISOString() },
    { type: 'message', id: 'entry', parentId: null, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Stored result' }] } },
  ].map(row => JSON.stringify(row) + '\n').join(''));
  const stat = fs.statSync(file), target = { sessionId, sessionLocator: file, cwd: dir,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
  let generation = 1, wrongRequest = false;
  const registry = { historyTarget: id => id === conversationId ? target : null, getOwner: () => null,
    findByRequestId: id => id === taskId && !wrongRequest ? { conversationId } : null,
    start: () => assert.fail('reading must not start Pi'), resume: () => assert.fail('reading must not resume Pi') };
  const sources = createSubagentDisplaySources({ getRegistry: () => registry, classic: {
    resolveSession: id => id === sessionId ? { ...target, file } : null,
    capture: () => generation, isCurrent: value => value === generation,
  } });
  const classic = await sources.resolveParent({ kind: 'classic', nativeSessionId: sessionId });
  assert.equal(classic.entries[0].message.content[0].text, 'Stored result'); assert.equal(classic.isCurrent(), true);
  generation++; assert.equal(classic.isCurrent(), false);
  const runtime = await sources.resolveChild({ childConversationId: conversationId, taskId });
  assert.equal(runtime.entries.length, 1); assert.equal(runtime.isCurrent(), true);
  wrongRequest = true; assert.equal(runtime.isCurrent(), false);
  await assert.rejects(sources.resolveChild({ childConversationId: conversationId, taskId }), { code: 'history_unavailable' });
});

test('only a current live Classic branch grants affirmative display-source control', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const f = await fixture(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-classic-proof-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'parent.jsonl'), timestamp = new Date().toISOString();
  fs.writeFileSync(file, [{ type: 'session', version: 3, id: f.parent.nativeSessionId, cwd: dir, timestamp },
    ...f.entries.map(entry => ({ ...entry, timestamp }))].map(row => JSON.stringify(row) + '\n').join(''));
  const target = { file, cwd: dir, sessionId: f.parent.nativeSessionId };
  let generation = 1, liveCurrent = true, liveEnabled = true;
  const sources = createSubagentDisplaySources({ getRegistry: () => assert.fail('Classic proof cannot borrow Runtime authority'), classic: {
    resolveSession: id => id === target.sessionId ? target : null,
    capture: () => generation, isCurrent: witness => witness === generation,
    readLive: async () => liveEnabled ? { entries: f.entries, leafId: f.entries.at(-1).id, isCurrent: () => liveCurrent } : null,
  } });
  const live = await sources.resolveParent(f.parent);
  assert.equal(live.canControl, true); assert.equal(live.isCurrent(), true);
  const routes = f.build({ resolveParent: sources.resolveParent });
  assert.equal((await routes.query({ parent: f.parent })).tasks[0].canCancel, true);
  liveCurrent = false;
  assert.equal(live.isCurrent(), false);
  await assert.rejects(sources.resolveParent(f.parent), { code: 'history_unavailable' });
  liveCurrent = true; generation++;
  assert.equal(live.isCurrent(), false, 'a current live branch cannot revive its captured stale Classic workspace witness');
  liveEnabled = false;
  const disk = await sources.resolveParent(f.parent);
  assert.notEqual(disk.canControl, true); assert.equal(disk.entries.length, 2);
  assert.equal((await routes.query({ parent: f.parent })).tasks[0].canCancel, false);
});

test('live Classic task queries use the private branch without synchronously rescanning session roots', async () => {
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const f = await fixture();
  let generation = 1, branchCurrent = true, diskScans = 0;
  const sources = createSubagentDisplaySources({ classic: {
    capture: () => generation, isCurrent: witness => witness === generation,
    resolveSession: () => { diskScans++; throw Error('synchronous_session_scan'); },
    resolveSessionAsync: async () => { diskScans++; throw Error('unnecessary_session_scan'); },
    readLive: async id => {
      assert.equal(id, f.parent.nativeSessionId);
      return { entries: f.entries, leafId: f.entries.at(-1).id, isCurrent: () => branchCurrent };
    },
  } });
  const live = await sources.resolveParent(f.parent);
  const routes = f.build({ resolveParent: sources.resolveParent });
  assert.equal((await routes.query({ parent: f.parent })).tasks[0].canCancel, true);
  assert.equal(diskScans, 0);
  branchCurrent = false;
  assert.equal(live.isCurrent(), false);
  await assert.rejects(sources.resolveParent(f.parent), { code: 'history_unavailable' });
  branchCurrent = true; generation++;
  assert.equal(live.isCurrent(), false);
});

test('dormant Classic task queries await the secure locator and reject a project change during its read', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const f = await fixture(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-async-display-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'parent.jsonl'), timestamp = new Date().toISOString();
  fs.writeFileSync(file, [{ type: 'session', version: 3, id: f.parent.nativeSessionId, cwd: dir, timestamp },
    ...f.entries.map(entry => ({ ...entry, timestamp }))].map(row => JSON.stringify(row) + '\n').join(''));
  const stat = fs.statSync(file), target = { file, sessionId: f.parent.nativeSessionId, cwd: dir,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
  let generation = 1, changed = false, scans = 0;
  const sources = createSubagentDisplaySources({ classic: {
    capture: () => generation, isCurrent: witness => witness === generation,
    resolveSession: () => assert.fail('production dormant queries must not use a synchronous secure helper'),
    resolveSessionAsync: async () => { scans++; await Promise.resolve(); if (changed) generation++; return target; },
    readLive: async () => null,
  } });
  const routes = f.build({ resolveParent: sources.resolveParent });
  const page = await routes.query({ parent: f.parent });
  assert.equal(page.tasks.length, 1); assert.equal(page.tasks[0].canCancel, false);
  assert.ok(scans > 1, 'the asynchronous target is rechecked after suspension');
  changed = true;
  await assert.rejects(routes.query({ parent: f.parent }), { code: 'history_unavailable' });
  assert.equal(f.cancelled.length, 0);
});

test('Classic disk history stays readable through both parent entries when Runtime owns the same native session, never controllable', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const { createSubagentRoutes } = await import('../server/subagents/routes.js');
  const f = await fixture(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-promoted-parent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parentConversationId = randomUUID(), childSessionId = randomUUID(), timestamp = new Date().toISOString();
  function nativeFile(name, sessionId, entries) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, [{ type: 'session', version: 3, id: sessionId, cwd: dir, timestamp },
      ...entries.map(entry => ({ ...entry, timestamp }))].map(row => JSON.stringify(row) + '\n').join(''));
    const stat = fs.statSync(file);
    return { file, sessionLocator: file, cwd: dir, sessionId,
      sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
  }
  const parentTarget = { ...nativeFile('parent.jsonl', f.parent.nativeSessionId, f.entries),
    locator: { conversationId: parentConversationId, workspaceId: 'project-promoted-fixture' } };
  const childTarget = nativeFile('child.jsonl', childSessionId, f.childEntries);
  const owner = { backendInstance: randomUUID(), projectId: 'project-promoted-fixture', repoId: null,
    workspaceId: 'project-promoted-fixture', workspaceEpoch: randomUUID(),
    conversationId: parentConversationId, sessionId: f.parent.nativeSessionId,
    runtimeId: randomUUID(), runtimeGeneration: randomUUID() };
  let branchReads = 0, classicLiveReads = 0;
  const registry = {
    historyTarget: id => id === parentConversationId ? parentTarget : id === f.tasks[0].childConversationId ? childTarget : null,
    getOwner: id => id === parentConversationId ? owner : null,
    findByRequestId: id => id === f.tasks[0].taskId ? { conversationId: f.tasks[0].childConversationId } : null,
    executionBranch: async (expected, _detail, receive) => {
      assert.deepEqual(expected, owner); branchReads++;
      receive(structuredClone(f.entries), { leafId: f.entries.at(-1).id });
      return { leafId: f.entries.at(-1).id };
    },
    start: () => assert.fail('viewing history cannot start Pi'), resume: () => assert.fail('viewing history cannot resume Pi'),
  };
  const sources = createSubagentDisplaySources({ getRegistry: () => registry, classic: {
    resolveSession: id => id === f.parent.nativeSessionId ? parentTarget : null,
    capture: () => 'classic-b-workspace', isCurrent: witness => witness === 'classic-b-workspace',
    readLive: async id => { assert.equal(id, f.parent.nativeSessionId); classicLiveReads++; return null; },
  } });
  assert.equal(registry.getOwner(parentConversationId).sessionId, f.parent.nativeSessionId);
  const disk = await sources.resolveParent(f.parent);
  assert.equal(disk.entries[1].message.content[0].name, 'gui_subagent_spawn'); assert.notEqual(disk.canControl, true);
  for (const parent of [f.parent, { kind: 'runtime', conversationId: parentConversationId }]) {
    const probe = conversationProbe();
    const routes = createSubagentRoutes({ ...f.options, ...sources, conversations: probe.conversations });
    await assertReadOnlyTask(routes, parent, f.tasks[0], probe, f.cancelled);
    const history = await routes.history({ parent, taskId: f.tasks[0].taskId, limit: 100 });
    assert.equal(history.entries.length, 63); assert.equal(history.entries[0].text, 'Record 0');
    assert.equal(history.entries.at(-1).text, 'Record 62'); assert.equal(history.cursor, null);
    assert.deepEqual(history.execution.timeline, history.entries); assert.equal(f.tasks[0].state, 'running');
  }
  assert.ok(branchReads > 0, 'Runtime parent uses its live private branch proof');
  assert.ok(classicLiveReads > 0, 'Classic parent explicitly failed to prove a current live Classic branch');
  assert.equal(f.cancelled.length, 0);
});

test('live Runtime display uses private branch proof, never a public get_entries or unproved disk fallback', async () => {
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const conversationId = randomUUID(), sessionId = randomUUID(), owner = { conversationId, sessionId, runtimeId: 'runtime-a' };
  let currentOwner = owner, permitted = true, epoch = 1;
  const entries = [{ id: 'live-entry', parentId: null, type: 'message', message: { role: 'assistant', content: [] } }];
  const registry = { historyTarget: () => ({ sessionId, cwd: 'fixture', locator: { conversationId } }),
    getOwner: () => currentOwner, isExecutionBranchCurrent: (expected, branchEpoch) => expected === currentOwner && branchEpoch === epoch,
    executionBranch: async (expected, _detail, receive) => { assert.deepEqual(expected, currentOwner);
      if (!permitted) return null; receive(entries, { leafId: 'live-entry' }); return { leafId: 'live-entry', branchEpoch: epoch }; } };
  const sources = createSubagentDisplaySources({ getRegistry: () => registry });
  const live = await sources.resolveParent({ kind: 'runtime', conversationId });
  assert.equal(live.canControl, true);
  assert.equal(live.entries[0].id, 'live-entry'); assert.equal(live.isCurrent(), true);
  epoch++; assert.equal(live.isCurrent(), false);
  const refreshed = await sources.resolveParent({ kind: 'runtime', conversationId });
  currentOwner = { ...owner, runtimeId: 'replacement' }; assert.equal(refreshed.isCurrent(), false);
  epoch = undefined;
  const unproven = await sources.resolveParent({ kind: 'runtime', conversationId });
  assert.equal(unproven.canControl, false);
  permitted = false;
  await assert.rejects(sources.resolveParent({ kind: 'runtime', conversationId }), { code: 'history_unavailable' });
});

test('GUI routes keep existing Origin/token authentication and reject malformed UTF-8', async t => {
  const f = await fixture(), { createRouter } = await import('../server/router.js');
  const server = http.createServer(createRouter({ auth: { denyRequest: req => req.headers['x-test-token'] === 'allowed'
    && !req.headers.origin ? null : { code: 403, error: 'Forbidden' } }, subagents: f.routes }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/api/subagents/query', method: 'POST', headers }, res => {
      const chunks = []; res.on('data', data => chunks.push(data)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) }));
    }); req.on('error', reject); req.end(body);
  });
  assert.equal((await request(JSON.stringify({ parent: f.parent }))).status, 403);
  assert.equal((await request(JSON.stringify({ parent: f.parent }), { 'x-test-token': 'allowed', origin: 'https://foreign.invalid' })).status, 403);
  const accepted = await request(JSON.stringify({ parent: f.parent }), { 'x-test-token': 'allowed' });
  assert.equal(accepted.status, 200); assert.equal(accepted.body.tasks.length, 1);
  f.options.store.listRoots = () => { throw Object.assign(Error('private'), { code: 'subagent_storage_inside_project' }); };
  const blocked = await request(JSON.stringify({ parent: f.parent }), { 'x-test-token': 'allowed' });
  assert.deepEqual(blocked, { status: 409, body: { ok: false, code: 'subagent_storage_inside_project' } });
  const malformed = await request(Buffer.from([0xc3, 0x28]), { 'x-test-token': 'allowed' });
  assert.equal(malformed.status, 409); assert.equal(malformed.body.ok, false);
  assert.equal(JSON.stringify(malformed.body).includes('SyntaxError'), false);
});
