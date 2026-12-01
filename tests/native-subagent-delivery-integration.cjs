/* Real private HTTP + durable task ledger; native Pi/model edges are offline fixtures. */
const test = require('node:test');
const baseAssert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
let assertions = 0;
const assert = new Proxy(baseAssert, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => { const result = target[key](...args); assertions++; return result; };
} });
test.after(() => console.log(`native-subagent-delivery-integration: ${assertions} assertions passed`));

function post(address, token, route, body) {
  const raw = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(route, address), { method: 'POST', headers: {
      'content-type': 'application/json', 'content-length': raw.length, 'x-pi-gui-subagent-token': token,
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        try { resolve({ status: res.statusCode, bytes: bytes.length, data: JSON.parse(bytes.toString('utf8')) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject); req.end(raw);
  });
}
async function until(condition) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw Error('fixture_condition_timeout');
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function fixture(t) {
  const [{ createSubagentStore }, { createSubagentService }, { createSubagentAuthority }, { createSubagentBridge },
    { activePath }, { readSubagentNativeHistory }, { installSubagentExtension, subagentTransport }] = await Promise.all([
    import('../server/subagents/store.js'), import('../server/subagents/service.js'),
    import('../server/subagents/authority.js'), import('../server/subagents/bridge.js'),
    import('../server/session-edit-target.js'), import('../server/subagents/native-history.js'),
    import('../extensions/pi-gui-subagents/index.js'),
  ]);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-delivery-integration-'));
  const store = createSubagentStore({ dataDir });
  const sessionId = randomUUID();
  const scope = Object.freeze({ id: randomUUID(), parentAnchor: Object.freeze({ kind: 'runtime',
    nativeSessionId: sessionId, conversationId: randomUUID(), branchId: 'assistant-1', turnId: 'assistant-1' }) });
  let active = true, prompted = 0, ackCalls = 0, extension;
  let liveSessionId = sessionId, launchId = 'fixture-launch-1';
  const timestamp = '2026-12-01T00:00:00.000Z';
  let native = { leafId: 'assistant-1', entries: [
    { type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: [{ type: 'text', text: 'delegate' }] } },
    { type: 'message', id: 'assistant-1', parentId: 'user-1', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'call-1', name: 'gui_subagent_spawn', arguments: {} },
    ] } },
  ].map(entry => ({ ...entry, timestamp })) };
  const nativeFile = path.join(dataDir, 'native.jsonl');
  fs.writeFileSync(nativeFile, [JSON.stringify({ type: 'session', version: 3, id: sessionId,
    timestamp, cwd: dataDir }), ...native.entries.map(entry => JSON.stringify(entry))].join('\n') + '\n');
  let persistedCount = native.entries.length;
  function persist() {
    const entries = native.entries.slice(persistedCount);
    if (entries.length) fs.appendFileSync(nativeFile, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    persistedCount = native.entries.length;
  }
  const authority = createSubagentAuthority({
    captureScope: id => id === sessionId ? scope : null,
    validateScope: (value, id) => active && value === scope && id === sessionId,
    sessionFromScope: value => value.parentAnchor.nativeSessionId,
    readState: async () => ({ sessionId: liveSessionId }), readEntries: async () => structuredClone(native),
    readPersistedEntries: async () => readSubagentNativeHistory(nativeFile, { sessionId, cwd: dataDir }),
    resolveActivePath: activePath,
  });
  const service = createSubagentService({
    store, validateScope: value => value === scope && active,
    captureSelection: async () => ({ provider: 'fixture', modelId: 'model-a', thinkingLevel: 'high' }),
    capturePolicy: async () => ({ version: 1, leaf: true, builtinTools: ['read'] }),
    prepareWorkspace: async () => ({ workspaceId: 'project-fixture', workspaceEpoch: 'epoch-1' }),
    reserveChild: async () => ({ conversationId: randomUUID() }),
    launchChild: async () => {}, configureChild: async (_scope, task) => ({ actualModel: task.requestedModel }),
    promptChild: async () => { prompted++; }, stopChild: async () => ({ confirmed: true, cleanup: 'confirmed' }),
    // Re-read the native authority at the service's durable commit boundary.
    // Neither an HTTP ACK nor copied receipt.proof is permission to record.
    verifyDelivery: (value, delivery, receipt) => authority.reconcileDelivery(value, sessionId, {
      deliveryId: delivery.deliveryId, digest: receipt.summaryDigest ?? receipt.digest ?? receipt.contentDigest,
      contentDigest: delivery.contentDigest,
    }, async () => true),
  });
  const bridge = createSubagentBridge({
    launch: { identityKey: () => launchId }, supported: true, authority,
    dispatch: (value, request, signal) => {
      assert.equal(request.tool, 'gui_subagent_spawn');
      return service.spawn(value, request, { signal });
    },
    getDeliveries: (value, options) => service.getDeliveries(value, options),
    ack: async (value, receipt) => { ackCalls++; return (await service.confirmDelivery(value, receipt)).state === 'recorded'; },
    onInvalidate: value => service.freeze(value),
  });
  t.after(async () => {
    extension?.dispose();
    await bridge.dispose(); await service.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const spec = await bridge.prepare();
  const send = (route, body = {}) => post(spec.env.PI_GUI_SUBAGENT_URL, spec.env.PI_GUI_SUBAGENT_TOKEN,
    route, { sessionId, ...body });
  assert.equal((await send('/hello')).data.ok, true);
  return { store, service, scope, bridge, send,
    async complete(count, summary) {
      const result = await send('/tool', { messageId: 'assistant-1', toolCallId: 'call-1', tool: 'gui_subagent_spawn',
        input: { tasks: Array.from({ length: count }, (_, i) => ({ key: `task-${i}`, task: `explicit task ${i}` })) } });
      assert.equal(result.status, 200); assert.equal(result.data.ok, true);
      const tasks = result.data.result.tasks;
      await until(() => prompted === count);
      for (const task of tasks) service.settle(scope, task.taskId,
        { state: 'completed', result: { summary }, cleanup: 'confirmed' });
      return tasks;
    },
    append(rows, { durable = false } = {}) {
      const entries = structuredClone(native.entries); let leafId = native.leafId;
      for (const row of rows) {
        const id = `custom-${entries.length}`;
        entries.push({ type: 'custom_message', id, parentId: leafId, timestamp, customType: 'pi-gui-subagent-delivery',
          content: JSON.stringify({ deliveryId: row.deliveryId, digest: row.digest, summary: row.summary }) });
        leafId = id;
      }
      native = { entries, leafId };
      if (durable) persist();
    },
    persist,
    siblingBranch() {
      const id = `sibling-${native.entries.length}`;
      native.entries.push({ type: 'message', id, parentId: 'assistant-1', timestamp,
        message: { role: 'assistant', content: [{ type: 'text', text: 'different branch' }] } });
      native.leafId = id;
      persist();
    },
    startExtension({ loseRecordedAck = false } = {}) {
      const hooks = new Map(), messages = [], polls = [], acknowledgements = [], waits = [], rejected = [];
      let lostRecordedAck = false;
      const ctx = { cwd: dataDir, isIdle: () => false, sessionManager: {
        getSessionId: () => sessionId, getLeafId: () => native.leafId,
        getBranch: () => activePath(native.entries, native.leafId),
      } };
      extension = installSubagentExtension({
        on: (name, handler) => hooks.set(name, handler), registerTool() {},
        // Match public Pi: busy followUp enqueues, returns void and does NOT
        // append a custom_message until the current turn drains its queue.
        sendMessage(message, options) { messages.push({ message, options }); },
      }, { url: spec.env.PI_GUI_SUBAGENT_URL, token: spec.env.PI_GUI_SUBAGENT_TOKEN },
      async (connection, action, body, options) => {
        if (action === 'deliveries') waits.push(body.waitMs);
        let response;
        try { response = await subagentTransport(connection, action, body, options); }
        catch (error) {
          if (action === 'ack') rejected.push({ deliveryId: body.deliveryId, code: error.code });
          throw error;
        }
        if (action === 'deliveries') polls.push(response.deliveries);
        if (action === 'ack') acknowledgements.push({ ...body, state: response.state });
        if (action === 'ack' && response.state === 'recorded' && loseRecordedAck && !lostRecordedAck) {
          lostRecordedAck = true;
          throw Object.assign(Error('fixture_lost_recorded_response'), { code: 'unavailable' });
        }
        return response;
      });
      assert.equal(hooks.get('session_start')({ type: 'session_start', reason: 'startup' }, ctx), undefined);
      return { messages, polls, acknowledgements, waits, rejected,
        get lostRecordedAck() { return lostRecordedAck; }, get rows() {
        return messages.map(({ message }) => JSON.parse(message.content));
      } };
    },
    get ackCalls() { return ackCalls; },
    deactivate() { active = false; },
    changeSession() { liveSessionId = randomUUID(); },
    changeLaunch() { launchId = 'fixture-launch-2'; },
  };
}

test('service rows cross the actual bridge and only matching live AND durable proof records the ledger', async t => {
  const h = await fixture(t);
  await h.complete(1, 'verified fixture result');
  const response = await h.send('/deliveries', { waitMs: 0 });
  assert.equal(response.status, 200); assert.equal(response.data.ok, true);
  const [row] = response.data.deliveries;
  assert.deepEqual(Object.keys(row).sort(), ['contentDigest', 'deliveryId', 'digest', 'summary']);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'inflight');
  const receipt = { deliveryId: row.deliveryId, digest: row.digest, contentDigest: row.contentDigest };
  h.append([row]);
  assert.deepEqual((await h.send('/ack', receipt)).data, { ok: true, state: 'unknown' });
  assert.equal(h.ackCalls, 0, 'memory-only append cannot reach the durable commit callback');
  assert.deepEqual(await h.service.confirmDelivery(h.scope, receipt), { state: 'delivery_unknown' });
  assert.deepEqual((await h.send('/deliveries', { waitMs: 0 })).data.deliveries, []);
  h.persist();
  assert.deepEqual((await h.send('/ack', receipt)).data, { ok: true, state: 'recorded' });
  assert.equal(h.ackCalls, 1);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'recorded');
  assert.deepEqual((await h.send('/deliveries', { waitMs: 0 })).data.deliveries, []);
});

