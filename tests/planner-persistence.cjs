'use strict';

// 真调度器、HTTP 路由和 TEMP 文件存储。仅替换 Agent，按写入内容注入同步故障。
const assert = require('node:assert/strict');
const path = require('node:path');
const { test, before } = require('node:test');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { hit } = require('./fixtures/planner-http.cjs');

let createScheduler, createPlanner, createPlanStore, createVerifier, normalizePlan;
before(async () => {
  ({ createScheduler } = await import('../server/planner/scheduler.js'));
  ({ createPlanner } = await import('../server/planner/index.js'));
  ({ createPlanStore } = await import('../server/planner/store.js'));
  ({ createVerifier } = await import('../server/planner/verifier.js'));
  ({ normalizePlan } = await import('../server/planner/model.js'));
});

const chain = [{ id: 'a' }, { id: 'b', dependsOn: ['a'] }];
const parallel = [{ id: 'a' }, { id: 'b' }, { id: 'c', dependsOn: ['a'] }];
const success = { success: true, summary: 'done', exitCode: 0 };
const marker = 'private-storage-detail';

function fixture({ tasks = chain, concurrency = 1, run = () => success, fail = () => false, readFault = () => null, gitStatus } = {}) {
  const root = testTemp('pi-planner-persist-');
  const dataDir = path.join(root, 'data');
  const disk = createPlanStore({ dataDir });
  const normalized = normalizePlan({ id: 'plan-test', tasks: tasks.map(t => ({ ...t, agent: 'fake' })) },
    { agentIds: ['fake'], projectRoot: root });
  assert.equal(normalized.ok, true, normalized.errors.join(', '));
  const plan = normalized.plan;
  plan.concurrency = concurrency;
  disk.save(plan);
  const read = () => disk.load(plan.id).plan;
  const events = [], starts = [];
  let saves = 0;
  const store = { ...disk, save(p) {
    if (fail(p, ++saves)) throw new Error(marker);
    return disk.save(p);
  } };
  const adapter = {
    detect: () => ({ available: true, capabilities: { sessionLinking: true } }),
    start(args) { starts.push(args.task.id); return run(args); },
  };
  const registry = { get: () => adapter, detect: adapter.detect, ids: () => ['fake'] };
  const runtime = { getCurrentCwd: () => root };
  const schedulerStore = { ...store, load(id) {
    const fault = readFault();
    if (fault === 'throw') throw new Error(marker);
    if (fault === 'null') return null;
    return disk.load(id);
  } };
  const scheduler = createScheduler({ store: schedulerStore, registry, runtime, gitStatus, publish(evt) {
    events.push({ evt, saved: read() });
  } });
  const verifications = [];
  const verifier = createVerifier({ runtime, store, scheduler, runShell: async () => {
    verifications.push('started');
    return { exitCode: 0 };
  } });
  const planner = createPlanner({ runtime, store, scheduler, registry, verifier });
  const request = async (suffix = '', method = 'GET', body) =>
    (await hit(planner, method, '/api/plans/' + plan.id + suffix, body)).body;
  const idle = async () => {
    await scheduler.waitIdle(2000);
    assert.equal(scheduler.activePlanId(), null);
    assert.doesNotMatch(JSON.stringify(events.map(e => e.evt)), new RegExp(marker));
  };
  const kinds = () => events.map(e => e.evt.kind);
  return { plan, read, disk, dataDir, scheduler, planner, starts, events, kinds, request, idle, verifications, saves: () => saves };
}

for (const [label, fail] of [
  ['全部写失败', () => true],
  ['计划启动写失败', (_, n) => n === 1],
  ['运行记录写失败', p => p.tasks.some(t => t.status === 'running')],
  ['并发批次第二项不能落盘', p => p.tasks[1].status === 'running'],
]) {
  test(label + '时拒绝启动，不派发、不消耗尝试', async () => {
    const f = fixture({ fail, tasks: parallel, concurrency: 2 });
    const response = await f.request('/start', 'POST');
    await f.idle();
    assert.deepEqual(f.starts, []);
    assert.equal(response.ok, false);
    assert.equal(response.code, 'persistence-failed');
    assert.doesNotMatch(JSON.stringify(response), new RegExp(marker));
    assert.ok(f.kinds().includes('plan_error'));
    assert.ok(!f.kinds().some(k => ['plan_start', 'task_start', 'task_success', 'plan_success'].includes(k)));
    assert.ok(f.read().tasks.every(t => t.attempt === 0 && t.status !== 'running'));
  });
}

