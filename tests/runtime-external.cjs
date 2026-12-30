'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');

const root = testTemp('pi-runtime-external-');
const tick = () => new Promise(resolve => setImmediate(resolve));
const registryModule = import('../server/runtime-registry.js');
const confirmed = ({ instanceId }) => ({ instanceId, cleanup: 'confirmed' });
function directory() { return fs.mkdtempSync(path.join(root, 'work-')); }

function windowsFixture(launchOwnedProcess, cwd, identity = 'owned') {
  const command = path.join(cwd, 'fixture.exe');
  fs.writeFileSync(command, 'never executed');
  const child = new EventEmitter();
  for (const name of ['stdin', 'stdout', 'stderr']) child[name] = new EventEmitter();
  child.stdin.write = () => {};
  child.stdin.end = () => {};
  const handle = launchOwnedProcess({ command, cwd, args: [] }, {
    platform: 'win32', identity, spawnProcess: () => child, envSource: {},
  });
  const send = (type, code, owner = identity) =>
    child.stdout.emit('data', Buffer.from(JSON.stringify({ identity: owner, type, code }) + '\n'));
  return { handle, child, send };
}

test('W1 guardian failure, missing identity and abnormal close stay unconfirmed across retries', async () => {
  const { launchOwnedProcess } = await import('../server/process-runner.js');
  for (const [owner, failure, code] of [['owned', true, 1], ['owned', true, 0],
    ['owned', false, 1], ['foreign', false, 0], ['owned', false, null]]) {
    const { handle, child, send } = windowsFixture(launchOwnedProcess, directory());
    send('started', 0, owner);
    const stopping = handle.stop();
    if (failure) send('failure');
    child.emit('close', code);
    await assert.rejects(stopping, { code: 'stop_unconfirmed' });
    await assert.rejects(handle.stop(), { code: 'stop_unconfirmed' });
  }
});

test('W1 business failure is separate from a clean guardian exit', async () => {
  const { launchOwnedProcess } = await import('../server/process-runner.js');
  const { handle, child, send } = windowsFixture(launchOwnedProcess, directory());
  let exit;
  handle.once('exit', code => { exit = code; });
  send('started', 0);
  send('exit', 23);
  child.emit('close', 0);
  assert.equal(exit, 23);
  assert.deepEqual(await handle.stop(), confirmed({ instanceId: 'owned' }));
});

test('W1 manager retains failed owner, capacity and removal barrier after close', async () => {
  const { createManagedProcesses } = await import('../server/managed-processes.js');
  const { launchOwnedProcess } = await import('../server/process-runner.js');
  const cwd = directory();
  let guardian;
  const manager = createManagedProcesses({ context: () => ({ cwd }),
    launch: (_, { identity }) => (guardian = windowsFixture(launchOwnedProcess, cwd, identity)).handle });
  const { generation } = manager.snapshot();
  manager.enable(true, generation);
  const { process: item } = await manager.action('start', { command: 'fixture', args: [] }, generation);
  guardian.send('started', 0);
  guardian.send('failure');
  assert.equal(manager.snapshot().cleanupPending, true);
  await assert.rejects(manager.action('start', { command: 'other', args: [] }, generation), { code: 'cleanup_pending' });
  guardian.child.emit('close', 0);
  await tick();
  assert.equal(manager.snapshot().activeCount, 1);
  assert.equal(manager.snapshot().processes[0].cleanupConfirmed, false);
  assert.equal(manager.usesWorkspace(value => value === cwd), true);
  const args = { id: item.id, revision: item.revision };
  await assert.rejects(manager.action('restart', args, generation), { code: 'stop_unconfirmed' });
  await assert.rejects(manager.dispose(), { code: 'stop_unconfirmed' });
  assert.equal(manager.snapshot().cleanupPending, true);
});

test('W1 supervisor keeps the original failed guardian after close and repeated disposal', async () => {
  const { createPiSupervisor } = await import('../server/pi-supervisor.js');
  const ready = Promise.withResolvers();
  const supervisor = createPiSupervisor({ launch() {
    const guardian = new EventEmitter();
    guardian.stop = async () => guardian.emit('close', 0);
    ready.resolve(guardian);
    return guardian;
  } });
  const child = supervisor.spawnProcess('fixture', [], { cwd: directory(), env: {} });
  child.on('error', () => {});
  (await ready.promise).emit('failure');
  await tick();
  await assert.rejects(supervisor.killProcessTree(child), { code: 'stop_unconfirmed' });
  await assert.rejects(supervisor.dispose(), { code: 'stop_unconfirmed' });
  await assert.rejects(supervisor.dispose(), { code: 'stop_unconfirmed' });
});

