'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const provider = 'magpie', modelId = 'workbuddy/deepseek-v4.1-flash', model = provider + '/' + modelId;
const materialDigest = 'a'.repeat(64), baseUrl = 'http://127.0.0.1:3425/v1';
const apiKey = 'synthetic-' + randomUUID();
const valid = () => true;
const source = () => ({ providers: { magpie: { api: 'openai-completions', baseUrl, apiKey,
  models: [{ id: modelId, name: 'IGNORE' }, { id: 'other', headers: { Authorization: '!ignored' } }] },
  other: { apiKey: '!ignored' } } });

async function fixture() {
  const { createPiReviewProfile } = await import('../server/agents/pi-review-profile.js');
  const { claimProfile } = await import('../server/agents/pi-interactive-profile.js');
  const parent = testTemp('pi-review-profile-'), root = path.join(parent, 'profile');
  const modelsFile = path.join(parent, 'models.json');
  fs.mkdirSync(root, { mode: 0o700 });
  const write = data => fs.writeFileSync(modelsFile, typeof data === 'string' ? data : JSON.stringify(data));
  write(source());
  const create = overrides => createPiReviewProfile({ root, provider, modelId, modelsFile, materialDigest,
    qualify: valid, ...overrides });
  return { root, parent, modelsFile, create, write, claimProfile };
}

test('review capability binds one model and material, never serializes the source or its key', async () => {
  const { root, modelsFile, create, claimProfile } = await fixture();
  const before = fs.readFileSync(modelsFile);
  const proofs = [];
  const profile = create({ qualify(proof) { proofs.push(proof); return true; } });
  assert.equal(profile.model, model);
  assert.equal(profile.materialDigest, materialDigest);
  assert.match(profile.identity, /^[a-f0-9]{64}$/);
  assert.deepEqual(fs.readdirSync(profile.cwd), []);
  const home = path.join(root, 'home');
  assert.deepEqual(fs.readdirSync(home), ['models.json']);
  const bytes = fs.readFileSync(path.join(home, 'models.json'), 'utf8');
  assert.deepEqual(JSON.parse(bytes), { providers: { magpie: { api: 'openai-completions', baseUrl,
    apiKey: '$PI_REVIEW_MAGPIE_API_KEY', models: [{ id: modelId, input: ['text'], reasoning: true }] } } });
  assert.throws(() => profile.claim({ authorize: valid, resumeThreadId: 'foreign' }));
  const capability = profile.claim({ authorize: valid });
  assert.deepEqual(capability, { identity: profile.identity });
  assert.throws(() => profile.claim({ authorize: valid }), { code: 'invalid_profile' });
  assert.throws(() => claimProfile({ ...capability }, profile.cwd, 'fake'));
  const owner = claimProfile(capability, profile.cwd, 'instance');
  assert.equal(owner.env.ELECTRON_RUN_AS_NODE, '1');
  assert.throws(() => claimProfile(capability, profile.cwd, 'replay'));
  assert.throws(() => profile.dispose(), { code: 'profile_busy' });
  owner.guard('launch');
  assert.throws(() => owner.guard('start', { model: 'magpie/other' }), { code: 'model_unavailable' });
  owner.guard('turn', { model, inputDigest: 'b'.repeat(64) });
  assert.ok(proofs.length === 2 && proofs.every(p => Object.isFrozen(p) && p.identity === profile.identity &&
    p.instanceId === 'instance' && p.provider === provider && p.model === model && p.materialDigest === materialDigest));
  const projection = JSON.stringify([profile, capability, owner.env, proofs, bytes]);
  assert.ok(!projection.includes(apiKey) && !projection.includes('ignored'));
  assert.ok(fs.readFileSync(modelsFile).equals(before));
  await owner.release();
  profile.dispose();
  profile.dispose();
  assert.ok(!fs.existsSync(root) && fs.readFileSync(modelsFile).equals(before));
});

