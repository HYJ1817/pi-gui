'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');

const hash = text => createHash('sha256').update(text).digest('hex');
const parent = { projectId: 'project-a', workspaceId: 'project-a1', workspaceEpoch: 'epoch-abc',
  conversationId: 'conv-A', nativeSessionId: 'session-A', branchEpoch: 0 };
const material = { digest: hash('witness'), text: 'approved material only', included: ['change.js'], excluded: [], truncated: false };
const member = { target: 'codex', model: 'fixture', prompt: 'review receipts' };
const start = { type: 'delegate', commandId: 'start', ...member, material };
const completed = (msg, text = 'result') => ({ status: 'completed', threadId: msg.threadId || 'thread-' + msg.id,
  turnId: 'turn-' + msg.id, text });
const back = (id, mode = 'manual') => ({ type: 'deliver', commandId: mode, id, mode });
const follow = id => ({ type: 'followup', commandId: 'follow', id, prompt: 'clarify', material });
const cleanup = id => ({ type: 'cleanup', commandId: 'cleanup', id });
const fixtureDisk = createStoreDisk => opts => createStoreDisk({ ...opts, privacyCheck: () => true });

async function fixture(overrides = {}) {
  const { createDelegations } = await import('../server/agent-delegations/index.js');
  const { createStoreDisk } = await import('../server/subagents/store-fs.js');
  const dataDir = testTemp('pi-agent-delegations-');
  const sent = [], deliveries = [];
  const fresh = extra => createDelegations({ dataDir, createStoreDisk: fixtureDisk(createStoreDisk),
    isCurrent: () => true,
    dispatch: async (scope, msg) => { sent.push({ scope, msg }); return completed(msg, msg.target + ' review'); },
    deliver: async (scope, body) => { deliveries.push({ scope, ...body }); return { accepted: true }; },
    ...overrides, ...extra });
  const service = fresh();
  const act = cmd => service.act(parent, cmd);
  const list = () => service.read(parent).items;
  return { dataDir, sent, deliveries, fresh, service, act, list, createStoreDisk };
}

test('cleanup is single-flight, independent of manual return and never advances the child thread', async () => {
  const gate = Promise.withResolvers();
  let turns = 0, calls = 0;
  const { act, list, deliveries } = await fixture({ dispatch(_, msg, { onCleanup }) {
    turns++;
    if (turns === 1) onCleanup(async () => {
      if (++calls === 1) throw Error('private cleanup failure');
      await gate.promise;
    });
    return completed(msg);
  } });
  const { item } = await act(start), id = item.members[0].id;
  const retry = cleanup(id);
  await assert.rejects(act(retry), { code: 'cleanup_pending' });
  assert.equal(list()[0].members[0].cleanupRetryable, true);
  const pending = act(retry);
  const [busy] = list()[0].members;
  assert.equal(busy.cleanupRetryable, false);
  assert.equal(busy.cleanupReason, 'cleanup_in_progress');
  for (const commandId of ['cleanup', 'other'])
    await assert.rejects(act({ ...retry, commandId }), { code: 'conflict' });
  await assert.rejects(act({ ...retry, id: 'other' }), { code: 'command_conflict' });
  await assert.rejects(act(follow(id)), { code: 'cleanup_pending' });
  const sent = await act(back(item.id));
  assert.equal(sent.item.receipt.state, 'accepted');
  assert.equal(JSON.parse(deliveries[0].text).members[0].text, 'result');
  assert.doesNotMatch(deliveries[0].text, /cleanup|private/);
  gate.resolve();
  const cleaned = await pending;
  assert.deepEqual(cleaned.item.receipt, sent.item.receipt);
  assert.equal(cleaned.item.members[0].canFollowUp, true);
  assert.equal((await act(retry)).replayed, true);
  assert.equal((await act(start)).replayed, true);
  assert.equal(turns, 1);
  assert.equal(calls, 2);
  assert.equal(deliveries.length, 1);
  assert.equal((await act(follow(id))).item.status, 'completed');
  assert.equal(list()[0].members[0].canFollowUp, false);
  assert.equal(turns, 2);
});

