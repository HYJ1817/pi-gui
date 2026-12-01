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
  let liveSessionId = sessionId, launchId = 'fixture-launch-1', readHook, failAck = new Set();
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
    readState: async () => ({ sessionId: liveSessionId }), readEntries: async () => { const snapshot = structuredClone(native); readHook?.(); return snapshot; },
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
    deliveryReceipt: (value, receipt) => service.deliveryReceipt(value, receipt),
    reconciliationReceipts: (value, offset, limit) => service.reconciliationReceipts(value, offset, limit),
    ack: async (value, receipt) => {
      ackCalls++;
      if (failAck.has(receipt.deliveryId)) throw Error('fixture_ledger_write_failed');
      return (await service.confirmDelivery(value, receipt)).state === 'recorded';
    },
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
    startExtension({ loseRecordedAck = false, idle = false, onSend = null, holdBatch = null, holdPermit = null } = {}) {
      const hooks = new Map(), messages = [], polls = [], acknowledgements = [], waits = [], rejected = [], permits = [];
      let lostRecordedAck = false;
      const ctx = { cwd: dataDir, isIdle: () => idle, sessionManager: {
        getSessionId: () => sessionId, getLeafId: () => native.leafId,
        getBranch: () => activePath(native.entries, native.leafId),
      } };
      extension = installSubagentExtension({
        on: (name, handler) => hooks.set(name, handler), registerTool() {},
        // Match public Pi: busy followUp enqueues, returns void and does NOT
        // append a custom_message until the current turn drains its queue.
        sendMessage(message, options) { messages.push({ message, options }); onSend?.(JSON.parse(message.content)); },
      }, { url: spec.env.PI_GUI_SUBAGENT_URL, token: spec.env.PI_GUI_SUBAGENT_TOKEN, fenceFile: spec.env.PI_GUI_SUBAGENT_FENCE },
      async (connection, action, body, options) => {
        if (action === 'deliveries') waits.push(body.waitMs);
        let response;
        try { response = await subagentTransport(connection, action, body, options); }
        catch (error) {
          if (action === 'ack') rejected.push({ deliveryId: body.deliveryId, code: error.code });
          if (action === 'delivery-permit') permits.push(false);
          throw error;
        }
        if (action === 'deliveries') {
          polls.push(response.deliveries);
          if (response.deliveries.length) await holdBatch?.();
        }
        if (action === 'delivery-permit') { permits.push(true); await holdPermit?.(); }
        if (action === 'ack') acknowledgements.push({ ...body, state: response.state });
        if (action === 'ack' && response.state === 'recorded' && loseRecordedAck && !lostRecordedAck) {
          lostRecordedAck = true;
          throw Object.assign(Error('fixture_lost_recorded_response'), { code: 'unavailable' });
        }
        return response;
      });
      assert.equal(hooks.get('session_start')({ type: 'session_start', reason: 'startup' }, ctx), undefined);
      return { messages, polls, acknowledgements, waits, rejected, hooks, ctx, permits,
        get lostRecordedAck() { return lostRecordedAck; }, get rows() {
        return messages.map(({ message }) => JSON.parse(message.content));
      } };
    },
    fenceFile: spec.env.PI_GUI_SUBAGENT_FENCE,
    get ackCalls() { return ackCalls; },
    failAck,
    onNextRead(run) { readHook = () => { readHook = null; run(); }; },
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
  const second = await h.send('/deliveries', { waitMs: 0 });
  assert.equal(second.data.deliveries.length, 1, 'unconfirmed deliveries cannot block a new batch');
  assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state),
    ['delivery_unknown', 'delivery_unknown', 'delivery_unknown', 'inflight']);
  h.append(first.data.deliveries, { durable: true });
  for (const row of first.data.deliveries) assert.deepEqual(await h.bridge.reconcileDelivery(row), { state: 'recorded' });
  assert.equal(second.data.deliveries.length, 1);
  assert.equal(first.data.deliveries.some(row => row.deliveryId === second.data.deliveries[0].deliveryId), false);
  assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state), ['recorded', 'recorded', 'recorded', 'inflight']);
  h.bridge.invalidate('parent_stopped');
  assert.equal(h.store.listRoots()[0].closed, true);
  assert.equal(h.store.listRoots()[0].deliveries.at(-1).state, 'disposed');
  assert.equal((await h.send('/hello')).status, 403);
});

