'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
let dom, mountAgentProfiles, setUiLanguage;
const previous = new Map();
const tick = () => new Promise(resolve => setImmediate(resolve));

before(async () => {
  dom = new JSDOM('<main></main>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'CustomEvent',
    'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: w[key], configurable: true });
  }
  ({ mountAgentProfiles } = await import('../public/agent-profiles.js'));
  ({ setUiLanguage } = await import('../public/ui-language.js'));
});

after(() => {
  dom.window.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

const profile = (id, extra = {}) => ({
  id, version: 3, name: id, icon: 'agent', duty: 'Review evidence',
  executor: { agent: 'codex', model: 'grok/grok-4.7' }, reasoning: 'default',
  skills: [], extensions: [], mcp: [], tools: [], delegates: [], environment: '',
  budget: { maxTokens: null, maxDurationMs: null }, ...extra,
});
const state = (profiles = [], extra = {}) => ({
  revision: 7, profiles, issues: [], preference: 'ask',
  drivers: [
    { id: 'codex', name: 'Codex', status: 'qualified', models: [{ id: 'grok/grok-4.7', name: 'Grok' }] },
    { id: 'pi', name: 'Pi', status: 'unavailable', models: [{ id: 'unverified', name: 'Hidden' }], reason: 'login_required' },
    { id: 'gemini', name: 'Gemini', status: 'unknown', models: [] },
  ], ...extra,
});

async function setup(t, initial, handlers = {}, readDraft) {
  const host = document.querySelector('main');
  const calls = [];
  const invoke = async (method, params) => {
    calls.push([method, structuredClone(params)]);
    if (handlers[method]) return handlers[method](params);
    if (method === 'read') return structuredClone(initial);
    throw Error('Unexpected ' + method);
  };
  const panel = mountAgentProfiles(host, { invoke, readDraft });
  t.after(() => { panel.dispose(); setUiLanguage('zh-CN'); });
  await tick();
  const field = key => host.querySelector('[data-field="' + key + '"]');
  const button = key => host.querySelector('[data-profile-action="' + key + '"]');
  const click = async key => { button(key).click(); await tick(); };
  function fill(key, value) {
    const input = field(key);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  async function options(key) {
    field(key).getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
    field(key).click();
    await tick();
    return [...document.querySelectorAll('[role=option]')];
  }
  async function pick(key, value) {
    const option = (await options(key)).find(o => o.dataset.value === value);
    assert.ok(option && !option.disabled, key + ' option ' + value);
    option.click();
    await tick();
  }
  return { panel, calls, host, field, button, click, fill, options, pick };
}

test('create, edit, and confirm removal use the original identity, version and latest revision', async t => {
  const ui = await setup(t, state(), {
    save: ({ revision, profile }) => ({ revision: revision + 1, issues: [], profile: {
      ...profile, id: 'planner', version: (profile.version || 0) + 1,
    } }),
    remove: ({ id }) => ({ revision: 10, removed: id }),
  });
  assert.equal(ui.panel.hasDraft(), false);
  assert.deepEqual(ui.calls, [['read', {}]]);
  ui.fill('name', 'Planner');
  await ui.click('save');
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.field('duty').getAttribute('aria-invalid'), 'true');
  assert.equal(document.activeElement, ui.field('duty'));
  ui.fill('duty', 'Review evidence');
  await ui.pick('model', 'grok/grok-4.7');
  await ui.click('save');
  const created = profile('', { name: 'Planner' });
  delete created.version;
  assert.deepEqual(ui.calls.at(-1), ['save', { revision: 7, profile: created }]);
  assert.equal(ui.panel.hasDraft(), false);
  assert.match(ui.host.textContent, /角色已保存/);
  ui.fill('icon', 'spark');
  await ui.click('save');
  assert.deepEqual(ui.calls.at(-1), ['save', { revision: 8,
    profile: { ...created, id: 'planner', version: 1, icon: 'spark' } }]);
  await ui.click('remove');
  await ui.click('cancel');
  assert.equal(ui.calls.length, 3);
  await ui.click('remove');
  await ui.click('confirm');
  assert.deepEqual(ui.calls.at(-1), ['remove', { revision: 9, id: 'planner', version: 2 }]);
  assert.equal(ui.field('name').value, '');
  assert.equal(ui.panel.hasDraft(), false);
});

test('picker uses the authorized model catalog, limits executors and saves restricted configurations', async t => {
  const ui = await setup(t, state([profile('a'), profile('b')]), {
    save: ({ profile }) => ({ revision: 8, profile: { ...profile, version: 4 },
      issues: [{ id: 'a', code: 'reference_unavailable' }] }),
  });
  assert.match(ui.host.textContent, /Gemini/);
  const agents = await ui.options('agent');
  assert.deepEqual(agents.map(o => o.dataset.value).sort(), ['codex', 'pi']);
  agents.find(o => o.dataset.value === 'pi').click();
  await tick();
  assert.equal(ui.field('model').dataset.value, '');
  assert.equal(ui.field('model').disabled, true);
  assert.match(ui.host.textContent, /登录/);
  ui.host.querySelector('details').open = true;
  for (const key of ['skills', 'extensions', 'tools', 'mcp']) ui.fill(key, key + ':one, ' + key + ':two');
  ui.fill('environment', 'project:current');
  ui.fill('maxTokens', '1234');
  ui.fill('maxDurationMs', '8000');
  ui.host.querySelector('input[type=checkbox][value=b]').click();
  await ui.pick('reasoning', 'high');
  await ui.click('save');
  assert.deepEqual(ui.calls.at(-1), ['save', { revision: 7, profile: profile('a', {
    executor: { agent: 'pi', model: '' }, reasoning: 'high', skills: ['skills:one', 'skills:two'],
    extensions: ['extensions:one', 'extensions:two'], tools: ['tools:one', 'tools:two'],
    mcp: ['mcp:one', 'mcp:two'], delegates: ['b'], environment: 'project:current',
    budget: { maxTokens: 1234, maxDurationMs: 8000 },
  }) }]);
  assert.match(ui.host.textContent, /引用.*不可用/);
  assert.equal(ui.calls.length, 2);
});

test('input import is opt-in, local, editable, and guarded against accidental discard', async t => {
  let copies = 0;
  const ui = await setup(t, state([profile('a')]), {}, () => { copies++; return ' Check\ncurrent work '; });
  assert.equal(copies, 0);
  await ui.click('from-input');
  assert.equal(copies, 1);
  assert.equal(ui.field('name').value, '');
  assert.equal(ui.field('duty').value, 'Check current work');
  assert.equal(ui.panel.hasDraft(), true);
  ui.fill('name', 'Edited');
  await ui.click('new');
  await ui.click('cancel');
  assert.equal(ui.field('name').value, 'Edited');
  await ui.click('detect');
  assert.equal(ui.field('name').value, 'Edited');
  assert.deepEqual(ui.calls, [['read', {}], ['read', {}]]);
  await ui.click('new');
  await ui.click('confirm');
  assert.equal(ui.panel.hasDraft(), false);
});

test('project preference is independent, preserves unsaved fields and never promises authorization', async t => {
  const ui = await setup(t, state([profile('a')]), {
    preference: ({ preference }) => ({ revision: 8, preference }),
    save: ({ profile }) => ({ revision: 9, profile: { ...profile, version: 4 }, issues: [] }),
  });
  ui.fill('name', 'Local');
  await ui.pick('preference', 'full');
  assert.deepEqual(ui.calls.at(-1), ['preference', { revision: 7, preference: 'full' }]);
  assert.match(ui.host.textContent, /不.*授权/);
  assert.equal(ui.panel.hasDraft(), true);
  assert.equal(ui.field('name').value, 'Local');
  await ui.click('save');
  assert.equal(ui.calls.at(-1)[1].revision, 8);
  assert.equal(ui.calls.at(-1)[1].profile.version, 3);
});

test('late reads and rebinding preserve dirty fields and cannot silently upgrade the edited version', async t => {
  const delayed = Promise.withResolvers();
  const original = state([profile('a')]);
  const latest = state([profile('a', { name: 'Remote', version: 4 })], { revision: 8 });
  let reads = 0;
  const ui = await setup(t, original, { read: () => [original, delayed.promise, latest][reads++] });
  ui.fill('name', 'Local');
  const pending = ui.panel.refresh();
  await ui.panel.rebind();
  delayed.resolve(original);
  await pending;
  assert.equal(ui.field('name').value, 'Local');
  assert.equal(ui.button('save').disabled, true);
  assert.match(ui.host.textContent, /冲突|版本已/);
  await ui.click('reset');
  await ui.click('confirm');
  assert.equal(ui.field('name').value, 'Remote');
  assert.equal(ui.panel.hasDraft(), false);
});

test('a delayed delete cannot change target and a detached editor receives the acknowledgement', async t => {
  const pending = Promise.withResolvers();
  const ui = await setup(t, state([profile('a'), profile('b')]), { remove: () => pending.promise });
  await ui.click('remove');
  await ui.click('confirm');
  assert.equal(ui.field('profile').disabled, true);
  assert.equal(ui.button('new').disabled, true);
  const parent = ui.host.parentNode;
  ui.host.remove();
  pending.resolve({ revision: 8, removed: 'a' });
  await tick();
  parent.append(ui.host);
  assert.equal(ui.field('name').value, 'b');
  assert.deepEqual(ui.calls.at(-1), ['remove', { revision: 7, id: 'a', version: 3 }]);
  assert.equal(ui.panel.hasDraft(), false);
});

test('failed reads, expired references, and conflicting saves stay distinct and localize in place', async t => {
  let failed = true;
  const ui = await setup(t, null, {
    read: () => {
      if (failed) throw Error('private-debug-detail');
      return state([profile('a', { executor: { agent: 'codex', model: 'retired' } })],
        { issues: [{ id: 'a', code: 'model_unavailable' }] });
    },
    save: () => { throw Object.assign(Error('private-debug-detail'), { code: 'conflict' }); },
  });
  assert.match(ui.host.textContent, /读取失败/);
  assert.doesNotMatch(ui.host.textContent, /private-debug|还没有角色/);
  failed = false;
  await ui.click('detect');
  assert.match(ui.field('model').textContent, /retired/);
  ui.fill('name', 'Local');
  await ui.click('save');
  assert.equal(ui.calls.at(-1)[1].profile.executor.model, 'retired');
  assert.doesNotMatch(ui.host.textContent, /private-debug/);
  assert.match(ui.host.textContent, /冲突/);
  setUiLanguage('en');
  ui.panel.localize();
  assert.equal(ui.field('name').value, 'Local');
  assert.equal(ui.button('save').textContent, 'Save profile');
  assert.match(ui.host.textContent, /conflict/i);
  assert.equal(ui.host.querySelector('.ds-settings-row:not(.ds-settings-row-flat-no-divider)'), null);
  assert.equal(ui.host.querySelector('select'), null);
  for (const input of ui.host.querySelectorAll('input,textarea')) {
    assert.ok(input.labels.length || input.hasAttribute('aria-label') || input.hasAttribute('aria-labelledby'));
  }
  ui.panel.dispose();
  assert.equal(ui.host.childElementCount, 0);
});

test('edits made after submitting a new profile retain the returned ID and next version', async t => {
  const pending = Promise.withResolvers();
  const ui = await setup(t, state(), { save: () => pending.promise });
  ui.fill('name', 'First');
  ui.fill('duty', 'First duty');
  await ui.click('save');
  const sent = ui.calls.at(-1)[1].profile;
  ui.fill('duty', 'Second duty');
  await ui.click('save');
  assert.equal(ui.calls.length, 2);
  pending.resolve({ revision: 8, profile: { ...sent, id: 'created', version: 1 }, issues: [] });
  await tick();
  assert.equal(ui.field('duty').value, 'Second duty');
  assert.equal(ui.panel.hasDraft(), true);
  await ui.click('save');
  assert.deepEqual(ui.calls.at(-1)[1], { revision: 8,
    profile: { ...sent, id: 'created', version: 1, duty: 'Second duty' } });
});

test('rejects ambiguous names, unsafe references and out-of-range budgets before saving', async t => {
  const ui = await setup(t, state([profile('a'), profile('b')]));
  for (const [key, value, valid] of [
    ['name', 'Ｂ', 'New'], ['skills', 'skill:a, skill:a', 'skill:a'],
    ['environment', 'https://invalid.example', 'isolated'],
    ['maxDurationMs', '900', '1000'], ['maxTokens', 'not a number', '123'],
  ]) {
    ui.fill(key, value);
    await ui.click('save');
    assert.equal(ui.field(key).getAttribute('aria-invalid'), 'true', key);
    assert.equal(document.activeElement, ui.field(key));
    const feedback = document.getElementById(ui.field(key).getAttribute('aria-describedby'));
    assert.equal(feedback.getAttribute('role'), 'alert');
    assert.equal(feedback.previousElementSibling, ui.field(key).closest('.ds-settings-row'));
    ui.fill(key, valid);
  }
  assert.deepEqual(ui.calls, [['read', {}]]);
});

test('switching profiles guards dirty fields, Escape cancels and confirmed switch updates the model', async t => {
  const ui = await setup(t, state([profile('a'), profile('b', { executor: { agent: 'pi', model: '' } })]));
  ui.fill('duty', 'Unsaved');
  await ui.pick('profile', 'b');
  assert.equal(document.activeElement, ui.button('cancel'));
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ui.field('duty').value, 'Unsaved');
  assert.equal(ui.field('profile').dataset.value, 'a');
  assert.equal(document.activeElement, ui.field('profile'));
  await ui.pick('profile', 'b');
  await ui.click('confirm');
  assert.equal(ui.field('profile').dataset.value, 'b');
  assert.equal(ui.field('agent').dataset.value, 'pi');
  assert.equal(ui.panel.hasDraft(), false);
  assert.equal(ui.calls.length, 1);
});

test('preference failure leaves confirmed value intact and allows retry without saving the draft', async t => {
  let fail = true;
  const ui = await setup(t, state(), { preference: () => {
    if (fail) throw Error('storage');
    return { revision: 8, preference: 'full' };
  } });
  ui.fill('name', 'New');
  await ui.pick('preference', 'full');
  assert.equal(ui.field('preference').dataset.value, 'ask');
  assert.equal(document.activeElement, ui.field('preference'));
  assert.match(ui.host.querySelector('[role=alert]').textContent, /偏好保存失败/);
  fail = false;
  await ui.pick('preference', 'full');
  assert.equal(ui.field('preference').dataset.value, 'full');
  assert.equal(ui.field('name').value, 'New');
  assert.equal(ui.panel.hasDraft(), true);
  assert.deepEqual(ui.calls.map(([key]) => key), ['read', 'preference', 'preference']);
});

test('draft import never truncates or silently replaces local edits on invalid input', async t => {
  let source = '';
  const ui = await setup(t, state(), {}, () => source);
  ui.fill('duty', 'Local');
  for (source of ['', 'x'.repeat(221), 'api_key=example-secret-value']) {
    await ui.click('from-input');
    await ui.click('confirm');
    assert.equal(ui.field('duty').value, 'Local');
    assert.ok(ui.host.querySelector('[role=alert]'));
  }
  assert.equal(ui.calls.length, 1);
});

test('on rebind the old catalog is unavailable immediately and a late save cannot replace current data', async t => {
  const save = Promise.withResolvers(), read = Promise.withResolvers();
  let first = true;
  const ui = await setup(t, null, {
    read() { if (first) { first = false; return state([profile('a')]); } return read.promise; },
    save: () => save.promise,
  });
  ui.fill('name', 'Local');
  await ui.click('save');
  const refresh = ui.panel.rebind();
  assert.doesNotMatch(ui.host.textContent, /已核实委派模型/);
  assert.equal(ui.field('model').disabled, true);
  read.resolve(state([profile('a', { version: 5 })], { revision: 9, drivers: [] }));
  await refresh;
  save.resolve({ revision: 8, profile: profile('a', { name: 'Late', version: 4 }), issues: [] });
  await tick();
  assert.equal(ui.field('name').value, 'Local');
  assert.equal(ui.panel.hasDraft(), true);
  assert.equal(ui.button('save').disabled, true);
  assert.equal(ui.calls.length, 3);
  ui.panel.dispose();
  await ui.panel.refresh();
  assert.equal(ui.calls.length, 3);
});