test('a late cleanup receipt only updates the original branch after workspace rebinding', async () => {
  let current = parent, releases = 0, turns = 0;
  const gate = Promise.withResolvers();
  const { act, list, service } = await fixture({
    isCurrent: scope => scope.workspaceEpoch === current.workspaceEpoch,
    dispatch(_, msg, { onCleanup }) {
      turns++;
      onCleanup(async () => { releases++; await gate.promise; });
      return completed(msg);
    },
  });
  const { item } = await act(start);
  const retry = cleanup(item.members[0].id);
  const pending = act(retry);
  current = { ...parent, workspaceEpoch: 'rebound' };
  await assert.rejects(service.act(current, retry), { code: 'not_found' });
  gate.resolve();
  await assert.rejects(pending, { code: 'stale_parent' });
  assert.deepEqual(service.read(current).items, []);
  current = parent;
  const [saved] = list()[0].members;
  assert.equal(saved.text, 'result');
  assert.equal(saved.cleanupConfirmed, true);
  assert.equal((await act(retry)).replayed, true);
  assert.equal(releases, 1);
  assert.equal(turns, 1);
});

test('one pending Pi release does not consume a sibling answer or grant a reopened ledger control', async () => {
  let releases = 0;
  const turns = [];
  const { act, fresh, list } = await fixture({
    dispatch(_, msg, { onCleanup }) {
      turns.push(msg.target);
      if (msg.target === 'pi') onCleanup(() => { releases++; });
      return completed(msg, msg.target + ' answer');
    },
  });
  const command = { type: 'delegate', commandId: 'pair', material, members: [{ ...member, target: 'pi' }, member] };
  const { item } = await act(command);
  const [pi, codex] = item.members;
  assert.equal(pi.cleanupRetryable, true);
  assert.equal(codex.canFollowUp, true);
  const other = fresh();
  assert.equal(other.read(parent).items[0].members[0].cleanupRetryable, false);
  await assert.rejects(other.act(parent, cleanup(pi.id)), { code: 'not_found' });
  await assert.rejects(act(cleanup(codex.id)), { code: 'not_found' });
  assert.equal(releases, 0);
  await act(follow(codex.id));
  await act(cleanup(pi.id));
  assert.equal((await act(command)).replayed, true);
  const [saved] = list();
  assert.deepEqual(saved.members.map(m => m.text), ['pi answer', 'codex answer']);
  assert.deepEqual(saved.members.map(m => m.canFollowUp), [false, false]);
  assert.deepEqual(saved.receipt, item.receipt);
  assert.deepEqual(turns, ['pi', 'codex', 'codex']);
  assert.equal(releases, 1);
});

for (const target of ['codex', 'pi']) {
  test(`${target} final unknown close proof requires investigation, never a fake retry`, async t => {
    const { createDispatch } = await import('../server/agent-platform/dispatch.js');
    const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
    const registry = createRuntimeRegistry({ dataDir: testTemp('pi-delegations-sticky-') });
    t.after(() => assert.rejects(registry.dispose(), { code: 'cleanup_pending' }));
    const cwd = testTemp('pi-delegations-sticky-driver-'), identity = hash(cwd);
    let turns = 0, closes = 0;
    const dispatch = createDispatch({
      registry, current: () => true, verifyRoot() {},
      profileFor: () => ({ cwd, identity, model: member.model, materialDigest: material.digest,
        claim: () => ({ identity }) }),
      drivers: { [target]: ({ instanceId, onEvent }) => {
        const final = Promise.resolve({ instanceId, cleanup: 'unknown', exited: false });
        return {
          probe: () => ({ available: true, models: [{ id: member.model }] }),
          start: () => ({ threadId: 'child', model: member.model }),
          turn() {
            turns++;
            onEvent({ type: 'accepted', source: target, instanceId, threadId: 'child', turnId: 'one' });
            return { status: 'completed', turnId: 'one', text: 'verified' };
          },
          close() { closes++; return final; },
        };
      } },
    });
    const { act, list } = await fixture({ dispatch });
    await act({ ...start, target });
    const [saved] = list()[0].members;
    assert.equal(saved.text, 'verified');
    assert.equal(saved.cleanupPending, true);
    assert.equal(saved.cleanupRetryable, false);
    assert.equal(saved.cleanupReason, 'cleanup_unconfirmed');
    await assert.rejects(act(cleanup(saved.id)), { code: 'not_found' });
    await assert.rejects(act({ ...start, target, commandId: 'new' }), { code: 'cleanup_pending' });
    assert.deepEqual([turns, closes, registry.liveCount()], [1, 1, 1]);
  });
}

