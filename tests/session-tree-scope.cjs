'use strict';
// Real app/index + production branch Surface controls. No Pi/model/network.
// Native contract read from Pi 1.7.0 (not imported/executed by this suite):
// dist/modes/rpc/rpc-mode.js:498-528; dist/core/session-manager.js:1140-1175.
// get_tree is {tree:[{entry:{type:'message',message:{role,content}},children,label}],leafId}.
const { test, after } = require('node:test');
const strict = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
let assertions = 0;
const assert = new Proxy(strict, { get(target, key) {
  return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args); } : target[key];
} });
after(() => console.log(`Session tree scope: ${assertions} assertions; jsdom is not pixel acceptance`));
const root = path.resolve(__dirname, '..');
const app = bundle(path.join(root, 'public/app.js')).code;
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const ids = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222',
  C: '33333333-3333-4333-8333-333333333333' };
const native = { A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  C: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
const owner = id => ({ backendInstance: 'fixture-backend', projectId: 'project-' + id, repoId: null,
  workspaceId: 'project-fixture-' + id, workspaceEpoch: 'epoch-' + id, conversationId: ids[id],
  runtimeId: 'runtime-' + id, runtimeGeneration: 'generation-1', sessionId: native[id] });
const item = id => ({ conversationId: ids[id], kind: 'project', title: 'Title ' + id, titleRevision: 1,
  nativeSessionId: native[id], hasHistory: false, revision: 1, lifecycle: 'ready', activity: 'idle', owner: owner(id),
  workspace: { projectId: 'project-' + id, repoId: null, workspaceId: 'project-fixture-' + id,
    workspaceEpoch: 'epoch-' + id, cwd: '/fixture/' + id } });
const tree = (text = 'Runtime B message') => ({ leafId: 'assistant-1', tree: [{ entry: {
  type: 'message', id: 'user-1', parentId: null, timestamp: '2026-12-02T00:00:00.000Z',
  message: { role: 'user', content: [{ type: 'text', text }] },
}, label: '问题', children: [{ entry: { type: 'model_change', id: 'model-1', parentId: 'user-1',
  provider: 'fixture', modelId: 'fixture' }, children: [{ entry: { type: 'message', id: 'assistant-1', parentId: 'model-1',
  message: { role: 'assistant', content: [{ type: 'text', text: text + ' answer' }] } }, children: [] }] }] }] });
const tick = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
async function fixture(t) {
  const calls = [], errors = [], pending = [];
  let items = [item('A'), item('B')], delayed = false, failure = false, malformed = false;
  let branchCode, readbackFailure = false, sameNative = false, releaseBranch;
  const vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.addEventListener('error', event => errors.push(event.error?.stack || event.message));
  w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class {
    constructor() { setImmediate(() => this.onopen?.()); }
    addEventListener() {} removeEventListener() {} close() {}
  };
  w.HTMLElement.prototype.scrollTo = function ({ top = 0 } = {}) { this.scrollTop = top; };
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (input, options = {}) => {
    const url = new URL(input, w.location.href), body = options.body ? JSON.parse(options.body) : null;
    const call = { path: url.pathname, method: options.method || 'GET', body, headers: options.headers || {} }; calls.push(call);
    if (url.pathname === '/api/status') return json({ ok: true, cwd: '', hasProject: false,
      legacyOwner: w.S?.legacyOwner, cloneRevision: '1.0' });
    if (url.pathname === '/api/command/clone-status') return json({ ok: true, id: body.id, pending: true });
    if (url.pathname === '/api/projects') return json({ ok: true, active: '', items: [] });
    if (url.pathname === '/api/runtime-sessions') {
      if (!body) return json(readbackFailure ? { ok: false } : { ok: true, backendInstance: 'fixture-backend', items });
      if (body.action === 'events') {
        const target = items.find(entry => entry.owner && entry.conversationId === body.owner.conversationId);
        return json(target ? { ok: true, owner: target.owner, item: target, cursor: 0, bytes: 0,
          historyRequired: false, events: [], approvals: [] } : { ok: false, code: 'stale_runtime' });
      }
      if (body.command?.type === 'get_tree') {
        const value = failure ? { ok: false, code: 'pi_request_failed' } : { ok: true,
          data: malformed ? {} : tree(body.owner.conversationId === ids.A ? 'Runtime A message' : 'Runtime B message') };
        if (delayed) return new Promise(resolve => pending.push({ call, resolve: result => resolve(json(result || value)) }));
        return json(value);
      }
      if (body.action === 'branch') {
        if (branchCode) {
          const result = json({ ok: false, code: branchCode });
          if (releaseBranch) return new Promise(resolve => { releaseBranch = () => resolve(result); });
          return result;
        }
        const copy = { ...item('C'), workspace: item('B').workspace, owner: null, lifecycle: 'dormant',
          hasHistory: true, nativeSessionId: sameNative ? native.B : native.C };
        items = [...items.filter(entry => entry.conversationId !== ids.C), copy];
        const result = json({ ok: true, conversationId: ids.C, item: copy });
        if (releaseBranch) return new Promise(resolve => { releaseBranch = () => resolve(result); });
        return result;
      }
      if (body.action === 'read') return json({ ok: true, data: body.command?.type === 'get_state'
        ? { sessionId: body.owner.sessionId, model: { provider: 'fixture', id: 'fixture', input: ['text'] } }
        : body.command?.type === 'get_messages' ? { messages: [] }
          : body.command?.type === 'get_available_thinking_levels' ? { levels: [] }
            : body.command?.type === 'get_available_models' ? { models: [{ provider: 'fixture', id: 'fixture' }] }
              : { models: [] } });
      return json({ ok: true });
    }
    if (url.pathname === '/api/session-titles') return json({ ok: true, settings: { enabled: false }, capability: { supported: false } });
    return json({ ok: true, items: [], sessions: [], files: [], providers: [], models: [], isRepo: false, capabilities: {} });
  };
  t.after(() => { dom.window.close(); assert.deepEqual(errors, [], 'no unhandled app errors'); });
  w.eval(app); await tick();
  w.S.cwd = '/fixture/classic'; w.S.hasProject = true; w.S.legacyOwner = {
    bridgeInstance: 'classic-fixture', bridgeRun: 1, sessionId: native.C, cwd: '/fixture/classic', workspaceGeneration: w.S.workspaceGeneration,
  };
  w.applyTree(tree('CLASSIC A PRIVATE MESSAGE'));
  const seed = () => w.seedRuntimeSnapshot({ backendInstance: 'fixture-backend', items }); seed();
  return { w, d, calls, pending, select: id => w.focusRuntimeById(ids[id]), open: () => w.openSecondaryTool('tree'),
    surface: () => d.querySelector('#rightPane .tree-surface'),
    button: text => [...d.querySelectorAll('#rightPane .tree-surface button')].find(button => button.textContent === text),
    treeCalls: () => calls.filter(call => ['get_tree', 'clone', 'fork'].includes(call.body?.command?.type || call.body?.type)),
    branchError(code) { branchCode = code; }, failReadback() { readbackFailure = true; }, sameNative() { sameNative = true; },
    holdBranch() { releaseBranch = () => { throw Error('branch has not started'); }; }, release() { releaseBranch(); },
    delay(value = true) { delayed = value; }, fail(value = true) { failure = value; }, malformed(value = true) { malformed = value; },
    update(id, patch) { items = items.map(entry => entry.conversationId === ids[id] ? { ...entry, ...patch, revision: entry.revision + 1 } : entry); seed(); },
  };
}

function composer(f, runtime = true) {
  const input = f.d.querySelector(runtime ? '.rtc-composer textarea' : '#input');
  return {
    input,
    set(text, caret = text.length) {
      input.focus();
      input.value = text;
      input.setSelectionRange(caret, caret);
      input.dispatchEvent(new f.w.Event('input', { bubbles: true }));
    },
    key(key, init = {}) {
      return input.dispatchEvent(new f.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    },
    menu: () => f.d.querySelector('.ui3-inline-menu:not([hidden])'),
    send: () => f.d.querySelector(runtime ? '.rtc-send' : '#btnSend').click(),
    prompts: () => f.calls.filter(call => ['prompt', 'steer'].includes(call.body?.command?.type || call.body?.type)),
  };
}

for (const runtime of [true, false]) {
  const name = runtime ? 'Runtime' : 'Classic';
  test(`${name} unavailable /stop cannot select a fuzzy settings command or consume the draft`, async t => {
    const f = await fixture(t);
    if (runtime) f.select('B');
    else { f.w.S.bridgeState = 'ready'; f.w.applyProjectState(); }
    await tick();
    const c = composer(f, runtime);
    const initialView = f.w.workspaceView();
    f.w.setUiLanguage('en');
    f.w.setDynamicCommands(() => [{ id: 'session.switch.stop', title: 'help stop background work', group: 'Session',
      run: () => assert.fail('a peer session title cannot replace an exact command') }]);
    c.set('/help');
    const options = [...c.menu().querySelectorAll('[role="option"]')];
    assert.deepEqual(options.map(option => option.dataset.commandId), ['app.help']);
    assert.equal(options[0].querySelector('.ui3-inline-title').textContent, 'Input help');
    f.w.setUiLanguage('zh-CN');
    assert.equal(c.menu().querySelector('.ui3-inline-title').textContent, '输入帮助');
    for (const key of ['Enter', 'Tab']) {
      c.set('/stop');
      c.key(key);
      await tick();
      assert.equal(c.input.value, '/stop');
      assert.equal(f.w.workspaceView(), initialView);
      assert.equal(c.prompts().length, 0);
      assert.equal(f.calls.some(call => (call.body?.command || call.body)?.type === 'abort'), false);
    }
  });

  test(`${name} /help is local on Enter, pointer and send, including a restored draft`, async t => {
    const f = await fixture(t);
    if (runtime) f.select('B');
    else { f.w.S.bridgeState = 'ready'; f.w.applyProjectState(); }
    await tick();
    const c = composer(f, runtime);
    c.set('/help'); c.key('Enter'); await tick();
    assert.equal(c.prompts().length, 0, '/help must never reach a model');
    assert.match(f.d.querySelector('#modalCard').textContent, /输入帮助/);
    assert.equal(c.input.value, ''); f.w.closeModal();
    c.set('草稿\n/help');
    c.menu().querySelector('[data-command-id="app.help"]').dispatchEvent(new f.w.MouseEvent('mousedown', { bubbles: true }));
    assert.equal(c.input.value, '草稿\n'); assert.equal(f.d.querySelector('#modal').hidden, false); f.w.closeModal();
    c.set('/help'); c.key('Escape'); c.key('Enter'); await tick();
    assert.equal(c.prompts().length, 0); assert.equal(f.d.querySelector('#modal').hidden, false); f.w.closeModal();
    c.set('/help'); c.key('Escape'); c.send(); await tick();
    assert.equal(c.prompts().length, 0); assert.equal(f.d.querySelector('#modal').hidden, false); f.w.closeModal();
    c.set('/'); assert.ok(c.menu()); c.set('/co'); assert.match(c.menu().textContent, /\/compact/);
    c.key('Escape'); assert.equal(c.input.value, '/co'); assert.equal(c.menu(), null);
    c.set('/fork'); c.key('Enter'); await tick();
    assert.ok(f.surface()); assert.equal(c.prompts().length, 0);
    const user = f.surface().querySelector('.tree-node');
    assert.match(user.textContent, /分叉/);
    assert.equal(user.tagName, 'BUTTON');
    assert.equal(f.surface().querySelectorAll('button.tree-node').length, 1);
    user.click(); await tick();
    const fork = f.treeCalls().find(call => (call.body?.command || call.body)?.type === 'fork');
    assert.equal((fork.body.command || fork.body).entryId, 'user-1');
    if (runtime) assert.deepEqual(fork.body.owner, owner('B'));
    else assert.equal(fork.path, '/api/command');
  });
}

test('Classic Escape closes a fuzzy @ or slash menu and sends the full ordinary draft once', async t => {
    const f = await fixture(t);
    f.w.S.bridgeState = 'ready'; f.w.applyProjectState();
    await tick();
    const c = composer(f, false);
    const text = '参考路径\n/home';
    c.set(text);
    assert.ok(c.menu(), 'typing the slash suffix opens the normal fuzzy menu');
    c.key('Escape');
    assert.equal(c.menu(), null, 'Escape dismisses only the candidate menu');
    c.key('Enter');
    await tick();
    const prompts = c.prompts();
    assert.equal(prompts.length, 1, `the ordinary draft is submitted once (${JSON.stringify({ calls: f.calls.filter(call => call.body?.action === 'read').map(call => call.body), notice: f.d.querySelector('.rtc-notice')?.textContent })})`);
    const prompt = prompts[0].body.command || prompts[0].body;
    assert.equal(prompt.type, 'prompt');
    assert.equal(prompt.message, text);
    f.w.onResponse({ type: 'response', command: 'prompt', id: prompt.id, bridgeRun: f.w.S.bridgeRun,
      success: true, data: { disposition: 'started' } });
    await tick();
    assert.equal(c.prompts().length, 1);

    c.set(text);
    assert.ok(c.menu());
    c.key('Escape');
    c.send();
    await tick();
    const afterClick = c.prompts();
    assert.equal(afterClick.length, 2, 'clicking Send submits once after Escape');
    const clicked = afterClick[1].body.command || afterClick[1].body;
    assert.equal(clicked.type, 'prompt');
    assert.equal(clicked.message, text);
});

for (const runtime of [true, false]) {
  const name = runtime ? 'Runtime' : 'Classic';
  test(`${name} Send treats an exact /fork with whitespace as a local command`, async t => {
    const f = await fixture(t);
    if (runtime) f.select('B');
    else { f.w.S.bridgeState = 'ready'; f.w.applyProjectState(); }
    await tick();
    const c = composer(f, runtime);
    c.set('/fork ', 0);
    c.send();
    await tick();
    assert.equal(c.prompts().length, 0, 'a standalone command is not sent as a prompt');
    assert.ok(f.surface(), 'the local fork picker opens');
    f.d.querySelector('.work-surface-tab[data-surface="tree"] .work-surface-tab-close').click();
    c.set('/fork ', '/fork '.length);
    c.send();
    await tick();
    assert.equal(c.prompts().length, 0, 'trailing whitespace remains a local command at the end of the field');
  });
}

for (const runtime of [true, false]) {
  const name = runtime ? 'Runtime' : 'Classic';
  test(`${name} closing an @ file menu before Send does not issue a stale second query`, async t => {
    const f = await fixture(t);
    if (runtime) f.select('B');
    else { f.w.S.bridgeState = 'ready'; f.w.applyProjectState(); }
    await tick();
    const c = composer(f, runtime);
    c.set('@docs/i');
    await tick();
    assert.ok(c.menu(), 'the @ file candidate menu opens');
    const before = f.calls.filter(call => call.path.startsWith('/api/files')).length;
    c.key('Escape');
    assert.equal(c.menu(), null);
    c.send();
    await tick();
    assert.equal(f.calls.filter(call => call.path.startsWith('/api/files')).length, before,
      'Send must close stale menu state without refreshing the old file query');
    assert.equal(c.menu(), null);
  });
}

test('More opens the branch picker for the selected conversation', async t => {
  const f = await fixture(t); f.select('B'); await tick();
  f.d.getElementById('btnMore').click();
  const action = [...f.d.querySelectorAll('#modalCard button')].find(button => button.textContent.includes('分叉'));
  assert.ok(action); action.click(); await tick();
  assert.match(f.surface().textContent, /Runtime B message/);
  assert.equal(f.treeCalls().length, 1);
});

test('app tree launcher reads selected B with full Runtime owner, never Classic cache or command', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  assert.ok(f.surface().textContent.includes('Runtime B message'));
  assert.ok(!f.surface().textContent.includes('CLASSIC A PRIVATE MESSAGE'));
  const reads = f.treeCalls(); assert.equal(reads.length, 1); assert.equal(reads[0].path, '/api/runtime-sessions');
  assert.equal(reads[0].body.action, 'read'); assert.deepEqual(reads[0].body.owner, owner('B'));
  assert.equal(reads[0].headers['X-Pi-Gui-Owner'], undefined);
  assert.equal(f.surface().querySelectorAll('.tree-node').length, 2, 'Pi parent structure retains children through hidden model nodes');
});

test('actual Refresh uses B and Classic get_tree events cannot overwrite the Runtime surface', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  f.w.applyTree(tree('LATE CLASSIC RESPONSE')); f.button('刷新').click(); await tick();
  assert.ok(f.surface().textContent.includes('Runtime B message'));
  assert.ok(!f.surface().textContent.includes('LATE CLASSIC RESPONSE'));
  assert.equal(f.treeCalls().length, 2);
  for (const call of f.treeCalls()) assert.deepEqual(call.body.owner, owner('B'));
});

