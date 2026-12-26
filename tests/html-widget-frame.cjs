'use strict';
if (process.env.PI_GUI_WIDGET_UI === '1') {
  (process.versions.electron ? observeWidgetUI() : launchWidgetUI()).catch(error => {
    console.error(error.stack || error.message);
    if (process.versions.electron) require('electron').app.exit(1); else process.exitCode = 1;
  });
} else {
// Offline state/identity/lifecycle evidence; jsdom does not qualify pixels or native policy.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { bundle } = require('./esm-bundle.cjs');
const { clock } = require('./fixtures/html-artifact-d-clock.cjs');
const PUB = path.resolve(__dirname, '../public');
const tick = () => new Promise(resolve => setImmediate(resolve));
const hash = text => createHash('sha256').update(text).digest('hex');
const html = '<input value="local"><p>Widget fixture 组件</p>';
const reference = (version = 1, schema = '1') => ({ schemaVersion: 1, kind: 'html', id: hash('v' + version),
  contentRef: hash('v' + version), title: '互动组件 Interactive widget', sessionId: 'native-fixture',
  messageId: 'assistant-' + version, toolCallId: 'tool-' + version, height: 320,
  bytes: Buffer.byteLength(html), digest: hash(html), createdAt: '2026-12-22T00:00:00Z',
  widgetId: hash('widget'), widgetVersion: version, stateSchema: schema });
const wire = (action, fields = {}) => ({ schemaVersion: 1, type: 'widget', id: 'frame', nonce: 'nonce', action, ...fields });

async function runtime(t, { body = '', readOnly = false } = {}) {
  const { htmlArtifactDocument } = await import('../public/html-artifact-frame.js');
  const reports = [], time = clock();
  const dom = new JSDOM(htmlArtifactDocument(body, { id: 'frame', nonce: 'nonce', hostOrigin: 'http://fixture.invalid',
    theme: { colorScheme: 'dark', values: {} }, widget: { id: hash('widget'), version: 1,
      state: { state: { saved: 'hydrated' }, revision: 3 }, readOnly } }), {
    url: 'http://fixture.invalid/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
    beforeParse(w) {
      time.attach(w); w.TextEncoder = TextEncoder; w.postMessage = value => reports.push(value);
      w.scrollTo = value => { w.scrollX = value.left; w.scrollY = value.top; };
      w.ResizeObserver = class { observe() {} disconnect() {} };
    },
  });
  const w = dom.window;
  t.after(() => { w.dispatchEvent(new w.Event('pagehide')); w.close(); }); await tick();
  return { w, d: w.document, reports, time,
    send(value, options = {}) { w.dispatchEvent(new w.MessageEvent('message', { source: w, origin: 'http://fixture.invalid',
      data: w.JSON.parse(JSON.stringify(wire(value.action, value))), ...options })); },
    requests: () => reports.filter(value => value.type === 'widget'),
  };
}

test('hydration precedes first model script; state.get and subscriber payloads are clones', async t => {
  const s = await runtime(t, { body: '<script>window.first=pi.state.get();pi.ready.then(()=>window.isReady=true)</script><input value="local">' });
  assert.equal(s.w.first.saved, 'hydrated'); assert.equal(s.w.isReady, true);
  s.w.first.saved = 'changed'; assert.equal(s.w.pi.state.get().saved, 'hydrated');
  assert.equal(s.w.pi.widget.version, 1); assert.equal(s.w.pi.widget.id, hash('widget'));
  assert.equal(Object.getOwnPropertyDescriptor(s.w, 'pi').writable, false); assert.equal(s.requests().length, 0);
  const input = s.d.querySelector('input');
  s.w.eval('window.seen=[];window.unsub=pi.state.subscribe(value=>{seen.push(value);value.saved="subscriber"})');
  s.send({ action: 'snapshot', state: { state: { saved: 'remote' }, revision: 4 }, readOnly: false });
  assert.equal(s.w.seen.length, 1); assert.equal(s.w.pi.state.get().saved, 'remote');
  s.w.unsub(); s.send({ action: 'snapshot', state: { state: { saved: 'next' }, revision: 5 }, readOnly: false });
  assert.equal(s.w.seen.length, 1); assert.equal(s.d.querySelector('input'), input);
});

test('widget control defaults precede author CSS while ordinary HTML retains UA controls', async t => {
  const s = await runtime(t, { body: '<style>button{min-height:44px;font-size:18px}</style><button>Author override</button>' });
  const rules = [...s.d.styleSheets[0].cssRules].filter(rule => rule.selectorText?.startsWith(':where('));
  assert.ok(rules.some(rule => rule.selectorText.includes('textarea') && rule.style.getPropertyValue('min-height') === '32px'));
  assert.ok(rules.every(rule => !rule.selectorText.replace(/:where\([^{}]*\)/g, '').trim()), 'widget defaults have zero selector specificity');
  assert.equal(s.w.getComputedStyle(s.d.querySelector('button')).minHeight, '44px');
  const { htmlArtifactDocument } = await import('../public/html-artifact-frame.js');
  const ordinary = new JSDOM(htmlArtifactDocument('<button>Ordinary HTML</button>', { id: 'plain', nonce: 'plain', hostOrigin: 'http://fixture.invalid', theme: { values: {} } }), {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
  });
  t.after(() => ordinary.window.close());
  assert.equal(ordinary.window.document.styleSheets[0].cssRules.length > 0, true);
  assert.equal([...ordinary.window.document.styleSheets[0].cssRules].some(rule => rule.selectorText?.startsWith(':where(')), false);
});

test('asynchronous writes serialize and update only on acknowledged CAS results', async t => {
  const s = await runtime(t);
  s.w.eval('window.a=pi.state.update({a:1});window.b=pi.state.set({b:2})');
  await tick(); assert.equal(s.requests().length, 1); assert.equal(s.w.pi.state.get().saved, 'hydrated');
  s.send({ action: 'response', requestId: s.requests()[0].requestId, ok: true, state: { state: { a: 1 }, revision: 4 } });
  await tick(); await s.w.a; assert.equal(s.requests().length, 2);
  s.send({ action: 'response', requestId: s.requests()[1].requestId, ok: true, state: { state: { b: 2 }, revision: 5 } });
  await s.w.b; assert.equal(s.w.pi.state.get().b, 2);
});

test('runtime rejects foreign/stale/extra envelopes, non-JSON and oversized data', async t => {
  const s = await runtime(t), value = { action: 'snapshot', state: { state: { bad: true }, revision: 4 }, readOnly: false };
  s.send(value, { source: null }); s.send(value, { origin: 'null' });
  s.send({ ...value, nonce: 'stale' }); s.send({ ...value, id: 'stale' }); s.send({ ...value, extra: 1 });
  assert.equal(s.w.pi.state.get().bad, undefined);
  s.send({ ...value, state: { state: { newest: true }, revision: 5 } }); s.send(value);
  assert.equal(s.w.pi.state.get().newest, true);
  await assert.rejects(s.w.pi.state.set(s.w.eval('({bad:Infinity})')));
  await assert.rejects(s.w.pi.state.update(s.w.eval('({text:"x".repeat(65537)})')));
});

test('history rejects state and send locally, with an actionable return-to-latest hint', async t => {
  const s = await runtime(t, { readOnly: true });
  await assert.rejects(s.w.pi.state.set(s.w.eval('({test:true})')), /历史/);
  await assert.rejects(s.w.pi.send(null, { summary: 'test' }), /历史/); assert.equal(s.requests().length, 0);
});

test('failed sends keep stable requestId and require explicit retry; disposal cancels native timers', async t => {
  const s = await runtime(t);
  const failed = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  const first = s.requests()[0]; s.send({ action: 'response', requestId: first.requestId, ok: false, code: 'widget_unavailable' });
  await assert.rejects(failed); s.time.advance(14000); assert.equal(s.requests().filter(x => x.action === 'submit').length, 1);
  const next = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  assert.equal(s.requests().filter(x => x.action === 'submit').at(-1).requestId, first.requestId);
  s.send({ action: 'response', requestId: first.requestId, ok: true, receipt: { status: 'queued', requestId: first.requestId } });
  assert.equal((await next).status, 'queued');
  const pending = s.w.pi.send(null, { summary: 'pending' }), rejection = assert.rejects(pending);
  s.w.dispatchEvent(new s.w.Event('pagehide')); await rejection; assert.equal(s.time.tasks.size, 0);
});

test('host-settled success ends iframe retry identity so the same content can submit again', async t => {
  const s = await runtime(t);
  const failed = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  const first = s.requests()[0];
  s.send({ action: 'response', requestId: first.requestId, ok: false, code: 'widget_unavailable' });
  await assert.rejects(failed);
  s.send({ action: 'settled', requestId: first.requestId, ok: true });
  const next = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  const second = s.requests().filter(x => x.action === 'submit').at(-1);
  assert.notEqual(second.requestId, first.requestId);
  s.send({ action: 'response', requestId: second.requestId, ok: true, receipt: { status: 'accepted', requestId: second.requestId } });
  assert.equal((await next).status, 'accepted');
  s.send({ action: 'settled', requestId: first.requestId, ok: true });
  const third = s.w.pi.send(s.w.eval('({choice:8})'), { summary: '另一次选择' });
  const latest = s.requests().filter(x => x.action === 'submit').at(-1);
  assert.notEqual(latest.requestId, second.requestId);
  s.send({ action: 'response', requestId: latest.requestId, ok: true, receipt: { status: 'accepted', requestId: latest.requestId } });
  assert.equal((await third).status, 'accepted');
});

test('ten host-settled failures do not exhaust later iframe submissions', async t => {
  const s = await runtime(t);
  for (let i = 0; i < 10; i++) {
    const pending = s.w.pi.send(s.w.eval('({n:' + i + '})'), { summary: '提交' + i });
    const request = s.requests().filter(x => x.action === 'submit').at(-1);
    s.send({ action: 'response', requestId: request.requestId, ok: false, code: 'widget_unavailable' });
    await assert.rejects(pending);
    s.send({ action: 'settled', requestId: request.requestId, ok: true });
  }
  const next = s.w.pi.send(s.w.eval('({n:10})'), { summary: '提交10' });
  const request = s.requests().filter(x => x.action === 'submit').at(-1);
  assert.equal(s.requests().filter(x => x.action === 'submit').length, 11);
  s.send({ action: 'response', requestId: request.requestId, ok: true, receipt: { status: 'accepted', requestId: request.requestId } });
  assert.equal((await next).status, 'accepted');
});

test('unknown settlement keeps the original iframe request identity', async t => {
  const s = await runtime(t);
  const failed = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  const first = s.requests()[0];
  s.send({ action: 'response', requestId: first.requestId, ok: false, code: 'widget_submission_unknown' });
  await assert.rejects(failed, error => error.code === 'widget_submission_unknown');
  s.send({ action: 'settled', requestId: first.requestId, ok: false });
  const next = s.w.pi.send(s.w.eval('({choice:7})'), { summary: '确认选择' });
  assert.equal(s.requests().filter(x => x.action === 'submit').at(-1).requestId, first.requestId);
  s.send({ action: 'response', requestId: first.requestId, ok: false, code: 'widget_submission_unknown' });
  await assert.rejects(next);
});

test('state conflict uses the host error code and an actionable iframe message', async t => {
  const s = await runtime(t);
  const pending = s.w.pi.state.update(s.w.eval('({choice:7})'));
  await tick();
  const request = s.requests()[0];
  s.send({ action: 'response', requestId: request.requestId, ok: false, code: 'widget_state_conflict',
    state: { state: { remote: 5 }, revision: 8 } });
  await assert.rejects(pending, error => error.code === 'widget_state_conflict' && /另一视图/.test(error.message));
  assert.equal(s.w.pi.state.get().remote, 5);
});

async function rejectedLocally(s, promise, code = 'secure_files_unsupported') {
  const result = promise.catch(error => error.code);
  await tick();
  assert.equal(s.requests().length, 1, 'no additional request reaches the host');
  assert.equal(await result, code);
}

test('a mounted widget reports unsupported storage to its script without recommending a retry', async t => {
  const s = await runtime(t);
  const pending = s.w.pi.send(null, { summary: '确认' });
  s.send({ action: 'response', requestId: s.requests()[0].requestId, ok: false, code: 'secure_files_unsupported' });
  await assert.rejects(pending, error => error.code === 'secure_files_unsupported'
    && /Windows x64.*NTFS/.test(error.message) && !/重试/.test(error.message));
  for (let i = 1; i < 10; i++) {
    await rejectedLocally(s, s.w.pi.send(null, { summary: '确认' + i }));
  }
  await rejectedLocally(s, s.w.pi.state.update(s.w.eval('({n:1})')));
  assert.equal(s.w.pi.state.get().saved, 'hydrated');
});

test('a storage restriction from sync or host retry never replays an uncertain submission', async t => {
  const s = await runtime(t);
  const restriction = { action: 'storage-unsupported' };
  s.send(restriction, { source: null }); s.send({ ...restriction, nonce: 'stale' }); s.send({ ...restriction, extra: true });
  const submit = () => s.w.pi.send(null, { summary: '待确认' });
  const pending = submit();
  assert.equal(s.requests().length, 1);
  s.send(restriction);
  s.send({ action: 'response', requestId: s.requests()[0].requestId, ok: false, code: 'widget_submission_unknown' });
  await assert.rejects(pending, { code: 'widget_submission_unknown' });
  await rejectedLocally(s, submit(), 'widget_submission_unknown');
  await rejectedLocally(s, s.w.pi.send(null, { summary: '新请求' }));
  await rejectedLocally(s, s.w.pi.state.set(s.w.eval('({n:2})')));
});

for (const first of ['receipt', 'restriction']) {
  test('a toolbar retry remains uncertain across a storage restriction, first ' + first, async t => {
    const frame = await runtime(t), submit = () => frame.w.pi.send(null, { summary: '待确认' });
    let attempts = 0, finish;
    const host = surface(t, { request: body => {
      if (body.action === 'submit') return ++attempts === 1 ? { ok: false, code: 'widget_unavailable' }
        : new Promise(resolve => { finish = resolve; });
      if (body.action === 'sync' && attempts) return { ok: false, code: 'secure_files_unsupported' };
    } });
    const time = clock(); time.attach(host.w);
    const viewer = host.create(); await host.settled(); host.emit(viewer, 'ready'); await host.settled();
    viewer.node.querySelector('iframe').contentWindow.postMessage = ({ id, nonce, ...value }) => frame.send(value);
    const failed = assert.rejects(submit(), { code: 'widget_unavailable' });
    const { requestId, data, summary } = frame.requests()[0];
    host.emit(viewer, 'submit', { requestId, data, summary }); await host.settled(); await failed;
    const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
    retry.click(); await host.settled();
    const receipt = () => finish({ ok: false, code: 'widget_submission_unknown' });
    const restriction = () => time.advance(3000);
    for (const run of first === 'receipt' ? [receipt, restriction] : [restriction, receipt]) {
      run(); await host.settled();
    }
    assert.equal(attempts, 2); assert.equal(retry.hidden, true);
    assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /Windows x64.*NTFS/);
    await rejectedLocally(frame, submit(), 'widget_submission_unknown');
    await rejectedLocally(frame, frame.w.pi.send(null, { summary: '另一笔' }));
  });
}

