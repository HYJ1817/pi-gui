'use strict';
// Deterministic schedules: every interleaving is controlled by a Promise barrier.
// No fixed sleep, live Pi, network, or user project writes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHarness, identity, user, assistant } = require('./message-edit-service.cjs');
const load = Promise.all([import('../server/message-edit.js'), import('../server/runtime-registry.js'),
  import('../server/message-edit-recovery.js')]);
const barrier = () => Promise.withResolvers();

async function unknown(id = 'race-edit-1', options = {}) {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(options);
  h.promptNoop = true; h.dropPromptResponse = true;
  const s = createMessageEditService({ pollTimeoutMs: 0, pollIntervalMs: 0 });
  assert.equal((await s.resend(h.io, { ...identity(), text: 'edited', requestId: id })).unresolved, true);
  return { h, s, id };
}
function accept(h, { id = 'accepted-user', metadata = false } = {}) {
  let parent = 'a1';
  if (metadata) {
    h.entries.push({ type: 'thinking_level_change', id: 'meta', parentId: parent, thinkingLevel: 'high' });
    parent = 'meta';
  }
  const entry = user(id, parent, 'edited');
  h.entries.push(entry, assistant(id + '-reply', id, 'done'));
  h.leafId = id + '-reply'; h.state.isStreaming = false;
  return entry;
}

test('a retired recovery receipt is bound to the exact closed owner', async () => {
  const f = await registryFixture(), r = f.registry;
  try {
    const started = await r.start({ id: 'A', epoch: 'epoch' }), a = f.children[0];
    const owner = r.getOwner(started.conversationId);
    a.h.rejectPrompt = true; a.h.restoreNoop = true;
    await r.editResend(owner, { ...identity({ expectedSessionId: 'native-A' }), text: 'edited', requestId: 'receipt-owner' });
    let done = null;
    for (let attempt = 0; attempt < 4 && !done?.result?.isolated; attempt++) done = await r.editRecover(owner, 'receipt-owner');
    assert.equal(done.result.isolated, true);
    assert.equal((await r.editStatus(owner, 'receipt-owner')).state, 'recovery_required', 'the exact owner still reads its receipt');
    for (const changed of [{ sessionId: 'native-foreign' }, { sessionId: null }, { runtimeGeneration: 'foreign-generation' }, { runtimeId: 'foreign-runtime' }]) {
      await assert.rejects(r.editStatus({ ...owner, ...changed }, 'receipt-owner'), error => error.code === 'stale_runtime', JSON.stringify(changed));
      await assert.rejects(r.editRecover({ ...owner, ...changed }, 'receipt-owner'), error => error.code === 'stale_runtime', JSON.stringify(changed));
    }
    await assert.rejects(r.editStatus({ ...owner, conversationId: 'another-conversation' }, 'receipt-owner'), error => error.code === 'stale_runtime');
  } finally { await f.close(); }
});

test('a terminal result is not readable from another conversation', async () => {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(), s = createMessageEditService({ pollTimeoutMs: 0 });
  try {
    await s.resend(h.io, { ...identity(), text: 'edited', requestId: 'terminal-scope' });
    const foreign = { ...h.io, conversationId: 'other-conversation' };
    assert.equal((await s.recover(foreign, 'terminal-scope')).state, 'stale_session');
    assert.equal((await s.status(foreign, 'terminal-scope')).code, 'stale_runtime');
    assert.equal((await s.status(h.io, 'terminal-scope')).state, 'accepted', 'the owning conversation still reads it');
  } finally { s.dispose(); }
});

