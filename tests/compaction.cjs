'use strict';

// Public Pi rpc-mode.ts (get_entries, compact) and session-manager.ts
// (CompactionEntry) at fae3cd3f. The last appended entry can be a sibling.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const runtime = { backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'A',
  workspaceEpoch: '2', conversationId: 'conversation', runtimeId: 'runtime', runtimeGeneration: '1', sessionId: 'native' };
const classic = { ...runtime, conversationId: 'classic-chat', repoId: null, runtimeId: 'bridge' };
const timestamp = '2026-11-01T12:34:56.789Z';
const epoch = 6;
const privateBytes = 'PRIVATE_FIXTURE_BYTES';
const message = (id, parentId, role = 'user') => ({ type: 'message', id, parentId, timestamp,
  message: { role, content: [{ type: 'text', text: 'same text' }], timestamp: Date.parse(timestamp) } });
const compacted = (id, parentId, firstKeptEntryId) => ({ type: 'compaction', id, parentId, timestamp,
  summary: 'summary ' + id, firstKeptEntryId, fromHook: false, tokensBefore: 14500, details: { hook: privateBytes },
  systemMessage: { content: privateBytes }, usage: { cost: 3 } });
function tree() {
  const entries = [message('u', null), message('a', 'u', 'assistant'), message('v', 'a'),
    compacted('one', 'v', 'v'), message('w', 'one'),
    { ...compacted('two', 'w', 'two'), fromHook: true }, message('leaf', 'two'),
    { ...compacted('other', 'a', 'a'), summary: privateBytes }];
  return { entries, leafId: 'leaf' };
}

async function request(handler, body, { url = '/api/compaction-summary', method = 'POST', owner } = {}) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method, url, headers: owner ? { 'x-pi-gui-owner': JSON.stringify(owner) } : {},
  });
  const result = { headers: {} };
  const res = { setHeader(k, v) { result.headers[k] = v; }, writeHead(status) { result.status = status; },
    end(text) { result.body = JSON.parse(text); } };
  await handler(req, res);
  return result;
}

test('Classic validates optional instructions and checks owner and activity after asynchronous admission', async () => {
  const { createRouter } = await import('../server/router.js');
  let owner = classic, busy = false, mutation = () => {}, branchEpoch = epoch;
  const sent = [];
  const route = createRouter({ auth: { denyRequest: () => null }, legacyScope: () => owner, classicEpoch: () => branchEpoch,
    commandAdmission: async () => { mutation(); return false; },
    rpc: { getState: () => ({ hasProject: true, classicRunActive: busy }), send: cmd => sent.push(cmd) } });
  const base = { type: 'compact', id: 'page-1', __bridgeRun: 1 };
  const send = (extra, submitted = classic) => request(route, { ...base, branchEpoch: epoch, ...extra }, { url: '/api/command', owner: submitted });
  const instructions = ' 保留假设\n' + '界'.repeat(4090);
  assert.equal(instructions.length, 4096);
  for (const extra of [{}, { customInstructions: '  \n' }, { customInstructions: instructions }]) {
    assert.equal((await send(extra)).status, 200);
  }
  assert.deepEqual(sent, [base, base, { ...base, customInstructions: instructions }]);
  for (const extra of [{ customInstructions: instructions + 'x' }, { customInstructions: null }, { customInstructions: [] },
    { customInstructions: {} }, { summary: 'forged' }, { details: {} }, { __bridgeRun: '1' }]) {
    assert.equal((await send(extra)).status, 400);
  }
  assert.equal((await send({}, null)).body.code, 'stale_runtime');
  for (const value of [undefined, -1, '6', null]) assert.equal((await send({ branchEpoch: value })).status, 400);
  mutation = () => { branchEpoch++; };
  assert.equal((await send({ customInstructions: 'before navigation' })).body.code, 'stale_history');
  mutation = () => {};
  assert.equal((await send({})).body.code, 'stale_history');
  branchEpoch = epoch;
  mutation = () => { busy = true; };
  assert.equal((await send({})).body.code, 'runtime_busy');
  mutation = () => { busy = false; owner = { ...classic, sessionId: 'changed' }; };
  assert.equal((await send({})).body.code, 'stale_runtime');
  assert.equal(sent.length, 3);
});

test('The Classic guard reserves preflight and cannot be released by a stale reply or an enclosing settled event', async () => {
  const { createPiActivity } = await import('../server/pi-activity.js');
  const activity = createPiActivity();
  const submit = id => activity.noteCommandAccepted({ type: 'compact', id, customInstructions: privateBytes });
  const response = id => activity.observe({ type: 'response', command: 'compact', id, success: false });
  submit('first');
  activity.observe({ type: 'agent_settled' });
  activity.observe({ type: 'compaction_end', reason: 'manual' });
  activity.observe({ type: 'compaction_end', reason: 'threshold' });
  assert.ok(activity.compacting() && activity.busy() && activity.state().busy);
  assert.ok(!JSON.stringify(activity.state()).includes(privateBytes));
  activity.observe({ type: 'compaction_start', reason: 'manual' });
  activity.observe({ type: 'compaction_end', reason: 'manual', aborted: true });
  assert.equal(activity.busy(), null);
  submit('second'); response('first');
  assert.equal(activity.compacting(), true);
  response('second');
  assert.equal(activity.compacting(), false);
  submit('third');
  activity.observe({ type: 'bridge_status', state: 'restarting' });
  assert.equal(activity.busy(), null);
  activity.noteCommandAccepted({ type: 'prompt', id: 'turn-1' });
  assert.equal(activity.state().admitted, true);
  activity.observe({ type: 'agent_start' });
  assert.equal(activity.state().pendingPrompt, false);
  assert.equal(activity.state().admitted, true);
  activity.observe({ type: 'agent_settled' });
  assert.equal(activity.state().admitted, false);
});