function linkedWorktrees() {
  const main = directory(), other = directory();
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: main,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-global') };
  const git = (...args) => execFileSync('git', args, { cwd: main, env, stdio: 'pipe', windowsHide: true });
  git('init', '-q');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  git('worktree', 'add', '-q', '--detach', other, 'HEAD');
  return [main, other];
}

async function harness(overrides = {}) {
  const { createRuntimeRegistry, workspaceConflict } = await registryModule;
  const dataDir = directory(), planner = [], starts = [];
  const registry = createRuntimeRegistry({ dataDir, externalCount: () => 2,
    beforeStart: w => planner.some(cwd => workspaceConflict(w.root, cwd)) ? 'maintenance' : null,
    resolveWorkspace: async ({ id }) => ({ workspaceId: 'isolated', workspaceEpoch: 'epoch',
      projectId: 'project', repoId: 'repo', root: id, cwd: id, branch: '' }),
    sharedAdmission: async () => () => true,
    factory: async context => ({ start() { starts.push(context.cwd); }, getState: () => ({ stop: null }), dispose() {} }),
    ...overrides });
  return { registry, dataDir, planner, starts };
}

test('W2 Planner and Registry reject the other launch in both orders across linked worktrees', async () => {
  const [main, other] = linkedWorktrees();
  const { createPlanner } = await import('../server/planner/index.js');
  const { workspaceConflict } = await registryModule;
  const gate = Promise.withResolvers();
  const { registry, starts } = await harness({
    beforeStart: w => planner.activeWorkspaceRoots().some(cwd => workspaceConflict(w.root, cwd)) ? 'maintenance' : null,
  });
  let attempts = 0;
  const planner = createPlanner({
    scheduler: { activePlanId: () => null },
    generate: () => { attempts++; return gate.promise; },
    executionBlocked: cwd => registry.inUseOverlapping(cwd) && registry.overlapSummary(cwd),
  });
  const generate = () => planner.generatePlan({ goal: 'fixture' }, main);
  try {
    const pending = generate();
    await assert.rejects(registry.start({ id: other }), { code: 'maintenance' });
    await assert.rejects(registry.reserveExternal({ id: 'held', cwd: other, cleanup: confirmed }), { code: 'maintenance' });
    assert.deepEqual(starts, []);
    gate.resolve({ ok: false, error: 'fixture complete' });
    await pending;
    await registry.start({ id: other });
    assert.equal((await generate()).code, 'workspace_in_use');
    assert.equal(attempts, 1);
    await assert.rejects(registry.reserveExternal({ id: 'held', cwd: main, cleanup: confirmed }), { code: 'workspace_in_use' });
    await registry.closeAll();
    const lease = await registry.reserveExternal({ id: 'held', cwd: other, cleanup: confirmed });
    assert.equal((await generate()).code, 'workspace_in_use');
    await assert.rejects(registry.start({ id: main }), { code: 'workspace_in_use' });
    await lease.release();
    assert.equal(registry.inUseOverlapping(other), false);
  } finally { gate.resolve({ ok: false }); await registry.dispose(); }
});