test('a busy timed-out navigation can isolate only through explicit confirmed cleanup', async () => {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(), s = createMessageEditService({ pollTimeoutMs: 0 });
  const id = 'busy-native-navigation';
  h.navNoop = true; h.dropNavResponse = true;
  const raw = h.io.request;
  h.io.request = async command => {
    const result = await raw(command);
    if (command.__messageEditNav) h.state.isStreaming = true;
    return result;
  };
  try {
    assert.equal((await s.resend(h.io, { ...identity(), text: 'edited', requestId: id })).unresolved, true);
    assert.equal((await s.status(h.io, id)).state, 'recovery_pending');
    assert.equal(h.isolationCalls, 0, 'status never tears down a busy writer');
    const failed = await s.recover(h.io, id);
    assert.equal(failed.cleanupState, 'failed');
    assert.equal(failed.result.code, 'cleanup_pending');
    assert.equal(h.isolationCalls, 1);
    assert.equal(s.busyForSession('native-1'), true, 'unconfirmed cleanup retains the lock');
    h.isolationConfirmed = true;
    assert.equal((await s.recover(h.io, id)).cleanupState, 'completed');
    assert.equal(h.isolationCalls, 2);
    assert.equal(s.busyForSession('native-1'), false);
    assert.equal(h.nav().length, 1, 'no rollback races the pending navigation');
    assert.equal(h.sends().length, 0, 'the unsent edit never gets replayed');
  } finally { s.dispose(); }
});

for (const phase of ['status', 'initial-timeout']) test('late write between history and state: ' + phase, async () => {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(), s = createMessageEditService({ pollTimeoutMs: 0 });
  h.promptNoop = true; h.dropPromptResponse = true;
  const id = 'write-race-' + phase;
  const raw = h.io.request;
  let armed = phase === 'initial-timeout', blocked = false;
  const seen = barrier(), release = barrier();
  h.io.request = async cmd => {
    const result = await raw(cmd);
    if (armed && !blocked && h.promptSent && cmd.type === 'get_entries') {
      blocked = true; seen.resolve(); await release.promise;
    }
    return result;
  };
  try {
    let checking;
    if (phase === 'initial-timeout') checking = s.resend(h.io, { ...identity(), text: 'edited', requestId: id });
    else {
      await s.resend(h.io, { ...identity(), text: 'edited', requestId: id });
      armed = true; checking = s.status(h.io, id);
    }
    await seen.promise;
    accept(h, { metadata: true });
    release.resolve();
    const result = await checking;
    assert.equal(phase === 'status' ? result.state : result.accepted, phase === 'status' ? 'accepted' : true);
    assert.equal(s.busyForSession('native-1'), false);
    assert.equal(h.nav().length, 1, 'no rollback of the accepted branch');
    assert.equal(h.sends().length, 1);
    const duplicate = await s.resend(h.io, { ...identity(), text: 'edited', requestId: id });
    assert.equal(duplicate.duplicate, true);
    assert.equal(h.sends().length, 1, 'the accepted edit is never sent again');
  } finally { release.resolve(); s.dispose(); }
});

test('idle unknown prompt cannot fail, roll back, or unlock; recovery retries cleanup', async () => {
  const { h, s, id } = await unknown();
  try {
    assert.equal((await s.status(h.io, id)).state, 'acceptance_unknown');
    h.io.isolateForRecovery = async () => { throw Error('fixture cleanup'); };
    const failed = await s.recover(h.io, id);
    assert.equal(failed.cleanupState, 'failed');
    assert.equal(failed.result.code, 'cleanup_pending');
    assert.equal(s.busyForSession('native-1'), true);
    assert.equal(h.nav().length, 1);
    h.io.isolateForRecovery = async () => true;
    assert.equal((await s.recover(h.io, id)).cleanupState, 'completed');
    assert.equal(s.busyForSession('native-1'), false);
    assert.equal(h.sends().length, 1);
  } finally { s.dispose(); }
});

