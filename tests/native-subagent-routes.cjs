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
    resolveParent: async () => ({ sessionId, entries, leafId: entries.at(-1)?.id ?? null, isCurrent: () => current }),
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

test('live Runtime display uses private branch proof, never a public get_entries or unproved disk fallback', async () => {
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const conversationId = randomUUID(), sessionId = randomUUID(), owner = { conversationId, sessionId, runtimeId: 'runtime-a' };
  let currentOwner = owner, permitted = true;
  const entries = [{ id: 'live-entry', parentId: null, type: 'message', message: { role: 'assistant', content: [] } }];
  const registry = { historyTarget: () => ({ sessionId, cwd: 'fixture', locator: { conversationId } }),
    getOwner: () => currentOwner,
    executionBranch: async (expected, _detail, receive) => { assert.deepEqual(expected, currentOwner);
      if (!permitted) return null; receive(entries, { leafId: 'live-entry' }); return { leafId: 'live-entry' }; } };
  const sources = createSubagentDisplaySources({ getRegistry: () => registry });
  const live = await sources.resolveParent({ kind: 'runtime', conversationId });
  assert.equal(live.entries[0].id, 'live-entry'); assert.equal(live.isCurrent(), true);
  currentOwner = { ...owner, runtimeId: 'replacement' }; assert.equal(live.isCurrent(), false);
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
  const malformed = await request(Buffer.from([0xc3, 0x28]), { 'x-test-token': 'allowed' });
  assert.equal(malformed.status, 409); assert.equal(malformed.body.ok, false);
  assert.equal(JSON.stringify(malformed.body).includes('SyntaxError'), false);
});