test('Runtime sends only admitted instructions, owns the request ID and rejects stale, busy or malformed compaction', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { readExecutionBranch } = await import('../server/execution-timeline.js');
  const { createCompactionReader } = await import('../server/compaction.js');
  const dir = testTemp('pi-compact-');
  const sent = [];
  let emit, moveDuring = '';
  const move = phase => { if (moveDuring === phase) emit({ type: 'execution_branch', bridgeRun: 1 }); };
  const registry = createRuntimeRegistry({ dataDir: path.join(dir, 'data'), publish() {},
    validateWorkspace: async () => { move('admission'); },
    resolveWorkspace: async () => ({ ...runtime, cwd: dir, root: dir, branch: 'A' }),
    factory: async (context, publish) => {
      emit = publish;
      return { start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
        request: async () => ({ sessionId: runtime.sessionId }),
        getState: () => ({ state: 'ready', stop: null }),
        send: (cmd, { beforeSend }) => { move('send'); beforeSend(); sent.push(cmd); },
        executionBranch: (scope, branchEpoch, detailTarget, onVerifiedPath) => readExecutionBranch({
          scope, branchEpoch, detailTarget, onVerifiedPath, isCurrent: context.isCurrent,
          readState: () => ({ sessionId: runtime.sessionId }), readEntries: options => options?.since ? { entries: [], leafId: 'leaf' } : tree(),
        }),
        async dispose() {}, cleanupConfirmed: () => true };
    } });
  t.after(() => registry.dispose());
  await registry.start({}); await tick();
  const item = () => registry.snapshot().items[0];
  const { owner, execution } = item();
  const read = createCompactionReader({ registry });
  const body = { owner, branchEpoch: execution.branchEpoch };
  assert.equal((await request(read, body)).body.summary.entryId, 'two');
  assert.equal((await request(read, { ...body, owner: { ...owner, extra: 1 } })).status, 409);
  const submit = extra => registry.command(owner, { type: 'compact', branchEpoch: execution.branchEpoch, ...extra });
  for (const extra of [{ customInstructions: [] }, { customInstructions: 'a'.repeat(4097) }, { __bridgeRun: 1 }, { details: {} }]) {
    await assert.rejects(submit(extra), { code: 'invalid_command' });
  }
  await assert.rejects(registry.command({ ...owner, sessionId: 'B' }, { type: 'compact' }), { code: 'stale_runtime' });
  assert.equal(sent.length, 0);
  await submit({ customInstructions: ' 保留 A \nB ', id: 'client-id' });
  assert.notEqual(sent[0].id, 'client-id');
  assert.deepEqual(sent[0], { type: 'compact', id: item().compactionId, customInstructions: ' 保留 A \nB ' });
  await assert.rejects(submit({}), { code: 'runtime_busy' });
  for (const type of ['prompt', 'steer', 'follow_up']) {
    await assert.rejects(registry.command(owner, { type, message: 'still occupied' }), { code: 'runtime_busy' });
  }
  assert.equal(sent.length, 1);
  emit({ type: 'response', command: 'compact', success: false, id: sent[0].id });
  await submit({ customInstructions: '\n ' });
  assert.deepEqual(sent[1], { type: 'compact', id: item().compactionId });
  emit({ type: 'response', command: 'compact', success: true, id: sent[0].id });
  assert.equal(item().compactionId, sent[1].id);
  emit({ type: 'compaction_start', reason: 'manual' });
  emit({ type: 'compaction_end', reason: 'manual', aborted: true, willRetry: false });
  emit({ type: 'response', command: 'compact', success: false, id: sent[1].id });
  assert.ok(!item().compacting);
  assert.equal(item().activity, 'idle');
  for (const value of [undefined, -1, '0', null]) await assert.rejects(submit({ branchEpoch: value }), { code: 'invalid_command' });
  for (moveDuring of ['admission', 'send']) {
    const branchEpoch = item().execution.branchEpoch;
    await assert.rejects(submit({ branchEpoch, customInstructions: 'from previous branch' }), { code: 'stale_history' });
    assert.equal(item().execution.branchEpoch, branchEpoch + 1);
    assert.ok(!item().compacting);
  }
  moveDuring = '';
  await assert.rejects(submit({}), { code: 'stale_history' });
  assert.equal(sent.length, 2);
  await submit({ branchEpoch: item().execution.branchEpoch });
  assert.deepEqual(sent[2], { type: 'compact', id: item().compactionId });
});

async function reader(owner = classic) {
  const { readExecutionBranch } = await import('../server/execution-timeline.js');
  const { createCompactionReader } = await import('../server/compaction.js');
  const { createRouter } = await import('../server/router.js');
  const fixture = { native: tree(), owner, epoch, calls: [], validations: 0, states: 0, body: { owner, branchEpoch: epoch } };
  const current = () => fixture.owner === owner && fixture.epoch === epoch;
  const branch = async (expected, select, options) => {
    const scope = owner === classic ? { kind: 'classic', bridgeInstance: owner.runtimeId, bridgeRun: 1,
      workspaceKey: owner.workspaceId, workspaceGeneration: 2, sessionId: owner.sessionId } : { kind: 'runtime', owner: expected };
    const witness = await readExecutionBranch({ scope, branchEpoch: fixture.epoch, onVerifiedPath: select, isCurrent: current, ...options,
      readState() { fixture.states++; return { sessionId: fixture.states === 2 && fixture.lastSession || owner.sessionId }; },
      readEntries(options) {
        fixture.calls.push(options);
        if (fixture.calls.length === 2 && fixture.second) return fixture.second();
        return options?.since && owner !== classic ? { entries: [], leafId: fixture.native.leafId } : fixture.native;
      } });
    return fixture.rejectAfterSelection ? null : witness;
  };
  const compactionSummary = createCompactionReader({ classicBranch: branch, classicOwner: () => fixture.owner,
    classicEpoch: () => fixture.epoch, validateClassic() { if (++fixture.validations === fixture.failAt) throw Error(privateBytes); },
    registry: { isExecutionBranchCurrent: (expected, e) => current() && e === epoch && expected?.sessionId === owner.sessionId,
      historyTarget: () => ({ restricted: fixture.restricted, sessionId: owner.sessionId }),
      executionBranch: (expected, _, select, options) => branch(expected, select, options) } });
  const route = createRouter({ auth: { denyRequest: () => fixture.denied && { code: 403, error: 'denied' } }, compactionSummary });
  fixture.read = (fields, options) => request(route, { ...fixture.body, ...fields }, options);
  return fixture;
}

