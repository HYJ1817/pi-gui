const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let createSubagentBridge, createSubagentAuthority, subagentDeliveryDigest, resolveActivePath;
test.before(async () => {
  ({ createSubagentBridge, probeSubagentSource } = await import('../server/subagents/bridge.js'));
  ({ createSubagentAuthority, subagentDeliveryDigest } = await import('../server/subagents/authority.js'));
  ({ activePath: resolveActivePath } = await import('../server/session-edit-target.js'));
});

const toolCallId = 'call-1';
function nativeBranch({ leafId = 'assistant-1', custom = [], tool = 'gui_subagent_spawn' } = {}) {
  const entries = [
    { type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'delegate' }] } },
    { type: 'message', id: 'assistant-1', parentId: 'user-1', message: { role: 'assistant', content: [
      { type: 'toolCall', id: toolCallId, name: tool, arguments: {} },
    ] } },
    ...custom,
  ];
  return { entries, leafId };
}
function createHarness(options = {}) {
  let generation = 1, branch = nativeBranch(), persisted = nativeBranch(), sent = [], deliveryAck = false, lastDeliveryLimit = null;
  const scope = Object.freeze({ sessionId: 'native-A', generation: 1 });
  const authority = createSubagentAuthority({
    captureScope: sessionId => sessionId === 'native-A' ? scope : null,
    validateScope: value => value === scope && value.generation === generation,
    readState: async () => ({ sessionId: 'native-A' }),
    readEntries: async () => branch,
    readPersistedEntries: options.noDurable ? undefined : async () => ({ ...persisted, identity: 'fixture-file-id-1' }),
    resolveActivePath,
  });
  const root = mkdtempSync(path.join(os.tmpdir(), 'native-subagent-bridge-'));
  const claimed = new Map();
  const bridge = createSubagentBridge({
    launch: options.launch || { identityKey: () => 'fixture-launch-1' },
    supported: Object.hasOwn(options, 'supported') ? options.supported : true,
    probeSource: options.probeSource,
    authority,
    dispatch: options.dispatch || (async (_scope, request) => ({ ok: true, tool: request.tool, taskIds: [] })),
    getDeliveries: async (_scope, { limit } = {}) => {
      lastDeliveryLimit = limit;
      const rows = (options.deliveries || []).filter(row => !claimed.has(row.deliveryId)).slice(0, limit || 4);
      for (const row of rows) claimed.set(row.deliveryId, row);
      return rows;
    },
    deliveryReceipt(_scope, receipt) {
      const row = claimed.get(receipt.deliveryId);
      return row && row.digest === receipt.digest && row.contentDigest === receipt.contentDigest ? 'inflight' : null;
    },
    onInvalidate: options.onInvalidate,
    ack: async (_scope, receipt) => {
      sent.push(receipt);
      return deliveryAck;
    },
  });
  async function prepare() {
    const spec = await bridge.prepare();
    assert.ok(spec);
    const address = new URL(spec.env.PI_GUI_SUBAGENT_URL);
    return { spec, address, token: spec.env.PI_GUI_SUBAGENT_TOKEN };
  }
  return {
    authority, bridge, scope, root,
    get lastDeliveryLimit() { return lastDeliveryLimit; },
    setGeneration(value) { generation = value; },
    setBranch(value) { branch = value; },
    setPersisted(value) { persisted = value; },
    setAck(value) { deliveryAck = value; },
    sent,
    async cleanup() { await bridge.dispose(); rmSync(root, { recursive: true, force: true }); },
    prepare,
  };
}
function writeSourceFixture(root, { supported = true } = {}) {
  const sources = {
    'dist/core/extensions/types.d.ts': [
      'registerTool<', 'sendMessage<T = unknown>', 'deliverAs?: "steer" | "followUp" | "nextTurn"', 'isIdle(): boolean', 'abort(): void',
      'session_start', 'session_shutdown', 'agent_settled', 'before_agent_start', 'session_before_compact',
    ].join('\n'),
    'dist/core/extensions/runner.js': 'this.runtime.sendMessage = actions.sendMessage',
    'dist/core/extensions/loader.js': 'registerTool',
    'dist/core/agent-session.js': 'sendCustomMessage(message, options)\n_appendCustomMessage(appMessage)',
    'dist/core/session-manager.js': 'type: "custom_message"\nappendCustomMessageEntry\ngetSessionId()\ngetLeafId()\ngetBranch(',
  };
  if (!supported) sources['dist/core/extensions/types.d.ts'] = sources['dist/core/extensions/types.d.ts'].replace('registerTool<', 'registerLegacy<');
  for (const [relative, text] of Object.entries(sources)) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

function post(address, token, route, body, opts = {}) {
  const raw = opts.raw ?? Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(route, address), { method: 'POST', headers: {
      'content-type': 'application/json', 'content-length': raw.length,
      'x-pi-gui-subagent-token': token,
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { data = null; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    req.end(raw);
  });
}

test('static source probe distinguishes supported, unsupported, missing and changed fixtures', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'native-subagent-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launch = { packageDir: () => root };
  assert.deepEqual(probeSubagentSource(launch), { state: null, digest: null });
  writeSourceFixture(root);
  const first = probeSubagentSource(launch);
  assert.equal(first.state, true);
  assert.match(first.digest, /^[a-f0-9]{64}$/);
  const typesPath = path.join(root, 'dist/core/extensions/types.d.ts');
  writeFileSync(typesPath, `${require('node:fs').readFileSync(typesPath, 'utf8')}\nchanged`);
  const changed = probeSubagentSource(launch);
  assert.equal(changed.state, true);
  assert.notEqual(changed.digest, first.digest);
  writeSourceFixture(root, { supported: false });
  assert.equal(probeSubagentSource(launch).state, false);
});

test('private loopback capability rejects Origin, old token, invalid UTF-8, oversized and open inputs', async t => {
  const h = createHarness(); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' }, { origin: 'http://localhost' })).status, 403);
  assert.equal((await post(address, 'foreign-token', '/hello', { sessionId: 'native-A' })).status, 403);
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A', cwd: h.root })).status, 400);
  assert.equal((await post(address, token, '/hello', {}, { raw: Buffer.from([0xff, 0xfe]) })).status, 400);
  assert.equal((await post(address, token, '/hello', {}, { raw: Buffer.alloc(64 * 1024 + 1, 0x20) })).status, 413);
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).data.ok, true);
});

