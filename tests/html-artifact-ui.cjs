'use strict';
// Offline renderer/DOM regressions. These do not qualify Electron's sandbox,
// network policy or pixel layout; the desktop fixture provides that evidence.
const nativeAssert = require('node:assert/strict');
const { test, after } = require('node:test');
let assertionCount = 0;
const assert = new Proxy(nativeAssert, { get(target, key) {
  const value = target[key];
  return typeof value === 'function' ? (...args) => { assertionCount++; return value(...args); } : value;
} });
after(() => console.log(`Artifact UI assertions: ${assertionCount}; skips are not included`));
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { bundle } = require('./esm-bundle.cjs');
const PUB = path.resolve(__dirname, '../public');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const text = value => ({ type: 'text', text: value });
const html = '<section><p>离线 visual fixture</p><button>Interact</button></section>';
function reference(seed = 'one', extra = {}) {
  return { schemaVersion: 1, kind: 'html', id: createHash('sha256').update(seed).digest('hex'),
    title: '离线可视化 ' + seed, sessionId: 'native-session', messageId: 'assistant-' + seed,
    toolCallId: 'call-' + seed, height: 320, createdAt: '2026-11-27T00:00:00.000Z',
    bytes: Buffer.byteLength(html), digest: createHash('sha256').update(html).digest('hex'),
    ...extra, contentRef: createHash('sha256').update(seed).digest('hex') };
}
const details = artifact => ({ kind: 'html_artifact', schemaVersion: 1, ok: true, artifact });
const result = artifact => ({ role: 'toolResult', toolName: 'html_render', toolCallId: artifact.toolCallId,
  isError: false, content: [text('published')], details: details(artifact) });
const owner = (conversationId = 'A') => ({ backendInstance: 'fixture', projectId: 'project', repoId: 'repo',
  workspaceId: 'workspace', workspaceEpoch: 1, conversationId, runtimeId: 'runtime-' + conversationId,
  runtimeGeneration: 1, sessionId: 'native-session' });
const item = id => ({ conversationId: id, owner: owner(id), lifecycle: 'ready', activity: 'idle',
  workspace: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 1 } });

function surface(t, module = 'html-artifact-viewer.js', options = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  const registered = [], released = [], reads = [], cleanups = [];
  w.TextEncoder = TextEncoder;
  // State-machine shim only, NOT a native modal/focus or rendering proof.
  if (options.dialog !== false) {
    w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }
  w.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url === '/api/html-artifacts/read') {
      reads.push({ ...body, signal: init.signal });
      return { json: async () => options.read ? options.read(body, init) : ({ ok: true,
        artifact: (options.artifacts || [reference()]).find(ref => ref.id === body.id), html }) };
    }
    return { json: async () => ({ ok: true, items: [], files: [], isRepo: false }) };
  };
  w.piGuiDesktop = { htmlArtifacts: {
    registerFrame(request) {
      const frames = [...d.querySelectorAll('iframe[name="pi-gui-html-artifact"]')];
      registered.push({ request, frames, sandboxes: frames.map(f => f.getAttribute('sandbox')) });
      assert.ok(frames.length && frames.every(f => !f.hasAttribute('src') && !f.hasAttribute('srcdoc')
        ? f.getAttribute('sandbox') === '' : f.getAttribute('sandbox') === 'allow-scripts'));
      return options.register ? options.register(request) : Promise.resolve({ ok: true, javascriptEnabled: true });
    },
    releaseFrame(request) { released.push({ request, frames: [...d.querySelectorAll('iframe[name="pi-gui-html-artifact"]')] }); },
  } };
  w.eval(bundle(path.join(PUB, module)).code);
  t.after(() => { for (const cleanup of cleanups) cleanup(); w.disposeHtmlArtifacts?.(d.body); dom.window.close(); });
  return { w, d, registered, released, reads, dom, cleanups };
}
function mounted(s, ref = reference(), options = {}) {
  const viewer = s.w.createHtmlArtifactViewer(ref, { scope: { conversationId: 'A', owner: owner() }, ...options });
  s.d.body.append(viewer.node); viewer.mount();
  return viewer;
}
function message(s, frame, type, extra = {}, overrides = {}) {
  const nonce = frame.srcdoc.match(/"nonce":"([a-f0-9]+)"/)?.[1];
  s.w.dispatchEvent(new s.w.MessageEvent('message', { source: frame.contentWindow, origin: 'null',
    data: { schemaVersion: 1, id: frame.closest('.html-artifact')?.dataset.artifactId, nonce, type, ...extra }, ...overrides }));
}

// D2's exact envelope over asynchronous transport. Real native scroll/rAF is
// proved separately in Electron, not by this state-machine fixture.
function presentation(s, frame, automatic = true) {
  const sent = [];
  frame.contentWindow.postMessage = (value, origin) => {
    if (value.type !== 'presentation') return;
    sent.push({ ...value });
    assert.equal(origin, '*');
    assert.deepEqual(Object.keys(value).sort(), ['expanded', 'id', 'nonce', 'schemaVersion', 'sequence', 'type']);
    if (automatic) queueMicrotask(() => message(s, frame, 'presentation-ready', {
      expanded: value.expanded, sequence: value.sequence,
    }));
  };
  return sent;
}
async function expandViewer(s, viewer) {
  presentation(s, viewer.node.querySelector('iframe'));
  viewer.node.querySelector('.html-artifact-expand').click(); await tick();
}