test('Classic recap needs two identical full reads and an idle native session throughout', async () => {
  const { readClassicTaskRecap } = await import('../server/session-history.js');
  const { readExecutionBranch } = await import('../server/execution-timeline.js');
  async function recap(change = () => {}, last = {}) {
    let states = 0, reads = 0;
    const scope = { kind: 'classic', bridgeInstance: classic.runtimeId, bridgeRun: 1,
      workspaceKey: classic.workspaceId, workspaceGeneration: 2, sessionId: classic.sessionId };
    return readClassicTaskRecap(classic, (owner, onVerifiedPath, options) => readExecutionBranch({
      ...options, scope, onVerifiedPath, isCurrent: () => owner === classic,
      readState: () => ({ sessionId: owner.sessionId, isStreaming: false, isCompacting: false,
        pendingMessageCount: 0, ...(++states === 2 ? last : {}) }),
      readEntries() {
        const native = tree();
        if (++reads === 2) change(native);
        return native;
      },
    }), () => true);
  }
  const history = await recap();
  assert.equal(history.leafId, 'leaf');
  assert.deepEqual(history.messages.map(m => m.messageId), ['u', 'a', 'v', 'w', 'leaf']);
  assert.ok(!JSON.stringify(history).includes(privateBytes));
  assert.equal(await recap(native => { native.entries[0].message.content[0].text = 'changed'; }), null);
  assert.equal(await recap(native => { native.entries = []; }), null);
  for (const busy of [{ isStreaming: true }, { isCompacting: true }, { pendingMessageCount: 1 }]) {
    assert.equal(await recap(undefined, busy), null);
  }
});

test('Classic and Runtime read only a verified active path and page by native entry ID on the same leaf', async () => {
  for (const owner of [classic, runtime]) {
    const fixture = await reader(owner);
    const latest = await fixture.read();
    assert.equal(latest.status, 200);
    assert.equal(latest.headers['Cache-Control'], 'no-store');
    assert.deepEqual(latest.body, { ok: true, leafId: 'leaf', summary: { entryId: 'two', firstKeptEntryId: 'two',
      originalEntryId: 'w', olderEntryId: 'one', newerEntryId: null, source: 'extension', tokensBefore: 14500,
      timestamp, text: 'summary two', truncated: false } });
    assert.equal(fixture.states, 2);
    assert.deepEqual(fixture.calls, [undefined, { since: 'other' }]);
    const previous = await fixture.read({ entryId: 'one', leafId: 'leaf' });
    assert.deepEqual(previous.body.summary, { entryId: 'one', firstKeptEntryId: 'v', originalEntryId: 'a',
      olderEntryId: null, newerEntryId: 'two', source: 'pi', tokensBefore: 14500, timestamp,
      text: 'summary one', truncated: false });
    for (const entryId of ['other', 'u', 'unknown']) assert.equal((await fixture.read({ entryId, leafId: 'leaf' })).status, 409);
    assert.equal((await fixture.read({ entryId: 'one', leafId: 'old' })).status, 409);
    fixture.native = { entries: [message('u', null)], leafId: 'u' };
    assert.deepEqual((await fixture.read()).body, { ok: true, leafId: 'u', summary: null });
    fixture.native = { entries: [], leafId: null };
    assert.deepEqual((await fixture.read()).body, { ok: true, leafId: null, summary: null });
  }
});

test('Summary references skip tool-only messages and do not require timeline-compatible call IDs', async () => {
  const { queryHistory, hasHistoryText } = await import('../extensions/pi-gui-history/history.js');
  const { hasHistoryText: sharedHistoryText } = await import('../lib/history-text.js');
  const samples = [message('user', null), { type: 'message', id: 'empty', message: { role: 'user', content: '' } },
    { type: 'message', id: 'image', message: { role: 'user', content: [{ type: 'image', data: privateBytes }] } },
    { type: 'compaction', id: 'cut' }];
  for (const entry of samples) assert.equal(sharedHistoryText(entry), hasHistoryText(entry));
  for (const owner of [classic, runtime]) for (const length of [4, 1025]) {
    const f = await reader(owner);
    const call = message('call', 'user', 'assistant'), result = message('result', 'call', 'toolResult');
    const id = 'x'.repeat(length);
    call.message.content = [{ type: 'toolCall', id, name: 'read', arguments: {} }];
    Object.assign(result.message, { toolCallId: id, toolName: 'read', isError: false });
    const entries = [message('user', null), call, result, message('keep', 'result'), compacted('cut', 'keep', 'keep')];
    f.native = { entries, leafId: 'cut' };
    const response = await f.read();
    assert.equal(response.status, 200);
    assert.equal(response.body.summary.originalEntryId, 'user');
    for (const entryId of ['user', 'cut']) {
      const found = queryHistory('read', { entryId }, { source: 'b.' + '1'.repeat(24), entries });
      assert.ok(found.ok && found.quote);
    }
    entries[0].message.content = [{ type: 'image', data: privateBytes, mimeType: 'image/png' }];
    assert.equal((await f.read()).body.summary.originalEntryId, null);
  }
});

test('Summary reads require authenticated, bounded POSTs and never accept a path, summary text or one-sided cursor', async () => {
  const fixture = await reader();
  fixture.denied = true;
  assert.equal((await fixture.read()).status, 403);
  fixture.denied = false;
  assert.equal((await fixture.read({}, { method: 'GET' })).status, 405);
  for (const fields of [{ owner: null }, { owner: { ...classic, sessionId: null } }, { branchEpoch: -1 },
    { entryId: 'two' }, { leafId: 'two' }, { entryId: '../one', leafId: 'leaf' }, { path: 'ignored' }, { summary: 'forged' }]) {
    assert.equal((await fixture.read(fields)).status, 400);
  }
  assert.equal((await fixture.read({ summary: 'x'.repeat(9000) })).status, 413);
  assert.equal((await fixture.read({ owner: { ...classic, workspaceEpoch: '1' } })).status, 409);
  assert.equal((await fixture.read({ branchEpoch: epoch - 1 })).status, 409);
  assert.equal(fixture.calls.length, 0);
  const child = await reader(runtime);
  child.restricted = true;
  assert.equal((await child.read()).status, 409);
  assert.equal(child.calls.length, 0);
});