test('Runtime clone and node fork capture B and open the returned conversation without a Classic command', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  const clone = f.button('复制当前分支'); assert.equal(clone.disabled, false);
  assert.ok(f.surface().querySelector('.tree-node').onclick);
  assert.equal(f.surface().querySelectorAll('.tree-node')[1].onclick, null);
  clone.click(); clone.click(); await tick();
  assert.equal(f.d.querySelector('.runtime-conversation')?.dataset.conversationId, ids.C);
  f.select('B'); await tick(); f.open(); await tick();
  f.surface().querySelector('.tree-node').click(); await tick();
  assert.deepEqual(f.treeCalls().filter(call => call.body.action === 'branch').map(call => call.body), [
    { action: 'branch', owner: owner('B'), command: { type: 'clone' } },
    { action: 'branch', owner: owner('B'), command: { type: 'fork', entryId: 'user-1' } },
  ]);
  assert.equal(f.treeCalls().filter(call => call.path === '/api/command').length, 0);
  assert.equal(f.d.querySelector('.runtime-conversation')?.dataset.conversationId, ids.C);
});

test('Runtime can select the confirmed dormant copy even when the following list refresh fails', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  f.failReadback(); f.button('复制当前分支').click(); await tick();
  assert.equal(f.d.querySelector('.runtime-conversation')?.dataset.conversationId, ids.C);
  assert.equal(f.w.runtimeStore.get(ids.C)?.item.nativeSessionId, native.C);
  assert.equal(f.w.runtimeStore.get(ids.B)?.item.nativeSessionId, native.B);
  assert.equal(f.treeCalls().filter(c => c.body.action === 'branch').length, 1);
});

