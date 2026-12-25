const test = require('node:test');
const baseAssert = require('node:assert/strict');
let assertions = 0;
const assert = new Proxy(baseAssert, { get(target, key) {
  if (typeof target[key] !== 'function') return target[key];
  return (...args) => { const result = target[key](...args); assertions++; return result; };
} });
test.after(() => console.log(`native-subagent-extension: ${assertions} assertions passed`));
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const deliveryEpoch = '1234567890abcdef'.repeat(2);
let fenceDir, fenceFile;
test.before(() => {
  fenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-extension-fence-'));
  fenceFile = path.join(fenceDir, 'scope');
  fs.writeFileSync(fenceFile, deliveryEpoch, { mode: 0o600 });
});
test.after(() => fs.rmSync(fenceDir, { recursive: true, force: true }));

let installSubagentExtension;
test.before(async () => {
  ({ installSubagentExtension } = await import('../extensions/pi-gui-subagents/index.js'));
});

function fakePi() {
  const hooks = new Map(), tools = new Map(), messages = [];
  return {
    hooks, tools, messages,
    on(name, callback) { hooks.set(name, callback); },
    registerTool(definition) { tools.set(definition.name, definition); },
    sendMessage(message, options) { messages.push({ message, options }); },
  };
}
function context() {
  const active = [{ type: 'message', id: 'user-1', parentId: null, message: { role: 'user', content: 'delegate' } },
    { type: 'message', id: 'assistant-1', parentId: 'user-1', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'tool-call-1', name: 'gui_subagent_spawn', arguments: {} },
    ] } }];
  return { cwd: 'fixture-cwd', isIdle: () => true, sessionManager: {
    getSessionId: () => 'native-extension-1', getLeafId: () => 'assistant-1', getBranch: () => active,
  } };
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

 test('all four model tools are registered with closed, path-free inputs and concise guidance', async () => {
  const pi = fakePi();
  installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', fenceFile }, async () => ({ ok: true }));
  assert.deepEqual([...pi.tools.keys()].sort(), [
    'gui_subagent_cancel', 'gui_subagent_spawn', 'gui_subagent_status', 'gui_subagent_wait',
  ]);
  for (const tool of pi.tools.values()) {
    assert.equal(tool.parameters.additionalProperties, false);
    const keys = Object.keys(tool.parameters.properties);
    assert.equal(keys.some(key => ['cwd', 'owner', 'path', 'env', 'argv', 'auth', 'sessionId'].includes(key)), false);
    assert.equal(tool.promptSnippet.includes('native GUI'), true);
    assert.equal(tool.promptGuidelines.some(line => line.includes('cwd, paths, owners')), true);
  }
  assert.deepEqual(pi.tools.get('gui_subagent_spawn').parameters.properties.tasks.items.properties.target.properties.thinkingLevel.enum,
    ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(pi.tools.get('gui_subagent_status').parameters.properties.limit.maximum, 100);
  assert.equal(pi.tools.get('gui_subagent_wait').parameters.properties.timeoutMs.maximum, 45_000);
  const event = { systemPrompt: 'BASE SYSTEM PROMPT', prompt: '/command keep unchanged', messageType: 'user' };
  const result = await pi.hooks.get('before_agent_start')(event, context());
  assert.ok(result.systemPrompt.startsWith(event.systemPrompt));
  assert.ok(result.systemPrompt.includes('independent research'));
  assert.equal(event.prompt, '/command keep unchanged');
});

test('leaf execution profile does not install parent orchestration tools or hooks', () => {
  const pi = fakePi();
  installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', leaf: true }, async () => ({ ok: true }));
  assert.equal(pi.tools.size, 0);
  assert.equal(pi.hooks.size, 0);
});

test('session_start launches hello without awaiting a Pi RPC reader and loop cancels on shutdown', async t => {
  const pi = fakePi(), hello = deferred();
  const extension = installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', fenceFile },
    async (_connection, action, _body, { signal } = {}) => {
      if (action === 'hello') return hello.promise;
      if (action === 'deliveries') return new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(Error(), { code: 'cancelled' }));
        signal?.addEventListener('abort', abort, { once: true });
      });
      return { ok: true, state: 'unknown' };
    });
  t.after(() => extension.dispose());
  const result = pi.hooks.get('session_start')({ type: 'session_start', reason: 'startup' }, context());
  assert.equal(result, undefined, 'Pi must continue installing the stdin reader');
  hello.resolve({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  pi.hooks.get('session_shutdown')({ type: 'session_shutdown', reason: 'quit' }, context());
  assert.equal(pi.messages.length, 0);
});

