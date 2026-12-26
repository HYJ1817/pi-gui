'use strict';
// Offline backend integration. Only owner authority and native history/dispatch
// are fixtures; HTML snapshots, business state, receipts and HTTP IO are real.
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const { createServer } = require('node:http');
const { createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');
const modules = Promise.all([import('../server/html-widget-service.js'), import('../server/html-widget-http.js'),
  import('../server/html-artifact-store.js'), import('../server/html-widget-store.js'),
  import('../public/html-widget-send.js'), import('../lib/secure-files.js')]);
const offline = (name, fn) => test(name, { skip: process.platform !== 'win32' && 'real state writer requires Windows NTFS' }, fn);
const errorCode = code => ({ code });
const deferred = () => { let resolve;const promise = new Promise(done => { resolve = done; });return { promise, resolve }; };
const frameA = 'frame_A_000000001', frameB = 'frame_B_000000001';
const requestId = suffix => 'request_00000000_' + suffix;
const receiptsId = widgetId => createHash('sha256').update(JSON.stringify(['widget-submissions:v1', widgetId])).digest('hex');
const HTML = '<!doctype html><html><body><p>alpha</p></body></html>';

async function fixture(t, options = {}) {
  const [serviceModule, httpModule, artifactModule, stateModule, sendModule, secureFiles] = await modules;
  const dataDir = testTemp('pi-widget-service-');
  const realArtifacts = artifactModule.createHtmlArtifactStore({ dataDir });
  const artifacts = options.wrapArtifacts ? options.wrapArtifacts(realArtifacts) : realArtifacts;
  const files = options.wrapFiles ? options.wrapFiles(secureFiles) : secureFiles;
  let stateStore = stateModule.createHtmlWidgetStore({ dataDir, files });
  let widgets = serviceModule.createHtmlWidgetService({ artifacts, stateStore, prepareHtml: options.prepareHtml });
  let serial = 0, handler, server, base;
  const sessions = new Map(), dispatched = [];
  const world = { artifacts, dataDir, dispatched, ...sendModule };
  function session(sessionId) {
    const result = { sessionId, entries: [], branchEpoch: 1, owner: { conversationId: 'conversation-' + sessionId,
      sessionId, epoch: 1 }, busy: false };
    sessions.set(result.owner.conversationId, result);return result;
  }
  const a = session('native-A');
  function append(s, entry) {
    s.entries.push({ ...entry, parentId: s.entries.at(-1)?.id ?? null });
  }
  function attach(result, s = a) {
    assert.ok(result.details, 'a published version must return native typed details');
    const reference = result.details.artifact;
    append(s, { type: 'message', id: 'result-' + ++serial, message: { role: 'toolResult', toolName: 'html_widget',
      toolCallId: reference.toolCallId, content: [{ type: 'text', text: 'Published widget version.' }], details: result.details } });
  }
  async function execute(input, s = a, context = {}) {
    return widgets.execute({ sessionId: s.sessionId, ...input }, { entries: s.entries.slice(), check() {}, ...context });
  }
  async function publish(action = 'make', input = {}, s = a, attachResult = true) {
    const messageId = 'assistant-' + ++serial, toolCallId = 'call-' + serial;
    append(s, { type: 'message', id: messageId, message: { role: 'assistant', content: [
      { type: 'toolCall', name: 'html_widget', id: toolCallId, arguments: { action, ...input } },
    ] } });
    const result = await execute({ action, ...(action === 'make' ? { title: 'Fixture widget', html: HTML } : {}),
      ...input, messageId, toolCallId }, s);
    if (attachResult && result.details) attach(result, s);
    return result;
  }
  function cut(s) {
    const leafId = s.entries.at(-1)?.id ?? null;
    return { entries: s.entries.slice(), sessionId: s.sessionId, branchEpoch: s.branchEpoch, leafId,
      key: JSON.stringify([s.sessionId, s.branchEpoch, leafId]) };
  }
  function scope(s = a) { return { conversationId: s.owner.conversationId, owner: { ...s.owner } }; }
  const resolveScope = async input => {
    const s = sessions.get(input?.conversationId);
    if (!s || JSON.stringify(input.owner) !== JSON.stringify(s.owner)) throw Object.assign(Error('stale owner'), { code: 'stale_runtime' });
    const admitted = JSON.stringify(s.owner);
    return async () => {
      if (admitted !== JSON.stringify(s.owner)) throw Object.assign(Error('stale owner'), { code: 'stale_runtime' });
      world.readCut?.(s);return cut(s);
    };
  };
  const submit = async (inputScope, command) => {
    dispatched.push({ scope: structuredClone(inputScope), command: structuredClone(command) });
    if (options.submit) return options.submit(inputScope, command, world);
    const s = sessions.get(inputScope.conversationId);
    if (s.busy) return { status: 'queued' };
    append(s, { type: 'message', id: 'user-' + ++serial, message: { role: 'user', content: [
      { type: 'text', text: command.message },
    ] } });
    return { status: 'accepted' };
  };
  function mount() { handler = httpModule.createHtmlWidgetHttp({ widgets, stateStore, resolveScope, submit }); }
  async function serve() {
    if (server) return;
    mount();
    server = createServer((req, res) => {
      Promise.resolve(handler.handle(req, res)).catch(error => { res.statusCode = 500;res.end(JSON.stringify({ unexpected: error.code || error.name })); });
    });
    t.after(() => new Promise(resolve => { server.closeAllConnections();server.close(resolve); }));
    await new Promise((resolve, reject) => { server.once('error', reject);server.listen(0, '127.0.0.1', resolve); });
    base = 'http://127.0.0.1:' + server.address().port;
  }
  async function post(body, s = a, overrides = {}) {
    await serve();
    const response = await fetch(base + '/api/html-widgets', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: scope(s), ...body }),
      signal: AbortSignal.timeout(10000), ...overrides });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }
  function restart() {
    stateStore = stateModule.createHtmlWidgetStore({ dataDir, files });
    widgets = serviceModule.createHtmlWidgetService({ artifacts, stateStore, prepareHtml: options.prepareHtml });
    if (server) mount();
  }
  Object.assign(world, { a, session, append, attach, publish, execute, post, scope, restart, cut });
  return Object.defineProperties(world, { widgets: { get: () => widgets }, stateStore: { get: () => stateStore } });
}

// Only the public Pi session/notification API is a fixture here. Exercise the
// real authenticated /hello and /widget transport, including both allowlists.
async function throughExtension(t, f) {
  const { createHtmlRenderBridge } = await import('../server/html-render-bridge.js');
  const { installHtmlRender } = await import('../extensions/pi-gui-html/index.js');
  const { projectExtensionUi } = await import('../public/extension-ui-model.js');
  const { sessionId, entries } = f.a, tools = new Map(), notices = [];
  const bridge = createHtmlRenderBridge({ widgets: f.widgets, store: f.artifacts, supported: true,
    launch: { identityKey: () => 'fixture' }, getCwd: () => f.dataDir,
    capture: id => ({ sessionId: id }), isCurrent: witness => witness.sessionId === sessionId,
    scopeForWitness: () => ({ kind: 'classic', sessionId, bridgeInstance: 'fixture', workspaceKey: 'fixture',
      bridgeRun: 1, workspaceGeneration: 1 }),
    readState: async () => ({ sessionId }), readEntries: async () => ({ entries, leafId: entries.at(-1).id }) });
  t.after(() => bridge.dispose());
  const { env } = await bridge.prepare();
  const extension = installHtmlRender({ on() {}, registerTool: tool => tools.set(tool.name, tool) },
    { url: env.PI_GUI_HTML_URL, token: env.PI_GUI_HTML_TOKEN });
  t.after(() => extension.dispose());
  const ctx = { cwd: f.dataDir, hasUI: true, sessionManager: { getSessionId: () => sessionId,
    getLeafId: () => entries.at(-1).id, getBranch: () => entries },
  ui: { notify(message, notifyType) { notices.push(projectExtensionUi({ type: 'extension_ui_request', id: 'notice-' + notices.length,
    method: 'notify', message, notifyType })); } } };
  async function invoke(args, name = 'html_widget') {
    const id = 'call-' + entries.length;
    f.append(f.a, { type: 'message', id: 'assistant-' + entries.length, message: { role: 'assistant', content: [
      { type: 'toolCall', name, id, arguments: args },
    ] } });
    return tools.get(name).execute(id, args, undefined, undefined, ctx);
  }
  return { invoke, notices };
}