test('closed history projections make sibling artifact boundaries without executing Markdown or retaining HTML', async () => {
  const { planHistory } = await import('../public/tool-history.js');
  const { timelineFromMessages } = await import('../public/runtime-timeline.js');
  const { entryFromHistory, makeEntry, applyUpdate, applyEnd } = await import('../public/tool-model.js');
  const a = reference(), b = reference('two');
  const call = ref => ({ type: 'toolCall', id: ref.toolCallId, name: 'html_render', arguments: { html: '<secret>' } });
  const messages = [{ role: 'user', content: [text('question')] },
    { role: 'assistant', content: [text('before'), call(a)] }, result(a),
    { role: 'assistant', content: [text('between'), call(b)] }, result(b), result(a),
    { role: 'assistant', content: [text('after <script>not executable</script>')] }];
  for (const projected of [planHistory(messages), timelineFromMessages(messages).blocks]) {
    const artifacts = projected.filter(row => row.kind === 'html_artifact');
    assert.deepEqual(artifacts.map(row => row.artifact.id), [a.id, b.id]);
    assert.ok(projected.indexOf(artifacts[0]) < projected.indexOf(artifacts[1]));
    assert.ok(!JSON.stringify(artifacts).includes('<secret>'));
  }
  const entry = entryFromHistory(call(a), { ...result(a), content: [text('<secret>')] });
  assert.equal(entry.args, null); assert.equal(entry.details, null); assert.equal(entry.output, '');
  const live = makeEntry({ toolName: 'html_render', args: { html: '<secret>' } });
  applyUpdate(live, { partialResult: { content: [text('<secret>')], details: { html: '<secret>' } } });
  applyEnd(live, { result: { content: [text('<secret>')], details: { html: '<secret>' } } });
  assert.ok(!JSON.stringify(live).includes('<secret>'));
  assert.equal(planHistory([{ ...result(a), isError: true }]).some(row => row.kind === 'html_artifact'), false);
  assert.equal(timelineFromMessages([{ ...result(a), toolCallId: 'other' }]).blocks.length, 0);
});

test('runtime store deduplicates cancellation/replay and keeps only bounded references across owners', async () => {
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const store = createRuntimeStore(); store.seed({ backendInstance: 'fixture', items: [item('A'), item('B')] });
  let sequence = 0;
  const emit = (event, target = owner()) => store.apply({ type: 'runtime_event', owner: target, eventSequence: ++sequence, event });
  const a = reference();
  emit({ type: 'tool_execution_start', toolCallId: a.toolCallId, toolName: 'html_render', args: { html: '<secret>' } });
  emit({ type: 'tool_execution_end', toolCallId: a.toolCallId, result: result(a) });
  emit({ type: 'agent_settled' });
  emit({ type: 'tool_execution_end', toolCallId: a.toolCallId, result: result(a) });
  emit({ type: 'tool_execution_end', toolCallId: 'cancelled', isError: true,
    result: result(reference('cancelled', { toolCallId: 'cancelled' })) });
  emit({ type: 'tool_execution_end', toolCallId: a.toolCallId, result: result(a) }, { ...owner(), runtimeGeneration: 0 });
  assert.deepEqual(store.get('A').timeline.filter(row => row.kind === 'html_artifact').map(row => row.artifact.id), [a.id]);
  assert.equal(store.get('B').timeline.length, 0);
  assert.ok(!JSON.stringify(store.get('A')).includes('<secret>'));
});

test('registration is qualified in the connected empty sandbox before any HTML or script permission', async t => {
  let grant; const s = surface(t, undefined, { register: () => new Promise(resolve => { grant = resolve; }) });
  const viewer = mounted(s); await tick();
  let frame = viewer.node.querySelector('iframe');
  assert.equal(frame.getAttribute('sandbox'), ''); assert.equal(frame.hasAttribute('srcdoc'), false);
  assert.equal(s.reads.length, 0); assert.equal(s.registered[0].request.name, 'pi-gui-html-artifact');
  grant({ ok: true, javascriptEnabled: true }); await tick(); await tick();
  frame = viewer.node.querySelector('iframe');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts'); assert.ok(!frame.sandbox?.contains('allow-same-origin'));
  assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer'); assert.match(frame.getAttribute('allow'), /camera 'none'/);
  assert.equal(s.reads[0].id, reference().id); assert.equal(s.reads[0].scope.conversationId, 'A');
  assert.deepEqual(s.reads[0].scope.owner, owner());
  assert.ok(!s.d.body.textContent.includes('离线 visual fixture'));
  assert.match(frame.srcdoc, /Content-Security-Policy/);
  assert.ok(!frame.srcdoc.includes('<section>'), 'payload is escaped until the locks are proved');
  message(s, frame, 'ready'); assert.equal(viewer.node.dataset.state, 'ready');
  viewer.dispose(); assert.equal(s.released.length, 1); assert.equal(s.released[0].frames.length, 0);
});

test('unqualified or missing desktop support never reads, allows scripts or falls back to host HTML', async t => {
  const s = surface(t, undefined, { register: async () => ({ ok: true, javascriptEnabled: false }) });
  const viewer = mounted(s); await tick();
  assert.equal(s.reads.length, 0); assert.equal(viewer.node.dataset.state, 'error');
  assert.equal(viewer.node.querySelector('iframe'), null); assert.equal(s.released.length, 1);
  delete s.w.piGuiDesktop;
  const second = mounted(s, reference('missing')); await tick();
  assert.equal(second.node.dataset.state, 'error'); assert.equal(s.reads.length, 0);
});

