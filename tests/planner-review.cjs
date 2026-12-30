'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { fixture } = require('./fixtures/planner-review.cjs');
const flush = () => new Promise(resolve => setImmediate(resolve));
const confirmation = a => ({ 'x-pi-gui-attempt-version': a.resultVersion, 'x-pi-gui-verification-version': a.verificationVersion });

test('R1 failed start never launches, failed completion retires the run and cannot be replayed', async () => {
  const f = await fixture();
  await f.run();
  const save = f.store.save;
  f.store.save = () => { throw Error('private fixture path'); };
  assert.equal(f.verifier.start(f.target).code, 'verification-start-failed');
  assert.equal(f.verifier.hasRunning(), false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.events.some(e => e.kind === 'verification_start'), false);
  f.store.save = save;
  assert.equal(f.verifier.start(f.target).ok, true);
  f.store.save = () => { throw Error('private fixture path'); };
  await f.idle();
  assert.equal(f.calls.length, 2);
  assert.equal(f.events.at(-1).data.status, 'unknown');
  assert.equal(f.verifier.start(f.target).code, 'verification-unconfirmed');
  const a = (await f.view()).tasks[0].attempts[0];
  assert.equal(a.verificationUnconfirmed, true);
  assert.equal(a.verificationRunning, false);
  assert.equal(a.verificationResult, null);
  f.store.save = save;
  assert.equal(f.load().tasks[0].attempts[0].verificationResult.status, 'running');
  assert.equal(f.store.recoverAll().recovered, 1);
  assert.equal(f.load().tasks[0].attempts[0].verificationResult.status, 'interrupted');
  assert.equal(f.calls.length, 2);
});

test('B1 failed finish survives two restarts, only a checked, current verification can be retried once', async () => {
  const f = await fixture();
  await f.run();
  const attempt = async owner => (await owner.view()).tasks[0].attempts[0];
  const initial = await attempt(f);
  const { resultVersion } = initial;
  const original = confirmation(initial);
  const count = () => f.calls.filter(c => c.shell).length;
  f.state.shell = async () => {
    f.store.save = () => { throw Error('finish failed'); };
    return { ok: true, exitCode: 0 };
  };
  const first = (await f.verify(original)).body;
  assert.equal(first.ok, true);
  await f.idle();
  assert.equal((await f.verify(original)).body.code, 'verification-unconfirmed');
  assert.equal((await attempt(f)).verificationVersion, undefined);
  const second = await fixture({ restart: f });
  assert.equal((await second.verify(original)).body.ok, false);
  const recovered = await attempt(second);
  assert.equal(recovered.resultVersion, resultVersion);
  assert.equal(recovered.verificationUnconfirmed, true);
  assert.equal(recovered.verificationResult.runId, first.verification.runId);
  assert.equal(recovered.verificationResult.needsConfirmation, true);
  assert.ok(recovered.verificationVersion);
  const third = await fixture({ restart: second });
  assert.equal((await attempt(third)).verificationVersion, recovered.verificationVersion);
  const retry = { ...original, 'x-pi-gui-verification-version': recovered.verificationVersion };
  const checked = { ...retry, 'x-pi-gui-verification-checked': 'true' };
  for (const headers of [{}, original, retry, { ...checked, 'x-pi-gui-verification-version': 'stale' },
    { ...checked, 'x-pi-gui-attempt-version': 'stale' }, { ...retry, 'x-pi-gui-verification-checked': 'false' }]) {
    assert.equal((await third.verify(headers)).body.ok, false);
  }
  assert.equal(third.verifier.start(third.target).ok, false);
  assert.equal(count(), 1);
  const save = third.store.save;
  third.store.save = () => { throw Error('retry start failed'); };
  assert.equal((await third.verify(checked)).body.code, 'verification-start-failed');
  third.store.save = save;
  assert.equal((await attempt(third)).verificationUnconfirmed, true);
  assert.equal(count(), 1);
  assert.equal((await third.verify(checked)).body.ok, true);
  await third.idle();
  const done = await attempt(third);
  assert.equal(done.verificationResult.status, 'passed');
  assert.equal(done.verificationUnconfirmed, undefined);
  assert.notEqual(done.verificationVersion, recovered.verificationVersion);
  assert.equal(done.resultVersion, resultVersion);
  for (const headers of [{}, original, checked]) assert.equal((await third.verify(headers)).body.ok, false);
  assert.equal(count(), 2);
  const rerun = { ...original, 'x-pi-gui-verification-version': done.verificationVersion };
  assert.equal((await third.verify(rerun)).body.ok, true);
  await third.idle();
  assert.equal((await third.verify(rerun)).body.ok, false);
  assert.equal(count(), 3);
});