const makeWidget = { action: 'make', title: 'Fixture', html: HTML };
for (const initial of [true, false]) test('unsupported storage refuses make ' + (initial ? 'with' : 'without') + ' initial state before publication', async t => {
  let publications = 0, captures = 0;
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async capture(...args) {
    captures++;
    if (process.platform !== 'win32') return real.capture(...args);
    throw Object.assign(Error('PRIVATE_NATIVE_DETAIL'), { code: 'secure_files_unsupported' });
  } }), wrapArtifacts: real => ({ ...real, async publish(input) { publications++;return real.publish(input); } }) });
  const { invoke, notices } = await throughExtension(t, f);
  const result = await invoke({ ...makeWidget, ...(initial ? { state: { text: 'PRIVATE_STATE' } } : {}) });
  assert.equal(result.isError, true);assert.equal(result.details.code, 'secure_files_unsupported');
  assert.equal(captures, 1);assert.equal(publications, 0);
  const failure = JSON.parse(result.content[0].text);
  assert.equal(failure.ok, false);assert.equal(failure.code, result.details.code);
  assert.match(failure.recovery, /Windows x64.*NTFS/);assert.match(failure.recovery, /Do not retry/);
  assert.match(failure.recovery, /html_render/);assert.match(failure.recovery, /text/);
  assert.doesNotMatch(failure.recovery, /host availability|declared resources/);
  assert.equal(notices.length, 1);assert.equal(notices[0].notifyType, 'warning');
  assert.match(notices[0].message, /不支持.*Windows x64.*NTFS/);assert.match(notices[0].message, /普通图表|普通可视化/);
  assert.doesNotMatch(JSON.stringify([notices, result]), /PRIVATE_|<html>|secure_files_native/);
  assert.ok((await invoke({ action: 'help' })).content[0].text.includes(failure.recovery));
  if (process.platform === 'win32' || process.platform === 'linux') {
    const plain = await invoke({ title: 'Local chart', html: HTML }, 'html_render');
    assert.equal(plain.isError, undefined);assert.equal(plain.details.artifact.widgetId, undefined);
    assert.equal(publications, 1);assert.equal(captures, 1);
  }
});

test('a native storage failure retains html_store_unavailable without a platform warning', async t => {
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async capture() {
    throw Object.assign(Error('PRIVATE_NATIVE_DETAIL'), { code: 'secure_files_native_unavailable' });
  } }) });
  const { invoke, notices } = await throughExtension(t, f);
  const result = await invoke({ ...makeWidget, state: { count: 1 } });
  assert.equal(result.isError, true);assert.equal(result.details.code, 'html_store_unavailable');
  assert.match(JSON.parse(result.content[0].text).recovery, /storage/i);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|Windows x64|NTFS|declared resources/);
  assert.deepEqual(notices, []);
});

offline('supported storage keeps native make, read and state-free publication through the private bridge', async t => {
  const f = await fixture(t), { invoke, notices } = await throughExtension(t, f);
  for (const initial of [true, false]) {
    const made = await invoke({ ...makeWidget, ...(initial ? { state: { count: 1 } } : {}) });
    assert.equal(made.isError, undefined, made.content[0].text);f.attach(made);
    const read = await invoke({ action: 'read', id: made.details.artifact.widgetId });
    assert.deepEqual(JSON.parse(read.content[0].text).state, initial ? { state: { count: 1 }, revision: 1 } : { state: {}, revision: 0 });
  }
  assert.deepEqual(notices, []);
});

offline('an existing widget reports unsupported storage through the viewer and tool, preserving its state', async t => {
  let unsupported = false;
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async capture(...args) {
    if (unsupported) throw Object.assign(Error('PRIVATE_NATIVE_DETAIL'), { code: 'secure_files_unsupported' });
    return real.capture(...args);
  } }) });
  const made = await f.publish('make', { state: { n: 7 } });
  unsupported = true;f.restart();
  const { invoke, notices } = await throughExtension(t, f);
  for (const input of [{ action: 'read' }, { action: 'state', expectedRevision: 1, patch: { n: 2 } },
    { action: 'submit', summary: 'Send once', data: {}, requestId: requestId('unsupported') }]) {
    const result = await f.post({ id: made.id, ...input });
    assert.equal(result.status, 409);assert.deepEqual(result.body, { ok: false, code: 'secure_files_unsupported' });
  }
  assert.equal(f.dispatched.length, 0);
  assert.equal((await invoke({ action: 'list' })).isError, undefined);
  for (const input of [{ action: 'open' }, { action: 'write', baseVersion: made.baseVersion, html: HTML + 'next' },
    { action: 'state' }, { action: 'change_state', expectedRevision: 1, patch: { n: 2 } }]) {
    const result = await invoke({ id: made.id, ...input });
    assert.equal(result.details.code, 'secure_files_unsupported');
  }
  assert.equal(notices.length, 4);
  unsupported = false;f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), { revision: 1, state: { n: 7 } });
});

offline('make is invisible until its native result enters the branch; read/write/edit/restore retain immutable versions', async t => {
  const f = await fixture(t), made = await f.publish('make', { state: { count: 1 } }, f.a, false);
  await assert.rejects(f.execute({ action: 'read', id: made.id }), errorCode('reference_pending'));
  f.attach(made);
  assert.deepEqual((await f.execute({ action: 'read', id: made.id })).state, { state: { count: 1 }, revision: 1 });
  const written = await f.publish('write', { id: made.id, baseVersion: made.baseVersion, html: HTML.replace('alpha', 'bravo') });
  const edited = await f.publish('edit', { id: made.id, baseVersion: written.baseVersion, edits: [{ oldText: 'bravo', newText: 'charlie' }] });
  const restored = await f.publish('restore', { id: made.id, baseVersion: edited.baseVersion, version: made.baseVersion });
  assert.deepEqual([made.version, written.version, edited.version, restored.version], [1, 2, 3, 4]);
  assert.equal(new Set([made.id, written.id, edited.id, restored.id]).size, 1);
  for (const [result, expected] of [[made, HTML], [written, HTML.replace('alpha', 'bravo')],
    [edited, HTML.replace('alpha', 'charlie')], [restored, HTML]]) {
    assert.equal((await f.artifacts.read(result.baseVersion)).html, expected);
    assert.equal((await f.execute({ action: 'read', id: made.id, version: result.baseVersion })).html, expected);
  }
  const current = await f.execute({ action: 'read', id: made.id });
  assert.equal(current.widget.versions.length, 4);assert.equal(current.baseVersion, restored.baseVersion);
});

offline('baseVersion is required and stale writes, edits and restores cannot publish a new version', async t => {
  const f = await fixture(t), first = await f.publish();
  const latest = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>new</p>' });
  for (const baseVersion of [undefined, first.baseVersion, '0'.repeat(64)]) {
    for (const action of ['write', 'edit', 'restore']) {
      await assert.rejects(f.publish(action, { id: first.id, baseVersion, html: HTML + 'other',
        version: first.baseVersion, edits: [{ oldText: 'alpha', newText: 'other' }] }), errorCode('widget_version_conflict'));
    }
  }
  const current = await f.execute({ action: 'read', id: first.id });
  assert.equal(current.widget.versions.length, 2);assert.equal(current.baseVersion, latest.baseVersion);
});

offline('reopened widgets survive long history recovery without duplicating retained cards', async t => {
  const f = await fixture(t), made = await f.publish();
  const opened = await f.execute({ action: 'open', id: made.id });
  const { timelineFromMessages } = await import('../public/runtime-timeline.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const { planHistory } = await import('../public/tool-history.js');
  const original = f.a.entries.filter(entry => entry.type === 'message').map(entry => entry.message);
  const reopen = id => [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'html_widget', arguments: { action: 'open', id: made.id } }] },
    { role: 'toolResult', toolName: 'html_widget', toolCallId: id, content: [], details: opened.details },
  ];
  assert.equal(opened.details.artifact.toolCallId, made.details.artifact.toolCallId);
  for (const filler of [[],
    Array.from({ length: 245 }, (_, i) => ({ role: 'user', content: 'history ' + i })),
    Array.from({ length: 30 }, () => ({ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(48000) }] })),
  ]) {
    const input = [...original, ...filler, ...reopen('open-call|fc-open'), ...reopen('open-again')];
    const wire = projectRuntimeEvent({ type: 'response', command: 'get_messages', success: true, data: { messages: input } });
    for (const [blocks, baseline] of [
      [timelineFromMessages(input).blocks, timelineFromMessages(original).blocks],
      [timelineFromMessages(input, { nativePath: true }).blocks, timelineFromMessages(original, { nativePath: true }).blocks],
      [timelineFromMessages(wire.data.messages).blocks, timelineFromMessages(original).blocks],
      [planHistory(input), planHistory(original)],
    ]) {
      const cards = blocks.filter(block => block.kind === 'html_artifact');
      assert.equal(cards.length, 1, 'recovery retains exactly one recent widget');
      assert.equal(cards[0].artifact.id, made.baseVersion);
      if (!filler.length) assert.equal(blocks.indexOf(cards[0]), baseline.findIndex(block => block.kind === 'html_artifact'),
        'retained card stays at its original position');
    }
  }
  // A mismatched ordinary publication must not gain the reopen exception.
  for (const details of [{ ...opened.details, reopened: false }, opened.details]) {
    const toolName = details.reopened ? 'html_render' : 'html_widget';
    const result = { role: 'toolResult', toolName, toolCallId: 'unrelated-call', content: [], details };
    assert.equal(timelineFromMessages([result]).blocks.filter(block => block.kind === 'html_artifact').length, 0);
  }
});