test('concurrent recovery clicks share cleanup and status remains read-only', async () => {
  const { h, s, id } = await unknown('double-recover');
  const entered = barrier(), release = barrier(); let calls = 0;
  h.io.isolateForRecovery = async () => { calls++; entered.resolve(); await release.promise; return true; };
  try {
    const first = s.recover(h.io, id); await entered.promise;
    const second = s.recover(h.io, id);
    const status = await s.status(h.io, id);
    assert.equal(status.cleanupState, 'cleaning'); assert.equal(calls, 1);
    assert.equal(s.busyForSession('native-1'), true);
    release.resolve();
    const results = await Promise.all([first, second]);
    assert.ok(results.every(result => result.state === 'recovery_required'));
    assert.equal(calls, 1); assert.equal(h.sends().length, 1);
  } finally { release.resolve(); s.dispose(); }
});

for (const change of ['owner', 'bridge', 'native-session']) test('identity changes during a recovery read: ' + change, async () => {
  const { h, s, id } = await unknown('identity-' + change);
  const raw = h.io.request, entered = barrier(), release = barrier(); let armed = true, run = 1;
  h.io.getBridgeRun = () => run;
  h.io.request = async cmd => {
    const result = await raw(cmd);
    if (armed && cmd.type === 'get_entries') { armed = false; entered.resolve(); await release.promise; }
    return result;
  };
  try {
    const checking = s.status(h.io, id); await entered.promise;
    accept(h);
    if (change === 'owner') h.stale = true;
    if (change === 'bridge') run++;
    if (change === 'native-session') h.state.sessionId = 'native-foreign';
    release.resolve();
    assert.notEqual((await checking).state, 'accepted');
    assert.equal(s.busyForSession('native-1'), true);
    assert.equal(h.nav().length, 1); assert.equal(h.sends().length, 1);
    assert.equal(h.isolationCalls, 0, 'read-only status cannot isolate a changed owner');
  } finally { release.resolve(); s.dispose(); }
});

test('agent_settled and concurrent status/recover confirm the newly persisted entry once', async () => {
  const { h, s, id } = await unknown('settled-status-race');
  const raw = h.io.request, entered = barrier(), release = barrier(); let armed = true;
  h.io.request = async cmd => {
    if (armed && cmd.type === 'get_state') { armed = false; entered.resolve(); await release.promise; }
    return raw(cmd);
  };
  try {
    const status = s.status(h.io, id); await entered.promise;
    const recover = s.recover(h.io, id);
    const entry = accept(h);
    s.observe({ type: 'message_start', bridgeRun: 1, message: { ...entry.message, id: entry.id } }, 'native-1');
    s.observe({ type: 'agent_settled', bridgeRun: 1 }, 'native-1');
    release.resolve();
    assert.ok((await Promise.all([status, recover])).every(result => result.state === 'accepted'));
    assert.equal(h.isolationCalls, 0); assert.equal(h.nav().length, 1); assert.equal(h.sends().length, 1);
  } finally { release.resolve(); s.dispose(); }
});

test('Stop during recovery never resumes a settled run or rolls back its accepted user', async () => {
  let stopping = false;
  const { h, s, id } = await unknown('stop-recover-race', { busyReason: () => stopping ? 'stop_in_progress' : null });
  const raw = h.io.request, entered = barrier(), release = barrier(); let armed = true;
  const late = []; h.io.onLateAccepted = (_id, options) => late.push(options);
  h.io.request = async cmd => {
    const result = await raw(cmd);
    if (armed && cmd.type === 'get_entries') { armed = false; entered.resolve(); await release.promise; }
    return result;
  };
  try {
    const recovering = s.recover(h.io, id); await entered.promise;
    stopping = true; accept(h); release.resolve();
    assert.equal((await recovering).state, 'accepted');
    assert.deepEqual(late, [{ active: false }]);
    assert.equal(h.isolationCalls, 0); assert.equal(h.nav().length, 1);
  } finally { release.resolve(); s.dispose(); }
});