for (const [status, result, kind] of [
  ['success', success, 'task_success'],
  ['failed', { success: false, error: 'failed' }, 'task_error'],
  ['cancelled', { success: false, cancelled: true }, 'task_cancelled'],
]) {
  test(status + ' 事件发出时磁盘已有同号终态记录', async () => {
    const f = fixture({ run: () => result, tasks: [{ id: 'a' }] });
    assert.equal((await f.scheduler.start(f.plan)).ok, true);
    await f.idle();
    const atEvent = f.events.find(e => e.evt.kind === kind).saved.tasks[0];
    assert.equal(atEvent.status, status);
    assert.equal(atEvent.attempts.length, 1);
    assert.equal(atEvent.attempts[0].outcomeStatus, status);
    assert.ok(f.events.filter(e => e.evt.kind === 'task_start').every(e => e.saved.tasks[0].status === 'running'));
  });

  test(status + ' 结果持续写失败，保留执行事实并禁止重发，重启恢复不重跑', async () => {
    const f = fixture({ run: () => result, fail: p => p.tasks[0].attempts.length > 0 });
    assert.equal((await f.scheduler.start(f.plan)).ok, true);
    await f.idle();
    assert.deepEqual(f.starts, ['a']);
    assert.ok(!f.kinds().includes(kind));
    assert.ok(!f.kinds().some(k => ['plan_success', 'plan_failed', 'plan_cancelled'].includes(k)));
    const issue = (await f.request()).plan.persistenceIssue;
    assert.equal(issue.pending, true);
    assert.deepEqual(issue.outcomes, [{ taskId: 'a', attempt: 1, outcomeStatus: status }]);
    assert.ok(f.events.some(e => e.evt.kind === 'plan_error' && e.evt.data.code === 'persistence-failed'));
    assert.equal(f.plan.tasks[0].attempts[0].outcomeStatus, status);
    assert.equal(f.read().tasks[0].status, 'running');
    for (const suffix of ['/start', '/tasks/a/retry', '/tasks/a/cancel', '/tasks/b/skip']) {
      assert.equal((await f.request(suffix, 'POST')).ok, false, suffix);
    }
    assert.equal((await f.request('', 'PUT', { tasks: [{ id: 'b', agent: 'fake' }] })).ok, false);
    assert.equal((await f.request('', 'DELETE')).ok, false);
    const restarted = createPlanStore({ dataDir: f.dataDir });
    assert.equal(restarted.recoverAll().recovered, 1);
    assert.equal(restarted.recoverAll().recovered, 0);
    const [a, b] = f.read().tasks;
    assert.equal(a.status, 'interrupted');
    assert.equal(a.attempts.length, 1);
    assert.equal(a.attempts[0].outcomeStatus, 'interrupted');
    assert.match(a.error, /核对/);
    assert.equal(b.attempt, 0);
    assert.deepEqual(f.starts, ['a']);
  });
}

test('单次终态写失败，只补存已完成记录，必须手动开始才跑下游', async () => {
  const f = fixture({ fail: (_, n) => n === 3 });
  assert.equal((await f.scheduler.start(f.plan)).ok, true);
  await f.idle();
  assert.deepEqual(f.starts, ['a']);
  assert.equal(f.read().tasks[0].status, 'success');
  assert.equal(f.read().tasks[0].attempts.length, 1);
  assert.equal(f.read().status, 'paused');
  assert.equal((await f.request()).plan.persistenceIssue.pending, false);
  assert.ok(!f.kinds().includes('plan_success'));
  assert.equal((await f.request('/start', 'POST')).ok, true);
  await f.idle();
  assert.deepEqual(f.starts, ['a', 'b']);
  assert.equal(f.read().status, 'completed');
  assert.ok(!(await f.request()).plan.persistenceIssue);
});