test('external slot shares ordinary admission, counts and shutdown without Pi persistence', async () => {
  const { registry, dataDir } = await harness();
  const cwd = directory(), other = directory();
  const workspace = { workspaceId: 'project-fixture', workspaceEpoch: 'epoch',
    projectId: 'project', repoId: 'repo', root: cwd, cwd, branch: '' };
  try {
    await registry.openProjectSession({ workspace });
    await assert.rejects(registry.reserveExternal({ id: 'private-driver', cwd, cleanup: confirmed }), { code: 'workspace_in_use' });
    const manifest = path.join(dataDir, 'conversations.json');
    const before = fs.readFileSync(manifest);
    const lease = await registry.reserveExternal({ id: 'private-driver', cwd: other, cleanup: confirmed });
    lease.assertCurrent();
    assert.equal(registry.liveCount(), 2);
    assert.equal(registry.snapshot().liveCount, 2);
    assert.equal(registry.snapshot().totalCount, 4);
    assert.equal(registry.snapshot().items.length, 1);
    assert.equal(JSON.stringify(registry.snapshot()).includes('private-driver'), false);
    assert.equal(registry.getOwner('private-driver'), null);
    assert.equal(registry.historyTarget('private-driver'), null);
    assert.equal(registry.inUse(other), true);
    assert.equal(registry.usesWorkspace(value => value === other), true);
    assert.equal(registry.busy(), true);
    assert.equal(registry.updateBusy(), true);
    assert.deepEqual(fs.readFileSync(manifest), before);
    await registry.closeAll();
    assert.equal(registry.liveCount(), 0);
    assert.throws(lease.assertCurrent, { code: 'stale_runtime' });
    assert.deepEqual(fs.readFileSync(manifest), before);
  } finally { await registry.dispose(); }
});

test('cleanup unknown, foreign and stale receipts never free the original lease or its replacement', async () => {
  const { registry } = await harness();
  const cwd = directory(), gate = Promise.withResolvers();
  let cleanup = () => gate.promise, calls = 0;
  const reserve = () => registry.reserveExternal({ id: 'same', cwd, cleanup: token => { calls++; return cleanup(token); } });
  const lease = await reserve();
  const closing = lease.release();
  assert.equal(lease.release(), closing);
  assert.throws(lease.assertCurrent, { code: 'stale_runtime' });
  await assert.rejects(registry.reserveExternal({ id: 'same', cwd: directory(), cleanup: confirmed }), { code: 'session_in_use' });
  assert.equal(registry.overlapSummary(cwd).cleaning, 1);
  gate.resolve({ cleanup: 'confirmed', instanceId: 'other' });
  await assert.rejects(closing, { code: 'cleanup_pending' });
  assert.equal(calls, 1);
  for (cleanup of [() => null, () => { throw Error('private'); }, ({ instanceId }) => ({ instanceId, cleanup: 'unknown' }),
    token => ({ ...confirmed(token), exited: false }), token => ({ ...confirmed(token), temporaryRemoved: false })]) {
    await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
    await assert.rejects(registry.start({ id: cwd }), { code: 'workspace_in_use' });
    assert.equal(registry.liveCount(), 1);
    assert.equal(registry.inUse(cwd), true);
  }
  cleanup = confirmed;
  await lease.release();
  const next = await reserve();
  assert.notEqual(lease.instanceId, next.instanceId);
  await lease.release();
  next.assertCurrent();
  assert.equal(registry.liveCount(), 1);
  cleanup = () => confirmed(lease);
  assert.equal(await registry.prepareShutdown(), false);
  await assert.rejects(registry.reserveExternal({ id: 'late', cwd: directory(), cleanup: confirmed }), { code: 'stale_runtime' });
  await assert.rejects(registry.dispose(), { code: 'cleanup_pending' });
  assert.equal(registry.liveCount(), 1);
  cleanup = confirmed;
  await registry.dispose();
  assert.equal(registry.liveCount(), 0);
});

test('a temporaryRemoved driver flag cannot excuse a missing ordinary workspace', async () => {
  const { registry } = await harness();
  const cwd = directory(), moved = cwd + '-original';
  const lease = await registry.reserveExternal({ id: 'ordinary', cwd, cleanup: token => ({
    ...confirmed(token), exited: true, temporaryRemoved: true,
  }) });
  fs.renameSync(cwd, moved);
  await assert.rejects(lease.release(), { code: 'cleanup_pending' });
  assert.equal(registry.liveCount(), 1);
  assert.equal(registry.inUseOverlapping(moved), true);
  fs.renameSync(moved, cwd);
  await lease.release();
  assert.equal(registry.liveCount(), 0);
  await registry.dispose();
});

