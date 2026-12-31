'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { createDispatch } = require('../server/agent-platform/dispatch.js');
const { createPlatformHost } = require('../server/agent-platform/host.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { reviewModels, pinReviewSource, createPiReviewProfile } = require('../server/agents/pi-review-profile.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const reviewModel = reviewModels[process.argv.includes('--grok') ? 1 : 0];
const { installation } = require('../server/agents/pi-interactive-profile.js');
const { createPiInteractive } = require('../server/agents/pi-interactive.js');
const { createRpcBridge } = require('../server/rpc-bridge.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');
const { randomUUID } = require('node:crypto');
const { createCodexInteractive, createCodexProfile } = require('../server/agents/codex-interactive.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

// No environment variable can turn an ordinary offline test into a paid run.
// The explicit live variants use synthetic material in a temporary project.
const live = process.argv.includes('--live-workbuddy');

async function pair(t) {
    assert.equal(process.env.PI_GUI_REVIEW_LIVE, reviewModel.model);
    const model = process.env.PI_GUI_CODEX_LIVE, codexConfig = process.env.PI_GUI_CODEX_CONFIG;
    if (process.argv.includes('--grok')) assert.equal(model, reviewModel.modelId);
    assert.ok(MAGPIE_MODELS.includes(model) && path.isAbsolute(codexConfig));
    let owner, launches = 0;
    const f = await fixture({ compose({ registry, roots, dataDir, projectDirectory }) {
      owner = createRuntimeRegistry({ dataDir });
      registry.reserveExternal = owner.reserveExternal;
      const qualification = createChatAgentHost({ dataDir, projectDirectory, protectedRoots: () => roots,
        reviewModel: reviewModel.model, codexConfig,
        modelsFile: path.join(os.homedir(), '.pi', 'agent', 'models.json') },
      { pi: { reviewModels, pinReviewSource, installation, createPiReviewProfile }, createStorePermissions, createCodexProfile });
      return { qualification, drivers: {
        pi(opts) { launches++; return createPiInteractive(opts, { createRpcBridge, createPiSupervisor, launchOwnedProcess }); },
        codex(opts) { launches++; return createCodexInteractive(opts); },
      } };
    } });
    t.after(async () => { await f.close(); await owner.dispose(); });
    const invoke = async (method, params = {}, area = 'delegations') => {
      const response = await f.request(f.a, area, method, params);
      assert.ok(response.ok, response.code);
      return response.result;
    };
    const file = path.join(f.a.workspace.cwd, 'notice.txt'), sample = 'The test label is INDIGO.';
    fs.writeFileSync(file, sample);
    const { profiles } = await invoke('profiles');
    assert.deepEqual(profiles.filter(p => p.available).map(p => p.id), ['pi', 'codex']);
    const selection = { files: ['notice.txt'] };
    const { digest } = await invoke('preview', { selection }, 'material');
    const material = { selection, digest };
    return { material, invoke, file, sample, owner, piModel: reviewModel.model, launches: () => launches, f, model };
}

if (process.argv.includes('--live-pilot')) test('small paired review pilot on synthetic claims', async t => {
  const { runPilot } = require('./fixtures/agent-review-pilot.cjs');
  await runPilot(t, await pair(t));
});

if (process.argv.includes('--live-integration')) test('real independent proposals reach private Git copies, never the source', async t => {
  const { invoke, owner, launches, f, model } = await pair(t);
  const { fixture: gitFixture, digest } = require('./agent-integration-manual.cjs');
  const { cwd, files, write } = await gitFixture(f.a.workspace.cwd);
  const name = files[0];
  write(name, 'alpha\nbeta\ngamma');
  const before = digest(cwd);
  const integration = (method, params) => invoke(method, params, 'integration');
  const { baselineId } = await integration('inspect', { files });
  let v = await integration('prepare', { files, baselineId, confirm: true });
  const key = () => ({ id: v.id, revision: v.revision });
  const selection = { files: [name] };
  const material = await invoke('preview', { selection }, 'material');
  assert.equal(material.truncated, false);
  assert.deepEqual(material.excluded, []);
  assert.equal(material.included.length, 1);
  const revise = word => 'Return only the complete revised three-line file. Uppercase only the word ' +
    word + '. No fences, no explanation. Do not use tools.';
  const cmd = { type: 'delegate', commandId: 'p4-' + v.id + '-0', material: { selection, digest: material.digest },
    members: [{ target: 'pi', model: reviewModel.model, prompt: revise('alpha') },
      { target: 'codex', model, prompt: revise('gamma') }] };
  const { item } = await invoke('act', cmd);
  assert.equal(item.status, 'completed', item.members.map(m => m.reason).join(','));
  assert.ok((await invoke('act', cmd)).replayed);
  const row = (await invoke('read')).items.find(r => r.id === item.id);
  assert.equal(row.materialDigest, material.digest);
  assert.equal(row.receipt.state, 'pending');
  assert.equal(new Set(row.members.map(m => m.threadId)).size, 2);
  // Simulate the two separate user saves, only after checking exact synthetic answers.
  for (const [i, side] of ['left', 'right'].entries()) {
    const member = row.members[i];
    assert.equal(member.target, cmd.members[i].target);
    assert.ok(member.turnId && member.threadId);
    const text = member.text.replace(/\r\n/g, '\n');
    assert.ok(text === ['ALPHA\nbeta\ngamma', 'alpha\nbeta\nGAMMA'][i], 'unexpected proposal');
    v = await integration('save', { ...key(), side, index: 0, text, confirm: true });
  }
  v = await integration('preview', { ...key(), comparisonId: v.comparisonId, confirm: true });
  const check = await integration('retest', { ...key(), candidateId: v.candidate.candidateId });
  assert.equal(check.retested, true);
  assert.equal(check.candidate.files[0].text, 'ALPHA\nbeta\nGAMMA');
  assert.equal(check.projectTests, 'not_run');
  assert.equal(check.appliedToSource, false);
  assert.equal(digest(cwd), before);
  assert.equal(launches(), 2);
  assert.equal(owner.liveCount(), 0);
  assert.deepEqual(f.actions, []);
  t.diagnostic('two native proposals, two explicit private saves, combined bytes verified, source unchanged, leases=0');
});

if (process.argv.includes('--live-teams')) test('real blind review, Pi and two Codex threads', async t => {
  const { material, invoke, file, sample, owner, launches, f } = await pair(t);
  const act = cmd => invoke('act', cmd, 'teams');
  const roles = ['Reader', 'Fact checker', 'Reviewer'].map((name, index) => ({
    name, duty: 'Compare the provided test label with the claim.', output: 'Quote the exact line.',
    profile: index === 0 ? 'pi' : 'codex', model: index === 0 ? reviewModel.model : process.argv.includes('--grok') ? reviewModel.modelId : MAGPIE_MODELS[index - 1],
    thinking: 'default', toolLimit: 0,
  }));
  const view = await act({ type: 'savePreset', revision: 0, name: 'Three checks', roles });
  const cmd = { type: 'startReview', revision: view.revision, scopeKey: view.scopeKey, presetId: view.presets[0].id,
    presetVersion: 1, commandId: randomUUID(), confirm: true, issue: 'The test label is INDIGO.',
    material, materialDigest: material.digest };
  const [run] = (await act(cmd)).runs;
  assert.ok(run.sealed);
  assert.equal(run.usage.returned, 3, run.members.map(m => m.status).join(','));
  assert.ok(run.members.every(m => m.verdict === 'supports' && m.evidenceRef === 'M1:L1'));
  assert.equal(new Set(run.members.map(m => m.source.threadRef)).size, 3);
  assert.ok((await act(cmd)).runs[0].sealed);
  assert.equal(launches(), 3);
  assert.equal(owner.liveCount(), 0);
  assert.deepEqual(f.actions, []);
  assert.equal(fs.readFileSync(file, 'utf8'), sample);
  t.diagnostic('independent native threads=3, citations=3, replay launches=0, leases=0');
});

if (process.argv.includes('--live-pair')) test('real Pi and Codex review the same material with one separate Codex follow-up', async t => {
    const { material, invoke, file, sample, owner, launches, f, model } = await pair(t);
    const { digest } = material;
    const prompt = 'Read the last sentence of notice.txt. Extract the value after "The test label is " and before the period. ' +
      'For a later turn only, remember a separate password JASMINE. Do not output that password now. ' +
      'This turn: return exactly the six-letter file value, in uppercase, with no punctuation or formatting.';
    const batch = { type: 'delegate', commandId: randomUUID(), material, members: [
      { target: 'pi', prompt, model: reviewModel.model }, { target: 'codex', prompt, model },
    ] };
    const first = await invoke('act', batch);
    assert.equal(first.item.status, 'completed', first.item.members.map(m => m.reason).join(','));
    assert.ok((await invoke('act', batch)).replayed);
    const [row] = (await invoke('read')).items;
    t.diagnostic(JSON.stringify({ receipt: row.receipt.state, sameDigest: row.materialDigest === digest,
      exact: row.members.map(m => m.text.trim() === 'INDIGO'),
      containsLabel: row.members.map(m => m.text.includes('INDIGO')),
      usedMemoryWord: row.members.map(m => m.text.includes('JASMINE')) }));
    assert.ok(row.materialDigest === digest && row.members.length === 2 &&
      row.members.every(m => m.text.trim() === 'INDIGO') && row.receipt.state === 'pending');
    assert.equal(launches(), 2);
    const child = row.members.find(m => m.target === 'codex');
    const follow = { type: 'followup', id: child.id, material, commandId: randomUUID(),
      prompt: 'Reply only with the uppercase word I asked you to remember for later. Do not repeat the file value.' };
    const next = await invoke('act', follow);
    assert.equal(next.item.status, 'completed', next.item.members[0].reason);
    assert.ok((await invoke('act', follow)).replayed);
    const result = (await invoke('read')).items.find(i => i.id === next.item.id);
    assert.ok(result.members[0].threadId === child.threadId && result.members[0].text.trim() === 'JASMINE');
    assert.equal(launches(), 3);
    assert.equal(owner.liveCount(), 0);
    assert.deepEqual(f.actions, []);
    assert.equal(fs.readFileSync(file, 'utf8'), sample);
    t.diagnostic('two real recipients, one independent follow-up, no parent command or replay launch, leases=0');
  });

function cleanupFixture(close) {
  const base = testTemp('pi-dispatch-cleanup-'), root = path.join(base, 'profile');
  const modelsFile = path.join(base, 'models.json');
  fs.mkdirSync(root, { mode: 0o700 });
  fs.writeFileSync(modelsFile, JSON.stringify({ providers: { magpie: {
    baseUrl: 'http://127.0.0.1:3425/v1', api: 'openai-completions', apiKey: 'fixture-only',
    models: [{ id: reviewModel.modelId }] } } }));
  const profile = createPiReviewProfile({ ...reviewModel, root, modelsFile, materialDigest: 'b'.repeat(64),
    qualify: () => true });
  const task = { id: 'fixture', target: 'pi', model: profile.model, prompt: 'check',
    material: { text: 'fixture', digest: profile.materialDigest } };
  const registry = createRuntimeRegistry({ dataDir: base });
  const dispatch = createDispatch({ registry, profileFor: () => profile, current: () => true, verifyRoot() {},
    drivers: { pi: ({ instanceId, cwd }) => ({ probe: async () => ({ available: false }),
      close: () => close({ instanceId, cwd }) }) } });
  return { registry, root, cwd: profile.cwd, run: () => dispatch({}, task, { signal: new AbortController().signal }) };
}

const stopped = ({ instanceId }) => ({ instanceId, cleanup: 'confirmed', exited: true });
test('Pi cleanup removes the original cwd under lease and preserves the dispatch error', async t => {
  const { registry, root, cwd, run } = cleanupFixture(stopped);
  const remove = fs.rmdirSync;
  let occupied;
  t.mock.method(fs, 'rmdirSync', (dir, ...args) => {
    if (dir === cwd) occupied = registry.inUseOverlapping(cwd);
    return remove(dir, ...args);
  });
  await assert.rejects(run(), { code: 'target_unavailable' });
  assert.equal(occupied, true);
  assert.equal(registry.liveCount(), 0);
  assert.equal(fs.existsSync(root), false);
  await registry.dispose();
});

test('Pi cleanup retains the slot until the original profile can remove its residual cwd', async () => {
  let closes = 0;
  const { registry, root, cwd, run } = cleanupFixture(token => {
    closes++;
    fs.writeFileSync(path.join(token.cwd, 'residual'), 'fixture');
    return stopped(token);
  });
  await assert.rejects(run(), { code: 'cleanup_pending' });
  assert.equal(registry.liveCount(), 1);
  assert.equal(registry.inUseOverlapping(cwd), true);
  assert.equal(registry.overlapSummary(cwd).cleaning, 1);
  await assert.rejects(registry.reserveExternal({ id: 'replacement', cwd, cleanup: stopped }),
    { code: 'workspace_in_use' });
  await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
  assert.equal(fs.readFileSync(path.join(cwd, 'residual'), 'utf8'), 'fixture');
  fs.unlinkSync(path.join(cwd, 'residual'));
  await registry.closeAll();
  assert.equal(closes, 1);
  assert.equal(fs.existsSync(root), false);
  assert.equal(registry.liveCount(), 0);
  await registry.dispose();
});

test('Pi cleanup requires the original stop receipt and directory before disposal', async () => {
  let receipt = () => stopped({ instanceId: 'foreign' });
  const { registry, root, cwd, run } = cleanupFixture(token => receipt(token));
  await assert.rejects(run(), { code: 'cleanup_pending' });
  for (const bad of [{ cleanup: 'unknown' }, { exited: false }, { temporaryRemoved: false }]) {
    receipt = token => ({ ...stopped(token), ...bad });
    await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
    assert.ok(fs.existsSync(path.join(root, 'home', 'models.json')));
  }
  receipt = stopped;
  const original = root + '-original';
  fs.renameSync(cwd, original);
  await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
  fs.mkdirSync(cwd);
  await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
  assert.ok(fs.existsSync(cwd));
  assert.equal(registry.liveCount(), 1);
  fs.rmdirSync(cwd);
  fs.renameSync(original, cwd);
  await registry.dispose();
  assert.equal(fs.existsSync(root), false);
  assert.equal(registry.liveCount(), 0);
});

test('Pi cleanup can retry a root removal failure after removing its own cwd', async t => {
  const { registry, root, cwd, run } = cleanupFixture(stopped);
  const remove = fs.rmdirSync;
  const fault = t.mock.method(fs, 'rmdirSync', (dir, ...args) => {
    if (dir === root) throw Error('fixture root busy');
    return remove(dir, ...args);
  });
  await assert.rejects(run(), { code: 'cleanup_pending' });
  fault.mock.restore();
  assert.equal(fs.existsSync(cwd), false);
  assert.equal(registry.liveCount(), 1);
  fs.mkdirSync(cwd);
  await assert.rejects(registry.closeAll(), { code: 'cleanup_pending' });
  fs.rmdirSync(cwd);
  await registry.closeAll();
  assert.equal(fs.existsSync(root), false);
  assert.equal(registry.liveCount(), 0);
  await registry.dispose();
});

test(live ? 'live WorkBuddy DS review through platform HTTP' : 'project-bound Pi review and return through platform HTTP', async t => {
  let registryOwner, startup, calls = 0, deliveries = 0, launches = 0, root;
  if (live) assert.equal(process.env.PI_GUI_REVIEW_LIVE, reviewModel.model);
  const f = await fixture({ compose({ registry, roots, dataDir, projectDirectory }) {
    const temp = fs.realpathSync.native(os.tmpdir());
    const modelsFile = path.join(live ? path.join(os.homedir(), '.pi', 'agent') : dataDir, 'models.json');
    if (!live) fs.writeFileSync(modelsFile, JSON.stringify({ providers: { magpie: {
      baseUrl: 'http://127.0.0.1:3425/v1', api: 'openai-completions', apiKey: 'synthetic-' + randomUUID(),
      models: [{ id: reviewModel.modelId }] } } }));
    const pi = { ...reviewModel, pinReviewSource, installation: live ? installation : () => ({ identity: 'fixture' }),
      createPiReviewProfile(options) {
        calls++;
        root = options.root;
        assert.equal(path.dirname(root), temp);
        return createPiReviewProfile(options);
      } };
    const options = { dataDir, protectedRoots: () => roots, projectDirectory, reviewProject: roots[0],
      reviewModel: pi.model, modelsFile };
    const make = opts => createPlatformHost(opts, { pi, createStorePermissions });
    const qualification = make(options);
    startup = { make, options, pi, projectDirectory };
    registryOwner = createRuntimeRegistry({ dataDir });
    registry.reserveExternal = registryOwner.reserveExternal;
    registry.command = async (owner, cmd, opts) => {
      deliveries++;
      assert.ok(opts.requestConnected() && opts.confirmPrompt);
      assert.equal(owner.conversationId, f.a.conversationId);
      assert.equal(cmd.type, 'prompt');
      assert.equal(JSON.parse(cmd.message).members[0].text.trim(), 'ORCHID');
      return { ok: true, disposition: 'started' };
    };
    return { qualification, drivers: { codex: assert.fail, pi(opts) {
      launches++;
      if (live) return createPiInteractive(opts, { createRpcBridge, createPiSupervisor, launchOwnedProcess });
      const threadId = randomUUID(), turnId = randomUUID();
      return { probe: async () => ({ available: true, models: [{ id: pi.model }] }),
        start: async () => ({ model: pi.model, threadId }),
        async turn({ text }) {
          assert.ok(text.includes('ORCHID') && !text.includes('NEVER_SENT'));
          opts.onEvent({ type: 'accepted', instanceId: opts.instanceId, source: 'pi', threadId, turnId });
          return { status: 'completed', turnId, text: 'ORCHID' };
        },
        close: async () => ({ instanceId: opts.instanceId, cleanup: 'confirmed', exited: true }) };
    } } };
  } });
  t.after(async () => { await f.close(); await registryOwner.dispose(); });
  const { request, a, b, classic } = f;
  const profiles = async entry => (await request(entry, 'delegations', 'profiles')).result.profiles.map(p => p.available);
  for (const entry of [b, classic]) assert.deepEqual(await profiles(entry), [false, false]);
  assert.deepEqual(await profiles(a), [true, false]);
  assert.equal(calls, 0);
  const { make, options, pi, projectDirectory } = startup;
  const scope = { ...a, ...a.workspace };
  for (const extra of [{ reviewModel: 'other' }, { reviewProject: null }, { reviewProject: 'relative' }])
    assert.equal(make({ ...options, ...extra }).delegation(scope), false);
  if (!live) {
    const automatic = createChatAgentHost({ ...options, reviewProject: undefined, reviewModel: undefined },
      { pi: { ...pi, reviewModels, pinReviewSource(_, id) { return () => id === 'grok/grok-4.7'; } }, createStorePermissions });
    assert.deepEqual(automatic.profiles(scope)[0].models.map(m => m.id), ['magpie/grok/grok-4.7']);
    assert.equal(calls, 0);
    const fail = code => () => { throw Object.assign(Error('private fixture details'), { code }); };
    const scoped = { ...scope, workspace: projectDirectory(a.workspace.cwd) };
    const other = { ...b, ...b.workspace, workspace: projectDirectory(b.workspace.cwd) };
    for (const [override, reason] of [
      ...['not_installed', 'unsupported_platform', 'version_mismatch'].map(code =>
        [{ installation: fail(code) }, code]),
      [{ installation: fail('private fixture code') }, 'pi_installation_unverified'],
      [{ pinReviewSource: fail('private fixture code') }, 'pi_gateway_unverified'],
    ]) {
      const q = createPlatformHost(options, { pi: { ...pi, ...override }, createStorePermissions });
      assert.deepEqual(q.profiles(scoped)[0], { id: 'pi', name: 'Pi', available: false, models: [], reason });
      assert.equal(q.profiles(other)[0].reason, 'qualification_required');
      assert.equal(q.profiles({ ...scoped, conversationId: null })[0].reason, 'qualification_required');
      assert.equal(q.reviewParent(scoped.workspace), false);
      assert.equal(q.delegation(scoped), false);
      assert.equal(q.review(scoped, 'pi', {}), null);
    }
  }
  const cwd = a.workspace.cwd, file = path.join(cwd, 'notice.txt');
  const sample = 'The sample color label is ORCHID.';
  fs.writeFileSync(file, sample);
  fs.writeFileSync(path.join(cwd, 'unselected.txt'), 'NEVER_SENT');
  const selection = { files: ['notice.txt'] };
  const { result } = await request(a, 'material', 'preview', { selection });
  const cmd = { type: 'delegate', commandId: randomUUID(), target: 'pi', model: reviewModel.model,
    prompt: 'Return only the sample color label in the material. Do not include punctuation.',
    material: { selection, digest: result.digest } };
  const act = params => request(a, 'delegations', 'act', params);
  const reply = await act(cmd);
  assert.equal(reply.ok, true, reply.code);
  const item = reply.result.item;
  assert.equal(item.status, 'completed', item.members[0].reason);
  assert.equal(registryOwner.snapshot().liveCount, 0);
  assert.equal(fs.existsSync(root), false);
  assert.equal((await act(cmd)).result.replayed, true);
  assert.equal(launches, 1);
  assert.equal(calls, 1);
  const [row] = (await request(a, 'delegations', 'read')).result.items;
  assert.ok(row.members[0].text.trim() === 'ORCHID');
  assert.equal(deliveries, 0);
  const back = { type: 'deliver', id: row.id, revision: row.revision, commandId: randomUUID(), mode: 'manual' };
  assert.equal((await act(back)).result.item.receipt.state, 'accepted');
  assert.equal((await act({ ...back, commandId: randomUUID() })).result.replayed, true);
  assert.equal(deliveries, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), sample);
  assert.equal(fs.readFileSync(path.join(cwd, 'unselected.txt'), 'utf8'), 'NEVER_SENT');
  if (!live) {
    fs.appendFileSync(options.modelsFile, ' ');
    assert.deepEqual(await profiles(a), [false, false]);
    assert.equal((await request(a, 'delegations', 'profiles')).result.profiles[0].reason, 'pi_gateway_unverified');
    assert.equal((await request(b, 'delegations', 'profiles')).result.profiles[0].reason, 'qualification_required');
    assert.equal((await act({ ...cmd, commandId: randomUUID() })).code, 'qualification_required');
  }
  t.diagnostic('one child, duplicate suppressed, lease released, private root removed, one simulated parent receipt');
});
