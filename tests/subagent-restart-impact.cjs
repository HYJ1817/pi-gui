'use strict';
// 原生子任务重启影响查询。仅替换 HTTP 传输，保留父作用域、调度、落盘和清理链。
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test } = require('node:test');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { tick, until, modules } = require('./fixtures/subagent-restart.cjs');
const idle = { tasks: [], deliveries: [], unknown: false };

async function fixture(t) {
  const { createNativeSubagents, createSubagentStore, createSubagentConversations,
    createSubagentConversationStore, createSubagentAuthority, createRpcBridge } = await modules;
  const dataDir = testTemp('pi-subagent-impact-');
  const workspace = { projectId: 'p', repoId: 'r', workspaceId: 'project-p', workspaceEpoch: 'epoch',
    cwd: dataDir, root: dataDir, branch: '' };
  const effects = [], children = new Map(), owners = new Map(), parents = [];
  const f = { effects, owners, children, commands: [] };
  const disk = createSubagentStore({ dataDir });
  const journal = createSubagentConversationStore({ dataDir });
  function observed(store) {
    return Object.fromEntries(Object.entries(store).map(([name, fn]) => [name, (...args) => {
      effects.push(name);
      if (f.failWrite === name) throw Object.assign(Error(), { code: 'subagent_storage_write_failed' });
      const result = fn(...args);
      if (f.lostAck === name) throw Object.assign(Error(), { code: 'subagent_storage_write_failed' });
      return result;
    }]));
  }
  const registry = {
    async reserveInternal({ requestId }) {
      const row = { conversationId: randomUUID(), item: { workspace }, sessionId: randomUUID() };
      children.set(requestId, row);
      return row;
    },
    findByRequestId: id => children.get(id),
    historyTarget(conversationId) {
      const row = [...children.values()].find(item => item.conversationId === conversationId);
      return { sessionId: row.sessionId, sessionLocator: path.join(dataDir, 'child.jsonl'),
        sessionIdentity: { dev: 1, ino: 2 }, locator: { conversationId } };
    },
    getOwner: id => owners.get(id),
    async launchReserved({ requestId, conversationId }) {
      const owner = { conversationId, runtimeId: randomUUID(), runtimeGeneration: randomUUID(),
        sessionId: children.get(requestId).sessionId };
      owners.set(conversationId, owner);
      return { owner };
    },
    getAdapter: () => ({ getState: () => ({ state: 'ready' }), configureTaskSelection: async model => model }),
    async command(owner, command) { f.commands.push({ owner, command }); },
    async executionBranch(_owner, _cursor, capture) {
      capture([{ type: 'message', message: { role: 'user', content: 'same work' } },
        { type: 'message', message: { role: 'assistant', content: 'done', stopReason: 'stop' } }]);
      return { branchEpoch: 1 };
    },
    async close(owner) {
      effects.push('close');
      await f.closing?.(owner);
      owners.delete(owner.conversationId);
    },
  };
  const common = { getRegistry: () => registry, prepareWorkspace: async () => workspace,
    publish(event) { effects.push(event.type); f.onPublish?.(event); } };
  const conversations = createSubagentConversations({ ...common, journal: observed(journal) });
  const engine = createNativeSubagents({ ...common, store: observed(disk),
    stopConversations: conversations.stopParent });
  async function open(conversationId = randomUUID(), nativeSessionId = randomUUID()) {
    let transport, scope;
    const entries = [{ id: 'turn', parentId: null, type: 'message', message: { role: 'user', content: 'start' } }];
    const parent = engine.createParent({ kind: 'runtime', conversationId, workspace,
      launch: { bind(options) {
        transport = options;
        return { invalidate: reason => options.onInvalidate(scope, { reason }),
          suspend: reason => options.onInvalidate(scope, { reason }), dispose: async () => {} };
      } },
      capture: sessionId => ({ sessionId }), isCurrent: witness => witness.sessionId === nativeSessionId,
      getToolGuard: () => ({ assertControlCall() {}, captureParentBuiltins: () => ['read', 'ls'] }),
      async read(type) {
        effects.push(type);
        if (type === 'get_state' && f.selection) await f.selection.promise;
        return type === 'get_state' ? { sessionId: nativeSessionId, model: { provider: 'fixture', id: 'm' }, thinkingLevel: 'high' }
          : { entries, leafId: entries.at(-1).id };
      },
    });
    parents.push(parent);
    scope = await createSubagentAuthority(transport).verifyHello(nativeSessionId);
    function call(tool, input) {
      const toolCallId = randomUUID();
      entries.push({ type: 'message', parentId: entries.at(-1).id, id: f.entryId || randomUUID(), message: {
        role: 'assistant', content: [{ type: 'toolCall', id: toolCallId, name: tool, arguments: input }],
      } });
      return transport.dispatch(scope, { tool, toolCallId, input });
    }
    return { parent, scope, conversationId, nativeSessionId, impact: () => parent.restartImpact(),
      status: () => call('gui_subagent_status', {}),
      async spawn() {
        const tasks = [{ key: 'same', name: 'same', task: 'same work', access: 'read', workspace: 'shared' }];
        return (await call('gui_subagent_spawn', { tasks })).tasks[0].taskId;
      },
      rpc: createRpcBridge({ runtime: { getCurrentCwd: () => dataDir }, publish() {}, subagentLaunch: parent }),
    };
  }
  let sequence = 0;
  function emit(id, type) {
    const event = { type: 'runtime_event', owner: owners.get(children.get(id).conversationId),
      eventSequence: ++sequence, event: { type } };
    engine.observe(event); conversations.observe(event);
  }
  t.after(async () => {
    f.closing = null; f.failWrite = false;
    await Promise.all(parents.map(parent => parent.dispose()));
    await conversations.dispose(); await engine.dispose();
  });
  return Object.assign(f, { open, emit, engine, conversations,
    task: id => disk.listRoots().flatMap(root => root.tasks).find(task => task.taskId === id) });
}

