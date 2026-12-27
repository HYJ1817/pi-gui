'use strict';
// The parent and children share one real Registry. Only the Pi adapters and
// workspace preparation are fixtures. A rejected close must be recoverable.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { tick, until, modules } = require('./fixtures/subagent-restart.cjs');

async function sharedFixture(t, kind, followup) {
  const { createNativeSubagents, createSubagentStore, createSubagentConversations,
    createSubagentConversationStore, createSubagentAuthority, createRpcBridge } = await modules;
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
  const dir = testTemp('pi-restart-joint-'), cwd = path.join(dir, 'project'), wt = path.join(dir, 'tree');
  fs.mkdirSync(cwd);
  fs.mkdirSync(wt);
  const project = { projectId: 'A', repoId: 'R', workspaceId: 'project-p', workspaceEpoch: 'e', cwd, root: cwd, branch: '' };
  const child = kind === 'shared' ? project
    : { ...project, workspaceId: 'wt', workspaceEpoch: 'w', cwd: wt, root: wt, branch: 'worktree' };
  const f = { commands: [], events: [], closing: null };
  let registry;
  const common = { getRegistry: () => registry, prepareWorkspace: async () => ({ ...child }) };
  const store = createSubagentStore({ dataDir: dir });
  const journal = createSubagentConversationStore({ dataDir: dir });
  const conversations = createSubagentConversations({ ...common, journal });
  const engine = createNativeSubagents({ ...common, store, stopConversations: conversations.stopParent });
  // A resumed parent still sees the original native tool call on its branch.
  const parentEntries = [{ id: 'turn', parentId: null, type: 'message', message: { role: 'user', content: 'start' } }];
  registry = createRuntimeRegistry({
    dataDir: path.join(dir, 'store'), sharedAdmission: assertSharedSessionTools,
    resolveExecutionProfile: args => conversations.resolveExecutionProfile(args) || engine.resolveExecutionProfile(args),
    admission: (_args, action, target) => action(target.workspace),
    publish(event) {
      f.events.push(event);
      engine.observe(event);
      conversations.observe(event);
    },
    factory: async (context, emit) => {
      const { conversationId } = context.owner, sessionId = context.sessionId || randomUUID();
      const entries = context.executionProfile ? [] : parentEntries;
      let disposed = false, parent, transport, scope, rpc;
      if (!context.executionProfile) {
        parent = engine.createParent({
          kind: 'runtime', conversationId, workspace: project,
          launch: { bind(options) {
            transport = options;
            const invalidate = reason => options.onInvalidate(scope, { reason });
            return { invalidate, suspend: invalidate, dispose: async () => {} };
          } },
          capture: sessionId => ({ sessionId, owner: context.getOwner() }),
          isCurrent: witness => context.isCurrent() && witness.sessionId === sessionId,
          getToolGuard: () => ({ assertControlCall() {}, captureParentBuiltins: () => ['read', 'ls'] }),
          read: async type => type === 'get_state'
            ? { sessionId, model: { provider: 'fixture', id: 'm' }, thinkingLevel: 'high' }
            : { entries, leafId: entries.at(-1).id },
        });
        rpc = createRpcBridge({ runtime: { getCurrentCwd: () => context.cwd }, publish() {}, subagentLaunch: parent });
      }
      return {
        emit,
        async hello() { scope = await createSubagentAuthority(transport).verifyHello(sessionId); },
        async status() {
          const toolCallId = randomUUID(), tool = 'gui_subagent_status';
          entries.push({ type: 'message', parentId: entries.at(-1).id, id: randomUUID(), message: {
            role: 'assistant', content: [{ type: 'toolCall', id: toolCallId, name: tool, arguments: {} }],
          } });
          await transport.dispatch(scope, { tool, toolCallId, input: {} });
        },
        executionBranch(_owner, branchEpoch, _detail, capture) {
          capture(entries, { leafId: entries.at(-1).id });
          return { branchEpoch };
        },
        followupScope: id => parent.followupScope(id),
        async spawn() {
          scope = await createSubagentAuthority(transport).verifyHello(sessionId);
          const toolCallId = randomUUID(), tool = 'gui_subagent_spawn';
          const input = { tasks: [{ key: 'same', name: 'same', task: 'same work', access: 'read', workspace: kind }] };
          entries.push({ type: 'message', parentId: entries.at(-1).id, id: randomUUID(), message: {
            role: 'assistant', content: [{ type: 'toolCall', id: toolCallId, name: tool, arguments: input }],
          } });
          return (await transport.dispatch(scope, { tool, toolCallId, input })).tasks[0].taskId;
        },
        start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
        getState: () => ({ state: 'ready', stop: null }),
        request: async cmd => cmd.type === 'get_entries' ? { entries: [], leafId: null } : { sessionId },
        sessionLocator: async () => null, configureTaskSelection: async model => model,
        assertToolGuardReady: async () => () => !disposed && context.isCurrent(),
        send(cmd, { beforeSend }) { beforeSend(); f.commands.push(cmd.id); emit({ type: 'agent_start' }); },
        restartChildren: () => parent ? parent.restartImpact() : { tasks: [], deliveries: [], unknown: false },
        async dispose() {
          if (rpc) await rpc.stop();
          else await f.closing?.();
          disposed = true;
        },
        cleanupConfirmed: () => disposed,
      };
    },
  });
  t.after(async () => {
    f.closing = null;
    await conversations.dispose();
    await engine.dispose();
    await registry.dispose();
  });
  const { conversationId } = await registry.openProjectSession({ workspace: project, sessionId: randomUUID() });
  await tick();
  const current = () => registry.getOwner(conversationId), owner = current();
  const taskId = await registry.getAdapter(owner).spawn();
  const task = () => store.listRoots().flatMap(root => root.tasks).find(task => task.taskId === taskId);
  await until(() => f.commands.length === 1 || ['failed', 'cancelled'].includes(task()?.state));
  assert.equal(f.commands.length, 1, task().errorCode);
  const childId = task().childConversationId;
  if (followup) {
    registry.getAdapter(registry.getOwner(childId)).emit({ type: 'agent_settled' });
    await until(() => task().cleanup === 'confirmed');
    conversations.send(task(), { requestId: randomUUID(), message: 'next' }, () => true);
    await until(() => f.commands.length === 2);
  }
  f.impact = () => registry.restartImpact(current());
  f.reopenAndAsk = async mode => {
    const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
    const { createSubagentRoutes } = await import('../server/subagents/routes.js');
    const sources = createSubagentDisplaySources({ getRegistry: () => registry });
    const routes = createSubagentRoutes({ store, conversations, resolveParent: sources.resolveParent,
      resolveChild: async () => ({ entries: [{ id: 'child', type: 'message', parentId: null,
        message: { role: 'assistant', content: 'done' } }], leafId: 'child', isCurrent: () => true }) });
    await f.restart();
    const next = current(), adapter = registry.getAdapter(next);
    assert.notEqual(next.runtimeId, owner.runtimeId);
    if (mode !== 'before hello') await adapter.hello();
    if (mode === 'other anchor') await adapter.status();
    const idle = f.impact();
    assert.deepEqual(idle.impact, { turn: false, compaction: false, approvals: 0, processes: 0,
      writes: false, children: 0, deliveries: 0, unknown: false });
    const requestId = randomUUID();
    const result = await routes.conversationSend({ parent: { kind: 'runtime', conversationId },
      taskId, requestId, message: 'after restart' });
    assert.equal(result.accepted, true);
    await until(() => f.commands.length === 3);
    assert.equal(journal.read(requestId).state, 'running');
    assert.equal(f.impact().impact.children, 1);
    await assert.rejects(registry.restart(next, { version: idle.version, confirmed: false }), { code: 'restart_impact_changed' });
    await assert.rejects(registry.restart(next, { version: f.impact().version, confirmed: false }), { code: 'restart_confirmation_required' });
    assert.equal(current().runtimeId, next.runtimeId);
    return () => {
      assert.notEqual(current().runtimeId, next.runtimeId);
      assert.equal(registry.getOwner(childId), null);
      assert.equal(journal.read(requestId).cleanup, 'confirmed');
      assert.equal(journal.read(requestId).state, 'cancelled');
      assert.equal(f.commands.length, 3);
    };
  };
  f.restart = () => {
    const before = f.impact();
    assert.equal(before.impact.children, 1);
    return registry.restart(current(), { version: before.version, confirmed: true });
  };
  f.assertOwners = (retained) => {
    assert.ok(current());
    assert.equal(current().runtimeId === owner.runtimeId, retained);
    assert.equal(Boolean(registry.getOwner(childId)), retained);
    const closed = f.events.filter(event => event.type === 'runtime_closed' && event.conversationId === conversationId);
    assert.equal(closed.length, retained ? 0 : 1);
    assert.equal(f.commands.length, followup ? 2 : 1);
  };
  return f;
}

