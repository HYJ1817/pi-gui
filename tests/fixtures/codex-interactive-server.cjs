'use strict';
// initialize response shape and remoteControl/status/changed are sanitized from
// codex-cli 0.180.0 --stdio on Windows with an empty CODEX_HOME. Client identity
// follows the initialize request except in explicit mismatch cases. Other frames
// are synthetic, shaped from that version's stable app-server generate-json-schema.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const mode = process.argv[2];
const native = mode.startsWith('native');
const cwd = process.cwd();
const home = process.env.CODEX_HOME;
const model = native ? 'provider/demo:small' : 'demo-small';
const provider = native ? 'configured-provider' : 'openai';
const threadId = '01933333-0000-7000-8000-000000000001';
const historyPath = path.join(home, 'turns.json');
const record = method => fs.appendFileSync(path.join(home, 'calls'), method + '\n');
const frame = value => JSON.stringify(value) + '\n';
const send = value => process.stdout.write(frame(value));
const notify = (method, params) => send({ method, params });
const secret = 'PRIVATE_FIXTURE_VALUE';
const turns = fs.existsSync(historyPath) ? JSON.parse(fs.readFileSync(historyPath, 'utf8')) : [];
const sandbox = native ? { type: 'dangerFullAccess' } : { type: 'readOnly', networkAccess: false };
const pending = new Map();
let ready = false;
let accounts = 0;
let catalogs = 0;
let running;
if (mode === 'descendant') {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'],
    { stdio: 'ignore', windowsHide: true, env: { SystemRoot: process.env.SystemRoot } });
  child.unref();
}
function thread() {
  return {
    id: threadId, sessionId: threadId, cliVersion: '0.180.0', modelProvider: provider, model,
    createdAt: 10, updatedAt: 11, projectId: 'project-test', cwd, ephemeral: false,
    preview: secret, source: 'cli', status: { type: 'idle' }, turns,
    ...(mode.startsWith('page-') ? { historyMode: 'paginated', turns: [] } : {}),
  };
}

function request(id, method, p, reply) {
  pending.set(id, reply);
  send({ id, method, params: { itemId: 'cmd', startedAtMs: 1, cwd, permissions: {}, ...p, serverName: secret } });
}

