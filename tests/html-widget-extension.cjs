// Offline extension/transport contract. No Pi, model or user files are used.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { testTemp } = require('./fixtures/test-temp.cjs');
const widgetId = 'b'.repeat(64), snapshotId = 'a'.repeat(64);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const artifact = (overrides = {}) => ({ schemaVersion: 1, kind: 'html', id: snapshotId, contentRef: snapshotId,
  title: 'Fixture', sessionId: 'widget-session', messageId: 'assistant', toolCallId: 'call', height: 320,
  createdAt: '2026-12-23T00:00:00.000Z', bytes: 20, digest: 'c'.repeat(64),
  widgetId, widgetVersion: 1, stateSchema: '1', ...overrides });
const rendered = ref => ({ ok: true, id: ref.widgetId, version: ref.widgetVersion, baseVersion: ref.id,
  stateSchema: ref.stateSchema, details: { kind: 'html_artifact', schemaVersion: 1, ok: true, artifact: ref } });

async function fixture(t, respond = async () => ({ ok: true })) {
  const { installHtmlRender } = await import('../extensions/pi-gui-html/index.js');
  const tools = new Map(), hooks = new Map(), calls = [];
  let sessionId = 'widget-session';
  let entries = [{ type: 'message', id: 'assistant', parentId: null,
    message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'html_widget', arguments: {} }] } }];
  const ctx = { cwd: testTemp('pi-html-widget-extension-'), sessionManager: {
    getSessionId: () => sessionId, getLeafId: () => 'assistant', getBranch: () => entries,
  } };
  const extension = installHtmlRender({ on: (name, fn) => hooks.set(name, fn), registerTool: tool => tools.set(tool.name, tool) }, {
    post: async (action, body, options) => { calls.push({ action, body, options }); return respond(action, body, options); },
  });
  t.after(() => extension.dispose());
  return { tools, hooks, calls, ctx, extension, setSession: id => { sessionId = id; }, setEntries: value => { entries = value; },
    execute: (args, signal) => tools.get('html_widget').execute('call', args, signal, undefined, ctx) };
}

// Real source publication, branch-reference selection and result projection;
// these source-only cases use a fresh empty state, native history and dispatch fixtures.
async function serviceFixture(t) {
  const [{ createHtmlWidgetService }, { createHtmlArtifactStore }, projection] = await Promise.all([
    import('../server/html-widget-service.js'), import('../server/html-artifact-store.js'),
    import('../server/html-artifact-projection.js'),
  ]);
  let service, entries = [], serial = 0, rewrite = value => value, serviceCalls = 0;
  const f = await fixture(t, async (action, body, options) => {
    if (action === 'hello') return { ok: true };
    assert.equal(action, 'widget'); serviceCalls++;
    return rewrite({ ok: true, ...await service.execute(body, { entries: entries.slice(), signal: options.signal }) }, body);
  });
  service = createHtmlWidgetService({ artifacts: createHtmlArtifactStore({ dataDir: f.ctx.cwd }),
    stateStore: { read: async () => ({ state: {}, revision: 0 }) } });
  const setBranch = value => { entries = value; f.setEntries(entries); };
  const append = entry => setBranch([...entries, { ...entry, parentId: entries.at(-1)?.id ?? null }]);
  f.ctx.sessionManager.getLeafId = () => entries.at(-1)?.id ?? null;
  async function invoke(args, name = 'html_widget') {
    const sequence = ++serial, messageId = 'service-assistant-' + sequence, toolCallId = 'service-call-' + sequence;
    append({ type: 'message', id: messageId, message: { role: 'assistant', content: [
      { type: 'toolCall', name, id: toolCallId, arguments: args },
    ] } });
    return f.tools.get('html_widget').execute(toolCallId, args, undefined, undefined, f.ctx);
  }
  async function make() {
    const result = await invoke({ action: 'make', title: 'Service fixture', html: '<p>fixture</p>' });
    assert.equal(result.isError, undefined, result.content[0].text);
    append({ type: 'message', id: 'service-result-' + serial, message: { role: 'toolResult', toolName: 'html_widget',
      toolCallId: result.details.artifact.toolCallId, content: result.content, details: result.details } });
    return result;
  }
  return { ...f, invoke, make, setBranch, project: projection.projectHtmlToolResult,
    branch: () => structuredClone(entries), serviceCalls: () => serviceCalls,
    rewrite: fn => { rewrite = fn; },
    fork(sessionId) { f.setSession(sessionId); f.hooks.get('session_start')(null, f.ctx); },
  };
}

