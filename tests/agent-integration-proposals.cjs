'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { fixture: createPlatform } = require('./fixtures/agent-platform.cjs');
const { fixture, digest } = require('./agent-integration-manual.cjs');
const { createStoreDisk } = require('../server/subagents/store-fs.js');
const { externalSlot } = require('../server/runtime-external.js');

// Real HTTP, material verification, P2 ledger + dispatch, P4 private Git.
// No peer executable, credential, model, or project command.
async function proposalFixture(options) {
  const inputs = [], slots = new Set();
  const profiles = ['pi', 'codex'].map(id => ({ id, available: true, name: id,
    models: [{ id: 'fixture/' + id + '-reader', name: id }] }));
  const control = { profiles, answers: { pi: 'PI change\nbeta\ngamma\n', codex: 'alpha\nCODEX change\ngamma\n' } };
  const platform = await createPlatform({ ...options, compose({ dataDir, registry }) {
    registry.reserveExternal = args => {
      const slot = externalSlot(args, { admit() {}, current: value => slots.has(value), remove: value => slots.delete(value) });
      slots.add(slot);
      return slot.lease;
    };
    function driver(target) {
      return ({ instanceId, onEvent, cwd }) => {
        const threadId = randomUUID(), turnId = randomUUID();
        return {
          probe: () => profiles.find(p => p.id === target),
          start: ({ model }) => ({ model, threadId }),
          async turn({ text }) {
            inputs.push({ text, target, cwd });
            onEvent({ type: 'accepted', source: target, instanceId, threadId, turnId });
            await control.hold;
            return { status: 'completed', turnId, text: control.answers[target] };
          },
          close: () => ({ instanceId, cleanup: 'confirmed', exited: true }),
        };
      };
    }
    return {
      drivers: { pi: driver('pi'), codex: driver('codex') },
      createStoreDisk: opts => createStoreDisk({ ...opts, privacyCheck: () => true }),
      qualification: {
        profiles: () => control.profiles, delegation: () => true,
        review(_, target, task) {
          const cwd = path.join(dataDir, 'isolated-' + randomUUID(), 'work');
          fs.mkdirSync(cwd, { recursive: true });
          const identity = (target === 'pi' ? 'a' : 'b').repeat(64);
          return { cwd, identity, model: task.model, materialDigest: task.material.digest, claim: () => ({ identity }) };
        },
      },
    };
  } });
  return { ...platform, control, slots, inputs };
}

// The isolated panel allows fault injection. Chromium uses the production host.
function adapters(call) {
  return {
    profiles: async () => (await call('delegations', 'profiles', {})).profiles,
    preview: path => call('material', 'preview', { selection: { files: [path] } }),
    generate: async command => {
      const { item } = await call('delegations', 'act', { ...command, type: 'delegate' });
      const { items } = await call('delegations', 'read', {});
      return items.find(row => row.id === item.id);
    },
  };
}