test('P1 first edit fences legacy writes for title-only edits and mixed plans', async () => {
  for (const mixed of [false, true]) {
    const f = await fixture();
    if (mixed) await f.run();
    const original = await f.view();
    const tasks = [...original.tasks, { id: 'd', title: '新增任务' }];
    assert.equal((await f.req('PUT', f.route, { tasks })).status, 409);
    const first = mixed ? { title: '改名' } : { tasks, expectedStructure: original.structureVersion };
    const [ok, stale] = await Promise.all([first, { tasks: original.tasks }].map(body => f.req('PUT', f.route, body)));
    assert.equal(ok.body.ok, true);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'plan-conflict');
    const restarted = await fixture({ restart: f });
    const put = body => restarted.req('PUT', f.route, body);
    assert.equal((await put({ tasks: original.tasks })).status, 409);
    assert.equal((await put({ expectedStructure: original.structureVersion, tasks })).status, 409);
    const view = await restarted.view();
    assert.deepEqual(view.tasks.map(t => t.id), (mixed ? original.tasks : tasks).map(t => t.id));
    assert.equal(view.title, mixed ? '改名' : original.title);
    assert.equal((await put({ expectedStructure: view.structureVersion, tasks })).body.ok, true);
    assert.equal((await put({ expectedStructure: view.structureVersion, tasks })).status, 409);
  }
});

test('P1 all historical tasks still require a current structure, including after restart and ABA', async () => {
  const f = await fixture();
  const initial = f.load();
  initial.tasks[0].reviewGate = false;
  f.store.save(initial);
  await f.run();
  const before = await f.view();
  assert.deepEqual(before.tasks.map(t => t.attempts.length), [1, 1, 1]);
  const tasks = structuredClone(before.tasks);
  Object.assign(tasks[0], { reviewGate: true, description: 'first-window', verification: { command: 'updated' } });
  tasks[2].dependsOn = ['a', 'b'];
  const disk = f.load();
  for (const body of [{ tasks }, { tasks: before.tasks }, { title: 'other', tasks: null }, { concurrency: 2 },
    { goal: 'change instructions' }, { reviewGate: false }, { prepareRevision: {} }, { appendOpinion: {} }]) {
    assert.equal((await f.req('PUT', f.route, body)).status, 409);
    assert.deepEqual(f.load(), disk);
  }
  const edit = await f.req('PUT', f.route, { expectedStructure: before.structureVersion, tasks });
  assert.equal(edit.body.ok, true);
  const g = await fixture({ restart: f });
  const saved = await g.view();
  assert.ok(saved.editRevision);
  assert.equal(saved.structureVersion, edit.body.plan.structureVersion);
  for (const expectedStructure of [undefined, null, '', before.structureVersion]) {
    const stale = await g.req('PUT', g.route, { title: 'other', tasks: before.tasks, expectedStructure });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'plan-conflict');
  }
  assert.equal((await g.req('PUT', g.route, { title: 'other' })).status, 409);
  assert.equal(g.load().tasks[0].reviewGate, true);
  assert.equal(g.load().tasks[0].description, 'first-window');
  assert.equal(g.load().tasks[0].verification.command, 'updated');
  assert.deepEqual(g.load().tasks[2].dependsOn, ['a', 'b']);
  assert.equal((await g.req('POST', g.route + '/tasks/b/retry')).body.ok, true);
  const start = await g.start((await g.view()).executionVersion);
  assert.equal(start.body.ok, false);
  assert.equal(start.body.code, 'nothing-ready');
  await g.scheduler.waitIdle(2000);
  assert.deepEqual(f.calls.map(c => c.task), ['a', 'b', 'c']);
  assert.equal(g.load().tasks[1].status, 'pending');
  const waiting = await g.view();
  assert.equal(waiting.workflowReason, 'waiting-review');
  assert.equal(waiting.tasks[1].blockedReason, 'waiting-review');
  assert.deepEqual(waiting.tasks[1].waitingOn, ['a']);
  const restored = await g.req('PUT', g.route, { expectedStructure: saved.structureVersion, tasks: before.tasks });
  assert.equal(restored.body.ok, true);
  assert.notEqual(restored.body.plan.structureVersion, before.structureVersion);
  assert.equal((await g.req('PUT', g.route, { expectedStructure: before.structureVersion, tasks })).status, 409);
});

