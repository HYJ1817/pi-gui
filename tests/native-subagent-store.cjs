const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
let assertions = 0;
const a = new Proxy(assert, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => { const result = target[key](...args); assertions++; return result; };
} });
const modules = Promise.all([import('../server/subagents/store.js'), import('../server/subagents/protocol.js')]);
const anchor = () => ({ kind: 'classic', nativeSessionId: 'native-fixture', branchId: 'b12', turnId: 'c34' });
const digest = value => createHash('sha256').update(value).digest('hex');
const bad = (fn, code) => a.throws(fn, error => error.code === code && error.message === code);
const fixtures = new Set();
async function fixture(t, options = {}) {
  const [{ createSubagentStore }] = await modules;
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-native-store-')); fixtures.add(world);
  const dataDir = path.join(world, 'data'); fs.mkdirSync(dataDir, { mode: 0o700 });
  const store = createSubagentStore({ dataDir, ...options });
  const root = store.createRoot({ parentAnchor: anchor() });
  t.after(() => { fs.rmSync(world, { recursive: true, force: true }); fixtures.delete(world); });
  return { world, dataDir, store, root, file: path.join(dataDir, 'subagent-tasks', `${root.rootJobId}.json`), directory: path.join(dataDir, 'subagent-tasks') };
}
const intent = (key = 'k', extra = {}) => ({ requestKey: `native:branch:tool:${key}`, requestDigest: digest(key), access: 'read', isolation: 'shared',
  name: `task ${key}`, task: `Read fixture ${key}`, requestedModel: { provider: 'fixture', modelId: 'test/model', thinkingLevel: 'high' },
  executionPolicy: { version: 1, leaf: true, builtinTools: ['read', 'ls', 'find', 'grep'] }, ...extra });
function add(f, key = 'k', extra = {}) {
  return f.store.acceptIntents(f.root.rootJobId, f.store.readRoot(f.root.rootJobId).revision, [intent(key, extra)]);
}
function update(f, mutator) {
  return f.store.transact(f.root.rootJobId, f.store.readRoot(f.root.rootJobId).revision, mutator);
}
function complete(f, index = 0) {
  update(f, root => { root.tasks[index].state = 'preparing'; });
  update(f, root => { root.tasks[index].state = 'starting'; });
  return update(f, root => {
    const task = root.tasks[index]; task.state = 'completed'; task.result = { summary: 'done', detailRef: 'detail_ref', truncated: false };
    root.deliveries.push({ version: 1, deliveryId: `${task.taskId}:${digest('done')}`, taskId: task.taskId, state: 'pending', revision: 1, contentDigest: digest('done') });
  });
}
after(() => {
  for (const world of fixtures) fs.rmSync(world, { recursive: true, force: true });
  console.log(`native-subagent-store: ${assertions} assertions passed`);
});

test('中文 TEMP data directory creates private ledger and remains readable after reopening', async t => {
  const [{ createSubagentStore }] = await modules;
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-store-中文-'));
  t.after(() => fs.rmSync(world, { recursive: true, force: true }));
  const dataDir = path.join(world, '任务 数据'); fs.mkdirSync(dataDir, { mode: 0o700 });
  const store = createSubagentStore({ dataDir });
  const root = store.createRoot({ parentAnchor: anchor() });
  a.equal(root.version, 1);
  a.deepEqual(createSubagentStore({ dataDir }).readRoot(root.rootJobId), root);
  a.equal(fs.readdirSync(path.join(dataDir, 'subagent-tasks')).length, 1);
});
test('pre-existing unproved ledger directory is verified, never silently reinitialized', async t => {
  const [{ createSubagentStore }] = await modules;
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-store-unproved-'));
  t.after(() => fs.rmSync(world, { recursive: true, force: true }));
  const directory = path.join(world, 'subagent-tasks'); fs.mkdirSync(directory);
  const calls = [];
  const store = createSubagentStore({ dataDir: world, privacyCheck: (file, options) => { calls.push(options); return false; } });
  bad(() => store.createRoot({ parentAnchor: anchor() }), 'subagent_storage_private_unavailable');
  a.equal(calls.length, 1); a.equal(calls[0].directory, true); a.equal(calls[0].initialize, false);
  a.deepEqual(fs.readdirSync(directory), []);
});