async function waitFor(check, label) {
  const end = Date.now() + 15000;
  while (!check()) {
    assert(Date.now() < end, 'Timed out waiting for ' + label);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function exercise(platform, host) {
  const { mountAgentIntegration } = await import('../public/agent-integration.js');
  const { a, request, inputs, control, slots } = platform;
  const { files, cwd, write } = await fixture(a.workspace.cwd);
  const before = digest(cwd);
  const calls = [];
  const call = async (area, method, params) => {
    calls.push({ area, method, params });
    const body = await request(a, area, method, params);
    if (!body.ok) throw Error(body.code);
    return body.result;
  };
  const invoke = (method, params = {}) => call('integration', method, params);
  const api = adapters(call);
  const get = name => host.querySelector('[data-integration="' + name + '"]');
  const fill = (name, text) => {
    const field = get(name);
    assert(field && !field.disabled, name);
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const settle = async () => waitFor(() => !host.querySelector('[aria-busy=true]'), 'idle');
  const act = async name => {
    const node = get(name);
    assert(node && !node.disabled, name);
    node.click();
    await settle();
  };
  let owner;
  const mount = async (overrides = {}) => {
    owner = mountAgentIntegration(host, { invoke, proposals: { ...api, ...overrides } });
    await owner.ready;
    await act('resume');
  };
  async function goal() {
    fill('proposal-goal', 'Revise the first or second line');
    assert(owner.hasDraft());
    await act('proposal-preview');
  }
  async function prepare() {
    fill('paths', files.join('\n'));
    await act('inspect');
    await act('prepare');
  }
  async function archive() {
    await act('archive');
    await act('archive');
  }
  const warnings = () => get('proposals')?.querySelector('[role=alert]');
  await mount();
  await prepare();
  assert.equal(get('proposal-preview').disabled, true);
  assert(!calls.some(c => c.area !== 'integration'));
  const original = await invoke('recover');
  control.profiles[1].available = false;
  await goal();
  assert(warnings());
  assert(!get('proposal-send'));
  assert(!calls.some(c => c.area === 'material'));
  assert(!get('left').disabled);
  control.profiles[1].available = true;
  // P2 rejects these goals before admission. The same file and command
  // must remain editable without bypassing preview and explicit consent.
  for (const [goalText, code] of [['apiKey=fixture-only', 'sensitive_input'], ['invalid\x01goal', 'invalid_command']]) {
    fill('proposal-goal', goalText);
    await act('proposal-preview');
    assert(get('proposal-send'));
    await act('proposal-send');
    assert.equal(inputs.length, 0);
    assert.deepEqual((await call('delegations', 'read', {})).items, []);
    assert(get('proposal-goal') && !get('proposal-goal').disabled, code + ' locked the goal');
    assert.equal(get('proposal-goal').value, goalText);
    assert.equal(owner.hasDraft(), true);
    assert.match(warnings().textContent, /未派发/);
    assert(!get('proposal-send') && !get('outgoing'));
    assert(!get('proposal-preview').disabled);
    assert.equal(get('left').value, 'alpha\nbeta\ngamma\n');
  }
  const rejected = calls.filter(c => c.method === 'act');
  assert.equal(rejected.length, 2);
  assert.equal(rejected[0].params.commandId, rejected[1].params.commandId);
  calls.length = 0;
  await goal();
  const wire = get('outgoing').textContent;
  assert.match(wire, /alpha\r\nbeta\r\ngamma\r\n/);
  assert(!wire.includes(files[1]));
  assert(!wire.includes('selected working copy'));
  assert.equal(inputs.length, 0);
  await act('proposal-cancel');
  assert.equal(inputs.length, 0);
  await goal();
  assert.equal(get('outgoing').textContent, wire);
  const button = get('proposal-send');
  button.click();
  button.click();
  await settle();
  assert.equal(calls.filter(c => c.method === 'act').length, 1);
  assert.equal(inputs.length, 2, host.textContent);
  assert.deepEqual(inputs.map(i => i.target).sort(), ['codex', 'pi']);
  assert(inputs.every(i => i.text === wire && i.cwd !== cwd));
  assert.notEqual(inputs[0].cwd, inputs[1].cwd);
  assert.equal(slots.size, 0);
  assert(!warnings(), host.textContent);
  assert.deepEqual(await invoke('recover'), original);
  assert.equal(get('left').value, control.answers.pi);
  assert.equal(get('right').value, control.answers.codex);
  assert.equal(get('compare').disabled, true);
  assert(get('proposals').textContent.includes('- alpha\n+ PI change'));
  assert(get('proposals').textContent.includes('fixture/codex-reader'));
  const command = calls.find(c => c.method === 'act').params;
  assert.equal(command.commandId, rejected[0].params.commandId);
  assert.deepEqual(Object.keys(command.material).sort(), ['digest', 'selection']);
  assert.deepEqual(command.material.selection, { files: [files[0]] });
  assert.equal((await call('delegations', 'act', command)).replayed, true);
  assert.equal(inputs.length, 2);
  await act('save-left');
  const first = await invoke('recover');
  assert.equal(first.revision, 1);
  assert.equal(first.left[0].text, 'PI change\r\nbeta\r\ngamma\r\n');
  assert.deepEqual(first.right, original.right);
  assert.equal(get('right').value, control.answers.codex);
  assert(owner.hasDraft());
  await act('save-right');
  assert.equal(owner.hasDraft(), false);
  await act('compare');
  await act('preview');
  assert.equal((await invoke('recover')).candidate.files[0].text, 'PI change\r\nCODEX change\r\ngamma\r\n');
  await archive();

  // Never accept an expanded preview or a working file that differs from base.
  await prepare();
  for (const change of [{ truncated: true }, { excluded: [{}] }, { text: 'different' }, { included: [] }]) {
    await mount({ preview: async path => ({ ...await api.preview(path), ...change }) });
    await goal();
    assert(warnings());
    assert(!get('proposal-send'));
  }
  await mount();
  await goal();
  const saved = fs.readFileSync(path.join(cwd, files[0]));
  write(files[0], 'outside change');
  await act('proposal-send');
  assert(warnings());
  assert.equal(inputs.length, 2);
  write(files[0], saved);
  await archive();
  await prepare();
  // First request is recorded, then the client loses the reply. Neither
  // manual edits nor resume may cause a second dispatch.
  await mount({ generate: async command => { await api.generate(command); throw Error('lost'); } });
  await goal();
  await act('proposal-send');
  assert(warnings());
  assert(!get('proposal-send') && !get('proposal-preview'));
  assert(!get('proposal-goal'));
  assert.match(warnings().textContent, /勿重发/);
  assert.equal(inputs.length, 4);
  await act('resume');
  if (get('cancel')) await act('resume');
  assert(!get('proposal-preview'));
  await mount();
  await goal();
  await act('proposal-send');
  assert.equal(inputs.length, 4);
  assert.equal(get('left').value, control.answers.pi);
  await act('resume');
  await act('resume');
  await archive();

  for (const race of ['edit', 'undo', 'switch', 'drift', 'dispose']) {
    await prepare();
    await goal();
    const count = inputs.length;
    let release;
    control.hold = new Promise(resolve => { release = resolve; });
    get('proposal-send').click();
    try {
      await waitFor(() => inputs.length === count + 2, 'two isolated turns');
      if (race === 'edit' || race === 'undo') fill('left', 'local');
      if (race === 'undo') fill('left', 'alpha\nbeta\ngamma\n');
      if (race === 'switch') { await act('file-1'); await act('file-0'); }
      if (race === 'dispose') await mount();
      if (race === 'drift') {
        const { id, revision } = await invoke('recover');
        await invoke('save', { id, revision, side: 'left', index: 0, text: 'other window', confirm: true });
      }
    } finally { release(); }
    await waitFor(() => !slots.size, 'lease cleanup');
    await settle();
    assert.equal(get('left').value, race === 'edit' ? 'local' : 'alpha\nbeta\ngamma\n', race);
    assert.equal(get('right').value, 'alpha\nbeta\ngamma\n');
    if (race !== 'dispose') assert(warnings(), race);
    await mount();
    await archive();
  }
  await prepare();
  control.answers.codex = '';
  await goal();
  await act('proposal-send');
  assert(warnings());
  assert(get('proposals').textContent.includes('PI change'));
  assert.equal(get('left').value, 'alpha\nbeta\ngamma\n');
  assert(!get('proposal-preview'));
  assert.equal((await invoke('recover')).revision, 0);
  await archive();

  control.answers.codex = '<img src=x>\n';
  for (const field of ['commandId', 'materialDigest', 'model', 'resultDigest', 'promptDigest', 'stopRequested']) {
    await prepare();
    await mount({ generate: async command => {
      const row = await api.generate(command);
      if (field in row) row[field] = 'wrong';
      else row.members[1][field] = 'wrong';
      return row;
    } });
    await goal();
    await act('proposal-send');
    assert(warnings(), field);
    assert(!get('proposal-preview'));
    assert.equal(get('left').value, 'alpha\nbeta\ngamma\n');
    assert.equal((await invoke('recover')).revision, 0);
    await archive();
  }
  await prepare();
  await mount();
  await goal();
  await act('proposal-send');
  assert(!host.querySelector('img'));
  assert.equal(get('right').value, '<img src=x>\n');
  assert.deepEqual(platform.actions, []);
  assert.equal(slots.size, 0);
  assert.equal(digest(cwd), before);
  owner.dispose();
  console.log('P4 proposal checks passed. Isolated turns:', inputs.length, 'source and Git unchanged.');
}

async function main() {
  const { window } = new JSDOM('<main></main>', { url: 'http://127.0.0.1/' });
  const globals = ['window', 'document', 'Event', 'CustomEvent'];
  const saved = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const platform = await proposalFixture();
  try { await exercise(platform, document.querySelector('main')); }
  finally {
    await platform.close();
    window.close();
    globals.forEach((key, i) => {
      if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
      else delete globalThis[key];
    });
  }
}

module.exports = { main, proposalFixture };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
