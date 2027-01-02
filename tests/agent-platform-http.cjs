'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, updatePolicy } = require('./fixtures/agent-platform.cjs');
const { roles } = require('./fixtures/agent-teams.cjs');
const { permitFixture } = require('./agent-delegations-fixture.cjs');

test('delegation keeps the native answer when release fails and retries only the original lease',
  { skip: process.platform !== 'win32' }, async t => {
    const { open } = require('./agent-delegations-fixture.cjs');
    const { a, b, config, inputs, request, close, slots, reviews, disposals, parent } = await open();
    t.after(close);
    const closes = [];
    config.afterClose = receipt => {
      closes.push(receipt.instanceId);
      if (closes.length === 1) throw Error('lost release');
      return receipt;
    };
    const selection = { files: ['notice.txt'] };
    const { digest } = (await request(a, 'preview', { selection }, 'material')).result;
    const material = { selection, digest };
    const command = { type: 'delegate', commandId: 'original', material,
      target: 'codex', model: 'demo-small', prompt: 'review' };
    const act = params => request(a, 'act', params);
    const read = async () => (await request(a, 'read')).result.items[0];
    const first = await act(command);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(inputs.length, 1);
    assert.equal(slots.size, 1);
    assert.equal(disposals.length, 0);
    assert.equal(first.result.item.members[0].text, undefined);
    const row = await read(), [member] = row.members;
    assert.equal(member.status, 'completed', JSON.stringify(member));
    assert.equal(member.text, '你好🌿1');
    assert.equal(member.cleanupPending, true);
    assert.equal(member.cleanupRetryable, true);
    assert.equal(member.canFollowUp, false);
    assert.equal(row.receipt.state, 'pending');
    assert.equal((await act(command)).result.replayed, true);
    const follow = { type: 'followup', id: member.id, commandId: 'next', prompt: 'clarify', material };
    assert.equal((await act(follow)).code, 'cleanup_pending');
    assert.equal((await act({ ...command, commandId: 'another' })).code, 'cleanup_pending');
    const retry = { type: 'cleanup', id: member.id, commandId: 'retry', revision: row.revision };
    assert.equal((await request(b, 'act', retry)).code, 'not_found');
    assert.equal((await act({ ...retry, revision: 1 })).code, 'conflict');
    assert.equal((await act({ ...retry, instanceId: closes[0] })).code, 'invalid_command');
    config.historyUnavailable = true;
    assert.equal((await act(retry)).code, 'stale_parent');
    config.historyUnavailable = false;
    config.boundary = 'other-branch';
    assert.equal((await act(retry)).code, 'not_found');
    assert.equal(await read(), undefined);
    config.boundary = null;
    const original = a.owner;
    a.owner = { ...original, runtimeGeneration: 'replacement' };
    const [reopened] = (await read()).members;
    assert.equal(reopened.text, member.text);
    assert.equal(reopened.cleanupRetryable, false);
    assert.equal(reopened.cleanupReason, 'cleanup_unconfirmed');
    assert.equal((await act(retry)).code, 'not_found');
    a.owner = original;
    a.branchEpoch++;
    assert.equal((await act(retry)).code, 'not_found');
    a.branchEpoch--;
    assert.equal(closes.length, 1);
    const cleaned = await act(retry);
    assert.equal(cleaned.ok, true, JSON.stringify(cleaned));
    assert.equal(cleaned.result.item.members[0].text, undefined);
    assert.equal((await act(retry)).result.replayed, true);
    assert.equal((await act(command)).result.replayed, true);
    const final = await read(), [saved] = final.members;
    assert.equal(saved.text, member.text);
    assert.equal(saved.resultDigest, member.resultDigest);
    assert.equal(saved.cleanupConfirmed, true);
    assert.equal(saved.canFollowUp, true);
    assert.deepEqual(final.receipt, row.receipt);
    assert.deepEqual(closes, [closes[0], closes[0]]);
    assert.equal(slots.size, 0);
    assert.equal(reviews.length, 1);
    assert.deepEqual(disposals, [reviews[0].root]);
    assert.equal(inputs.length, 1);
    assert.equal(parent.length, 0);
  });

test('a disconnect still fences the target during release before a result can be published',
  { skip: process.platform !== 'win32' }, async t => {
    const { open } = require('./agent-delegations-fixture.cjs');
    const { a, config, inputs, request, close, slots, reviews } = await open();
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    t.after(async () => { gate.resolve(); await close(); });
    config.codex = 'disconnect';
    let closes = 0;
    config.afterClose = async receipt => {
      if (++closes === 1) {
        entered.resolve();
        await gate.promise;
      }
      return receipt;
    };
    const selection = { files: ['notice.txt'] };
    const { digest } = (await request(a, 'preview', { selection }, 'material')).result;
    const command = { type: 'delegate', commandId: 'lost', material: { selection, digest },
      target: 'codex', model: 'demo-small', prompt: 'review' };
    const act = params => request(a, 'act', params);
    const task = act(command);
    await Promise.race([entered.promise, task.then(() => assert.fail('release was not reached'))]);
    const [row] = (await request(a, 'read')).result.items;
    assert.equal(row.members[0].text, undefined);
    assert.equal(row.members[0].cleanupReason, 'cleanup_in_progress');
    assert.equal(row.members[0].resultReserved, undefined);
    assert.deepEqual((await request(a, 'activeStops')).result.items, []);
    assert.equal((await act({ ...command, commandId: 'second' })).code, 'cleanup_pending');
    assert.equal(reviews.length, 1);
    assert.equal(inputs.length, 1);
    assert.equal(slots.size, 1);
    gate.resolve();
    assert.equal((await task).result.item.members[0].status, 'unknown');
    assert.equal(closes, 1);
    assert.equal(slots.size, 0);
  });