test('A missing, ambiguous, malformed or changed native branch cannot publish even an already selected summary', async () => {
  for (const mutate of [
    f => { f.native.entries[5].firstKeptEntryId = 'other'; },
    f => { f.native.entries[5].firstKeptEntryId = 'leaf'; },
    f => { f.native.entries[5].summary = null; },
    f => { f.native.entries[5].parentId = 'missing'; },
    f => { f.native.entries.push({ ...f.native.entries[5] }); },
    f => { f.native.entries = Array.from({ length: 4097 }, (_, n) => message('x' + n, null)); },
    f => { f.second = () => ({ entries: [], leafId: 'other' }); },
    f => { f.second = () => ({ leafId: 'leaf' }); },
    f => { f.second = () => { const copy = tree(); copy.entries[5].firstKeptEntryId = 'w'; return copy; }; },
    f => { f.second = () => { const copy = tree(); copy.entries[5].summary = 'replaced'; return copy; }; },
    f => { f.second = () => { const copy = tree(); copy.entries[5].parentId = 'u'; return copy; }; },
    f => { f.second = () => { f.epoch++; return f.native; }; },
    f => { f.second = () => { f.owner = { ...classic, sessionId: 'B' }; return f.native; }; },
    f => { f.second = () => { throw Error(privateBytes); }; },
    f => { f.lastSession = 'different'; },
    f => { f.failAt = 2; },
    f => { f.rejectAfterSelection = true; },
  ]) {
    const fixture = await reader();
    mutate(fixture);
    const result = await fixture.read();
    assert.equal(result.status, 409, String(mutate));
    assert.deepEqual(result.body, { ok: false, code: 'summary_unavailable' });
  }
});

test('Long native summaries are bounded at a Unicode boundary and optional metadata is never fabricated', async () => {
  const { SUMMARY_LIMIT } = await import('../server/compaction.js');
  const fixture = await reader();
  const entry = fixture.native.entries[5];
  entry.summary = '开'.repeat(SUMMARY_LIMIT - 1) + '😀' + privateBytes;
  entry.tokensBefore = -1;
  entry.timestamp = privateBytes;
  delete entry.fromHook;
  const { body } = await fixture.read();
  assert.equal(body.summary.text, '开'.repeat(SUMMARY_LIMIT - 1));
  assert.equal(body.summary.truncated, true);
  assert.equal(body.summary.source, 'unknown');
  assert.ok(!('tokensBefore' in body.summary || 'timestamp' in body.summary));
  assert.ok(!JSON.stringify(body).includes(privateBytes));
  entry.summary = '😀'.repeat(SUMMARY_LIMIT / 2);
  assert.equal((await fixture.read()).body.summary.truncated, false);
});