test('prepare exposes independent per-launch header token and fresh extension path only', async t => {
  const h = createHarness(); t.after(h.cleanup);
  const first = await h.prepare();
  assert.deepEqual(first.spec.extensionPaths, [path.join(path.resolve('extensions/pi-gui-subagents'), 'index.js')]);
  assert.match(first.address.hostname, /^127\.0\.0\.1$/);
  assert.equal(first.address.search, '');
  assert.equal(first.address.pathname, '/');
  assert.equal(first.token.length, 64);
  assert.equal(JSON.stringify(h.bridge.status()).includes(first.token), false);
  const next = await h.bridge.prepare();
  assert.notEqual(next.env.PI_GUI_SUBAGENT_TOKEN, first.token);
  assert.equal((await post(first.address, first.token, '/hello', { sessionId: 'native-A' })).status, 403);
  await post(new URL(next.env.PI_GUI_SUBAGENT_URL), next.env.PI_GUI_SUBAGENT_TOKEN, '/hello', { sessionId: 'native-A' });
  assert.equal(h.bridge.status().verified, true);
});

test('live source probe accepts its string digest and revokes the launch after package change', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'native-subagent-live-source-'));
  writeSourceFixture(root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const h = createHarness({ supported: null, launch: {
    packageDir: () => root, identityKey: () => 'fixture-source-launch-1',
  } }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  const typesPath = path.join(root, 'dist/core/extensions/types.d.ts');
  writeFileSync(typesPath, `${require('node:fs').readFileSync(typesPath, 'utf8')}\nsource epoch changed`);
  const result = await post(address, token, '/tool', { sessionId: 'native-A', messageId: 'assistant-1', toolCallId,
    tool: 'gui_subagent_spawn', input: { tasks: [] } });
  assert.equal(result.data.code, 'stale_scope');
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).status, 403);
});

