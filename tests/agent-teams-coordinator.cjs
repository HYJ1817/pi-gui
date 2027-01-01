'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixture, reviewFixture, receipt, roster, scope, teamPlatform } = require('./fixtures/agent-teams.cjs');

function plan(extra = {}) {
  return { leader: 'lead', maxConcurrency: 2, maxAttempts: 2,
    tasks: ['check', 'second', 'lead'].map(key => ({
      key, dependsOn: key === 'lead' ? ['check', 'second'] : [], directories: [], acceptance: '核对依据 ' + key,
    })), ...extra };
}
function save(f, workflow, roles = roster) {
  return f.act({ type: 'savePreset', name: '并行审阅', presetId: f.view.presets[0].id, roles, workflow });
}
async function setup(overrides, config, workflow = plan(), roles) {
  const f = await reviewFixture(overrides, config);
  const view = await save(f, workflow, roles);
  f.command = { ...f.command, revision: view.revision, presetVersion: 2 };
  return f;
}
function control(view, type, extra = {}) {
  const [run] = view.runs;
  return { type, scopeKey: view.scopeKey, revision: view.revision, runId: run.id,
    generation: run.coordination.generation, commandId: randomUUID(), ...extra };
}
function next(f, view, operation) {
  const [run] = view.runs;
  return { ...f.command, revision: view.revision, commandId: randomUUID(),
    continuation: { runId: run.id, generation: run.coordination.generation, operation } };
}
const statuses = view => view.runs[0].coordination.tasks.map(task => task.status);

test('workflow validates the whole graph, bounds and directory containment before dispatch', async () => {
  const f = await reviewFixture();
  for (const invalid of [{ leader: 'missing' }, { maxAttempts: 4 }, { maxConcurrency: 0 }, { maxConcurrency: 9 },
    { nested: true }, { tasks: [] }]) await assert.rejects(save(f, plan(invalid)), { code: 'invalid' });
  for (const invalid of [{ key: 'lead' }, { key: '3' }, { dependsOn: ['lead'] }, { dependsOn: ['missing'] },
    { directories: ['../src'] }, { directories: ['C:/src'] }, { directories: ['.git'] }, { acceptance: '' },
    { acceptance: 'a\nb' }, { write: true }]) {
    const workflow = plan();
    Object.assign(workflow.tasks[0], invalid);
    await assert.rejects(save(f, workflow), { code: 'invalid' });
  }
  const workflow = plan();
  workflow.tasks[0].directories = ['checks'];
  const view = await save(f, workflow);
  assert.deepEqual(view.presets[0].workflow, workflow);
  await assert.rejects(f.act({ ...f.command, revision: view.revision, presetVersion: 2 }),
    { code: 'material_unverified', accepted: false });
  assert.equal(f.tasks.length, 0);
  assert.equal((await f.read()).runs.length, 0);
});

test('workflow seals blind evidence, blocks descendants, retries only failure and keeps receipts across restart', async () => {
  const calls = [];
  const f = await setup({ dispatch(task) {
    calls.push(task);
    return receipt(task, task.target === 'codex' && calls.length <= 2 ? { text: '{}' } : {});
  } });
  let view = await f.act(f.command);
  assert.deepEqual(statuses(view), ['returned', 'failed', 'blocked']);
  assert.equal(view.runs[0].coordination.canRework, true);
  assert.equal(view.runs[0].coordination.canResume, false);
  assert.equal(calls.length, 2);
  const retry = next(f, view, 'rework');
  view = await f.act(retry);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(t => t.target), ['pi', 'codex', 'codex', 'pi']);
  assert(calls[0].prompt.includes('核对依据 check'));
  assert(!calls[0].prompt.includes('second'));
  assert(!calls[3].prompt.includes('B 尚未通过'));
  assert.equal(new Set(calls.map(task => task.commandId)).size, 4);
  const { tasks, generation } = view.runs[0].coordination;
  assert.equal(generation, 2);
  assert.deepEqual(view.runs[0].coordination.batches, [
    { commandId: f.command.commandId, generation: 1, leader: 'lead' },
    { commandId: retry.commandId, generation: 2, leader: 'lead' },
  ]);
  assert.equal(view.runs[0].coordination.commands, undefined);
  assert.deepEqual(tasks.map(t => t.attempts.length), [1, 2, 1]);
  assert.equal(tasks[1].attempts[1].previousCommandId, tasks[1].attempts[0].commandId);
  assert.equal(tasks[0].evidenceRef, 'M1:L1');
  const reopened = await fixture(f.config);
  for (const cmd of [f.command, retry]) {
    assert.equal((await reopened.act(cmd)).revision, view.revision);
    assert.equal(reopened.service.reviewAbsent(scope.projectId, cmd.commandId), false);
  }
  await assert.rejects(reopened.act({ ...retry, issue: '另一主张' }), { code: 'command_conflict' });
  await assert.rejects(f.act(next(f, view, 'rework')), { code: 'conflict' });
  assert.equal(calls.length, 4);
});