test('a rejected edit can be edited and sent again after confirmed restore', async () => {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(), s = createMessageEditService({ pollTimeoutMs: 0 });
  try {
    h.rejectPrompt = true;
    assert.equal((await s.resend(h.io, { ...identity(), text: 'bad', requestId: 'reject-first' })).restored, true);
    h.rejectPrompt = false;
    const pre = await s.preflight(h.io, { userIndex: 1 });
    const result = await s.resend(h.io, { ...identity({ expectedEntryId: pre.entryId, expectedLeafId: pre.leafId }), text: 'edited', requestId: 'accept-second' });
    assert.equal(result.accepted, true); assert.equal(s.busyForSession('native-1'), false);
    assert.equal(h.sends().length, 2); assert.equal(h.entries.filter(entry => entry.id.startsWith('new-')).length, 1);
  } finally { s.dispose(); }
});

test('matching text on an abandoned branch is not acceptance evidence', async () => {
  const { h, s, id } = await unknown('foreign-branch');
  try {
    accept(h); h.leafId = 'a1';
    assert.equal((await s.status(h.io, id)).state, 'acceptance_unknown');
    assert.equal(s.busyForSession('native-1'), true);
    assert.equal(h.nav().length, 1);
  } finally { s.dispose(); }
});

async function registryFixture() {
  const [{ createMessageEditService }, { createRuntimeRegistry }] = await load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'message-edit-races-'));
  const children = [], workspaces = new Map(['A', 'B', 'C'].map(id => {
    const cwd = path.join(dir, id); fs.mkdirSync(cwd);
    return [id, { projectId: id, repoId: id, workspaceId: id, workspaceEpoch: 'epoch', cwd, root: cwd, branch: id }];
  }));
  let failures = 1, cleanupGate = null;
  const registry = createRuntimeRegistry({ dataDir: path.join(dir, 'data'),
    resolveWorkspace: async args => workspaces.get(args.id), validateWorkspace: async () => {},
    factory: async (context, emit) => {
      const h = createHarness({ sessionId: 'native-' + context.workspace.workspaceId });
      let cleaned = false;
      const service = createMessageEditService({ pollTimeoutMs: 0 });
      const adapter = { context, h, emit, messageEdit: service, calls: 0,
        start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
        getState: () => ({ state: 'ready', stop: null }),
        request: async () => ({ sessionId: h.state.sessionId }),
        messageEditCommand: h.io.commandName, messageEditToken: h.io.editToken, messageEditRequest: cmd => h.io.request(cmd),
        send: cmd => h.calls.push(cmd), abortAndWait: async () => ({ ok: true }),
        cleanupConfirmed: () => cleaned,
        async dispose() {
          adapter.calls++;
          service.dispose({ preserveTransactions: true });
          if (cleanupGate) await cleanupGate.promise;
          if (context.workspace.workspaceId === 'A' && failures-- > 0) throw Error('fixture cleanup failure');
          cleaned = true;
        },
      };
      children.push(adapter); return adapter;
    } });
  return { registry, children, workspaces, dir, setGate: gate => { cleanupGate = gate; },
    async close() { failures = 0; cleanupGate?.resolve(); await registry.dispose(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('retired edit cleanup retries with original owner, retains lease, and leaves B/C executing', async () => {
  const f = await registryFixture(), r = f.registry;
  try {
    const started = await r.start({ id: 'A', epoch: 'epoch' }), a = f.children[0];
    const owner = r.getOwner(started.conversationId);
    a.h.rejectPrompt = true; a.h.restoreNoop = true;
    await r.editResend(owner, { ...identity({ expectedSessionId: 'native-A' }), text: 'edited', requestId: 'registry-cleanup' });
    await r.editRecover(owner, 'registry-cleanup'); await r.editRecover(owner, 'registry-cleanup');
    let resourceA = 0, resourceB = 0;
    r.bindResource(owner, { dispose: async () => { resourceA++; } });
    r.bindResource(owner, { dispose: async () => { if (++resourceB === 1) throw Error('partial'); } });
    const failed = await r.editRecover(owner, 'registry-cleanup');
    assert.equal(failed.result.code, 'cleanup_pending'); assert.equal(a.calls, 1);
    assert.equal(a.messageEdit.busyForSession('native-A'), true);
    assert.equal(r.snapshot().items.find(item => item.conversationId === owner.conversationId).cleanupState, 'failed');
    await assert.rejects(r.resume(owner.conversationId), error => ['cleanup_pending', 'workspace_in_use'].includes(error.code));
    assert.equal(f.children.length, 1, 'reopen cannot allocate a second writer');
    const b = await r.start({ id: 'B', epoch: 'epoch' }), c = await r.start({ id: 'C', epoch: 'epoch' });
    const bo = r.getOwner(b.conversationId), co = r.getOwner(c.conversationId);
    await r.command(bo, { type: 'prompt', message: 'B' }); await r.command(co, { type: 'prompt', message: 'C' });
    const gate = barrier(), entered = barrier();
    f.setGate(gate);
    const originalDispose = a.dispose;
    a.dispose = async () => { entered.resolve(); return originalDispose(); };
    const retry = r.editRecover(owner, 'registry-cleanup'); await entered.promise;
    const again = r.editRecover(owner, 'registry-cleanup');
    assert.equal((await r.editStatus(owner, 'registry-cleanup')).cleanupState, 'cleaning');
    assert.equal(a.calls, 2); assert.equal(resourceA, 1, 'already cleaned resource is never replayed');
    assert.equal(r.snapshot().items.find(item => item.conversationId === bo.conversationId).activity, 'running');
    assert.equal(r.snapshot().items.find(item => item.conversationId === co.conversationId).activity, 'running');
    gate.resolve();
    const results = await Promise.all([retry, again]);
    assert.ok(results.every(result => result.state === 'recovery_required'));
    assert.equal(resourceB, 2); assert.equal(resourceA, 1); assert.equal(a.calls, 2);
    assert.equal((await r.editStatus(owner, 'registry-cleanup')).result.isolated, true);
    await assert.rejects(r.editRecover({ ...owner, conversationId: bo.conversationId }, 'registry-cleanup'), error => error.code === 'stale_runtime');
    assert.deepEqual(r.getOwner(b.conversationId), bo); assert.deepEqual(r.getOwner(c.conversationId), co);
  } finally { await f.close(); }
});

test('successful adapter cleanup is not replayed when a separately bound resource fails', async () => {
  const f = await registryFixture(), r = f.registry;
  try {
    const started = await r.start({ id: 'B', epoch: 'epoch' }), owner = r.getOwner(started.conversationId), child = f.children[0];
    let count = 0;
    r.bindResource(owner, { dispose: async () => { if (++count === 1) throw Error('fixture'); } });
    await assert.rejects(r.close(owner), error => error.code === 'cleanup_pending');
    const retryOwner = r.getOwner(owner.conversationId);
    await r.close(retryOwner);
    assert.equal(count, 2); assert.equal(child.calls, 1); assert.equal(r.liveCount(), 0);
  } finally { await f.close(); }
});

test('Classic keeps the barrier when the wrapper exited without a tree receipt', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const [{ createRpcBridge }, { createRuntime }] = await Promise.all([import('../server/rpc-bridge.js'), import('../server/runtime.js')]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-tree-receipt-'));
  const runtime = createRuntime({ initialCwd: dir }), children = [];
  const bridge = createRpcBridge({ runtime, publish: () => {}, piBin: 'fixture-pi', isWin: true, env: {},
    spawnProcess() {
      const child = new EventEmitter();
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.exitCode = null; child.kill = () => {};
      children.push(child); return child;
    },
    // Production killTree refuses a child that already exited: there is no
    // longer any identity to confirm the tree with. The barrier must hold.
    async killProcessTree() { return false; },
  });
  try {
    await bridge.start(); children[0].emit('spawn');
    children[0].exitCode = 0; children[0].emit('exit', 0); children[0].emit('close', 0);
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await bridge.pauseForMaintenance('message-edit-recovery', { confirmTree: true });
      assert.equal(result.ok, false);
      assert.equal(result.code, 'cleanup_pending');
      assert.equal(bridge.resumeFromMaintenance({ sessionPath: path.join(dir, 'original.jsonl') }).code, 'cleanup_pending');
    }
    assert.equal(children.length, 1, 'no replacement writer starts behind the barrier');
  } finally { runtime.setShuttingDown(true); await bridge.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Classic does not report cleanup before the child actually closes', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const [{ createRpcBridge }, { createRuntime }] = await Promise.all([import('../server/rpc-bridge.js'), import('../server/runtime.js')]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-tree-close-'));
  const runtime = createRuntime({ initialCwd: dir }), children = [];
  const bridge = createRpcBridge({ runtime, publish: () => {}, piBin: 'fixture-pi', isWin: true, env: {}, pauseTimeoutMs: 30,
    spawnProcess() {
      const child = new EventEmitter();
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.exitCode = null; child.kill = () => {};
      children.push(child); return child;
    },
    async killProcessTree(_child, options) { return options?.confirm === true; },
  });
  try {
    await bridge.start(); children[0].emit('spawn');
    assert.equal((await bridge.pauseForMaintenance('message-edit-recovery', { confirmTree: true })).ok, false, 'close never arrived');
    children[0].exitCode = 0; children[0].emit('exit', 0);
    assert.equal((await bridge.pauseForMaintenance('message-edit-recovery', { confirmTree: true })).ok, false, 'exit alone is not close');
    const closed = new Promise(resolve => { children[0].once('close', resolve); setTimeout(resolve, 20); });
    const retry = bridge.pauseForMaintenance('message-edit-recovery', { confirmTree: true });
    children[0].emit('close', 0);
    await closed;
    assert.equal((await retry).ok, true);
    assert.equal(bridge.resumeFromMaintenance({ sessionPath: path.join(dir, 'original.jsonl') }).ok, true);
  } finally { runtime.setShuttingDown(true); await bridge.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Classic partial cleanup shares attempts, preserves maintenance, and resumes the exact native file', async () => {
  const [, , { createClassicEditRecovery }] = await load;
  const gate = barrier(), entered = barrier(); let pause = 0, resume = 0, first = 0, second = 0, leases = 0;
  const isolate = createClassicEditRecovery({ resolveSession: () => ({ file: '/fixture/native.jsonl' }), ownsSession: () => false,
    captureScope: () => 'original', scopeCurrent: scope => scope === 'original',
    pause: async () => { pause++; return { ok: true }; },
    resume: options => { resume++; assert.equal(options.sessionPath, '/fixture/native.jsonl'); return { ok: true }; },
    resources: [async () => { first++; }, async () => { second++; if (second === 1) throw Error('fixture'); entered.resolve(); await gate.promise; }],
    releaseLeases: [() => { leases++; }],
  });
  const tx = { requestId: 'classic-cleanup', sessionId: 'native-1' };
  assert.equal(await isolate(tx), false); assert.equal(resume, 0); assert.equal(leases, 0);
  const retry = isolate(tx); await entered.promise;
  const duplicate = isolate(tx);
  assert.equal(await isolate({ ...tx, requestId: 'foreign-cleanup' }), false);
  assert.equal(pause, 1); assert.equal(first, 1); assert.equal(second, 2); assert.equal(resume, 0);
  gate.resolve(); assert.deepEqual(await Promise.all([retry, duplicate]), [true, true]);
  assert.equal(resume, 1); assert.equal(leases, 1);
});

test('Classic maintenance retries the original tree and cannot resume on wrapper exit alone', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const [{ createRpcBridge }, { createRuntime }] = await Promise.all([import('../server/rpc-bridge.js'), import('../server/runtime.js')]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-maintenance-'));
  const runtime = createRuntime({ initialCwd: dir }), children = [];
  const entered = barrier(), release = barrier(); let attempts = 0;
  const bridge = createRpcBridge({ runtime, publish: () => {}, piBin: 'fixture-pi', isWin: true, env: {},
    spawnProcess() {
      const child = new EventEmitter();
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.exitCode = null; child.kill = () => {};
      children.push(child); return child;
    },
    async killProcessTree(child, options) {
      if (!options?.confirm) { child.emit('exit', 0); child.emit('close', 0); return true; }
      assert.equal(child, children[0]); assert.equal(options.confirm, true);
      attempts++;
      if (attempts === 1) return false;
      entered.resolve(); await release.promise;
      return true;
    },
  });
  try {
    await bridge.start(); children[0].emit('spawn');
    const options = { confirmTree: true };
    assert.equal((await bridge.pauseForMaintenance('message-edit-recovery', options)).ok, false);
    assert.equal(bridge.maintenanceState().reason, 'message-edit-recovery');
    assert.equal(bridge.resumeFromMaintenance().code, 'cleanup_pending');
    const retry = bridge.pauseForMaintenance('message-edit-recovery', options); await entered.promise;
    const duplicate = bridge.pauseForMaintenance('message-edit-recovery', options);
    children[0].exitCode = 0; children[0].emit('exit', 0); children[0].emit('close', 0);
    assert.equal(bridge.resumeFromMaintenance().code, 'cleanup_pending');
    assert.equal(children.length, 1); assert.equal(attempts, 2);
    release.resolve();
    assert.ok((await Promise.all([retry, duplicate])).every(result => result.ok));
    assert.equal((await bridge.pauseForMaintenance('message-edit-recovery', options)).ok, true);
    assert.equal(attempts, 2, 'the confirmed tree receipt is reused');
    assert.equal(bridge.resumeFromMaintenance({ sessionPath: path.join(dir, 'original.jsonl') }).ok, true);
    assert.equal(children.length, 2);
  } finally { release.resolve(); runtime.setShuttingDown(true); await bridge.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Stop revokes the original edit guard before the prompt can be sent', async () => {
  const [{ createMessageEditService }] = await load;
  const h = createHarness(), s = createMessageEditService({ pollTimeoutMs: 0 });
  const entered = barrier(), release = barrier(); let stopped = false;
  h.io.captureCommandGuard = () => () => { if (stopped) throw Object.assign(Error('stop_in_progress'), { code: 'stop_in_progress' }); };
  const raw = h.io.request; let block = true;
  h.io.request = async cmd => {
    const result = await raw(cmd);
    if (block && cmd.__messageEditNav) { block = false; entered.resolve(); await release.promise; }
    return result;
  };
  try {
    const sending = s.resend(h.io, { ...identity(), text: 'edited', requestId: 'stop-before-prompt' });
    await entered.promise; stopped = true; release.resolve();
    const result = await sending;
    assert.equal(result.unresolved, true); assert.equal(h.sends().length, 0);
    assert.equal(s.busyForSession('native-1'), true);
    await s.recover(h.io, 'stop-before-prompt');
    assert.equal(h.sends().length, 0, 'recovery cannot send the revoked prompt');
  } finally { release.resolve(); s.dispose(); }
});

test('Classic failed pause and scope change retain safety and never resume a different session', async () => {
  const [, , { createClassicEditRecovery }] = await load;
  let stopped = false, current = true, resumed = 0;
  const isolate = createClassicEditRecovery({ resolveSession: () => ({ file: '/fixture/original.jsonl' }), ownsSession: () => false,
    captureScope: () => 'scope', scopeCurrent: () => current,
    pause: async () => ({ ok: stopped }), resume: () => { resumed++; return { ok: true }; } });
  const tx = { requestId: 'classic-pause', sessionId: 'original' };
  assert.equal(await isolate(tx), false); assert.equal(resumed, 0);
  stopped = true; current = false;
  assert.equal(await isolate(tx), false); assert.equal(resumed, 0);
});

test('Classic recovery shares asynchronous locator acquisition and fences a project change before pause', async () => {
  const [, , { createClassicEditRecovery }] = await load;
  const entered = barrier(), release = barrier();
  let current = true, scans = 0, pauses = 0, resumes = 0;
  const isolate = createClassicEditRecovery({
    resolveSession: () => assert.fail('recovery must use the asynchronous native locator'),
    resolveSessionAsync: async () => { scans++; entered.resolve(); await release.promise; return { file: '/fixture/original.jsonl' }; },
    ownsSession: () => false, captureScope: () => 'captured', scopeCurrent: () => current,
    pause: async () => { pauses++; return { ok: true }; }, resume: () => { resumes++; return { ok: true }; },
  });
  const tx = { requestId: 'async-classic-recovery', sessionId: 'original' };
  const first = isolate(tx);
  assert.equal(await Promise.race([entered.promise.then(() => true), first.then(() => false)]), true);
  const duplicate = isolate(tx);
  assert.equal(await isolate({ ...tx, requestId: 'foreign' }), false);
  current = false; release.resolve();
  assert.deepEqual(await Promise.all([first, duplicate]), [false, false]);
  assert.equal(scans, 1); assert.equal(pauses, 0); assert.equal(resumes, 0);
});

for (const [phase, scan] of [['pause', 2], ['cleanup', 3], ['release', 5], ['resume', 6]]) {
  for (const change of ['scope', 'owner']) test(`Classic recovery fences a microtask ${change} change before ${phase}`, async () => {
    const [, , { createClassicEditRecovery }] = await load;
    const entered = barrier(), gate = barrier(), events = [];
    let scope = 'A', owned = false, scans = 0;
    const action = name => { events.push({ action: name, scope, owned }); return { ok: true }; };
    const isolate = createClassicEditRecovery({
      resolveSessionAsync() {
        if (++scans === scan) { entered.resolve(); return gate.promise; }
        return Promise.resolve({ file: '/fixture/A.jsonl' });
      },
      ownsSession: () => owned, captureScope: () => scope, scopeCurrent: value => value === scope,
      pause: async () => action('pause'), resources: [async () => action('cleanup')],
      releaseLeases: [async () => action('release')], resume: () => action('resume'),
    });
    const operation = isolate({ requestId: `${phase}-${change}`, sessionId: 'session-A' });
    await entered.promise;
    // valid() resumes first and approves A. This second reaction runs before
    // its caller resumes, deterministically exercising the outer await gap.
    gate.promise.then(() => { if (change === 'scope') scope = 'B'; else owned = true; });
    gate.resolve({ file: '/fixture/A.jsonl' });
    assert.equal(await operation, false);
    assert.ok(events.every(event => event.scope === 'A' && !event.owned), JSON.stringify(events));
    assert.equal(events.some(event => event.action === phase), false, `${phase} cannot use the retired owner`);
  });
}

test('Classic recovery rechecks ownership for each cleanup callback', async () => {
  const [, , { createClassicEditRecovery }] = await load;
  let owned = false, secondClean = 0, resumed = 0;
  const isolate = createClassicEditRecovery({
    resolveSessionAsync: async () => ({ file: '/fixture/A.jsonl' }),
    ownsSession: () => owned, captureScope: () => 'A', scopeCurrent: value => value === 'A',
    pause: async () => ({ ok: true }),
    resources: [async () => { owned = true; }, async () => { secondClean++; }],
    resume: () => { resumed++; return { ok: true }; },
  });
  assert.equal(await isolate({ requestId: 'cleanup-owner-change', sessionId: 'session-A' }), false);
  assert.equal(secondClean, 0); assert.equal(resumed, 0);
});
