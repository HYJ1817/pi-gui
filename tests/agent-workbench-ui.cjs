'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { selectionFor, selectionOf, workbenchCatalog } = require('../server/agent-platform/catalog.js');
const { modelList } = require('../public/agent-model-list.js');

const grok = 'grok/grok-4.7', pi = 'magpie/' + grok, workbuddy = 'workbuddy/deepseek-v4.1-flash';
const id = 'fixture-chat-A';
const tick = () => new Promise(resolve => setImmediate(resolve));
const globals = new Map();
let dom, mountConversations, setUiLanguage, agentDirectory;
before(async () => {
  dom = new JSDOM('<main></main>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.fetch = async () => { throw Error('Offline fixture'); };
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'CustomEvent', 'Event', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'fetch']) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: w[key], configurable: true });
  }
  ({ mountConversations } = await import('../public/agent-conversations.js'));
  ({ agentDirectory } = await import('../public/agent-selector.js'));
  ({ setUiLanguage } = await import('../public/ui-language.js'));
});
after(() => {
  dom.window.close();
  for (const [key, previous] of globals) {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else delete globalThis[key];
  }
});

// Consume the production catalog. The host evidence, read summary, live and
// terminal shapes follow server/agent-platform/{index,conversations}.js.
function probe({ codex = true, isolatedPi = true, enabled = true } = {}) {
  const result = codex ? { available: true, reason: '', evidence: { source: 'codex', transport: 'stdio',
    scope: 'dedicated', account: 'local', production: true, handshake: 'yes', catalog: 'yes', version: '0.180.0' },
  models: [workbuddy, grok].map(id => ({ id, name: 'Same display name' })) } :
    { available: false, reason: 'qualification_required', models: [] };
  return { ...result, catalog: workbenchCatalog(result, { available: isolatedPi, version: '1.12.0', model: pi }, enabled) };
}
function answer(params, previous, context = 'fresh', status = 'completed') {
  const { model, prompt, commandId } = params;
  const execution = { ...selectionOf(params), context };
  const turn = { prompt, text: 'answer ' + prompt, denied: 0, turnId: crypto.randomUUID(), status, execution };
  return { id: params.id || id, title: 'Chat A', revision: params.revision + 1, model, commandId, execution,
    status: 'idle', driverScope: 'dedicated', cleanupPending: false, cleanupRetryable: false,
    turns: [...(previous?.turns || []), turn], live: null };
}
function previous(model = grok) {
  return answer({ id, prompt: 'history', commandId: crypto.randomUUID(), revision: 0, model,
    selection: selectionFor(model === pi ? 'pi' : 'codex', model) });
}
const host = () => document.querySelector('main');
const get = name => (name === 'search' ? document : host()).querySelector('[data-conversation="' + name + '"]');
const field = name => host().querySelector('[data-field="' + name + '"]');
const value = name => field(name).dataset.value;
const text = selector => document.querySelector(selector).textContent;
const options = () => [...document.querySelectorAll('.ac-model-option')];
const option = id => options().find(node => node.dataset.value === id);
const rect = () => ({ top: 100, left: 10, right: 190, bottom: 134, width: 180, height: 34 });
async function open(name) {
  const trigger = field(name);
  assert(trigger && !trigger.disabled && !trigger.closest('[hidden]'), name);
  trigger.getBoundingClientRect = rect;
  trigger.click();
  await tick();
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
}
const group = id => document.querySelector('.model-rail-item[data-agent="' + id + '"]');
const chosen = () => field('codex-model').dataset.agent;
async function choose(agent, id) {
  await open('codex-model');
  const source = group(agent);
  assert(source, agent);
  source.click();
  const node = option(id);
  assert(node && !node.disabled, agent + ' ' + id);
  node.click();
  await tick();
}
function fill(value, name = 'prompt') {
  const input = get(name);
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}
async function click(name) {
  const button = get(name);
  assert(button && !button.disabled && !button.closest('[hidden]'), name);
  button.click();
  await tick();
}
async function mount(t, opts = {}) {
  const calls = [], sends = [];
  const data = { chats: [], profile: probe(), ...opts };
  const owner = mountConversations(host(), {
    chat: opts.chat !== false, projectPi: opts.projectPi, material: opts.material,
    async invoke(method, params) {
      calls.push(method);
      if (method === 'probe') return typeof data.profile === 'function' ? data.profile() : data.profile;
      if (method === 'prepareHandoff') return data.prepare(params);
      if (method === 'read') {
        if (params.id) return data.chats.find(chat => chat.id === params.id);
        return { items: data.chats.map(({ turns, live, ...summary }) => summary) };
      }
      assert.equal(method, 'submit');
      sends.push(params);
      if (data.submit) return data.submit(params);
      const row = answer(params, data.chats.find(chat => chat.id === params.id));
      data.chats = [row, ...data.chats.filter(chat => chat.id !== row.id)];
      return row;
    },
  });
  t.after(() => { owner.dispose(); setUiLanguage('zh-CN'); });
  await owner.ready;
  return { owner, calls, sends, data };
}

