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
  const picker = find('[data-field=codex-model]');
  picker.getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
  await click('[data-field=codex-model]');
  await click('.model-rail-item[data-agent=pi-runtime]');
  await click('.ac-model-option[data-provider=project-project-2]');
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

test('P2 disabled project providers disappear even for the current model and revoke issued rows', async t => {
  const { replacePickerProviders } = await import('../public/provider-management/picker-visibility.js');
  t.after(() => replacePickerProviders([]));
  const f = fixture(t);
  const issued = await f.pi.catalog();
  assert.equal(issued.models.length, 2);
  replacePickerProviders([first, second].map(m => ({ providerId: m.provider, enabled: false })));
  assert.equal(await f.pi.select(issued.models[1]), false);
  assert.equal(await f.pi.select(issued.models[0], 'low'), false);
  assert.deepEqual(f.writes, []);
  assert.equal(f.returns, 0);
  const hidden = await f.pi.catalog();
  assert.deepEqual(hidden.models, []);
  assert.equal(hidden.agents[0].available, false);
  replacePickerProviders([{ providerId: second.provider, enabled: false }]);
  const filtered = await f.pi.catalog();
  assert.deepEqual(filtered.models.map(m => m.provider), ['project-codex']);
  assert.equal(filtered.agents[0].modelCount, 1);
  assert.equal(await f.pi.select(filtered.models[0]), true);
});

test('P2 disabling a project provider during a model write prevents handback', async t => {
  const { replacePickerProviders } = await import('../public/provider-management/picker-visibility.js');
  t.after(() => replacePickerProviders([]));
  const f = fixture(t);
  const row = (await f.pi.catalog()).models[1];
  f.hold = Promise.withResolvers();
  const pending = f.pi.select(row);
  assert.equal(f.writes.length, 1);
  replacePickerProviders([{ providerId: second.provider, enabled: false }]);
  f.hold.resolve();
  assert.equal(await pending, false);
  assert.equal(f.returns, 0);
  assert.equal(f.writes.length, 1);
});

async function primaryPicker(t, classic = false) {
  const f = fixture(t);
  const { createChatAgents } = await import('../public/chat-agents.js');
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { showRuntimeConversation, showChat } = await import('../public/ui/workspace-surface.js');
  const { setGitConversationScope } = await import('../public/api.js');
  const { renderModelPicker } = await import('../public/ui3-model-picker.js');
  const { closePop, pop } = await import('../public/ui/popover.js');
  const { observeClassicExecution, retireClassicExecution } = await import('../public/execution-timeline-state.js');
  const { workbenchCatalog } = require('../server/agent-platform/catalog.js');
  const model = 'magpie/grok/grok-4.7';
  const profile = { available: false, models: [], reason: 'not_installed' };
  profile.catalog = workbenchCatalog(profile, { available: true, model });
  const calls = [], previous = global.fetch;
  global.fetch = async (url, init) => {
    assert.equal(url, '/api/agent-platform');
    const request = JSON.parse(init.body);
    calls.push(request);
    if (request.method === 'probe' && f.probeGate) await f.probeGate.promise;
    return Response.json({ ok: true, result: request.method === 'read' ? { items: [] } : profile });
  };
  const owner = ownerOf('classic-chat');
  function branch(branchEpoch) {
    if (classic) {
      document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-context'));
      observeClassicExecution({ type: 'execution_branch', legacyOwner: owner, _seq: branchEpoch,
        executionClassic: { branchEpoch, sessionId: owner.sessionId } });
    } else {
      const eventSequence = f.record.cursor + 1;
      assert.equal(runtimeState.observeRuntimeFrame({ type: 'runtime_event', owner: f.owner, eventSequence,
        execution: { branchEpoch, startSequence: eventSequence }, event: { type: 'execution_branch', bridgeRun: 1 } }), true);
      assert.equal(f.record.branchEpoch, branchEpoch);
    }
  }
  setGitConversationScope(classic ? null : f.id);
  if (classic) {
    Object.assign(S, { cwd, hasProject: true, legacyOwner: owner, bridgeInstance: owner.runtimeId,
      bridgeRun: 1, bridgeState: 'ready', switching: false, state: { model: first, sessionId: owner.sessionId } });
    showChat();
    branch(2);
  } else showRuntimeConversation();
  const shell = createChatAgents({ toast: assert.fail, cancelPending() {}, onSwitch() {},
    projectModels: { ...f.inputs, classic: { catalog: () => [first, second] } } });
  const agentRoutes = () => shell.agentRoutes();
  const view = classic ? null : createRuntimeConversation({
    host: document.querySelector('#runtimeView'), models: f.runtime, agentRoutes,
    onAgentWorkspace: anchor => shell.menu(anchor),
  });
  t.after(() => {
    f.probeGate?.resolve();
    f.discoveryGate?.resolve();
    closePop({ immediate: true });
    shell.returnToPi();
    view?.dispose();
    if (classic) { retireClassicExecution(); S.legacyOwner = null; }
    global.fetch = previous;
  });
  view?.show(f.id, { automaticHistory: false });
  await f.runtime.refresh(f.id);
  await tick();
  const row = () => pop.querySelector('.ui3-model-item[data-agent=pi]');
  async function open() {
    view?.draw();
    if (classic) renderModelPicker({ anchor: document.querySelector('#btnModel'), models: [first], current: first, agentRoutes });
    else document.querySelector('#runtimeView .rtc-model-trigger').click();
    pop.querySelector('[data-section=independent]').click();
    pop.querySelector('[data-agent-probe]').click();
    await tick();
  }
  return { f, shell, open, row, pop, calls, branch };
}