test('Classic and Runtime SSE expose closed compaction status only, including nested Pi history responses', async () => {
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const { projectCompactionEvent } = await import('../server/compaction.js');
  const { createHtmlArtifactProjection } = await import('../server/html-artifact-projection.js');
  const outbound = createHtmlArtifactProjection();
  const entry = compacted('one', 'u', 'u');
  const native = { ...entry, summary: privateBytes };
  const end = { type: 'compaction_end', bridgeRun: 1, reason: 'manual', result: native, willRetry: false, aborted: false };
  const response = { type: 'response', command: 'compact', bridgeRun: 1, id: 'compact-1', success: true, data: native };
  for (const project of [projectCompactionEvent, projectRuntimeEvent]) {
    assert.deepEqual(project(end), { type: 'compaction_end', bridgeRun: 1, reason: 'manual', aborted: false, willRetry: false, success: true });
    assert.deepEqual(project(response), { type: 'response', bridgeRun: 1, command: 'compact', id: 'compact-1', success: true });
    for (const [error, code] of [['Nothing to compact (session too small)', 'too_small'], ['Already compacted', 'already_compacted']]) {
      assert.equal(project({ ...response, success: false, error }).compactionCode, code);
    }
    assert.equal(project({ ...response, success: false, error: 'Compaction cancelled' }).aborted, true);
    for (const event of [end, response, { ...response, success: false, error: privateBytes },
      { type: 'compaction_start', reason: 'manual', customInstructions: privateBytes },
      { type: 'entry_appended', entry: native },
      { type: 'response', command: 'get_entries', data: { entries: [native], leafId: 'one' } },
      { type: 'response', command: 'get_tree', data: { tree: [{ entry: native, children: [] }], leafId: 'one' } },
      { type: 'response', command: 'get_messages', data: { messages: [{ role: 'compactionSummary', summary: privateBytes, content: privateBytes }] } }]) {
      assert.ok(!JSON.stringify(outbound(project(event))).includes(privateBytes), event.type + '/' + event.command);
    }
  }
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('Classic binds results to the submitting page, handles SSE before HTTP, and discards replay and stale actions', async () => {
  const { createClassicCompaction } = await import('../public/compaction.js');
  const sent = [], notices = [], changes = [];
  let intent = 0, post = deferred();
  const client = createClassicCompaction({ pageId: 'page', send: cmd => { sent.push(cmd); return post.promise; },
    notify: text => notices.push(text), active: value => changes.push(value) });
  const start = (instructions, version = intent) => client.start(instructions, () => version === intent, epoch);
  const reply = (id, fields) => client.observe({ type: 'response', id, command: 'compact', ...fields });
  const begin = { type: 'compaction_start', reason: 'manual' };
  const running = start('keep exact text');
  assert.equal((await start()).ok, false);
  assert.equal(sent.length, 1);
  const id = sent[0].id;
  assert.deepEqual(sent[0], { type: 'compact', customInstructions: 'keep exact text', id, branchEpoch: epoch });
  reply('different', { success: true }); reply(id, { _replay: true, success: true });
  assert.equal(notices.length, 1);
  client.observe(begin);
  client.observe({ type: 'compaction_end', reason: 'manual', aborted: true });
  reply(id, { success: false });
  assert.match(notices.at(-1), /已取消/);
  post.resolve({ ok: false, network: true });
  assert.equal((await running).ok, true, 'a matching native reply proves submission even if the POST was lost');
  assert.deepEqual(changes, [true, false]);
  const count = notices.length;
  reply(id, { success: true });
  client.observe(begin);
  assert.equal(notices.length, count);
  post = deferred(); post.resolve({ ok: true });
  await start();
  assert.ok(!Object.hasOwn(sent[1], 'customInstructions'));
  assert.equal((await start()).ok, false, 'no second write in the preflight gap');
  assert.equal(sent.length, 2);
  reply(id, { success: false });
  reply(sent[1].id, { success: false, compactionCode: 'too_small' });
  assert.match(notices.at(-1), /太短/);
  await start('  '); reply(sent[2].id, { success: false, error: privateBytes });
  assert.match(notices.at(-1), /未完成/);
  await start(); reply(sent[3].id, { success: true });
  assert.match(notices.at(-1), /压缩完成/);
  post = deferred();
  const outdated = start();
  client.observe(begin);
  intent++;
  client.reconcile();
  reply(sent[4].id, { success: false });
  post.resolve({ ok: false }); await outdated;
  assert.match(notices.at(-1), /压缩完成/);
  assert.deepEqual(changes, [true, false, true, false]);
  post = deferred();
  const kept = start();
  client.observe(begin);
  client.reconcile();
  client.restore();
  assert.equal(changes.at(-1), true);
  reply(sent[5].id, { success: true });
  post.resolve({ ok: true }); await kept;
  assert.equal(changes.at(-1), false);
  post = deferred();
  const accepted = start();
  post.resolve({ ok: true }); await accepted;
  const acceptedCount = sent.length;
  client.settleIdle();
  assert.equal((await start()).ok, false, 'ordinary idle status keeps an accepted compact that never started');
  assert.equal(sent.length, acceptedCount);
  client.settleIdle({ recover: true });
  post = deferred(); post.resolve({ ok: true });
  await start();
  assert.equal(sent.length, acceptedCount + 1, 'reconnect idle snapshot clears an accepted compact that never started');
  reply(sent.at(-1).id, { success: true });
  post = deferred();
  const inflight = start();
  const inflightCount = sent.length;
  client.settleIdle({ recover: true });
  assert.equal((await start()).ok, false, 'idle snapshot does not drop an in-flight compact POST');
  assert.equal(sent.length, inflightCount);
  post.resolve({ ok: true }); await inflight;
  assert.doesNotMatch(notices.join(' '), /已保存|PRIVATE_FIXTURE_BYTES/);
});

const pub = path.resolve(__dirname, '../public');
const product = bundle(path.join(pub, 'app.js')).code;
const shell = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const appFixture = require('./extension-ui-fixture.cjs');
async function until(check) {
  const end = Date.now() + 15000;
  while (!check()) {
    if (Date.now() > end) assert.fail('fixture setup timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function page(t) {
  const dom = new JSDOM(shell, { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, doc = w.document;
  t.after(() => w.close());
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.eval('(' + appFixture.toString() + ')()');
  const fixture = w.extensionTest, fallback = w.fetch;
  const writes = [], reads = [], copied = [];
  w.navigator.clipboard = { writeText: async value => { copied.push(value); } };
  const response = body => ({ ok: Boolean(body.ok), json: async () => body });
  w.fetch = async (url, init = {}) => {
    if (url === '/api/compaction-summary') {
      const pending = deferred();
      reads.push({ ...pending, body: JSON.parse(init.body), signal: init.signal });
      return response(await pending.promise);
    }
    if (init.body && ['/api/command', '/api/runtime-sessions'].includes(url)) {
      const body = JSON.parse(init.body);
      const cmd = url === '/api/command' ? body : body.command;
      if (cmd?.type === 'compact') {
        const pending = deferred();
        writes.push({ ...pending, cmd, owner: body.owner || JSON.parse(init.headers['X-Pi-Gui-Owner']) });
        return response(await pending.promise);
      }
    }
    return fallback(url, init);
  };
  w.eval(product);
  await until(() => fixture.sources.length && w.S.state?.sessionId === 'classic' && w.S.bridgeState === 'ready');
  w.seedRuntimeSnapshot({ backendInstance: 'backend', items: fixture.sessions });
  w.showChat();
  let seq = 0;
  const event = evt => fixture.emit({ bridgeRun: 1, legacyOwner: fixture.legacyOwner, _seq: ++seq,
    executionClassic: { branchEpoch: 2, sessionId: 'classic', observedAt: Date.now() }, ...evt });
  event({ type: 'queue_update', count: 0 });
  const find = selector => doc.querySelector(selector);
  const click = text => {
    const btn = [...doc.querySelectorAll('#modalCard button')].find(b => b.textContent === text);
    assert.ok(btn, text);
    btn.click();
  };
  const menu = label => { find('#btnMore').click(); click(label); };
  const edit = (input, value) => { input.value = value; input.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const escape = () => doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return { w, doc, fixture, find, event, click, menu, edit, escape, reads, writes, copied };
}

test('Classic recap reads the verified branch with native IDs and never submits a command', async t => {
  const { w, fixture, find, menu, reads, writes } = await page(t);
  const requests = [], fallback = w.fetch;
  const { projectBranchMessages } = await import('../server/session-history.js');
  const packet = projectBranchMessages(['核对压缩前目标', '保留范围后的消息'].map((text, i) => ({
    type: 'message', id: 'm' + i, parentId: i ? 'm0' : null, timestamp: new Date().toISOString(),
    message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() },
  })), 800);
  w.fetch = async (url, options) => {
    if (url !== '/api/execution-history') return fallback(url, options);
    requests.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ...packet, owner: fixture.legacyOwner, branchEpoch: 2, leafId: 'leaf' }) };
  };
  menu('任务回顾');
  await until(() => find('.task-recap-check'));
  assert.deepEqual(requests, [{ mode: 'task-recap', owner: { ...fixture.legacyOwner }, branchEpoch: 2 }]);
  find('.task-recap-check').click();
  await until(() => reads.length);
  reads[0].resolve({ ok: true, leafId: 'leaf', summary: { entryId: 'summary', source: 'pi',
    text: '已记录', originalEntryId: 'm0', firstKeptEntryId: 'm1' } });
  await until(() => find('.task-recap-body').textContent.includes('按原生边界重建'));
  assert.match(find('.task-recap-body').textContent, /核对压缩前目标/);
  assert.doesNotMatch(find('.task-recap-body').textContent, /保留范围后的消息/);
  assert.equal(requests.length, 2);
  assert.equal(writes.length, 0);
});

test('Classic menu keeps one-click compact and the directed form validates without trimming or truncating an instruction', async t => {
  const { w, doc, fixture, find, menu, event, edit, click, writes } = await page(t);
  menu('压缩上下文');
  assert.equal(writes.length, 1);
  const first = writes[0];
  assert.deepEqual(first.owner, { ...fixture.legacyOwner });
  assert.deepEqual(first.cmd, { type: 'compact', id: first.cmd.id, __bridgeRun: 1, branchEpoch: 2 });
  first.resolve({ ok: true }); await tick();
  event({ type: 'response', id: first.cmd.id, command: 'compact', success: true });
  menu('定向压缩…');
  const input = find('#compactionInstructions');
  assert.equal(doc.activeElement, input);
  edit(input, 'x'.repeat(4097));
  assert.equal(find('.compaction-dialog .primary').disabled, true);
  assert.equal(input.value.length, 4097);
  assert.match(find('.compaction-notice').textContent, /4096/);
  const instructions = ' 限定 A 范围\n保留不确定性 ';
  edit(input, instructions);
  click('开始压缩'); click('开始压缩');
  assert.equal(writes.length, 2);
  assert.equal(writes[1].cmd.customInstructions, instructions);
  assert.equal(writes[1].cmd.branchEpoch, 2);
  writes[1].resolve({ ok: false, code: 'runtime_busy' }); await tick();
  assert.match(find('.compaction-notice').textContent, /空闲/);
  assert.equal(input.value, instructions);
  assert.equal(input.readOnly, false);
  click('开始压缩');
  writes[2].resolve({ ok: true }); await tick();
  assert.equal(find('#modal').hidden, true);
  edit(find('#input'), 'keep my draft');
  event({ type: 'compaction_start', reason: 'manual' });
  assert.equal(w.S.manualCompaction, true);
  assert.equal(find('#btnSend').disabled, true);
  assert.equal(find('#btnStop').hidden, false);
  await w.submit();
  assert.ok(!fixture.commands.some(c => c.type === 'prompt'));
  assert.equal(find('#input').value, 'keep my draft');
  event({ type: 'compaction_end', reason: 'manual', aborted: true });
  event({ type: 'response', id: writes[2].cmd.id, command: 'compact', success: false });
  assert.equal(w.S.manualCompaction, false);
  assert.equal(find('#btnStop').hidden, true);
  assert.equal(find('#btnSend').disabled, false);
  event({ type: 'compaction_start', reason: 'manual', legacyOwner: { ...fixture.legacyOwner, sessionId: 'old' } });
  assert.equal(w.S.legacyOwner.sessionId, 'classic');
  assert.equal(w.S.manualCompaction, false);
  menu('定向压缩…');
  click('取消');
  assert.equal(writes.length, 3);
});

test('Classic keeps a running manual compaction across settings and restores stop after return', async t => {
  const { w, doc, fixture, find, menu, event, writes } = await page(t);
  find('#input').value = 'keep my draft';
  menu('压缩上下文');
  writes[0].resolve({ ok: true }); await tick();
  event({ type: 'compaction_start', reason: 'manual' });
  assert.equal(w.S.manualCompaction, true);
  assert.equal(find('#btnStop').hidden, false);
  assert.equal(find('#btnSend').disabled, true);
  find('#navGlobalMore').click();
  assert.equal(doc.querySelector('#workspace').dataset.workspaceView, 'settings');
  assert.equal(w.S.manualCompaction, true);
  find('#settingsReturn').click(); await tick();
  assert.equal(doc.querySelector('#workspace').dataset.workspaceView, 'chat');
  assert.equal(w.S.manualCompaction, true);
  assert.equal(find('#btnStop').hidden, false);
  assert.equal(find('#btnSend').disabled, true);
  assert.equal(find('#input').value, 'keep my draft');
  const before = fixture.commands.filter(command => command.type === 'abort').length;
  find('#input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tick();
  assert.equal(fixture.commands.filter(command => command.type === 'abort').length, before + 1);
  event({ type: 'compaction_end', reason: 'manual', aborted: true });
  event({ type: 'response', id: writes[0].cmd.id, command: 'compact', success: false });
  assert.equal(w.S.manualCompaction, false);
  assert.equal(find('#btnStop').hidden, true);
});

test('Classic reconnect after an accepted compact can submit again once the snapshot is idle', async t => {
  async function run(started) {
    const { w, fixture, find, menu, event, writes } = await page(t);
    menu('压缩上下文');
    writes[0].resolve({ ok: true }); await tick();
    if (started) event({ type: 'compaction_start', reason: 'manual' });
    w.setTransportOnline(false, false); await tick();
    w.setTransportOnline(true, true); await tick();
    fixture.emit({ type: 'bridge_snapshot', bridgeState: 'ready', bridgeRun: 1, bridgeRevision: 2,
      bridgeInstance: 'bridge', cwd: 'C:/fixture', hasProject: true, legacyOwner: fixture.legacyOwner,
      classicCompacting: false });
    await tick();
    w.setTransportOnline(true, false); await tick();
    assert.equal(w.S.manualCompaction, false);
    menu('压缩上下文'); await tick();
    return writes.length;
  }
  assert.equal(await run(true), 2);
  assert.equal(await run(false), 2);
});

test('A stale idle status cannot drop an accepted Classic compact before compaction_start', async t => {
  const { w, find, menu, event, writes } = await page(t);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const fallback = w.fetch;
  w.fetch = async (url, init = {}) => String(url).split('?')[0] === '/api/status' ? held : fallback(url, init);
  const statusRead = w.loadStatus();
  menu('压缩上下文');
  writes[0].resolve({ ok: true }); await tick();
  release({ ok: true, json: async () => ({ ok: true, cwd: 'C:/fixture', bridgeInstance: 'bridge', bridgeRun: 1,
    bridgeRevision: 1, bridgeState: 'ready', hasProject: true, legacyOwner: w.S.legacyOwner, classicCompacting: false }) });
  await statusRead; await tick();
  event({ type: 'compaction_start', reason: 'manual' });
  assert.equal(w.S.manualCompaction, true);
  assert.equal(find('#btnStop').hidden, false);
  menu('压缩上下文'); await tick();
  assert.equal(writes.length, 1);
});

test('Classic compaction that finishes on another page returns idle without losing the draft', async t => {
  const { w, find, menu, event, writes } = await page(t);
  find('#input').value = 'draft stays';
  menu('压缩上下文');
  writes[0].resolve({ ok: true }); await tick();
  event({ type: 'compaction_start', reason: 'manual' });
  find('#navGlobalMore').click();
  event({ type: 'compaction_end', reason: 'manual' });
  event({ type: 'response', id: writes[0].cmd.id, command: 'compact', success: true });
  find('#settingsReturn').click(); await tick();
  assert.equal(w.S.manualCompaction, false);
  assert.equal(find('#btnStop').hidden, true);
  assert.equal(find('#btnSend').disabled, false);
  assert.equal(find('#input').value, 'draft stays');
});

test('Runtime keeps compaction stop after leaving for settings and returning', async t => {
  const { w, fixture, find } = await page(t);
  await w.focusRuntimeById('A');
  const { owner, execution } = fixture.sessions[0];
  let sequence = 0;
  const emit = event => fixture.emit({ type: 'runtime_event', owner, execution, eventSequence: ++sequence, event });
  emit({ type: 'compaction_start', reason: 'manual', compactionId: 'runtime-compact-1' });
  const stop = find('.rtc-stop');
  assert.ok(stop); assert.equal(stop.hidden, false);
  find('#navGlobalMore').click();
  assert.equal(w.document.querySelector('#workspace').dataset.workspaceView, 'settings');
  find('#settingsReturn').click(); await tick();
  assert.equal(w.document.querySelector('#workspace').dataset.workspaceView, 'runtime');
  const record = w.runtimeStore.get('A');
  assert.equal(record.compacting === true || record.item?.compacting === true, true);
  assert.equal(find('.rtc-stop').hidden, false);
  assert.match(find('.rtc-stop').title, /压缩/);
});

function saved(values = {}) {
  return { ok: true, leafId: 'leaf', summary: { entryId: 'two', originalEntryId: 'w', firstKeptEntryId: 'two',
    olderEntryId: 'one', newerEntryId: null, timestamp, source: 'extension', tokensBefore: 13000,
    text: '<img src=x onerror=unsafe>\nplain <script>unsafe</script>', truncated: true, ...values } };
}

test('The saved-summary modal reads on demand, shows literal text and references, rejects stale paging and aborts on Escape', async t => {
  const { doc, fixture, find, menu, click, reads, copied, escape } = await page(t);
  assert.equal(reads.length, 0);
  menu('已保存的压缩摘要');
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].body, { owner: { ...fixture.legacyOwner }, branchEpoch: 2 });
  assert.equal(doc.activeElement.textContent, '关闭');
  assert.match(find('.compaction-notice').textContent, /核对/);
  reads[0].resolve(saved()); await tick();
  assert.equal(find('.compaction-text').textContent, saved().summary.text);
  assert.equal(find('.compaction-text img, .compaction-text script'), null);
  assert.match(find('.compaction-meta').textContent, /扩展生成/);
  assert.match(find('.compaction-notice').textContent, /仅显示开头/);
  for (const btn of doc.querySelectorAll('.compaction-reference button')) btn.click();
  assert.deepEqual(copied, ['gui_history_read {"entryId":"two"}', 'gui_history_read {"entryId":"w"}']);
  click('更早一条');
  assert.deepEqual(reads[1].body, { ...reads[0].body, entryId: 'one', leafId: 'leaf' });
  assert.equal(find('.compaction-text').textContent, '');
  reads[1].resolve(saved({ entryId: 'one', olderEntryId: null, newerEntryId: 'two', source: 'pi', truncated: false })); await tick();
  assert.match(find('.compaction-meta').textContent, /Pi 生成/);
  assert.equal(doc.activeElement, find('.compaction-text'));
  click('更新一条');
  reads[2].resolve({ ...saved(), leafId: 'moved' }); await tick();
  assert.match(find('.compaction-notice').textContent, /无法核对/);
  assert.equal(find('.compaction-reference'), null);
  click('刷新');
  reads[3].resolve({ ok: true, leafId: null, summary: null }); await tick();
  assert.match(find('.compaction-notice').textContent, /还没有/);
  click('刷新');
  escape();
  assert.equal(reads[4].signal.aborted, true);
  menu('定向压缩…');
  reads[4].resolve(saved()); await tick();
  assert.equal(doc.activeElement, find('#compactionInstructions'));
  assert.equal(find('.compaction-text'), null);
});

test('Classic ignores earlier branch events and clears active controls and summary reads at a bridge replacement', async t => {
  const { w, find, menu, event, writes, reads } = await page(t);
  menu('压缩上下文');
  writes[0].resolve({ ok: true }); await tick();
  const previousBranch = { branchEpoch: 1, sessionId: 'classic' };
  event({ type: 'compaction_start', reason: 'manual', executionClassic: previousBranch });
  assert.equal(w.S.manualCompaction, false);
  event({ type: 'compaction_start', reason: 'manual' });
  assert.equal(w.S.manualCompaction, true);
  event({ type: 'compaction_end', reason: 'manual', executionClassic: previousBranch });
  assert.equal(w.S.manualCompaction, true);
  menu('已保存的压缩摘要');
  event({ type: 'bridge_status', state: 'restarting', bridgeRevision: 2 });
  assert.equal(w.S.manualCompaction, false);
  assert.equal(find('#btnStop').hidden, true);
  assert.equal(reads[0].signal.aborted, true);
  reads[0].resolve(saved()); await tick();
  assert.equal(find('.compaction-dialog'), null);
});

test('Runtime menu targets the selected owner, does not retry unknown writes, and retires reads across A→B→A', async t => {
  const { w, fixture, find, menu, edit, click, writes, reads } = await page(t);
  await w.focusRuntimeById('A');
  menu('定向压缩…');
  edit(find('#compactionInstructions'), 'keep A');
  click('开始压缩');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].cmd, { type: 'compact', customInstructions: 'keep A', branchEpoch: 2 });
  assert.deepEqual(writes[0].owner, { ...fixture.sessions[0].owner });
  writes[0].resolve({ ok: false, network: true }); await tick();
  assert.equal(find('.compaction-dialog .primary').disabled, true);
  assert.match(find('.compaction-notice').textContent, /未确认/);
  click('关闭');
  menu('已保存的压缩摘要');
  assert.deepEqual(reads[0].body, { owner: writes[0].owner, branchEpoch: 2 });
  await w.focusRuntimeById('B');
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(find('.compaction-dialog'), null);
  menu('压缩上下文');
  assert.deepEqual(writes[1].cmd, { type: 'compact', branchEpoch: 2 });
  assert.deepEqual(writes[1].owner, { ...fixture.sessions[1].owner });
  await w.focusRuntimeById('A');
  menu('已保存的压缩摘要');
  reads[1].resolve(saved({ text: 'live A' })); await tick();
  writes[1].resolve({ ok: false }); reads[0].resolve(saved({ text: 'old A' })); await tick();
  assert.equal(find('.compaction-text').textContent, 'live A');
  assert.equal(writes.length, 2);
  click('刷新');
  w.setRuntimeTransport({ online: false });
  assert.equal(reads[2].signal.aborted, true);
  w.setRuntimeTransport({ online: true });
  menu('已保存的压缩摘要');
  reads[2].resolve(saved({ text: 'before disconnect' })); await tick();
  assert.equal(find('.compaction-text').textContent, '');
  reads[3].resolve(saved({ text: 'recovered', source: 'unknown' })); await tick();
  assert.match(find('.compaction-meta').textContent, /来源未标注/);
  w.seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...fixture.sessions[0], revision: 2,
    execution: { branchEpoch: 3 } }, fixture.sessions[1]] });
  assert.equal(find('.compaction-dialog'), null);
});