test('escaped service summaries stay below the HTTP budget without claiming or resending later rows', async t => {
  const h = await fixture(t);
  await h.complete(4, 'R' + '\t'.repeat(8191));
  const first = await h.send('/deliveries', { waitMs: 0 });
  assert.equal(first.status, 200); assert.equal(first.data.ok, true);
  assert.equal(first.data.deliveries.length, 3); assert.ok(first.bytes < 64 * 1024);
  assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state), ['inflight', 'inflight', 'inflight', 'pending']);
  assert.deepEqual((await h.send('/deliveries', { waitMs: 0 })).data.deliveries, []);
  h.append(first.data.deliveries, { durable: true });
  for (const row of first.data.deliveries) assert.deepEqual(await h.bridge.reconcileDelivery(row), { state: 'recorded' });
  const second = await h.send('/deliveries', { waitMs: 0 });
  assert.equal(second.data.deliveries.length, 1);
  assert.equal(first.data.deliveries.some(row => row.deliveryId === second.data.deliveries[0].deliveryId), false);
  assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state), ['recorded', 'recorded', 'recorded', 'inflight']);
  h.bridge.invalidate('parent_stopped');
  assert.equal(h.store.listRoots()[0].closed, true);
  assert.equal(h.store.listRoots()[0].deliveries.at(-1).state, 'disposed');
  assert.equal((await h.send('/hello')).status, 403);
});

