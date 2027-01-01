'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createPrimaryChat } = require('../server/agent-platform/primary.js');
const { createConversations } = require('../server/agent-platform/conversations.js');
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { readExecutionBranch, RUNTIME_HISTORY_LIMITS } = require('../server/execution-timeline.js');
const { historyMessageText } = require('../server/session-history.js');
const { isTerminalSuccess } = require('../server/session-title-context.js');
const { selectionFor } = require('../server/agent-platform/catalog.js');
const { digest } = require('../server/agent-platform/journal.js');
const sha = text => createHash('sha256').update(text).digest('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('external attachment exchanges stay out of automatic cross-agent and Pi handoff', async t => {
  const f = fixture(t), a = f.add('external-attachment');
  await (await f.command(a, 'read\n<pi-file name="doc.txt" meta="text">DOCUMENT_BODY</pi-file>', 'claude')).send();
  const next = await f.command(a, 'next', 'gemini');
  const pi = await f.primary.preparePi(a.scope, { prompt: 'return' }, f.origin(a));
  for (const text of [next.prepared.contextText, pi.contextText]) {
    assert.doesNotMatch(text, /DOCUMENT_BODY|answer-claude|pi-file/);
  }
});

const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};

function fixture(t) {
  const root = testTemp('pi-primary-');
  const dataDir = path.join(root, 'data'), cwd = path.join(root, 'project');
  fs.mkdirSync(dataDir); fs.mkdirSync(cwd);
  const external = createRuntimeRegistry({ dataDir });
  t.after(() => external.dispose());
  const states = new Map(), calls = [], profiles = [];
  const controls = { gate: null, cleanup: true, beforeTurn: null, fail: null, status: 'completed', eligible: true };
  function add(id, { draft = false, classic = false } = {}) {
    const workspace = { cwd, projectId: 'project', workspaceId: 'project-main', workspaceEpoch: 'directory' };
    const owner = draft ? null : { backendInstance: 'backend', projectId: 'project', repoId: 'repo',
      workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch,
      conversationId: classic ? 'classic-chat' : id, runtimeId: 'runtime-' + id,
      runtimeGeneration: 'generation', sessionId: 'native-' + id };
    const scope = { ...workspace, workspace, owner, conversationId: classic ? null : id };
    const state = { scope, epoch: 0, entries: [], leafId: null, revision: 0, unavailable: false, busy: false };
    states.set(classic ? 'classic-chat' : id, state);
    return state;
  }
  function append(state, role, text, extra = {}) {
    const entry = { id: randomUUID(), parentId: state.leafId, type: 'message',
      timestamp: new Date().toISOString(), message: { role, content: [{ type: 'text', text }],
        ...(role === 'assistant' && { stopReason: 'stop' }), ...extra } };
    state.entries.push(entry); state.leafId = entry.id; state.revision++;
    return entry;
  }
  function pair(state, user, answer, extra) {
    append(state, 'user', user); return append(state, 'assistant', answer, extra);
  }
  const key = scope => scope.conversationId || 'classic-chat';
  const stateFor = scope => states.get(key(scope));
  const current = scope => JSON.stringify(stateFor(scope)?.scope) === JSON.stringify(scope);
  async function branch(scope, capture, options) {
    const state = stateFor(scope);
    if (state.unavailable) return null;
    if (state.historyGate) await state.historyGate.promise;
    return readExecutionBranch({ scope: scope.conversationId ? { kind: 'runtime', owner: scope.owner } : {
      kind: 'classic', bridgeInstance: scope.owner.runtimeId, bridgeRun: 1,
      workspaceKey: scope.owner.workspaceId, workspaceGeneration: 1, sessionId: scope.owner.sessionId,
    }, branchEpoch: state.epoch, isCurrent: () => current(scope),
    readState: () => ({ sessionId: scope.owner.sessionId, isStreaming: state.busy,
      isCompacting: false, pendingMessageCount: 0 }),
    readEntries: () => ({ entries: structuredClone(state.entries), leafId: state.leafId }),
    onVerifiedPath: capture, ...options });
  }
  const registry = { ...external,
    // Draft ownership comes from the same simulated records as historyTarget.
    // The actual marker and restart behavior are tested in ordinary-session-runtime.
    preservePrimaryDraft(id) {
      const record = states.get(id);
      assert.equal(record.scope.owner, null);
      assert.equal(record.nativeId, undefined);
      if (record.preserved) return;
      record.preserved = true;
      return () => { record.preserved = false; };
    },
    ownsPrimaryDraft(owner) {
      return states.get(owner.conversationId)?.preserved === true;
    },
    snapshot() {
      return { items: [...states.values()].map(record => ({
        conversationId: record.scope.conversationId, revision: record.revision, activity: 'idle',
        primaryHistory: !!record.provisional && record.preserved, provisional: !!record.provisional,
        nativeSessionId: record.scope.owner?.sessionId,
      })) };
    },
    isExecutionBranchCurrent: (owner, epoch) => {
      const state = states.get(owner.conversationId);
      return state?.scope.owner?.sessionId === owner.sessionId && state.epoch === epoch;
    },
    historyTarget: id => {
      const state = states.get(id);
      return state && { sessionId: state.nativeId ?? state.scope.owner?.sessionId ?? null };
    },
    executionBranch: (owner, _, capture, options) => branch(states.get(owner.conversationId).scope, capture, options),
  };
  function profileFor(scope, chosen, materialDigest) {
    const dir = path.join(root, 'isolated-' + randomUUID());
    fs.mkdirSync(dir); const work = path.join(dir, 'empty'); fs.mkdirSync(work);
    const identity = digest(dir);
    const stat = fs.lstatSync(work, { bigint: true });
    const cwdIdentity = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
    let removed;
    profiles.push(dir);
    return { identity, cwd: work, model: chosen.model, materialDigest,
      claim({ authorize }) { return { identity, authorize, materialDigest }; },
      dispose() {
        if (removed) return removed;
        if (!controls.cleanup) throw Object.assign(Error('cleanup_pending'), { code: 'cleanup_pending' });
        fs.rmdirSync(work); fs.rmdirSync(dir);
        return removed = { temporaryRemoved: true, cwdIdentity };
      } };
  }
  function driver(agent, { instanceId, cwd: work, profile, onEvent }) {
    const threadId = randomUUID(), turnId = randomUUID();
    let seq = 0, stopped = false;
    const emit = (type, fields) => onEvent({ source: agent, scope: 'dedicated',
      instanceId, threadId, turnId, seq: ++seq, type, ...fields });
    const authorize = (action, fields) => assert.equal(profile.authorize({
      action, instanceId, identity: profile.identity, scope: 'dedicated', cwd: work,
      model: 'shared', materialDigest: profile.materialDigest, ...fields,
    }), true);
    return {
      probe() {
        authorize('catalog');
        if (controls.rejectProbe) throw Object.assign(Error('unavailable'), { code: 'unavailable' });
        return { available: true, models: [{ id: 'shared', name: 'Shared' }],
          evidence: agent === 'codex' ? { source: 'codex', transport: 'stdio', scope: 'dedicated',
            production: true, account: 'yes', handshake: 'yes', catalog: 'yes' } :
            { source: agent, transport: 'cli', configured: true, scope: 'dedicated', production: true } };
      },
      start() { authorize('start'); return { model: 'shared', threadId }; },
      async turn({ text }) {
        controls.beforeTurn?.();
        authorize('turn', { threadId, turnId, inputDigest: sha(text) });
        calls.push({ agent, text, work });
        if (controls.fail) throw Object.assign(Error(controls.fail), { code: controls.fail, acceptance: 'unknown' });
        emit('accepted'); emit('delta', { text: 'answer-' + agent });
        await controls.gate?.promise;
        const status = stopped ? 'interrupted' : controls.status;
        emit('terminal', { status });
        return { turnId, text: status === 'completed' ? 'answer-' + agent : '', status };
      },
      interrupt() { stopped = true; controls.gate?.resolve(); },
      close() { return { instanceId, cleanup: 'confirmed', exited: true }; },
    };
  }
  const createConversationService = overrides => createConversations({ registry, enabled: () => true,
    createDriver: args => driver('codex', args),
    profileFor() {
      const dedicated = path.join(root, 'codex'), work = path.join(dedicated, 'empty');
      if (!fs.existsSync(dedicated)) { fs.mkdirSync(dedicated); fs.mkdirSync(work); }
      const identity = digest(work);
      return { identity, cwd: work, claim: ({ authorize }) => ({ identity, authorize }) };
    },
    external: { drivers: Object.fromEntries(['claude', 'gemini'].map(agent => [agent, args => driver(agent, args)])),
      available: () => controls.eligible, profileFor, confirm() {} }, ...overrides });
  function make() {
    return createPrimaryChat({ dataDir, protectedRoots: () => [cwd],
      createStoreDisk: options => createStoreDisk({ ...options, privacyCheck: () => true }),
      current, registry, readClassicBranch: (owner, capture, options) =>
        branch(states.get('classic-chat').scope, capture, options),
      classicBranch: () => states.get('classic-chat')?.epoch,
      captureGuard(scope) {
        const revision = stateFor(scope).revision;
        return () => {
          assert.equal(stateFor(scope).revision, revision, 'native mutation invalidates the outbound proof');
          if (stateFor(scope).busy) throw Object.assign(Error('stale_parent'), { code: 'stale_parent' });
        };
      },
      historyMessageText, isTerminalSuccess, historyLimits: RUNTIME_HISTORY_LIMITS, createConversationService,
      nativeAccess: false });
  }
  const primary = make();
  const origin = state => ({ branchEpoch: state.epoch });
  async function command(state, prompt = 'question', agent = 'claude', service = primary) {
    const selection = selectionFor(agent, 'shared');
    const prepared = await service.prepare(state.scope, { prompt, selection }, origin(state));
    const request = { commandId: randomUUID(), prompt, selection, proof: prepared.proof, confirm: true };
    return { prepared, request, send: () => service.submit(state.scope, request, origin(state)) };
  }
  return { root, cwd, dataDir, states, controls, calls, profiles, primary, make, add, append, pair, origin, command };
}