test('pause preserves in-flight answers privately, transfer freezes generation until explicit resume', async () => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const f = await setup({ async dispatch(task) {
    if (task.target === 'codex') { entered.resolve(); await gate.promise; }
    return receipt(task);
  } });
  const pending = f.act(f.command);
  await entered.promise;
  await new Promise(resolve => setImmediate(resolve));
  const mid = await f.read();
  assert.equal(mid.runs[0].sealed, false);
  assert.deepEqual(mid.runs[0].coordination.batches, [{ commandId: f.command.commandId, generation: 1, leader: 'lead' }]);
  assert.doesNotMatch(JSON.stringify(mid), /A 已通过|supports|threadRef|M1:L|promptDigest/);
  assert.equal(mid.runs[0].usage, null);
  const pause = control(mid, 'pauseTeam');
  const paused = await f.act(pause);
  assert.equal((await f.act(pause)).revision, paused.revision);
  await assert.rejects(f.act(control(paused, 'transferTeam', { leader: 'check' })), { code: 'conflict' });
  gate.resolve();
  const settled = await pending;
  assert.equal(settled.runs[0].coordination.state, 'paused');
  assert.equal(settled.runs[0].sealed, false);
  const stale = next(f, settled, 'resume');
  const moved = await f.act(control(settled, 'transferTeam', { leader: 'check' }));
  assert.equal(moved.runs[0].coordination.leader, 'check');
  await assert.rejects(f.act({ ...stale, revision: moved.revision }), { code: 'conflict' });
  const done = await f.act(next(f, moved, 'resume'));
  assert.deepEqual(statuses(done), ['returned', 'returned', 'returned']);
  assert.equal(done.runs[0].coordination.tasks[0].attempts[0].leader, 'lead');
  assert.equal(done.runs[0].coordination.tasks[2].attempts[0].leader, 'check');
});