test('production Extension poll reconciles a later durable append and releases the next pending delivery once', async t => {
  const h = await fixture(t);
  await h.complete(5, 'busy followUp result');
  const extension = h.startExtension();
  await until(() => new Set(extension.acknowledgements.map(row => row.deliveryId)).size === 4);
  assert.equal(extension.messages.length, 4);
  assert.ok(extension.messages.every(row => row.message.customType === 'pi-gui-subagent-delivery'));
  assert.ok(extension.messages.every(row => JSON.stringify(row.options) === JSON.stringify({ deliverAs: 'followUp' })));
  assert.ok(extension.acknowledgements.every(row => row.state === 'unknown'));
  assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state), ['inflight', 'inflight', 'inflight', 'inflight', 'pending']);

  let previousPolls = extension.polls.length;
  await until(() => extension.polls.length > previousPolls);
  assert.equal(h.ackCalls, 0, 'queued void send does not supply live or durable proof');
  assert.equal(extension.messages.length, 4, 'unknown inflight never re-enqueues');
  h.append(extension.rows);
  previousPolls = extension.polls.length;
  await until(() => extension.polls.length > previousPolls);
  assert.equal(h.ackCalls, 0, 'memory-only append cannot record via production poll');
  assert.equal(extension.messages.length, 4);
  const { deliveryId, digest, contentDigest } = extension.acknowledgements[0];
  assert.deepEqual(await h.service.confirmDelivery(h.scope, { deliveryId, digest, contentDigest }), { state: 'delivery_unknown' });
  assert.equal((await h.send('/ack', { deliveryId, digest, contentDigest: '0'.repeat(64) })).status, 400,
    'a forged outbox digest cannot replace the immutable receipt being retried');
  previousPolls = extension.polls.length;
  await until(() => extension.polls.length > previousPolls);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'delivery_unknown', 'unknown is never reset to pending');
  assert.equal(extension.messages.length, 4);

  h.persist();
  previousPolls = extension.polls.length;
  await until(() => extension.polls.length > previousPolls);
  assert.deepEqual(h.store.listRoots()[0].deliveries.slice(0, 4).map(row => row.state),
    ['recorded', 'recorded', 'recorded', 'recorded'], 'a production poll must reconcile the later durable append');
  await until(() => new Set(extension.acknowledgements.map(row => row.deliveryId)).size === 5);
  assert.equal(h.ackCalls, 4);
  assert.equal(extension.messages.length, 5);
  assert.equal(new Set(extension.rows.map(row => row.deliveryId)).size, 5, 'each delivery is sent once');
  assert.equal(extension.polls.at(-1).length, 1, 'only the remaining pending delivery is claimed');
  assert.equal(extension.acknowledgements.at(-1).state, 'unknown');
  h.append(extension.rows.slice(4), { durable: true });
  await until(() => h.store.listRoots()[0].deliveries.every(row => row.state === 'recorded'));
  assert.equal(h.ackCalls, 5);
  assert.equal(extension.messages.length, 5);
});