for (const kind of ['shared', 'worktree']) for (const mode of ['before hello', 'hello only', 'other anchor']) {
  test(kind + ' historical follow-up after restart (' + mode + ') belongs to the new parent', async t => {
    const f = await sharedFixture(t, kind, true);
    const verify = await f.reopenAndAsk(mode);
    let attempts = 0;
    f.closing = () => { if (++attempts === 1) throw Error('fixture failure'); };
    await assert.rejects(f.restart(), { code: 'cleanup_pending' });
    assert.equal(f.impact().impact.unknown, true);
    assert.equal(attempts, 1);
    assert.equal((await f.restart()).ok, true);
    assert.equal(attempts, 2);
    verify();
  });
}

for (const kind of ['shared', 'worktree']) for (const followup of [false, true]) {
  const label = kind + (followup ? ' follow-up' : ' child');
  test('Registry retains a failed ' + label + ' until an explicit retry', async t => {
    const f = await sharedFixture(t, kind, followup);
    let attempts = 0;
    f.closing = () => { attempts++; throw Error('fixture failure'); };
    await assert.rejects(f.restart(), { code: 'cleanup_pending' });
    await tick();
    f.assertOwners(true);
    assert.equal(f.impact().impact.unknown, true);
    assert.equal(attempts, 1, 'an impact check must never retry disposal');
    f.closing = null;
    assert.equal((await f.restart()).ok, true);
    f.assertOwners(false);
  });
  test('Registry drains ' + label + ' before replacing its parent', async t => {
    const f = await sharedFixture(t, kind, followup);
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    f.closing = () => { entered.resolve(); return gate.promise; };
    let done = false;
    const pending = f.restart().finally(() => { done = true; });
    try {
      await entered.promise;
      await tick();
      assert.equal(done, false);
      f.assertOwners(true);
    } finally { gate.resolve(); }
    assert.equal((await pending).ok, true);
    f.assertOwners(false);
  });
}