test('One-click Runtime compaction retains the menu owner but never follows a branch switch in the background', async t => {
  const { w, fixture, find, click, writes } = await page(t);
  await w.focusRuntimeById('A');
  find('#btnMore').click();
  await w.focusRuntimeById('B');
  w.seedRuntimeSnapshot({ backendInstance: 'backend', items: [{ ...fixture.sessions[0], revision: 2,
    execution: { branchEpoch: 3 } }, fixture.sessions[1]] });
  click('压缩上下文');
  await tick();
  assert.equal(writes.length, 0);
  await w.focusRuntimeById('A');
  find('#btnMore').click();
  await w.focusRuntimeById('B');
  click('压缩上下文');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].owner, { ...fixture.sessions[0].owner });
  assert.deepEqual(writes[0].cmd, { type: 'compact', branchEpoch: 3 });
  writes[0].resolve({ ok: true });
});

test('A successful Runtime boundary opens branch summaries on demand and stale boundary controls lose their target', async t => {
  const { w, fixture, find, reads, click } = await page(t);
  await w.focusRuntimeById('A');
  const { owner, execution } = fixture.sessions[0];
  let sequence = 0;
  const emit = event => fixture.emit({ type: 'runtime_event', owner, execution, eventSequence: ++sequence, event });
  emit({ type: 'compaction_start', reason: 'manual' });
  emit({ type: 'compaction_end', reason: 'manual', aborted: true });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'after cancel' } });
  assert.equal(find('.rtc-compaction-boundary'), null);
  emit({ type: 'agent_settled' });
  emit({ type: 'compaction_start', reason: 'manual' });
  emit({ type: 'compaction_end', reason: 'manual', success: true });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'after success' } });
  const open = find('.rtc-compaction-boundary .compaction-open');
  assert.ok(open);
  assert.equal(reads.length, 0);
  open.click();
  assert.deepEqual(reads[0].body, { owner: { ...owner }, branchEpoch: execution.branchEpoch });
  reads[0].resolve({ ok: true, summary: null, leafId: 'leaf' }); await tick();
  assert.match(find('.compaction-notice').textContent, /还没有/);
  click('关闭');
  await w.focusRuntimeById('B');
  open.click();
  assert.equal(reads.length, 1);
  assert.equal(find('.compaction-dialog'), null);
});

