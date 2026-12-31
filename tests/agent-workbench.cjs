'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { createConversations } = require('../server/agent-platform/conversations.js');
const { selectionFor, selectionOf, workbenchCatalog } = require('../server/agent-platform/catalog.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');
const grok = 'grok/grok-4.7', other = MAGPIE_MODELS[0], pi = 'magpie/' + grok;
const identity = 'a'.repeat(64);
const evidence = agent => ({ source: agent, transport: agent === 'pi' ? 'rpc' : 'stdio',
  scope: 'dedicated', handshake: 'yes', production: true, account: 'local', catalog: 'yes', version: '0.180.0' });
const catalog = agent => ({ available: true, evidence: evidence(agent),
  models: (agent === 'pi' ? [pi] : MAGPIE_MODELS).map(id => ({ id, name: id })) });
const ask = (model, row, prompt = 'synthetic question') => ({ model, id: row?.id, revision: row?.revision ?? 0,
  prompt, selection: selectionFor(model === pi ? 'pi' : 'codex', model), commandId: randomUUID(), confirm: true });

test('model service and execution adapter have distinct status, no inferred price, login, tools or reasoning', () => {
  const info = { available: true, model: pi, version: '1.12.0' };
  const { agents, providers, models } = workbenchCatalog(catalog('codex'), info);
  assert.deepEqual(agents.map(a => a.id), ['codex', 'pi', 'claude', 'antigravity', 'gemini', 'opencode']);
  assert.equal(providers.find(p => p.id === 'grok').modelCount, 1);
  assert.deepEqual(models.filter(m => m.provider === 'grok').map(m => m.agent), ['codex', 'pi']);
  for (const m of models) {
    assert.equal(m.cost, null);
    assert.equal(m.contextWindow, null);
    assert.deepEqual(m.tools, []);
    assert.deepEqual(m.reasoning, ['default']);
  }
  assert.ok(agents.slice(2).every(a => !a.available && !a.enabled && a.account === 'unknown'));
  assert.ok(!workbenchCatalog(catalog('codex'), info, false).models.length);
  assert.ok(!workbenchCatalog({}, { ...info, model: 'magpie/other' }).models.length);
  assert.equal(workbenchCatalog({}, info).models[0].agent, 'pi');
  assert.equal(workbenchCatalog({}, null).providers.find(p => p.id === 'grok').available, false);
});

test('a provider name, extra field, project runtime, model alias or permission cannot grant a combination', () => {
  const base = ask(grok);
  for (const patch of [{ provider: 'claude' }, { agent: 'pi' }, { agent: 'pi-runtime' }, { model: pi },
    { tools: ['read'] }, { permission: 'full' }, { reasoning: 'high' }, { cwd: '.' }, { headers: {} }]) {
    assert.throws(() => selectionOf({ ...base, selection: { ...base.selection, ...patch } }), { code: 'invalid_request' });
  }
  assert.throws(() => selectionOf({ ...ask(pi), selection: undefined }), { code: 'invalid_request' });
  assert.throws(() => selectionOf({ ...base, selection: null }), { code: 'invalid_request' });
});

