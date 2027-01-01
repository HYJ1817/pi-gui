'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createOrdinarySessions } = require('../server/ordinary-sessions.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { runFreshChat } = require('../server/agent-platform/pi-chat.js');
const { privateJournal } = require('../server/agent-platform/journal.js');
const { claimProfile, installation, version } = require('../server/agents/pi-interactive-profile.js');
const { reviewModels, pinReviewSource, createPiReviewProfile } = require('../server/agents/pi-review-profile.js');
const { createPiInteractive } = require('../server/agents/pi-interactive.js');

const [other, route] = reviewModels;
const { model, modelId, provider } = route;
const text = '只读问题\n\n--- 以下为选定材料，仅供参考 ---\n选择的材料';
const hash = value => createHash('sha256').update(value).digest('hex');
const failure = (code, acceptance) => Object.assign(Error(code), { code, acceptance });

function fixture(t) {
  const world = testTemp('pi-chat-host-');
  function dir(name) {
    const p = path.join(world, name);
    fs.mkdirSync(p, { mode: 0o700 });
    return p;
  }
  const dataDir = dir('data'), cwd = dir('project'), roots = [cwd, dir('second')];
  const modelsFile = path.join(dir('source'), 'models.json');
  const apiKey = randomUUID();
  function write(routes) {
    fs.writeFileSync(modelsFile, JSON.stringify({ providers: { magpie: {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:3425/v1', apiKey,
      models: routes.map(r => ({ id: r.modelId })) } } }));
  }
  write(reviewModels);
  const { projectDirectory } = createOrdinarySessions({ getProjects: () => roots.map(path => ({ path })) });
  const draft = (project = cwd) => {
    const workspace = projectDirectory(project);
    return { ...workspace, workspace, owner: null, conversationId: randomUUID() };
  };
  const scope = draft();
  const profiles = [];
  const pi = { reviewModels, pinReviewSource, installation: () => ({ identity: 'fixture', version }),
    createPiReviewProfile(args) {
      const profile = createPiReviewProfile(args);
      profiles.push(profile);
      return profile;
    } };
  const options = { dataDir, protectedRoots: () => roots, projectDirectory, modelsFile };
  const open = (settings, adapters) => createChatAgentHost({ ...options, ...settings }, {
    pi: { ...pi, ...adapters },
    createStorePermissions: () => createStorePermissions({ privacyCheck: (_, flags) => flags.directory && flags.initialize }),
  });
  const registry = createRuntimeRegistry({ dataDir });
  t.after(async () => {
    await registry.dispose();
    for (const profile of profiles) profile.dispose();
  });
  return { world, cwd, roots, draft, scope, modelsFile, apiKey, open, write, profiles, registry, options };
}

test('independent Pi accepts a verified draft and Classic without granting parent review', t => {
  const { scope, open, profiles } = fixture(t);
  const host = open();
  const classic = { ...scope, conversationId: null, owner: { conversationId: 'classic-chat', sessionId: 'native' },
    workspace: { cwd: scope.cwd, projectId: null, workspaceId: null, workspaceEpoch: '9' } };
  const task = { target: 'pi', model, material: { included: ['a'], excluded: [], truncated: false,
    text: 'a', digest: hash('a') } };
  for (const candidate of [scope, classic]) {
    assert.deepEqual(host.piChat(candidate), { available: true, model, version });
    assert.equal(host.delegation(candidate), false);
    assert.equal(host.profiles(candidate)[0].available, false);
    assert.equal(host.review(candidate, 'pi', task), null);
  }
  assert.equal(profiles.length, 0);
  const parent = { ...scope, owner: { ...scope.workspace, conversationId: scope.conversationId, sessionId: 'parent' } };
  assert.equal(host.delegation(parent), true);
  assert.equal(host.reviewParent(scope.workspace), true);
  for (const change of [{ material: null }, { model: other.model }, { threadId: 'old' },
    { material: { ...task.material, truncated: true } }]) assert.equal(host.review(parent, 'pi', { ...task, ...change }), null);
  const review = host.review(parent, 'pi', task);
  assert.equal(review.materialDigest, task.material.digest);
  review.dispose();
});