test('busy Extension delivers several batches while one proof or persistence attempt fails', async t => {
  const h = await fixture(t);
  await h.complete(10, 'busy followUp result');
  const extension = h.startExtension();
  await until(() => extension.messages.length === 10);
  assert.deepEqual(extension.polls.filter(batch => batch.length).map(batch => batch.length), [4, 4, 2]);
  assert.ok(extension.messages.every(row => row.message.customType === 'pi-gui-subagent-delivery'));
  assert.ok(extension.messages.every(row => JSON.stringify(row.options) === JSON.stringify({ deliverAs: 'followUp' })));
  assert.equal(new Set(extension.rows.map(row => row.deliveryId)).size, 10);
  assert.equal(h.ackCalls, 0, 'queued void send is not evidence');
  const [late, writeFailure, ...good] = extension.rows;
  h.failAck.add(writeFailure.deliveryId);
  h.append([writeFailure, ...good]);
  const receiptOf = ({ summary, ...receipt }) => ({ ...receipt, contentDigest: receipt.digest });
  assert.equal((await h.send('/ack', receiptOf(good[0]))).data.state, 'unknown', 'memory-only is not durable');
  assert.equal((await h.send('/ack', { ...receiptOf(good[0]), contentDigest: '0'.repeat(64) })).status, 400);
  h.persist();
  await until(() => h.store.listRoots()[0].deliveries.filter(row => row.state === 'recorded').length === 8);
  const read = id => h.store.listRoots()[0].deliveries.find(row => row.deliveryId === id).state;
  assert.equal(read(late.deliveryId), 'delivery_unknown');
  assert.equal(read(writeFailure.deliveryId), 'delivery_unknown');
  h.append([late], { durable: true });
  h.failAck.delete(writeFailure.deliveryId);
  assert.deepEqual((await h.send('/ack', receiptOf(late))).data, { ok: true, state: 'recorded' });
  assert.deepEqual((await h.send('/ack', receiptOf(writeFailure))).data, { ok: true, state: 'recorded' });
  assert.equal(extension.messages.length, 10);
});

test('an idle batch that loses its recorded ACK response remains recorded and never wakes twice', async t => {
  const h = await fixture(t);
  await h.complete(1, 'durable receipt response lost');
  const extension = h.startExtension({ idle: true, loseRecordedAck: true, onSend: row => h.append([row], { durable: true }) });
  await until(() => extension.lostRecordedAck);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'recorded');
  assert.equal(h.ackCalls, 1);
  const { deliveryId, digest, contentDigest } = extension.acknowledgements[0];
  assert.deepEqual((await h.send('/ack', { deliveryId, digest, contentDigest })).data, { ok: true, state: 'recorded' });
  assert.equal(h.ackCalls, 1, 'recorded response reads the committed ledger without repeating proof');
  assert.deepEqual(extension.messages.map(row => row.options), [{ triggerTurn: true }]);
});

test('Stop discards an already serialized batch received late by an idle Extension', async t => {
  const h = await fixture(t);
  await h.complete(2, 'cannot wake after Stop');
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const extension = h.startExtension({ idle: true, holdBatch: () => hold });
  await until(() => extension.polls.length && extension.polls[0].length === 2);
  h.bridge.suspend('parent_stopped');
  assert.equal(h.store.listRoots()[0].closed, true);
  release();
  await until(() => extension.permits.includes(false));
  assert.equal(extension.messages.length, 0);
  assert.equal(h.store.listRoots()[0].deliveries.every(row => row.state === 'disposed'), true);
});

for (const nextTurn of ['still idle', 'new user turn']) {
test('a serialized permit cannot inject a result after Stop: ' + nextTurn, async t => {
  const h = await fixture(t);
  await h.complete(1, 'old turn result');
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const extension = h.startExtension({ idle: true, holdPermit: () => hold });
  await until(() => extension.permits.length === 1);
  h.bridge.suspend('parent_stopped');
  assert.equal(fs.existsSync(h.fenceFile), false);
  if (nextTurn === 'new user turn') {
    assert.equal(h.bridge.resume(), true);
    // Pi emits no agent_settled for an already idle Stop.
    await extension.hooks.get('before_agent_start')({ messageType: 'user' }, extension.ctx);
    extension.hooks.get('agent_start')();
  }
  release();
  await until(() => extension.waits.length > 1);
  assert.deepEqual(extension.messages, []);
  assert.equal(h.store.listRoots()[0].deliveries[0].state, 'disposed');
});
}

