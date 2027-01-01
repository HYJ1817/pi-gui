'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scope, roles, grant, reply, fixture } = require('./fixtures/agent-teams.cjs');

const question = run => ({ type: 'challenge', runId: run.id, from: 0, to: 1 });
const note = run => ({ type: 'record', runId: run.id, summary: '只核对了提交', dissent: '尚有反例', revisit: '提交补丁后复核' });
const later = () => Promise.withResolvers();
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');

function stateFile(dataDir) {
  const files = fs.readdirSync(dataDir, { recursive: true }).filter(name => name.endsWith('.json'));
  assert.equal(files.length, 1);
  return path.join(dataDir, files[0]);
}

const writerLock = file => path.join(path.dirname(file), '.writer-' + path.basename(file, '.json') + '.lock');

function allowUsersRead(file, inherit = false) {
  const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
  require('node:child_process').execFileSync(icacls,
    [file, '/grant', '*S-1-5-32-545:' + (inherit ? '(OI)(CI)' : '') + '(R)'],
    { windowsHide: true, stdio: 'ignore', timeout: 10000 });
}

test('Windows TEMP: a readable parent never grants Users access to state, temporary files or locks',
  { skip: process.platform !== 'win32' }, async () => {
    let checked = 0;
    const f = await fixture({ createStoreDisk: opts => createStoreDisk({ ...opts, checkpoint(stage) {
      if (stage !== 'temp-flushed') return;
      const names = fs.readdirSync(f.config.dataDir, { recursive: true });
      for (const suffix of ['.tmp', '.lock']) {
        const files = names.filter(name => name.endsWith(suffix));
        assert.equal(files.length, 1);
        createStorePermissions().check(path.join(f.config.dataDir, files[0]), false);
        checked++;
      }
    } }) });
    const { dataDir } = f.config;
    allowUsersRead(dataDir, true);
    const witness = path.join(dataDir, 'inheritance-control');
    fs.writeFileSync(witness, 'fixture');
    const open = { code: 'subagent_storage_private_unavailable' };
    assert.throws(() => createStorePermissions().check(witness, false), open);
    await f.save(1);
    const file = stateFile(dataDir);
    createStorePermissions().check(file, false);
    createStorePermissions().check(path.dirname(file), true);
    assert.equal(checked, 2);
    assert.throws(() => createStorePermissions().check(witness, false), open);
    allowUsersRead(file);
    const before = fs.readFileSync(file);
    await assert.rejects(f.read(), { code: 'privacy_unavailable' });
    await assert.rejects(f.service.act(scope, { type: 'savePreset', revision: 1, name: 'blocked', roles }),
      { code: 'privacy_unavailable' });
    assert.deepEqual(fs.readFileSync(file), before);
    assert.throws(() => createStorePermissions().check(file, false), open);
  });

test('Windows TEMP: a directory ACL widened between operations blocks new private writes',
  { skip: process.platform !== 'win32' }, async () => {
    const f = await fixture({ createStoreDisk });
    await f.save();
    const file = stateFile(f.config.dataDir);
    const before = fs.readFileSync(file);
    allowUsersRead(path.dirname(file), true);
    await assert.rejects(f.service.act(scope, { type: 'savePreset', revision: 1, name: 'blocked', roles }),
      { code: 'privacy_unavailable' });
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  });

test('store is closed without a positive current witness or private disk and reads never initialize it', async () => {
  for (const options of [{ current: undefined }, { current: () => false }, { current: () => 'yes' },
    { current: () => { throw Error('private'); } }, { createStoreDisk: undefined }]) {
    const f = await fixture(options);
    await assert.rejects(f.read(), { code: 'storage' });
    await assert.rejects(f.service.act(scope, { type: 'savePreset', revision: 0, name: 'blocked', roles }),
      { code: 'storage' });
    assert.deepEqual(fs.readdirSync(f.config.dataDir), []);
  }
  const f = await fixture();
  assert.equal((await f.read()).revision, 0);
  assert.deepEqual(fs.readdirSync(f.config.dataDir), []);
});

test('an old snapshot or lock cannot be shadowed by a new empty team or reset its revision', async () => {
  const { digest } = require('../server/agent-teams/contract.js');
  for (const ext of ['.json', '.json.lock']) {
    const f = await fixture();
    const name = 'agent-teams-' + digest(scope.projectId) + ext;
    const file = path.join(f.config.dataDir, name);
    const state = { version: 1, projectId: scope.projectId, revision: 4, presets: [], runs: [], records: [] };
    const bytes = ext === '.json' ? JSON.stringify({ state, checksum: digest(state) }) : '';
    fs.writeFileSync(file, bytes, { flag: 'wx' });
    await assert.rejects(f.read(), { code: 'storage' });
    await assert.rejects(f.service.act(scope, { type: 'savePreset', revision: 0, name: 'blocked', roles }),
      { code: 'storage' });
    assert.deepEqual(fs.readdirSync(f.config.dataDir), [name]);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
});

test('manual writes recheck current after authorization, mutation and temporary flush', async () => {
  for (const stage of ['authorize', 'mutate', 'temp-flushed']) {
    let live = true, armed = false;
    const invalidate = point => { if (armed && stage === point) live = false; };
    const f = await fixture({ current: () => live,
      authorize() { invalidate('authorize'); return manualGrant; },
      now() { invalidate('mutate'); return 1000; },
      createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true, checkpoint: invalidate }),
    });
    const view = await f.save(2);
    const file = stateFile(f.config.dataDir);
    const before = fs.readFileSync(file);
    armed = true;
    await assert.rejects(f.act(manualStart(view.presets[0]), view), { code: 'storage' });
    assert.equal(live, false);
    await assert.rejects(f.read(), { code: 'storage' });
    assert.deepEqual(fs.readFileSync(file), before);
    live = true;
    armed = false;
    assert.deepEqual(await f.read(), view);
  }
});

test('a mode label is insufficient, scoped proof must bind the exact dispatch and cannot upgrade fixtures', async () => {
  const proof = { ...scope, materialDigest: grant.material.digest, readOnlyVerified: true, isolationVerified: true,
    budgetEnforced: true, evidenceRef: 'offline-test-only' };
  let approval = null;
  const f = await fixture({ authorize: () => ({ ...grant, mode: 'qualified', proof: approval }) });
  await f.save();
  for (approval of [null, { ...proof, projectId: 'other' }, { ...proof, taskId: 'other' }, { ...proof, budgetEnforced: false }]) {
    assert.equal((await f.read()).reason, 'unqualified');
    await assert.rejects(f.start({ mode: 'qualified' }), { code: 'unqualified' });
  }
  approval = proof;
  await assert.rejects(f.start({ mode: 'fixture' }), { code: 'conflict' });
  const result = await f.start({ mode: 'qualified' });
  assert.equal(result.runs[0].usage.returned, 0);
  assert.equal(f.calls.length, 0);
});

test('per-recipient change of snapshot blocks dispatch, late delivery cannot replace frozen opinions', async () => {
  const delayed = later();
  const clock = Date.now();
  const f = await fixture({ now: () => clock, authorize: (owner, action, req) => action === 'dispatch' && req.role.name === roles[0].name
    ? { ...grant, material: { ...grant.material, digest: 'b'.repeat(64) } } : grant,
    delegateReadOnly: async (owner, r) => { if (r.role.name === roles[1].name) await delayed.promise; return reply(r); } });
  await f.save();
  const run = (await f.start({ durationMs: 30 })).runs[0];
  assert.deepEqual(run.members.map(member => member.status), ['denied', 'timeout', 'returned']);
  delayed.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await f.read()).runs[0].members, run.members);
});

test('default closed, host permission and profile claims cannot be forged in commands', async () => {
  const f = await fixture({ delegateReadOnly: undefined });
  assert.equal((await f.read()).reason, 'no_delegate');
  await f.save();
  await assert.rejects(f.start(), { code: 'no_delegate' });
  const untrusted = await fixture({ authorize: undefined });
  await assert.rejects(untrusted.read(), { code: 'denied' });
  const limited = await fixture({ authorize: () => ({ allowed: true }) });
  assert.equal((await limited.read()).reason, 'unqualified');
  await assert.rejects(limited.save(), { code: 'denied' });
  for (const overrides of [{ toolLimit: 1 }, { apiKey: 'forbidden' }, { duty: 'Bearer unusable' }, { name: 'sk-fakefakefake' }]) {
    await assert.rejects(f.act({ type: 'savePreset', name: 'X', roles: [{ ...roles[0], ...overrides }] }), { code: 'invalid' });
  }
  assert.equal((await f.read()).revision, 1);
});

