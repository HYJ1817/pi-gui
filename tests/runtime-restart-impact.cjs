'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { testTemp } = require('./fixtures/test-temp.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const confirm = ({ version }) => ({ version, confirmed: true });
const empty = { turn: false, compaction: false, approvals: 0, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false };

async function fixture(t) {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const root = testTemp('pi-restart-impact-'), workspaces = new Map();
  const f = { events: [], checks: 0, disposed: [], writes: [], tasks: [], deliveries: [] };
  const registry = createRuntimeRegistry({ dataDir: path.join(root, 'store'), publish: e => f.events.push(e),
    resolveWorkspace: async ({ id }) => ({ ...workspaces.get(id) }),
    validateWorkspace: async () => { f.checks++; await f.validate?.(); }, beforeStart: () => f.blocked,
    factory: async ({ owner }, emit) => {
      const id = owner.workspaceId;
      return { emit, start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
        getState: () => ({ state: 'ready', stop: null }), request: async () => ({ sessionId: 'private-native-' + id }),
        send(cmd, { beforeSend }) { beforeSend(); }, sessionLocator: async () => { await f.lookup?.(); return null; },
        restartWrites: () => f.writes, restartChildren: () => ({ tasks: f.tasks, deliveries: f.deliveries, unknown: false }),
        async dispose() { f.disposed.push(id); await f.cleanup?.(id); }, cleanupConfirmed: () => true };
    } });
  t.after(async () => { f.cleanup = null; await registry.dispose(); });
  f.open = async id => {
    const cwd = path.join(root, id); fs.mkdirSync(cwd);
    workspaces.set(id, { projectId: 'project', repoId: 'repo', workspaceId: id, workspaceEpoch: 'epoch-' + id, cwd, root: cwd, branch: id });
    const { conversationId } = await registry.start({ id }); await tick();
    return registry.getOwner(conversationId);
  };
  const owner = await f.open('A');
  return Object.assign(f, { registry, owner, adapter: registry.getAdapter(owner), inspect: () => registry.restartImpact(owner) });
}

test('旧客户端不能无提示停止正在运行的工作，空闲旧请求仍由服务端核对', async t => {
  const { registry, adapter, owner, disposed } = await fixture(t);
  adapter.emit({ type: 'agent_start' });
  await assert.rejects(registry.restart(owner), { code: 'restart_confirmation_required' });
  assert.deepEqual(disposed, []);
  adapter.emit({ type: 'agent_settled' }); await tick();
  await registry.restart(owner); await tick(); assert.deepEqual(disposed, ['A']);
  assert.notEqual(registry.getOwner(owner.conversationId).runtimeGeneration, owner.runtimeGeneration);
});

test('父实例清理等待同一登记表的子实例关闭时能收口，各自只清理一次', async t => {
  const f = await fixture(t), child = await f.open('B');
  f.cleanup = async id => {
    if (id !== 'A') return;
    let timeout;
    try {
      await Promise.race([f.registry.close(child), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('parent cleanup blocked by child close')), 2000);
      })]);
    } finally { clearTimeout(timeout); }
  };
  await f.registry.restart(f.owner);
  assert.deepEqual(f.disposed, ['A', 'B']); assert.equal(f.registry.getOwner(child.conversationId), null);
});

test('查询不触发工作区维护、历史探测、状态发布或清理，目标严格隔离', async t => {
  const f = await fixture(t), other = await f.open('B');
  f.registry.getAdapter(other).emit({ type: 'agent_start' });
  f.lookup = f.validate = () => assert.fail('unexpected IO');
  const before = [f.events.length, f.checks];
  const report = f.inspect(); assert.deepEqual(report.impact, empty); assert.equal(report.ok, true);
  assert.match(report.version, /^[\da-f]{64}$/); assert.deepEqual(f.inspect(), report);
  assert.deepEqual([f.events.length, f.checks], before); assert.deepEqual(f.disposed, []);
  assert.throws(() => f.registry.restartImpact({ ...f.owner, workspaceEpoch: 'other' }), { code: 'stale_runtime' });
  assert.throws(() => f.registry.restartImpact({ ...f.owner, backendInstance: 'other' }), { code: 'stale_runtime' });
  f.blocked = 'maintenance'; assert.throws(f.inspect, { code: 'maintenance' });
});