// Exercise the adapter contract after native protocol normalization. The
// separate stdio/RPC suites and opt-in live run exercise the native boundary.
function world() {
  const scope = { cwd: fs.realpathSync.native(testTemp('pi-workbench-')), projectId: 'p', workspaceId: 'w', workspaceEpoch: 1 };
  let data = { revision: 0, chats: [], commands: [] };
  const journal = { verify() {}, read: () => structuredClone(data), change(_, update) {
    const next = structuredClone(data);
    update(next);
    next.revision++;
    data = structuredClone(next);
  } };
  const starts = [], turns = new Map(), inputs = [];
  const control = { qualified: true, gateway: true, enabled: true };
  const registry = { async reserveExternal({ cwd, cleanup }) {
    const instanceId = randomUUID();
    return { cwd, instanceId, assertCurrent() {}, async release() {
      await cleanup({ instanceId });
      await cleanup.disposeTemporary?.();
      if (control.cleanup) throw Error('pending');
    } };
  } };
  const driver = agent => ({ onEvent, instanceId }) => {
    let threadId, end;
    return {
      probe: () => catalog(agent),
      start(input) {
        threadId = input.threadId ?? control.reuse ?? randomUUID();
        starts.push({ ...input, agent, threadId, resume: !!input.threadId });
        if (!turns.has(threadId)) turns.set(threadId, []);
        return { threadId, model: input.model };
      },
      history: ({ threadId: requested }) => ({ threadId: requested, turns: structuredClone(turns.get(requested)) }),
      async turn({ text }) {
        inputs.push(text);
        if (control.reject) throw Object.assign(Error('rejected'), { acceptance: 'rejected' });
        const turnId = randomUUID();
        const event = { instanceId, threadId, turnId, source: agent, scope: 'dedicated' };
        onEvent({ ...event, type: 'accepted', seq: 1 });
        onEvent({ ...event, type: 'delta', seq: 2, text: 'stream' });
        if (control.unknown) throw Error('lost');
        if (control.started) await new Promise(resolve => { end = resolve; control.started.resolve(); });
        const status = end ? 'interrupted' : control.failed ? 'failed' : 'completed';
        const answer = status === 'completed' ? 'answer' : '';
        turns.get(threadId).push({ turnId, status, messages: [
          { role: 'user', text }, { role: 'assistant', text: answer }] });
        onEvent({ ...event, type: 'terminal', status, seq: 3 });
        return { turnId, status, text: answer };
      },
      interrupt() { end(); }, close() {},
    };
  };
  const status = () => ({ available: control.qualified, model: pi });
  const profileFor = (_, materialDigest) => ({
    identity, cwd: scope.cwd, model: pi, materialDigest, claim: () => ({ identity }), dispose() {},
  });
  const open = () => createConversations({ journal, registry, current: s => s === scope,
    createDriver: driver('codex'), enabled: () => control.enabled, profileFor,
    pi: { status, catalog: () => ({ available: control.gateway, model: pi }), profileFor, createDriver: driver('pi') } });
  return { scope, open, starts, turns, inputs, control, data: () => data };
}

test('same chat changes provider, model and agent, reopens, resumes only its latest segment, replays old command', async () => {
  const { scope, open, starts, inputs } = world();
  const first = ask(grok, null, 'one');
  let row = await open().submit(scope, first);
  for (const model of [grok, other, pi, pi, grok, grok]) {
    const next = await open().submit(scope, ask(model, row, 'new'));
    assert.equal(next.id, row.id);
    row = next;
  }
  assert.deepEqual(starts.map(s => s.resume), [false, true, false, false, false, false, true]);
  assert.deepEqual(row.turns.map(t => t.execution.model), [grok, grok, other, pi, pi, grok, grok]);
  assert.deepEqual(row.turns.map(t => t.execution.context), starts.map(s => s.resume ? 'resume' : 'fresh'));
  assert.deepEqual(row.turns.map(t => t.execution.provider), ['grok', 'grok', 'workbuddy', 'grok', 'grok', 'grok', 'grok']);
  assert.deepEqual(inputs, ['one', 'new', 'new', 'new', 'new', 'new', 'new']);
  const old = ask(grok, row);
  delete old.selection;
  await assert.rejects(open().submit(scope, old), { code: 'conflict' });
  const replay = await open().submit(scope, first);
  assert.equal(replay.model, grok);
  assert.equal(replay.revision, 1);
  assert.deepEqual(replay.turns, row.turns.slice(0, 1));
  await assert.rejects(open().submit(scope, { ...ask(pi), commandId: first.commandId }), { code: 'conflict' });
  assert.equal(inputs.length, 7);
});

test('old single binding keeps its provenance after a switch and never resumes a retired native thread', async () => {
  const { scope, open, starts, control, data, inputs } = world();
  const request = ask(other);
  delete request.selection;
  const first = await open().submit(scope, request);
  delete data().chats[0].turns[0].execution;
  delete data().commands[0].execution;
  const next = await open().submit(scope, ask(grok, first));
  assert.equal(next.turns[0].execution.model, other);
  const replay = await open().submit(scope, request);
  assert.equal(replay.model, other);
  assert.equal(replay.execution.provider, 'workbuddy');
  control.reuse = starts[0].threadId;
  await assert.rejects(open().submit(scope, ask(other, next)), { code: 'conflict' });
  assert.equal(inputs.length, 2);
  assert.equal((await open().submit(scope, ask(grok, next))).revision, 3);
  assert.equal(starts.at(-1).resume, true);
});

