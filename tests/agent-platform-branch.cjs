'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { roles } = require('./fixtures/agent-teams.cjs');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { readExecutionBranch, RUNTIME_HISTORY_LIMITS } = require('../server/execution-timeline.js');
const { createDelegations } = require('../server/agent-delegations/index.js');

function grow(entries, count) {
  while (entries.length < count) {
    const id = 'm' + entries.length;
    entries.push({ type: 'message', id, parentId: entries.at(-1)?.id ?? null, timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: id }], timestamp: Date.now() } });
  }
}

test('team and delegation reads keep the same native branch across 4096 → 4097 entries', async t => {
  const entries = [];
  const f = await fixture({ compose({ registry }) {
    registry.executionBranch = (owner, _, onVerifiedPath, options) => readExecutionBranch({
      scope: { kind: 'runtime', owner }, branchEpoch: f.a.branchEpoch, onVerifiedPath, ...options,
      isCurrent: () => true, readState: () => ({ sessionId: owner.sessionId }),
      readEntries: ({ since } = {}) => {
        const index = since === undefined ? -1 : entries.findIndex(e => e.id === since);
        if (since !== undefined && index < 0) return null;
        return { leafId: entries.at(-1).id, entries: entries.slice(index + 1) };
      },
    });
  } });
  t.after(f.close);
  const read = area => f.request(f.a, area, 'read');
  grow(entries, 4096);
  const { scopeKey } = (await read('teams')).result;
  assert.ok(scopeKey);
  grow(entries, 4097);
  for (let i = 0; i < 2; i++) {
    assert.equal((await read('teams')).result?.scopeKey, scopeKey);
    assert.deepEqual((await read('delegations')).result?.items, []);
  }
  grow(entries, RUNTIME_HISTORY_LIMITS.entries + 1);
  assert.equal((await read('teams')).code, 'stale_parent');
});

test('only byte-bounded branch identity reads extend Classic paths and still verify the repeated tree', async () => {
  const entries = [];
  const { bytes, entries: limit } = RUNTIME_HISTORY_LIMITS;
  const scope = { kind: 'classic', bridgeInstance: 'bridge', bridgeRun: 1, workspaceKey: 'ws',
    workspaceGeneration: 1, sessionId: 'native' };
  const options = { pathOnly: true, branchIdentity: true, maxResponseBytes: bytes };
  let captures = 0;
  const read = (overrides, repeat = entries) => readExecutionBranch({
    scope, ...options, ...overrides, isCurrent: () => true, readState: () => ({ sessionId: scope.sessionId }),
    readEntries: query => ({ entries: query ? repeat : entries, leafId: entries.at(-1).id }),
    onVerifiedPath: () => { captures++; },
  });
  const ordinary = { branchIdentity: undefined, maxResponseBytes: undefined };
  grow(entries, 4096);
  assert.equal((await read(ordinary))?.leafId, entries.at(-1).id);
  assert.equal(captures, 1);
  grow(entries, 4097);
  for (const overrides of [ordinary, { branchIdentity: undefined }, { branchIdentity: 1 }, { pathOnly: false },
    { branchIdentity: false, verifyHistoryState: () => true },
    ...[undefined, 0, -1, 1.5, String(bytes), bytes + 1].map(maxResponseBytes => ({ maxResponseBytes }))]) {
    assert.ok(await read(overrides) === null, JSON.stringify(overrides));
  }
  const changed = entries.slice();
  changed[1] = { ...changed[1], parentId: null };
  assert.equal(await read({}, changed), null);
  assert.equal(captures, 1);
  grow(entries, limit);
  assert.equal((await read({ maxResponseBytes: bytes - 1 }, structuredClone(entries)))?.leafId, entries.at(-1).id);
  grow(entries, limit + 1);
  assert.equal(await read({}), null);
  assert.equal(captures, 2);
});