test('per-root UUID files durably contain private intents before any execution', async t => {
  const f = await fixture(t);
  a.equal(f.root.revision, 1); a.equal(fs.existsSync(f.file), true);
  const accepted = add(f);
  a.equal(accepted.root.revision, 2); a.equal(accepted.tasks.length, 1); a.equal(accepted.replayed, false);
  const task = accepted.tasks[0];
  a.equal(task.taskId[14], '8'); a.equal(task.state, 'queued'); a.equal(task.cleanup, 'not_started');
  a.equal(task.childConversationId, null); a.equal(task.result, null); a.equal(task.actualModel, null);
  const [{ createSubagentStore }] = await modules;
  const reload = createSubagentStore({ dataDir: f.dataDir }).readRoot(f.root.rootJobId);
  a.deepEqual(reload, accepted.root); a.equal(reload.tasks[0].requestedModel.thinkingLevel, 'high');
  a.equal(fs.readdirSync(f.directory).filter(name => name.endsWith('.json')).length, 1);
});
test('max thinking survives restart while the version-1 file stays legacy-readable', async t => {
  const f = await fixture(t);
  const accepted = add(f, 'max', { requestedModel: { provider: 'fixture', modelId: 'test/model', thinkingLevel: 'max' } });
  assert.equal(accepted.tasks[0].requestedModel.thinkingLevel, 'max');
  assert.equal(f.store.readRoot(f.root.rootJobId).tasks[0].requestedModel.thinkingLevel, 'max');
  update(f, root => { root.tasks[0].actualModel = { ...root.tasks[0].requestedModel }; });
  const disk = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  assert.equal(Object.hasOwn(disk.tasks[0].requestedModel, 'thinkingLevel'), false);
  const reopened = (await import('../server/subagents/store.js')).createSubagentStore({ dataDir: f.dataDir });
  const restored = reopened.readRoot(f.root.rootJobId).tasks[0];
  assert.equal(restored.requestedModel.thinkingLevel, 'max');
  assert.equal(restored.actualModel.thinkingLevel, 'max');
  assert.equal(reopened.listRoots()[0].tasks[0].requestedModel.thinkingLevel, 'max');
});
test('same key/digest replays one identity even after mutable execution state changes', async t => {
  const f = await fixture(t), first = add(f);
  const conversationId = randomUUID();
  update(f, root => { const task = root.tasks[0]; task.state = 'preparing'; task.childConversationId = conversationId; task.workspaceRef = { id: randomUUID(), epoch: 'epoch-1' }; });
  const before = fs.readFileSync(f.file), current = f.store.readRoot(f.root.rootJobId);
  const replay = f.store.acceptIntents(f.root.rootJobId, current.revision, [intent()]);
  a.equal(replay.replayed, true); a.equal(replay.tasks[0].taskId, first.tasks[0].taskId);
  a.equal(replay.tasks[0].childConversationId, conversationId); a.equal(replay.root.revision, current.revision);
  a.deepEqual(fs.readFileSync(f.file), before);
});
test('changed digest or changed immutable payload rejects complete batch without adding the earlier item', async t => {
  const f = await fixture(t); add(f);
  const before = fs.readFileSync(f.file), revision = f.store.readRoot(f.root.rootJobId).revision;
  bad(() => f.store.acceptIntents(f.root.rootJobId, revision, [intent('new'), intent('k', { requestDigest: digest('changed') })]), 'subagent_idempotency_conflict');
  bad(() => f.store.acceptIntents(f.root.rootJobId, revision, [intent('k', { task: 'changed even though digest reused' })]), 'subagent_idempotency_conflict');
  a.deepEqual(fs.readFileSync(f.file), before); a.equal(f.store.readRoot(f.root.rootJobId).tasks.length, 1);
});
test('late invalid intent and duplicate task IDs cannot create partial intent batches', async t => {
  const f = await fixture(t), before = fs.readFileSync(f.file);
  bad(() => f.store.acceptIntents(f.root.rootJobId, 1, [intent('first'), intent('bad', { env: 'PRIVATE_MARKER' })]), 'subagent_invalid_intent');
  a.deepEqual(fs.readFileSync(f.file), before);
  const [, { createTaskId }] = await modules;
  const id = createTaskId();
  bad(() => f.store.acceptIntents(f.root.rootJobId, 1, [intent('a', { taskId: id }), intent('b', { taskId: id })]), 'subagent_storage_corrupt');
  a.deepEqual(fs.readFileSync(f.file), before);
  bad(() => f.store.acceptIntents(f.root.rootJobId, 1, [intent('v4', { taskId: randomUUID() })]), 'subagent_invalid_intent');
  bad(() => f.store.acceptIntents(f.root.rootJobId, 1, [intent('running', { state: 'running' })]), 'subagent_invalid_intent');
});
test('CAS spans store instances; no-op has no revision or disk mutation', async t => {
  const f = await fixture(t); add(f);
  const [{ createSubagentStore }] = await modules;
  const other = createSubagentStore({ dataDir: f.dataDir });
  const current = other.readRoot(f.root.rootJobId), before = fs.readFileSync(f.file);
  const noOp = other.transact(f.root.rootJobId, current.revision, () => {});
  a.equal(noOp.revision, current.revision); a.deepEqual(fs.readFileSync(f.file), before);
  const next = update(f, root => { root.tasks[0].state = 'preparing'; });
  a.equal(next.revision, current.revision + 1); a.equal(next.tasks[0].revision, current.tasks[0].revision + 1);
  bad(() => other.transact(f.root.rootJobId, current.revision, root => { root.closed = true; }), 'subagent_conflict');
  a.equal(other.readRoot(f.root.rootJobId).closed, false);
});
test('task plus terminal outbox are one commit; success without outbox is rejected', async t => {
  const f = await fixture(t); add(f);
  update(f, root => { root.tasks[0].state = 'preparing'; });
  update(f, root => { root.tasks[0].state = 'starting'; });
  const before = fs.readFileSync(f.file);
  bad(() => update(f, root => { root.tasks[0].state = 'completed'; root.tasks[0].result = { summary: 'done', detailRef: null, truncated: false }; }), 'subagent_outbox_required');
  a.deepEqual(fs.readFileSync(f.file), before);
  const next = update(f, root => {
    const task = root.tasks[0]; task.state = 'completed'; task.result = { summary: 'done', detailRef: null, truncated: false };
    root.deliveries.push({ taskId: task.taskId, deliveryId: `${task.taskId}:${digest('done')}`, state: 'pending', contentDigest: digest('done') });
  });
  a.equal(next.tasks[0].state, 'completed'); a.equal(next.deliveries[0].state, 'pending');
  a.equal(next.deliveries[0].revision, 1); a.equal(next.deliveries[0].contentDigest, digest('done'));
  a.deepEqual(JSON.parse(fs.readFileSync(f.file)), next);
});
test('terminal state, result, executionPolicy and identity cannot be upgraded or rewritten', async t => {
  const f = await fixture(t); add(f); complete(f);
  const before = fs.readFileSync(f.file);
  bad(() => update(f, root => { root.tasks[0].state = 'running'; }), 'subagent_terminal');
  bad(() => update(f, root => { root.tasks[0].result.summary = 'changed'; }), 'subagent_invalid_transaction');
  bad(() => update(f, root => { root.tasks[0].executionPolicy.builtinTools.push('bash'); }), 'subagent_invalid_transaction');
  bad(() => update(f, root => { root.tasks[0].parentAnchor.branchId = 'other'; }), 'subagent_invalid_transaction');
  bad(() => update(f, root => { root.tasks[0].requestedModel.thinkingLevel = 'off'; }), 'subagent_invalid_transaction');
  a.deepEqual(fs.readFileSync(f.file), before);
});
test('delivery_unknown never returns to pending; recorded and disposed are monotonic', async t => {
  const f = await fixture(t); add(f); complete(f);
  let next = update(f, root => { root.deliveries[0].state = 'inflight'; });
  a.equal(next.deliveries[0].revision, 2);
  next = update(f, root => { root.deliveries[0].state = 'delivery_unknown'; });
  a.equal(next.deliveries[0].state, 'delivery_unknown');
  bad(() => update(f, root => { root.deliveries[0].state = 'pending'; }), 'subagent_delivery_terminal');
  bad(() => update(f, root => { root.deliveries[0].state = 'inflight'; }), 'subagent_delivery_terminal');
  next = update(f, root => { root.deliveries[0].state = 'recorded'; });
  a.equal(next.deliveries[0].state, 'recorded', 'backend reconciliation can commit later native-record proof');
  bad(() => update(f, root => { root.deliveries[0].state = 'pending'; }), 'subagent_delivery_terminal');
  bad(() => update(f, root => { root.deliveries[0].state = 'disposed'; }), 'subagent_delivery_terminal');
  const other = await fixture(t); add(other); complete(other);
  update(other, root => { root.deliveries[0].state = 'disposed'; });
  bad(() => update(other, root => { root.deliveries[0].state = 'inflight'; }), 'subagent_delivery_terminal');
});
test('closed root stays closed, blocks new intent/wake and permits cancel/cleanup settlement', async t => {
  const f = await fixture(t); add(f);
  const closed = f.store.closeRoot(f.root.rootJobId, f.store.readRoot(f.root.rootJobId).revision);
  a.equal(closed.closed, true);
  bad(() => update(f, root => { root.closed = false; }), 'subagent_invalid_transaction');
  bad(() => f.store.acceptIntents(f.root.rootJobId, closed.revision, [intent('new')]), 'subagent_root_closed');
  const cancelled = update(f, root => { root.tasks[0].state = 'cancelled'; root.tasks[0].cleanup = 'confirmed'; });
  a.equal(cancelled.tasks[0].state, 'cancelled'); a.equal(cancelled.tasks[0].cleanup, 'confirmed');
  bad(() => update(f, root => { root.deliveries.push({ taskId: root.tasks[0].taskId, deliveryId: 'new-wake', contentDigest: digest('wake'), state: 'pending' }); }), 'subagent_root_closed');
});
test('close disposes pending wake and keeps completed result and unknown cleanup', async t => {
  const f = await fixture(t); add(f); complete(f);
  update(f, root => { root.tasks[0].cleanup = 'unknown'; });
  const current = f.store.readRoot(f.root.rootJobId), closed = f.store.closeRoot(f.root.rootJobId, current.revision);
  a.equal(closed.deliveries[0].state, 'disposed'); a.equal(closed.tasks[0].result.summary, 'done');
  a.equal(closed.tasks[0].cleanup, 'unknown'); a.equal(closed.tasks[0].state, 'completed');
  a.equal(f.store.closeRoot(f.root.rootJobId, closed.revision).revision, closed.revision);
});
test('unknown cleanup cannot falsely become cancelled; confirmed cleanup never regresses', async t => {
  const f = await fixture(t); add(f);
  update(f, root => { root.tasks[0].state = 'preparing'; root.tasks[0].childConversationId = randomUUID(); root.tasks[0].cleanup = 'unknown'; });
  update(f, root => { root.tasks[0].state = 'cancelling'; });
  bad(() => update(f, root => { root.tasks[0].state = 'cancelled'; }), 'subagent_storage_corrupt');
  a.equal(f.store.readRoot(f.root.rootJobId).tasks[0].state, 'cancelling');
  update(f, root => { root.tasks[0].cleanup = 'confirmed'; root.tasks[0].state = 'cancelled'; });
  bad(() => update(f, root => { root.tasks[0].cleanup = 'pending'; }), 'subagent_invalid_transaction');
});
test('no task count cap: 300 intents and multiple batches survive restart', async t => {
  const f = await fixture(t);
  const many = Array.from({ length: 300 }, (_, i) => intent(`task-${i}`));
  const accepted = f.store.acceptIntents(f.root.rootJobId, 1, many);
  a.equal(accepted.tasks.length, 300); a.equal(new Set(accepted.tasks.map(task => task.taskId)).size, 300);
  a.equal(accepted.tasks.every(task => task.taskId[14] === '8'), true);
  const next = f.store.acceptIntents(f.root.rootJobId, accepted.root.revision, [intent('301')]);
  a.equal(next.root.tasks.length, 301);
  const [{ createSubagentStore }] = await modules;
  a.equal(createSubagentStore({ dataDir: f.dataDir }).listRoots()[0].tasks.length, 301);
  const before = fs.readFileSync(f.file);
  bad(() => f.store.acceptIntents(f.root.rootJobId, next.root.revision, [intent('huge', { task: '汉'.repeat(24000) })]), 'subagent_input_too_large');
  a.deepEqual(fs.readFileSync(f.file), before);
});
test('workspace references match real ordinary project digests as well as managed worktree UUIDs', async t => {
  const f = await fixture(t); add(f);
  const projectId = `project-${digest('registered-project')}`;
  const next = update(f, root => { root.tasks[0].state = 'preparing'; root.tasks[0].workspaceRef = { id: projectId, epoch: digest('workspace-identity') }; });
  a.equal(next.tasks[0].workspaceRef.id, projectId);
  a.equal(f.store.readRoot(f.root.rootJobId).tasks[0].workspaceRef.id, projectId);
  const other = await fixture(t); add(other);
  bad(() => update(other, root => { root.tasks[0].workspaceRef = { id: '../outside', epoch: 'epoch-1' }; }), 'subagent_storage_corrupt');
  a.equal(other.store.readRoot(other.root.rootJobId).tasks[0].workspaceRef, null);
});
test('launch failure can settle failed after confirmed cancellation without reopening terminal state', async t => {
  const f = await fixture(t); add(f);
  update(f, root => { root.tasks[0].state = 'preparing'; });
  update(f, root => { root.tasks[0].state = 'starting'; root.tasks[0].cleanup = 'pending'; });
  update(f, root => { root.tasks[0].state = 'cancelling'; });
  const next = update(f, root => { root.tasks[0].state = 'failed'; root.tasks[0].cleanup = 'confirmed'; root.tasks[0].errorCode = 'child_model_mismatch'; });
  a.equal(next.tasks[0].state, 'failed'); a.equal(next.tasks[0].cleanup, 'confirmed');
  bad(() => update(f, root => { root.tasks[0].state = 'running'; }), 'subagent_terminal');
});
test('corrupt JSON and future schema remain byte-for-byte preserved on read and writes', async t => {
  for (const [value, code] of [['{broken', 'subagent_storage_corrupt'], [JSON.stringify({ version: 99 }), 'subagent_storage_schema_unsupported']]) {
    const f = await fixture(t); fs.writeFileSync(f.file, value);
    bad(() => f.store.readRoot(f.root.rootJobId), code);
    bad(() => f.store.createRoot({ rootJobId: f.root.rootJobId, parentAnchor: anchor() }), code);
    bad(() => f.store.acceptIntents(f.root.rootJobId, 1, [intent()]), code);
    a.equal(fs.readFileSync(f.file, 'utf8'), value);
  }
});
test('unknown fields, invalid UTF-8 and missing seen root never become a blank rewrite', async t => {
  const f = await fixture(t), original = fs.readFileSync(f.file);
  const value = JSON.parse(original); value.token = 'PRIVATE_MARKER'; fs.writeFileSync(f.file, JSON.stringify(value));
  bad(() => f.store.readRoot(f.root.rootJobId), 'subagent_storage_corrupt');
  fs.writeFileSync(f.file, Buffer.from([0xc3, 0x28]));
  bad(() => f.store.readRoot(f.root.rootJobId), 'subagent_storage_corrupt');
  fs.writeFileSync(f.file, original); f.store.readRoot(f.root.rootJobId); fs.unlinkSync(f.file);
  bad(() => f.store.createRoot({ rootJobId: f.root.rootJobId, parentAnchor: anchor() }), 'subagent_storage_corrupt');
  a.equal(fs.existsSync(f.file), false);
});
test('older missing executionPolicy reads as null, stays non-executable and cannot gain policy', async t => {
  const f = await fixture(t); add(f);
  const value = JSON.parse(fs.readFileSync(f.file)); delete value.tasks[0].executionPolicy;
  // Legacy UUIDv4 metadata is readable, not accepted as a new native identity.
  value.tasks[0].taskId = randomUUID(); fs.writeFileSync(f.file, JSON.stringify(value));
  a.equal(f.store.readRoot(f.root.rootJobId).tasks[0].executionPolicy, null);
  bad(() => update(f, root => { root.tasks[0].executionPolicy = { version: 1, leaf: true, builtinTools: ['read'] }; }), 'subagent_invalid_transaction');
});
test('leftover root lock is preserved, blocks that writer but not another root', async t => {
  const f = await fixture(t), lock = path.join(f.directory, `.writer-${f.root.rootJobId}.lock`);
  fs.writeFileSync(lock, 'abandoned', { mode: 0o600 });
  bad(() => add(f), 'subagent_storage_busy'); a.equal(fs.readFileSync(lock, 'utf8'), 'abandoned');
  const second = f.store.createRoot({ parentAnchor: anchor() });
  a.notEqual(second.rootJobId, f.root.rootJobId); a.equal(f.store.listRoots().length, 2);
});
test('hardlink and directory file replacements are refused without altering the linked target', async t => {
  const f = await fixture(t), outside = path.join(f.world, 'outside.json'), original = fs.readFileSync(f.file);
  fs.renameSync(f.file, outside); fs.linkSync(outside, f.file);
  bad(() => f.store.readRoot(f.root.rootJobId), 'subagent_storage_unsafe');
  bad(() => add(f), 'subagent_storage_unsafe'); a.deepEqual(fs.readFileSync(outside), original);
  fs.unlinkSync(f.file); fs.mkdirSync(f.file);
  bad(() => f.store.readRoot(f.root.rootJobId), 'subagent_storage_unsafe');
});
test('root directory junction or directory replacement is refused before writing outside', async t => {
  const f = await fixture(t), original = fs.readFileSync(f.file), moved = `${f.directory}-old`, outside = path.join(f.world, 'outside');
  fs.mkdirSync(outside, { mode: 0o700 }); fs.renameSync(f.directory, moved);
  fs.symlinkSync(outside, f.directory, process.platform === 'win32' ? 'junction' : 'dir');
  bad(() => f.store.readRoot(f.root.rootJobId), 'subagent_storage_unsafe');
  bad(() => f.store.createRoot({ parentAnchor: anchor() }), 'subagent_storage_unsafe');
  a.equal(fs.readdirSync(outside).length, 0); a.deepEqual(fs.readFileSync(path.join(moved, path.basename(f.file))), original);
});
test('data roots inside protected project and unknown privacy fail closed', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t), before = fs.readFileSync(f.file);
  const blocked = createSubagentStore({ dataDir: f.dataDir, protectedRoots: () => [f.world] });
  bad(() => blocked.readRoot(f.root.rootJobId), 'subagent_storage_inside_project');
  const privateUnknown = createSubagentStore({ dataDir: f.dataDir, privacyCheck: () => null });
  bad(() => privateUnknown.readRoot(f.root.rootJobId), 'subagent_storage_private_unavailable');
  a.deepEqual(fs.readFileSync(f.file), before);
});
test('disk-full, flush and rename faults keep previous commit; errors never leak raw paths/messages', async t => {
  const [{ createSubagentStore }] = await modules;
  for (const operation of ['writeFileSync', 'fsyncSync', 'renameSync']) {
    const f = await fixture(t), before = fs.readFileSync(f.file);
    const io = new Proxy(fs, { get(target, key) {
      if (key === operation) return () => { throw Object.assign(new Error('PRIVATE_MARKER /raw/path'), { code: operation === 'writeFileSync' ? 'ENOSPC' : 'EACCES' }); };
      return target[key];
    } });
    const faulted = createSubagentStore({ dataDir: f.dataDir, io });
    bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_write_failed');
    a.deepEqual(fs.readFileSync(f.file), before);
    a.equal(fs.readdirSync(f.directory).some(name => name.endsWith('.tmp') || name.endsWith('.lock')), false);
  }
});
test('a restored current snapshot permits exactly one publication even when NTFS reuses creation time', async t => {
  const f = await fixture(t);
  const backup = path.join(f.world, 'backup');
  fs.renameSync(f.file, backup);
  fs.copyFileSync(backup, f.file);
  a.equal(f.store.readRoot(f.root.rootJobId).revision, 1);
  add(f);
  const next = f.store.readRoot(f.root.rootJobId);
  a.equal(next.revision, 2);
  a.equal(next.tasks.length, 1);
  a.deepEqual(fs.readdirSync(f.directory), [path.basename(f.file)]);
});
test('a different target after publication is rejected even with identical bytes', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t);
  const io = new Proxy(fs, { get(target, key) {
    if (key === 'renameSync') return (from, to) => {
      fs.renameSync(from, to);
      const saved = path.join(f.world, 'saved');
      fs.renameSync(to, saved);
      fs.copyFileSync(saved, to);
    };
    return target[key];
  } });
  const faulted = createSubagentStore({ dataDir: f.dataDir, io });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.equal(f.store.readRoot(f.root.rootJobId).revision, 2);
});
test('publication failure keeps its cause and cleans the temp even when close also fails', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t), before = fs.readFileSync(f.file);
  let failed = false, doubleFault = false;
  const io = new Proxy(fs, { get(target, key) {
    if (key === 'renameSync') return () => {
      failed = true;
      throw Object.assign(Error('subagent_storage_unsafe'), { code: 'subagent_storage_unsafe' });
    };
    if (key === 'closeSync') return fd => {
      fs.closeSync(fd);
      if (failed) {
        doubleFault = true;
        throw Object.assign(Error('close failed'), { code: 'EIO' });
      }
    };
    return target[key];
  } });
  const faulted = createSubagentStore({ dataDir: f.dataDir, io });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.equal(failed, true);
  a.equal(doubleFault, process.platform === 'win32');
  a.deepEqual(fs.readdirSync(f.directory), [path.basename(f.file)]);
  a.deepEqual(fs.readFileSync(f.file), before);
  add(f);
  a.equal(f.store.readRoot(f.root.rootJobId).revision, 2);
});
test('temp content tampering after flush cannot replace a valid root', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t), before = fs.readFileSync(f.file);
  const faulted = createSubagentStore({ dataDir: f.dataDir, checkpoint(phase) {
    if (phase === 'temp-flushed') {
      const temp = fs.readdirSync(f.directory).find(name => name.endsWith('.tmp'));
      const file = path.join(f.directory, temp), bytes = fs.readFileSync(file); bytes[0] = 0x20; fs.writeFileSync(file, bytes);
    }
  } });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.deepEqual(fs.readFileSync(f.file), before);
});
test('directory replacement after flush cannot publish intent into replacement or erase evidence', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t), before = fs.readFileSync(f.file), old = `${f.directory}-saved`;
  const faulted = createSubagentStore({ dataDir: f.dataDir, checkpoint(phase) {
    if (phase === 'temp-flushed') { fs.renameSync(f.directory, old); fs.mkdirSync(f.directory, { mode: 0o700 }); }
  } });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.deepEqual(fs.readFileSync(path.join(old, path.basename(f.file))), before);
  a.equal(fs.readdirSync(f.directory).length, 0);
  a.equal(fs.readdirSync(old).some(name => name.endsWith('.tmp')), true);
});
test('replacement writer lock after flush is preserved, not mistaken for our authority', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t), before = fs.readFileSync(f.file), lock = path.join(f.directory, `.writer-${f.root.rootJobId}.lock`);
  const faulted = createSubagentStore({ dataDir: f.dataDir, checkpoint(phase) {
    if (phase === 'temp-flushed') { fs.renameSync(lock, `${lock}-saved`); fs.writeFileSync(lock, 'replacement-owner', { mode: 0o600 }); }
  } });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.deepEqual(fs.readFileSync(f.file), before);
  a.equal(fs.readFileSync(lock, 'utf8'), 'replacement-owner');
});
test('distinct file IDs still fence replacement locks when Number stats collide', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t, { privacyCheck: () => true });
  const lock = path.join(f.directory, `.writer-${f.root.rootJobId}.lock`);
  const before = fs.readFileSync(f.file);
  // NTFS file references can exceed Number.MAX_SAFE_INTEGER. Simulate two
  // adjacent references with the same rounded birth time on any filesystem.
  const read = method => (file, options) => {
    const stat = fs[method](file, options);
    if (!options?.bigint && stat.isFile()) {
      stat.ino = Number(2n ** 60n + BigInt(stat.ino % 2));
      stat.birthtimeMs = 1;
    }
    return stat;
  };
  const io = { ...fs, lstatSync: read('lstatSync'), fstatSync: read('fstatSync') };
  const store = createSubagentStore({ dataDir: f.dataDir, io, privacyCheck: () => true, checkpoint(phase) {
    if (phase === 'temp-flushed') {
      fs.renameSync(lock, lock + '-saved');
      fs.writeFileSync(lock, '', { mode: 0o600 });
    }
  } });
  bad(() => store.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_storage_unsafe');
  a.deepEqual(fs.readFileSync(f.file), before);
  a.equal(fs.existsSync(lock), true);
});
test('same-revision external rewrite after flush conflicts instead of overwriting latest bytes', async t => {
  const [{ createSubagentStore }] = await modules;
  const f = await fixture(t);
  let changed;
  const faulted = createSubagentStore({ dataDir: f.dataDir, checkpoint(phase) {
    if (phase === 'temp-flushed') { const root = JSON.parse(fs.readFileSync(f.file)); root.closed = true; changed = JSON.stringify(root); fs.writeFileSync(f.file, changed); }
  } });
  bad(() => faulted.acceptIntents(f.root.rootJobId, 1, [intent()]), 'subagent_conflict');
  a.equal(fs.readFileSync(f.file, 'utf8'), changed);
  a.equal(f.store.readRoot(f.root.rootJobId).tasks.length, 0);
});
test('delivery summary bytes are not rederived, and recorded cannot become an unrecorded retry', async t => {
  const f = await fixture(t); add(f); complete(f);
  const original = f.store.readRoot(f.root.rootJobId);
  update(f, root => { root.deliveries[0].state = 'recorded'; });
  const read = f.store.readRoot(f.root.rootJobId);
  a.equal(read.tasks[0].result.summary, original.tasks[0].result.summary);
  a.equal(read.deliveries[0].contentDigest, original.deliveries[0].contentDigest);
  bad(() => update(f, root => { root.deliveries[0].state = 'pending'; }), 'subagent_delivery_terminal');
  bad(() => update(f, root => { root.deliveries[0].state = 'inflight'; }), 'subagent_delivery_terminal');
  bad(() => update(f, root => { root.deliveries[0].contentDigest = digest('different summary'); }), 'subagent_delivery_terminal');
});
test('async transaction callbacks are rejected before invocation', async t => {
  const f = await fixture(t); let ran = false;
  bad(() => f.store.transact(f.root.rootJobId, 1, async () => { ran = true; }), 'subagent_invalid_transaction');
  a.equal(ran, false); a.equal(f.store.readRoot(f.root.rootJobId).revision, 1);
});
