'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createAgentQualification } = require('../server/agent-platform/qualification.js');
const { createCodexQualification: assembleCodex } = require('../server/agent-platform/qualification-config.js');
const createCodexQualification = options => assembleCodex(options, { createCodexProfile, createStorePermissions });
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { digest } = require('../server/agent-platform/journal.js');
const { createConversations } = require('../server/agent-platform/conversations.js');
const { createDispatch } = require('../server/agent-platform/dispatch.js');
const { createOrdinarySessions } = require('../server/ordinary-sessions.js');
const { createCodexProfile, claimCodexProfile } = require('../server/agents/codex-profile.js');
const { SCHEMA_VERSION } = require('../server/agents/codex-protocol.js');

const supported = process.platform === 'win32' && process.arch === 'x64';
const model = 'fixture-small', instanceId = 'fixture-instance';
const denied = { code: 'qualification_required' };
const row = { id: 'fixture-chat', revision: 0, model };
const task = { id: 'member-1', commandId: 'command-1', prompt: 'review', target: 'codex', model,
  threadId: null, material: { text: 'example', digest: 'a'.repeat(64), included: ['notice'], excluded: [], truncated: false } };

function fixture({ privateDirs = false } = {}) {
  const world = fs.realpathSync.native(testTemp('pi-agent-qualification-'));
  const permissions = createStorePermissions();
  function dir(name, parent = world) {
    const file = path.join(parent, name);
    fs.mkdirSync(file, { mode: 0o700 });
    if (privateDirs && parent !== world) permissions.check(file, true, true);
    return file;
  }
  const dataDir = dir('data'), projects = [dir('a'), dir('b')];
  const { projectDirectory } = createOrdinarySessions({ getProjects: () => projects.map(path => ({ path })) });
  const workspace = projectDirectory(projects[0]);
  const { projectId, workspaceId, workspaceEpoch } = workspace;
  const conversationId = 'conversation-1';
  const scope = { ...workspace, conversationId, workspace,
    owner: { projectId, workspaceId, workspaceEpoch, conversationId, sessionId: 'session-1' } };
  const key = digest([projectId, workspaceId, workspaceEpoch]);
  const root = dir(key, dir('agent-codex', dataDir));
  const home = dir('home', root), cwd = dir('empty', root);
  const auth = path.join(home, 'auth.json');
  // Deliberately not JSON. No code may read these opaque, fictitious bytes.
  fs.writeFileSync(auth, 'fixture marker', { mode: 0o600 });
  const s = fs.lstatSync(auth, { bigint: true });
  const authStamp = digest([s.dev, s.ino, s.birthtimeNs, s.size, s.mtimeNs, s.ctimeNs].map(String));
  const accountId = 'fixture-owner';
  const { identity } = createCodexProfile({ root, home, cwd, accountId, authorize: () => false });
  const proof = { source: 'codex', transport: 'stdio', scope: 'dedicated', version: SCHEMA_VERSION,
    production: true, handshake: 'yes', account: 'yes', catalog: 'yes', readOnly: true,
    budget: true, network: true, delegation: true, projectId, workspaceId, workspaceEpoch,
    accountId, identity, authStamp, issuedAt: Date.now() - 1000, expiresAt: Date.now() + 60000, models: [model] };
  const live = { approved: true, lease: true, actions: [], private: true };
  const options = { dataDir, protectedRoots: () => projects, projectDirectory,
    verifyStorage: request => request.root === root && request.auth === auth && live.private === true,
    createProfile: createCodexProfile, proof, verify(request) {
      live.actions.push(request);
      return live.approved && request.dataDir === dataDir && request.proof.identity === identity;
    } };
  const start = overrides => createAgentQualification({ ...options, ...overrides });
  const host = { codex: proof, verify: options.verify, verifyStorage: options.verifyStorage };
  const assemble = (overrides = {}) => createCodexQualification({ dataDir, projectDirectory,
    protectedRoots: options.protectedRoots, host, ...overrides });
  return { start, assemble, host, proof, live, scope, home, cwd, root, key, projects, dataDir, auth, world };
}