test('scope is revalidated after async dispatch and source epoch revokes capability', async t => {
  let finishDispatch;
  let markDispatchStarted;
  const dispatchStarted = new Promise(resolve => { markDispatchStarted = resolve; });
  const h = createHarness({ dispatch: async () => new Promise(resolve => {
    finishDispatch = resolve;
    markDispatchStarted();
  }) }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  const request = post(address, token, '/tool', { sessionId: 'native-A', messageId: 'assistant-1', toolCallId,
    tool: 'gui_subagent_spawn', input: { tasks: [] } });
  await dispatchStarted;
  h.setGeneration(2);
  finishDispatch({ ok: true });
  assert.equal((await request).data.code, 'stale_scope');
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).status, 403);
});

test('invalidation aborts an uncooperative callback and synchronously notifies the scope owner', async t => {
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  let bridgeRef, notification;
  const h = createHarness({
    dispatch: async () => { markStarted(); return new Promise(() => {}); },
    onInvalidate(scope, { reason }) {
      notification = { scope, reason, alreadyRevoked: bridgeRef.status().prepared === false };
    },
  });
  bridgeRef = h.bridge; t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  const request = post(address, token, '/tool', { sessionId: 'native-A', messageId: 'assistant-1', toolCallId,
    tool: 'gui_subagent_spawn', input: { tasks: [] } });
  await started;
  h.bridge.invalidate('parent_stopped');
  assert.deepEqual(notification, { scope: h.scope, reason: 'parent_stopped', alreadyRevoked: true });
  assert.equal((await request).data.code, 'cancelled');
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).status, 403);
});

test('failed marker deletion revokes HTTP and is retried before authorizing another scope', async t => {
  const fs = require('node:fs');
  const h = createHarness();
  t.after(h.cleanup);
  const { spec, address, token } = await h.prepare();
  const marker = spec.env.PI_GUI_SUBAGENT_FENCE;
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).data.ok, true);
  const epoch = fs.readFileSync(marker, 'utf8');
  const unlink = fs.unlinkSync;
  fs.unlinkSync = file => {
    if (file === marker) throw Object.assign(Error('fixture marker sharing violation'), { code: 'EPERM' });
    return unlink(file);
  };
  try {
    assert.equal(h.bridge.sessionChanged(), false);
    assert.equal(fs.readFileSync(marker, 'utf8'), epoch);
    assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).data.ok, false);
  } finally { fs.unlinkSync = unlink; }
  assert.equal(h.bridge.sessionChanged(), true);
  assert.equal((await post(address, token, '/hello', { sessionId: 'native-A' })).data.ok, true);
  assert.notEqual(fs.readFileSync(marker, 'utf8'), epoch);
});

test('dispatch receives only opaque bound scope and closed task envelope', async t => {
  let observed;
  const h = createHarness({ dispatch: async (scope, request, signal) => {
    observed = { scope, request, signalAborted: signal.aborted };
    return { ok: true, taskIds: ['task-1'] };
  } }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  const result = await post(address, token, '/tool', { sessionId: 'native-A', messageId: 'assistant-1', toolCallId,
    tool: 'gui_subagent_spawn', input: { tasks: [{ key: 'one', task: 'Inspect code' }] } });
  assert.equal(result.data.ok, true);
  assert.equal(observed.scope, h.scope);
  assert.deepEqual(Object.keys(observed.request).sort(), ['input', 'tool', 'toolCallId']);
  assert.equal(observed.signalAborted, false);
  assert.equal(JSON.stringify(observed.request).includes(h.root), false);
});

test('Extension acknowledgement cannot mark delivery recorded without durable active-branch proof', async t => {
  const summary = 'child result';
  const deliveryId = 'delivery-1', expectedDigest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const h = createHarness({ deliveries: [{ deliveryId, digest: expectedDigest, contentDigest, summary }] }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 });
  const response = await post(address, token, '/ack', { sessionId: 'native-A', deliveryId,
    digest: expectedDigest, contentDigest });
  assert.deepEqual(response.data, { ok: true, state: 'unknown' });
  assert.equal(h.sent.length, 0);
  assert.equal((await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 })).data.deliveries.length, 0,
    'ambiguous in-flight delivery is not enqueued again');
});