test('rejection preserves previous native binding, invalid routes and Pi command prefixes fail before sending', async () => {
  const { scope, open, control, inputs, starts } = world();
  const initial = await open().submit(scope, ask(grok));
  control.reject = true;
  await assert.rejects(open().submit(scope, ask(other, initial)), { code: 'native_rejected' });
  control.reject = false;
  for (const text of ['/quit', ' !cmd', '@file']) {
    await assert.rejects(open().submit(scope, ask(pi, initial, text)), { code: 'permission_denied' });
  }
  control.qualified = false;
  await assert.rejects(open().submit(scope, ask(pi, initial)), { code: 'qualification_required' });
  control.qualified = true;
  control.gateway = false;
  await assert.rejects(open().submit(scope, ask(pi, initial)), { code: 'model_unavailable' });
  control.gateway = true;
  const next = await open().submit(scope, ask(grok, initial));
  assert.equal(starts.at(-1).threadId, starts[0].threadId);
  assert.equal(inputs.length, 3);
  control.enabled = false;
  assert.equal((await open().submit(scope, ask(pi, next))).turns.at(-1).execution.agent, 'pi');
});

test('Pi cancellation, terminal failure, unknown delivery and cleanup are separate states', async () => {
  const { scope, open, control, inputs } = world();
  const service = open();
  const request = ask(pi);
  control.started = Promise.withResolvers();
  const pending = service.submit(scope, request);
  await control.started.promise;
  const [{ id }] = service.read(scope).items;
  const { live } = service.read(scope, id);
  assert.equal(live.execution.agent, 'pi');
  assert.equal(live.text, 'stream');
  await assert.rejects(service.interrupt(scope, id, 'other'), { code: 'missing' });
  await service.interrupt(scope, id, request.commandId);
  const first = await pending;
  assert.equal(first.turns[0].status, 'interrupted');
  control.started = null;
  control.failed = control.cleanup = true;
  const second = ask(pi, first);
  await assert.rejects(service.submit(scope, second), { code: 'cleanup_pending' });
  assert.equal(service.read(scope, id).turns.at(-1).status, 'failed');
  assert.equal(service.read(scope, id).cleanupRetryable, true);
  control.failed = control.cleanup = false;
  await service.cleanup(scope, id);
  const next = await service.submit(scope, second);
  assert.equal(inputs.length, 2);
  control.unknown = true;
  const lost = ask(pi, next);
  await assert.rejects(service.submit(scope, lost), { code: 'unknown' });
  await assert.rejects(open().submit(scope, lost), { code: 'unknown' });
  await assert.rejects(open().submit(scope, ask(grok, next)), { code: 'conflict' });
  assert.equal(open().read(scope, id).status, 'unknown');
  assert.equal(inputs.length, 3);
});

test('HTTP probe exposes unavailable rows, rejects client authority and never grants a tool from selection', async t => {
  const f = await fixture();
  t.after(f.close);
  const invoke = (method, params) => f.request(f.a, 'conversations', method, params);
  const result = await invoke('probe');
  assert.ok(result.ok);
  assert.equal(result.result.catalog.models.length, 0);
  assert.ok(result.result.catalog.providers.some(p => p.id === 'antigravity' && !p.available));
  const request = ask(grok);
  for (const patch of [{ tools: ['bash'] }, { path: '..' }, { provider: 'pi' }, { agent: 'claude' }]) {
    const result = await invoke('submit', { ...request, selection: { ...request.selection, ...patch } });
    assert.equal(result.code, 'invalid_request');
  }
  assert.equal((await invoke('submit', request)).code, 'qualification_required');
  assert.deepEqual(f.actions, ['driver']);
});