test('model list distinguishes services within a driver and drivers sharing a service', () => {
  const { catalog } = probe();
  const directory = agentDirectory(catalog, null, new Set([workbuddy, grok]));
  const [buddy, codexGrok, piGrok] = directory.entries;
  const rows = modelList(directory.entries);
  assert.deepEqual(rows, [
    { entry: buddy, label: 'Same display name', source: 'WorkBuddy', favorite: false },
    { entry: codexGrok, label: 'Same display name', source: 'Grok', favorite: false },
    { entry: piGrok, label: 'Grok 4.7', source: '', favorite: false },
  ]);
  for (const { entry } of rows) {
    assert.equal(directory.resolve(directory.choose(entry)), entry);
    assert.deepEqual(directory.selection(directory.choose(entry)), selectionFor(entry.driver.id, entry.row.id));
  }

  catalog.models.find(m => m.id === pi).name = 'Same display name';
  assert.deepEqual(modelList(directory.entries).map(r => r.source), ['WorkBuddy', 'Grok · Codex', 'Grok · Pi']);
  const shared = modelList(directory.entries, { agent: 'codex', query: '  gRoK  ' });
  assert.deepEqual(shared.map(r => r.source), ['Codex', 'Pi']);
  assert.equal(shared[0].entry, codexGrok);
  assert.equal(shared[1].entry, piGrok);
  const namesakes = [codexGrok, piGrok].map(entry => ({ ...entry, driver: { ...entry.driver, name: 'Studio' } }));
  assert.deepEqual(modelList(namesakes).map(item => item.source), ['Studio · codex', 'Studio · pi']);
  assert.deepEqual(modelList(directory.entries, { agent: 'pi', query: '  ' }),
    [{ entry: piGrok, label: 'Same display name', source: '', favorite: false }]);
});

test('model list preserves project rows and scopes favorites to exact keys across agents and services', () => {
  const driver = { id: 'pi-runtime', name: 'Project Pi', enabled: true, available: true };
  const providers = ['East', 'West'].map(name => ({ id: 'project-' + name, name, enabled: true, available: true }));
  const models = providers.map(p => ({ id: grok, name: '', provider: p.id, agent: driver.id,
    reasoning: ['high'], tools: [], permission: 'project', available: true }));
  const directory = agentDirectory(probe().catalog, { agents: [driver], providers, models }, new Set([grok]));
  const { entries } = directory;
  const [, independent, , east, west] = entries;
  const favorites = Object.freeze([west.key, independent.key, west.key, 'stale', grok]);
  const snapshot = structuredClone(entries);
  const project = modelList(entries, { agent: driver.id, favorites });
  assert.deepEqual(project, [
    { entry: east, label: grok, source: 'East', favorite: false },
    { entry: west, label: grok, source: 'West', favorite: true },
  ]);
  assert.equal(project[1].entry.row, models[1]);
  assert.equal(directory.selection(directory.choose(project[1].entry)), null);
  const saved = modelList(entries, { agent: 'favorites', favorites });
  assert.deepEqual(saved.map(r => r.entry), [independent, west]);
  assert(saved.every(r => r.favorite && !r.source));
  assert.deepEqual(modelList(entries, { agent: 'favorites', favorites, query: 'EAST project pi' }),
    [{ entry: east, label: grok, source: '', favorite: false }]);
  assert.deepEqual(modelList(entries, { query: 'not-found' }), []);
  assert.deepEqual(modelList(entries, { agent: 'favorites' }), []);
  assert.deepEqual(entries, snapshot);

  providers[1].name = providers[0].name;
  const aliases = agentDirectory(null, { agents: [driver], providers, models }, new Set());
  assert.deepEqual(modelList(aliases.entries).map(r => r.source), ['project-East', 'project-West']);
});

test('model list never restores unqualified, disabled, missing or mismatched service routes', () => {
  const { catalog } = probe();
  const blocked = agentDirectory(catalog, null, new Set()).entries;
  assert.deepEqual(modelList(blocked).map(r => r.entry.row.id), [pi]);
  assert.deepEqual(modelList(blocked, { agent: 'favorites', favorites: [blocked[1].key] }), []);
  catalog.providers.find(p => p.id === 'grok').enabled = false;
  const qualified = new Set([workbuddy, grok]);
  const entries = agentDirectory(catalog, null, qualified).entries;
  assert.deepEqual(modelList(entries), [{ entry: entries[0], label: 'Same display name', source: '', favorite: false }]);
  catalog.providers = catalog.providers.filter(p => p.id !== 'grok');
  catalog.models.find(m => m.id === grok).provider = 'workbuddy';
  assert.deepEqual(modelList(agentDirectory(catalog, null, qualified).entries, { query: 'grok' }), []);
});

test('model list excludes ambiguous keys before search, group and favorite filters', () => {
  const { catalog } = probe({ isolatedPi: false });
  const qualified = new Set([workbuddy, grok]);
  const [buddy, original] = agentDirectory(catalog, null, qualified).entries;
  catalog.models.push({ ...original.row, name: 'Another name' });
  const entries = agentDirectory(catalog, null, qualified).entries;
  assert.equal(entries[1].available, false);
  assert.deepEqual(modelList(entries).map(r => r.entry), [entries[0]]);
  const duplicate = { ...original, row: { ...original.row, name: 'Another name' } };
  assert.deepEqual(modelList([original, duplicate], { query: 'another' }), []);
  assert.deepEqual(modelList([original, entries[1]], { agent: 'favorites', favorites: [original.key] }), []);
  assert.deepEqual(modelList([buddy, buddy, { ...original, key: '' }], { agent: 'codex' }), []);
});

