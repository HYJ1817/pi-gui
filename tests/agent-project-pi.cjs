'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');

const cwd = testTemp('pi-project-catalog-');
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
let createProjectPi, createRuntimeModels, runtimeState, S, project, sanitizeModelEvent, dom;
const saved = new Map();
before(async () => {
  dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
    { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.fetch = async () => { throw Error('Unexpected request in offline fixture'); };
  for (const name of ['window', 'document', 'HTMLElement', 'Node', 'CustomEvent', 'Event', 'fetch', 'localStorage',
    'sessionStorage', 'getComputedStyle', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value: w[name], configurable: true, writable: true });
  }
  ({ sanitizeModelEvent } = await import('../server/provider-auth-sdk.js'));
  ({ createProjectPi } = await import('../public/agent-project-pi.js'));
  ({ createRuntimeModels } = await import('../public/runtime-models.js'));
  runtimeState = await import('../public/runtime-state.js');
  ({ S } = await import('../public/state.js'));
});
after(async () => {
  (await import('../public/thinking-dots.js')).stopThinkingDotsCycle();
  dom.window.close();
  for (const [name, previous] of saved) {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  }
});

// Pi 1.12.0 dist/modes/rpc/rpc-mode.js (get_state, get_available_models,
// get_available_thinking_levels) and pi-ai/dist/types.d.ts Model / BaseModel.
// Run native reads through the application's real model event whitelist.
const nativeModel = provider => ({
  id: 'vendor/chat-v1', name: 'Same name', provider, api: 'openai-completions',
  reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 8192,
  cost: { input: 0, output: 3, cacheRead: 0.12, cacheWrite: 1.5 },
  baseUrl: 'https://SECRET.invalid', headers: { Authorization: 'SECRET' },
});
const first = nativeModel('codex'), second = nativeModel('project-2');
const levels = ['off', 'low', 'high'];
const response = (command, data) => sanitizeModelEvent({ type: 'response', command, success: true, data });
const workspace = { cwd, workspaceId: 'workspace', workspaceEpoch: '1', projectId: 'project', repoId: 'repo' };
const ownerOf = conversationId => ({
  backendInstance: 'backend', projectId: workspace.projectId, repoId: workspace.repoId,
  workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, conversationId,
  runtimeId: 'rt-' + conversationId, runtimeGeneration: '1', sessionId: 'session-' + conversationId,
});
const extensions = () => ({ ok: true, piReachable: true, extensions: [
  { name: 'confirmed', state: { loaded: true }, source: { location: 'SECRET' } },
  { name: 'not-verified', state: { installed: true, loaded: null } },
  { name: 'not-active', state: { loaded: false } },
], capabilityRegistry: { tools: [], toolRegistryAvailable: false } });