test('run uses an inline restricted-realm script, bounded JSON and a cooperative three second timeout', async t => {
  const s = await runtime(t);
  s.send({ action: 'run', requestId: 'wrong', code: 'window.wrong=true' }, { source: null }); assert.equal(s.w.wrong, undefined);
  s.send({ action: 'run', requestId: 'run-1', code: 'return {value:pi.state.get().saved,network:typeof fetch}' }); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(s.requests().find(x => x.requestId === 'run-1').result)), { value: 'hydrated', network: 'undefined' });
  s.send({ action: 'run', requestId: 'run-2', code: 'return {text:"x".repeat(17000)}' }); await tick();
  assert.equal(s.requests().find(x => x.requestId === 'run-2').result.code, 'invalid_result');
  s.send({ action: 'run', requestId: 'run-3', code: 'return new Promise(()=>{})' }); s.time.advance(3000);
  assert.equal(s.requests().find(x => x.requestId === 'run-3').result.code, 'timeout');
  assert.equal(s.d.querySelectorAll('script').length, 1);
});

test('telemetry carries bounded actual error/rejection/resource details and deduplicates locally', async t => {
  const s = await runtime(t);
  for (let i = 0; i < 400; i++) s.w.dispatchEvent(new s.w.ErrorEvent('error', { message: 'actual fault', error: new s.w.Error('actual fault') }));
  const rejection = new s.w.Event('unhandledrejection'); rejection.reason = new s.w.Error('actual rejection'); s.w.dispatchEvent(rejection);
  const img = s.d.createElement('img'); s.d.body.append(img); img.dispatchEvent(new s.w.Event('error'));
  s.time.advance(1000); const report = s.requests().find(x => x.action === 'telemetry');
  assert.equal(report.errors.length, 3);
  assert.match(report.errors.find(x => x.kind === 'error').message, /actual fault/);
  assert.match(report.errors.find(x => x.kind === 'rejection').stack, /actual rejection/);
  assert.equal(report.errors.every(x => x.message.length <= 1000 && (!x.stack || x.stack.length <= 3000)), true);
});

test('host validator closes action/field sets and bounds JSON nesting, state, submission and errors', async () => {
  const { validWidgetMessage, widgetJson } = await import('../public/html-widget-contract.js');
  assert.equal(validWidgetMessage(wire('state-update', { requestId: 'one', patch: { a: 1 } })), true);
  for (const value of [wire('unknown'), wire('state-update', { requestId: 'one', patch: {}, other: true }),
    wire('state-set', { requestId: 'one', value: [] }), wire('submit', { requestId: 'a', summary: 'x'.repeat(241), data: {} }),
    wire('run-result', { requestId: 'one', result: { n: Infinity } }),
    wire('telemetry', { errors: [{ kind: 'error', message: 'x'.repeat(1001) }] }),
    wire('state-set', { requestId: 'one', value: { text: 'x'.repeat(65537) } })]) assert.equal(validWidgetMessage(value), false);
  let deep = {}; for (let i = 0; i < 40; i++) deep = { deep }; assert.throws(() => widgetJson(deep));
  const cloned = widgetJson(JSON.parse('{"__proto__":{"polluted":true},"constructor":3}'));
  assert.equal({}.polluted, undefined); assert.equal(Object.hasOwn(cloned, '__proto__'), true);
});

function surface(t, options = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document, requests = [], refs = options.refs || [reference()];
  let persisted = { state: { saved: 12 }, revision: 2 }; w.TextEncoder = TextEncoder;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  w.piGuiDesktop = { htmlArtifacts: { registerFrame: async () => ({ ok: true, javascriptEnabled: true }), releaseFrame: async () => {} } };
  w.fetch = async (url, init) => {
    const body = JSON.parse(init.body); requests.push({ url, body }); let result;
    if (url === '/api/html-artifacts/read') result = { ok: true, artifact: refs.find(ref => ref.id === body.id), html };
    else if (options.request) result = await options.request(body, persisted);
    if (!result) {
      if (body.action === 'state') {
        persisted = { state: body.value || { ...persisted.state, ...body.patch }, revision: persisted.revision + 1 };
        result = { ok: true, state: persisted };
      } else if (body.action === 'submit') result = { ok: true, receipt: { status: 'accepted', requestId: body.requestId } };
      else result = { ok: true, widget: { id: refs[0].widgetId, title: refs.at(-1).title, latest: refs.at(-1), versions: refs }, state: persisted, commands: [] };
    }
    return { json: async () => w.JSON.parse(JSON.stringify(result)) };
  };
  if (options.language) w.localStorage.setItem('pi-gui.ui.language', options.language);
  w.eval(bundle(path.join(PUB, 'html-artifact-viewer.js')).code); const viewers = [];
  const create = (ref = refs[0], scope = { conversationId: 'fixture-A' }) => {
    const viewer = w.createHtmlArtifactViewer(ref, { scope }); viewers.push(viewer); d.body.append(viewer.node); viewer.mount(); return viewer;
  };
  const emit = (viewer, action, fields = {}, options = {}) => {
    const frame = viewer.node.querySelector('iframe') || d.querySelector('.html-widget-panel iframe');
    const nonce = frame.srcdoc.match(/"nonce":"([a-f0-9]+)"/)?.[1];
    w.dispatchEvent(new w.MessageEvent('message', { source: frame.contentWindow, origin: 'null',
      data: w.JSON.parse(JSON.stringify({ schemaVersion: 1, type: action === 'ready' ? 'ready' : 'widget',
        id: viewer.node.dataset.artifactId, nonce, ...(action === 'ready' ? {} : { action }), ...fields })), ...options }));
  };
  const settled = async () => { for (let i = 0; i < 8; i++) await tick(); };
  t.after(() => { for (const viewer of viewers) viewer.dispose(); w.close(); });
  return { w, d, requests, refs, create, emit, settled };
}