test('branch invalidation during release suppresses the caller without publishing to a different branch',
  { skip: process.platform !== 'win32' }, async t => {
    const { open } = require('./agent-delegations-fixture.cjs');
    const { a, config, inputs, request, close, slots, parent } = await open();
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    t.after(async () => { gate.resolve(); await close(); });
    config.afterClose = async receipt => {
      entered.resolve();
      await gate.promise;
      return { ...receipt, exited: false };
    };
    const selection = { files: ['notice.txt'] };
    const { digest } = (await request(a, 'preview', { selection }, 'material')).result;
    const command = { type: 'delegate', commandId: 'branch', material: { selection, digest },
      target: 'codex', model: 'demo-small', prompt: 'review' };
    const act = params => request(a, 'act', params);
    const read = async () => (await request(a, 'read')).result.items;
    const task = act(command);
    await Promise.race([entered.promise, task.then(() => assert.fail('release was not reached'))]);
    const [row] = await read(), [member] = row.members;
    assert.equal(member.text, '你好🌿1');
    assert.equal(member.cleanupReason, 'cleanup_in_progress');
    assert.equal(member.canFollowUp, false);
    assert.equal((await act(command)).result.replayed, true);
    config.historyUnavailable = true;
    assert.equal((await request(a, 'read')).code, 'stale_parent');
    assert.deepEqual((await request(a, 'activeStops')).result.items, []);
    assert.equal((await request(a, 'stopActive', { id: row.id, commandId: 'late' })).code, 'cleanup_pending');
    config.historyUnavailable = false;
    assert.equal((await act({ type: 'stop', id: row.id, commandId: 'late-2' })).code, 'cleanup_pending');
    assert.equal((await read())[0].receipt.state, 'pending');
    assert.equal((await read())[0].stopRequested, false);
    const retry = { type: 'cleanup', commandId: 'retry', id: member.id };
    assert.equal((await act(retry)).code, 'not_found');
    config.boundary = 'new';
    a.branchEpoch++;
    gate.resolve();
    assert.equal((await task).code, 'stale_parent');
    assert.deepEqual(await read(), []);
    assert.equal((await act(retry)).code, 'not_found');
    config.boundary = null;
    const [saved] = await read();
    assert.equal(saved.members[0].text, member.text);
    assert.equal(saved.members[0].cleanupReason, 'cleanup_unconfirmed');
    assert.equal((await act(retry)).code, 'not_found');
    assert.equal(inputs.length, 1);
    assert.equal(slots.size, 1);
    assert.equal(parent.length, 0);
    // Only the registry's original shutdown path remains after rebinding.
    delete config.afterClose;
  });

for (const releaseFails of [false, true]) {
  test('a stale Stop cannot withdraw a verified reply awaiting recovery, release fails=' + releaseFails,
    { skip: process.platform !== 'win32' }, async t => {
      const { open } = require('./agent-delegations-fixture.cjs');
      const { a, config, inputs, request, close, slots, parent } = await open();
      const gate = Promise.withResolvers(), entered = Promise.withResolvers();
      t.after(async () => { gate.resolve(); await close(); });
      let writes = 0, releases = 0;
      config.checkpoint = () => { if (++writes > 1) throw Error('temporary write outage'); };
      config.afterClose = async receipt => {
        if (++releases === 1) {
          entered.resolve();
          await gate.promise;
          if (releaseFails) throw Error('temporary release failure');
        }
        return receipt;
      };
      const selection = { files: ['notice.txt'] };
      const { digest } = (await request(a, 'preview', { selection }, 'material')).result;
      const command = { type: 'delegate', commandId: 'original', material: { selection, digest },
        target: 'codex', model: 'demo-small', prompt: 'review' };
      const act = params => request(a, 'act', params);
      const read = async () => (await request(a, 'read')).result.items[0];
      const task = act(command);
      await Promise.race([entered.promise, task.then(() => assert.fail('release was not reached'))]);
      const { id, revision } = await read();
      const late = { type: 'stop', id, revision, commandId: 'late' };
      assert.equal(revision, 1);
      gate.resolve();
      assert.equal((await task).code, 'ledger_unavailable');
      assert.equal(writes, 3);
      delete config.checkpoint;
      const [pending] = (await read()).members;
      assert.equal(pending.settlementPending, true);
      assert.equal(pending.text, '你好🌿1');
      assert.deepEqual((await request(a, 'activeStops')).result.items, []);
      assert.equal((await act(late)).code, 'conflict');
      const original = a.owner;
      a.owner = { ...original, runtimeGeneration: 'replacement' };
      assert.equal((await act({ ...late, commandId: 'late-again' })).code, 'conflict');
      a.owner = original;
      assert.equal((await read()).stopRequested, false);
      const retry = { type: 'cleanup', id: pending.id, commandId: 'repair', revision };
      assert.equal((await act(retry)).result.item.receipt.state, 'pending');
      assert.equal((await act(retry)).result.replayed, true);
      assert.equal((await read()).members[0].canFollowUp, true);
      assert.equal((await act(late)).code, 'conflict');
      const deliver = { type: 'deliver', mode: 'manual', id, commandId: 'return' };
      assert.equal((await act(deliver)).result.item.receipt.state, 'accepted');
      assert.equal((await act(deliver)).result.replayed, true);
      assert.equal(inputs.length, 1);
      assert.equal(parent.length, 1);
      assert.equal(releases, releaseFails ? 2 : 1);
      assert.equal(slots.size, 0);
    });
}