test('durable delivery claims are bounded to four returned summaries within the response budget', async t => {
  const deliveries = Array.from({ length: 4 }, (_, index) => {
    const summary = 'é'.repeat(6_144);
    return { deliveryId: `batch-${index}`, digest: subagentDeliveryDigest(summary),
      contentDigest: subagentDeliveryDigest(`outbox:${index}`), summary };
  });
  const h = createHarness({ deliveries }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  const result = await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 });
  assert.equal(h.lastDeliveryLimit, 4);
  assert.equal(result.data.deliveries.length, 4);
  assert.ok(result.data.deliveries.every(row => Buffer.byteLength(row.summary, 'utf8') === 12 * 1024));
  assert.equal((await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 })).data.deliveries.length, 0,
    'claimed in-flight batch is not returned a second time');
});

 test('recorded requires a matching custom_message on matching live and durable active branches', async t => {
  const summary = 'observed result';
  const deliveryId = 'delivery-recorded', expectedDigest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const custom = { type: 'custom_message', id: 'custom-1', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest: expectedDigest, summary }) };
  const h = createHarness({ deliveries: [{ deliveryId, digest: expectedDigest, contentDigest, summary }] }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 });
  const pathWithCustom = nativeBranch({ leafId: 'custom-1', custom: [custom] });
  h.setBranch(pathWithCustom); h.setPersisted(pathWithCustom); h.setAck(true);
  const result = await h.bridge.reconcileDelivery({ deliveryId, digest: expectedDigest, contentDigest });
  assert.deepEqual(result, { state: 'recorded' });
  assert.equal(h.sent.length, 1);
});

test('queued-but-not-persisted and persisted-but-unacknowledged remain unknown and are never resent', async t => {
  const summary = 'queued payload', deliveryId = 'delivery-fault', expectedDigest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const h = createHarness({ deliveries: [{ deliveryId, digest: expectedDigest, contentDigest, summary }] }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 });
  const custom = { type: 'custom_message', id: 'custom-2', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest: expectedDigest, summary }) };
  const pathWithCustom = nativeBranch({ leafId: 'custom-2', custom: [custom] });
  h.setBranch(pathWithCustom); h.setPersisted(pathWithCustom); h.setAck(false);
  assert.deepEqual(await h.bridge.reconcileDelivery({ deliveryId, digest: expectedDigest, contentDigest }), { state: 'unknown' });
  assert.equal((await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 })).data.deliveries.length, 0);
  h.setAck(true);
  assert.deepEqual(await h.bridge.reconcileDelivery({ deliveryId, digest: expectedDigest, contentDigest }), { state: 'recorded' });
  assert.equal(h.sent.length, 2, 'durable proof may be rechecked without another enqueue');
});

test('custom message on a sibling native branch is not attributed to current delivery', async t => {
  const summary = 'sibling only', deliveryId = 'delivery-sibling', expectedDigest = subagentDeliveryDigest(summary);
  const contentDigest = subagentDeliveryDigest(`outbox:${summary}`);
  const siblingEntry = { type: 'custom_message', id: 'sibling-custom', parentId: 'assistant-1', customType: 'pi-gui-subagent-delivery',
    content: JSON.stringify({ deliveryId, digest: expectedDigest, summary }) };
  const h = createHarness({ deliveries: [{ deliveryId, digest: expectedDigest, contentDigest, summary }] }); t.after(h.cleanup);
  const { address, token } = await h.prepare();
  await post(address, token, '/hello', { sessionId: 'native-A' });
  await post(address, token, '/deliveries', { sessionId: 'native-A', waitMs: 0 });
  const sibling = nativeBranch({ leafId: 'other-leaf', custom: [siblingEntry] });
  sibling.entries.push({ type: 'message', id: 'other-leaf', parentId: 'assistant-1', message: { role: 'assistant', content: [{ type: 'text', text: 'different branch' }] } });
  h.setBranch(sibling); h.setPersisted(sibling); h.setAck(true);
  assert.deepEqual(await h.bridge.reconcileDelivery({ deliveryId, digest: expectedDigest, contentDigest }), { state: 'unknown' });
  assert.equal(h.sent.length, 0);
});