offline('identical HTML metadata is a no-op and sequential edits require one exact match', async t => {
  const f = await fixture(t), made = await f.publish();
  const unchanged = await f.publish('write', { id: made.id, baseVersion: made.baseVersion, html: HTML });
  assert.deepEqual(unchanged, { id: made.id, baseVersion: made.baseVersion, unchanged: true });
  for (const edits of [[{ oldText: 'missing', newText: 'x' }], [{ oldText: 'alpha', newText: 'alpha alpha' }, { oldText: 'alpha', newText: 'x' }]]) {
    await assert.rejects(f.publish('edit', { id: made.id, baseVersion: made.baseVersion, edits }), errorCode('widget_edit_mismatch'));
  }
  assert.equal((await f.execute({ action: 'read', id: made.id })).widget.versions.length, 1);
  assert.equal((await f.artifacts.read(made.baseVersion)).html, HTML);
});

offline('an awaited source publication excludes overlapping writes, edits and restores until its native result enters the branch', async t => {
  for (const action of ['write', 'edit', 'restore']) {
    const entered = deferred(), release = deferred();
    let paused = false, publications = 0;
    const f = await fixture(t, { wrapArtifacts: real => ({ ...real, async publish(input) {
      publications++;
      if (paused) { entered.resolve();await release.promise; }
      return real.publish(input);
    } }) });
    const first = await f.publish();
    const second = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML.replace('alpha', 'bravo') });
    const payload = { id: first.id, baseVersion: second.baseVersion,
      ...(action === 'write' ? { html: HTML.replace('alpha', 'charlie') } : action === 'edit'
        ? { edits: [{ oldText: 'bravo', newText: 'charlie' }] } : { version: first.baseVersion }) };
    paused = true;
    const pending = f.publish(action, payload, f.a, false);
    try {
      await entered.promise;
      for (const competitor of ['write', 'edit', 'restore']) {
        await assert.rejects(f.execute({ action: competitor, id: first.id, baseVersion: second.baseVersion,
          html: HTML + '<p>competitor</p>', version: first.baseVersion,
          edits: [{ oldText: 'bravo', newText: 'competitor' }], messageId: 'competitor-' + competitor,
          toolCallId: 'competitor-call-' + competitor }), errorCode('widget_version_conflict'));
      }
      assert.equal(publications, 3, 'the three competitors never reached artifact publication');
    } finally { paused = false;release.resolve(); }
    const completed = await pending;
    assert.equal(completed.version, 3);
    // The source exists on disk, but a different native tuple must remain
    // excluded until the result is proven by the current branch.
    await assert.rejects(f.execute({ action: 'write', id: first.id, baseVersion: second.baseVersion,
      html: HTML + '<p>before native append</p>', messageId: 'not-yet-visible', toolCallId: 'pending-call' }), errorCode('widget_version_conflict'));
    const retry = await f.execute({ action, ...payload, messageId: completed.details.artifact.messageId,
      toolCallId: completed.details.artifact.toolCallId });
    assert.deepEqual(retry, completed);assert.equal(publications, 3);
    assert.equal((await f.execute({ action: 'read', id: first.id })).baseVersion, second.baseVersion);
    f.attach(completed);
    const next = await f.publish('write', { id: first.id, baseVersion: completed.baseVersion, html: HTML + '<p>after append</p>' });
    assert.equal(next.version, 4);assert.equal(publications, 4);
    assert.equal((await f.execute({ action: 'read', id: first.id })).widget.versions.length, 4);
  }
});

offline('F1 initial tool state rechecks cancellation after preparing its real storage directory', async t => {
  const entered = deferred(), release = deferred(), controller = new AbortController();
  let writes = 0, artifactWrites = 0;
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async ensureDir(...args) {
    const result = await real.ensureDir(...args);entered.resolve();await release.promise;return result;
  }, async write(...args) { writes++;return real.write(...args); } }),
  wrapArtifacts: real => ({ ...real, async publish(...args) { artifactWrites++;return real.publish(...args); } }) });
  const input = { action: 'make', title: 'Cancelled state', html: HTML, messageId: 'cancelled-message',
    toolCallId: 'cancelled-call', state: { mustNotPersist: true } };
  const id = createHash('sha256').update(JSON.stringify(['pi-gui:widget:v1', f.a.sessionId, input.messageId, input.toolCallId])).digest('hex');
  const pending = f.execute(input, f.a, { signal: controller.signal, check() {
    if (controller.signal.aborted) throw Object.assign(Error('cancelled'), { code: 'html_cancelled' });
  } });
  const rejected = assert.rejects(pending, errorCode('html_cancelled'));
  try { await entered.promise;assert.equal(writes, 0);controller.abort(); } finally { release.resolve(); }
  await rejected;
  assert.equal(writes, 0, 'cancellation must be observed before the real writer');
  assert.equal(artifactWrites, 0);
  f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, id, '1'), { state: {}, revision: 0 });
});

offline('F2 unchanged source validates initial state before source deduplication', async t => {
  const f = await fixture(t), made = await f.publish();
  const input = { id: made.id, baseVersion: made.baseVersion, html: HTML };
  await assert.rejects(f.publish('write', { ...input, state: [] }), errorCode('widget_state_invalid'));
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), { state: {}, revision: 0 });
});

offline('F2 unchanged source initializes missing schema state without replacing initialized data', async t => {
  const f = await fixture(t), made = await f.publish();
  const input = { id: made.id, baseVersion: made.baseVersion, html: HTML };
  const unchanged = await f.publish('write', { ...input, state: { selected: 'initial' } });
  assert.deepEqual(unchanged, { id: made.id, baseVersion: made.baseVersion, unchanged: true });
  const expected = { state: { selected: 'initial' }, revision: 1 };
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), expected);
  await f.publish('write', { ...input, state: { selected: 'initial' } });
  await assert.rejects(f.publish('write', { ...input, state: { selected: 'overwrite' } }), errorCode('widget_state_exists'));
  assert.equal((await f.execute({ action: 'read', id: made.id })).widget.versions.length, 1);
  f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), expected);
});

offline('F4 a publication removed from the verified native branch cannot pin a fresh tuple', async t => {
  const f = await fixture(t), made = await f.publish(), base = structuredClone(f.a.entries);
  const lost = await f.publish('write', { id: made.id, baseVersion: made.baseVersion, html: HTML + '<p>lost</p>' }, f.a, false);
  f.a.entries = base;f.a.branchEpoch++;
  const fresh = await f.publish('write', { id: made.id, baseVersion: made.baseVersion, html: HTML + '<p>fresh</p>' });
  assert.equal(fresh.version, 2);assert.notEqual(fresh.baseVersion, lost.baseVersion);
  assert.equal((await f.execute({ action: 'read', id: made.id })).baseVersion, fresh.baseVersion);
  assert.equal((await f.execute({ action: 'read', id: made.id })).widget.versions.length, 2);
  f.restart();
  assert.equal((await f.execute({ action: 'read', id: made.id })).baseVersion, fresh.baseVersion);
});

offline('F4 stale publication contexts release their own reservation without weakening live exclusion', async t => {
  const f = await fixture(t), made = await f.publish();
  let current = true;
  const input = { action: 'write', id: made.id, baseVersion: made.baseVersion, html: HTML + '<p>cancelled</p>',
    messageId: 'stale-source-message', toolCallId: 'stale-source-call' };
  const competitor = { ...input, html: HTML + '<p>replacement</p>', toolCallId: 'fresh-source-call' };
  f.append(f.a, { type: 'message', id: input.messageId, message: { role: 'assistant', content: [
    { type: 'toolCall', name: 'html_widget', id: input.toolCallId, arguments: input },
    { type: 'toolCall', name: 'html_widget', id: competitor.toolCallId, arguments: competitor },
  ] } });
  const lost = await f.execute(input, f.a, { check() {
    if (!current) throw Object.assign(Error('old owner'), { code: 'stale_runtime' });
  } });
  await assert.rejects(f.execute(competitor), errorCode('widget_version_conflict'));
  current = false;
  const fresh = await f.execute(competitor);
  assert.equal(fresh.version, 2);assert.notEqual(fresh.baseVersion, lost.baseVersion);
  f.attach(fresh);
  assert.equal((await f.execute({ action: 'read', id: made.id })).baseVersion, fresh.baseVersion);
});