test('P1 one legacy title edit preserves all historical state and establishes a durable revision', async () => {
  const f = await fixture();
  const plan = f.load();
  plan.tasks[0].reviewGate = false;
  f.store.save(plan);
  await f.run();
  const before = f.load();
  assert.equal((await f.req('PUT', f.route, { title: 'new' })).body.ok, true);
  const g = await fixture({ restart: f });
  const after = g.load();
  assert.ok(after.editRevision);
  assert.deepEqual(after, { ...before, title: 'new', editRevision: after.editRevision, updatedAt: after.updatedAt });
  assert.equal((await g.req('PUT', g.route, { title: 'old' })).status, 409);
  assert.equal((await g.req('PUT', g.route, { tasks: before.tasks })).status, 409);
});

test('R1 cross-plan admission in both orders, stop, shutdown, late result and same-key restart', async () => {
  const f = await fixture();
  await f.run();
  const other = f.make('other');
  let release;
  f.state.shell = () => new Promise(resolve => { release = resolve; });
  assert.equal(f.verifier.start(f.target).ok, true);
  await flush();
  assert.equal((await f.scheduler.start(other)).code, 'verification-active');
  assert.equal(f.scheduler.retryTask(f.load(), 'a').code, 'verification-active');
  assert.equal(f.verifier.stop(f.target).ok, true);
  assert.equal(f.verifier.hasRunning(), true);
  f.verifier.shutdown();
  const late = release;
  assert.equal(f.verifier.start(f.target).ok, true);
  await flush();
  late({ ok: true, exitCode: 0 });
  await flush();
  assert.equal(f.verifier.hasRunning(), true);
  release({ ok: false, cancelled: true });
  await f.idle();
  assert.equal(f.load().tasks[0].attempts[0].verificationResult.status, 'interrupted');
  f.state.wait = new Promise(resolve => { release = resolve; });
  assert.equal((await f.scheduler.start(other)).ok, true);
  assert.equal(f.verifier.start(f.target).code, 'plan-active');
  release();
  await f.scheduler.waitIdle(2000);
});

