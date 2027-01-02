'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { createAgentRegistry } = require('../server/agents/index.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { takeExternalSettings } = require('../server/agent-platform/external.js');
const { selectionFor, workbenchCatalog } = require('../server/agent-platform/catalog.js');
const { cliEvents, createAdapterInteractive } = require('../server/agents/interactive-adapter.js');
const { hash } = require('../server/agents/pi-interactive-scope.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');
const { resolveEntry } = require('../server/agents/cli.js');
const { createExternalProfile } = require('../server/agents/external-profile.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

const packages = { claude: ['@anthropic-ai/claude-code', '2.1.142'], gemini: ['@google/gemini-cli', '0.74.1'],
  opencode: ['opencode-ai', '1.15.11'] };
const model = id => id === 'opencode' ? 'openai/shared' : 'shared';
const ids = Object.keys(packages);
const createStorePermissions = () => ({ check: () => true });
function setup(options = {}, change = () => {}) {
  const base = testTemp('pi-cli-host-');
  const cwd = path.join(base, 'project'), dataDir = path.join(base, 'data');
  fs.mkdirSync(cwd);
  fs.mkdirSync(dataDir);
  const workspace = { projectId: 'one', workspaceId: 'project-one', workspaceEpoch: 'epoch', cwd };
  const scope = { ...workspace, workspace, conversationId: 'parent', owner: { conversationId: 'parent', sessionId: 'session' } };
  const env = { PREFIX: base };
  const paths = {};
  for (const [id, [name, version]] of Object.entries(packages)) {
    const dir = path.join(base, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [id]: 'agent.cjs' } }));
    paths[id] = path.join(dir, 'agent.cjs');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'agent-cli.cjs'), paths[id]);
    env['PI_GUI_' + id.toUpperCase() + '_MODELS'] = model(id);
    env['PI_GUI_' + id.toUpperCase() + '_API_KEY'] = 'offline-' + id;
  }
  change(env, paths);
  const registry = createAgentRegistry({ env, externalRuntime: { supervisorFactory: createPiSupervisor, launchOwnedProcess } });
  const externalSettings = takeExternalSettings(env);
  assert(!Object.keys(env).some(key => key.endsWith('_API_KEY')));
  const host = createChatAgentHost({ dataDir, protectedRoots: () => [cwd], projectDirectory: () => workspace, ...options },
    { registry, externalSettings, resolveEntry, createExternalProfile, createStorePermissions,
      pi: { reviewModels: [], pinReviewSource: assert.fail } });
  return { host, scope, paths, registry };
}

test('native catalog uses CLI defaults without dedicated credentials while isolated reviews retain their qualification', () => {
  const { host, scope, paths } = setup({}, env => {
    delete env.PI_GUI_GEMINI_API_KEY;
    env.PI_GUI_CLAUDE_MODELS = 'a,a';
  });
  const catalog = workbenchCatalog({}, null, true, host.externalCatalog(scope));
  assert.deepEqual(catalog.models.filter(m => m.id === 'native/default').map(m => m.agent), ids);
  assert(catalog.models.every(m => m.permission === 'full' && m.tools.includes('*')));
  assert(catalog.agents.every(a => !ids.includes(a.id) || a.available));
  const isolated = workbenchCatalog({}, null, true, host.externalCatalog(scope, false));
  assert.deepEqual(isolated.models.map(m => m.agent), ['opencode']);
  assert.equal(isolated.agents.find(a => a.id === 'gemini').reason, 'login_required');
  assert.equal(isolated.agents.find(a => a.id === 'claude').reason, 'qualification_required');
  const native = host.externalProfile(scope, selectionFor('gemini', 'native/default', 'full'), hash('native'));
  assert.equal(native.cwd, scope.cwd);
  assert.equal(native.fullAccess, true);
  assert(native.dispose().workspacePreserved);
  assert(!JSON.stringify(catalog).includes('offline-'));
  assert.equal(host.externalEnabled(scope, 'opencode', 'other'), false);
  assert.equal(host.externalEnabled({ ...scope, workspaceEpoch: 'other' }, 'opencode'), false);
  assert.equal(host.externalProfile(scope, { agent: 'opencode', model: 'other' }, hash('a')), null);
  assert.equal(host.externalEnabled(scope, 'opencode'), true);
  fs.appendFileSync(paths.opencode, '\n');
  assert.equal(host.externalEnabled(scope, 'opencode'), false);
  assert.equal(setup({ disabled: true }).host.externalDrivers, undefined);
});

