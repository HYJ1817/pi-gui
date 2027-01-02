'use strict';
// Production host, primary service, journal, HTTP route, native Codex driver and
// Registry. The app-server peer and the alternate CLI are offline TEMP fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { createChatAgentHost } = require('../server/agent-platform/chat-host.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { createCodexProfile, createCodexInteractive } = require('../server/agents/codex-interactive.js');
const { selectionFor, workbenchCatalog } = require('../server/agent-platform/catalog.js');
const { digest } = require('../server/agent-platform/journal.js');
const model = 'provider/demo:small';
const sha = text => createHash('sha256').update(text).digest('hex');

async function setup(t) {
  const world = testTemp('pi-native-host-'), home = path.join(world, 'native-home');
  fs.mkdirSync(home);
  const config = 'model_provider = "configured-provider"\n# native fixture skills and MCP\n';
  fs.writeFileSync(path.join(home, 'config.toml'), config);
  const settings = { mode: 'native', launches: 0, alternate: 0, receipts: [], profileInputs: [] };
  const admitted = Promise.withResolvers();
  settings.admitted = admitted.promise;
  let external, selectedHost;
  const f = await fixture({ world, compose({ dataDir, roots, registry, projectDirectory }) {
    const workspace = projectDirectory(roots[0]);
    external = createRuntimeRegistry({ dataDir, sharedAdmission: async () => () => true,
      resolveWorkspace: async () => ({ ...workspace, root: roots[0], repoId: 'fixture', branch: '' }),
      factory: async () => ({ start() {}, getState: () => ({}), dispose() {} }) });
    registry.reserveExternal = external.reserveExternal;
    selectedHost = createChatAgentHost({ dataDir, projectDirectory, protectedRoots: () => roots,
      modelsFile: path.join(home, 'unused-pi-models.json'), codexConfig: path.join(home, 'config.toml') },
    { pi: { reviewModels: [], pinReviewSource: assert.fail },
      createCodexProfile(options) {
        settings.profileInputs.push({ cwd: options.cwd, fullAccess: options.fullAccess, root: options.root });
        return createCodexProfile({ ...options, home, offlineLaunch() {
          settings.launches++;
          return { executable: process.execPath,
            args: [path.join(__dirname, 'fixtures', 'codex-interactive-server.cjs'), settings.mode] };
        } });
      } });
    const qualification = { ...selectedHost,
      externalEnabled: (_, agent, selectedModel, fullAccess) =>
        agent === 'claude' && selectedModel === 'alternate-model' && fullAccess === true,
      externalCatalog: () => [{ id: 'claude', enabled: true, available: true, fullAccess: true,
        models: [{ id: 'alternate-model', name: 'Alternate fixture', verified: true }] }],
      confirmExternal() {},
      externalProfile(scope, chosen, inputDigest) {
        const identity = digest(['alternate-native-profile', scope.cwd]);
        const stat = fs.lstatSync(scope.cwd, { bigint: true });
        const cwdIdentity = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
        return { cwd: scope.cwd, identity, fullAccess: true, model: chosen.model, materialDigest: inputDigest,
          claim: ({ authorize, resumeThreadId }) => ({ identity, authorize, resumeThreadId, materialDigest: inputDigest }),
          dispose: () => ({ temporaryRemoved: true, workspacePreserved: true, cwdIdentity }) };
      } };
    return { qualification, drivers: {
      codex(options) {
        assert(options.profile, 'offline tests never inspect the real native user account');
        assert.equal(options.cwd, roots[0]);
        const driver = createCodexInteractive({ ...options, onEvent(event) {
          options.onEvent(event);
          if (event.type === 'accepted') admitted.resolve();
        } });
        return { ...driver, async close() {
          const receipt = await driver.close();
          settings.receipts.push(receipt);
          return receipt;
        } };
      },
      claude({ instanceId, cwd, profile, onEvent }) {
        const threadId = 'alternate-native-session', turnId = randomUUID();
        let seq = 0;
        const authorize = (action, details) => assert.equal(profile.authorize({ action, cwd, instanceId,
          identity: profile.identity, scope: 'dedicated', model: 'alternate-model',
          materialDigest: profile.materialDigest, ...details }), true);
        const emit = (type, details) => onEvent({ type, source: 'claude', scope: 'dedicated',
          threadId, turnId, seq: ++seq, instanceId, ...details });
        return {
          probe() {
            authorize('catalog');
            return { available: true, models: [{ id: 'alternate-model' }],
              evidence: { source: 'claude', scope: 'dedicated', transport: 'cli', configured: true, production: true } };
          },
          start() { authorize('start'); return { model: 'alternate-model', threadId }; },
          turn({ text }) {
            authorize('turn', { inputDigest: sha(text), threadId, turnId });
            settings.alternate++;
            settings.alternateText = text;
            emit('accepted'); emit('delta', { text: 'Alternate fixture reply' }); emit('terminal', { status: 'completed' });
            return { turnId, status: 'completed', text: 'Alternate fixture reply', nativeThreadId: threadId };
          },
          close: () => ({ instanceId, exited: true, cleanup: 'confirmed' }),
        };
      },
    } };
  } });
  t.after(async () => { await f.close(); await external.dispose(); });
  fs.writeFileSync(path.join(f.a.workspace.cwd, 'AGENTS.md'), 'Native fixture project instructions');
  fs.mkdirSync(path.join(f.a.workspace.cwd, '.codex'));
  fs.writeFileSync(path.join(f.a.workspace.cwd, '.codex', 'config.toml'), '# fixture project config\n');
  const request = async (area, method, params = {}) => {
    const response = await f.request(f.a, area, method, params);
    assert.equal(response.ok, true, response.code);
    return response.result;
  };
  const primary = (method, params) => request('primary', method, params);
  const command = async (prompt, agent = 'codex', selectedModel = model, effort = 'default') => {
    const selection = selectionFor(agent, selectedModel, 'full', effort);
    await primary('select', { selection });
    const preview = await primary('prepare', { selection, prompt });
    const input = { commandId: randomUUID(), selection, prompt, proof: preview.proof, confirm: true };
    return { input, send: () => primary('submit', input) };
  };
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  return { ...f, home, config, settings, external, host: selectedHost, rawRequest: f.request, request, primary, command, calls };
}

