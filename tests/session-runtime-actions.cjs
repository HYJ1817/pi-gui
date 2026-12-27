/* Real unified-sidebar lifecycle menus with held HTTP outcomes. All state is
 * in memory; no Pi, model, network, user-data writes or new dependencies. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const code = bundle(path.join(root, 'public/sessions.js')).code;
const backendInstance = 'menu-fixture';
const version = 'a'.repeat(64);
const idle = { turn: false, compaction: false, approvals: 0, processes: 0, writes: false, children: 0, deliveries: 0, unknown: false };
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const project = { path: '/fixture/project', name: 'Fixture' };
const workspace = { projectId: 'project', repoId: null, workspaceId: 'ordinary-project', workspaceEpoch: 'epoch', cwd: project.path };
const owner = (conversationId, generation = 'one') => ({ backendInstance, projectId: workspace.projectId,
  repoId: null, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch,
  conversationId, runtimeId: 'runtime-' + conversationId, runtimeGeneration: generation, sessionId: 'native-' + conversationId });
const item = (id, live = false) => ({ kind: 'project', conversationId: id, nativeSessionId: 'native-' + id,
  hasHistory: true, title: 'Title ' + id, titleRevision: 0, workspace, revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z', owner: live ? owner(id) : null,
  lifecycle: live ? 'ready' : 'dormant', activity: 'idle', error: null });
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, label) {
  for (let i = 0; i < 80; i++) { if (predicate()) return; await tick(); }
  throw Error('fixture wait timed out: ' + label);
}
let assertions = 0;
function ok(value, label) { assert.ok(value, label); assertions++; }
function equal(actual, expected, label) { assert.deepEqual(actual, expected, label); assertions++; }
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

async function fixture(liveA = false, liveB = true) {
  const archived = new Set(), writes = [];
  const errors = [], requests = [], reads = [], posted = [], heldReads = [], shown = [];
  const probes = [], replies = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console });
  const w = dom.window, d = w.document;
  let items = [item(A, liveA), item(B, liveB)], holdReads = false, failRead = false;
  const snapshot = () => ({ ok: true, backendInstance, items: structuredClone(items),
    // Deliberately larger than the visible list: never infer a running count.
    totalCount: 100 + items.filter(entry => entry.owner).length,
    liveCount: 100 + items.filter(entry => entry.owner).length });
  const json = data => ({ status: 200, json: async () => data });
  w.fetch = async (input, options = {}) => {
    const url = new URL(input, w.location.href);
    if (options.body) writes.push(url.pathname);
    if (url.pathname === '/api/runtime-sessions') {
      if (options.body) {
        const body = JSON.parse(options.body);
        if (body.action === 'restart-impact') {
          probes.push(body);
          return json(await (replies.shift() || { ok: true, version, impact: idle }));
        }
        const gate = deferred(); requests.push(body); posted.push(gate);
        return gate.promise;
      }
      reads.push(url.pathname);
      if (failRead) { failRead = false; throw Error('fixture_read_failed'); }
      if (holdReads) { const gate = deferred(); gate.snapshot = snapshot(); heldReads.push(gate); return gate.promise; }
      return json(snapshot());
    }
    if (url.pathname === '/api/sessions') return json({ ok: true, sessions: items.filter(entry => entry.nativeSessionId).map(entry => ({
      id: 'listed-' + entry.conversationId, sessionId: entry.nativeSessionId, title: entry.title, archived: archived.has(entry.conversationId),
      titleRevision: 0, createdAt: entry.createdAt, updatedAt: Date.parse(entry.createdAt), messageCount: 2,
    })) });
    throw Error('unexpected fixture route: ' + url.pathname);
  };
  w.eval(code);
  w.S.hasProject = true;
  const { createSessionSelection } = await import('../public/session-selection.js');
  const selection = createSessionSelection({
    lookup: id => w.runtimeStore.get(id),
    register: () => { throw Error('lifecycle menus must not register another session'); },
    present: target => { shown.push(target.id); w.setSelectedSession(target.id); },
  });
  w.setSessionOpenHandler(session => selection.select(session.conversationId));
  w.seedRuntimeSnapshot(snapshot()); selection.select(A);
  const host = d.createElement('div'), projectRow = d.createElement('div'); host.append(projectRow); d.body.append(host);
  await w.renderSidebarSessions(projectRow, project, { ordinary: true });
  const row = id => d.querySelector(`.pj-sess[data-conversation-id="${id}"]`);
  const menuItem = (menu, label) => [...menu.querySelectorAll('[role="menuitem"]')]
    .find(node => node.querySelector('.action-menu-label')?.textContent === label);
  const open = id => {
    w.closeActionMenu();
    const trigger = row(id)?.querySelector('.pj-sess-menu-trigger');
    assert.ok(trigger, 'fixture has the real projected row and menu trigger'); trigger.click();
    return d.getElementById('actionMenu');
  };
  const patch = (id, changes) => {
    items = items.map(entry => entry.conversationId === id ? { ...entry, ...changes, revision: entry.revision + 1 } : entry);
  };
  return {
    w, d, errors, requests, reads, shown, selection, row, open, menuItem, patch, archived, writes,
    probes, replies, impact: (changes, v = version) => replies.push({ ok: true, version: v, impact: { ...idle, ...changes } }),
    async confirmClose() {
      await until(() => !d.getElementById('confirmLayer').hidden, 'close confirmation');
      d.querySelector('#confirmCard button.danger').click();
      await tick();
    },
    record: id => w.runtimeStore.get(id),
    seed: () => w.seedRuntimeSnapshot(snapshot()),
    async respond(index, result = { ok: true }) { await until(() => posted[index], 'captured POST starts'); posted[index].resolve(json(result)); },
    async reject(index) { await until(() => posted[index], 'captured POST starts'); posted[index].reject(Error('fixture_network_failed')); },
    hold() { holdReads = true; },
    async releaseRead(index = 0) {
      await until(() => heldReads[index], 'readback starts'); holdReads = false; heldReads[index].resolve(json(heldReads[index].snapshot));
      await tick(); await tick();
    },
    async rejectRead(index = 0) {
      await until(() => heldReads[index], 'held read starts'); holdReads = false; heldReads[index].reject(Error('fixture_old_read_failed'));
      await tick(); await tick();
    },
    failNextRead() { failRead = true; },
    async settle() { for (let i = 0; i < 8; i++) await tick(); },
    async close() {
      holdReads = false;
      for (const gate of posted) gate.resolve(json({ ok: false, code: 'fixture_disposed' }));
      for (const gate of heldReads) gate.resolve(json(snapshot()));
      for (let i = 0; i < 8; i++) await tick();
      dom.window.close();
    },
  };
}

async function run(liveA, liveB, body) {
  const f = await fixture(liveA, liveB);
  try { await body(f); equal(f.errors, [], 'no jsdom or unhandled UI errors'); }
  finally { await f.close(); }
}

test('pinning reorders only the sidebar, survives reread and can be undone', () => run(false, true, async f => {
  const first = () => f.d.querySelector('.pj-sess').dataset.conversationId;
  equal(first(), A);
  const pin = f.menuItem(f.open(B), '置顶');
  ok(pin && !pin.disabled, 'pin available');
  pin.click(); await f.settle();
  equal(first(), B);
  ok(f.row(B).querySelector('.pj-sess-primary').getAttribute('aria-label').includes('已置顶'));
  await f.w.refreshSidebarSessions();
  equal(first(), B);
  const fetch = f.w.fetch;
  f.w.fetch = (url, opts) => String(url).startsWith('/api/sessions?')
    ? { ok: true, json: async () => ({ ok: true, sessions: [], nativeHistoryIssue: 'secure_files_unsupported' }) }
    : fetch(url, opts);
  await f.w.refreshSidebarSessions();
  f.menuItem(f.open(B), '取消置顶').click(); await f.settle();
  f.w.fetch = fetch;
  await f.w.refreshSidebarSessions();
  ok(!f.row(B).querySelector('.pj-sess-primary').getAttribute('aria-label').includes('已置顶'), 'unpin survives scanner recovery');
  equal(first(), A);
  equal(f.requests, []);
  equal(f.shown, [A]);
}));

for (const draft of [false, true]) test('clear pinned aliases only after confirmed removal, draft=' + draft, () => run(true, false, async f => {
  if (draft) {
    f.patch(B, { independentDraft: true, projectDraft: true, provisional: true, hasHistory: false, nativeSessionId: null });
    f.seed();
    f.record(B).draft = 'fixture';
  }
  const fetch = f.w.fetch;
  let success = false;
  f.w.fetch = async (url, options) => {
    if (String(url).endsWith('/api/sessions/project-delete')) return { status: 200, json: async () => ({ ok: success }) };
    return fetch(url, options);
  };
  await f.w.refreshSidebarSessions();
  f.menuItem(f.open(B), '置顶').click();
  await f.settle();
  const pinned = () => JSON.stringify(f.w.localStorage).includes('runtime:' + B);
  ok(pinned(), 'target pinned');
  for (const i of [0, 1]) {
    success = i === 1;
    f.menuItem(f.open(B), draft ? '丢弃草稿' : '删除会话').click();
    await f.confirmClose();
    if (draft) await f.respond(i, { ok: success, event: { type: 'runtime_draft_discarded', conversationId: B, backendInstance } });
    await f.settle();
    equal(pinned(), !success, 'only successful removal clears the pin');
  }
  ok(!JSON.stringify(f.w.localStorage).includes('file:listed-' + B), 'file alias retired');
}));

test('archive/delete rejection leaves the menu closed and shows the error', () => run(true, false, async f => {
  const fetch = f.w.fetch;
  f.w.fetch = async (url, options) => {
    if (/project-(archive|delete)$/.test(String(url))) {
      return { status: 409, json: async () => ({ ok: false, error: '拒绝 ' + String(url).split('-').pop() }) };
    }
    return fetch(url, options);
  };
  for (const [label, action] of [['归档', 'archive'], ['删除会话', 'delete']]) {
    f.menuItem(f.open(B), label).click();
    equal(f.d.getElementById('actionMenu'), null, 'closed before confirmation or response');
    if (action === 'delete') await f.confirmClose();
    await f.settle();
    equal(f.d.getElementById('actionMenu'), null);
    ok(f.d.querySelector('#toasts').textContent.includes('拒绝 ' + action), label);
  }
}));

for (const input of ['pointer', 'click', 'dispatch']) {
  test('blocked session actions only explain the live owner via ' + input, () => run(true, true, async f => {
    for (const name of ['归档', '删除会话', '取消归档']) {
      if (name === '取消归档') {
        f.archived.add(B);
        await f.w.refreshSidebarSessions();
        f.d.querySelector('.pj-sess-arch-toggle').click();
      }
      const action = f.menuItem(f.open(B), name);
      equal(action.getAttribute('aria-disabled'), 'true', name);
      equal(action.tabIndex, -1, 'not in tab order');
      if (input === 'click') action.click();
      else if (input === 'dispatch') action.dispatchEvent(new f.w.MouseEvent('click', { bubbles: true }));
      else for (const type of ['pointerdown', 'pointerup']) {
        action.dispatchEvent(new f.w.MouseEvent(type, { bubbles: true, button: 0 }));
      }
      equal(f.d.getElementById('actionMenu'), null, 'menu dismissed');
      ok(f.d.querySelector('#toasts').textContent.includes('关闭会话'), 'switching alone cannot release a live owner');
      equal(f.d.activeElement, f.row(B).querySelector('.pj-sess-menu-trigger'), 'focus restored');
      ok(f.d.getElementById('confirmLayer').hidden, 'no confirmation');
    }
    equal(f.writes, []);
    equal(f.requests, []);
  }));
}

test('unlisted history explains unavailable actions and cannot mutate', () => run(true, true, async f => {
  const fetch = f.w.fetch;
  f.w.fetch = (url, opts) => String(url).startsWith('/api/sessions?')
    ? { ok: true, json: async () => ({ ok: true, sessions: [], nativeHistoryIssue: 'secure_files_unsupported' }) }
    : fetch(url, opts);
  await f.w.refreshSidebarSessions();
  for (const name of ['归档', '删除会话']) {
    const menu = f.open(B);
    const action = f.menuItem(menu, name);
    ok(action?.getAttribute('aria-disabled') === 'true' && action.title.includes('历史') && menu.textContent.includes('历史'), name);
    action.click();
    equal(f.d.getElementById('actionMenu'), null);
    ok(f.d.querySelector('#toasts').textContent.includes('历史'), 'unverified history explained');
    ok(f.d.getElementById('confirmLayer').hidden, 'no confirmation');
  }
  equal(f.writes, []);
  equal(f.requests, []);
  ok(f.d.querySelector('.pj-search-input').placeholder.includes('正文'));
}));

test('resume is single-flight across retained buttons, reopened menus and readback', () => run(false, true, async f => {
  f.record(A).draft = 'draft A';
  f.hold();
  const resume = f.menuItem(f.open(A), '恢复会话'); resume.click(); resume.click(); await f.settle();
  equal(f.requests, [{ action: 'resume', conversationId: A }], 'one stable target, no admission or owner guesses');
  ok(f.menuItem(f.open(A), '恢复会话').disabled, 'reopened menu is disabled while POST is pending');
  f.patch(A, { owner: owner(A, 'two'), lifecycle: 'ready' });
  await f.respond(0, { ok: true, conversationId: A, owner: owner(A, 'two') });
  await until(() => f.reads.length === 1, 'resume outcome readback');
  ok(f.menuItem(f.open(A), '恢复会话').disabled, 'resume stays locked until readback settles');
  await f.releaseRead();
  equal(f.record(A).owner.runtimeGeneration, 'two', 'authoritative owner is read back');
  equal(f.record(A).draft, 'draft A', 'same native session retains its draft');
  ok(!f.menuItem(f.open(A), '重启会话').disabled, 'new live menu is usable after readback');
  equal(f.w.runtimeStore.resources().totalCount, 102, 'running count comes from the full snapshot, not rows');
  equal(f.requests.length, 1, 'readback does not launch, focus, retry or confirm');
  ok(f.d.getElementById('confirmLayer').hidden, 'more than 100 sessions needs no quota confirmation');
}));

test('close waits for an explicit decision and rechecks its owner', () => run(true, true, async f => {
  const layer = f.d.getElementById('confirmLayer');
  f.menuItem(f.open(A), '关闭会话').click(); await f.settle();
  ok(!layer.hidden && layer.textContent.includes('关闭会话'), 'close asks first');
  equal(f.requests.length, 0, 'no POST before confirmation');
  layer.querySelector('.modal-actions button').click(); await f.settle();
  equal(f.requests.length, 0, 'cancel keeps the session');
  f.menuItem(f.open(A), '关闭会话').click(); await f.settle();
  f.patch(A, { owner: owner(A, 'two') }); f.seed();
  layer.querySelector('.danger').click(); await f.settle();
  equal(f.requests.length, 0, 'old decision cannot close the replacement');
}));

test('restart locks close too, captures the full owner and waits for authoritative replacement', () => run(true, true, async f => {
  const menu = f.open(A), restart = f.menuItem(menu, '重启会话'), close = f.menuItem(menu, '关闭会话');
  f.hold(); restart.click(); close.click(); restart.click(); await f.settle();
  equal(f.probes, [{ action: 'restart-impact', owner: owner(A) }]);
  equal(f.requests, [{ action: 'restart', owner: owner(A), args: { version, confirmed: false } }], 'all lifecycle actions share the same conversation lock');
  const busyMenu = f.open(A);
  ok(['重启会话', '关闭会话'].every(label => f.menuItem(busyMenu, label).disabled), 'both reopened live controls are disabled');
  f.patch(A, { owner: owner(A, 'two') }); await f.respond(0, { ok: true, owner: owner(A, 'two') });
  await until(() => f.reads.length > 0, 'restart reads resources');
  ok(f.menuItem(f.open(A), '关闭会话').disabled, 'lock includes pending GET');
  await f.releaseRead();
  equal(f.record(A).owner.runtimeGeneration, 'two', 'restart uses snapshot owner, not the captured old generation');
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose(); await f.settle();
  equal(f.requests[1], { action: 'close', owner: owner(A, 'two') }, 'the next action captures the replacement owner');
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(1); await f.settle();
  ok(!f.menuItem(f.open(A), '恢复会话').disabled, 'close readback exposes dormant recovery');
  equal(f.reads.length, 2, 'restart and close each read back once');
}));

test('locks are per conversation and closing A never blocks or retargets B', () => run(true, false, async f => {
  const close = f.menuItem(f.open(A), '关闭会话'); close.click(); close.click(); await f.confirmClose();
  f.selection.select(B);
  const resume = f.menuItem(f.open(B), '恢复会话'); ok(!resume.disabled, 'unrelated B remains available'); resume.click(); await f.settle();
  equal(f.requests, [{ action: 'close', owner: owner(A) }, { action: 'resume', conversationId: B }], 'independent actions run concurrently');
  f.patch(B, { owner: owner(B), lifecycle: 'ready' }); await f.respond(1, { ok: true, conversationId: B, owner: owner(B) }); await f.settle();
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(0); await f.settle();
  equal(f.record(A).owner, null, 'A is closed only by its actual readback');
  equal(f.record(B).owner.conversationId, B, 'B remains live');
  equal(f.selection.selected, B, 'late close does not replace the selection');
  equal(f.reads.length, 2, 'each completed operation reconciles resources');
}));

test('resume rejection restores retry without clearing drafts or retrying implicitly', () => run(false, true, async f => {
  f.record(A).draft = 'keep this input';
  f.menuItem(f.open(A), '恢复会话').click();
  await f.respond(0, { ok: false, code: 'spawn_failed', error: 'fixture launch failed' }); await f.settle();
  equal(f.requests.length, 1, 'actual backend rejection is never retried automatically');
  equal(f.record(A).draft, 'keep this input', 'failed resume preserves the draft');
  ok(f.d.getElementById('toasts').textContent.includes('fixture launch failed'), 'failure is visible in the initiating selection');
  const retry = f.menuItem(f.open(A), '恢复会话'); ok(!retry.disabled, 'failed resume releases the lock'); retry.click();
  f.patch(A, { owner: owner(A), lifecycle: 'ready' }); await f.respond(1, { ok: true, conversationId: A, owner: owner(A) }); await f.settle();
  equal(f.requests.length, 2, 'only a new explicit click retries');
  equal(f.reads.length, 2, 'both outcomes read back exactly once');
}));

test('partial restart failure reads the actual dormant state and preserves its draft', () => run(true, true, async f => {
  f.record(A).draft = 'restart draft';
  f.menuItem(f.open(A), '重启会话').click();
  f.patch(A, { owner: null, lifecycle: 'dormant', error: 'spawn_failed' });
  await f.respond(0, { ok: false, code: 'spawn_failed', error: 'fixture restart failed' }); await f.settle();
  equal(f.reads.length, 1, 'failed restart still reconciles possible partial closure');
  equal(f.record(A).owner, null, 'failed restart cannot leave a guessed live owner');
  equal(f.record(A).draft, 'restart draft', 'partial closure does not erase the native-session draft');
  ok(!f.menuItem(f.open(A), '恢复会话').disabled, 'the next explicit action reflects actual resources');
  ok(f.d.getElementById('toasts').textContent.includes('fixture restart failed'), 'readback does not hide the original error');
}));

test('cleanup failure releases its lock and retry uses the actual cleanup owner', () => run(true, true, async f => {
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose();
  f.patch(A, { owner: owner(A, 'retired'), lifecycle: 'error', error: 'cleanup_pending' });
  await f.respond(0, { ok: false, code: 'cleanup_pending' }); await f.settle();
  ok(f.d.getElementById('toasts').textContent.includes('清理未完成'), 'known cleanup error keeps its real semantics');
  equal(f.w.runtimeStore.resources().totalCount, 102, 'unconfirmed cleanup does not lower occupancy');
  const retry = f.menuItem(f.open(A), '关闭会话'); ok(!retry.disabled, 'failed close can be explicitly retried'); retry.click(); await f.confirmClose(); await f.settle();
  equal(f.requests[1], { action: 'close', owner: owner(A, 'retired') }, 'retry captures the reconciled full owner');
  f.patch(A, { owner: null, lifecycle: 'dormant', error: null }); await f.respond(1); await f.settle();
  equal(f.reads.length, 2, 'cleanup failure and retry both reconcile');
}));

test('network failure is recoverable and never falls back to Classic commands', () => run(true, true, async f => {
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose(); await f.reject(0); await f.settle();
  equal(f.reads.length, 1, 'network failure still checks actual resources');
  ok(f.d.getElementById('toasts').textContent.includes('fixture_network_failed'), 'network outcome is reported');
  const retry = f.menuItem(f.open(A), '关闭会话'); ok(!retry.disabled, 'network failure releases the lock'); retry.click(); await f.confirmClose(); await f.settle();
  equal(f.requests, [{ action: 'close', owner: owner(A) }, { action: 'close', owner: owner(A) }], 'retry remains on the same captured Runtime owner');
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(1); await f.settle();
}));

test('readback failure cannot hide an accepted restart or strand its action lock', () => run(true, true, async f => {
  f.failNextRead(); f.menuItem(f.open(A), '重启会话').click();
  f.patch(A, { owner: owner(A, 'two') }); await f.respond(0, { ok: true, owner: owner(A, 'two') }); await f.settle();
  equal(f.reads.length, 1, 'one best-effort outcome read was attempted');
  equal(f.requests.length, 1, 'readback failure never repeats restart');
  ok(!f.d.getElementById('toasts').textContent, 'accepted operation is not relabelled as failed');
  f.seed();
  ok(!f.menuItem(f.open(A), '重启会话').disabled, 'later lifecycle snapshot can recover without a stuck lock');
  equal(f.record(A).owner.runtimeGeneration, 'two', 'only authoritative state supplies the replacement owner');
}));

test('a retained menu cannot mutate an owner that changed before activation', () => run(true, true, async f => {
  const close = f.menuItem(f.open(A), '关闭会话');
  f.patch(A, { owner: owner(A, 'two') }); f.seed(); close.click(); await f.settle();
  equal(f.requests, [], 'stale full-owner menu is rejected before sending');
  const current = f.menuItem(f.open(A), '关闭会话'); current.click(); await f.confirmClose(); await f.settle();
  equal(f.requests[0], { action: 'close', owner: owner(A, 'two') }, 'reopening obtains the new actual owner');
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(0); await f.settle();
}));

test('a retained resume menu never resumes a conversation that became live', () => run(false, true, async f => {
  const resume = f.menuItem(f.open(A), '恢复会话');
  f.patch(A, { owner: owner(A), lifecycle: 'ready' }); f.seed(); resume.click(); await f.settle();
  equal(f.requests, [], 'old dormant menu cannot submit after owner replacement');
  ok(!f.menuItem(f.open(A), '关闭会话').disabled, 'the live owner remains available through a new menu');
}));

test('late success for A reconciles A but cannot select, clear or notify in B', () => run(true, true, async f => {
  f.record(A).draft = 'draft A';
  const b = f.record(B); b.draft = 'new draft B'; b.timeline.push({ kind: 'assistant', text: 'message B' });
  f.menuItem(f.open(A), '重启会话').click(); await until(() => f.requests.length === 1, 'restart in flight'); f.selection.select(B);
  const bState = JSON.stringify({ owner: b.owner, draft: b.draft, timeline: b.timeline });
  f.patch(A, { owner: owner(A, 'two'), focused: true });
  await f.respond(0, { ok: true, conversationId: A, owner: owner(A, 'two') }); await f.settle();
  equal(f.record(A).owner.runtimeGeneration, 'two', 'A still receives its resource reconciliation');
  equal(f.selection.selected, B, 'operation receipts never become selection intents');
  equal(f.shown, [A, B], 'completion presents no extra view');
  equal(JSON.stringify({ owner: f.record(B).owner, draft: f.record(B).draft, timeline: f.record(B).timeline }), bState, 'B data is unchanged');
  ok(f.row(B).matches('.on[aria-current="true"]') && !f.row(A).matches('.on'), 'only B stays selected in the real sidebar');
  ok(!f.d.getElementById('toasts').textContent, 'late A success creates no feedback in B');
  equal(f.requests.length, 1, 'no late focus, close or Classic operation is sent');
}));

test('late failure for A does not post an A error into the newly selected B', () => run(true, true, async f => {
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose(); f.selection.select(B);
  await f.respond(0, { ok: false, code: 'runtime_busy', error: 'fixture A only' }); await f.settle();
  equal(f.selection.selected, B, 'late failure preserves B selection');
  equal(f.reads.length, 1, 'late failure still reconciles authoritative resources');
  ok(!f.d.getElementById('toasts').textContent, 'A failure is not misattributed to B');
  ok(!f.menuItem(f.open(A), '关闭会话').disabled, 'A is recoverable on another explicit menu action');
}));

test('restart during an older resource GET requires a post-mutation trailing read', () => run(true, true, async f => {
  f.hold(); const oldRead = f.w.refreshRuntimeResources();
  await until(() => f.reads.length === 1, 'pre-mutation snapshot starts');
  f.menuItem(f.open(A), '重启会话').click();
  f.patch(A, { owner: owner(A, 'two') }); await f.respond(0, { ok: true, owner: owner(A, 'two') }); await f.settle();
  ok(f.menuItem(f.open(A), '关闭会话').disabled, 'existing GET does not prematurely release the mutation lock');
  await f.releaseRead(); await oldRead; await f.settle();
  equal(f.reads.length, 2, 'one new read starts after the older GET finishes');
  equal(f.record(A).owner.runtimeGeneration, 'two', 'old response cannot stand in for the new owner');
  ok(!f.menuItem(f.open(A), '关闭会话').disabled, 'lock releases after the trailing read');
  equal(f.requests.length, 1, 'trailing reconciliation does not repeat the mutation');
}));

test('failed older GET still leaves one post-mutation readback opportunity', () => run(true, true, async f => {
  f.hold(); const oldRead = f.w.refreshRuntimeResources();
  await until(() => f.reads.length === 1, 'pre-mutation snapshot starts');
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose();
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(0); await f.settle();
  await f.rejectRead(); await oldRead; await f.settle();
  equal(f.reads.length, 2, 'the old failure does not consume the mutation readback');
  equal(f.record(A).owner, null, 'the trailing read confirms actual closure');
  ok(!f.menuItem(f.open(A), '恢复会话').disabled, 'the reconciled dormant control is restored');
  equal(f.requests.length, 1, 'failure does not repeat close');
}));

test('old GET and trailing read failure are bounded and do not misreport an accepted close', () => run(true, true, async f => {
  f.hold(); const oldRead = f.w.refreshRuntimeResources();
  await until(() => f.reads.length === 1, 'pre-mutation snapshot starts');
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose();
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(0); await f.settle();
  f.failNextRead(); await f.rejectRead(); await oldRead; await f.settle();
  equal(f.reads.length, 2, 'the trailing failure does not start an unbounded retry loop');
  equal(f.requests.length, 1, 'neither GET failure repeats close');
  ok(!f.d.getElementById('toasts').textContent, 'accepted close is not relabelled as a failure');
  f.seed();
  ok(!f.menuItem(f.open(A), '恢复会话').disabled, 'subsequent authoritative state is not blocked by a stuck lock');
}));

test('owner changes during the shared-flight microtask cannot reach the POST', () => run(true, true, async f => {
  f.menuItem(f.open(A), '关闭会话').click();
  ok(f.w.runtimeLifecyclePending(A), 'the shared lock is acquired synchronously before callback execution');
  f.patch(A, { owner: owner(A, 'two') }); f.seed();
  await f.settle();
  equal(f.requests, [], 'owner is revalidated after the microtask handoff');
  ok(!f.w.runtimeLifecyclePending(A), 'rejecting a stale handoff releases the shared lock');
  const close = f.menuItem(f.open(A), '关闭会话'); ok(!close.disabled, 'fresh menu remains available');
  close.click(); await f.confirmClose(); await f.settle();
  equal(f.requests[0], { action: 'close', owner: owner(A, 'two') }, 'only the fresh owner can reach the backend');
  f.patch(A, { owner: null, lifecycle: 'dormant' }); await f.respond(0); await f.settle();
}));

test('workspace replacement also suppresses late errors even if selection ID is unchanged', () => run(true, true, async f => {
  f.menuItem(f.open(A), '关闭会话').click(); await f.confirmClose(); await f.settle();
  f.w.S.workspaceGeneration++;
  await f.respond(0, { ok: false, code: 'cleanup_pending' }); await f.settle();
  equal(f.reads.length, 1, 'workspace replacement does not skip authoritative resource reconciliation');
  ok(!f.d.getElementById('toasts').textContent, 'previous-workspace error is not shown in the replacement context');
  ok(!f.w.runtimeLifecyclePending(A), 'workspace replacement cannot strand the previous flight');
}));

after(() => console.log(`Session runtime actions: ${assertions} assertions passed; skipped=0; jsdom is not pixel acceptance`));

test('restart of background B names the affected work, cancel does not mutate anything', () => run(true, true, async f => {
  f.impact({ processes: 1, approvals: 2, writes: true, deliveries: 1, children: 1 });
  f.menuItem(f.open(B), '重启会话').click(); await f.settle();
  equal(f.probes, [{ action: 'restart-impact', owner: owner(B) }]);
  const layer = f.d.getElementById('confirmLayer'), card = f.d.getElementById('confirmCard');
  ok(!layer.hidden && card.textContent.includes('Title ' + B));
  for (const word of ['进程', '审批', '写入', '子任务', '结果']) ok(card.textContent.includes(word), word);
  equal(f.d.activeElement.textContent, '取消'); f.d.activeElement.click(); await f.settle();
  equal(f.requests, []); equal(f.reads, []); equal(f.selection.selected, A);
  ok(!f.menuItem(f.open(B), '重启会话').disabled);
}));

test('unknown impact can be rechecked and explicitly accepted using the latest evidence only', () => run(true, true, async f => {
  f.impact({ unknown: true }); f.impact({ unknown: true, compaction: true }, 'b'.repeat(64));
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  const card = f.d.getElementById('confirmCard');
  ok(card.querySelector('button.alt')); card.querySelector('button.alt').click(); await f.settle();
  equal(f.probes.length, 2); equal(f.requests, []); ok(card.textContent.includes('压缩'));
  card.querySelector('button.danger').click(); await f.settle();
  equal(f.requests, [{ action: 'restart', owner: owner(A), args: { version: 'b'.repeat(64), confirmed: true } }]);
  await f.respond(0, { ok: false, code: 'restart_impact_changed' }); await f.settle();
  equal(f.requests.length, 1); equal(f.probes.length, 2); ok(f.d.getElementById('toasts').textContent.includes('变化'));
}));

test('each explicit recheck that becomes idle has a visible receipt and never restarts', () => run(true, true, async f => {
  for (const id of [A, B]) {
    f.impact({ unknown: true }); f.impact({});
    f.menuItem(f.open(id), '重启会话').click(); await f.settle();
    f.d.querySelector('#confirmCard button.alt').click(); await f.settle();
    equal(f.requests, []);
    ok(f.d.getElementById('confirmLayer').hidden);
    const message = f.d.querySelector('#toasts [role="status"]');
    ok(message?.textContent.includes('没有会被中断的工作'), 'the previous check was already dismissed');
    message.remove();
  }
  equal(f.probes.length, 4);
}));

test('an explicit retry retires its previous warning and the same failure is still reported', () => run(true, true, async f => {
  const visible = () => [...f.d.querySelectorAll('#toasts .toast:not([data-leaving="true"])')];
  for (let index = 0; index < 2; index++) {
    f.impact({ processes: 1 });
    f.menuItem(f.open(A), '重启会话').click(); await f.settle();
    equal(visible().length, 0, 'obsolete error during a new decision');
    f.d.querySelector('#confirmCard button.danger').click();
    await f.respond(index, { ok: false, code: 'restart_impact_changed' }); await f.settle();
    equal(visible().length, 1);
    ok(visible()[0].textContent.includes('变化'));
  }
  equal(f.requests.length, 2);
}));

test('a missing or malformed report never becomes idle or opens a blind proceed button', () => run(true, true, async f => {
  for (const response of [{ ok: true }, { ok: true, version, impact: {} }, { ok: false, network: true },
    { ok: true, version, impact: { ...idle, processes: -1 } }, { ok: true, version, impact: { ...idle, future: true } }]) {
    f.replies.push(response); f.menuItem(f.open(A), '重启会话').click(); await f.settle();
    equal(f.requests, []); ok(f.d.getElementById('confirmLayer').hidden);
  }
  ok(f.d.getElementById('toasts').textContent.includes('核对'));
}));

test('owner change, transport loss, selection change and a pending send each withdraw the active restart decision', () => run(true, true, async f => {
  const layer = f.d.getElementById('confirmLayer');
  for (const invalidate of [() => { f.patch(A, { owner: owner(A, 'two') }); f.seed(); },
    () => { f.patch(A, { execution: { branchEpoch: 1, startSequence: 1 } }); f.seed(); },
    () => { f.w.setRuntimeTransport({ online: false }); f.w.setRuntimeTransport({ online: true }); },
    () => { f.selection.select(B); f.selection.select(A); },
    () => f.w.beginRuntimeSubmission(A)]) {
    f.impact({ turn: true }); f.menuItem(f.open(A), '重启会话').click(); await f.settle();
    ok(!layer.hidden); const oldYes = f.d.querySelector('#confirmCard button.danger');
    invalidate(); await f.settle(); ok(layer.hidden); oldYes.click(); await f.settle(); equal(f.requests, []);
  }
}));

test('a late idle probe cannot restart A after A → B → A, and does not replace an unrelated approval', () => run(true, true, async f => {
  const gate = deferred(); f.replies.push(gate.promise);
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  f.selection.select(B); f.selection.select(A); gate.resolve({ ok: true, version, impact: idle }); await f.settle();
  equal(f.requests, []);
  const other = f.w.confirmModal({ title: 'Other approval', meta: { id: 'other' } });
  f.impact({ processes: 1 }); f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  equal(f.w.confirmSurfaceMeta().id, 'other'); equal(f.requests, []); f.w.dismissConfirm(); equal(await other, false);
}));

test('a stale target rejection reads back the new owner before an explicit retry', () => run(true, true, async f => {
  f.replies.push({ ok: false, code: 'stale_runtime' });
  f.patch(A, { owner: owner(A, 'new') });
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  equal(f.requests, []); equal(f.reads.length, 1); equal(f.record(A).owner.runtimeGeneration, 'new');
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  equal(f.requests[0].owner, owner(A, 'new')); await f.respond(0);
}));

test('unknown to idle recheck does not restart, and an uncertain write receipt is never replayed', () => run(true, true, async f => {
  f.impact({ unknown: true });
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  f.d.querySelector('#confirmCard button.alt').click(); await f.settle();
  equal(f.probes.length, 2); equal(f.requests.length, 0);
  ok(f.d.getElementById('confirmLayer').hidden);
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  f.patch(A, { owner: owner(A, 'two') });
  await f.reject(0); await f.settle();
  equal(f.reads.length, 1); equal(f.record(A).owner.runtimeGeneration, 'two');
  equal(f.requests.length, 1); ok(f.d.getElementById('toasts').textContent.includes('未确认'));
}));

test('an interrupted restart does not replace a waiting approval or send a response to it', () => run(true, true, async f => {
  f.impact({ approvals: 1 });
  f.menuItem(f.open(A), '重启会话').click(); await f.settle();
  const old = f.d.querySelector('#confirmCard button.danger');
  const approval = f.w.confirmModal({ title: 'New approval', surface: 'approval', meta: { id: 'approval' } });
  f.patch(A, { owner: owner(A, 'two') }); f.seed(); old.click(); await f.settle();
  equal(f.w.confirmSurfaceMeta().id, 'approval'); equal(f.requests.length, 0);
  f.w.dismissConfirm(); equal(await approval, false);
}));