test('startup restrictions, foreign or stale workspaces and unregistered projects deny both discovery and signing', t => {
  const { scope, open, cwd, roots, draft, profiles } = fixture(t);
  const host = open({ reviewProject: cwd, reviewModel: model });
  const deny = (q, s) => {
    assert.equal(q.piChat(s).available, false);
    assert.equal(q.piProfile(s, hash(text)), null);
  };
  for (const options of [{ disabled: true }, { reviewProject: '' }, { reviewProject: cwd }, { reviewModel: 'other' }]) {
    deny(open(options), scope);
  }
  const second = draft(roots[1]);
  assert.equal(host.piChat(scope).available, true);
  for (const foreign of [second, { ...scope, workspace: second.workspace }, { ...scope, cwd: second.cwd },
    { ...scope, workspaceId: 'worktree-x' }, { ...scope, workspaceEpoch: 'old' }]) deny(host, foreign);
  const lazy = open();
  assert.equal(lazy.piChat(scope).available, true);
  assert.equal(lazy.piChat(second).available, true);
  roots.pop();
  deny(lazy, second);
  fs.renameSync(cwd, cwd + '-old');
  fs.mkdirSync(cwd);
  for (const q of [host, lazy]) {
    deny(q, scope);
    deny(q, draft());
  }
  assert.equal(profiles.length, 0);
});

test('installation and route stay pinned, with scoped diagnostics and no fallback after a source edit', t => {
  const { scope, roots, open, write, profiles, modelsFile } = fixture(t);
  const fixed = { reviewProject: scope.cwd, reviewModel: model };
  for (const [code, reason] of [['version_mismatch', 'version_mismatch'], ['private', 'pi_installation_unverified']]) {
    const q = open(fixed, { installation() { throw failure(code); } });
    assert.equal(q.piChat(scope).reason, reason);
    assert.equal(q.piChat({ ...scope, projectId: 'foreign' }).reason, 'qualification_required');
    assert.equal(q.piProfile(scope, hash(text)), null);
  }
  let identity = 'original';
  const pinned = open(fixed, { installation: () => ({ identity }) });
  assert.deepEqual(pinned.piChat(scope), { available: true, model });
  const legacy = pinned.piProfile(scope, hash(text));
  assert.equal(legacy.model, model);
  legacy.dispose();
  identity = 'replacement';
  assert.equal(pinned.piChat(scope).reason, 'pi_installation_unverified');
  const lazy = open();
  assert.equal(lazy.piChat(scope).model, model);
  for (const bad of [null, '', 'a'.repeat(63), 'A'.repeat(64), [hash(text)]]) assert.equal(lazy.piProfile(scope, bad), null);
  write([other]);
  assert.equal(lazy.piChat(scope).reason, 'pi_gateway_unverified');
  assert.equal(lazy.piProfile(scope, hash(text)), null);
  assert.equal(open().piChat(scope).model, other.model);
  roots.push(path.dirname(modelsFile));
  assert.equal(open().piChat(scope).available, false);
  assert.deepEqual(profiles, [legacy]);
});

test('signed profile has a private empty cwd, a pinned route and one exact prompt, without copying the credential', async t => {
  const { scope, open, apiKey, modelsFile } = fixture(t);
  const host = open(), inputDigest = hash(text);
  const profile = host.piProfile(scope, inputDigest);
  const root = path.dirname(profile.cwd);
  assert.deepEqual(fs.readdirSync(profile.cwd), []);
  assert.deepEqual(fs.readdirSync(path.join(root, 'home')), ['models.json']);
  assert.ok(!fs.readFileSync(path.join(root, 'home', 'models.json'), 'utf8').includes(apiKey));
  assert.match(profile.identity, /^[a-f0-9]{64}$/);
  assert.equal(profile.materialDigest, inputDigest);
  const claim = profile.claim({ authorize: () => true });
  assert.throws(() => profile.claim({ authorize: () => true }), { code: 'invalid_profile' });
  const owner = claimProfile(claim, profile.cwd, randomUUID());
  try {
    owner.guard('launch');
    assert.throws(() => owner.guard('turn', { inputDigest: hash(text + '!') }), { code: 'qualification_required' });
    owner.guard('turn', { inputDigest });
    assert.throws(() => owner.guard('turn', { inputDigest }), { code: 'qualification_required' });
    fs.appendFileSync(modelsFile, ' ');
    assert.throws(() => owner.guard('current'), { code: 'qualification_required' });
  } finally { await owner.release(); }
  profile.dispose();
  assert.equal(fs.existsSync(root), false);
});