test('native fork, rewind, late completion and restart keep the correct HTTP ledger and team', async t => {
  const stopStarted = Promise.withResolvers(), stopped = Promise.withResolvers();
  let rr, emit, file, leafId, pause, unavailable, ambiguous;
  const entries = [], sent = [], sessionId = 'native-a';
  const f = await fixture({ compose({ dataDir, roots, registry, projectDirectory }) {
    const cwd = roots[0], workspace = { ...projectDirectory(cwd), root: cwd, repoId: 'repo', branch: '' };
    file = path.join(dataDir, 'session.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd }) + '\n');
    rr = createRuntimeRegistry({ dataDir, sharedAdmission: async () => () => true,
      resolveWorkspace: async () => workspace, validateWorkspace: async () => {},
      factory: async (context, publish) => {
        emit = publish;
        return {
          start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
          sessionLocator: () => file, request: () => ({ sessionId }), getState: () => ({ state: 'ready' }),
          executionBranch: (scope, branchEpoch, detailTarget, onVerifiedPath, options) => readExecutionBranch({
            scope, branchEpoch, onVerifiedPath, ...options, isCurrent: context.isCurrent,
            readState: () => ({ sessionId }),
            readEntries: ({ since } = {}) => unavailable ? null : { leafId,
              entries: entries.slice(since ? entries.findIndex(e => e.id === since) + 1 : 0) },
          }),
          abortAndWait() { stopStarted.resolve(); return stopped.promise; },
          send(cmd, { beforeSend }) {
            beforeSend();
            sent.push(cmd);
            if (ambiguous) throw Object.assign(Error('ambiguous'), { code: 'runtime_busy' });
            emit({ type: 'response', command: 'prompt', id: cmd.id, success: true, data: { disposition: 'started' } });
          },
          dispose: async () => {}, cleanupConfirmed: () => true,
        };
      } });
    Object.assign(registry, { historyTarget: rr.historyTarget, workspaceIdentityOf: rr.workspaceIdentityOf });
    return { registry: rr, qualification: { delegation: () => true },
      createDelegations: options => createDelegations({ ...options, dispatch: async () => {
        if (pause) { pause.enter.resolve(); await pause.resume.promise; }
        return { threadId: randomUUID(), turnId: randomUUID(), status: 'completed', text: 'verified' };
      } }) };
  } });
  t.after(async () => { await rr.dispose(); await f.close(); });
  function append(id) {
    const entry = { type: 'message', id, parentId: leafId ?? null, timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: id }], timestamp: Date.now() } };
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
    entries.push(entry);
    leafId = id;
  }
  append('shared'); append('left');
  const { conversationId } = await rr.start({});
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  function record() {
    const owner = rr.getOwner(conversationId);
    return { conversationId, owner, workspace: f.a.workspace, branchEpoch: rr.events(owner).item.execution.branchEpoch };
  }
  async function restart() {
    const prior = record();
    await rr.close(prior.owner);
    await rr.resume(conversationId);
    await tick();
    assert.notEqual(record().owner.runtimeGeneration, prior.owner.runtimeGeneration);
    assert.equal(record().owner.sessionId, sessionId);
    assert.equal(record().branchEpoch, 0);
  }
  const call = (area, method, args) => f.request(record(), area, method, args);
  const act = cmd => call('delegations', 'act', cmd);
  const items = async () => (await call('delegations', 'read')).result.items;
  const team = async () => (await call('teams', 'read')).result;
  const edit = async cmd => (await call('teams', 'act', { ...cmd, revision: (await team()).revision })).result;
  const selection = { files: ['notice.txt'] };
  const { digest } = (await call('material', 'preview', { selection })).result;
  const delegate = () => act({ type: 'delegate', target: 'pi', model: 'offline', prompt: 'review',
    material: { selection, digest }, commandId: randomUUID() });
  const deliver = (row, commandId = randomUUID()) => act({ type: 'deliver', id: row.id, mode: 'manual',
    revision: row.revision, commandId });
  const presetId = (await edit({ type: 'savePreset', name: 'Review', roles: roles.slice(0, 3) })).presets[0].id;
  const start = issue => edit({ type: 'startManual', presetId, issue, excerpt: 'A' });
  const original = await start('left');
  const first = (await delegate()).result.item;
  append('more');
  assert.equal((await items())[0].id, first.id);
  await restart();
  assert.equal((await team()).scopeKey, original.scopeKey);
  assert.equal((await items())[0].id, first.id);
  emit({ type: 'agent_start' });
  const key = randomUUID();
  const busy = (await deliver(first, key)).result.item;
  assert.equal(busy.receipt.state, 'pending');
  assert.equal(busy.receipt.reason, 'runtime_busy');
  emit({ type: 'agent_settled' });
  assert.equal((await deliver(first, key)).result.replayed, true);
  assert.equal(sent.length, 0);
  emit({ type: 'agent_start' });
  const abort = rr.command(record().owner, { type: 'abort' });
  await Promise.race([stopStarted.promise, abort.then(() => assert.fail('missing stop'))]);
  const retryKey = randomUUID();
  let during;
  try {
    await assert.rejects(rr.command(record().owner, { type: 'prompt', message: 'ordinary' }),
      { code: 'stop_in_progress' });
    during = (await deliver(busy, retryKey)).result.item;
    assert.equal(sent.length, 0);
    assert.equal(during.receipt.state, 'pending');
    assert.equal(during.receipt.reason, 'runtime_busy');
  } finally {
    stopped.resolve({ ok: true, evidence: 'fixture-stop' });
    await abort;
  }
  assert.equal((await deliver(busy, retryKey)).result.replayed, true);
  assert.equal(sent.length, 0);
  assert.equal((await deliver(during)).result.item.receipt.state, 'accepted');
  assert.equal(sent.length, 1);
  emit({ type: 'agent_settled' });
  ambiguous = true;
  const uncertain = (await delegate()).result.item;
  assert.equal((await deliver(uncertain)).result.item.receipt.state, 'unknown');
  assert.equal((await deliver(uncertain)).result.replayed, true);
  assert.equal(sent.length, 2);
  ambiguous = false;
  pause = { enter: Promise.withResolvers(), resume: Promise.withResolvers() };
  const late = delegate();
  await Promise.race([pause.enter.promise, late.then(() => assert.fail('missing dispatch'))]);
  const abandoned = (await items()).find(i => i.status === 'dispatching');
  leafId = 'shared';
  emit({ type: 'execution_branch', bridgeRun: 1 });
  pause.resume.resolve();
  assert.equal((await late).code, 'stale_parent');
  assert.deepEqual(await items(), []);
  assert.deepEqual((await team()).runs, []);
  const right = await start('right');
  append('right');
  assert.equal((await team()).scopeKey, right.scopeKey);
  const next = (await delegate()).result.item;
  await restart();
  assert.deepEqual((await team()).runs.map(r => r.issue), ['right']);
  assert.deepEqual((await items()).map(row => row.id), [next.id]);
  assert.equal((await deliver(abandoned)).code, 'not_found');
  unavailable = true;
  assert.equal((await deliver(next)).code, 'stale_parent');
  assert.equal((await call('teams', 'read')).code, 'stale_parent');
  unavailable = false;
  leafId = 'more';
  emit({ type: 'execution_branch', bridgeRun: 1 });
  assert.equal((await team()).scopeKey, original.scopeKey);
  assert.equal((await items()).find(row => row.id === abandoned.id).members[0].text, 'verified');
  assert.equal((await deliver(next)).code, 'not_found');
  assert.equal(sent.length, 2);
});