test('hello、查状态和长轮询没有可中断工作，查询不建立任务或领取交付', async t => {
  const f = await fixture(t), a = await f.open();
  assert.deepEqual(a.impact(), idle);
  await a.status();
  const abort = new AbortController();
  const poll = f.engine.service.getDeliveries(a.scope, { waitMs: 1000, signal: abort.signal });
  const before = f.effects.slice();
  assert.deepEqual(a.impact(), idle);
  assert.deepEqual(f.effects, before);
  abort.abort();
  await assert.rejects(poll, { code: 'stale_parent_scope' });
});

test('同一工作从排队到执行、等待、进度和收尾保持身份，同名替换与其他父会话隔离', async t => {
  const f = await fixture(t), a = await f.open(), b = await f.open();
  const id = await a.spawn(), first = a.impact();
  assert.equal(first.tasks.length, 1);
  assert.equal(first.unknown, false);
  assert.deepEqual(b.impact(), idle);
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'turn_start'); await tick();
  f.engine.service.recordWaiting(a.scope, id, { waiting: true });
  assert.equal(f.task(id).state, 'waiting');
  assert.equal(a.impact().tasks[0], first.tasks[0]);
  f.engine.service.recordWaiting(a.scope, id, { waiting: false });
  const gate = Promise.withResolvers();
  f.closing = () => gate.promise;
  f.emit(id, 'agent_settled'); await tick();
  try {
    assert.ok(f.effects.includes('close'));
    assert.equal(a.impact().tasks[0], first.tasks[0]);
  } finally { gate.resolve(); }
  await until(() => f.task(id).cleanup === 'confirmed');
  assert.equal(a.impact().tasks.length, 0);
  const next = await a.spawn();
  assert.notEqual(next, id);
  assert.equal(a.impact().tasks.length, 1);
  assert.notEqual(a.impact().tasks[0], first.tasks[0]);
  assert.deepEqual(b.impact(), idle);
});

