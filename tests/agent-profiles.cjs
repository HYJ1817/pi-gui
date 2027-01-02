'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createAgentProfileService, qualificationMatrix, validateAgentProfile } = require('../server/agent-platform/profiles.js');

const scope = Object.freeze({ projectId: 'project-profile-fixture', workspaceId: 'workspace', workspaceEpoch: 'epoch', cwd: process.cwd() });
const profile = (id, extra = {}) => ({
  id: '', name: id === 'planner' ? 'Planner' : 'Reviewer', icon: 'spark', duty: '核对目标和证据',
  executor: { agent: 'codex', model: 'grok/grok-4.7' }, reasoning: 'high',
  skills: ['skill:review'], extensions: [], mcp: [], tools: ['read'], delegates: [],
  environment: 'project:current', budget: { maxTokens: 20000, maxDurationMs: 600000 }, ...extra,
});

function service(resolveReference = () => true) {
  const dataDir = testTemp('pi-agent-profiles-');
  return createAgentProfileService({ dataDir, createStoreDisk, protectedRoots: () => [],
    current: current => current === scope, resolveReference });
}

test('qualification matrix keeps unsupported drivers unknown and qualified evidence explicit', () => {
  const rows = qualificationMatrix({
    available: [{ id: 'codex', available: true, models: [{ id: 'grok/grok-4.7', name: 'Grok' }] },
      { id: 'gemini', available: false, reason: 'not_installed', models: [] }],
    evidence: { codex: true },
  });
  const fake = { id: 'codex', available: true, models: [{ id: 'a', name: 'A' }] };
  assert.equal(qualificationMatrix({ available: [fake] }).find(row => row.id === 'codex').status, 'unknown');
  assert.equal(qualificationMatrix({ available: [fake, fake], evidence: { codex: true } })
    .find(row => row.id === 'codex').status, 'unknown');
  assert.equal(rows.find(row => row.id === 'codex').status, 'qualified');
  assert.equal(rows.find(row => row.id === 'codex').observed, true);
  assert.equal(rows.find(row => row.id === 'gemini').status, 'unavailable');
  assert.equal(rows.find(row => row.id === 'claude-code').status, 'unknown');
  assert.equal(rows.find(row => row.id === 'codex').models[0].id, 'grok/grok-4.7');
});

test('versioned project profiles persist references, reject missing refs and preserve old snapshots', () => {
  const profiles = service(({ id }) => id !== 'skill:missing');
  assert.deepEqual(profiles.read(scope), { revision: 0, profiles: [], preference: 'full', issues: [], drivers: qualificationMatrix({ available: [] }) });
  const first = profiles.save(scope, { revision: 0, profile: profile('planner') });
  assert.equal(first.revision, 1);
  assert.equal(first.profile.version, 1);
  const saved = profiles.read(scope);
  assert.equal(saved.revision, 1);
  assert.equal(saved.profiles[0].id, first.profile.id);
  assert.equal(saved.profiles[0].executor.model, 'grok/grok-4.7');
  assert.equal('secret' in saved.profiles[0], false);

  assert.throws(() => profiles.save(scope, { revision: 0, profile: profile('second') }), { code: 'conflict' });
  assert.throws(() => profiles.save(scope, { revision: 1, profile: profile('second', { skills: ['skill:missing'] }) }),
    { code: 'reference_unavailable' });
  assert.equal(profiles.read(scope).revision, 1);

  const updated = profiles.save(scope, { revision: 1, profile: profile('planner', { ...first.profile, duty: '更新后的职责' }) });
  assert.equal(updated.profile.version, 2);
  assert.equal(profiles.read(scope).profiles[0].duty, '更新后的职责');
  assert.equal(saved.profiles[0].duty, '核对目标和证据');
});

test('delegated profile references are acyclic and removal is versioned', () => {
  const profiles = service();
  const { profile: planner } = profiles.save(scope, { revision: 0, profile: profile('planner') });
  const { profile: reviewer } = profiles.save(scope, { revision: 1, profile: profile('reviewer', { delegates: [planner.id] }) });
  assert.throws(() => profiles.save(scope, { revision: 2, profile: profile('planner', { ...planner, delegates: [reviewer.id] }) }),
    { code: 'profile_cycle' });
  const removed = profiles.remove(scope, { revision: 2, id: reviewer.id, version: reviewer.version });
  assert.equal(removed.revision, 3);
  assert.deepEqual(profiles.read(scope).profiles.map(item => item.id), [planner.id]);
});

test('profile validation rejects credentials and arbitrary driver identities', () => {
  assert.throws(() => validateAgentProfile({ ...profile('planner'), executor: { agent: 'shell', model: 'cmd' } }),
    { code: 'driver_unavailable' });
  assert.throws(() => validateAgentProfile({ ...profile('planner'), apiKey: 'secret' }), { code: 'invalid' });
});

const fs = require('node:fs');
const path = require('node:path');
const simple = (override = {}) => ({ id: '', name: '证据复核', duty: '检查每一条引文',
  executor: { agent: 'codex', model: 'demo-small' }, ...override });
const matrix = () => qualificationMatrix({ available: [
  { id: 'codex', available: true, models: [{ id: 'demo-small', name: 'Small' }] },
], evidence: { codex: true } });

