'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { JSDOM } = require('jsdom');
const { workbenchCatalog, selectionFor } = require('../server/agent-platform/catalog.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');

let dom, selector, showAgentProviders;
const previous = new Map();
before(async () => {
  dom = new JSDOM('<main></main>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const win = dom.window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Node', 'CustomEvent',
    'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: win[key], configurable: true });
  }
  selector = await import('../public/agent-selector.js');
  ({ showAgentProviders } = await import('../public/agent-providers.js'));
});
after(() => {
  dom.window.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});
const tick = () => new Promise(resolve => setImmediate(resolve));
const custom = 'custom/provider:model@2027-01';
function profile(account = 'local', scope = 'native') {
  const result = { available: true, models: [{ id: custom, name: 'Configured model' }],
    evidence: { source: 'codex', transport: 'stdio', scope, production: true,
      handshake: 'yes', catalog: 'yes', account, version: '0.180.0' } };
  const external = ['claude', 'gemini', 'opencode'].map(id => ({ id, enabled: true, available: true,
    fullAccess: true, account: 'local', models: [{ id: 'native/default', name: 'CLI default' }] }));
  result.catalog = workbenchCatalog(result, null, true, external);
  return result;
}
function directory(result = profile()) {
  const qualified = selector.chatProfile(result);
  return selector.agentDirectory(result.catalog, null, new Set(qualified.models.map(model => model.id)));
}

test('native Codex accepts local or authenticated accounts with custom model IDs; isolated evidence remains bound', () => {
  for (const account of ['local', 'yes']) assert.equal(selector.chatProfile(profile(account)).available, true);
  const dedicated = profile();
  dedicated.evidence.scope = 'dedicated';
  assert.throws(() => selector.chatProfile(dedicated), /failed/, 'isolated model grammar stays narrow');
  dedicated.models = [{ id: 'native-model', name: 'Native model' }];
  assert.equal(selector.chatProfile(dedicated).available, false, 'isolated local account still requires a Magpie route');
  for (const changed of [{ production: false }, { handshake: 'unknown' }, { account: 'no' }, { catalog: 'unknown' }]) {
    const result = profile();
    Object.assign(result.evidence, changed);
    assert.equal(selector.chatProfile(result).available, false);
    assert.equal(directory(result).entries.find(entry => entry.row.agent === 'codex').available, false);
  }
});

test('native model IDs use the public ASCII charset without admitting whitespace or executable syntax', () => {
  for (const id of [custom, 'native/default', 'a'.repeat(256)]) {
    assert.equal(selector.nativeCodexModel(id), true, id);
    assert.equal(selector.externalModel(id), true, id);
  }
  for (const id of ['', '-model', 'bad model', 'bad\nmodel', 'bad;command', 'bad$(command)', 'a'.repeat(257), '模型']) {
    assert.equal(selector.codexModel(id), false, id);
    assert.equal(selector.nativeCodexModel(id), false, id);
    assert.equal(selector.externalModel(id), false, id);
  }
  assert.equal(selector.externalModel('a..b'), false);
  assert.equal(selector.codexModel(custom), false);
  assert.equal(selector.codexModel('a'.repeat(129)), false);
  const overlap = 'magpie/grok/grok-4.7';
  assert.equal(selector.codexModel(overlap), false, 'dedicated Codex does not take Pi routes');
  const mixed = profile();
  mixed.models.push({ id: overlap, name: 'Local Codex' });
  mixed.catalog = workbenchCatalog(mixed, { available: true, model: overlap });
  const dir = selector.primaryDirectory(mixed);
  const active = dir.entries.filter(e => e.row.agent === 'codex' && e.available);
  assert.equal(active.length, 2);
  assert.deepEqual(dir.selection(dir.choose(active[1])),
    { provider: 'codex', agent: 'codex', model: overlap, reasoning: 'default', permission: 'full', tools: ['*'] });
  const simulated = profile();
  Object.assign(simulated.evidence, { scope: 'simulation', production: false, fullAccess: true });
  assert.equal(selector.chatProfile(simulated).available, true);
});

test('native directory preserves full permissions and default labels for every driver without a first-reply gate', () => {
  const current = directory();
  for (const agent of ['codex', 'claude', 'gemini', 'opencode']) {
    const entry = current.entries.find(item => item.row.agent === agent);
    assert.equal(entry.available, true, agent);
    const choice = current.selection(current.choose(entry));
    assert.deepEqual(choice, selectionFor(agent, entry.row.id, 'full'));
    assert.match(selector.executionLabel(choice), /完整权限|Full access/);
    assert.match(selector.executionLabel(choice), /原生全部工具|All native tools/);
    assert.doesNotMatch(selector.executionLabel(choice), /无工具|No tools/);
    if (agent !== 'codex') assert.match(entry.row.name, /跟随 CLI 设置|Use CLI settings/);
    choice.tools.length = 0;
    assert.deepEqual(current.selection(current.choose(entry)).tools, ['*'], 'choice cannot mutate directory tools');
  }
});