for (const outcome of ['failed', 'no-ack', 'cancel', 'invalid']) {
  test(`${outcome} turn stays unverified after original-instance cleanup`, async t => {
    const { createDispatch } = await import('../server/agent-platform/dispatch.js');
    const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
    const registry = createRuntimeRegistry({ dataDir: testTemp('pi-delegations-registry-') });
    t.after(() => registry.dispose());
    const cwd = testTemp('pi-delegations-lease-'), identity = hash(cwd);
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    let turns = 0, closes = 0;
    const dispatch = createDispatch({
      registry, current: () => true, verifyRoot() {},
      profileFor: () => ({ cwd, identity, model: member.model, materialDigest: material.digest,
        claim: () => ({ identity }) }),
      drivers: { codex: ({ instanceId, onEvent }) => ({
        probe: () => ({ available: true, models: [{ id: member.model }] }),
        start: () => ({ threadId: 'child', model: member.model }),
        interrupt() {},
        async turn() {
          turns++;
          entered.resolve();
          if (outcome !== 'no-ack') onEvent({ type: 'accepted', source: 'codex', instanceId,
            threadId: 'child', turnId: 'one' });
          if (outcome === 'cancel') await gate.promise;
          if (outcome === 'failed') throw Object.assign(Error('private failure'), { code: 'material_changed' });
          return { status: 'completed', turnId: 'one', text: outcome === 'invalid' ? 'password=hidden' : 'unverified' };
        },
        close() {
          return { instanceId: ++closes === 1 ? 'replacement' : instanceId, cleanup: 'confirmed', exited: true };
        },
      }) },
    });
    const { act, list } = await fixture({ dispatch });
    const task = act(start);
    await Promise.race([entered.promise, task]);
    if (outcome === 'cancel') {
      await act({ type: 'stop', commandId: 'stop', id: list()[0].id });
      gate.resolve();
    }
    const { item } = await task, [child] = item.members;
    assert.equal(child.cleanupPending, true);
    assert.equal(child.status, 'unknown');
    assert.equal(child.reason, outcome === 'cancel' ? 'cancel_unconfirmed' :
      outcome === 'invalid' ? 'sensitive_input' : 'dispatch_unavailable');
    assert.equal(child.text, undefined);
    assert.equal(item.receipt.state, 'withheld');
    assert.equal(registry.liveCount(), 1);
    await act(cleanup(child.id));
    const [saved] = list()[0].members;
    assert.equal(saved.status, 'unknown');
    assert.equal(saved.reason, child.reason);
    assert.equal(saved.cleanupConfirmed, true);
    assert.equal(saved.canFollowUp, false);
    assert.equal(registry.liveCount(), 0);
    await assert.rejects(act(follow(child.id)), { code: 'followup_unavailable' });
    await assert.rejects(act(back(item.id)), { code: 'delivery_unavailable' });
    assert.equal((await act(start)).replayed, true);
    assert.equal(turns, 1);
    assert.equal(closes, 2);
    assert.doesNotMatch(JSON.stringify(list()), /password=hidden|private failure|material_changed/);
  });
}