test('计划最终状态写失败，不发布计划成功，保留已落盘的任务成功', async () => {
  const f = fixture({ tasks: [{ id: 'a' }], fail: (_, n) => n >= 4 });
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.deepEqual(f.starts, ['a']);
  assert.ok(f.kinds().includes('task_success'));
  assert.ok(!f.kinds().includes('plan_success'));
  assert.equal(f.read().tasks[0].status, 'success');
  assert.equal((await f.request()).plan.persistenceIssue.pending, true);
  assert.equal(f.disk.recoverAll().recovered, 1);
  assert.equal(f.read().status, 'completed');
  assert.equal(f.read().tasks[0].attempts.length, 1);
});

test('第二批准入失败只补存已确认的第一批，手动继续不重复派发', async () => {
  const f = fixture({ fail: (_, n) => n === 4 });
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.deepEqual(f.starts, ['a']);
  assert.deepEqual(f.read().tasks.map(t => [t.status, t.attempt]), [['success', 1], ['ready', 0]]);
  assert.deepEqual(f.events.filter(e => e.evt.kind === 'task_start').map(e => e.evt.taskId), ['a']);
  assert.equal((await f.request('/start', 'POST')).ok, true);
  await f.idle();
  assert.deepEqual(f.starts, ['a', 'b']);
  assert.equal(f.read().status, 'completed');
});

test('停止收尾写失败，不宣告计划已取消，重启保留已保存的任务取消记录', async () => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const f = fixture({ run: () => { started.resolve(); return finish.promise; }, fail: (_, n) => n >= 4 });
  await f.scheduler.start(f.plan);
  await started.promise;
  assert.equal((await f.request('/stop', 'POST')).ok, true);
  finish.resolve({ cancelled: true });
  await f.idle();
  assert.ok(f.kinds().includes('task_cancelled'));
  assert.ok(!f.kinds().includes('plan_cancelled'));
  assert.equal((await f.request()).plan.persistenceIssue.phase, 'stop');
  assert.equal(f.disk.recoverAll().recovered, 1);
  assert.deepEqual(f.read().tasks.map(t => [t.status, t.attempts.length]), [['cancelled', 1], ['pending', 0]]);
  assert.deepEqual(f.starts, ['a']);
});

test('真实文件替换失败时原文件可恢复，临时副本不残留，不能自动重发', async () => {
  const fs = require('node:fs');
  const f = fixture({ run: () => {
    const file = f.disk._fileOf(f.plan.id);
    fs.renameSync(file, file + '.backup');
    fs.mkdirSync(file);
    return success;
  } });
  await f.scheduler.start(f.plan);
  await f.idle();
  const file = f.disk._fileOf(f.plan.id);
  assert.deepEqual(f.starts, ['a']);
  assert.ok(!f.kinds().includes('task_success'));
  assert.ok(!fs.readdirSync(f.disk.dir).some(file => file.endsWith('.tmp')));
  fs.rmdirSync(file);
  fs.renameSync(file + '.backup', file);
  assert.equal((await f.request('/start', 'POST')).code, 'persistence-failed');
  assert.equal(f.disk.recoverAll().recovered, 1);
  assert.equal(f.read().tasks[0].attempts[0].outcomeStatus, 'interrupted');
  assert.deepEqual(f.starts, ['a']);
});

test('执行记录未确认时只读查看历史，阻止审阅改写与独立验证', async () => {
  let faulty = true;
  const f = fixture({ tasks: [{ id: 'a', verification: { command: 'fake' } }, chain[1]],
    fail: p => faulty && p.tasks[1].attempts.length > 0 });
  await f.scheduler.start(f.plan);
  await f.idle();
  faulty = false;
  const prefix = '/tasks/a/attempts/1/';
  const before = f.read();
  assert.equal(before.tasks[0].attempts[0].verificationSnapshot.command, 'fake');
  const review = await f.request(prefix + 'review', 'PUT', { status: 'accepted', expectedRevision: 0 });
  const verify = await f.request(prefix + 'verify', 'POST');
  assert.equal(review.code, 'persistence-failed');
  assert.equal(verify.code, 'persistence-failed');
  assert.deepEqual(f.verifications, []);
  assert.deepEqual(f.read(), before);
});

test('尾任务待验收，计划收尾失败后重启仍保留门控', async () => {
  const f = fixture({ tasks: [{ id: 'a', reviewGate: true }], fail: (_, n) => n >= 4 });
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.equal(f.read().tasks[0].status, 'success');
  assert.equal(f.disk.recoverAll().recovered, 1);
  assert.equal(f.read().status, 'paused');
  assert.equal(f.read().tasks[0].attempts[0].review.status, 'pending');
});