const inputs = {
  list: {}, make: { title: 'Fixture', html: '<p>fixture</p>', state: { count: 0 }, stateSchema: '1' },
  read: { id: widgetId, version: snapshotId }, write: { id: widgetId, baseVersion: snapshotId, html: '<p>next</p>' },
  edit: { id: widgetId, baseVersion: snapshotId, edits: [{ oldText: 'fixture', newText: 'next' }] },
  state: { id: widgetId }, change_state: { id: widgetId, expectedRevision: 0, patch: { count: 1 } },
  errors: { id: widgetId }, frames: { id: widgetId }, run: { id: widgetId, code: 'return document.title;', instanceId: 'frame_fixture_1234' },
  open: { id: widgetId }, restore: { id: widgetId, baseVersion: snapshotId, version: snapshotId },
};
const visible = new Set(['make', 'write', 'edit', 'restore', 'open']);

test('widget registers once with short resident instructions and local complete help', async t => {
  const f = await fixture(t);
  const tool = f.tools.get('html_widget');
  assert.ok(tool, 'html_widget is registered by the existing extension');
  assert.ok(f.tools.has('html_render') && f.tools.has('html_preview'));
  assert.equal([...f.tools.keys()].at(-1), 'html_render', 'existing last-tool consumers remain compatible');
  assert.ok(tool.description.length < 220 && tool.promptSnippet.length < 240);
  assert.equal(tool.promptGuidelines, undefined, 'full documentation is not resident');
  assert.deepEqual(tool.parameters.properties.action.enum, ['help', ...Object.keys(inputs)]);
  const help = await tool.execute('help', { action: 'help' }, undefined, undefined, undefined);
  assert.equal(help.details.kind, 'html_widget');
  assert.equal(help.details.action, 'help');
  for (const term of ['window.pi.ready', 'pi.state.get()', 'pi.state.set(', 'pi.state.update(', 'subscribe(',
    'accepted', 'queued', 'expectedRevision', 'baseVersion', 'stateSchema', 'untrusted', 'cannot interrupt']) {
    assert.ok(help.content[0].text.includes(term), 'help includes ' + term);
  }
  assert.equal(f.calls.length, 0, 'help requires neither bridge nor session context');
});

for (const [action, args] of Object.entries(inputs)) test('widget ' + action + ' shares hello, native owner and private /widget transport', async t => {
  const f = await fixture(t, async name => name === 'hello' ? { ok: true }
    : visible.has(action) ? rendered(artifact()) : { ok: true, result: { text: 'untrusted data' }, state: { state: { count: 1 }, revision: 1 } });
  const result = await f.execute({ action, ...args });
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(f.calls.map(call => call.action), ['hello', 'widget']);
  const request = f.calls[1];
  assert.deepEqual(request.body, { sessionId: 'widget-session', messageId: 'assistant', toolCallId: 'call', action, ...args });
  assert.ok(request.options.signal instanceof AbortSignal);
  if (action === 'run') assert.equal(request.options.timeoutMs, 10000);
  assert.equal(result.details.kind, visible.has(action) ? 'html_artifact' : 'html_widget');
  if (!visible.has(action)) {
    assert.ok(!JSON.stringify(result.details).includes('untrusted data'));
    assert.ok(!JSON.stringify(result.details).includes('count'));
    assert.equal(JSON.parse(result.content[0].text).ok, true);
  }
});

test('non-help calls reject wrong or ambiguous native tool ownership', async t => {
  const f = await fixture(t);
  for (const action of Object.keys(inputs)) {
    f.calls.length = 0;
    f.setEntries([{ type: 'message', id: 'assistant', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'call', name: 'html_render' },
    ] } }]);
    assert.equal((await f.execute({ action, ...inputs[action] })).details.code, 'invalid_request');
    assert.deepEqual(f.calls.map(call => call.action), ['hello']);
  }
  f.setEntries([{ type: 'message', id: 'assistant', message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'call', name: 'html_widget' }, { type: 'toolCall', id: 'call', name: 'html_widget' },
  ] } }]);
  assert.equal((await f.execute({ action: 'list' })).details.code, 'invalid_request');
});