function atomicMoveShim(w) {
  // jsdom has no atomic move. Preserve the fixture message endpoint across its
  // insertBefore reload; real realm/DOM continuity is verified in Chromium.
  w.Element.prototype.moveBefore = function (node, before) {
    const frames = [...node.querySelectorAll('iframe')].map(frame => [frame, frame.contentWindow.postMessage]);
    this.insertBefore(node, before);
    for (const [frame, post] of frames) frame.contentWindow.postMessage = post;
  };
}

test('viewer hydrates before model HTML and CAS state changes retain identical iframe and srcdoc', async t => {
  const s = surface(t), viewer = s.create(); await s.settled();
  assert.equal(s.requests[0].body.action, 'read'); assert.equal(s.requests[1].url, '/api/html-artifacts/read');
  const frame = viewer.node.querySelector('iframe'), srcdoc = frame.srcdoc;
  assert.match(srcdoc, /"saved":12/); s.emit(viewer, 'ready');
  const sent = []; frame.contentWindow.postMessage = value => sent.push(value);
  s.emit(viewer, 'state-update', { requestId: 'save-1', patch: { value: 7 } }); await s.settled();
  const state = s.requests.find(row => row.body.action === 'state').body;
  assert.equal(state.expectedRevision, 2); assert.equal(state.artifactId, reference().id); assert.match(state.instanceId, /^[a-f0-9]{32}$/);
  assert.equal(sent.find(row => row.action === 'response').state.state.value, 7);
  assert.equal(viewer.node.querySelector('iframe'), frame); assert.equal(frame.srcdoc, srcdoc);
});

test('hydrate failure cannot run model HTML or write a default empty state', async t => {
  const s = surface(t, { request: () => ({ ok: false, code: 'widget_unavailable' }) }), viewer = s.create();
  await s.settled(); assert.equal(viewer.node.dataset.state, 'error'); assert.equal(viewer.node.querySelector('iframe'), null);
  assert.equal(s.requests.length, 1); assert.match(viewer.node.textContent, /状态读取失败/);
  assert.equal(viewer.node.querySelector('.html-artifact-retry').hidden, false);
});

test('existing widgets explain unsupported storage without a dead retry or any HTML load', async t => {
  const s = surface(t, { request: () => ({ ok: false, code: 'secure_files_unsupported', detail: 'PRIVATE' }) });
  const viewer = s.create();await s.settled();
  assert.equal(viewer.node.dataset.state, 'error');assert.equal(viewer.node.querySelector('iframe'), null);
  assert.deepEqual(s.requests.map(row => row.body.action), ['read']);
  const status = viewer.node.querySelector('.html-artifact-loading span').textContent;
  assert.match(status, /不支持.*Windows x64.*NTFS/);assert.match(status, /普通图表|普通可视化/);
  assert.doesNotMatch(status, /重试|PRIVATE|secure_files/);
  assert.equal(viewer.node.querySelector('.html-artifact-retry').hidden, true);
  assert.equal(viewer.node.querySelector('.html-artifact-retry').disabled, true);
});