test('末任务终态补存成功时完整保留结束时间和结果', async () => {
  const f = fixture({ tasks: [{ id: 'a' }], fail: (_, n) => n === 3 });
  await f.scheduler.start(f.plan);
  await f.idle();
  const plan = f.read();
  assert.equal(plan.status, 'completed');
  assert.ok(plan.endedAt && plan.endedAt >= plan.tasks[0].endedAt);
  assert.equal(plan.tasks[0].attempts.length, 1);
  assert.deepEqual(f.starts, ['a']);
});

function seedReviewedTask(f, status) {
  const task = f.plan.tasks[0];
  Object.assign(task, { status: 'success', attempt: 1, attempts: [{
    attempt: 1, success: true, outcomeStatus: 'success', review: { status, revision: 1, note: 'original' },
  }] });
  f.disk.save(f.plan);
}

for (const scenario of [
  { from: 'accepted', to: 'needs_changes', fault: 'throw' },
  { from: 'needs_changes', to: 'accepted', fault: 'null' },
  { from: 'accepted', to: 'needs_changes', fault: 'null', writeFails: true },
  { from: 'accepted', to: 'needs_changes', fault: 'throw', persistent: true },
  { from: 'accepted', to: 'needs_changes', fault: 'null', persistent: true },
]) {
  const { from, to, fault, writeFails = false, persistent = false } = scenario;
  test('审阅 ' + from + ' → ' + to + '，读取 ' + fault + (persistent ? ' 持续失败' : writeFails ? ' 后写入失败' : ' 后恢复'), async () => {
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    let armed = false, reads = 0;
    const f = fixture({ tasks: [{ id: 'a', reviewGate: true }, { id: 'b' }],
      run: () => { started.resolve(); return finish.promise; },
      fail: () => armed && writeFails,
      readFault: () => armed && (++reads === 1 || persistent) ? fault : null,
    });
    seedReviewedTask(f, from);
    await f.scheduler.start(f.plan);
    await started.promise;
    const changed = await f.request('/tasks/a/attempts/1/review', 'PUT', { status: to, expectedRevision: 1, note: 'new decision' });
    assert.equal(changed.ok, true);
    assert.equal(f.plan.tasks[0].attempts[0].review.status, from);
    const saveBefore = f.saves();
    armed = true;
    finish.resolve(success);
    await f.idle();
    const seen = f.read();
    const review = seen.tasks[0].attempts[0].review;
    assert.deepEqual([review.status, review.revision, review.note], [to, 2, 'new decision']);
    assert.ok(!f.kinds().includes('plan_success'));
    assert.ok(!f.kinds().includes('task_success'));
    assert.deepEqual(f.starts, ['b']);
    assert.equal(reads, 2);
    assert.equal(f.saves() - saveBefore, persistent ? 0 : 1);
    const { plan: view } = await f.request();
    assert.equal(view.persistenceIssue.pending, persistent || writeFails);
    if (persistent || writeFails) {
      assert.equal(seen.tasks[1].status, 'running');
      assert.deepEqual(view.persistenceIssue.outcomes, [{ taskId: 'b', attempt: 1, outcomeStatus: 'success' }]);
      assert.equal(f.disk.recoverAll().recovered, 1);
      assert.equal(f.read().tasks[0].attempts[0].review.status, to);
      assert.equal(f.read().tasks[1].attempts[0].outcomeStatus, 'interrupted');
    } else {
      assert.equal(seen.tasks[1].status, 'success');
      assert.equal(seen.status, to === 'accepted' ? 'completed' : 'paused');
      assert.equal(view.workflowReason, to === 'accepted' ? 'settled' : 'waiting-review');
    }
  });
}

test('选下一批前同步重读审阅，不能使用已被撤回的放行', async () => {
  const f = fixture({ tasks: [{ id: 'a', reviewGate: true }, { id: 'b' }, { id: 'c', dependsOn: ['a', 'b'] }] });
  seedReviewedTask(f, 'accepted');
  f.scheduler.on('event', e => {
    if (e.kind !== 'task_success' || e.taskId !== 'b') return;
    const latest = f.read();
    latest.tasks[0].attempts[0].review = { status: 'needs_changes', revision: 2, note: 'revoked' };
    f.disk.save(latest);
  });
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.deepEqual(f.starts, ['b']);
  assert.equal(f.read().status, 'paused');
  assert.equal(f.read().tasks[2].status, 'blocked');
  assert.equal((await f.request()).plan.workflowReason, 'waiting-review');
});