test('待交付、在途和回执不明保持同一身份，持久回执后移除，不读盘也不回放', async t => {
  const f = await fixture(t), a = await f.open(), id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled');
  await until(() => f.task(id).cleanup === 'confirmed');
  const before = f.effects.slice(), pending = a.impact();
  assert.equal(pending.deliveries.length, 1);
  assert.equal(pending.unknown, false);
  assert.deepEqual(pending.tasks, []);
  assert.deepEqual(a.impact(), pending);
  assert.deepEqual(f.effects, before);
  const [receipt] = f.engine.service.claimDeliveries(a.scope);
  assert.equal(a.impact().deliveries[0], pending.deliveries[0]);
  assert.deepEqual(f.engine.service.claimDeliveries(a.scope), []);
  assert.equal(a.impact().unknown, true);
  assert.equal(a.impact().deliveries[0], pending.deliveries[0]);
  await f.engine.confirmReceipt(a.scope, { ...receipt, nativeSessionId: a.nativeSessionId,
    proof: { sourceIdentity: 'fixture', entryId: 'receipt' } });
  assert.deepEqual(a.impact(), idle);
  const next = await a.spawn();
  await until(() => f.commands.length === 2);
  f.emit(next, 'agent_start'); f.emit(next, 'agent_settled');
  await until(() => f.task(next).cleanup === 'confirmed');
  const replacement = a.impact();
  assert.equal(replacement.deliveries.length, 1);
  assert.notEqual(replacement.deliveries[0], pending.deliveries[0]);
});

test('追问只计当前锚点上的实际尝试，查看、历史和其他父会话不计，同一子任务再问要换代', async t => {
  const f = await fixture(t), a = await f.open(), b = await f.open();
  const id = await a.spawn();
  await b.status();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled');
  await until(() => f.task(id).cleanup === 'confirmed');
  const task = f.task(id), before = a.impact();
  assert.equal(f.conversations.query(task).canSend, true);
  assert.deepEqual(a.impact(), before);
  const send = () => f.conversations.send(task, { requestId: randomUUID(), message: 'again' }, () => true);
  send();
  const first = a.impact();
  assert.equal(first.tasks.length, 1);
  assert.deepEqual(first.deliveries, before.deliveries);
  assert.deepEqual(b.impact(), idle);
  await until(() => f.commands.length === 2);
  const effects = f.effects.slice();
  assert.equal(a.impact().tasks[0], first.tasks[0]);
  assert.deepEqual(f.effects, effects);
  f.emit(id, 'agent_settled'); await tick();
  assert.deepEqual(a.impact(), before);
  send();
  assert.equal(a.impact().tasks.length, 1);
  assert.notEqual(a.impact().tasks[0], first.tasks[0]);
  await until(() => f.commands.length === 3);
  f.closing = () => { throw Error('fixture_cleanup_unconfirmed'); };
  f.emit(id, 'agent_settled'); await tick();
  assert.equal(a.impact().unknown, true);
  assert.deepEqual(b.impact(), idle);
});

test('收尾落盘失败保留原任务身份和未知，核验不重试写入或清理', async t => {
  const f = await fixture(t), a = await f.open(), id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start');
  const first = a.impact();
  f.failWrite = 'transact';
  f.emit(id, 'agent_settled'); await tick();
  const effects = f.effects.slice();
  assert.equal(a.impact().unknown, true);
  assert.equal(a.impact().tasks[0], first.tasks[0]);
  assert.deepEqual(f.effects, effects);
  assert.equal(f.owners.size, 0);
});

test('RPC stop 在撤销作用域后仍等子 close，未清理完不能报空闲', async t => {
  const f = await fixture(t), a = await f.open();
  await a.spawn(); await until(() => f.commands.length === 1);
  const first = a.impact(), gate = Promise.withResolvers();
  f.closing = () => gate.promise;
  let settled = false;
  const stopping = a.rpc.stop().then(() => { settled = true; });
  try {
    await tick();
    assert.equal(settled, false);
    assert.equal(f.effects.filter(effect => effect === 'close').length, 1);
    assert.equal(a.impact().tasks[0], first.tasks[0]);
    assert.equal(a.impact().unknown, true);
  } finally { gate.resolve(); await stopping; }
  assert.equal(f.owners.size, 0);
  assert.equal(a.impact().tasks.length, 0);
  const replacement = await f.open(a.conversationId, a.nativeSessionId);
  assert.deepEqual(replacement.impact(), idle);
});