test('verified material fans out once per target, survives reopening by reference only, follow-up is bound to one thread', async () => {
  const { createAgentMaterial } = await import('../server/agent-material/index.js');
  const cwd = testTemp('pi-agent-delegations-material-');
  const selection = { files: ['change.js'] }, source = createAgentMaterial({ cwd });
  fs.writeFileSync(path.join(cwd, 'change.js'), 'const reviewOnly = 1349;');
  const preview = await source.preview(selection);
  const approved = await source.verify(selection, preview.digest);
  const { dataDir, sent, deliveries, fresh, act, list } = await fixture();
  const command = { type: 'delegate', commandId: 'batch', members: [member,
    { target: 'pi', model: 'second', prompt: 'check regressions' }], material: approved };
  const { item } = await act(command);
  assert.equal(item.status, 'completed');
  assert.equal(item.receipt.state, 'pending');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(x => x.msg.material), [approved, approved]);
  assert.notEqual(sent[0].msg.commandId, sent[1].msg.commandId);
  assert.deepEqual(sent.map(x => x.msg.target), ['codex', 'pi']);
  assert.equal((await fresh().act(parent, command)).replayed, true);
  assert.equal(sent.length, 2);
  assert.equal(list()[0].members[0].text, 'codex review');
  assert.deepEqual(fresh().read(parent).items, list());
  assert.equal(deliveries.length, 0);
  const file = fs.readdirSync(dataDir, { recursive: true }).find(f => f.endsWith('.json'));
  const ledger = fs.readFileSync(path.join(dataDir, file), 'utf8');
  assert.doesNotMatch(ledger, /reviewOnly|change\.js|review receipts|check regressions/);
  assert.ok(ledger.includes(approved.digest));
  const next = { ...follow(item.members[0].id), material: approved };
  await assert.rejects(act({ ...next, material: { ...approved, text: 'changed' } }), { code: 'material_changed' });
  await assert.rejects(act({ ...next, target: 'pi' }), { code: 'invalid_command' });
  const answer = await act(next);
  assert.equal(answer.item.status, 'completed');
  assert.equal(sent.length, 3);
  assert.equal(sent[2].msg.threadId, item.members[0].threadId);
  assert.equal(sent[2].msg.target, 'codex');
  await assert.rejects(act({ ...next, commandId: 'other' }), { code: 'turn_consumed' });
  await act(back(item.id));
  await act(back(answer.item.id, 'tool'));
  const bodies = deliveries.map(d => JSON.parse(d.text));
  assert.deepEqual(bodies.map(b => b.members.length), [2, 1]);
  assert.equal(bodies[1].members[0].id, answer.item.members[0].id);
  assert.equal(list()[0].receipt.deliveryDigest, hash(deliveries[0].text));
  assert.equal(list()[0].members[0].resultDigest, hash('codex review'));
});

test('manual, tool and authorized automatic paths compete for the same durable receipt in two windows', async () => {
  for (const winner of ['tool', 'manual', 'auto']) {
    const held = Promise.withResolvers(), bodies = [];
    const { act, fresh, list } = await fixture({ deliver: async (_, body) => { bodies.push(body); return held.promise; } });
    const { item } = await act({ ...start, autoReturn: true });
    const sending = act(back(item.id, winner));
    const other = fresh();
    assert.equal(list()[0].receipt.state, 'sending');
    for (const mode of ['manual', 'auto', 'tool']) {
      const result = await other.act(parent, back(item.id, mode));
      assert.equal(result.replayed, true);
      assert.equal(result.item.receipt.deliveryId, item.receipt.deliveryId);
      assert.equal(result.item.members[0].text, undefined);
    }
    held.resolve({ accepted: true });
    assert.equal((await sending).item.receipt.state, 'accepted');
    assert.equal((await fresh().act(parent, back(item.id, 'auto'))).item.receipt.state, 'accepted');
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].deliveryId, item.receipt.deliveryId);
    assert.equal(list()[0].receipt.mode, winner);
  }
});

test('busy before write reopens only the same delivery for a fresh manual claim across windows', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers(), calls = [];
  const { act, fresh, list } = await fixture({ deliver: (_, body) => {
    calls.push(body);
    return calls.length === 1 ? first.promise : second.promise;
  } });
  const { item } = await act({ ...start, autoReturn: true });
  const send = { ...back(item.id), revision: item.revision };
  const pending = act(send);
  const loser = { ...send, commandId: 'other-window' };
  assert.equal((await fresh().act(parent, loser)).replayed, true);
  first.resolve({ accepted: false, notSent: true, reason: 'runtime_busy' });
  const busy = (await pending).item;
  assert.equal(busy.receipt.state, 'pending');
  assert.equal(busy.receipt.reason, 'runtime_busy');
  assert.equal(busy.receipt.deliveryId, item.receipt.deliveryId);
  assert.deepEqual(fresh().read(parent).items[0].receipt, busy.receipt);
  for (const cmd of [send, loser]) assert.equal((await act(cmd)).replayed, true);
  await assert.rejects(act({ ...send, revision: busy.revision }), { code: 'command_conflict' });
  await assert.rejects(act({ ...send, commandId: 'stale' }), { code: 'conflict' });
  for (const mode of ['auto', 'tool']) {
    await assert.rejects(act({ ...back(item.id, mode), revision: busy.revision }), { code: 'delivery_unavailable' });
  }
  assert.equal(calls.length, 1);
  const retry = { ...send, revision: busy.revision, commandId: 'retry' };
  const winner = fresh().act(parent, retry);
  assert.equal(list()[0].receipt.state, 'sending');
  assert.equal(list()[0].receipt.reason, undefined);
  for (const cmd of [send, retry, { ...retry, commandId: 'racer' }]) assert.equal((await act(cmd)).replayed, true);
  second.resolve({ accepted: true });
  assert.equal((await winner).item.receipt.state, 'accepted');
  assert.equal(list()[0].receipt.reason, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
});

