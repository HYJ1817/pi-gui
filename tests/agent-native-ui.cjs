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
const capture = result => () => ({ current: () => true, probe: async () => result });
const privateDiagnostics = /工作目录|Working directory|API[_ ]?KEY|secret|token|邮箱|email/i;
const model = (provider, id, name = id) => ({ provider, id, name });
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

test('provider settings keep model management and a visible menu switch without routine diagnostics', async t => {
  const host = document.querySelector('main');
  let close;
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, capture(profile()));
  await tick();
  for (const id of ['codex', 'claude', 'gemini', 'opencode']) {
    const button = host.querySelector('[data-agent="' + id + '"]');
    const icon = button.querySelector('svg');
    if (id === 'gemini') assert.equal(icon?.dataset.brand, 'gemini');
    else {
      assert.equal(icon?.dataset.icon, id + 'Brand');
      assert.equal(icon.getAttribute('viewBox'), { codex: '100 100 411 411', claude: '0 0 256 257', opencode: '0 0 32 40' }[id]);
    }
    button.click();
    const details = host.querySelector('.agent-provider-details');
    const text = details.textContent;
    assert.match(details.querySelector('.agent-provider-header [role=switch]').getAttribute('aria-label'),
      /在模型菜单中显示|Show in model menu/);
    assert.equal(details.querySelectorAll('.agent-provider-model [role=switch]').length,
      details.querySelectorAll('.agent-provider-model').length);
    assert.doesNotMatch(text, privateDiagnostics);
    assert.doesNotMatch(text, /账户|权限|实际配置|启动设置|Account|Permissions|Effective configuration|Launch settings/);
    assert.match(text, /模型|Models/);
    assert.doesNotMatch(text, /专用密钥|dedicated key|Text only|禁用工具|API_KEY|待首次回复/);
  }
  const pi = host.querySelector('[data-agent=pi-runtime]');
  assert.equal(pi.querySelector('svg')?.dataset.icon, 'piBrand');
  assert.equal(pi.querySelector('svg').getAttribute('viewBox'), '165.29 165.29 469.43 469.43');
  assert.equal(pi.querySelectorAll('path').length, 2);
  assert.match(pi.textContent, /^Pi/);
  assert.doesNotMatch(pi.textContent, /项目 Pi|Project Pi/);
});

test('provider details show the real launch paths including nested config directories without routine diagnostics', async t => {
  const host = document.querySelector('main');
  const result = profile('yes');
  result.evidence.accountType = 'chatgpt';
  result.configuration = {
    command: 'C:\\tools\\codex.exe', configDirectory: 'C:\\fixture\\.codex\\profiles\\work',
    model: 'diagnostic-model', provider: 'diagnostic-provider',
    reasoningEffort: 'diagnostic-effort', serviceTier: 'diagnostic-tier',
  };
  result.catalog = workbenchCatalog(result, null, true);
  let close;
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, capture(result));
  await tick();
  host.querySelector('[data-agent="codex"]').click();
  const details = host.querySelector('.agent-provider-details');
  const text = details.textContent;
  const header = details.querySelector('.agent-provider-header');
  assert.match(header.textContent, /ChatGPT/);
  assert.doesNotMatch(header.textContent, /已认证|Authenticated/);
  assert.match(text, /0\.180\.0/);
  assert.doesNotMatch(text, privateDiagnostics);
  assert.doesNotMatch(text, /diagnostic-model|diagnostic-provider|diagnostic-effort|diagnostic-tier/);
  assert.doesNotMatch(text, /权限|实际配置|Permissions|Effective configuration/);
  assert.match(text, /模型|Models/);
  const launch = details.querySelector('.agent-provider-launch');
  assert.ok(launch && !launch.hidden && !launch.closest('details'));
  assert.deepEqual([...launch.querySelectorAll('code')].map(node => node.textContent),
    [result.configuration.command, result.configuration.configDirectory]);
  assert.equal(launch.querySelectorAll('.ds-settings-row-flat-no-divider button').length, 2);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  t.after(() => { if (previous) Object.defineProperty(navigator, 'clipboard', previous); else delete navigator.clipboard; });
  const copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => copied.push(value) } });
  for (const copy of launch.querySelectorAll('button')) copy.click();
  assert.deepEqual(copied, [result.configuration.command, result.configuration.configDirectory]);
  assert.doesNotMatch(launch.textContent, /diagnostic-model|diagnostic-provider|diagnostic-effort|diagnostic-tier/);
});