test('受管进程按运行实例核对，正常日志和就绪不打断确认，同 ID 新版本必须重新决定', async t => {
  const { createManagedProcesses } = await import('../server/managed-processes.js');
  const f = await fixture(t), handles = []; let stops = 0, epoch = 1;
  const cwd = testTemp('pi-restart-process-');
  const manager = createManagedProcesses({ context: () => ({ cwd, epoch }), launch() {
    const handle = new EventEmitter(); handles.push(handle);
    handle.stop = async () => { stops++; handle.emit('close', 0); }; return handle;
  } });
  t.after(() => manager.dispose());
  f.adapter.managed = { manager };
  const { generation } = manager.snapshot(); manager.enable(true, generation);
  const { process: p } = await manager.action('start', { command: 'node', args: ['private-param.js'], ready: { type: 'log', marker: 'READY', timeoutMs: 10000 } }, generation);
  const report = f.inspect(); assert.deepEqual(report.impact, { ...empty, processes: 1 });
  assert.doesNotMatch(JSON.stringify(report), /private-|node|READY/);
  handles[0].emit('started'); handles[0].emit('log', Buffer.from('private-log\nREADY\n'));
  assert.deepEqual(f.inspect(), report);
  await manager.action('restart', { id: p.id, revision: 1 }, generation);
  assert.equal(f.inspect().impact.processes, 1); assert.notEqual(f.inspect().version, report.version);
  await assert.rejects(f.registry.restart(f.owner, confirm(report)), { code: 'restart_impact_changed' });
  assert.equal(stops, 1); assert.deepEqual(f.disposed, []);
  epoch++;
  assert.equal(f.inspect().impact.unknown, true); await tick(); assert.equal(stops, 1, '核验不得触发 current() 的旧代清理');
  handles[1].emit('close', 0); assert.deepEqual(f.inspect().impact, empty);
});

test('异步预检后才出现的写入、断线和失效依据在撤销旧实例前拦截', async t => {
  const f = await fixture(t);
  const { version } = f.inspect();
  f.lookup = () => f.writes.push({ path: 'private-file' });
  await assert.rejects(f.registry.restart(f.owner, { version, confirmed: false }), { code: 'restart_impact_changed' });
  f.lookup = null;
  const report = f.inspect(); assert.equal(report.impact.writes, true);
  await assert.rejects(f.registry.restart(f.owner, { version: report.version, confirmed: false }), { code: 'restart_confirmation_required' });
  f.writes[0] = { path: 'private-file' };
  await assert.rejects(f.registry.restart(f.owner, confirm(report)), { code: 'restart_impact_changed' });
  await assert.rejects(f.registry.restart(f.owner, confirm(f.inspect()), () => false), { code: 'cancelled' });
  assert.deepEqual(f.disposed, []);
});

test('新提交、同 ID 审批替换、子任务与待交付结果分别失效，正常应答和进度维持原决定', async t => {
  const f = await fixture(t), { adapter, registry, owner } = f;
  const prompt = () => registry.command(owner, { type: 'prompt', id: 'private-prompt', message: 'private-message' });
  await prompt(); const turn = f.inspect(); assert.equal(turn.impact.turn, true);
  adapter.emit({ type: 'agent_start' });
  adapter.emit({ type: 'response', success: true, id: 'private-prompt', command: 'prompt' });
  adapter.emit({ type: 'agent_end' }); assert.deepEqual(f.inspect(), turn);
  adapter.emit({ type: 'agent_settled' }); await tick(); await prompt();
  assert.notEqual(f.inspect().version, turn.version);
  const approval = () => adapter.emit({ type: 'extension_ui_request', id: 'private-approval', method: 'confirm', title: 'private-title', message: 'private-detail' });
  approval(); const first = f.inspect(); approval();
  assert.equal(first.impact.approvals, 1); assert.notEqual(f.inspect().version, first.version);
  f.tasks.push('private-task'); f.deliveries.push('private-result');
  const report = f.inspect(); assert.deepEqual(report.impact, { ...empty, turn: true, approvals: 1, children: 1, deliveries: 1 });
  assert.doesNotMatch(JSON.stringify(report), /private-/);
  f.tasks[0] = 'replacement'; await assert.rejects(registry.restart(owner, confirm(report)), { code: 'restart_impact_changed' });
  const current = f.inspect(); f.deliveries[0] = 'other'; assert.notEqual(f.inspect().version, current.version);
  adapter.emit({ type: 'extension_ui_expired', id: 'private-approval' }); assert.equal(f.inspect().impact.approvals, 0);
  await registry.restart(owner, confirm(f.inspect())); assert.deepEqual(f.disposed, ['A']);
});