test('zero-send stop refusals remain manually retryable', async () => {
  let calls = 0;
  const { act, fresh, list } = await fixture({ deliver: () => {
    calls++;
    return calls === 1
      ? { accepted: false, notSent: true, reason: 'stop_in_progress' }
      : { accepted: true };
  } });
  const { item } = await act({ ...start, autoReturn: true });
  const first = await act({ ...back(item.id), commandId: 'stop-guard', revision: item.revision });
  assert.equal(first.item.receipt.state, 'pending');
  assert.equal(first.item.receipt.reason, 'stop_in_progress');
  assert.equal(calls, 1);
  await assert.rejects(act({ ...back(item.id, 'auto'), commandId: 'auto', revision: first.item.revision }),
    { code: 'delivery_unavailable' });
  const retry = await fresh().act(parent, { ...back(item.id), commandId: 'manual-retry', revision: first.item.revision });
  assert.equal(retry.item.receipt.state, 'accepted');
  assert.equal(calls, 2);
  assert.equal(list()[0].receipt.reason, undefined);
});

test('busy labels without explicit proof of non-delivery keep the claim closed', async () => {
  for (const result of [undefined, { accepted: false }, { accepted: false, reason: 'runtime_busy' },
    { notSent: true, reason: 'runtime_busy' }, { accepted: false, notSent: 'true', reason: 'runtime_busy' },
    { accepted: false, notSent: true, reason: 'other' }, Object.assign(Error('runtime_busy'), { code: 'runtime_busy' }),
    Object.assign(Error('stop_in_progress'), { code: 'stop_in_progress' })]) {
    let calls = 0;
    const { act, fresh } = await fixture({ deliver: () => {
      calls++;
      if (result instanceof Error) throw result;
      return result;
    } });
    const { item } = await act(start);
    const { item: uncertain } = await act(back(item.id));
    assert.equal(uncertain.receipt.state, 'unknown');
    assert.equal(uncertain.receipt.reason, 'delivery_unconfirmed');
    const retry = { ...back(item.id), revision: uncertain.revision, commandId: 'again' };
    assert.equal((await fresh().act(parent, retry)).replayed, true);
    assert.equal(calls, 1);
  }
});

test('lost acknowledgement closes all return paths, even with a new key or rewritten body', async () => {
  let calls = 0;
  const { act, fresh, list } = await fixture({ deliver: () => { calls++; throw Error('lost'); } });
  const { item } = await act({ ...start, autoReturn: true });
  const cmd = back(item.id, 'manual');
  assert.equal((await act(cmd)).item.receipt.state, 'unknown');
  await assert.rejects(act({ ...cmd, text: 'rewrite' }), { code: 'invalid_command' });
  await assert.rejects(act({ ...cmd, mode: 'auto' }), { code: 'command_conflict' });
  for (const mode of ['tool', 'auto', 'manual']) {
    assert.equal((await fresh().act(parent, back(item.id, mode))).item.receipt.state, 'unknown');
  }
  assert.equal(list()[0].receipt.state, 'unknown');
  assert.equal(calls, 1);
});