for (const classic of [false, true]) for (const pending of [true, false]) {
  test(`P2 ${classic ? 'Classic' : 'Runtime'} branch 2 → 3 closes the ${pending ? 'pending' : 'ready'} primary menu`, async t => {
    const { f, shell, open, row, pop, calls, branch } = await primaryPicker(t, classic);
    if (pending) f.probeGate = Promise.withResolvers();
    await open();
    const stale = row();
    assert.equal(Boolean(stale), !pending);
    assert.equal(pop.hidden, false);
    branch(3);
    await tick();
    assert.equal(pop.hidden, true);
    stale?.click();
    const old = f.probeGate;
    f.probeGate = null;
    await open();
    old?.resolve();
    await tick();
    assert.ok(row());
    assert.deepEqual(calls.map(c => [c.method, c.branchEpoch]), [['probe', 2], ['probe', 3]]);
    assert.equal(shell.inChat(), false);
  });
}

test('P2 late independent selection preserves subsequent material editing and selection', async t => {
  const { f, shell, open, row, calls } = await primaryPicker(t);
  f.discoveryGate = Promise.withResolvers();
  await open();
  row().click();
  await tick();
  assert.ok(shell.inChat());
  assert.equal(f.discovery, 1);
  const files = document.querySelector('#codexChat [data-platform=files]');
  files.closest('details').open = true;
  files.focus();
  files.value = 'src/';
  files.dispatchEvent(new window.Event('input', { bubbles: true }));
  files.setSelectionRange(1, 3);
  assert.equal(document.activeElement, files);
  f.discoveryGate.resolve();
  await tick();
  assert.equal(document.querySelector('#codexChat [data-field=codex-model]').dataset.agent, 'pi');
  assert.equal(document.activeElement === files, true, 'a late route must not steal focus from files');
  assert.deepEqual([files.value, files.selectionStart, files.selectionEnd], ['src/', 1, 3]);
  assert.deepEqual(calls.map(c => c.method), ['probe', 'read']);
});

