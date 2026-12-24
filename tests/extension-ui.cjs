/* Pi RPC fixtures follow rpc-types.ts and rpc-mode.ts at fae3cd3f. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const fixture = require('./extension-ui-fixture.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { test } = require('node:test');

let serial = 0;
const request = (method, fields = {}) => ({ type: 'extension_ui_request', method, id: 'rpc-' + ++serial, bridgeRun: 1, ...fields });
const samples = [
  request('notify', { message: 'Heads up', notifyType: 'warning' }),
  request('setStatus', { statusKey: 'a', statusText: 'Working' }),
  request('setWidget', { widgetKey: 'a', widgetLines: ['line 1', 'line 2'], widgetPlacement: 'belowEditor' }),
  request('setTitle', { title: 'Review' }),
  request('set_editor_text', { text: 'Draft\nonly' }),
];

test('Runtime projects the five wire shapes without untrusted extra fields or approval metadata', async () => {
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  for (const sample of samples) {
    assert.deepEqual(projectRuntimeEvent({ ...sample, token: 'private', env: {}, approvalDeadline: 1,
      generationRequestId: 'not-a-generation', options: ['secret'], owner: { sessionId: 'other' } }), sample);
  }
  for (const method of ['confirm', 'input', 'editor', 'select']) {
    const event = request(method, { title: 'Dialog', options: ['A', 'B'], prefill: 'Edit', approvalDeadline: 100 });
    const projected = projectRuntimeEvent(event);
    assert.equal(projected.method, method);
    assert.equal(projected.approvalDeadline, event.approvalDeadline);
    assert.equal(projected.id, event.id);
    if (method === 'select') assert.deepEqual(projected.options, event.options);
    if (method === 'editor') assert.equal(projected.prefill, event.prefill);
  }
});


test('bounded plain text, keyed updates and removals leave unrelated statuses and widgets intact', async () => {
  const { createExtensionUiState, consumeExtensionUi, projectExtensionUi } = await import('../public/extension-ui-model.js');
  const state = createExtensionUiState();
  const receive = (method, fields) => consumeExtensionUi(state, request(method, fields));
  const status = (statusKey, statusText) => receive('setStatus', { statusKey, statusText });
  const widget = (widgetKey, widgetLines) => receive('setWidget', { widgetKey, widgetLines });
  const first = status('a', 'one');
  status('a.b', 'other'); status('a', 'two'); widget('a', ['one', 'two']);
  assert.equal(consumeExtensionUi(state, first), null);
  assert.deepEqual([...state.statuses], [['a', 'two'], ['a.b', 'other']]);
  const clear = method => JSON.parse(JSON.stringify(request(method, method === 'setStatus'
    ? { statusKey: 'a', statusText: undefined } : { widgetKey: 'a', widgetLines: undefined })));
  consumeExtensionUi(state, clear('setStatus'));
  assert.equal(state.statuses.has('a'), false);
  assert.equal(state.statuses.get('a.b'), 'other');
  assert.deepEqual(state.widgets.get('a').widgetLines, ['one', 'two']);
  for (const invalid of [[{}], 'raw', null, Array(17).fill('x')]) assert.equal(widget('a', invalid), null);
  assert.equal(receive('setWidget', { widgetKey: 'a', widgetLines: ['ignored'], widgetPlacement: 'script' }), null);
  assert.equal(state.widgets.get('a').widgetLines.length, 2);
  consumeExtensionUi(state, clear('setWidget'));
  assert.equal(state.widgets.size, 0);
  for (const key of ['', '  ', 'a\nb', 'x'.repeat(129), [], null]) assert.equal(status(key, 'bad'), null);
  assert.equal(status('__proto__', '\u001b[31mhello\u001b[0m\u0000\u0007').statusText, 'hello');
  assert.equal(status('x', 'x'.repeat(1024)).statusText.length, 512);
  assert.equal(receive('setTitle', { title: 'a'.repeat(500) }).title.length, 200);
  assert.equal(receive('notify', { message: 'm'.repeat(5000) }).message.length, 4000);
  for (const text of ['a'.repeat(32769), null, 'unsafe\0']) {
    assert.equal(projectExtensionUi(request('set_editor_text', { text })), null);
  }
  assert.equal(receive('set_editor_text', { text: ' \r\n\t<literal> ' }).text, ' \n\t<literal> ');
  for (let n = 0; n < 300; n++) { status(String(n), 'item'); widget(String(n), ['value']); }
  assert.deepEqual([state.statuses.size, state.widgets.size, state.seen.size], [12, 6, 256]);
  assert.equal(state.statuses.has('0'), false);
  assert.equal(state.widgets.has('299'), true);
});


const owner = (id, generation = 'one') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo',
  workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id,
  runtimeGeneration: generation, sessionId: 's-' + id });
const item = (id, generation) => ({ conversationId: id, owner: owner(id, generation), lifecycle: 'ready',
  activity: 'idle', workspace: { projectId: 'project', branch: id }, execution: { branchEpoch: 2 } });
const snapshot = (...items) => ({ backendInstance: 'backend', items });
const frame = (id, eventSequence, event, extra) => ({ type: 'runtime_event', owner: owner(id), eventSequence,
  execution: { branchEpoch: 2 }, event, ...extra });

test('Runtime consumes only live proposals and preserves owner, branch, run and approval boundaries', async () => {
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const store = createRuntimeStore();
  store.seed(snapshot(item('A'), item('B')));
  const r = store.get('A');
  const apply = (n, event, extra) => store.apply(frame('A', n, event, extra));
  apply(1, { type: 'bridge_status', state: 'ready', bridgeRun: 1 });
  r.thinkingActive = true;
  apply(2, samples[1]);
  assert.equal(apply(3, samples[4], { _replay: true }), false);
  assert.equal(apply(4, samples[0], { _replay: true }), false);
  assert.equal(r.cursor, 2);
  // Only the authoritative HTTP recovery read advances the dropped cursors.
  for (const n of [3, 4]) assert.equal(apply(n, { type: 'extension_ui_request', bridgeRun: 1 }), true);
  assert.equal(r.cursor, 4);
  assert.equal(r.extensionUi.editorSequence, undefined);
  assert.equal(r.extensionUi.notice, null);
  assert.equal(r.extensionUi.statuses.get('a'), 'Working');
  assert.equal(store.get('B').extensionUi, null);
  assert.equal(apply(5, samples[4], { owner: owner('A', 'obsolete') }), false);
  assert.equal(apply(5, { ...samples[4], bridgeRun: 2 }), false);
  assert.equal(apply(5, samples[4], { execution: { branchEpoch: 1 } }), false);
  assert.equal(apply(5, samples[4], { execution: {} }), false);
  assert.equal(apply(5, samples[4], { owner: { ...owner('A'), sessionId: 'other' } }), false);
  const live = request('set_editor_text', { text: 'one shot' });
  r.draftRevision = 7;
  apply(5, live); apply(6, live);
  assert.equal(r.extensionUi.editorSequence, 5);
  assert.equal(r.extensionUi.editorRevision, 7);
  assert.equal(JSON.stringify(r.extensionUi).includes('one shot'), false);
  assert.equal(r.thinkingActive, true);
  assert.equal(r.approvals.length, 0);
  apply(8, request('set_editor_text', { text: 'gap' }));
  assert.equal(r.extensionUi.editorSequence, undefined);
  assert.equal(r.extensionUi.statuses.size, 0);
  const dialogs = ['confirm', 'input', 'editor', 'select'];
  for (const [i, method] of dialogs.entries()) apply(9 + i, request(method, { title: 'ask', options: ['A'] }));
  assert.deepEqual(r.approvals.map(entry => entry.method), dialogs);
  assert.equal(r.thinkingActive, false);
  apply(13, request('setTitle', { title: 'temporary' }));
  apply(14, { type: 'execution_branch' }, { execution: { branchEpoch: 3 } });
  assert.equal(r.extensionUi, null);
  apply(15, samples[1], { execution: { branchEpoch: 3 } });
  store.seed(snapshot(item('A', 'two'), item('B')));
  assert.equal(store.get('A').extensionUi, null);
  assert.equal(apply(16, live), false);
});


async function until(check) {
  const end = Date.now() + 20000;
  while (!check()) {
    if (Date.now() >= end) throw new Error('fixture setup timed out');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('real RPC adapter and registry keep passive output out of pending approvals, attention and recovery side effects', async () => {
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const root = testTemp('pi-extension-ui-');
  const cwd = path.join(root, 'workspace'), dataDir = path.join(root, 'data');
  const pkg = path.join(root, 'node_modules/@earendil-works/pi-coding-agent');
  for (const dir of [cwd, dataDir, pkg]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent',
    version: '1.0.4', bin: { pi: 'cli.cjs' } }));
  const piBin = path.join(pkg, 'cli.cjs');
  // Scripted line protocol. No Pi installation, models, accounts, or network.
  const wire = samples.map(({ bridgeRun, ...event }) => ({ ...event, token: 'do not forward', approvalDeadline: 7 }));
  fs.writeFileSync(piBin, [
    'const emit = event => console.log(JSON.stringify(event));',
    'const passive = ' + JSON.stringify(wire) + ';',
    'require("node:readline").createInterface({ input: process.stdin }).on("line", line => {',
    '  const cmd = JSON.parse(line);',
    '  if (cmd.type === "get_commands") passive.forEach(emit);',
    '  if (cmd.type === "get_tree") {',
    '    emit({ type: "extension_ui_request", method: "confirm", id: "approval", title: "Confirm" });',
    '    for (let i = 0; i < 40; i++) emit({ ...passive[1], id: "status-" + i });',
    '  }',
    '  const data = cmd.type === "get_state" ? { sessionId: "fixture", isStreaming: false } : {};',
    '  emit({ type: "response", id: cmd.id, command: cmd.type, success: true, data });',
    '});',
  ].join('\n'));
  const published = [];
  let adapter, emit;
  const registry = createRuntimeRegistry({ dataDir, publish: e => published.push(e), validateWorkspace: async () => {},
    resolveWorkspace: async () => ({ cwd, root: cwd, projectId: 'p', workspaceId: 'fixture', workspaceEpoch: 'epoch', repoId: 'r', branch: 'fixture' }),
    factory: async (context, publish) => {
      emit = publish;
      // A passive method cannot establish a bridge run during startup.
      publish(request('setStatus', { statusKey: 'startup', statusText: 'unbound', bridgeRun: 1 }));
      adapter = await createSessionRuntime({ context, emit, piBin, dataDir, env: { ...process.env, PI_NO_CONTINUE: '1' } });
      return adapter;
    } });
  try {
    await registry.start({});
    await until(() => registry.snapshot().items[0]?.owner?.sessionId === 'fixture');
    const active = registry.snapshot().items[0];
    const cursor = active.eventSequence;
    await adapter.request({ type: 'get_commands' });
    const live = published.filter(f => f.type === 'runtime_event' && f.event.type === 'extension_ui_request');
    assert.deepEqual(live.map(f => f.event), samples);
    for (const f of live) assert.deepEqual(f.owner, active.owner);
    assert.equal(registry.snapshot().items[0].attention, false);
    const recovery = registry.events(active.owner, cursor);
    assert.equal(recovery.approvals.length, 0);
    assert.deepEqual(recovery.events.map(f => f.eventSequence), live.map(f => f.eventSequence));
    assert.deepEqual(recovery.events.map(f => f.event.method), [undefined, 'setStatus', 'setWidget', 'setTitle', undefined]);
    assert.doesNotMatch(JSON.stringify(recovery), /Heads up|Draft|do not forward/);
    const before = published.length;
    for (const bridgeRun of [0, 2]) emit({ ...samples[4], bridgeRun });
    assert.equal(published.length, before);
    assert.deepEqual(registry.snapshot().items[0].owner, active.owner);
    await assert.rejects(adapter.send({ type: 'extension_ui_response', id: samples[4].id, value: 'no' }), { code: 'stale_approval' });
    await adapter.request({ type: 'get_tree' });
    assert.equal(registry.snapshot().items[0].attention, true);
    assert.deepEqual(registry.events(active.owner, cursor).approvals.map(a => a.id), ['approval']);
    await adapter.send({ type: 'extension_ui_response', id: 'approval', confirmed: true });
  } finally {
    await registry.dispose();
  }
});


async function page(t) {
  const pub = path.join(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://fixture/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  t.after(() => w.close());
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.eval('(' + fixture.toString() + ')()');
  w.eval(bundle(path.join(pub, 'app.js')).code);
  await until(() => w.extensionTest.sources.length && w.S.state?.sessionId === 'classic' && w.S.bridgeState === 'ready');
  w.seedRuntimeSnapshot(snapshot(...w.extensionTest.sessions));
  w.showChat();
  const edit = (input, value) => { input.value = value; input.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const actions = host => [...host.querySelectorAll('.extension-ui-actions button')];
  const sent = () => w.extensionTest.commands.filter(c => ['extension_ui_response', 'prompt', 'steer', 'follow_up'].includes(c.type));
  return { w, edit, actions, sent, ...w.extensionTest };
}

test('Classic SSE displays text in both positions, handles clear, skips late owners, and gives draft controls to the user', async t => {
  const { w, edit, actions, sent, classic, legacyOwner } = await page(t);
  const doc = w.document, input = doc.querySelector('#input'), host = doc.querySelector('#chatComposer');
  const previous = doc.title;
  assert.equal(input.disabled, false);
  const sendDraft = text => classic('set_editor_text', { text });
  classic('setTitle', { title: 'Build <h1>' });
  classic('setStatus', { statusKey: 'state', statusText: 'reviewing' });
  classic('setWidget', { widgetKey: 'above', widgetLines: ['<img src=x>', '<script>alert(1)</script>'] });
  classic('setWidget', { widgetKey: 'below', widgetLines: ['Below'], widgetPlacement: 'belowEditor' });
  classic('notify', { notifyType: 'warning', message: 'check me' });
  assert.equal(doc.title, 'Build <h1> · Pi GUI');
  assert.match(host.querySelector('.extension-ui-header').textContent, /reviewing/);
  assert.equal(host.querySelector('.extension-ui-above .extension-ui-widget').textContent, '<img src=x>\n<script>alert(1)</script>');
  assert.equal(host.querySelector('.extension-ui-below').textContent, 'Below');
  assert.equal(host.querySelector('.extension-ui img, .extension-ui script, .extension-ui h1'), null);
  assert.equal(host.querySelector('.extension-ui-notice').dataset.kind, 'warning');
  assert.equal(w.extensionNotices().filter(n => n.text === 'check me').length, 1);
  host.querySelector('.extension-ui-notice button').click();
  assert.equal(host.querySelector('.extension-ui-notice'), null);
  classic('setWidget', { widgetKey: 'below' });
  classic('setStatus', { statusKey: 'state' });
  assert.equal(host.querySelector('.extension-ui-below').hidden, true);
  assert.equal(host.querySelector('.extension-ui-status'), null);
  const priorRevision = w.draftEditRevision();
  sendDraft('first proposal');
  await Promise.resolve();
  assert.equal(input.value, 'first proposal');
  assert.equal(w.draftEditRevision(), priorRevision + 1);
  edit(input, 'my draft');
  const attachment = { name: 'fixture.txt', kind: 'file' };
  w.S.attachments.push(attachment);
  sendDraft('hand-off');
  assert.equal(input.value, 'my draft');
  assert.deepEqual(actions(host).map(b => b.textContent), ['采用', '追加', '忽略']);
  const stale = actions(host)[0];
  edit(input, 'updated draft');
  actions(host)[1].click();
  assert.equal(input.value, 'updated draft\nhand-off');
  sendDraft('to ignore');
  actions(host)[2].click();
  assert.equal(input.value, 'updated draft\nhand-off');
  sendDraft('replacement');
  actions(host)[0].click();
  stale.click();
  assert.equal(input.value, 'replacement');
  assert.equal(w.S.attachments[0], attachment);
  edit(input, '');
  for (const fields of [{ _replay: true }, { bridgeRun: 2 }, { executionClassic: { branchEpoch: 1 } },
    { legacyOwner: { ...legacyOwner, sessionId: 'wrong' } }, { legacyOwner: { ...legacyOwner, workspaceEpoch: 'old' } }]) {
    classic('set_editor_text', { text: 'late', ...fields });
  }
  await Promise.resolve();
  assert.equal(actions(host).length, 0);
  assert.equal(input.value, '');
  assert.equal(w.S.legacyOwner.sessionId, 'classic');
  sendDraft('with attachments');
  await Promise.resolve();
  assert.equal(input.value, '');
  const old = actions(host)[0];
  doc.dispatchEvent(new w.Event('pi-gui:session-switch'));
  old.click();
  assert.equal(input.value, '');
  assert.equal(doc.title, previous);
  assert.equal(host.querySelector('.extension-ui-above').hidden, true);
  assert.equal(sent().length, 0);
});


test('Runtime A→B→A switches, background drafts, IME, edit races and lifecycle replacement use the active composer only', async t => {
  const { w, edit, actions, sent, runtime, classic, sessions } = await page(t);
  const doc = w.document, host = doc.querySelector('#runtimeView');
  const input = host.querySelector('.rtc-composer > textarea');
  const show = async id => {
    await w.focusRuntimeById(id);
    assert.equal(host.hidden, false);
    assert.equal(host.querySelector('.runtime-conversation').dataset.conversationId, id);
  };
  const draft = (id, text, fields) => runtime(id, 'set_editor_text', { text, ...fields });
  const status = (id, statusText) => runtime(id, 'setStatus', { statusText, statusKey: 'key' });
  const header = () => host.querySelector('.extension-ui-header').textContent;
  const previous = doc.title;
  await show('A');
  status('A', 'visible A');
  status('B', 'only B');
  runtime('A', 'setTitle', { title: 'Title A' });
  runtime('B', 'setTitle', { title: 'Title B' });
  runtime('A', 'setWidget', { widgetKey: 'a', widgetPlacement: 'belowEditor', widgetLines: ['<b>literal</b>'] });
  runtime('A', 'notify', { message: 'notice', notifyType: 'error' });
  assert.equal(host.querySelector('.extension-ui-notice').getAttribute('role'), 'alert');
  assert.equal(host.querySelector('.extension-ui-below .extension-ui-widget').textContent, '<b>literal</b>');
  assert.equal(host.querySelector('.extension-ui-below b'), null);
  assert.match(header(), /visible A/);
  assert.doesNotMatch(header(), /only B/);
  assert.equal(doc.title, 'Title A · Pi GUI');
  draft('B', 'background B');
  classic('set_editor_text', { text: 'background Classic' });
  draft('A', 'from A');
  await Promise.resolve();
  assert.equal(input.value, 'from A');
  assert.equal(w.runtimeStore.get('A').draft, 'from A');
  assert.equal(w.runtimeStore.get('B').draft, '');
  assert.equal(doc.querySelector('#input').value, '');
  draft('A', 'stale offer');
  const stale = actions(host)[0];
  await show('B');
  assert.equal(doc.title, 'Title B · Pi GUI');
  assert.match(header(), /only B/);
  assert.equal(actions(host).length, 0);
  assert.equal(input.value, '');
  input.focus();
  input.dispatchEvent(new w.CompositionEvent('compositionstart'));
  draft('B', 'IME candidate');
  assert.equal(actions(host)[0].disabled, true);
  assert.equal(actions(host)[1].disabled, true);
  assert.equal(input.value, '');
  edit(input, '输入');
  input.dispatchEvent(new w.CompositionEvent('compositionend'));
  assert.equal(actions(host)[1].disabled, false);
  actions(host)[1].click();
  assert.equal(input.value, '输入\nIME candidate');
  assert.equal(w.runtimeStore.get('B').draft, input.value);
  await show('A');
  stale.click();
  assert.equal(input.value, 'from A');
  assert.equal(actions(host).length, 0);
  edit(input, '');
  draft('A', 'retyped', { id: 'unique' });
  await Promise.resolve();
  assert.equal(input.value, '');
  w.setUiLanguage('en');
  assert.deepEqual(actions(host).map(b => b.textContent), ['Use', 'Append', 'Ignore']);
  actions(host)[2].click();
  draft('A', 'duplicate', { id: 'unique' });
  assert.equal(actions(host).length, 0);
  draft('A', 'disconnected proposal');
  const disconnected = actions(host)[0];
  w.setRuntimeTransport({ online: false });
  assert.equal(doc.title, previous);
  assert.equal(actions(host).length, 0);
  w.setRuntimeTransport({ online: true, recovering: true });
  draft('A', 'during recovery');
  w.setRuntimeTransport({ online: true });
  disconnected.click();
  assert.equal(input.value, '');
  assert.equal(actions(host).length, 0);
  draft('A', 'old generation');
  const previousGeneration = actions(host)[0];
  w.seedRuntimeSnapshot(snapshot({ ...item('A', 'two'), revision: 3 }, sessions[1]));
  previousGeneration.click();
  assert.equal(actions(host).length, 0);
  assert.equal(header(), '');
  assert.equal(doc.title, previous);
  assert.equal(input.value, '');
  assert.equal(sent().length, 0);
});


test('hidden work surfaces retire proposals and window title even when the Runtime owner remains selected', async t => {
  const { w, runtime, actions, edit } = await page(t);
  const previous = w.document.title;
  await w.focusRuntimeById('A');
  const host = w.document.querySelector('#runtimeView'), input = host.querySelector('.rtc-composer > textarea');
  edit(input, 'draft');
  runtime('A', 'setTitle', { title: 'Private A' });
  runtime('A', 'set_editor_text', { text: 'expired' });
  const stale = actions(host)[0];
  w.openWorkSurface('settings', () => {});
  assert.equal(w.document.title, previous);
  assert.equal(actions(host).length, 0);
  runtime('A', 'set_editor_text', { text: 'hidden' });
  await w.focusRuntimeById('A');
  stale.click();
  assert.equal(input.value, 'draft');
  assert.equal(actions(host).length, 0);
  assert.equal(w.document.title, 'Private A · Pi GUI');
});

test('typing then clearing during a connection loss is still an edit in both composers', async t => {
  const { w, classic, runtime, edit, actions } = await page(t);
  const doc = w.document, classicInput = doc.querySelector('#input'), runtimeHost = doc.querySelector('#runtimeView');
  w.setTransportOnline(false, false);
  edit(classicInput, 'local'); edit(classicInput, '');
  w.setTransportOnline(true, false);
  classic('set_editor_text', { text: 'draft after disconnect' });
  await Promise.resolve();
  assert.equal(classicInput.value, '');
  assert.equal(actions(doc.querySelector('#chatComposer')).length, 3);
  await w.focusRuntimeById('A');
  const input = runtimeHost.querySelector('.rtc-composer > textarea');
  w.setRuntimeTransport({ online: false });
  edit(input, 'local'); edit(input, '');
  w.setRuntimeTransport({ online: true });
  runtime('A', 'set_editor_text', { text: 'draft after disconnect' });
  await Promise.resolve();
  assert.equal(input.value, '');
  assert.equal(actions(runtimeHost).length, 3);
});

test('activation races and pre-existing attachments never cause unattended insertion in a clean Classic editor', async t => {
  const { w, edit, actions, sent, classic } = await page(t);
  const doc = w.document, input = doc.querySelector('#input'), host = doc.querySelector('#chatComposer');
  const draft = text => classic('set_editor_text', { text });
  const attachment = { name: 'fixture.txt', kind: 'file' };
  w.S.attachments.push(attachment);
  draft('attachment-only');
  await Promise.resolve();
  assert.equal(input.value, '');
  actions(host)[2].click();
  assert.equal(w.S.attachments.pop(), attachment);
  draft('pending');
  edit(input, 'typing'); edit(input, '');
  await Promise.resolve();
  assert.equal(input.value, '');
  assert.equal(actions(host).length, 3);
  actions(host)[2].click();
  draft('second');
  await Promise.resolve();
  assert.equal(input.value, '');
  const old = actions(host)[0];
  w.setTransportOnline(false, false);
  w.setTransportOnline(true, false);
  old.click();
  assert.equal(input.value, '');
  assert.equal(actions(host).length, 0);
  doc.dispatchEvent(new w.Event('pi-gui:session-switch'));
  draft('pending-switch');
  doc.dispatchEvent(new w.Event('pi-gui:workspace-generation'));
  await Promise.resolve();
  assert.equal(input.value, '');
  assert.equal(sent().length, 0);
});

test('Classic requires a bound execution witness before writing and retires older branches and buttons', async t => {
  const { w, classic, actions, sent } = await page(t);
  const host = w.document.querySelector('#chatComposer'), input = host.querySelector('#input');
  for (const executionClassic of [null, { sessionId: 'classic' }, { branchEpoch: 2, sessionId: null }]) {
    classic('set_editor_text', { text: 'unbound', executionClassic });
    await Promise.resolve();
    assert.equal(input.value, '');
    assert.equal(actions(host).length, 0);
  }
  classic('set_editor_text', { text: 'current', id: 'once' });
  await Promise.resolve();
  classic('set_editor_text', { text: 'duplicate', id: 'once' });
  assert.equal(input.value, 'current');
  assert.equal(actions(host).length, 0);
  classic('set_editor_text', { text: 'previous branch' });
  const old = actions(host)[0];
  classic('setStatus', { statusKey: 'progress', statusText: 'new branch', executionClassic: { branchEpoch: 3, sessionId: 'classic' } });
  old.click();
  classic('set_editor_text', { text: 'delayed' });
  assert.equal(input.value, 'current');
  assert.equal(actions(host).length, 0);
  assert.equal(sent().length, 0);
});