test('影响不明保留本人决定，未知来源改变也需重查，清理失败可明确恢复', async t => {
  const f = await fixture(t);
  f.adapter.restartWrites = () => { throw Error('private-failure'); };
  const initial = f.inspect(); assert.equal(initial.impact.unknown, true);
  f.adapter.restartWrites = () => []; f.adapter.managed = {};
  const next = f.inspect(); assert.equal(next.impact.unknown, true); assert.notEqual(next.version, initial.version);
  await assert.rejects(f.registry.restart(f.owner), { code: 'restart_confirmation_required' });
  f.cleanup = () => { throw Error('not closed'); };
  await assert.rejects(f.registry.restart(f.owner, confirm(next)), { code: 'cleanup_pending' });
  assert.equal(f.inspect().impact.unknown, true);
  await assert.rejects(f.registry.restart(f.owner, confirm(next)), { code: 'restart_impact_changed' });
  f.cleanup = null; await f.registry.restart(f.owner, confirm(f.inspect())); await tick();
  assert.deepEqual(f.disposed, ['A', 'A']);
  assert.throws(f.inspect, { code: 'stale_runtime' });
});

test('写入失去回执与正常推进不同，重新核对后才可接受未知结果', async t => {
  const f = await fixture(t);
  const write = {};
  f.writes.push(write); const pending = f.inspect();
  write.uncertain = true;
  assert.deepEqual(f.inspect().impact, { ...empty, writes: true, unknown: true });
  await assert.rejects(f.registry.restart(f.owner, confirm(pending)), { code: 'restart_impact_changed' });
  assert.deepEqual(f.disposed, []);
});

test('自动压缩和未确认的手动压缩分别核对，Stop 未返回前不宣称空闲', async t => {
  const f = await fixture(t), { adapter, registry, owner } = f;
  const auto = type => adapter.emit({ type, reason: 'threshold' });
  auto('compaction_start');
  const first = f.inspect(); assert.deepEqual(first.impact, { ...empty, compaction: true });
  auto('compaction_end'); assert.deepEqual(f.inspect().impact, empty);
  auto('compaction_start');
  assert.notEqual(f.inspect().version, first.version);
  await assert.rejects(registry.restart(owner, confirm(first)), { code: 'restart_impact_changed' });
  auto('compaction_end');
  let sent;
  adapter.send = (cmd, { beforeSend }) => { beforeSend(); sent = cmd; };
  await registry.command(owner, { type: 'compact', branchEpoch: 0 });
  const pending = f.inspect();
  assert.equal(sent.type, 'compact'); assert.equal(pending.impact.compaction, true);
  adapter.emit({ type: 'compaction_start', reason: 'manual' });
  assert.deepEqual(f.inspect(), pending);
  const gate = Promise.withResolvers();
  adapter.abortAndWait = () => gate.promise;
  const stop = registry.command(owner, { type: 'abort', compactionId: sent.id });
  await tick(); const stopping = f.inspect();
  assert.deepEqual(stopping.impact, { ...empty, compaction: true, unknown: true });
  gate.resolve({ ok: false, code: 'stop_unconfirmed' });
  await stop; await tick();
  const uncertain = f.inspect();
  assert.deepEqual(uncertain.impact, stopping.impact); assert.notEqual(uncertain.version, stopping.version);
  await assert.rejects(registry.restart(owner, confirm(stopping)), { code: 'restart_impact_changed' });
  adapter.emit({ type: 'response', command: 'compact', success: true, id: sent.id });
  assert.deepEqual(f.inspect().impact, empty);
});

