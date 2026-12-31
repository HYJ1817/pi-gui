'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const driver = import('../server/agents/codex-interactive.js');
const base = testTemp('pi-profile-tests-');
const model = 'demo-small';
const windows = process.platform === 'win32';

function dirs() {
  const root = fs.mkdtempSync(path.join(base, 'agent-'));
  const cwd = path.join(root, 'isolated work');
  const home = path.join(root, 'profile');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  return { root, cwd, home };
}

function offline(mode = 'normal') {
  return () => ({ executable: process.execPath, args: [
    path.join(__dirname, 'fixtures', 'codex-interactive-server.cjs'), mode,
  ] });
}

async function create(t, locations, overrides = {}) {
  const { createAgentRegistry } = await import('../server/agents/index.js');
  const codex = createAgentRegistry({ env: {} }).get('codex');
  const profile = codex.createProfile({ ...locations, accountId: 'user-test',
    authorize: ({ scope }) => scope === 'simulation', offlineLaunch: offline(), ...overrides });
  const events = [];
  const instance = codex.createInteractive({ profile, cwd: locations.cwd, onEvent: e => events.push(e) });
  t.after(async () => { await instance.close(); });
  return { instance, profile, events };
}

test('controlled public factory: model, two turns, re-open, history, resume and owner proof', async t => {
  const locations = dirs();
  const { instance, profile, events } = await create(t, locations);
  const probe = await instance.probe();
  assert.equal(probe.reason, '');
  assert.equal(probe.available, true);
  assert.equal(probe.evidence.scope, 'simulation');
  assert.equal(probe.evidence.production, false);
  assert.deepEqual(probe.models, [{ id: model, name: 'Small' }]);
  const { threadId } = await instance.start({ model });
  for (const i of [1, 2]) {
    assert.deepEqual(await instance.turn({ text: 'q' + i }), {
      turnId: 'turn-' + i, text: '你好🌿' + i, status: 'completed',
    });
  }
  assert.equal(events.filter(e => e.type === 'terminal').length, 2);
  assert.equal(events.filter(e => e.type === 'delta').length, 4);
  const other = await create(t, locations, { identity: profile.identity });
  assert.equal((await other.instance.probe()).reason, 'profile_busy');
  const receipt = await instance.close();
  assert.equal(receipt.exited, true);
  assert.equal(receipt.instanceId, events[0].instanceId);
  assert.deepEqual(receipt, await instance.close());
  if (!windows) {
    assert.equal(receipt.cleanup, 'unknown');
    return;
  }
  assert.equal(receipt.cleanup, 'confirmed');
  assert.equal(receipt.proof.activeProcesses, 0);
  assert.equal(receipt.proof.nativeExitCode, 0);
  const reopened = await create(t, locations, { identity: profile.identity, resumeThreadId: threadId });
  const history = await reopened.instance.history({ threadId });
  assert.deepEqual(history.turns.map(turn => turn.messages[1].text), ['你好🌿1', '你好🌿2']);
  await reopened.instance.start({ model, threadId });
  assert.equal((await reopened.instance.turn({ text: 'q3' })).text, '你好🌿3');
  assert.equal((await reopened.instance.close()).cleanup, 'confirmed');
});

test('Magpie rechecks a disappearing home entry once and still requires a verified full tree', async t => {
  const { createCodexProfile } = await driver;
  const locations = dirs();
  const profile = { ...locations, magpie: true, accountId: 'magpie-local', authorize: () => false };
  profile.identity = createCodexProfile(profile).identity;
  const refresh = () => createCodexProfile(profile);
  const { home } = locations;
  const read = fs.readdirSync;
  let scans = 0, change;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => {
    const entries = read(dir, ...args);
    if (dir === home) change(++scans);
    return entries;
  });
  const temporary = path.join(home, 'temporary');
  fs.writeFileSync(temporary, '');
  change = n => { if (n === 1) fs.unlinkSync(temporary); };
  assert.equal(refresh().identity, profile.identity);
  assert.equal(scans, 2);
  scans = 0;
  fs.writeFileSync(temporary, '');
  change = n => {
    if (n === 1) {
      fs.unlinkSync(temporary);
      fs.writeFileSync(path.join(home, 'config.toml'), '');
    }
  };
  assert.throws(refresh, { code: 'invalid_profile' });
  assert.equal(scans, 2);
  fs.unlinkSync(path.join(home, 'config.toml'));
  scans = 0;
  fs.writeFileSync(temporary, '');
  change = n => fs.renameSync(n === 1 ? temporary : temporary + '-new', n === 1 ? temporary + '-new' : temporary);
  assert.throws(refresh, { code: 'invalid_profile' });
  assert.equal(scans, 2);
});

test('renderer flags, fake capabilities and stale ownership cannot launch a process', async t => {
  const { createCodexInteractive, createCodexProfile } = await driver;
  const locations = dirs();
  const { profile } = await create(t, locations);
  for (const input of [null, { ...profile }, { ...locations, qualified: true, enabled: true }]) {
    const instance = createCodexInteractive({ profile: input, cwd: locations.cwd });
    assert.equal((await instance.probe()).reason, 'invalid_profile');
    assert.equal((await instance.close()).launched, false);
  }
  assert.throws(() => createCodexProfile({ ...locations }), { code: 'invalid_profile' });
  for (const authorize of [() => false, () => undefined, async () => true, () => { throw Error('private'); }]) {
    const { instance } = await create(t, locations, { authorize });
    assert.equal((await instance.probe()).reason, 'qualification_required');
    assert.equal((await instance.close()).launched, false);
  }
  const mismatch = createCodexInteractive({ profile, cwd: locations.home });
  assert.equal((await mismatch.probe()).reason, 'invalid_profile');
  assert.equal((await mismatch.close()).launched, false);
  fs.renameSync(locations.cwd, locations.cwd + '_old');
  fs.mkdirSync(locations.cwd);
  const stale = createCodexInteractive({ profile, cwd: locations.cwd });
  assert.equal((await stale.probe()).reason, 'scope_changed');
  assert.equal((await stale.close()).launched, false);
});