test('Runtime denied, busy and same-native clone stay visible without success or silent Classic fallback', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  for (const [code, reason] of [['session_unavailable', /历史/], ['runtime_busy', /正忙|执行/], [null, /未.*确认/]]) {
    f.branchError(code); if (!code) f.sameNative();
    f.button('复制当前分支').click(); await tick();
    assert.equal(f.d.querySelector('.runtime-conversation')?.dataset.conversationId, ids.B);
    assert.match(f.surface().textContent, reason);
    assert.equal(f.button('刷新').disabled, false);
    assert.equal(f.button('复制当前分支').disabled, code === null);
  }
  assert.equal(f.treeCalls().filter(c => c.path === '/api/command').length, 0);
});

test('retiring a Runtime source before failure warns only its still-selected navigation intent', async t => {
  for (const destination of ['stay', 'A', 'return']) {
    const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
    f.branchError('branch_unconfirmed'); f.holdBranch(); f.button('复制当前分支').click(); await tick();
    f.update('B', { lifecycle: 'dormant', owner: null }); await tick();
    assert.equal(f.surface(), null);
    if (destination !== 'stay') { f.select('A'); await tick(); }
    if (destination === 'return') { f.select('B'); await tick(); }
    f.release(); await tick();
    const warning = [...f.d.querySelectorAll('.ui4-feedback-toast')].filter(el => /复制结果未获确认/.test(el.textContent));
    assert.equal(warning.length, destination === 'stay' ? 1 : 0, destination);
    assert.equal(f.treeCalls().filter(c => c.body.action === 'branch').length, 1);
  }
});