// Use the actual project resolver, profile, journal verifier and external
// slots. The peer consumes the one-use capability just as pi-interactive does.
function execution(t, adapters) {
  const f = fixture(t), host = f.open({}, adapters);
  const { scope, registry } = f;
  const job = { id: randomUUID(), commandId: randomUUID(), text: '', denied: 0, stopped: false };
  const state = { current: true, settles: 0, sends: 0, closes: 0, clean: true, eligible: true };
  const journal = privateJournal({ ...f.options, current: target => target === scope });
  const threadId = randomUUID(), turnId = randomUUID();
  function createDriver({ instanceId, profile, cwd, onEvent }) {
    const owner = claimProfile(profile, cwd, instanceId);
    const emit = (type, seq, extra) => onEvent({ source: 'pi', scope: 'dedicated',
      instanceId, threadId, turnId, type, seq, ...extra });
    const turnProof = { threadId, turnId, model, inputDigest: hash(text) };
    return {
      probe() {
        owner.guard('launch');
        return { available: true, models: [{ id: model, name: model }],
          evidence: { source: 'pi', transport: 'rpc', scope: 'dedicated', handshake: 'yes',
            production: true, version, ...state.evidence } };
      },
      start(input) {
        assert.deepEqual(input, { model });
        owner.guard('start', input);
        state.afterStart?.();
        return { threadId, model, ...state.binding };
      },
      async turn(input) {
        assert.deepEqual(input, { text });
        assert.ok(job.driver && job.sent);
        assert.equal(registry.inUseOverlapping(cwd), true);
        state.beforeSend?.({ owner, turnProof });
        owner.guard('turn', turnProof);
        state.sends++;
        if (state.beforeAck) throw state.beforeAck;
        state.emit = emit;
        emit('accepted', 1, state.ack);
        await state.accepted?.({ owner, emit, turnProof });
        if (state.afterAck) throw state.afterAck;
        owner.guard('current');
        emit('terminal', 10, { status: state.status ?? 'completed' });
        return { status: state.status ?? 'completed', text: state.status ? '' : '完成', turnId, ...state.answer };
      },
      interrupt() { return state.interrupt(); },
      async close() {
        state.closes++;
        await owner.release();
        return { instanceId, cleanup: state.clean ? 'confirmed' : 'unknown', exited: true };
      },
    };
  }
  const run = overrides => runFreshChat({ scope, job, model, text, registry, createDriver,
    profileFor: host.piProfile, verifyRoot: root => journal.verify(scope, root),
    guard() {
      if (!state.current) throw failure('stale_workspace');
      return true;
    },
    settleGuard() {
      assert.ok(job.sent && job.turnId);
      state.settles++;
      if (!state.eligible) throw failure('qualification_required');
      return true;
    },
    async release(lease) {
      state.lease = lease;
      state.beforeRelease = { driver: job.driver, answer: job.freshAnswer, failure: job.failure };
      await lease.release();
    }, ...overrides });
  return { ...f, host, state, job, run, threadId, turnId };
}