test('B2 confirmation covers both directory objects between detail and POST, including reruns and legacy fallback', async () => {
  for (const mode of ['root', 'cwd', 'fallback', 'repeat', 'recovered']) {
    const f = await fixture();
    const root = f.state.cwd = path.join(f.root, 'project'), cwd = path.join(root, 'sub');
    fs.mkdirSync(cwd, { recursive: true });
    const p = f.load();
    p.projectRoot = root;
    p.tasks[0].workingDirectory = 'sub';
    f.store.save(p);
    await f.run();
    await f.req('PUT', f.route, opinion(await f.view(), 'Pi #1'));
    if (mode === 'fallback') {
      const legacy = f.load();
      delete legacy.tasks[0].attempts[0].workingDirectorySnapshot;
      f.store.save(legacy);
    }
    if (mode === 'repeat' || mode === 'recovered') {
      if (mode === 'recovered') f.state.shell = () => { f.store.save = () => { throw Error('failed finish'); }; return { ok: true }; };
      assert.equal(f.verifier.start(f.target).ok, true);
      await f.idle();
    }
    const g = await fixture({ restart: f });
    const detail = async () => (await g.view()).tasks[0].attempts[0];
    const a = await detail(), before = g.load(), count = g.calls.length;
    const checked = mode === 'recovered' ? { 'x-pi-gui-verification-checked': 'true' } : {};
    const target = mode === 'root' ? root : cwd;
    fs.renameSync(target, target + '-old');
    fs.mkdirSync(target);
    if (mode === 'root') fs.renameSync(path.join(root + '-old', 'sub'), cwd);
    for (const headers of [{ ...confirmation(a), ...checked }, {}, { 'x-pi-gui-attempt-version': a.resultVersion },
      { 'x-pi-gui-verification-version': a.verificationVersion }]) {
      assert.equal((await g.verify(headers)).body.ok, false, mode);
      await g.idle();
      assert.equal(g.calls.length, count);
      assert.deepEqual(g.load(), before);
    }
    const b = await detail();
    assert.ok(a.verificationVersion);
    assert.notEqual(a.verificationVersion, b.verificationVersion);
    assert.equal(a.resultVersion, b.resultVersion);
    assert.deepEqual(b.opinions, a.opinions);
    assert.equal((await g.verify({ ...confirmation(b), ...checked })).body.ok, true);
    await g.idle();
    assert.equal(g.calls.length, count + 1);
    assert.equal((await detail()).verificationResult.status, 'passed');
  }
});

test('B2 real Git tree stays identical across replacements before POST and before launch', async () => {
  const { worktreeTree } = await import('../lib/git.js');
  const execFile = require('node:util').promisify(require('node:child_process').execFile);
  const f = await fixture();
  const root = f.state.cwd = path.join(f.root, 'repo');
  const sub = path.join(root, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'file.txt'), 'same');
  await execFile('git', ['init', '-q'], { cwd: root, windowsHide: true });
  const tree = async () => {
    const snapshot = await worktreeTree(root);
    assert.equal(snapshot.ok, true, snapshot.reason);
    return snapshot.tree;
  };
  const p = f.load();
  p.projectRoot = root;
  p.tasks[0].workingDirectory = 'sub';
  f.store.save(p);
  f.state.tree = await tree();
  await f.run();
  const detail = async () => (await f.view()).tasks[0].attempts[0];
  const first = await detail();
  assert.ok(first.resultTree);
  // Only the parent changes. Move both Git data and the original subdirectory.
  const old = path.join(f.root, 'old');
  fs.renameSync(root, old);
  fs.mkdirSync(root);
  for (const name of ['.git', 'sub']) fs.renameSync(path.join(old, name), path.join(root, name));
  assert.equal(await tree(), first.resultTree);
  assert.equal((await f.verify(confirmation(first))).body.code, 'stale-verification');
  const fresh = await detail();
  assert.equal(fresh.resultVersion, first.resultVersion);
  assert.notEqual(fresh.verificationVersion, first.verificationVersion);
  assert.equal(fresh.verificationResult, null);

  // Pause the pre-launch read after admission. Replace only the execution
  // directory and supply the independently observed, still identical tree.
  const read = Promise.withResolvers();
  f.scheduler.versionTree = () => read.promise;
  assert.equal((await f.verify(confirmation(fresh))).body.ok, true);
  fs.renameSync(sub, path.join(old, 'sub'));
  fs.mkdirSync(sub);
  fs.copyFileSync(path.join(old, 'sub', 'file.txt'), path.join(sub, 'file.txt'));
  const beforeLaunch = await tree();
  assert.equal(beforeLaunch, first.resultTree);
  read.resolve(beforeLaunch);
  await f.idle();
  assert.equal((await detail()).verificationResult.status, 'interrupted');
  assert.equal(f.calls.filter(c => c.shell).length, 0);
});