test('no adoption of foreign data, shared roots, linked directories or account switches', async t => {
  const a = dirs(), b = dirs();
  const { profile } = await create(t, a);
  await assert.rejects(create(t, a, { home: b.home }), { code: 'invalid_profile' });
  await assert.rejects(create(t, a, { home: a.cwd }), { code: 'invalid_profile' });
  await assert.rejects(create(t, a, { identity: profile.identity, accountId: 'user-other' }), { code: 'scope_changed' });
  fs.writeFileSync(path.join(a.home, 'config.toml'), '');
  await assert.rejects(create(t, a, { identity: profile.identity }), { code: 'invalid_profile' });
  fs.writeFileSync(path.join(b.home, 'old-session'), 'unrelated');
  await assert.rejects(create(t, b), { code: 'invalid_profile' });
  const c = dirs();
  fs.symlinkSync(b.cwd, path.join(c.cwd, 'linked'), windows ? 'junction' : 'dir');
  await assert.rejects(create(t, c), { code: 'invalid_profile' });
  const e = dirs();
  const { instance } = await create(t, e, { accountId: 'user-other' });
  assert.equal((await instance.probe()).reason, 'account_changed');
  assert(!fs.readFileSync(path.join(e.home, 'calls'), 'utf8').includes('model/list'));
});

test('policy can revoke a running instance before sending a turn', async t => {
  const locations = dirs();
  let allow = true;
  const { instance } = await create(t, locations, { authorize: ({ action }) => allow || action !== 'turn' });
  await instance.start({ model });
  allow = false;
  await assert.rejects(instance.turn({ text: 'blocked' }), { code: 'qualification_required', acceptance: 'not_sent' });
  assert(!fs.readFileSync(path.join(locations.home, 'calls'), 'utf8').includes('turn/start'));
});

test('Windows native process with a live descendant exits, Job accounting reaches zero', { skip: !windows }, async t => {
  const { instance } = await create(t, dirs(), { offlineLaunch: offline('descendant') });
  assert.equal((await instance.probe()).available, true);
  const receipt = await instance.close();
  assert.equal(receipt.cleanup, 'confirmed');
  assert.equal(receipt.proof.method, 'windows_job');
  assert.equal(receipt.proof.nativeExitCode, 0);
  assert(receipt.proof.totalProcesses >= 2);
  assert.equal(receipt.proof.activeProcesses, 0);
});

test('same factory rejects permissions and confirms an actual interrupt', async t => {
  const a = dirs();
  const denied = await create(t, a, { offlineLaunch: offline('deny') });
  await denied.instance.start({ model });
  await denied.instance.turn({ text: 'q' });
  await denied.instance.close();
  assert.equal(denied.events.filter(e => e.type === 'approval_denied').length, 4);
  assert(denied.events.every(e => e.scope === 'simulation'));
  const { instance, events } = await create(t, dirs(), { offlineLaunch: offline('wait') });
  await instance.start({ model });
  const turn = instance.turn({ text: 'q' });
  const deadline = Date.now() + 5000;
  while (!events.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events[0]?.type, 'accepted');
  assert.deepEqual(await instance.interrupt(), { turnId: 'turn-1', status: 'interrupted' });
  assert.equal((await turn).status, 'interrupted');
});

test('empty profile gets no catalog without explicit account ownership', async t => {
  const locations = dirs();
  const { instance } = await create(t, locations, { accountId: undefined, offlineLaunch: offline('login') });
  const probe = await instance.probe();
  assert.equal(probe.reason, 'login_required');
  assert.equal(probe.evidence.handshake, 'yes');
  assert.equal(probe.evidence.account, 'no');
  assert.equal(probe.evidence.production, false);
  assert.deepEqual(probe.models, []);
  assert(!fs.readFileSync(path.join(locations.home, 'calls'), 'utf8').includes('model/list'));
});

test('independent login rotates empty owner without permitting a later account switch', async () => {
  const { createCodexProfile } = await driver;
  const locations = dirs();
  const provision = options => createCodexProfile({ ...locations, authorize: () => false, ...options });
  const initial = provision();
  const accountId = 'owner';
  assert.throws(() => provision({ identity: initial.identity, accountId }), { code: 'scope_changed' });
  fs.writeFileSync(path.join(locations.home, 'auth.json'), '{}');
  assert.throws(() => provision({ identity: initial.identity }), { code: 'login_unbound' });
  const login = provision({ identity: initial.identity, accountId });
  assert.notEqual(login.identity, initial.identity);
  assert.throws(() => provision({ identity: login.identity, accountId: 'different' }), { code: 'scope_changed' });
  assert.throws(() => provision({ identity: initial.identity, accountId, resumeThreadId: 'old' }), { code: 'scope_changed' });
});

test('Windows guardian failure cannot issue a successful cleanup or free the original profile', { skip: !windows }, async t => {
  const locations = dirs();
  const { profile, instance } = await create(t, locations, {
    offlineLaunch: () => ({ executable: path.join(locations.cwd, 'missing.exe'), args: [] }),
  });
  assert.equal((await instance.probe()).available, false);
  const receipt = await instance.close();
  assert.equal(receipt.cleanup, 'unknown');
  assert.equal(receipt.proof, undefined);
  const retry = await create(t, locations, { identity: profile.identity });
  assert.equal((await retry.instance.probe()).reason, 'profile_busy');
});