test('temporary disposal stays single-flight across timeout and requires the original cwd witness', async t => {
  const { workspaceClaim } = await import('../server/runtime-external.js');
  const { registry } = await harness();
  const cwd = directory(), gate = Promise.withResolvers();
  const cwdIdentity = workspaceClaim(cwd).identity;
  let stops = 0, removals = 0;
  const cleanup = token => { stops++; return { ...confirmed(token), exited: true }; };
  cleanup.disposeTemporary = async () => {
    if (++removals === 1) {
      fs.rmdirSync(cwd);
      await gate.promise;
      return { temporaryRemoved: true, cwdIdentity: 'foreign' };
    }
    return { temporaryRemoved: true, cwdIdentity };
  };
  const lease = await registry.reserveExternal({ id: 'temporary', cwd, cleanup });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = lease.release();
  await tick();
  assert.equal(removals, 1);
  t.mock.timers.tick(10001);
  await assert.rejects(release, { code: 'cleanup_pending' });
  const retry = registry.closeAll();
  await tick();
  assert.equal(removals, 1);
  gate.resolve();
  await assert.rejects(retry, { code: 'cleanup_pending' });
  assert.equal(registry.liveCount(), 1);
  await registry.dispose();
  assert.equal(stops, 1);
  assert.equal(removals, 2);
  assert.equal(registry.liveCount(), 0);
});