test('Claude account labels use a closed mapping and distinguish configuration models from CLI aliases', async t => {
  const host = document.querySelector('main');
  const result = profile();
  const claude = result.catalog.agents.find(agent => agent.id === 'claude');
  Object.assign(claude, { version: '2.1.358', accountType: 'customEndpoint',
    configuration: { aliases: { opus: 'configured/claude', sonnet: 'configured/claude', haiku: 'fast[1m]' } } });
  result.catalog.models.push({ ...result.catalog.models.find(row => row.agent === 'claude'),
    id: 'configured/claude', name: 'Native Claude model', source: 'configuration' });
  let close;
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, capture(result));
  await tick();
  host.querySelector('[data-agent=claude]').click();
  const details = host.querySelector('.agent-provider-details');
  assert.match(details.textContent, /自定义 API 端点|Custom API endpoint/);
  assert.match(details.textContent, /2\.1\.358/);
  assert.doesNotMatch(details.textContent, privateDiagnostics);
  const rows = [...details.querySelectorAll('.agent-provider-model')];
  assert.match(rows.find(row => row.textContent.includes('Native Claude model'))?.textContent || '', /配置|Configured/);
  for (const alias of ['Claude Opus', 'Claude Sonnet', 'Claude Haiku']) {
    const row = rows.find(row => row.textContent.includes(alias));
    assert.match(row?.querySelector('.agent-provider-model-copy')?.title || '', /CLI 别名|CLI alias/);
    assert.equal(row.querySelector('code').textContent, claude.configuration.aliases[row.title]);
  }
  const selectable = selector.primaryDirectory(result).entries.filter(entry => entry.row.agent === 'claude' && entry.available);
  for (const alias of ['opus', 'sonnet', 'haiku']) assert.ok(selectable.some(entry => entry.row.id === alias),
    'CLI aliases remain selectable in the model menu');
  claude.accountType = 'untrusted-account-label';
  host.querySelector('.settings-card-heading-row button').click();
  await tick();
  assert.doesNotMatch(details.textContent, /untrusted-account-label/);
  for (const [probeReason, message] of [['login_required', /需要登录|Sign-in required/],
    ['request_timeout', /检测超时|timed out/], ['account_unverified', /账户状态未确认|Account unverified/]]) {
    claude.probeReason = probeReason;
    host.querySelector('.settings-card-heading-row button').click();
    await tick();
    assert.match(details.querySelector('.agent-provider-header').textContent, message);
    assert.equal(host.querySelector('.agent-provider-list [data-agent=claude]').dataset.available, 'false');
    assert.equal(details.querySelectorAll('.agent-provider-model').length, rows.length);
  }
});

test('native Claude model provenance survives the server catalog and frontend directory', () => {
  const result = profile();
  result.catalog = workbenchCatalog(result, null, true, [{
    id: 'claude', enabled: true, available: true, fullAccess: true, account: 'yes',
    models: [
      { id: 'native/default', name: 'Default' },
      { id: 'configured/claude', name: 'Native model', source: 'configuration' },
    ],
  }]);
  assert.equal(result.catalog.models.find(row => row.id === 'configured/claude').source, 'configuration');
  const current = selector.primaryDirectory(result);
  assert.equal(current.entries.find(entry => entry.row.id === 'configured/claude').row.source, 'configuration');
  for (const id of ['opus', 'sonnet', 'haiku']) {
    assert.equal(current.entries.find(entry => entry.row.id === id).row.source, 'alias');
  }
});