for (const pending of [true, false]) {
  test('P2 invalidating Runtime models revokes native rows during ' + (pending ? 'detection' : 'search'), async t => {
    const { f, open, pop, row, calls } = await primaryPicker(t);
    if (pending) f.probeGate = Promise.withResolvers();
    await open();
    const search = pop.querySelector('.ui3-model-search');
    const query = value => {
      search.value = value;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const native = () => pop.querySelector('.ui3-model-item[data-provider=project-2]');
    if (!pending) query('project-2');
    const stale = native();
    if (!pending) assert.ok(stale);
    document.dispatchEvent(new CustomEvent('pi-gui:model-catalog-change'));
    assert.equal(f.runtime.get(f.id).catalogValid, false);
    stale?.click();
    f.probeGate?.resolve();
    await tick();
    query('project-2');
    await tick();
    native()?.click();
    assert.deepEqual(f.writes, []);
    assert.equal(native(), null);
    query('Grok');
    await tick();
    assert.ok(row(), 'independent discovery survives a native catalog refresh');
    assert.deepEqual(calls.map(c => c.method), ['probe']);
  });
}

for (const phase of ['catalog', 'model', 'thinking']) {
  test('project Pi rejects a conflicting get_state sessionId during ' + phase, async t => {
    const f = fixture(t);
    if (phase === 'catalog') f.state.sessionId = 'different-session';
    const data = await f.pi.catalog();
    assert.equal(f.record.item.nativeSessionId, f.owner.sessionId);
    f.state.sessionId = 'different-session';
    const row = data.models.find(item => item.provider === (phase === 'thinking' ? 'project-codex' : 'project-project-2'));
    if (phase !== 'catalog') assert.ok(row?.available);
    if (row) assert.equal(await f.pi.select(row, phase === 'thinking' ? 'low' : 'default'), false);
    assert.equal(f.writes.length, phase === 'catalog' ? 0 : 1);
    assert.equal(f.returns, 0);
    assert.equal(f.runtime.get(f.id).catalogValid, false);
    assert.equal(f.runtime.get(f.id).readStatus, 'error');
    f.state.sessionId = f.owner.sessionId;
    assert.ok((await f.pi.catalog()).models.some(m => m.available));
  });
}

for (const change of ['catalog', 'transport', 'read error', 'ack timeout']) {
  test('P2 invalid project model unlocks the independent draft after ' + change, async t => {
    const { f, shell, open, row, pop, calls } = await primaryPicker(t);
    await open();
    row().click();
    await tick();
    const chat = document.querySelector('#codexChat');
    const apply = chat.querySelector('[data-conversation=project-pi]');
    const input = chat.querySelector('.ac-prompt');
    input.value = 'unsent';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    chat.querySelector('.ac-model-trigger').click();
    pop.querySelector('[data-agent=pi-runtime]').click();
    pop.querySelector('[data-provider=project-project-2]').click();
    assert.ok(input.readOnly && !apply.disabled);
    if (change === 'catalog') document.dispatchEvent(new CustomEvent('pi-gui:model-catalog-change'));
    else if (change === 'transport') {
      runtimeState.setRuntimeTransport({ online: false });
      runtimeState.setRuntimeTransport({ online: true });
    } else {
      if (change === 'read error') f.failRead = 'get_state';
      else f.onlyAck = true;
      apply.click();
      const deadline = Date.now() + 3000;
      while (apply.hasAttribute('aria-busy') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(apply.hasAttribute('aria-busy'), false);
    }
    await tick();
    assert.equal(apply.disabled, true);
    assert.equal(input.readOnly, false);
    apply.click();
    assert.equal(input.value, 'unsent');
    assert.equal(f.writes.length, ['catalog', 'transport'].includes(change) ? 0 : 1);
    assert.ok(shell.inChat());
    assert.equal(calls.some(c => c.method === 'submit'), false);
  });
}

for (const path of ['probe', 'route']) for (const target of ['summary', '.ac-facts']) {
  test(`P2 ${path} refresh preserves expanded capabilities and ${target} focus`, async t => {
    const { f, shell, open, row, calls } = await primaryPicker(t);
    await open();
    row().click();
    await tick();
    const chat = document.querySelector('#codexChat');
    const input = chat.querySelector('.ac-prompt');
    input.value = 'unsent';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    f.discoveryGate = Promise.withResolvers();
    if (path === 'route') {
      shell.returnToPi();
      await open();
      row().click();
    } else chat.querySelector('[data-conversation=probe]').click();
    await tick();
    assert.equal(f.discovery, 2);
    const details = chat.querySelector('.ac-selector-extra details');
    details.open = true;
    const node = details.querySelector(target);
    node.focus();
    assert.equal(document.activeElement === node, true);
    f.discoveryGate.resolve();
    await tick();
    assert.equal(document.activeElement === node && node.isConnected && details.open, true);
    assert.equal(input.value, 'unsent');
    assert.equal(calls.some(c => c.method === 'submit'), false);
  });
}

for (const change of ['branch', 'provider', 'detached', 'selected']) {
  test('P2 cached project options are revoked on ' + change, async t => {
    const { replacePickerProviders } = await import('../public/provider-management/picker-visibility.js');
    t.after(() => replacePickerProviders([]));
    const { f, shell, open, row, pop, calls, branch } = await primaryPicker(t);
    await open();
    row().click();
    await tick();
    const button = () => document.querySelector('#codexChat [data-field=codex-model]');
    const input = document.querySelector('#codexChat .ac-prompt');
    input.value = 'private';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    const project = () => pop.querySelector('.model-rail-item[data-agent=pi-runtime]');
    const target = () => pop.querySelector('.ac-model-option[data-provider=project-project-2]');
    button().click();
    project().click();
    const old = target();
    assert.ok(old);
    if (change === 'selected') old.click();
    if (change === 'detached') shell.returnToPi();
    if (change === 'branch') branch(3);
    else replacePickerProviders([{ providerId: second.provider, enabled: false }]);
    await tick();
    assert.ok(pop.hidden);
    old.click();
    if (change === 'detached') {
      const anchor = document.querySelector('#runtimeView .rtc-agent-workspace');
      assert.ok(anchor);
      anchor.click();
      document.querySelector('#actionMenu [role=menuitem]:nth-of-type(2)').click();
      await tick();
      assert.equal(shell.inChat(), true);
    }
    if (change !== 'selected') assert.equal(button().dataset.agent, 'pi');
    else assert.equal(document.querySelector('#codexChat [data-conversation=project-pi]').disabled, true);
    assert.equal(input.value, 'private');
    assert.equal(input.readOnly, false);
    button().click();
    project()?.click();
    assert.equal(target(), null);
    if (change !== 'branch') assert.ok(pop.querySelector('.ac-model-option[data-provider=project-codex]'));
    button().click();
    replacePickerProviders([]);
    document.querySelector('#codexChat [data-conversation=probe]').click();
    await tick();
    button().click();
    project().click();
    assert.ok(target(), 'a new check restores the currently eligible model');
    old.click();
    assert.equal(button().dataset.agent, change === 'selected' ? 'pi-runtime' : 'pi');
    assert.equal(input.value, 'private');
    assert.equal(calls.some(r => r.method === 'submit'), false);
    assert.equal(f.writes.length, 0);
  });
}

for (const prior of ['model', 'thinking']) for (const change of ['none', 'missing', 'invalidate', 'disable', 'replace', 'branch', 'owner']) {
  test(`Classic queued model after ${prior} rechecks ${change} before writing`, async t => {
    const { branch } = await primaryPicker(t, true);
    const rpc = await import('../public/rpc.js');
    const { replacePickerProviders } = await import('../public/provider-management/picker-visibility.js');
    const third = nativeModel('project-3'), commands = [];
    const invalidate = () => document.dispatchEvent(new CustomEvent('pi-gui:model-catalog-change'));
    invalidate();
    replacePickerProviders([]);
    t.after(() => { invalidate(); replacePickerProviders([]); });
    Object.assign(S, { thinkingLevels: levels, thinkingReadStatus: 'success', modelSwitchPending: false });
    S.state.thinkingLevel = 'high';
    global.fetch = async (url, init) => {
      assert.equal(url, '/api/command');
      commands.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    };
    const reply = (type, data) => {
      const command = commands.findLast(c => c.type === type);
      assert.ok(command, type);
      rpc.onResponse({ ...response(type, data), id: command.id });
    };
    rpc.refreshModelCatalog();
    reply('get_available_models', { models: [first, second, third] });
    const thinking = prior === 'thinking';
    const initial = thinking ? rpc.setThinkingLevel('low') : rpc.setModel(second.provider, second.id);
    if (change === 'missing') invalidate();
    const queued = rpc.setModel(third.provider, third.id);
    const writes = () => commands.filter(c => c.type.startsWith('set_')).map(c => c.provider || c.level);
    const original = thinking ? 'low' : second.provider;
    assert.deepEqual(writes(), [original]);
    if (change === 'disable') replacePickerProviders([{ providerId: third.provider, enabled: false }]);
    if (change === 'branch') branch(3);
    if (change === 'owner') S.legacyOwner = { ...S.legacyOwner, sessionId: 'other-session' };
    if (change === 'invalidate' || change === 'replace') invalidate();
    if (change === 'replace') {
      rpc.refreshModelCatalog();
      reply('get_available_models', { models: [first, second] });
    }
    if (thinking) reply('set_thinking_level', { level: 'low' });
    else reply('set_model', second);
    const observed = writes();
    if (observed.length === 2) reply('set_model', third);
    const model = observed.length === 2 ? third : thinking ? first : second;
    reply('get_state', { ...S.state, model, thinkingLevel: thinking ? 'low' : 'high' });
    reply('get_available_thinking_levels', { levels });
    assert.equal(S.modelSwitchPending, false);
    assert.equal(await initial, false);
    assert.deepEqual(observed, change === 'none' ? [original, third.provider] : [original]);
    assert.equal(await queued, change === 'none');
    assert.equal(S.state.model.provider, change === 'none' ? third.provider : thinking ? first.provider : second.provider);
  });
}
