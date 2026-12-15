/* Offline child-chat contracts with the real renderer, Surface owner and single
 * runtime reducer. Fixtures only; jsdom is not layout/visual acceptance. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { randomUUID } = require('node:crypto');
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const uuid = n => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
(async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  Object.assign(global, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    sessionStorage: dom.window.sessionStorage, CustomEvent: dom.window.CustomEvent, HTMLElement: dom.window.HTMLElement,
    MutationObserver: dom.window.MutationObserver, requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout });
  const api = await import('../public/api.js');
  const { S } = await import('../public/state.js');
  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const { extractStableLocator } = await import('../public/runtime-draft.js');
  const { timelineFromMessages } = await import('../public/runtime-timeline.js');
  const { initRightPane } = await import('../public/right-pane.js');
  const surfaces = await import('../public/ui/secondary-surface.js');
  const { createSubagentConversations } = await import('../public/subagent-conversation.js');
  const { openSubagentConversation } = await import('../public/subagent-conversation.js');
  const palette = await import('../public/palette-model.js');
  palette.defineCommands([
    { id: 'run.stop', title: 'Stop', when: () => false, run() {} },
    { id: 'run.compact', title: 'Compact', when: () => false, run() {} },
    { id: 'session.fork', title: 'Fork', when: () => false, run() {} },
    { id: 'view.chat', title: 'Chat', keywords: 'home', run() {} },
  ]);
  const parent = { kind: 'classic', nativeSessionId: 'parent-session' };
  const A = uuid(101), B = uuid(102), taskA = uuid(1), taskB = uuid(2);
  const workspace = { projectId: 'project', workspaceId: 'fixture', workspaceEpoch: 'epoch', branch: 'fixture', cwd: 'fixture-only' };
  const owner = (id, generation = 'one') => ({ backendInstance: 'fixture-backend', projectId: workspace.projectId,
    repoId: 'repo', workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, conversationId: id,
    runtimeId: 'rt-' + id, runtimeGeneration: generation, sessionId: 'native-' + id });
  const item = (id, live = null, revision = 1) => ({ conversationId: id, title: id === A ? '子代理 A' : 'Subagent B long title',
    createdAt: '2026-12-01T00:00:00.000Z', nativeSessionId: 'native-' + id, workspace, owner: live,
    lifecycle: live ? 'ready' : 'dormant', activity: live ? 'running' : 'idle', revision, error: null, focused: false });
  const task = (taskId, childConversationId) => ({ version: 1, origin: 'app_owned', taskId, childConversationId,
    rootJobId: uuid(99), revision: 1, name: childConversationId === A ? '子代理 A' : 'Subagent B long title',
    state: 'completed', task: 'fixture', cleanup: 'confirmed', canViewDetails: true, canCancel: false });
  const status = (taskId, conversationId, state = 'idle', attemptId = null) => ({ ok: true, version: 1, taskId, conversationId,
    state, canSend: state === 'idle', canStop: ['accepted', 'preparing', 'starting', 'running', 'stopping'].includes(state), attemptId });
  const statuses = new Map([[taskA, status(taskA, A)], [taskB, status(taskB, B)]]);
  const requests = [], sendGates = [], queryGates = new Map();
  let failSend = false;
  global.fetch = async (url, options = {}) => {
    const pathname = new URL(String(url), 'http://127.0.0.1').pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ pathname, url: String(url), body, headers: options.headers || {} });
    let result;
    if (pathname === '/api/subagents/conversation') {
      const gate = queryGates.get(body.taskId);
      result = gate ? await new Promise(resolve => gate.push(resolve)) : statuses.get(body.taskId);
    } else if (pathname === '/api/subagents/conversation-send') {
      if (failSend) throw new Error('fixture network failure');
      result = await new Promise(resolve => sendGates.push({ body, resolve }));
    } else if (pathname === '/api/subagents/conversation-stop') {
      result = { ...statuses.get(body.taskId), state: 'stopping', canSend: false };
      statuses.set(body.taskId, result);
    } else if (pathname === '/api/runtime-sessions' && !body) {
      const id = new URL(String(url), 'http://127.0.0.1').searchParams.get('conversationId');
      const record = runtimeStore.get(id);
      result = { ok: true, sessionId: record.item.nativeSessionId, locator: extractStableLocator(record.item, record.owner),
        messages: [{ role: 'user', text: 'native question ' + id }, { role: 'assistant', text: 'native answer ' + id }],
        execution: { timeline: timelineFromMessages([{ role: 'user', content: 'native question ' + id },
          { role: 'assistant', content: [{ type: 'text', text: 'native answer ' + id }] }]).blocks }, truncated: false };
    } else if (pathname === '/api/subagents/query') result = { ok: true, version: 1, tasks: [], cursor: null };
    else throw new Error('Forbidden generic operation: ' + pathname);
    return { status: 200, json: async () => result };
  };
  seedRuntimeSnapshot({ backendInstance: 'fixture-backend', items: [item(A), item(B)] });
  S.workspaceGeneration = 1; S.legacyOwner = { sessionId: 'parent-session', runtimeId: 'parent-only' };
  api.setGitConversationScope('parent-main');
  const pane = initRightPane(); let scope = 'parent-scope', identity = 'parent-epoch';
  surfaces.configureSecondaryPane(pane, { getScope: () => scope, getIdentity: () => identity });
  const chats = createSubagentConversations({ requestId: randomUUID });
  const parentBox = document.createElement('div'), parentInput = document.createElement('textarea');
  parentBox.textContent = 'unchanged parent transcript'; parentBox.append(parentInput); document.body.append(parentBox);
  parentInput.focus();
  const first = chats.open({ parent, task: task(taskA, A) }); await tick();
  const hostA = first.host, inputA = () => hostA.querySelector('.rtc-composer textarea');
  const sendA = () => hostA.querySelector('.rtc-send'), stopA = () => hostA.querySelector('.rtc-stop');
  const childStatus = host => host.querySelector('.rtc-state').textContent;
  const button = (host, label) => [...host.querySelectorAll('button')].find(node => node.textContent === label);
  check('open uses stable child Surface key', () => assert.equal(first.view, 'subagent-chat:' + A));
  check('opening preserves parent DOM', () => assert.match(parentBox.textContent, /^unchanged parent transcript/));
  check('opening preserves parent keyboard focus', () => assert.equal(document.activeElement, parentInput));
  check('opening leaves main Git conversation scope untouched', () => assert.equal(api.gitConversationScope(), 'parent-main'));
  check('open only queries child status and read-only native history', () => assert.deepEqual(new Set(requests.map(r => r.pathname)), new Set(['/api/subagents/conversation', '/api/runtime-sessions'])));
  check('status request contains stable parent and original task only', () => assert.deepEqual(requests.find(r => r.body)?.body, { parent, taskId: taskA }));
  check('application-scoped child status omits parent executable owner header', () => assert.equal(requests.find(r => r.body)?.headers['X-Pi-Gui-Owner'], undefined));
  check('dormant child displays real history', () => assert.match(hostA.querySelector('.rtc-output').textContent, /native question.*native answer/s));
  check('dormant child keeps editable Composer and explicit send', () => assert.ok(!inputA().disabled && !sendA().disabled));
  check('restricted child exposes no generic runtime or model controls', () => assert.ok(!button(hostA, '恢复会话') && !button(hostA, '重启') && !button(hostA, '关闭会话') && !hostA.querySelector('.rtc-models:not([hidden])')));
  check('restricted child has no recursive task controls', () => assert.equal(hostA.querySelector('.native-subagent-tasks'), null));
  const beforeDuplicate = requests.length;
  check('reopening the same child reuses existing live Surface', () => assert.equal(chats.open({ parent, task: task(taskA, A) }), first));
  await tick();
  check('reopening does not duplicate requests or Composer', () => assert.ok(requests.length === beforeDuplicate && hostA.querySelectorAll('.rtc-composer').length === 1));
  inputA().value = 'draft A'; inputA().dispatchEvent(new window.Event('input'));
  const second = chats.open({ parent, task: task(taskB, B) }); await tick();
  const hostB = second.host, inputB = () => hostB.querySelector('.rtc-composer textarea');
  check('second child has independent draft', () => assert.equal(inputB().value, ''));
  inputB().value = 'draft B'; inputB().dispatchEvent(new window.Event('input'));
  first.activate(); await tick();
  check('returning to first child restores its own draft', () => assert.equal(inputA().value, 'draft A'));
  check('first child does not overwrite hidden second draft', () => assert.equal(inputB().value, 'draft B'));

  const C = uuid(103), D = uuid(104), taskC = uuid(3), taskD = uuid(4);
  statuses.set(taskC, status(taskC, C)); statuses.set(taskD, status(taskD, D));
  seedRuntimeSnapshot({ backendInstance: 'fixture-backend', items: [item(A), item(B), item(C), item(D)] });
  const realC = openSubagentConversation({ parent, task: task(taskC, C) }); await tick();
  const realD = openSubagentConversation({ parent, task: task(taskD, D) }); await tick();
  const inputC = () => realC.host.querySelector('.rtc-composer textarea');
  const inputD = () => realD.host.querySelector('.rtc-composer textarea');
  const sendC = () => realC.host.querySelector('.rtc-send');
  const stopCount = () => requests.filter(request => request.pathname === '/api/subagents/conversation-stop').length;
  const sendCount = () => requests.filter(request => request.pathname === '/api/subagents/conversation-send').length;
  const nonChildActionCount = () => requests.filter(request => !request.pathname.startsWith('/api/subagents/'))
    .length;
  inputC().value = 'draft C'; inputC().dispatchEvent(new window.Event('input'));
  inputD().value = 'draft D'; inputD().dispatchEvent(new window.Event('input'));
  realC.activate(); await tick();
  check('real openSubagentConversation preserves C→D→C draft identity', () => {
    assert.equal(inputC().value, 'draft C'); assert.equal(inputD().value, 'draft D');
  });
  const beforeIdleCommands = { send: sendCount(), stop: stopCount() };
  const beforeIdleGeneric = nonChildActionCount();
  inputC().value = '/stop'; inputC().dispatchEvent(new window.Event('input'));
  const idleEnter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); inputC().dispatchEvent(idleEnter);
  check('real idle child /stop Enter is consumed without sending or stopping', () => {
    assert.equal(idleEnter.defaultPrevented, true); assert.equal(inputC().value, '/stop');
    assert.equal(sendCount(), beforeIdleCommands.send); assert.equal(stopCount(), beforeIdleCommands.stop);
    assert.equal(nonChildActionCount(), beforeIdleGeneric);
  });
  for (const command of ['/stop', '/compact', '/fork']) {
    inputC().value = command; inputC().dispatchEvent(new window.Event('input')); sendC().click(); await tick();
    check(`real idle child ${command} button send is blocked and retained`, () => {
      assert.equal(inputC().value, command);
      assert.equal(sendCount(), beforeIdleCommands.send); assert.equal(stopCount(), beforeIdleCommands.stop);
      assert.equal(nonChildActionCount(), beforeIdleGeneric);
    });
  }
  for (const mention of ['@说明', '@docs\\i']) {
    inputC().value = mention; inputC().setSelectionRange(mention.length, mention.length);
    inputC().dispatchEvent(new window.Event('input'));
    check(`real child Composer parses ${mention} without issuing a child action`, () => {
      assert.ok(document.querySelector('.ui3-inline-menu:not([hidden])'), JSON.stringify({
        mention, value: inputC().value, caret: inputC().selectionStart,
        menus: [...document.querySelectorAll('.ui3-inline-menu')].map(node => ({ hidden: node.hidden, text: node.textContent })),
      }));
      assert.equal(sendCount(), beforeIdleCommands.send); assert.equal(stopCount(), beforeIdleCommands.stop);
    });
    inputC().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }
  inputC().value = '参考路径\n/home'; inputC().dispatchEvent(new window.Event('input'));
  inputC().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  inputC().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await tick();
  const ordinarySend = sendGates.at(-1);
  assert.equal(sendGates.shift(), ordinarySend);
  check('real child Escape then Enter sends the full ordinary prompt once', () => {
    assert.equal(sendCount(), beforeIdleCommands.send + 1);
    assert.equal(ordinarySend.body.message, '参考路径\n/home');
  });
  ordinarySend.resolve({ ...status(taskC, C, 'accepted'), accepted: true, requestId: ordinarySend.body.requestId }); await tick();
  first.activate(); await tick();
  check('child activation never focuses the main conversation', () => assert.equal(api.gitConversationScope(), 'parent-main'));
  inputA().focus(); sendA().click(); sendA().click(); await tick();
  check('double click submits exactly one explicit send', () => assert.equal(sendGates.length, 1));
  const firstSend = sendGates.shift();
  check('send is stable parent/task plus UUIDv4 request and message', () => {
    assert.deepEqual({ ...firstSend.body, requestId: 'id' }, { parent, taskId: taskA, requestId: 'id', message: 'draft A' });
    assert.match(firstSend.body.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
  check('send does not leak Classic executable header', () => assert.equal(requests.find(r => r.pathname.endsWith('conversation-send')).headers['X-Pi-Gui-Owner'], undefined));
  check('durable acknowledgement is awaited before clearing draft', () => assert.equal(inputA().value, 'draft A'));
  check('pending first child does not disable second child send', () => assert.equal(hostB.querySelector('.rtc-send').disabled, false));
  inputA().value = 'newer A draft'; inputA().dispatchEvent(new window.Event('input'));
  statuses.set(taskA, status(taskA, A, 'accepted', uuid(501)));
  firstSend.resolve({ ...statuses.get(taskA), accepted: true, requestId: firstSend.body.requestId }); await tick();
  check('late accepted receipt does not clear newer draft', () => assert.equal(inputA().value, 'newer A draft'));
  check('accepted receipt is not completion', () => assert.match(childStatus(hostA), /等待启动/));
  check('HTTP ack never fabricates child user or assistant output', () => assert.doesNotMatch(hostA.querySelector('.rtc-output').textContent, /draft A|newer A draft/));
  check('accepted disables extra sends while allowing scoped Stop', () => assert.ok(sendA().disabled && !stopA().disabled && !stopA().hidden));
  stopA().click(); await tick();
  const stopped = requests.find(r => r.pathname.endsWith('conversation-stop'));
  check('Stop is bound to original task and exact current attempt', () => assert.deepEqual(stopped.body, { parent, taskId: taskA, attemptId: uuid(501) }));
  check('Stop request omits executable parent owner', () => assert.equal(stopped.headers['X-Pi-Gui-Owner'], undefined));
  const liveOwner = owner(A);
  observeRuntimeFrame({ type: 'runtime_state', owner: liveOwner, item: item(A, liveOwner, 2) });
  observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: 1, event: { type: 'agent_start' } });
  observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: 2, event: { type: 'message_start', message: { role: 'user', content: 'actual child turn' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: 3, event: { type: 'message_start', message: { role: 'assistant', content: [] } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: 4, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ONE-LIVE-DELTA' } } }); await tick();
  check('runtime SSE output reaches actual embedded child renderer', () => assert.match(hostA.querySelector('.rtc-output').textContent, /actual child turn.*ONE-LIVE-DELTA/s));
  check('child view does not reduce an SSE frame twice', () => assert.equal(runtimeStore.get(A).text.trim(), 'ONE-LIVE-DELTA'));
  check('proven dormant history stays before a fresh continuation runtime', () => assert.match(hostA.querySelector('.rtc-output').textContent, /native question.*native answer.*actual child turn.*ONE-LIVE-DELTA/s));
  check('history prefix and new live turn are not duplicated', () => {
    const text = hostA.querySelector('.rtc-output').textContent;
    assert.equal(text.split('native answer').length, 2); assert.equal(text.split('ONE-LIVE-DELTA').length, 2);
  });
  check('live child does not expose edit or regenerate', () => assert.equal(hostA.querySelector('.message-edit,.message-regenerate'), null));
  observeRuntimeFrame({ type: 'runtime_event', owner: liveOwner, eventSequence: 5, event: { type: 'extension_ui_request', id: 'fixture-approval', method: 'confirm', title: 'not a child generic authority' } }); await tick();
  check('child cannot answer generic runtime approval channel', () => assert.equal(hostA.querySelector('.rtc-approval'), null));
  statuses.set(taskB, status(taskB, B, 'task_running'));
  chats.observe({ type: 'subagent_conversation', taskId: taskB, conversationId: B }); await tick();
  check('original running task is live/readable but cannot receive prompt', () => assert.ok(hostB.querySelector('.rtc-send').disabled && !inputB().disabled));
  check('running task explains why send is disabled', () => assert.match(hostB.querySelector('.rtc-composer-note').textContent, /原任务结束/));
  const queryCount = () => requests.filter(r => r.pathname.endsWith('/conversation')).length;
  const beforeWrong = queryCount();
  chats.observe({ type: 'subagent_conversation', taskId: taskB, conversationId: A }); await tick();
  check('wrong child status event cannot invalidate another binding', () => assert.equal(queryCount(), beforeWrong));
  statuses.set(taskB, status(taskB, B)); chats.observe({ type: 'subagent_task', taskId: taskB }); await tick();
  second.activate(); await tick();
  check('terminal original task enables explicit continuation after authoritative status', () => assert.equal(hostB.querySelector('.rtc-send').disabled, false));
  failSend = true; hostB.querySelector('.rtc-send').click(); await tick(); failSend = false;
  const failedCount = requests.filter(r => r.pathname.endsWith('conversation-send')).length;
  check('network-unknown send retains child draft', () => assert.equal(inputB().value, 'draft B'));
  check('network-unknown send has persistent manual resync explanation', () => assert.match(hostB.querySelector('.rtc-notice').textContent, /不会自动重试/));
  chats.observe({ type: 'subagent_conversation', taskId: taskB, conversationId: B }); await tick();
  check('status events never replay a failed message', () => assert.equal(requests.filter(r => r.pathname.endsWith('conversation-send')).length, failedCount));
  hostB.querySelector('.rtc-send').click(); await tick();
  const secondSend = sendGates.shift();
  check('user explicit retry creates a new requestId', () => assert.notEqual(secondSend.body.requestId, requests.filter(r => r.pathname.endsWith('conversation-send')).at(-2).body.requestId));
  second.close();
  statuses.set(taskB, status(taskB, B, 'accepted', uuid(502)));
  secondSend.resolve({ ...statuses.get(taskB), accepted: true, requestId: secondSend.body.requestId }); await tick();
  check('closed child discards late response without clearing draft', () => assert.equal(runtimeStore.get(B).draft, 'draft B'));
  check('closing a child tab never sends Stop', () => assert.equal(requests.filter(r => r.pathname.endsWith('conversation-stop')).length, 1));
  const reopened = chats.open({ parent, task: task(taskB, B) }); await tick();
  check('reopen is a new view with preserved child draft', () => assert.equal(reopened.host.querySelector('.rtc-composer textarea').value, 'draft B'));
  check('reopen never replays prior send', () => assert.equal(requests.filter(r => r.pathname.endsWith('conversation-send')).length, failedCount + 1));
  pane.close(); await tick();
  check('hiding entire pane never sends Stop', () => assert.equal(requests.filter(r => r.pathname.endsWith('conversation-stop')).length, 1));
  first.activate(); await tick();
  queryGates.set(taskA, []);
  chats.observe({ type: 'subagent_conversation', taskId: taskA, conversationId: A }); await tick();
  const heldQuery = queryGates.get(taskA)[0];
  check('status can be in flight before parent scope changes', () => assert.equal(typeof heldQuery, 'function'));
  identity = 'parent-epoch-replaced';
  heldQuery(status(taskA, A)); await tick();
  check('late old-scope status never enables send', () => assert.equal(sendA().disabled, true));
  const beforeStale = requests.length; sendA().click(); await tick();
  check('expired parent Surface cannot perform actions', () => assert.equal(requests.length, beforeStale));
  check('all child activity preserves parent scope and transcript', () => {
    assert.equal(api.gitConversationScope(), 'parent-main'); assert.match(parentBox.textContent, /^unchanged parent transcript/);
  });
  for (const tab of surfaces.secondaryTabs()) surfaces.closeSecondarySurface(tab.id);
  check('unsupported/provider-native task cannot open writable child', () => assert.equal(chats.open({ parent, task: { ...task(taskA, A), origin: 'provider' } }), null));
  check('invalid parent cannot open writable child', () => assert.equal(chats.open({ parent: { kind: 'runtime', conversationId: '/raw-path' }, task: task(taskA, A) }), null));
  check('no generic runtime command, resume, edit or recovery request escaped', () => assert.ok(requests.every(r => !r.body || r.pathname.startsWith('/api/subagents/'))));
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  check('Classic and Runtime openers share explicit child composition', () => assert.match(app, /subagentOpener: openSubagentConversation[\s\S]*openHistory: openSubagentConversation/));
  check('status-only SSE has its own explicit app route', () => assert.match(app, /evt\.type === 'subagent_conversation'\) \{ observeSubagentConversation\(evt\); return;/));
  dom.window.close();
  console.log(`Native subagent conversation UI: ${passed}/${passed}; offline jsdom contracts, not layout evidence`);
})().catch(error => { console.error(error); process.exitCode = 1; });