test('provider filters only change matching models and storage failures roll switches back', async t => {
  const host = document.querySelector('main');
  const data = [model('one', 'shared'), model('two', 'shared'),
    ...Array.from({ length: 8 }, (_, i) => model('more', 'model-' + i))];
  const proto = Object.getPrototypeOf(localStorage), original = proto.setItem;
  let close;
  t.after(() => { proto.setItem = original; close?.(); localStorage.clear(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
    ...capture(profile())(), read: async () => ({ models: data, catalogValid: true }),
  }));
  await tick();
  const pi = host.querySelector('[data-agent=pi-runtime]');
  pi.click();
  await tick();
  const toggles = () => [...host.querySelectorAll('.agent-provider-model [role=switch]')];
  const state = () => toggles().map(node => node.getAttribute('aria-checked') === 'true');
  assert.equal(toggles().length, 10);
  toggles()[0].click();
  assert.deepEqual(state().slice(0, 2), [false, true]);
  const search = host.querySelector('.agent-provider-search');
  search.value = 'model-';
  search.dispatchEvent(new window.Event('input'));
  assert.equal(host.querySelectorAll('.agent-provider-model:not([hidden])').length, 8);
  host.querySelector('.agent-provider-toolbar button').click();
  assert.deepEqual(state(), [false, true, ...Array(8).fill(false)]);
  pi.click();
  await tick();
  assert.deepEqual(state(), [false, true, ...Array(8).fill(false)]);
  proto.setItem = () => { throw Error('storage denied'); };
  toggles()[1].click();
  assert.equal(state()[1], true);
  assert.match(host.querySelector('[role=status]').textContent, /未能保存|Could not save/);
  proto.setItem = original;
  host.querySelector('.agent-provider-toolbar button').click();
  assert.ok(state().every(Boolean));
});

test('provider settings reuse a scoped probe immediately, refresh in place and never reuse update tickets', async t => {
  const { createProviderDiscovery } = await import('../public/agent-provider-discovery.js');
  const host = document.querySelector('main');
  let now = 1000, key = 'branch-A', close, checks = 0, probes = 0, pending = Promise.withResolvers();
  const cache = createProviderDiscovery(() => now);
  const data = profile();
  const template = data.catalog.models.find(row => row.agent === 'claude');
  for (let i = 0; i < 12; i++) data.catalog.models.push({ ...template, id: 'route/' + i, name: '模型 ' + i });
  function project() {
    const identity = key, current = () => identity === key;
    return { current, ...cache.bind(key, current, () => { probes++; return pending.promise; }),
      async updates() { checks++; return { rows: [] }; } };
  }
  const open = () => showAgentProviders((render, dispose) => { close = dispose; render(host); }, project);
  const reopen = () => { close(); host.replaceChildren(); open(); };
  t.after(() => { close?.(); host.replaceChildren(); });
  const details = () => host.querySelector('.agent-provider-details');
  const claude = () => host.querySelector('.agent-provider-list [data-agent=claude]');
  open();
  assert.ok(details().textContent.trim(), 'the cold visit has visible feedback in the detail pane');
  reopen();
  assert.equal(probes, 1, 'reopening in flight does not spawn a second pair of CLIs');
  pending.resolve(data);
  await tick();
  claude().click();
  const count = () => details().querySelectorAll('.agent-provider-model').length;
  assert.equal(count(), 16);
  now += 1000;
  reopen();
  assert.equal(count(), 16, 'selected provider and its models are present before the next frame');
  assert.doesNotMatch(host.textContent, /正在读取|Loading/);
  assert.equal(probes, 1);
  await tick();
  assert.equal(checks, 2);
  now += 31000;
  pending = Promise.withResolvers();
  reopen();
  assert.equal(count(), 16);
  assert.equal(probes, 2);
  const search = details().querySelector('input[type=search]');
  search.value = 'route/11';
  search.oninput();
  search.focus();
  pending.resolve(structuredClone(data));
  await tick();
  assert.equal(document.activeElement, search);
  assert.equal(details().querySelectorAll('.agent-provider-model:not([hidden])').length, 1);
  pending = Promise.withResolvers();
  host.querySelector('.agent-provider-actions button').click();
  assert.equal(probes, 3, 'manual refresh bypasses the snapshot');
  pending.resolve(profile('yes'));
  await tick();
  assert.equal(count(), 4);
  key = 'branch-B';
  pending = Promise.withResolvers();
  reopen();
  assert.equal(count(), 0);
  assert.equal(claude().disabled, true);
  assert.equal(probes, 4);
  pending.reject(Error('unavailable'));
  await tick();
  assert.equal(project().preview(), null);
});