test('primary uses verified native completed text, real conversation engine and exact outbound digest; keeps legacy data separate', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native question', 'native answer');
  f.append(a, 'user', 'failed question');
  f.append(a, 'assistant', 'partial failure', { stopReason: 'error' });
  f.append(a, 'toolResult', 'private tool output');
  f.pair(a, 'later question', 'visible answer', { content: [
    { type: 'thinking', thinking: 'private thought' }, { type: 'text', text: 'visible answer' },
  ] });
  assert.deepEqual(await f.primary.read(a.scope, {}, f.origin(a)),
    { revision: 0, selection: null, turns: [], live: null, status: 'idle', cleanupPending: false });
  assert(!fs.existsSync(path.join(f.dataDir, 'agent-primary')), 'read must not create a journal');
  const c = await f.command(a);
  assert.match(c.prepared.contextText, /native question/);
  assert.match(c.prepared.contextText, /native answer/);
  assert(!/partial failure|failed question|private tool output|private thought/.test(c.prepared.contextText));
  const result = await c.send();
  assert.equal(result.turns[0].commandId, c.request.commandId);
  assert.equal(result.turns[0].prompt, 'question');
  assert.equal(result.turns[0].anchor.nativeUserCount, 3);
  assert.equal(f.calls[0].text, c.prepared.contextText + 'question');
  assert(!fs.existsSync(path.join(f.dataDir, 'agent-conversations')));
  assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test('A → B → A separates native sessions, same-model agents, persists on restart and replays original command snapshot', async t => {
  const f = fixture(t), a = f.add('A'), b = f.add('B');
  f.pair(a, 'only A', 'reply A'); f.pair(b, 'only B', 'reply B');
  const first = await f.command(a, 'A external');
  const one = await first.send();
  const second = await f.command(b, 'B external', 'gemini');
  await second.send();
  const again = await f.command(a, 'A return', 'gemini');
  assert.match(again.prepared.contextText, /A external/);
  assert(!/only B|B external/.test(again.prepared.contextText));
  const two = await again.send();
  assert.deepEqual(two.turns.map(turn => turn.execution.agent), ['claude', 'gemini']);
  const restarted = f.make();
  assert.deepEqual(await restarted.read(a.scope, {}, f.origin(a)), { ...two, needsPiHandoff: true });
  const replay = await restarted.submit(a.scope, first.request, f.origin(a));
  assert.equal(replay.revision, 1);
  assert.equal(replay.turns[0].commandId, one.turns[0].commandId);
  assert.equal(f.calls.length, 3);
  await assert.rejects(restarted.submit(a.scope, { ...first.request, prompt: 'different' }, f.origin(a)),
    { code: 'conflict' });
});

test('context proof binds native body, current owner and branch; renderer cannot provide a history or pick a chat', async t => {
  const f = fixture(t), a = f.add('A');
  const final = f.pair(a, 'native original', 'answer');
  const c = await f.command(a);
  final.message.content[0].text = 'edited in place';
  await assert.rejects(c.send(), { code: 'conflict' });
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.primary.prepare(a.scope, { prompt: 'q', selection: c.request.selection,
    contextText: 'forged' }, f.origin(a)), { code: 'invalid_request' });
  const fresh = await f.command(a);
  a.epoch++;
  await assert.rejects(fresh.send());
  const branch = await f.primary.read(a.scope, {}, f.origin(a));
  assert.equal(branch.turns.length, 0);
  assert.equal(f.calls.length, 0);
});