test('Runtime copy arriving after a different selection cannot steal the view', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.open(); await tick();
  f.holdBranch(); f.button('复制当前分支').click(); await tick();
  f.select('A'); await tick(); f.release(); await tick();
  assert.equal(f.d.querySelector('.runtime-conversation')?.dataset.conversationId, ids.A);
});

test('late B read cannot replace A tree or revive its retired Surface', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.delay(); f.open(); await tick();
  const old = f.surface(); f.select('A'); await tick(); f.open(); await tick();
  const a = f.pending.find(read => read.call.body.owner.conversationId === ids.A);
  const b = f.pending.find(read => read.call.body.owner.conversationId === ids.B);
  assert.ok(a && b); a.resolve(); await tick(); b.resolve(); await tick();
  assert.ok(f.surface().textContent.includes('Runtime A message')); assert.ok(!f.surface().textContent.includes('Runtime B message'));
  assert.equal(old.isConnected, false);
});

test('refresh is single-flight and exposes Loading without duplicate reads', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.delay(); f.open(); await tick();
  assert.equal(f.pending.length, 1); const refresh = f.button('刷新'); assert.equal(refresh.disabled, true);
  assert.equal(refresh.getAttribute('aria-busy'), 'true'); refresh.click(); refresh.onclick(); await tick();
  assert.equal(f.pending.length, 1); f.pending[0].resolve(); await tick();
  assert.equal(refresh.disabled, false); assert.equal(refresh.getAttribute('aria-busy'), 'false');
});