test('HTTP keeps unleased Pi cleanup with the original conversation and Runtime generation', async t => {
  const root = fs.realpathSync.native(testTemp('pi-workbench-dispose-'));
  const cwd = require('node:path').join(root, 'work');
  fs.mkdirSync(cwd);
  let disposals = 0, attempts = 0;
  const f = await fixture({ compose({ registry }) {
    return { registry: { ...registry, reserveExternal() {
      attempts++;
      throw Object.assign(Error(), { code: 'workspace_in_use' });
    } }, qualification: {
      piChat: () => ({ available: true, model: pi }),
      piProfile: (_, materialDigest) => ({ identity, cwd, model: pi, materialDigest, claim: assert.fail,
        dispose: () => ({ temporaryRemoved: ++disposals > 1 }) }),
    }, readMagpieCatalog: async () => [{ id: grok }] };
  } });
  t.after(f.close);
  f.b.workspace = f.a.workspace;
  f.b.owner = { ...f.a.owner, conversationId: f.b.conversationId, sessionId: 's-B', runtimeId: 'rt-B' };
  const send = (record, method, params) => f.request(record, 'conversations', method, params);
  const command = ask(pi);
  assert.equal((await send(f.a, 'submit', command)).code, 'cleanup_pending');
  const [{ id }] = (await send(f.a, 'read')).result.items;
  const original = f.a.owner;
  for (const record of [f.b, f.a]) {
    if (record === f.a) f.a.owner = { ...original, runtimeGeneration: 'two' };
    const { result } = await send(record, 'read', { id });
    assert.equal(result.cleanupPending, true);
    assert.equal(result.cleanupRetryable, false);
    assert.equal((await send(record, 'cleanup', { id })).code, 'missing');
    assert.equal(disposals, 1);
  }
  f.a.owner = structuredClone(original);
  assert.equal((await send(f.a, 'read', { id })).result.cleanupRetryable, true);
  assert.equal((await send(f.a, 'cleanup', { id })).result.released, true);
  assert.equal((await send(f.a, 'submit', command)).code, 'workspace_in_use');
  assert.deepEqual([attempts, disposals], [1, 2]);
  assert.deepEqual(f.actions, []);
});

test('an occupied Codex directory cannot hide a separately qualified Pi model on HTTP', async t => {
  const root = fs.realpathSync.native(testTemp('pi-workbench-conflict-'));
  const cwd = require('node:path').join(root, 'work');
  fs.mkdirSync(cwd);
  let gateway = true;
  const f = await fixture({ compose({ registry }) {
    return { registry: { ...registry, reserveExternal: async () => {
      throw Object.assign(Error('busy'), { code: 'workspace_in_use' });
    } }, qualification: {
      enabled: () => true, chat: () => ({ identity, cwd, claim: assert.fail }),
      piChat: () => ({ available: true, model: pi }), piProfile: assert.fail,
    }, readMagpieCatalog: async () => gateway ? [{ id: grok }] : [] };
  } });
  t.after(f.close);
  const probe = async () => (await f.request(f.a, 'conversations', 'probe')).result.catalog;
  const first = await probe();
  assert.equal(first.agents.find(a => a.id === 'codex').reason, 'workspace_in_use');
  assert.deepEqual(first.models.map(m => m.id), [pi]);
  gateway = false;
  assert.equal((await probe()).models.length, 0);
});

test('the first recorded turn of a previously rejected empty thread is fresh and keeps sibling chats readable', async () => {
  const { scope, open, control, starts, data } = world();
  const sibling = await open().submit(scope, ask(pi));
  const rejected = ask(grok);
  control.reject = true;
  await assert.rejects(open().submit(scope, rejected), { code: 'native_rejected' });
  control.reject = false;
  const empty = open().read(scope).items.find(row => row.id !== sibling.id);
  assert.equal(empty.revision, 0);
  const first = await open().submit(scope, ask(grok, empty));
  assert.equal(starts.at(-1).threadId, starts.at(-2).threadId);
  assert.equal(first.turns[0].execution.context, 'fresh');
  assert.equal(data().commands.at(-1).execution.context, 'fresh');
  assert.equal(open().read(scope, sibling.id).revision, 1);
  assert.equal((await open().submit(scope, ask(grok, first))).turns[1].execution.context, 'resume');
  await assert.rejects(open().submit(scope, rejected), { code: 'native_rejected' });
  assert.equal(starts.length, 4);
});