test('real teams HTTP service, Registry, branch isolation and offline drivers handle a complete workflow', async t => {
  const f = await teamPlatform();
  t.after(f.close);
  const { a, b, request, view, accepted, qualification } = f;
  const send = params => request(a, 'teams', 'act', params);
  const presetId = view.presets[0].id;
  const saved = await send({ type: 'savePreset', scopeKey: view.scopeKey, revision: view.revision,
    presetId, roles: roster, name: 'HTTP 复核', workflow: plan() });
  assert.equal(saved.ok, true, saved.code);
  const selection = { files: ['checks.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const command = { type: 'startReview', commandId: randomUUID(), scopeKey: view.scopeKey, presetId,
    presetVersion: 2, revision: saved.result.revision, issue: '发布检查通过了吗？', confirm: true,
    material: { selection, digest }, materialDigest: digest };
  qualification.delegation = () => false;
  assert.equal((await send(command)).code, 'unavailable');
  qualification.delegation = () => true;
  assert.equal((await send({ ...command, confirm: false })).ok, false);
  assert.equal(accepted.length, 0);
  const result = await send(command);
  assert.equal(result.ok, true, result.code);
  assert.deepEqual(statuses(result.result), ['returned', 'returned', 'returned']);
  assert.equal((await send(command)).result.revision, result.result.revision);
  assert.equal(accepted.length, 3);
  assert.equal(new Set(accepted.map(a => a.threadId)).size, 3);
  assert(accepted[2].text.includes('核对依据 lead'));
  assert(!accepted[2].text.includes('A 已通过'));
  const approve = control(result.result, 'decideTask', { key: 'check', decision: 'accept' });
  assert.equal((await request(b, 'teams', 'act', approve)).code, 'stale_parent');
  const reviewed = await send(approve);
  assert.equal(reviewed.result.runs[0].coordination.tasks[0].acceptance, 'accepted');
  assert.equal((await request(b, 'teams', 'read')).result.runs.length, 0);
  assert.deepEqual(f.actions, []);
  assert.equal(f.registry.liveCount(), 0);
});

test('human acceptance, adoption, rejection and immutable review history remain distinct', async () => {
  const f = await setup();
  let view = await f.act(f.command);
  const decide = (key, decision) => f.act(control(view, 'decideTask', { key, decision }));
  assert.equal(view.runs[0].coordination.state, 'needs_attention');
  await assert.rejects(decide('check', 'adopt'), { code: 'conflict' });
  await assert.rejects(decide('lead', 'accept'), { code: 'conflict' });
  const record = { type: 'record', runId: view.runs[0].id, summary: '已核对', dissent: '有反例', revisit: '明天' };
  await assert.rejects(f.act(record), { code: 'conflict' });
  view = await decide('check', 'accept');
  view = await decide('check', 'adopt');
  view = await decide('second', 'reject');
  const prevId = view.runs[0].members[1].commandId;
  view = await f.act(next(f, view, 'rework'));
  const [first, second] = view.runs[0].coordination.tasks;
  assert(first.adopted && first.acceptance === 'accepted');
  assert.equal(second.attempts[0].acceptance, 'rejected');
  assert.equal(second.attempts[1].previousCommandId, prevId);
  assert.equal(second.acceptance, 'pending');
  assert.equal(second.attempts[1].nativeStatus, 'completed');
  assert.equal(f.tasks.length, 4);
  view = await decide('second', 'accept');
  view = await decide('lead', 'accept');
  assert.deepEqual(view.runs[0].coordination.summary, { needsYou: [], inProgress: [], completed: ['check', 'second', 'lead'] });
  assert.equal(view.runs[0].coordination.state, 'completed');
  assert.equal((await f.act(record)).records.length, 1);
  assert.equal(f.tasks.length, 4);
});

test('concurrency is bounded per wave and Codex leases never overlap across models', async () => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const roles = [roster[1], { ...roster[1], name: '另一位' }, roster[0], roster[2]];
  const tasks = roles.map((r, i) => ({ key: 'r' + i, directories: [], dependsOn: [], acceptance: '有引文' }));
  let active = 0, codex = 0, peak = 0, codexPeak = 0;
  const f = await setup({ async dispatch(task) {
    active++;
    if (task.target === 'codex') codex++;
    peak = Math.max(active, peak);
    codexPeak = Math.max(codexPeak, codex);
    if (active === 2) started.resolve();
    await gate.promise;
    active--;
    if (task.target === 'codex') codex--;
    return receipt(task);
  } }, {}, plan({ tasks, leader: 'r0' }), roles);
  const [result, replay] = [f.act(f.command), f.act(f.command)];
  await started.promise;
  assert.equal(peak, 2);
  gate.resolve();
  await Promise.all([result, replay]);
  assert.equal(codexPeak, 1);
  assert.equal(peak, 2);
  const view = await f.read();
  assert.equal(view.runs.length, 1);
  assert.deepEqual(view.runs[0].coordination.tasks.map(t => t.attempts.length), [1, 1, 1, 1]);
});

