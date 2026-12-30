'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const child = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { syncBuiltinESMExports } = require('node:module');
const { testTemp } = require('./fixtures/test-temp.cjs');

const tasks = '/api/plans/project-tasks/list';
const conversation = id => ({ 'x-pi-gui-planner-conversation': id });
const expected = scope => ({ 'x-pi-gui-task-scope': encodeURIComponent(JSON.stringify(scope)) });
const folder = (parent, name) => {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync.native(dir);
};

async function fixture(t) {
  const { createRuntime } = await import('../server/runtime.js');
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
  const { createWorktrees, worktreeProjectId } = await import('../server/worktrees.js');
  const { fileIdentity } = await import('../lib/git-worktree.js');
  const { createRouter } = await import('../server/router.js');
  const { createAuth } = await import('../server/auth.js');
  const { createPlanStore } = await import('../server/planner/store.js');
  const { normalizePlan } = await import('../server/planner/model.js');
  const { createScheduler } = await import('../server/planner/scheduler.js');
  const { createVerifier } = await import('../server/planner/verifier.js');
  const { createPlanner } = await import('../server/planner/index.js');
  const { createTaskScope } = await import('../server/planner/project-tasks.js');

  const root = testTemp('pi-project-tasks-');
  const dataDir = folder(root, 'data'), A = folder(root, 'A 空间'), B = folder(root, 'private-B-project');
  const runtime = createRuntime({ initialCwd: B });
  const calls = { admission: 0, agent: 0, model: 0, shell: 0, publish: 0, resolve: 0, process: 0, write: 0 };
  const forbid = key => () => { calls[key]++; throw Error('unexpected ' + key); };
  const getProjects = () => [{ path: A }, { path: B }];
  const ordinary = createOrdinarySessions({ getProjects, resolveRoot: forbid('resolve') });
  const registry = createRuntimeRegistry({ dataDir, factory: forbid('agent'), publish: forbid('publish') });
  const scopeA = ordinary.projectDirectory(A);
  const draft = await registry.openProjectSession({
    workspace: { ...scopeA, repoId: 'fixture', root: A, branch: '' },
    requestId: randomUUID(), readOnly: true, freshDraft: true,
  });
  assert.equal(draft.owner, null);
  const headers = { ...conversation(draft.conversationId), ...expected(scopeA) };
  const id = randomUUID(), epoch = randomUUID(), repoId = 'a'.repeat(24);
  const wt = folder(dataDir, path.join('worktrees', repoId, id));
  const admin = folder(dataDir, 'admin');
  const manifest = path.join(dataDir, 'worktrees.json');
  const entry = { id, epoch, repoId, project: A, anchor: A, common: A, branch: 'fixture', sourceHash: 'fixture',
    health: 'healthy', prefix: '', admin, adminIdentity: fileIdentity(admin), rootIdentity: fileIdentity(wt) };
  fs.writeFileSync(manifest, JSON.stringify({ version: 1, entries: [entry] }));
  const worktrees = createWorktrees({ dataDir, getProjects, onMissing: forbid('publish'), activate: forbid('admission') });
  const treeId = randomUUID();
  const treeScope = { cwd: wt, workspaceId: id, workspaceEpoch: epoch, projectId: worktreeProjectId(A) };
  const treeRegistry = {
    workspaceIdentityOf: () => ({ id, epoch }),
    historyTarget: () => ({ cwd: wt, locator: { ...treeScope, conversationId: treeId } }),
  };
  const getRegistry = () => ({
    workspaceIdentityOf: key => (key === treeId ? treeRegistry : registry).workspaceIdentityOf(key),
    historyTarget: key => (key === treeId ? treeRegistry : registry).historyTarget(key),
  });
  const taskScope = createTaskScope({ runtime, worktrees, getRegistry, projectDirectory: ordinary.projectDirectory });
  const store = createPlanStore({ dataDir });
  const agents = { list: () => [{ id: 'pi', available: true }], detect: () => ({ available: true }),
    ids: () => ['pi'], resolveAuto: () => 'pi', start: forbid('agent') };
  const scheduler = createScheduler({ runtime, store, registry: agents, publish: forbid('publish') });
  const finish = Promise.withResolvers();
  const verifier = createVerifier({ runtime, scheduler, store, runShell() { calls.shell++; return finish.promise; } });
  const planner = createPlanner({
    runtime, scheduler, verifier, store, registry: agents, taskScope, generate: forbid('model'),
    withConversation(key, run) {
      calls.admission++;
      assert.equal(key, draft.conversationId);
      return run({ ...scopeA, sessionId: 'session-A' });
    },
  });
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const auth = createAuth({ port, token: 'fixture' });
  server.on('request', createRouter({ auth, planner }));
  t.after(async () => {
    finish.resolve({ ok: true, exitCode: 0 });
    await new Promise(resolve => server.close(resolve));
    worktrees.dispose();
    await registry.dispose();
  });
  async function read(url, requestHeaders = {}, status = 200, method = 'GET', payload) {
    // An OS-assigned loopback port may be on Fetch's forbidden port list.
    // Exercise the real HTTP listener without guessing a safe free port.
    const res = await new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: url, method,
        headers: { 'x-pi-gui-token': 'fixture', ...requestHeaders } }, resolve);
      req.on('error', reject);
      req.end(payload === undefined ? undefined : JSON.stringify(payload));
    });
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    assert.equal(res.statusCode, status, url + ' ' + text.slice(0, 160));
    return { text, body: JSON.parse(text) };
  }
  function plan(projectRoot, id, now = 100) {
    const record = normalizePlan({ id, title: '同名计划', tasks: [{ id: 'same', title: '同名任务', agent: 'pi',
      description: 'excluded-description' }] }, { projectRoot, now }).plan;
    record.status = 'completed';
    const task = record.tasks[0];
    task.status = 'success';
    task.attempt = 2;
    task.attempts = [1, 2].map(attempt => ({
      attempt, startedAt: now + attempt, endedAt: now + attempt + 1, success: true, outcomeStatus: 'success',
      review: { status: attempt === 1 ? 'accepted' : 'pending', note: 'excluded-note' },
      verificationSnapshot: { command: 'excluded-command' },
      verificationResult: { status: 'passed', outputSummary: 'excluded-output' }, sessionId: 'session-A',
    }));
    return record;
  }
  return { A, B, dataDir, runtime, registry, draft, headers, scopeA, calls, forbid, plan, store, scheduler, verifier, agents,
    read, manifest, wt, treeId, treeScope, finish };
}

