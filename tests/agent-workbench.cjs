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
test('live arithmetic evidence requires a complete correct answer, never a number echoed in the prompt', () => {
  const { correctSum, probes, diagnosticCode } = require('./fixtures/agent-workbench-probe.cjs');
  for (const [left, right] of probes) {
    const sum = left + right;
    assert.notEqual(sum, left);
    assert.notEqual(sum, right);
    for (const answer of [String(sum), '  ' + sum + '.\n', left + ' + ' + right + ' = ' + sum + '.', 'RESULT: ' + sum,
      'The result is **' + sum + '**.', '**' + sum + '**', left + ' + ' + right + ' = **' + sum + '**.',
      left + '+' + right + ' = ' + sum, left + ' + ' + right + '=' + sum,
      'The equation is ' + left + ' + ' + right + ' = ' + sum + '.', '**' + left + ' + ' + right + '=' + sum + '**']) {
      assert.equal(correctSum(answer, left, right), true);
    }
    for (const error of [left, right, left + ' + ' + right, left + ' + ' + right + ' = ' + (sum + 1),
      '1 + 0 = ' + sum, 'Is it ' + sum + '?', sum + ' or 8', sum + '\nActually 9.', sum + '.5',
      'The equation is ' + left + '+' + right + '=' + sum + ' or 4', '**' + left + '+' + right + '=' + sum,
      'The equation is ' + left + '+' + right + '=' + right, left + '+' + right + '=**' + sum,
      '-' + sum, 'RESULT: ' + sum + '1', 'I refuse. ' + sum, 'The result is **' + sum, '**' + sum + '0**', '', undefined]) {
      assert.equal(correctSum(error, left, right), false);
    }
  }
  assert.equal(correctSum('1 + 0 = 9', 1, 0), false);
  assert.equal(diagnosticCode('unknown host details'), 'unknown');
  assert.equal(diagnosticCode('constructor'), 'unknown');
  assert.equal(diagnosticCode('model_unavailable'), 'model_unavailable');
});
test('context probe verifies both opaque values in order without accepting a contradiction or extra text', () => {
  const { recallResult } = require('./fixtures/agent-workbench-probe.cjs');
  const testPair = reply => recallResult(reply, 'AECAF044', 'F655020E');
  for (const reply of ['AECAF044 F655020E', 'AECAF044  F655020E.', '**AECAF044** **F655020E**',
    'Label: AECAF044\nColor code: F655020E', 'AECAF044, F655020E', '`AECAF044 F655020E`']) {
    assert.equal(testPair(reply), 'verified', reply);
  }
  for (const reply of ['AECAF044 F6550200', 'FCFFEEEE AECAF044 F655020E', 'AECAF044F655020E',
    'AECAF044 F655020E or FCffffee', 'AECAF044', 'not AECAF044 F655020E', 'F655020E AECAF044',
    'AECAF044 F655020E 1234', '**AECAF044 F655020E', '', undefined]) {
    assert.notEqual(testPair(reply), 'verified');
  }
});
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
    control.onReserve?.();
    const instanceId = randomUUID();
    return { cwd, instanceId, assertCurrent() {}, async release() {
      await cleanup({ instanceId });
      await cleanup.disposeTemporary?.();
      if (control.cleanup) throw Error('pending');
    } };
  } };
  const driver = agent => ({ onEvent, instanceId, profile, cwd }) => {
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
        if (control.accepting) {
          await new Promise(resolve => { end = resolve; control.accepting.resolve(); });
          profile.authorize({ action: 'current', instanceId, identity, cwd, resumeThreadId: profile.resumeThreadId });
        }
        inputs.push(text);
        if (control.reject) throw Object.assign(Error('rejected'), { acceptance: 'rejected' });
        const turnId = randomUUID();
        const event = { instanceId, threadId, turnId, source: agent, scope: 'dedicated' };
        onEvent({ ...event, type: 'accepted', seq: 1 });
        onEvent({ ...event, type: 'delta', seq: 2, text: 'stream' });
        if (control.unknown) throw Error('lost');
        if (control.started) await new Promise(resolve => { end = resolve; control.started.resolve(); });
        const status = end ? 'interrupted' : control.failed ? 'failed' : 'completed';
        const answer = status === 'completed' ? control.answer ?? 'answer' : '';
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
    identity, cwd: scope.cwd, model: pi, materialDigest, claim: proof => ({ ...proof, identity }), dispose() {},
  });
  const open = () => createConversations({ journal, registry, current: s => s === scope,
    createDriver: driver('codex'), enabled: () => control.enabled, profileFor,
    pi: { status, catalog: () => ({ available: control.gateway, model: pi }), profileFor, createDriver: driver('pi') } });
  return { scope, open, starts, turns, inputs, control, data: () => data, driver, registry, profileFor };
}

