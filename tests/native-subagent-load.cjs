/* Offline workload. Real ledger/disk and orchestration with in-process RPC
 * peers, so the measurements isolate the backend from model and spawn costs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { getEventListeners } = require('node:events');
const { performance } = require('node:perf_hooks');

async function until(check) {
  const end = performance.now() + 30000;
  while (!check()) {
    if (performance.now() > end) throw Error('load fixture timed out');
    await new Promise(resolve => setImmediate(resolve));
  }
}

test('native P2 pressure across 36 tasks and four simultaneous ordinary peers', async t => {
  const [{ createNativeSubagents }, { createSubagentStore }] = await Promise.all([
    import('../server/subagents/orchestration.js'), import('../server/subagents/store.js'),
  ]);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-p2-load-'));
  const counters = { reads: 0, writes: 0, readBytes: 0, writeBytes: 0, flushes: 0, fsMs: 0, projections: 0, projectionBytes: 0 };
  const io = Object.create(fs);
  for (const [fn, count] of [['readSync', 'reads'], ['writeFileSync', 'writes'], ['fsyncSync', 'flushes']]) {
    io[fn] = (...args) => {
      const started = performance.now();
      try {
        const result = fs[fn](...args);
        counters[count]++;
        if (fn === 'readSync') counters.readBytes += result;
        if (fn === 'writeFileSync') counters.writeBytes += args[1].length;
        return result;
      } finally { counters.fsMs += performance.now() - started; }
    };
  }
  const store = createSubagentStore({ dataDir, io });
  const scope = { id: randomUUID(), nativeSessionId: 'load-parent', parentAnchor: {
    kind: 'classic', nativeSessionId: 'load-parent', branchId: 'anchor', turnId: 'turn',
  } };
  const reservations = new Map(), owners = new Map(), signals = new Map(), prompts = new Map();
  const ordinary = Array.from({ length: 4 }, (_, i) => ({ conversationId: 'ordinary-' + i, sessionId: 'session-' + i }));
  for (const owner of ordinary) owners.set(owner.conversationId, owner);
  let ownerReads = 0, projectedIds = [];
  const registry = {
    getOwner(id) { ownerReads++; return owners.get(id); },
    getAdapter() {
      return { getState: () => ({ state: 'ready' }), configureTaskSelection: async model => model };
    },
    command: async (owner, command) => { prompts.set(owner.conversationId, command.message); },
    findByRequestId: id => reservations.get(id),
    async reserveInternal({requestId}) {
      const row = { conversationId: randomUUID() };
      reservations.set(requestId, row);
      return row;
    },
    async launchReserved({conversationId}) {
      const owner = { conversationId, sessionId: randomUUID(), runtimeId: randomUUID(), runtimeGeneration: randomUUID() };
      owners.set(conversationId, owner);
      engine.observe({ type: 'runtime_state', owner });
      return { owner };
    },
    async close(owner) {
      assert.equal(owners.get(owner.conversationId), owner);
      assert.equal(ordinary.includes(owner), false);
      owners.delete(owner.conversationId);
    },
    async executionBranch(owner, _locator, use) {
      use([
        { type: 'message', message: { role: 'user', content: [{ type: 'text', text: prompts.get(owner.conversationId) }] } },
        { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'fixture result' }], stopReason: 'stop' } },
      ]);
      return true;
    },
  };
  let valid = true, released = 0;
  const engine = createNativeSubagents({
    store, getRegistry: () => registry,
    async prepareWorkspace(_scope, task, { signal }) {
      const onAbort = () => {};
      signal.addEventListener('abort', onAbort);
      signals.set(task.taskId, signal);
      return { workspaceId: 'load-workspace', workspaceEpoch: 'load-epoch', taskLease: {
        release() { released++; signal.removeEventListener('abort', onAbort); return true; },
      } };
    },
    publish(event) {
      counters.projections++;
      counters.projectionBytes += Buffer.byteLength(JSON.stringify(event));
      projectedIds.push(event.taskId);
    },
  });
  t.after(async () => {
    await engine.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  engine.registerParent(scope, { valid: () => valid, read: async () => ({
    model: { provider: 'fixture', id: 'model' }, thinkingLevel: 'high',
  }), getToolGuard: () => ({ captureParentBuiltins: () => ['read'] }) });
  const samples = [];
  const baseline = process.env.PI_GUI_P2_BASELINE_MEASUREMENT === '1';
  const sample = label => {
    global.gc?.();
    samples.push({ label, activeChildren: owners.size - ordinary.length,
      workspaceAbortListeners: [...signals.values()].reduce((count, signal) => count + getEventListeners(signal, 'abort').length, 0),
      heapBytes: process.memoryUsage().heapUsed, rssBytes: process.memoryUsage().rss, ...counters });
  };
  const started = performance.now(), delivered = new Set();
  sample('before');
  let rootJobId;
  for (let batch = 0; batch < 3; batch++) {
    const accepted = await engine.service.spawn(scope, { toolCallId: 'load-' + batch,
      input: { tasks: Array.from({ length: 12 }, (_, i) => ({ key: 'task-' + i, task: 'load-' + batch + '-' + i, access: 'read' })) },
    });
    rootJobId = accepted.rootJobId;
    await until(() => prompts.size === (batch + 1) * 12);
    sample('active-' + batch);
    assert.equal(owners.size, 16);
    const tasks = store.readRoot(rootJobId).tasks.slice(-12);
    const current = tasks.map(task => owners.get(task.childConversationId));
    projectedIds = [];
    const progressAt = performance.now();
    for (let seq = 1; seq <= 48; seq++) {
      for (const owner of ordinary) engine.observe({ type: 'runtime_event', owner, eventSequence: seq, event: { type: 'turn_start' } });
      for (const owner of current) engine.observe({ type: 'runtime_event', owner, eventSequence: seq, event: { type: 'turn_start' } });
    }
    await new Promise(resolve => setImmediate(resolve));
    const progress = store.readRoot(rootJobId).tasks.slice(-12);
    assert.ok(progress.every(task => task.progress.turnCount === 48));
    if (!baseline) assert.ok(projectedIds.length <= 12 * 48 && projectedIds.every(id => tasks.some(task => task.taskId === id)));
    samples.push({ label: 'progress-' + batch, frames: 576, ordinaryFrames: 192,
      elapsedMs: Math.round(performance.now() - progressAt), projections: projectedIds.length });
    for (const owner of current) engine.observe({ type: 'runtime_event', owner, eventSequence: 49, event: {
      type: 'agent_settled', generationResult: { outcome: 'success' },
    } });
    await until(() => released === (batch + 1) * 12);
    await new Promise(resolve => setImmediate(resolve));
    const after = store.readRoot(rootJobId);
    assert.ok(after.tasks.every(task => task.state === 'completed' && task.cleanup === 'confirmed'));
    assert.equal(owners.size, 4);
    const readsBefore = ownerReads;
    for (const owner of current) engine.observe({ type: 'runtime_event', owner, eventSequence: 50, event: { type: 'turn_start' } });
    if (!baseline) assert.equal(ownerReads, readsBefore, 'settled child records are no longer reachable from ordinary event observation');
    for (let i = 0; i < 3; i++) {
      const rows = engine.service.claimDeliveries(scope);
      assert.equal(rows.length, 4);
      for (const row of rows) {
        assert.equal(delivered.has(row.deliveryId), false);
        delivered.add(row.deliveryId);
        assert.equal((await engine.confirmReceipt(scope, { deliveryId: row.deliveryId, digest: row.digest,
          contentDigest: row.contentDigest, summaryDigest: row.digest, nativeSessionId: scope.nativeSessionId,
          proof: { sourceIdentity: 'load-file', entryId: 'load-entry' },
        })).state, 'recorded');
      }
    }
    sample('settled-' + batch);
  }
  const first = engine.service.status(scope, { limit: 25 });
  const second = engine.service.status(scope, { cursor: first.cursor, limit: 25 });
  assert.equal(first.tasks.length, 25);
  assert.equal(second.tasks.length, 11);
  assert.equal(delivered.size, 36);
  assert.equal([...signals.values()].flatMap(signal => getEventListeners(signal, 'abort')).length, 0);
  valid = false;
  await engine.service.stopScope(scope);
  assert.equal(createSubagentStore({ dataDir }).readRoot(rootJobId).tasks.length, 36);
  sample('closed');
  console.log('native-subagent-load ' + JSON.stringify({ elapsedMs: Math.round(performance.now() - started), samples }));
});