test('postMessage accepts only the exact opaque frame, protocol, artifact and fresh nonce; heights are bounded', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe');
  for (const overrides of [{ origin: 'http://fixture.invalid' }, { source: s.w },
    { data: { schemaVersion: 2 } }, { data: { schemaVersion: 1, id: reference().id, nonce: 'wrong', type: 'ready' } }]) {
    message(s, frame, 'ready', {}, overrides); assert.equal(viewer.node.dataset.state, 'loading');
  }
  message(s, frame, 'ready'); assert.equal(viewer.node.dataset.state, 'ready');
  message(s, frame, 'resize', { height: Infinity }); assert.equal(frame.style.height, '320px');
  message(s, frame, 'resize', { height: 999999 }); await new Promise(resolve => s.w.requestAnimationFrame(resolve));
  assert.equal(frame.style.height, '4096px');
  message(s, frame, 'resize', { height: -5 }); await new Promise(resolve => setTimeout(resolve, 135));
  assert.equal(frame.style.height, '80px');
  message(s, frame, 'open-external', { url: 'https://not-used.invalid' }); assert.equal(viewer.node.dataset.state, 'ready');
});

test('resolved light/dark/font theme changes update the same isolated frame without reloading its document', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'), original = frame.srcdoc, messages = [];
  frame.contentWindow.postMessage = (...args) => messages.push(args);
  message(s, frame, 'ready');
  s.d.documentElement.dataset.theme = 'light';
  s.d.documentElement.style.setProperty('--ds-bg-primary', 'rgb(250, 250, 250)');
  s.d.documentElement.style.setProperty('--font-scale', '1.25'); await tick();
  const theme = messages.at(-1)[0].theme;
  assert.equal(theme.colorScheme, 'light'); assert.equal(theme.values.background, 'rgb(250, 250, 250)');
  assert.equal(theme.values['font-size'], '17.5px'); assert.equal(frame.srcdoc, original);
  assert.equal(messages.at(-1)[1], '*'); assert.equal(messages.at(-1)[0].type, 'theme');
});

test('pending native reference retries are bounded, errors are retryable, and stale reads cannot revive disposed frames', async t => {
  let reads = 0, finish;
  const s = surface(t, undefined, { read: async () => ++reads <= 4 ? ({ ok: false, code: 'reference_pending' })
    : new Promise(resolve => { finish = resolve; }) });
  const viewer = mounted(s);
  await new Promise(resolve => setTimeout(resolve, 850));
  assert.equal(reads, 4); assert.equal(viewer.node.dataset.state, 'error');
  viewer.node.querySelector('.html-artifact-retry').click(); await tick();
  assert.equal(reads, 5); const signal = s.reads.at(-1).signal;
  viewer.dispose(); assert.equal(signal.aborted, true);
  finish({ ok: true, artifact: reference(), html }); await tick();
  assert.equal(viewer.node.querySelector('iframe'), null); assert.equal(s.released.length, 2);
});

test('a failed read may retry with a new frame; wrong metadata/bytes never reach srcdoc', async t => {
  let count = 0;
  const s = surface(t, undefined, { read: async () => ++count === 1
    ? ({ ok: true, artifact: reference(), html: '<wrong>' }) : ({ ok: true, artifact: reference(), html }) });
  const viewer = mounted(s); await tick(); await tick();
  assert.equal(viewer.node.dataset.state, 'error'); assert.equal(viewer.node.querySelector('iframe'), null);
  viewer.node.querySelector('.html-artifact-retry').click(); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); assert.ok(frame.srcdoc);
  assert.equal(s.registered.length, 2); message(s, frame, 'ready'); assert.equal(viewer.node.dataset.state, 'ready');
});

test('disposal during native qualification removes first and releases only the late successful registration', async t => {
  let grant;
  const s = surface(t, undefined, { register: () => new Promise(resolve => { grant = resolve; }) });
  const viewer = mounted(s); await tick(); viewer.dispose();
  assert.equal(s.released.length, 0); grant({ ok: true, javascriptEnabled: true }); await tick();
  assert.equal(s.reads.length, 0); assert.equal(s.released.length, 1); assert.equal(s.released[0].frames.length, 0);
});

test('trusted bootstrap parses safely and a failed nonconfigurable network lock prevents all payload parsing', async t => {
  const { htmlArtifactDocument } = await import('../public/html-artifact-frame.js');
  const payload = '<p id="payload">safe</p><script>window.fixtureExecuted=true;</script>' + String.fromCharCode(0x2028, 0x2029);
  const build = () => htmlArtifactDocument(payload, { id: reference().id, nonce: 'fixture',
    hostOrigin: 'http://fixture.invalid', theme: { colorScheme: 'light', values: { foreground: '#123456' } } });
  const run = locked => new JSDOM(build(), { url: 'http://fixture.invalid/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.ResizeObserver = class { observe() {} disconnect() {} };
      if (locked) Object.defineProperty(w, 'fetch', { value() {}, configurable: false, writable: false });
    } });
  const allowed = run(false), denied = run(true);
  t.after(() => { allowed.window.close(); denied.window.close(); });
  assert.equal(allowed.window.fixtureExecuted, true); assert.ok(allowed.window.document.querySelector('#payload'));
  assert.equal(allowed.window.document.documentElement.style.colorScheme, 'light');
  assert.equal(denied.window.fixtureExecuted, undefined); assert.equal(denied.window.document.querySelector('#payload'), null);
});