test('I1 旧计划 project-tasks 的详情、更新、删除与两段式只读列表互不遮蔽', async t => {
  const { A, runtime, store, plan, headers, read } = await fixture(t);
  const id = 'project-tasks', detail = '/api/plans/' + id;
  store.save(plan(A, id));
  for (const method of ['GET', 'PUT', 'DELETE']) await read(detail, {}, 403, method);
  runtime.setCurrentCwd(A);
  for (const scope of [headers, {}]) {
    store.save(plan(A, id));
    const original = (await read(detail, scope)).body;
    assert.equal(original.plan?.id, id);
    assert.equal(original.items, undefined);
    for (const method of ['PUT', 'DELETE']) await read(tasks, scope, 405, method);
    const edited = (await read(detail, scope, 200, 'PUT', { title: '修改后' })).body;
    assert.equal(edited.plan.id, id);
    assert.equal(edited.plan.tasks[0].attempts[1].review.status, 'pending');
    assert.equal((await read(detail, scope)).body.plan.title, '修改后');
    const page = (await read(tasks, scope)).body;
    assert.deepEqual(page.items.map(p => [p.id, p.title]), [[id, '修改后']]);
    assert.equal(page.partial, false);
    assert.equal((await read(detail, scope, 200, 'DELETE')).body.ok, true);
    await read(detail, scope, 404);
    assert.deepEqual((await read(tasks, scope)).body.items, []);
  }
});