test('only proved non-delivery or completed invalid evidence is retryable, with a finite attempt cap', async () => {
  let calls = 0;
  const f = await setup({ dispatch(task) {
    calls++;
    if (task.target === 'codex') throw Object.assign(Error(), { code: 'workspace_in_use' });
    return receipt(task, { text: JSON.stringify({ verdict: 'unknown', quote: '', claim: '无法核实' }) });
  } });
  const first = await f.act(f.command);
  assert.deepEqual(statuses(first), ['failed', 'failed', 'blocked']);
  const view = await f.act(next(f, first, 'rework'));
  assert.equal(view.runs[0].coordination.canRework, false);
  await assert.rejects(f.act(next(f, view, 'rework')), { code: 'conflict' });
  await assert.rejects(f.act(control(view, 'decideTask', { key: 'check', decision: 'accept' })), { code: 'conflict' });
  assert.equal(calls, 4);
});

test('lost acknowledgements block replay, fresh request IDs, dependency work and rework even after reopen', async () => {
  let calls = 0;
  const f = await setup({ dispatch() {
    calls++;
    throw Object.assign(Error(), { code: 'dispatch_unavailable' });
  } }, {}, plan({ maxConcurrency: 1 }));
  const view = await f.act(f.command);
  assert.equal(calls, 1);
  assert.deepEqual(statuses(view), ['unknown', 'queued', 'blocked']);
  const reopened = await fixture(f.config);
  assert.equal((await reopened.act(f.command)).revision, view.revision);
  for (const cmd of [next(f, view, 'resume'), next(f, view, 'rework'),
    { ...f.command, commandId: randomUUID(), revision: view.revision }]) {
    await assert.rejects(reopened.act(cmd), { code: 'conflict' });
  }
  assert.equal(calls, 1);
});

test('restart reconciles a durable intent without claiming absence or allowing a stale scheduler to advance', async () => {
  const gate = Promise.withResolvers(), sent = Promise.withResolvers();
  let calls = 0;
  const f = await setup({ async dispatch(task) {
    calls++;
    sent.resolve();
    await gate.promise;
    return receipt(task);
  } }, {}, plan({ maxConcurrency: 1 }));
  const pending = f.act(f.command);
  await sent.promise;
  const mid = await f.read();
  assert.equal(mid.runs[0].coordination.canRecover, false);
  await assert.rejects(f.act(control(mid, 'recoverTeam')), { code: 'conflict' });
  const reopened = await fixture(f.config);
  const current = await reopened.read();
  assert.equal(current.runs[0].coordination.canRecover, true);
  assert.equal(current.revision, mid.revision);
  const reconcile = control(current, 'recoverTeam');
  const result = await reopened.act(reconcile);
  assert.equal((await reopened.act(reconcile)).revision, result.revision);
  assert.deepEqual(statuses(result), ['unknown', 'queued', 'blocked']);
  assert.equal(result.runs[0].coordination.canResume, false);
  gate.resolve();
  await pending;
  assert.deepEqual(await reopened.read(), result);
  assert.equal(calls, 1);
});

test('pause while awaiting revalidation neither delivers nor consumes an attempt, unavailable leader cannot take over', async () => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const f = await setup({}, { async authorize(_, action) {
    if (action === 'dispatch') { entered.resolve(); await gate.promise; }
    return { allowed: true, canEdit: true };
  } }, plan({ maxConcurrency: 1 }));
  const pending = f.act(f.command);
  await entered.promise;
  await f.act(control(await f.read(), 'pauseTeam'));
  gate.resolve();
  const view = await pending;
  assert.equal(f.tasks.length, 0);
  assert.equal(view.runs[0].coordination.canResume, true);
  assert.equal(view.runs[0].coordination.tasks[0].attempts.length, 0);
  const old = f.review.profiles;
  f.review.profiles = () => old().filter(p => p.id !== 'codex');
  await assert.rejects(f.act(control(view, 'transferTeam', { leader: 'second' })), { code: 'unavailable' });
  assert.equal((await f.read()).runs[0].coordination.leader, 'lead');
  f.review.profiles = old;
  const resume = next(f, view, 'resume');
  await assert.rejects(f.act({ ...resume, issue: '改了问题' }), { code: 'conflict' });
  await assert.rejects(f.act({ ...resume, confirm: false }), { code: 'invalid' });
  await assert.rejects(f.act({ ...resume, materialDigest: 'a'.repeat(64) }), { code: 'material_changed' });
  const updated = await save(f, plan({ maxAttempts: 3 }));
  assert.equal(updated.runs[0].preset.version, 2);
  assert.equal(updated.runs[0].coordination.canResume, false);
  await assert.rejects(f.act({ ...resume, revision: updated.revision, presetVersion: 3 }), { code: 'conflict' });
  assert.equal(f.tasks.length, 0);
});