test('Classic production live/history nodes survive ordinary tool folding, deduplicate, and clear safely', async t => {
  const a = reference(), b = reference('two'), s = surface(t, 'tools.js', { artifacts: [a, b] });
  s.w.S.legacyOwner = owner('classic-chat');
  s.w.onMessageStart({ message: { role: 'user', content: [text('fixture')] } });
  s.w.onMessageStart({ message: { role: 'assistant', content: [] } });
  s.w.onMessageEnd({ message: { role: 'assistant', content: [text('before')], stopReason: 'toolUse' } });
  for (const ref of [a, b, a]) {
    s.w.onToolStart({ toolCallId: ref.toolCallId, toolName: 'html_render', args: { html: '<secret>' } });
    s.w.onToolEnd({ toolCallId: ref.toolCallId, result: result(ref) });
  }
  s.w.onSettled(); s.w.refreshClassicConversationFlow(); await tick();
  let roots = [...s.d.querySelectorAll('.html-artifact')]; assert.equal(roots.length, 2);
  assert.ok(roots.every(node => !node.closest('[data-conversation-work]')));
  for (const head of s.d.querySelectorAll('.conversation-work-head')) if (head.getAttribute('aria-expanded') === 'true') head.click();
  assert.ok(roots.every(node => !node.closest('[hidden]')));
  assert.ok(!s.d.querySelector('.thread').textContent.includes('<secret>'));
  s.w.clearThread(); assert.equal(s.d.querySelectorAll('.html-artifact').length, 0);
  s.w.rebuildFromMessages([{ role: 'user', content: [text('history')] },
    { role: 'assistant', content: [text('before')] }, result(a), result(b), result(a),
    { role: 'assistant', content: [text('after <script>inert</script>')] }], 'native-session');
  await tick();
  roots = [...s.d.querySelectorAll('.html-artifact')]; assert.equal(roots.length, 2);
  assert.ok(roots[0].compareDocumentPosition(roots[1]) & s.w.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(s.reads.at(-1).scope.conversationId, 'classic-chat');
  assert.equal(s.d.querySelector('.thread script'), null);
  s.w.clearThread();
});

test('Classic large history chunk cancellation never mounts or reads its later artifacts into a new thread', async t => {
  const s = surface(t, 'messages.js'); s.w.S.legacyOwner = owner('classic-chat');
  const messages = Array.from({ length: 810 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: [text('row ' + i)] }));
  messages.push(result(reference()));
  s.w.rebuildFromMessages(messages, 'native-session');
  s.w.clearThread(); s.w.S.legacyOwner = { ...owner('classic-chat'), sessionId: 'other-session' };
  s.w.rebuildFromMessages([{ role: 'user', content: [text('new thread')] }], 'other-session');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(s.d.querySelectorAll('.html-artifact').length, 0); assert.equal(s.reads.length, 0);
  assert.match(s.d.querySelector('.thread').textContent, /new thread/); s.w.clearThread();
});

test('inline dialog preserves the frame and registration through full screen and zoom modes', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'), source = frame.srcdoc;
  const expand = viewer.node.querySelector('.html-artifact-expand');
  message(s, frame, 'ready'); expand.focus(); await expandViewer(s, viewer);
  const dialog = viewer.node.querySelector('dialog');
  assert.equal(dialog.open, true); assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(expand.getAttribute('aria-expanded'), 'true');
  assert.equal(s.d.activeElement.getAttribute('aria-label'), '关闭全屏');
  dialog.querySelector('[aria-label="放大"]').click();
  assert.equal(frame.style.transform, 'scale(1.25)'); assert.equal(dialog.dataset.zoomMode, 'transform');
  dialog.querySelector('[aria-label="重置为 100%"]').click();
  assert.equal(frame.style.transform, 'none'); assert.equal(dialog.dataset.zoomMode, 'transform');
  [...dialog.querySelectorAll('button')].find(node => node.textContent === '适应宽度').click();
  assert.equal(dialog.dataset.zoomMode, 'responsive');
  message(s, frame, 'escape');
  assert.equal(dialog.open, false); assert.equal(s.d.activeElement, expand);
  assert.equal(viewer.node.querySelector('iframe'), frame); assert.equal(frame.srcdoc, source);
  assert.equal(s.registered.length, 1); assert.equal(s.released.length, 0); assert.equal(s.reads.length, 1);
  viewer.dispose(); assert.equal(s.released.length, 1);
});

test('artifact dialogs are independent, close their prior sibling, and dispose expanded resources once', async t => {
  const a = reference(), b = reference('two'), s = surface(t, undefined, { artifacts: [a, b] });
  const one = mounted(s, a), two = mounted(s, b); await tick(); await tick();
  const first = one.node.querySelector('iframe'), second = two.node.querySelector('iframe');
  message(s, first, 'ready'); message(s, second, 'ready');
  await expandViewer(s, one);
  await expandViewer(s, two);
  assert.equal(one.node.querySelector('dialog').open, false);
  assert.equal(two.node.querySelector('dialog').open, true);
  message(s, first, 'escape'); assert.equal(two.node.querySelector('dialog').open, true);
  message(s, second, 'resize', { height: 4096, naturalHeight: 9000, naturalWidth: 728, capped: true, feedback: false });
  await new Promise(resolve => setTimeout(resolve, 135));
  assert.equal(second.style.height, '9000px'); assert.equal(two.node.dataset.capped, 'true');
  two.dispose(); two.dispose();
  assert.equal(two.node.querySelector('dialog').open, false); assert.equal(two.node.querySelector('iframe'), null);
  assert.equal(s.released.length, 1); one.dispose(); assert.equal(s.released.length, 2);
});

test('a browser without native modal support retains the inline artifact and disables expansion', async t => {
  const s = surface(t, undefined, { dialog: false }), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  const expand = viewer.node.querySelector('.html-artifact-expand');
  assert.equal(expand.disabled, true); expand.click();
  assert.equal(viewer.node.querySelector('dialog').open, false); assert.equal(viewer.node.dataset.state, 'ready');
});

test('a valid link uses the host confirmation, not the frame nonce, before the existing web bridge', async t => {
  const s = surface(t), viewer = mounted(s), opened = []; await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  s.w.piGuiDesktop.openWebUrl = async href => { opened.push(href); return { ok: true }; };
  message(s, frame, 'link', { href: 'https://example.invalid/report' });
  assert.equal(s.d.querySelector('#confirmLayer').hidden, true); assert.equal(opened.length, 0);
  Object.defineProperty(s.w.navigator, 'userActivation', { value: { isActive: true } });
  await expandViewer(s, viewer); frame.focus();
  message(s, frame, 'link', { href: 'https://example.invalid/report' }); await tick();
  assert.equal(viewer.node.querySelector('dialog').open, false);
  assert.equal(s.d.querySelector('#confirmLayer').hidden, false); assert.equal(opened.length, 0);
  s.d.querySelector('#confirmCard .btn.primary').click(); await tick();
  assert.deepEqual(opened, ['https://example.invalid/report']); assert.equal(s.reads.length, 1);
});

