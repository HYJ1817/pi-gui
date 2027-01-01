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
  const command = async (prompt, agent = 'codex', selectedModel = model) => {
    const selection = selectionFor(agent, selectedModel, 'full');
    await primary('select', { selection });
    const preview = await primary('prepare', { selection, prompt });
    const input = { commandId: randomUUID(), selection, prompt, proof: preview.proof, confirm: true };
    return { input, send: () => primary('submit', input) };
  };
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  return { ...f, home, config, settings, external, host: selectedHost, request, primary, command, calls };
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