test('W2 physical aliases and path containment conflict in both directions, broken Git identity is unknown', async () => {
  const { workspaceConflict } = await registryModule;
  const a = directory(), b = directory(), nested = path.join(a, 'child');
  fs.mkdirSync(nested);
  const alias = path.join(b, 'alias');
  fs.symlinkSync(nested, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(workspaceConflict(a, b), false);
  assert.equal(workspaceConflict(a, alias), true);
  assert.equal(workspaceConflict(alias, a), true);
  const { registry } = await harness();
  const lease = await registry.reserveExternal({ id: 'nested', cwd: alias, cleanup: confirmed });
  assert.equal(registry.inUse(a), true);
  await assert.rejects(registry.start({ id: a }), { code: 'workspace_in_use' });
  await lease.release();
  const broken = directory();
  fs.writeFileSync(path.join(broken, '.git'), 'gitdir: missing\n');
  assert.equal(workspaceConflict(a, broken), true);
  assert.equal(workspaceConflict(broken, a), true);
  await assert.rejects(registry.reserveExternal({ id: 'broken', cwd: broken, cleanup: confirmed }), { code: 'stale_workspace' });
  await assert.rejects(registry.reserveExternal({ id: 'relative', cwd: '.', cleanup: confirmed }), { code: 'stale_workspace' });
  await assert.rejects(registry.reserveExternal({ id: 'unowned', cwd: a }), { code: 'invalid_request' });
  await registry.dispose();
});

test('recheck after factory, during preflight and after replacing the reserved directory', async () => {
  const cwd = directory();
  const { registry, planner } = await harness({
    factory: async () => {
      planner.push(cwd);
      return { getState: () => ({}), start: assert.fail, dispose() {} };
    },
  });
  await assert.rejects(registry.start({ id: cwd }), { code: 'maintenance' });
  planner.pop();
  const lease = await registry.reserveExternal({ id: 'replace', cwd, cleanup: confirmed });
  planner.push(cwd);
  assert.throws(lease.assertCurrent, { code: 'maintenance' });
  planner.pop();
  const moved = cwd + '-old';
  fs.renameSync(cwd, moved);
  fs.mkdirSync(cwd);
  assert.throws(lease.assertCurrent, { code: 'stale_workspace' });
  await assert.rejects(lease.release(), { code: 'cleanup_pending' });
  assert.equal(registry.inUse(cwd), true);
  assert.equal(registry.inUseOverlapping(moved), true);
  fs.rmdirSync(cwd);
  fs.renameSync(moved, cwd);
  await lease.release();
  await registry.dispose();
});

test('W1 real Windows Job accounting fault retains the external slot after native guardian close',
  { skip: process.platform !== 'win32', timeout: 30000 }, async () => {
    const { launchOwnedProcess, processAssets } = await import('../server/process-runner.js');
    const assets = directory(), cwd = directory();
    const script = fs.readFileSync(path.join(processAssets(), 'runner-win.ps1'), 'utf8');
    // Only the TEMP copy fails the final accounting check. The guardian
    // still owns, terminates and closes the real Job using the normal path.
    const original = 'Check(QueryInformationJobObject(job,1,out a,';
    assert.ok(script.includes(original));
    fs.writeFileSync(path.join(assets, 'runner-win.ps1'),
      script.replace(original, 'Check(QueryInformationJobObject(IntPtr.Zero,1,out a,'));
    const { registry } = await harness();
    let guardian;
    const lease = await registry.reserveExternal({ id: 'real-job-fault', cwd, cleanup: () => guardian.stop() });
    lease.assertCurrent();
    guardian = launchOwnedProcess({ cwd, command: process.execPath, args: ['-e', 'setTimeout(()=>{},15000)'] },
      { identity: lease.instanceId, assets });
    const events = [];
    guardian.on('failure', () => events.push('failure'));
    const closed = new Promise(resolve => guardian.once('close', (code, receipt) => {
      events.push('close');
      resolve({ code, receipt });
    }));
    try {
      assert.equal(await Promise.race([new Promise(resolve => guardian.once('started', () => resolve(true))),
        closed.then(() => false)]), true);
      await assert.rejects(lease.release(), { code: 'cleanup_pending' });
      const { code, receipt } = await closed;
      assert.equal(code, 1);
      assert.deepEqual(events, ['failure', 'close']);
      assert.deepEqual(receipt, { instanceId: lease.instanceId, cleanup: 'unknown' });
      assert.equal(registry.inUse(cwd), true);
      await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
    } finally {
      await guardian.stop().catch(() => {});
      await registry.dispose().catch(() => {});
    }
  });

test('a timed out cleanup stays owned, and retry awaits the same in-flight operation', async t => {
  const { registry } = await harness();
  const cwd = directory(), gate = Promise.withResolvers();
  let calls = 0;
  const lease = await registry.reserveExternal({ id: 'timeout', cwd, cleanup: () => { calls++; return gate.promise; } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const closing = lease.release();
  await tick();
  t.mock.timers.tick(10001);
  await assert.rejects(closing, { code: 'cleanup_pending' });
  const retry = lease.release();
  await tick();
  assert.equal(calls, 1);
  assert.equal(registry.inUseOverlapping(cwd), true);
  gate.resolve(confirmed(lease));
  await retry;
  assert.equal(registry.liveCount(), 0);
  await registry.dispose();
});

test('a failed manager cannot leave its private bridge listening or authorize a replacement', async () => {
  const { createProcessBridge } = await import('../server/process-bridge.js');
  const cwd = directory();
  fs.mkdirSync(path.join(cwd, 'dist/core/extensions'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'dist/core/extensions/types.d.ts'), 'getAllTools() registerTool<');
  const guardian = new EventEmitter();
  guardian.stop = async () => guardian.emit('close', 1);
  const bridge = createProcessBridge({ runtime: { getCurrentCwd: () => cwd, isShuttingDown: () => false },
    launch: { packageDir: () => cwd }, runner: () => guardian });
  const config = await bridge.prepare();
  const { generation } = bridge.manager.snapshot();
  bridge.manager.enable(true, generation);
  await bridge.manager.action('start', { command: 'fixture', args: [] }, generation);
  await assert.rejects(bridge.dispose(), { code: 'stop_unconfirmed' });
  assert.equal(bridge.manager.usesWorkspace(owner => owner === cwd), true);
  assert.equal(await bridge.prepare(), null);
  await assert.rejects(fetch(config.env.PI_GUI_PROCESS_URL + '/state'), error => error.cause?.code === 'ECONNREFUSED');
});

test('redirecting a linked checkout to another private Git directory invalidates the original slot', async () => {
  const [main, other] = linkedWorktrees();
  const { registry } = await harness();
  const lease = await registry.reserveExternal({ id: 'marker', cwd: other, cleanup: confirmed });
  const marker = path.join(other, '.git'), original = fs.readFileSync(marker);
  // Git for Windows marks this file hidden. Open the existing file rather
  // than asking Windows to create/truncate a hidden path with CREATE_ALWAYS.
  function rewrite(content) {
    const fd = fs.openSync(marker, 'r+');
    try { fs.ftruncateSync(fd); fs.writeFileSync(fd, content); }
    finally { fs.closeSync(fd); }
  }
  try {
    rewrite('gitdir: ' + path.join(main, '.git') + '\n');
    assert.throws(lease.assertCurrent, { code: 'stale_workspace' });
    await assert.rejects(lease.release(), { code: 'cleanup_pending' });
    assert.equal(registry.inUseOverlapping(main), true);
  } finally {
    rewrite(original);
    await registry.dispose();
  }
});