for (const type of ['stopTeam', 'stopReview']) {
  test(type + ' freezes the batch before cancellation and rejects late success or a second generation', async () => {
    const delivered = Promise.withResolvers(), gate = Promise.withResolvers();
    let aborted = 0, calls = 0;
    const f = await setup({ async dispatch(task, { signal }) {
      calls++;
      signal.addEventListener('abort', () => aborted++);
      delivered.resolve();
      await gate.promise;
      return receipt(task);
    } }, {}, plan({ maxConcurrency: 1 }));
    const pending = f.act(f.command);
    await delivered.promise;
    const mid = await f.read();
    const stop = type === 'stopTeam' ? control(mid, type) : { type, scopeKey: mid.scopeKey, commandId: f.command.commandId };
    const result = await f.act(stop);
    assert.equal(result.runs[0].coordination.state, 'stopped');
    assert.equal(result.runs[0].coordination.generation, 2);
    assert.deepEqual(statuses(result), ['unknown', 'stopped', 'stopped']);
    assert.equal(aborted, 1);
    await pending;
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(await f.read(), result);
    assert.equal((await f.act(f.command)).revision, result.revision);
    if (type === 'stopTeam') assert.equal((await f.act(stop)).revision, result.revision);
    await assert.rejects(f.act(next(f, result, 'resume')), { code: 'conflict' });
    assert.equal(calls, 1);
  });
}

test('an interrupted native release preserves the private answer, cleanup cannot be re-created from disk', async () => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  const f = await setup({ async dispatch(task, { onResult }) {
    const reply = receipt(task);
    onResult(reply);
    entered.resolve();
    await gate.promise;
    return reply;
  } }, {}, plan({ maxConcurrency: 1 }));
  const pending = f.act(f.command);
  await entered.promise;
  const reopened = await fixture(f.config);
  const current = await reopened.read();
  assert.doesNotMatch(JSON.stringify(current), /A 已通过|threadRef|M1:L|promptDigest|cleanupPending/);
  const view = await reopened.act(control(current, 'recoverTeam'));
  assert.equal(view.runs[0].members[0].evidenceRef, 'M1:L1');
  assert.equal(view.runs[0].members[0].cleanupPending, true);
  assert.equal(view.runs[0].coordination.canResume, false);
  await assert.rejects(reopened.act(next(f, view, 'resume')), { code: 'cleanup_pending' });
  gate.resolve();
  await pending;
  assert.deepEqual(await reopened.read(), view);
});

test('a retained cleanup is the only operation allowed before continuing the queue', async () => {
  let releases = 0, calls = 0;
  const f = await setup({ dispatch(task, { onResult, onCleanup }) {
    const reply = receipt(task);
    onResult(reply);
    if (++calls === 1) {
      onCleanup(() => { releases++; });
      reply.cleanupPending = true;
    }
    return reply;
  } }, {}, plan({ maxConcurrency: 1 }));
  const pending = await f.act(f.command);
  const [run] = pending.runs;
  assert.equal(calls, 1);
  assert.equal(run.coordination.canResume, false);
  assert.deepEqual(run.cleanup, [run.members[0].commandId]);
  const released = await f.act({ type: 'cleanupReview', scopeKey: pending.scopeKey, commandId: run.commandId,
    memberId: run.cleanup[0] });
  assert.equal(releases, 1);
  assert.equal(released.runs[0].coordination.canResume, true);
  assert.equal(calls, 1);
  const done = await f.act(next(f, released, 'resume'));
  assert.deepEqual(statuses(done), ['returned', 'returned', 'returned']);
  assert.equal(calls, 3);
});