test('late response for A cannot be returned through B or another epoch, even with the same command ID', async () => {
  const flight = Promise.withResolvers();
  let current = parent, calls = 0;
  const { service, act, list, deliveries } = await fixture({
    isCurrent: scope => Object.keys(parent).every(key => current[key] === scope[key]),
    dispatch: async (_, msg) => { calls++; await flight.promise; return completed(msg); },
  });
  const result = act(start);
  assert.equal((await act(start)).item.status, 'dispatching');
  for (const diff of [{ model: 'other' }, { target: 'pi' }, { prompt: 'changed' },
    { material: { ...material, text: 'different' } }, { autoReturn: true }]) {
    await assert.rejects(act({ ...start, ...diff }), { code: 'command_conflict' });
  }
  const id = list()[0].id;
  for (const key of Object.keys(parent)) {
    current = { ...parent, [key]: key === 'branchEpoch' ? 1 : 'foreign' };
    assert.deepEqual(service.read(current).items, []);
    assert.throws(list, { code: 'stale_parent' });
    await assert.rejects(act(back(id)), { code: 'stale_parent' });
    await assert.rejects(service.act(current, back(id)), { code: 'not_found' });
  }
  flight.resolve();
  await assert.rejects(result, { code: 'stale_parent' });
  current = parent;
  assert.equal((await act(start)).item.status, 'completed');
  assert.equal(list().length, 1);
  assert.equal(calls, 1);
  assert.equal(deliveries.length, 0);
  await assert.rejects(act(back(id, 'auto')), { code: 'auto_not_authorized' });
});

test('a late Stop after release cannot withdraw an answer that is ready for return', async () => {
  const { act, list } = await fixture();
  const { item } = await act(start);
  await assert.rejects(act({ type: 'stop', id: item.id, commandId: 'late' }), { code: 'conflict' });
  assert.equal(list()[0].receipt.state, 'pending');
  assert.equal((await act(back(item.id))).item.receipt.state, 'accepted');
});

test('group stop fences late results and aborts every live attempt without claiming process cleanup', async () => {
  const held = Promise.withResolvers(), signals = [];
  const { fresh, act, list, deliveries } = await fixture({ dispatch: async (_, msg, { signal }) => {
    signals.push(signal); await held.promise; return completed(msg);
  } });
  const pending = act({ type: 'delegate', commandId: 'group', members: [member, { ...member, target: 'pi' }],
    material, autoReturn: true });
  const { id } = list()[0];
  await fresh().act(parent, { type: 'stop', id, commandId: 'stop' });
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true]);
  held.resolve();
  assert.equal((await pending).item.status, 'stop_requested');
  assert.equal(list()[0].receipt.state, 'withheld');
  for (const mode of ['tool', 'manual', 'auto']) await assert.rejects(act(back(id, mode)));
  await assert.rejects(act(follow(list()[0].members[0].id)), { code: 'followup_unavailable' });
  assert.equal(deliveries.length, 0);
});

test('losing the Stop write acknowledgement cancels immediately, even before a replay', async () => {
  const held = Promise.withResolvers();
  let turns = 0;
  const { dataDir, act, fresh, list, createStoreDisk } = await fixture({ dispatch: async (_, msg, { signal }) => {
    await held.promise;
    if (!signal.aborted) turns++;
    return completed(msg);
  } });
  const pending = act(start);
  const { id } = list()[0];
  const { createLedger } = await import('../server/agent-delegations/ledger.js');
  const disk = createLedger(dataDir, fixtureDisk(createStoreDisk));
  const lossy = fresh({ ledger: { ...disk, update(...args) {
    disk.update(...args);
    throw Error('lost acknowledgement');
  } } });
  const stop = { type: 'stop', commandId: 'halt', id };
  await assert.rejects(lossy.act(parent, stop), /lost acknowledgement/);
  held.resolve();
  assert.equal((await pending).item.receipt.state, 'withheld');
  assert.equal(turns, 0);
  assert.equal((await act(stop)).replayed, true);
});

test('a sibling finishing between read and stop cannot prevent cancelling the active child', async () => {
  const held = Promise.withResolvers();
  let signal;
  const { act, list } = await fixture({ dispatch: async (_, msg, options) => {
    if (msg.target === 'pi') { signal = options.signal; await held.promise; }
    return completed(msg);
  } });
  const task = act({ type: 'delegate', commandId: 'pair', members: [member, { ...member, target: 'pi' }], material });
  const [{ id, revision }] = list();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(list()[0].revision > revision);
  await act({ type: 'stop', commandId: 'halt', id, revision });
  assert.equal(signal.aborted, true);
  held.resolve();
  assert.equal((await task).item.receipt.state, 'withheld');
});