test('补存后已被撤回验收的下游不再显示待跑，补存不派发', async () => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  let fault = false;
  const f = fixture({ tasks: [{ id: 'a', reviewGate: true }, { id: 'b' }, { id: 'c', dependsOn: ['a'] }],
    run: () => { started.resolve(); return finish.promise; },
    readFault: () => {
      if (!fault) return null;
      fault = false;
      return 'null';
    },
  });
  seedReviewedTask(f, 'accepted');
  await f.scheduler.start(f.plan);
  await started.promise;
  assert.equal(f.read().tasks[2].status, 'ready');
  const changed = await f.request('/tasks/a/attempts/1/review', 'PUT', { status: 'needs_changes', expectedRevision: 1 });
  assert.equal(changed.ok, true);
  fault = true;
  finish.resolve(success);
  await f.idle();
  assert.deepEqual(f.starts, ['b']);
  const { plan } = await f.request();
  assert.equal(plan.persistenceIssue.pending, false);
  assert.equal(plan.status, 'paused');
  assert.equal(plan.tasks[2].status, 'blocked');
  assert.equal(plan.workflowReason, 'waiting-review');
});

test('补存时最新审阅已放行，下游标为可执行但留待手动开始', async () => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  let readFailure = false;
  const f = fixture({ tasks: [{ id: 'a', reviewGate: true }, { id: 'b' }, { id: 'c', dependsOn: ['a'] }],
    run: ({ task }) => {
      if (task.id === 'b') { started.resolve(); return finish.promise; }
      return success;
    },
    readFault: () => { if (readFailure) { readFailure = false; return 'throw'; } return null; },
  });
  seedReviewedTask(f, 'needs_changes');
  await f.scheduler.start(f.plan);
  await started.promise;
  assert.equal(f.read().tasks[2].status, 'blocked');
  assert.equal((await f.request('/tasks/a/attempts/1/review', 'PUT', { status: 'accepted', expectedRevision: 1 })).ok, true);
  readFailure = true;
  finish.resolve(success);
  await f.idle();
  assert.deepEqual(f.starts, ['b']);
  const { plan } = await f.request();
  assert.equal(plan.persistenceIssue.pending, false);
  assert.equal(plan.tasks[2].status, 'ready');
  assert.equal(plan.status, 'paused');
  assert.equal((await f.request('/start', 'POST')).ok, true);
  await f.idle();
  assert.deepEqual(f.starts, ['b', 'c']);
  assert.equal(f.read().status, 'completed');
});

test('停止时保留已成功任务的待验收门控，磁盘状态和事件均为暂停', async () => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const f = fixture({ tasks: [{ id: 'a', reviewGate: true }, { id: 'b' }], run: ({ task }) => {
    if (task.id === 'a') return success;
    started.resolve();
    return finish.promise;
  } });
  await f.scheduler.start(f.plan);
  await started.promise;
  assert.equal((await f.request('/stop', 'POST')).ok, true);
  finish.resolve({ cancelled: true });
  await f.idle();
  assert.deepEqual(f.read().tasks.map(t => t.status), ['success', 'cancelled']);
  const { plan } = await f.request();
  assert.equal(plan.status, 'paused');
  assert.equal(plan.workflowReason, 'waiting-review');
  assert.ok(!f.kinds().some(k => k === 'plan_cancelled' || k === 'plan_success'));
  const paused = f.events.find(e => e.evt.kind === 'plan_paused');
  assert.equal(paused.saved.status, 'paused');
  assert.equal(paused.evt.data.reason, 'waiting-review');
});