test('a mounted widget rejects unsupported storage for saves and submissions without retry controls', async t => {
  const s = surface(t, { request: body => ['state', 'submit'].includes(body.action)
    ? { ok: false, code: 'secure_files_unsupported' } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const sent = []; viewer.node.querySelector('iframe').contentWindow.postMessage = value => sent.push(value);
  const notice = viewer.node.querySelector('.html-artifact-notice');
  for (const [action, fields] of [['state-update', { patch: { n: 1 } }], ['submit', { data: {}, summary: '确认' }]]) {
    s.emit(viewer, action, { requestId: action, ...fields }); await s.settled();
    assert.equal(sent.find(row => row.action === 'response' && row.requestId === action).code, 'secure_files_unsupported');
    assert.equal(notice.hidden, false); assert.match(notice.textContent, /Windows x64.*NTFS/);
    assert.doesNotMatch(notice.textContent, /重试/);
  }
  assert.equal([...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送').hidden, true);
  assert.deepEqual(s.requests.map(row => row.body.action || 'html-read'), ['read', 'html-read', 'sync', 'state']);
});

for (const trigger of ['submit', 'retry', 'sync', 'conflict']) {
  test('unsupported storage on ' + trigger + ' stops this view, including earlier retries and queued writes', async t => {
    let first = true, conflict = false;
    const s = surface(t, { request: body => {
      if (body.action === 'submit' && first) { first = false; return { ok: false, code: 'widget_unavailable' }; }
      if (trigger === 'conflict' && body.action === 'state') {
        conflict = true; return { ok: false, code: 'widget_state_conflict' };
      }
      if (!first && (body.action !== 'read' || conflict)) return { ok: false, code: 'secure_files_unsupported' };
    } });
    const time = clock(); time.attach(s.w);
    const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
    const frame = viewer.node.querySelector('iframe'), posted = [];
    frame.contentWindow.postMessage = value => posted.push(value);
    const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
    const send = id => s.emit(viewer, 'submit', { requestId: id, data: { id }, summary: id });
    send('first'); await s.settled(); assert.equal(retry.hidden, false);
    if (trigger === 'sync') time.advance(3000);
    else if (trigger === 'retry') retry.click();
    else {
      if (trigger === 'conflict') s.emit(viewer, 'state-update', { requestId: 'save', patch: { n: 1 } });
      else send('second');
      send('queued');
    }
    await s.settled();
    const notice = viewer.node.querySelector('.html-artifact-notice');
    assert.equal(notice.hidden, false); assert.match(notice.textContent, /Windows x64.*NTFS/);
    assert.doesNotMatch(notice.textContent, /重试/); assert.equal(retry.hidden, true);
    assert.equal(posted.filter(row => row.action === 'storage-unsupported').length, 1);
    retry.click(); send('later'); s.emit(viewer, 'state-set', { requestId: 'later-save', value: {} });
    for (let i = 0; i < 4; i++) { time.advance(3000); await s.settled(); }
    const expected = trigger === 'conflict' ? ['state', 'read'] : [trigger === 'sync' ? 'sync' : 'submit'];
    assert.deepEqual(s.requests.map(row => row.body.action || 'html-read'), ['read', 'html-read', 'sync', 'submit', ...expected]);
    if (trigger === 'retry') assert.deepEqual(s.requests[3].body, s.requests[4].body);
    const refused = posted.filter(row => row.action === 'response' && row.requestId !== 'first');
    assert.equal(refused.length, ['submit', 'conflict'].includes(trigger) ? 4 : 2);
    assert.ok(refused.every(row => !row.ok && row.code === 'secure_files_unsupported'));
    assert.equal(viewer.node.querySelector('iframe'), frame);
  });
}

test('the storage restriction and the unresolved receipt both use the UI language', async t => {
  const s = surface(t, { language: 'en', request: body => body.action === 'submit'
    ? { ok: false, code: 'secure_files_unsupported', submissionUnknown: true } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  s.emit(viewer, 'submit', { requestId: 'lost-en', data: { n: 1 }, summary: 'Review' }); await s.settled();
  assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /cannot save widgets/);
  const panel = viewer.node.querySelector('.html-widget-submissions');
  assert.match(panel.querySelector('p').textContent, /unconfirmed/i);
  assert.match(panel.querySelector('summary').textContent, /Review.*Pending/i);
  assert.doesNotMatch(panel.textContent, /待确认/);
});

test('failed receipt persistence shows both the storage restriction and a pending submission without another dispatch', async t => {
  const s = surface(t, { request: body => body.action === 'submit'
    ? { ok: false, code: 'secure_files_unsupported', submissionUnknown: true } : null });
  const time = clock(); time.attach(s.w);
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready'); await s.settled();
  const posted = [], item = { requestId: 'storage-after-submit', summary: '已发起的任务', data: { choice: 9 } };
  viewer.node.querySelector('iframe').contentWindow.postMessage = value => posted.push(value);
  s.emit(viewer, 'submit', item); await s.settled();
  assert.equal(posted.find(row => row.action === 'response').code, 'widget_submission_unknown');
  assert.equal(posted.filter(row => row.action === 'storage-unsupported').length, 1);
  assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /Windows x64.*NTFS/);
  assert.match(viewer.node.querySelector('.html-widget-submissions').textContent, /待确认.*已发起的任务/);
  assert.equal([...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送').hidden, true);
  s.emit(viewer, 'submit', item); await s.settled();
  assert.equal(posted.at(-1).code, 'widget_submission_unknown');
  time.advance(6000); await s.settled();
  assert.deepEqual(s.requests.map(row => row.body.action || 'html-read'), ['read', 'html-read', 'sync', 'submit']);
});

for (const outcome of ['network', 'rejected', 'retry-queued', 'retry-failed']) {
  test('a storage restriction after a lost response preserves only unresolved submissions: ' + outcome, async t => {
    let attempts = 0, finish;
    const s = surface(t, { request: body => {
      if (body.action === 'sync' && attempts) return { ok: false, code: 'secure_files_unsupported' };
      if (body.action !== 'submit') return;
      if (++attempts === 1) return outcome === 'rejected' ? { ok: false, code: 'widget_busy' } : { ok: false, network: true };
      return new Promise(resolve => { finish = resolve; });
    } });
    const time = clock(); time.attach(s.w);
    const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready'); await s.settled();
    const posted = [], item = { requestId: 'pending-by-id', summary: '等待核对', data: { n: 7 } };
    viewer.node.querySelector('iframe').contentWindow.postMessage = value => posted.push(value);
    const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
    const receipts = viewer.node.querySelector('.html-widget-submissions');
    s.emit(viewer, 'submit', item); await s.settled();
    assert.equal(retry.hidden, false);
    if (outcome.startsWith('retry-')) { retry.click(); await s.settled(); }
    time.advance(3000); await s.settled();
    assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /Windows x64.*NTFS/);
    assert.equal(retry.hidden, true);
    if (outcome !== 'rejected') assert.match(receipts.textContent, /待确认.*等待核对/);
    if (finish) {
      const sent = s.requests.filter(row => row.body.action === 'submit');
      assert.deepEqual(sent[0].body, sent[1].body);
      finish(outcome === 'retry-queued' ? { ok: true, receipt: { status: 'queued', requestId: item.requestId } }
        : { ok: false, network: true });
      await s.settled();
    }
    const unknown = outcome === 'network' || outcome === 'retry-failed';
    assert.equal(receipts.querySelectorAll('details').length, unknown ? 1 : 0);
    s.emit(viewer, 'submit', item); await s.settled();
    assert.equal(posted.at(-1).code, unknown ? 'widget_submission_unknown' : 'secure_files_unsupported');
    assert.equal(attempts, outcome.startsWith('retry-') ? 2 : 1);
  });
}

for (const outcome of ['queued', 'unknown', 'network']) {
  test('unsupported sync preserves a late ' + outcome + ' receipt without resending', async t => {
    let finish;
    const s = surface(t, { request: body => {
      if (body.action === 'submit') return new Promise(resolve => { finish = resolve; });
      if (body.action === 'sync' && finish) return { ok: false, code: 'secure_files_unsupported' };
    } });
    const time = clock(); time.attach(s.w);
    const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready'); await s.settled();
    const posted = [], item = { requestId: 'awaiting-receipt-1', summary: '保留结果', data: { n: 3 } };
    viewer.node.querySelector('iframe').contentWindow.postMessage = value => posted.push(value);
    s.emit(viewer, 'submit', item); await s.settled(); time.advance(3000); await s.settled();
    finish(outcome === 'unknown' ? { ok: false, code: 'widget_submission_unknown' }
      : outcome === 'network' ? { ok: false, network: true, aborted: true }
      : { ok: true, receipt: { requestId: item.requestId, status: outcome } });
    await s.settled();
    const reply = posted.find(row => row.action === 'response');
    assert.equal(reply.ok, outcome === 'queued');
    if (outcome !== 'queued') {
      assert.equal(reply.code, 'widget_submission_unknown');
      assert.match(viewer.node.querySelector('.html-widget-submissions').textContent, /待确认.*保留结果/);
      s.emit(viewer, 'submit', item); await s.settled();
      assert.equal(posted.at(-1).code, 'widget_submission_unknown');
    } else assert.equal(reply.receipt.status, 'queued');
    assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /Windows x64.*NTFS/);
    assert.equal(s.requests.filter(row => row.body.action === 'submit').length, 1);
  });
}

test('only the current view stops on an explicit unsupported response and a fresh load rechecks storage', async t => {
  const s = surface(t), requests = [], posted = [], notices = [];
  let finish, failure;
  const controller = s.w.createHtmlWidgetController({ reference: reference(), scope: { conversationId: 'storage' },
    document: s.d, isCurrent: () => true, post: row => posted.push(row),
    report: text => { notices.push(text); return () => notices.pop(); },
    request: async body => {
      requests.push(body.action);
      if (body.action === 'sync' && failure === 'hold') return new Promise(resolve => { finish = resolve; });
      if (body.action === 'sync' && failure) return { ok: false, code: failure };
      return s.w.JSON.parse(JSON.stringify({ ok: true, state: { state: {}, revision: 0 },
        widget: { id: reference().widgetId, latest: reference(), versions: [reference()] } }));
    } });
  t.after(() => controller.dispose());
  await controller.hydrate(reference()); controller.setReady(true);
  failure = 'hold'; controller.setVisible(true); await s.settled();
  await controller.hydrate(reference()); controller.setReady(true);
  finish({ ok: false, code: 'secure_files_unsupported' }); await s.settled();
  failure = 'widget_unavailable'; await controller.sync();
  assert.equal(notices.length, 0);
  failure = 'secure_files_unsupported'; await controller.sync();
  assert.equal(notices.length, 1);
  controller.setVisible(false); controller.setVisible(true); await controller.sync();
  assert.deepEqual(requests, ['read', 'sync', 'read', 'sync', 'sync']);
  assert.equal(posted.filter(row => row.action === 'storage-unsupported').length, 1);
  failure = null; await controller.hydrate(reference()); controller.setReady(true); await controller.sync();
  assert.equal(notices.length, 0); assert.deepEqual(requests.slice(5), ['read', 'sync']);
});

test('host rejects forged source/origin/nonce and excessive widget payload before HTTP', async t => {
  const s = surface(t), viewer = s.create(); await s.settled(); s.emit(viewer, 'ready'); const before = s.requests.length;
  s.emit(viewer, 'state-set', { requestId: 'forged', value: { bad: true } }, { source: null });
  s.emit(viewer, 'state-set', { requestId: 'forged', value: { bad: true } }, { origin: 'http://fixture.invalid' });
  s.emit(viewer, 'state-set', { requestId: 'forged', nonce: 'wrong', value: { bad: true } });
  s.emit(viewer, 'state-set', { requestId: 'forged', value: { bad: 'x'.repeat(65537) } });
  await s.settled(); assert.equal(s.requests.length, before);
});

test('multi-view state is immediately shared within scope and leaves other scopes and iframe documents unchanged', async t => {
  const s = surface(t), a = s.create(), b = s.create(), c = s.create(reference(), { conversationId: 'fixture-C' });
  await s.settled(); for (const viewer of [a, b, c]) s.emit(viewer, 'ready');
  const bFrame = b.node.querySelector('iframe'), srcdoc = bFrame.srcdoc, shared = [], other = [];
  bFrame.contentWindow.postMessage = value => shared.push(value); c.node.querySelector('iframe').contentWindow.postMessage = value => other.push(value);
  s.emit(a, 'state-update', { requestId: 'share', patch: { shared: true } }); await s.settled();
  assert.equal(shared.filter(row => row.action === 'snapshot').at(-1).state.state.shared, true);
  assert.equal(other.some(row => row.action === 'snapshot' && row.state.state.shared), false); assert.equal(bFrame.srcdoc, srcdoc);
});

test('CAS conflict refreshes state and rejects original update without replay', async t => {
  let readCount = 0;
  const s = surface(t, { request: body => {
    if (body.action === 'state') return { ok: false, code: 'widget_state_conflict' };
    if (body.action === 'read' && ++readCount > 1) return { ok: true,
      widget: { id: reference().widgetId, title: 'fixture', latest: reference(), versions: [reference()] },
      state: { state: { remote: 5 }, revision: 8 }, commands: [] };
  } }), viewer = s.create();
  await s.settled(); s.emit(viewer, 'ready'); const sent = []; viewer.node.querySelector('iframe').contentWindow.postMessage = value => sent.push(value);
  s.emit(viewer, 'state-update', { requestId: 'conflict', patch: { local: 7 } }); await s.settled();
  assert.equal(s.requests.filter(row => row.body.action === 'state').length, 1);
  const response = sent.find(row => row.action === 'response'); assert.equal(response.ok, false);
  assert.equal(response.code, 'widget_state_conflict');
  assert.equal(response.state.revision, 8); assert.equal(response.state.state.remote, 5);
  assert.match(viewer.node.querySelector('.html-artifact-notice').textContent, /另一视图/);
});

test('host retry resends only explicit action with original submission data and requestId', async t => {
  let attempts = 0;
  const s = surface(t, { request: body => body.action === 'submit' && ++attempts === 1 ? { ok: false, network: true } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  s.emit(viewer, 'submit', { requestId: 'stable-id', summary: 'Confirm choices', data: { choice: 3 } }); await s.settled();
  const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
  assert.equal(retry.hidden, false); assert.equal(attempts, 1); retry.click(); await s.settled();
  const sent = s.requests.filter(row => row.body.action === 'submit'); assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].body, sent[1].body); assert.equal(retry.hidden, true);
});

test('host retry success settles the iframe request and a later identical submit uses a new identity', async t => {
  let attempts = 0;
  const s = surface(t, { request: body => body.action === 'submit' && ++attempts === 1 ? { ok: false, network: true } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const posted = []; viewer.node.querySelector('iframe').contentWindow.postMessage = value => posted.push(value);
  s.emit(viewer, 'submit', { requestId: 'stable-id', summary: 'Confirm choices', data: { choice: 3 } }); await s.settled();
  const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
  retry.click(); await s.settled();
  assert.equal(retry.hidden, true);
  assert.equal(posted.some(row => row.action === 'settled' && row.requestId === 'stable-id' && row.ok === true), true);
  s.emit(viewer, 'submit', { requestId: 'fresh-id', summary: 'Confirm choices', data: { choice: 3 } }); await s.settled();
  const submits = s.requests.filter(row => row.body.action === 'submit');
  assert.equal(submits.length, 3); assert.equal(submits[2].body.requestId, 'fresh-id');
  assert.equal(posted.filter(row => row.action === 'settled' && row.requestId === 'fresh-id' && row.ok === true).length, 1);
});

test('viewer update follows latest, history menu stays pinned, and return-latest retains the iframe', async t => {
  const s = surface(t), viewer = s.create(); await s.settled(); s.emit(viewer, 'ready'); const frame = viewer.node.querySelector('iframe');
  frame.contentWindow.postMessage = value => {
    if (value.action === 'capture-scroll') s.emit(viewer, 'scroll', { requestId: value.requestId, scroll: { top: 117, left: 0 } });
  };
  s.refs.push(reference(2)); await viewer.update(reference(2)); await s.settled();
  assert.equal(viewer.node.dataset.artifactId, reference(2).id); assert.equal(viewer.node.querySelector('iframe'), frame);
  assert.match(frame.srcdoc, /"top":117/); s.emit(viewer, 'ready'); viewer.node.querySelector('.html-widget-bar button').click();
  const menu = [...s.d.querySelectorAll('[role="menuitem"]')].find(node => node.textContent.includes('v1')); assert.ok(menu); menu.click();
  await new Promise(resolve => setTimeout(resolve, 300)); await s.settled(); s.emit(viewer, 'ready');
  assert.equal(viewer.node.dataset.artifactId, reference().id);
  s.refs.push(reference(3, 'new-schema')); await viewer.update(reference(3, 'new-schema'));
  assert.equal(viewer.node.dataset.artifactId, reference().id);
  const before = s.requests.length; s.emit(viewer, 'state-update', { requestId: 'history', patch: { bad: true } }); await s.settled();
  assert.equal(s.requests.length, before);
  const latest = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '返回最新'); assert.equal(latest.hidden, false); latest.click();
  await new Promise(resolve => setTimeout(resolve, 300)); await s.settled();
  assert.equal(viewer.node.dataset.artifactId, reference(3).id); assert.equal(viewer.node.querySelector('iframe'), frame);
});

test('late hydration cannot start a disposed widget', async t => {
  let resolve; const s = surface(t, { request: () => new Promise(done => { resolve = done; }) }), viewer = s.create();
  await s.settled(); viewer.dispose();
  resolve({ ok: true, widget: { id: reference().widgetId, title: 'fixture', latest: reference(), versions: [reference()] },
    state: { state: {}, revision: 0 }, commands: [] });
  await s.settled(); assert.equal(viewer.node.querySelector('iframe'), null); assert.equal(s.requests.length, 1);
});

test('reopen positions the retained viewer without reread, new iframe, or state requests', async t => {
  const s = surface(t), viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe'), srcdoc = frame.srcdoc; let calls = 0;
  viewer.node.scrollIntoView = () => { calls++; }; const before = s.requests.length;
  assert.equal(viewer.reopen(), true); await s.settled();
  assert.equal(calls, 1); assert.equal(s.requests.length, before);
  assert.equal(frame.srcdoc, srcdoc); assert.equal(viewer.node.querySelector('iframe'), frame);
  viewer.dispose(); assert.equal(viewer.reopen(), false);
});

test('panel borrows nodes, restores on pane close, and owner removal tears down the borrowed frame', async t => {
  const s = surface(t), pane = s.w.initRightPane();
  // This shim proves host lifecycle only; native atomic move/realm persistence
  // is checked by PI_GUI_WIDGET_UI in real Chromium.
  atomicMoveShim(s.w);
  s.w.configureSecondaryPane(pane, { getScope: () => 'fixture-A' });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe');
  const inlineNodes = [...viewer.node.children], bar = viewer.node.querySelector('.html-widget-bar');
  const versionButton = bar.querySelector('[aria-haspopup="menu"]');
  const acknowledge = () => { frame.contentWindow.postMessage = value => {
    if (value.type !== 'presentation') return;
    s.w.dispatchEvent(new s.w.MessageEvent('message', { source: frame.contentWindow, origin: 'null',
      data: { schemaVersion: 1, type: 'presentation-ready', id: viewer.node.dataset.artifactId,
        nonce: value.nonce, sequence: value.sequence, expanded: value.expanded } }));
  }; };
  acknowledge(); viewer.node.querySelector('.html-widget-panel-toggle').click(); await s.settled();
  assert.equal(s.d.querySelector('.html-widget-panel iframe'), frame); assert.equal(viewer.node.isConnected, true);
  assert.equal(viewer.node.querySelector('iframe'), null); assert.equal(viewer.node.dataset.panel, 'true');
  const host = s.d.querySelector('.html-widget-surface');
  assert.equal(host.querySelector('.rp-head .html-widget-bar'), bar);
  assert.equal(host.querySelector('.rp-head-title'), null);
  assert.equal(host.querySelectorAll('.html-widget-title').length, 1);
  assert.equal(host.querySelector('.html-widget-panel .html-widget-bar'), null);
  assert.equal(host.querySelector('.rp-head [aria-haspopup="menu"]'), versionButton);
  acknowledge(); pane.close(); await s.settled();
  assert.equal(viewer.node.querySelector('iframe'), frame); assert.equal(viewer.node.dataset.panel, undefined);
  assert.deepEqual([...viewer.node.children], inlineNodes);
  assert.equal(pane.isOpen(), false, 'hiding the pane must not reopen the launcher');
  const toggle = viewer.node.querySelector('.html-widget-panel-toggle');
  const open = async () => { acknowledge(); toggle.click(); await s.settled(); assert.ok(s.d.querySelector('.html-widget-panel iframe')); };
  await open();
  s.d.querySelector('.html-widget-surface [aria-label="返回消息中的组件"]').click(); await s.settled();
  assert.equal(pane.isOpen(), false); assert.equal(s.d.activeElement, toggle);
  const previous = s.w.openSecondarySurface('previous', () => {});
  const other = s.w.openSecondarySurface('other', () => {});
  previous.activate(); await open(); pane.setMaximized(true);
  viewer.node.querySelector('.html-widget-return').click(); await s.settled();
  assert.ok(previous.isVisible(), 'return restores the exact prior tool, not its neighbor');
  assert.equal(pane.isMaximized(), false);
  await open(); other.activate(); await s.settled();
  assert.ok(other.isVisible(), 'switching tools while borrowing must not steal selection');
  assert.equal(viewer.node.querySelector('iframe'), frame);
  pane.close(); await open();
  viewer.node.querySelector('.html-widget-return').click(); await s.settled();
  assert.equal(pane.isOpen(), false); assert.ok(other.isCurrent());
  s.w.showSecondaryPane(); assert.ok(other.isVisible());
  const launcher = s.w.newSecondaryLauncher({ focus: false });
  await open(); viewer.node.querySelector('.html-widget-return').click(); await s.settled();
  assert.ok(launcher.isVisible(), 'a temporary presentation never consumes an explicit Launcher tab');
  pane.close();
  acknowledge(); viewer.node.querySelector('.html-widget-panel-toggle').click(); await s.settled();
  assert.equal(s.d.querySelector('.html-widget-panel iframe'), frame);
  viewer.node.remove(); viewer.dispose(); await s.settled(); assert.equal(s.d.querySelector('.html-widget-panel iframe'), null);
  assert.equal(pane.isOpen(), false);
  s.w.configureSecondaryPane(null);
});

test('only the latest requested widget borrows the workspace, including out-of-order frame acknowledgements', async t => {
  const s = surface(t), pane = s.w.initRightPane();
  atomicMoveShim(s.w);
  let scope = 'A';
  s.w.configureSecondaryPane(pane, { getScope: () => scope });
  const create = id => {
    const wrapper = s.d.createElement('div'), node = s.d.createElement('div');
    wrapper.dataset.state = 'ready'; wrapper.append(node); s.d.body.append(wrapper);
    let ready;
    const panel = s.w.createHtmlWidgetPanel({ document: s.d, id, title: id, wrapper, nodes: [node],
      isCurrent: () => true, present: expanded => !expanded || new Promise(done => { ready = done; }),
      report: text => assert.fail(text) });
    t.after(() => panel.dispose());
    return { panel, wrapper, node, ack: () => ready(true) };
  };
  const a = create('a'), b = create('b');
  const first = a.panel.open(), last = b.panel.open();
  b.ack(); assert.equal(await last, true); a.ack(); assert.equal(await first, false);
  await s.settled(); assert.ok(a.wrapper.contains(a.node)); assert.ok(b.panel.isOpen());
  scope = 'B'; s.w.syncSecondaryScope({ type: 'pi-gui:session-switch' }); await s.settled();
  assert.ok(b.wrapper.contains(b.node)); assert.equal(pane.isOpen(), false);
  assert.equal(s.w.secondaryTabs().length, 0);
  s.w.configureSecondaryPane(null);
});

test('a pending panel cannot follow a retained Classic frame into another workspace or undo a newer pane action', async t => {
  const s = surface(t), pane = s.w.initRightPane();
  atomicMoveShim(s.w);
  let scope = 'classic-A', identity = 'owner-A';
  s.w.configureSecondaryPane(pane, { getScope: () => scope, getIdentity: () => identity });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe'), requests = [];
  const respond = msg => s.w.dispatchEvent(new s.w.MessageEvent('message', {
    source: frame.contentWindow, origin: 'null', data: { schemaVersion: 1, type: 'presentation-ready',
      id: viewer.node.dataset.artifactId, nonce: msg.nonce, sequence: msg.sequence, expanded: msg.expanded },
  }));
  frame.contentWindow.postMessage = msg => {
    if (msg.type !== 'presentation') return;
    requests.push(msg); if (!msg.expanded) respond(msg);
  };
  async function interrupt(action, expected) {
    const count = requests.length;
    viewer.node.querySelector('.html-widget-panel-toggle').click(); await s.settled();
    const prepare = requests[count]; assert.equal(prepare.expanded, true);
    action(); respond(prepare); await s.settled();
    assert.equal(viewer.node.querySelector('iframe'), frame, 'the retained inline owner still has its original frame');
    assert.equal(s.d.querySelector('.html-widget-surface'), null);
    assert.equal(requests.length, count + 2); assert.equal(requests[count + 1].expanded, false);
    assert.equal(pane.isOpen() ? pane.surface() : null, expected);
  }
  const selectTool = () => s.w.openSecondarySurface('specs', () => {});
  await interrupt(selectTool, 'specs');
  await interrupt(() => pane.close(), null);
  await interrupt(() => { scope = 'runtime-B'; s.w.syncSecondaryScope({ type: 'pi-gui:session-switch' }); }, null);
  await interrupt(() => { scope = 'runtime-C'; s.w.syncSecondaryScope({ type: 'pi-gui:session-switch' }); selectTool(); }, 'specs');
  pane.close();
  await interrupt(() => { identity = 'new-owner-before-event'; }, null);
  await interrupt(() => { s.d.dispatchEvent(new s.w.CustomEvent('pi-gui:workspace-view', { detail: { view: 'settings' } })); }, null);
  await interrupt(() => { selectTool(); pane.close(); }, null);
  s.w.configureSecondaryPane(null);
});

test('overlapping fullscreen and panel changes finish each restore before preparing the next view', async t => {
  const s = surface(t), pane = s.w.initRightPane();
  atomicMoveShim(s.w);
  s.w.configureSecondaryPane(pane, { getScope: () => 'fixture-A' });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe'), requests = [];
  const connect = () => { frame.contentWindow.postMessage = value => {
    if (value.type === 'presentation') requests.push(value);
  }; };
  const acknowledge = value => s.w.dispatchEvent(new s.w.MessageEvent('message', {
    source: frame.contentWindow, origin: 'null', data: { schemaVersion: 1, type: 'presentation-ready',
      id: viewer.node.dataset.artifactId, nonce: value.nonce, sequence: value.sequence, expanded: value.expanded },
  }));
  connect();
  const expand = viewer.node.querySelector('.html-artifact-expand');
  expand.click(); await s.settled(); acknowledge(requests[0]); await s.settled();
  assert.equal(viewer.node.querySelector('.html-artifact-surface').open, true);
  viewer.node.querySelector('[aria-label="关闭全屏"]').click();
  viewer.node.querySelector('.html-widget-panel-toggle').click(); await s.settled();
  assert.equal(requests.length, 2, 'panel preparation waits for the pending fullscreen restore ACK');
  assert.equal(requests[1].expanded, false); assert.equal(requests[1].layer, undefined);
  assert.equal(s.d.querySelector('.html-widget-panel iframe'), null);
  acknowledge(requests[1]); await s.settled();
  assert.equal(requests.length, 3); assert.equal(requests[2].layer, 'panel');
  assert.equal(requests[2].expanded, true); acknowledge(requests[2]); await s.settled();
  assert.equal(s.d.querySelector('.html-widget-panel iframe'), frame);
  assert.equal(expand.disabled, false); assert.equal(expand.getAttribute('aria-busy'), 'false');
  // Reverse direction: clicking fullscreen while panel restore is awaiting ACK
  // must not cancel that restore or prepare fullscreen in the clamped layout.
  s.d.querySelector('.html-widget-surface .rp-head [aria-label="返回消息中的组件"]').click();
  connect(); expand.click(); await s.settled();
  assert.equal(requests.length, 4); assert.equal(requests[3].layer, 'panel');
  assert.equal(requests[3].expanded, false); acknowledge(requests[3]); await s.settled();
  assert.equal(requests.length, 5); assert.equal(requests[4].expanded, true);
  acknowledge(requests[4]); await s.settled();
  assert.equal(viewer.node.querySelector('.html-artifact-surface').open, true);
  assert.equal(expand.disabled, false); assert.equal(viewer.node.querySelector('.html-artifact-notice').hidden, true);
  viewer.dispose(); s.w.configureSecondaryPane(null);
});

test('source replacement invalidates old fullscreen restore without resetting retained geometry', async t => {
  const s = surface(t), time = clock(); time.attach(s.w);
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe'), sent = [];
  const dispatch = (request, type, fields) => s.w.dispatchEvent(new s.w.MessageEvent('message', {
    source: frame.contentWindow, origin: 'null', data: { schemaVersion: 1, type, id: request.id, nonce: request.nonce, ...fields },
  }));
  const endpoint = () => { frame.contentWindow.postMessage = value => {
    if (value.type === 'presentation') sent.push(value);
    if (value.action === 'capture-scroll') s.emit(viewer, 'scroll', { requestId: value.requestId, scroll: { top: 120, left: 0 } });
  }; };
  const nonce = () => frame.srcdoc.match(/"nonce":"([a-f0-9]+)"/)[1];
  const initial = { id: reference().id, nonce: nonce() }; endpoint();
  dispatch(initial, 'resize', { height: 600, naturalHeight: 600, naturalWidth: 728, capped: false, feedback: false });
  time.advance(20); assert.equal(frame.style.height, '600px');
  const expand = viewer.node.querySelector('.html-artifact-expand');
  expand.click(); await s.settled();
  dispatch(sent[0], 'presentation-ready', { expanded: true, sequence: sent[0].sequence }); await s.settled();
  assert.equal(viewer.node.querySelector('.html-artifact-surface').open, true);
  viewer.node.querySelector('[aria-label="关闭全屏"]').click();
  const oldRestore = sent.at(-1); assert.equal(oldRestore.expanded, false);
  s.refs.push(reference(2)); await viewer.update(reference(2)); await s.settled(); endpoint(); s.emit(viewer, 'ready');
  assert.equal(viewer.node.querySelector('iframe'), frame); assert.notEqual(nonce(), initial.nonce);
  assert.equal(frame.style.height, '600px', 'document replacement keeps the last accepted geometry');
  assert.equal(expand.disabled, false, 'old restore failure cannot disable the ready new document');
  dispatch(oldRestore, 'presentation-ready', { expanded: false, sequence: oldRestore.sequence }); await s.settled();
  assert.equal(expand.disabled, false);
  expand.click(); await s.settled(); const current = sent.at(-1);
  assert.equal(current.id, reference(2).id); assert.equal(current.expanded, true);
  dispatch(current, 'presentation-ready', { expanded: true, sequence: current.sequence }); await s.settled();
  assert.equal(viewer.node.querySelector('.html-artifact-surface').open, true);
});

test('source replacement cancels old scheduled resize and accepts the same dimensions in the new document', async t => {
  const s = surface(t), time = clock(); time.attach(s.w);
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const frame = viewer.node.querySelector('iframe');
  const resize = height => s.w.dispatchEvent(new s.w.MessageEvent('message', { source: frame.contentWindow, origin: 'null',
    data: { schemaVersion: 1, type: 'resize', id: viewer.node.dataset.artifactId,
      nonce: frame.srcdoc.match(/"nonce":"([a-f0-9]+)"/)[1], height, naturalHeight: height, naturalWidth: 728, capped: false, feedback: false },
  }));
  frame.contentWindow.postMessage = value => {
    if (value.action === 'capture-scroll') s.emit(viewer, 'scroll', { requestId: value.requestId, scroll: { top: 0, left: 0 } });
  };
  resize(600); time.advance(20); assert.equal(frame.style.height, '600px');
  resize(700);
  s.refs.push(reference(2)); await viewer.update(reference(2)); await s.settled(); s.emit(viewer, 'ready');
  assert.equal(frame.style.height, '600px', 'no initial-height flash on an existing iframe');
  time.advance(150); assert.equal(frame.style.height, '600px', 'old document cannot commit its queued measurement');
  resize(600); time.advance(150); assert.equal(frame.style.height, '600px');
  resize(480); time.advance(150); assert.equal(frame.style.height, '480px');
});

test('durable unknown and queued receipts show summaries, reveal data only on expansion, and allow a fresh request', async t => {
  const pending = [
    { requestId: 'prior-unknown', artifactId: reference().id, summary: '之前的未知提交', status: 'unknown', data: { preserved: 'unknown-data' } },
    { requestId: 'prior-queued', artifactId: reference().id, summary: '仍在排队的提交', status: 'queued', data: { preserved: 'queued-data' } },
  ];
  const s = surface(t, { request: body => body.action === 'read' ? { ok: true,
    widget: { id: reference().widgetId, title: 'fixture', latest: reference(), versions: [reference()] },
    state: { state: {}, revision: 0 }, commands: [], pendingSubmissions: pending } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const node = viewer.node.querySelector('.html-widget-submissions');
  assert.match(node.textContent, /上次提交的接收状态待确认，数据已保留。/);
  assert.match(node.textContent, /之前的未知提交/); assert.match(node.textContent, /仍在排队的提交/);
  assert.equal(node.querySelector('pre'), null); assert.doesNotMatch(node.textContent, /unknown-data/);
  const details = node.querySelector('details'); details.open = true; details.dispatchEvent(new s.w.Event('toggle'));
  assert.match(node.querySelector('pre').textContent, /unknown-data/);
  details.open = false; details.dispatchEvent(new s.w.Event('toggle')); assert.equal(node.querySelector('pre'), null);
  s.emit(viewer, 'submit', { requestId: 'prior-unknown', summary: '之前的未知提交', data: { preserved: 'unknown-data' } }); await s.settled();
  assert.equal(s.requests.some(row => row.body.action === 'submit'), false, 'unknown identity never redispatches');
  s.emit(viewer, 'submit', { requestId: 'fresh-request', summary: '新请求', data: { choice: 3 } }); await s.settled();
  assert.equal(s.requests.filter(row => row.body.action === 'submit').length, 1);
});

test('unknown submit response disables endless retries and keeps its captured payload in expandable details', async t => {
  const s = surface(t, { request: body => body.action === 'submit' ? { ok: false, code: 'widget_submission_unknown' } : null });
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  s.emit(viewer, 'submit', { requestId: 'uncertain-request', summary: '不能重复的任务', data: { retained: true } }); await s.settled();
  const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
  assert.equal(retry.hidden, true); assert.match(viewer.node.querySelector('.html-widget-submissions').textContent, /不能重复的任务/);
  s.emit(viewer, 'submit', { requestId: 'uncertain-request', summary: '不能重复的任务', data: { retained: true } }); await s.settled();
  assert.equal(s.requests.filter(row => row.body.action === 'submit').length, 1);
});

test('a lost response and explicit retry leave one recoverable notice, then only the authoritative receipt', async t => {
  let attempts = 0, pending = [];
  const item = { requestId: 'lost-receipt-001', summary: '保存选择', data: { choice: 3 } };
  const s = surface(t, { request: (body, state) => {
    if (body.action === 'submit') return ++attempts === 1 ? { ok: false, network: true }
      : { ok: false, code: 'widget_submission_unknown' };
    if (body.action === 'state') return { ok: false, code: 'widget_state_quota' };
    return { ok: true, state, widget: { id: reference().widgetId, latest: reference(), versions: [reference()] },
      pendingSubmissions: pending, commands: [] };
  } });
  const time = clock(); s.w.setTimeout = time.view.setTimeout; s.w.clearTimeout = time.view.clearTimeout;
  const viewer = s.create(); await s.settled(); s.emit(viewer, 'ready');
  const notice = viewer.node.querySelector('.html-artifact-notice');
  const receipts = viewer.node.querySelector('.html-widget-submissions');
  const retry = [...viewer.node.querySelectorAll('button')].find(button => button.textContent === '重试发送');
  s.emit(viewer, 'submit', item); await s.settled(); assert.equal(retry.hidden, false);
  retry.click(); await s.settled(); assert.equal(retry.hidden, true);
  assert.equal(receipts.querySelector('p').hidden, false); assert.equal(notice.hidden, true);
  pending = [{ ...item, artifactId: reference().id, status: 'queued' }];
  time.advance(3000); await s.settled(); assert.match(receipts.querySelector('summary').textContent, /排队中/);
  assert.equal(receipts.querySelector('p').hidden, true);
  s.emit(viewer, 'state-update', { requestId: 'save-after-queue', patch: { x: 1 } }); await s.settled();
  pending = []; time.advance(3000); await s.settled();
  assert.equal(receipts.hidden, true); assert.equal(attempts, 2);
  assert.equal(notice.hidden, false); assert.match(notice.textContent, /上限/);
});

test('a sync overlapping submit cannot show a provisional unknown before or after a queued receipt', async t => {
  const s = surface(t), notices = [], replies = [];
  const wire = value => s.w.JSON.parse(JSON.stringify(value));
  const row = { requestId: 'busy-submission-01', summary: '选择计划', data: { choice: 3 }, artifactId: reference().id };
  let finishSubmit, finishSync, holdSync = false, status = null, revision = 0;
  const controller = s.w.createHtmlWidgetController({ reference: reference(), scope: { conversationId: 'busy' },
    document: s.d, isCurrent: () => true, post: value => replies.push(value),
    onPendingSubmissions: values => notices.push(values.map(item => item.status).join()),
    request: async body => {
      if (body.action === 'submit') return new Promise(resolve => { finishSubmit = resolve; });
      const result = wire({ ok: true, state: { state: {}, revision }, commands: [],
        widget: { id: reference().widgetId, latest: reference(), versions: [reference()] },
        pendingSubmissions: status ? [{ ...row, status }] : [] });
      if (holdSync) await new Promise(resolve => { finishSync = resolve; });
      return result;
    },
  });
  t.after(() => controller.dispose()); await controller.hydrate(reference());
  controller.setReady(true); controller.setVisible(true); await s.settled();
  controller.handle(wire({ schemaVersion: 1, type: 'widget', id: row.artifactId, nonce: 'abc', action: 'submit',
    requestId: row.requestId, summary: row.summary, data: row.data }));
  await s.settled(); status = 'unknown'; revision++; await controller.sync();
  assert.equal(replies.at(-1).state.revision, 1, 'state sync remains live during submission');
  holdSync = true; const late = controller.sync();
  finishSubmit({ ok: true, receipt: { status: 'queued', requestId: row.requestId } }); await s.settled();
  assert.equal(replies.at(-1).receipt.status, 'queued');
  finishSync(); await late; assert.equal(notices.includes('unknown'), false);
  holdSync = false; status = 'queued'; await controller.sync(); assert.equal(notices.at(-1), 'queued');
  status = 'unknown'; await controller.sync(); assert.equal(notices.at(-1), 'unknown', 'fresh recovery still authoritative');
});

test('sync removes receipt details after native echo clears the backend pending list', async t => {
  const s = surface(t), notifications = []; let pending = true;
  const controller = s.w.createHtmlWidgetController({ reference: reference(), scope: { conversationId: 'receipt-fixture' },
    document: s.d, isCurrent: () => true, post() {}, onPendingSubmissions: values => notifications.push(values),
    request: async () => s.w.JSON.parse(JSON.stringify({ ok: true,
      widget: { id: reference().widgetId, title: 'fixture', latest: reference(), versions: [reference()] },
      state: { state: {}, revision: 0 }, commands: [], pendingSubmissions: pending ? [
        { requestId: 'pending-native', summary: '等待确认', data: { choice: 3 }, artifactId: reference().id, status: 'queued' },
      ] : [] })),
  });
  t.after(() => controller.dispose()); await controller.hydrate(reference()); controller.setVisible(true); await s.settled();
  assert.equal(notifications.at(-1).length, 1); pending = false; await controller.sync();
  assert.equal(notifications.at(-1).length, 0);
});
}

async function launchWidgetUI() {
  const path = require('node:path'), fs = require('node:fs'), { spawn } = require('node:child_process');
  const h = require('./fixtures/visual-replies-support.cjs');
  const world = h.createWorld(); h.prepareProjects(world);
  const env = { ...h.childEnvironment(world), PI_BIN: h.prepareFakePi(world), PORT: String(await h.freePort()), PI_GUI_WIDGET_UI: '1' };
  console.log('Widget UI evidence: ' + path.join(world, 'evidence'));
  const child = spawn(require('electron'), [__filename, '--user-data-dir=' + path.join(world, 'profile'), '--disable-background-networking'],
    { env, cwd: world, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-8000); });
  const timer = setTimeout(() => child.kill(), 120000);
  try { process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code || 0)); }); }
  finally {
    clearTimeout(timer);
    const file = path.join(world, 'evidence/widget-ui-report.json');
    if (!fs.existsSync(file)) h.saveJson(file, { ok: false, exit: process.exitCode, output });
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    report.exit = process.exitCode; report.endedAt = new Date().toISOString(); h.saveJson(file, report);
    console.log(JSON.stringify({ evidence: file, passed: report.checks?.filter(item => item.pass).length,
      failed: report.checks?.filter(item => !item.pass).length, screenshots: report.shots?.length,
      errors: report.errors, exit: process.exitCode, ...(report.ok ? {} : { output }) }));
    if (!report.ok) process.exitCode = 1;
  }
}

async function observeWidgetUI() {
  const fs = require('node:fs'), path = require('node:path');
  const { app, BrowserWindow } = require('electron');
  const h = require('./fixtures/visual-replies-support.cjs');
  const world = h.validateWorld(process.env.VISUAL_REPLIES_WORLD, process.env.VISUAL_REPLIES_TEMP_ROOT);
  for (const [name, directory] of Object.entries({ home: 'home', appData: 'appdata', userData: 'profile', sessionData: 'profile', temp: 'tmp', logs: 'logs' })) app.setPath(name, path.join(world, directory));
  const report = { layer: 'normal production Electron; injected read/state fixture; no real Pi/model/store proof',
    qualification: { executable: process.execPath, executableSha256: h.digest(process.execPath),
      overrideDistPath: process.env.ELECTRON_OVERRIDE_DIST_PATH || null, versions: process.versions,
      sourceRoot: h.ROOT, priorStartupFailure: path.join(require('node:os').tmpdir(), 'pi-visual-replies-QIqNJP/evidence/widget-ui-report.json'),
      sourceDigests: Object.fromEntries(['html-artifact-viewer.js', 'html-artifact-dialog.js', 'html-artifact-frame.js', 'html-artifact-interactions.js', 'html-artifact.css',
        'html-widget-contract.js', 'html-widget-controller.js', 'html-widget-controls.js', 'html-widget-panel.js', 'html-widget-runtime.js',
        'html-widget-submissions.js', 'ui/secondary-surface.js', 'right-pane.js'].map(name => ['public/' + name, h.digest(path.join(h.ROOT, 'public', name))])) },
    startedAt: new Date().toISOString(),
    checks: [], shots: [], errors: [] };
  const save = () => h.saveJson(path.join(world, 'evidence/widget-ui-report.json'), report);
  let win;
  const read = (fn, ...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const until = async (predicate, name) => { const end = Date.now() + 25000; while (Date.now() < end) { if (await predicate()) return; await h.sleep(60); } throw Error('timeout-' + name); };
  const check = (id, pass, facts) => { report.checks.push({ id, pass: Boolean(pass), facts }); save(); if (!pass) throw Error(id); };
  const frame = () => win.webContents.mainFrame.framesInSubtree.find(item => item.name === 'pi-gui-html-artifact');
  const child = code => frame().executeJavaScript(code);
  const click = async selector => {
    const point = await read(s => { const node = document.querySelector(s); node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, selector);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(point.x), y: Math.round(point.y) });
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await h.sleep(150);
    const hit = await read((s, p) => { const node = document.querySelector(s), target = document.elementFromPoint(p.x, p.y), style = getComputedStyle(node);
      return { pass: node.contains(target), point: p, target: target?.tagName + '.' + target?.className,
        hover: node.closest('.html-artifact')?.matches(':hover'), opacity: style.opacity, pointerEvents: style.pointerEvents,
        rect: node.getBoundingClientRect().toJSON() }; }, selector, point);
    check('pointer-target-' + selector, hit.pass, hit);
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  };
  const shot = async name => {
    await read(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await h.sleep(100); // Capture the composed frame after the existing interaction.
    const file = path.join(world, 'evidence', name + '.png'); fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
    report.shots.push({ file, ...await read(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
      reducedMotion: matchMedia('(prefers-reduced-motion:reduce)').matches })) }); save();
  };
  save(); require(path.join(h.ROOT, 'electron/main.cjs'));
  try {
    await app.whenReady();
    await until(() => { win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:' + process.env.PORT + '/')); return Boolean(win); }, 'window');
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.show(); win.focus(); win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Page.bringToFront');
    await until(() => read(async () => { const { S } = await import('/state.js'); return Boolean(S.legacyOwner?.sessionId && S.thread); }), 'ready');
    const prefs = win.webContents.getLastWebPreferences(); report.runtime = prefs;
    check('normal-sandbox', prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false && !app.commandLine.hasSwitch('no-sandbox'));
    await read(async () => {
      const { S } = await import('/state.js'), { createHtmlArtifactViewer } = await import('/html-artifact-viewer.js');
      // The production startup selects the Runtime draft. Present this isolated
      // Classic fixture through the workspace owner before pointer/pixel checks.
      (await import('/ui/workspace-surface.js')).showChat();
      const html = '<style>body{margin:16px}section{padding:20px;min-height:7000px}h2{font-size:20px}p{margin:12px 0}.author-control{height:44px;background:rebeccapurple;color:white}</style><section><h2>交互组件 · Interactive widget</h2>'
        + '<p>Persisted business state / local DOM stays live</p><p><label>备注 / Draft <input id="draft" value="保留输入"></label></p>'
        + '<p><label>类型 / Type <select id="kind"><option>默认选项 / Default</option><option>第二项</option></select></label></p>'
        + '<p><label>说明 / Notes <textarea id="notes" rows="2" placeholder="输入补充说明 / Notes"></textarea></label></p>'
        + '<p><label><input type="checkbox" checked>确认选择 / Confirm</label> <label><input type="radio" checked name="choice">选项 A</label></p>'
        + '<p><input id="disabled" disabled value="不可编辑 / Disabled"></p>'
        + '<p><button id="save">保存 state</button> <button id="send">发送 Agent</button> <button class="author-control">作者样式 / Custom</button></p><p id="state"></p></section>'
        + '<script>window.identity=Math.random();const render=()=>document.querySelector("#state").textContent=JSON.stringify(pi.state.get());render();pi.state.subscribe(render);'
        + 'document.querySelector("#save").onclick=()=>pi.state.update({choice:7}).catch(()=>{});document.querySelector("#send").onclick=()=>pi.send({choice:7},{summary:"确认选择"}).catch(()=>{});</script>';
      const digest = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(n => n.toString(16).padStart(2, '0')).join('');
      const id = await digest('widget-ui-v1'), widgetId = await digest('widget-ui');
      const reference = { schemaVersion: 1, kind: 'html', id, contentRef: id, widgetId, widgetVersion: 1, stateSchema: '1',
        title: '互动组件 / Long interactive widget title 版本与状态', sessionId: S.legacyOwner.sessionId, messageId: 'widget-ui', toolCallId: 'widget-ui-call',
        height: 320, createdAt: new Date().toISOString(), bytes: new TextEncoder().encode(html).length, digest: await digest(html) };
      let state = { state: { saved: 12 }, revision: 2 }; window.widgetRequests = []; window.widgetRefs = [reference];
      // Register before the production viewer: Window message listeners run in
      // registration order in this client, including capture listeners.
      window.widgetHoldAck = event => {
        if (!window.widgetOverlapArmed || event.source !== window.widgetOriginalFrame.contentWindow
          || event.data?.type !== 'presentation-ready' || event.data.expanded !== false) return;
        event.stopImmediatePropagation();
        document.querySelector('.html-widget-panel-toggle').click();
        window.widgetOverlapFacts = { inline: window.widgetViewer.node.contains(window.widgetOriginalFrame),
          busy: document.querySelector('.html-artifact-expand').getAttribute('aria-busy'),
          panel: Boolean(document.querySelector('.html-widget-panel iframe')), injection: 'pane-click-before-restore-ACK' };
        window.removeEventListener('message', window.widgetHoldAck, true);
        delete window.widgetHoldAck; delete window.widgetOverlapArmed;
        queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', {
          source: event.source, origin: event.origin, data: event.data,
        })));
      };
      window.addEventListener('message', window.widgetHoldAck, true);
      const viewer = createHtmlArtifactViewer(reference, { scope: { conversationId: 'classic-chat', owner: S.legacyOwner },
        fetcher: async id => ({ ok: true, artifact: window.widgetRefs.find(ref => ref.id === id), html }),
        widgetRequest: async body => {
          window.widgetRequests.push(body);
          if (body.action === 'state') { state = { state: body.value || { ...state.state, ...body.patch }, revision: state.revision + 1 }; return { ok: true, state }; }
          if (body.action === 'submit') return { ok: true, receipt: { status: 'accepted', requestId: body.requestId } };
          return { ok: true, widget: { id: widgetId, title: reference.title, latest: window.widgetRefs.at(-1), versions: window.widgetRefs }, state, commands: [] };
        } });
      S.thread.append(viewer.node); (await import('/messages.js')).syncWelcome(); viewer.mount(); window.widgetViewer = viewer;
    });
    await until(() => read(() => window.widgetViewer.node.dataset.state === 'ready'), 'widget-ready');
    await read(() => { window.widgetOriginalFrame = window.widgetViewer.node.querySelector('iframe'); window.widgetViewer.node.scrollIntoView({ block: 'start' }); });
    await child('document.querySelector("#draft").value="kept DOM input";document.querySelector("#save").click()');
    await until(() => child('pi.state.get().choice===7'), 'saved');
    const identity = await child('window.identity');
    const live = async () => ({ identity: await child('window.identity'), input: await child('document.querySelector("#draft").value'),
      scroll: await child('scrollY'), state: await child('pi.state.get()'),
      sameFrame: await read(() => document.querySelector('iframe[name="pi-gui-html-artifact"]') === window.widgetOriginalFrame) });
    const fullscreen = async name => {
      await child('scrollTo({top:120,left:0,behavior:"instant"})');
      await click('.html-artifact-expand');
      await until(() => read(() => Boolean(document.querySelector('.html-artifact-surface[open]'))), 'fullscreen-' + name);
      await click('.html-artifact-surface[open] [aria-label="放大"]');
      check('zoom-' + name, await read(() => document.querySelector('.html-artifact-surface[open]').dataset.zoom === '1.25'));
      await shot('widget-fullscreen-' + name);
      await click('.html-artifact-surface[open] [aria-label="适应宽度"], .html-artifact-surface[open] button[title="按可用宽度重新排版"]');
      await click('.html-artifact-surface[open] [aria-label="关闭全屏"]');
      await until(() => read(() => !document.querySelector('.html-artifact-surface[open]') && document.querySelector('.html-artifact-expand').getAttribute('aria-busy') === 'false'), 'fullscreen-restore-' + name);
      const facts = await live(); check('fullscreen-preserves-' + name,
        facts.identity === identity && facts.input === 'kept DOM input' && facts.scroll === 120 && facts.state.choice === 7 && facts.sameFrame, facts);
    };
    // Inject a pane action before delivering one real restore ACK. Keep this in
    // the renderer task so CDP latency cannot turn the fault into a real timeout.
    // The regular matrix below separately covers genuine pane pointer clicks.
    await child('scrollTo({top:120,left:0,behavior:"instant"})');
    await click('.html-artifact-expand');
    await until(() => read(() => Boolean(document.querySelector('.html-artifact-surface[open]'))), 'overlap-fullscreen');
    await read(() => {
      window.widgetOverlapFacts = null;
      window.widgetOverlapArmed = true;
    });
    await click('.html-artifact-surface[open] [aria-label="关闭全屏"]');
    await until(() => read(() => Boolean(window.widgetOverlapFacts)), 'overlap-restore-ack');
    const waiting = await read(() => window.widgetOverlapFacts);
    check('overlap-pane-waits-for-restore', waiting.inline && waiting.busy === 'true' && !waiting.panel, waiting);
    await until(() => read(() => Boolean(document.querySelector('.html-widget-panel iframe'))), 'overlap-panel-open');
    await click('.html-widget-surface .rp-head [aria-label="返回消息中的组件"]');
    await until(() => read(() => window.widgetViewer.node.contains(window.widgetOriginalFrame))
      .then(async inline => inline && await child('scrollY===120')), 'overlap-return');
    const overlap = { ...await live(), disabled: await read(() => document.querySelector('.html-artifact-expand').disabled) };
    check('overlap-restores-live-inline', overlap.identity === identity && overlap.scroll === 120
      && overlap.input === 'kept DOM input' && overlap.sameFrame && overlap.disabled === false, overlap);
    for (const theme of ['dark', 'light']) for (const [size, width, height] of [['wide', 1320, 820], ['narrow', 700, 600]]) {
      win.setContentSize(width, height); await read(async value => (await import('/theme.js')).setThemePreference(value), theme); await h.sleep(250);
      await read(() => window.widgetViewer.node.scrollIntoView({ block: 'start' }));
      await child('scrollTo({top:0,left:0,behavior:"instant"})');
      const controls = await child('(()=>{const d=document.querySelector("#draft"),b=document.querySelector("#save"),s=getComputedStyle(d),bs=getComputedStyle(b);'
        + 'return {input:{height:d.getBoundingClientRect().height,background:s.backgroundColor,color:s.color,font:s.fontFamily,radius:s.borderRadius},'
        + 'button:{height:b.getBoundingClientRect().height,background:bs.backgroundColor,color:bs.color},'
        + 'disabled:getComputedStyle(document.querySelector("#disabled")).opacity,author:document.querySelector(".author-control").getBoundingClientRect().height,'
        + 'overflow:document.documentElement.scrollWidth>innerWidth,scheme:getComputedStyle(document.documentElement).colorScheme}})()');
      check('default-controls-' + theme + '-' + size, controls.input.height >= 32 && controls.button.height >= 32
        && controls.input.color !== controls.input.background && controls.button.color !== controls.button.background
        && controls.disabled === '0.5' && controls.author === 44 && !controls.overflow && controls.scheme === theme, controls);
      await shot('widget-inline-' + theme + '-' + size);
      await child('document.querySelector("#draft").focus()');
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      const focus = await child('({id:document.activeElement.id,visible:document.activeElement.matches(":focus-visible"),outline:getComputedStyle(document.activeElement).outlineStyle})');
      check('keyboard-focus-' + theme + '-' + size, focus.id === 'kind' && focus.visible && focus.outline === 'solid', focus);
      if (size === 'narrow') await shot('widget-focus-' + theme + '-' + size);
      await fullscreen('inline-' + theme + '-' + size);
      await click('.html-widget-panel-toggle'); await until(() => read(() => Boolean(document.querySelector('.html-widget-panel iframe'))), 'panel'); await h.sleep(150);
      const panelHeader = await read(() => {
        const host = document.querySelector('.html-widget-surface'), head = host.querySelector('.rp-head');
        const bar = host.querySelector('.html-widget-bar'), bounds = head.getBoundingClientRect();
        const items = [...bar.children, host.querySelector('[aria-label="返回消息中的组件"]')]
          .filter(node => node.getBoundingClientRect().height > 0).map(node => node.getBoundingClientRect());
        return { singleTitle: host.querySelectorAll('.html-widget-title').length === 1 && !host.querySelector('.rp-head-title'),
          barInHead: head.contains(bar), headerHeight: bounds.height, barHeight: bar.getBoundingClientRect().height,
          singleRow: items.every(rect => rect.top >= bounds.top && rect.bottom <= bounds.bottom
            && Math.abs(rect.y + rect.height / 2 - bounds.y - bounds.height / 2) < 1),
          panelToggleHidden: getComputedStyle(bar.querySelector('.html-widget-panel-toggle')).display === 'none',
          sameFrame: host.querySelector('iframe') === window.widgetOriginalFrame };
      });
      check('live-panel-' + theme + '-' + size, await child('window.identity') === identity && await child('document.querySelector("#draft").value') === 'kept DOM input'
        && panelHeader.sameFrame && panelHeader.singleTitle && panelHeader.barInHead && panelHeader.singleRow && panelHeader.panelToggleHidden, panelHeader);
      await shot('widget-panel-' + theme + '-' + size);
      await fullscreen('panel-' + theme + '-' + size);
      await click('.html-widget-surface .rp-head [aria-label="返回消息中的组件"]');
      await until(() => read(() => !document.querySelector('.html-widget-panel iframe') && Boolean(window.widgetViewer.node.querySelector('iframe'))), 'inline-return'); await h.sleep(100);
      const returned = await live();
      check('live-return-' + theme + '-' + size, returned.identity === identity && returned.scroll === 120, returned);
      check('back-to-conversation-' + theme + '-' + size, await read(() => document.querySelector('#rightPane').hidden
        && document.activeElement === window.widgetViewer.node.querySelector('.html-widget-panel-toggle')));
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await click('.html-widget-panel-toggle'); await until(() => read(() => Boolean(document.querySelector('.html-widget-panel iframe'))), 'reduced-panel');
    await shot('widget-reduced-motion');
    await click('#workPanelTabs .work-surface-tab-close');
    await until(() => read(() => Boolean(window.widgetViewer.node.querySelector('iframe'))), 'tab-close-return');
    check('tab-close-restores-inline', await child('window.identity') === identity && await read(() =>
      !document.querySelector('#rightPane').hidden && Boolean(document.querySelector('.work-tools-surface:not([hidden])'))));
    await read(() => window.widgetViewer.dispose());
    check('dispose-removes-owned-dom', await read(() => !window.widgetViewer.node.querySelector('iframe') && !document.querySelector('.html-widget-panel iframe')));
    await until(() => !frame(), 'native-frame-detached'); check('dispose-clears-native-frame', !frame());
    report.ok = true; save();
  } catch (error) {
    report.errors.push({ message: error.message, stack: error.stack });
    if (win && !win.isDestroyed()) {
      report.failureState = await read(() => ({ workspace: document.querySelector('#workspace')?.dataset.workspaceView,
        connected: window.widgetViewer?.node.isConnected, state: window.widgetViewer?.node.dataset.state,
        notice: document.querySelector('.html-artifact-notice')?.textContent, panel: Boolean(document.querySelector('.html-widget-panel iframe')) })).catch(() => null);
      await shot('widget-failure').catch(() => {});
    }
    save(); throw error;
  }
  finally { if (win && !win.isDestroyed()) win.destroy(); app.exit(report.ok ? 0 : 1); }
}