test('Shared work details expose the branch action only for a completed, unrestricted compaction', async t => {
  const { w, doc } = await page(t);
  let opened = 0;
  const view = w.createExecutionTurnView({ document: doc, onCompactionSummaries: () => { opened++; } });
  const turn = { id: 'turn', status: 'completed', usage: [] };
  const group = { id: 'group', turnId: turn.id, status: 'completed' };
  const input = doc.createElement('div');
  const update = (status, detailRef) => view.update({ turn, group, input, progress: [], answer: [],
    items: [{ id: 'compact', kind: 'compaction', parentId: group.id, turnId: turn.id, title: 'compaction',
      position: { sequence: 1, part: 0 }, status, detailRef }], workOrder: [{ activityId: 'compact' }] });
  doc.body.append(view.node);
  try {
    update('running');
    const groupButton = view.node.querySelector('.execution-activity-group > button');
    if (groupButton.getAttribute('aria-expanded') !== 'true') groupButton.click();
    view.node.querySelector('.execution-activity-item > button').click();
    const action = view.node.querySelector('.compaction-open');
    for (const status of ['running', 'failed', 'cancelled', 'unknown']) {
      update(status); assert.equal(action.hidden, true); action.click();
    }
    update('completed', { state: 'restricted' });
    assert.equal(action.hidden, true); action.click();
    assert.equal(opened, 0);
    update('completed');
    assert.equal(action.hidden, false); action.click();
    assert.equal(opened, 1);
  } finally { view.release(); }
});