test('background discovery keeps draft, search selection and prior check time on refresh failure', async t => {
  const { createProviderDiscovery } = await import('../public/agent-provider-discovery.js');
  const host = document.querySelector('main');
  const initial = profile();
  const template = initial.catalog.models.find(row => row.agent === 'claude');
  for (let i = 0; i < 10; i++) initial.catalog.models.push({ ...template, id: 'route/' + i, name: '模型 ' + i });
  let now = 1000, close;
  const cache = createProviderDiscovery(() => now);
  const view = cache.bind('A', () => true, async () => initial);
  await view.probe();
  view.remember('claude');
  t.after(() => { close?.(); host.replaceChildren(); });
  const get = selector => host.querySelector(selector);
  for (const outcome of ['changed', 'failure']) {
    now += 31000;
    const pending = Promise.withResolvers();
    const current = () => true;
    showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
      current, ...cache.bind('A', current, () => pending.promise),
    }));
    const time = get('.agent-provider-checked').textContent;
    get('.agent-provider-toolbar [aria-expanded=false]').click();
    get('.agent-provider-add input').value = 'custom/draft';
    const search = get('.agent-provider-search');
    search.value = 'route/1';
    search.oninput();
    search.focus();
    search.setSelectionRange(1, 3);
    if (outcome === 'changed') {
      const changed = structuredClone(initial);
      changed.catalog.agents.find(row => row.id === 'claude').version = '3.1.0';
      changed.catalog.models.push({ ...template, id: 'route/11', name: '新增' });
      pending.resolve(changed);
    } else pending.reject(Error('unavailable'));
    await tick();
    assert.equal(document.activeElement, get('.agent-provider-search'));
    assert.equal(document.activeElement.value, 'route/1');
    assert.deepEqual([document.activeElement.selectionStart, document.activeElement.selectionEnd], [1, 3]);
    assert.equal(get('.agent-provider-add:not([hidden]) input').value, 'custom/draft');
    assert.equal(host.querySelectorAll('.agent-provider-model:not([hidden])').length, 2);
    assert.match(get('.agent-provider-header').textContent, /3\.1\.0/);
    if (outcome === 'failure') {
      assert.match(host.textContent, /刷新失败|Refresh failed/);
      assert.equal(get('.agent-provider-checked').textContent, time);
      assert.equal(get('.agent-provider-actions button').disabled, false);
      assert.equal(get('.agent-provider-update-all').hidden, true);
    }
    close();
    host.replaceChildren();
  }
});

test('a menu probe can warm settings but expired and superseded catalog responses cannot be reused', async () => {
  const { createProviderDiscovery } = await import('../public/agent-provider-discovery.js');
  let now = 1;
  const cache = createProviderDiscovery(() => now);
  const pending = Promise.withResolvers();
  const old = cache.bind('A', () => true, () => pending.promise);
  const delayed = old.probe();
  const current = cache.bind('B', () => true, async () => profile('yes'));
  await current.probe();
  pending.resolve(profile('local'));
  await delayed;
  assert.equal(old.preview(), null);
  assert.equal(current.preview().result.evidence.account, 'yes');
  now += 301000;
  assert.equal(current.preview(), null);
  await current.probe();
  cache.clear();
  assert.equal(current.preview(), null);
});

test('Pi models stay independently readable while CLI discovery is pending', async t => {
  const host = document.querySelector('main');
  let close;
  t.after(() => { close?.(); host.replaceChildren(); });
  const discovery = Promise.withResolvers();
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
    cwd: 'Project', current: () => true, probe: () => discovery.promise,
    read: async () => ({ readStatus: 'success', model: { provider: 'local', id: 'local-pi' },
      thinkingLevel: 'diagnostic-effort', levels: null, catalogValid: true,
      models: [model('local', 'local-pi', 'Local Pi model')] }),
  }));
  const pi = host.querySelector('[data-agent=pi-runtime]');
  assert.equal(host.querySelector('[data-agent=codex]').disabled, true);
  pi.click();
  await tick();
  const details = host.querySelector('.agent-provider-details');
  assert.match(details.textContent, /Local Pi model/);
  assert.doesNotMatch(details.textContent, privateDiagnostics);
  assert.doesNotMatch(details.textContent, /diagnostic-effort|正在读取|Loading/);
  discovery.resolve(profile());
  await tick();
  assert.equal(pi.getAttribute('aria-pressed'), 'true');
  assert.equal(host.querySelector('[data-agent=codex]').disabled, false);
  assert.match(details.textContent, /Local Pi model/);
});