test('disposing an artifact cancels its own pending link confirmation and never opens a late URL', async t => {
  const s = surface(t), viewer = mounted(s), opened = []; await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  Object.defineProperty(s.w.navigator, 'userActivation', { value: { isActive: true } });
  s.w.piGuiDesktop.openWebUrl = async href => { opened.push(href); return { ok: true }; };
  frame.focus(); message(s, frame, 'link', { href: 'https://example.invalid/report' }); await tick();
  assert.equal(s.d.querySelector('#confirmLayer').hidden, false);
  viewer.dispose(); await tick();
  assert.equal(s.d.querySelector('#confirmLayer').hidden, true); assert.equal(opened.length, 0);
});

test('bounded raster images open a separate host image element and clear on dispose', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ1sAAAAASUVORK5CYII=';
  const raster = s.w.artifactRaster(src, s.w);
  assert.equal(raster.width, 1); assert.equal(raster.height, 1);
  assert.equal(s.w.artifactRaster('data:image/svg+xml;base64,PHN2Zy8+', s.w), null);
  Object.defineProperty(s.w.navigator, 'userActivation', { value: { isActive: true } });
  frame.focus(); message(s, frame, 'image', { src, alt: '1px fixture' });
  const dialog = s.d.querySelector('.html-artifact-image-dialog');
  assert.equal(dialog.open, true); assert.equal(dialog.querySelector('img').alt, '1px fixture');
  assert.equal(dialog.querySelector('img').getAttribute('src'), src);
  assert.equal(viewer.node.querySelector('iframe'), frame);
  viewer.dispose(); assert.equal(s.d.querySelector('.html-artifact-image-dialog'), null);
});

test('expanded sizes stay bounded and return to the v1 capped inline viewport', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  message(s, frame, 'resize', { height: 4096, naturalHeight: 1000000, naturalWidth: 728, capped: true, feedback: false });
  await new Promise(resolve => setTimeout(resolve, 135));
  assert.equal(frame.style.height, '4096px');
  await expandViewer(s, viewer); assert.equal(frame.style.height, '65536px');
  viewer.node.querySelector('[aria-label="关闭全屏"]').click(); assert.equal(frame.style.height, '4096px');
});

test('expanded feedback holds calc(100vh + 10px) telemetry and respects old v1', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
  message(s, frame, 'resize', { height: 330, naturalHeight: 340, feedback: true });
  await new Promise(resolve => setTimeout(resolve, 135));
  await expandViewer(s, viewer); assert.equal(frame.style.height, '330px');
  for (const naturalHeight of [350, 380, 470, 1000000]) {
    message(s, frame, 'resize', { height: 330, naturalHeight, feedback: true });
    await new Promise(resolve => setTimeout(resolve, 135));
    assert.equal(frame.style.height, '330px');
  }
  message(s, frame, 'resize', { height: 600, naturalHeight: 12000, feedback: false });
  await new Promise(resolve => setTimeout(resolve, 135)); assert.equal(frame.style.height, '12000px');
  message(s, frame, 'resize', { height: 410, naturalHeight: 15000 });
  await new Promise(resolve => setTimeout(resolve, 135)); assert.equal(frame.style.height, '410px');
  message(s, frame, 'resize', { height: 999, naturalHeight: 20000, feedback: 'false' });
  await new Promise(resolve => setTimeout(resolve, 135)); assert.equal(frame.style.height, '410px');
});

test('12000px geometry waits for save ACK and reopening waits for restore ACK', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'), dialog = viewer.node.querySelector('dialog');
  const expand = viewer.node.querySelector('.html-artifact-expand');
  message(s, frame, 'ready');
  message(s, frame, 'resize', { height: 4096, naturalHeight: 12000, feedback: false });
  await new Promise(resolve => setTimeout(resolve, 135));
  const sent = presentation(s, frame, false); expand.click();
  assert.equal(dialog.open, false); assert.equal(frame.style.height, '4096px');
  message(s, frame, 'presentation-ready', { expanded: false, sequence: sent[0].sequence }); await tick();
  assert.equal(dialog.open, false);
  message(s, frame, 'presentation-ready', { expanded: true, sequence: sent[0].sequence }); await tick();
  assert.equal(dialog.open, true); assert.equal(frame.style.height, '12000px');
  dialog.querySelector('[aria-label="关闭全屏"]').click(); await tick();
  assert.equal(frame.style.height, '4096px'); assert.equal(sent[1].expanded, false);
  expand.click(); assert.equal(sent.length, 2);
  message(s, frame, 'presentation-ready', { expanded: false, sequence: sent[1].sequence }); await tick();
  expand.click(); assert.equal(sent[2].sequence, sent[1].sequence + 1);
  message(s, frame, 'presentation-ready', { expanded: true, sequence: sent[0].sequence }); await tick();
  assert.equal(dialog.open, false);
  message(s, frame, 'presentation-ready', { expanded: true, sequence: sent[2].sequence }); await tick();
  assert.equal(dialog.open, true); assert.equal(viewer.node.querySelector('iframe'), frame);
});