test('explicit probe, disabled adapters, keyboard and IME search across real routes and capabilities', async t => {
  const { calls } = await mount(t, { chat: false });
  assert.deepEqual(calls, ['read']);
  await click('probe');
  assert.equal(host().querySelectorAll('.ac-setup').length, 1);
  assert(host().querySelector('.ac-setup').hidden);
  assert.equal(field('agent-provider'), null);
  assert.equal(field('agent'), null);
  assert.equal(chosen(), 'codex');
  assert(!get('search'));
  assert.equal(field('codex-model').querySelector('svg').dataset.icon, 'codexBrand');
  assert.match(field('codex-model').getAttribute('aria-label'), /Codex.*Same display name/);
  assert.doesNotMatch(field('codex-model').textContent, /Codex|Agent|默认|权限/);
  await open('codex-model');
  assert.equal(group('claude'), null);
  assert.equal(group('antigravity'), null);
  assert.equal(group('raccoon'), null);
  assert.match(text('.ac-facts'), /Antigravity.*不支持/);
  assert.match(text('.ac-facts'), /Raccoon.*模型不可用/);
  assert.match(option(grok).textContent, /Same display name.*Grok/);
  assert.match(option(workbuddy).textContent, /Same display name.*WorkBuddy/);
  group('pi').click();
  assert.equal(chosen(), 'codex');
  assert.equal(value('codex-model'), workbuddy);
  assert(option(pi) && !option(grok));
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement, field('codex-model'));
  await open('codex-model');
  const search = get('search');
  search.focus();
  search.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }));
  fill('no-such-service', 'search');
  assert.equal(document.querySelector('.ac-results').hidden, true);
  search.dispatchEvent(new window.CompositionEvent('compositionend', { bubbles: true }));
  assert.match(text('.ac-results'), /没有匹配/);
  assert.equal(document.activeElement, search);
  fill('Claude', 'search');
  assert.match(text('.ac-results'), /Claude.*不支持/);
  fill('gRoK resume', 'search');
  assert.match(text('.ac-results'), /匹配模型 1/);
  assert.equal(value('codex-model'), workbuddy);
  field('codex-model').getBoundingClientRect = rect;
  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await tick();
  assert(!option(pi));
  assert(option(grok) && !option(grok).disabled);
  option(grok).click();
  await tick();
  assert.equal(value('codex-model'), grok);
  assert.equal(get('search'), null);
  assert.equal(document.activeElement, field('codex-model'));
  assert(field('agent-reasoning').disabled && field('agent-reasoning').closest('[hidden]'));
  assert.equal(value('agent-reasoning'), 'default');
  assert.match(text('.ac-details'), /上下文窗口 未知.*费用 未知.*预算 未知/);
  assert.match(text('.ac-details'), /本机路由.*0\.180\.0.*续接/);
  assert(host().querySelector('.ac-details .ds-settings-row-flat-no-divider'));
  assert.deepEqual(calls, ['read', 'probe']);
});

test('favorites keep exact identities across probes, an inactive visit cannot commit a choice', async t => {
  const { calls, sends, owner, data } = await mount(t, { chats: [previous()] });
  await click('probe');
  await open('codex-model');
  const star = id => option(id)?.parentNode.querySelector('[aria-pressed]');
  assert.equal(star(grok).getAttribute('aria-pressed'), 'false');
  star(grok).click();
  assert.equal(star(grok).getAttribute('aria-pressed'), 'true');
  group('pi').click();
  star(pi).click();
  group('favorites').click();
  assert.deepEqual(options().map(n => n.dataset.value), [grok, pi]);
  assert.equal(value('codex-model'), workbuddy);
  fill('grok', 'search');
  const escape = () => get('search').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  escape();
  assert.equal(get('search').value, '');
  escape();
  assert.equal(get('search'), null);
  await click('probe');
  await open('codex-model');
  group('favorites').click();
  assert.deepEqual(options().map(n => n.dataset.value), [grok, pi]);
  const stale = option(pi);
  owner.selectChat(id);
  await tick();
  assert.equal(get('search'), null);
  stale.click();
  assert.equal(value('codex-model'), grok);
  data.profile = probe({ isolatedPi: false });
  await click('probe');
  await open('codex-model');
  group('favorites').click();
  assert(!option(pi));
  assert.equal(document.querySelectorAll('.ac-remove-stale').length, 1);
  document.querySelector('.ac-remove-stale').click();
  assert(!document.querySelector('.ac-remove-stale'));
  star(grok).click();
  assert.equal(options().length, 0);
  assert(calls.every(m => m === 'read' || m === 'probe'));
  assert.deepEqual(sends, []);
});