test('live DTO and command reconciliation survive unreadable native cut; interrupt only owns original command', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  f.controls.gate = deferred();
  const c = await f.command(a, 'in flight');
  const sending = c.send();
  while (!f.calls.length) await tick();
  a.unavailable = true;
  const live = await f.primary.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(live.live.prompt, 'in flight');
  assert.equal(live.live.commandId, c.request.commandId);
  assert.equal(live.live.execution.agent, 'claude');
  assert.equal(live.live.anchor.nativeUserCount, 1);
  await assert.rejects(f.primary.interrupt(a.scope, { commandId: randomUUID() }, f.origin(a)), { code: 'missing' });
  const stopped = await f.primary.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(stopped.requested, true);
  const result = await sending;
  assert.equal(result.turns[0].status, 'interrupted');
  assert.equal(f.calls.length, 1);
});

test('completed reply survives cleanup failure and retries disposal without another send', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  f.controls.cleanup = false;
  const c = await f.command(a);
  await assert.rejects(c.send(), { code: 'cleanup_pending' });
  const result = await f.primary.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(result.turns[0].text, 'answer-claude');
  assert.equal(result.cleanupPending, true);
  f.controls.cleanup = true;
  const clean = await f.primary.cleanup(a.scope, { id: result.id, commandId: c.request.commandId }, f.origin(a));
  assert.equal(clean.cleanupPending, false);
  assert.equal(f.calls.length, 1);
});