offline('F4 normal response abort cannot unlock an unappended publication and fresh retries revalidate', async t => {
  const f = await fixture(t), made = await f.publish(), controller = new AbortController();
  const input = { action: 'write', id: made.id, baseVersion: made.baseVersion, html: HTML + '<p>pending append</p>',
    messageId: 'closing-response-message', toolCallId: 'closing-response-call' };
  f.append(f.a, { type: 'message', id: input.messageId, message: { role: 'assistant', content: [
    { type: 'toolCall', name: 'html_widget', id: input.toolCallId, arguments: input },
  ] } });
  const result = await f.execute(input, f.a, { signal: controller.signal, check() {
    if (controller.signal.aborted) throw Object.assign(Error('response closed'), { code: 'html_cancelled' });
  } });
  controller.abort();
  await assert.rejects(f.execute({ ...input, messageId: 'parallel-message', toolCallId: 'parallel-call' }), errorCode('widget_version_conflict'));
  assert.deepEqual(await f.execute(input), result, 'a current retry of the same native tuple reuses the immutable result');
  await assert.rejects(f.execute(input, f.a, { check() {
    throw Object.assign(Error('retry cancelled'), { code: 'html_cancelled' });
  } }), errorCode('html_cancelled'));
  f.attach(result);
  assert.equal((await f.publish('write', { id: made.id, baseVersion: result.baseVersion, html: HTML + '<p>next</p>' })).version, 3);
});

offline('initial state survives a failed artifact publication and same-tuple retry only accepts identical state', async t => {
  let failedInput, publicationCalls = 0;
  const failure = Object.assign(Error('fixture publication failed'), { code: 'fixture_publish_failed' });
  const f = await fixture(t, { wrapArtifacts: real => ({ ...real, async publish(input) {
    publicationCalls++;
    if (!failedInput) { failedInput = structuredClone(input);throw failure; }
    return real.publish(input);
  } }) });
  const initial = { z: [{ x: 1, y: 2 }], a: true };
  await assert.rejects(f.publish('make', { state: initial }), actual => actual === failure);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, failedInput.widgetId, '1'), { state: initial, revision: 1 });
  const retryInput = { action: 'make', title: failedInput.title, html: failedInput.html,
    messageId: failedInput.messageId, toolCallId: failedInput.toolCallId };
  await assert.rejects(f.execute({ ...retryInput, state: { changed: true } }), errorCode('widget_state_exists'));
  assert.equal(publicationCalls, 1);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, failedInput.widgetId, '1'), { state: initial, revision: 1 });
  const retry = await f.execute({ ...retryInput, state: { a: true, z: [{ y: 2, x: 1 }] } });
  assert.equal(publicationCalls, 2);assert.equal(retry.version, 1);
  f.attach(retry);
  assert.deepEqual((await f.execute({ action: 'state', id: retry.id })).state, { state: initial, revision: 1 });
});

offline('historical HTTP state is read-only while schemas preserve independent state through restore', async t => {
  const f = await fixture(t), first = await f.publish('make', { state: { count: 1 } });
  const second = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>schema2</p>',
    stateSchema: '2', state: { selected: 'two' } });
  const old = await f.post({ action: 'read', id: first.id, artifactId: first.baseVersion });
  assert.equal(old.status, 200);assert.deepEqual(old.body.state, { state: { count: 1 }, revision: 1 });
  const rejected = await f.post({ action: 'state', id: first.id, artifactId: first.baseVersion, expectedRevision: 1, patch: { count: 99 } });
  assert.equal(rejected.status, 409);assert.equal(rejected.body.code, 'widget_historical_readonly');
  const changed = await f.post({ action: 'state', id: first.id, artifactId: second.baseVersion, expectedRevision: 1, patch: { selected: 'changed' } });
  assert.equal(changed.status, 200);assert.deepEqual(changed.body.state, { state: { selected: 'changed' }, revision: 2 });
  await f.publish('restore', { id: first.id, baseVersion: second.baseVersion, version: first.baseVersion });
  assert.deepEqual((await f.execute({ action: 'state', id: first.id })).state, { state: { count: 1 }, revision: 1 });
  assert.deepEqual((await f.execute({ action: 'read', id: first.id, version: second.baseVersion })).state, { state: { selected: 'changed' }, revision: 2 });
});

offline('tool change_state cannot silently redirect a historical version write into the latest schema', async t => {
  const f = await fixture(t), first = await f.publish('make', { state: { n: 1 } });
  const second = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>new schema</p>',
    stateSchema: '2', state: { n: 2 } });
  await assert.rejects(f.execute({ action: 'change_state', id: first.id, version: first.baseVersion,
    expectedRevision: 1, patch: { n: 99 } }), errorCode('widget_historical_readonly'));
  assert.deepEqual((await f.execute({ action: 'read', id: first.id, version: second.baseVersion })).state, { state: { n: 2 }, revision: 1 });
});

offline('a cross-session fork inherits source references but has independent state and later source versions', async t => {
  const f = await fixture(t), first = await f.publish('make', { state: { n: 1 } });
  const fork = f.session('native-fork');fork.entries = structuredClone(f.a.entries);
  assert.deepEqual((await f.execute({ action: 'read', id: first.id }, fork)).state, { state: {}, revision: 0 });
  const written = await f.post({ action: 'state', id: first.id, expectedRevision: 0, value: { fork: true } }, fork);
  assert.equal(written.status, 200);
  const next = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>fork</p>' }, fork);
  assert.equal(next.id, first.id);assert.equal(next.version, 2);assert.equal(next.details.artifact.sessionId, fork.sessionId);
  assert.deepEqual((await f.execute({ action: 'state', id: first.id })).state, { state: { n: 1 }, revision: 1 });
  assert.deepEqual((await f.execute({ action: 'state', id: first.id }, fork)).state, { state: { fork: true }, revision: 1 });
  assert.equal((await f.execute({ action: 'read', id: first.id })).widget.versions.length, 1);
});

offline('unreferenced branches reject read/state/telemetry/submit despite an existing physical artifact', async t => {
  const f = await fixture(t), made = await f.publish(), empty = f.session('native-empty');
  assert.equal((await f.artifacts.read(made.baseVersion)).html, HTML);
  for (const action of ['read', 'state', 'sync', 'telemetry', 'submit']) {
    const response = await f.post({ action, id: made.id, artifactId: made.baseVersion, expectedRevision: 0,
      patch: { hidden: true }, instanceId: frameA, errors: [], requestId: requestId('hidden'), summary: 'Hidden', data: {} }, empty);
    assert.equal(response.status, 409);assert.equal(response.body.code, 'reference_pending');
  }
  assert.equal(f.dispatched.length, 0);
  const [assistant, result] = structuredClone(f.a.entries);
  const mismatched = structuredClone(assistant);mismatched.message.content[0].name = 'other_tool';
  for (const entries of [[result], [mismatched, result], [assistant, result, { ...result, id: 'duplicate-result' }]]) {
    empty.entries = entries;
    const response = await f.post({ action: 'read', id: made.id, artifactId: made.baseVersion }, empty);
    assert.equal(response.status, 409);assert.equal(response.body.code, 'reference_pending');
  }
});

offline('HTTP state CAS conflicts preserve data and branch navigation before mutation rejects authority', async t => {
  const f = await fixture(t), made = await f.publish('make', { state: { n: 1 } });
  const stale = await f.post({ action: 'state', id: made.id, expectedRevision: 0, patch: { n: 99 } });
  assert.equal(stale.status, 409);assert.equal(stale.body.code, 'widget_state_conflict');
  let reads = 0;
  f.readCut = s => { if (++reads === 2) s.branchEpoch++; };
  const navigated = await f.post({ action: 'state', id: made.id, expectedRevision: 1, patch: { n: 99 } });
  delete f.readCut;
  assert.equal(navigated.status, 409);assert.equal(navigated.body.code, 'stale_runtime');
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.state, { state: { n: 1 }, revision: 1 });
});