test('native external catalogs admit configured gateway IDs without granting them to isolated reviews', () => {
  const nativeModels = [...MAGPIE_MODELS, 'magpie/workbuddy/deepseek-v4.1-flash'];
  const { host, scope } = setup({}, env => {
    for (const id of ids) env['PI_GUI_' + id.toUpperCase() + '_MODELS'] = [...nativeModels, model(id)].join(',');
  });
  const native = workbenchCatalog({}, null, true, host.externalCatalog(scope));
  const isolated = workbenchCatalog({}, null, true, host.externalCatalog(scope, false));
  for (const id of ids) {
    assert.deepEqual(native.models.filter(row => row.agent === id).map(row => row.id),
      ['native/default', ...nativeModels, model(id)]);
    assert.deepEqual(isolated.models.filter(row => row.agent === id).map(row => row.id), [model(id)]);
    for (const name of nativeModels) {
      const selected = selectionFor(id, name, 'full');
      assert.equal(selected.provider, id);
      assert.equal(host.externalEnabled(scope, id, name, true), true);
      assert.equal(host.externalEnabled(scope, id, name), false);
      assert.throws(() => selectionFor(id, name), { code: 'invalid_request' });
      assert.equal(host.externalProfile(scope, { agent: id, model: name }, hash('review')), null);
    }
    const profile = host.externalProfile(scope, selectionFor(id, nativeModels[0], 'full'), hash('native'));
    assert.equal(profile.cwd, scope.cwd);
    assert.equal(profile.dispose().workspacePreserved, true);
  }
});

for (const id of ids) test(id + ' runs through its registered CLI, consumes a single claim and closes its own process tree', async t => {
  const { host, scope, registry } = setup();
  const selection = selectionFor(id, model(id));
  const text = 'test 你好';
  const profile = host.externalProfile(scope, selection, hash(text));
  assert(profile);
  const actions = [], events = [];
  const options = { cwd: profile.cwd, instanceId: 'instance', onEvent: e => events.push(e),
    profile: profile.claim({ authorize(proof) { actions.push(proof); return true; } }) };
  const create = registry.get(id).createInteractive;
  assert.throws(() => create({ ...options, profile: { identity: profile.identity, qualified: true } }), { code: 'qualification_required' });
  const driver = create(options);
  t.after(async () => { await driver.close(); profile.dispose(); });
  assert.throws(() => create(options), { code: 'qualification_required' });
  assert.deepEqual((await driver.probe()).models, [{ id: model(id), name: model(id) }]);
  await assert.rejects(driver.start({ model: model(id), threadId: 'native' }), { code: 'thread_mismatch' });
  await assert.rejects(driver.start({ model: 'other' }), { code: 'model_unavailable' });
  const started = await driver.start({ model: model(id) });
  await assert.rejects(driver.turn({ text: '/command' }), { code: 'invalid_input' });
  if (id === 'gemini') await assert.rejects(driver.turn({ text: 'please @file' }), { code: 'permission_denied' });
  const answer = await driver.turn({ text });
  assert.equal(answer.status, 'completed');
  assert.equal(answer.text, id + ' 你好🌿\ndone');
  assert.deepEqual(events.map(e => e.type), ['accepted', 'delta', ...(id === 'gemini' ? ['delta'] : []), 'terminal']);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), answer.text);
  assert(events.every((e, i) => e.source === id && e.seq === i + 1 && e.instanceId === options.instanceId &&
    e.scope === 'dedicated' && e.threadId === started.threadId && e.turnId === answer.turnId));
  assert.equal(actions.at(-1).inputDigest, hash(text));
  assert(!/PRIVATE|offline-/.test(JSON.stringify(events)));
  await assert.rejects(driver.turn({ text }), { code: 'turn_consumed' });
  const receipt = await driver.close();
  assert.deepEqual(receipt, { instanceId: options.instanceId, cleanup: 'confirmed', exited: true });
  assert.deepEqual(await driver.close(), receipt);
  assert.equal((await driver.probe()).reason, 'closed');
  assert(profile.dispose().temporaryRemoved);
  assert(!fs.existsSync(path.dirname(profile.cwd)));
});

