'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { testTemp } = require('./fixtures/test-temp.cjs');
const tick = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
const profiles = [{ id: 'pi', name: 'Pi', available: true, models: [{ id: 'pi-1', name: 'Pi model' }] },
  { id: 'codex', name: 'Codex', available: true, models: [{ id: 'codex-1', name: 'Codex model' }] }];
const preview = { text: '<img src=x>正文', digest: 'a'.repeat(64), included: [{ path: 'one.md' }], excluded: [], truncated: false };
const teams = { revision: 0, canEdit: true, presets: [], runs: [], records: [], capability: null };
const delayed = () => {
  let resolve;
  const done = new Promise(r => { resolve = r; });
  return { resolve, done };
};

async function setup(t, adapters = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle', 'CustomEvent', 'requestAnimationFrame',
    'cancelAnimationFrame', 'Event', 'MutationObserver'];
  const saved = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const { mountAgentPlatform } = await import('../public/agent-platform.js');
  const host = document.querySelector('main');
  const calls = [];
  const items = [];
  let back = 0, pi = 0;
  const invoke = async (area, method, params) => {
    calls.push({ area, method, params: structuredClone(params) });
    const key = area + '.' + method;
    if (adapters[key]) return adapters[key](params);
    if (key === 'conversations.read') return { items: [] };
    if (key === 'conversations.probe') return { available: true, evidence: { scope: 'simulation', production: false }, models: [{ id: 'test-model', name: 'Offline model' }] };
    if (key === 'conversations.submit') throw Error('unavailable');
    if (key === 'delegations.read') return { items: structuredClone(items) };
    if (key === 'delegations.profiles') return { profiles };
    if (key === 'delegations.act') {
      const item = { id: params.id || 'batch1', commandId: params.commandId, revision: 1, status: 'completed',
        materialDigest: preview.digest, members: [{ id: 'm1', target: 'pi', model: 'pi-1', status: 'completed', text: 'ok' },
          { id: 'm2', target: 'codex', model: 'codex-1', status: 'completed', text: 'reviewed' }],
        receipt: { state: 'pending' } };
      if (params.type === 'delegate') items.push(item);
      return { ok: true, item };
    }
    if (key === 'teams.read' || key === 'teams.act') return teams;
    if (key === 'integration.capabilities') return { manual: true };
    if (key === 'material.preview') return preview;
    throw Error('unexpected');
  };
  const mount = () => mountAgentPlatform(host, { invoke, onBack() { back++; }, onPi() { pi++; } });
  const owner = mount();
  t.after(() => {
    owner.dispose();
    window.close();
    globals.forEach((key, i) => {
      if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
      else delete globalThis[key];
    });
  });
  await owner.ready;
  const get = (key, field = 'platform') => host.querySelector('.ap-pane:not([hidden]) [data-' + field + '="' + key + '"]');
  const click = async (...args) => { get(...args).click(); await tick(); };
  const tab = async area => { host.querySelector('[data-value="' + area + '"]').click(); await tick(); };
  const fill = (key, value, field) => {
    const input = get(key, field);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  return { calls, host, owner, get, click, tab, fill, mount, returns: () => pi, backs: () => back };
}

test('only independent chats mount, reading and returning never detect or submit', async t => {
  const ui = await setup(t);
  const { host, calls, get, click, fill } = ui;
  assert.equal(ui.owner.hasDraft(), false);
  assert.deepEqual([...host.querySelectorAll('[data-area]')].map(n => n.dataset.area), ['conversations']);
  await click('new', 'conversation');
  fill('prompt', 'chat draft', 'conversation');
  assert.equal(ui.owner.hasDraft(), true);
  await click('cancel', 'conversation');
  assert.equal(ui.owner.hasDraft(), true);
  await click('new', 'conversation');
  assert.equal(get('prompt', 'conversation').value, 'chat draft');
  host.querySelector('[data-platform=back]').click();
  host.querySelector('[data-platform=pi]').click();
  assert.equal(ui.backs(), 1);
  assert.equal(ui.returns(), 1);
  assert.deepEqual(calls, [{ area: 'conversations', method: 'read', params: {} }]);
  ui.owner.dispose();
  assert.equal(host.childElementCount, 0);
});