test('one accepted turn binds the UTF-8 input, ignores foreign events and allows only settlement after owner change', async t => {
  const { run, state, job, registry, profiles, threadId, turnId } = execution(t);
  state.beforeSend = ({ owner, turnProof }) => {
    for (const patch of [{ inputDigest: hash('wrong') }, { threadId: 'other' }, { turnId: '' }]) {
      assert.throws(() => owner.guard('turn', { ...turnProof, ...patch }), { code: 'qualification_required' });
    }
  };
  state.accepted = ({ owner, emit, turnProof }) => {
    assert.equal(job.turnId, turnId);
    state.current = false;
    assert.throws(() => owner.guard('turn', turnProof), { code: 'qualification_required' });
    assert.throws(() => owner.guard('launch'), { code: 'qualification_required' });
    emit('delta', 2, { text: '完' });
    for (const patch of [{ scope: 'simulation' }, { source: 'codex' }, { instanceId: 'old' },
      { threadId: 'foreign' }, { turnId: 'foreign' }, { seq: 2 }, { seq: 0 }, { seq: NaN }]) {
      emit('delta', 8, { text: 'wrong', ...patch });
    }
    emit('approval_denied', 3);
    emit('approval_denied', 3);
    emit('delta', 4, { text: '成' });
  };
  const answer = await run();
  assert.deepEqual(answer, { threadId, turnId, status: 'completed', text: '完成', identity: profiles[0].identity });
  assert.equal(job.freshAnswer, answer);
  assert.equal(state.beforeRelease.answer, answer);
  assert.equal(state.beforeRelease.driver, null);
  assert.equal(profiles[0].materialDigest, hash(text));
  state.emit('delta', 11, { text: 'late' });
  assert.equal(job.text, '完成');
  assert.equal(job.denied, 1);
  assert.ok(state.settles > 0);
  assert.equal(registry.liveCount(), 0);
  assert.equal(fs.existsSync(path.dirname(profiles[0].cwd)), false);
  await assert.rejects(run(), { code: 'conflict' });
  assert.equal(state.sends, 1);
});

test('stop waits for the native interrupted result, including when temporary cleanup must be retried', async t => {
  const { run, state, job, profiles, registry } = execution(t);
  const accepted = Promise.withResolvers(), stopped = Promise.withResolvers();
  state.accepted = () => { accepted.resolve(); return stopped.promise; };
  state.interrupt = () => { state.status = 'interrupted'; stopped.resolve(); };
  const pending = run();
  await accepted.promise;
  const cwd = profiles[0].cwd, file = path.join(cwd, 'residual');
  job.stopped = true;
  assert.equal(job.freshAnswer, undefined);
  // Create the obstruction during close, after final profile verification.
  const close = job.driver.close;
  job.driver.close = async () => {
    const receipt = await close();
    fs.writeFileSync(file, 'preserve');
    return receipt;
  };
  await job.driver.interrupt();
  await assert.rejects(pending, { code: 'cleanup_pending' });
  assert.equal(job.freshAnswer.status, 'interrupted');
  assert.equal(job.driver, null);
  assert.equal(registry.liveCount(), 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'preserve');
  fs.unlinkSync(file);
  await state.lease.release();
  assert.equal(state.closes, 1);
  assert.equal(registry.liveCount(), 0);
  assert.equal(fs.existsSync(path.dirname(cwd)), false);
});

test('completed and failed native replies survive a rejected release without a second send', async t => {
  for (const status of ['completed', 'failed']) {
    const { run, state, job, registry, profiles } = execution(t);
    state.clean = false;
    if (status === 'failed') state.status = status;
    await assert.rejects(run(), { code: 'cleanup_pending' });
    assert.equal(job.freshAnswer.status, status);
    assert.equal(state.beforeRelease.answer, job.freshAnswer);
    assert.equal(job.failure, undefined);
    assert.equal(registry.liveCount(), 1);
    assert.ok(fs.existsSync(profiles[0].cwd));
    await assert.rejects(run(), { code: 'conflict' });
    state.clean = true;
    await state.lease.release();
    assert.equal(state.sends, 1);
    assert.equal(registry.liveCount(), 0);
    assert.equal(fs.existsSync(path.dirname(profiles[0].cwd)), false);
  }
});