test('missing snapshot CAS, invalid state CAS and identity injection never reach /widget', async t => {
  const f = await fixture(t);
  const invalid = [
    { action: 'write', id: widgetId, html: '<p>x</p>' }, { action: 'edit', id: widgetId, edits: inputs.edit.edits },
    { action: 'restore', id: widgetId }, { action: 'read', id: widgetId, version: 1 },
    { action: 'read', id: [widgetId] }, { action: 'read', id: widgetId, version: [snapshotId] },
    { action: 'change_state', id: widgetId, patch: {} },
    { action: 'change_state', id: widgetId, expectedRevision: 0, patch: {}, value: {} },
    { action: 'change_state', id: widgetId, expectedRevision: 0, value: [] },
    { action: 'list', sessionId: 'foreign' }, { action: 'list', messageId: 'foreign' },
  ];
  for (const input of invalid) assert.equal((await f.execute(input)).details.code, 'invalid_request');
  assert.ok(f.calls.every(call => call.action === 'hello'));
});

test('open accepts the original snapshot owner while new publications require this invocation', async t => {
  let ref = artifact({ messageId: 'original-assistant', toolCallId: 'original-call' });
  const f = await fixture(t, async name => name === 'hello' ? { ok: true } : rendered(ref));
  const opened = await f.execute({ action: 'open', id: widgetId });
  assert.equal(opened.isError, undefined);
  assert.equal(opened.details.artifact.messageId, 'original-assistant');
  assert.equal((await f.execute({ action: 'make', ...inputs.make })).details.code, 'html_bridge_unavailable');
  ref = artifact({ sessionId: 'foreign-session' });
  assert.equal((await f.execute({ action: 'open', id: widgetId })).details.code, 'html_bridge_unavailable');
});

test('real service open retains reopened through extension and outbound projection', async t => {
  const f = await serviceFixture(t), made = await f.make(), ref = made.details.artifact;
  const opened = await f.invoke({ action: 'open', id: ref.widgetId });
  assert.equal(opened.isError, undefined, opened.content[0].text);
  assert.equal(JSON.parse(opened.content[0].text).reopened, true);
  assert.equal(opened.details.reopened, true, 'the viewer needs the reopen intent in typed details');
  assert.deepEqual(opened.details.artifact, ref, 'opening preserves the original immutable owner');
  assert.equal(f.project(opened, 'html_widget').details.reopened, true, 'reopen intent reaches the public projection');
});

test('real service open accepts a fork-inherited reference but rejects unproven source or call identities', async t => {
  const f = await serviceFixture(t), made = await f.make(), ref = made.details.artifact, source = f.branch();
  f.fork('fork-session');
  const opened = await f.invoke({ action: 'open', id: ref.widgetId });
  assert.equal(opened.isError, undefined, opened.content[0].text);
  assert.equal(opened.details.reopened, true);
  assert.deepEqual(opened.details.artifact, ref, 'the parent session and original source tuple are retained');
  const request = f.calls.filter(call => call.action === 'widget').at(-1).body;
  assert.equal(request.sessionId, 'fork-session');
  assert.notEqual(request.messageId, ref.messageId);
  assert.notEqual(request.toolCallId, ref.toolCallId);
  assert.equal(f.project(opened, 'html_widget').details.reopened, true);

  // The service, rather than the extension trusting a caller-supplied session,
  // proves the original tool declaration/result tuple in the active branch.
  const invalidSources = [
    branch => { branch[0].message.content[0].name = 'html_render'; },
    branch => { branch[1].message.toolName = 'html_render'; },
    branch => { branch[1].message.details.artifact.messageId = 'foreign-assistant'; },
    branch => { branch[1].message.details.artifact.toolCallId = 'foreign-call'; },
    branch => { branch[0].message.content.push(structuredClone(branch[0].message.content[0])); },
    branch => { branch.push(structuredClone(branch[1])); },
    branch => { branch.length = 0; },
  ];
  for (const corrupt of invalidSources) {
    const branch = structuredClone(source); corrupt(branch); f.setBranch(branch);
    assert.equal((await f.invoke({ action: 'open', id: ref.widgetId })).details.code, 'reference_pending');
  }
  f.setBranch(structuredClone(source));
  const before = f.serviceCalls();
  assert.equal((await f.invoke({ action: 'open', id: ref.widgetId }, 'html_render')).details.code, 'invalid_request');
  assert.equal(f.serviceCalls(), before, 'the current html_widget call owner is still checked before dispatch');

  for (const marker of [undefined, false, 1, 'true']) {
    f.setBranch(structuredClone(source));
    f.rewrite(value => ({ ...value, reopened: true, details: { ...value.details, reopened: marker } }));
    assert.equal((await f.invoke({ action: 'open', id: ref.widgetId })).details.code, 'html_bridge_unavailable',
      'only the exact service details marker permits an inherited owner');
  }
});