test('请求已进入选择核验时可见，接纳和排队不重复计数或换身份', async t => {
  const f = await fixture(t), a = await f.open(), b = await f.open();
  f.selection = Promise.withResolvers();
  const spawning = a.spawn();
  await tick();
  const pending = a.impact();
  f.selection.resolve();
  await spawning;
  assert.equal(pending.tasks.length, 1);
  assert.deepEqual(b.impact(), idle);
  assert.equal(a.impact().tasks.length, 1);
  assert.equal(a.impact().tasks[0], pending.tasks[0]);
});

test('回执写成后报错先标未知，正常重读确认后不再列作待交付', async t => {
  const f = await fixture(t), a = await f.open(), id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled'); await tick();
  const [receipt] = f.engine.service.claimDeliveries(a.scope);
  const confirm = () => f.engine.confirmReceipt(a.scope, { ...receipt, nativeSessionId: a.nativeSessionId,
    proof: { sourceIdentity: 'fixture', entryId: 'receipt' } });
  f.lostAck = 'transact';
  try { await assert.rejects(confirm(), { code: 'subagent_storage_write_failed' }); }
  finally { f.lostAck = false; }
  assert.equal(a.impact().unknown, true);
  assert.equal(a.impact().deliveries.length, 1);
  assert.equal((await confirm()).state, 'recorded');
  assert.deepEqual(a.impact(), idle);
});

test('同锚点重开与重放发送不转移正在执行的追问', async t => {
  const f = await fixture(t), a = await f.open();
  f.entryId = randomUUID();
  const id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled');
  await until(() => f.task(id).cleanup === 'confirmed');
  const b = await f.open(a.conversationId, a.nativeSessionId);
  await b.status();
  assert.deepEqual(b.scope.parentAnchor, a.scope.parentAnchor);
  const body = { requestId: randomUUID(), message: 'again' };
  const send = capture => f.conversations.send(f.task(id), body, () => true, capture);
  assert.throws(() => send(() => null), { code: 'stale_parent_scope' });
  assert.equal(send(() => a.parent.followupScope(a.nativeSessionId)).accepted, true);
  await until(() => f.commands.length === 2);
  assert.equal(send(() => assert.fail('replay cannot rebind')).accepted, true);
  assert.equal(a.impact().tasks.length, 1);
  assert.deepEqual(b.impact(), idle);
  await b.parent.dispose();
  assert.equal(f.owners.size, 1);
  assert.equal(f.commands.length, 2);
  await a.parent.dispose();
  assert.equal(f.owners.size, 0);
});

test('同锚点的新实例不能代替原实例重试追问清理', async t => {
  const f = await fixture(t), a = await f.open();
  f.entryId = randomUUID();
  const id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled');
  await until(() => f.task(id).cleanup === 'confirmed');
  f.conversations.send(f.task(id), { requestId: randomUUID(), message: 'again' }, () => true);
  await until(() => f.commands.length === 2);
  let attempts = 0;
  f.closing = () => { if (++attempts === 1) throw Error('fixture_cleanup_unconfirmed'); };
  a.parent.invalidate('session_changed');
  await tick();
  assert.equal(attempts, 1);
  const b = await f.open(a.conversationId, a.nativeSessionId);
  await b.status();
  assert.deepEqual(b.scope.parentAnchor, a.scope.parentAnchor);
  assert.deepEqual(b.impact(), idle);
  await b.parent.dispose();
  assert.equal(attempts, 1);
  assert.equal(a.impact().tasks.length, 1);
  await a.parent.dispose();
  assert.equal(attempts, 2);
  assert.equal(f.owners.size, 0);
});

test('接纳写入失败未落盘，业务读回后没有虚构任务或交付', async t => {
  const f = await fixture(t), a = await f.open(), b = await f.open();
  f.failWrite = 'acceptIntents';
  try { await assert.rejects(a.spawn(), { code: 'subagent_storage_write_failed' }); }
  finally { f.failWrite = false; }
  assert.deepEqual(a.impact(), { ...idle, unknown: true });
  assert.deepEqual(b.impact(), idle);
  await a.status();
  assert.deepEqual(a.impact(), idle);
  assert.equal(f.children.size, 0);
});