test('a resumed history entry re-reads providers after the obsolete probe releases', async t => {
  const host = document.querySelector('main');
  let close, captures = 0, resumed = false;
  t.after(() => { close?.(); host.replaceChildren(); });
  const pending = Promise.withResolvers();
  const history = { current: () => !resumed, resumeState: () => resumed ? 'ready' : 'dormant', probe: () => pending.promise };
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () =>
    ++captures === 1 ? history : capture(profile('yes'))());
  resumed = true;
  pending.resolve(profile('local'));
  await tick();
  assert.equal(captures, 2);
  assert.match(host.querySelector('[data-agent=codex]').textContent, /已认证|Authenticated/);
});

test('a provisional owner becomes ready after discovery and releases its provider listener exactly once', async t => {
  const host = document.querySelector('main');
  let close, captures = 0, resumed = false, releases = 0;
  const watchers = new Set();
  t.after(() => { close?.(); host.replaceChildren(); });
  const history = {
    current: () => false, resumeState: () => resumed ? 'ready' : 'starting',
    probe: async () => profile('local'),
    watchResume(listener) {
      watchers.add(listener);
      return () => { releases++; watchers.delete(listener); };
    },
  };
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () =>
    ++captures === 1 ? history : capture(profile('yes'))());
  await tick();
  assert.match(host.querySelector('[role=status]').textContent, /正在恢复会话|Resuming session/);
  assert.equal(watchers.size, 1);
  for (const listener of watchers) listener();
  assert.equal(captures, 1);
  resumed = true;
  for (const listener of watchers) listener();
  await tick();
  assert.equal(captures, 2);
  assert.equal(watchers.size, 0);
  assert.match(host.querySelector('[data-agent=codex]').textContent, /已认证|Authenticated/);
  close();
  close = null;
  assert.equal(releases, 1);
});

test('failed automatic resume ends the loading message and reloads defaults once back in dormant history', async t => {
  const host = document.querySelector('main');
  let close, listener, captures = 0, state = 'starting';
  t.after(() => { close?.(); host.replaceChildren(); });
  const history = {
    current: () => false, resumeState: () => state, probe: async () => profile('local'),
    watchResume(fn) { listener = fn; return () => { listener = null; }; },
  };
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () =>
    ++captures === 1 ? history : capture(profile('local'))());
  await tick();
  const message = host.querySelector('[role=status]');
  assert.match(message.textContent, /正在恢复会话|Resuming session/);
  state = 'failed';
  listener();
  assert.match(message.textContent, /恢复未完成|could not be resumed/i);
  assert.equal(host.querySelector('.settings-card-heading-row button').disabled, false);
  assert.equal(captures, 1);
  state = 'dormant';
  listener();
  await tick();
  assert.equal(captures, 2);
  assert.equal(listener, null);
  assert.equal(message.textContent, '');
  assert.ok(host.querySelector('[data-agent=pi-runtime]'));
});