test('a primary picker applies only an exact, current independent route and never sends an old review', async t => {
  const { owner, calls, sends } = await mount(t);
  const route = selectionFor('pi', pi);
  fill('unsent independent draft');
  assert.equal(await owner.selectRoute(route, probe(), () => true), true);
  assert.equal(value('codex-model'), pi);
  assert.equal(get('prompt').value, 'unsent independent draft');
  await click('review');
  assert.equal(await owner.selectRoute(selectionFor('codex', grok), probe(), () => true), true);
  get('confirm').click();
  assert.equal(value('codex-model'), grok);
  assert.equal(text('.ac-summary'), '');
  assert.equal(await owner.selectRoute(route, probe(), () => false), false);
  assert.equal(value('codex-model'), grok);
  assert.equal(await owner.selectRoute(route, probe({ isolatedPi: false }), () => true), false);
  assert.equal(get('review').disabled, true);
  assert.equal(get('prompt').value, 'unsent independent draft');
  assert.deepEqual(calls, ['read']);
  assert.deepEqual(sends, []);
});

test('late independent picker discovery cannot select a route after leaving and reopening the same chat', async t => {
  const gate = Promise.withResolvers();
  const { owner, sends } = await mount(t, { chats: [previous()], projectPi: {
    catalog: () => gate.promise, select: assert.fail,
  } });
  const pending = owner.selectRoute(selectionFor('pi', pi), probe(), () => true);
  await tick();
  owner.selectChat(id);
  await tick();
  owner.selectChat('');
  await tick();
  gate.resolve({ providers: [], agents: [], models: [] });
  assert.equal(await pending, false);
  assert.notEqual(field('codex-model')?.dataset.agent, 'pi');
  assert.equal(get('review').disabled, true);
  assert.deepEqual(sends, []);
});

test('a vanished default never silently reroutes a draft to a different agent', async t => {
  const { data, sends } = await mount(t);
  await click('probe');
  assert.equal(value('codex-model'), workbuddy);
  fill('keep this draft');
  data.profile = probe({ codex: false });
  await click('probe');
  assert.equal(value('codex-model'), workbuddy);
  assert.equal(chosen(), 'codex');
  assert.equal(get('review').disabled, true);
  assert.equal(get('prompt').value, 'keep this draft');
  assert.match(field('codex-model').title, /不可用/);
  await choose('pi', pi);
  assert.equal(text('.ac-model-name'), 'Grok 4.7');
  assert.match(field('codex-model').title, /Pi.*magpie\/grok\/grok-4.7/);
  assert.equal(get('review').disabled, false);
  data.profile = probe({ enabled: false });
  await click('probe');
  assert.equal(get('review').disabled, true);
  await open('codex-model');
  assert.match(text('.model-menu-empty'), /没有可用模型/);
  assert.equal(sends.length, 0);
});

test('favorites survive blocked local writes and keyboard navigation stays in the chosen group', async t => {
  const { sends } = await mount(t);
  const proto = window.Storage.prototype;
  const set = proto.setItem;
  proto.setItem = () => { throw Error('storage denied'); };
  t.after(() => { proto.setItem = set; });
  const key = value => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',
    { key: value, bubbles: true, cancelable: true }));
  await click('probe');
  await open('codex-model');
  group('codex').focus();
  key('ArrowDown');
  assert.equal(document.activeElement, group('pi'));
  key('ArrowRight');
  assert.equal(document.activeElement, option(pi));
  assert.equal(chosen(), 'codex');
  key('ArrowRight');
  assert(document.activeElement.matches('.ac-favorite'));
  document.activeElement.click();
  key('ArrowLeft');
  key('ArrowLeft');
  assert.equal(document.activeElement, group('pi'));
  key('Escape');
  assert.equal(document.activeElement, field('codex-model'));
  await open('codex-model');
  group('favorites').click();
  assert.deepEqual(options().map(n => n.dataset.value), [pi]);
  option(pi).nextElementSibling.click();
  assert.equal(options().length, 0);
  fill('Grok 4.7 Pi', 'search');
  key('Enter');
  assert.equal(chosen(), 'pi');
  assert.equal(document.activeElement, field('codex-model'));
  assert.equal(sends.length, 0);
});

test('project reasoning appears only for supported levels and stays bound to the project model', async t => {
  const provider = { id: 'local', name: 'Local', enabled: true, available: true };
  const agent = { ...provider, id: 'pi-runtime', name: 'Project Pi' };
  const row = { id: 'native', name: 'Native', provider: provider.id, agent: agent.id,
    reasoning: ['off', 'medium'], tools: [], permission: 'project', available: true };
  const applied = [];
  const { sends } = await mount(t, { projectPi: {
    catalog: () => ({ providers: [provider], agents: [agent], models: [row] }),
    select: (model, level) => { applied.push([model, level]); return true; },
  } });
  await click('probe');
  await choose('pi-runtime', row.id);
  await open('agent-reasoning');
  document.querySelector('.ds-picker-option[data-value="medium"]').click();
  await tick();
  assert.equal(value('agent-reasoning'), 'medium');
  assert.equal(applied.length, 0);
  await click('project-pi');
  assert.deepEqual(applied, [[row, 'medium']]);
  await choose('pi', pi);
  assert(field('agent-reasoning').closest('[hidden]'));
  assert.equal(sends.length, 0);
});