function prepare(service, scope, command, policy = 'auto', material) {
  const { id, revision, model, prompt, selection } = command;
  const preview = service.prepareHandoff(scope, { id, revision, model, prompt, selection, policy }, material);
  return { ...command, handoff: preview.proof };
}

test('continuity is explicit, bounded and replayable across Codex → Pi → Codex → Codex → Pi → Codex', async () => {
  const { scope, open, inputs, starts, data } = world();
  const first = ask(grok, null, 'original blue');
  let row = await open().submit(scope, first);
  const second = ask(pi, row, 'now jade');
  const before = structuredClone(data());
  const preview = open().prepareHandoff(scope, { ...second, policy: 'auto' });
  assert.deepEqual(data(), before, 'preview cannot reserve, start or update a chat');
  assert.equal(inputs.length, 1);
  assert.equal(starts.length, 1);
  assert.deepEqual([preview.mode, preview.from, preview.through, preview.included], ['full', 0, 1, 1]);
  assert.match(preview.text, /original blue/);
  assert.match(preview.text, /answer/);
  assert.doesNotMatch(preview.text, /now jade/);
  assert.doesNotMatch(JSON.stringify(preview), new RegExp(starts[0].threadId));
  const authorized = { ...second, handoff: preview.proof };
  for (const patch of [{ prompt: 'other' }, { model: other, selection: selectionFor('codex', other) },
    { handoff: { ...preview.proof, policy: 'empty' } }, { handoff: { ...preview.proof, digest: '0'.repeat(64) } },
    { handoff: { ...preview.proof, version: 2 } }, { handoff: { ...preview.proof, text: 'client story' } }]) {
    await assert.rejects(open().submit(scope, { ...authorized, ...patch }), err => ['invalid_request', 'conflict'].includes(err.code));
  }
  assert.equal(inputs.length, 1);
  assert.deepEqual(data(), before);
  row = await open().submit(scope, authorized);
  assert.equal(row.turns[1].prompt, 'now jade');
  assert.equal(row.turns[1].handoff.mode, 'full');
  assert.equal(inputs[1], preview.text + second.prompt);
  assert.equal(row.turns[1].handoff.bytes, Buffer.byteLength(preview.text));
  assert.equal(data().version, 2);
  assert.doesNotMatch(JSON.stringify(row.turns[1].handoff), /original blue|"answer"/);
  assert.equal((await open().submit(scope, authorized)).revision, 2);
  await assert.rejects(open().submit(scope, ask(grok, row)), { code: 'conflict' });
  const back = prepare(open(), scope, ask(grok, row, 'recall'));
  row = await open().submit(scope, back);
  assert.equal(row.turns[2].execution.context, 'resume');
  assert.deepEqual([row.turns[2].handoff.mode, row.turns[2].handoff.from], ['delta', 1]);
  assert.equal(starts[2].threadId, starts[0].threadId);
  assert.match(inputs[2], /now jade/);
  assert.doesNotMatch(inputs[2], /original blue/);
  assert.ok(inputs[2].endsWith('recall'));
  row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'save coral')));
  assert.equal(starts[3].threadId, starts[0].threadId);
  assert.equal(inputs[3], 'save coral');
  assert.equal(row.turns[3].handoff.mode, 'resume');
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'add pearl')));
  assert.equal(starts[4].resume, false);
  assert.match(inputs[4], /original blue.*now jade.*recall.*save coral/s);
  assert.equal(inputs[4].match(/original blue/g).length, 1, 'no recursive handoff');
  row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'final')));
  assert.equal(starts[5].threadId, starts[0].threadId);
  assert.match(inputs[5], /add pearl/);
  assert.doesNotMatch(inputs[5], /original blue|now jade|save coral/);
  assert.equal(row.turns[5].handoff.from, 4);
  const replay = await open().submit(scope, back);
  assert.deepEqual(replay.turns, row.turns.slice(0, 3));
  assert.equal(inputs.length, 6);
  assert.equal(starts.length, 6);
  assert.equal(open().read(scope, row.id).turns.length, 6);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(starts[0].threadId));
});