test('presentation ACK requires exact keys and timeout cannot change or poison later geometry', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'), dialog = viewer.node.querySelector('dialog');
  message(s, frame, 'ready'); const sent = presentation(s, frame, false);
  viewer.node.querySelector('.html-artifact-expand').click();
  const ack = { expanded: true, sequence: sent[0].sequence };
  for (const extra of [{ ...ack, extra: 1 }, { ...ack, sequence: 0 }, { ...ack, sequence: 1.5 },
    { ...ack, sequence: Number.MAX_SAFE_INTEGER + 1 }, { ...ack, expanded: 1 }]) {
    message(s, frame, 'presentation-ready', extra); await tick(); assert.equal(dialog.open, false);
  }
  await new Promise(resolve => setTimeout(resolve, 1250));
  assert.equal(dialog.open, false); assert.equal(frame.style.height, '320px');
  assert.equal(viewer.node.style.height, ''); assert.match(viewer.node.textContent, /保留内联视图/);
  message(s, frame, 'presentation-ready', ack); await tick(); assert.equal(dialog.open, false);
  const restore = sent.at(-1); assert.equal(restore.expanded, false);
  message(s, frame, 'presentation-ready', { expanded: false, sequence: restore.sequence }); await tick();
  viewer.node.querySelector('.html-artifact-expand').click();
  message(s, frame, 'presentation-ready', ack); await tick(); assert.equal(dialog.open, false);
  message(s, frame, 'presentation-ready', { expanded: true, sequence: sent.at(-1).sequence }); await tick();
  assert.equal(dialog.open, true);
});

test('restore timeout leaves inline usable but refuses a late ACK and another expansion', async t => {
  const s = surface(t), viewer = mounted(s); await tick(); await tick();
  const frame = viewer.node.querySelector('iframe'), expand = viewer.node.querySelector('.html-artifact-expand');
  message(s, frame, 'ready'); const sent = presentation(s, frame, false);
  expand.click(); message(s, frame, 'presentation-ready', { expanded: true, sequence: 1 }); await tick();
  viewer.node.querySelector('[aria-label="关闭全屏"]').click(); await tick();
  await new Promise(resolve => setTimeout(resolve, 1250));
  assert.equal(expand.disabled, true); assert.equal(frame.style.height, '320px');
  message(s, frame, 'presentation-ready', { expanded: false, sequence: 2 }); await tick();
  expand.click(); assert.equal(sent.length, 2); assert.equal(viewer.node.querySelector('dialog').open, false);
  assert.match(viewer.node.textContent, /恢复尚未确认/);
});

test('pagehide and disposal during save ACK prevent late modal and release once', async t => {
  for (const pagehide of [false, true]) {
    const s = surface(t), viewer = mounted(s); await tick(); await tick();
    const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
    presentation(s, frame, false); viewer.node.querySelector('.html-artifact-expand').click();
    if (pagehide) s.w.dispatchEvent(new s.w.Event('pagehide')); else viewer.dispose();
    message(s, frame, 'presentation-ready', { expanded: true, sequence: 1 }); await tick();
    assert.equal(viewer.node.querySelector('dialog').open, false);
    assert.equal(viewer.node.querySelector('iframe'), null); assert.equal(s.released.length, 1);
    viewer.dispose(); assert.equal(s.released.length, 1);
  }
});

test('link or image cancels an in-flight expansion; late save ACK cannot cover the host action', async t => {
  for (const action of ['link', 'image']) {
    const s = surface(t), viewer = mounted(s), opened = []; await tick(); await tick();
    const frame = viewer.node.querySelector('iframe'); message(s, frame, 'ready');
    const sent = presentation(s, frame, false); viewer.node.querySelector('.html-artifact-expand').click();
    Object.defineProperty(s.w.navigator, 'userActivation', { value: { isActive: true } });
    s.w.piGuiDesktop.openWebUrl = async href => { opened.push(href); return { ok: true }; };
    frame.focus();
    const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ1sAAAAASUVORK5CYII=';
    message(s, frame, action, action === 'link' ? { href: 'https://example.invalid/report' } : { src, alt: 'fixture' });
    await tick(); message(s, frame, 'presentation-ready', { expanded: true, sequence: sent[0].sequence }); await tick();
    assert.equal(viewer.node.querySelector('dialog').open, false);
    assert.equal(sent.at(-1).expanded, false); assert.equal(frame.style.height, '320px');
    if (action === 'link') {
      assert.equal(s.d.querySelector('#confirmLayer').hidden, false);
      s.d.querySelector('#confirmCard .btn:not(.primary)').click(); await tick();
      assert.equal(s.d.querySelector('#confirmLayer').hidden, true); assert.equal(opened.length, 0);
    } else {
      const imageDialog = s.d.querySelector('.html-artifact-image-dialog'); assert.equal(imageDialog.open, true);
      imageDialog.dispatchEvent(new s.w.Event('cancel', { cancelable: true }));
      assert.equal(s.d.querySelector('.html-artifact-image-dialog'), null);
    }
    assert.equal(viewer.node.querySelector('iframe'), frame);
  }
});

test('Runtime production renderer wires multiple live artifacts, isolates sessions, destroys on leave and reopens by scoped read', async t => {
  const a = reference(), b = reference('two'), s = surface(t, 'runtime-conversation.js', { artifacts: [a, b] });
  s.w.runtimeStore.seed({ backendInstance: 'fixture', items: [item('A'), item('B')] });
  const host = s.d.createElement('div'); s.d.body.append(host);
  const view = s.w.createRuntimeConversation({ host }); s.cleanups.push(() => view.dispose()); view.show('A');
  let sequence = 0;
  const emit = event => s.w.observeRuntimeFrame({ type: 'runtime_event', owner: owner(), eventSequence: ++sequence, event });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: [text('request')] } });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'before' } });
  for (const ref of [a, b, a]) {
    emit({ type: 'tool_execution_start', toolCallId: ref.toolCallId, toolName: 'html_render' });
    emit({ type: 'tool_execution_end', toolCallId: ref.toolCallId, result: result(ref) });
  }
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'after' } });
  emit({ type: 'agent_settled' }); await tick(); await tick();
  assert.equal(host.querySelectorAll('.html-artifact').length, 2);
  assert.ok([...host.querySelectorAll('.html-artifact')].every(node => !node.closest('[data-conversation-work]')));
  assert.ok(s.reads.every(read => read.scope.conversationId === 'A'));
  view.show('B'); assert.equal(host.querySelectorAll('.html-artifact').length, 0);
  assert.equal(s.released.length, 2);
  view.show('A'); await tick(); await tick(); assert.equal(host.querySelectorAll('.html-artifact').length, 2);
  assert.equal(s.reads.length, 4, 'reopening reads explicitly; no HTML state cache');
  view.leave(); assert.equal(host.querySelectorAll('.html-artifact iframe').length, 0); assert.equal(s.released.length, 4);
});