test('partial dispatch reports uncertainty, withholds automatic wake and never includes errors or partial text', async () => {
  let count = 0;
  const { act, list, deliveries } = await fixture({ dispatch: async (_, msg) => {
    count++;
    if (msg.target === 'pi') throw Error('raw driver error');
    if (msg.target === 'unconfirmed') return { ...completed(msg, 'partial result'), status: 'running' };
    if (msg.target === 'invalid') return { ...completed(msg), turnId: '' };
    if (msg.target === 'sensitive') return completed(msg, 'password=example123');
    return completed(msg);
  } });
  const cmd = { type: 'delegate', commandId: 'batch', autoReturn: true, material,
    members: ['codex', 'pi', 'unconfirmed', 'invalid', 'sensitive'].map(target => ({ ...member, target })) };
  const { item } = await act(cmd);
  assert.equal(item.status, 'partial');
  assert.deepEqual(item.members.map(row => row.status), ['completed', 'unknown', 'unknown', 'unknown', 'unknown']);
  await assert.rejects(act(back(item.id, 'auto')), { code: 'auto_not_authorized' });
  await act(back(item.id));
  await act(cmd);
  assert.equal(count, 5);
  assert.equal(deliveries.length, 1);
  assert.doesNotMatch(JSON.stringify([list(), deliveries]), /raw driver|partial result|example123/);
});

test('the server-normalized tool intent and the same direct UI intent share one dispatch', async () => {
  const { commandOf, parentScope } = await import('../server/agent-delegations/contract.js');
  const { service, sent, list } = await fixture();
  const normalized = commandOf(start);
  const calls = await Promise.all([service.act(parentScope(parent), normalized), service.act(parent, start)]);
  assert.equal(calls[0].item.id, calls[1].item.id);
  assert.equal(sent.length, 1);
  assert.equal(list().length, 1);
  assert.equal(list()[0].receipt.state, 'pending');
});

test('driver rejection, wrong thread and replayed turns are never promoted to completion', async () => {
  for (const variant of ['thread_mismatch', 'duplicate_result']) {
    const { act, list } = await fixture({ dispatch: async (_, msg) => ({
      status: 'completed', text: 'reply', threadId: msg.threadId && variant === 'thread_mismatch' ? 'foreign' : 'original',
      turnId: 'same',
    }) });
    const first = await act(start);
    const next = await act(follow(first.item.members[0].id));
    assert.equal(next.item.status, 'unknown');
    assert.equal(next.item.members[0].reason, variant);
    assert.equal(list()[1].members[0].text, undefined);
    assert.equal(next.item.receipt.state, 'withheld');
  }
  const { act, list } = await fixture({ dispatch: () => {
    throw Object.assign(Error('provider-private'), { code: 'isolation_unverified' });
  } });
  const blocked = await act(start);
  assert.equal(blocked.item.members[0].reason, 'isolation_unverified');
  assert.doesNotMatch(JSON.stringify(list()), /provider-private/);
});

test('a batch waits for all members, preserves order and snapshots the caller before the first await', async () => {
  const pending = Promise.withResolvers();
  const called = [];
  const { act, list, deliveries } = await fixture({ dispatch: async (_, msg) => {
    called.push(msg);
    if (msg.target === 'pi') await pending.promise;
    return completed(msg, msg.target);
  } });
  const command = structuredClone({ type: 'delegate', commandId: 'order', members: [{ ...member, target: 'pi' }, member],
    material, autoReturn: true });
  const task = act(command);
  command.material.text = 'new unapproved version';
  command.members[0].target = 'other';
  await new Promise(resolve => setImmediate(resolve));
  const row = list()[0];
  assert.deepEqual(row.members.map(m => m.status), ['dispatching', 'completed']);
  await assert.rejects(act(back(row.id, 'auto')), { code: 'delivery_unavailable' });
  assert.equal(deliveries.length, 0);
  pending.resolve();
  await task;
  await act(back(row.id, 'auto'));
  assert.equal(called[0].material.text, material.text);
  assert.deepEqual(JSON.parse(deliveries[0].text).members.map(m => m.text), ['pi', 'codex']);
});

test('late delivery response stays tied to A, including when its caller is stale', async () => {
  const held = Promise.withResolvers();
  let current = true, sends = 0;
  const { act, list } = await fixture({ isCurrent: () => current, deliver: () => { sends++; return held.promise; } });
  const { item } = await act(start);
  const sending = act(back(item.id));
  current = false;
  held.resolve({ accepted: true });
  await assert.rejects(sending, { code: 'stale_parent' });
  current = true;
  assert.equal(list()[0].receipt.state, 'accepted');
  assert.equal((await act(back(item.id, 'tool'))).replayed, true);
  assert.equal(sends, 1);
});