test('native acceptance errors retain their original classification across a separate cleanup failure', async t => {
  for (const acceptance of ['not_sent', 'rejected', 'unknown', 'accepted']) {
    const { run, state, job, registry } = execution(t);
    const error = failure('native_failure', acceptance);
    state[acceptance === 'accepted' ? 'afterAck' : 'beforeAck'] = error;
    state.clean = false;
    await assert.rejects(run(), { code: 'cleanup_pending' });
    assert.equal(job.failure, error);
    assert.equal(state.beforeRelease.failure, error);
    assert.equal(!!job.turnId, acceptance === 'accepted');
    assert.equal(job.freshAnswer, undefined);
    assert.equal(job.driver, null);
    await assert.rejects(run(), { code: 'conflict' });
    state.clean = true;
    await state.lease.release();
    assert.equal(registry.liveCount(), 0);
  }
});

test('unreserved profiles are removed, stopped or invalid requests never enter the driver', async t => {
  const { run, job, profiles, registry } = execution(t);
  const fresh = () => ({ ...job, id: randomUUID(), commandId: randomUUID() });
  for (const input of ['', '/command', ' \n!cmd', '@file', 'bad\0input', '中'.repeat(22000)]) {
    await assert.rejects(run({ job: fresh(), text: input }), { code: input.length > 20000 ? 'input_limit' : 'invalid_request' });
  }
  await assert.rejects(run({ job: { ...fresh(), stopped: true } }), { code: 'stopped' });
  assert.equal(profiles.length, 0);
  for (const [patch, code] of [
    [{ model: other.model }, 'isolation_unverified'],
    [{ verifyRoot() { throw failure('storage'); } }, 'storage'],
    [{ registry: { reserveExternal() { throw failure('workspace_in_use'); } } }, 'workspace_in_use'],
  ]) {
    const next = fresh();
    await assert.rejects(run({ ...patch, job: next, createDriver: assert.fail }), { code });
    assert.equal(next.failure.code, code);
    assert.equal(!!next.sent, false);
    assert.equal(fs.existsSync(path.dirname(profiles.at(-1).cwd)), false);
    assert.equal(registry.liveCount(), 0);
  }
});

test('wrong driver evidence, parent thread, pre-send stop and revocation never authorize a prompt', async t => {
  for (const mode of ['handshake', 'simulation', 'transport', 'parent', 'model', 'owner', 'stop', 'before-send']) {
    const { run, scope, job, state, registry } = execution(t);
    let code = 'qualification_required';
    if (mode === 'handshake') state.evidence = { handshake: 'unknown' };
    if (mode === 'simulation') state.evidence = { scope: 'simulation', production: false };
    if (mode === 'transport') state.evidence = { transport: 'stdio' };
    if (mode === 'parent') {
      scope.owner = { sessionId: 'parent' };
      state.binding = { threadId: 'parent' };
      code = 'thread_mismatch';
    }
    if (mode === 'model') { state.binding = { model: other.model }; code = 'thread_mismatch'; }
    if (mode === 'owner') { state.afterStart = () => { state.current = false; }; code = 'stale_workspace'; }
    if (mode === 'stop') { state.afterStart = () => { job.stopped = true; }; code = 'stopped'; }
    if (mode === 'before-send') state.beforeSend = () => { state.current = false; };
    await assert.rejects(run(), { code });
    if (mode === 'before-send') assert.equal(job.failure.acceptance, 'not_sent');
    assert.equal(state.sends, 0);
    assert.equal(state.settles, 0);
    assert.equal(registry.liveCount(), 0);
    assert.equal(job.driver, null);
  }
});

test('foreign acceptance, inconsistent terminal evidence and lost qualification block settlement and replay', async t => {
  for (const patch of [{ ack: { instanceId: 'foreign' } }, { ack: { turnId: 'other' } },
    { answer: { turnId: 'wrong' } }, { answer: { status: 'failed' } }, { answer: { status: 'busy' } },
    { answer: { text: '' } }, { eligible: false }]) {
    const { run, state, job, registry } = execution(t);
    Object.assign(state, patch);
    await assert.rejects(run(), { code: patch.eligible === false ? 'qualification_required' : 'unknown' });
    if (patch.ack) assert.equal(job.turnId, undefined);
    assert.equal(job.freshAnswer, undefined);
    assert.ok(job.sent);
    await assert.rejects(run(), { code: 'conflict' });
    assert.equal(registry.liveCount(), 0);
    assert.equal(state.sends, 1);
  }
});