test('old-generation buttons and read results never control or populate a replacement owner', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.delay(); f.open(); await tick();
  const oldSurface = f.surface(), refresh = f.button('刷新'), clone = f.button('复制当前分支');
  f.update('B', { owner: { ...owner('B'), runtimeGeneration: 'generation-2' } }); await tick();
  f.pending[0].resolve(); await tick(); refresh.onclick(); if (clone.onclick) clone.onclick(); await tick();
  assert.ok(!oldSurface.textContent.includes('Runtime B message')); assert.equal(f.treeCalls().length, 1);
  f.delay(false); f.open(); await tick();
  assert.equal(f.treeCalls().at(-1).body.owner.runtimeGeneration, 'generation-2');
  assert.ok(f.surface().textContent.includes('Runtime B message'));
});

test('all complete-owner identity fields are checked before refresh, not just conversationId', async t => {
  const f = await fixture(t); f.select('B'); await tick();
  for (const key of Object.keys(owner('B')).filter(key => key !== 'conversationId')) {
    f.update('B', { owner: owner('B') }); f.open(); await tick(); const refresh = f.button('刷新');
    const count = f.treeCalls().length;
    f.update('B', { owner: { ...owner('B'), [key]: key === 'repoId' ? 'different-repo' : 'different-' + key } });
    refresh.onclick(); await tick(); assert.equal(f.treeCalls().length, count, 'stale ' + key);
  }
});

test('dormant history has no read/control grant and does not implicitly resume or fall back', async t => {
  const f = await fixture(t); f.update('B', { owner: null, lifecycle: 'dormant', hasHistory: true }); f.select('B'); await tick();
  const before = f.calls.length; f.open(); await tick();
  assert.ok(f.surface()); assert.match(f.surface().textContent, /恢复/);
  assert.equal(f.button('刷新').disabled, true); assert.equal(f.button('复制当前分支').disabled, true);
  assert.equal(f.surface().querySelectorAll('.tree-node').length, 0);
  assert.equal(f.treeCalls().length, 0);
  assert.ok(!f.calls.slice(before).some(call => ['resume', 'command', 'read'].includes(call.body?.action)));
});

test('starting and incomplete owners cannot acquire tree reads or controls', async t => {
  const f = await fixture(t); f.update('B', { lifecycle: 'starting' }); f.select('B'); await tick(); f.open(); await tick();
  assert.equal(f.treeCalls().length, 0); assert.equal(f.button('刷新').disabled, true);
  f.update('B', { lifecycle: 'ready', owner: { ...owner('B'), sessionId: null } }); f.open(); await tick();
  assert.equal(f.treeCalls().length, 0); assert.ok(!f.surface().textContent.includes('CLASSIC A PRIVATE MESSAGE'));
});

test('tree read failure and malformed success remain Error with a working retry, not Empty', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.fail(); f.open(); await tick();
  assert.match(f.surface().textContent, /失败|未能/); assert.equal(f.button('刷新').disabled, false);
  assert.ok(!f.surface().textContent.includes('还没有可回溯'));
  f.fail(false); f.malformed(); f.button('刷新').click(); await tick();
  assert.match(f.surface().textContent, /失败|未能/);
  f.malformed(false); f.button('刷新').click(); await tick(); assert.ok(f.surface().textContent.includes('Runtime B message'));
});

test('closing a tree disposes the pending read and detached buttons cannot send again', async t => {
  const f = await fixture(t); f.select('B'); await tick(); f.delay(); f.open(); await tick(); const refresh = f.button('刷新');
  f.d.querySelector('.work-surface-tab[data-surface="tree"] .work-surface-tab-close').click();
  f.pending[0].resolve(); await tick(); refresh.onclick(); await tick();
  assert.equal(f.surface(), null); assert.equal(f.treeCalls().length, 1);
});