function unavailable(q, scope) {
  assert.equal(q.enabled(scope, 'codex'), false);
  assert.equal(q.delegation(scope), false);
  assert.equal(q.chat(scope, row), null);
  assert.equal(q.review(scope, 'codex', task), null);
  assert.deepEqual(q.profiles(scope).map(p => [p.id, p.available, p.models]),
    [['pi', false, []], ['codex', false, []]]);
}

test('no manifest, renderer flag, project setting or JSON proof can grant authority', () => {
  const { start, scope, proof, live, dataDir } = fixture();
  fs.writeFileSync(path.join(scope.cwd, 'qualification.json'), JSON.stringify(proof));
  fs.writeFileSync(path.join(dataDir, 'qualification.json'), JSON.stringify(proof));
  for (const q of [createAgentQualification(), createAgentQualification({ dataDir }),
    start({ verify: undefined }), start({ verifyStorage: undefined }), start({ proof: undefined }), start({ enabled: true }),
    start({ root: dataDir }), start({ offlineLaunch: () => {} }), start({ auth: 'fixture' })]) {
    unavailable(q, { ...scope, proof, enabled: true });
  }
  assert.equal(live.actions.length, 0);
  for (const verify of [() => false, () => ({}), async () => true, async () => { throw Error(); },
    () => { throw Error('hidden'); }]) unavailable(start({ verify }), scope);
  live.approved = false;
  const q = start();
  live.approved = true;
  unavailable(q, scope);
});

test('Codex host config rejects JSON grants, missing verifiers, injected launchers and accessors without discovery', () => {
  const { assemble, host, proof, scope, live } = fixture();
  let reads = 0;
  const getter = { ...host, get codex() { reads++; return proof; } };
  const models = [];
  Object.defineProperty(models, 0, { enumerable: true, get() { reads++; return model; } });
  for (const [options, reason] of [
    [{ host: undefined }, 'dedicated_profile_missing'],
    [{ host: JSON.parse(JSON.stringify(host)) }, 'verifier_missing'],
    [{ host: { ...host, verifyStorage: undefined } }, 'verifier_missing'],
    [{ host: { ...host, verify: true } }, 'verifier_missing'],
    [{ host: getter }, 'invalid_configuration'],
    [{ host: { ...host, codex: { ...proof, models } } }, 'invalid_evidence'],
    [{ host: { ...host, env: {} } }, 'invalid_configuration'],
    [{ host: { ...host, offlineLaunch: () => {} } }, 'invalid_configuration'],
    [{ createProfile: () => ({ identity: proof.identity }) }, 'invalid_configuration'],
  ]) {
    const q = assemble(options);
    unavailable(q, scope);
    const expected = supported || ['dedicated_profile_missing', 'invalid_configuration'].includes(reason)
      ? reason : 'unsupported_platform';
    assert.equal(q.chatProfile(scope).reason, expected);
    assert.equal(q.profiles(scope)[1].reason, expected);
  }
  assert.equal(reads, 0);
  assert.deepEqual(live.actions, []);
});

test('host decisions fail closed with specific redacted evidence and consent reasons', () => {
  const { start, proof, scope } = fixture();
  for (const [fields, reason] of [
    [{ scope: 'simulation' }, 'invalid_evidence'], [{ version: '0' }, 'version_mismatch'],
    [{ handshake: 'unknown' }, 'handshake_unverified'], [{ account: 'no' }, 'login_required'],
    [{ account: 'unknown' }, 'account_unverified'], [{ catalog: 'no' }, 'catalog_unverified'],
    [{ models: [] }, 'no_models'], [{ network: false }, 'network_consent_required'],
    [{ budget: false }, 'budget'], [{ readOnly: false }, 'isolation_unverified'],
    [{ expiresAt: 1 }, 'evidence_expired'], [{ issuedAt: Date.now() + 30000 }, 'evidence_not_yet_valid'],
  ]) {
    const q = start({ proof: { ...proof, ...fields } });
    unavailable(q, scope);
    assert.deepEqual(q.chatProfile(scope), { id: 'codex', name: 'Codex', available: false, models: [], reason });
  }
  for (const verify of [() => ({}), () => false, async () => true, () => { throw Error(scope.cwd); }]) {
    const q = start({ verify });
    unavailable(q, scope);
    assert.equal(q.chatProfile(scope).reason, 'evidence_unverified');
    assert.ok(!JSON.stringify(q.profiles(scope)).includes(scope.cwd));
  }
});