test('only the pinned literal loopback deployment qualifies, never evaluate keys or copy extra routes', async () => {
  const { root, create, write, parent } = await fixture();
  const invalid = { code: 'invalid_profile' };
  for (const override of [{ provider: 'other' }, { modelId: 'other' }, { qualify: undefined },
    { materialDigest: '' }, { modelsFile: '../models.json' }, { root: parent }]) {
    assert.throws(() => create(override), invalid);
  }
  for (const override of [{ baseUrl: 'https://example.invalid/v1' }, { baseUrl: 'http://127.0.0.1:1/v1' },
    { baseUrl: baseUrl + '?key=unsafe' }, { baseUrl: 'http://127.0.0.1@localhost:3425/v1' }, { api: 'anthropic-messages' },
    { apiKey: '!never-run' }, { apiKey: ' !never-run' }, { apiKey: '$UNRELATED' }, { apiKey: '' },
    { headers: { Authorization: '!never-run' } }, { modelOverrides: {} }, { models: [] },
    { models: [{ id: modelId }, { id: modelId }] }, { models: [{ id: modelId, headers: { X: '!never-run' } }] },
    { models: [{ id: modelId, baseUrl: 'https://example.invalid' }] }]) {
    const data = source();
    Object.assign(data.providers.magpie, override);
    write(data);
    assert.throws(() => create(), invalid);
  }
  write('{' + apiKey);
  assert.throws(() => create(), e => e.message === 'invalid_profile' && !e.stack.includes(apiKey));
  assert.deepEqual(fs.readdirSync(root), []);
});

test('async, revoked and thrown grants fail closed before native launch', async () => {
  const { create, claimProfile, root } = await fixture();
  for (const [authorize, qualify] of [[valid, async () => true], [() => false, valid],
    [valid, () => { throw Object.assign(Error(apiKey), { code: apiKey, acceptance: true }); }]]) {
    const profile = create({ qualify });
    const owner = claimProfile(profile.claim({ authorize }), profile.cwd, 'instance');
    assert.throws(() => owner.entry(), { code: 'qualification_required', acceptance: 'not_sent' });
    await owner.release();
    profile.dispose();
    fs.mkdirSync(root, { mode: 0o700 });
  }
});

test('source changes, home injection, nonempty cwd and changed config invalidate launch', async () => {
  for (const change of ['source', 'home', 'cwd', 'config']) {
    const { create, root, write } = await fixture();
    const profile = create();
    if (change === 'source') write('{}');
    else if (change === 'cwd') fs.writeFileSync(path.join(profile.cwd, 'AGENTS.md'), 'unexpected');
    else fs.writeFileSync(path.join(root, 'home', change === 'config' ? 'models.json' : 'auth.json'), '{}');
    assert.throws(() => profile.claim({ authorize: valid }), { code: 'scope_changed' });
    if (change === 'cwd') fs.unlinkSync(path.join(profile.cwd, 'AGENTS.md'));
    profile.dispose();
  }
});

test('cleanup cannot follow a replaced root or home, and revokes unconsumed claims', async () => {
  for (const part of ['', 'home']) {
    const { root, create, claimProfile } = await fixture();
    const profile = create(), capability = profile.claim({ authorize: valid });
    const dir = path.join(root, part);
    fs.renameSync(dir, dir + '-old');
    fs.mkdirSync(dir);
    const sentinel = path.join(dir, 'sentinel');
    fs.writeFileSync(sentinel, 'preserve');
    assert.throws(() => profile.dispose(), { code: 'cleanup_unconfirmed' });
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve');
    assert.throws(() => claimProfile(capability, profile.cwd, 'instance'), { code: 'invalid_profile' });
  }
});

test('dispatch binds the actual prompt, closes the owner and releases before disposal', async () => {
  const { createDispatch } = await import('../server/agent-platform/dispatch.js');
  const { hash } = await import('../server/agents/pi-interactive-scope.js');
  const { root, create, claimProfile } = await fixture();
  const instanceId = randomUUID(), threadId = randomUUID(), turnId = randomUUID();
  let released = false;
  const profile = create();
  const dispatch = createDispatch({
    current: valid, verifyRoot: dir => assert.equal(dir, root), profileFor: () => profile,
    registry: { reserveExternal({ cwd, cleanup }) {
      return { cwd, instanceId, assertCurrent() { assert.ok(!released); },
        async release() {
          await cleanup({ instanceId });
          assert.ok(fs.existsSync(cwd));
          released = true;
        } };
    } },
    drivers: { pi({ profile, cwd, onEvent }) {
      const owner = claimProfile(profile, cwd, instanceId);
      return {
        probe() { owner.guard('launch'); return { available: true, models: [{ id: model }] }; },
        start() { owner.guard('start', { model }); return { model, threadId }; },
        turn({ text }) {
          assert.throws(() => owner.guard('turn', { model, threadId, inputDigest: hash(text + '!') }));
          owner.guard('turn', { model, threadId, inputDigest: hash(text) });
          onEvent({ type: 'accepted', instanceId, threadId, turnId, source: 'pi' });
          return { status: 'completed', text: 'fixture', turnId };
        },
        async close() { await owner.release(); return { instanceId, cleanup: 'confirmed', exited: true }; },
      };
    } },
  });
  const task = { target: 'pi', model, prompt: 'review', material: { digest: materialDigest, text: 'sample' }, id: randomUUID() };
  const result = await dispatch({}, task, { signal: new AbortController().signal });
  assert.equal(result.profileIdentity, profile.identity);
  assert.ok(released && !fs.existsSync(root));
});

