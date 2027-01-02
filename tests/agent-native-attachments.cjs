'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const selected = { agent: 'claude', provider: 'claude', model: 'native/default', reasoning: 'default',
  tools: ['*'], permission: 'full' };
const gate = () => Promise.withResolvers();
const tick = async () => { for (let index = 0; index < 8; index++) await new Promise(resolve => setImmediate(resolve)); };
const saved = new Map();
let dom, S, rpc, attachments, composer, configure, runtime, createView;
let backendInstance = 'native-files';
before(async () => {
  dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
    { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const win = dom.window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  win.HTMLElement.prototype.scrollIntoView = () => {};
  win.URL.createObjectURL = () => 'blob:http://127.0.0.1/native-fixture';
  win.URL.revokeObjectURL = () => {};
  for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'HTMLElement', 'Node', 'Event',
    'CustomEvent', 'File', 'FileReader', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame',
    'cancelAnimationFrame', 'fetch']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: win[key], configurable: true, writable: true });
  }
  ({ S } = await import('../public/state.js'));
  attachments = await import('../public/attachments.js');
  composer = await import('../public/composer.js');
  rpc = await import('../public/rpc.js');
  ({ configurePrimaryAgentRouting: configure } = await import('../public/primary-agent-routing.js'));
  runtime = await import('../public/runtime-state.js');
  ({ createRuntimeConversation: createView } = await import('../public/runtime-conversation.js'));
});
after(async () => {
  configure(null);
  (await import('../public/thinking-dots.js')).stopThinkingDotsCycle();
  dom.window.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});
const uploaded = (id, kind = 'binary') => ({ id, serverId: 'a1b2c3d4e5f60718293a4b5c_' + id,
  name: id, size: 8, kind, loading: false, path: 'C:/fixture/.uploads/' + id,
  ...(kind === 'text' ? { text: '# document body', chars: 15 } : {}) });
function classic(submit) {
  Object.assign(S, { cwd: 'C:/fixture/project', workspaceGeneration: 1, bridgeInstance: 'native-fixture',
    bridgeRun: 1, hasProject: true, switching: false, bridgeState: 'ready', transportOnline: true,
    transportRecovering: false, submitting: false, stopping: false, streaming: false, openingRuntimeChat: false,
    fallbackActive: false, manualCompaction: false, legacyOwner: null, state: { sessionId: 'classic-A', model: { input: ['text'] } },
    attachments: [] });
  document.getElementById('input').value = '';
  configure({ snapshot: () => ({ selection: selected }), submit });
}
function bridge(submit) {
  configure({ snapshot: () => ({ selection: selected, restored: true }), submit, project() {} });
}
const workspace = id => ({ projectId: 'native-project', workspaceId: 'native-' + id,
  workspaceEpoch: 'epoch', cwd: 'C:/fixture/' + id });
const owner = (id, generation = 'one') => ({ backendInstance, ...workspace(id),
  conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: generation, sessionId: 'session-' + id + generation });
