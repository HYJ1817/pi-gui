/* Native receipts only. Real service, ledger, authority and renderer. The
 * child process and both native history reads are offline doubles. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const classic = { kind: 'classic', nativeSessionId: randomUUID() };
const runtime = { kind: 'runtime', conversationId: randomUUID() };
const rootJobId = randomUUID();
const task = (state = 'completed', receipt = { state: 'recorded', revision: 3 }) => ({
  version: 1, origin: 'app_owned', taskId: randomUUID(), rootJobId, revision: 7, state, receipt,
  name: '核对任务', task: '检查输出', result: { summary: 'Tests passed. 已通过人工验收', truncated: false },
  childConversationId: randomUUID(), cleanup: 'confirmed', canCancel: false, canViewDetails: true,
});
const delta = (row, receipt, parent = classic) => ({ type: 'subagent_task', origin: 'app_owned', version: 1, parent,
  rootJobId: row.rootJobId, taskId: row.taskId, revision: row.revision, receipt });
const frame = (row, parent) => ({ type: 'subagent_task', origin: 'app_owned', version: 1, parent,
  rootJobId: row.rootJobId, taskId: row.taskId, revision: row.revision, task: row });
const displayScope = () => ({ nativeSessionId: randomUUID(), branchEpoch: 0, backendInstance: randomUUID(),
  runtimeId: randomUUID(), runtimeGeneration: randomUUID(), projectId: 'project', workspaceId: 'workspace', workspaceEpoch: '1' });

test('only committed matching delivery evidence reaches GUI query, exact refresh and metadata-only SSE', async t => {
  const { createSubagentService } = await import('../server/subagents/service.js');
  const { createSubagentAuthority } = await import('../server/subagents/authority.js');
  const { createSubagentStore } = await import('../server/subagents/store.js');
  const { createSubagentRoutes } = await import('../server/subagents/routes.js');
  const { activePath } = await import('../server/session-edit-target.js');
  const store = createSubagentStore({ dataDir: testTemp('pi-subagent-receipts-') });
  const sessionId = randomUUID();
  const scope = { id: randomUUID(), parentAnchor: { ...runtime, nativeSessionId: sessionId, branchId: 'a', turnId: 'u' } };
  const live = { leafId: 'a', entries: [
    { id: 'u', parentId: null, type: 'message', message: { role: 'user', content: 'fixture' } },
    { id: 'a', parentId: 'u', type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'spawn', name: 'gui_subagent_spawn', arguments: {} },
    ] } },
  ] };
  let durable = structuredClone(live);
  const authority = createSubagentAuthority({ captureScope: () => scope, validateScope: value => value === scope,
    readState: () => ({ sessionId }), readEntries: () => live, resolveActivePath: activePath,
    readPersistedEntries: () => ({ ...durable, identity: 'fixture' }) });
  const events = [];
  let launched = 0;
  const service = createSubagentService({
    store, validateScope: value => value === scope,
    captureSelection: () => ({ provider: 'fixture', modelId: 'model', thinkingLevel: 'high' }),
    capturePolicy: () => ({ version: 1, leaf: true, builtinTools: ['read'] }),
    prepareWorkspace: async () => ({ workspaceId: 'fixture', workspaceEpoch: 'e1' }),
    reserveChild: async () => ({ conversationId: randomUUID() }), launchChild: async () => {},
    configureChild: async (_, row) => ({ actualModel: row.requestedModel }), promptChild: async () => { launched++; },
    verifyDelivery: (value, _, receipt) => authority.reconcileDelivery(value, sessionId, receipt, async () => true),
    publish: event => events.push(event),
  });
  t.after(() => service.dispose());
  const resolveParent = () => ({ ...live, sessionId, isCurrent: () => true });
  const routes = createSubagentRoutes({ store, resolveParent });
  const query = async taskId => (await routes.query({ parent: runtime, taskIds: [taskId] })).tasks[0];
  const spawned = await service.spawn(scope, { toolCallId: 'spawn', input: {
    tasks: ['first', 'second', 'third'].map(key => ({ key, task: 'read ' + key, access: 'read' })),
  } });
  for (let i = 0; i < 100 && launched < 3; i++) await tick();
  assert.equal(launched, 3);
  const [first, second, third] = spawned.tasks;
  for (const row of spawned.tasks) service.settle(scope, row.taskId, {
    state: row === second ? 'failed' : 'completed', cleanup: 'confirmed', result: { summary: 'PRIVATE-RESULT' },
  });
  const original = await query(first.taskId);
  assert.deepEqual(original.receipt, { state: 'pending', revision: 1 });
  assert.deepEqual(events.find(e => e.taskId === first.taskId && e.task?.state === 'completed').task.receipt, original.receipt);
  assert.equal(service.status(scope, { taskIds: [first.taskId] }).tasks[0].receipt, undefined);
  const [one, two] = service.claimDeliveries(scope, { limit: 2 });
  assert.equal((await query(first.taskId)).receipt.state, 'pending');
  for (const { summary, deliveryId, digest } of [one, two]) {
    const id = randomUUID();
    live.entries.push({ id, parentId: live.leafId, type: 'custom_message', customType: 'pi-gui-subagent-delivery',
      content: JSON.stringify({ deliveryId, digest, summary }) });
    live.leafId = id;
  }
  assert.deepEqual(await service.confirmDelivery(scope, one), { state: 'delivery_unknown' });
  assert.deepEqual((await query(first.taskId)).receipt, { state: 'unknown', revision: 3 });
  durable = structuredClone(live);
  for (const row of [one, two, two]) await service.confirmDelivery(scope, row);
  const recorded = await query(first.taskId);
  assert.deepEqual(recorded.receipt, { state: 'recorded', revision: 4 });
  assert.equal(recorded.revision, original.revision);
  assert.deepEqual((await routes.query({ parent: runtime })).tasks.find(row => row.taskId === first.taskId), recorded);
  const failed = await query(second.taskId);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.receipt.state, 'recorded');
  assert.equal((await routes.query({ parent: { ...runtime, conversationId: randomUUID() } })).tasks.length, 0);
  service.freeze(scope);
  assert.equal((await query(third.taskId)).receipt.state, 'disposed');
  const deltas = events.filter(e => e.receipt);
  assert.deepEqual(deltas.map(e => e.receipt.state), ['unknown', 'recorded', 'recorded', 'disposed']);
  assert.deepEqual(deltas[1], { type: 'subagent_task', version: 1, origin: 'app_owned', taskId: first.taskId,
    revision: recorded.revision, rootJobId: recorded.rootJobId, receipt: recorded.receipt });
  assert.doesNotMatch(JSON.stringify(deltas), /PRIVATE|summary|digest|deliveryId|proof|canCancel|toolCall/i);
  for (const fault of ['digest', 'duplicate', 'root', 'version']) {
    const [root] = store.listRoots();
    const row = root.deliveries[0];
    if (fault === 'digest') row.contentDigest = '0'.repeat(64);
    if (fault === 'duplicate') root.deliveries.push({ ...row, deliveryId: randomUUID() });
    if (fault === 'root') root.rootJobId = randomUUID();
    if (fault === 'version') row.version = 2;
    const tainted = createSubagentRoutes({ store: { listRoots: () => [root] }, resolveParent });
    assert.equal((await tainted.query({ parent: runtime, taskIds: [first.taskId] })).tasks[0].receipt, undefined);
  }
});

test('receipt updates are monotone, parent-bound and cannot create rows, grant authority or claim verification', async () => {
  const { createSubagentTaskStore, projectNativeTask } = await import('../public/subagent-model.js');
  const store = createSubagentTaskStore(), row = task('completed', { state: 'pending', revision: 1 });
  const recorded = { state: 'recorded', revision: 3, proof: 'SECRET', summary: 'SECRET' };
  const frame = delta(row, recorded);
  assert.equal(store.observe(frame), false);
  assert.equal(store.peek(classic), undefined);
  store.merge(classic, [row]); store.get(runtime);
  const visible = () => store.get(classic).tasks.get(row.taskId);
  for (const patch of [{ rootJobId: randomUUID() }, { taskId: randomUUID() }, { revision: 6 }, { revision: 8 },
    { parent: runtime }, { origin: 'external' }, { version: 2 }, { type: 'tool_result' }, { task: row }]) {
    assert.equal(store.observe({ ...frame, ...patch }), false);
  }
  for (const receipt of [null, [], { state: 'recorded', revision: 0 }, { state: 'recorded', revision: 1.1 },
    { state: 'recorded', revision: Number.MAX_SAFE_INTEGER + 1 }, { state: 'verified', revision: 2 }]) {
    assert.equal(projectNativeTask({ ...row, receipt }).receipt, undefined);
  }
  assert.equal(projectNativeTask({ ...row, state: ['completed'], receipt: recorded }).state, 'unknown');
  assert.equal(projectNativeTask({ ...row, state: 'running', receipt: recorded }).receipt, undefined);
  assert.equal(visible().receipt.state, 'pending');
  assert.equal(store.observe({ ...frame, canCancel: true, verification: 'passed', review: 'accepted' }), true);
  assert.deepEqual(visible().receipt, { state: 'recorded', revision: 3 });
  assert.equal(visible().canCancel, false);
  assert.doesNotMatch(JSON.stringify(visible()), /SECRET|verification|accepted/);
  assert.equal(store.observe(frame), false);
  assert.equal(store.observe(delta(row, { state: 'disposed', revision: 4 })), false);
  assert.equal(store.merge(classic, [row], { snapshotAfter: 0 }), false);
  assert.equal(store.merge(classic, [{ ...row, revision: 8, receipt: null }]), true);
  assert.equal(store.observe(frame), false);
  assert.equal(visible().receipt, undefined);
  assert.equal(store.merge(classic, [{ ...row, revision: 8, receipt: recorded }]), true);
  assert.equal(visible().receipt.state, 'recorded');
});

test('parent cache scope includes branch, native session and backend identity', async () => {
  const { createSubagentTaskStore, subagentParentKey } = await import('../public/subagent-model.js');
  const store = createSubagentTaskStore();
  const scope = { kind: 'runtime', conversationId: runtime.conversationId, nativeSessionId: randomUUID(),
    branchId: 'branch-a', turnId: 'turn-a', branchEpoch: 3, backendInstance: 'backend-a',
    runtimeId: 'runtime-a', runtimeGeneration: 7, projectId: 'project-a', workspaceId: 'workspace-a', workspaceEpoch: 'epoch-a' };
  const changedBranch = { ...scope, branchId: 'branch-b', turnId: 'turn-b', branchEpoch: 4 };
  const changedBackend = { ...scope, backendInstance: 'backend-b', runtimeGeneration: 8 };
  const changedNative = { ...scope, nativeSessionId: randomUUID() };
  assert.notEqual(subagentParentKey(scope), subagentParentKey(changedBranch));
  assert.notEqual(subagentParentKey(scope), subagentParentKey(changedBackend));
  assert.notEqual(subagentParentKey(scope), subagentParentKey(changedNative));
  store.merge(scope, [task()]);
  assert.equal(store.get(changedBranch).tasks.size, 0);
  assert.equal(store.get(changedBackend).tasks.size, 0);
  assert.equal(store.get(changedNative).tasks.size, 0);
});

test('display scope survives normalization, stays off the wire and distinguishes both generation formats', async () => {
  const { subagentParent, subagentParentKey, subagentParentRequest, subagentParentScopeVerified } = await import('../public/subagent-model.js');
  const { taskDisplayScope } = await import('../public/subagent-scope.js');
  for (const parent of [classic, runtime]) {
    const owner = displayScope();
    if (parent === classic) owner.runtimeGeneration = '42';
    const nativeSessionId = parent.nativeSessionId || owner.nativeSessionId;
    const scope = taskDisplayScope(owner, nativeSessionId, 0);
    const target = { ...parent, scope };
    const projected = subagentParent(target);
    assert.equal(projected.scope.runtimeGeneration, owner.runtimeGeneration);
    assert.equal(subagentParentScopeVerified(projected), true);
    assert.equal(subagentParentKey(projected), subagentParentKey({ ...target, nativeSessionId, branchId: 'call', turnId: 'turn' }));
    assert.deepEqual(subagentParentRequest(projected), parent);
    assert.deepEqual(JSON.parse(JSON.stringify(projected)), parent);
    assert.equal(subagentParent({ ...target, nativeSessionId: randomUUID() }), null);
    assert.equal(subagentParent({ ...target, scope: { ...scope, runtimeGeneration: {} } }), null);
    for (const key of ['branchEpoch', 'backendInstance', 'runtimeId', 'runtimeGeneration', 'workspaceEpoch', 'workspaceId', 'projectId']) {
      const next = { ...parent, scope: { ...scope, [key]: key === 'branchEpoch' ? 1 : randomUUID() } };
      assert.notEqual(subagentParentKey(projected), subagentParentKey(next), key);
      assert.equal(subagentParentScopeVerified({ ...parent, scope: { ...scope, [key]: undefined } }), false, key);
    }
    assert.equal(subagentParentScopeVerified({ ...parent, scope: { ...scope, runtimeId: null, runtimeGeneration: null } }), true);
  }
});

test('only a same-parent same-root snapshot can reload task IDs on another branch, even across cache eviction', async () => {
  const { createSubagentTaskStore } = await import('../public/subagent-model.js');
  const store = createSubagentTaskStore(), row = task();
  const previous = { ...runtime, scope: displayScope() };
  const next = { ...runtime, scope: { ...previous.scope, branchEpoch: 1 } };
  const other = { ...next, conversationId: randomUUID() };
  const release = store.retain(previous);
  store.merge(previous, [row]);
  assert.equal(store.review(previous, store.peek(previous).tasks.get(row.taskId), 'accepted'), true);
  release();
  const keep = store.retain(next);
  try {
    const snapshot = { snapshotAfter: 0 };
    assert.equal(store.observe(frame(row, next)), false);
    assert.equal(store.merge(next, [{ ...row, rootJobId: randomUUID() }], snapshot), false);
    assert.equal(store.merge(other, [row], snapshot), false);
    assert.equal(store.peek(next).tasks.size, 0);
    const replacement = { ...row, result: { summary: 'on new branch' } };
    assert.equal(store.merge(next, [replacement], snapshot), true);
    assert.equal(store.peek(next).reviews.size, 0);
    assert.equal(store.observe(frame({ ...row, revision: 99 }, previous)), true);
    assert.equal(store.peek(next).tasks.get(row.taskId).result.summary, 'on new branch');
    for (let i = 0; i < 15; i++) store.get({ ...runtime, conversationId: randomUUID() });
    assert.equal(store.peek(previous), undefined);
    assert.equal(store.merge(other, [row], snapshot), false);
    assert.equal(store.observe(frame({ ...row, rootJobId: randomUUID(), revision: 98 }, next)), false);
    assert.equal(store.peek(next).tasks.get(row.taskId).revision, row.revision);
  } finally { keep(); }
});

test('fresh same-revision authority without a receipt revokes the old receipt and review', async () => {
  const { createSubagentTaskStore } = await import('../public/subagent-model.js');
  const store = createSubagentTaskStore(), row = task('completed', { state: 'pending', revision: 1 });
  const release = store.retain(classic);
  try {
    store.merge(classic, [row]);
    assert.equal(store.observe(delta(row, { state: 'recorded', revision: 3 })), true);
    const current = store.get(classic).tasks.get(row.taskId);
    assert.equal(store.review(classic, current, 'accepted'), true);
    const snapshotAfter = store.get(classic).eventSequence;
    assert.equal(store.merge(classic, [{ ...row, receipt: null }], { snapshotAfter }), true);
    const latest = store.get(classic);
    assert.equal(latest.tasks.get(row.taskId).receipt, undefined);
    assert.equal(latest.reviews.has(row.taskId), false);
  } finally { release(); }
});

test('receipt SSE observed after a snapshot starts wins over that snapshot missing the receipt', async () => {
  const { createSubagentTaskStore } = await import('../public/subagent-model.js');
  const store = createSubagentTaskStore(), row = task('completed', { state: 'pending', revision: 1 });
  store.merge(classic, [row]);
  const snapshotAfter = store.get(classic).eventSequence;
  assert.equal(store.observe(delta(row, { state: 'recorded', revision: 3 })), true);
  assert.equal(store.merge(classic, [{ ...row, receipt: null }], { snapshotAfter }), false);
  assert.deepEqual(store.get(classic).tasks.get(row.taskId).receipt, { state: 'recorded', revision: 3 });
});

test('one visible summary per parent, temporary manual decisions, read failure and A-B-A inventory races', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/' });
  Object.assign(global, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent,
    HTMLElement: dom.window.HTMLElement, requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout });
  t.after(() => dom.window.close());
  const { createSubagentTaskStore } = await import('../public/subagent-model.js');
  const { createSubagentTasks } = await import('../public/subagent-tasks.js');
  const { setUiLanguage } = await import('../public/ui-language.js');
  const store = createSubagentTaskStore(), reads = [], host = document.createElement('main');
  document.body.append(host);
  const panel = createSubagentTasks({ store, getHost: () => host,
    query: request => new Promise(resolve => reads.push({ request, resolve })) });
  t.after(() => panel.dispose());
  const pending = task('completed', { state: 'pending', revision: 1 });
  const other = task('completed', null);
  const rows = [pending, other, task('failed'), task('running'), task('unknown')];
  const recorded = { state: 'recorded', revision: 3 };
  const response = (tasks, cursor = null) => ({ ok: true, version: 1, tasks, cursor });
  const summary = () => host.querySelector('.native-subagent-summary')?.textContent;
  const first = () => host.querySelector('.tl-native-subagent');
  const decision = value => first().querySelector('[data-decision="' + value + '"]');
  panel.setParent(classic);
  assert.equal(host.childElementCount, 0);
  store.observe(delta(pending, recorded));
  reads[0].resolve(response(rows, 'next')); await tick();
  assert.equal(host.querySelectorAll('.native-subagent-summary').length, 1);
  assert.match(host.querySelector('.native-subagent-group-toggle').textContent, /已显示 5 项/);
  assert.match(summary(), /完成 2.*失败 1.*运行中 1.*未知 1.*已收录 2.*收录未知 1.*待验证 2.*待验收 2/);
  assert.equal(host.querySelectorAll('.native-subagent-review').length, 1);
  first().querySelector('.tl-toggle').click();
  const accept = decision('accepted');
  accept.focus(); accept.click();
  assert.match(summary(), /待验证 2.*已通过 1.*待验收 1/);
  assert.equal(accept.getAttribute('aria-pressed'), 'true');
  assert.equal(store.observe(delta(pending, recorded)), false);
  assert.equal(document.activeElement, accept);
  setUiLanguage('en');
  assert.equal(document.activeElement, accept);
  assert.match(summary(), /Unverified 2.*Accepted 1/);
  decision('rejected').click();
  assert.match(summary(), /Needs changes 1/);
  decision('rejected').click(); assert.match(summary(), /Manual reviewPending 2/);
  setUiLanguage('zh-CN'); accept.click();
  assert.equal(reads.length, 1);
  assert.equal(dom.window.localStorage.length, 0);
  assert.deepEqual([...store.get(classic).reviews.values()], ['accepted']);
  const toggle = host.querySelector('.native-subagent-group-toggle');
  toggle.click(); assert.equal(host.querySelector('.native-subagent-list').hidden, true);
  assert.equal(host.querySelector('.native-subagent-summary').hidden, false);
  toggle.click();
  panel.setParent(classic, { readOnly: true });
  assert.equal(decision('accepted'), null);
  accept.click(); assert.match(summary(), /已通过 1/);
  panel.setParent(classic);
  const refresh = panel.refresh();
  reads[1].resolve({ ok: false }); assert.equal(await refresh, false);
  assert.match(summary(), /未知 5/); assert.doesNotMatch(summary(), /已收录|已通过/);
  assert.equal(decision('accepted').getAttribute('aria-disabled'), 'true');
  assert.match(host.textContent, /读取失败/);
  const obsolete = panel.refresh();
  panel.setParent(runtime);
  reads[3].resolve(response([task('cancelled')])); await tick();
  assert.match(summary(), /取消 1/); assert.doesNotMatch(summary(), /已通过/);
  panel.setParent(classic);
  assert.equal(reads.length, 5);
  reads[4].resolve(response([{ ...pending, revision: 8, receipt: recorded }, ...rows.slice(1)])); await tick();
  reads[2].resolve(response([{ ...pending, revision: 99 }], 'obsolete'));
  assert.equal(await obsolete, false);
  assert.equal(store.get(classic).tasks.get(pending.taskId).revision, 8);
  assert.equal(store.get(classic).cursor, null);
  assert.equal(store.get(classic).reviews.size, 0);
  accept.click(); assert.doesNotMatch(summary(), /已通过/);
  assert.equal(store.observe(delta(pending, recorded)), false);
  assert.match(summary(), /待验证 2.*待验收 2/);
  assert.equal(host.querySelectorAll('.native-subagent-summary').length, 1);

  await t.test('a fresh same-revision query removes stale badges, decisions and result text, including exact-ID reads', async () => {
    const current = { ...pending, revision: 8, receipt: recorded };
    for (const receipt of [undefined, { state: 'recorded', revision: 0 }]) {
      const oldAccept = decision('accepted');
      oldAccept.click();
      assert.match(summary(), /已通过 1/);
      const refresh = panel.refresh();
      assert.doesNotMatch(host.textContent, /Tests passed/);
      reads.at(-1).resolve(response(rows.slice(1))); await tick();
      assert.deepEqual(reads.at(-1).request.taskIds, [current.taskId]);
      reads.at(-1).resolve(response([{ ...current, receipt, result: null }]));
      assert.equal(await refresh, true);
      assert.equal(decision('accepted'), null);
      oldAccept.click();
      assert.doesNotMatch(summary(), /已通过/);
      assert.doesNotMatch(first().textContent, /Tests passed|已收录|已通过/);
      assert.match(first().textContent, /收录未知/);
      assert.equal(store.get(classic).reviews.size, 0);
      const restore = panel.refresh();
      reads.at(-1).resolve(response([current, ...rows.slice(1)]));
      assert.equal(await restore, true);
      assert.match(first().textContent, /Tests passed/);
    }
  });

  await t.test('branch replacement invalidates detached controls, old reads, cleanup, history and stale SSE', async t => {
    const { openSubagentHistory } = await import('../public/subagent-history.js');
    const firstParent = { ...runtime, scope: displayScope() };
    const secondParent = { ...runtime, scope: { ...firstParent.scope, branchEpoch: 1 } };
    const original = { ...task(), result: { summary: 'FIRST-RESULT' }, canCancel: true, cleanup: 'unknown' };
    const replacement = { ...original, result: { summary: 'SECOND-RESULT' } };
    const tasks = createSubagentTaskStore(), requests = [], histories = [], cancels = [];
    const view = createSubagentTasks({ store: tasks, getHost: () => document.body,
      query: body => new Promise(resolve => requests.push({ body, resolve })),
      cancel: body => new Promise(resolve => cancels.push({ body, resolve })),
      openHistory: options => openSubagentHistory({ ...options,
        read: (body, { signal }) => new Promise(resolve => histories.push({ body, signal, resolve })) }) });
    t.after(() => view.dispose());
    const find = selector => view.node.querySelector(selector);
    const complete = async row => { requests.at(-1).resolve(response([row])); await tick(); };
    view.setParent(firstParent);
    assert.deepEqual(requests.at(-1).body.parent, runtime);
    await complete(original);
    assert.match(view.node.textContent, /FIRST-RESULT/);
    const oldDetails = find('.native-subagent-details'), oldCancel = find('.native-subagent-cancel');
    oldDetails.click();
    assert.deepEqual(histories[0].body, { parent: runtime, taskId: original.taskId, limit: 50 });
    oldCancel.click();
    assert.deepEqual(cancels[0].body, { parent: runtime, taskIds: [original.taskId] });
    const expired = view.refresh(), obsolete = requests.at(-1);
    assert.doesNotMatch(view.node.textContent, /FIRST-RESULT/);
    view.setParent(secondParent);
    assert.equal(histories[0].signal.aborted, true);
    assert.equal(document.querySelector('.native-subagent-history'), null);
    assert.equal(view.node.hidden, true);
    await complete(replacement);
    oldDetails.click(); oldCancel.click();
    assert.equal(histories.length, 1);
    assert.equal(cancels.length, 1);
    histories[0].resolve({ version: 1, entries: [{ id: 'old', kind: 'assistant', text: 'STALE-HISTORY' }] });
    tasks.observe(frame({ ...original, revision: 9 }, firstParent));
    assert.match(view.node.textContent, /SECOND-RESULT/);
    assert.doesNotMatch(document.body.textContent, /STALE-HISTORY|FIRST-RESULT/);
    view.setParent(firstParent);
    assert.doesNotMatch(view.node.textContent, /FIRST-RESULT|SECOND-RESULT/);
    await complete({ ...original, revision: 9 });
    obsolete.resolve(response([{ ...original, revision: 10 }]));
    cancels[0].resolve(response([{ ...original, revision: 11, cleanup: 'confirmed' }]));
    assert.equal(await expired, false); await tick();
    assert.equal(tasks.get(firstParent).tasks.get(original.taskId).revision, 9);
    const failed = view.refresh();
    requests.at(-1).resolve({ ok: false });
    assert.equal(await failed, false);
    assert.doesNotMatch(view.node.textContent, /FIRST-RESULT/);
    const denied = view.refresh();
    await complete({ ...original, revision: 9, canViewDetails: false });
    assert.equal(await denied, true);
    assert.equal(tasks.get(firstParent).tasks.get(original.taskId).result, null);
    assert.equal(find('.native-subagent-details').hidden, true);
    assert.equal(find('.native-subagent-review'), null);
    assert.doesNotMatch(view.node.textContent, /FIRST-RESULT/);
    const incomplete = { ...runtime, scope: { ...firstParent.scope, branchEpoch: null } };
    view.setParent(incomplete, { readOnly: true });
    await complete(original);
    assert.doesNotMatch(view.node.textContent, /FIRST-RESULT/);
    assert.equal(find('.native-subagent-details').hidden, false);
    assert.equal(find('.native-subagent-cancel').hidden, true);
  });
});