test('B2 identical trees cannot hide replacement of the project root or execution directory', async () => {
  for (const mode of ['root', 'cwd', 'during-shell', 'after-tree']) {
    const f = await fixture();
    const root = path.join(f.root, 'project'), cwd = path.join(root, 'sub');
    fs.mkdirSync(cwd, { recursive: true });
    const p = f.load();
    p.projectRoot = root;
    p.tasks[0].workingDirectory = 'sub';
    f.store.save(p);
    await f.run();
    const replace = () => {
      const target = mode === 'root' ? root : cwd;
      const before = fs.statSync(target, { bigint: true }).ino;
      fs.renameSync(target, target + '-old');
      fs.mkdirSync(target);
      // Keep the real subdirectory in place to isolate the root check.
      if (mode === 'root') fs.renameSync(path.join(root + '-old', 'sub'), cwd);
      assert.notEqual(fs.statSync(target, { bigint: true }).ino, before);
    };
    const reached = Promise.withResolvers(), resume = Promise.withResolvers();
    let reads = 0;
    f.scheduler.versionTree = async () => {
      if (++reads === (mode === 'after-tree' ? 2 : 1)) {
        reached.resolve();
        await resume.promise;
      }
      return f.state.tree;
    };
    f.state.shell = async () => {
      if (mode === 'during-shell') replace();
      return { ok: true, exitCode: 0 };
    };
    assert.equal(f.verifier.start(f.target, root).ok, true);
    await reached.promise;
    if (mode !== 'during-shell') replace();
    resume.resolve();
    await f.idle();
    const launched = mode === 'during-shell' || mode === 'after-tree';
    const vr = f.load().tasks[0].attempts[0].verificationResult;
    assert.equal(f.calls.filter(c => c.shell).length, Number(launched), mode);
    assert.equal(vr.status, 'interrupted', mode);
    assert.equal(vr.afterTree, null);
    assert.equal(vr.needsConfirmation === true, launched);
    if (mode === 'during-shell') assert.equal(reads, 1);
    assert.equal(f.events.at(-1).data.status, 'interrupted');
  }
});

test('E1 malformed or redirected plan cannot release a live Scheduler or Verifier workspace', async () => {
  const { createPlanner } = await import('../server/planner/index.js');
  const { createRuntimeRegistry, workspaceConflict } = await import('../server/runtime-registry.js');
  for (const mode of ['plan', 'verification']) {
    const f = await fixture(), held = Promise.withResolvers();
    const planner = createPlanner(f);
    const registry = createRuntimeRegistry({
      dataDir: path.join(f.root, 'runtime'),
      beforeStart: w => planner.activeWorkspaceRoots().some(root => workspaceConflict(w.root, root)) ? 'maintenance' : null,
      resolveWorkspace: async () => ({ workspaceId: 'isolated', workspaceEpoch: 'epoch', projectId: 'project',
        repoId: 'repo', root: f.root, cwd: f.root, branch: '' }),
      factory: async () => ({ start() {}, getState: () => ({}), dispose() {} }),
    });
    if (mode === 'plan') {
      f.state.wait = held.promise;
      assert.equal((await f.scheduler.start(f.load())).ok, true);
    } else {
      await f.run();
      f.state.shell = () => held.promise;
      assert.equal(f.verifier.start(f.target).ok, true);
    }
    await flush();
    const file = f.store._fileOf('demo'), bytes = fs.readFileSync(file);
    try {
      for (const contents of [bytes, '{', JSON.stringify({ ...JSON.parse(bytes), projectRoot: path.join(f.root, 'other') })]) {
        fs.writeFileSync(file, contents);
        await assert.rejects(registry.start({ id: f.root }), { code: 'maintenance' });
        assert.deepEqual(planner.activeWorkspaceRoots(), [f.root]);
      }
    } finally {
      fs.writeFileSync(file, bytes);
      held.resolve({ ok: true, exitCode: 0 });
      await f.idle();
      await f.scheduler.waitIdle(2000);
      await registry.dispose();
    }
    assert.deepEqual(planner.activeWorkspaceRoots(), []);
  }
});