function fixture(t, { draft = false, models = [first, second, first], native = first } = {}) {
  const id = crypto.randomUUID(), owner = draft ? null : ownerOf(id);
  const item = { conversationId: id, kind: 'project', workspace, owner, revision: 1,
    nativeSessionId: owner?.sessionId ?? null, activity: 'idle', lifecycle: draft ? 'dormant' : 'ready',
    projectDraft: draft, provisional: draft, execution: { branchEpoch: 2, startSequence: 0 } };
  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame, setRuntimeTransport } = runtimeState;
  setRuntimeTransport({ online: true });
  assert.equal(seedRuntimeSnapshot({ backendInstance: 'backend', items: [item] }), true);
  const record = runtimeStore.get(id);
  const state = { model: native, sessionId: owner?.sessionId, sessionName: 'Fixture session',
    thinkingLevel: 'high', isStreaming: false, isCompacting: false };
  const f = { id, owner, record, state, reads: [], writes: [], returns: 0, discovery: 0, live: true };
  const emit = event => observeRuntimeFrame({ type: 'runtime_event', owner, execution: item.execution,
    eventSequence: record.cursor + 1, event });
  f.emit = emit;
  const runtime = f.runtime = createRuntimeModels({
    timeoutMs: 300,
    draftRequest: async scope => ({ ok: true, scope, models: models.map(m => ({
      id: m.id, provider: m.provider, name: m.name, reasoning: m.reasoning, input: m.input,
      contextWindow: m.contextWindow, previewThinkingLevels: m === first ? levels : ['off', 'medium'],
    })), defaultModel: { id: first.id, provider: first.provider }, thinkingLevel: 'high' }),
    request: async payload => {
      assert.deepEqual(payload.owner, owner);
      const { command } = payload;
      if (payload.action === 'command') {
        f.writes.push(command);
        if (f.reject) return { ok: false };
        if (f.hold) await f.hold.promise;
        if (!f.mismatch && command.type === 'set_model') state.model = models.find(m =>
          m.provider === command.provider && m.id === command.modelId);
        if (!f.mismatch && command.type === 'set_thinking_level') state.thinkingLevel = command.level;
        if (!f.onlyAck) emit({ type: 'response', id: command.id, command: command.type, success: true });
        return { ok: true };
      }
      assert.equal(payload.action, 'read');
      f.reads.push(command.type);
      const data = { get_state: state, get_available_models: { models }, get_available_thinking_levels: { levels } };
      if (f.failRead === command.type) return { ok: false };
      return { ok: true, data: response(command.type, data[command.type]).data };
    },
  });
  t.after(() => { runtime.dispose(); setRuntimeTransport({ online: true }); });
  f.inputs = {
    runtime, canSelectRuntime: target => target === id && !f.block,
    capture() {
      const branchEpoch = record.branchEpoch, generation = f.generation ?? 0;
      return f.live ? { scope: { conversationId: id, workspace }, owner, branchEpoch,
        generation, branch: JSON.stringify([id, owner, branchEpoch]),
        current: () => f.live && record.owner === owner && record.branchEpoch === branchEpoch && (f.generation ?? 0) === generation } : null;
    },
    readExtensions: async () => {
      f.discovery++;
      if (f.discoveryGate) await f.discoveryGate.promise;
      if (f.noRegistry) throw Error('SECRET');
      return extensions();
    },
    returnToPi() { f.returns++; },
  };
  f.pi = createProjectPi(f.inputs);
  return f;
}

test('native catalog separates same-ID providers, shows current evidence and excludes secrets', async t => {
  const f = fixture(t);
  const data = await f.pi.catalog();
  assert.deepEqual(data.providers.map(p => [p.id, p.modelCount]), [['project-codex', 1], ['project-project-2', 1]]);
  assert.deepEqual(data.models.map(m => [m.agent, m.provider, m.id, m.reasoning]), [
    ['pi-runtime', 'project-codex', first.id, levels], ['pi-runtime', 'project-project-2', second.id, []],
  ]);
  assert.equal(data.agents[0].modelCount, 2);
  assert.equal(data.agents[0].account, 'unknown');
  assert.equal(data.agents[0].version, null);
  const facts = data.agents[0].capabilities.join(' ');
  for (const fact of [f.owner.runtimeId, 'Fixture session', cwd, 'confirmed', 'codex/' + first.id]) assert.ok(facts.includes(fact));
  assert.doesNotMatch(JSON.stringify(data), /SECRET|not-verified|not-active/);
  assert.deepEqual(data.models[0].tools, []);
  assert.deepEqual(data.models[0].cost, first.cost);
  assert.equal(data.models[0].contextWindow, 128000);
  assert.equal(data.models[0].permission, 'project');
  assert.equal(f.writes.length, 0);
  assert.equal(f.returns, 0);
});

test('project provider cannot authorize an independent submission or an unlisted level', async t => {
  const f = fixture(t);
  const { agentDirectory } = await import('../public/agent-selector.js');
  const directory = agentDirectory(null, await f.pi.catalog(), new Set());
  const entry = directory.entries[1];
  assert.equal(directory.selection(directory.choose(entry)), null);
  assert.equal(directory.choose(entry).reasoning, 'default');
  assert.equal(await f.pi.select({ ...entry.row }), false);
  assert.equal(await f.pi.select(entry.row, 'high'), false);
  entry.row.reasoning.push('invented');
  assert.equal(await f.pi.select(entry.row, 'invented'), false);
  entry.row.provider = 'project-codex';
  assert.equal(await f.pi.select(entry.row), false);
  assert.equal(f.writes.length, 0);
  assert.equal(f.returns, 0);
});