test('a native append between ACK evidence reads keeps the parent and later results live', async t => {
  const h = await fixture(t);
  await h.complete(5, 'native branch can advance during proof');
  const batch = (await h.send('/deliveries', { waitMs: 0 })).data.deliveries;
  const [row] = batch;
  h.onNextRead(() => h.append([row], { durable: true }));
  const { summary, ...receipt } = row;
  assert.deepEqual((await h.send('/ack', receipt)).data, { ok: true, state: 'unknown' });
  assert.equal(h.bridge.status().verified, true);
  assert.equal(h.store.listRoots()[0].closed, false);
  h.onNextRead(() => { throw Object.assign(Error('fixture RPC timeout'), { code: 'native_history_unavailable' }); });
  assert.deepEqual((await h.send('/ack', receipt)).data, { ok: true, state: 'unknown' });
  assert.equal(h.bridge.status().verified, true);
  assert.equal((await h.send('/deliveries', { waitMs: 0 })).data.deliveries.length, 1);
  assert.deepEqual((await h.send('/ack', receipt)).data, { ok: true, state: 'recorded' });
});

test('delivery and ACK cannot cross authenticated native parents', async t => {
  const a = await fixture(t), b = await fixture(t);
  await Promise.all([a.complete(1, 'parent A'), b.complete(1, 'parent B')]);
  const [rowA] = (await a.send('/deliveries', { waitMs: 0 })).data.deliveries;
  const [rowB] = (await b.send('/deliveries', { waitMs: 0 })).data.deliveries;
  const { summary, ...receiptA } = rowA;
  assert.notEqual(rowA.deliveryId, rowB.deliveryId);
  assert.equal((await b.send('/ack', receiptA)).status, 400);
  assert.equal((await b.send('/delivery-permit', { receipts: [receiptA] })).status, 409);
  a.append([rowA], { durable: true });
  assert.equal((await a.send('/ack', receiptA)).data.state, 'recorded');
  assert.equal(b.store.listRoots()[0].deliveries[0].state, 'inflight');
});

test('a rejected permit only excludes its own row', async t => {
  const h = await fixture(t);
  await h.complete(2, 'independent delivery permit');
  const [bad, good] = (await h.send('/deliveries', { waitMs: 0 })).data.deliveries;
  const { summary: badSummary, ...badReceipt } = bad;
  const { summary: goodSummary, ...goodReceipt } = good;
  const permit = await h.send('/delivery-permit', {
    receipts: [{ ...badReceipt, digest: '0'.repeat(64) }, goodReceipt],
  });
  assert.equal(permit.data.ok, true);
  assert.deepEqual(permit.data.allowed, [good.deliveryId]);
  assert.equal(permit.data.deliveryEpoch, fs.readFileSync(h.fenceFile, 'ascii'));
  assert.equal(h.store.listRoots()[0].deliveries.every(row => row.state === 'inflight'), true);
});

for (const fault of ['wrong digest', 'sibling branch', 'changed scope', 'changed session', 'changed launch']) {
  test('native proof rejects ' + fault + ' without re-enqueuing the original deliveries', async t => {
    const h = await fixture(t);
    await h.complete(5, 'fault guarded result');
    const rows = (await h.send('/deliveries', { waitMs: 0 })).data.deliveries;
    assert.equal(rows.length, 4);
    h.append(fault === 'wrong digest' ? rows.map(row => ({ ...row, digest: '0'.repeat(64) })) : rows, { durable: true });
    if (fault === 'sibling branch') h.siblingBranch();
    if (fault === 'changed scope') h.deactivate();
    if (fault === 'changed session') h.changeSession();
    if (fault === 'changed launch') h.changeLaunch();
    const { summary, ...receipt } = rows[0];
    const ack = await h.send('/ack', receipt);
    if (fault.startsWith('changed')) {
      assert.equal(ack.status, 409);
      assert.equal(h.bridge.status().prepared, false);
      assert.equal(h.store.listRoots()[0].closed, true);
    } else {
      assert.equal(ack.data.state, 'unknown');
      const next = (await h.send('/deliveries', { waitMs: 0 })).data.deliveries;
      assert.equal(next.length, 1);
      assert.ok(rows.every(row => row.deliveryId !== next[0].deliveryId));
      assert.deepEqual(h.store.listRoots()[0].deliveries.map(row => row.state),
        ['delivery_unknown', 'delivery_unknown', 'delivery_unknown', 'delivery_unknown', 'inflight']);
      assert.deepEqual((await h.send('/deliveries', { waitMs: 0 })).data.deliveries, []);
    }
    assert.equal(h.ackCalls, 0);
    assert.equal(h.store.listRoots()[0].deliveries.some(row => row.state === 'recorded'), false);
  });
}