test('a stale resume fails closed, explicit rebuild keeps history and supersedes the bad binding', async () => {
  const { scope, open, starts, turns, inputs, data } = world();
  let row = await open().submit(scope, ask(grok, null, 'old plan'));
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'updated plan')));
  const original = starts[0].threadId;
  const back = ask(grok, row, 'continue');
  const proof = prepare(open(), scope, back);
  turns.get(original)[0].messages[0].text = 'foreign';
  await assert.rejects(open().submit(scope, proof), { code: 'history_mismatch' });
  assert.equal(inputs.length, 2);
  assert.equal(open().read(scope, row.id).revision, 2);
  assert.equal(data().chats[0].suspended.length, 1);
  const rebuilt = prepare(open(), scope, { ...back, commandId: randomUUID() }, 'rebuild');
  row = await open().submit(scope, rebuilt);
  assert.equal(starts.at(-1).resume, false);
  assert.match(inputs.at(-1), /old plan.*updated plan/s);
  assert.doesNotMatch(inputs.at(-1), /foreign/);
  assert.notEqual(starts.at(-1).threadId, original);
  assert.equal(row.turns.at(-1).handoff.mode, 'full');
  assert.equal(data().chats[0].suspended.length, 0);
  const next = prepare(open(), scope, ask(pi, row, 'next'));
  const stale = prepare(open(), scope, ask(pi, row, 'stale'));
  row = await open().submit(scope, next);
  await assert.rejects(open().submit(scope, stale), { code: 'conflict' });
  assert.equal(inputs.length, 4);
  const final = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'confirm')));
  assert.equal(starts.at(-1).threadId, starts[2].threadId);
  assert.equal(final.turns.at(-1).handoff.from, 3);
});

test('handoff filters attachment-derived answers, private content and failed turns without replaying tool payloads', async () => {
  const { scope, open, inputs, control } = world();
  control.answer = 'echo of selected file';
  const material = { digest: 'a'.repeat(64), text: 'file only sentinel' };
  let row = await open().submit(scope, ask(grok, null, 'original'), material);
  control.answer = 'echo of selected file again';
  row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'second')));
  control.failed = true;
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'failed command')));
  control.failed = false;
  control.answer = 'password=synthetic';
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'third')));
  const next = ask(other, row, 'last');
  const preview = open().prepareHandoff(scope, { ...next, policy: 'auto' });
  assert.match(preview.text, /original.*second.*third/s);
  assert.doesNotMatch(preview.text, /file only|selected file|failed command|password|synthetic/);
  assert.equal(preview.included, 3);
  assert.equal(preview.answers, 0);
  assert.equal(preview.omitted, 1);
  assert.equal(preview.withheld, 3);
  await assert.rejects(open().submit(scope, { ...next, handoff: preview.proof }, material), { code: 'conflict' });
  assert.equal(inputs.length, 4);
  await open().submit(scope, { ...next, handoff: preview.proof });
  assert.equal(inputs.at(-1), preview.text + 'last');
});