test('real service publication cannot use reopen metadata to bypass current session or source-call identity', async t => {
  for (const action of ['make', 'write', 'edit', 'restore']) {
    for (const field of ['sessionId', 'messageId', 'toolCallId']) {
      const f = await serviceFixture(t), made = await f.make(), ref = made.details.artifact;
      f.fork('fork-session');
      const args = action === 'make' ? { title: 'New widget', html: '<p>new</p>' }
        : { id: ref.widgetId, baseVersion: ref.id, ...(action === 'write' ? { html: '<p>new</p>' }
          : action === 'edit' ? { edits: [{ oldText: 'fixture', newText: 'new' }] }
            : { version: ref.id, title: 'Restored widget' }) };
      f.rewrite(value => ({ ...value, reopened: true, details: { ...value.details, reopened: true,
        artifact: { ...value.details.artifact, [field]: 'foreign-owner' } } }));
      const result = await f.invoke({ action, ...args });
      assert.equal(result.details.code, 'html_bridge_unavailable', action + ' must bind the current ' + field);
      assert.equal(result.details.reopened, undefined);
    }
  }
});

test('artifact details are closed and reject malformed or mismatched widget metadata', async t => {
  let value = rendered(artifact({ raw: 'SECRET' }));
  value.details.raw = 'SECRET';
  const f = await fixture(t, async name => name === 'hello' ? { ok: true } : value);
  const good = await f.execute({ action: 'make', ...inputs.make });
  assert.equal(good.isError, undefined);
  assert.ok(!JSON.stringify(good).includes('SECRET'));
  for (const changes of [{ widgetId: 'bad' }, { widgetId: [widgetId] }, { id: [snapshotId], contentRef: [snapshotId] },
    { digest: ['c'.repeat(64)] }, { widgetVersion: 0 }, { stateSchema: '../bad' }, { contentRef: 'd'.repeat(64) }]) {
    value = rendered(artifact(changes));
    assert.equal((await f.execute({ action: 'make', ...inputs.make })).details.code, 'html_bridge_unavailable');
  }
});

test('unchanged updates return metadata while render actions require a valid artifact', async t => {
  let value = { ok: true, id: widgetId, baseVersion: snapshotId, unchanged: true };
  const f = await fixture(t, async name => name === 'hello' ? { ok: true } : value);
  const unchanged = await f.execute({ action: 'write', ...inputs.write });
  assert.equal(unchanged.isError, undefined);
  assert.equal(unchanged.details.kind, 'html_widget');
  assert.equal(JSON.parse(unchanged.content[0].text).unchanged, true);
  assert.equal((await f.execute({ action: 'make', ...inputs.make })).details.code, 'html_bridge_unavailable');
  value = { ok: true };
  assert.equal((await f.execute({ action: 'open', id: widgetId })).details.code, 'html_bridge_unavailable');
  value = rendered(artifact());
  assert.equal((await f.execute({ action: 'read', id: widgetId })).details.code, 'html_bridge_unavailable');
});

test('non-render results and errors expose only a closed metadata projection', async t => {
  let errorCode = null;
  const f = await fixture(t, async name => {
    if (name === 'hello') return { ok: true };
    if (errorCode) throw Object.assign(Error('SECRET_TOKEN/path/payload'), { code: errorCode });
    return { ok: true, id: widgetId, baseVersion: snapshotId, stateSchema: '1', state: { state: { SECRET: true }, revision: 2 }, html: 'SOURCE' };
  });
  const result = await f.execute({ action: 'state', id: widgetId });
  assert.equal(result.details.kind, 'html_widget');
  assert.ok(!JSON.stringify(result.details).includes('SECRET') && !JSON.stringify(result.details).includes('SOURCE'));
  assert.ok(result.content[0].text.includes('SECRET'), 'the requested business data remains available to the model as text');
  for (const code of ['widget_state_conflict', 'widget_version_conflict', 'widget_state_exists', 'widget_version_limit',
    'widget_edit_mismatch', 'widget_no_active_frame', 'widget_run_busy', 'widget_run_timeout',
    'widget_instance_limit', 'widget_run_expired', 'widget_historical_readonly', 'unexpected_SECRET']) {
    errorCode = code;
    const failure = await f.execute({ action: 'state', id: widgetId });
    assert.equal(failure.isError, true);
    assert.equal(failure.details.code, code === 'unexpected_SECRET' ? 'html_bridge_unavailable' : code);
    assert.ok(!JSON.stringify(failure).includes('SECRET'));
    assert.ok(JSON.parse(failure.content[0].text).recovery.length > 20);
  }
});