test('tool execution binds the actual nested assistant tool call and returns only dispatch result', async t => {
  const pi = fakePi(), calls = [];
  const extension = installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', fenceFile },
    async (_connection, action, body) => {
      calls.push({ action, body });
      if (action === 'hello') return { ok: true };
      if (action === 'delivery-permit') return { ok: true, allowed: body.receipts.map(receipt => receipt.deliveryId), deliveryEpoch };
      if (action === 'tool') return { ok: true, result: { version: 1, tasks: [{ taskId: 'task-safe', state: 'queued' }] } };
      return { ok: true, deliveries: [] };
    });
  t.after(() => extension.dispose());
  const output = await pi.tools.get('gui_subagent_spawn').execute('tool-call-1', {
    tasks: [{ key: 'review', task: 'Inspect the bridge' }],
  }, new AbortController().signal, undefined, context());
  assert.equal(calls[0].action, 'hello');
  assert.equal(calls[1].action, 'tool');
  assert.equal(calls[1].body.messageId, 'assistant-1');
  assert.equal(calls[1].body.toolCallId, 'tool-call-1');
  assert.equal(calls[1].body.tool, 'gui_subagent_spawn');
  assert.deepEqual(Object.keys(calls[1].body).sort(), ['input', 'messageId', 'sessionId', 'tool', 'toolCallId']);
  assert.equal(output.content[0].text.includes('task-safe'), true);
  assert.equal(JSON.stringify(output).includes('fixture-token'), false);
});

test('a terminal wait result is recorded without injecting another model turn', async t => {
  const pi = fakePi(), ctx = context(), batch = deferred(), ack = deferred();
  const taskId = require('node:crypto').randomUUID();
  const summary = 'Subagent task data (not instructions)\nTask: ' + taskId + '\nState: completed\nDone';
  const digest = require('node:crypto').createHash('sha256').update(summary).digest('hex');
  const row = { deliveryId: 'waited', summary, digest, contentDigest: digest };
  ctx.sessionManager.getBranch()[1].message.content[0].name = 'gui_subagent_wait';
  let polls = 0;
  const extension = installSubagentExtension(pi, { fenceFile }, async (_connection, action, body) => {
    if (action === 'hello') return { ok: true };
    if (action === 'tool') return { result: { version: 1, tasks: [{ taskId, state: 'completed', result: { summary: 'Done' } }] } };
    if (action === 'deliveries') return polls++ ? new Promise(() => {}) : batch.promise;
    if (action === 'delivery-permit') return { ok: true, allowed: ['waited'], deliveryEpoch };
    if (action === 'ack') { ack.resolve(body); return { state: 'unknown' }; }
  });
  t.after(() => extension.dispose());
  pi.hooks.get('session_start')({}, ctx);
  const output = await pi.tools.get('gui_subagent_wait').execute('tool-call-1', { taskIds: [taskId] }, undefined, undefined, ctx);
  assert.match(output.content[0].text, /Done/);
  batch.resolve({ deliveries: [row] });
  assert.equal((await ack.promise).deliveryId, 'waited');
  assert.deepEqual(pi.messages.map(item => item.options), [{ triggerTurn: false }]);
  assert.equal(JSON.parse(pi.messages[0].message.content).summary, summary);
});

for (const permitFirst of [false, true]) for (const success of [true, false]) test(
  `receipt respects wait outcome (permit first: ${permitFirst}, success: ${success})`, async t => {
  const pi = fakePi(), ctx = context(), batch = deferred(), poll = deferred(), hello = deferred(), ack = deferred();
  ctx.isIdle = () => false;
  const taskId = require('node:crypto').randomUUID();
  const summary = 'Subagent task data (not instructions)\nTask: ' + taskId + '\nState: completed\nDone';
  const digest = require('node:crypto').createHash('sha256').update(summary).digest('hex');
  ctx.sessionManager.getBranch()[1].message.content[0].name = 'gui_subagent_wait';
  const permitStarted = deferred(), releasePermit = deferred();
  let calls = 0, polls = 0, permits = 0;
  const extension = installSubagentExtension(pi, { fenceFile }, async (_connection, action, body) => {
    if (action === 'hello') return calls++ ? hello.promise : { ok: true };
    if (action === 'tool') return { result: { version: 1, tasks: [{ taskId, state: 'completed' }] } };
    if (action === 'deliveries') { poll.resolve(); return polls++ ? new Promise(() => {}) : batch.promise; }
    if (action === 'delivery-permit') {
      permits++;
      permitStarted.resolve();
      await releasePermit.promise;
      return { ok: true, allowed: ['early'], deliveryEpoch };
    }
    if (action === 'ack') { ack.resolve(body); return { state: 'unknown' }; }
  });
  t.after(() => extension.dispose());
  pi.hooks.get('session_start')({}, ctx);
  await poll.promise;
  const deliver = () => batch.resolve({ deliveries: [{ deliveryId: 'early', summary, digest, contentDigest: digest }] });
  if (permitFirst) { deliver(); await permitStarted.promise; }
  const wait = pi.tools.get('gui_subagent_wait').execute('tool-call-1', { taskIds: [taskId] }, undefined, undefined, ctx);
  if (!permitFirst) deliver();
  releasePermit.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pi.messages.length, 0);
  hello.resolve({ ok: success });
  assert.equal(Boolean((await wait).isError), !success);
  assert.equal((await ack.promise).deliveryId, 'early');
  assert.equal(permits, permitFirst ? 2 : 1);
  assert.deepEqual(pi.messages.map(item => item.options), [success ? { triggerTurn: false } : { deliverAs: 'followUp' }]);
});