test('the platform pins delegation storage across HTTP requests and never repeats a lost batch',
  { skip: process.platform !== 'win32' }, async t => {
    const { open, profiles } = require('./agent-delegations-fixture.cjs');
    const { a, world, inputs, request, close } = await open();
    t.after(close);
    const selection = { files: ['notice.txt'] };
    const { result } = await request(a, 'preview', { selection }, 'material');
    const command = { type: 'delegate', commandId: 'pinned', material: { selection, digest: result.digest },
      members: profiles.map(p => ({ target: p.id, model: p.models[0].id, prompt: 'review-' + p.id })) };
    const act = () => request(a, 'act', command);
    assert.equal((await act()).ok, true);
    assert.equal(inputs.length, command.members.length);
    const root = path.join(world, 'data', 'agent-delegations');
    fs.renameSync(root, root + '-saved');
    assert.equal((await request(a, 'read')).code, 'ledger_unavailable');
    assert.equal((await act()).code, 'ledger_unavailable');
    assert.equal(fs.existsSync(root), false);
    fs.mkdirSync(root);
    assert.equal((await act()).code, 'ledger_unavailable');
    assert.equal(inputs.length, command.members.length);
    fs.rmdirSync(root);
    fs.renameSync(root + '-saved', root);
    assert.equal((await act()).result.replayed, true);
    assert.equal(inputs.length, command.members.length);
    const dir = path.join(root, 'subagent-tasks');
    const file = path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.json')));
    const original = fs.readFileSync(file);
    const second = () => request(a, 'act', { ...command, commandId: 'other' });
    assert.equal((await second()).ok, true);
    fs.writeFileSync(file, original);
    assert.equal((await second()).code, 'ledger_corrupt');
    assert.equal(inputs.length, 2 * command.members.length);
  });