test('inactive history reads its model catalog by scope, preserves preference warnings and never starts Pi', async t => {
  const { readProjectSettings } = await import('../public/agent-project-settings.js');
  const { EMPTY_API_KEY_NOTICE } = await import('../public/model-config-status.js');
  const host = document.querySelector('main');
  const original = globalThis.fetch;
  let close, count = 0;
  t.after(() => { globalThis.fetch = original; close?.(); host.replaceChildren(); });
  const scope = { conversationId: 'older', workspaceId: 'workspace', workspaceEpoch: '1', owner: null };
  const preferred = { ...model('local-default', 'preferred', 'Preferred catalog model'), previewThinkingLevels: ['low', 'high'] };
  let reply = { ok: true, scope, models: [preferred], defaultModel: preferred, thinkingLevel: 'diagnostic-effort' };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/project-config/model-options');
    assert.equal(init.method ?? 'GET', 'GET');
    assert.deepEqual(JSON.parse(init.headers['X-Pi-Gui-Project-Scope']), scope);
    count++;
    return { ok: true, json: async () => reply };
  };
  const project = { ...capture(profile())(), cwd: 'previous', read: () => readProjectSettings(
    { conversationId: scope.conversationId, workspace: scope }, null, null, true) };
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => project);
  await tick();
  const details = host.querySelector('.agent-provider-details');
  const read = async () => { host.querySelector('[data-agent=pi-runtime]').click(); await tick(); };
  await read();
  assert.match(details.textContent, /Preferred catalog model/);
  assert.doesNotMatch(details.textContent, privateDiagnostics);
  assert.doesNotMatch(details.textContent, /项目默认配置|Project defaults|diagnostic-effort/);
  reply = { ok: true, scope, models: [preferred], defaultModel: null, notice: 'Preference unavailable' };
  await read();
  assert.match(details.textContent, /Preference unavailable/);
  assert.match(details.textContent, /Preferred catalog model/, 'a preference warning must not discard a valid catalog');
  reply = { ok: true, scope, models: [], configurationIssue: 'empty_api_key', notice: EMPTY_API_KEY_NOTICE };
  await read();
  assert.match(details.textContent, /apiKey/);
  assert.doesNotMatch(details.textContent, /Preferred catalog model/);
  reply = { ok: true, scope: { ...scope, workspaceEpoch: '2' }, models: [preferred], defaultModel: preferred };
  await read();
  assert.match(details.textContent, /尚未确认|unconfirmed/);
  assert.equal(count, 4);
});

test('Pi reads the current project catalog on refresh and ignores late reads after navigation', async t => {
  const host = document.querySelector('main');
  let close, project;
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => project);
  const refresh = host.querySelector('.settings-card-heading-row button');
  const details = host.querySelector('.agent-provider-details');
  const select = id => host.querySelector('[data-agent="' + id + '"]').click();
  const data = { readStatus: 'success', model: { provider: 'diagnostic-provider', id: 'diagnostic-model' },
    thinkingLevel: 'diagnostic-effort', levels: ['off', 'medium'], catalogValid: true,
    models: [model('example', 'first-model', 'First catalog model'), model('example', 'second-model', 'Second catalog model')] };
  assert.equal(refresh.disabled, false);
  project = { ...capture(profile())(), cwd: 'Project-A', read: async () => null };
  refresh.click();
  await tick();
  select('pi-runtime');
  await tick();
  assert.match(details.textContent, /尚未确认|unconfirmed/);
  project = { ...project, cwd: 'Project-B', read: async () => data };
  refresh.click();
  await tick();
  assert.match(details.textContent, /First catalog model/);
  assert.match(details.textContent, /Second catalog model/);
  assert.doesNotMatch(details.textContent, /Project-A|Project-B/);
  assert.doesNotMatch(details.textContent, /diagnostic-/);
  assert.doesNotMatch(details.textContent, privateDiagnostics);
  const late = Promise.withResolvers();
  project.read = () => late.promise;
  select('pi-runtime');
  select('codex');
  late.resolve(data);
  await tick();
  assert.doesNotMatch(details.textContent, /First catalog model|Second catalog model|diagnostic-/);
  assert.ok(host.querySelector('.agent-provider-checked').textContent);
  project.current = () => false;
  select('pi-runtime');
  assert.equal(details.textContent, '');
  assert.equal(host.querySelector('.agent-provider-checked').textContent, '');
  assert.match(host.querySelector('[role=status]').textContent, /会话已变化|session changed/);
});

test('Pi can show a draft catalog after an external probe failure without presenting session diagnostics', async t => {
  const host = document.querySelector('main');
  let close;
  t.after(() => { close?.(); host.replaceChildren(); });
  const project = { cwd: 'Draft', current: () => true, probe: async () => { throw Error('unavailable'); },
    read: async () => ({ preview: true, readStatus: 'unconfirmed', catalogValid: true,
      models: [model('draft-provider', 'draft-model', 'Draft catalog model')],
      model: { providerId: 'diagnostic-provider', modelId: 'diagnostic-model' } }) };
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => project);
  await tick();
  const details = host.querySelector('.agent-provider-details');
  assert.match(details.textContent, /Draft catalog model/);
  assert.doesNotMatch(details.textContent, /草稿预览|Draft preview|diagnostic-/);
  assert.doesNotMatch(details.textContent, privateDiagnostics);
  for (const extra of [{ pending: true }, { writeUnconfirmed: true }, { catalogValid: false }]) {
    const data = await project.read();
    project.read = async () => ({ ...data, ...extra });
    host.querySelector('.settings-card-heading-row button').click();
    await tick();
    assert.doesNotMatch(details.textContent, /Draft catalog model/);
    assert.match(details.textContent, /尚未确认|unconfirmed|未能读取|Could not load|Unavailable/i);
    project.read = async () => data;
  }
});