test('a missing dedicated login is distinct from a missing grant and never falls back to a user profile', () => {
  const { assemble, scope, auth, home } = fixture();
  fs.unlinkSync(auth);
  const q = assemble();
  unavailable(q, scope);
  assert.equal(q.chatProfile(scope).reason, supported ? 'dedicated_auth_missing' : 'unsupported_platform');
  assert.deepEqual(fs.readdirSync(home), []);
});

test('storage approval must be synchronous and cannot survive replacement during verification', () => {
  const { start, scope, cwd } = fixture();
  for (const verifyStorage of [() => false, () => ({}), async () => true, async () => { throw Error(); },
    () => { throw Error(scope.cwd); }]) unavailable(start({ verifyStorage }), scope);
  const q = start({ verifyStorage({ action }) {
    if (action === 'turn') {
      fs.renameSync(cwd, cwd + '-old');
      fs.mkdirSync(cwd);
    }
    return true;
  } });
  const p = q.chat(scope, row);
  const owner = claimCodexProfile(p.claim({ authorize: () => true }), cwd, instanceId);
  try {
    owner.guard('launch');
    assert.throws(() => owner.guard('turn'), denied);
    assert.equal(q.chatProfile(scope).reason, 'profile_changed');
  } finally { owner.release(); }
});

test('host approval cannot bypass an unprotected namespace and assembly does not repair it', () => {
  const { assemble, root, scope } = fixture();
  const base = path.dirname(root);
  if (process.platform !== 'win32') fs.chmodSync(base, 0o755);
  const before = fs.lstatSync(base, { bigint: true });
  const q = assemble();
  unavailable(q, scope);
  assert.equal(q.chatProfile(scope).reason, supported ? 'privacy_unavailable' : 'unsupported_platform');
  const after = fs.lstatSync(base, { bigint: true });
  assert.equal(after.mode, before.mode);
  assert.equal(after.ctimeNs, before.ctimeNs);
});

test('read-only native ACL preflight and live host checks bind Codex chat and review separately', t => {
  const { assemble, live, scope, host, proof, auth, cwd } = fixture({ privateDirs: true });
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === auth) reads++;
    return read(name, ...args);
  });
  const q = assemble();
  if (!supported) {
    unavailable(q, scope);
    assert.equal(q.chatProfile(scope).reason, 'unsupported_platform');
    assert.equal(reads, 0);
    return;
  }
  host.verify = host.verifyStorage = () => false;
  proof.models.push('later');
  assert.deepEqual(q.chatProfile(scope), { id: 'codex', name: 'Codex', available: true,
    models: [{ id: model, name: model }], reason: '' });
  assert.equal(q.chat(scope, { ...row, model: 'later' }), null);
  assert.equal(q.profiles(scope)[1].available, true);
  assert.equal(q.profiles({ ...scope, owner: null })[1].reason, 'stale_parent');
  assert.equal(q.chatProfile({ ...scope, workspaceEpoch: 'old' }).reason, 'stale_workspace');
  assert.equal(q.review(scope, 'codex', { ...task, threadId: 'existing' }), null);
  const p = q.review(scope, 'codex', task);
  const owner = claimCodexProfile(p.claim({ authorize: () => true }), cwd, instanceId);
  try {
    owner.guard('launch');
    owner.guard('turn');
    const binding = live.actions.find(request => request.action === 'turn');
    assert.equal(binding.materialDigest, task.material.digest);
    assert.match(binding.inputDigest, /^[a-f0-9]{64}$/);
    assert.ok(!Object.hasOwn(binding, 'prompt'));
    live.private = false;
    assert.throws(() => owner.guard('current'), denied);
    unavailable(q, scope);
    assert.equal(q.chatProfile(scope).reason, 'privacy_unavailable');
    live.private = true;
    live.approved = false;
    assert.throws(() => owner.guard('turn'), denied);
    assert.equal(q.chatProfile(scope).reason, 'evidence_unverified');
    live.approved = true;
    fs.appendFileSync(auth, 'changed');
    assert.equal(q.chatProfile(scope).reason, 'profile_changed');
    assert.equal(reads, 0);
  } finally { owner.release(); }
});