test('Classic cache, Refresh, clone and node fork retain the existing Classic owner route', async t => {
  const f = await fixture(t); f.open(); await tick();
  assert.ok(f.surface().textContent.includes('CLASSIC A PRIVATE MESSAGE'));
  f.button('刷新').click(); await tick(); f.button('复制当前分支').click(); await tick();
  assert.equal(f.treeCalls().filter(call => call.body?.type === 'clone').length, 1);
  // HTTP dispatch no longer closes the panel. Cancel in Pi, then explicitly
  // reopen to verify that node fork still belongs to the original owner.
  f.w.onResponse({ type: 'response', id: f.treeCalls().at(-1).body.id, command: 'clone',
    success: true, data: { cancelled: true } }); await tick();
  f.d.querySelector('.work-surface-tab[data-surface="tree"] .work-surface-tab-close').click();
  f.open(); await tick(); f.surface().querySelector('.tree-node').click(); await tick();
  assert.equal(f.treeCalls().filter(call => call.body?.type === 'get_tree').length, 3);
  assert.equal(f.treeCalls().filter(call => call.body?.type === 'fork').length, 1, JSON.stringify(f.calls.map(call => [call.path, call.body])));
  for (const call of f.treeCalls()) {
    assert.equal(call.path, '/api/command'); assert.deepEqual(JSON.parse(call.headers['X-Pi-Gui-Owner']), JSON.parse(JSON.stringify(f.w.S.legacyOwner)));
  }
});

test('Classic waits for its own Pi clone reply and a distinct native identity before rebuilding the session', async t => {
  const f = await fixture(t); f.open(); await tick();
  const switches = [];
  f.d.addEventListener('pi-gui:session-switch', e => switches.push(e.detail));
  const clone = f.button('复制当前分支'); clone.click(); await tick();
  assert.equal(clone.disabled, true); assert.ok(f.surface()); assert.equal(switches.length, 0);
  clone.click(); f.surface().querySelector('.tree-node').click(); await tick();
  assert.equal(f.treeCalls().filter(c => c.body.type === 'clone').length, 1);
  assert.equal(f.treeCalls().filter(c => c.body.type === 'fork').length, 0);
  const id = f.treeCalls().find(c => c.body.type === 'clone').body.id;
  const response = { type: 'response', id, command: 'clone', success: true, data: { cancelled: false } };
  const states = () => f.calls.filter(c => c.body?.type === 'get_state');
  const count = states().length;
  f.w.onResponse({ ...response, _replay: true }); f.w.onResponse({ ...response, id: 'not-mine' });
  await tick(); assert.equal(states().length, count);
  assert.equal(switches.length, 0);
  const legacyOwner = { ...f.w.S.legacyOwner, sessionId: native.A };
  f.w.S.legacyOwner = legacyOwner;
  f.w.onResponse({ ...response, legacyOwner, data: { sessionId: native.A, sessionName: 'Copied session' } });
  await tick();
  assert.equal(switches.length, 1); assert.equal(switches[0].newSession, true);
  assert.equal(switches[0].title, 'Copied session'); assert.equal(f.surface(), null);
  f.w.onResponse(response); await tick(); assert.equal(switches.length, 1);
});

test('Classic reconnect checks the pending copy against its writer, even when its SSE receipt fell out of history', async t => {
  for (const replay of [true, false]) {
    const f = await fixture(t); f.open(); await tick();
    let switches = 0, checks = 0;
    f.d.addEventListener('pi-gui:session-switch', () => switches++);
    const source = { ...f.w.S.legacyOwner }, legacyOwner = { ...source, sessionId: native.A };
    const fetch = f.w.fetch;
    f.w.fetch = async (url, options) => {
      if (url !== '/api/command/clone-status') return fetch(url, options);
      checks++;
      assert.deepEqual(JSON.parse(options.headers['X-Pi-Gui-Owner']), source);
      const { id, revision } = JSON.parse(options.body);
      assert.equal(id, f.treeCalls().at(-1).body.id);
      assert.equal(revision, '1.0');
      return { ok: true, json: async () => ({ ok: true, id, legacyOwner, success: true, data: { sessionId: native.A } }) };
    };
    f.button('复制当前分支').click(); await tick();
    const id = f.treeCalls().at(-1).body.id;
    const reply = { type: 'response', command: 'clone', _replay: true, success: true, id, legacyOwner, data: { sessionId: native.A } };
    if (replay) f.w.onResponse(reply);
    await tick(); assert.equal(switches, 0);
    f.w.recoverClassicClone(); await tick();
    assert.equal(checks, 1); assert.equal(switches, 1);
    assert.equal(f.w.S.legacyOwner.sessionId, native.A);
    f.w.onResponse(reply); f.w.recoverClassicClone(); await tick();
    assert.equal(checks, 1); assert.equal(switches, 1);
    assert.equal(f.treeCalls().filter(call => call.body.type === 'clone').length, 1);
  }
});

test('Classic reconnect during a delayed pending check requests the latest result once', async t => {
  const f = await fixture(t); f.open(); await tick();
  let switches = 0, checks = 0, release;
  f.d.addEventListener('pi-gui:session-switch', () => switches++);
  const fetch = f.w.fetch;
  f.w.fetch = async (url, options) => {
    if (url !== '/api/command/clone-status') return fetch(url, options);
    const { id } = JSON.parse(options.body);
    checks++;
    if (checks === 1) return new Promise(resolve => {
      release = () => resolve({ ok: true, json: async () => ({ ok: true, id, pending: true }) });
    });
    const legacyOwner = { ...f.w.S.legacyOwner, sessionId: native.A };
    return { ok: true, json: async () => ({ ok: true, id, success: true, legacyOwner, data: { sessionId: native.A } }) };
  };
  f.button('复制当前分支').click(); await tick();
  f.w.recoverClassicClone(); f.w.recoverClassicClone(); f.w.recoverClassicClone(); await tick();
  assert.equal(checks, 1); assert.equal(switches, 0);
  release(); await tick();
  assert.equal(checks, 2); assert.equal(switches, 1);
  assert.equal(f.treeCalls().filter(call => call.body.type === 'clone').length, 1);
});