test('project CAS, frozen roles, three parallel blind submissions, no partial access while pending', async () => {
  const inputs = [], waiting = later(), entered = later();
  const f = await fixture({ delegateReadOnly: async (owner, req) => {
    inputs.push(structuredClone(req));
    if (inputs.length === 3) entered.resolve();
    if (req.role.name === roles[1].name) await waiting.promise;
    return reply(req, { claim: 'PRIVATE-CLAIM', raw: 'do-not-store' });
  } });
  const before = await f.save();
  const running = f.start();
  await entered.promise;
  const during = await f.read();
  assert.equal(during.runs[0].sealed, false);
  assert.equal(JSON.stringify(during).includes('PRIVATE-CLAIM'), false);
  const rename = { type: 'savePreset', presetId: before.presets[0].id, name: '修订', roles: [roles[4]] };
  await assert.rejects(f.act(rename, before), { code: 'conflict' });
  await f.act(rename, during);
  waiting.resolve();
  const view = await running;
  assert.equal(view.presets[0].version, 2);
  assert.deepEqual(view.runs[0].preset, before.presets[0]);
  assert.equal(view.runs[0].sealed, true);
  assert.equal(view.runs[0].usage.models, 1);
  assert.equal(view.runs[0].usage.evidence, 2);
  assert.equal(JSON.stringify(view).includes('do-not-store'), false);
  assert.equal(new Set(inputs.map(r => r.commandId)).size, 3);
  for (const req of inputs) {
    assert.deepEqual(Object.keys(req).sort(), ['commandId', 'role', 'mode', 'material', 'issue', 'access',
      'tools', 'context', 'delegate', 'maxTokens', 'deadline', 'promptDigest'].sort());
    assert.equal(req.material.digest, grant.material.digest);
    assert.equal(req.context, 'fresh');
    assert.equal(req.access, 'read');
    assert.deepEqual(req.tools, []);
    assert.equal(req.delegate, false);
    assert(!JSON.stringify(req).includes('PRIVATE-CLAIM'));
  }
});

test('12 roles, missing and partial answers stay visible, homogeneity is not independent evidence', async () => {
  const f = await fixture({ delegateReadOnly: (owner, r) => {
    const n = roles.findIndex(x => x.name === r.role.name);
    if (n === 3) return { status: 'absent' };
    if (n === 4) throw Error('private payload');
    return reply(r, n === 5 ? { truncated: true } : {});
  } });
  await f.save(12);
  const run = (await f.start()).runs[0];
  assert.equal(run.members.length, 12);
  assert.deepEqual(run.members.slice(3, 6).map(m => m.status), ['absent', 'unknown', 'partial']);
  assert.equal(run.members[5].claim, undefined);
  assert.deepEqual(run.usage, { gaps: 3, returned: 9, models: 1, evidence: 2, tokens: null, costUsd: null });
  assert.equal(run.pairs.length, 8);
  assert(!JSON.stringify(run).includes('private payload'));
  await assert.rejects(f.act(question(run)), { code: 'budget' });
  const recorded = await f.act(note(run));
  assert.equal(recorded.records[0].gaps, 3);
});

test('one selected challenge, no peer context, one winner, no new evidence keeps dissent', async () => {
  const f = await fixture();
  await f.save();
  const before = await f.start();
  const run = before.runs[0];
  await assert.rejects(f.act({ ...question(run), claim: 'replacement' }), { code: 'invalid' });
  await assert.rejects(f.act({ ...question(run), to: 2 }), { code: 'no_conflict' });
  const settled = await Promise.allSettled([f.act(question(run), before), f.act(question(run), before)]);
  assert.equal(settled.filter(s => s.status === 'fulfilled').length, 1);
  assert.equal(f.calls.length, 4);
  const last = f.calls.at(-1);
  assert.equal(last.role.name, roles[1].name);
  assert.deepEqual(Object.keys(last.challenge).sort(), ['claim', 'evidenceRef', 'question']);
  assert.equal(last.challenge.claim, run.members[0].claim);
  assert(!JSON.stringify(last).includes(roles[0].name));
  assert(!JSON.stringify(last).includes(run.members[1].claim));
  const after = (await f.read()).runs[0];
  assert.equal(after.followup.newEvidence, false);
  assert.equal(after.combined.tokens, 48);
  assert.deepEqual(after.members, run.members);
  assert.deepEqual(after.pairs, run.pairs);
  await assert.rejects(f.act(question(run)), { code: 'conflict' });
  await assert.rejects(f.act({ ...note(run), dissent: '' }), { code: 'invalid' });
});

test('independent control, no exchange authority, refusal, new counterexample, disable challenge separately', async () => {
  for (const variant of ['extraBlind', 'denied', 'refused', 'evidence']) {
    let invoked = 0;
    const f = await fixture({ challengeEnabled: variant !== 'extraBlind',
      authorize: () => ({ ...grant, exchangeApproved: variant !== 'denied' }),
      delegateReadOnly: (owner, r) => {
        invoked++;
        if (invoked <= 3) return reply(r);
        if (variant === 'extraBlind') assert.equal(r.challenge, undefined);
        if (variant === 'refused') return { status: 'refused' };
        return reply(r, { evidenceRef: 'new-counterexample' });
      } });
    await f.save();
    const run = (await f.start()).runs[0];
    const command = question(run);
    if (variant === 'extraBlind') {
      await assert.rejects(f.act(command), { code: 'challenge_disabled' });
      command.type = 'extraBlind';
    }
    const { followup } = (await f.act(command)).runs[0];
    assert.equal(invoked, variant === 'denied' ? 3 : 4);
    assert.equal(followup.answer.status, ['denied', 'refused'].includes(variant) ? variant : 'returned');
    assert.equal(followup.newEvidence, ['extraBlind', 'evidence'].includes(variant));
    await assert.rejects(f.act(command), { code: 'conflict' });
  }
});

test('no conflict closes immediately, one-person comparison, record once, link approved prior decisions', async () => {
  const f = await fixture();
  await f.save(1);
  const run = (await f.start()).runs[0];
  assert.deepEqual(run.pairs, []);
  assert.equal(run.blocked, 'closed');
  await assert.rejects(f.act(question(run)), { code: 'no_conflict' });
  const view = await f.act({ ...note(run), dissent: '' });
  assert.equal(view.records[0].mode, 'fixture');
  await assert.rejects(f.act(note(run)), { code: 'conflict' });
  const next = (await f.start()).runs[1];
  await assert.rejects(f.act({ ...note(next), priorId: 'missing' }), { code: 'conflict' });
  const linked = await f.act({ ...note(next), priorId: view.records[0].id });
  assert.equal(linked.records[1].priorId, view.records[0].id);
  assert.equal(f.calls.length, 2);
  assert(!JSON.stringify(f.calls[1]).includes(view.records[0].summary));
});

test('expired grant and closed experiment after reopening keep project evidence, never restore execution', async () => {
  const f = await fixture();
  await f.save();
  const first = (await f.start()).runs[0];
  await f.act(note(first));
  const { createAgentTeamsService } = await import('../server/agent-teams/index.js');
  const reopened = createAgentTeamsService({ ...f.config, authorize: () => ({ ...grant, expiresAt: 1 }), challengeEnabled: false });
  const old = await reopened.read(scope);
  assert.equal(old.reason, 'unqualified');
  assert.equal(old.presets.length, 1);
  assert.equal(old.records.length, 1);
  assert.equal(old.runs[0].usage.returned, 3);
  await assert.rejects(reopened.act(scope, { type: 'start' }), { code: 'unqualified' });
  const other = await reopened.read({ ...scope, projectId: 'project-b' });
  assert.deepEqual([...other.records, ...other.presets, ...other.runs], []);
  const sibling = { ...scope, taskId: 'task-b' };
  assert.equal((await reopened.read(sibling)).runs.length, 0);
  await assert.rejects(reopened.act(sibling, { ...note(first), revision: old.revision }), { code: 'conflict' });
  assert(!JSON.stringify(old).includes('expiresAt'));
  assert.equal(f.calls.length, 3);
});

test('unavailable models stay in preset, truncated material, revalidation per request, untrusted receipt or repeated thread', async () => {
  let permission = grant;
  const f = await fixture({ authorize: (owner, action) => action === 'dispatch' && permission.revoke ? null : permission });
  await f.save();
  permission = { ...grant, material: { ...grant.material, truncated: true } };
  await assert.rejects(f.start(), { code: 'material_unverified' });
  permission = { ...grant, profiles: [{ id: 'offline', model: 'other' }] };
  assert.equal((await f.start()).runs.at(-1).members[0].status, 'unavailable');
  permission = { ...grant, revoke: true };
  assert.equal((await f.start()).runs.at(-1).members[0].status, 'denied');
  assert.equal(f.calls.length, 0);
  const bad = await fixture({ delegateReadOnly: (owner, r) => reply(r,
    r.role.name === roles[0].name ? { commandId: 'other' } : { threadRef: 'same' }) });
  await bad.save();
  const run = (await bad.start()).runs[0];
  assert.deepEqual(run.members.map(m => m.status), ['unknown', 'isolation_unknown', 'isolation_unknown']);
  await assert.rejects(bad.act(note(run)), { code: 'no_evidence' });
});