test('native main-chat host uses the selected project, resumes Codex after another agent, and replays cmdId without dispatch',
  { skip: process.platform !== 'win32' && 'native Job cleanup proof required for multi-launch service' }, async t => {
    const f = await setup(t);
    await f.external.start({ id: 'ordinary-project-chat' });
    const catalog = await f.request('conversations', 'probe');
    assert.equal(catalog.available, true);
    // The fake executable remains an explicitly simulated driver. The native
    // public catalog projection is checked separately below.
    assert.equal(catalog.evidence.scope, 'simulation');
    assert(catalog.catalog.models.some(row => row.agent === 'codex' && row.id === model));
    const nativeCatalog = workbenchCatalog({ ...catalog,
      evidence: { ...catalog.evidence, scope: 'native', production: true } }, { available: false });
    const nativeModel = nativeCatalog.models.find(row => row.id === model);
    assert.equal(nativeModel.permission, 'full');
    assert.deepEqual(nativeModel.tools, ['*']);
    const first = await f.command('First native project question');
    const one = await first.send();
    assert.equal(one.turns[0].text, '你好🌿1');
    assert.equal(one.selection.permission, 'full');
    const sent = f.calls().filter(name => name === 'turn/start').length;
    assert.deepEqual(await first.send(), one);
    assert.equal(f.calls().filter(name => name === 'turn/start').length, sent);
    const second = await f.command('Second question in the original Codex session');
    const two = await second.send();
    assert.equal(two.turns[1].text, '你好🌿2');
    const alternate = selectionFor('claude', 'alternate-model', 'full');
    await f.primary('select', { selection: alternate });
    assert.equal((await f.primary('read')).selection.agent, 'claude');
    const other = await f.command('Ask the alternate native agent', 'claude', 'alternate-model');
    assert.equal((await other.send()).turns[2].text, 'Alternate fixture reply');
    await f.primary('select', { selection: selectionFor('codex', model, 'full') });
    const third = await f.command('Return to Codex with its original native history');
    const three = await third.send();
    assert.equal(three.turns.length, 4);
    assert.equal(three.turns[3].text, '你好🌿3');
    assert.equal(f.settings.alternate, 1);
    assert.equal(f.calls().filter(name => name === 'thread/start').length, 1);
    assert.equal(f.calls().filter(name => name === 'thread/resume').length, 2);
    assert.equal(f.calls().filter(name => name === 'turn/start').length, 3);
    assert(f.settings.profileInputs.every(options => options.fullAccess === true &&
      options.cwd === f.a.workspace.cwd && options.root === undefined));
    assert.equal(fs.readFileSync(path.join(f.home, 'config.toml'), 'utf8'), f.config);
    assert.equal(fs.readFileSync(path.join(f.a.workspace.cwd, 'AGENTS.md'), 'utf8'), 'Native fixture project instructions');
    assert.equal(fs.readFileSync(path.join(f.a.workspace.cwd, 'native-tool-result'), 'utf8'), 'native fixture command completed');
    assert(!JSON.stringify(three).includes('PRIVATE_FIXTURE_VALUE'));
    assert(f.settings.receipts.every(receipt => receipt.cleanup === 'confirmed' && receipt.proof.activeProcesses === 0));
    assert.equal(f.external.liveCount(), 1, 'only the ordinary shared project chat remains live');
  });

