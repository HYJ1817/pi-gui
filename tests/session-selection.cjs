'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/session-selection.js');
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('existing and newly registered sessions share one selection, independent of backend focus', async () => {
  const { createSessionSelection } = await load();
  const pending = deferred(), visible = [], opened = [];
  const records = new Map([['a', { owner: { runtimeId: 'a-1' } }]]);
  const controller = createSessionSelection({
    lookup: id => records.get(id),
    register: async args => { opened.push(args); return pending.promise; },
    present: target => visible.push(target),
  });
  controller.select('a');
  const old = controller.open({ path: 'B' }, { id: 'old-b' }, 4);
  assert.deepEqual(opened, [{ project: 'B', session: 'old-b', readOnly: true }]);
  assert.deepEqual(visible, [{ id: 'a', userIndex: null }]);
  assert.equal(controller.selected, 'a');
  records.set('b', { owner: null });
  pending.resolve({ ok: true, conversationId: 'b' });
  await old;
  assert.deepEqual(visible.at(-1), { id: 'b', userIndex: 4 });
  assert.equal(controller.selected, 'b');
});

test('a late open cannot overwrite a newer click, error, or selection dismissal', async () => {
  const { createSessionSelection } = await load();
  const first = deferred(), second = deferred(), third = deferred();
  const waits = [first, second, third], visible = [], errors = [];
  const controller = createSessionSelection({
    lookup: () => ({}),
    register: () => waits.shift().promise,
    present: target => visible.push(target?.id ?? null),
    failed: result => errors.push(result.code),
    requestId: () => 'new-id',
  });
  const stale = controller.open({ path: 'P' });
  controller.select('a');
  const failing = controller.open({ path: 'P' });
  first.resolve({ ok: true, conversationId: 'late' });
  second.resolve({ ok: false, code: 'test-failure' });
  await Promise.all([stale, failing]);
  assert.equal(controller.selected, 'a');
  const dismissed = controller.open({ path: 'P' });
  controller.clear();
  third.resolve({ ok: true, conversationId: 'dismissed' });
  await dismissed;
  assert.deepEqual(visible, ['a', null]);
  assert.deepEqual(errors, ['test-failure']);
});

test('new chat coalesces draft registration and focuses an existing project draft without launching', async () => {
  const { createSessionSelection } = await load();
  const pending = deferred(), requests = [], visible = [];
  let draft = null;
  const controller = createSessionSelection({
    lookup: id => id === draft ? { item: { provisional: true } } : null,
    register: args => { requests.push(args); return pending.promise; },
    present: target => visible.push(target),
    requestId: () => 'request-a',
  });
  const first = controller.openDraft({ path: 'A' });
  const repeated = controller.openDraft({ path: 'A' });
  assert.deepEqual(requests, [{ project: 'A', requestId: 'request-a', readOnly: true, reuseDraft: true }]);
  draft = 'draft-a';
  pending.resolve({ ok: true, conversationId: draft });
  assert.deepEqual(await Promise.all([first, repeated]), [false, true]);
  assert.equal(await controller.openDraft({ path: 'A' }), true);
  assert.equal(requests.length, 2);
  assert.deepEqual(visible, Array.from({ length: 2 }, () => ({ id: 'draft-a', userIndex: null, focusComposer: true })));
});

test('resource focus coalesces navigation and only blurs the last attempted owner', async () => {
  const { createSessionFocus } = await load();
  const a = { conversationId: 'a', runtimeGeneration: '1' }, b = { conversationId: 'b', runtimeGeneration: '2' };
  const first = deferred(), calls = [];
  const sync = createSessionFocus({
    focus: owner => { calls.push(['focus', owner]); return owner === a ? first.promise : { ok: true }; },
    blur: owner => { calls.push(['blur', owner]); return { ok: true }; },
  });
  const pending = sync(a);
  await Promise.resolve();
  sync(null);
  sync(b);
  assert.deepEqual(calls, [['focus', a]]);
  first.resolve({ ok: true });
  await pending;
  await sync({ ...b });
  await sync(null);
  assert.deepEqual(calls, [['focus', a], ['focus', b], ['blur', b]]);
});