test('I2 空任务、不可定位的身份和损坏尝试分别标部分结果，保留相邻有效计划', async t => {
  const { A, store, plan, headers, read } = await fixture(t);
  const bad = plan(A, 'invalid-record');
  const cases = [
    ['empty', []], ['missing', undefined], ['not-array', {}], ['null-task', [null]],
    ['duplicate', [bad.tasks[0], bad.tasks[0]]],
    ['invalid-attempt', [{ ...bad.tasks[0], attempts: [null] }]],
    ['duplicate-attempt', [{ ...bad.tasks[0], attempts: Array(2).fill(bad.tasks[0].attempts[0]) }]],
    ['unknown-status', [{ ...bad.tasks[0], status: 'unknown' }]],
    ...['', ' \t　', ' padded ', '.', '..', 'a\0b', 'x'.repeat(121), '\ud800', null, 42, {}]
      .map(id => ['id ' + JSON.stringify(id), [{ ...bad.tasks[0], id }]]),
  ];
  for (const [label, invalid] of cases) {
    store.save({ ...bad, tasks: invalid });
    const page = (await read(tasks, headers)).body;
    assert.equal(page.partial, true, label);
    assert.deepEqual(page.items, [], label);
    assert.equal(page.hasMore, false, label);
  }
  fs.writeFileSync(store._fileOf(bad.id), JSON.stringify({ ...bad, schemaVersion: 1, id: '  ' }));
  const blankPlan = (await read(tasks, headers)).body;
  assert.equal(blankPlan.partial, true);
  assert.deepEqual(blankPlan.items, []);
  assert.equal(store.remove(bad.id), true);
  const valid = plan(A, 'valid', 200);
  valid.tasks[0].id = '复核 / 结果 #1 📋';
  store.save(valid);
  assert.equal((await read(tasks, headers)).body.partial, false);
  for (const id of ['.', '..', 'generate', 'relations']) {
    store.save(plan(A, id));
    const page = (await read(tasks, headers)).body;
    assert.equal(page.partial, true);
    assert.deepEqual(page.items.map(p => p.id), [valid.id]);
    assert.equal(page.items[0].tasks[0].id, valid.tasks[0].id);
    assert.equal(store.remove(id), true);
  }
  store.save({ ...bad, tasks: [] });
  const mixed = (await read(tasks, headers)).body;
  assert.equal(mixed.partial, true);
  assert.deepEqual(mixed.items.map(p => p.id), [valid.id]);
  store.save(bad);
  const repaired = (await read(tasks, headers)).body;
  assert.equal(repaired.partial, false);
  assert.deepEqual(repaired.items.map(p => p.id), [valid.id, bad.id]);
});

test('I1 结果 A 在 B 上命令成功，回到 A 重新验证后才确认通过', async () => {
  const { fixture: plannerFixture } = require('./fixtures/planner-review.cjs');
  const { createProjectTasks } = await import('../server/planner/project-tasks.js');
  const f = await plannerFixture();
  const list = createProjectTasks({ ...f, taskScope: () => ({ scope: { cwd: f.root } }) });
  await f.run();
  for (const tree of ['b'.repeat(40), 'a'.repeat(40)]) {
    f.state.tree = tree;
    assert.equal(f.verifier.start(f.target).ok, true);
    await f.idle();
    const detail = (await f.view()).tasks[0].attempts[0];
    const v = detail.verificationResult;
    assert.equal(v.status, 'passed');
    assert.equal(v.resultVersion, detail.resultVersion);
    assert.equal(detail.resultTree, 'a'.repeat(40));
    assert.equal(v.beforeTree, tree);
    assert.equal(v.afterTree, tree);
    const page = await list(null, undefined, new URLSearchParams());
    assert.deepEqual(page.items[0].tasks[0].attempts[0].verification,
      { status: 'passed', confirmed: tree === detail.resultTree });
    assert.deepEqual(f.load().tasks[0].attempts[0].verificationResult, v);
  }
  assert.equal(f.calls.filter(call => call.shell).length, 2);
});