test('preparePi bridges only completed external turns, verifies actual native input and avoids recursive or duplicate context', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'Pi old', 'Pi answer');
  const c = await f.command(a, 'external question'); await c.send();
  const pi = await f.primary.preparePi(a.scope, { prompt: 'back to Pi' }, f.origin(a));
  assert.equal(pi.message, pi.wireText);
  assert.match(pi.message, /external question/);
  assert(!pi.contextText.includes('Pi old'), 'Pi already owns its native history');
  const input = f.append(a, 'user', pi.message); f.append(a, 'assistant', 'Pi continued');
  const read = await f.primary.read(a.scope, {}, f.origin(a));
  assert.deepEqual(read.nativeInputs, [{ messageId: input.id, wireText: pi.message, prompt: 'back to Pi', inputDigest: digest(pi.message) }]);
  assert.equal(read.needsPiHandoff, false);
  const next = await f.primary.preparePi(a.scope, { prompt: 'again Pi' }, f.origin(a));
  assert.equal(next.message, 'again Pi');
  const external = await f.command(a, 'switch out again');
  assert.match(external.prepared.contextText, /Pi continued/);
  assert.match(external.prepared.contextText, /back to Pi/);
  assert.equal(external.prepared.contextText.split('external question').length - 1, 1);
  assert.equal(external.prepared.contextText.split('Conversation history for reference').length - 1, 1);
});