test('Classic discards a delayed success when a second reconnect requires checking the writer again', async t => {
  const f = await fixture(t); f.open(); await tick();
  let checks = 0, release, switches = 0;
  const source = { ...f.w.S.legacyOwner }, legacyOwner = { ...source, sessionId: native.A };
  f.d.addEventListener('pi-gui:session-switch', () => switches++);
  const fetch = f.w.fetch;
  f.w.fetch = async (url, options) => {
    if (url !== '/api/command/clone-status') return fetch(url, options);
    const { id } = JSON.parse(options.body);
    checks++;
    if (checks === 1) return new Promise(resolve => {
      release = () => resolve({ ok: true, json: async () => ({ ok: true, id, success: true, legacyOwner, data: { sessionId: native.A } }) });
    });
    return { ok: false, json: async () => ({ ok: false, code: 'stale_runtime' }) };
  };
  f.button('复制当前分支').click(); await tick();
  f.w.recoverClassicClone(); f.w.recoverClassicClone(); await tick();
  assert.equal(checks, 1); release(); await tick();
  assert.equal(checks, 2); assert.equal(switches, 0);
  assert.deepEqual({ ...f.w.S.legacyOwner }, source);
});

test('Classic network loss releases only after the writer retires the missing dispatch, retry uses a new id', async t => {
  const f = await fixture(t); f.open(); await tick();
  let retire, checks = 0;
  const requests = [];
  const fetch = f.w.fetch;
  f.w.fetch = async (url, options) => {
    const body = options?.body && JSON.parse(options.body);
    if (url === '/api/command' && body?.type === 'clone') {
      requests.push(body.id);
      if (requests.length === 1) throw Error('offline');
    }
    if (url === '/api/command/clone-status') {
      checks++;
      return new Promise(resolve => { retire = () => resolve({ ok: true, json: async () =>
        ({ ok: true, id: body.id, success: false, code: 'not_dispatched', legacyOwner: f.w.S.legacyOwner }) }); });
    }
    return fetch(url, options);
  };
  const button = f.button('复制当前分支'); button.click(); await tick();
  assert.equal(checks, 1); assert.equal(button.disabled, true);
  button.click(); await tick(); assert.equal(requests.length, 1);
  retire(); await tick(); assert.equal(button.disabled, false);
  assert.match(f.surface().textContent, /未发送/);
  button.click(); await tick(); assert.equal(requests.length, 2); assert.notEqual(requests[0], requests[1]);
  assert.equal(f.treeCalls().filter(c => c.body.type === 'clone').length, 1);
});

test('Classic clone failure, cancellation and unchanged identity never clear the original session', async t => {
  const f = await fixture(t); f.open(); await tick();
  let switches = 0; f.d.addEventListener('pi-gui:session-switch', () => switches++);
  for (const reply of [{ success: false }, { success: true, data: { cancelled: true } }, { success: true }]) {
    f.button('复制当前分支').click(); await tick();
    const id = f.treeCalls().at(-1).body.id;
    f.w.onResponse({ type: 'response', id, command: 'clone', ...reply }); await tick();
    assert.equal(switches, 0); assert.ok(f.surface());
    if (!reply.data) assert.match(f.surface().textContent, /复制.*(失败|未.*确认)/);
    assert.equal(f.button('复制当前分支').disabled, Boolean(reply.success && !reply.data));
  }
});

test('Classic timeout holds the same operation, accepts its late proof once and never repeats the write', async t => {
  const f = await fixture(t); f.open(); await tick();
  let timeout, switches = 0;
  f.d.addEventListener('pi-gui:session-switch', () => switches++);
  const schedule = f.w.setTimeout.bind(f.w);
  f.w.setTimeout = (fn, ms, ...args) => {
    if (ms === 12000) { timeout = fn; return 0; }
    return schedule(fn, ms, ...args);
  };
  const button = f.button('复制当前分支'); button.click(); await tick(); timeout();
  assert.match(f.surface().textContent, /尚未确认/); assert.equal(button.disabled, true); button.click(); await tick();
  const sent = f.treeCalls().filter(c => c.body.type === 'clone');
  assert.equal(sent.length, 1);
  const legacyOwner = { ...f.w.S.legacyOwner, sessionId: native.A };
  f.w.S.legacyOwner = legacyOwner;
  f.w.onResponse({ id: sent[0].body.id, command: 'clone', success: true, legacyOwner, data: { sessionId: native.A } });
  await tick(); assert.equal(switches, 1);
});