test('I1 项目任务保留命令结果，仅确认同一尝试、同一结果版本与稳定工作树上的本机验证', async t => {
  const { A, store, plan, headers, read, verifier } = await fixture(t);
  const { attemptVersion } = await import('../server/planner/review.js');
  const { normalizeAttempt } = await import('../server/planner/model.js');
  const record = plan(A, 'proof'), task = record.tasks[0];
  const tree = 'a'.repeat(40), other = 'b'.repeat(40);
  const a = task.attempts[1];
  Object.assign(a, { resultTree: tree, resultId: randomUUID(), agent: 'pi' });
  const resultVersion = attemptVersion(record, task, normalizeAttempt(a));
  const passed = { ...a.verificationResult, source: 'local-shell', runId: randomUUID(),
    resultVersion, beforeTree: tree, afterTree: tree };
  let revision;
  for (const [changes, confirmed] of [
    [{}, true], [{ beforeTree: other, afterTree: other }, false], [{ afterTree: other }, false],
    [{ source: 'unknown' }, false], [{ resultVersion: null }, false], [{ resultVersion: 'f'.repeat(64) }, false],
    [{ beforeTree: null }, false], [{ afterTree: null }, false], [{ needsConfirmation: true }, false],
  ]) {
    a.verificationResult = { ...passed, ...changes };
    store.save(record);
    const before = fs.readFileSync(store._fileOf(record.id));
    const { text, body } = await read(tasks, headers);
    const attempts = body.items[0].tasks[0].attempts;
    assert.deepEqual(attempts[0].verification, { status: 'passed', confirmed: false });
    assert.deepEqual(attempts[1].verification, { status: 'passed', confirmed });
    assert.doesNotMatch(text, /excluded-|resultVersion|runId|Tree|[ab]{40}/);
    if (confirmed) revision = body.scopeRevision;
    else assert.notEqual(body.scopeRevision, revision);
    assert.deepEqual(fs.readFileSync(store._fileOf(record.id)), before);
  }
  a.verificationResult = passed;
  store.save(record);
  verifier.unconfirmed = (p, id, n) => p === record.id && id === task.id && n === 2;
  const page = (await read(tasks, headers)).body;
  assert.deepEqual(page.items[0].tasks[0].attempts[1].verification, { status: 'passed', confirmed: false });
});