test('registered owner:null draft sends externally first, survives restart, then adopts only its proven first Pi prompt', async t => {
  const f = fixture(t), draft = f.add('draft', { draft: true });
  const c = await f.command(draft, 'first without Pi');
  const first = await c.send();
  assert.equal(draft.preserved, true);
  assert.equal(first.turns[0].anchor.nativeUserCount, 0);
  const restarted = f.make();
  assert.equal((await restarted.read(draft.scope, {}, f.origin(draft))).turns.length, 1);
  const pi = await restarted.preparePi(draft.scope, { prompt: 'now use Pi' }, f.origin(draft));
  draft.scope = { ...draft.scope, owner: { backendInstance: 'backend', projectId: 'project', repoId: 'repo',
    workspaceId: 'project-main', workspaceEpoch: 'directory', conversationId: 'draft',
    runtimeId: 'runtime-draft', runtimeGeneration: 'first', sessionId: 'native-draft' } };
  f.pair(draft, pi.message, 'Pi first reply');
  const adopted = await restarted.read(draft.scope, {}, f.origin(draft));
  assert.equal(adopted.turns.length, 1);
  assert.equal(adopted.turns[0].commandId, c.request.commandId);
  const next = await f.command(draft, 'next external', 'gemini', restarted);
  assert.match(next.prepared.contextText, /first without Pi/);
  assert.match(next.prepared.contextText, /Pi first reply/);
  await next.send();
  assert.equal(f.calls.length, 2);
});

test('Pi startup without a first prompt keeps the draft available for a corrected handoff and a later dormant owner', async t => {
  const f = fixture(t), a = f.add('original', { draft: true });
  const first = await f.command(a, 'external before Pi');
  await first.send();
  await f.primary.preparePi(a.scope, { prompt: 'never dispatched' }, f.origin(a));
  a.scope = { ...a.scope, owner: { ...f.add('new').scope.owner, conversationId: 'original' } };
  const read = await f.primary.read(a.scope, {}, f.origin(a));
  assert.equal(read.needsPiHandoff, true);
  assert.equal(read.turns.length, 1);
  const retry = await f.primary.preparePi(a.scope, { prompt: 'corrected' }, f.origin(a));
  assert.match(retry.message, /external before Pi/);
  assert.doesNotMatch(retry.message, /never dispatched/);
  f.pair(a, retry.message, 'received');
  const second = await f.command(a, 'new native owner');
  await second.send();
  a.nativeId = a.scope.owner.sessionId;
  a.scope = { ...a.scope, owner: null };
  const poll = command => f.primary.read(a.scope, { commandId: command.request.commandId }, f.origin(a));
  assert.equal((await poll(second)).turns.length, 2);
  await assert.rejects(poll(first), { code: 'missing' });
  assert.equal(f.calls.length, 2);
});

test('a rejected draft reservation releases only proven zero-send attempts and does not obstruct Pi', async t => {
  for (const kind of ['qualification', 'probe', 'cleanup', 'unknown']) {
    const f = fixture(t), a = f.add('draft', { draft: true });
    const command = await f.command(a);
    f.controls.eligible = kind !== 'qualification';
    f.controls.rejectProbe = ['cleanup', 'probe'].includes(kind);
    f.controls.cleanup = kind !== 'cleanup';
    if (kind === 'unknown') f.controls.fail = 'unknown';
    await assert.rejects(command.send());
    if (kind === 'unknown') {
      assert.equal(a.preserved, true);
      continue;
    }
    if (kind === 'cleanup') {
      assert.equal(a.preserved, true);
      f.controls.cleanup = true;
      await f.primary.cleanup(a.scope, { commandId: command.request.commandId }, f.origin(a));
    }
    assert.equal(a.preserved, false, kind);
    a.scope = { ...a.scope, owner: { ...f.add('new').scope.owner, conversationId: 'draft' } };
    f.pair(a, 'normal Pi request', 'reply');
    assert.equal((await f.primary.read(a.scope, {}, f.origin(a))).turns.length, 0);
  }
});

test('unknown acceptance after restart remains read-only and never automatically resends', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  f.controls.fail = 'unknown';
  const c = await f.command(a);
  await assert.rejects(c.send(), { code: 'unknown' });
  const restarted = f.make();
  const unknown = await restarted.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(unknown.status, 'unknown');
  await assert.rejects(restarted.submit(a.scope, c.request, f.origin(a)), { code: 'unknown' });
  assert.equal(f.calls.length, 1);
});