test('native external gateway IDs keep frontend and backend selections aligned while isolated rows stay unavailable', () => {
  const result = profile();
  const models = ['native/default', ...MAGPIE_MODELS, 'magpie/workbuddy/deepseek-v4.1-flash', custom];
  const external = ['claude', 'gemini', 'opencode'].map(id => ({ id, enabled: true, available: true,
    fullAccess: true, models: models.map(id => ({ id, name: id })) }));
  result.catalog = workbenchCatalog(result, null, true, external);
  const current = directory(result);
  for (const agent of ['claude', 'gemini', 'opencode']) {
    assert.deepEqual(current.entries.filter(entry => entry.row.agent === agent).map(entry => entry.row.id), models);
    for (const model of models) {
      const entry = current.entries.find(entry => entry.row.agent === agent && entry.row.id === model);
      assert.equal(entry.available, true, agent + ': ' + model);
      assert.deepEqual(current.selection(current.choose(entry)), selectionFor(agent, model, 'full'));
    }
  }
  for (const row of result.catalog.models.filter(row => row.agent !== 'codex' && MAGPIE_MODELS.includes(row.id))) {
    row.permission = 'isolated';
    row.tools = [];
  }
  for (const entry of directory(result).entries.filter(entry => entry.row.agent !== 'codex' && MAGPIE_MODELS.includes(entry.row.id))) {
    assert.equal(entry.available, false);
  }
  for (const id of ['', '-model', 'bad model', 'bad;command', 'a..b']) {
    assert.equal(selector.nativeExternalModel(id), false, id);
  }
});

test('malformed full-access rows and disabled drivers stay unavailable; isolated rows retain empty tools', () => {
  for (const tools of [[], ['read'], ['*', 'read'], '*']) {
    const result = profile();
    result.catalog.models.find(row => row.agent === 'claude').tools = tools;
    assert.equal(directory(result).entries.find(entry => entry.row.agent === 'claude').available, false);
  }
  const result = profile();
  result.catalog.agents.find(row => row.id === 'gemini').enabled = false;
  assert.equal(directory(result).entries.find(entry => entry.row.agent === 'gemini').available, false);
  const row = result.catalog.models.find(row => row.agent === 'claude');
  row.permission = 'isolated';
  row.tools = [];
  const current = directory(result), entry = current.entries.find(entry => entry.row.agent === 'claude');
  assert.deepEqual(current.selection(current.choose(entry)), selectionFor('claude', 'native/default'));
  row.tools = ['*'];
  assert.equal(directory(result).entries.find(entry => entry.row.agent === 'claude').available, false);
});

test('provider settings describe project-native maximum access and omit dedicated-key requirements', async () => {
  const host = document.querySelector('main');
  let close;
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, async () => profile());
  await tick();
  for (const id of ['codex', 'claude', 'gemini', 'opencode']) {
    host.querySelector('[data-agent="' + id + '"]').click();
    const text = host.querySelector('.agent-provider-details').textContent;
    assert.match(text, /最大权限|Maximum access/);
    assert.match(text, /当前项目|this project/);
    assert.match(text, /原生账号|native CLI accounts/);
    if (id !== 'codex') assert.match(text, /跟随 CLI 设置|Use CLI settings/);
    assert.doesNotMatch(text, /专用密钥|dedicated key|Text only|禁用工具|API_KEY|待首次回复/);
  }
  close();
  host.replaceChildren();
});


test('provider settings edit native IDs on this device without reviving hidden or unqualified drivers', async t => {
  const host = document.querySelector('main');
  const result = { available: false, reason: 'conflict', models: [] };
  result.catalog = workbenchCatalog(result, { available: true, model: 'magpie/grok/grok-4.7' }, true, [
    { id: 'claude', enabled: true, available: true, fullAccess: true,
      models: [{ id: 'native/default', name: 'Default' }, { id: 'opus', name: 'Configured Opus' }] },
  ]);
  let close;
  t.after(() => { close?.(); host.replaceChildren(); localStorage.clear(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, async () => result);
  await tick();
  assert.equal(host.querySelector('[data-agent=pi]'), null);
  assert.equal(host.querySelector('[aria-pressed=true]').dataset.agent, 'claude');
  const details = host.querySelector('.agent-provider-details');
  const input = details.querySelector('input');
  const add = details.querySelector('form button');
  for (const id of ['-args', 'bad model', 'opus', 'default', 'token:fixture', 'provider/sk-fakefixture', 'https://a:b@x']) {
    input.value = id;
    add.click();
    assert.deepEqual(selector.customModels('claude'), []);
    assert.ok(host.querySelector('[role=status]').textContent);
  }
  input.value = custom;
  add.click();
  assert.deepEqual(selector.customModels('claude'), [custom]);
  assert.deepEqual(selector.customModels('gemini'), []);
  const dir = selector.primaryDirectory(result);
  const native = dir.entries.filter(e => e.row.agent === 'claude' && e.available);
  assert.deepEqual(native.map(e => e.row.id), ['native/default', 'opus', 'sonnet', 'haiku', custom]);
  assert.deepEqual(dir.selection(dir.choose(native.at(-1))), selectionFor('claude', custom, 'full'));
  const disabled = structuredClone(result);
  disabled.catalog.agents.find(a => a.id === 'claude').enabled = false;
  assert.equal(selector.primaryDirectory(disabled).entries.some(e => e.row.id === custom), false);
  assert.equal(result.catalog.models.some(m => m.id === custom), false);
  details.querySelector('button[aria-label$="' + custom + '"]').click();
  assert.deepEqual(selector.customModels('claude'), []);
  assert.equal(selector.primaryDirectory(result).entries.some(e => e.row.id === custom), false);
});