test('接纳已落盘却丢失回执，重试返回排队时已可见，执行后身份不变且只启动一次', async t => {
  const f = await fixture(t), a = await f.open();
  await a.status();
  const input = { tasks: [{ key: 'same', task: 'same work', access: 'read' }] };
  const submit = () => f.engine.service.spawn(a.scope, { input, toolCallId: 'lost-accept' });
  f.lostAck = 'acceptIntents';
  try { await assert.rejects(submit(), { code: 'subagent_storage_write_failed' }); }
  finally { f.lostAck = false; }
  assert.equal(f.commands.length, 0);
  const effects = f.effects.slice();
  assert.equal(a.impact().unknown, true);
  assert.deepEqual(f.effects, effects);
  await a.status();
  const recorded = a.impact();
  assert.equal(recorded.unknown, false);
  assert.equal(recorded.tasks.length, 1);
  assert.equal(f.commands.length, 0);
  const retry = await submit();
  assert.equal(retry.tasks[0].state, 'queued');
  const queued = a.impact();
  assert.equal(queued.tasks.length, 1);
  assert.deepEqual(queued, recorded);
  await submit();
  await until(() => f.commands.length === 1);
  assert.deepEqual(a.impact(), queued);
  assert.equal(f.children.size, 1);
  assert.equal(f.commands.length, 1);
});

test('撤销时交付作废，清理失败仅留在原父实例，重开相同会话也不继承', async t => {
  const f = await fixture(t), a = await f.open(), id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled'); await tick();
  await a.spawn(); await until(() => f.commands.length === 2);
  const before = a.impact();
  assert.equal(before.tasks.length, 1); assert.equal(before.deliveries.length, 1);
  f.closing = () => { throw Error('fixture_cleanup_unconfirmed'); };
  a.parent.invalidate('session_changed'); await tick();
  assert.equal(a.impact().unknown, true);
  assert.equal(a.impact().tasks[0], before.tasks[0]);
  assert.deepEqual(a.impact().deliveries, []);
  const replacement = await f.open(a.conversationId, a.nativeSessionId);
  await replacement.status();
  assert.deepEqual(replacement.impact(), idle);
});

test('同批并行接纳在首个发布回调即完整可见，并发重试和重放不增加身份', async t => {
  const f = await fixture(t), a = await f.open();
  await a.status();
  const input = { tasks: ['one', 'two'].map(key => ({ key, task: 'same work', access: 'read' })) };
  const submit = () => f.engine.service.spawn(a.scope, { input, toolCallId: 'same-native-call' });
  f.selection = Promise.withResolvers();
  let observed;
  f.onPublish = () => { observed ||= a.impact(); };
  const pending = Promise.all([submit(), submit()]);
  const during = a.impact();
  f.selection.resolve();
  const [first, second] = await pending;
  assert.equal(new Set(during.tasks).size, 2);
  assert.deepEqual(first, second);
  assert.deepEqual(observed, during);
  assert.deepEqual(a.impact(), during);
  await submit();
  assert.deepEqual(a.impact(), during);
  during.tasks.length = 0;
  assert.equal(a.impact().tasks.length, 2);
});

test('追问清理在原锚点撤销后仍可见，其他父会话和相同会话新实例不继承', async t => {
  const f = await fixture(t), a = await f.open(), id = await a.spawn();
  await until(() => f.commands.length === 1);
  f.emit(id, 'agent_start'); f.emit(id, 'agent_settled'); await tick();
  f.conversations.send(f.task(id), { requestId: randomUUID(), message: 'again' }, () => true);
  await until(() => f.commands.length === 2);
  const first = a.impact(), gate = Promise.withResolvers();
  f.closing = () => gate.promise;
  try {
    a.parent.invalidate('session_changed'); await tick();
    assert.equal(a.impact().tasks[0], first.tasks[0]);
    assert.equal(a.impact().unknown, true);
    const b = await f.open(a.conversationId, a.nativeSessionId);
    await b.status();
    assert.deepEqual(b.impact(), idle);
  } finally { gate.resolve(); await tick(); }
  assert.deepEqual(a.impact(), idle);
});
