'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { selectionFor, selectionOf, workbenchCatalog } = require('../server/agent-platform/catalog.js');

const grok = 'grok/grok-4.7', pi = 'magpie/' + grok, workbuddy = 'workbuddy/deepseek-v4.1-flash';
const id = 'fixture-chat-A';
const tick = () => new Promise(resolve => setImmediate(resolve));
const globals = new Map();
let dom, mountConversations, setUiLanguage;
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
const get = name => host().querySelector('[data-conversation="' + name + '"]');
const field = name => host().querySelector('[data-field="' + name + '"]');
const value = name => field(name).dataset.value;
const text = selector => host().querySelector(selector).textContent;
const options = () => [...document.querySelectorAll('[role=option]')];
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
async function choose(name, id) {
  await open(name);
  const node = option(id);
  assert(node && !node.disabled, name + ' ' + id);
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

test('explicit probe, disabled adapters, keyboard and IME search across real routes and capabilities', async t => {
  const { calls } = await mount(t, { chat: false });
  assert.deepEqual(calls, ['read']);
  await click('probe');
  assert.equal(host().querySelectorAll('.ac-setup').length, 1);
  assert(host().querySelector('.ac-setup').hidden);
  assert.equal(value('agent-provider'), 'codex');
  await open('agent-provider');
  assert(option('claude').disabled && option('raccoon').disabled);
  assert.match(option('antigravity').textContent, /不支持/);
  assert.match(option('raccoon').textContent, /模型不可用/);
  option('claude').click();
  assert.equal(value('agent-provider'), 'codex');
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement, field('agent-provider'));
  const search = get('search');
  search.focus();
  search.dispatchEvent(new window.Event('compositionstart'));
  fill('no-such-service', 'search');
  assert.equal(host().querySelector('.ac-results').hidden, true);
  search.dispatchEvent(new window.Event('compositionend'));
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
  assert.equal(get('search').value, '');
  assert(field('agent-reasoning').disabled);
  assert.equal(value('agent-reasoning'), 'default');
  assert.match(text('.ac-details'), /上下文窗口 未知.*费用 未知.*预算 未知/);
  assert.match(text('.ac-details'), /本机路由.*0\.180\.0.*续接/);
  assert(host().querySelector('.ac-details .ds-settings-row-flat-no-divider'));
  assert.deepEqual(calls, ['read', 'probe']);
});

test('route and runtime group keep actual provider, confirmation invalidates and selection is exact', async t => {
  const { sends } = await mount(t);
  await click('probe');
  await choose('agent-provider', 'grok');
  assert.equal(value('agent'), 'codex');
  assert.equal(value('codex-model'), grok);
  fill('first');
  await click('review');
  assert.match(text('.ac-summary'), /Codex 经本地 Magpie.*Grok.*额度/);
  assert.match(text('.ac-summary'), /新上下文.*不传递历史/);
  await choose('agent', 'pi');
  assert.equal(value('agent-provider'), 'grok');
  assert.equal(value('codex-model'), pi);
  assert.equal(get('prompt').value, 'first');
  assert.equal(text('.ac-summary'), '');
  get('confirm').click();
  assert.equal(sends.length, 0);
  await choose('agent-provider', 'pi');
  await click('review');
  assert.match(text('.ac-summary'), /Pi 经本地 Magpie.*Grok/);
  assert.doesNotMatch(text('.ac-summary'), /Codex/);
  await click('confirm');
  const { commandId, ...command } = sends[0];
  assert.match(commandId, /^[\da-f-]{36}$/);
  assert.deepEqual(command, { revision: 0, model: pi, prompt: 'first', confirm: true,
    selection: { agent: 'pi', model: pi, provider: 'grok', reasoning: 'default', tools: [], permission: 'isolated' } });
  assert.equal(value('codex-history'), id);
  await choose('agent-provider', 'codex');
  await choose('codex-model', grok);
  fill('second');
  await click('review');
  assert.match(text('.ac-summary'), /新上下文/);
  await click('confirm');
  assert.deepEqual(sends[1].selection, selectionFor('codex', grok));
  assert.equal(sends[1].id, id);
  assert.equal(sends[1].revision, 1);
  const info = [...host().querySelectorAll('.ac-execution')].map(n => n.textContent);
  assert.equal(info.length, 2);
  assert.match(info[0], /Pi.*grok.*magpie\/grok.*新上下文/);
  assert.match(info[1], /Codex.*grok\/grok.*新上下文/);
  fill('third');
  await click('review');
  assert.match(text('.ac-summary'), /续接当前上下文/);
  await choose('agent', 'pi');
  assert.deepEqual([...host().querySelectorAll('.ac-execution')].map(n => n.textContent), info);
});

test('running selection changes survive live polling, allocation and delayed terminal receipt', async t => {
  const pending = Promise.withResolvers();
  const { sends, data, owner } = await mount(t, { submit: () => pending.promise });
  await click('probe');
  await choose('codex-model', grok);
  fill('in flight');
  await click('review');
  await click('confirm');
  await choose('agent', 'pi');
  const params = sends[0], complete = answer(params);
  const { commandId, execution } = complete;
  assert.equal(value('agent'), 'pi');
  assert.match(host().textContent, /本轮 Codex.*下次使用 独立 Pi/s);
  data.chats = [{ ...complete, status: 'running', revision: 0, turns: [],
    live: { commandId, execution, text: 'partial output', denied: 0 } }];
  await owner.refresh();
  assert.match(text('.ac-log'), /partial output/);
  assert.equal(value('agent'), 'pi');
  assert(!get('interrupt').hidden);
  assert(get('review').disabled && get('prompt').readOnly);
  await choose('agent', 'codex');
  await choose('agent', 'pi');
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
  await choose('agent', 'pi');
  fill('draft A');
  owner.selectChat(b.id);
  await tick();
  assert.equal(get('prompt').value, '');
  assert.equal(value('codex-model'), pi);
  await choose('agent-provider', 'workbuddy');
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
  await choose('agent-provider', provider.id);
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