test('route and runtime group keep actual provider, confirmation invalidates and selection is exact', async t => {
  const { sends } = await mount(t);
  await click('probe');
  await choose('codex', grok);
  assert.equal(chosen(), 'codex');
  assert.equal(value('codex-model'), grok);
  fill('first');
  await click('review');
  assert.match(text('.ac-summary'), /Codex 经本地 Magpie.*Grok.*额度/);
  assert.match(text('.ac-summary'), /新上下文.*不传递历史/);
  await choose('pi', pi);
  assert.equal(field('codex-model').dataset.provider, 'grok');
  assert.equal(value('codex-model'), pi);
  assert.equal(get('prompt').value, 'first');
  assert.equal(text('.ac-summary'), '');
  get('confirm').click();
  assert.equal(sends.length, 0);
  await choose('pi', pi);
  await click('review');
  assert.match(text('.ac-summary'), /Pi 经本地 Magpie.*Grok/);
  assert.doesNotMatch(text('.ac-summary'), /Codex/);
  await click('confirm');
  const { commandId, ...command } = sends[0];
  assert.match(commandId, /^[\da-f-]{36}$/);
  assert.deepEqual(command, { revision: 0, model: pi, prompt: 'first', confirm: true,
    selection: { agent: 'pi', model: pi, provider: 'grok', reasoning: 'default', tools: [], permission: 'isolated' } });
  assert.equal(value('codex-history'), id);
  await choose('codex', grok);
  fill('second');
  await click('review');
  assert.match(text('.ac-summary'), /新上下文/);
  await click('confirm');
  assert.deepEqual(sends[1].selection, selectionFor('codex', grok));
  assert.equal(sends[1].id, id);
  assert.equal(sends[1].revision, 1);
  const info = [...host().querySelectorAll('.ac-execution')].map(n => n.textContent);
  assert.equal(info.length, 2);
  const headers = host().querySelectorAll('details.ac-execution > summary');
  assert.equal(headers.length, 2);
  assert.match(headers[0].textContent, /Pi.*Grok 4.7/);
  assert.doesNotMatch(headers[0].textContent, /推理|magpie|无工具|默认/);
  assert.equal(headers[0].parentNode.open, false);
  headers[0].click();
  assert.equal(headers[0].parentNode.open, true);
  assert.match(info[0], /Pi.*grok.*magpie\/grok.*新上下文/);
  assert.match(info[1], /Codex.*grok\/grok.*新上下文/);
  fill('third');
  await click('review');
  assert.match(text('.ac-summary'), /续接当前上下文/);
  await choose('pi', pi);
  assert.deepEqual([...host().querySelectorAll('.ac-execution')].map(n => n.textContent), info);
});

test('running selection changes survive live polling, allocation and delayed terminal receipt', async t => {
  const pending = Promise.withResolvers();
  const { sends, data, owner } = await mount(t, { submit: () => pending.promise });
  await click('probe');
  await choose('codex', grok);
  fill('in flight');
  await click('review');
  await click('confirm');
  await choose('pi', pi);
  const params = sends[0], complete = answer(params);
  const { commandId, execution } = complete;
  assert.equal(chosen(), 'pi');
  assert.match(host().textContent, /本轮 Codex.*下次使用 独立 Pi/s);
  data.chats = [{ ...complete, status: 'running', revision: 0, turns: [],
    live: { commandId, execution, text: 'partial output', denied: 0 } }];
  await owner.refresh();
  assert.match(text('.ac-log'), /partial output/);
  assert.equal(chosen(), 'pi');
  assert(!get('interrupt').hidden);
  assert(get('review').disabled && get('prompt').readOnly);
  await choose('codex', workbuddy);
  await choose('pi', pi);
  pending.resolve(complete);
  await tick();
  assert.equal(value('codex-history'), id);
  assert.equal(value('codex-model'), pi);
  assert.equal(sends.length, 1);
  assert.match(text('.ac-execution'), /Codex.*grok\/grok/);
  fill('next');
  await click('review');
  assert.match(text('.ac-summary'), /Pi 经本地/);
  assert.match(text('.ac-summary'), /新上下文/);
  assert.deepEqual(params.selection, selectionFor('codex', grok));
});

test('old history and new turns remain attributable without a probe, drafts and next choices are per chat', async t => {
  const a = previous(), b = { ...previous(pi), id: 'fixture-chat-B' };
  const legacy = { ...a, id: 'fixture-legacy', execution: undefined,
    turns: [{ ...a.turns[0], execution: undefined }] };
  const resumed = answer({ ...a, prompt: 'follow-up', selection: selectionFor('codex', grok) }, a, 'resume', 'interrupted');
  const { owner, calls } = await mount(t, { chats: [resumed, b, legacy] });
  owner.selectChat(legacy.id);
  await tick();
  assert.match(text('.ac-execution'), /Codex.*grok\/grok.*旧记录/);
  assert.doesNotMatch(text('.ac-execution'), /推理|隔离|上下文/);
  owner.selectChat(id);
  await tick();
  assert.match(text('.ac-log'), /续接上下文.*已中断/);
  assert(calls.every(method => method === 'read'));
  await click('probe');
  await choose('pi', pi);
  fill('draft A');
  owner.selectChat(b.id);
  await tick();
  assert.equal(get('prompt').value, '');
  assert.equal(value('codex-model'), pi);
  await choose('codex', workbuddy);
  fill('draft B');
  owner.selectChat(id);
  await tick();
  assert.equal(value('codex-model'), pi);
  assert.equal(get('prompt').value, 'draft A');
  assert.doesNotMatch(text('.ac-log'), /magpie/);
  owner.selectChat(b.id);
  await tick();
  assert.equal(value('codex-model'), workbuddy);
  assert.equal(get('prompt').value, 'draft B');
});