test('resource focus does not lose an intent queued as the previous drain finishes', async () => {
  const { createSessionFocus } = await load();
  const first = deferred(), calls = [];
  const sync = createSessionFocus({
    focus: owner => { calls.push(owner.conversationId); return owner.conversationId === 'a' ? first.promise : { ok: true }; },
    blur: () => ({ ok: true }),
  });
  const pending = sync({ conversationId: 'a' });
  await Promise.resolve();
  first.resolve({ ok: true });
  await Promise.resolve();
  await sync({ conversationId: 'b' });
  await pending;
  assert.deepEqual(calls, ['a', 'b']);
});

test('repeated clicks on the same unregistered historical session coalesce to one open request', async () => {
  const { createSessionSelection } = await load();
  const pending = deferred(), requests = [], visible = [];
  const records = new Map();
  const controller = createSessionSelection({
    lookup: id => records.get(id),
    register: args => { requests.push(args); return pending.promise; },
    present: target => visible.push(target),
  });
  const first = controller.open({ path: 'P' }, { id: 'hist-1' });
  const second = controller.open({ path: 'P' }, { id: 'hist-1' });
  const third = controller.open({ path: 'P' }, { id: 'hist-1' });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { project: 'P', session: 'hist-1', readOnly: true });
  records.set('conv-1', { owner: null });
  pending.resolve({ ok: true, conversationId: 'conv-1' });
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, true]);
  assert.deepEqual(visible, [{ id: 'conv-1', userIndex: null }]);
  assert.equal(controller.selected, 'conv-1');
});

test('resource focus retries only on a new request; a stale blur is already complete', async () => {
  const { createSessionFocus } = await load();
  const owner = { conversationId: 'a' };
  let focuses = 0, blurs = 0;
  const sync = createSessionFocus({
    focus: () => { focuses++; throw Error('fixture'); },
    blur: () => { blurs++; return { ok: false, code: 'stale_runtime' }; },
  });
  await sync(owner);
  assert.equal(focuses, 1);
  await sync({ ...owner });
  assert.equal(focuses, 2);
  await sync(null);
  await sync(null);
  assert.equal(blurs, 1);
});

test('title-only history intent is distinct from normal and explicit composer selection', async () => {
  const { createSessionSelection } = await load();
  const visible = [];
  const controller = createSessionSelection({ lookup: () => ({}), present: entry => visible.push(entry) });
  controller.select('a', null, { history: true });
  controller.select('a');
  controller.select('a', null, { focusComposer: true });
  assert.deepEqual(visible, [{ id: 'a', userIndex: null, history: true }, { id: 'a', userIndex: null },
    { id: 'a', userIndex: null, focusComposer: true }]);
});

test('an expired provisional selection restores only its registered project draft, never Classic or an unrelated folder', async () => {
  const { rememberProjectView, rememberedProjectDraft } = await load();
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const a = { path: '/private/project-a', skillsProjectId: 'aa11aa11aa11aa11' };
  const b = { path: '/private/project-b', skillsProjectId: 'bb22bb22bb22bb22' };
  const draft = { kind: 'project', projectDraft: true, conversationId: 'ephemeral' };
  rememberProjectView(storage, draft, b);
  assert.equal(rememberedProjectDraft(storage, [a, b]), b);
  assert.equal(rememberedProjectDraft(storage, [a]), null);
  assert.equal(rememberedProjectDraft(storage, [b, { ...b }]), null);
  assert.ok(!JSON.stringify([...values]).includes('/private/'));
  storage.setItem('pi-gui.selected-conversation.v1', 'other-window');
  assert.equal(rememberedProjectDraft(storage, [a,b]), null);
  rememberProjectView(storage, { kind: 'project', conversationId: 'durable' }, a);
  assert.equal(rememberedProjectDraft(storage, [a,b]), null);
  assert.equal(storage.getItem('pi-gui.selected-conversation.v1'), 'durable');
  assert.equal(rememberedProjectDraft({ getItem() { throw Error(); } }, [b]), null);
});