test('Classic uses the same verified raw branch and no renderer history; unsafe Gemini context fails before launch', async t => {
  const f = fixture(t), classic = f.add('classic', { classic: true });
  f.pair(classic, 'email @example', 'native answer');
  await assert.rejects(f.command(classic, 'check', 'gemini'), { code: 'permission_denied' });
  const c = await f.command(classic, 'check', 'claude');
  assert.match(c.prepared.contextText, /email @example/);
  await c.send();
  assert.equal(f.calls.length, 1);
});

test('read of an unknown command cannot echo that ID on a different completed result', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  const c = await f.command(a); await c.send();
  await assert.rejects(f.primary.read(a.scope, { commandId: randomUUID() }, f.origin(a)), { code: 'missing' });
});

test('Pi temporarily has no owner: only the registered original in-memory command can reconcile and stop', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  f.controls.gate = deferred();
  const c = await f.command(a);
  const sending = c.send();
  while (!f.calls.length) await tick();
  const original = a.scope;
  a.nativeId = original.owner.sessionId;
  a.scope = { ...a.scope, owner: null };
  const read = await f.primary.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(read.live.commandId, c.request.commandId);
  await assert.rejects(f.primary.prepare(a.scope,
    { prompt: 'must not relaunch', selection: c.request.selection }, f.origin(a)), { code: 'stale_parent' });
  const stopped = await f.primary.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(stopped.requested, true);
  assert.equal((await sending).turns[0].status, 'interrupted');
  assert.equal(f.calls.length, 1);
});

test('rewinding to a sibling branch isolates supplemental turns and returning restores the original branch', async t => {
  const f = fixture(t), a = f.add('A');
  const last = f.pair(a, 'initial question', 'original branch answer');
  const c = await f.command(a, 'external on original'); await c.send();
  const parent = a.entries[0].id;
  a.leafId = parent; f.pair(a, 'sibling question', 'sibling answer');
  a.epoch++;
  const sibling = await f.primary.read(a.scope, {}, f.origin(a));
  assert.equal(sibling.turns.length, 0);
  const branchCommand = await f.command(a, 'external on sibling');
  assert(!branchCommand.prepared.contextText.includes('external on original'));
  a.leafId = last.id; a.epoch++;
  const returned = await f.primary.read(a.scope, {}, f.origin(a));
  assert.equal(returned.turns[0].commandId, c.request.commandId);
});

test('draft cannot be adopted by a native session which never received its prepared Pi context', async t => {
  const f = fixture(t), a = f.add('draft', { draft: true });
  const c = await f.command(a, 'draft external'); await c.send();
  await f.primary.preparePi(a.scope, { prompt: 'intended Pi request' }, f.origin(a));
  const owner = f.add('other').scope.owner;
  a.scope = { ...a.scope, owner: { ...owner, conversationId: 'draft' } };
  f.pair(a, 'unrelated Pi request', 'unrelated reply');
  await assert.rejects(f.primary.read(a.scope, {}, f.origin(a)), { code: 'history_mismatch' });
  assert.equal(f.calls.length, 1);
});

test('history budget keeps exact complete exchanges and reports exclusions without invoking a driver', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'known credential', 'api_key=not-for-transfer');
  const small = await f.command(a);
  assert.equal(small.prepared.contextCounts.withheld, 1);
  assert.equal(typeof small.prepared.summary, 'string');
  assert(!small.prepared.contextText.includes('not-for-transfer'));
  f.pair(a, 'x'.repeat(50000), 'oversized');
  await assert.rejects(f.command(a), { code: 'handoff_limit' });
  assert.equal(f.calls.length, 0);
});