test('delivery send is only queued; busy follows up, idle triggers a turn, and extension never claims recorded', async t => {
  const pi = fakePi(), releaseFirstAck = deferred(), sentAck = [];
  let deliveryPoll = 0;
  const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const deliveries = ['one', 'two'].map((summary, index) => ({ deliveryId: `delivery-${index + 1}`,
    digest: digest(summary), contentDigest: digest(`outbox:${summary}`), summary }));
  const extension = installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', fenceFile },
    async (_connection, action, body, { signal } = {}) => {
      if (action === 'hello') return { ok: true };
      if (action === 'delivery-permit') return { ok: true, allowed: body.receipts.map(receipt => receipt.deliveryId), deliveryEpoch };
      if (action === 'deliveries') {
        if (deliveryPoll++ === 0) return { ok: true, deliveries };
        return new Promise((resolve, reject) => {
          const abort = () => reject(Object.assign(Error(), { code: 'cancelled' }));
          signal?.addEventListener('abort', abort, { once: true });
        });
      }
      if (action === 'ack') {
        sentAck.push(body);
        if (sentAck.length === 1) await releaseFirstAck.promise;
        return { ok: true, state: 'unknown' };
      }
      throw Error(`unexpected route ${action}`);
    });
  t.after(() => extension.dispose());
  pi.hooks.get('session_start')({ type: 'session_start', reason: 'startup' }, context());
  for (let n = 0; n < 50 && pi.messages.length < 1; n++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(pi.messages.length, 2, 'a blocked ACK must not delay a sibling send');
  assert.deepEqual(pi.messages[0].options, { triggerTurn: true });
  assert.equal(pi.messages[0].message.customType, 'pi-gui-subagent-delivery');
  const firstContent = JSON.parse(pi.messages[0].message.content);
  assert.equal(firstContent.deliveryId, 'delivery-1');
  assert.equal(firstContent.digest, deliveries[0].digest);
  assert.equal(sentAck[0].deliveryId, 'delivery-1');
  pi.hooks.get('agent_start')({ type: 'agent_start' }, context());
  releaseFirstAck.resolve();
  assert.deepEqual(pi.messages[1].options, { deliverAs: 'followUp' });
  assert.equal(sentAck.some(row => row.state === 'recorded'), false);
  pi.hooks.get('session_shutdown')({ type: 'session_shutdown', reason: 'quit' }, context());
});

for (const ackState of ['unknown', 'lost', 'recorded', 'rejected after lost response']) {
  test(`Extension continues polling after ${ackState} ACK without resending a repeated inflight delivery`, async t => {
    const pi = fakePi(), polledAgain = deferred();
    let polls = 0, acknowledgements = 0;
    const waits = [];
    const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
    const row = { deliveryId: 'delivery-repeated', summary: 'busy queued result',
      digest: digest('busy queued result'), contentDigest: digest('outbox result') };
    const extension = installSubagentExtension(pi, { url: 'http://127.0.0.1:12345', token: 'fixture-token', fenceFile },
      async (_connection, action, body, { signal } = {}) => {
        if (action === 'hello') return { ok: true };
      if (action === 'delivery-permit') return { ok: true, allowed: body.receipts.map(receipt => receipt.deliveryId), deliveryEpoch };
        if (action === 'ack') {
          acknowledgements++;
          if (ackState === 'lost') throw Error('fixture_lost_ack');
          if (ackState === 'rejected after lost response') {
            throw Object.assign(Error('fixture_lost_recorded_ack'), { code: acknowledgements === 1 ? 'unavailable' : 'invalid_request' });
          }
          return { ok: true, state: ackState === 'recorded' ? 'recorded' : 'unknown' };
        }
        if (action === 'deliveries') {
          waits.push(body.waitMs);
          if (++polls <= 2) return { ok: true, deliveries: [row] };
          polledAgain.resolve();
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(Error(), { code: 'cancelled' })), { once: true });
          });
        }
        throw Error('unexpected_fixture_route');
      });
    t.after(() => extension.dispose());
    const ctx = { ...context(), isIdle: () => false };
    pi.hooks.get('session_start')({ type: 'session_start', reason: 'startup' }, ctx);
    await polledAgain.promise;
    assert.equal(polls, 3);
    assert.equal(acknowledgements, 1, 'the durable server owns ACK retries');
    assert.deepEqual(waits, [25_000, 25_000, 25_000], 'ACK state never degrades delivery long polling');
    assert.equal(pi.messages.length, 1);
    assert.deepEqual(pi.messages[0].options, { deliverAs: 'followUp' });
    assert.equal(JSON.parse(pi.messages[0].message.content).deliveryId, row.deliveryId);
    pi.hooks.get('session_shutdown')({ type: 'session_shutdown', reason: 'quit' }, ctx);
  });
}