test('time budget stops new dispatches and a late answer never unlocks its successor', async () => {
  let clock = 0, calls = 0;
  const f = await setup({ dispatch(task) {
    calls++;
    clock = 300000;
    return receipt(task);
  } }, { now: () => clock }, plan({ maxConcurrency: 1 }));
  const done = await f.act(f.command);
  assert.equal(calls, 1);
  assert.deepEqual(statuses(done), ['unknown', 'queued', 'blocked']);
  assert.equal(done.runs[0].coordination.canResume, false);
});

function diskState(f) {
  const fs = require('node:fs'), path = require('node:path');
  const dir = f.config.dataDir;
  const file = path.join(dir, fs.readdirSync(dir, { recursive: true }).find(x => x.endsWith('.json')));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')).state;
  const replace = state => {
    const { digest } = require('../server/agent-teams/contract.js');
    fs.writeFileSync(file, JSON.stringify({ state, checksum: digest(state) }));
  };
  return { read, replace };
}

test('v1 stays readable without side effects, v2 fences old writers even after workflow removal', async () => {
  const f = await reviewFixture();
  const old = await f.act(f.command);
  const disk = diskState(f);
  const legacy = disk.read();
  assert.equal(legacy.version, 1);
  const reopened = await fixture(f.config);
  assert.deepEqual((await reopened.read()).runs, old.runs);
  assert.deepEqual(disk.read(), legacy);
  await save(f, plan());
  assert.equal(disk.read().version, 2);
  assert.deepEqual(disk.read().runs, legacy.runs);
  const edit = { type: 'savePreset', presetId: old.presets[0].id, name: '旧表单', roles: roster };
  await assert.rejects(f.act(edit), { code: 'conflict' });
  const removed = await f.act({ ...edit, workflow: null });
  assert.equal(disk.read().version, 2);
  assert.equal(removed.presets[0].workflow, undefined);
  assert.deepEqual((await (await fixture(f.config)).read()).runs, old.runs);
});

test('misaligned attempts, downgrade and duplicate command IDs fail closed even with a recomputed checksum', async () => {
  const f = await setup();
  await f.act(f.command);
  const disk = diskState(f);
  const original = disk.read();
  assert.equal(original.version, 2);
  for (const corrupt of [
    state => { state.version = 1; },
    state => { state.version = 3; },
    state => { state.runs[0].coordination.tasks[0].attempts = []; },
    state => { state.runs[0].coordination.tasks.reverse(); },
    state => { state.runs[0].coordination.commands.push(state.runs[0].coordination.commands[0]); },
  ]) {
    const damaged = structuredClone(original);
    corrupt(damaged);
    disk.replace(damaged);
    const reopened = await fixture(f.config);
    await assert.rejects(reopened.read(), { code: 'storage' });
    await assert.rejects(reopened.act(f.command), { code: 'storage' });
  }
  assert.equal(f.tasks.length, 3);
});