// Pi 1.12.0 dist/modes/rpc/rpc-mode.js and dist/core/agent-session.js:
// request() returns the RPC data payload. No executable is launched. Use
// the real Windows installation resolver with a synthetic npm layout.
test('pinned package version and isolated Pi interactive RPC reach exactly one verified reply', async t => {
  const { run, world, scope, host, state, profiles, job, registry } = execution(t, { installation });
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    assert.equal(host.piChat(scope).reason, 'unsupported_platform');
    assert.throws(installation, { code: 'unsupported_platform' });
    return;
  }
  const packageName = '@earendil-works/pi-coding-agent';
  const pkg = path.join(world, 'npm', 'node_modules', packageName);
  const bin = 'dist/bundle/cli.js', entry = path.join(pkg, bin);
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, 'throw Error("unexpected launch");');
  const manifest = value => fs.writeFileSync(path.join(pkg, 'package.json'),
    JSON.stringify({ name: packageName, version: value, bin: { pi: bin } }));
  const old = process.env.APPDATA;
  process.env.APPDATA = world;
  t.after(() => {
    if (old === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = old;
  });
  manifest('0.0.0');
  assert.throws(installation, { code: 'version_mismatch' });
  manifest(version);
  assert.equal(installation().version, version);
  assert.deepEqual(host.piChat(scope), { available: true, version, model });

  let argv, calls = [], messages = [];
  const native = { provider, id: modelId, name: modelId }, sessionId = randomUUID();
  function createRpcBridge({ launch, publish, runtime }) {
    argv = launch.launcher(['--mode', 'rpc']).spawnArgs;
    const cwd = runtime.getCurrentCwd().replaceAll('\\', '/');
    const sections = { preamble: argv[argv.indexOf('--system-prompt') + 1],
      cwd: '<cwd>\n' + cwd + '\n</cwd>',
      model: '<model>\nYou are powered by the model ' + modelId + ' (provider: magpie).\n</model>' };
    return {
      start() { publish({ type: 'bridge_status', state: 'ready' }); },
      stop() {},
      request(cmd) {
        calls.push(cmd);
        switch (cmd.type) {
          case 'set_auto_retry': case 'set_auto_compaction': return {};
          case 'get_commands': return { commands: [] };
          case 'get_available_models': return { models: [native] };
          case 'set_model': return native;
          case 'get_state': return { model: native, sessionId, isStreaming: false, isCompacting: false,
            pendingMessageCount: 0, autoCompactionEnabled: false, messageCount: messages.length };
          case 'prompt': {
            const message = { role: 'assistant', provider, model: modelId, stopReason: 'stop',
              content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: '已完成' }], timestamp: 3 };
            messages = [{ role: 'system', content: '', sections, timestamp: 1 },
              { role: 'user', content: [{ type: 'text', text: cmd.message }], timestamp: 2 }, message];
            publish({ type: 'agent_start' });
            publish({ type: 'turn_start' });
            for (const m of messages) publish({ type: 'message_end', message: m });
            publish({ type: 'turn_end', message, toolResults: [] });
            publish({ type: 'agent_end', messages, willRetry: false });
            publish({ type: 'agent_settled', aborted: false });
            return { disposition: 'started' };
          }
          case 'get_messages': return { messages };
          default: assert.fail('unexpected RPC command');
        }
      },
    };
  }
  const reply = await run({ createDriver: opts => createPiInteractive(opts, {
    createRpcBridge, createPiSupervisor: () => ({ dispose() {} }), launchOwnedProcess: assert.fail,
  }) });
  assert.equal(reply.threadId, sessionId);
  assert.equal(reply.text, '已完成');
  assert.equal(job.text, reply.text);
  assert.equal(job.driver, null);
  assert.deepEqual(argv.slice(0, 3), [entry, '--mode', 'rpc']);
  for (const flag of ['--no-session', '--offline', '--no-tools', '--no-extensions', '--no-mcp',
    '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-approve']) assert.ok(argv.includes(flag));
  assert.equal(argv[argv.indexOf('--model') + 1], model);
  assert.deepEqual(calls.filter(c => c.type === 'prompt'), [{ type: 'prompt', message: text }]);
  assert.deepEqual(calls.filter(c => c.type === 'set_model'), [{ type: 'set_model', provider, modelId }]);
  assert.ok(calls.some(c => c.type === 'set_auto_retry' && c.enabled === false));
  assert.ok(state.settles > 0);
  assert.equal(registry.liveCount(), 0);
  assert.equal(fs.existsSync(path.dirname(profiles[0].cwd)), false);
});