test('R2 同名计划与活动验证的 HTTP 响应按项目隔离，未选择项目不读取计划', async t => {
  const { A, B, headers, runtime, store, plan, scheduler, verifier, read, calls, finish } = await fixture(t);
  const a = plan(A, 'plan-a'), b = plan(B, 'private-B-plan');
  b.goal = 'private-B-goal';
  b.tasks[0].id = 'private-B-task';
  b.tasks[0].attempts[1].verificationSnapshot.command = 'private-B-command';
  store.save(a);
  store.save(b);
  const started = verifier.start({ planId: b.id, taskId: b.tasks[0].id, attempt: 2 });
  assert.equal(started.ok, true);
  assert.equal(calls.shell, 1);
  const active = verifier.activeVerification();
  assert.equal(active.command, 'private-B-command');
  const denyB = text => {
    assert.doesNotMatch(text, /private-B/);
    assert.ok(!text.includes(String(active.startedAt)));
  };
  const bView = (await read('/api/plans')).body;
  assert.deepEqual(bView.verificationActive, active);
  const first = (await read(tasks, headers)).body;
  assert.equal(calls.admission, 0);
  assert.equal(first.busy, true);
  assert.equal(first.items[0].id, a.id);
  assert.equal(first.partial, false);
  const hit = async (url, status = 200, method) => {
    const { text, body } = await read(url, headers, status, method);
    denyB(text);
    return body;
  };
  const detail = await hit('/api/plans/plan-a');
  assert.equal(detail.plan.verificationActive, null);
  assert.equal(detail.plan.busy, true);
  assert.equal((await hit('/api/plans')).verificationActive, null);
  assert.equal((await hit('/api/agents')).busy, true);
  await hit('/api/plans/private-B-plan', 403);
  await hit('/api/plans/relations?sessionId=session-A');
  assert.equal((await hit('/api/plans/plan-a/tasks/same/attempts/2/verify', 200, 'POST')).code, 'verification-active');
  const projection = await hit(tasks);
  assert.doesNotMatch(JSON.stringify(projection), /excluded-|session-A|verificationResult|verificationSnapshot/);
  assert.deepEqual(projection.items[0].tasks[0].attempts[1], { attempt: 2, startedAt: 102, finishedAt: 103,
    outcomeStatus: 'success', agent: null, success: true, review: { status: 'pending' }, verification: { status: 'passed', confirmed: false } });
  scheduler.activePlanId = () => b.id;
  scheduler.activeProjectRoot = () => B;
  for (const url of ['/api/plans', '/api/agents', '/api/plans/plan-a']) assert.equal((await hit(url)).activePlanId, null);
  assert.equal((await read('/api/agents')).body.activePlanId, b.id);
  const original = { list: store.list, load: store.load, scanProject: store.scanProject };
  runtime.setCurrentCwd(null);
  store.list = store.load = store.scanProject = () => assert.fail('no project must not scan or probe a plan');
  for (const url of ['/api/agents', '/api/plans', '/api/plans/relations?sessionId=session-A']) {
    const { text, body } = await read(url);
    denyB(text);
    assert.equal(body.hasProject, false);
    assert.doesNotMatch(text, /plan-a|同名/);
  }
  denyB((await read('/api/plans/plan-a', {}, 403)).text);
  denyB((await read(tasks, {}, 409)).text);
  assert.equal(calls.shell, 1);
  Object.assign(store, original);
  finish.resolve({ ok: true, exitCode: 0 });
  await new Promise(setImmediate);
  assert.equal(verifier.hasRunning(), false);
});