offline('branch changes reject state writes and no-ops queued behind a ledger read before reaching the writer', async t => {
  for (const update of [{ patch: { n: 99 } }, { value: { n: 99 } }, { value: { n: 1 } }]) {
    const entered = deferred(), release = deferred(), admitted = deferred();
    let armed = false, writes = 0;
    const f = await fixture(t, { wrapFiles: real => ({ ...real, async read(...args) {
      const result = await real.read(...args);
      if (armed) { armed = false;entered.resolve();await release.promise; }
      return result;
    }, async write(...args) { writes++;return real.write(...args); } }) });
    const made = await f.publish('make', { state: { n: 1 } });
    const before = await f.stateStore.read(f.a.sessionId, made.id);
    const written = writes;armed = true;
    const ahead = f.stateStore.read(f.a.sessionId, made.id);
    await entered.promise;
    let cuts = 0;
    f.readCut = () => { if (++cuts === 2) admitted.resolve(); };
    const pending = f.post({ action: 'state', id: made.id, expectedRevision: 1, ...update });
    try {
      await Promise.race([admitted.promise, pending.then(() => assert.fail('mutation settled before queue admission'))]);
      // Drain the successful scope-check continuations so change() is queued
      // behind the still-blocked real read, without relying on elapsed time.
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(writes, written, 'the mutation is still queued behind its predecessor');
      f.a.branchEpoch++;
    } finally { delete f.readCut;release.resolve(); }
    await ahead;
    const response = await pending;
    assert.equal(response.status, 409);assert.equal(response.body.code, 'stale_runtime');
    assert.equal(writes, written, 'stale authority must be rejected before files.write');
    assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), before);
    f.restart();
    assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.state, before);
    const retry = await f.post({ action: 'state', id: made.id, expectedRevision: 1, ...update });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body.state, update.value?.n === 1 ? before : { state: { n: 99 }, revision: 2 });
  }
});

offline('branch changes while preparing the first state directory leave no state file or revision behind', async t => {
  const entered = deferred(), release = deferred();
  let armed = false, writes = 0;
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async ensureDir(...args) {
    const result = await real.ensureDir(...args);
    if (armed) { armed = false;entered.resolve();await release.promise; }
    return result;
  }, async write(...args) { writes++;return real.write(...args); } }) });
  const made = await f.publish();armed = true;
  const body = { action: 'state', id: made.id, expectedRevision: 0, value: { n: 1 } };
  const pending = f.post(body);
  try {
    await entered.promise;assert.equal(writes, 0);f.a.branchEpoch++;
  } finally { release.resolve(); }
  const response = await pending;
  assert.equal(response.status, 409);assert.equal(response.body.code, 'stale_runtime');
  assert.equal(writes, 0);
  f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), { state: {}, revision: 0 });
  const retry = await f.post(body);
  assert.equal(retry.status, 200);assert.deepEqual(retry.body.state, { state: { n: 1 }, revision: 1 });
  assert.equal(writes, 1);
});

offline('branch changes during pending-receipt I/O reject admission without persisting a marker or dispatching native', async t => {
  const entered = deferred(), release = deferred();
  let armed = false, reads = 0, writes = 0;
  const f = await fixture(t, { wrapFiles: real => ({ ...real, async read(...args) {
    const result = await real.read(...args);
    // The first read discovers receipts. The second belongs to change() after
    // send() has already validated its scope and is preparing the pending CAS.
    if (armed && ++reads === 2) { armed = false;entered.resolve();await release.promise; }
    return result;
  }, async write(...args) { writes++;return real.write(...args); } }) });
  const made = await f.publish('make', { state: { n: 1 } }), receiptId = receiptsId(made.id);
  const before = await f.stateStore.read(f.a.sessionId, receiptId, 'receipts'), written = writes;
  const body = { action: 'submit', id: made.id, requestId: requestId('stale_io'), summary: 'Scope changed', data: { n: 1 } };
  armed = true;
  const pending = f.post(body);
  try {
    await entered.promise;assert.equal(writes, written);assert.equal(f.dispatched.length, 0);f.a.branchEpoch++;
  } finally { release.resolve(); }
  const response = await pending;
  assert.equal(response.status, 409);assert.equal(response.body.code, 'stale_runtime');
  assert.equal(writes, written);assert.equal(f.dispatched.length, 0);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptId, 'receipts'), before);
  f.restart();
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, []);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptId, 'receipts'), before);
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
  assert.equal(f.dispatched.length, 1);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, made.id), { state: { n: 1 }, revision: 1 });
});

offline('HTTP validates the owner, method and body and emits private non-cacheable responses', async t => {
  const f = await fixture(t), made = await f.publish();
  const good = await f.post({ action: 'read', id: made.id });
  assert.equal(good.status, 200);assert.equal(good.headers.get('cache-control'), 'no-store');
  assert.equal(good.headers.get('x-content-type-options'), 'nosniff');
  const badOwner = await f.post({ action: 'read', id: made.id, scope: { ...f.scope(), owner: { ...f.a.owner, epoch: 0 } } });
  assert.equal(badOwner.status, 409);assert.equal(badOwner.body.code, 'stale_runtime');
  for (const body of [{ action: 'read', id: made.id, extra: true }, { action: 'unknown' }, []]) {
    const response = await f.post(body);assert.equal(response.status, 400);
  }
  assert.equal((await f.post({}, f.a, { method: 'GET', body: undefined })).status, 405);
  assert.equal((await f.post({}, f.a, { body: '{broken' })).status, 400);
  assert.equal((await f.post({}, f.a, { body: JSON.stringify({ action: 'read', padding: 'x'.repeat(128 * 1024) }) })).status, 413);
});

offline('telemetry deduplicates bounded errors and isolates session and source-version observations', async t => {
  const f = await fixture(t), first = await f.publish();
  const send = errors => f.post({ action: 'telemetry', id: first.id, artifactId: first.baseVersion, errors });
  const row = { kind: 'rejection', message: 'fixture rejection', stack: 'fixture stack' };
  assert.equal((await send([row, row])).status, 200);
  let errors = (await f.execute({ action: 'errors', id: first.id })).errors;
  assert.equal(errors.length, 1);assert.equal(errors[0].count, 2);assert.equal(errors[0].signature, undefined);
  assert.equal(errors[0].message, row.message);assert.ok(Number.isFinite(Date.parse(errors[0].at)));
  assert.equal((await send(Array.from({ length: 20 }, (_, n) => ({ kind: 'error', message: 'error ' + n })))).status, 200);
  errors = (await f.execute({ action: 'errors', id: first.id })).errors;
  assert.equal(errors.length, 20);assert.equal(errors.some(item => item.message === row.message), false);
  for (const invalid of [[{ message: 'x'.repeat(1001) }], [{ kind: 'bad', message: 'x' }], Array.from({ length: 21 }, () => row)]) {
    assert.equal((await send(invalid)).status, 400);
  }
  const fork = f.session('native-fork');fork.entries = structuredClone(f.a.entries);
  assert.deepEqual((await f.execute({ action: 'errors', id: first.id }, fork)).errors, []);
  const second = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>v2</p>' });
  assert.deepEqual((await f.execute({ action: 'errors', id: first.id })).errors, []);
  assert.equal((await f.execute({ action: 'errors', id: first.id, version: first.baseVersion })).errors.length, 20);
  assert.notEqual(first.baseVersion, second.baseVersion);
});

offline('frame presence has a 16-instance cap, source/session binding and a 15-second lease', async t => {
  const f = await fixture(t), made = await f.publish(), reference = made.details.artifact;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  for (let n = 0; n < 16; n++) f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: 'frame_fixture_' + String(n).padStart(4, '0') });
  assert.equal((await f.execute({ action: 'frames', id: made.id })).frames.length, 16);
  assert.throws(() => f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA }), errorCode('widget_instance_limit'));
  assert.deepEqual(f.widgets.frames('other-session', reference), []);
  t.mock.timers.tick(15001);
  assert.deepEqual((await f.execute({ action: 'frames', id: made.id })).frames, []);
  f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA });
  assert.equal(f.widgets.frames(f.a.sessionId, reference)[0].instanceId, frameA);
});

