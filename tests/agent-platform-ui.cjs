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

async function pickModel() {
  const picker = document.querySelector('[data-field=codex-model]');
  // JSDOM supplies no layout. Give the shared picker a visible anchor.
  picker.getBoundingClientRect = () => ({ top: 100, left: 10, right: 190, bottom: 128, width: 180, height: 28 });
  picker.click();
  await tick();
  document.querySelector('[role=option]').click();
}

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

test('chat shell keeps detached drafts, rejects obsolete responses and rebinds Codex on the next branch', async t => {
  const { window } = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
    { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const globals = ['window', 'document', 'HTMLElement', 'Node', 'getComputedStyle', 'CustomEvent', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage', 'Event', 'fetch'];
  const saved = globals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  t.after(() => {
    window.close();
    globals.forEach((key, i) => {
      if (saved[i]) Object.defineProperty(globalThis, key, saved[i]);
      else delete globalThis[key];
    });
  });
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  let pause, writes = 0, savedChat;
  const review = await require('./fixtures/agent-teams.cjs').reviewFixture();
  let reviewRequests = 0;
  const batches = [];
  const batch = (id, commandId) => ({ id, commandId, revision: 1, status: 'completed', materialDigest: preview.digest,
    members: [{ id: id + '-member', target: 'codex', model: 'codex-1', status: 'completed', text: id + ' review' }],
    receipt: { state: 'pending' } });
  const calls = [];
  window.fetch = async (url, options) => {
    assert.equal(url, '/api/agent-platform');
    const { area, method, owner, branchEpoch, params } = JSON.parse(options.body);
    const name = area + '.' + method;
    calls.push({ name, branchEpoch, id: owner.conversationId });
    if (pause?.name === name) {
      const gate = pause;
      pause = null;
      await gate.done;
      if (gate.error) return Response.json({ ok: false, code: gate.error });
    }
    let result;
    if (name === 'delegations.pendingPermit') result = { permit: null };
    else if (name === 'delegations.profiles') result = { profiles: profiles.slice(1) };
    else if (name === 'material.preview') result = preview;
    else if (name === 'teams.read') result = review.view;
    else if (name === 'teams.act' && params.type === 'startReview') {
      reviewRequests++;
      return Response.json(reviewRequests === 1 ? { ok: false, code: 'stale_parent', accepted: false }
        : { ok: false, code: 'material_changed' });
    }
    else if (name === 'delegations.read') result = { items: batches };
    else if (name === 'delegations.act') {
      if (params.type === 'stop') {
        const item = batches.find(batch => batch.id === params.id);
        assert.ok(item, 'stop must target a visible batch');
        item.stopRequested = true;
        item.status = 'stop_requested';
        return Response.json({ ok: true, result: { ok: true, item: structuredClone(item) } });
      }
      writes++;
      if (writes === 1) return Response.json({ ok: false, code: 'material_changed' });
      const item = batch('new-batch', params.commandId);
      batches.push(item);
      result = { ok: true, item };
    } else if (name === 'conversations.probe') {
      result = { available: true, evidence: { scope: 'simulation', production: false }, models: profiles[1].models };
    } else if (name === 'conversations.submit') {
      savedChat = { commandId: params.commandId, id: 'chat-12345', model: params.model, title: 'Returned', status: 'idle',
        revision: 1, cleanupPending: false, turns: [{ turnId: 'turn-12345', status: 'completed', prompt: params.prompt, text: 'saved answer A' }] };
      return Response.json({ ok: false, code: 'unknown' });
    } else if (name === 'conversations.read') result = params.id ? savedChat : { items: savedChat ? [savedChat] : [] };
    else throw Error('Unexpected request ' + name);
    return Response.json({ ok: true, result });
  };
  globals.forEach(key => Object.defineProperty(globalThis, key, { configurable: true, value: window[key] }));
  const { createChatAgents } = await import('../public/chat-agents.js');
  const { initRightPane } = await import('../public/right-pane.js');
  const { configureSecondaryPane } = await import('../public/ui/secondary-surface.js');
  const { showRuntimeConversation } = await import('../public/ui/workspace-surface.js');
  const { setGitConversationScope, gitConversationScope } = await import('../public/api.js');
  const { runtimeStore, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const workspace = { cwd: 'C:/fixture', projectId: 'p', workspaceId: 'project-p', workspaceEpoch: 'one' };
  const ids = ['A', 'B'];
  const items = ids.map(conversationId => ({ conversationId, kind: 'project', workspace,
    owner: { conversationId, sessionId: 'native-' + conversationId, runtimeGeneration: '1',
      runtimeId: 'rt-' + conversationId, backendInstance: 'test', ...workspace },
    execution: { branchEpoch: 2 }, nativeSessionId: 'native-' + conversationId, revision: 1 }));
  assert.ok(runtimeStore.seed({ backendInstance: 'test', items }));
  const pane = initRightPane();
  configureSecondaryPane(pane, { getScope: gitConversationScope });
  const shell = createChatAgents({ pane, toast() {}, onSwitch() {}, cancelPending() {} });
  const find = selector => document.querySelector(selector);
  find('#runtimeView').innerHTML = '<div class="runtime-conversation"><div class="rtc-composer"><textarea></textarea></div></div>';
  const click = async selector => { find(selector).click(); await tick(); };
  const fill = (selector, value) => {
    const input = find(selector);
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const focus = async id => { setGitConversationScope(id); showRuntimeConversation(); await tick(); };
  const open = async index => {
    shell.menu(find('#btnAgentWorkspace'));
    await click('#actionMenu [role=menuitem]:nth-of-type(' + index + ')');
  };
  await focus('A');
  await open(2);
  fill('.ac-prompt', 'private A');
  await click('#codexChat [data-platform=back]');
  await open(3);
  await click('[data-platform=profiles]');
  fill('[data-ad=codex]', 'unsent A');
  for (const early of [true, false]) {
    const gate = pause = { ...delayed(), name: 'delegations.read' };
    await click('[data-ad=refresh]');
    assert.equal(pause, null);
    await focus('B');
    if (early) { gate.resolve(); await tick(); }
    assert.equal(find('[data-ad=codex]'), null);
    assert.equal(find('#codexThreads').hidden, true);
    await focus('A');
    await open(3);
    if (!early) { gate.resolve(); await tick(); }
    assert.equal(find('[data-ad=codex]').value, 'unsent A');
    assert.equal(find('[data-ad=refresh]').disabled, false);
  }
  fill('[data-platform=files]', 'one.md');
  await click('[data-platform=preview]');
  await click('[data-platform=attach]');
  batches.push(batch('older', 'previous-command'));
  await click('[data-ad=delegate]');
  assert.equal(writes, 1);
  assert.match(find('.ad-message').textContent, /材料已变更|Material changed/);
  assert.match(find('.agent-progress').textContent, /重新核对材料|Review material/);
  const dispatch = pause = { ...delayed(), name: 'delegations.act' };
  await click('[data-ad=delegate]');
  assert.equal(pause, null);
  assert.match(find('.agent-progress').textContent, /正在等待成员回复|Waiting for replies/);
  await focus('B');
  dispatch.resolve();
  await tick();
  assert.equal(find('.agent-progress'), null);
  assert.equal(document.body.textContent.includes('new-batch review'), false);
  await focus('A');
  assert.match(find('.agent-progress').textContent, /1\/1/);
  await click('.agent-progress button');
  assert.match(find('[data-batch="new-batch"]').textContent, /new-batch review/);
  assert.equal(find('[data-ad=codex]').value, '');
  const running = batch('running-batch', 'running-command');
  running.status = 'dispatching';
  running.members[0].status = 'dispatching';
  batches.push(running);
  await click('[data-ad=refresh]');
  const stop = find('[data-batch="running-batch"] [data-ad="stop"]');
  assert.ok(stop);
  const oldRead = pause = { ...delayed(), name: 'delegations.read' };
  stop.click();
  await tick();
  await click('[data-platform=back]');
  await tick();
  assert.match(find('.agent-progress').textContent, /已请求停止|Stop requested/);
  oldRead.resolve();
  await tick();
  assert.match(find('.agent-progress').textContent, /已请求停止|Stop requested/);
  fill('[data-ad=codex]', 'unsent A');
  const gate = pause = { ...delayed(), name: 'delegations.read', error: 'stale_workspace' };
  await click('[data-ad=refresh]');
  assert.equal(pause, null);
  batches.length = 0;
  runtimeStore.get('A').branchEpoch++;
  refreshRuntimeViews();
  await open(3);
  gate.resolve();
  await tick();
  assert.equal(find('[data-ad=codex]').value, 'unsent A');
  assert.equal(find('[data-ad=refresh]').disabled, false);
  assert.equal(find('[data-ad=delegate]').disabled, true);
  await click('[data-platform=back]');
  await open(2);
  await click('[data-conversation=refresh]');
  assert.equal(find('.ac-prompt').value, 'private A');
  assert.equal(find('.ac-error').hidden, true);
  assert.deepEqual(calls.at(-1), { name: 'conversations.read', branchEpoch: 3, id: 'A' });
  assert.equal(writes, 2);
  await click('[data-conversation=probe]');
  await click('[data-conversation=review]');
  const submission = pause = { ...delayed(), name: 'conversations.submit' };
  await click('[data-conversation=confirm]');
  assert.equal(pause, null);
  await focus('B');
  submission.resolve();
  await tick();
  assert.equal(document.body.textContent.includes('saved answer A'), false);
  await focus('A');
  await open(2);
  assert.match(find('#codexChat').textContent, /saved answer A/);
  assert.equal(find('.ac-prompt').value, '');
  assert.equal(calls.filter(c => c.name === 'conversations.submit').length, 1);
  shell.returnToPi();
  await open(4);
  const team = selector => '[data-area=teams] ' + selector;
  fill(team('[data-platform=files]'), 'one.md');
  await click(team('[data-platform=preview]'));
  await click(team('[data-platform=attach]'));
  fill(team('[data-team=review-issue]'), 'first review');
  const confirmReview = async () => {
    for (const step of ['preview-review', 'approve-review', 'send-review']) await click(team(`[data-team=${step}]`));
  };
  await confirmReview();
  assert.equal(reviewRequests, 1);
  await click(team('[data-team=refresh]'));
  assert.equal(find(team('[data-team=review-issue]')).value, 'first review');
  assert.match(find('.agent-progress').textContent, /团队审阅未受理|Team review not accepted/);
  await confirmReview();
  assert.equal(reviewRequests, 2);
  assert.match(find('.agent-progress').textContent, /结果待核对|Check outcome/);
  assert.equal(find(team('[data-team=preview-review]')), null);
  configureSecondaryPane(null);
  setGitConversationScope(null);
});

test('new team scope owns loading and retains an unsaved preset while an older read settles', async t => {
  const old = delayed(), next = delayed();
  let reads = 0;
  const ui = await setup(t, { 'teams.read': () => [{ ...teams, scopeKey: 'old' }, old.done, next.done][reads++] });
  await ui.tab('teams');
  ui.fill('name', 'unsaved team', 'team');
  await ui.click('refresh', 'team');
  ui.owner.rebind();
  await tick();
  assert.equal(reads, 3);
  assert.equal(ui.owner.hasDraft(), true);
  assert.equal(ui.get('name', 'team'), null);
  old.resolve({ ...teams, scopeKey: 'obsolete' });
  await tick();
  assert.equal(ui.get('refresh', 'team').disabled, true);
  next.resolve({ ...teams, scopeKey: 'new' });
  await tick();
  assert.equal(ui.get('name', 'team').value, 'unsaved team');
  assert.equal(ui.get('refresh', 'team').disabled, false);
  assert.equal(ui.calls.some(c => c.method === 'act'), false);
});

test('rebind discards old history and permission before the new reads finish, including on a hidden tab', async t => {
  const history = delayed(), lookup = delayed();
  let hold = false;
  const ui = await setup(t, {
    'delegations.read': () => hold ? history.done : { items: [{ id: 'old-batch', status: 'completed',
      commandId: 'old-command', revision: 1, members: [{ id: 'm2', target: 'codex', model: 'codex-1',
        status: 'completed', text: 'old review' }], materialDigest: preview.digest, receipt: { state: 'pending' } }] },
    'delegations.pendingPermit': () => hold ? lookup.done :
      { permit: { requestId: crypto.randomUUID(), model: 'pi-1', target: 'pi', expiresAt: Date.now() + 30000 } },
  });
  await ui.tab('delegations');
  await ui.click('profiles');
  ui.fill('pi', 'unsent', 'ad');
  assert.ok(ui.get('revoke', 'ad'));
  assert.match(ui.host.textContent, /old review/);
  await ui.tab('teams');
  hold = true;
  ui.owner.rebind();
  await ui.tab('delegations');
  assert.doesNotMatch(ui.host.textContent, /old review/);
  assert.equal(ui.get('revoke', 'ad'), null);
  assert.equal(ui.get('pi', 'ad').value, 'unsent');
  assert.equal(ui.get('delegate', 'ad').disabled, true);
  history.resolve({ items: [] });
  lookup.resolve({ permit: null });
  await tick();
  assert.equal(ui.get('refresh', 'ad').disabled, false);
  assert.equal(ui.get('pi', 'ad').value, 'unsent');
});

test('a detached submit is reconciled by exact command receipt on return, without another send', async t => {
  let receipt, detached = false;
  const ui = await setup(t, {
    'conversations.submit': ({ commandId, model, prompt }) => {
      receipt = { commandId, id: 'chat-12345', model, title: 'Returned', status: 'idle', revision: 1,
        cleanupPending: false, turns: [{ turnId: 'turn-12345', status: 'completed', prompt, text: 'checked' }] };
      detached = true;
      throw Error('superseded');
    },
    'conversations.read': ({ id }) => {
      if (detached) throw Error('unavailable');
      return id ? receipt : { items: receipt ? [receipt] : [] };
    },
  });
  await ui.click('new', 'conversation');
  await ui.click('probe', 'conversation');
  await pickModel();
  ui.fill('prompt', 'check once', 'conversation');
  await ui.click('review', 'conversation');
  await ui.click('confirm', 'conversation');
  assert.ok(receipt);
  assert.equal(ui.get('prompt', 'conversation').value, 'check once');
  detached = false;
  const id = receipt.commandId;
  receipt.commandId = crypto.randomUUID();
  ui.owner.rebind();
  await tick();
  assert.equal(ui.get('prompt', 'conversation').value, 'check once');
  receipt.commandId = id;
  await ui.click('refresh', 'conversation');
  assert.equal(ui.get('prompt', 'conversation').value, '');
  assert.match(ui.host.textContent, /checked/);
  assert.equal(ui.calls.filter(c => c.method === 'submit').length, 1);
});

test('rebinding a branch releases a pending reviewer probe without installing its old models', async t => {
  const first = delayed(), second = delayed();
  let calls = 0;
  const ui = await setup(t, { 'delegations.profiles': () => (++calls === 1 ? first : second).done });
  await ui.tab('delegations');
  await ui.click('profiles');
  const check = ui.get('profiles'), editor = ui.host.querySelector('[data-area=delegations] .ap-component');
  assert.ok(check.disabled && editor.inert);
  ui.owner.rebind();
  await tick();
  assert.equal(check.disabled, false);
  assert.equal(check.hasAttribute('aria-busy'), false);
  assert.equal(editor.inert, false);
  await ui.click('profiles');
  first.resolve({ profiles });
  await tick();
  assert.ok(check.disabled && editor.inert);
  assert.equal(ui.get('codex', 'ad'), null);
  second.resolve({ profiles: profiles.slice(0, 1) });
  await tick();
  assert.ok(ui.get('pi', 'ad'));
  assert.equal(ui.get('codex', 'ad'), null);
  assert.ok(!check.disabled && !editor.inert);
});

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
  await pickModel();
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