function item(id, generation = 'one', draft = false) {
  const nativeOwner = draft ? null : owner(id, generation);
  return { conversationId: id, kind: 'project', workspace: workspace(id), owner: nativeOwner,
    nativeSessionId: nativeOwner?.sessionId ?? null, lifecycle: draft ? 'dormant' : 'ready',
    activity: 'idle', revision: generation === 'one' ? 1 : 2, projectDraft: draft, provisional: draft };
}
async function runtimeFixture(t, submit, { draft = false, uploadGate = null } = {}) {
  S.attachments = [];
  localStorage.clear();
  backendInstance = 'native-files-' + crypto.randomUUID();
  runtime.setRuntimeTransport({ online: true });
  runtime.seedRuntimeSnapshot({ backendInstance, items: [item('A', 'one', draft), item('B')] });
  let sequence = 0;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes('/api/upload?') && options.method !== 'DELETE') {
      if (uploadGate) await uploadGate.promise;
      const name = new URL(String(url), 'http://127.0.0.1/').searchParams.get('name');
      return Response.json({ ok: true, id: 'a1b2c3d4e5f60718293a4b5c_' + ++sequence + '-' + name,
        name, size: options.body.size, kind: name.endsWith('.png') ? 'image' : 'binary', path: 'C:/fixture/.uploads/' + name });
    }
    return Response.json({ ok: true, messages: [], truncated: false, results: [], items: [] });
  };
  bridge(submit);
  const host = document.createElement('div');
  document.body.append(host);
  const view = createView({ host, models: {
    get: () => ({ capability: { capabilities: { imageInput: false } } }), refresh: async () => {},
  } });
  t.after(() => { view.dispose(); host.remove(); configure(null); });
  view.show('A', { automaticHistory: false, autoResume: false });
  const input = () => host.querySelector('textarea');
  const tray = () => host.querySelector('.rtc-attachment-tray');
  const send = () => host.querySelector('.rtc-send');
  const add = async name => {
    const drop = new dom.window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new dom.window.File(['fixture bytes'], name)] } });
    host.querySelector('.rtc-composer').dispatchEvent(drop);
    await tick();
  };
  const write = text => { input().value = text; input().dispatchEvent(new dom.window.Event('input')); };
  await tick();
  return { host, view, input, tray, send, add, write };
}