test('退出时适配器已返回，保留真实结果及会话，后置采集不完整', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const actual = { ...success, sessionId: 'native-session-observed', summary: '已观察到的结果' };
  let snapshots = 0;
  const f = fixture({ run: () => actual, gitStatus: () => {
    if (++snapshots === 1) return { ok: true, isRepo: true, files: [] };
    entered.resolve();
    return release.promise;
  } });
  await f.scheduler.start(f.plan);
  await entered.promise;
  try {
    f.scheduler.shutdown();
    const saved = f.read();
    const [task, downstream] = saved.tasks;
    const attempt = task.attempts[0];
    assert.equal(task.status, 'success');
    assert.equal(task.result.summary, actual.summary);
    assert.equal(saved.status, 'paused');
    assert.equal(downstream.attempt, 0);
    assert.deepEqual([attempt.outcomeStatus, attempt.summary, attempt.exitCode, attempt.sessionId], ['success', actual.summary, 0, actual.sessionId]);
    assert.equal(attempt.changeCaptureIncomplete, true);
    assert.equal(attempt.changeEvidence.status, 'unavailable');
    assert.deepEqual(attempt.filesChanged, []);
  } finally {
    release.resolve({ ok: true, isRepo: true, files: [{ path: 'later.txt', status: '?' }] });
    await f.idle();
  }
  assert.equal(f.saves(), 3);
  assert.equal(f.read().tasks[0].attempts.length, 1);
  assert.equal(f.disk.recoverAll().recovered, 0);
  assert.deepEqual(f.starts, ['a']);
  assert.ok(!f.kinds().some(k => ['task_change', 'plan_cancelled', 'plan_success'].includes(k)));
});

test('已观察到执行失败但退出写入异常，按未确认结果提示，重启不猜测结论', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let snapshots = 0;
  const f = fixture({ fail: (_, n) => n === 3,
    run: () => ({ success: false, error: 'agent error', exitCode: 2, summary: '已观察失败', rawResult: { sessionId: 'observed-session' } }),
    gitStatus: () => {
      if (++snapshots === 1) return null;
      entered.resolve();
      return release.promise;
    },
  });
  await f.scheduler.start(f.plan);
  await entered.promise;
  try {
    f.scheduler.shutdown();
    const attempt = f.plan.tasks[0].attempts[0];
    assert.deepEqual([attempt.outcomeStatus, attempt.sessionId, attempt.summary, attempt.exitCode], ['failed', 'observed-session', '已观察失败', 2]);
    assert.equal(attempt.changeCaptureIncomplete, true);
    const issue = (await f.request()).plan.persistenceIssue;
    assert.equal(issue.pending, true);
    assert.deepEqual(issue.outcomes, [{ taskId: 'a', attempt: 1, outcomeStatus: 'failed' }]);
    assert.equal(f.read().tasks[0].status, 'running');
    assert.ok(!f.kinds().includes('task_error'));
  } finally {
    release.resolve(null);
    await f.idle();
  }
  assert.equal(f.saves(), 3);
  assert.deepEqual(f.starts, ['a']);
  assert.equal(f.disk.recoverAll().recovered, 1);
  assert.equal(f.read().tasks[0].attempts[0].outcomeStatus, 'interrupted');
});

test('并发任务已派发时等待同批收尾，仍可停止，不重发或推进新任务', async () => {
  const second = Promise.withResolvers();
  const fault = Promise.withResolvers();
  let signal;
  const f = fixture({ tasks: parallel, concurrency: 2,
    fail: p => p.tasks[0].attempts.length > 0,
    run: args => {
      if (args.task.id === 'a') return success;
      signal = args.signal;
      return second.promise;
    },
  });
  f.scheduler.on('event', e => { if (e.kind === 'plan_error') fault.resolve(); });
  await f.scheduler.start(f.plan);
  await fault.promise;
  try {
    assert.deepEqual(f.starts, ['a', 'b']);
    assert.equal(f.scheduler.activePlanId(), f.plan.id);
    assert.equal((await f.request('/start', 'POST')).ok, false);
    assert.equal((await f.request('/stop', 'POST')).ok, true);
    assert.equal(signal.aborted, true);
  } finally {
    second.resolve({ cancelled: true, success: false });
    await f.idle();
  }
  assert.deepEqual(f.starts, ['a', 'b']);
  assert.equal(f.saves(), 4);
  assert.deepEqual((await f.request()).plan.persistenceIssue.outcomes.map(o => o.outcomeStatus), ['success', 'cancelled']);
  assert.ok(!f.kinds().includes('plan_cancelled'));
});