for (const text of ['failure', 'cancel', 'no-receipt', 'tool']) test('Gemini CLI outcome ' + text, async t => {
  const { host, scope } = setup();
  const profile = host.externalProfile(scope, selectionFor('gemini', model('gemini')), hash(text));
  const events = [];
  let interrupt;
  const driver = host.externalDrivers.gemini({ instanceId: 'test', cwd: profile.cwd,
    profile: profile.claim({ authorize: () => true }),
    onEvent(event) {
      events.push(event);
      if (text === 'cancel' && event.type === 'accepted') interrupt = driver.interrupt();
    } });
  t.after(async () => { await driver.close(); profile.dispose(); });
  await driver.start({ model: profile.model });
  const pending = driver.turn({ text });
  if (text === 'failure' || text === 'cancel') {
    const result = await pending;
    assert.equal(result.status, text === 'failure' ? 'failed' : 'interrupted');
    if (interrupt) assert.deepEqual(await interrupt, { status: result.status, turnId: result.turnId });
    assert.equal(result.text, '');
    assert.equal(events.at(-1).status, result.status);
  } else {
    await assert.rejects(pending, { acceptance: 'unknown' });
    assert(!events.some(e => e.type === 'terminal'));
  }
  assert(!JSON.stringify(events).includes('PRIVATE'));
  assert.equal((await driver.close()).cleanup, 'confirmed');
});

test('explicit native models use the installed CLI without granting a dedicated reviewer qualification', () => {
  const { host, scope } = setup({});
  for (const agent of ids) {
    const id = 'custom/provider:model';
    const effort = agent === 'claude' ? 'max' : 'default';
    const profile = host.externalProfile(scope, selectionFor(agent, id, 'full', effort), hash('native'));
    assert.equal(profile.fullAccess, true);
    assert.equal(profile.model, id);
    assert.equal(profile.cwd, scope.cwd);
    if (agent === 'claude') {
      const { consumeExternalProfile, cliLaunch } = require('../server/agents/external-profile.js');
      const owner = consumeExternalProfile(agent, profile.claim({ authorize: () => true }), scope.cwd);
      const { args } = cliLaunch(owner);
      assert.deepEqual(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2), ['--effort', 'max']);
      assert.equal(args[args.indexOf('--model') + 1], id);
      assert.ok(args.includes('--dangerously-skip-permissions'));
    }
    assert(profile.dispose().workspacePreserved);
    assert.equal(host.externalProfile(scope, selectionFor(agent, id), hash('dedicated')), null);
    host.confirmExternal(scope, selectionFor(agent, model(agent), 'full'));
    assert.equal(host.profiles(scope).some(item => item.id === agent), false);
    host.confirmExternal(scope, selectionFor(agent, model(agent)));
    assert.equal(host.profiles(scope).some(item => item.id === agent), true);
  }
});

test('native Claude aliases honor configured IDs, with all later events bound to the initial model', () => {
  const init = { type: 'system', subtype: 'init', session_id: 'a', model: 'anthropic.custom', tools: ['Read'], claude_code_version: '2.1.20' };
  const cli = cliEvents('claude', 'sonnet', () => {}, null, { fullAccess: true });
  cli.line(JSON.stringify(init));
  const frame = { type: 'assistant', session_id: 'a', message: { model: init.model, content: [] } };
  cli.line(JSON.stringify(frame));
  frame.message.model = 'different';
  assert.throws(() => cli.line(JSON.stringify(frame)), { code: 'binding_mismatch' });
  for (const [model, fullAccess] of [['other', true], ['sonnet', false]]) {
    const explicit = cliEvents('claude', model, () => {}, null, { fullAccess });
    assert.throws(() => explicit.line(JSON.stringify({ ...init, tools: [] })), { code: 'binding_mismatch' });
  }
});

test('CLI protocol rejects a different model, duplicate terminals, missing final results and oversize replies', () => {
  const cli = cliEvents('gemini', 'shared', () => {});
  const line = obj => cli.line(JSON.stringify(obj));
  const init = { type: 'init', session_id: 's', model: 'shared' };
  assert.throws(() => line({ ...init, model: 'other' }));
  line(init);
  line({ type: 'message', role: 'user' });
  const delta = { type: 'message', role: 'assistant', content: 'A', delta: true };
  assert.throws(() => line({ ...delta, content: '答'.repeat(12000) }));
  line(delta);
  assert.throws(() => cli.finish(0, false));
  const result = { type: 'result', status: 'success' };
  line(result);
  assert.throws(() => line(result));
});