for (const draft of [true, false]) test('unreserved Pi profile retains its own disposer after a failed reservation and cleanup without sending · ' +
  (draft ? 'draft' : 'running owner'), async t => {
  const { createConversations } = require('../server/agent-platform/conversations.js');
  const { selectionFor } = require('../server/agent-platform/catalog.js');
  const { createStoreDisk } = require('../server/subagents/store-fs.js');
  const f = fixture(t), host = f.open(), scope = f.scope;
  const owner = { ...scope.workspace, conversationId: scope.conversationId, sessionId: randomUUID(),
    runtimeId: randomUUID(), runtimeGeneration: '1', backendInstance: randomUUID() };
  if (!draft) scope.owner = owner;
  const current = () => true;
  const journal = privateJournal({ ...f.options, current,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }) });
  let witness, attempts = 0;
  const service = createConversations({ journal, current, registry: {
    reserveExternal({ cwd }) {
      attempts++;
      witness = path.join(path.dirname(cwd), 'foreign');
      fs.writeFileSync(witness, 'preserve', { flag: 'wx' });
      throw failure('workspace_in_use');
    },
  }, pi: { status: host.piChat, catalog: host.piChat, createDriver: assert.fail, profileFor: host.piProfile } });
  const command = { commandId: randomUUID(), model, selection: selectionFor('pi', model), revision: 0,
    prompt: 'no model call', confirm: true };
  let id;
  try {
    await assert.rejects(service.submit(scope, command), { code: 'cleanup_pending' });
    const [row] = service.read(scope).items;
    id = row.id;
    assert.equal(row.sendError, 'workspace_in_use');
    assert.equal(row.cleanupRetryable && row.cleanupPending && row.unbound, true);
    await assert.rejects(service.cleanup({ ...scope, workspaceEpoch: 'changed' }, id), { code: 'missing' });
    const sibling = f.draft();
    if (!draft) sibling.owner = { ...owner, conversationId: sibling.conversationId, sessionId: randomUUID() };
    const replacement = { ...scope, owner: { ...owner, runtimeGeneration: '2' } };
    for (const next of [sibling, replacement]) {
      const other = service.read(next, id);
      assert.equal(other.cleanupPending, true);
      assert.equal(other.cleanupRetryable, false);
      await assert.rejects(service.cleanup(next, id), { code: 'missing' });
    }
    await assert.rejects(service.cleanup(scope, id), { code: 'cleanup_pending' });
    assert.equal(service.read(sibling, id).cleanupRetryable, false);
    await assert.rejects(service.cleanup(replacement, id), { code: 'missing' });
    assert.equal(fs.readFileSync(witness, 'utf8'), 'preserve');
    assert.equal(attempts, 1);
  } finally { if (witness && fs.existsSync(witness)) fs.unlinkSync(witness); }
  assert.deepEqual(await service.cleanup(scope, id), { released: true });
  assert.equal(fs.existsSync(path.dirname(witness)), false);
  assert.equal(service.read(scope).items.length, 0);
  await assert.rejects(service.submit(scope, command), { code: 'workspace_in_use' });
  assert.equal(attempts, 1);
});