test('the original composer switches on matching native readback, preserving slash IDs and both drafts', async t => {
  const f = fixture(t);
  f.record.draft = 'Only Pi may see this';
  const { models } = await f.pi.catalog();
  assert.equal(await f.pi.select(models[1], 'default'), true);
  assert.equal(f.returns, 1);
  assert.equal(f.record.draft, 'Only Pi may see this');
  assert.deepEqual(f.writes, [{ id: f.writes[0].id, type: 'set_model', provider: second.provider, modelId: second.id }]);
  assert.equal(f.runtime.get(f.id).model.providerId, second.provider);
  assert.deepEqual(f.reads.slice(-2), ['get_state', 'get_available_thinking_levels']);
  assert.equal(f.reads.filter(cmd => cmd === 'get_available_models').length, 1);
});

test('a live default does not change thinking, only a native option can issue one write', async t => {
  const f = fixture(t);
  const { models: [row] } = await f.pi.catalog();
  assert.equal(await f.pi.select(row, 'default'), true);
  assert.equal(f.writes.length, 0);
  assert.equal(await f.pi.select(row, 'bogus'), false);
  assert.equal(await f.pi.select(row, 'low'), true);
  assert.equal(f.runtime.get(f.id).thinkingLevel, 'low');
  assert.deepEqual(f.writes, [{ id: f.writes[0].id, type: 'set_thinking_level', level: 'low' }]);
});

test('draft previews keep per-model levels and never boot Pi or inspect extensions', async t => {
  const f = fixture(t, { draft: true });
  const data = await f.pi.catalog();
  assert.deepEqual(data.models[1].reasoning, ['off', 'medium']);
  assert.equal(data.models[1].cost, null);
  assert.equal(await f.pi.select(data.models[1], 'low'), false);
  assert.equal(await f.pi.select(data.models[1], 'medium'), true);
  assert.equal(f.runtime.get(f.id).model.providerId, second.provider);
  assert.equal(f.runtime.get(f.id).thinkingLevel, 'medium');
  assert.equal(f.returns, 1);
  assert.deepEqual([f.reads.length, f.writes.length, f.discovery], [0, 0, 0]);
});

test('optional extension errors, unknown fields and current outside the directory stay distinct', async t => {
  const native = { ...first, cost: undefined, contextWindow: undefined };
  const f = fixture(t, { native, models: [second] });
  f.noRegistry = true;
  const data = await f.pi.catalog();
  assert.doesNotMatch(JSON.stringify(data), /SECRET/);
  assert.match(data.agents[0].capabilities.join(' '), /扩展未知|extensions unknown/);
  assert.equal(data.models[0].cost, null);
  assert.equal(data.models[0].contextWindow, null);
  assert.equal(await f.pi.select(data.models[0], 'default'), true);
  assert.equal(f.writes.length, 0);
});

test('failed catalog read and confirmed empty are different, with no accidental authority', async t => {
  const f = fixture(t, { models: [], native: null });
  f.failRead = 'get_available_models';
  const unknown = await f.pi.catalog();
  assert.equal(unknown.agents[0].modelCount, null);
  assert.equal(unknown.providers[0].available, false);
  f.failRead = null;
  const empty = await f.pi.catalog();
  assert.equal(empty.agents[0].modelCount, 0);
  assert.equal(empty.agents[0].available, false);
  assert.equal(f.writes.length, 0);
});

test('recheck, branch, transport recovery and model invalidation all revoke earlier choices', async t => {
  const f = fixture(t);
  const old = await f.pi.catalog();
  const fresh = await f.pi.catalog();
  assert.equal(await f.pi.select(old.models[1]), false);
  f.record.branchEpoch++;
  assert.equal(await f.pi.select(fresh.models[1]), false);
  const next = await f.pi.catalog();
  runtimeState.setRuntimeTransport({ online: false });
  runtimeState.setRuntimeTransport({ online: true });
  assert.equal(await f.pi.select(next.models[1]), false);
  const last = await f.pi.catalog();
  f.runtime.invalidate();
  assert.equal(await f.pi.select(last.models[1]), false);
  assert.equal(f.writes.length, 0);
});