offline('run commands deliver once and results bind to request, instance, source version and session', async t => {
  const f = await fixture(t), first = await f.publish();
  const second = await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>v2</p>' });
  const fork = f.session('native-fork');fork.entries = structuredClone(f.a.entries);
  const sync = (instanceId, artifactId = first.baseVersion, s = f.a) => f.post({ action: 'sync', id: first.id, artifactId, instanceId }, s);
  assert.equal((await sync(frameA)).status, 200);assert.equal((await sync(frameB)).status, 200);
  const pending = f.execute({ action: 'run', id: first.id, version: first.baseVersion, instanceId: frameA, code: 'return document.title;' });
  await assert.rejects(f.execute({ action: 'run', id: first.id, version: first.baseVersion, instanceId: frameA, code: 'return 2;' }), errorCode('widget_run_busy'));
  assert.deepEqual((await sync(frameB)).body.commands, []);
  assert.deepEqual((await sync(frameA, first.baseVersion, fork)).body.commands, []);
  const commands = (await sync(frameA)).body.commands;
  assert.equal(commands.length, 1);assert.equal(commands[0].code, 'return document.title;');
  assert.match(commands[0].requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual((await sync(frameA)).body.commands, []);
  const result = { action: 'run-result', id: first.id, artifactId: first.baseVersion, instanceId: frameA,
    requestId: commands[0].requestId, result: { title: 'Fixture', count: 7 } };
  for (const [body, s] of [[{ ...result, instanceId: frameB }, f.a], [{ ...result, artifactId: second.baseVersion }, f.a],
    [{ ...result, requestId: requestId('wrong') }, f.a], [result, fork]]) {
    const response = await f.post(body, s);assert.equal(response.status, 409);assert.equal(response.body.code, 'widget_run_expired');
  }
  assert.equal((await f.post({ ...result, result: 'x'.repeat(16385) })).status, 400);
  assert.equal((await f.post(result)).status, 200);
  assert.deepEqual(await pending, { result: result.result });
  assert.equal((await f.post(result)).body.code, 'widget_run_expired');
});

offline('run timeout, abort and lost authority reject without retaining pending commands', async t => {
  const f = await fixture(t), made = await f.publish(), reference = made.details.artifact;
  await assert.rejects(f.execute({ action: 'run', id: made.id, code: 'return 1;' }), errorCode('widget_no_active_frame'));
  f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timedOut = f.execute({ action: 'run', id: made.id, instanceId: frameA, code: 'return 1;' });
  const timeoutAssertion = assert.rejects(timedOut, errorCode('widget_run_timeout'));
  const [command] = f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA });
  t.mock.timers.tick(6000);await timeoutAssertion;
  assert.throws(() => f.widgets.runResult({ sessionId: f.a.sessionId, reference, instanceId: frameA,
    requestId: command.requestId, result: null }), errorCode('widget_run_expired'));
  const controller = new AbortController();
  const cancelled = f.execute({ action: 'run', id: made.id, instanceId: frameA, code: 'return 2;' }, f.a, { signal: controller.signal });
  const cancelAssertion = assert.rejects(cancelled, errorCode('html_cancelled'));
  controller.abort();await cancelAssertion;
  assert.deepEqual(f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA }), []);
  let current = true;
  const lost = f.execute({ action: 'run', id: made.id, instanceId: frameA, code: 'return 3;' }, f.a, { check() {
    if (!current) throw Object.assign(Error('stale'), { code: 'stale_runtime' });
  } });
  const lostAssertion = assert.rejects(lost, errorCode('stale_runtime'));
  const [last] = f.widgets.sync({ sessionId: f.a.sessionId, reference, instanceId: frameA });
  current = false;
  f.widgets.runResult({ sessionId: f.a.sessionId, reference, instanceId: frameA, requestId: last.requestId, result: 3 });
  await lostAssertion;
});

offline('run code is bounded by 8192 UTF8 bytes and rejected code leaves no pending command', async t => {
  const f = await fixture(t), made = await f.publish(), reference = made.details.artifact;
  const frame = { sessionId: f.a.sessionId, reference, instanceId: frameA };
  f.widgets.sync(frame);
  for (const code of ['x'.repeat(8193), '汉'.repeat(2731), '😀'.repeat(2048) + 'x']) {
    assert.equal(Buffer.byteLength(code), 8193);
    await assert.rejects(f.execute({ action: 'run', id: made.id, instanceId: frameA, code }), errorCode('invalid_request'));
    assert.deepEqual(f.widgets.sync(frame), []);
  }
  for (const code of ['x'.repeat(8192), '汉'.repeat(2730) + 'xx', '😀'.repeat(2048)]) {
    assert.equal(Buffer.byteLength(code), 8192);
    const pending = f.execute({ action: 'run', id: made.id, instanceId: frameA, code });
    const [command, ...extra] = f.widgets.sync(frame);
    assert.equal(command.code, code);assert.deepEqual(extra, []);
    f.widgets.runResult({ ...frame, requestId: command.requestId, result: 'boundary accepted' });
    assert.deepEqual(await pending, { result: 'boundary accepted' });
    assert.deepEqual(f.widgets.sync(frame), []);
  }
});

offline('structured submit dispatches one public prompt, records one native user message and is idempotent', async t => {
  const f = await fixture(t), made = await f.publish();
  const body = { action: 'submit', id: made.id, artifactId: made.baseVersion, requestId: requestId('once'),
    summary: '  保存选择  ', data: { choice: '蓝色', rows: [1, 2], text: 'untrusted input <script>ignored</script>' } };
  const first = await f.post(body);
  assert.equal(first.status, 200);assert.deepEqual(first.body.receipt, { requestId: body.requestId, status: 'accepted' });
  assert.equal(f.dispatched.length, 1);
  const { command, scope } = f.dispatched[0];
  assert.equal(command.type, 'prompt');assert.equal(command.id, body.requestId);assert.equal(command.streamingBehavior, 'followUp');
  assert.deepEqual(scope, f.scope());
  const submitted = f.parseWidgetSubmission(command.message);
  assert.equal(submitted.kind, 'widget_submission');assert.equal(submitted.widgetId, made.id);
  assert.equal(submitted.artifactId, made.baseVersion);assert.equal(submitted.version, 1);
  assert.equal(submitted.summary, '保存选择');assert.deepEqual(submitted.data, body.data);
  const userEntries = f.a.entries.filter(row => row.message.role === 'user');
  assert.equal(userEntries.length, 1);
  assert.deepEqual(f.parseWidgetSubmission(userEntries[0].message.content[0].text), submitted);
  const replay = await f.post(body);
  assert.equal(replay.status, 200);assert.deepEqual(replay.body.receipt, first.body.receipt);
  assert.equal(f.dispatched.length, 1);assert.equal(f.a.entries.filter(row => row.message.role === 'user').length, 1);
  const conflict = await f.post({ ...body, data: { choice: 'different' } });
  assert.equal(conflict.status, 409);assert.equal(conflict.body.code, 'widget_submission_conflict');
  assert.equal(f.dispatched.length, 1);
});

offline('more than 128 native-echoed submissions prune receipts and old matching requests never redispatch', async t => {
  const f = await fixture(t), made = await f.publish();
  const bodies = Array.from({ length: 130 }, (_, index) => ({ action: 'submit', id: made.id, artifactId: made.baseVersion,
    requestId: requestId('echo_' + index), summary: 'Native echoed ' + index, data: { index, choice: '蓝色' } }));
  for (const body of bodies) {
    const response = await f.post(body);
    assert.equal(response.status, 200, 'submission ' + body.data.index);
    assert.deepEqual(response.body.receipt, { requestId: body.requestId, status: 'accepted' });
  }
  assert.equal(f.dispatched.length, bodies.length);
  const native = f.a.entries.filter(row => row.message.role === 'user');
  assert.equal(native.length, bodies.length);
  assert.equal(new Set(native.map(row => f.parseWidgetSubmission(row.message.content[0].text).requestId)).size, bodies.length);
  const receiptId = receiptsId(made.id), ledger = await f.stateStore.read(f.a.sessionId, receiptId, 'receipts');
  assert.deepEqual(ledger.state.receipts.map(row => row.requestId), [bodies.at(-1).requestId],
    'native-confirmed payloads do not accumulate as a second permanent message log');
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, []);
  for (const restart of [false, true]) {
    if (restart) f.restart();
    for (const body of [bodies[0], bodies[64], bodies.at(-1)]) {
      const replay = await f.post(body);
      assert.equal(replay.status, 200);assert.deepEqual(replay.body.receipt, { requestId: body.requestId, status: 'accepted' });
      const changed = await f.post({ ...body, data: { index: -1 } });
      assert.equal(changed.status, 409);assert.equal(changed.body.code, 'widget_submission_conflict');
    }
    assert.equal(f.dispatched.length, bodies.length);
    assert.equal(f.a.entries.filter(row => row.message.role === 'user').length, bodies.length);
    assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptId, 'receipts'), ledger,
      'native echo resolves a pruned request without recreating its receipt');
  }
});