test('Pi distinguishes an unavailable catalog from a successful empty catalog and keeps partial warnings', async t => {
  const host = document.querySelector('main');
  let close;
  let data = { readStatus: 'success', catalogValid: false, models: [] };
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
    ...capture(profile())(), read: async () => data,
  }));
  await tick();
  const details = host.querySelector('.agent-provider-details');
  const read = async () => { host.querySelector('[data-agent=pi-runtime]').click(); await tick(); };
  await read();
  const unavailable = details.textContent;
  assert.match(unavailable, /尚未确认|unconfirmed|未能读取|Could not load|Unavailable/i);
  assert.doesNotMatch(unavailable, /暂无.*模型|No models|0 models/i);
  data = { readStatus: 'success', catalogValid: true, models: [] };
  await read();
  assert.match(details.textContent, /暂无.*模型|没有.*模型|No models/i);
  assert.notEqual(details.textContent, unavailable);
  data = { readStatus: 'success', catalogValid: true,
    models: [model('partial', 'one', 'Partial catalog model')], notice: 'Partial catalog warning' };
  await read();
  assert.match(details.textContent, /Partial catalog warning/);
  assert.match(details.textContent, /Partial catalog model/);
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
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, capture(result));
  await tick();
  assert.equal(host.querySelector('[data-agent=pi]'), null);
  assert.equal(host.querySelector('[aria-pressed=true]').dataset.agent, 'claude');
  const details = host.querySelector('.agent-provider-details');
  details.querySelector('.agent-provider-toolbar [aria-expanded=false]').click();
  const input = details.querySelector('form input');
  assert.equal(input.closest('form').hidden, false);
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
  details.querySelector('.agent-provider-model[title="' + custom + '"] [role=switch]').click();
  details.querySelector('button[aria-label$="' + custom + '"]').click();
  assert.deepEqual(selector.customModels('claude'), []);
  assert.equal(selector.primaryDirectory(result).entries.some(e => e.row.id === custom), false);
  details.querySelector('.agent-provider-toolbar [aria-expanded=false]').click();
  details.querySelector('form input').value = custom;
  details.querySelector('form button').click();
  assert.equal(details.querySelector('.agent-provider-model[title="' + custom + '"] [role=switch]').getAttribute('aria-checked'), 'true');
  result.catalog.models.push({ ...result.catalog.models.find(row => row.agent === 'claude'),
    id: custom, name: 'From CLI', source: 'configuration' });
  host.querySelector('.settings-card-heading-row button').click();
  await tick();
  const clear = details.querySelector('.agent-provider-model[title="' + custom + '"] .btn');
  assert.match(clear.textContent, /清除本机记录|Clear saved ID/);
  clear.click();
  assert.deepEqual(selector.customModels('claude'), []);
  assert.match(details.textContent, /From CLI/);
  details.querySelector('.agent-provider-toolbar [aria-expanded=false]').click();
  details.querySelector('form input').value = '-args';
  details.querySelector('form button').click();
  assert.match(host.querySelector('[role=status]').textContent, /请输入|Enter a valid/);
  host.querySelector('[data-agent=pi-runtime]').click();
  await tick();
  assert.equal(host.querySelector('[role=status]').textContent, '');
});