test('过期审批与普通通知不提示，新分支不能使用旧核对结果', async t => {
  const f = await fixture(t), { adapter, registry, owner } = f;
  const before = f.inspect();
  adapter.emit({ type: 'extension_ui_request', method: 'notify', id: 'notify', message: 'Fixture', bridgeRun: 1 });
  adapter.emit({ type: 'extension_ui_request', method: 'confirm', id: 'expired', approvalDeadline: Date.now() - 1 });
  assert.deepEqual(f.inspect(), before);
  adapter.emit({ type: 'execution_branch', bridgeRun: 1 });
  assert.deepEqual(f.inspect().impact, empty);
  await assert.rejects(registry.restart(owner, confirm(before)), { code: 'restart_impact_changed' });
  assert.deepEqual(f.disposed, []);
});

test('并发确认同一快照最多生效一次，旧请求在异步检查期间也不能中断新工作', async t => {
  const f = await fixture(t), { adapter, registry, owner } = f;
  f.validate = () => adapter.emit({ type: 'agent_start' });
  await assert.rejects(registry.restart(owner), { code: 'restart_impact_changed' });
  assert.deepEqual(f.disposed, []);
  f.validate = null;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  let visits = 0;
  f.lookup = () => { if (++visits === 2) entered.resolve(); return gate.promise; };
  const decision = confirm(f.inspect());
  const attempts = Promise.allSettled([registry.restart(owner, decision), registry.restart(owner, decision)]);
  await entered.promise; gate.resolve();
  const results = await attempts;
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'stale_runtime');
  assert.deepEqual(f.disposed, ['A']);
  await assert.rejects(registry.restart(owner, decision), { code: 'stale_runtime' });
});

test('进程停止未确认仍需提示，停止收口后同数量的新进程不能沿用原确认', async t => {
  const { createManagedProcesses } = await import('../server/managed-processes.js');
  const f = await fixture(t), cwd = testTemp('pi-restart-process-');
  let confirmed = false, stops = 0;
  const manager = createManagedProcesses({ context: () => ({ cwd }), launch() {
    const h = new EventEmitter();
    h.stop = async () => { stops++; if (confirmed) h.emit('close', 0); };
    return h;
  } });
  t.after(async () => { confirmed = true; await manager.dispose(); });
  f.adapter.managed = { manager };
  const { generation } = manager.snapshot(); manager.enable(true, generation);
  const start = () => manager.action('start', { command: 'node', args: [] }, generation);
  const { process: original } = await start();
  const before = f.inspect();
  const stop = () => manager.action('stop', { id: original.id, revision: 1 }, generation);
  await assert.rejects(stop(), { code: 'stop_unconfirmed' });
  assert.deepEqual(f.inspect().impact, { ...empty, processes: 1, unknown: true });
  assert.equal(stops, 1);
  confirmed = true; await stop();
  assert.deepEqual(f.inspect().impact, empty);
  const { process: next } = await start(); assert.notEqual(next.id, original.id);
  assert.deepEqual(f.inspect().impact, before.impact);
  await assert.rejects(f.registry.restart(f.owner, confirm(before)), { code: 'restart_impact_changed' });
  assert.deepEqual(f.disposed, []); assert.equal(stops, 2);
});

test('本轮结算不能代替 Pi 清队回执，下一条同数量的排队输入需要新决定', async t => {
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const f = await fixture(t), { adapter, registry, owner } = f;
  const queue = steering => adapter.emit(projectRuntimeEvent({ type: 'queue_update', steering, followUp: [], bridgeRun: 1 }));
  adapter.emit({ type: 'agent_start' });
  queue(['private-queued']);
  adapter.emit({ type: 'agent_settled', aborted: true });
  const old = f.inspect();
  assert.deepEqual(old.impact, { ...empty, turn: true });
  assert.doesNotMatch(JSON.stringify(old), /private-/);
  await assert.rejects(registry.restart(owner), { code: 'restart_confirmation_required' });
  queue([]); assert.deepEqual(f.inspect().impact, empty);
  queue(['replacement']); assert.notEqual(f.inspect().version, old.version);
  await assert.rejects(registry.restart(owner, confirm(old)), { code: 'restart_impact_changed' });
  queue(null); assert.deepEqual(f.inspect().impact, { ...empty, unknown: true });
  adapter.emit({ type: 'stop_state', pending: false, state: 'stopped', queue: 'cleared', bridgeRun: 1 });
  assert.deepEqual(f.inspect().impact, empty); assert.deepEqual(f.disposed, []);
});