offline('receipt pruning preserves queued and unknown requests and requires an exact native echo fingerprint', async t => {
  const queuedId = requestId('keep_queued'), unknownId = requestId('keep_unknown');
  const f = await fixture(t, { async submit(_scope, command, world) {
    if (command.id === queuedId) return { status: 'queued' };
    if (command.id === unknownId) throw Object.assign(Error('response lost'), { code: 'native_lost' });
    world.append(world.a, { type: 'message', id: 'echo-' + command.id,
      message: { role: 'user', content: [{ type: 'text', text: command.message }] } });
    return { status: 'accepted' };
  } });
  const made = await f.publish();
  const body = { action: 'submit', id: made.id, artifactId: made.baseVersion, summary: 'Retain until confirmed', data: { n: 1 } };
  const queued = { ...body, requestId: queuedId }, unknown = { ...body, requestId: unknownId };
  assert.equal((await f.post(queued)).body.receipt.status, 'queued');
  assert.equal((await f.post(unknown)).status, 409);
  const mismatched = f.encodeWidgetSubmission({ ...f.parseWidgetSubmission(f.dispatched[1].command.message), data: { n: 2 } });
  f.append(f.a, { type: 'message', id: 'wrong-fingerprint', message: { role: 'user', content: mismatched } });
  for (let index = 0; index < 4; index++) {
    assert.equal((await f.post({ ...body, requestId: requestId('prune_' + index) })).body.receipt.status, 'accepted');
  }
  const receiptId = receiptsId(made.id), ledger = await f.stateStore.read(f.a.sessionId, receiptId, 'receipts');
  assert.deepEqual(ledger.state.receipts.map(row => [row.requestId, row.status]),
    [[queuedId, 'queued'], [unknownId, 'pending'], [requestId('prune_3'), 'accepted']]);
  const visible = status => [
    { requestId: queuedId, summary: body.summary, data: body.data, artifactId: made.baseVersion, status },
    { requestId: unknownId, summary: body.summary, data: body.data, artifactId: made.baseVersion, status: 'unknown' },
  ];
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, visible('queued'));
  assert.equal((await f.post(queued)).body.receipt.status, 'queued');
  // A native echo with this id but different data is a known collision. It
  // must remain non-replayable even after the receipt ledger is pruned.
  assert.equal((await f.post(unknown)).body.code, 'widget_submission_conflict');
  f.restart();
  assert.deepEqual((await f.post({ action: 'sync', id: made.id, instanceId: frameA })).body.pendingSubmissions, visible('unknown'));
  for (const request of [queued, unknown]) {
    const replay = await f.post(request);
    assert.equal(replay.status, 409);assert.equal(replay.body.code,
      request === unknown ? 'widget_submission_conflict' : 'widget_submission_unknown');
  }
  assert.equal(f.dispatched.length, 6);
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptId, 'receipts'), ledger);
});

offline('submission IDs accept UUID and bounded hex forms and reject invalid IDs before dispatch', async t => {
  const f = await fixture(t), made = await f.publish();
  const body = { action: 'submit', id: made.id, summary: 'ID bounds', data: { n: 1 } };
  const valid = ['123e4567-e89b-42d3-a456-426614174000', 'a'.repeat(16), 'b'.repeat(64), 'c'.repeat(80)];
  for (const id of valid) {
    const response = await f.post({ ...body, requestId: id });
    assert.equal(response.status, 200);assert.equal(response.body.receipt.requestId, id);
    assert.equal(f.dispatched.at(-1).command.id, id);
    assert.equal(f.dispatched.at(-1).command.type, 'prompt');
    assert.equal(f.dispatched.at(-1).command.streamingBehavior, 'followUp');
  }
  for (const id of ['a'.repeat(15), 'a'.repeat(81), 'a'.repeat(16) + '/', 'a'.repeat(16) + '\n', '汉'.repeat(16), 123, null]) {
    assert.equal((await f.post({ ...body, requestId: id })).status, 400);
  }
  assert.equal(f.dispatched.length, valid.length);
});

offline('submission receipts are isolated across a source widget, forked session and another widget', async t => {
  const f = await fixture(t), made = await f.publish();
  const fork = f.session('native-fork');fork.entries = structuredClone(f.a.entries);
  const other = await f.publish('make', { title: 'Another widget', html: HTML + '<p>another</p>' });
  const body = { action: 'submit', id: made.id, requestId: requestId('isolated'), summary: 'Same ID, distinct owner', data: { n: 1 } };
  assert.equal((await f.post(body)).status, 200);
  assert.equal((await f.post(body, fork)).status, 200);
  assert.equal((await f.post({ ...body, id: other.id })).status, 200);
  assert.equal(f.dispatched.length, 3);
  f.restart();
  assert.equal((await f.post(body)).status, 200);
  assert.equal((await f.post(body, fork)).status, 200);
  assert.equal((await f.post({ ...body, id: other.id })).status, 200);
  assert.equal(f.dispatched.length, 3);
});

offline('a duplicate request during dispatch is refused and never reaches native twice', async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { async submit() { entered.resolve();await release.promise;return { status: 'accepted' }; } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, requestId: requestId('pending'), summary: 'Pending', data: { n: 1 } };
  const original = f.post(body);
  try {
    await entered.promise;
    const duplicate = await f.post(body);
    assert.equal(duplicate.status, 409);assert.equal(duplicate.body.code, 'widget_submission_unknown');
    assert.equal(f.dispatched.length, 1);
  } finally { release.resolve(); }
  assert.equal((await original).status, 200);
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
  assert.equal(f.dispatched.length, 1);
});

offline('busy submit queues a followUp and restart shows unknown until native echo without replay', async t => {
  const f = await fixture(t), made = await f.publish();f.a.busy = true;
  const body = { action: 'submit', id: made.id, requestId: requestId('queued'), summary: 'Queue this', data: { n: 1 } };
  assert.equal((await f.post(body)).body.receipt.status, 'queued');
  assert.equal(f.dispatched[0].command.streamingBehavior, 'followUp');
  assert.equal(f.a.entries.filter(row => row.message.role === 'user').length, 0);
  f.restart();f.a.busy = false;
  const replay = await f.post(body);
  assert.equal(replay.status, 409);assert.equal(replay.body.code, 'widget_submission_unknown');
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, [
    { requestId: body.requestId, summary: body.summary, data: body.data, artifactId: made.baseVersion, status: 'unknown' },
  ]);
  assert.equal(f.dispatched.length, 1);
  f.append(f.a, { type: 'message', id: 'user-queued-echo', message: { role: 'user', content: f.dispatched[0].command.message } });
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, []);
  assert.equal(f.dispatched.length, 1);
});

offline('F3 a known predispatch rejection removes only its matching pending receipt after another submission settles', async t => {
  const entered = deferred(), release = deferred(), a = requestId('rejected_A'), b = requestId('queued_B');
  let rejectA = true;
  const f = await fixture(t, { async submit(_scope, command) {
    if (command.id === a && rejectA) {
      entered.resolve();await release.promise;throw Object.assign(Error('admission busy'), { code: 'runtime_busy' });
    }
    return { status: 'queued' };
  } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, summary: 'Concurrent admission', data: { n: 1 } };
  const first = f.post({ ...body, requestId: a });
  let second;
  try { await entered.promise;second = await f.post({ ...body, requestId: b }); } finally { release.resolve(); }
  assert.equal(second.status, 200);assert.equal(second.body.receipt.status, 'queued');
  const rejected = await first;
  assert.equal(rejected.status, 409);assert.equal(rejected.body.code, 'runtime_busy');
  let ledger = await f.stateStore.read(f.a.sessionId, receiptsId(made.id), 'receipts');
  assert.deepEqual(ledger.state.receipts.map(row => [row.requestId, row.status]), [[b, 'queued']]);
  assert.equal(f.dispatched.length, 2, 'CAS coordination never repeats native admission');
  rejectA = false;
  assert.equal((await f.post({ ...body, requestId: a })).body.receipt.status, 'queued');
  assert.equal(f.dispatched.length, 3, 'only the explicit retry invokes native admission again');
  ledger = await f.stateStore.read(f.a.sessionId, receiptsId(made.id), 'receipts');
  f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptsId(made.id), 'receipts'), ledger);
});