test('refresh drops stale update checks, preserves search and confirms only supported updates with Pi last', async t => {
  const host = document.querySelector('main');
  let close, pending = Promise.withResolvers(), checking = 0, accepted = false, show = true;
  const issued = [], prompts = [];
  const pi = { id: 'pi-runtime', state: 'available', current: '1.0.0', latest: '1.1.0', ticket: 'pi', unverified: true };
  const rows = [pi, { id: 'claude', kind: 'native', state: 'available', current: '2.0.0', latest: '2.1.0', ticket: 'claude' },
    { id: 'codex', state: 'incompatible', current: '0.180.0', latest: '0.190.0' },
    { id: 'gemini', state: 'error' }];
  const fresh = Promise.withResolvers();
  t.after(() => { close?.(); host.replaceChildren(); });
  showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
    current: () => true, probe: async () => profile(),
    read: async () => ({ catalogValid: true, models: Array.from({ length: 17 }, (_, i) => model('fixture', 'model-' + i)) }),
    async updates(method, params) {
      if (method === 'check') {
        checking++;
        if (checking === 1) return pending.promise;
        if (checking === 2) return fresh.promise;
        return { rows: show ? structuredClone(rows) : [] };
      }
      issued.push(params);
      return { state: params.ticket === 'pi' ? 'updated' : 'unverified' };
    },
  }), async options => { prompts.push(options); return accepted; });
  await tick();
  const all = host.querySelector('.agent-provider-update-all');
  assert.ok(all.hidden);
  host.querySelector('.agent-provider-actions button').click();
  await tick();
  host.querySelector('[data-agent=pi-runtime]').click();
  await tick();
  const search = host.querySelector('.agent-provider-search');
  search.value = 'model-16';
  search.focus();
  search.oninput();
  fresh.resolve({ rows: structuredClone(rows) });
  await tick();
  pending.resolve({ rows: [] });
  await tick();
  assert.equal(document.activeElement, search);
  assert.equal(host.querySelectorAll('.agent-provider-model:not([hidden])').length, 1);
  assert.equal(all.hidden, false);
  assert.equal(host.querySelectorAll('.agent-provider-list [data-icon=update]').length, 3);
  host.querySelector('[data-agent=codex]').click();
  assert.equal(host.querySelector('.agent-provider-upgrade button'), null);
  assert.match(host.querySelector('.agent-provider-upgrade').textContent, /0\.190\.0/);
  all.click();
  await tick();
  assert.equal(issued.length, 0);
  assert.deepEqual(prompts[0].details.map(item => item.label), ['Pi', 'Claude Code']);
  assert.match(prompts[0].message, /停止当前 Pi|Pi will stop/);
  assert.match(prompts[0].message, /兼容验收|fully tested/);
  show = false;
  accepted = true;
  all.click();
  all.click();
  await tick();
  assert.deepEqual(issued, [{ ticket: 'claude', confirm: true }, { ticket: 'pi', confirm: true }]);
  assert.ok(all.hidden);
  assert.equal(host.querySelectorAll('.agent-provider-list [data-icon=update]').length, 0);
  assert.match(host.textContent, /未能验证|unverified/);
});

test('reopening provider settings during a confirmed upgrade follows completion without a second install', async t => {
  const host = document.querySelector('main');
  const receipt = Promise.withResolvers();
  let close, checks = 0, installs = 0, probes = 0;
  const open = () => showAgentProviders((render, dispose) => { close = dispose; render(host); }, () => ({
    current: () => true, probe: async () => { probes++; return profile(); },
    async updates(method) {
      if (method === 'check') return { rows: checks++ === 0 ? [
        { id: 'claude', state: 'available', current: '1.0.0', latest: '2.0.0', ticket: 'claude', kind: 'native' },
      ] : [] };
      installs++;
      return receipt.promise;
    },
  }), async () => true);
  t.after(() => { close?.(); host.replaceChildren(); });
  open();
  await tick();
  host.querySelector('.agent-provider-update-all').click();
  await tick();
  assert.equal(installs, 1);
  close();
  host.replaceChildren();
  open();
  await tick();
  assert.equal(probes, 1);
  assert.match(host.textContent, /正在更新|Updating/);
  receipt.resolve({ state: 'updated' });
  await tick();
  assert.equal(probes, 2);
  assert.equal(checks, 2);
  assert.equal(installs, 1);
  assert.match(host.textContent, /已更新 Claude Code|Updated Claude Code/);
  assert.ok(host.querySelector('.agent-provider-update-all').hidden);
});