// Pi 1.12 docs/message-types.md SystemMessage, verified against the opt-in
// RPC run. No installed CLI, original settings or provider needed here.
test('leading system message is counted, checked for tools and bound to the transcript', async () => {
  const { createPiInteractive, createPiProfile } = await import('../server/agents/pi-interactive.js');
  for (const mode of ['ok', 'tools', 'history', 'context']) {
    const root = testTemp('pi-review-system-'), cwd = path.join(root, 'empty'), home = path.join(root, 'home');
    fs.mkdirSync(cwd); fs.mkdirSync(home);
    const profile = createPiProfile({ root, cwd, home, materialDigest, authorize: valid,
      offlineLaunch: () => ({ executable: process.execPath, args: ['not-launched'] }) });
    const native = { provider, id: modelId }, messages = [];
    function createRpcBridge({ launch, publish }) {
      const args = launch.launcher(['--mode', 'rpc']).spawnArgs;
      const sections = { preamble: args[args.indexOf('--system-prompt') + 1],
        cwd: '<cwd>\n' + cwd.replaceAll('\\', '/') + '\n</cwd>',
        model: '<model>\nYou are powered by the model ' + modelId + ' (provider: magpie).\n</model>' };
      const system = { role: 'system', content: '', sections, timestamp: 1 };
      if (mode === 'tools') system.toolsAdded = [{ name: 'read' }];
      if (mode === 'context') sections.project_context = 'unexpected';
      return {
        start() { publish({ type: 'bridge_status', state: 'ready' }); },
        stop() {},
        request(cmd) {
          if (cmd.type === 'get_commands') return { commands: [] };
          if (cmd.type === 'get_available_models') return { models: [native] };
          if (cmd.type === 'set_model') return native;
          if (cmd.type === 'get_state') return { sessionId: 'test', isStreaming: false, isCompacting: false,
            pendingMessageCount: 0, autoCompactionEnabled: false, model: native, messageCount: messages.length };
          if (cmd.type === 'prompt') {
            publish({ type: 'agent_start' });
            const turn = [{ role: 'user', content: cmd.message }, { role: 'assistant', model: modelId,
              provider, content: [{ type: 'text', text: 'fixture' }], stopReason: 'stop' }];
            if (!messages.length) turn.unshift(system);
            messages.push(...turn);
            for (const message of turn) publish({ type: 'message_end', message });
            publish({ type: 'agent_settled', aborted: false });
            return { disposition: 'started' };
          }
          if (cmd.type === 'get_messages') {
            if (mode === 'history') system.content = 'changed';
            return { messages };
          }
          return {};
        },
      };
    }
    const driver = createPiInteractive({ cwd, profile }, { createRpcBridge, createPiSupervisor: () => ({ dispose() {} }) });
    try {
      await driver.start({ model });
      const first = driver.turn({ text: 'one' });
      if (mode === 'ok') {
        assert.equal((await first).status, 'completed');
        assert.equal(messages.length, 3);
        assert.equal((await driver.turn({ text: 'two' })).status, 'completed');
        assert.equal(messages.length, 5);
        await assert.rejects(driver.turn({ text: 'three' }), { code: 'turn_limit' });
      } else await assert.rejects(first, { code: { tools: 'tool_not_allowed', history: 'history_mismatch',
        context: 'binding_mismatch' }[mode] });
    } finally { assert.equal((await driver.close()).cleanup, 'confirmed'); }
  }
});