test('native session changes and shutdown reject late responses; caller cancellation shares the signal', async t => {
  const gate = deferred(), started = deferred();
  const f = await fixture(t, async (name, _body, options) => {
    if (name === 'hello') return { ok: true };
    started.resolve(options.signal); return gate.promise;
  });
  const caller = new AbortController();
  const pending = f.execute({ action: 'state', id: widgetId }, caller.signal);
  const combined = await started.promise;
  f.setSession('different-session'); gate.resolve({ ok: true });
  assert.equal((await pending).details.code, 'stale_runtime');
  f.setSession('widget-session');
  caller.abort(); assert.equal(combined.aborted, true);
  const cancelled = await f.execute({ action: 'list' }, caller.signal);
  assert.equal(cancelled.details.code, 'html_cancelled');
  f.extension.dispose();
});

test('unsupported storage notices respect session changes and do not replace model recovery if UI fails', async t => {
  const pending = deferred(), started = deferred();
  const f = await fixture(t, async name => {
    if (name === 'hello') return { ok: true };
    started.resolve();await pending.promise;
    throw Object.assign(Error('PRIVATE'), { code: 'secure_files_unsupported' });
  });
  let attempts = 0;
  f.ctx.ui = { notify() { attempts++;throw Error('Unavailable UI'); } };
  const first = f.execute({ action: 'make', ...inputs.make });
  await started.promise;f.setSession('other');pending.resolve();await first;
  assert.equal(attempts, 0);
  f.setSession('widget-session');
  const second = await f.execute({ action: 'make', ...inputs.make });
  assert.equal(attempts, 1);assert.equal(second.details.code, 'secure_files_unsupported');
  assert.match(JSON.parse(second.content[0].text).recovery, /Windows x64/);
});

test('shutdown aborts an in-flight widget request using the shared lifecycle', async t => {
  const started = deferred();
  const f = await fixture(t, async (name, _body, options) => {
    if (name === 'hello') return { ok: true };
    started.resolve();
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort',
      () => reject(Object.assign(Error(), { code: 'html_cancelled' })), { once: true }));
  });
  const pending = f.execute({ action: 'run', ...inputs.run });
  await started.promise; f.hooks.get('session_shutdown')();
  assert.equal((await pending).details.code, 'html_cancelled');
});

test('widget transport has its own response cap, safe error codes, cancellation and run deadline', async t => {
  const { htmlTransport } = await import('../extensions/pi-gui-html/index.js');
  let mode = 'large';
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (mode === 'wait') return;
      const body = mode === 'error' ? { ok: false, code: 'widget_state_conflict', raw: 'SECRET' }
        : { ok: true, html: 'x'.repeat(mode === 'oversize' ? 2 * 1024 * 1024 + 128 * 1024 : 2 * 1024 * 1024 + 65536) };
      res.writeHead(mode === 'error' ? 409 : 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const connection = { url: 'http://127.0.0.1:' + server.address().port, token: 'fixture-token' };
  assert.ok((await htmlTransport(connection, 'widget', { action: 'read' })).html.length > 2 * 1024 * 1024);
  await assert.rejects(htmlTransport(connection, 'publish', {}), { code: 'html_bridge_unavailable' });
  mode = 'oversize';
  await assert.rejects(htmlTransport(connection, 'widget', { action: 'read' }), { code: 'html_bridge_unavailable' });
  mode = 'error';
  await assert.rejects(htmlTransport(connection, 'widget', { action: 'change_state' }), { code: 'widget_state_conflict' });
  mode = 'wait';
  await assert.rejects(htmlTransport(connection, 'widget', { action: 'run' }, { timeoutMs: 20 }), { code: 'widget_run_timeout' });
  const stop = new AbortController();
  const pending = htmlTransport(connection, 'widget', { action: 'run' }, { signal: stop.signal });
  stop.abort(); await assert.rejects(pending, { code: 'html_cancelled' });
});