test('transient storage busy and network errors retry within bounds; missing file surfaces permanent error', async t => {
  let busyReads = 0;
  const s1 = surface(t, undefined, { read: async () => ++busyReads <= 2
    ? ({ ok: false, code: 'html_artifact_storage_busy' })
    : ({ ok: true, artifact: reference(), html }) });
  const v1 = mounted(s1);
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.equal(busyReads, 3);
  assert.ok(v1.node.querySelector('iframe')?.srcdoc);
  message(s1, v1.node.querySelector('iframe'), 'ready');
  assert.equal(v1.node.dataset.state, 'ready');

  for (const [code, text] of [['html_artifact_not_found', /缺失/], ['html_artifact_storage_corrupt', /损坏/], ['html_artifact_storage_unsafe', /无法安全读取/]]) {
    const s2 = surface(t, undefined, { read: async () => ({ ok: false, code }) });
    const v2 = mounted(s2); await tick(); await tick();
    assert.equal(v2.node.dataset.state, 'error');
    assert.match(v2.node.querySelector('.html-artifact-loading').textContent, text);
    assert.equal(v2.node.querySelector('.html-artifact-retry').hidden, true);
    assert.equal(s2.reads.length, 1, 'permanent failures do not auto-retry');
  }
});

test('historical auto-resume defers ownerless read during starting and loads with bound owner once ready', async t => {
  const a = reference();
  const s = surface(t, 'runtime-conversation.js', { artifacts: [a] });
  const convId = 'hist-auto-1';
  const baseWs = { projectId: 'p1', repoId: 'r1', workspaceId: 'project-1', workspaceEpoch: 'e1', cwd: '/repo', root: '/repo', branch: '' };
  const dormantItem = {
    conversationId: convId, nativeSessionId: a.sessionId, hasHistory: true, workspace: baseWs,
    owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1,
  };
  const startingOwner = { backendInstance: 'fixture', ...baseWs, conversationId: convId, runtimeId: 'rt-1', runtimeGeneration: 'gen-1', sessionId: null };
  const boundOwner = { ...startingOwner, sessionId: a.sessionId };
  const prevFetch = s.w.fetch;
  let resumeResolve;
  s.w.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith('/api/runtime-sessions?')) {
      return {
        status: 200,
        json: async () => ({
          ok: true, sessionId: a.sessionId,
          locator: { projectId: 'p1', workspaceId: 'project-1', workspaceEpoch: 'e1', conversationId: convId, nativeSessionId: a.sessionId },
          messages: [{ role: 'user', text: 'make chart' }],
          execution: {
            timeline: [
              { id: 'h1', kind: 'user', text: 'make chart', userIndex: 0 },
              { id: 'h2', kind: 'html_artifact', artifact: a },
            ],
            truncated: false,
          },
        }),
      };
    }
    if (href === '/api/runtime-sessions' && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.action === 'resume') {
        return {
          status: 200,
          json: () => new Promise(resolve => { resumeResolve = resolve; }),
        };
      }
      return { status: 200, json: async () => ({ ok: true }) };
    }
    if (href === '/api/runtime-sessions') {
      return { status: 200, json: async () => ({ ok: true, backendInstance: 'fixture', items: [dormantItem] }) };
    }
    return prevFetch(url, init);
  };
  s.w.runtimeStore.seed({ backendInstance: 'fixture', items: [dormantItem] });
  const host = s.d.createElement('div'); s.d.body.append(host);
  const view = s.w.createRuntimeConversation({ host }); s.cleanups.push(() => view.dispose());
  view.show(convId);
  await tick(); await tick();
  /* 恢复进行中（autoResuming=true）期间，不得发出注定 409 stale_runtime 的无 owner 请求。 */
  assert.equal(s.reads.length, 0, 'deferred while auto-resume is in flight');
  assert.equal(host.querySelectorAll('.html-artifact').length, 1);

  /* 后端创建 starting(sessionId:null) 实例后仍保持等待，不发无 owner 或 sessionId:null 请求。 */
  s.w.observeRuntimeFrame({ type: 'runtime_state', owner: startingOwner, item: { ...dormantItem, owner: startingOwner, lifecycle: 'starting', revision: 2 } });
  resumeResolve?.({ ok: true, conversationId: convId, owner: startingOwner });
  await tick(); await tick();
  assert.equal(s.reads.length, 0, 'still deferred during two-phase sessionId:null startup');

  /* 两阶段绑定完成（ready + sessionId）后，自动用完整匹配的 owner 读取并渲染。 */
  s.w.observeRuntimeFrame({ type: 'runtime_state', owner: boundOwner, item: { ...dormantItem, owner: boundOwner, lifecycle: 'ready', revision: 3 } });
  await tick(); await tick();
  assert.equal(s.reads.length, 1, 'fires exactly one read once owner is ready and bound');
  assert.deepEqual(s.reads[0].scope, { conversationId: convId, owner: boundOwner });
  const frame = host.querySelector('.html-artifact iframe');
  assert.ok(frame?.srcdoc, 'artifact iframe loads after auto-resume completes');
  s.w.setRuntimeTransport({ online: false });
  await tick();
  assert.equal(host.querySelector('.html-artifact iframe'), null, 'a disconnect revokes the resumed artifact');
  s.w.setRuntimeTransport({ online: true });
  await tick(); await tick();
  assert.equal(s.reads.length, 1, 'a new transport alone cannot grant a saved artifact a fresh read');
  assert.equal(host.querySelector('.html-artifact iframe'), null);

  /* 自动恢复失败退回 dormant 时，自动切回无 owner 的休眠读取并加载成功。 */
  const failId = 'hist-auto-fail';
  const failItem = {
    conversationId: failId, nativeSessionId: a.sessionId, hasHistory: true, workspace: baseWs,
    owner: null, lifecycle: 'dormant', activity: 'idle', revision: 1,
  };
  const s2 = surface(t, 'runtime-conversation.js', { artifacts: [a] });
  const prevFetch2 = s2.w.fetch;
  s2.w.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith('/api/runtime-sessions?')) {
      return {
        status: 200,
        json: async () => ({
          ok: true, sessionId: a.sessionId,
          locator: { projectId: 'p1', workspaceId: 'project-1', workspaceEpoch: 'e1', conversationId: failId, nativeSessionId: a.sessionId },
          messages: [{ role: 'user', text: 'make chart' }],
          execution: { timeline: [{ id: 'h1', kind: 'user', text: 'make chart', userIndex: 0 }, { id: 'h2', kind: 'html_artifact', artifact: a }], truncated: false },
        }),
      };
    }
    if (href === '/api/runtime-sessions' && init?.method === 'POST') {
      return { status: 409, json: async () => ({ ok: false, code: 'runtime_start_failed' }) };
    }
    if (href === '/api/runtime-sessions') return { status: 200, json: async () => ({ ok: true, backendInstance: 'fixture', items: [failItem] }) };
    return prevFetch2(url, init);
  };
  s2.w.runtimeStore.seed({ backendInstance: 'fixture', items: [failItem] });
  const host2 = s2.d.createElement('div'); s2.d.body.append(host2);
  const view2 = s2.w.createRuntimeConversation({ host: host2 }); s2.cleanups.push(() => view2.dispose());
  view2.show(failId);
  await tick(); await tick(); await tick();
  assert.equal(s2.reads.length, 1, 'falls back to dormant read once auto-resume fails');
  assert.deepEqual(s2.reads[0].scope, { conversationId: failId });
  assert.ok(host2.querySelector('.html-artifact iframe')?.srcdoc);
});