test('lazy tabs, explicit probes, preserved child drafts, teams contract and disposal', async t => {
  const ui = await setup(t);
  const { host, calls, get, click, tab, fill } = ui;
  assert.equal(ui.owner.hasDraft(), false);
  assert.deepEqual(calls, [{ area: 'conversations', method: 'read', params: {} }]);
  await click('new', 'conversation');
  fill('prompt', 'chat draft', 'conversation');
  assert.equal(ui.owner.hasDraft(), true);
  await tab('delegations');
  assert.equal(get('delegate', 'ad').disabled, true);
  await tab('teams');
  fill('name', 'team draft', 'team');
  await tab('integration');
  fill('paths', 'src/file.js', 'integration');
  await tab('conversations');
  assert.equal(get('prompt', 'conversation').value, 'chat draft');
  await tab('integration');
  assert.equal(get('paths', 'integration').value, 'src/file.js');
  await tab('teams');
  assert.equal(get('name', 'team').value, 'team draft');
  await click('save-preset', 'team');
  assert.equal(calls.at(-1).params.name, 'team draft');
  assert.equal(calls.at(-1).params.type, 'savePreset');
  assert.equal(calls.some(c => ['probe', 'profiles'].includes(c.method) || 'material' in c.params), false);
  host.querySelector('[data-platform=back]').click();
  assert.equal(ui.backs(), 1);
  ui.owner.dispose();
  assert.equal(host.childElementCount, 0);
});

test('preview takes {selection}, real material service, excluded/truncated and edited states fail closed', async t => {
  const cwd = testTemp('pi-agent-platform-');
  fs.writeFileSync(path.join(cwd, 'SPEC.md'), 'first\nsecond\n');
  fs.writeFileSync(path.join(cwd, 'one.md'), preview.text);
  const { createAgentMaterial } = await import('../server/agent-material/index.js');
  const material = createAgentMaterial({ cwd });
  let collecting;
  const ui = await setup(t, { 'material.preview': ({ selection }) => selection.commit ? { ...preview, truncated: true } :
    (collecting = material.preview(selection)) });
  const { get, fill, click, calls, host } = ui;
  fill('sections', 'SPEC.md:0-2');
  await click('preview');
  assert.match(host.textContent, /行号范围/);
  assert.equal(calls.length, 1);
  fill('sections', 'SPEC.md:2-2');
  fill('files', 'one.md');
  await click('preview');
  await collecting;
  await tick();
  assert.deepEqual(calls.at(-1).params, { selection: { files: ['one.md'], sections: [{ path: 'SPEC.md', startLine: 2, endLine: 2 }],
    patch: false, commit: null } });
  assert.match(host.querySelector('.ap-text').textContent, /second/);
  assert.equal(host.querySelector('img'), null);
  await click('attach');
  assert.match(host.textContent, /已附加材料/);
  fill('files', 'missing.md');
  assert.doesNotMatch(host.textContent, /已附加材料/);
  await click('preview');
  await collecting;
  await tick();
  assert.equal(get('attach'), null);
  assert.match(host.textContent, /材料不完整/);
  fill('commit', 'HEAD');
  await click('patch');
  await click('preview');
  assert.equal(calls.at(-1).params.selection.patch, true);
  assert.match(host.textContent, /已截断/);
  assert.equal(get('attach'), null);
});

test('delegation and followup get only confirmed references, return never gets material', async t => {
  const { get, fill, click, calls, tab } = await setup(t);
  await tab('delegations');
  await click('profiles');
  fill('pi', 'check', 'ad');
  await click('target-codex', 'ad');
  fill('codex', 'independent review', 'ad');
  fill('files', 'one.md');
  await click('preview');
  assert.equal(get('delegate', 'ad').disabled, true);
  await click('attach');
  assert.equal(get('pi', 'ad').value, 'check');
  assert.equal(get('delegate', 'ad').disabled, false);
  await click('delegate', 'ad');
  assert.equal(get('m1', 'ad'), null, 'ephemeral Pi reviews cannot silently start another session');
  fill('m2', 'why?', 'ad');
  await click('followup', 'ad');
  await click('deliver', 'ad');
  const commands = calls.filter(c => c.method === 'act').map(c => c.params);
  assert.deepEqual(commands.map(c => c.type), ['delegate', 'followup', 'deliver']);
  assert.deepEqual(commands[0].members.map(member => member.target), ['pi', 'codex']);
  assert.equal(commands[1].id, 'm2');
  for (const command of commands.slice(0, 2)) assert.deepEqual(command.material, {
    selection: { files: ['one.md'], sections: [], commit: null, patch: false }, digest: preview.digest });
  assert(!('material' in commands[2]));
  assert(!JSON.stringify(calls).includes(preview.text));
  await tab('conversations');
  assert.equal(get('files').value, '');
  await tab('delegations');
  await click('clear');
  assert.equal(get('delegate', 'ad').disabled, true);
});