test('requires pinned dedicated production evidence, consent, budget and a bounded model list', () => {
  const { start, proof, scope } = fixture();
  for (const delta of [{ scope: 'simulation' }, { production: false }, { source: 'pi' },
    { version: '0.0.0' }, { catalog: 'unknown' }, { account: 'no' }, { handshake: true },
    { budget: false }, { network: 'yes' }, { readOnly: false }, { accountId: 'other' },
    { issuedAt: Date.now() + 5000 }, { expiresAt: Date.now() }, { models: [] },
    { models: [model, model] }, { models: ['../bad'] }, { identity: '0'.repeat(64) },
    { authStamp: '1'.repeat(64) }, { home: scope.cwd }, { apiKey: 'no' }, { credentials: {} }]) {
    unavailable(start({ proof: { ...proof, ...delta } }), scope);
  }
  const q = start({ proof: { ...proof, delegation: false } });
  assert.equal(q.enabled(scope, 'codex'), true);
  assert.equal(q.chatProfile(scope).available, true);
  assert.equal(q.profiles(scope)[1].reason, 'delegation_disabled');
  assert.equal(q.delegation(scope), false);
  assert.equal(q.review(scope, 'codex', task), null);
});

test('fixed private namespace excludes HOME, CODEX_HOME, projects and directory aliases', () => {
  const { start, scope, home, projects, dataDir, world } = fixture();
  for (const [key, value] of [['HOME', home], ['USERPROFILE', dataDir], ['CODEX_HOME', home]]) {
    const before = process.env[key];
    try {
      process.env[key] = value;
      unavailable(start(), scope);
    } finally {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  }
  const link = path.join(world, 'alias');
  fs.symlinkSync(dataDir, link, 'junction');
  for (const dir of [link, scope.cwd, '.', dataDir + path.sep + '.', dataDir + path.sep + '..']) {
    unavailable(start({ dataDir: dir }), scope);
  }
  for (const roots of [[], [link], [world], [home], [dataDir], [null]]) {
    unavailable(start({ protectedRoots: () => roots }), scope);
  }
  const q = start();
  assert.equal(q.enabled(scope, 'codex'), true);
  projects.push(home);
  unavailable(q, scope);
});

test('replacement, link, missing auth, injected config and nonempty work directory fail closed', () => {
  for (const mutate of [
    ({ auth }) => fs.unlinkSync(auth),
    ({ auth }) => fs.appendFileSync(auth, 'new'),
    ({ auth, world }) => fs.linkSync(auth, path.join(world, 'twin')),
    ({ home }) => { fs.renameSync(home, home + '-old'); fs.mkdirSync(home); },
    ({ cwd, world }) => { fs.renameSync(cwd, cwd + '-old'); fs.symlinkSync(world, cwd, 'junction'); },
    ({ cwd }) => fs.writeFileSync(path.join(cwd, 'unexpected'), ''),
    ({ home }) => fs.writeFileSync(path.join(home, 'config.toml'), ''),
  ]) {
    const f = fixture(), q = f.start();
    const p = q.chat(f.scope, row);
    assert.ok(p);
    mutate(f);
    assert.throws(() => p.claim({ authorize: () => true }), denied);
    unavailable(q, f.scope);
    unavailable(f.start(), f.scope);
  }
});

test('cross-project, replaced epoch, forged parent, driver, model and thread are rejected', () => {
  const { start, scope, projects, proof } = fixture(), q = start();
  assert.equal(q.enabled(scope, 'pi'), false);
  for (const patch of [{ projectId: 'b' }, { workspaceId: 'other' }, { workspaceEpoch: 'changed' },
    { cwd: projects[1] }]) unavailable(q, { ...scope, ...patch });
  for (const patch of [{ conversationId: null }, { owner: { ...scope.owner, projectId: 'b' } },
    { owner: { ...scope.owner, sessionId: null } }]) assert.equal(q.delegation({ ...scope, ...patch }), false);
  for (const patch of [{ model: 'other' }, { threadId: 'thread' }, { revision: 1 },
    { threadId: 'thread', identity: proof.identity, driverScope: 'simulation' }]) {
    assert.equal(q.chat(scope, { ...row, ...patch }), null);
  }
  assert.equal(q.review(scope, 'pi', task), null);
  for (const patch of [{ model: 'other' }, { target: 'pi' }, { threadId: 'thread' },
    { material: { ...task.material, truncated: true } }]) assert.equal(q.review(scope, 'codex', { ...task, ...patch }), null);
  fs.renameSync(scope.cwd, scope.cwd + '-old');
  fs.mkdirSync(scope.cwd);
  unavailable(q, scope);
});

test('immutable startup evidence, minimal DTOs, no credential read and one-use profile claims', t => {
  const { start, scope, proof, key, home, cwd, auth } = fixture();
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === auth) reads++;
    return read(name, ...args);
  });
  const q = start();
  proof.models.push('injected');
  q.profiles(scope)[1].models[0].id = 'another';
  assert.deepEqual(q.profiles(scope)[1], { id: 'codex', name: 'Codex', available: true,
    reason: '', models: [{ id: model, name: model }] });
  assert.equal(q.chat(scope, { ...row, model: 'injected' }), null);
  const p = q.chat(scope, { id: 'probe-' + key });
  assert.equal(p.cwd, cwd);
  assert.throws(() => p.claim({ authorize: () => true, home }), denied);
  const capability = p.claim({ authorize: () => true });
  assert.deepEqual(Object.keys(capability), ['identity']);
  assert.throws(() => p.claim({ authorize: () => true }), denied);
  assert.throws(() => claimCodexProfile({ ...capability }, cwd, instanceId), { code: 'invalid_profile' });
  const owner = claimCodexProfile(capability, cwd, instanceId);
  try {
    assert.equal(owner.env.CODEX_HOME, home);
    assert.equal(owner.env.HOME, home);
    assert.equal(owner.offlineLaunch, undefined);
    owner.guard('launch');
    assert.throws(() => owner.guard('turn'), denied);
    assert.throws(() => owner.guard('unknown'), denied);
    assert.equal(reads, 0);
  } finally { owner.release(); }
});