test('同批任务在等快照时，另一任务终态失败后不再调用其适配器', async () => {
  const snapshot = Promise.withResolvers();
  let calls = 0;
  const f = fixture({ tasks: parallel, concurrency: 2,
    fail: p => p.tasks[0].attempts.length > 0,
    gitStatus: () => ++calls === 2 ? snapshot.promise : null,
  });
  f.scheduler.on('event', e => { if (e.kind === 'plan_error') snapshot.resolve(null); });
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.deepEqual(f.starts, ['a']);
  assert.equal(f.plan.tasks[1].attempt, 0);
  assert.equal(f.plan.tasks[1].attempts.length, 0);
});

test('同批故障后仍可取消活动任务，取消回执不把未保存结果当作历史', async () => {
  const second = Promise.withResolvers();
  const fault = Promise.withResolvers();
  let signal;
  const f = fixture({ tasks: parallel, concurrency: 2,
    fail: p => p.tasks[0].attempts.length > 0,
    run: args => {
      if (args.task.id === 'a') return success;
      signal = args.signal;
      return second.promise;
    },
  });
  f.scheduler.on('event', e => { if (e.kind === 'plan_error') fault.resolve(); });
  await f.scheduler.start(f.plan);
  await fault.promise;
  try {
    const reply = await f.request('/tasks/b/cancel', 'POST', { expectedStatus: 'running', expectedAttempt: 1 });
    assert.equal(reply.ok, true);
    assert.equal(reply.cancelledRunning, true);
    assert.equal(signal.aborted, true);
    assert.equal(reply.plan.tasks[0].attempts.length, 0);
    assert.equal(reply.plan.persistenceIssue.pending, true);
    assert.equal(reply.plan.persistenceIssue.outcomes[0].outcomeStatus, 'success');
  } finally {
    second.resolve({ cancelled: true });
    await f.idle();
  }
  assert.deepEqual(f.starts, ['a', 'b']);
});

test('同批保存故障后退出，补存保留已完成的任务和被中断的任务，计划仍暂停', async () => {
  const second = Promise.withResolvers();
  const fault = Promise.withResolvers();
  const f = fixture({ tasks: parallel.slice(0, 2), concurrency: 2,
    fail: (_, n) => n === 3,
    run: args => args.task.id === 'a' ? success : second.promise,
  });
  f.scheduler.on('event', e => { if (e.kind === 'plan_error') fault.resolve(); });
  await f.scheduler.start(f.plan);
  await fault.promise;
  f.scheduler.shutdown();
  second.resolve({ cancelled: true });
  await f.idle();
  const restored = f.read();
  assert.equal(restored.status, 'paused');
  assert.deepEqual(restored.tasks.map(t => t.attempts.map(a => a.outcomeStatus)), [['success'], ['interrupted']]);
  assert.equal(f.saves(), 4);
});

for (const action of ['skip', 'cancel', 'retry']) {
  test(action + ' 保存失败时拒绝、还原任务和依赖者，不发成功事件', async () => {
    const f = fixture({ fail: () => true });
    if (action === 'retry') {
      f.plan.status = 'completed';
      for (const t of f.plan.tasks) {
        t.status = 'success'; t.attempt = 1; t.result = { success: true };
      }
      f.disk.save(f.plan);
    }
    const was = structuredClone(f.plan);
    const r = f.scheduler[action + 'Task'](f.plan, 'a');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'persistence-failed');
    assert.deepEqual(f.plan, was);
    assert.ok(!f.kinds().some(k => k.startsWith('task_')));
    assert.equal((await f.request('/tasks/a/' + action, 'POST')).ok, false);
    assert.equal(f.read().tasks[0].status, was.tasks[0].status);
    await f.idle();
  });
}

test('在跑时跳过写失败，保留当前任务结果，不再自动启动后续', async () => {
  const first = Promise.withResolvers();
  const f = fixture({ run: () => first.promise, fail: p => p.tasks[1].status === 'skipped' });
  await f.scheduler.start(f.plan);
  try {
    const r = await f.request('/tasks/b/skip', 'POST');
    assert.equal(r.ok, false);
  } finally {
    first.resolve(success);
    await f.idle();
  }
  assert.deepEqual(f.starts, ['a']);
  assert.equal(f.read().tasks[0].status, 'success');
  assert.equal(f.read().tasks[1].status, 'pending');
  assert.equal(f.read().tasks[1].attempt, 0);
  assert.equal((await f.request('/start', 'POST')).ok, true);
  await f.idle();
  assert.deepEqual(f.starts, ['a', 'b']);
  assert.ok(!f.kinds().includes('task_skipped'));
});