test('Codex → other agent → Codex uses the common transcript and fresh bindings, never a stale hidden resume', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native first', 'Pi final');
  await (await f.command(a, 'first Codex', 'codex')).send();
  await (await f.command(a, 'other agent', 'claude')).send();
  const back = await f.command(a, 'return Codex', 'codex');
  assert.match(back.prepared.contextText, /first Codex/);
  assert.match(back.prepared.contextText, /other agent/);
  const result = await back.send();
  assert.deepEqual(result.turns.map(turn => turn.execution.context), ['fresh', 'fresh', 'fresh']);
  assert.deepEqual(result.turns.map(turn => turn.execution.agent), ['codex', 'claude', 'codex']);
  assert.equal(f.calls[2].text, back.prepared.contextText + 'return Codex');
});

test('an adopted draft does not block later native sibling branches or attach its original external rows there', async t => {
  const f = fixture(t), a = f.add('draft', { draft: true });
  await (await f.command(a, 'draft message')).send();
  const pi = await f.primary.preparePi(a.scope, { prompt: 'first Pi request' }, f.origin(a));
  const owner = f.add('unused').scope.owner;
  a.scope = { ...a.scope, owner: { ...owner, conversationId: 'draft' } };
  f.pair(a, pi.message, 'original Pi reply');
  assert.equal((await f.primary.read(a.scope, {}, f.origin(a))).turns.length, 1);
  a.leafId = null; f.pair(a, 'new sibling root', 'new sibling answer'); a.epoch++;
  assert.equal((await f.primary.read(a.scope, {}, f.origin(a))).turns.length, 0);
  const command = await f.command(a, 'external on sibling');
  assert(!command.prepared.contextText.includes('draft message'));
  await command.send();
});

test('qualification rejection before engine admission remains not_sent, replayable and permits a corrected new command', async t => {
  const f = fixture(t), a = f.add('A');
  f.pair(a, 'native', 'reply');
  const c = await f.command(a);
  f.controls.eligible = false;
  await assert.rejects(c.send(), { code: 'qualification_required', accepted: false, acceptance: 'not_sent' });
  const read = await f.primary.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(read.status, 'idle');
  assert.equal(read.turns.length, 0);
  assert.equal(read.sendError, 'qualification_required');
  await assert.rejects(f.make().submit(a.scope, c.request, f.origin(a)),
    { code: 'qualification_required', acceptance: 'not_sent' });
  f.controls.eligible = true;
  await (await f.command(a, 'corrected')).send();
  assert.equal(f.calls.length, 1);
});

test('an oversized Pi-only tree is usable even after another conversation has created a ledger', async t => {
  const f = fixture(t), a = f.add('A'), b = f.add('B', { classic: true });
  await (await f.command(a)).send();
  for (let i = 0; i <= RUNTIME_HISTORY_LIMITS.entries; i++) f.append(b, 'user', 'large');
  const empty = await f.make().read(b.scope, {}, f.origin(b));
  assert.equal(empty.turns.length, 0);
  assert.equal(empty.selection, null);
  a.unavailable = true;
  await assert.rejects(f.make().read(a.scope, {}, f.origin(a)), { code: 'history_unavailable' });
});

test('a stop during a replay never invalidates an existing receipt', async t => {
  const f = fixture(t), a = f.add('A'), c = await f.command(a);
  const receipt = await c.send();
  a.historyGate = deferred();
  const pending = c.send();
  await tick();
  await f.primary.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  a.historyGate.resolve();
  assert.deepEqual(await pending, receipt);
  assert.deepEqual(await c.send(), receipt);
  const restarted = f.make();
  a.historyGate = deferred();
  const replay = restarted.submit(a.scope, c.request, f.origin(a));
  await tick();
  await restarted.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  a.busy = true;
  a.historyGate.resolve();
  await assert.rejects(replay, error => error.accepted !== false && error.code !== 'stopped');
  a.busy = false;
  assert.deepEqual(await restarted.submit(a.scope, c.request, f.origin(a)), receipt);
  assert.equal(f.calls.length, 1);
});

test('Stop with failed history verification unlocks local drafts and prevents a later replay', async t => {
  const f = fixture(t), a = f.add('A'), c = await f.command(a);
  a.historyGate = deferred();
  const pending = c.send();
  await tick();
  await f.primary.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  a.busy = true;
  a.historyGate.resolve();
  await assert.rejects(pending, { code: 'stopped', accepted: false });
  a.busy = false;
  const receipt = await f.primary.read(a.scope, { commandId: c.request.commandId }, f.origin(a));
  assert.equal(receipt.sendError, 'stopped');
  await assert.rejects(c.send(), { code: 'stopped', accepted: false });
  assert.equal(f.calls.length, 0);
  await (await f.command(a, 'new request')).send();
  assert.equal(f.calls.length, 1);
});