test('in-flight checks compose live lease, synchronous verifier, expiry and auth stamp', t => {
  const { start, live, scope, proof, cwd, auth } = fixture();
  const now = Date.now();
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const q = start();
  const bind = authorize => claimCodexProfile(q.chat(scope, row).claim({ authorize }), cwd, instanceId);
  for (const fn of [async () => true, () => false, () => { throw Error('no'); }]) {
    const owner = bind(fn);
    try { assert.throws(() => owner.guard('launch'), denied); } finally { owner.release(); }
  }
  const owner = bind(() => live.lease);
  try {
    owner.guard('launch');
    owner.guard('start');
    live.lease = false;
    assert.throws(() => owner.guard('turn'), denied);
    live.lease = true;
    live.approved = false;
    assert.throws(() => owner.guard('current'), denied);
    live.approved = true;
    clock = proof.expiresAt;
    assert.throws(() => owner.guard('turn'), denied);
    unavailable(q, scope);
    clock = now;
    fs.appendFileSync(auth, 'changed');
    assert.throws(() => owner.guard('current'), denied);
    unavailable(q, scope);
  } finally { owner.release(); }
});

// Exercise both platform call chains with the actual capability/lease guards.
// No executable, socket, account lookup or model request is involved.
function harness(f) {
  let releases = 0;
  const registry = { async reserveExternal({ cwd, cleanup }) {
    assert.equal(cwd, f.cwd);
    return { instanceId, cwd, assertCurrent: () => assert.ok(f.live.lease),
      async release() { await cleanup({ instanceId }); releases++; } };
  } };
  const turns = [];
  function createDriver({ profile, cwd, onEvent }) {
    const owner = claimCodexProfile(profile, cwd, instanceId);
    const threadId = 'fixture-thread';
    return {
      async probe() {
        owner.guard('launch');
        owner.guard('account');
        return { available: true, models: [{ id: model, name: model }], evidence: f.proof };
      },
      async start(input) {
        assert.equal(input.model, model);
        assert.equal(input.threadId, owner.resumeThreadId);
        owner.guard(input.threadId ? 'resume' : 'start');
        return { threadId, model };
      },
      async history() {
        owner.guard('history');
        return { threadId, turns: structuredClone(turns) };
      },
      async turn({ text }) {
        owner.guard('turn');
        const turnId = 'turn-' + (turns.length + 1);
        onEvent?.({ type: 'accepted', instanceId, source: 'codex', scope: 'dedicated', threadId, turnId, seq: 1 });
        turns.push({ turnId, status: 'completed', messages: [
          { role: 'user', text }, { role: 'assistant', text: 'fixture response' },
        ] });
        return { turnId, status: 'completed', text: 'fixture response' };
      },
      close: () => owner.release(),
    };
  }
  return { registry, createDriver, releases: () => releases, turns };
}