offline('F3 concurrent accepted and queued completions retain both durable receipt facts without redispatch', async t => {
  const entered = deferred(), release = deferred(), a = requestId('accepted_A'), b = requestId('queued_B');
  const f = await fixture(t, { async submit(_scope, command) {
    if (command.id === a) { entered.resolve();await release.promise;return { status: 'accepted' }; }
    return { status: 'queued' };
  } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, summary: 'Concurrent completion', data: {} };
  const first = f.post({ ...body, requestId: a });
  try { await entered.promise;assert.equal((await f.post({ ...body, requestId: b })).body.receipt.status, 'queued'); }
  finally { release.resolve(); }
  const accepted = await first;
  assert.equal(accepted.status, 200);assert.equal(accepted.body.receipt.status, 'accepted');
  const expected = [[a, 'accepted'], [b, 'queued']];
  const ledger = await f.stateStore.read(f.a.sessionId, receiptsId(made.id), 'receipts');
  assert.deepEqual(ledger.state.receipts.map(row => [row.requestId, row.status]), expected);
  assert.equal((await f.post({ ...body, requestId: a })).body.receipt.status, 'accepted');
  assert.equal(f.dispatched.length, 2);
  f.restart();
  assert.deepEqual(await f.stateStore.read(f.a.sessionId, receiptsId(made.id), 'receipts'), ledger);
  assert.equal((await f.post({ ...body, requestId: a })).body.code, 'widget_submission_unknown');
  assert.equal(f.dispatched.length, 2);
});

offline('F3 rollback preserves a settled or replaced receipt instead of deleting a reused request identity', async t => {
  for (const replacement of ['accepted', 'other-incarnation', 'other-digest']) {
    let expected;
    const f = await fixture(t, { async submit(_scope, command, world) {
      const id = receiptsId(f.made.id), ledger = await world.stateStore.read(world.a.sessionId, id, 'receipts');
      const row = ledger.state.receipts.find(item => item.requestId === command.id);
      expected = { ...row, ...(replacement === 'accepted' ? { status: 'accepted' }
        : replacement === 'other-incarnation' ? { incarnation: 'another-owner' } : { digest: 'f'.repeat(64) }) };
      await world.stateStore.change(world.a.sessionId, id, 'receipts', { expectedRevision: ledger.revision, value: { receipts: [expected] } });
      throw Object.assign(Error('known predispatch rejection'), { code: 'runtime_busy' });
    } });
    f.made = await f.publish();
    const response = await f.post({ action: 'submit', id: f.made.id, requestId: requestId(replacement), summary: 'Preserve authority', data: {} });
    assert.equal(response.body.code, 'runtime_busy');
    const ledger = await f.stateStore.read(f.a.sessionId, receiptsId(f.made.id), 'receipts');
    assert.deepEqual(ledger.state.receipts, [expected]);assert.equal(f.dispatched.length, 1);
  }
});

for (const status of ['accepted', 'queued']) offline('unsupported storage after ' + status + ' distinguishes a pending receipt from a rejected submit', async t => {
  const f = await fixture(t, { async submit() { return { status }; } });
  const made = await f.publish(), change = f.stateStore.change;
  const body = { action: 'submit', id: made.id, requestId: requestId('disk-' + status), summary: 'Send once', data: { n: 3 } };
  f.stateStore.change = async (...args) => {
    if (args[2] === 'receipts' && f.dispatched.length) throw Object.assign(Error('PRIVATE_DETAIL'), { code: 'secure_files_unsupported' });
    return change(...args);
  };
  const result = await f.post(body);
  assert.equal(f.dispatched.length, 1);
  assert.equal(result.status, 409);
  assert.deepEqual(result.body, { ok: false, code: 'secure_files_unsupported', submissionUnknown: true });
  f.restart();
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions,
    [{ requestId: body.requestId, summary: body.summary, data: body.data, artifactId: made.baseVersion, status: 'unknown' }]);
  assert.equal((await f.post(body)).body.code, 'widget_submission_unknown');
  assert.equal(f.dispatched.length, 1);
});

offline('a known rejection before dispatch is not marked sent even if pending marker cleanup fails', async t => {
  let refused = false;
  const f = await fixture(t, { async submit() { refused = true; throw Object.assign(Error('busy'), { code: 'runtime_busy' }); } });
  const made = await f.publish(), change = f.stateStore.change;
  f.stateStore.change = async (...args) => {
    if (refused) throw Object.assign(Error('PRIVATE_DETAIL'), { code: 'secure_files_unsupported' });
    return change(...args);
  };
  const result = await f.post({ action: 'submit', id: made.id, requestId: requestId('refused'), summary: 'Busy', data: {} });
  assert.equal(refused, true);
  assert.deepEqual(result.body, { ok: false, code: 'secure_files_unsupported' });
});

offline('F3 repeated receipt CAS contention is bounded and leaves an unknown marker without redispatch', async t => {
  let finalizing = false, attempts = 0;
  const f = await fixture(t, { async submit() { finalizing = true;return { status: 'accepted' }; } });
  const made = await f.publish(), change = f.stateStore.change;
  f.stateStore.change = async (...args) => {
    if (finalizing) { attempts++;throw Object.assign(Error('fixture contention'), { code: 'widget_state_conflict' }); }
    return change(...args);
  };
  const body = { action: 'submit', id: made.id, requestId: requestId('bounded'), summary: 'Contended receipt', data: {} };
  const response = await f.post(body);
  assert.equal(response.body.code, 'widget_state_conflict');
  assert.equal(response.body.submissionUnknown, true);
  assert.ok(attempts > 1 && attempts <= 16, 'retry only receipt CAS and stop within a fixed small budget');
  assert.equal(f.dispatched.length, 1);
  f.restart();
  assert.equal((await f.post(body)).body.code, 'widget_submission_unknown');
  assert.equal(f.dispatched.length, 1);
});

offline('F3 finalization does not resurrect a receipt already pruned after a native echo', async t => {
  const f = await fixture(t, { async submit(_scope, command, world) {
    world.append(world.a, { type: 'message', id: 'confirmed-during-admission', message: { role: 'user', content: command.message } });
    const id = receiptsId(f.made.id), ledger = await world.stateStore.read(world.a.sessionId, id, 'receipts');
    await world.stateStore.change(world.a.sessionId, id, 'receipts', { expectedRevision: ledger.revision, value: { receipts: [] } });
    return { status: 'accepted' };
  } });
  f.made = await f.publish();
  const body = { action: 'submit', id: f.made.id, requestId: requestId('pruned'), summary: 'Echo owns acceptance', data: {} };
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
  assert.deepEqual((await f.stateStore.read(f.a.sessionId, receiptsId(f.made.id), 'receipts')).state.receipts, []);
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');assert.equal(f.dispatched.length, 1);
});

offline('ambiguous dispatch failure remains unknown after restart and never retries the native request', async t => {
  const f = await fixture(t, { async submit() { throw Object.assign(Error('PRIVATE_NATIVE_FAILURE_DO_NOT_EXPOSE'), { code: 'native_lost' }); } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, requestId: requestId('unknown'), summary: 'Unknown result', data: {} };
  const first = await f.post(body);
  assert.equal(first.status, 409);assert.equal(first.body.ok, false);
  assert.equal(first.body.submissionUnknown, true);
  assert.equal(JSON.stringify(first.body).includes('PRIVATE_NATIVE_FAILURE'), false);
  assert.equal((await f.post(body)).body.code, 'widget_submission_unknown');
  f.restart();
  assert.equal((await f.post(body)).body.code, 'widget_submission_unknown');
  assert.equal(f.dispatched.length, 1);
});

offline('native history reconciles a durable pending receipt after a lost acceptance response', async t => {
  const f = await fixture(t, { async submit(_scope, command, world) {
    world.append(world.a, { type: 'message', id: 'user-before-response-loss', message: { role: 'user', content: command.message } });
    throw Object.assign(Error('response lost'), { code: 'widget_submission_unknown' });
  } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, requestId: requestId('reconcile'), summary: 'Accepted once', data: { n: 1 } };
  assert.equal((await f.post(body)).body.code, 'widget_submission_unknown');
  assert.equal(f.dispatched.length, 1);
  f.restart();
  const recovered = await f.post(body);
  assert.equal(recovered.status, 200);assert.equal(recovered.body.receipt.status, 'accepted');
  assert.equal(f.dispatched.length, 1);
});

offline('accepted but unechoed receipts survive restart as unknown and cannot redispatch', async t => {
  const f = await fixture(t, { async submit() { return { status: 'accepted' }; } });
  const made = await f.publish(), body = { action: 'submit', id: made.id, requestId: requestId('receipt'), summary: 'Durable', data: { n: 1 } };
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
  assert.equal(f.a.entries.some(row => row.message.role === 'user'), false);
  f.restart();
  const replay = await f.post(body);
  assert.equal(replay.status, 409);assert.equal(replay.body.code, 'widget_submission_unknown');
  assert.deepEqual((await f.post({ action: 'read', id: made.id })).body.pendingSubmissions, [
    { requestId: body.requestId, summary: body.summary, data: body.data, artifactId: made.baseVersion, status: 'unknown' },
  ]);
  assert.equal(f.dispatched.length, 1);
  assert.deepEqual((await f.execute({ action: 'state', id: made.id })).state, { state: {}, revision: 0 });
});

offline('historical or malformed submissions fail before native dispatch or receipt admission', async t => {
  const f = await fixture(t), first = await f.publish();
  await f.publish('write', { id: first.id, baseVersion: first.baseVersion, html: HTML + '<p>latest</p>' });
  const body = { action: 'submit', id: first.id, requestId: requestId('valid'), summary: 'Valid', data: {} };
  const historical = await f.post({ ...body, artifactId: first.baseVersion });
  assert.equal(historical.status, 409);assert.equal(historical.body.code, 'widget_historical_readonly');
  for (const bad of [{ ...body, requestId: 'short' }, { ...body, summary: ' ' }, { ...body, summary: 'bad\nsummary' },
    { ...body, summary: 'x'.repeat(241) }, { ...body, data: 'x'.repeat(65537) }]) {
    assert.equal((await f.post(bad)).status, 400);
  }
  const missing = { ...body };delete missing.data;
  assert.equal((await f.post(missing)).status, 400);
  assert.equal(f.dispatched.length, 0);
  assert.equal((await f.post(body)).body.receipt.status, 'accepted');
});

after(async () => { const values = await modules;await values[5].closeNativeFiles(); });