test('late Classic copy cannot replace a new session or unmount a foreground Runtime tree', async t => {
  for (const target of ['classic', 'runtime']) {
    const f = await fixture(t); f.open(); await tick();
    let switches = 0;
    f.d.addEventListener('pi-gui:session-switch', () => switches++);
    f.button('复制当前分支').click(); await tick();
    const id = f.treeCalls().at(-1).body.id;
    if (target === 'classic') f.w.onResponse({ command: 'new_session', success: true, data: {} });
    else { f.select('B'); await tick(); f.open(); await tick(); }
    const legacyOwner = { ...f.w.S.legacyOwner, sessionId: native.A };
    f.w.S.legacyOwner = legacyOwner;
    f.w.onResponse({ id, command: 'clone', success: true, legacyOwner, data: { sessionId: native.A } }); await tick();
    assert.equal(switches, target === 'classic' ? 1 : 0);
    if (target === 'runtime') assert.match(f.surface()?.textContent || '', /Runtime B message/);
  }
});

test('retired Classic node and clone cannot operate on A once B is selected', async t => {
  const f = await fixture(t); f.open(); await tick();
  const node = f.surface().querySelector('.tree-node'), clone = f.button('复制当前分支');
  f.select('B'); await tick(); f.open(); await tick(); const count = f.treeCalls().length;
  node.click(); clone.onclick(); await tick(); assert.equal(f.treeCalls().length, count);
  assert.ok(f.surface().textContent.includes('Runtime B message'));
});

test('Runtime native tree projection retains bounded display text/labels but no raw tool payload or signatures', async () => {
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const data = tree('display text');
  const message = data.tree[0].children[0].children[0].entry.message;
  message.content.push({ type: 'thinking', thinking: 'private thinking', signature: 'SECRET_SIGNATURE' },
    { type: 'toolCall', id: 'tool-1', name: 'read', arguments: { secret: 'SECRET_ARGUMENT' } },
    { type: 'image', mimeType: 'image/png', data: 'SECRET_IMAGE' });
  data.tree[0].children.push({ entry: { type: 'message', id: 'tool-result', parentId: 'user-1',
    message: { role: 'toolResult', toolCallId: 'tool-1', toolName: 'read', content: [{ type: 'text', text: 'SECRET_RESULT' }] } }, children: [] });
  const out = projectRuntimeEvent({ type: 'response', command: 'get_tree', success: true, data }).data;
  assert.equal(out.leafId, 'assistant-1'); assert.equal(out.tree[0].label, '问题');
  assert.equal(out.tree[0].entry.message.content[0].text, 'display text');
  assert.ok(JSON.stringify(out).includes('display text answer'));
  assert.ok(!JSON.stringify(out).includes('SECRET_')); assert.ok(!JSON.stringify(out).includes('private thinking'));
  assert.equal(out.tree[0].children[0].children[0].entry.message.content.find(part => part.type === 'toolCall').name, 'read');
  const entries = projectRuntimeEvent({ type: 'response', command: 'get_entries', success: true,
    data: { entries: [data.tree[0].entry], leafId: 'user-1' } }).data;
  assert.equal(entries.entries[0].message.content, undefined, 'execution entry witnesses remain structural, not a new raw data reader');
});

test('Registry read admits only get_tree and checks full owners before/after awaiting; clone/fork stay denied', async t => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-session-tree-scope-'));
  const requests = []; let delayed = false, resolveRead;
  const workspace = { projectId: 'project', repoId: null, workspaceId: 'project-tree-fixture', workspaceEpoch: 'epoch', cwd: world, root: world, branch: '' };
  const registry = createRuntimeRegistry({ dataDir: path.join(world, 'data'), validateWorkspace: async () => {},
    sharedAdmission: async () => () => true,
    factory: async (context, emit) => { let disposed = false; return {
      start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); }, getState: () => ({ state: 'ready' }),
      request: async cmd => {
        if (cmd.type === 'get_state') return { sessionId: context.sessionId, sessionName: '' };
        requests.push(cmd);
        if (delayed) return new Promise(resolve => { resolveRead = () => resolve(tree('server fixture')); });
        return tree('server fixture');
      }, dispose: async () => { disposed = true; }, cleanupConfirmed: () => disposed,
    }; },
  });
  t.after(async () => { await registry.dispose(); fs.rmSync(world, { recursive: true, force: true }); });
  const opened = await registry.openProjectSession({ workspace, sessionId: native.B }); await tick();
  const current = registry.getOwner(opened.conversationId);
  const data = await registry.read(current, { type: 'get_tree' }); assert.equal(data.tree[0].entry.message.content[0].text, 'server fixture');
  for (const type of ['clone', 'fork', 'arbitrary_rpc']) {
    await assert.rejects(() => registry.read(current, { type, entryId: 'user-1' }), error => error.code === 'invalid_command');
    await assert.rejects(() => registry.command(current, { type, entryId: 'user-1' }), error => error.code === 'invalid_command');
  }
  await assert.rejects(() => registry.read({ ...current, runtimeGeneration: 'old-generation' }, { type: 'get_tree' }), error => error.code === 'stale_runtime');
  assert.equal(requests.length, 1);
  delayed = true; const reading = registry.read(current, { type: 'get_tree' }); await tick(); assert.equal(typeof resolveRead, 'function');
  await registry.close(current); resolveRead(); await assert.rejects(() => reading, error => error.code === 'stale_runtime');
});