test('runtime ready -> error preserves loaded visualization and session mismatch reports stale_runtime', async t => {
  const a = reference();
  const s = surface(t, 'runtime-conversation.js', { artifacts: [a] });
  const convId = 'err-keep-1';
  const baseWs = { projectId: 'p1', repoId: 'r1', workspaceId: 'project-1', workspaceEpoch: 'e1', cwd: '/repo', root: '/repo', branch: '' };
  const liveOwner = { backendInstance: 'fixture', ...baseWs, conversationId: convId, runtimeId: 'rt-e1', runtimeGeneration: 'gen-e1', sessionId: a.sessionId };
  const liveItem = { conversationId: convId, nativeSessionId: a.sessionId, hasHistory: false, workspace: baseWs, owner: liveOwner, lifecycle: 'ready', activity: 'idle', revision: 1 };
  s.w.runtimeStore.seed({ backendInstance: 'fixture', items: [liveItem] });
  const host = s.d.createElement('div'); s.d.body.append(host);
  const view = s.w.createRuntimeConversation({ host }); s.cleanups.push(() => view.dispose());
  view.show(convId);
  let seq = 0;
  const emit = event => s.w.observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: ++seq, event });
  emit({ type: 'agent_start' });
  emit({ type: 'tool_execution_start', toolCallId: a.toolCallId, toolName: 'html_render' });
  emit({ type: 'tool_execution_end', toolCallId: a.toolCallId, result: result(a) });
  emit({ type: 'agent_settled' });
  await tick(); await tick();
  const frame = host.querySelector('.html-artifact iframe');
  assert.ok(frame?.srcdoc, 'artifact loads while ready');
  message(s, frame, 'ready');
  assert.equal(host.querySelector('.html-artifact').dataset.state, 'ready');

  /* Runtime 崩溃进入 error（owner 不变、无自动重启）时，已加载的可视化保持可见，不退化成无限 loading。 */
  s.w.observeRuntimeFrame({ type: 'runtime_state', owner: liveOwner, item: { ...liveItem, lifecycle: 'error', error: 'runtime_unavailable', revision: 2 } });
  await tick(); await tick();
  assert.equal(host.querySelector('.html-artifact').dataset.state, 'ready');
  assert.equal(host.querySelector('.html-artifact iframe'), frame);

  /* 历史快照 sessionId 与当前 live owner 不一致时，显示会话状态变化而非安全环境不可用。 */
  const s3 = surface(t, undefined, { read: async () => ({ ok: true, artifact: a, html }) });
  const mismatch = s3.w.createHtmlArtifactViewer(a, { scope: null, deferred: false, unavailableCode: 'stale_runtime', document: s3.d, fetcher: s3.read });
  s3.d.body.append(mismatch.node); mismatch.mount(); await tick(); await tick();
  assert.equal(mismatch.node.dataset.state, 'error');
  assert.match(mismatch.node.querySelector('.html-artifact-loading').textContent, /会话状态已变化/);
  assert.equal(s3.reads.length, 0);
  mismatch.dispose();
});