test('an explicit empty context keeps old turns visible and prevents later automatic resurrection', async () => {
  const { scope, open, inputs, starts } = world();
  let row = await open().submit(scope, ask(grok, null, 'old private brief'));
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'checkpoint')));
  row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'new plan'), 'empty'));
  assert.equal(inputs.at(-1), 'new plan');
  assert.equal(starts.at(-1).resume, false);
  assert.equal(row.turns.at(-1).handoff.mode, 'empty');
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'new follow-up')));
  assert.match(inputs.at(-1), /new plan/);
  assert.doesNotMatch(inputs.at(-1), /old private brief|checkpoint/);
  assert.equal(row.turns[0].prompt, 'old private brief');
  assert.equal(row.turns.length, 4);
});

test('HTTP confirmation is bound to the originating owner and branch through final dispatch', async t => {
  const w = world();
  w.scope.cwd = require('node:path').join(w.scope.cwd, 'work');
  fs.mkdirSync(w.scope.cwd);
  const f = await fixture({ compose({ registry }) {
    return { registry: { ...registry, ...w.registry }, qualification: { enabled: () => true, chat: w.profileFor },
      drivers: { codex: w.driver('codex') } };
  } });
  t.after(f.close);
  f.b.workspace = f.a.workspace;
  f.b.owner = { ...f.a.owner, conversationId: f.b.conversationId, sessionId: 's-B', runtimeId: 'rt-B' };
  const call = (record, method, params, body) => f.request(record, 'conversations', method, params, { body });
  const first = await call(f.a, 'submit', ask(grok));
  assert.equal(first.ok, true, first.code);
  const command = ask(other, first.result);
  const { commandId, confirm, ...draft } = command;
  const preview = record => call(record, 'prepareHandoff', { ...draft, policy: 'auto' });
  const original = await preview(f.a);
  assert.equal(original.ok, true, original.code);
  command.handoff = original.result.proof;
  const old = f.a.branchEpoch++;
  assert.equal((await call(f.a, 'submit', command, { branchEpoch: old })).code, 'stale_workspace');
  for (const record of [f.a, f.b]) {
    assert.notDeepEqual((await preview(record)).result.proof, command.handoff);
    assert.equal((await call(record, 'submit', command)).code, 'conflict');
  }
  command.handoff = (await preview(f.a)).result.proof;
  w.control.onReserve = () => f.a.branchEpoch++;
  assert.equal((await call(f.a, 'submit', command)).code, 'stale_workspace');
  w.control.onReserve = null;
  command.commandId = randomUUID();
  command.handoff = (await preview(f.a)).result.proof;
  assert.equal(w.inputs.length, 1);
  assert.equal((await call(f.a, 'submit', command)).ok, true);
  assert.equal(w.inputs.length, 2);
});

for (const outcome of ['failed', 'interrupted']) test(outcome + ' reset retains the previous suspended context', async () => {
  const { scope, open, control, inputs, starts } = world();
  let row = await open().submit(scope, ask(grok, null, 'retain A'));
  row = await open().submit(scope, prepare(open(), scope, ask(other, row, 'retain B')));
  const service = open(), command = prepare(service, scope, ask(pi, row, 'discard'), 'empty');
  if (outcome === 'failed') control.failed = true;
  else control.started = Promise.withResolvers();
  const request = service.submit(scope, command);
  if (control.started) {
    await control.started.promise;
    await service.interrupt(scope, row.id, command.commandId);
  }
  row = await request;
  assert.equal(row.turns.at(-1).status, outcome);
  control.started = null;
  control.failed = false;
  const restore = ask(grok, row, 'continue');
  const plan = open().prepareHandoff(scope, { ...restore, policy: 'auto' });
  assert.equal(plan.mode, 'delta');
  assert.match(plan.text, /retain B/);
  assert.doesNotMatch(plan.text, /discard/);
  await open().submit(scope, { ...restore, handoff: plan.proof });
  assert.equal(starts[3].threadId, starts[0].threadId);
  assert.equal(inputs.length, 4);
});