test('native primary Stop targets its accepted command once and releases only its native project lease',
  { skip: process.platform !== 'win32' && 'native Job cleanup proof required' }, async t => {
    const f = await setup(t);
    await f.external.start({ id: 'ordinary-project-chat' });
    f.settings.mode = 'native-wait';
    const command = await f.command('Wait for the native Stop command');
    const task = command.send();
    await Promise.race([f.settings.admitted, task.then(() => assert.fail('command ended before native acceptance'))]);
    await f.primary('interrupt', { commandId: command.input.commandId });
    const stopped = await task;
    assert.equal(stopped.turns[0].status, 'interrupted');
    assert.equal(f.calls().filter(name => name === 'turn/interrupt').length, 1);
    assert.equal(f.calls().filter(name => name === 'turn/start').length, 1);
    assert.deepEqual(await command.send(), stopped);
    assert.equal(f.calls().filter(name => name === 'turn/start').length, 1);
    assert.equal(f.external.liveCount(), 1);
    assert(f.calls().includes('deny-9001'));
  });

test('primary uses the native input budget for HTTP, Pi handoff and the actual CLI input', async t => {
  const f = await setup(t);
  const prompt = '@src/main.js\n' + '原'.repeat(24000);
  const result = await (await f.command(prompt, 'claude', 'alternate-model')).send();
  assert.equal(result.turns[0].prompt, prompt);
  const back = await f.primary('preparePi', { prompt: '继续' });
  assert.ok(back.contextCounts.bytes > 48 * 1024);
  assert.ok(back.message.includes('原'.repeat(24000)) && back.message.endsWith('继续'));
  f.a.entries = [
    { type: 'message', id: 'u1', message: { role: 'user', content: back.message } },
    { type: 'message', id: 'a1', message: { role: 'assistant', content: '甲'.repeat(28000), stopReason: 'stop' } },
  ];
  await (await f.command('/review @src', 'claude', 'alternate-model')).send();
  assert.ok(f.settings.alternateText.includes('甲'.repeat(28000)));
  assert.ok(!f.settings.alternateText.includes('原'.repeat(24000)));
  assert.ok(f.settings.alternateText.endsWith('/review @src'));
  assert.equal(f.settings.alternate, 2);
});