test('delegation material follows attach and clear during history and permit reads without querying either', async t => {
  const history = Promise.withResolvers(), permit = Promise.withResolvers();
  let hold = false;
  const { get, fill, click, calls, tab } = await setup(t, {
    'delegations.read': () => hold ? history.promise : { items: [] },
    'delegations.pendingPermit': () => hold ? permit.promise : { permit: null },
  });
  await tab('delegations');
  await click('profiles');
  fill('pi', 'keep the same question', 'ad');
  fill('files', 'one.md');
  await click('preview');
  hold = true;
  await click('refresh', 'ad');
  const count = area => calls.filter(call => call.area === area).length;
  const queries = count('delegations');
  await click('attach');
  assert.match(get('fold-preview', 'ad')?.textContent || '', /one.md/);
  assert.equal(get('delegate', 'ad').disabled, true, 'only history is still loading');
  history.resolve({ items: [] });
  await tick();
  assert.equal(get('delegate', 'ad').disabled, false);
  await tab('conversations');
  await tab('delegations');
  assert.equal(get('pi', 'ad').value, 'keep the same question');
  assert.equal(get('delegate', 'ad').disabled, false);
  await click('clear');
  assert.equal(get('fold-preview', 'ad'), null);
  assert.equal(get('delegate', 'ad').disabled, true);
  permit.resolve({ permit: null });
  await tick();
  assert.equal(get('delegate', 'ad').disabled, true);
  assert.equal(count('delegations'), queries);
});

test('edits and replacement discard late material previews and probes', async t => {
  const a = delayed(), b = delayed(), c = delayed(), d = delayed();
  const queue = [a, b, c];
  const { get, click, fill, host, mount } = await setup(t, { 'material.preview': () => queue.shift().done,
    'conversations.probe': () => d.done });
  fill('files', 'one.md');
  await click('preview');
  fill('files', 'two.md');
  await click('preview');
  b.resolve({ ...preview, text: 'latest' });
  a.resolve({ ...preview, text: 'stale' });
  await tick();
  assert.equal(host.querySelector('.ap-text').textContent, 'latest');
  await click('preview');
  await click('probe', 'conversation');
  const replacement = mount();
  await replacement.ready;
  c.resolve(preview);
  d.resolve({ available: false, models: [], reason: 'login_required' });
  await tick();
  assert.equal(get('attach'), null);
  assert.doesNotMatch(host.textContent, /独立登录/);
  assert.equal(host.querySelectorAll('.agent-platform').length, 1);
  replacement.dispose();
});

test('selection edits, tab switches, replaced owner and out-of-order probes cannot reuse a late result', async t => {
  const a = delayed(), b = delayed(), c = delayed(), d = delayed();
  const queue = [a, b, c];
  const { get, click, tab, fill, host, mount } = await setup(t, { 'material.preview': () => queue.shift().done,
    'delegations.profiles': () => d.done });
  fill('files', 'one.md');
  await click('preview');
  fill('files', 'two.md');
  await click('preview');
  b.resolve({ ...preview, text: 'latest' });
  a.resolve({ ...preview, text: 'stale' });
  await tick();
  assert.equal(host.querySelector('.ap-text').textContent, 'latest');
  await click('preview');
  await tab('delegations');
  await click('profiles');
  await tab('conversations');
  c.resolve(preview);
  d.resolve({ profiles });
  await tick();
  assert.equal(get('attach'), null);
  await tab('delegations');
  assert.equal(get('pi', 'ad'), null);
  assert.equal(get('profiles').disabled, false);
  const replacement = mount();
  await replacement.ready;
  assert.equal(host.querySelectorAll('.agent-platform').length, 1);
  replacement.dispose();
});


test('chat rechecks confirmation, passes only selection and digest, then explicit null without material', async t => {
  const { click, fill, get, calls } = await setup(t);
  await click('new', 'conversation');
  await click('probe', 'conversation');
  const picker = document.querySelector('[data-field=codex-model]');
  // JSDOM supplies no layout. Give the shared picker a visible anchor.
  picker.getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
  picker.click();
  await tick();
  document.querySelector('[role=option]').click();
  fill('prompt', 'a local question', 'conversation');
  fill('files', 'one.md');
  await click('preview');
  await click('attach');
  await click('review', 'conversation');
  assert.equal(document.querySelector('.ac-material').textContent, preview.text);
  await click('clear');
  assert(get('confirm', 'conversation').disabled);
  await click('confirm', 'conversation');
  assert.equal(calls.some(c => c.method === 'submit'), false);
  fill('files', 'one.md');
  await click('preview');
  await click('attach');
  await click('review', 'conversation');
  await click('confirm', 'conversation');
  const sent = calls.find(c => c.method === 'submit');
  assert.deepEqual(sent.params.material, { digest: preview.digest,
    selection: { files: ['one.md'], sections: [], commit: null, patch: false } });
  assert.equal(get('prompt', 'conversation').value, 'a local question');
  await click('clear');
  fill('prompt', 'without attachment', 'conversation');
  await click('review', 'conversation');
  await click('confirm', 'conversation');
  assert.equal(calls.filter(c => c.method === 'submit').length, 2);
  assert.equal(calls.filter(c => c.method === 'submit').at(-1).params.material, null);
  assert(!JSON.stringify(calls).includes(preview.text));
});