test('R2 non-booleans rejected, legacy gate remains intact and cannot silently unlock execution', async () => {
  const f = await fixture();
  for (const value of ['false', 1, 0, null, {}]) {
    const r = await f.req('POST', '/api/plans', { tasks: [{ id: 'a', reviewGate: value }] });
    assert.equal(r.body.ok, false);
    assert.match(r.body.errors.join(' '), /reviewGate/);
  }
  const p = f.load();
  p.tasks[0].reviewGate = 'false';
  f.store.save(p);
  assert.equal((await f.view()).persistenceIssue.code, 'invalid-gate');
  assert.equal((await f.scheduler.start(f.load())).code, 'invalid-gate');
  assert.equal(f.load().tasks[0].reviewGate, 'false');
  assert.equal(f.calls.length, 0);
});

test('R4 two editors conflict, execution identity and frozen verification stay separate from acceptance', async () => {
  const f = await fixture();
  await f.run();
  const p = await f.view();
  const a = p.tasks[0].attempts[0];
  assert.equal(a.agent, 'pi');
  assert.equal(a.resultTree, f.state.tree);
  f.state.agent = 'fake';
  const changed = structuredClone(p.tasks);
  changed[0].verification.command = 'changed';
  const update = tasks => f.req('PUT', f.route, { tasks, expectedStructure: p.structureVersion });
  assert.equal((await update(changed)).body.ok, true);
  assert.equal((await update(p.tasks)).status, 409);
  assert.equal((await f.review('accepted')).body.ok, true);
  assert.equal((await f.review()).status, 409);
  assert.equal(f.verifier.start({ ...f.target, expectedVersion: 'stale' }).code, 'stale_attempt');
  f.state.tree = 'b'.repeat(40);
  f.state.shell = async () => { f.state.tree = 'c'.repeat(40); return { ok: false, exitCode: 1 }; };
  assert.equal(f.verifier.start({ ...f.target, expectedVersion: a.resultVersion, expectedVerification: a.verificationVersion }).ok, true);
  await f.idle();
  const b = (await f.view()).tasks[0].attempts[0];
  assert.equal(b.agent, 'pi');
  assert.equal(b.review.status, 'accepted');
  assert.equal(b.verificationResult.command, 'fixture --check');
  assert.equal(b.verificationResult.status, 'failed');
  assert.equal(b.verificationResult.source, 'local-shell');
  assert.equal(b.verificationResult.resultVersion, a.resultVersion);
  assert.equal(b.verificationResult.beforeTree, 'b'.repeat(40));
  assert.equal(b.verificationResult.afterTree, 'c'.repeat(40));
});

test('P3 prepare only, preserve prior review and gated descendants until new review and explicit start', async () => {
  const f = await fixture();
  await f.run();
  assert.equal((await f.review()).body.ok, true);
  const first = await f.view();
  const draft = f.prepare(first);
  assert.equal((await f.req('PUT', f.route, draft)).body.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.req('PUT', f.route, draft)).status, 409);
  f.state.agent = 'fake';
  await f.run();
  const next = await f.view();
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1].prompt, /修复空值并增加测试/);
  const [old, current] = next.tasks[0].attempts;
  assert.equal(old.review.note, '补充空值检查');
  assert.equal(current.revisionSource.review.note, old.review.note);
  assert.equal(current.agent, 'fake');
  assert.notEqual(old.resultVersion, current.resultVersion);
  assert.equal(current.review.status, 'pending');
  assert.equal(next.tasks[1].status, 'blocked');
  assert.equal((await f.req('PUT', f.route + '/tasks/a/attempts/2/review', {
    status: 'accepted', expectedRevision: 0, expectedVersion: old.resultVersion })).status, 409);
  assert.equal((await f.req('PUT', f.route + '/tasks/a/attempts/2/review', {
    status: 'accepted', expectedRevision: 0, expectedVersion: current.resultVersion })).body.ok, true);
  assert.equal(f.calls.length, 2);
  await f.run();
  assert.deepEqual(f.calls.map(c => c.task), ['a', 'a', 'b', 'c']);
});