test('late project Pi readback cannot navigate away from a newer independent visit, including A → B → A', async t => {
  const hold = Promise.withResolvers();
  const provider = { id: 'project-example', name: 'Project', enabled: true, available: true, modelCount: 1 };
  const agent = { ...provider, id: 'pi-runtime', name: 'Pi' };
  const row = { id: 'example', name: 'Example', provider: provider.id, agent: agent.id,
    reasoning: ['default'], tools: [], permission: 'project', available: true };
  let guard, returns = 0;
  const projectPi = {
    catalog: () => ({ providers: [provider], agents: [agent], models: [row] }),
    async select(model, level, currentVisit) {
      assert.equal(model, row);
      assert.equal(level, 'default');
      guard = currentVisit;
      await hold.promise;
      if (!guard()) return false;
      returns++;
      return true;
    },
  };
  const a = previous(), b = { ...previous(pi), id: 'fixture-chat-B' };
  const { owner, sends } = await mount(t, { chats: [a, b], projectPi });
  owner.selectChat(id);
  await tick();
  await click('probe');
  await choose('pi-runtime', row.id);
  await click('project-pi');
  assert.equal(guard(), true);
  owner.selectChat(b.id);
  await tick();
  assert.equal(guard(), false);
  owner.selectChat(a.id);
  await tick();
  assert.equal(guard(), false);
  hold.resolve();
  await tick();
  assert.equal(returns, 0);
  assert.equal(value('codex-history'), a.id);
  assert.deepEqual(sends, []);
});

function transfer(params, mode = 'full') {
  const through = params.revision;
  const from = mode === 'empty' || mode === 'resume' ? through : mode === 'delta' ? 1 : 0;
  const text = through === from ? '' : 'Prior context <img src=x onerror=bad()>\n';
  return { version: 1, mode, from, through, included: through - from, withheld: 0, omitted: 0,
    answers: through - from, bytes: Buffer.byteLength(text), text,
    proof: { version: 1, policy: params.policy, digest: '1'.repeat(64) } };
}

test('the host preview appears only on review and only its proof is submitted with the current draft', async t => {
  const preflights = [];
  const { owner, calls, sends } = await mount(t, { chats: [previous()], profile: { ...probe(), handoffVersion: 1 },
    prepare(params) { preflights.push(params); return transfer(params, params.policy === 'empty' ? 'empty' : 'full'); } });
  owner.selectChat(id);
  await tick();
  await click('probe');
  await choose('pi', pi);
  fill('new request');
  assert(!calls.includes('prepareHandoff'));
  await click('review');
  assert.deepEqual(preflights[0], { id, revision: 1, prompt: 'new request', model: pi, selection: selectionFor('pi', pi),
    policy: 'auto' });
  assert.equal(sends.length, 0);
  assert.match(text('.ac-summary'), /交接.*1 轮/);
  assert.doesNotMatch(text('.ac-summary'), /不传递历史/);
  assert.match(text('.ac-handoff pre'), /Prior context.*img/);
  assert.equal(host().querySelector('.ac-handoff img'), null);
  assert.equal(host().querySelector('.ac-handoff').open, false);
  host().querySelector('.ac-handoff summary').click();
  await click('without-history');
  assert.equal(preflights[1].policy, 'empty');
  assert.match(text('.ac-summary'), /仅发送本轮/);
  assert.doesNotMatch(host().textContent, /Prior context/);
  await click('restore-history');
  assert.equal(preflights[2].policy, 'auto');
  await click('confirm');
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].handoff, transfer(preflights[2]).proof);
  assert.equal(sends[0].prompt, 'new request');
  assert.doesNotMatch(JSON.stringify(sends), /Prior context|onerror/);
});

test('a late handoff preview does not steal an open model search', async t => {
  const gate = Promise.withResolvers();
  const { owner } = await mount(t, { chats: [previous()], profile: { ...probe(), handoffVersion: 1 },
    prepare: () => gate.promise });
  owner.selectChat(id);
  await tick();
  await click('probe');
  await choose('pi', pi);
  fill('keep the menu open');
  await click('review');

  await open('codex-model');
  const search = get('search');
  search.value = 'grok';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(document.activeElement, search);
  assert.equal(document.querySelector('.ac-model-menu'), search.closest('.ac-model-menu'));

  gate.resolve(transfer({ revision: 1, policy: 'auto' }));
  await tick();
  assert.equal(search.isConnected, true);
  assert.equal(document.activeElement, search);
  assert.equal(search.value, 'grok');
  assert.equal(document.querySelector('.ac-model-menu'), search.closest('.ac-model-menu'));
 });