test('退出收尾写失败，迟到的异步取消不能二次写或发取消终态', async () => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const f = fixture({ run: () => { started.resolve(); return finish.promise; }, fail: (_, n) => n >= 3 });
  await f.scheduler.start(f.plan);
  await started.promise;
  f.scheduler.shutdown();
  finish.resolve({ success: false, cancelled: true });
  await f.idle();
  assert.equal(f.saves(), 3);
  assert.ok(!f.kinds().includes('plan_cancelled'));
  assert.equal(f.plan.tasks[0].attempts.length, 1);
  assert.equal(f.plan.tasks[0].status, 'interrupted');
  f.disk.recoverAll();
  assert.equal(f.read().tasks[0].attempts.length, 1);
});

test('进程重开后恢复尚未成功，磁盘 running 不能冒充真实在跑或准入独立任务', async () => {
  const f = fixture({ tasks: parallel });
  f.plan.status = 'running';
  Object.assign(f.plan.tasks[0], { status: 'running', attempt: 1 });
  f.disk.save(f.plan);
  assert.equal((await f.request('/start', 'POST')).ok, false);
  assert.equal((await f.request()).plan.persistenceIssue.pending, true);
  assert.deepEqual(f.starts, []);
  f.disk.recoverAll();
  assert.equal((await f.request()).plan.executionActive, false);
  assert.equal((await f.request('/tasks/a/retry', 'POST')).ok, true);
  assert.deepEqual(f.starts, []);
  assert.equal(f.read().tasks[0].attempts.length, 1);
});

test('在执行前快照期间停止，不进入适配器，取消记录保留冻结的会话关联', async () => {
  const snapshot = Promise.withResolvers();
  const f = fixture({ gitStatus: () => snapshot.promise });
  await f.scheduler.start(f.plan);
  f.scheduler.stop();
  snapshot.resolve(null);
  await f.idle();
  assert.deepEqual(f.starts, []);
  const attempt = f.read().tasks[0].attempts[0];
  assert.equal(attempt.outcomeStatus, 'cancelled');
  assert.equal(attempt.sessionId, f.events.find(e => e.evt.kind === 'task_start').evt.data.sessionId);
  assert.ok(attempt.sessionId);
});

test('计划面板显示实际执行结果与保存失败，刷新和重新打开不误报执行中', async t => {
  const fs = require('node:fs');
  const { JSDOM } = require('jsdom');
  const { bundle } = require('./esm-bundle.cjs');
  const f = fixture({ fail: p => p.tasks[0].attempts.length > 0 });
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const { window: w } = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => w.close());
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.fetch = async url => {
    const body = url === '/api/agents' ? { ok: true, agents: [] } : (await hit(f.planner, 'GET', url)).body;
    return { status: 200, ok: true, json: async () => body };
  };
  w.eval(bundle(path.resolve(__dirname, '../public/planner.js')).code);
  const open = async () => {
    w.openPlanner({ planId: f.plan.id, conversationId: 'fixture' });
    await new Promise(resolve => setImmediate(resolve));
  };
  await open();
  const find = s => w.document.querySelector(s);
  assert.equal(find('.planner-head-state').textContent, '待执行');
  f.scheduler.on('event', e => w.onExecutionEvent(e));
  await f.scheduler.start(f.plan);
  await f.idle();
  assert.match(find('.planner-next[role=alert]').textContent, /保存失败/);
  await open();
  assert.equal(find('.planner-head-state').textContent, '保存未确认');
  assert.equal(find('.planner-list .ext-item-state').textContent, '保存未确认');
  assert.match(find('.planner-task-state').textContent, /成功.*保存未确认/);
  assert.match(find('.planner-revsum').textContent, /已保存结果/);
  assert.doesNotMatch(find('.planner-revsum').textContent, /尚无结果/);
  assert.ok(!find('.planner-attempt-live'));
  assert.ok(!find('.planner-stop'));
  assert.equal(find('.planner-title').disabled, true);
  assert.doesNotMatch(find('.planner-detail').textContent, /正在执行|开始执行|取消这个任务|跳过/);
  find('.planner-detail .ext-acts .btn').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(find('.planner-next[role=alert]').textContent, /核对/);
  assert.deepEqual(f.starts, ['a']);
});