test('P3 stale opinion, missing executor or missing reverse interlock deny preparation', async () => {
  for (const wired of [true, false]) {
    const f = await fixture({ wired });
    await f.run();
    await f.review();
    const v = await f.view();
    if (wired) await f.review('needs_changes', 1, '新意见');
    assert.equal((await f.req('PUT', f.route, f.prepare(v))).status, 409);
    const p = f.load();
    delete p.tasks[0].attempts[0].agent;
    delete p.tasks[0].attempts[0].resultId;
    f.store.save(p);
    const legacy = await f.view();
    assert.equal(legacy.tasks[0].attempts[0].agent, undefined);
    assert.equal((await f.req('PUT', f.route, f.prepare(legacy))).status, 409);
    assert.equal(f.calls.length, 1);
  }
});

function opinion(plan, source, status = 'needs_changes', note = '核对失败分支') {
  const a = plan.tasks[0].attempts[0];
  return { expectedStructure: plan.structureVersion, appendOpinion: { taskId: 'a', attempt: 1,
    expectedVersion: a.resultVersion, expectedCount: a.opinions?.length || 0, source, status, note } };
}

test('P3 independent sources share one frozen result, append only, never accept or execute', async () => {
  const f = await fixture();
  await f.run();
  const put = data => f.req('PUT', f.route, data);
  const m1 = await f.view(), a = m1.tasks[0].attempts[0];
  const [one, raced] = await Promise.all([put(opinion(m1, 'Pi #1')), put(opinion(m1, 'Codex #2', 'agree', '无问题'))]);
  assert.equal(one.body.ok, true);
  assert.equal(raced.status, 409);
  const first = await f.view();
  assert.equal(first.tasks[0].attempts[0].opinions.length, 1);
  assert.equal((await put(opinion(first, '  pi  #1 '))).status, 409);
  assert.equal((await put(opinion(first, 'Codex #2', 'agree', '无问题'))).body.ok, true);
  const next = await f.view(), old = next.tasks[0].attempts[0];
  assert.equal(old.resultVersion, a.resultVersion);
  assert.deepEqual(old.opinions.map(o => [o.source, o.status, o.note, o.resultVersion]), [
    ['Pi #1', 'needs_changes', '核对失败分支', a.resultVersion], ['Codex #2', 'agree', '无问题', a.resultVersion],
  ]);
  assert.deepEqual(old.review, a.review);
  assert.equal(next.tasks[1].status, 'blocked');
  assert.equal((await put(opinion(next, '第三份'))).status, 409);
  assert.equal((await put(f.prepare(first))).status, 409);
  assert.equal((await put(f.prepare(next))).body.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.req('POST', f.route + '/start')).status, 409);
  assert.equal((await f.start(next.executionVersion)).status, 409);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.start((await f.view()).executionVersion)).body.ok, true);
  await f.scheduler.waitIdle(2000);
  const [prior, current] = (await f.view()).tasks[0].attempts;
  assert.deepEqual(prior.opinions, old.opinions);
  assert.deepEqual(current.revisionSource.opinionSources, ['Pi #1']);
  assert.equal(current.review.status, 'pending');
  assert.equal(current.opinions?.length || 0, 0);
  assert.equal(f.calls.length, 2);
  const stale = opinion(await f.view(), 'Pi #3');
  stale.appendOpinion.attempt = 2;
  assert.equal((await put(stale)).status, 409);
});