test('Stop during history verification prevents a launch', async t => {
  const f = fixture(t), a = f.add('A');
  const c = await f.command(a);
  a.historyGate = deferred();
  const sending = c.send();
  await tick();
  await f.primary.interrupt(a.scope, { commandId: c.request.commandId }, f.origin(a));
  a.historyGate.resolve();
  await assert.rejects(sending, { code: 'stopped', accepted: false });
  await assert.rejects(c.send(), { code: 'stopped', accepted: false });
  await assert.rejects(f.make().submit(a.scope, c.request, f.origin(a)), { code: 'stopped', accepted: false });
  assert.equal(f.calls.length, 0);
  await (await f.command(a, 'new user intent')).send();
  assert.equal(f.calls.length, 1);
});

test('stale epoch revokes cached reads, replay, cleanup and Stop even if the owner is unchanged', async t => {
  const f = fixture(t), a = f.add('A');
  const c = await f.command(a), result = await c.send(), origin = f.origin(a);
  const commandId = c.request.commandId;
  a.epoch++;
  for (const [method, params] of [['read', { commandId }], ['submit', c.request],
    ['interrupt', { commandId }], ['cleanup', { id: result.id, commandId }]]) {
    await assert.rejects(f.primary[method](a.scope, params, origin), { code: 'stale_parent' });
  }
  a.epoch--; a.unavailable = true;
  const restarted = f.make();
  await assert.rejects(restarted.submit(a.scope, c.request, origin), error => error.accepted !== false);
  a.unavailable = false;
  assert.equal((await restarted.submit(a.scope, c.request, origin)).commandId, commandId);
  assert.equal(f.calls.length, 1);
});

test('preflight failure with pending disposal returns a command-bound cleanup receipt', async t => {
  const f = fixture(t), a = f.add('A');
  const c = await f.command(a), commandId = c.request.commandId;
  f.controls.cleanup = false;
  f.controls.rejectProbe = true;
  await assert.rejects(c.send(), { code: 'cleanup_pending' });
  const read = await f.primary.read(a.scope, { commandId }, f.origin(a));
  assert.ok(read.cleanupPending && read.sendError);
  await assert.rejects(c.send(), { code: 'cleanup_pending' });
  f.controls.cleanup = true;
  const clean = await f.primary.cleanup(a.scope, { id: read.id, commandId }, f.origin(a));
  assert.equal(clean.commandId, commandId);
  assert.equal(clean.cleanupPending, false);
  assert.equal(clean.turns.length, 0);
  await assert.rejects(c.send(), { code: read.sendError, accepted: false });
  assert.equal(f.calls.length, 0);
});

test('identical exchanges have individual Pi receipts and control commands never absorb history', async t => {
  const f = fixture(t), a = f.add('A');
  const pi = prompt => f.primary.preparePi(a.scope, { prompt }, f.origin(a));
  for (let i = 0; i < 2; i++) {
    await (await f.command(a, 'same')).send();
    for (const cmd of ['/gui-capture disable', '/help', '!whoami']) assert.equal((await pi(cmd)).message, cmd);
    const next = await pi('repeat');
    assert.equal(next.contextCounts.included, 1);
    f.pair(a, next.message, 'OK');
  }
  const long = 'a'.repeat(33000);
  assert.equal((await pi(long)).message, long);
});

test('native file bodies do not cross model boundaries as ordinary conversation text', async t => {
  const f = fixture(t), a = f.add('attachment');
  f.pair(a, 'read\n<pi-file name="doc" meta="text">hidden bytes</pi-file>', 'attachment-derived answer');
  f.pair(a, 'plain', 'safe answer');
  const request = await f.command(a, 'next');
  assert.equal(request.prepared.contextCounts.withheld, 1);
  assert.doesNotMatch(request.prepared.contextText, /hidden bytes|attachment-derived answer/);
  assert.match(request.prepared.contextText, /safe answer/);
});