test('untrusted labels, stale versions and unsupported budgets never grant execution', () => {
  const dataDir = testTemp('pi-profile-guard-');
  const options = { dataDir, current: () => true, matrix,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }) };
  const service = createAgentProfileService(options);
  const second = createAgentProfileService(options);
  assert.equal(service.read(scope).profiles.length, 0);
  assert.deepEqual(fs.readdirSync(dataDir), []);
  const save = (revision, profile) => service.save(scope, { revision, profile });
  assert.throws(() => save(0, simple({ name: 'token=secret' })), { code: 'sensitive_input' });
  assert.throws(() => save(0, simple({ apiKey: 'secret' })), { code: 'invalid' });
  const { profile: p } = save(0, simple());
  const select = profile => service.members(scope, [{ id: profile.id, version: profile.version }], '执行检查');
  assert.equal(select(p)[0].model, 'demo-small');
  assert.equal(service.read({ ...scope, workspaceEpoch: 'next' }).revision, 0);
  assert.equal(service.read({ ...scope, workspaceId: 'other' }).revision, 0);
  assert.throws(() => save(1, simple()), { code: 'conflict' });
  assert.throws(() => save(1, { ...p, version: 2 }), { code: 'conflict' });
  assert.throws(() => service.remove(scope, { revision: 1, id: p.id, version: 2 }), { code: 'conflict' });
  const changed = second.save(scope, { revision: 1, profile: { ...p, budget: { maxTokens: 10 } } });
  assert.equal(service.read(scope).revision, 2);
  assert.throws(() => select(p), { code: 'profile_changed' });
  assert.throws(() => select(changed.profile), { code: 'budget_unknown' });
  const missing = save(2, { ...changed.profile, skills: ['review'] });
  assert.throws(() => select(missing.profile), { code: 'reference_unavailable' });
  assert.equal(service.read(scope).profiles[0].skills[0], 'review');
  assert.equal(service.preference(scope, { revision: 3, preference: 'full' }).revision, 4);
  assert.throws(() => select(missing.profile), { code: 'reference_unavailable' });
  service.remove(scope, { revision: 4, id: p.id, version: 3 });
  assert.throws(() => save(5, p), { code: 'conflict' });
  const folder = path.join(dataDir, 'agent-profiles', 'subagent-tasks');
  fs.unlinkSync(path.join(folder, fs.readdirSync(folder).find(f => f.endsWith('.json'))));
  assert.throws(() => service.read(scope), { code: 'storage' });
});

test('scope lost after temp flush never publishes the new profile', () => {
  const dataDir = testTemp('pi-profile-fence-');
  let active = true;
  const options = { dataDir, current: () => active, matrix,
    createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true,
      checkpoint: name => { if (name === 'temp-flushed') active = false; } }) };
  const service = createAgentProfileService(options);
  assert.throws(() => service.save(scope, { revision: 0, profile: simple() }));
  active = true;
  assert.equal(createAgentProfileService(options).read(scope).revision, 0);
});

test('HTTP invitations use exact profile versions, branch and driver, keep admitted snapshots after edits',
  { skip: process.platform !== 'win32' }, async t => {
    const { open } = require('./agent-delegations-fixture.cjs');
    const { a, config, inputs, request, close } = await open();
    t.after(close);
    const manage = (method, params) => request(a, method, params, 'profiles');
    const save = (revision, profile) => manage('save', { revision, profile });
    assert.equal((await manage('read', {})).result.revision, 0);
    const first = await save(0, simple());
    assert.equal(first.ok, true, JSON.stringify(first));
    const p = first.result.profile;
    const { branch, roles } = (await request(a, 'invitees')).result;
    assert.equal(roles[0].id, p.id);
    const selection = { files: ['notice.txt'] };
    const { digest } = (await request(a, 'preview', { selection }, 'material')).result;
    const material = { selection, digest };
    const command = { type: 'invite', commandId: 'first', task: 'check evidence', branch, material,
      roles: [{ id: p.id, version: 1 }] };
    const send = (patch = {}) => request(a, 'act', { ...command, ...patch });
    assert.equal((await send({ roles: [...command.roles, ...command.roles] })).code, 'conflict');
    assert.equal((await send({ roles: [{ id: p.id, version: 2 }] })).code, 'profile_changed');
    assert.equal((await send({ target: 'pi' })).code, 'invalid_request');
    config.boundary = 'other-branch';
    assert.equal((await send()).code, 'stale_parent');
    config.boundary = null;
    assert.equal(inputs.length, 0);
    const answer = await send();
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(answer.result.item.members[0].status, 'completed');
    assert.equal((await send()).result.replayed, true);
    assert.equal(inputs.length, 1);
    assert.match(JSON.stringify(inputs), /检查每一条引文/);
    assert.equal((await save(1, { ...p, name: '改名', executor: { agent: 'codex', model: 'unknown' } })).ok, true);
    assert.equal((await send({ commandId: 'old' })).code, 'profile_changed');
    assert.equal((await send({ roles: [{ id: p.id, version: 2 }] })).code, 'model_unavailable');
    const row = (await request(a, 'read')).result.items[0];
    assert.equal((await request(a, 'invitees')).result.members.length, 0);
    assert.equal((await request(a, 'act', { type: 'followup', commandId: 'more', id: row.members[0].id,
      prompt: 'more', material })).code, 'profile_changed');
    assert.deepEqual(row.members[0].role, { id: p.id, version: 1, name: '证据复核' });
    assert.equal(inputs.length, 1);
  });