test('P3 preparation leaves an ungated task ungated and preserves completed descendants', async () => {
  const f = await fixture();
  const p = f.load();
  p.tasks[0].reviewGate = false;
  f.store.save(p);
  await f.run();
  await f.review();
  const first = await f.view();
  const prepared = await f.req('PUT', f.route, f.prepare(first));
  assert.equal(prepared.body.ok, true);
  assert.deepEqual(prepared.body.invalidated, ['b', 'c']);
  assert.equal(f.load().tasks[0].reviewGate, false);
  assert.equal(f.calls.length, 3);
  await f.run();
  assert.deepEqual(f.calls.map(c => c.task), ['a', 'b', 'c', 'a', 'b', 'c']);
  assert.deepEqual(f.load().tasks.map(t => t.attempts.length), [2, 2, 2]);
});

test('P3 rejects invalid, unverifiable and unpersisted opinions without changing history', async () => {
  const f = await fixture();
  await f.run();
  const m1 = await f.view(), before = f.load();
  const write = data => f.req('PUT', f.route, data);
  for (const patch of [{ source: ' ' }, { source: 'x\ny' }, { source: 'x'.repeat(81) }, { note: '' },
    { note: 'n'.repeat(1001) }, { status: 'accepted' }, { expectedVersion: null }, { expectedCount: '0' }]) {
    const draft = opinion(m1, 'Pi #1');
    Object.assign(draft.appendOpinion, patch);
    assert.equal((await write(draft)).body.ok, false);
  }
  const save = f.store.save;
  f.store.save = () => { throw Error('private fixture path'); };
  const failed = await write(opinion(m1, 'Pi #1'));
  assert.equal(failed.status, 503);
  assert.doesNotMatch(JSON.stringify(failed.body), /private fixture path/);
  f.store.save = save;
  assert.deepEqual(f.load(), before);
  delete before.tasks[0].attempts[0].resultTree;
  save(before);
  assert.equal((await write(opinion(await f.view(), 'Pi #1'))).status, 409);
});

test('P3 versioned task evidence round-trips without expanding the original attempt, mismatched records cannot be applied', async () => {
  const f = await fixture();
  await f.run();
  const first = await f.view();
  assert.equal((await f.req('PUT', f.route, opinion(first, 'Pi #1'))).body.ok, true);
  const file = path.join(f.root, 'data', 'plans', 'demo.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const task = raw.tasks[0], data = task.resultEvidence;
  assert.equal(data.schema, 1);
  assert.equal(data.records.length, 1);
  assert.deepEqual(Object.keys(data.records[0]).sort(), ['agent', 'key', 'opinions', 'resultId', 'resultTree']);
  for (const field of ['agent', 'resultId', 'resultTree', 'opinions', 'revisionSource']) {
    assert.equal(Object.hasOwn(task.attempts[0], field), false);
  }
  const current = await f.view();
  assert.equal(current.tasks[0].attempts[0].resultVersion, first.tasks[0].attempts[0].resultVersion);
  assert.equal(current.tasks[0].attempts[0].opinions[0].source, 'Pi #1');
  task.attempts[0].summary = 'different result';
  const changed = JSON.stringify(raw);
  fs.writeFileSync(file, changed);
  assert.equal(f.store.load('demo'), null);
  f.store.recoverAll();
  assert.equal(fs.readFileSync(file, 'utf8'), changed);
});

test('P3 stale attribution stays visible as unconfirmed and cannot generate a retry', async () => {
  const f = await fixture();
  await f.run();
  await f.review();
  await f.req('PUT', f.route, opinion(await f.view(), 'Pi #1'));
  const p = f.load();
  p.tasks[0].attempts[0].resultTree = 'f'.repeat(40);
  f.store.save(p);
  const v = await f.view();
  assert.equal(v.tasks[0].attempts[0].opinionsUnconfirmed, true);
  assert.equal(v.tasks[0].attempts[0].opinions, null);
  assert.equal((await f.req('PUT', f.route, f.prepare(v))).status, 409);
  assert.equal(f.calls.length, 1);
  assert.equal(f.load().tasks[0].attempts[0].opinions[0].note, '核对失败分支');
});