test('a lost recorded HTTP response retires only the retry receipt and restores long polling without another send', async t => {
  const h = await fixture(t);
  await h.complete(1, 'durable receipt response lost');
  const extension = h.startExtension({ loseRecordedAck: true });
  await until(() => extension.acknowledgements.length >= 1);
  assert.equal(extension.acknowledgements[0].state, 'unknown');
  h.append(extension.rows, { durable: true });
  await until(() => extension.lostRecordedAck && extension.rejected.length === 1 && extension.waits.at(-1) === 25_000);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'recorded');
  assert.equal(h.ackCalls, 1);
  assert.deepEqual(extension.rejected, [{ deliveryId: extension.rows[0].deliveryId, code: 'invalid_request' }]);
  assert.equal(extension.messages.length, 1);
});

for (const fault of ['wrong digest', 'sibling branch', 'changed scope', 'changed session', 'changed launch']) {
  test(`production poll rejects ${fault} proof without resending or claiming blocked pending rows`, async t => {
    const h = await fixture(t);
    await h.complete(5, 'fault guarded result');
    const extension = h.startExtension();
    await until(() => new Set(extension.acknowledgements.map(row => row.deliveryId)).size === 4);
    assert.ok(extension.acknowledgements.every(row => row.state === 'unknown'));
    const rows = extension.rows;
    h.append(fault === 'wrong digest' ? rows.map(row => ({ ...row, digest: '0'.repeat(64) })) : rows, { durable: true });
    if (fault === 'sibling branch') h.siblingBranch();
    if (fault === 'changed scope') h.deactivate();
    if (fault === 'changed session') h.changeSession();
    if (fault === 'changed launch') h.changeLaunch();
    if (fault.startsWith('changed')) {
      await until(() => h.bridge.status().prepared === false);
      assert.equal(h.store.listRoots()[0].closed, true);
    } else {
      const previousPolls = extension.polls.length;
      await until(() => extension.polls.length >= previousPolls + 2);
      assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state), ['inflight', 'inflight', 'inflight', 'inflight', 'pending']);
      assert.ok(extension.polls.slice(previousPolls).every(batch => batch.length === 0));
    }
    assert.equal(h.ackCalls, 0);
    assert.equal(h.store.listRoots()[0].deliveries.some(row => row.state === 'recorded'), false);
    assert.equal(extension.messages.length, 4);
    assert.equal(new Set(extension.rows.map(row => row.deliveryId)).size, 4);
  });
}