test('while preparing history, a draft edit, new selection or A → B → A switch rejects a late preview', async t => {
  let gate;
  const a = previous(), b = { ...previous(pi), id: 'fixture-chat-B' };
  const { owner, sends } = await mount(t, { chats: [a, b], profile: { ...probe(), handoffVersion: 1 },
    prepare: () => gate.promise });
  owner.selectChat(id);
  await tick();
  await click('probe');
  for (const change of ['edit', 'route', 'other', 'material', 'leave', 'late error']) {
    gate = Promise.withResolvers();
    await choose('pi', pi);
    fill('keep ' + change);
    await click('review');
    assert.equal(get('review').disabled, true);
    if (change === 'edit') fill('edited');
    if (change === 'route') await choose('codex', grok);
    if (change === 'material') owner.materialChanged();
    if (change === 'leave' || change === 'late error') owner.leave();
    if (change === 'other') {
      owner.selectChat(b.id);
      await tick();
      owner.selectChat(id);
      await tick();
    }
    if (change === 'late error') gate.reject(Error('handoff_limit'));
    else gate.resolve(transfer({ revision: 1, policy: 'auto' }));
    await tick();
    assert.equal(get('confirm').disabled, true);
    assert.equal(get('prompt').value, change === 'edit' ? 'edited' : 'keep ' + change);
    assert.equal(host().querySelector('.ac-handoff'), null);
    if (change === 'late error') assert.doesNotMatch(text('.ac-error'), /过长/);
  }
  assert.deepEqual(sends, []);
});

test('oversize or malformed handoff never silently sends a fresh prompt, a new review can rebuild a delta', async t => {
  const a = previous();
  const b = answer(askPi(), a);
  function askPi() { return { id, revision: 1, prompt: 'change', selection: selectionFor('pi', pi), model: pi }; }
  const { owner, data, sends } = await mount(t, { chats: [b], profile: { ...probe(), handoffVersion: 1 },
    prepare: () => { throw Error('handoff_limit'); } });
  owner.selectChat(id);
  await tick();
  await click('probe');
  await choose('codex', grok);
  fill('do not lose this');
  await click('review');
  assert.match(text('.ac-error'), /交接.*过长/);
  assert.equal(get('confirm').disabled, true);
  data.prepare = params => transfer(params, 'empty');
  await click('reset-context');
  assert.match(text('.ac-summary'), /仅发送本轮/);
  assert.equal(sends.length, 0);
  await click('edit');
  data.prepare = params => ({ ...transfer(params), bytes: 0 });
  await click('review');
  assert.equal(get('confirm').disabled, true);
  assert.equal(get('prompt').value, 'do not lose this');
  data.prepare = params => transfer(params, params.policy === 'rebuild' ? 'full' : 'delta');
  await click('review');
  assert.match(text('.ac-summary'), /增量交接/);
  host().querySelector('.ac-handoff summary').click();
  await click('rebuild');
  assert.doesNotMatch(text('.ac-summary'), /增量交接/);
  assert.match(text('.ac-summary'), /交接.*2 轮/);
  assert.equal(sends.length, 0);
  await click('confirm');
  assert.equal(sends[0].handoff.policy, 'rebuild');
});

test('the preview of a rejected empty native thread correctly announces a fresh context', async t => {
  const empty = { ...previous(), revision: 0, turns: [], sendError: 'native_rejected' };
  const { owner, sends } = await mount(t, { chats: [empty] });
  owner.selectChat(id);
  await tick();
  await click('probe');
  fill('try again');
  await click('review');
  assert.match(text('.ac-summary'), /使用新上下文/);
  assert.doesNotMatch(text('.ac-summary'), /核验后续接/);
  assert.deepEqual(sends, []);
});

for (const exit of ['leave', 'history']) {
  test(`P2 ${exit} invalidates discovery without letting the old result unlock a new route`, async t => {
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const catalogs = [first.promise, second.promise];
    const empty = { providers: [], agents: [], models: [] };
    const { owner, sends } = await mount(t, { chats: [previous()], projectPi: {
      catalog: () => catalogs.shift(), select: assert.fail,
    } });
    fill('keep this draft');
    const old = owner.selectRoute(selectionFor('codex', grok), probe(), () => true);
    await tick();
    assert.equal(catalogs.length, 1);
    assert.ok(get('probe').disabled);
    if (exit === 'leave') owner.leave();
    else {
      owner.selectChat(id);
      await tick();
      owner.selectChat('');
    }
    const next = owner.selectRoute(selectionFor('pi', pi), probe(), () => true);
    await tick();
    assert.equal(catalogs.length, 0, 'the next visit can start before the first catalog settles');
    first.resolve(empty);
    assert.equal(await old, false);
    assert.ok(get('probe').disabled, 'the second discovery still owns the lock');
    assert.equal(await owner.selectRoute(selectionFor('codex', grok), probe(), () => true), false);
    second.resolve(empty);
    assert.equal(await next, true);
    assert.equal(get('probe').disabled, false);
    assert.equal(value('codex-model'), pi);
    assert.equal(get('prompt').value, 'keep this draft');
    assert.deepEqual(sends, []);
  });
}