function dispatch({ id, method, params: p, result, error }) {
  if (!method) {
    assert(pending.has(id));
    assert.deepEqual(result ?? error, pending.get(id));
    pending.delete(id);
    record('deny-' + id);
    return;
  }
  record(method);
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    assert.equal(p.clientInfo.name, 'codex-tui');
    assert.equal(p.clientInfo.version, '0.180.0');
    if (mode === 'silent') return;
    if (mode === 'bad-json') return process.stdout.write('{' + secret + '\n');
    if (mode === 'invalid-utf8') return process.stdout.write(Buffer.from([0xff, 10]));
    if (mode === 'oversize') return process.stdout.write('x'.repeat(2200000));
    const windows = process.platform === 'win32';
    reply({
      userAgent: mode === 'wrong-client' ? 'pi_gui/0.180.0 unknown' :
        mode === 'old-client' ? 'codex/0.180.0 unknown (codex; 1.0.0)' :
        mode === 'version' ? 'codex-tui/0.179.0 unknown' :
        'codex-tui/0.180.0 (Windows 10.0.00000; x86_64) unknown (codex-tui; 0.180.0)',
      codexHome: mode === 'wrong-home' ? secret : home,
      platformFamily: windows ? 'windows' : 'unix', platformOs: windows ? 'windows' : process.platform,
    });
    notify('remoteControl/status/changed', { status: 'disabled', serverName: secret, installationId: secret, environmentId: null });
    return;
  }
  if (method === 'initialized') {
    ready = true;
    if (mode === 'native-initial-account') notify('account/updated', { authMode: 'chatgpt', reason: 'workspaceRoutingReady' });
    if (mode === 'native-early-change') notify('account/updated', { authMode: 'chatgpt' });
    if (mode === 'native-early-login') notify('account/login/completed', { success: true });
    if (mode === 'native-early-oauth') notify('account/gatewayOAuth/changed', { providerId: provider, status: 'succeeded' });
    return;
  }
  assert(ready);
  if (method === 'account/read') {
    assert.deepEqual(p, { refreshToken: false });
    accounts++;
    return reply({ requiresOpenaiAuth: mode !== 'native-local',
      userId: mode === 'native-api' || mode === 'native-local' ? null :
        mode === 'switch' && accounts > 2 ? 'another' : 'user-test',
      account: ['login', 'native-local', 'native-login'].includes(mode) ? null : mode === 'native-api' ?
        { type: 'apiKey' } : { type: 'chatgpt', email: secret, planType: 'plus' } });
  }
  if (method === 'config/read') {
    assert(native, 'read-only discovery must not inspect native configuration');
    assert.deepEqual(p, { cwd, includeLayers: false, excludeOrigins: true });
    return reply({ config: { model: mode === 'native-bad-config-model' ? secret + '\n' : model,
      model_provider: provider, ...(mode === 'native-initial-account' && { model_reasoning_effort: 'ultra', service_tier: 'default' }),
      ...(mode === 'native-new-effort' && { model_reasoning_effort: 'new-effort', service_tier: null }),
      api_key: secret }, origins: {} });
  }
  if (method === 'model/list') {
    if (p.cursor == null) catalogs++;
    if (mode === 'native-late-routing' && p.cursor == null) notify('account/updated', { authMode: 'chatgpt', reason: 'workspaceRoutingReady' });
    if (mode === 'native-late-change') notify('account/updated', { authMode: 'chatgpt', reason: 'unknown' });
    const name = p.cursor === null ? 'hidden' : mode === 'native-configured-model' ? 'catalog-only' :
      mode === 'removed' && catalogs > 1 ? 'replacement' : model;
    const levels = mode === 'native-initial-account' ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] :
      mode === 'native-effort' ? ['low', 'xhigh', secret] : [];
    return reply({ data: [{ id: 'catalog-' + name, model: name, displayName: 'Small', description: secret,
      hidden: name === 'hidden', isDefault: true, defaultReasoningEffort: 'low',
      supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort, description: secret })) }],
    nextCursor: p.cursor === null || mode === 'cursor' ? 'page-two' : null });
  }
  if (method === 'thread/turns/list') {
    assert.deepEqual(p, { threadId, itemsView: 'full', sortDirection: 'asc', cursor: p.cursor, limit: 32 });
    if (mode === 'paginated') return reply({ data: [{ ...turns[0], itemsView: 'summary' }], nextCursor: null });
    const index = p.cursor === null ? 0 : Number(p.cursor);
    return reply({ data: turns.slice(index, index + 1).map(t => ({ ...t, itemsView: 'full' })),
      nextCursor: mode === 'page-cycle' ? '1' : index + 1 < turns.length ? String(index + 1) : null });
  }
  if (method === 'thread/read') {
    assert.deepEqual(p, { threadId, includeTurns: true });
    const value = thread();
    if (mode === 'wrong-thread') value.id = 'unrelated';
    if (mode === 'paginated') value.historyMode = 'paginated';
    if (mode === 'old-cwd') value.cwd = home;
    if (mode === 'partial') value.turns = [{ id: 'old', itemsView: 'summary', status: 'completed', items: [] }];
    return reply({ thread: value });
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    assert.equal(p.approvalPolicy, 'never');
    assert.equal(p.sandbox, native ? 'danger-full-access' : 'read-only');
    if (native) assert.equal(Object.hasOwn(p, 'modelProvider'), false);
    assert.equal(p.approvalsReviewer, 'user');
    assert.equal(p.model, model);
    assert.equal(p.cwd, cwd);
    if (method === 'thread/resume') assert.equal(p.threadId, threadId);
    const value = thread();
    if (mode === 'resume-swap') value.id = 'wrong-thread';
    if (mode === 'changed-history') value.turns = [];
    reply({ thread: value, cwd, model: mode === 'wrong-model' ? 'different' : model, modelProvider: provider,
      approvalsReviewer: mode === 'auto-review' ? 'auto_review' : 'user', approvalPolicy: mode === 'approval' ? 'on-request' : 'never',
      sandbox: mode === 'network' ? { ...sandbox, networkAccess: true } : mode === 'write' ?
        { type: 'workspaceWrite', writableRoots: [], networkAccess: false } : sandbox });
    return;
  }
  if (method === 'turn/interrupt') {
    assert.deepEqual(p, running);
    if (native) request(9001, 'item/fileChange/requestApproval', running, { decision: 'decline' });
    reply({});
    if (mode !== 'no-terminal') setTimeout(() => notify('turn/completed', {
      threadId, turn: { id: p.turnId, status: 'interrupted', items: [] },
    }), 30);
    return;
  }
  assert.equal(method, 'turn/start');
  assert.equal(p.effort, mode === 'native-effort' ? 'xhigh' : mode === 'native-initial-account' ? 'ultra' : undefined);
  assert.equal(p.threadId, threadId);
  assert.equal(p.model, model);
  assert.equal(p.cwd, cwd);
  assert.equal(p.approvalsReviewer, 'user');
  assert.deepEqual(p.sandboxPolicy, sandbox);
  assert.equal(p.approvalPolicy, 'never');
  assert.equal(p.input[0].type, 'text');
  assert.deepEqual(p.input[0].text_elements, []);
  if (mode === 'lost') return process.exit(0);
  if (mode === 'rejected') return send({ id, error: { code: -32602, message: secret } });
  const index = turns.length + 1;
  const turnId = 'turn-' + index;
  const itemId = 'message-' + index;
  const key = running = { threadId, turnId };
  const turn = { id: turnId, status: 'inProgress', items: [] };
  const delta = 'item/agentMessage/delta';
  if (native) {
    const baseId = index * 100;
    request(baseId + 1, 'item/commandExecution/requestApproval', key, { decision: 'accept' });
    request(baseId + 2, 'item/fileChange/requestApproval', key, { decision: 'accept' });
    const permissions = { network: { enabled: true }, fileSystem: { write: [cwd] } };
    request(baseId + 3, 'item/permissions/requestApproval', { ...key, permissions }, { permissions, scope: 'turn' });
    request(baseId + 4, 'mcpServer/elicitation/request', { ...key, turnId: null, mode: 'form',
      requestedSchema: { type: 'object', properties: {} } }, { action: 'accept', content: {} });
    request(baseId + 5, 'item/fileChange/requestApproval', { ...key, turnId: 'expired' }, { decision: 'decline' });
    request(baseId + 6, 'item/fileChange/requestApproval', { ...key, threadId: 'foreign' }, { decision: 'decline' });
    request(baseId + 7, 'item/tool/requestUserInput', key, { answers: {} });
    request(baseId + 8, 'mcpServer/elicitation/request', { ...key, mode: 'form',
      requestedSchema: { type: 'object', properties: { missing: { type: 'string' } }, required: ['missing'] } },
    { action: 'cancel' });
    send({ id: baseId + 1, method: 'item/commandExecution/requestApproval', params: key });
  }
  if (mode === 'deny') {
    notify('serverRequest/resolved', { threadId, requestId: 'expired' });
    send({ id: 'expired', method: 'item/fileChange/requestApproval', params: key });
    request(1, 'item/commandExecution/requestApproval', key, { decision: 'decline' });
    request(2, 'item/fileChange/requestApproval', key, { decision: 'decline' });
    request(3, 'item/permissions/requestApproval', key, { permissions: {}, scope: 'turn' });
    request(4, 'mcpServer/elicitation/request', key, { action: 'decline' });
    send({ id: 1, method: 'item/commandExecution/requestApproval', params: key });
    request(5, 'item/fileChange/requestApproval', { ...key, turnId: 'expired' }, { decision: 'decline' });
  }
  if (mode === 'unknown-request') {
    return request(11, 'item/tool/call', { ...key, callId: 'call', tool: secret, arguments: {} },
      { code: -32601, message: 'Unsupported request' });
  }
  if (mode === 'late-start') {
    reply({ turn });
    setTimeout(() => {
      record('admitted');
      notify('turn/started', { threadId, turn });
    }, 35);
    return;
  }
  notify('turn/started', { threadId, turn });
  if (mode === 'native-early-input') {
    notify('item/started', { ...key, item: { id: 'early-user-' + index, type: 'userMessage', content: p.input } });
  }
  notify(delta, { ...key, itemId, threadId: 'foreign', delta: secret });
  notify(delta, { ...key, itemId, turnId: 'previous', delta: secret });
  if (mode === 'stop-early') {
    // Synchronize the response with the test, without depending on scheduling.
    const gate = setInterval(() => {
      if (fs.existsSync(path.join(home, 'ack'))) {
        clearInterval(gate);
        reply({ turn });
      }
    }, 10);
    gate.unref();
    return;
  }
  reply({ turn });
  if (native) {
    for (const type of ['commandExecution', 'fileChange', 'mcpToolCall', 'collabAgentToolCall', 'subAgentActivity',
      'webSearch', 'imageView', 'imageGeneration', 'sleep', 'dynamicToolCall']) {
      notify('item/started', { ...key, item: { id: 'tool-' + type, type, command: secret, output: secret } });
      notify('item/completed', { ...key, item: { id: 'tool-' + type, type, command: secret, output: secret } });
    }
    notify('item/commandExecution/outputDelta', { ...key, itemId: 'tool-commandExecution', delta: secret });
    notify('turn/diff/updated', { ...key, diff: secret });
    notify('item/reasoning/summaryTextDelta', { ...key, itemId: 'reasoning', delta: secret });
  }
  if (mode === 'disconnect') return process.stdout.write('', () => process.exit(0));
  if (mode === 'switch-event') return notify('account/updated', { authMode: 'chatgpt' });
  if (mode === 'rerouted') return notify('model/rerouted', { ...key, toModel: secret });
  if (mode === 'tool') return notify('item/started', { ...key, item: { type: 'commandExecution', id: 'e' } });
  if (mode === 'wait' || mode === 'no-terminal' || mode === 'native-wait') return;
  if (mode === 'native-tool-only') {
    const finished = { ...turn, status: 'completed', items: [
      { id: 'u-' + index, type: 'userMessage', content: p.input },
      { id: 'native-tool', type: 'commandExecution', command: secret, aggregatedOutput: secret },
    ] };
    turns.push(finished);
    fs.writeFileSync(historyPath, JSON.stringify(turns));
    fs.writeFileSync(path.join(cwd, 'native-tool-result'), 'native fixture command completed');
    notify('turn/completed', { threadId, turn: finished });
    return;
  }
  notify('future/' + secret, { ...key, raw: secret });
  const text = '你好🌿' + index;
  const item = { id: itemId, type: 'agentMessage', text };
  notify('item/started', { ...key, startedAtMs: 1, item: { ...item, text: '' } });
  const first = Buffer.from(frame({ method: delta, params: { ...key, itemId, delta: '你好🌿' } }));
  const cut = first.indexOf(Buffer.from('🌿')) + 2;
  process.stdout.write(first.subarray(0, cut));
  setImmediate(() => {
    process.stdout.write(first.subarray(cut));
    notify(delta, { ...key, itemId, delta: String(index) });
    const complete = { ...key, completedAtMs: 2, item };
    notify('item/completed', complete);
    notify('item/completed', complete);
    const finished = { ...turn, status: mode === 'failed' ? 'failed' : 'completed',
      items: [{ id: 'u-' + index, type: 'userMessage', content: p.input }, item] };
    if (native) {
      finished.items[0].content.push({ type: 'image', url: secret });
      finished.items.splice(1, 0, { id: 'reasoning', type: 'reasoning', summary: [secret] },
        { id: 'tool', type: 'commandExecution', command: secret, aggregatedOutput: secret });
      fs.writeFileSync(path.join(cwd, 'native-tool-result'), 'native fixture command completed');
    }
    turns.push(finished);
    fs.writeFileSync(historyPath, JSON.stringify(turns));
    notify('turn/completed', { threadId, turn: finished });
    notify('turn/completed', { threadId, turn: finished });
    notify(delta, { ...key, itemId, delta: secret });
  });
}

process.stderr.write(secret);
readline.createInterface({ input: process.stdin }).on('line', line => dispatch(JSON.parse(line))).on('close', () => {
  assert.equal(pending.size, 0);
  if (mode === 'async-exit') setTimeout(() => record('exited'), 60);
});
