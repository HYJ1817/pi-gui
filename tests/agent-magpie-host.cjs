'use strict';
// Only temporary synthetic files and in-process peers. No local Codex config,
// model discovery, credentials, network, executable or RPC connection.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createMagpieHost } = require('../server/agent-platform/magpie-host.js');
const { createCodexProfile, claimCodexProfile } = require('../server/agents/codex-profile.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createOrdinarySessions } = require('../server/ordinary-sessions.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

const marker = 'synthetic-never-forward-' + randomUUID();
const header = '[model_providers.magpie]';
const url = 'base_url = "http://127.0.0.1:3425/v1"';
const wire = 'wire_api = "responses"';
const valid = [
  'model = "untrusted"', 'args = [', '  "[model_providers.magpie]", # not a table', ']',
  '[projects."C:\\\\synthetic"]', 'trust_level = "trusted"', '[model_providers.other]',
  'base_url = "http://example.invalid"', header + ' # local', url, wire + ' # fixed',
  'experimental_bearer_token = "' + marker + '"', 'http_headers = { Authorization = "' + marker + '" }',
].join('\r\n');
const row = { id: 'chat-one', model: MAGPIE_MODELS[0], revision: 0 };
const task = { id: 'review-one', commandId: 'command-one', model: MAGPIE_MODELS[1], target: 'codex',
  prompt: 'review', material: { digest: 'a'.repeat(64), text: 'fixture', included: ['file'], excluded: [], truncated: false } };

function fixture() {
  const world = testTemp('pi-magpie-host-');
  function dir(name) {
    const value = path.join(world, name);
    fs.mkdirSync(value, { mode: 0o700 });
    return value;
  }
  const dataDir = dir('data'), a = dir('first'), b = dir('second'), roots = [a, b];
  const codexConfig = path.join(dir('source'), 'config.toml');
  fs.writeFileSync(codexConfig, valid);
  const { projectDirectory } = createOrdinarySessions({ getProjects: () => roots.map(path => ({ path })) });
  function scope(cwd = a) {
    const workspace = projectDirectory(cwd), conversationId = 'conversation-1';
    return { ...workspace, workspace, conversationId, owner: { ...workspace, conversationId, sessionId: 'parent-1' } };
  }
  const acl = [], profiles = [];
  const options = { dataDir, protectedRoots: () => roots, projectDirectory, reviewProject: a, codexConfig,
    createStorePermissions: () => createStorePermissions({ privacyCheck(file, flags) {
      acl.push({ file, ...flags });
      return true;
    } }),
    createCodexProfile(args) {
      profiles.push(args);
      return createCodexProfile(args);
    } };
  const open = overrides => createMagpieHost({ ...options, ...overrides });
  return { world, a, b, dataDir, codexConfig, roots, scope, acl, profiles, open, options };
}

test('chat host lazily binds distinct registered projects and respects an explicit restriction', () => {
  const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
  const { reviewModels } = require('../server/agents/pi-review-profile.js');
  const f = fixture(), { createStorePermissions, createCodexProfile, ...base } = f.options;
  const adapters = { createStorePermissions, createCodexProfile, pi: { reviewModels } };
  const all = { ...base, reviewProject: undefined };
  const host = createChatAgentHost(all, adapters);
  const a = f.scope(), b = f.scope(f.b);
  denied(createChatAgentHost({ ...all, disabled: true }, adapters), a);
  denied(createChatAgentHost({ ...all, reviewProject: '' }, adapters), b);
  denied(host, { ...a, cwd: f.b });
  assert.deepEqual(fs.readdirSync(f.dataDir), []);
  const chat = { ...row, model: 'grok/grok-4.7' };
  const first = host.chat(a, chat), second = host.chat(b, chat);
  assert.ok(first.identity && second.identity && first.identity !== second.identity);
  assert.equal(host.chat(a, chat).identity, first.identity);
  denied(createChatAgentHost(base, adapters), b);
  denied(host, { ...a, workspaceEpoch: b.workspaceEpoch });
  f.roots.splice(0, 1);
  denied(host, a);
  assert.ok(host.enabled(b, 'codex'));
  fs.appendFileSync(f.codexConfig, '\n');
  denied(host, b);
});

function denied(host, scope) {
  assert.equal(host.enabled(scope, 'codex'), false);
  assert.equal(host.chat(scope, row), null);
  assert.equal(host.delegation(scope), false);
  assert.equal(host.review(scope, 'codex', task), null);
  assert.equal(host.chatProfile(scope).available, false);
  assert.ok(host.chatProfile(scope).reason);
  assert.ok(host.profiles(scope).every(p => !p.available && !p.models.length));
  assert.ok(!JSON.stringify(host.profiles(scope)).includes(marker));
}

test('explicit startup only, unique fixed table, no ambiguous aliases or lookalike values', () => {
  const f = fixture(), scope = f.scope();
  assert.equal(createMagpieHost(), null);
  assert.equal(f.open({ reviewProject: null }), null);
  assert.equal(f.open({ codexConfig: undefined }), null);
  for (const text of [
    '', '# ' + header + '\n' + url + '\n' + wire, 'value = """\n' + valid + '\n"""',
    valid.replace(header + ' # local', '[[model_providers.magpie]]'),
    valid.replace(header + ' # local', '[model_providers.magpie.extra]'),
    valid.replace(url, ''), valid.replace(wire, ''), valid.replace('3425/v1', '3425/v1/'),
    valid.replace('3425/v1', '3425/v1#x'), valid.replace('responses', 'chat'),
    valid + '\n' + header, valid + '\n[model_providers."magpie"]',
    valid + '\n"base_url" = "other"', valid + '\nwire_api = "responses"',
    valid + '\n"wire_\\u0061pi" = "other"', valid + '\n[other]\n' + header,
    'model_providers.magpie = {}\n' + valid, '[model_providers]\nmagpie = {}\n' + valid,
    valid.replace(wire, '[other]\n' + wire), valid + '\nvalue = """', Buffer.from([0xff]),
  ]) {
    fs.writeFileSync(f.codexConfig, text);
    denied(f.open(), scope);
  }
  assert.deepEqual(fs.readdirSync(f.dataDir), []);
  assert.equal(f.profiles.length, 0);
});

test('private persistent owner, real profile guard and no secret, config or user options in the isolated home', () => {
  const f = fixture(), scope = f.scope();
  const host = f.open({ createStorePermissions });
  assert.equal(host.enabled(scope, 'codex'), true, host.chatProfile(scope).reason);
  assert.equal(host.enabled(scope, 'pi'), false);
  assert.deepEqual(host.profiles(scope).map(p => p.available), [false, true]);
  assert.deepEqual(host.chatProfile(scope).models.map(m => m.id), MAGPIE_MODELS);
  const profile = host.chat(scope, row);
  const capability = profile.claim({ authorize: () => true });
  const owner = claimCodexProfile(capability, profile.cwd, 'instance');
  try {
    owner.guard('launch');
    assert.equal(owner.magpie, true);
    assert.equal(owner.accountId, 'magpie-local');
    assert.equal(owner.env.CODEX_HOME, owner.home);
    assert.ok(owner.home.startsWith(f.dataDir + path.sep));
    assert.deepEqual(fs.readdirSync(owner.home), []);
    assert.deepEqual(fs.readdirSync(profile.cwd), []);
    assert.ok(!JSON.stringify([profile, capability, owner, f.profiles]).includes(marker));
    for (const input of f.profiles) {
      assert.ok(Object.keys(input).every(k => ['root', 'cwd', 'home', 'magpie', 'accountId', 'identity',
        'resumeThreadId', 'authorize'].includes(k)));
    }
    fs.writeFileSync(path.join(owner.home, 'history.jsonl'), 'native-fixture');
  } finally { owner.release(); }
  const next = f.open({ createStorePermissions });
  const resumed = next.chat(scope, { ...row, revision: 1, threadId: 'thread', driverScope: 'dedicated',
    identity: profile.identity });
  assert.equal(resumed?.identity, profile.identity);
  assert.equal(resumed.cwd, profile.cwd);
  assert.equal(fs.readFileSync(path.join(owner.home, 'history.jsonl'), 'utf8'), 'native-fixture');
  assert.equal(fs.readFileSync(f.codexConfig, 'utf8'), valid);
});

test('content edits, identical file replacement, hardlinks and missing source invalidate live claims', () => {
  for (const mode of ['edit', 'replace', 'link', 'missing']) {
    const f = fixture(), host = f.open(), scope = f.scope();
    const p = host.chat(scope, row), unused = host.review(scope, 'codex', task);
    const owner = claimCodexProfile(p.claim({ authorize: () => true }), p.cwd, 'instance');
    try {
      owner.guard('current');
      if (mode === 'edit') fs.writeFileSync(f.codexConfig, valid.replace('untrusted', 'different'));
      if (mode === 'link') fs.linkSync(f.codexConfig, f.codexConfig + '-link');
      if (mode === 'replace' || mode === 'missing') fs.renameSync(f.codexConfig, f.codexConfig + '-old');
      if (mode === 'replace') fs.writeFileSync(f.codexConfig, valid);
      denied(host, scope);
      assert.throws(() => owner.guard('turn'), { code: 'qualification_required' });
      assert.throws(() => unused.claim({ authorize: () => true }), { code: 'qualification_required' });
    } finally { owner.release(); }
  }
});

test('same-name replacement or lost ownership never initializes, repairs or adopts an existing namespace', () => {
  for (const part of ['root', 'cwd', 'home', 'record', 'project']) {
    const f = fixture(), host = f.open(), scope = f.scope();
    const { root, cwd, home } = f.profiles[0];
    const file = { root, cwd, home, record: root + '.owner', project: f.a }[part];
    const old = file + '-old';
    fs.renameSync(file, old);
    if (part === 'record') fs.copyFileSync(old, file);
    else fs.mkdirSync(file);
    const before = f.acl.length;
    denied(host, scope);
    denied(f.open(), f.scope());
    assert.ok(f.acl.slice(before).every(a => !a.initialize));
    if (part !== 'record') assert.deepEqual(fs.readdirSync(file), []);
    if (part === 'record') {
      fs.unlinkSync(file);
      denied(f.open(), scope);
      assert.equal(fs.existsSync(file), false);
    }
  }
});

test('registered physical scope, disjoint projects, current parent, ACL and empty work area are mandatory', () => {
  const f = fixture(), a = f.scope(), b = f.scope(f.b);
  denied(f.open({ reviewProject: f.world }), a);
  denied(f.open({ dataDir: f.a }), a);
  denied(f.open({ createStorePermissions: () => ({ check() { throw Error(marker); } }) }), a);
  const g = fixture(), host = g.open(), other = g.open({ reviewProject: g.b });
  const first = g.scope(), second = g.scope(g.b);
  denied(host, second);
  denied(other, first);
  assert.notEqual(host.chat(first, row).identity, other.chat(second, row).identity);
  assert.notEqual(host.chat(first, row).cwd, other.chat(second, row).cwd);
  denied(host, { ...first, workspaceEpoch: 'changed' });
  assert.equal(host.delegation({ ...first, owner: b.owner }), false);
  const { cwd, home } = g.profiles[0];
  g.roots.push(g.dataDir);
  denied(host, first);
  g.roots.pop();
  fs.writeFileSync(path.join(cwd, 'surprise'), marker);
  denied(host, first);
  fs.unlinkSync(path.join(cwd, 'surprise'));
  fs.writeFileSync(path.join(home, 'auth.json'), marker);
  denied(host, first);
});

test('project-local config, a linked source and a real home alias cannot grant storage', () => {
  const f = fixture(), scope = f.scope();
  const link = path.join(f.world, 'alias');
  fs.symlinkSync(path.dirname(f.codexConfig), link, process.platform === 'win32' ? 'junction' : 'dir');
  const local = path.join(f.a, 'config.toml');
  fs.writeFileSync(local, valid);
  denied(f.open({ codexConfig: local }), scope);
  denied(f.open({ codexConfig: path.join(link, 'config.toml') }), scope);
  const saved = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = f.dataDir;
    denied(f.open(), scope);
  } finally {
    if (saved === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved;
  }
  assert.deepEqual(fs.readdirSync(f.dataDir), []);
});

test('a change during the launch ACL check revokes the same call before any driver action', () => {
  const f = fixture();
  let rotate = false;
  const host = f.open({ createStorePermissions: () => ({ check() {
    if (rotate) {
      rotate = false;
      fs.appendFileSync(f.codexConfig, '\n# rotated');
    }
  } }) });
  const p = host.chat(f.scope(), row);
  const owner = claimCodexProfile(p.claim({ authorize: () => true }), p.cwd, 'instance');
  try {
    rotate = true;
    assert.throws(() => owner.guard('launch'), { code: 'qualification_required' });
  } finally { owner.release(); }
});

test('one-use claims reject wrong actions, detached parents, wrong models and unbound native resumes', () => {
  const f = fixture(), scope = f.scope(), host = f.open();
  const p = host.chat(scope, row);
  const resume = { ...row, revision: 1, identity: p.identity, driverScope: 'dedicated', threadId: 'thread' };
  for (const delta of [{ identity: undefined }, { identity: 'b'.repeat(64) }, { driverScope: 'simulation' },
    { model: 'other' }, { threadId: '../path' }]) assert.equal(host.chat(scope, { ...resume, ...delta }), null);
  const ready = host.chat(scope, resume);
  const denied = { code: 'qualification_required' };
  assert.throws(() => ready.claim({ authorize: () => true, resumeThreadId: 'other' }), denied);
  const input = { resumeThreadId: 'thread', authorize: () => true };
  const cap = ready.claim(input);
  assert.throws(() => ready.claim(input), denied);
  const owner = claimCodexProfile(cap, ready.cwd, 'one');
  try {
    owner.guard('resume');
    assert.throws(() => owner.guard('start'), denied);
    assert.throws(() => owner.guard('write'), denied);
  } finally { owner.release(); }
  for (const authorize of [async () => true, () => false, () => { throw Error(marker); }]) {
    const chat = host.chat(scope, row);
    const guarded = claimCodexProfile(chat.claim({ authorize }), chat.cwd, 'one');
    try { assert.throws(() => guarded.guard('launch'), denied); }
    finally { guarded.release(); }
  }
  const follow = { ...task, threadId: 'thread' };
  const turn = { turnId: 'turn1', profileIdentity: p.identity, inputDigest: 'a'.repeat(64), resultDigest: 'b'.repeat(64) };
  for (const history of [undefined, [], [turn, { ...turn, profileIdentity: 'f'.repeat(64) }]]) {
    assert.equal(host.review(scope, 'codex', { ...follow, history }), null);
  }
  for (const delta of [{ model: 'other' }, { target: 'pi' }, { prompt: '/command' },
    { material: { ...task.material, truncated: true } }]) {
    assert.equal(host.review(scope, 'codex', { ...task, ...delta }), null);
  }
  const review = host.review(scope, 'codex', { ...follow, history: [turn] });
  scope.owner.sessionId = 'different';
  assert.throws(() => review.claim(input), denied);
});

test('a replacement during private ACL initialization is left untouched, even after restart', () => {
  const f = fixture();
  let replaced;
  const host = f.open({ createStorePermissions: () => ({ check(dir, isDir, initialize) {
    if (!replaced && isDir && initialize) {
      replaced = dir;
      fs.renameSync(dir, dir + '-old');
      fs.mkdirSync(dir);
    }
  } }) });
  denied(host, f.scope());
  denied(f.open(), f.scope());
  assert.deepEqual(fs.readdirSync(replaced), []);
});

// Real platform persistence, reservation and profile guards. Only the native
// transcript and ACL checks are simulated here. Never launch a process.
function platform(f) {
  const { createRuntimeRegistry } = require('../server/runtime-registry.js');
  const { createConversations } = require('../server/agent-platform/conversations.js');
  const { createDispatch } = require('../server/agent-platform/dispatch.js');
  const { privateJournal } = require('../server/agent-platform/journal.js');
  const { createDelegations } = require('../server/agent-delegations/index.js');
  const { createStoreDisk } = require('../server/subagents/store-fs.js');
  const scope = f.scope(), registry = createRuntimeRegistry({ dataDir: f.dataDir });
  const threads = new Map(), actions = [];
  const current = input => input === scope;
  const store = { dataDir: f.dataDir, protectedRoots: () => f.roots,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }) };
  const parent = { projectId: scope.projectId, workspaceId: scope.workspaceId, workspaceEpoch: scope.workspaceEpoch,
    conversationId: scope.conversationId, nativeSessionId: scope.owner.sessionId, branchEpoch: 1 };
  function createDriver({ instanceId, profile, cwd, onEvent }) {
    const owner = claimCodexProfile(profile, cwd, instanceId);
    const threadId = owner.resumeThreadId || randomUUID();
    const guard = name => { owner.guard(name); actions.push(name); };
    return {
      probe() {
        guard('launch');
        guard('models');
        return { available: true, models: MAGPIE_MODELS.map(id => ({ id, name: id })),
          evidence: { source: 'codex', transport: 'stdio', scope: owner.scope, account: 'local',
            handshake: 'yes', catalog: 'yes', production: true } };
      },
      start(input) {
        assert.equal(input.threadId, owner.resumeThreadId);
        guard(input.threadId ? 'resume' : 'start');
        if (!input.threadId) threads.set(threadId, []);
        return { model: input.model, threadId };
      },
      history(input) {
        guard('history');
        assert.equal(input.threadId, threadId);
        return { threadId, turns: structuredClone(threads.get(threadId)) };
      },
      turn({ text }) {
        guard('turn');
        const turnId = randomUUID(), status = 'completed';
        onEvent({ source: 'codex', scope: owner.scope, instanceId, threadId, turnId, seq: 1, type: 'accepted' });
        threads.get(threadId).push({ turnId, status, messages: [
          { role: 'user', text }, { role: 'assistant', text: 'fixture' },
        ] });
        return { status, text: 'fixture', turnId };
      },
      close() { owner.release(); return { instanceId, cleanup: 'confirmed', exited: true }; },
    };
  }
  function restart() {
    const host = f.open();
    const journal = privateJournal({ ...store, current });
    const chat = createConversations({ journal, registry, createDriver, current,
      enabled: s => host.enabled(s, 'codex'), profileFor: host.chat });
    const dispatch = createDispatch({ registry, drivers: { codex: createDriver }, current: () => true,
      verifyRoot: root => journal.verify(scope, root), profileFor: (_, target, task) => host.review(scope, target, task) });
    const service = createDelegations({ ...store, isCurrent: () => true, dispatch });
    return { chat, act: command => service.act(parent, command) };
  }
  return { scope, registry, threads, actions, restart };
}