test('P2 a late ordinary probe cannot overwrite a newer explicit route after leave', async t => {
  const gate = Promise.withResolvers();
  const { owner, calls } = await mount(t, { profile: () => gate.promise });
  await click('probe');
  owner.leave();
  assert.equal(await owner.selectRoute(selectionFor('pi', pi), probe(), () => true), true);
  gate.resolve(probe({ isolatedPi: false }));
  await tick();
  assert.equal(chosen(), 'pi');
  fill('still eligible');
  assert.equal(get('review').disabled, false);
  assert.deepEqual(calls, ['read', 'probe']);
});

test('P2 primary route changes only the next turn while independent Codex is running', async t => {
  const pending = Promise.withResolvers();
  const { owner, calls, sends, data } = await mount(t, { submit: () => pending.promise });
  const codex = selectionFor('codex', grok), isolated = selectionFor('pi', pi);
  assert.ok(await owner.selectRoute(codex, probe(), () => true));
  fill('first');
  await click('review');
  await click('confirm');
  const complete = answer(sends[0]);
  owner.leave();
  assert.equal(await owner.selectRoute(isolated, probe(), () => true), true);
  assert.ok(get('probe').disabled);
  get('probe').click();
  assert.ok(!calls.includes('probe'));
  assert.match(host().textContent, /本轮 Codex.*下次使用 独立 Pi/s);
  const { commandId, execution } = complete;
  data.chats = [{ ...complete, status: 'running', revision: 0, turns: [],
    live: { commandId, execution, text: 'Codex in progress', denied: 0 } }];
  await owner.refresh();
  assert.equal(chosen(), 'pi');
  assert.match(text('.ac-log'), /Codex in progress/);
  assert.ok(get('review').disabled && get('prompt').readOnly);
  pending.resolve(complete);
  await tick();
  assert.equal(value('codex-model'), pi);
  assert.match(text('.ac-execution'), /Codex.*grok\/grok/);
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].selection, codex);
  data.chats = [complete];
  delete data.submit;
  fill('second');
  await click('review');
  await click('confirm');
  assert.deepEqual(sends.map(s => s.selection), [codex, isolated]);
  assert.equal(sends[1].id, complete.id);
});

for (const [reason, message] of [['history_mismatch', /已停止续聊/], ['handoff_limit', /交接内容过长/]])
  test('a rebuild preview replaces ' + reason + ' without sending again', async t => {
    const { owner, sends } = await mount(t, { chats: [previous()], profile: { ...probe(), handoffVersion: 1 },
      prepare: params => transfer(params, params.policy === 'rebuild' ? 'full' : 'resume'),
      submit() { throw Error(reason); } });
    owner.selectChat(id);
    await tick();
    await click('probe');
    await choose('codex', grok);
    fill('draft');
    await click('review');
    await click('confirm');
    assert.match(text('.ac-error'), message);
    await click('review');
    host().querySelector('.ac-handoff summary').click();
    await click('rebuild');
    assert.doesNotMatch(text('.ac-error'), message);
    assert.equal(sends.length, 1);
    assert.equal(get('prompt').value, 'draft');
  });

test('P2 a second blank draft keeps its displayed destination when a recheck drops Codex', async t => {
  const { data, sends } = await mount(t);
  await click('probe');
  fill('first');
  await click('review');
  await click('confirm');
  await click('new');
  fill('second');
  assert.equal(value('codex-model'), workbuddy);
  data.profile = probe({ codex: false });
  await click('probe');
  assert.equal(value('codex-model'), workbuddy);
  assert.equal(chosen(), 'codex');
  assert.equal(get('prompt').value, 'second');
  assert.ok(get('review').disabled);
  get('review').click();
  get('confirm').click();
  assert.equal(sends.length, 1);
  await choose('pi', pi);
  assert.equal(get('review').disabled, false);
  assert.equal(get('prompt').value, 'second');
});

test('a reply-only recovery is readable, with the exact raw message and missing turns kept separate', async t => {
  const { owner, sends } = await mount(t, { chats: [previous()], profile: { ...probe(), handoffVersion: 1 },
    prepare(params) {
      const text = JSON.stringify({ turn: 1, assistant: 'verified result' }) + '\n';
      return { ...transfer(params, 'resume'), text, bytes: Buffer.byteLength(text), included: 1, answers: 1,
        recovered: [1], verifyRelay: true };
    } });
  owner.selectChat(id);
  await tick();
  await click('probe');
  await choose('codex', grok);
  fill('next');
  await click('review');
  assert.match(text('.ac-summary'), /补回第 1 轮.*核对原生历史的实际大小/s);
  assert.match(text('.ac-transfer-turn'), /补回第 1 轮.*verified result/s);
  assert.doesNotMatch(text('.ac-transfer-turn'), /undefined/);
  assert.equal(text('.ac-handoff pre').trim(), JSON.stringify({ turn: 1, assistant: 'verified result' }));
  assert.equal(sends.length, 0);
});