test('only the original owner can recover and revoke a pending Pi instruction without reading the branch', async t => {
  const { compose, attach, config } = permitFixture();
  const { a, b, classic, request, actions, dataDir, close } = await fixture({ compose });
  const session = attach(a);
  t.after(async () => { session.dispose(); await close(); });
  const selection = { files: ['notice.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const member = { target: 'codex', model: 'demo-small', prompt: 'private instructions' };
  const act = params => request(a, 'delegations', 'act', params);
  const grant = () => act({ type: 'permit', commandId: crypto.randomUUID(), members: [member], material: { selection, digest } });
  const peek = (entry = a, params) => request(entry, 'delegations', 'pendingPermit', params);
  const { requestId, expiresAt } = (await grant()).result;
  const revoke = { type: 'revoke', commandId: requestId };
  const expected = { permit: { requestId, expiresAt, target: 'codex', model: 'demo-small' } };
  const { branchReads, probes } = config;
  assert.deepEqual((await peek()).result, expected);
  assert.deepEqual((await peek(b)).result, { permit: null });
  assert.deepEqual((await peek(classic)).result, { permit: null });
  assert.equal((await peek(a, { commandId: requestId })).code, 'invalid_request');
  assert.equal((await peek({ ...a, owner: b.owner })).code, 'stale_workspace');
  const original = a.owner;
  for (const field of ['sessionId', 'runtimeGeneration']) {
    a.owner = { ...original, [field]: 'replacement' };
    assert.deepEqual((await peek()).result, { permit: null });
    assert.equal((await act(revoke)).ok, false);
    a.owner = original;
  }
  config.unreadable = true;
  assert.equal((await request(a, 'delegations', 'read')).code, 'stale_parent');
  assert.deepEqual((await peek({ ...a, branchEpoch: 99 })).result, expected);
  a.branchEpoch++;
  assert.deepEqual((await peek()).result, { permit: { ...expected.permit, branchChanged: true } });
  assert.equal((await act(revoke)).ok, true);
  assert.deepEqual((await peek()).result, { permit: null });
  assert.equal(config.branchReads, branchReads + 1);
  assert.equal(config.probes, probes);
  config.unreadable = false;
  assert.ok((await grant()).ok);
  config.bridgeRun++;
  assert.deepEqual((await peek()).result, { permit: null });
  assert.ok((await grant()).ok);
  config.elapsed = 300001;
  assert.deepEqual((await peek()).result, { permit: null });
  assert.deepEqual(actions, []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

async function open(t) {
  const service = await fixture();
  t.after(service.close);
  return service;
}

test('real local HTTP admission binds Classic and Runtime and fails closed on a switched parent', async t => {
  const { a, b, classic, request, settings, actions, dataDir } = await open(t);
  for (const entry of [a, b, classic]) {
    const view = await request(entry, 'conversations', 'read');
    assert.deepEqual(view, { status: 200, ok: true, result: { items: [] } });
    assert.deepEqual((await request(entry, 'delegations', 'read')).result, { items: [] });
  }
  const read = options => request(a, 'conversations', 'read', {}, options);
  for (const headers of [{ host: 'not-local.test' }, { 'x-pi-gui-token': '' }, { origin: 'https://other.invalid' }])
    assert.equal((await read({ headers })).ok, false);
  assert.equal((await read({ verb: 'GET' })).status, 405);
  for (const body of [{ owner: b.owner }, { workspace: b.workspace }, { owner: { ...a.owner, runtimeGeneration: 'old' } },
    { workspace: { ...a.workspace, cwd: b.workspace.cwd } }, { cwd: a.workspace.cwd }, { env: {} }]) {
    const reply = await read({ body });
    assert.equal(reply.ok, false);
    assert.ok(!JSON.stringify(reply).includes('Project-B'));
  }
  assert.equal((await request(classic, 'teams', 'read', {}, { headers: { 'x-pi-gui-owner': '{}' } })).code, 'stale_runtime');
  assert.equal((await request(a, 'delegations', 'read', {}, { body: { branchEpoch: 1 } })).code, 'stale_parent');
  for (const [area, method] of [['integration', 'implement'], ['teams', 'constructor'], ['__proto__', 'read']])
    assert.equal((await request(a, area, method)).code, 'invalid_request');
  a.restricted = true;
  assert.equal((await read()).code, 'stale_workspace');
  a.restricted = false;
  settings.managed = true;
  assert.equal((await read()).code, 'stale_workspace');
  for (const entry of [a, classic]) {
    const discovery = await request(entry, 'primary', 'read');
    assert.equal(discovery.result.nativeOnly, true);
    assert.deepEqual(discovery.result.turns, []);
    assert.equal((await request(entry, 'primary', 'select', { selection: null })).code, 'stale_workspace');
    assert.equal((await request(entry, 'primary', 'read', { commandId: crypto.randomUUID() })).code, 'stale_workspace');
  }
  settings.managed = false;
  settings.closed = true;
  assert.equal((await read()).code, 'stale_workspace');
  assert.deepEqual(actions, []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('a registered draft can start independent chat before Pi, never act as a parent', async t => {
  const { request, a, actions } = await open(t);
  const owner = a.owner;
  a.owner = null;
  const read = () => request(a, 'conversations', 'read');
  assert.deepEqual((await read()).result, { items: [] });
  assert.equal((await request(a, 'material', 'preview', { selection: { files: ['notice.txt'] } })).ok, true);
  for (const area of ['delegations', 'teams']) assert.equal((await request(a, area, 'read')).code, 'stale_parent');
  assert.equal((await request(a, 'conversations', 'read', {}, { body: { owner } })).code, 'stale_workspace');
  a.sessionId = owner.sessionId;
  assert.equal((await read()).code, 'stale_workspace');
  a.owner = owner;
  assert.equal((await request(a, 'conversations', 'read', {}, { body: { owner: null } })).code, 'stale_workspace');
  assert.deepEqual(actions, []);
});

for (const interrupt of [false, true]) test(`first Pi launch after native acceptance preserves ${
  interrupt ? 'an interrupt' : 'a completed turn'} through the real Codex protocol`, async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createCodexInteractive, createCodexProfile } = await import('../server/agents/codex-interactive.js');
  const accepted = Promise.withResolvers();
  let registry, launches = 0, terminal = 0;
  const f = await fixture({ compose({ registry: parent, dataDir }) {
    registry = createRuntimeRegistry({ dataDir });
    parent.reserveExternal = registry.reserveExternal;
    const root = path.join(dataDir, 'dedicated'), cwd = path.join(root, 'work'), home = path.join(root, 'home');
    for (const dir of [cwd, home]) fs.mkdirSync(dir, { recursive: true });
    const options = { root, cwd, home, accountId: 'user-test', offlineLaunch() {
      launches++;
      return { executable: process.execPath, args: [path.join(__dirname, 'fixtures/codex-interactive-server.cjs'),
        interrupt ? 'wait' : 'normal'] };
    } };
    const { identity } = createCodexProfile({ ...options, authorize: () => false });
    return {
      qualification: { enabled: () => true, chat: () => ({ cwd, identity,
        claim: input => createCodexProfile({ ...options, identity, ...input }) }) },
      drivers: { codex: args => createCodexInteractive({ ...args, onEvent(event) {
        args.onEvent(event);
        if (event.type === 'accepted') { f.a.owner = owner; accepted.resolve(); }
        if (event.type === 'terminal') terminal++;
      } }) },
    };
  } });
  t.after(async () => { await f.close(); await registry.dispose(); });
  const owner = f.a.owner;
  f.a.owner = null;
  const command = { commandId: 'accepted-before-pi', revision: 0, model: 'demo-small', prompt: 'first', confirm: true };
  const request = (method, params) => f.request(f.a, 'conversations', method, params);
  const turn = request('submit', command);
  await Promise.race([accepted.promise, turn]);
  assert.equal(f.a.owner, owner);
  if (interrupt) {
    const [row] = (await request('read')).result.items;
    assert.equal(row.status, 'running');
    assert.equal((await request('interrupt', { id: row.id, commandId: 'wrong-command' })).code, 'missing');
    assert.equal((await request('interrupt', { id: row.id, commandId: command.commandId })).result?.requested, true);
  }
  assert.equal((await turn).code, 'stale_workspace');
  const [saved] = (await request('read')).result.items;
  assert.equal(saved.status, 'idle');
  assert.equal(saved.revision, 1);
  assert.equal((await request('submit', command)).result.turns[0].status, interrupt ? 'interrupted' : 'completed');
  assert.equal(terminal, 1);
  assert.equal(launches, 1);
  assert.equal(registry.liveCount(), 0);
});

test('first Pi launch fences dispatch but does not strand an independent chat receipt', async t => {
  const identity = 'a'.repeat(64);
  let cwd, promote, stage, sends = 0, releases = 0;
  const f = await fixture({ qualification: {
    enabled: () => true,
    chat: () => ({ cwd, identity, claim: () => ({ identity }) }),
  }, compose({ dataDir, registry }) {
    cwd = path.join(dataDir, 'profile', 'work');
    fs.mkdirSync(cwd, { recursive: true });
    registry.reserveExternal = async ({ cleanup }) => ({
      instanceId: 'offline', cwd, assertCurrent() {},
      async release() {
        await cleanup({ instanceId: 'offline' });
        releases++;
        if (stage !== 'probe') promote();
      },
    });
    return { drivers: { codex({ onEvent, instanceId }) {
      const threadId = 'thread', turnId = 'turn';
      return {
        probe() {
          if (stage === 'probe') promote();
          return { available: true, models: [{ id: 'offline', name: 'Offline' }],
            evidence: { scope: 'simulation', source: 'codex', transport: 'stdio', production: false,
              handshake: 'yes', account: 'yes', catalog: 'yes' } };
        },
        start: ({ model }) => ({ model, threadId }),
        turn() {
          sends++;
          onEvent({ type: 'accepted', scope: 'simulation', source: 'codex', instanceId, threadId, turnId, seq: 1 });
          return { turnId, status: 'completed', text: 'done' };
        },
        close: () => ({ instanceId, cleanup: 'confirmed', exited: true }),
      };
    } } };
  } });
  t.after(f.close);
  const { a, b, request } = f;
  const owner = a.owner;
  const send = (record, id) => request(record, 'conversations', 'submit',
    { commandId: id, model: 'offline', prompt: 'check', revision: 0, confirm: true });
  const list = async entry => (await request(entry, 'conversations', 'read')).result.items;
  promote = () => { a.owner = owner; };
  stage = 'probe';
  a.owner = null;
  assert.equal((await send(a, 'before-pi')).code, 'stale_workspace');
  assert.equal(sends, 0);
  assert.deepEqual(await list(a), []);
  assert.equal((await send(a, 'before-pi')).code, 'stale_workspace');
  stage = 'release';
  a.owner = null;
  assert.equal((await send(a, 'after-pi')).code, 'stale_workspace');
  const [item] = await list(a);
  assert.equal(item.status, 'idle');
  assert.equal(item.revision, 1);
  assert.equal((await send(a, 'after-pi')).result.turns[0].text, 'done');
  assert.deepEqual(await list(b), []);
  assert.equal(sends, 1);
  assert.equal(releases, 2);
  // A revoked project must never gain the same settlement exception.
  promote = () => { b.restricted = true; };
  assert.equal((await send(b, 'other-project')).code, 'stale_workspace');
  b.restricted = false;
  assert.equal((await list(b))[0].status, 'unknown');
  assert.equal(sends, 2);
  assert.equal(releases, 3);
});

test('primary HTTP recovers only the original native command while its Pi owner is dormant', async t => {
  const identity = 'a'.repeat(64);
  let cwd, sends = 0;
  const f = await fixture({ qualification: {
    enabled: () => true, chat: () => ({ cwd, identity, claim: () => ({ identity }) }),
  }, compose({ dataDir, registry }) {
    cwd = path.join(dataDir, 'profile', 'work');
    fs.mkdirSync(cwd, { recursive: true });
    registry.reserveExternal = async ({ cleanup }) => ({
      instanceId: 'offline', cwd, assertCurrent() {}, release: () => cleanup({ instanceId: 'offline' }),
    });
    return { drivers: { codex({ onEvent, instanceId }) {
      const threadId = 'thread', turnId = 'turn';
      return {
        probe: () => ({ available: true, models: [{ id: 'offline', name: 'Offline' }],
          evidence: { scope: 'simulation', source: 'codex', transport: 'stdio', production: false,
            handshake: 'yes', account: 'yes', catalog: 'yes' } }),
        start: ({ model }) => ({ model, threadId }),
        turn() {
          sends++;
          onEvent({ type: 'accepted', scope: 'simulation', source: 'codex', instanceId, threadId, turnId, seq: 1 });
          return { turnId, status: 'completed', text: 'recovered' };
        },
        close: () => ({ instanceId, cleanup: 'confirmed', exited: true }),
      };
    } } };
  } });
  t.after(f.close);
  const { a, request } = f;
  const selection = require('../server/agent-platform/catalog.js').selectionFor('codex', 'offline');
  const prompt = 'check', commandId = crypto.randomUUID();
  const plan = await request(a, 'primary', 'prepare', { selection, prompt });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const submitted = await request(a, 'primary', 'submit', { selection, prompt, commandId, proof: plan.result.proof, confirm: true });
  assert.equal(submitted.ok, true, JSON.stringify(submitted));
  a.sessionId = a.owner.sessionId;
  a.owner = null;
  const restored = await request(a, 'primary', 'read', { commandId });
  assert.equal(restored.result?.turns[0].text, 'recovered', JSON.stringify(restored));
  const inspection = await request(a, 'primary', 'probe');
  assert.equal(inspection.ok, true, JSON.stringify(inspection));
  assert.equal(inspection.result.models[0].id, 'offline');
  assert.equal((await request(a, 'primary', 'probe', { commandId })).ok, false);
  assert.equal((await request(a, 'primary', 'select', { selection })).ok, false);
  a.restricted = true;
  assert.equal((await request(a, 'primary', 'probe')).ok, false);
  a.restricted = false;
  assert.equal((await request(a, 'primary', 'read')).ok, false);
  assert.equal((await request(a, 'primary', 'prepare', { selection, prompt })).ok, false);
  a.sessionId = 'different';
  assert.equal((await request(a, 'primary', 'read', { commandId })).ok, false);
  assert.equal(sends, 1);
});

test('preview proof belongs to this physical project and the actual file at send time', async t => {
  const { a, b, request, actions, dataDir } = await open(t);
  const selection = { files: ['notice.txt'] };
  const { result } = await request(a, 'material', 'preview', { selection });
  assert.match(result.text, /Example 0/);
  const submit = (entry, extra) => request(entry, 'conversations', 'submit', {
    material: { selection, digest: result.digest }, commandId: 'command-1', prompt: 'review',
    confirm: true, model: 'example', revision: 0, ...extra,
  });
  assert.equal((await submit(a)).code, 'qualification_required');
  assert.equal((await submit(b)).code, 'material_changed');
  assert.equal((await submit(a, { material: result })).code, 'invalid_request');
  assert.equal((await submit(a, { prompt: 'password=synthetic-only' })).ok, false);
  fs.writeFileSync(path.join(a.workspace.cwd, 'notice.txt'), 'changed');
  assert.equal((await submit(a)).code, 'material_changed');
  assert.deepEqual(actions, []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test('team storage cannot restart from revision zero after substitution between requests', async t => {
  const { dataDir, a, request } = await open(t);
  const draft = { type: 'savePreset', revision: 0, name: 'Team', roles: roles.slice(0, 3) };
  assert.equal((await request(a, 'teams', 'act', draft)).ok, true);
  const folder = path.join(dataDir, 'agent-teams');
  fs.renameSync(folder, folder + '-saved');
  assert.equal((await request(a, 'teams', 'read')).code, 'storage');
  fs.mkdirSync(folder);
  assert.equal((await request(a, 'teams', 'act', draft)).code, 'storage');
  assert.deepEqual(fs.readdirSync(folder), []);
});

test('local presets persist in their project only, concurrent drafts conflict, dispatch needs a separate grant', async t => {
  const { a, b, request, actions } = await open(t);
  const read = async entry => (await request(entry, 'teams', 'read')).result;
  const state = await read(a);
  const draft = { type: 'savePreset', revision: state.revision, name: '独立复核', roles: roles.slice(0, 3) };
  assert.equal((await request(a, 'teams', 'act', draft)).ok, true);
  assert.equal((await request(a, 'teams', 'act', { ...draft, name: '另一个窗口' })).code, 'conflict');
  assert.equal((await read(a)).presets[0].name, draft.name);
  assert.deepEqual((await read(b)).presets, []);
  assert.equal((await read(a)).capability, null);
  assert.equal((await request(a, 'delegations', 'act', { type: 'delegate' })).code, 'qualification_required');
  const profiles = (await request(a, 'delegations', 'profiles')).result.profiles;
  assert.deepEqual(profiles.map(p => [p.id, p.available]), [['pi', false], ['codex', false]]);
  assert.deepEqual(actions, []);
  const probe = await request(a, 'conversations', 'probe');
  assert.equal(probe.result.available, false);
  assert.deepEqual(actions, ['driver']);
});

test('manual blind review requires a current parent and never schedules a model', async t => {
  const { request, a, b, classic, actions } = await open(t);
  for (const entry of [classic, a]) {
    const read = async () => (await request(entry, 'teams', 'read')).result;
    const initial = await read();
    assert.equal(initial.canManual, true);
    assert.equal(initial.manualChallengeEnabled, true);
    const saved = (await request(entry, 'teams', 'act', { type: 'savePreset', revision: initial.revision,
      name: '独立意见', roles: roles.slice(0, 3) })).result;
    const command = { type: 'startManual', scopeKey: saved.scopeKey, presetId: saved.presets[0].id,
      revision: saved.revision, issue: '核对测试结论', excerpt: 'A: 3 passed' };
    const stale = await request(entry, 'teams', 'act', command, { body: { branchEpoch: 1 } });
    assert.equal(stale.code, 'stale_parent');
    assert.equal((await read()).revision, saved.revision);
    const response = await request(entry, 'teams', 'act', command);
    assert.equal(response.ok, true, response.code);
    assert.equal(response.result.runs[0].sealed, false);
    assert.equal(response.result.runs[0].mode, 'manual');
    const opinion = { type: 'submitManual', revision: response.result.revision, index: 0,
      runId: response.result.runs[0].id, verdict: 'supports', claim: 'OK', evidenceRef: 'Line 1' };
    assert.equal((await request(entry, 'teams', 'act', { ...opinion, quote: 'wrong' })).code, 'unmatched');
    const pending = await read();
    assert.equal(pending.revision, opinion.revision);
    assert.deepEqual(pending.runs[0].members[0], { status: 'pending' });
    const fixed = await request(entry, 'teams', 'act', { ...opinion, quote: '3 passed' });
    assert.deepEqual(fixed.result.runs[0].members[0], { status: 'submitted' });
    assert.equal((await request(b, 'teams', 'read')).result.runs.length, 0);
  }
  assert.deepEqual(actions, []);
});

test('replacing an ordinary project at the very same path invalidates all previous workspace reads', async t => {
  let resolve;
  const f = await fixture({ compose({ projectDirectory }) { resolve = projectDirectory; } });
  t.after(f.close);
  const { a, request } = f;
  const cwd = a.workspace.cwd;
  const act = async cmd => {
    const before = (await request(a, 'teams', 'read')).result;
    const after = await request(a, 'teams', 'act', { ...cmd, revision: before.revision });
    assert.equal(after.ok, true, after.code);
    return after.result;
  };
  const saved = await act({ type: 'savePreset', name: 'prior-only', roles: roles.slice(0, 3) });
  const runId = (await act({ type: 'startManual', presetId: saved.presets[0].id, issue: 'old', excerpt: 'A' })).runs[0].id;
  for (let index = 0; index < 3; index++)
    await act({ type: 'submitManual', runId, index, verdict: 'supports', claim: 'OK', evidenceRef: 'Line 1' });
  const prior = await act({ type: 'record', runId, summary: 'private findings', revisit: 'later' });
  assert.equal(prior.records.length, 1);
  fs.renameSync(cwd, cwd + '-prior');
  fs.mkdirSync(cwd);
  assert.equal((await request(a, 'teams', 'read')).code, 'stale_workspace');
  a.workspace = resolve(cwd);
  a.owner = { ...a.owner, workspaceEpoch: a.workspace.workspaceEpoch };
  const next = (await request(a, 'teams', 'read')).result;
  assert.deepEqual(next.records, []);
  assert.deepEqual(next.presets, []);
  assert.deepEqual(next.runs, []);
  assert.notEqual(prior.scopeKey, next.scopeKey);
});

test('provider updates bind the checked installation, workspace, consent and compatible version', async t => {
  const { createProviderUpdates } = require('../server/agent-platform/provider-updates.js');
  let identity = 'first', now = 0, busy = false;
  const calls = [], remote = [], env = {};
  const piUpdate = {
    async readStatus() { return { ok: true, currentVersion: '1.0.0', latestVersion: '1.1.0',
      updateAvailable: true, canUpdate: true, confirmationId: 'private-pi-proof' }; },
    async runUpdate(options) { calls.push(options); return { ok: true, installedVersion: '1.1.0' }; },
  };
  const providerUpdates = createProviderUpdates({ ...updatePolicy, env, piUpdate, currentCwd: () => 'fixture',
    now: () => now, busy: () => busy, withCli: fn => fn(),
    async request(url, options) {
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, 'GET');
      remote.push(url);
      return Response.json({ name: decodeURIComponent(url.split('/')[3]), version: '2.0.0' });
    },
    installer: {
      inspect: (_, id) => id === 'opencode' ? null : { id, identity, kind: 'npm', runner: true },
      version: (_, entry) => entry.id === 'codex' ? '0.180.0' : '1.0.0',
      install: (_, id, entry, version) => { calls.push([id, version]); return 'updated'; },
    } });
  const { a, b, request, close } = await fixture({ compose: () => ({ providerUpdates }) });
  t.after(close);
  const discover = async (force = false) => (await request(a, 'updates', 'check', { force })).result;
  const apply = (ticket, extra = {}, owner = a) => request(owner, 'updates', 'apply', { ticket, confirm: true, ...extra });
  const result = await discover();
  const [codex, claude, gemini, pi] = result.rows;
  assert.equal(remote.length, 3);
  assert.ok(remote.every(url => url.startsWith('https://registry.npmjs.org/')));
  assert.equal(codex.state, 'incompatible');
  assert.equal(codex.ticket, undefined);
  assert.equal(JSON.stringify(result).includes('private-pi-proof'), false);
  assert.equal((await apply(claude.ticket, { confirm: false })).status, 400);
  assert.equal((await apply(claude.ticket, { command: 'not allowed' })).status, 400);
  assert.equal((await apply(claude.ticket, {}, b)).result.state, 'stale');
  busy = true;
  assert.equal((await apply(claude.ticket)).result.state, 'busy');
  busy = false;
  identity = 'second';
  assert.equal((await apply(claude.ticket)).result.state, 'stale');
  identity = 'first';
  assert.deepEqual(calls, []);
  assert.equal((await apply(gemini.ticket)).result.state, 'updated');
  assert.equal((await apply(gemini.ticket)).result.state, 'stale');
  assert.equal((await apply(pi.ticket)).result.state, 'updated');
  assert.deepEqual(calls, [['gemini', '2.0.0'], { action: 'update', confirm: true, expectedCurrentVersion: '1.0.0',
    expectedLatestVersion: '1.1.0', confirmationId: 'private-pi-proof', __expectedCwd: 'fixture' }]);
  const cached = await discover();
  assert.equal(remote.length, 3);
  const fresh = await discover(true);
  assert.equal((await apply(cached.rows[1].ticket)).result.state, 'stale');
  assert.equal(remote.length, 6);
  now += 31 * 60 * 1000;
  assert.equal((await apply(fresh.rows[1].ticket)).result.state, 'stale');
  env.PI_GUI_OFFLINE = '1';
  assert.deepEqual(await discover(true), { offline: true, rows: [] });
  assert.equal(remote.length, 6);
});

test('provider installer verifies real npm layout and new version, never invokes a shim or project scripts', async t => {
  const { createProviderInstaller } = require('../server/agent-platform/provider-install.js');
  const { withExternalAgents, takeExternalSettings } = require('../server/agent-platform/external.js');
  const { resolveEntry } = require('../server/agents/cli.js');
  const { testTemp } = require('./fixtures/test-temp.cjs');
  const win = process.platform === 'win32';
  const world = fs.realpathSync.native(testTemp('pi-provider-install-'));
  const prefix = path.join(world, 'user-npm'), bin = path.join(world, 'node');
  const dir = path.join(prefix, win ? '' : 'lib', 'node_modules/@google/gemini-cli');
  const npm = path.join(bin, win ? '' : '../lib', 'node_modules/npm/bin/npm-cli.js');
  const cwd = path.join(world, 'project');
  for (const folder of [dir, path.dirname(npm), bin, cwd]) fs.mkdirSync(folder, { recursive: true });
  for (const file of [path.join(dir, 'cli.js'), npm, path.join(bin, win ? 'node.exe' : 'node')]) fs.writeFileSync(file, 'fixture');
  const env = { HOME: world, PATH: bin, PI_GUI_GEMINI_PREFIX: prefix,
    npm_config_registry: 'private', NODE_OPTIONS: 'private', ANTHROPIC_API_KEY: 'private' };
  const write = version => fs.writeFileSync(path.join(dir, 'package.json'),
    JSON.stringify({ name: '@google/gemini-cli', version, bin: { gemini: 'cli.js' } }));
  write('0.74.1');
  const scope = { cwd, projectId: 'test', workspaceId: 'project-test' };
  const protectedRoots = () => [cwd];
  const host = withExternalAgents({}, { projectDirectory: () => scope, protectedRoots },
    { externalSettings: takeExternalSettings(env), registry: new Map([['gemini', { id: 'gemini', createInteractive() {} }]]), resolveEntry });
  const row = () => host.externalCatalog(scope).find(entry => entry.id === 'gemini');
  assert.equal(row().version, '0.74.1');
  let change = false, reported = '0.74.1';
  const { findNpmCli } = require('../server/environment-setup.js');
  const { resolveExecutable } = require('../server/pi-launch.js');
  const updater = createProviderInstaller({ host, protectedRoots, env, findNpmCli, resolveExecutable, resolveEntry, async run(options) {
    assert.equal(options.inheritEnv, false);
    assert.equal(JSON.stringify(options.env).includes('private'), false);
    assert.notEqual(options.cwd, cwd);
    if (options.args[0] === '--version') {
      assert.deepEqual(options.entry.baseArgs, [path.join(dir, 'cli.js')]);
      return { ok: true, stdout: reported };
    }
    assert.deepEqual(options.entry.baseArgs, [npm]);
    assert.ok(options.args.includes('--ignore-scripts'));
    assert.deepEqual(options.args.slice(-3), ['--prefix', prefix, '@google/gemini-cli@0.75.0']);
    if (change) write('0.75.0');
    return { ok: true };
  } });
  const target = updater.inspect(scope, 'gemini');
  assert.equal(await updater.install(scope, 'gemini', target, '0.75.0'), 'unverified');
  change = true;
  assert.equal(await updater.install(scope, 'gemini', target, '0.75.0'), 'unverified');
  write('0.74.1');
  reported = '0.75.0';
  assert.equal(await updater.install(scope, 'gemini', updater.inspect(scope, 'gemini'), '0.75.0'), 'updated');
  assert.equal(row().available, true);
  assert.equal(row().version, '0.75.0');
  await assert.rejects(updater.install(scope, 'gemini', target, '0.75.0'));
  write('0.76.0');
  assert.equal(row().reason, 'profile_changed');
  assert.equal(updater.inspect(scope, 'gemini'), null);
});

test('provider update checks reject an overlapping stale offer when forced refresh fails', async () => {
  const { createProviderUpdates } = require('../server/agent-platform/provider-updates.js');
  let broken = false;
  const updates = createProviderUpdates({ ...updatePolicy, env: {}, currentCwd: () => 'fixture', busy: () => false,
    piUpdate: { readStatus: () => ({ ok: true, updateAvailable: false }) }, withCli: work => work(),
    request: async () => {
      if (broken) throw Error('registry unavailable');
      return Response.json({ name: '@google/gemini-cli', version: '2.0.0' });
    },
    installer: { inspect: (_, id) => id === 'gemini' ? { kind: 'npm', runner: true } : null,
      version: () => '1.0.0', install: () => 'updated' },
  });
  const scope = { projectId: 'test' };
  const { ticket } = (await updates.discover(scope, false)).rows[0];
  assert.ok(ticket);
  broken = true;
  const results = await Promise.all([updates.discover(scope, false), updates.discover(scope, true)]);
  for (const result of results) {
    assert.equal(result.rows[0].state, 'error');
    assert.equal(result.rows[0].ticket, undefined);
  }
  assert.equal((await updates.apply(scope, { ticket, confirm: true }, () => true)).state, 'stale');
});