test('501 项稳定翻页与范围版本、损坏文件、来源失败、空列表分开处理', async t => {
  const { store, A, B, headers, runtime, read, plan } = await fixture(t);
  const empty = (await read(tasks, headers)).body;
  assert.deepEqual(empty.items, []);
  assert.equal(empty.partial, false);
  assert.equal(empty.hasMore, false);
  assert.equal(empty.nextCursor, null);
  assert.equal(fs.existsSync(store.dir), false);
  for (let n = 0; n <= 500; n++) {
    const row = plan(A, 'plan-' + String(n).padStart(3, '0'), n ? 100 : 101);
    if (n < 500) row.tasks[0].attempts[1].review.status = 'accepted';
    store.save(row);
  }
  // Include normalization + HTTP serialization + parsing, excluding fixture setup.
  const start = performance.now();
  const { body: first, text } = await read(tasks, headers);
  const middle = performance.now();
  assert.equal(first.items.length, 500);
  assert.equal(first.hasMore, true);
  assert.equal(first.partial, false);
  assert.equal(first.items[0].id, 'plan-000');
  assert.equal(first.items[499].id, 'plan-499');
  const more = tasks + '?cursor=' + encodeURIComponent(first.nextCursor);
  const { body: last } = await read(more, headers);
  console.log('501 HTTP pages(ms)', (middle - start).toFixed(1), (performance.now() - middle).toFixed(1),
    'first bytes', Buffer.byteLength(text));
  assert.equal(last.scopeRevision, first.scopeRevision);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextCursor, null);
  assert.equal(last.items.length, 1);
  assert.equal(last.items[0].id, 'plan-500');
  assert.equal(last.items[0].tasks[0].attempts[1].review.status, 'pending');
  assert.equal((await read('/api/plans', headers)).body.plans.length, 501);
  assert.equal((await read('/api/plans/plan-500', headers)).body.plan.tasks[0].attempts[1].review.status, 'pending');
  store.save(plan(B, 'private-B-only'));
  assert.equal((await read(more, headers)).body.items[0].id, 'plan-500');
  runtime.setCurrentCwd(A);
  assert.equal((await read(more, {}, 409)).body.code, 'stale_cursor');
  const changed = plan(A, 'plan-500');
  changed.tasks[0].attempts[1].review.status = 'accepted';
  store.save(changed);
  assert.equal((await read(more, headers, 409)).body.code, 'stale_cursor');
  for (const query of ['?cursor=', '?cursor=bad', '?cursor=x&cursor=y']) {
    assert.equal((await read(tasks + query, headers, 409)).body.code, 'stale_cursor');
  }
  fs.writeFileSync(path.join(store.dir, 'private-B-corrupt.json'), '{bad');
  fs.writeFileSync(path.join(store.dir, 'private-B-wrong-id.json'), JSON.stringify(plan(A, 'plan-000')));
  const malformed = plan(A, 'broken-task');
  malformed.tasks[0].attempts[0].attempt = 2;
  store.save(malformed);
  for (const url of [tasks, '/api/plans']) {
    const page = await read(url, headers);
    assert.equal(page.body.partial, true);
    assert.doesNotMatch(page.text, /private-B/);
  }
  await read('/api/plans/private-B-wrong-id', headers, 404);
  fs.renameSync(store.dir, store.dir + '-old');
  fs.writeFileSync(store.dir, 'not a directory');
  const unavailable = await read(tasks, headers, 503);
  assert.equal(unavailable.body.code, 'plans_unavailable');
  assert.equal(unavailable.body.items, undefined);
  assert.doesNotMatch(unavailable.text, /ENOENT|ENOTDIR|plans-old|private-B/);
});

test('服务端校验普通草稿和 Classic 的可选前置条件、迟到查询和 ABA 代次', async t => {
  const { A, B, scopeA, headers, runtime, read, store, plan, draft } = await fixture(t);
  store.save(plan(A, 'plan-A'));
  store.save(plan(B, 'private-B-plan'));
  const plain = conversation(draft.conversationId);
  assert.deepEqual((await read(tasks, plain)).body.scope, scopeA);
  for (const key of Object.keys(scopeA)) {
    const bogus = { ...plain, ...expected({ ...scopeA, [key]: 'wrong' }) };
    for (const url of [tasks, '/api/plans', '/api/plans/plan-A', '/api/agents']) {
      const result = await read(url, bogus, 409);
      assert.equal(result.body.code, 'stale_workspace');
      assert.doesNotMatch(result.text, /plan-A|private-B/);
    }
  }
  await read(tasks, { ...headers, 'x-pi-gui-token': 'invalid' }, 401);
  for (const bad of [conversation(''), conversation(randomUUID()), expected([]), { 'x-pi-gui-task-scope': '%' }])
    assert.equal((await read(tasks, bad, 409)).body.code, 'stale_workspace');
  const classic = { cwd: B, workspaceEpoch: String(runtime.getWorkspaceGeneration()) };
  assert.equal((await read(tasks, expected(classic))).body.scope.cwd, B);
  assert.equal((await read(tasks, expected({ cwd: B }))).body.scope.workspaceEpoch, classic.workspaceEpoch);
  const original = store.scanProject;
  for (const staleFirst of [true, false]) {
    const enter = Promise.withResolvers(), release = Promise.withResolvers();
    store.scanProject = async (...args) => {
      store.scanProject = original;
      const result = await original(...args);
      enter.resolve();
      await release.promise;
      return result;
    };
    const previous = read(tasks, {}, 409);
    await enter.promise;
    runtime.setCurrentCwd(A);
    runtime.setCurrentCwd(B);
    if (staleFirst) release.resolve();
    const current = (await read(tasks)).body;
    assert.equal(current.items[0].id, 'private-B-plan');
    assert.equal(current.scope.workspaceEpoch, String(runtime.getWorkspaceGeneration()));
    if (!staleFirst) release.resolve();
    const obsolete = await previous;
    assert.equal(obsolete.body.code, 'stale_workspace');
    assert.doesNotMatch(obsolete.text, /private-B/);
  }
  await read(tasks, expected(classic), 409);
  fs.renameSync(A, A + '-saved');
  fs.mkdirSync(A);
  assert.equal((await read(tasks, headers, 409)).body.code, 'stale_workspace');
  assert.equal((await read(tasks, plain, 409)).body.code, 'stale_workspace');
});