test('a budget gap is named, recovered on the next resume and never retransmitted once covered', async () => {
  const { scope, open, inputs } = world();
  let row = await open().submit(scope, ask(grok, null, 'first'));
  for (const text of ['second', 'CORRECTION ' + 'q'.repeat(30000), 'latest ' + 'b'.repeat(20000)]) {
    row = await open().submit(scope, prepare(open(), scope, ask(other, row, text)));
  }
  const step = async model => (row = await open().submit(scope, prepare(open(), scope, ask(model, row))));
  await step(grok);
  assert.doesNotMatch(inputs.at(-1), /CORRECTION/);
  assert.deepEqual(row.turns.at(-1).handoff.missing, [3]);
  await step(grok);
  assert.match(inputs.at(-1), /CORRECTION/);
  assert.doesNotMatch(inputs.at(-1), /latest/);
  assert.deepEqual(row.turns.at(-1).handoff.recovered, [3]);
  await step(other);
  await step(grok);
  assert.doesNotMatch(inputs.at(-1), /CORRECTION/);
});

test('a failed fresh reset never retires an earlier successful thread of the same model', async () => {
  for (const switched of [false, true]) {
    const { scope, open, starts, control, inputs } = world();
    let row = await open().submit(scope, ask(grok, null, 'remember'));
    if (switched) row = await open().submit(scope, prepare(open(), scope, ask(other, row, 'correction')));
    control.failed = true;
    row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'failed reset'), 'empty'));
    control.failed = false;
    row = await open().submit(scope, prepare(open(), scope, ask(grok, row, 'continue')));
    assert.equal(starts.at(-1).threadId, starts[0].threadId);
    assert.equal(row.turns.at(-1).handoff.from, 1);
    assert.doesNotMatch(inputs.at(-1), /failed reset/);
    if (switched) assert.match(inputs.at(-1), /correction/);
  }
});

test('a changed or stripped handoff receipt cannot be read or replayed after reopening', async () => {
  const { scope, open, data } = world();
  const first = await open().submit(scope, ask(grok));
  const next = prepare(open(), scope, ask(pi, first), 'empty');
  const saved = await open().submit(scope, next);
  const turn = data().chats[0].turns.at(-1);
  const receipt = structuredClone(turn.handoff);
  for (const altered of [{ ...receipt, mode: 'full', from: 0, included: 1, bytes: 1 }, undefined]) {
    if (altered) turn.handoff = altered;
    else delete turn.handoff;
    assert.throws(() => open().read(scope, saved.id), { code: 'storage' });
    await assert.rejects(open().submit(scope, next), { code: 'storage' });
  }
});

test('Magpie restored history is included in preflight even when the new delta alone fits', async () => {
  const { scope, open, control, inputs } = world();
  control.answer = 'a'.repeat(32000);
  let row;
  for (let i = 0; i < 9; i++) {
    const command = ask(grok, row, i + 'b'.repeat(i === 0 || i === 8 ? 10999 : 27999));
    row = await open().submit(scope, row ? prepare(open(), scope, command) : command);
  }
  control.answer = 'ok';
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'c'.repeat(31000))));
  const next = ask(grok, row, 'resume');
  assert.throws(() => prepare(open(), scope, next), { code: 'handoff_limit' });
  assert.equal(inputs.length, 10);
  assert.equal(prepare(open(), scope, next, 'rebuild').handoff.policy, 'rebuild');
});

