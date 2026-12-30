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
const { createStoreDisk } = require('../server/subagents/store-fs.js');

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

for (const history of ['changing', 'oversized']) {
  test(`P2 HTTP stops only the bound batch with ${history} native history`, { timeout: 15000 }, async t => {
    const entries = [], held = new Map(), requests = [];
    let unavailable = false, historyReads = 0;
    grow(entries, 1);
    const f = await fixture({ compose({ registry }) {
      registry.executionBranch = (owner, _, onVerifiedPath, options) => readExecutionBranch({
        scope: { kind: 'runtime', owner }, branchEpoch: owner.sessionId === 's-A' ? f.a.branchEpoch : f.b.branchEpoch,
        ...options, onVerifiedPath, isCurrent: () => true, readState: () => ({ sessionId: owner.sessionId }),
        readEntries: ({ since } = {}) => {
          historyReads++;
          if (unavailable && history === 'changing' && since) grow(entries, entries.length + 1);
          const index = since ? entries.findIndex(e => e.id === since) : -1;
          return { leafId: entries.at(-1).id, entries: entries.slice(index + 1) };
        },
      });
      return { qualification: { delegation: () => true },
        // Keep the on-disk ledger. Windows ACL checks have their own TEMP tests.
        createStoreDisk: options => createStoreDisk({ ...options, privacyCheck: () => true }),
        createDelegations: options => createDelegations({ ...options, dispatch: (_, { prompt }, { signal }) => {
          const entry = held.get(prompt);
          entry.started.resolve(signal);
          signal.addEventListener('abort', () => entry.done.reject(Object.assign(Error('stopped'), { code: 'stopped' })), { once: true });
          return entry.done.promise;
        } }) };
    } });
    t.after(async () => {
      for (const { done } of held.values()) done.resolve({ threadId: randomUUID(), turnId: randomUUID(), status: 'completed', text: 'fixture' });
      await Promise.allSettled(requests);
      await f.close();
    });
    const act = (record, cmd) => f.request(record, 'delegations', 'act', cmd);
    const read = record => f.request(record, 'delegations', 'read');
    const active = (record, params) => f.request(record, 'delegations', 'activeStops', params);
    const stopActive = (record, params) => f.request(record, 'delegations', 'stopActive', params);
    async function start(record, key, count = 1) {
      const selection = { files: ['notice.txt'] };
      const { digest } = (await f.request(record, 'material', 'preview', { selection })).result;
      const members = Array.from({ length: count }, (_, i) => ({ target: 'pi', model: 'offline', prompt: key + '-' + i }));
      const controls = members.map(({ prompt }) => {
        const entry = { started: Promise.withResolvers(), done: Promise.withResolvers() };
        held.set(prompt, entry);
        return entry;
      });
      const request = act(record, { type: 'delegate', commandId: key, members, material: { selection, digest } });
      requests.push(request);
      const signals = await Promise.race([Promise.all(controls.map(c => c.started.promise)),
        request.then(result => assert.fail('dispatch did not stay in flight: ' + JSON.stringify(result)))]);
      const row = (await read(record)).result.items.find(item => item.commandId === key);
      assert.equal(row.status, 'dispatching');
      return { row, request, signals };
    }
    const target = await start(f.a, 'target', 2);
    const sibling = await start(f.a, 'sibling');
    const foreign = await start(f.b, 'foreign');
    const stop = { type: 'stop', id: target.row.id, revision: target.row.revision, commandId: 'stop-target' };
    assert.equal((await act(f.b, stop)).code, 'not_found');
    assert.equal((await act(f.a, { ...stop, id: foreign.row.id })).code, 'not_found');
    assert.equal((await act({ ...f.a, branchEpoch: f.a.branchEpoch + 1 }, stop)).code, 'stale_parent');

    const owner = f.a.owner;
    f.a.owner = { ...owner, runtimeGeneration: 'two' };
    assert.equal((await act(f.a, stop)).code, 'stale_parent');
    assert.ok(target.signals.every(signal => !signal.aborted));
    const reopened = (await read(f.a)).result.items.find(item => item.id === target.row.id);
    assert.equal(reopened.stopRequested, false);
    assert.equal(reopened.revision, target.row.revision);
    assert.equal(reopened.status, 'unknown');
    assert.deepEqual(reopened.members.map(member => member.reason), ['dispatch_unconfirmed', 'dispatch_unconfirmed']);
    f.a.owner = owner;
    assert.equal((await read(f.a)).result.items.find(item => item.id === target.row.id).status, 'dispatching');

    unavailable = true;
    if (history === 'oversized') grow(entries, RUNTIME_HISTORY_LIMITS.entries + 1);
    assert.equal((await read(f.a)).code, 'stale_parent');
    assert.equal((await act(f.a, { ...stop, type: 'deliver', mode: 'manual' })).code, 'stale_parent');
    assert.equal((await f.request(f.a, 'teams', 'read')).code, 'stale_parent');
    assert.equal((await act(f.b, stop)).code, 'stale_parent');
    const beforeList = historyReads;
    const ids = { id: target.row.id, commandId: stop.commandId };
    assert.deepEqual((await active(f.a)).result, { items: [{ id: target.row.id }, { id: sibling.row.id }] });
    assert.deepEqual((await active(f.b)).result, { items: [{ id: foreign.row.id }] });
    assert.equal((await active(f.a, { id: foreign.row.id })).code, 'invalid_request');
    assert.equal((await stopActive(f.b, ids)).code, 'not_found');
    assert.equal((await stopActive(f.a, { ...ids, mode: 'manual' })).code, 'invalid_request');
    assert.equal(historyReads, beforeList);
    const epoch = f.a.branchEpoch;
    assert.equal((await active({ ...f.a, branchEpoch: epoch + 1 })).code, 'stale_parent');
    f.a.branchEpoch++;
    assert.deepEqual((await active(f.a)).result, { items: [] });
    assert.equal((await stopActive(f.a, ids)).code, 'not_found');
    assert.equal((await act(f.a, stop)).code, 'stale_parent');
    f.a.branchEpoch = epoch;
    f.a.owner = { ...owner, runtimeGeneration: 'two' };
    assert.deepEqual((await active(f.a)).result, { items: [] });
    assert.equal((await stopActive(f.a, ids)).code, 'not_found');
    assert.equal((await act(f.a, stop)).code, 'stale_parent');
    f.a.owner = owner;
    assert.ok(target.signals.every(signal => !signal.aborted));

    const beforeStop = historyReads;
    const wrongRevision = await act(f.a, { ...stop, revision: stop.revision + 1 });
    assert.ok(target.signals.every(signal => !signal.aborted));
    const stopped = await stopActive(f.a, ids);
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(wrongRevision.code, 'conflict');
    assert.equal(historyReads, beforeStop);
    assert.deepEqual(stopped.result, { ok: true, id: ids.id });
    assert.ok(target.signals.every(signal => signal.aborted));
    assert.deepEqual((await active(f.a)).result, { items: [{ id: sibling.row.id }] });
    assert.ok([...sibling.signals, ...foreign.signals].every(signal => !signal.aborted));
    const settled = (await target.request).result.item;
    assert.equal(settled.receipt.state, 'withheld');
    assert.deepEqual(settled.members.map(member => member.reason), ['stopped', 'stopped']);
    assert.equal((await act(f.a, stop)).code, 'stale_parent');
    assert.equal((await stopActive(f.a, ids)).code, 'not_found');

    unavailable = false;
    entries.splice(1);
    assert.equal((await stopActive(f.a, ids)).code, 'not_found');
    assert.equal((await act(f.a, { type: 'stop', ...ids })).result.replayed, true);
    assert.equal((await act(f.a, { ...stop, id: sibling.row.id })).code, 'command_conflict');
    assert.equal((await read(f.b)).result.items[0].stopRequested, false);
    assert.ok([...sibling.signals, ...foreign.signals].every(signal => !signal.aborted));
  });
}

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