test('ordinary project HTTP, real Registry and CLI handle same-model handoff, replay, role invitation and cleanup', async t => {
  let runtime;
  const f = await fixture({ compose({ dataDir, projectDirectory, roots, registry }) {
    runtime = createRuntimeRegistry({ dataDir });
    const { host } = setup({ dataDir, projectDirectory, protectedRoots: () => roots });
    return { registry: { ...registry, reserveExternal: runtime.reserveExternal }, qualification: host,
      createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }) };
  } });
  t.after(async () => { await runtime.dispose(); await f.close(); });
  const request = async (area, method, params) => {
    const response = await f.request(f.a, area, method, params);
    assert.equal(response.ok, true, area + '.' + method + ' ' + response.code);
    return response.result;
  };
  const chat = (method, params) => request('conversations', method, params);
  const { catalog } = await chat('probe');
  assert.deepEqual(catalog.models.filter(m => m.id !== 'native/default').map(m => m.agent), ids);
  assert.deepEqual(catalog.models.filter(m => m.id === 'native/default').map(m => m.agent), ids);
  assert(catalog.models.every(m => m.verified === false));
  assert(!(await request('delegations', 'profiles')).profiles.some(p => p.available));
  const before = await request('profiles', 'read');
  assert(!before.drivers.some(d => d.status === 'qualified'));
  let row;
  const commands = [];
  for (const id of ['claude', 'gemini', 'opencode', 'claude']) {
    const params = { prompt: 'hello', model: model(id), selection: selectionFor(id, model(id)), id: row?.id, revision: row?.revision ?? 0 };
    const handoff = row && (await chat('prepareHandoff', { ...params, policy: 'auto' })).proof;
    const command = { ...params, commandId: randomUUID(), confirm: true, handoff };
    commands.push(command);
    row = await chat('submit', command);
    assert.equal(row.cleanupPending, false);
    assert.equal(row.turns.at(-1).execution.agent, id);
    assert.equal(row.turns.at(-1).execution.context, 'fresh');
    assert.equal(row.turns.at(-1).text, id + ' 你好🌿\n' + (commands.length === 1 ? 'done' : 'with history'));
  }
  const rejected = { prompt: 'check @file', model: 'shared', selection: selectionFor('gemini', 'shared'),
    id: row.id, revision: row.revision };
  const proof = (await chat('prepareHandoff', { ...rejected, policy: 'auto' })).proof;
  const denied = await f.request(f.a, 'conversations', 'submit', { ...rejected, handoff: proof, confirm: true, commandId: randomUUID() });
  assert.equal(denied.code, 'permission_denied');
  const [summary] = (await chat('read')).items;
  assert.equal(summary.execution.agent, 'gemini');
  assert.equal(summary.lastExecution.agent, 'claude');
  assert.equal(summary.status, 'idle');
  assert((await chat('probe')).catalog.models.filter(m => m.id !== 'native/default').every(m => m.verified === true));
  assert(!(await f.request(f.b, 'delegations', 'profiles')).result.profiles.some(p => p.available));
  const replay = await chat('submit', commands[0]);
  assert.equal(replay.revision, 1);
  assert.equal(replay.execution.agent, 'claude');
  assert.equal((await chat('read', { id: row.id })).turns.length, 4);
  const profiles = (await request('delegations', 'profiles')).profiles;
  assert.deepEqual(profiles.filter(p => p.available).map(p => p.id), ids);
  const profile = { id: '', name: 'Review', duty: 'Read only', executor: { agent: 'gemini', model: 'shared' } };
  const saved = await request('profiles', 'save', { profile, revision: 0 });
  assert.deepEqual(saved.issues, []);
  const { branch } = await request('delegations', 'invitees');
  const selection = { files: ['notice.txt'] };
  const { digest } = await request('material', 'preview', { selection });
  const result = await request('delegations', 'act', { type: 'invite', commandId: randomUUID(), task: 'review', branch,
    roles: [{ id: saved.profile.id, version: 1 }], material: { selection, digest } });
  assert.equal(result.item.members[0].text, undefined);
  const { items } = await request('delegations', 'read');
  const member = items.find(row => row.id === result.item.id).members[0];
  assert.equal(member.status, 'completed', JSON.stringify(member));
  assert.equal(member.text, 'gemini 你好🌿\ndone');
  assert.equal(member.canFollowUp, false);
  assert.equal(runtime.updateBusy(), false);
  const initial = await request('teams', 'read');
  const preset = await request('teams', 'act', { type: 'savePreset', revision: initial.revision, name: 'External reviewers',
    roles: ids.map(id => ({ name: id, duty: 'Read selected evidence', output: 'Conclusion and quote',
      profile: id, model: model(id), thinking: 'default', toolLimit: 0 })) });
  const reviewed = await request('teams', 'act', { type: 'startReview', commandId: randomUUID(),
    scopeKey: preset.scopeKey, revision: preset.revision, presetId: preset.presets[0].id, presetVersion: 1,
    issue: 'Check the selected evidence', material: { selection, digest }, materialDigest: digest, confirm: true });
  const run = reviewed.runs[0];
  assert.equal(run.sealed, true, JSON.stringify(run.members));
  assert.deepEqual(run.members.map(m => m.status), ids.map(() => 'returned'));
  assert.deepEqual(run.members.map(m => m.source.profile), ids);
  assert(run.members.every(m => m.verdict === 'supports' && m.quote === 'Example 0' && m.evidenceRef));
  assert.equal(runtime.updateBusy(), false);
});