for (const type of ['stopTeam', 'stopReview']) {
  const makeStop = view => type === 'stopTeam' ? control(view, type) :
    { type, scopeKey: view.scopeKey, commandId: view.runs[0].commandId };
  for (const loseRead of [false, true]) {
    test(type + ' cancels the exact owner after lost durable acknowledgement' + (loseRead ? ' on replay' : ''), async t => {
      const { createStoreDisk } = require('../server/subagents/store-fs.js');
      const delivered = Promise.withResolvers(), gate = Promise.withResolvers();
      t.after(() => gate.resolve());
      const teamStorage = { revisions: new Map() };
      const binding = { owner: 'A', branchEpoch: 2 };
      let aborted = 0, failWrite = false, failRead = false, allow = true;
      const f = await setup({ binding, async dispatch(task, { signal }) {
        signal.addEventListener('abort', () => aborted++);
        delivered.resolve();
        await gate.promise;
        return receipt(task);
      } }, { teamStorage, authorize: (_, action) => ({ allowed: action !== type || allow, canEdit: true }),
        createStoreDisk(options) {
          const disk = createStoreDisk({ ...options, privacyCheck: () => true });
          return { ...disk, read(...args) {
            if (failRead) throw Error('offline');
            return disk.read(...args);
          }, write(...args) {
            disk.write(...args);
            if (failWrite) {
              failWrite = false;
              failRead = loseRead;
              throw Error('lost after publish');
            }
          } };
        } }, plan({ maxConcurrency: 1 }));
      const pending = f.act(f.command);
      await delivered.promise;
      const view = await f.read();
      const stop = makeStop(view);
      const other = await fixture({ ...f.config, review: { ...f.review, binding: { ...binding, branchEpoch: 3 } } });
      const send = (service = f.service) => type === 'stopReview' ? service.controlBound(stop) : service.act(scope, stop);
      await assert.rejects(send(other.service), { code: type === 'stopReview' ? 'not_found' : 'denied' });
      allow = false;
      await assert.rejects(send(), { code: 'denied' });
      allow = true;
      assert.equal(aborted, 0);
      failWrite = true;
      if (loseRead) {
        await assert.rejects(send(), { code: 'storage' });
        failRead = false;
        const saved = await f.read();
        assert.equal(saved.runs[0].coordination.state, 'stopped');
        assert.equal(aborted, 0);
        await assert.rejects(send(other.service));
        allow = false;
        await assert.rejects(send(), { code: 'denied' });
        assert.equal(aborted, 0);
        allow = true;
      }
      await send();
      assert.equal(aborted, 1);
      const stopped = await f.read();
      assert.equal(stopped.revision, view.revision + 1);
      assert.equal(stopped.runs[0].coordination.state, 'stopped');
      gate.resolve();
      await pending;
      assert.deepEqual(await f.read(), stopped);
      assert.equal(aborted, 1);
    });
  }

  for (const outcome of ['confirmed', 'pending', 'wrong turn']) {
    test(type + ' during release reconciles only the checkpointed turn, release ' + outcome, async () => {
      const checkpoint = Promise.withResolvers(), release = Promise.withResolvers(), dispatched = Promise.withResolvers();
      let calls = 0, retries = 0;
      const f = await setup({ async dispatch(task, { onResult, onCleanup }) {
        calls++;
        const reply = receipt(task);
        onResult(reply);
        checkpoint.resolve();
        await release.promise;
        if (outcome === 'pending') {
          onCleanup(() => { retries++; });
          reply.cleanupPending = true;
        }
        if (outcome === 'wrong turn') reply.turnId = randomUUID();
        dispatched.resolve();
        return reply;
      } }, {}, plan({ maxConcurrency: 1 }));
      const pending = f.act(f.command);
      await checkpoint.promise;
      const view = await f.read();
      assert.doesNotMatch(JSON.stringify(view), /A 已通过|threadRef|M1:L/);
      const stopped = await f.act(makeStop(view));
      const first = stopped.runs[0].members[0];
      assert.equal(first.cleanupPending, true);
      assert.equal(first.evidenceRef, 'M1:L1');
      release.resolve();
      await dispatched.promise;
      await pending;
      await new Promise(resolve => setImmediate(resolve));
      const after = (await f.read()).runs[0];
      assert.equal(after.coordination.state, 'stopped');
      assert.equal(after.coordination.canResume, false);
      assert.deepEqual(after.members[0].source, first.source);
      assert.equal(after.members[0].claim, first.claim);
      assert.equal(after.members[0].cleanupConfirmed, outcome === 'confirmed' ? true : undefined);
      assert.equal(after.members[0].cleanupPending, outcome === 'confirmed' ? undefined : true);
      if (outcome === 'pending') {
        assert.deepEqual(after.cleanup, [first.commandId]);
        const cleaned = await f.act({ type: 'cleanupReview', scopeKey: view.scopeKey,
          commandId: after.commandId, memberId: first.commandId });
        assert.equal(cleaned.runs[0].members[0].cleanupConfirmed, true);
        assert.equal(retries, 1);
      }
      assert.equal(calls, 1);
    });
  }
}