test('a full 1 MiB native prompt fits after JSON escaping and survives readback', async t => {
  const f = await setup(t);
  const prompt = 'x' + '\u0001'.repeat(1024 * 1024 - 1);
  const selection = selectionFor('claude', 'alternate-model', 'full');
  const over = await f.rawRequest(f.a, 'primary', 'prepare', { selection, prompt: '汉'.repeat(349526) });
  assert.equal(over.code, 'input_limit');
  const tooLong = 'a'.repeat(1024 * 1024 + 1);
  for (const method of ['prepare', 'preparePi']) {
    const payload = method === 'prepare' ? { selection, prompt: tooLong } : { prompt: tooLong };
    assert.equal((await f.rawRequest(f.a, 'primary', method, payload)).code, 'input_limit');
  }
  assert.equal(f.settings.alternate, 0);
  await (await f.command(prompt, 'claude', 'alternate-model')).send();
  assert.equal(f.settings.alternateText === prompt, true);
  const read = await f.primary('read');
  assert.equal(read.turns[0].prompt === prompt, true);
  const back = await f.primary('preparePi', { prompt: 'back' });
  assert.deepEqual([back.message, back.contextCounts.omitted, back.contextCounts.bytes], ['back', 1, 0]);
  const onward = await f.primary('prepare', { prompt: 'next', selection: selectionFor('codex', model, 'full') });
  assert.equal(onward.contextCounts.omitted, 1);
  assert.equal(onward.contextText, '');
  assert.equal(f.settings.alternate, 1);
});

test('primary discovery never needs the independent Pi reviewer and never selects it', async t => {
  const f = await setup(t);
  f.settings.mode = 'native-initial-account';
  const result = await f.primary('probe', {});
  const { catalog } = result;
  const codex = catalog.agents.find(row => row.id === 'codex');
  assert.equal(codex.accountType, 'chatgpt');
  assert.equal(codex.plan, 'Plus');
  assert.deepEqual(codex.configuration, {
    command: process.execPath, configDirectory: f.home, model, provider: 'configured-provider',
    reasoningEffort: 'ultra', serviceTier: 'default',
  });
  assert(!JSON.stringify(result).includes('PRIVATE_FIXTURE_VALUE'));
  assert.ok(catalog.models.length && catalog.models.every(m => m.permission === 'full'));
  assert.ok(!catalog.agents.some(a => a.id === 'pi'));
  const selection = selectionFor('pi', 'magpie/grok/grok-4.7');
  assert.equal((await f.rawRequest(f.a, 'primary', 'select', { selection })).ok, false);
  assert.equal((await f.primary('read')).selection, null);
  f.settings.mode = 'native-late-change';
  const changed = await f.primary('probe');
  assert.equal(changed.reason, 'account_changed');
  assert(!changed.configuration && !changed.catalog.agents.find(row => row.id === 'codex').configuration);
});

test('Codex native effort flows from the model catalog to turn/start and survives readback', async t => {
  const f = await setup(t);
  f.settings.mode = 'native-effort';
  const { catalog } = await f.primary('probe');
  assert.deepEqual(catalog.models.find(m => m.agent === 'codex').reasoning, ['default', 'low', 'xhigh']);
  const request = await f.command('check effort', 'codex', model, 'xhigh');
  const sent = await request.send();
  assert.equal(sent.turns[0].execution.reasoning, 'xhigh');
  assert.equal((await f.primary('read')).selection.reasoning, 'xhigh');
  assert.equal(f.calls().filter(name => name === 'turn/start').length, 1);
});

test('native Codex passes an advertised ultra override to the CLI and keeps it on readback', async t => {
  const f = await setup(t);
  f.settings.mode = 'native-initial-account';
  const { catalog } = await f.primary('probe');
  assert.deepEqual(catalog.models.find(m => m.agent === 'codex').reasoning,
    ['default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
  const request = await f.command('check ultra', 'codex', model, 'ultra');
  assert.equal((await request.send()).turns[0].execution.reasoning, 'ultra');
  assert.equal((await f.primary('read')).selection.reasoning, 'ultra');
  assert.equal(f.calls().filter(name => name === 'turn/start').length, 1);
});