test('read is inert, permissions and material fail closed, revisions protect explicit actions', async () => {
  const { act, dataDir, fresh, sent, list } = await fixture();
  assert.deepEqual(list(), []);
  assert.deepEqual(fs.readdirSync(dataDir), []);
  for (const isCurrent of [undefined, () => false, () => { throw Error(); }, async () => true, async () => { throw Error('not sync'); }]) {
    await assert.rejects(fresh({ isCurrent }).act(parent, start), { code: 'stale_parent' });
  }
  await assert.rejects(fresh({ createStoreDisk: undefined }).act(parent, start), { code: 'ledger_unavailable' });
  await assert.rejects(fresh({ dispatch: null }).act(parent, start), { code: 'dispatch_unavailable' });
  for (const bad of [{ excluded: [{ reason: 'secret' }] }, { truncated: true }, { included: [] },
    { text: 'Bearer privatevalue' }, { text: 'secret=abcdef' }, { file: 'untouched' }]) {
    await assert.rejects(act({ ...start, material: { ...material, ...bad } }));
  }
  await assert.rejects(act({ ...start, workspaceId: 'guess' }));
  await assert.rejects(act({ ...start, prompt: 'token=hidden' }));
  assert.equal(sent.length, 0);
  const { item } = await act(start);
  await assert.rejects(fresh({ deliver: null }).act(parent, back(item.id)), { code: 'delivery_unavailable' });
  await assert.rejects(act({ ...back(item.id), revision: item.revision - 1 }), { code: 'conflict' });
  await assert.rejects(act(back(item.id, 'auto')), { code: 'auto_not_authorized' });
  assert.equal(list()[0].receipt.state, 'pending');
});

test('stop one reviewer, retain late local evidence and return only its sibling', async () => {
  const wait = Promise.withResolvers(), signals = [];
  const { list, act, deliveries } = await fixture({ dispatch: async (_, msg, { signal }) => {
    signals.push(signal);
    await wait.promise;
    return completed(msg, msg.target + ' response');
  } });
  const task = act({ type: 'delegate', commandId: 'pair', members: [member, { ...member, target: 'pi' }],
    material, autoReturn: true });
  const [{ id, members }] = list();
  const stop = { type: 'stop', id, commandId: 'one', memberId: members[0].id };
  await assert.rejects(act({ ...stop, memberId: 'absent' }), { code: 'conflict' });
  assert.equal((await act(stop)).item.members[0].stopRequested, true);
  assert.equal((await act(stop)).replayed, true);
  assert.deepEqual(signals.map(s => s.aborted), [true, false]);
  wait.resolve();
  const { item } = await task;
  assert.equal(item.status, 'partial');
  assert.equal(list()[0].members[0].text, 'codex response');
  assert.equal(deliveries.length, 0);
  await assert.rejects(act(follow(members[0].id)), { code: 'followup_unavailable' });
  await act(back(id));
  assert.doesNotMatch(deliveries[0].text, /codex response/);
  assert.match(deliveries[0].text, /pi response/);
});

test('role invitations serialize the shared Codex lease, recheck revocation and honour a queued stop', async () => {
  for (const mode of ['complete', 'revoke', 'stop']) {
    const gate = Promise.withResolvers(), calls = [];
    let revoked = false;
    const { service, list, act } = await fixture({ roleCurrent: () => !revoked, dispatch: async (_, msg) => {
      calls.push(msg.id);
      if (calls.length === 1) await gate.promise;
      return completed(msg, 'done');
    } });
    const members = ['first', 'second'].map(id => ({ ...member, role: { name: id, version: 1, id } }));
    const command = { type: 'delegate', commandId: 'roles', members, material };
    await assert.rejects(act(command), { code: 'invalid_command' });
    const result = service.act(parent, command, { resolvedRoles: true });
    const [item] = list();
    assert.equal(item.members[1].status, 'dispatching');
    assert.equal(calls.length, 1);
    if (mode === 'revoke') revoked = true;
    if (mode === 'stop') await act({ type: 'stop', id: item.id, memberId: item.members[1].id, commandId: 'stop' });
    gate.resolve();
    assert.equal((await result).item.status, mode === 'complete' ? 'completed' : 'partial');
    assert.equal(calls.length, mode === 'complete' ? 2 : 1);
  }
});