test('a late extension lookup cannot publish a catalog after a branch change', async t => {
  const f = fixture(t);
  f.discoveryGate = Promise.withResolvers();
  const pending = f.pi.catalog();
  await tick();
  assert.equal(f.discovery, 1);
  f.record.branchEpoch++;
  f.discoveryGate.resolve();
  assert.deepEqual(await pending, { providers: [], agents: [], models: [] });
});

test('stale view or generation after write does not navigate or apply another command', async t => {
  const f = fixture(t);
  const row = (await f.pi.catalog()).models[1];
  f.hold = Promise.withResolvers();
  const pending = f.pi.select(row);
  assert.equal(await f.pi.select(row), false);
  f.generation = 1;
  f.hold.resolve();
  assert.equal(await pending, false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.returns, 0);
});

test('mismatched native readback and missing native response never confirm a switch', async t => {
  const f = fixture(t);
  let row = (await f.pi.catalog()).models[1];
  f.mismatch = true;
  assert.equal(await f.pi.select(row), false);
  f.mismatch = false;
  row = (await f.pi.catalog()).models[1];
  f.onlyAck = true;
  assert.equal(await f.pi.select(row), false);
  assert.equal(f.runtime.get(f.id).writeUnconfirmed, true);
  assert.equal(await f.pi.select(row), false);
  assert.equal(f.writes.length, 2);
  assert.equal(f.returns, 0);
});

test('Classic joins the composer catalog, requires matching bridge and confirms provider on real RPC readback', async t => {
  const rpc = await import('../public/rpc.js');
  const owner = ownerOf('classic-chat'), bridgeRun = Number(owner.runtimeGeneration);
  const state = { model: first, sessionId: owner.sessionId, sessionName: 'Classic test', thinkingLevel: 'high' };
  Object.assign(S, { cwd, hasProject: true, legacyOwner: owner, bridgeInstance: owner.runtimeId, bridgeRun,
    bridgeState: 'ready', state, switching: false, thinkingLevels: levels, thinkingReadStatus: 'success' });
  const commands = [], previous = global.fetch;
  t.after(() => { global.fetch = previous; S.legacyOwner = null; });
  global.fetch = async (url, init) => {
    if (url === '/api/command') {
      const request = JSON.parse(init.body);
      commands.push({ ...request, owner: JSON.parse(init.headers['X-Pi-Gui-Owner']) });
    }
    return Response.json({ ok: true });
  };
  let returns = 0;
  const pi = createProjectPi({
    capture: () => ({ scope: { conversationId: null, workspace }, owner, branchEpoch: 1, branch: 'classic',
      current: () => owner === S.legacyOwner }),
    classic: { catalog: rpc.currentClassicModelCatalog, refreshModelCatalog: rpc.refreshModelCatalog,
      setModel: rpc.setModel, setThinkingLevel: rpc.setThinkingLevel },
    readExtensions: extensions, returnToPi: () => { returns++; },
  });
  function reply(type, data) {
    const request = commands.findLast(cmd => cmd.type === type);
    assert.deepEqual(request.owner, owner);
    assert.equal(request.__bridgeRun, bridgeRun);
    rpc.onResponse({ ...response(type, data), id: request.id });
  }
  rpc.refreshModelCatalog();
  const reading = pi.catalog();
  assert.equal(commands.length, 1);
  reply('get_available_models', { models: [first, second] });
  const data = await reading;
  assert.equal(data.models[1].available, true);
  const applying = pi.select(data.models[1]);
  await tick();
  assert.equal(commands.at(-1).provider, second.provider);
  reply('set_model', second);
  reply('get_state', { ...state, model: second });
  assert.equal(returns, 0);
  reply('get_available_thinking_levels', { levels });
  assert.equal(await applying, true);
  assert.equal(returns, 1);
  const latest = await pi.catalog();
  assert.equal(latest.models[0].provider, 'project-project-2');
  S.bridgeRun++;
  assert.equal(await pi.select(latest.models[1]), false);
  assert.equal(rpc.currentClassicModelCatalog(), null);
  S.bridgeRun = bridgeRun;
  document.dispatchEvent(new window.CustomEvent('pi-gui:model-catalog-change'));
  assert.equal(rpc.currentClassicModelCatalog(), null);
  assert.equal(await pi.select(latest.models[1]), false);
  assert.equal(commands.filter(cmd => cmd.type === 'set_model').length, 1);
});