test('P1 persisted chat resumes after host recreation and rejects altered native history before turn', async t => {
  const h = platform(fixture());
  t.after(() => h.registry.dispose());
  const { chat } = h.restart();
  assert.equal((await chat.probe(h.scope)).available, true);
  const input = { commandId: randomUUID(), revision: 0, model: row.model, prompt: 'first', confirm: true };
  const first = await chat.submit(h.scope, input);
  const next = h.restart().chat;
  const submit = revision => next.submit(h.scope, { ...input, id: first.id, revision, commandId: randomUUID(), prompt: 'next' });
  assert.equal((await submit(1)).turns.length, 2);
  assert.equal(h.threads.size, 1);
  assert.equal(h.actions.filter(a => a === 'history').length, 2);
  [...h.threads.values()][0][0].messages[1].text = 'changed';
  await assert.rejects(submit(2), { code: 'history_mismatch' });
  assert.equal(h.actions.filter(a => a === 'turn').length, 2);
  assert.equal(h.registry.liveCount(), 0);
});

test('P2 ledger binds follow-up to profile, thread and verified history across host recreation', async t => {
  const h = platform(fixture());
  t.after(() => h.registry.dispose());
  const { target, model, prompt, material } = task;
  const first = await h.restart().act({ type: 'delegate', commandId: randomUUID(), target, model, prompt, material });
  assert.equal(first.item.status, 'completed');
  const follow = id => h.restart().act({ type: 'followup', id, commandId: randomUUID(), prompt: 'again', material });
  const member = first.item.members[0];
  const next = await follow(member.id);
  assert.equal(next.item.status, 'completed');
  assert.equal(next.item.members[0].threadId, member.threadId);
  h.threads.get(member.threadId)[0].messages[0].text = 'changed';
  const rejected = await follow(next.item.members[0].id);
  assert.equal(rejected.item.members[0].reason, 'history_mismatch');
  assert.equal(h.actions.filter(a => a === 'turn').length, 2);
  assert.equal(h.registry.liveCount(), 0);
});