test('UTF-8 handoff prioritizes original and last correction, or requires a smaller input before admission', async () => {
  const { scope, open, inputs, control } = world();
  let row = await open().submit(scope, ask(grok, null, '首条要求'));
  control.answer = '旧'.repeat(7000);
  for (let i = 0; i < 6; i++) {
    row = await open().submit(scope, prepare(open(), scope, ask(grok, row, '中间' + i + '注'.repeat(3700))));
  }
  const latest = '最后修正' + '珠'.repeat(6000);
  row = await open().submit(scope, prepare(open(), scope, ask(grok, row, latest)));
  const next = ask(pi, row, '待做'.repeat(2900));
  const preview = open().prepareHandoff(scope, { ...next, policy: 'auto' });
  assert.ok(preview.omitted > 0 && preview.omitted + preview.included === row.turns.length);
  assert.ok(preview.text.includes('首条要求') && preview.text.includes(latest));
  assert.ok(Buffer.byteLength(preview.text + next.prompt) <= 64000);
  assert.throws(() => open().prepareHandoff(scope, { ...next, prompt: '满'.repeat(18000), policy: 'auto' }),
    { code: 'handoff_limit' });
  assert.equal(inputs.length, row.turns.length);
  const persisted = await open().submit(scope, { ...next, handoff: preview.proof });
  assert.equal(persisted.turns.at(-1).handoff.omitted, preview.omitted);
  assert.equal(inputs.at(-1), preview.text + next.prompt);
});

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

test('interrupt before acceptance still requires the original branch at native confirmation', async () => {
  const { open, scope, control, inputs } = world();
  const service = open();
  const row = await service.submit(scope, ask(grok));
  const command = prepare(service, scope, ask(grok, row));
  let current = true;
  control.accepting = Promise.withResolvers();
  const request = service.submit(scope, command, undefined, { assertCurrent() {
    if (!current) throw Object.assign(Error('moved'), { code: 'stale_workspace' });
  } });
  await control.accepting.promise;
  current = false;
  await service.interrupt(scope, row.id, command.commandId);
  await assert.rejects(request, { code: 'unknown' });
  assert.equal(inputs.length, 1);
  assert.equal(service.read(scope, row.id).revision, 1);
});

test('handoff integrity includes material provenance even if the outer snapshot is readable', async () => {
  const { open, scope, data } = world();
  const row = await open().submit(scope, ask(grok));
  const material = { digest: identity, text: 'attachment' };
  const command = prepare(open(), scope, ask(pi, row), 'auto', material);
  const result = await open().submit(scope, command, material);
  const preview = () => open().prepareHandoff(scope, { ...ask(other, result), policy: 'auto' });
  assert.equal(preview().withheld, 1);
  delete data().chats[0].turns.at(-1).materialDigest;
  assert.throws(preview, { code: 'storage' });
  await assert.rejects(open().submit(scope, command, material), { code: 'storage' });
});

test('deferred answers are sent once without resending a covered user question', async () => {
  const { open, scope, control, inputs } = world();
  let row = await open().submit(scope, ask(grok));
  control.answer = 'RESULT ' + 'z'.repeat(22000);
  row = await open().submit(scope, prepare(open(), scope, ask(pi, row, 'VALIDATE')));
  control.answer = 'ok';
  const step = async prompt => row = await open().submit(scope, prepare(open(), scope, ask(grok, row, prompt)));
  await step('字'.repeat(16000));
  assert.match(inputs.at(-1), /VALIDATE/);
  assert.doesNotMatch(inputs.at(-1), /RESULT/);
  assert.deepEqual(row.turns.at(-1).handoff.missingAnswers, [2]);
  await step('continue');
  assert.match(inputs.at(-1), /RESULT/);
  assert.doesNotMatch(inputs.at(-1), /VALIDATE/);
  assert.deepEqual(row.turns.at(-1).handoff.recovered, [2]);
  await step('next');
  assert.equal(inputs.at(-1), 'next');
});