// The guards surround only reads, never fixture creation/teardown. Patch
// Node's named ESM exports too, as Git uses named imports.
async function readOnly(f, action) {
  const undo = [];
  function guard(target, names, kind) {
    for (const name of names) {
      if (typeof target[name] !== 'function') continue;
      const original = target[name];
      undo.push(() => { target[name] = original; });
      target[name] = f.forbid(kind);
    }
  }
  const writes = ['writeFile', 'appendFile', 'rename', 'mkdir', 'unlink', 'rm', 'rmdir', 'copyFile', 'link',
    'symlink', 'truncate', 'createWriteStream', 'write', 'writev'];
  guard(fs, [...writes, ...writes.map(name => name + 'Sync')], 'write');
  guard(fs.promises, writes, 'write');
  guard(child, ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork'], 'process');
  guard(f.registry, ['openProjectSession', 'restore', 'start'], 'admission');
  guard(f.scheduler, ['start', 'retryTask', 'cancelTask', 'skipTask'], 'agent');
  guard(f.verifier, ['start', 'stop'], 'shell');
  guard(f.store, ['save', 'remove', 'recoverAll'], 'write');
  try {
    syncBuiltinESMExports();
    await action();
  } finally {
    for (const restore of undo.reverse()) restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(f.calls, { admission: 0, agent: 0, model: 0, shell: 0, publish: 0, resolve: 0, process: 0, write: 0 });
}

test('只读打开和刷新不走 Git、登记、恢复、执行或落盘，树被替换和草稿失效时关闭读取', async t => {
  const f = await fixture(t);
  const { A, B, headers, dataDir, wt, manifest, treeId, treeScope, read, store, plan, runtime, registry } = f;
  const tree = { ...conversation(treeId), ...expected(treeScope) };
  store.save(plan(A, 'plan-a'));
  store.save(plan(B, 'private-B-only'));
  store.save(plan(wt, 'plan-tree'));
  const saved = fs.readFileSync(manifest, 'utf8');
  const before = registry.snapshot().items;
  await readOnly(f, async () => {
    for (let i = 0; i < 2; i++) {
      const a = (await read(tasks, headers)).body;
      assert.equal(a.workspaceUnverified, false);
      assert.deepEqual(a.items.map(p => p.id), ['plan-a']);
      const classic = (await read(tasks)).body;
      assert.deepEqual(classic.items.map(p => p.id), ['private-B-only']);
      const managed = (await read(tasks, tree)).body;
      assert.equal(managed.workspaceUnverified, true);
      assert.deepEqual(managed.items.map(p => p.id), ['plan-tree']);
    }
    await read(tasks, headers, 405, 'POST');
    runtime.setCurrentCwd(wt);
    assert.equal((await read(tasks)).body.workspaceUnverified, true);
  });
  fs.renameSync(wt, wt + '-saved');
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(dataDir, 'project-drafts.json'), '{invalid');
  await readOnly(f, async () => {
    for (const h of [tree, {}, headers]) {
      const stale = await read(tasks, h, 409);
      assert.equal(stale.body.workspaceUnverified, true);
      assert.equal(stale.body.code, 'stale_workspace');
      assert.doesNotMatch(stale.text, /plan-tree|plan-a|private-B/);
    }
  });
  assert.equal(fs.readFileSync(manifest, 'utf8'), saved);
  assert.deepEqual(registry.snapshot().items, before);
  console.log('read-only counters', f.calls);
});

test('过期运行记录只标未核实，查询不会恢复文件或把旧独立验证当成正在运行', async t => {
  const f = await fixture(t);
  const { A, store, plan, headers, read } = f;
  const orphan = plan(A, 'plan-orphan');
  orphan.tasks[0].attempts[1].verificationResult = { status: 'running', command: 'excluded-command' };
  store.save(orphan);
  const paused = plan(A, 'plan-unsaved');
  paused.status = 'running';
  paused.tasks[0].status = 'running';
  store.save(paused);
  const legacy = plan(A, 'plan-legacy');
  delete legacy.tasks[0].attempts[1].review;
  delete legacy.tasks[0].attempts[1].outcomeStatus;
  store.save(legacy);
  await readOnly(f, async () => {
    const page = (await read(tasks, headers)).body;
    assert.equal(page.partial, true);
    assert.equal(page.busy, false);
    const lookup = id => page.items.find(item => item.id === id);
    assert.equal(lookup(orphan.id).tasks[0].attempts[1].verification.status, null);
    assert.equal(lookup(paused.id).persistenceIssue.pending, true);
    const historical = lookup(legacy.id).tasks[0].attempts[1];
    assert.equal(historical.review.status, 'pending');
    assert.equal(historical.outcomeStatus, null);
    assert.equal(historical.success, true);
  });
  assert.equal(store.load(orphan.id).plan.tasks[0].attempts[1].verificationResult.status, 'running');
  assert.equal(store.load(paused.id).plan.status, 'running');
});

test('写入只使同项目的在途扫描失效，错误和取消后可以重新读取', async t => {
  const { A, B, store, plan, headers, read } = await fixture(t);
  const row = plan(A, 'plan-a');
  store.save(row);
  const save = root => raw => { store.save(plan(root, 'another-' + path.basename(root)[0])); return raw; };
  assert.equal((await store.scanProject(A, save(B))).changed, undefined);
  assert.equal((await store.scanProject(A, save(A))).changed, true);
  assert.equal((await store.scanProject(A, raw => raw, () => true)).changed, true);
  const removing = await store.scanProject(A, raw => {
    if (raw.id === row.id) assert.equal(store.remove(raw.id), true);
    return raw;
  });
  assert.equal(removing.changed, true);
  const original = store.scanProject;
  store.scanProject = async () => ({ changed: true });
  assert.equal((await read(tasks, headers, 409)).body.code, 'stale_cursor');
  store.scanProject = original;
  assert.deepEqual((await read(tasks, headers)).body.items.map(item => item.id), ['another-A']);
});

test('生成草稿不能用模型返回的 ID 覆盖别处同名计划', async t => {
  const { createPlanner } = await import('../server/planner/index.js');
  const { A, B, store, plan, scheduler, runtime, agents } = await fixture(t);
  store.save(plan(B, 'private-B-plan'));
  const planner = createPlanner({ runtime, store, scheduler, registry: agents,
    generate: async () => ({ ok: true, raw: JSON.stringify({ id: 'private-B-plan', tasks: [{ id: 'same', agent: 'pi' }] }) }) });
  const result = await planner.generatePlan({ goal: 'fixture' }, A);
  assert.equal(result.ok, true);
  assert.notEqual(result.plan.id, 'private-B-plan');
  store.save(result.plan);
  assert.equal(store.load('private-B-plan').plan.projectRoot, B);
});