test('P1 existing probe, chat and persisted thread resume use only the approved profile', async () => {
  const f = fixture(), q = f.start(), h = harness(f);
  const state = { revision: 0, chats: [], commands: [] };
  const journal = {
    read: () => structuredClone(state),
    change(scope, update) {
      const draft = structuredClone(state);
      update(draft);
      Object.assign(state, structuredClone(draft));
      state.revision++;
    },
    verify(scope, root) { if (root) assert.equal(root, f.root); },
  };
  const service = createConversations({ journal, registry: h.registry, createDriver: h.createDriver,
    current: scope => scope === f.scope, enabled: scope => q.enabled(scope, 'codex'), profileFor: q.chat });
  assert.equal((await service.probe(f.scope)).available, true);
  const command = { revision: 0, commandId: 'command-1', prompt: 'first', model, confirm: true };
  const first = await service.submit(f.scope, command);
  const next = await service.submit(f.scope, { ...command, id: first.id, revision: 1,
    prompt: 'second', commandId: 'command-2' });
  assert.equal(next.turns.length, 2);
  assert.equal(h.releases(), 3);
  assert.equal(f.live.actions.filter(a => a.action === 'history').length, 2);
  assert.ok(!JSON.stringify(next).includes(f.proof.accountId));
  await assert.rejects(service.submit(f.scope, { ...command, commandId: 'command-3', model: 'other' }),
    { code: 'profile_changed' });
  assert.equal(h.releases(), 3);
});

test('P2 exact reviewer, parent, model and material proof required for follow-up', async () => {
  const f = fixture(), h = harness(f);
  const q = f.start({ verifyResume: b => b.proof.identity === f.proof.identity && b.model === model &&
    b.threadId === 'fixture-thread' && b.materialDigest === task.material.digest &&
    b.conversationId === f.scope.conversationId && b.nativeSessionId === 'session-1' });
  const dispatch = createDispatch({ registry: h.registry, current: s => s === f.scope,
    drivers: { codex: h.createDriver }, verifyRoot: root => assert.equal(root, f.root), profileFor: q.review });
  const send = input => dispatch(f.scope, input, { signal: new AbortController().signal });
  const first = await send(task);
  const follow = { ...task, threadId: first.threadId, id: 'member-2', commandId: 'command-2' };
  const second = await send(follow);
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.turnId, 'turn-2');
  for (const patch of [{ threadId: 'wrong' }, { material: { ...task.material, digest: 'b'.repeat(64) } }]) {
    await assert.rejects(send({ ...follow, ...patch }), { code: 'isolation_unverified' });
  }
  const p = q.review(f.scope, 'codex', follow);
  assert.throws(() => p.claim({ authorize: () => true, resumeThreadId: 'wrong' }), denied);
  f.scope.owner.sessionId = 'session-2';
  assert.throws(() => p.claim({ authorize: () => true, resumeThreadId: first.threadId }), denied);
  await assert.rejects(send(follow), { code: 'isolation_unverified' });
  assert.equal(h.releases(), 2);
});