for (const oversize of [true, false]) test('resume after gaps, oversize = ' + oversize, async () => {
  const { open, scope, inputs } = world();
  let row = await open().submit(scope, ask(grok));
  const step = async (model, prompt) => row = await open().submit(scope, prepare(open(), scope, ask(model, row, prompt)));
  for (const prompt of ['second', oversize ? '字'.repeat(17000) : 'q'.repeat(30000), 'r'.repeat(30000), 's'.repeat(30000)]) {
    await step(other, prompt);
  }
  await step(grok, 'x');
  assert.deepEqual(row.turns.at(-1).handoff.missing, [3, 4]);
  await step(grok, 'y');
  assert.deepEqual(row.turns.at(-1).handoff.recovered, [4]);
  assert.deepEqual(row.turns.at(-1).handoff.missing, [3]);
  await step(grok, 'z');
  if (oversize) {
    assert.deepEqual(row.turns.at(-1).handoff.missing, [3]);
    assert.equal(inputs.at(-1), 'z');
  } else assert.deepEqual(row.turns.at(-1).handoff.recovered, [3]);
  await step(grok, 'next');
  assert.equal(inputs.at(-1), 'next');
});

for (const small of [true, false]) test('legacy material needs actual restored relay bytes, small = ' + small, async () => {
  const { open, scope, data, inputs, starts, turns } = world();
  const material = { digest: identity, text: small ? 'ab' : '\x01'.repeat(10300) };
  let row;
  for (let i = 0; i < (small ? 5 : 8); i++) {
    row = await open().submit(scope, ask(grok, row), material);
    delete data().chats[0].turns.at(-1).wireBytes;
    delete data().chats[0].turns.at(-1).restoredBytes;
  }
  const { relayBody, relayHistory, relayLimit } = require('../server/agents/codex-magpie.js');
  const room = relayLimit - Buffer.byteLength(relayBody(grok, relayHistory(turns.get(starts[0].threadId)), ''));
  const command = ask(grok, row, small ? 'restore' : 'x'.repeat(room + 1));
  const preview = open().prepareHandoff(scope, { ...command, policy: 'auto' });
  assert.equal(preview.verifyRelay, true);
  const send = open().submit(scope, { ...command, handoff: preview.proof });
  if (small) assert.equal((await send).revision, 6);
  else {
    await assert.rejects(send, { code: 'handoff_limit' });
    const legacy = { ...command, commandId: randomUUID() };
    await assert.rejects(open().submit(scope, legacy), { code: 'handoff_limit' });
    assert.equal(inputs.length, 8);
    assert.equal(starts.length, 8);
    assert.equal(open().read(scope, row.id).status, 'idle');
    const exact = ask(grok, row, 'x'.repeat(room));
    assert.equal((await open().submit(scope, exact)).revision, 9);
  }
});

for (const legacy of [false, true]) test('optional recovery honors escaped relay room, legacy = ' + legacy, async () => {
  const { open, scope, data, inputs, starts, control } = world();
  let row;
  for (let i = 0; i < (legacy ? 8 : 10); i++) {
    const material = legacy ? { digest: identity, text: 'm'.repeat(58000) } : undefined;
    const command = ask(grok, row, legacy || i === 0 || i === 9 ? 'short' : '月'.repeat(19000));
    row = await open().submit(scope, command, material);
    if (legacy) {
      delete data().chats[0].turns.at(-1).wireBytes;
      delete data().chats[0].turns.at(-1).restoredBytes;
    }
  }
  const step = async (model, prompt) => {
    const command = ask(model, row, prompt);
    const preview = open().prepareHandoff(scope, { ...command, policy: 'auto' });
    row = await open().submit(scope, { ...command, handoff: preview.proof });
    assert.equal(inputs.at(-1), preview.text + prompt);
    return preview;
  };
  control.answer = 'VERIFIED ' + 'z'.repeat(22000);
  await step(other, 'check');
  control.answer = 'ok';
  assert.deepEqual((await step(grok, '字'.repeat(16000))).missingAnswers, [legacy ? 9 : 11]);
  for (const prompt of ['x', 'y']) {
    const preview = await step(grok, prompt);
    assert.deepEqual(preview.missingAnswers, [legacy ? 9 : 11]);
    assert.equal(preview.text, '');
    assert.equal(starts.at(-1).threadId, starts[0].threadId);
  }
});