test('success before guardian timeout survives, close retries without another command', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { host, scope } = setup();
  const profile = host.externalProfile(scope, selectionFor('gemini', 'shared'), hash('message'));
  const claimed = profile.claim({ authorize: () => true });
  let sent = 0, closed = 0;
  const driver = createAdapterInteractive('gemini', { instanceId: 'retry', profile: claimed, cwd: profile.cwd }, {
    supervisorFactory: () => ({
      spawnProcess() {
        const child = new EventEmitter();
        child.stderr = new PassThrough();
        child.stdout = new PassThrough();
        child.stdin = { end() {
          sent++;
          const send = frame => child.stdout.write(JSON.stringify(frame) + '\n');
          send({ type: 'init', session_id: 'local', model: 'shared' });
          send({ type: 'message', role: 'user' });
          send({ type: 'message', role: 'assistant', delta: true, content: 'kept' });
          send({ type: 'result', status: 'success' });
          child.emit('commandExit', 0);
          child.emit('error', Object.assign(Error(), { code: 'stop_unconfirmed' }));
        } };
        queueMicrotask(() => child.emit('spawn'));
        return child;
      },
      async dispose() { if (++closed === 1) throw Error('stop_unconfirmed'); },
    }),
  });
  try {
    await driver.start({ model: 'shared' });
    assert.equal((await driver.turn({ text: 'message' })).text, 'kept');
    await assert.rejects(driver.close(), { code: 'cleanup_pending' });
    assert.equal((await driver.probe()).available, false);
    assert.equal((await driver.close()).cleanup, 'confirmed');
    assert.equal(closed, 2);
    assert.equal(sent, 1);
  } finally { profile.dispose(); }
});

test('guardian close alone cannot prove a cancelled CLI completed', () => {
  const events = cliEvents('gemini', 'shared', () => {});
  for (const frame of [{ type: 'init', session_id: 'a', model: 'shared' }, { type: 'message', role: 'user' },
    { type: 'message', role: 'assistant', delta: true, content: 'partial' }, { type: 'result', status: 'success' }]) {
    events.line(JSON.stringify(frame));
  }
  assert.deepEqual(events.finish(null, true), { status: 'interrupted', text: '' });
  assert.throws(() => events.finish(null, false));
});

test('setup write failure is definitely unsent and failed initialization retains disposal', async () => {
  const { host, scope, registry } = setup();
  const profile = host.externalProfile(scope, selectionFor('gemini', 'shared'), hash('message'));
  const driver = registry.get('gemini').createInteractive({ instanceId: 'preflight', cwd: profile.cwd,
    profile: profile.claim({ authorize: () => true }) });
  fs.mkdirSync(path.join(profile.cwd, '..', 'home', '.gemini'));
  await driver.start({ model: 'shared' });
  await assert.rejects(driver.turn({ text: 'message' }), { code: 'cli_not_sent', acceptance: 'not_sent' });
  assert.equal((await driver.close()).cleanup, 'confirmed');
  assert(profile.dispose().temporaryRemoved);
  const { createExternalProfile } = require('../server/agents/external-profile.js');
  const temp = testTemp('pi-cli-init-');
  let root;
  const failed = createExternalProfile({ temp, permitted: () => true, createStorePermissions: () => ({
    check(dir) { root = dir; fs.writeFileSync(path.join(dir, 'busy'), ''); throw Error('init'); },
  }) });
  assert.equal(failed.claim, undefined);
  assert.throws(() => failed.dispose());
  fs.unlinkSync(path.join(root, 'busy'));
  assert.equal(failed.dispose().temporaryRemoved, true);
  assert.equal(fs.existsSync(root), false);
});