test('a repeated native thread invalidates both blind answers before dependency dispatch', async () => {
  const f = await setup({ dispatch(task, { onResult }) {
    const reply = receipt(task, { threadId: 'same-thread' });
    onResult(reply);
    return reply;
  } });
  const view = await f.act(f.command);
  assert.deepEqual(statuses(view), ['unknown', 'unknown', 'blocked']);
  assert.equal(view.runs[0].usage.returned, 0);
  assert.equal(view.runs[0].coordination.canRework, false);
  assert.doesNotMatch(JSON.stringify(view), /A 已通过|B 尚未通过|threadRef/);
});

test('real Registry release after coordinated stop updates cleanup only and never wakes a queued reviewer', async t => {
  const { dispatchFixture } = require('./fixtures/agent-teams.cjs');
  const close = Promise.withResolvers(), gate = Promise.withResolvers(), finished = Promise.withResolvers();
  const d = dispatchFixture({ afterClose: () => { close.resolve(); return gate.promise; } });
  t.after(async () => { gate.resolve(); await d.registry.dispose(); });
  const f = await setup({ dispatch: async (...args) => {
    try { return await d.dispatch(...args); } finally { finished.resolve(); }
  } }, {}, plan({ maxConcurrency: 1 }));
  const pending = f.act(f.command);
  await close.promise;
  const stop = control(await f.read(), 'stopTeam');
  const result = await f.act(stop);
  assert.equal(result.runs[0].members[0].cleanupPending, true);
  gate.resolve();
  await finished.promise;
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  const [run] = (await f.read()).runs;
  assert.equal(run.members[0].cleanupConfirmed, true);
  assert.equal(run.members[0].cleanupPending, undefined);
  assert.equal(run.coordination.state, 'stopped');
  assert.equal(d.registry.liveCount(), 0);
  assert.equal(d.accepted.length, 1);
});

test('scope compares path components and rechecks the same material before each queued dispatch', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { createAgentMaterial } = require('../server/agent-material/index.js');
  const workflow = plan({ maxConcurrency: 1 });
  workflow.tasks[0].directories = ['src'];
  const f = await setup({}, {}, workflow);
  for (const dir of ['src', 'src-extra']) {
    fs.mkdirSync(path.join(f.cwd, dir));
    fs.writeFileSync(path.join(f.cwd, dir, 'checks.txt'), 'A passed\nB pending\n');
  }
  const selected = createAgentMaterial({ cwd: f.cwd });
  async function commandFor(dir) {
    const selection = { files: [dir + '/checks.txt'] };
    const { digest } = await selected.preview(selection);
    return { ...f.command, materialDigest: digest, material: { selection, digest } };
  }
  await assert.rejects(f.act(await commandFor('src-extra')), { code: 'material_unverified', accepted: false });
  const send = f.review.dispatch;
  f.review.dispatch = task => {
    fs.writeFileSync(path.join(f.cwd, 'src', 'checks.txt'), 'changed');
    return send(task);
  };
  const cmd = await commandFor('src');
  const view = await f.act(cmd);
  assert.equal(f.tasks.length, 1);
  assert(f.tasks[0].prompt.includes('"directories":["src"]'));
  assert.equal(view.runs[0].coordination.state, 'paused');
  assert.equal(view.runs[0].coordination.tasks[1].commandId, null);
  await assert.rejects(f.act({ ...next(f, view, 'resume'), material: cmd.material, materialDigest: cmd.materialDigest }),
    { code: 'material_changed' });
  assert.equal(f.tasks.length, 1);
});