test('hard budget and timeout keep unknown outcomes, no redispatch', async () => {
  let clock = Date.now();
  const f = await fixture({ now: () => clock });
  await f.save();
  await assert.rejects(f.start({ maxTokens: 2 }), { code: 'budget' });
  assert.equal((await f.start({ maxTokens: 30 })).runs[0].members[0].status, 'budget_unknown');
  const full = (await f.start({ maxTokens: 36 })).runs.at(-1);
  await assert.rejects(f.act(question(full)), { code: 'budget' });
  const expired = (await f.start()).runs.at(-1);
  clock = expired.deadline;
  await assert.rejects(f.act(question(expired)), { code: 'budget' });
  const hung = await fixture({ now: () => clock, delegateReadOnly: () => new Promise(() => {}) });
  await hung.save();
  const pending = (await hung.start({ durationMs: 10 })).runs[0];
  assert(pending.members.every(m => m.status === 'timeout'));
  assert.equal(pending.usage.tokens, null);
});

test('store damage, future version, aliases and writer lock fail closed', async () => {
  const f = await fixture();
  await f.save();
  const file = stateFile(f.config.dataDir);
  fs.writeFileSync(writerLock(file), '');
  await assert.rejects(f.start(), { code: 'conflict' });
  fs.unlinkSync(writerLock(file));
  fs.linkSync(file, file + '.alias');
  await assert.rejects(f.read(), { code: 'storage' });
  fs.unlinkSync(file + '.alias');
  for (const text of ['{', '{"version":2}']) {
    fs.writeFileSync(file, text);
    await assert.rejects(f.service.act(scope, { type: 'savePreset', revision: 0 }), { code: 'storage' });
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  assert.equal(f.calls.length, 0);
});

test('paired equal-budget measurement includes timeouts and unknown costs, never promotes challenge', async () => {
  const { measureTeams } = await import('../server/agent-teams/index.js');
  const result = { correct: true, timeout: false, maxTokens: 500, durationMs: 800, promptRef: 'P1',
    materialDigest: grant.material.digest, sealRef: 'sealed', costUsd: null, tokens: 40, elapsedMs: 100,
    falsePositives: 0, omissions: 0, evidence: 1 };
  const sample = { mode: 'fixture', questionType: 'review', triggered: true, judge: 'hiddenTest', blinded: true,
    independent: result, extraBlind: result, single: result, challenge: result };
  const wrong = { ...result, correct: false, omissions: 1 };
  const rows = [{ ...sample, questionId: 'q1', extraBlind: wrong },
    { ...sample, questionId: 'q2', challenge: wrong },
    { ...sample, questionId: 'q3', triggered: false, challenge: { ...result, timeout: true, correct: null, elapsedMs: 800 } }];
  const report = measureTeams(rows);
  assert.equal(report.all.count, 3);
  assert.equal(report.triggered.count, 2);
  assert.equal(report.all.byArm.challenge.p95Ms, 800);
  assert.equal(report.all.byArm.challenge.costUsd, null);
  assert.equal(report.all.byArm.challenge.timeouts, 1);
  assert.equal(report.all.comparisons.extraBlind.corrected, 1);
  assert.equal(report.all.comparisons.extraBlind.regressed, 1);
  assert.equal(report.all.comparisons.extraBlind.unresolved, 1);
  assert.equal(report.all.comparisons.single.netGain, -1 / 3);
  assert.equal(report.challengeDefault, false);
  assert.throws(() => measureTeams([{ ...rows[0], challenge: { ...result, maxTokens: 501 } }]), { code: 'unmatched' });
  assert.throws(() => measureTeams([{ ...rows[0], blinded: false }]), { code: 'invalid' });
});

const manualGrant = { allowed: true, canEdit: true, canRecord: true, canManual: true };
const manualStart = preset => ({ type: 'startManual', presetId: preset.id, issue: '所有检查都通过了吗？',
  excerpt: '记录 A 通过。记录 B 待复核。' });
const manualAnswer = (run, index, verdict = 'supports') => ({
  type: 'submitManual', runId: run.id, index, verdict,
  ...(verdict === 'absent' ? {} : { claim: '独立意见-' + index, evidenceRef: '记录出处 #' + index }),
});

test('manual review without any driver freezes the excerpt and roster, reveals nothing until all roles close', async () => {
  const f = await fixture({ authorize: () => manualGrant, delegateReadOnly: null, challengeEnabled: undefined });
  const localRoles = roles.slice(0, 3).map(role => ({ ...role, profile: '', model: '' }));
  const preset = (await f.act({ type: 'savePreset', name: '手工测试', roles: localRoles })).presets[0];
  const created = await f.act(manualStart(preset));
  assert.equal(created.capability, null);
  assert.equal(created.canManual, true);
  assert.equal(created.challengeEnabled, false);
  const run = created.runs[0];
  assert.equal(run.mode, 'manual');
  assert.equal(run.excerpt, manualStart(preset).excerpt);
  assert.equal(run.maxTokens, undefined);
  assert.equal(run.deadline, undefined);
  const submitted = await f.act(manualAnswer(run, 0));
  assert.deepEqual(submitted.runs[0].members, [{ status: 'submitted' }, { status: 'pending' }, { status: 'pending' }]);
  await assert.rejects(f.act(note(run)), { code: 'conflict' });
  await f.act({ type: 'savePreset', name: '新版本', roles: [roles[4]], presetId: preset.id });
  const before = await f.act(manualAnswer(run, 1, 'disputes'));
  const { createAgentTeamsService } = await import('../server/agent-teams/index.js');
  const reopened = createAgentTeamsService(f.config);
  for (const view of [submitted, before, await reopened.read(scope)]) {
    assert.doesNotMatch(JSON.stringify(view), /独立意见-|记录出处|supports|disputes|manualPending/);
    assert.deepEqual(view.runs[0].preset, preset);
    assert.equal(view.runs[0].usage, null);
    assert.deepEqual(view.runs[0].pairs, []);
  }
  const last = await reopened.act(scope, { ...manualAnswer(run, 2, 'absent'), revision: before.revision });
  const sealed = last.runs[0];
  assert.equal(sealed.sealed, true);
  assert.equal(sealed.blocked, 'closed');
  assert.deepEqual(sealed.usage, { returned: 2, evidence: 2, gaps: 1, costUsd: null, tokens: null, models: null });
  assert.deepEqual(sealed.pairs, [{ from: 0, to: 1 }]);
  assert.deepEqual(sealed.members.map(m => m.verdict ?? m.status), ['supports', 'disputes', 'absent']);
  assert.ok(sealed.members.every(m => Object.keys(m.source).length === 1 && m.source.kind === 'manual'));
  await assert.rejects(f.act(manualAnswer(run, 2)), { code: 'conflict' });
  await assert.rejects(f.act({ ...note(run), dissent: '' }), { code: 'invalid' });
  const saved = await f.act(note(run));
  assert.equal(saved.records[0].mode, 'manual');
  assert.equal(saved.records[0].gaps, 1);
  assert.deepEqual(saved.records[0].material, run.material);
  await assert.rejects(f.act(note(run)), { code: 'conflict' });
  const sibling = await f.service.read({ ...scope, taskId: 'task-b' });
  assert.equal(sibling.records.length, 1);
  assert.doesNotMatch(JSON.stringify(sibling), /记录 A|独立意见-|记录出处/);
  assert.equal((await f.service.read({ ...scope, projectId: 'project-b' })).records.length, 0);
});

test('manual entries cannot forge telemetry or grants, bypass scope, overwrite, or trigger a follow-up', async () => {
  let permitted = false;
  const f = await fixture({ authorize: () => ({ ...grant, canManual: permitted }) });
  const preset = (await f.save(2)).presets[0];
  const start = manualStart(preset);
  await assert.rejects(f.act(start), { code: 'denied' });
  permitted = true;
  for (const props of [{ mode: 'qualified' }, { materialDigest: grant.material.digest },
    { maxTokens: 123 }, { excerpt: 'Bearer secret123' }, { excerpt: '' }, { excerpt: 'a'.repeat(1201) }]) {
    await assert.rejects(f.act({ ...start, ...props }), { code: 'invalid' });
  }
  const created = await f.act(start);
  const run = created.runs[0];
  const vote = manualAnswer(run, 0);
  for (const props of [{ source: { model: 'x' } }, { tokens: 2 }, { costUsd: 0 }, { evidenceVerified: true },
    { verdict: 'absent' }, { evidenceRef: '' }, { evidenceRef: 'api_key=secret' }, { claim: ' ' }]) {
    await assert.rejects(f.act({ ...vote, ...props }), { code: 'invalid' });
  }
  await assert.rejects(f.service.act({ ...scope, taskId: 'other' }, { ...vote, revision: created.revision }), { code: 'conflict' });
  await assert.rejects(f.act(manualAnswer(run, 1)), { code: 'conflict' });
  const race = await Promise.allSettled([f.act(vote, created), f.act(vote, created)]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(f.act(vote), { code: 'conflict' });
  permitted = false;
  const second = { ...manualAnswer(run, 1, 'disputes'), claim: vote.claim };
  await assert.rejects(f.act(second), { code: 'denied' });
  assert.doesNotMatch(JSON.stringify(await f.read()), /独立意见-/);
  permitted = true;
  const done = await f.act(second);
  assert.equal(done.runs[0].pairs.length, 1);
  for (const type of ['challenge', 'extraBlind']) await assert.rejects(f.act({ ...question(run), type }), { code: 'conflict' });
  assert.equal(f.calls.length, 0);
  const normal = (await f.start()).runs.at(-1);
  assert.equal(normal.usage.returned, 2);
  await assert.rejects(f.act(manualAnswer(normal, 0)), { code: 'conflict' });
  const saved = await f.act(note(normal));
  await assert.rejects(f.act({ ...note(run), priorId: saved.records[0].id }), { code: 'conflict' });
  assert.equal(f.calls.length, 2);
});

test('blank paired profile IDs are manual-only, absences preserve gaps and cannot establish a decision', async () => {
  const f = await fixture({ authorize: () => ({ ...grant, canManual: true }) });
  const save = role => f.act({ type: 'savePreset', name: '手工', roles: [role] });
  await assert.rejects(save({ ...roles[0], model: '' }), { code: 'invalid' });
  const preset = (await save({ ...roles[0], profile: '', model: '' })).presets[0];
  await assert.rejects(f.start(), { code: 'unavailable' });
  const run = (await f.act(manualStart(preset))).runs[0];
  const done = await f.act(manualAnswer(run, 0, 'absent'));
  assert.equal(done.runs[0].usage.gaps, 1);
  await assert.rejects(f.act(note(run)), { code: 'no_evidence' });
  assert.equal(f.calls.length, 0);
  const { measureTeams } = await import('../server/agent-teams/index.js');
  assert.throws(() => measureTeams([{ mode: 'manual', questionId: 'q1', questionType: 'review',
    triggered: false, judge: 'human', blinded: true }]), { code: 'invalid' });
});

const local = () => fixture({ authorize: () => manualGrant, delegateReadOnly: null, manualChallengeEnabled: true });
async function ballot(f, verdict = 'disputes') {
  const preset = (await f.read()).presets[0] || (await f.save(3)).presets[0];
  const run = (await f.act({ ...manualStart(preset), excerpt: 'A passed\nB failed' })).runs.at(-1);
  await f.act({ ...manualAnswer(run, 0), quote: 'A passed' });
  await f.act({ ...manualAnswer(run, 1, verdict), quote: 'B failed', trigger: 'run B', impact: 'unknown',
    counterexample: 'A', gaps: 'C' });
  return (await f.act(manualAnswer(run, 2, 'absent'))).runs.at(-1);
}
const challengeEntry = run => ({ type: 'challengeManual', runId: run.id, from: 0, to: 1,
  verdict: 'disputes', claim: 'Check B', evidenceRef: 'Report B', quote: 'B failed' });

test('local excerpt checks every line, sealed evidence is locatable, single challenge never transfers a vote', async () => {
  const f = await local();
  const preset = (await f.save()).presets[0];
  for (const text of ['first\nBearer fake-token', 'first\napi_key: example', ' \n ']) {
    await assert.rejects(f.act({ ...manualStart(preset), excerpt: text }), { code: 'invalid' });
  }
  const run = await ballot(f);
  assert.equal(run.members[1].quoteLine, 2);
  assert.equal(run.members[1].trigger, 'run B');
  const cmd = challengeEntry(run);
  for (const [props, code] of [[{ quote: 'B passed' }, 'unmatched'], [{ from: 2 }, 'no_conflict'],
    [{ to: 0 }, 'no_conflict'], [{ source: {} }, 'invalid'], [{ impact: 'token=fake' }, 'invalid']]) {
    await assert.rejects(f.act({ ...cmd, ...props }), { code });
  }
  const { createAgentTeamsService } = await import('../server/agent-teams/index.js');
  const off = createAgentTeamsService({ ...f.config, manualChallengeEnabled: false });
  const snapshot = await f.read();
  await assert.rejects(off.act(scope, { ...cmd, revision: snapshot.revision }), { code: 'challenge_disabled' });
  const race = await Promise.allSettled([f.act(cmd, snapshot), f.act(cmd, snapshot)]);
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  const result = (await off.read(scope)).runs[0];
  assert.equal(result.followup.answer.quoteLine, 2);
  assert.deepEqual(result.members, run.members);
  assert.equal(result.usage.gaps, 1);
  await assert.rejects(f.act(cmd), { code: 'conflict' });
  const same = await ballot(f, 'supports');
  await assert.rejects(f.act(challengeEntry(same)), { code: 'no_conflict' });
  const closed = await ballot(f);
  await f.act(note(closed));
  await assert.rejects(f.act(challengeEntry(closed)), { code: 'conflict' });
  assert.equal(f.calls.length, 0);
});

test('manual paired controls are bound to this task and seal, with no-trigger cases and unknown costs retained', async () => {
  const f = await local();
  const run = await ballot(f);
  const result = { correct: false, timeout: false, tokens: 50, costUsd: null, elapsedMs: 500,
    falsePositives: null, omissions: 1, evidence: 1 };
  const cmd = { type: 'compareManual', runId: run.id, judgeRef: 'private-judge', blinded: true, maxTokens: 100,
    durationMs: 1000, single: result, independent: result, extraBlind: { ...result, correct: null, timeout: true },
    challenge: { ...result, correct: true } };
  await assert.rejects(f.act(cmd), { code: 'no_conflict' });
  await f.act(challengeEntry(run));
  for (const props of [{ blinded: false }, { judgeRef: ' ' }, { mode: 'qualified' }, { challenge: undefined },
    { single: { ...result, maxTokens: 150 } }, { single: { ...result, sealRef: 'wrong' } },
    { independent: { ...result, timeout: true } }, { single: { ...result, tokens: 101 } },
    { extraBlind: { ...result, elapsedMs: 1001 } }]) await assert.rejects(f.act({ ...cmd, ...props }));
  const measured = await f.act(cmd);
  assert.equal(measured.manualReport.mode, 'manual');
  assert.equal(measured.manualReport.all.comparisons.single.corrected, 1);
  assert.equal(measured.manualReport.all.comparisons.extraBlind.unresolved, 1);
  assert.equal(measured.manualReport.challengeDefault, false);
  assert.equal(measured.runs[0].usage.tokens, null);
  assert.equal(measured.runs[0].comparison.independent.sealRef, measured.runs[0].comparison.challenge.sealRef);
  await assert.rejects(f.act(cmd), { code: 'conflict' });
  const second = await ballot(f, 'supports');
  const { challenge, ...noTrigger } = cmd;
  const next = await f.act({ ...noTrigger, runId: second.id });
  assert.equal(next.manualReport.all.count, 2);
  assert.equal(next.manualReport.triggered.count, 1);
  assert.equal(next.manualReport.all.byArm.single.unknownCosts, 2);
  assert.equal(next.manualReport.all.comparisons.single.netGain, .5);
  const saved = await f.act(note(run));
  const sibling = { ...scope, taskId: 'elsewhere' };
  const other = await f.service.read(sibling);
  assert.equal(other.records[0].summary, saved.records[0].summary);
  assert.equal(other.manualReport, null);
  assert.equal(other.records[0].taskId, undefined);
  assert(!JSON.stringify(other).includes(run.id));
  assert(!JSON.stringify(other).includes('private-judge'));
  await assert.rejects(f.service.act(sibling, { ...manualStart(saved.presets[0]), scopeKey: saved.scopeKey,
    revision: saved.revision }), { code: 'stale_parent' });
  assert.equal(f.calls.length, 0);
});

test('a busy writer never advances a pending vote and damaged pending data fails closed after reopen', async () => {
  const f = await local();
  const run = (await f.act(manualStart((await f.save(2)).presets[0]))).runs[0];
  const first = await f.act(manualAnswer(run, 0));
  const file = stateFile(f.config.dataDir);
  const lock = writerLock(file);
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(lock, '', { flag: 'wx' });
  const vote = manualAnswer(run, 1, 'disputes');
  await assert.rejects(f.act(vote, first), { code: 'conflict' });
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  fs.unlinkSync(lock);
  const { state } = JSON.parse(original);
  const { digest } = await import('../server/agent-teams/contract.js');
  state.runs[0].members[0] = state.manualPending[0].answers[0];
  fs.writeFileSync(file, JSON.stringify({ state, checksum: digest(state) }));
  const { createAgentTeamsService } = await import('../server/agent-teams/index.js');
  const reopened = createAgentTeamsService(f.config);
  await assert.rejects(reopened.read(scope), { code: 'storage' });
  fs.writeFileSync(file, original);
  const restored = await reopened.read(scope);
  assert.equal(restored.revision, first.revision);
  assert.doesNotMatch(JSON.stringify(restored), /独立意见-/);
  const done = await reopened.act(scope, { ...vote, revision: restored.revision });
  assert.equal(done.runs[0].members[0].claim, '独立意见-0');
  assert.equal(done.runs[0].members[1].claim, '独立意见-1');
});

const { reviewFixture, receipt, roster, reviewers } = require('./fixtures/agent-teams.cjs');

test('CR-only and mixed material lines preserve first exact quotes and count distinct evidence lines', async () => {
  for (const [body, lines] of [['A passed\rB pending\rB pending', [1, 2, 1]],
    ['前言\r\nA passed\r\rB pending\nA passed', [2, 4, 2]],
    ['前言\nA passed B pending\rB pending', [2, 2, 2]]]) {
    const f = await reviewFixture({}, {}, body);
    const run = (await f.act(f.command)).runs[0];
    assert.deepEqual(run.members.map(m => m.evidenceRef), lines.map(n => 'M1:L' + n));
    assert.equal(run.usage.evidence, new Set(lines).size);
    assert.equal(run.material.digest, f.snapshot.digest);
    assert.ok(f.tasks.every(task => task.material.text.endsWith(body + '\n')));
  }
});

test('sealed reviews reopen with the first matching approved path, source line and selected version', async () => {
  const { createAgentMaterial } = await import('../server/agent-material/index.js');
  const { digest } = await import('../server/agent-teams/contract.js');
  const arrived = later(), gate = later();
  const f = await reviewFixture({ async dispatch(task) {
    if (task.target === 'codex') {
      arrived.resolve();
      await gate.promise;
    }
    return receipt(task);
  } }, {}, '前言\r\nA passed\rnot-selected-body\n');
  const spec = path.join(f.cwd, 'specs');
  fs.mkdirSync(spec);
  fs.writeFileSync(path.join(spec, '复核.md'), 'not-selected-before\r\n# Heading\rA passed\nB pending\rnot-selected-after');
  const selection = { files: ['checks.txt'], sections: [{ path: 'specs/复核.md', startLine: 3, endLine: 4 }] };
  const snapshot = await createAgentMaterial({ cwd: f.cwd }).preview(selection);
  const command = { ...f.command, materialDigest: snapshot.digest, material: { selection, digest: snapshot.digest } };
  const file = stateFile(f.config.dataDir);
  const pending = f.act(command);
  try {
    await Promise.race([arrived.promise, pending.then(() => assert.fail('dispatch skipped'))]);
    const during = await (await fixture(f.config)).read();
    assert.equal(during.runs[0].sealed, false);
    assert.deepEqual(during.runs[0].members.map(m => Object.keys(m).sort()),
      Array.from({ length: 3 }, () => ['commandId', 'status']));
    for (const frozen of [JSON.stringify(during), fs.readFileSync(file, 'utf8')]) {
      assert.doesNotMatch(frozen, /A passed|B pending|checks\.txt|复核\.md|evidenceLocation|not-selected/);
    }
  } finally { gate.resolve(); }
  await pending;
  fs.unlinkSync(path.join(f.cwd, 'checks.txt'));
  fs.unlinkSync(path.join(spec, '复核.md'));

  const reopened = await fixture(f.config);
  const { runs: [run] } = await reopened.read();
  const first = { kind: 'file', path: 'checks.txt', version: 'working', line: 2 };
  assert.equal(run.sealed, true);
  assert.deepEqual(run.members.map(m => m.evidenceRef), ['M1:L2', 'M2:L2', 'M1:L2']);
  assert.deepEqual(run.members.map(m => m.evidenceLocation), [first,
    { kind: 'section', path: 'specs/复核.md', startLine: 3, endLine: 4, version: 'working', line: 4 }, first]);
  assert.deepEqual(run.material, { id: 'M-' + snapshot.digest.slice(0, 12), digest: snapshot.digest });
  assert.equal(run.usage.evidence, 2);
  const recorded = await reopened.act(note(run));
  assert.deepEqual(recorded.records[0].material, run.material);
  const sibling = await reopened.service.read({ ...scope, taskId: 'another-task' });
  assert.equal(sibling.runs.length, 0);
  assert.doesNotMatch(JSON.stringify(sibling), /checks\.txt|复核\.md|A passed|B pending|evidenceLocation/);

  const bytes = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(bytes, /not-selected|sibling-only|# Heading/);
  assert(!bytes.includes(JSON.stringify(f.cwd).slice(1, -1)));
  const { state } = JSON.parse(bytes);
  assert.deepEqual(state.runs[0].members, run.members);
  for (const member of state.runs[0].members) delete member.evidenceLocation;
  fs.writeFileSync(file, JSON.stringify({ state, checksum: digest(state) }));
  const legacy = await (await fixture(f.config)).read();
  assert.equal(legacy.runs[0].sealed, true);
  assert.equal(legacy.runs[0].members[1].evidenceRef, 'M2:L2');
  assert.equal(legacy.runs[0].members[1].evidenceLocation, undefined);
});

test('sealed citation metadata covers pinned Git sources and rejects unsafe paths', async () => {
  const { createHash } = require('node:crypto');
  const version = 'a'.repeat(40), base = 'b'.repeat(40);
  const materials = [
    { kind: 'note' },
    { kind: 'commit', version },
    { kind: 'file', path: 'src/checks.txt', version },
    { kind: 'patch', path: 'src/checks.txt', version: 'staged', base },
    { kind: 'file', path: 'C:/outside.txt', version: 'working' },
  ];
  for (const metadata of materials) {
    const body = 'A passed\nB pending\n';
    const info = { ...metadata, bytes: Buffer.byteLength(body), digest: createHash('sha256').update(body).digest('hex') };
    const f = await reviewFixture({
      verify: async ({ digest }) => ({
        digest, text: JSON.stringify(info) + '\n' + body + '\n', included: [info], excluded: [], truncated: false,
      }),
      dispatch: task => receipt(task, task.target === 'codex'
        ? { text: JSON.stringify({ verdict: 'unknown', claim: 'Insufficient evidence', quote: '' }) } : {}),
    });
    const run = (await f.act(f.command)).runs[0];
    assert.equal(run.members[1].status, 'returned');
    assert.equal(run.members[1].evidenceRef, null);
    assert.equal(run.members[1].evidenceLocation, undefined);
    if (metadata.path === 'C:/outside.txt') {
      assert.equal(run.members[0].status, 'partial');
      assert.doesNotMatch(JSON.stringify(run), /outside\.txt|evidenceLocation/);
    } else {
      assert.equal(run.members[0].status, 'returned');
      assert.deepEqual(run.members[0].evidenceLocation, { ...metadata, line: 1 });
    }
  }
});

test('review requires a current explicit confirmation, complete pinned material and all qualified roles', async () => {
  const f = await reviewFixture();
  assert.equal(f.tasks.length, 0);
  assert.deepEqual(f.view.review.profiles, roster.slice(0, 2).map(({ profile: id, model }) => ({ id, model })));
  const { material } = f.command;
  const closed = await fixture({ ...f.config, review: null });
  await assert.rejects(closed.act(f.command), { code: 'no_delegate' });
  for (const patch of [{ confirm: false }, { confirm: 'yes' }, { commandId: undefined }, { scopeKey: undefined },
    { role: roster[0] }, { threadId: 'foreign' }, { presetVersion: 2 }, { materialDigest: 'f'.repeat(64) },
    { material: { ...material, text: 'client replacement' } }, { issue: 'private_key=never-share' }]) {
    await assert.rejects(f.act({ ...f.command, ...patch }));
  }
  f.review.profiles = () => [reviewers[0], { ...reviewers[1], available: false }];
  await assert.rejects(f.act(f.command), { code: 'unavailable' });
  f.review.profiles = () => reviewers;
  fs.writeFileSync(path.join(f.cwd, 'checks.txt'), 'changed');
  await assert.rejects(f.act(f.command), { code: 'material_changed' });
  assert.equal(f.tasks.length, 0);
  assert.equal((await f.read()).revision, f.view.revision);
});

test('automatic blind dispatch freezes recipients, seals together and never redispatches across reopens', async () => {
  const tasks = [], arrived = later(), gate = later();
  const f = await reviewFixture({ async dispatch(task) {
    tasks.push(task);
    if (tasks.length === 3) arrived.resolve();
    if (task.target === 'codex') await gate.promise;
    return receipt(task);
  } });
  const pending = f.act(f.command);
  await Promise.race([arrived.promise, pending.then(() => assert.fail('dispatch skipped'))]);
  const during = await f.read();
  assert.equal(during.runs[0].sealed, false);
  assert.doesNotMatch(JSON.stringify(during), /A 已通过|selected-only|sibling-only/);
  const reopened = await fixture(f.config);
  await reopened.act(f.command);
  await assert.rejects(reopened.act({ ...f.command, revision: during.revision, issue: 'changed' }), { code: 'command_conflict' });
  await reopened.act({ type: 'savePreset', presetId: f.command.presetId, name: '新版', roles: [roster[1]] });
  gate.resolve();
  const view = await pending;
  const run = view.runs[0];
  assert.equal(run.sealed, true);
  assert.equal(run.usage.returned, 3);
  assert.equal(run.usage.tokens, null);
  assert.equal(run.usage.costUsd, null);
  assert.equal(run.pairs.length, 2);
  assert.equal(run.blocked, 'closed');
  assert.deepEqual(run.preset.roles, roster);
  assert.equal(view.presets[0].version, 2);
  assert.equal(new Set(tasks.map(t => t.id)).size, 3);
  assert.equal(new Set(tasks.map(t => t.commandId)).size, 3);
  for (const [i, task] of tasks.entries()) {
    assert.equal(task.target, roster[i].profile);
    assert.equal(task.model, roster[i].model);
    assert.equal(task.threadId, undefined);
    assert.equal(task.history, undefined);
    assert.equal(task.material.text, f.snapshot.text);
    assert(!JSON.stringify(task).includes('sibling-only'));
    assert(!JSON.stringify(task).includes('A 已通过'));
    for (const [j, role] of roster.entries()) assert.equal(task.prompt.includes(role.duty), i === j);
  }
  assert.doesNotMatch(JSON.stringify(run), /selected-only|sibling-only/);
  assert.equal((await reopened.act(f.command)).runs.length, 1);
  assert.equal(tasks.length, 3);
  await assert.rejects(f.act(question(run)));
  assert.equal((await f.act(note(run))).records[0].mode, 'review');
});

const { dispatchFixture } = require('./fixtures/agent-teams.cjs');
async function repeatedCodex(f) {
  const view = await f.act({ type: 'savePreset', presetId: f.command.presetId, name: '并行核对',
    roles: [roster[1], roster[0], { ...roster[1], name: '另一位', duty: '独立检查另一处' }] });
  return { ...f.command, revision: view.revision, presetVersion: 2 };
}

test('P2 createDispatch and Runtime Registry release a shared Codex cwd before a fresh turn, Pi can overlap', async t => {
  const started = later(), gate = later();
  const d = dispatchFixture({ defer: target => {
    if (target === 'pi') started.resolve();
    else return gate.promise;
  } });
  t.after(() => d.registry.dispose());
  const f = await reviewFixture({ dispatch: d.dispatch });
  const command = await repeatedCodex(f);
  const pending = f.act(command);
  await Promise.race([started.promise, pending.then(() => assert.fail('Pi dispatch missing'))]);
  assert.equal(d.registry.liveCount(), 2);
  gate.resolve();
  const result = await pending;
  assert.deepEqual(result.runs[0].members.map(m => m.status), ['returned', 'returned', 'returned']);
  assert.equal(d.registry.liveCount(), 0);
  assert.deepEqual(d.events.filter(e => e.endsWith('codex')), ['open:codex', 'close:codex', 'open:codex', 'close:codex']);
  assert.equal(new Set(d.accepted.map(item => item.cwd)).size, 2);
  for (const key of ['instanceId', 'threadId']) assert.equal(new Set(d.accepted.map(item => item[key])).size, 3);
  for (const item of d.accepted) {
    assert(item.text.endsWith(f.snapshot.text));
    assert.doesNotMatch(item.text, /A 已通过|B 尚未通过|sibling-only/);
  }
  await f.act(command);
  assert.equal(d.accepted.length, 3);
});

test('P2 qualification refusal prevents startup and missing native acceptance cannot count as a result', async t => {
  for (const refuse of [true, false]) {
    const d = dispatchFixture({ refuse, missingAcceptance: true });
    t.after(() => d.registry.dispose());
    const f = await reviewFixture({ dispatch: d.dispatch });
    const run = (await f.act(f.command)).runs[0];
    assert.equal(run.usage.returned, 0);
    assert.equal(d.accepted.length, refuse ? 0 : 3);
    assert.equal(d.registry.liveCount(), 0);
    assert.doesNotMatch(JSON.stringify(run), /A 已通过|B 尚未通过/);
  }
});

test('queued reviewers recheck authorization, model and material and do not advance after failed cleanup', async () => {
  for (const blocked of ['denied', 'unavailable', 'material', 'cleanup']) {
    let revoke = false, launch = 0;
    const f = await reviewFixture({
      profiles: () => revoke && blocked === 'unavailable' ? [reviewers[0]] : reviewers,
      dispatch(task) {
        if (task.target === 'codex') {
          launch++;
          revoke = true;
          if (blocked === 'material') fs.writeFileSync(path.join(f.cwd, 'checks.txt'), 'changed');
          if (blocked === 'cleanup') throw Object.assign(Error('private'), { code: 'cleanup_pending' });
        }
        return receipt(task);
      },
    }, { authorize: (_, action, request) => ({ allowed: !(action === 'dispatch' && request.role.profile === 'codex' &&
      revoke && blocked === 'denied'), canEdit: true }) });
    const run = (await f.act(await repeatedCodex(f))).runs[0];
    assert.equal(launch, 1);
    assert.equal(run.members[2].status, ['cleanup', 'material'].includes(blocked) ? 'not_sent' : blocked);
    assert.equal(run.usage.gaps, blocked === 'cleanup' ? 2 : 1);
  }
});

test('malformed answers, incorrect input digest, header quotes and repeated thread receipts stay gaps', async () => {
  const f = await reviewFixture({ dispatch: task => receipt(task, task.target === 'codex' ? { inputDigest: '0'.repeat(64) }
    : { text: JSON.stringify({ claim: 'not a body quote', verdict: 'supports', quote: 'checks.txt' }) }) });
  const first = (await f.act(f.command)).runs[0];
  assert.deepEqual(first.members.map(m => m.status), ['partial', 'unknown', 'partial']);
  assert.doesNotMatch(JSON.stringify(first), /not a body quote|checks.txt/);
  await assert.rejects(f.act(note(first)), { code: 'no_evidence' });
  const bad = await reviewFixture({ dispatch: task => receipt(task, task.target === 'pi'
    ? { threadId: 'shared' } : { text: 'private payload' }) });
  const second = (await bad.act(bad.command)).runs[0];
  assert.deepEqual(second.members.map(m => m.status), ['isolation_unknown', 'partial', 'isolation_unknown']);
  assert.doesNotMatch(JSON.stringify(second), /private payload|A 已通过/);
});

test('seal write failure leaves an unreadable first round, replay cannot execute it again', async () => {
  const f = await reviewFixture();
  const file = stateFile(f.config.dataDir);
  const dispatch = f.review.dispatch;
  f.review.dispatch = task => {
    if (!f.tasks.length) fs.writeFileSync(writerLock(file), '', { flag: 'wx' });
    return dispatch(task);
  };
  await assert.rejects(f.act(f.command), { code: 'conflict' });
  fs.unlinkSync(writerLock(file));
  const reopened = await fixture(f.config);
  const view = await reopened.act(f.command);
  assert.equal(view.runs[0].sealed, false);
  assert.equal(view.runs[0].usage, null);
  assert.doesNotMatch(JSON.stringify(view), /A 已通过|B 尚未通过/);
  assert.equal(f.tasks.length, 3);
});

test('platform HTTP: adding storage to protected roots during driver cleanup blocks seal and disclosure', async t => {
  const { teamPlatform } = require('./fixtures/agent-teams.cjs');
  let protectedList;
  const f = await teamPlatform(undefined, { afterClose({ roots, dataDir }) {
    if (!protectedList) { protectedList = roots; roots.push(dataDir); }
  } });
  t.after(f.close);
  const { a, request, view, dataDir } = f;
  const selection = { files: ['checks.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const cmd = { type: 'startReview', revision: view.revision, scopeKey: view.scopeKey, presetId: view.presets[0].id,
    presetVersion: 1, commandId: crypto.randomUUID(), confirm: true, issue: 'All checks passed?',
    material: { selection, digest }, materialDigest: digest };
  const send = () => request(a, 'teams', 'act', cmd);
  const response = await send();
  assert.ok(protectedList && f.accepted.length);
  assert.equal(f.registry.liveCount(), 0);
  const file = stateFile(dataDir);
  const { state } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(state.revision, view.revision + 1);
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].sealed, false);
  assert.ok(state.runs[0].members.every(m => m.status === 'unknown' && !m.source && !m.claim));
  assert.deepEqual(response, { status: 409, ok: false, code: 'storage' });
  assert.equal((await request(a, 'teams', 'read')).ok, false);
  const count = f.accepted.length;
  assert.equal(protectedList.pop(), dataDir);
  const replay = await send();
  assert.equal(replay.result.revision, state.revision);
  assert.equal(replay.result.runs[0].sealed, false);
  assert.equal(replay.result.runs[0].usage, null);
  assert.equal(f.accepted.length, count);
});

test('team HTTP rejects a valid old revision and a different snapshot at the same revision', async t => {
  const { teamPlatform } = require('./fixtures/agent-teams.cjs');
  const { digest: hash } = await import('../server/agent-teams/contract.js');
  const f = await teamPlatform();
  t.after(f.close);
  const { a, request, view, accepted } = f;
  const file = stateFile(f.dataDir);
  const saved = fs.readFileSync(file);
  const selection = { files: ['checks.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const cmd = { type: 'startReview', revision: view.revision, scopeKey: view.scopeKey, presetId: view.presets[0].id,
    presetVersion: 1, commandId: crypto.randomUUID(), confirm: true, issue: 'All checks passed?',
    material: { selection, digest }, materialDigest: digest };
  const send = () => request(a, 'teams', 'act', cmd);
  assert.equal((await send()).result.runs[0].sealed, true);
  const latest = fs.readFileSync(file);
  const { state } = JSON.parse(latest);
  state.runs = [];
  for (const bytes of [saved, JSON.stringify({ state, checksum: hash(state) })]) {
    fs.writeFileSync(file, bytes);
    assert.equal((await request(a, 'teams', 'read')).code, 'storage');
    assert.equal((await send()).code, 'storage');
    assert.equal(accepted.length, 3);
  }
  const replacement = file + '.replacement';
  fs.writeFileSync(replacement, saved, { mode: 0o600 });
  fs.renameSync(replacement, file);
  assert.equal((await send()).code, 'storage');
  fs.writeFileSync(file, latest);
  assert.equal((await send()).result.runs[0].sealed, true);
  assert.equal(accepted.length, 3);
});

test('platform HTTP applies project, branch and server qualification to the real review path', async t => {
  const { teamPlatform } = require('./fixtures/agent-teams.cjs');
  const f = await teamPlatform();
  t.after(f.close);
  const { a, b, classic, request, view, accepted, qualification } = f;
  assert.equal(view.review.profiles.length, 2);
  assert.equal((await request(classic, 'teams', 'read')).result.review.profiles.length, 0);
  const selection = { files: ['checks.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const cmd = { type: 'startReview', revision: view.revision, scopeKey: view.scopeKey, presetId: view.presets[0].id,
    presetVersion: 1, commandId: crypto.randomUUID(), confirm: true, issue: 'All checks passed?',
    material: { selection, digest }, materialDigest: digest };
  const send = (params = cmd, opts) => request(a, 'teams', 'act', params, opts);
  assert.equal((await send(cmd, { body: { branchEpoch: 4 } })).code, 'stale_parent');
  assert.equal((await request(b, 'teams', 'act', cmd)).code, 'stale_parent');
  assert.equal((await send({ ...cmd, confirm: false })).ok, false);
  qualification.delegation = () => false;
  const refusal = await send();
  assert.equal(refusal.code, 'unavailable');
  assert.equal(refusal.accepted, false);
  assert.equal(accepted.length, 0);
  qualification.delegation = () => true;
  const response = await send();
  assert.equal(response.ok, true, response.code);
  assert.equal(response.result.runs[0].usage.returned, 3);
  assert.equal(accepted.length, 3);
  for (const item of accepted) {
    assert(item.text.includes('selected-only'));
    assert(!item.text.includes('Example 0'));
  }
  qualification.delegation = () => false;
  assert.equal((await send()).result.runs[0].sealed, true);
  assert.equal(accepted.length, 3);
  assert.equal((await request(b, 'teams', 'read')).result.runs.length, 0);
  assert.deepEqual(f.actions, []);
});

test('automatic timeout aborts once, queued Codex stays unsent, late answers cannot alter the seal', async () => {
  const gate = later();
  let clock = 0, aborted = 0, calls = 0;
  const f = await reviewFixture({ async dispatch(task, { signal }) {
    if (task.target === 'codex') {
      calls++;
      signal.addEventListener('abort', () => { aborted++; });
      await gate.promise;
    }
    return receipt(task);
  } }, { now: () => clock, authorize: (_, action) => {
    if (action === 'dispatch') clock = 299970;
    return { allowed: true, canEdit: true };
  } });
  const cmd = await repeatedCodex(f);
  const run = (await f.act(cmd)).runs[0];
  assert.deepEqual(run.members.map(m => m.status), ['timeout', 'returned', 'not_sent']);
  assert.equal(aborted, 1);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await f.act(cmd)).runs[0].members, run.members);
  assert.equal(calls, 1);
});

test('two concurrent identical confirmations share a single reservation and old approvals never authorize new work', async () => {
  const f = await reviewFixture();
  const other = await fixture(f.config);
  const [one, two] = await Promise.all([f.act(f.command), other.act(f.command)]);
  assert.equal(one.runs[0].id, two.runs[0].id);
  assert.equal(f.tasks.length, 3);
  await assert.rejects(f.act({ ...f.command, commandId: crypto.randomUUID() }), { code: 'conflict' });
  const closed = await fixture({ ...f.config, authorize: (_, action) => ({ allowed: action === 'read' }) });
  await assert.rejects(closed.act(f.command), { code: 'denied' });
  assert.equal(f.tasks.length, 3);
});

test('a driver error after accepting a turn cannot produce a retryable not_sent receipt', async t => {
  for (const code of ['workspace_in_use', 'material_changed', 'material_incomplete']) {
    const d = dispatchFixture({ defer(target) {
      if (target === 'codex') throw Object.assign(Error('private driver detail'), { code });
    } });
    t.after(() => d.registry.dispose());
    const f = await reviewFixture({ dispatch: d.dispatch });
    const { runs: [run] } = await f.act(f.command);
    assert.equal(d.accepted.length, 3);
    assert.deepEqual(run.members.map(m => m.status), ['returned', 'unknown', 'returned']);
    assert.equal(run.usage.returned, 2);
    assert.equal(run.usage.tokens, null);
    assert.doesNotMatch(JSON.stringify(run), /private driver detail/);
    assert.equal((await f.act(f.command)).runs.length, 1);
    assert.equal(d.accepted.length, 3);
  }
});

test('stopping a live review is owner-bound, preserves completed replies and prevents queued dispatch', async () => {
  const { reviewFixture, roster, receipt, scope } = require('./fixtures/agent-teams.cjs');
  const { createAgentTeamsService } = require('../server/agent-teams/index.js');
  const binding = { owner: 'original', branchEpoch: 1 }, teamStorage = { revisions: new Map() };
  const ready = Promise.withResolvers(), targets = [];
  const f = await reviewFixture({ binding, async dispatch(task, { signal }) {
    targets.push(task.target);
    if (task.target === 'pi') return receipt(task);
    await new Promise(resolve => {
      signal.addEventListener('abort', resolve, { once: true });
      ready.resolve();
    });
    throw Object.assign(Error(), { code: 'stopped' });
  } }, { teamStorage });
  const preset = await f.act({ type: 'savePreset', name: 'Sequential',
    roles: [roster[0], roster[1], { ...roster[1], name: 'Queued' }] });
  const command = { ...f.command, presetId: preset.presets.at(-1).id, revision: preset.revision };
  const pending = f.act(command);
  await ready.promise;
  const { scopeKey, commandId } = command;
  const stop = { type: 'stopReview', scopeKey, commandId };
  const live = (await f.read()).runs[0];
  assert.equal(live.canStop, true);
  assert.ok(live.members.every(m => m.status === 'unknown'));
  const other = createAgentTeamsService({ ...f.config, review: { ...f.review, binding: { ...binding, branchEpoch: 2 } } });
  assert.equal((await other.read(scope)).runs[0].canStop, undefined);
  await assert.rejects(other.act(scope, stop), { code: 'not_found' });
  await assert.rejects(f.act({ ...stop, commandId: crypto.randomUUID() }), { code: 'not_found' });
  await assert.rejects(f.act({ ...stop, scopeKey: 'wrong' }), { code: 'stale_parent' });
  await f.act(stop);
  const row = (await pending).runs[0];
  assert.deepEqual(targets, ['pi', 'codex']);
  assert.deepEqual(row.members.map(m => m.status), ['returned', 'stopped', 'not_sent']);
  await assert.rejects(f.act(stop), { code: 'not_found' });
  assert.equal((await f.act(command)).runs[0].sealed, true);
  assert.equal(targets.length, 2);
});

test('sealed member cleanup retries the exact retained release only and survives a second cleanup failure', async () => {
  const { reviewFixture, receipt, scope } = require('./fixtures/agent-teams.cjs');
  const { createAgentTeamsService } = require('../server/agent-teams/index.js');
  const teamStorage = { revisions: new Map() };
  let attempts = 0, sends = 0;
  const failure = () => Object.assign(Error(), { code: 'cleanup_pending' });
  const f = await reviewFixture({ binding: { instance: 'one' }, dispatch(task, { onCleanup }) {
    sends++;
    if (task.target === 'pi') return receipt(task);
    onCleanup(async () => { if (++attempts === 1) throw failure(); });
    throw failure();
  } }, { teamStorage });
  const run = (await f.act(f.command)).runs[0];
  const memberId = run.members[1].commandId;
  assert.deepEqual(run.cleanup, [memberId]);
  const retry = { type: 'cleanupReview', commandId: run.commandId, scopeKey: f.view.scopeKey, memberId };
  const foreign = createAgentTeamsService({ ...f.config, review: { ...f.review, binding: { instance: 'two' } } });
  await assert.rejects(foreign.act(scope, retry), { code: 'not_found' });
  await assert.rejects(f.act({ ...retry, memberId: 'foreign' }), { code: 'not_found' });
  await assert.rejects(f.act(retry), { code: 'cleanup_pending' });
  assert.deepEqual((await f.read()).runs[0].cleanup, [memberId]);
  const clean = (await f.act(retry)).runs[0];
  assert.equal(clean.cleanup, undefined);
  assert.equal(clean.members[1].cleanupConfirmed, true);
  assert.equal(clean.members[1].status, 'cleanup_pending');
  assert.equal(clean.usage.returned, 2);
  await assert.rejects(f.act(retry), { code: 'not_found' });
  assert.equal(attempts, 2);
  assert.equal(sends, 3);
});

test('a failed seal keeps exact Registry cleanup retryable without disclosing a first answer', async t => {
  const { dispatchFixture } = require('./fixtures/agent-teams.cjs');
  const attempts = [];
  let lock;
  const d = dispatchFixture({ afterClose(target, instanceId) {
    if (target !== 'codex') return;
    attempts.push(instanceId);
    if (attempts.length === 1) {
      fs.writeFileSync(lock, '', { flag: 'wx' });
      throw Error('unconfirmed');
    }
  } });
  t.after(() => d.registry.dispose());
  const f = await reviewFixture({ dispatch: d.dispatch });
  lock = writerLock(stateFile(f.config.dataDir));
  await assert.rejects(f.act(f.command), error => error.code === 'conflict' && error.accepted !== false);
  fs.unlinkSync(lock);
  const [run] = (await f.read()).runs;
  const memberId = run.members[1].commandId;
  assert.equal(run.sealed, false);
  assert.deepEqual(run.cleanup, [memberId]);
  const cmd = { type: 'cleanupReview', commandId: run.commandId, memberId, scopeKey: f.view.scopeKey };
  const before = d.accepted.length;
  const view = await f.act(cmd);
  assert.equal(view.runs[0].members[1].cleanupConfirmed, true);
  assert.equal(view.runs[0].sealed, false);
  assert.equal(view.runs[0].usage, null);
  assert.doesNotMatch(JSON.stringify(view), /A 已通过|B 尚未通过/);
  await assert.rejects(f.act(cmd), { code: 'not_found' });
  assert.equal((await f.act(f.command)).runs[0].sealed, false);
  assert.equal(d.accepted.length, before);
  assert.deepEqual(attempts, [d.accepted.find(r => r.target === 'codex').instanceId, attempts[0]]);
});

test('HTTP bound stop survives an unreadable parent history without replacing completed work', async t => {
  const { teamPlatform } = require('./fixtures/agent-teams.cjs');
  const started = later(), complete = later(), releasing = later(), finish = later();
  let stable = true, failed = false;
  const f = await teamPlatform(undefined, {
    historyAvailable: () => stable,
    async defer(target) {
      if (target !== 'codex') return;
      started.resolve();
      await complete.promise;
    },
    async afterClose(_, target) {
      if (target === 'pi' && !failed) {
        failed = true;
        throw Error('unconfirmed');
      }
      if (target !== 'codex') return;
      releasing.resolve();
      await finish.promise;
    },
  });
  t.after(f.close);
  const { a, request, view } = f;
  const selection = { files: ['checks.txt'] };
  const { digest } = (await request(a, 'material', 'preview', { selection })).result;
  const cmd = { type: 'startReview', revision: view.revision, scopeKey: view.scopeKey, presetId: view.presets[0].id,
    presetVersion: 1, commandId: crypto.randomUUID(), confirm: true, issue: 'All checks passed?',
    material: { selection, digest }, materialDigest: digest };
  stable = false;
  const refused = await request(a, 'teams', 'act', cmd);
  assert.equal(refused.code, 'stale_parent');
  assert.equal(refused.accepted, false);
  assert.equal(f.accepted.length, 0);
  stable = true;
  const pending = request(a, 'teams', 'act', cmd);
  await started.promise;
  stable = false;
  const stop = { type: 'stopReview', scopeKey: view.scopeKey, commandId: cmd.commandId };
  try {
    assert.equal((await request(a, 'teams', 'read', {})).code, 'stale_parent');
    assert.equal((await request(f.b, 'teams', 'act', stop)).ok, false);
    assert.equal((await request(a, 'teams', 'act', { ...stop, scopeKey: 'wrong' })).ok, false);
    assert.equal((await request(a, 'teams', 'act', stop, { body: { branchEpoch: 9 } })).ok, false);
    complete.resolve();
    await releasing.promise;
    const stopped = await request(a, 'teams', 'act', stop);
    assert.deepEqual(stopped.result, { scopeKey: view.scopeKey, commandId: cmd.commandId, stopRequested: true });
  } finally {
    complete.resolve();
    finish.resolve();
    await pending;
  }
  const { result } = await pending;
  const [run] = result.runs;
  const repeat = await request(a, 'teams', 'act', cmd);
  assert.notEqual(repeat.accepted, false);
  assert.equal(run.members[1].status, 'returned');
  assert.equal(f.accepted.filter(r => r.target === 'codex').length, 1);
  assert.equal(run.cleanup.length, 1);
  const cleanup = { ...stop, type: 'cleanupReview', memberId: run.cleanup[0] };
  assert.equal((await request(f.b, 'teams', 'act', cleanup)).ok, false);
  const cleaned = await request(a, 'teams', 'act', cleanup);
  assert.deepEqual(cleaned.result, { scopeKey: view.scopeKey, commandId: cmd.commandId, cleaned: cleanup.memberId });
  assert.equal((await request(a, 'teams', 'act', cleanup)).ok, false);
  stable = true;
  const final = (await request(a, 'teams', 'read')).result.runs[0];
  assert.equal(final.cleanup, undefined);
  assert.ok(final.members.find(m => m.commandId === cleanup.memberId).cleanupConfirmed);
  assert.equal(f.accepted.length, 3);
});

test('review admission rechecks the exact command after a racing material failure and treats unreadable Git as preflight', async () => {
  const f = await reviewFixture();
  const verify = f.review.verify;
  f.review.verify = async () => { throw Object.assign(Error(), { code: 'git_unavailable' }); };
  await assert.rejects(f.act(f.command), { code: 'git_unavailable', accepted: false });
  assert.equal(f.tasks.length, 0);
  f.review.verify = async () => { throw Object.assign(Error(), { code: 'material_unavailable' }); };
  await assert.rejects(f.act(f.command), { code: 'material_unverified', accepted: false });
  const start = later(), finish = later();
  let calls = 0;
  f.review.verify = async ref => {
    if (calls++) return verify(ref);
    start.resolve();
    await finish.promise;
    throw Object.assign(Error(), { code: 'material_changed' });
  };
  const delayed = f.act(f.command);
  await start.promise;
  const accepted = await f.act(f.command);
  finish.resolve();
  assert.equal((await delayed).runs[0].id, accepted.runs[0].id);
  assert.equal(f.tasks.length, 3);
});

test('a retained team cleanup never erases a completed receipt or allows the next shared Codex launch', async t => {
  const { dispatchFixture, roster } = require('./fixtures/agent-teams.cjs');
  let failed = false;
  const d = dispatchFixture({ afterClose(target) {
    if (target === 'codex' && !failed) { failed = true; throw Error('unconfirmed'); }
  } });
  t.after(() => d.registry.dispose());
  const f = await reviewFixture({ dispatch: d.dispatch });
  const updated = await f.act({ type: 'savePreset', name: 'Sequential retry',
    roles: [roster[0], roster[1], { ...roster[1], name: 'Queued' }] });
  const command = { ...f.command, presetId: updated.presets.at(-1).id, revision: updated.revision };
  const run = (await f.act(command)).runs[0];
  assert.deepEqual(run.members.map(m => m.status), ['returned', 'returned', 'not_sent']);
  assert.equal(run.usage.returned, 2);
  const memberId = run.members[1].commandId;
  assert.deepEqual(run.cleanup, [memberId]);
  const { taskReceipt } = await import('../public/agent-task-receipt.js');
  assert.deepEqual(taskReceipt('team', run).retryRoles, []);
  const result = await f.act({ type: 'cleanupReview', scopeKey: f.view.scopeKey, commandId: run.commandId, memberId });
  assert.equal(taskReceipt('team', result.runs[0]).retryRoles[0].name, 'Queued');
  assert.equal(result.runs[0].members[1].cleanupConfirmed, true);
  assert.equal(result.runs[0].members[1].claim, run.members[1].claim);
  assert.equal(d.accepted.length, 2);
});