test('native assembly keeps text plus original image and binary references without claiming ImageContent', () => {
  const files = [uploaded('report.pdf', 'text'), uploaded('picture.png', 'image'), uploaded('archive.zip')];
  const message = attachments.buildNativeAgentMessage('question', files);
  assert.match(message, /# document body/);
  for (const file of files) assert(message.includes(file.path), file.name);
  assert.doesNotMatch(message, /已作为图像内容提供|data:image/);
  assert.equal(attachments.buildNativeAgentMessage('question', [uploaded('pending'), { loading: true }]), null);
  assert.equal(attachments.buildNativeAgentMessage('question', [{ kind: 'text', text: 'missing original' }]), null);
});

test('Classic accepts attachment-only native sends and clears only the accepted batch, preserving newer input', async () => {
  const pending = gate(), files = [uploaded('picture.png', 'image')], next = uploaded('new.zip');
  let captured;
  classic(async request => { captured = request; return pending.promise; });
  S.attachments = files.slice();
  assert.equal(composer.imageInputBlocked(), false, 'Pi vision limits cannot block native tool reads');
  composer.renderModelControls();
  assert.match(document.getElementById('modelText').textContent, /跟随 CLI 设置|Use CLI settings/);
  composer.updateSendState();
  assert.equal(document.getElementById('btnSend').disabled, false);
  const sent = rpc.submit();
  await tick();
  assert.equal(captured.text, '');
  assert(captured.message.includes(files[0].path));
  S.attachments.push(next);
  document.getElementById('input').value = 'new draft';
  document.getElementById('input').dispatchEvent(new dom.window.Event('input'));
  pending.resolve({ accepted: true });
  await sent;
  assert.deepEqual(S.attachments, [next]);
  assert.equal(document.getElementById('input').value, 'new draft');
});

test('Classic unknown delivery retains files; a late accepted old session cannot clear or resurrect another batch', async () => {
  const old = uploaded('old.png', 'image'), next = uploaded('new.pdf');
  classic(async () => ({ accepted: false, unknown: true }));
  S.attachments = [old];
  document.getElementById('input').value = 'keep';
  await rpc.submit();
  assert.deepEqual(S.attachments, [old]);
  const pending = gate();
  classic(async () => pending.promise);
  S.attachments = [old];
  document.getElementById('input').value = 'old question';
  const sent = rpc.submit();
  await tick();
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:session-switch'));
  S.state.sessionId = 'classic-B';
  S.attachments = [next];
  document.getElementById('input').value = 'B draft';
  pending.resolve({ accepted: true });
  await sent;
  assert.deepEqual(S.attachments, [next]);
  assert.equal(document.getElementById('input').value, 'B draft');
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:session-switch'));
  S.state.sessionId = 'classic-A';
  attachments.restoreSubmittedUploads('classic-A');
  assert.deepEqual(S.attachments, [], 'the accepted parked upload must not reappear');
});

test('Runtime attachment-only native image sends use original paths and clear accepted upload metadata', async t => {
  let captured;
  const f = await runtimeFixture(t, async request => { captured = request; return { accepted: true }; });
  await f.add('picture.png');
  assert.match(f.host.querySelector('.rtc-model-trigger').textContent, /跟随 CLI 设置|Use CLI settings/);
  assert.match(f.tray().textContent, /picture.png/);
  assert.equal(f.send().disabled, false, 'native tools can read image files despite Pi vision limits');
  f.send().click();
  await tick();
  assert(captured.message.includes('C:/fixture/.uploads/picture.png'));
  assert.doesNotMatch(captured.message, /已作为图像内容提供/);
  assert.equal(f.tray().hidden, true);
  assert.equal(f.input().value, '');
});

test('Runtime native files remain visible and cannot send while their original upload is pending', async t => {
  const uploading = gate();
  let sends = 0;
  const f = await runtimeFixture(t, async () => { sends++; return { accepted: true }; }, { uploadGate: uploading });
  t.after(() => uploading.resolve());
  await f.add('pending.zip');
  f.write('wait for upload');
  assert.match(f.tray().textContent, /pending.zip/);
  assert.equal(f.send().disabled, true);
  f.send().click();
  assert.equal(sends, 0);
  uploading.resolve();
  await tick();
  assert.equal(f.send().disabled, false);
});

test('Runtime unknown delivery keeps original uploads and newer text', async t => {
  const pending = gate();
  const f = await runtimeFixture(t, async () => pending.promise);
  await f.add('unknown.zip');
  f.write('original question');
  f.send().click();
  await tick();
  f.write('new draft');
  pending.resolve({ accepted: false, unknown: true });
  await tick();
  assert.equal(f.input().value, 'new draft');
  assert.match(f.tray().textContent, /unknown.zip/);
});

test('Runtime owner replacement retains newer text and cannot adopt the old file receipt', async t => {
  const pending = gate();
  let captured;
  const f = await runtimeFixture(t, async request => { captured = request; return pending.promise; });
  await f.add('original.zip');
  f.write('original question');
  f.send().click();
  await tick();
  assert.equal(captured.attachments.length, 1);
  runtime.seedRuntimeSnapshot({ backendInstance, items: [item('A', 'two'), item('B')] });
  f.view.draw();
  f.write('new owner draft');
  pending.resolve({ accepted: true });
  await tick();
  assert.equal(f.input().value, 'new owner draft');
  assert.equal(f.tray().hidden, true, 'the new native owner must not inherit the old attachment scope');
});

test('Runtime late A acceptance leaves B attachments untouched, then clears only A on return', async t => {
  const pending = gate();
  const f = await runtimeFixture(t, async () => pending.promise);
  await f.add('A.zip');
  f.send().click();
  await tick();
  f.view.show('B', { automaticHistory: false, autoResume: false });
  await f.add('B.zip');
  f.write('B draft');
  pending.resolve({ accepted: true });
  await tick();
  assert.match(f.tray().textContent, /B.zip/);
  assert.equal(f.input().value, 'B draft');
  f.view.show('A', { automaticHistory: false, autoResume: false });
  assert.equal(f.tray().hidden, true);
});

test('ownerless Runtime native attachment acceptance clears the original draft and batch', async t => {
  const f = await runtimeFixture(t, async () => ({ accepted: true }), { draft: true });
  await f.add('draft.zip');
  f.write('draft question');
  assert.equal(f.send().disabled, false);
  f.send().click();
  await tick();
  assert.equal(f.input().value, '');
  assert.equal(f.tray().hidden, true);
});