test('chat shell and shared picker hand back to the original Pi editor without transferring either draft', async t => {
  const f = fixture(t);
  const { createChatAgents } = await import('../public/chat-agents.js');
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { showRuntimeConversation, runtimeComposerInput } = await import('../public/ui/workspace-surface.js');
  const { setGitConversationScope, fetchExtensions } = await import('../public/api.js');
  const find = selector => document.querySelector(selector);
  const click = async selector => { find(selector).click(); await tick(); };
  const fill = (input, value) => {
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const calls = [], previous = global.fetch;
  global.fetch = async (url, init) => {
    if (url === '/api/agent-platform') {
      const request = JSON.parse(init.body);
      calls.push(request);
      const result = request.method === 'read' ? { items: [] } : { available: false, models: [], reason: 'not_installed' };
      return Response.json({ ok: true, result });
    }
    if (url === '/api/extensions') {
      calls.push({ method: 'extensions', scope: init.headers['X-Pi-Gui-Conversation'] });
      return Response.json(extensions());
    }
    return Response.json({ ok: false });
  };
  setGitConversationScope(f.id);
  showRuntimeConversation();
  let shell;
  const view = createRuntimeConversation({ host: find('#runtimeView'), models: f.runtime,
    onAgentWorkspace: anchor => shell.menu(anchor) });
  t.after(() => { shell.returnToPi(); view.dispose(); global.fetch = previous; });
  view.show(f.id, { automaticHistory: false });
  shell = createChatAgents({ toast() {}, cancelPending() {}, onSwitch() {},
    projectModels: { runtime: f.runtime, canSelectRuntime: id => view.canSelectProjectModel(id), readExtensions: fetchExtensions } });
  await tick();
  const input = runtimeComposerInput();
  fill(input, 'Pi only');
  const open = async () => {
    await click('#runtimeView .rtc-agent-workspace');
    await click('#actionMenu [role=menuitem]:nth-of-type(2)');
    assert.equal(shell.inChat(), true);
  };
  await open();
  fill(find('.ac-prompt'), 'Independent only');
  assert.deepEqual(calls.map(c => c.method), ['read']);
  await click('[data-conversation=probe]');
  assert.equal(calls.find(c => c.method === 'extensions')?.scope, f.id);
  const picker = find('[data-field=agent-provider]');
  picker.getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
  await click('[data-field=agent-provider]');
  await click('[role=option][data-value=project-project-2]');
  assert.equal(find('[data-conversation=project-pi]').disabled, false);
  assert.ok(find('.ac-facts').textContent.includes(cwd));
  assert.equal(f.writes.length, 0);
  await click('[data-conversation=project-pi]');
  assert.equal(shell.inChat(), false);
  assert.equal(find('#runtimeView').inert, false);
  assert.equal(runtimeComposerInput(), input);
  assert.equal(input.value, 'Pi only');
  assert.equal(document.activeElement, input);
  assert.equal(f.writes[0].provider, second.provider);
  assert.equal(f.runtime.get(f.id).model.providerId, second.provider);
  await open();
  assert.equal(find('.ac-prompt').value, 'Independent only');
  assert.doesNotMatch(JSON.stringify([...calls, ...f.writes]), /Pi only|Independent only|submit|prompt/);
  assert.equal(f.writes.length, 1);
});

test('a different independent history selection fences navigation after a project model write', async t => {
  const f = fixture(t);
  const row = (await f.pi.catalog()).models[1];
  let current = true;
  f.hold = Promise.withResolvers();
  const pending = f.pi.select(row, 'default', () => current);
  current = false;
  f.hold.resolve();
  assert.equal(await pending, false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.returns, 0);
});
