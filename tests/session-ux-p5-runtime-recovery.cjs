'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const owner = id => ({ backendInstance: 'backend-p5c', projectId: 'project', repoId: 'repo',
  workspaceId: 'workspace-' + id, workspaceEpoch: '1', conversationId: id,
  runtimeId: 'runtime-' + id, runtimeGeneration: 'generation', sessionId: 'session-' + id });
const locator = o => ({ conversationId: o.conversationId, nativeSessionId: o.sessionId,
  projectId: o.projectId, workspaceId: o.workspaceId, workspaceEpoch: o.workspaceEpoch });
const liveItem = (o, branchEpoch = 1) => ({ conversationId: o.conversationId, owner: o, lifecycle: 'ready', activity: 'idle',
  nativeSessionId: o.sessionId, workspace: locator(o), revision: branchEpoch,
  execution: { branchEpoch, startSequence: 0, observedAt: 1000 } });
const dormant = o => ({ ...liveItem(o), owner: null, lifecycle: 'dormant' });
const frame = (o, sequence, event) => ({ type: 'runtime_event', owner: o, eventSequence: sequence,
  execution: { branchEpoch: 1, startSequence: 0, observedAt: 1000 + sequence }, event });
const packet = (o, { cursor = 0, branchEpoch = 1, malformed = false } = {}) => {
  const id = o.conversationId;
  const timeline = [
    { id: 'h4', kind: 'user', messageId: id + '-user', userIndex: 0, text: id + ' task' },
    { id: 'h5', kind: 'assistant', messageId: id + '-progress', text: id + ' progress', state: 'complete' },
    { id: 'h6', kind: 'user', messageId: id + '-supplement', userIndex: 1, text: id + ' follow-up' },
    { id: 'h7', kind: 'assistant', messageId: id + '-answer', text: '**' + id + ' answer**', state: 'complete' },
  ];
  const messages = timeline.map(block => ({ role: block.kind, messageId: block.messageId, userIndex: block.userIndex, text: block.text }));
  const timing = { startedAt: 900, endedAt: 1000, durationMs: 100, evidence: 'observed' };
  return { ok: true, owner: o, sessionId: o.sessionId, cursor, branchEpoch, locator: locator(o), messages,
    execution: { timeline, truncated: false, p5: {
      version: 1, sessionId: o.sessionId, leafId: id + '-answer', completeness: 'complete', turns: [{
        id: id + '-turn', sessionId: o.sessionId, status: 'completed', timing, completeness: 'complete',
        input: { id: id + '-user', userIndex: 0 },
        additionalInputs: [{ id: id + '-supplement', userIndex: 1 }],
        usage: [{ responseId: id + '-answer', recorded: { input: 0, output: 4, totalTokens: 4 }, model: { id: 'history-model' } }],
        finalResponseId: id + '-answer', blockIds: malformed ? ['h4', 'h9', 'h7'] : timeline.map(block => block.id),
        from: 0, through: 3, entryIds: timeline.map(block => block.messageId), items: [],
      }],
    } } };
};

const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function nativePacket(project, o) {
  const id = o.conversationId;
  const leafId = id + '-answer';
  const textPart = text => ({ type: 'text', text });
  const rows = [
    [id + '-user', { role: 'user', content: [textPart(id + ' task')] }],
    [id + '-progress', { role: 'assistant', stopReason: 'toolUse', content: [textPart(id + ' progress'),
      { type: 'toolCall', id: 'call', name: 'read', arguments: { path: 'src/note.js', secret: 'RAW_ARGS_SENTINEL' } }],
    usage: { input: 0, output: 2 }, model: 'first-model' }],
    [id + '-tool', { role: 'toolResult', content: [textPart('RAW_RESULT_SENTINEL')],
      toolCallId: 'call', toolName: 'read', isError: false }],
    [id + '-supplement', { role: 'user', content: [textPart(id + ' follow-up')] }],
    [leafId, { role: 'assistant', stopReason: 'stop', content: [textPart('**' + id + ' answer**'),
      { type: 'thinking', thinking: 'interleaved thought' }, textPart('closing text')],
      usage: { input: 0, output: 4 }, model: 'final-model' }],
  ];
  const entries = rows.map(([entryId, message], index) => ({ type: 'message', id: entryId, message,
    parentId: index ? rows[index - 1][0] : null }));
  const checkpoint = {
    inputId: entries[0].id, beforeLeafId: null, leafId, status: 'completed', finalResponseId: leafId,
    timing: { startedAt: 10, endedAt: 40 },
    entries: entries.map(entry => ({ id: entry.id, role: entry.message.role })),
    tools: [{ callId: 'call', responseId: id + '-progress', resultId: id + '-tool',
      startedAt: 12, endedAt: 15, durationMs: 3, status: 'completed' }],
  };
  const history = project(entries, [checkpoint], { sessionId: o.sessionId, leafId });
  assert.ok(history, 'fixture uses the production native history projection');
  return { ...history, locator: locator(o), owner: o, branchEpoch: 1, cursor: 0 };
}

function twoToolPacket(project, o, { reversed = false } = {}) {
  const id = o.conversationId;
  const leafId = id + '-answer';
  const textPart = text => ({ type: 'text', text });
  const rows = [
    [id + '-user', { role: 'user', content: [textPart(id + ' task')] }],
    [id + '-progress', { role: 'assistant', stopReason: 'toolUse', content: [textPart(id + ' progress'),
      { type: 'toolCall', id: 'call-a', name: 'read', arguments: { path: 'src/a.js' } },
      { type: 'toolCall', id: 'call-b', name: 'grep', arguments: { pattern: 'needle' } }],
    usage: { input: 0, output: 2 }, model: 'first-model' }],
    [id + '-tool-a', { role: 'toolResult', content: [textPart('a result')],
      toolCallId: 'call-a', toolName: 'read', isError: false }],
    [id + '-tool-b', { role: 'toolResult', content: [textPart('b result')],
      toolCallId: 'call-b', toolName: 'grep', isError: false }],
    [leafId, { role: 'assistant', stopReason: 'stop', content: [textPart('**' + id + ' answer**')],
      usage: { input: 0, output: 4 }, model: 'final-model' }],
  ];
  const entries = rows.map(([entryId, message], index) => ({ type: 'message', id: entryId, message,
    parentId: index ? rows[index - 1][0] : null }));
  const checkpoint = {
    inputId: entries[0].id, beforeLeafId: null, leafId, status: 'completed', finalResponseId: leafId,
    timing: { startedAt: 10, endedAt: 40 },
    entries: entries.map(entry => ({ id: entry.id, role: entry.message.role })),
    tools: [
      { callId: 'call-a', responseId: id + '-progress', resultId: id + '-tool-a',
        startedAt: 12, endedAt: 13, durationMs: 1, status: 'completed' },
      { callId: 'call-b', responseId: id + '-progress', resultId: id + '-tool-b',
        startedAt: 14, endedAt: 16, durationMs: 2, status: 'completed' },
    ],
  };
  const history = project(entries, [checkpoint], { sessionId: o.sessionId, leafId });
  assert.ok(history, 'two-tool fixture uses the production native history projection');
  if (reversed) {
    const turn = history.execution.p5.turns[0];
    turn.items = turn.items.map(item => ({ ...item, toolName: item.toolName === 'read' ? 'grep' : 'read' }));
  }
  return { ...history, locator: locator(o), owner: o, branchEpoch: 1, cursor: 0 };
}

test('history view groups authorized blocks, reveals precise search hits, and fences switching requests', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { seedRuntimeSnapshot, observeRuntimeFrame, runtimeStore, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const { projectExecutionHistory } = await import('../server/execution-timeline-history.js');
  const a = owner('A'), b = owner('B'), c = owner('C'), live = owner('R');
  seedRuntimeSnapshot({ backendInstance: a.backendInstance, items: [dormant(a), dormant(b), dormant(c), liveItem(live)] });
  const requests = new Map();
  const edits = [];
  global.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.action?.startsWith('edit-')) edits.push(body);
    if (body?.action === 'edit-preflight') return { ok: true, json: async () => ({
      ok: true, canEdit: true, sessionId: live.sessionId, text: 'R task', hasImages: false,
      entryId: 'wrong-identical-native-entry', parentId: null, leafId: 'R-answer',
    }) };
    const target = new URL(url, 'http://fixture.invalid').searchParams.get('conversationId');
    if (!target) return { ok: true, json: async () => ({ ok: true }) };
    const response = defer();
    requests.set(target, response);
    return { ok: true, json: () => response.promise };
  };
  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => { view.dispose(); w.close(); });
  const output = view.element.querySelector('.rtc-output');
  Object.defineProperties(output, { scrollHeight: { value: 2400 }, clientHeight: { value: 400 } });
  output.getBoundingClientRect = () => ({ top: 0, height: 400 });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: this.closest('[hidden]') ? 0 : 720 - output.scrollTop, height: 20 };
  };

  const readingA = view.openHistory(locator(a), { messageId: 'A-progress' });
  await Promise.resolve(); // Let the owner-scoped read begin before the next explicit navigation.
  const readingB = view.openHistory(locator(b), { messageId: 'B-answer' });
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('B').resolve(nativePacket(projectExecutionHistory, b));
  assert.equal(await readingB, true);
  const bTurn = output.querySelector('.execution-turn');
  assert.ok(bTurn, 'authorized native blocks become the shared Timeline');
  assert.match(bTurn.querySelector('[data-execution-part="answer"]').textContent, /B answer/);
  assert.match(bTurn.querySelector('[data-execution-part="answer"]').textContent, /B answer.*interleaved thought.*closing text/s);
  assert.equal(bTurn.querySelector('.ui2-runtime-thinking')?.hasAttribute('data-history-message-id'), false);
  assert.equal(output.dataset.historyMatchState, 'found');
  bTurn.querySelector('.execution-activity-group button').click();
  bTurn.querySelector('.execution-activity-item button').click();
  assert.match(bTurn.querySelector('.execution-activity-item').textContent, /note\.js|读取文件/);
  assert.match(bTurn.querySelector('.execution-activity-item').textContent, /无权读取详情/);
  assert.doesNotMatch(bTurn.innerHTML, /RAW_ARGS_SENTINEL|RAW_RESULT_SENTINEL/);
  const bUsage = bTurn.querySelector('.message-usage');
  assert.ok(bUsage, 'history turn exposes usage through the answer action bar');
  assert.equal(bTurn.querySelectorAll('.message-usage').length, 1, 'one entry per turn');
  assert.equal(bTurn.querySelector('.execution-usage'), null, 'no separate usage block remains');
  bUsage.click();
  const bUsagePop = d.querySelector('#messageUsagePopover');
  assert.equal(bUsagePop.hidden, false);
  assert.equal(bUsagePop.querySelectorAll('.usage-pop-response, .usage-pop-model').length, 0,
    'history popover aggregates records without response/model rows');
  assert.equal(bUsagePop.querySelector('.usage-pop-value[data-kind="output"]')?.textContent, '6',
    'both recorded responses contribute to the cumulative output');
  assert.equal(bUsagePop.querySelector('.usage-pop-total'), null,
    'neither response reported totalTokens, so history does not invent a hero');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('A').resolve(packet(a));
  assert.equal(await readingA, false);
  assert.equal(output.querySelector('.execution-turn'), bTurn, 'late A history cannot write into B');
  assert.doesNotMatch(output.textContent, /A task/);

  view.show(a.conversationId);
  const aTurn = output.querySelector('.execution-turn');
  const aProgress = aTurn?.querySelector('[data-execution-part="progress"]');
  const target = aProgress?.querySelector('[data-history-message-id="A-progress"]');
  assert.ok(target && !target.closest('[hidden]'), 'search opens the folded ancestor before measuring');
  assert.equal(target.dataset.historyScrolled, 'true');
  assert.equal(output.dataset.historyMatchState, 'found');
  assert.equal(output.scrollTop, 530);
  assert.equal(aTurn.querySelectorAll('.turn-outcome').length, 1, 'supplemental input did not make a second outcome');
  const aUsage = aTurn.querySelector('.message-usage');
  assert.ok(aUsage, 'A turn exposes usage through the answer action bar');
  aUsage.click();
  assert.equal(d.querySelector('#messageUsagePopover').hidden, false);
  output.scrollTop = 610;
  view.show(b.conversationId);
  assert.equal(d.querySelector('#messageUsagePopover').hidden, true,
    'switching conversations closes the previous usage popover');
  view.show(a.conversationId);
  assert.equal(output.scrollTop, 610, 'returning to the same read-only history preserves the resulting reading position');
  const reopeningA = view.openHistory(locator(a), { messageId: 'A-answer' });
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('A').resolve(packet(a));
  assert.equal(await reopeningA, true);
  const rebuiltA = output.querySelector('.execution-turn');
  assert.notEqual(rebuiltA, aTurn);
  const rebuiltUsage = rebuiltA?.querySelector('.message-usage');
  assert.ok(rebuiltUsage, 'rebuilding the same native cut keeps its usage action');
  rebuiltUsage.click();
  const rebuiltPop = d.querySelector('#messageUsagePopover');
  assert.equal(rebuiltPop.querySelector('.usage-pop-total')?.textContent, '4',
    'rebuilt verified history still carries its cumulative usage');
  assert.equal(rebuiltPop.querySelectorAll('.usage-pop-response, .usage-pop-model').length, 0);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  const readingC = view.openHistory(locator(c), { messageId: 'C-progress' });
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('C').resolve(packet(c, { malformed: true }));
  assert.equal(await readingC, true);
  assert.equal(output.querySelector('.execution-turn'), null);
  assert.equal(output.dataset.historyMatchState, 'found', 'an unproven ID range uses the legacy reader');

  view.show(live.conversationId);
  const imageOnly = packet(live);
  imageOnly.execution.timeline[0] = { ...imageOnly.execution.timeline[0], text: '', hasImages: true };
  assert.equal(runtimeStore.recoverExecutionHistory(runtimeStore.get(live.conversationId),
    { owner: live, cursor: 0, branchEpoch: 1 }, imageOnly), true);
  refreshRuntimeViews();
  const oldUser = output.querySelector('[data-history-message-id="R-user"]');
  const unavailable = oldUser?.querySelector('.msg-att-chips');
  assert.equal(unavailable?.hidden, false, 'image-only native input holds its position and announces an unavailable attachment');
  assert.equal(oldUser.querySelector('img'), null);

  const newerCut = packet(live);
  newerCut.execution.timeline[0].userIndex = newerCut.execution.p5.turns[0].input.userIndex = 2;
  newerCut.execution.timeline[2].userIndex = newerCut.execution.p5.turns[0].additionalInputs[0].userIndex = 3;
  assert.equal(runtimeStore.recoverExecutionHistory(runtimeStore.get(live.conversationId),
    { owner: live, cursor: 0, branchEpoch: 1 }, newerCut), true);
  refreshRuntimeViews();
  const newUser = output.querySelector('[data-history-message-id="R-user"]');
  assert.notEqual(newUser, oldUser, 'a new accepted native cut rebuilds stale bindings even on the same Runtime record');
  assert.equal(newUser.dataset.historyUserIndex, '2');
  const recovered = output.querySelector('.execution-turn');
  assert.ok(recovered);
  assert.equal(recovered.querySelector('.message-edit')?.hidden, false);
  const supplement = recovered.querySelector('[data-history-message-id="R-supplement"]');
  assert.equal(supplement?.dataset.turnContinued, '',
    'recovered P5 supplemental input remains attached to its parent turn');
  const regenButtons = [...recovered.querySelectorAll('.message-regenerate')];
  assert.equal(regenButtons.length, 1,
    'recovered P5 turn with supplemental input renders exactly one regenerate action on the final answer');
  assert.match(regenButtons[0].closest('.message-actions')?.parentElement?.textContent || '', /R answer/,
    'regenerate action belongs to the final answer rather than the intermediate progress message');
  newUser.querySelector('.message-edit').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(newUser.querySelector('.message-edit-status')?.textContent, /会话历史已经变化/);
  newUser.querySelector('.message-edit-submit').click();
  await new Promise(resolve => setImmediate(resolve));
  regenButtons[0].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(edits.map(edit => [edit.action, edit.edit?.kind, edit.edit?.userIndex]),
    [['edit-preflight', 'edit', 2], ['edit-preflight', 'regenerate', 2]],
    'identical text cannot authorize another native edit target');
  const nextUser = { role: 'user', content: 'new live task' };
  for (const [i, event] of [
    { type: 'message_start', message: nextUser }, { type: 'message_end', message: nextUser }, { type: 'agent_start' },
  ].entries()) assert.equal(observeRuntimeFrame(frame(live, i + 1, event)), true);
  assert.equal(output.querySelectorAll('.execution-turn').length, 2);
  assert.equal(output.querySelector('.execution-turn'), recovered);
  assert.match(output.textContent, /R answer/);
  assert.match(output.textContent, /new live task/);
});

async function runningEdit(t, suffix, { regenerateText, resend } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { seedRuntimeSnapshot, observeRuntimeFrame, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const { closeMessageEditor } = await import('../public/ui/message-edit.js');
  const a = owner('edit-A-' + suffix), b = owner('edit-B-' + suffix);
  const busyItem = o => ({ ...liveItem(o), activity: 'running' });
  const initial = regenerateText ? busyItem(a) : { ...liveItem(a), revision: 0 };
  seedRuntimeSnapshot({ backendInstance: a.backendInstance, items: [initial, busyItem(b)] });
  const preflights = [], sends = [];
  const target = { ok: true, canEdit: true, sessionId: a.sessionId, userIndex: 0, text: regenerateText ?? 'original',
    entryId: 'u1', parentId: null, leafId: 'a1', hasImages: false, hasToolsAfter: true };
  const blocked = { ...target, canEdit: false, reason: 'runtime_busy' };
  global.fetch = async (_, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.action === 'edit-preflight') {
      const reply = defer();
      preflights.push({ ...reply, body });
      return { ok: true, json: () => reply.promise };
    }
    if (body?.action === 'edit-resend') {
      sends.push(body);
      if (resend) return { ok: true, json: () => resend.promise };
    }
    return { ok: true, json: async () => ({ ok: true, newEntryId: 'new', userIndex: 0 }) };
  };
  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => { closeMessageEditor(); view.dispose(); w.close(); });
  view.show(a.conversationId);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const emit = (o, seq, event) => assert.equal(observeRuntimeFrame(frame(o, seq, event)), true);
  const state = (o, revision, activity) => assert.equal(observeRuntimeFrame({
    type: 'runtime_state', owner: o, item: { ...liveItem(o), revision, activity },
  }), true);
  const message = { role: 'user', content: target.text };
  emit(a, 1, { type: 'message_start', message });
  emit(a, 2, { type: 'message_end', message });
  if (regenerateText) {
    emit(a, 3, { type: 'agent_start' });
    const answer = { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' };
    emit(a, 4, { type: 'message_start', message: answer });
    emit(a, 5, { type: 'message_end', message: answer });
    emit(a, 6, { type: 'agent_settled' });
    state(a, 2, 'idle');
    host.querySelector('.message-regenerate').click();
    await tick();
    preflights[0].resolve({ ...target, hasToolsAfter: false });
    await tick();
    return { a, sends, tick, echo: () => emit(a, 7, { type: 'message_start', message }) };
  }
  const open = host.querySelector('button.message-edit');
  assert.equal(open.disabled, false, 'parallel B does not block editing A');
  open.click();
  await tick();
  // The run starts after opening, while the first native preflight is in flight.
  emit(a, 3, { type: 'agent_start' });
  assert.equal(open.disabled, true, 'agent_start precedes the running snapshot');
  state(a, 1, 'running');
  await new Promise(resolve => w.requestAnimationFrame(resolve));
  const input = host.querySelector('.message-edit-input');
  const submit = host.querySelector('.message-edit-submit');
  const status = host.querySelector('.message-edit-status');
  const settle = () => emit(a, 4, { type: 'agent_settled' });
  return { w, d, view, host, open, input, submit, status, target, blocked, preflights, sends,
    a, b, state, settle, tick, seedRuntimeSnapshot, refreshRuntimeViews };
}

for (const echoFirst of [true, false]) {
  test('regeneration keeps one long user message with ' + (echoFirst ? 'echo' : 'HTTP') + ' first', async t => {
    const regenerateText = (echoFirst ? 'a' : 'b') + 'a'.repeat(16384);
    const resend = defer();
    const { a, sends, tick, echo } = await runningEdit(t, 'long-' + echoFirst, { regenerateText, resend });
    const { runtimeStore } = await import('../public/runtime-state.js');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].edit.text.length, regenerateText.length);
    if (echoFirst) echo();
    resend.resolve({ ok: true, newEntryId: 'new', userIndex: 0 });
    await tick();
    if (!echoFirst) echo();
    const record = runtimeStore.get(a.conversationId);
    assert.deepEqual(record.timeline.filter(block => block.kind === 'user').map(block => block.userIndex), [0]);
    assert.equal(record.userIndexSeq, 1);
    assert.equal(record.pendingEdit.eventApplied, true);
  });
}

test('Runtime rechecks a busy message edit in place only after its own idle transition', async t => {
  const { w, d, view, host, open, input, submit, status, target, blocked, preflights, sends,
    a, b, state, settle, tick, refreshRuntimeViews } = await runningEdit(t, 'success');
  assert.equal(submit.disabled, true, 'a busy target cannot be submitted while its first preflight is pending');
  preflights[0].resolve(blocked);
  await tick();
  assert.equal(submit.disabled, true);
  assert.match(status.textContent, /正在生成/);
  input.value = '我的新草稿';
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  input.setSelectionRange(1, 3);
  state(b, 2, 'idle');
  settle();
  await tick();
  assert.equal(preflights.length, 1, 'neither a parallel idle nor settlement alone authorizes a retry');
  assert.equal(open.disabled, true);
  state(a, 2, 'idle');
  assert.equal(open.disabled, false);
  refreshRuntimeViews();
  view.draw();
  await tick();
  assert.equal(preflights.length, 2, 'the idle edge schedules just one read-only check');
  assert.equal(submit.disabled, true, 'idle alone cannot unlock the editor');
  assert.equal(input.readOnly, false);
  assert.deepEqual(preflights[1].body, preflights[0].body);
  preflights[1].resolve(target);
  await tick();
  assert.equal(host.querySelector('.message-edit-input'), input);
  assert.equal(d.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['我的新草稿', 1, 3]);
  assert.equal(host.querySelector('.message-edit-warning').hidden, false);
  assert.equal(submit.disabled, false);
  assert.equal(status.textContent, '');
  assert.equal(sends.length, 0);
  submit.click();
  await tick();
  assert.equal(preflights.length, 3, 'an explicit submit must still verify the original target');
  preflights[2].resolve(target);
  await tick();
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].owner, a);
  assert.equal(sends[0].edit.text, '我的新草稿');
  assert.equal(sends[0].edit.expectedEntryId, 'u1');
  assert.equal(sends[0].edit.expectedLeafId, 'a1');
});

test('late busy preflight and repeated idle edges cannot switch edit targets or replace the draft', async t => {
  const { a, input, status, submit, target, blocked, preflights, sends, state, settle, tick } = await runningEdit(t, 'late');
  input.value = 'typed before the busy result';
  settle();
  state(a, 2, 'idle');
  preflights[0].resolve(blocked);
  await tick();
  assert.equal(preflights.length, 2, 'a late busy result must not miss the idle edge');
  state(a, 3, 'running');
  state(a, 4, 'idle');
  await tick();
  assert.equal(preflights.length, 3);
  preflights[1].resolve(target);
  await tick();
  assert.equal(submit.disabled, true, 'a superseded success cannot unlock a later idle window');
  preflights[2].resolve({ ...target, leafId: 'changed' });
  await tick();
  assert.match(status.textContent, /历史已经变化/);
  assert.notEqual(input.closest('.message-edit').querySelector('.message-edit-recheck')?.hidden, false);
  state(a, 5, 'running');
  state(a, 6, 'idle');
  await tick();
  assert.equal(preflights.length, 3, 'stale history is not a transient busy reason');
  assert.equal(submit.disabled, true);
  assert.equal(input.value, 'typed before the busy result');
  assert.equal(sends.length, 0);
});

test('cancelling a busy recheck returns focus and fences its late reply from a replacement editor or backend', async t => {
  const { a, d, w, input, open, host, target, blocked, preflights, sends, state, settle, tick,
    seedRuntimeSnapshot } = await runningEdit(t, 'cancel');
  preflights[0].resolve(blocked);
  await tick();
  settle();
  state(a, 2, 'idle');
  await tick();
  assert.equal(preflights.length, 2);
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(d.activeElement, open);
  assert.equal(input.isConnected, false);
  open.click();
  await tick();
  state(a, 3, 'running');
  preflights[2].resolve(blocked);
  const replacement = host.querySelector('.message-edit-input');
  const submit = host.querySelector('.message-edit-submit');
  replacement.value = 'another edit';
  preflights[1].resolve(target);
  await tick();
  assert.equal(submit.disabled, true);
  assert.equal(replacement.value, 'another edit');
  state(a, 4, 'idle');
  await tick();
  assert.equal(preflights.length, 4);
  const next = { ...a, backendInstance: 'replacement' };
  seedRuntimeSnapshot({ backendInstance: next.backendInstance, items: [liveItem(next)] });
  preflights[3].resolve(target);
  await tick();
  assert.equal(preflights.length, 4);
  assert.equal(submit.disabled, true);
  assert.equal(sends.length, 0);
});

test('a live turn starting during the final edit preflight cannot consume the old user row', async t => {
  const { a, input, submit, target, preflights, sends, state, settle, tick } = await runningEdit(t, 'late-busy');
  const { observeRuntimeFrame, runtimeStore } = await import('../public/runtime-state.js');
  settle();
  state(a, 2, 'idle');
  preflights[0].resolve(target);
  await tick();
  input.value = 'edited input';
  submit.click(); await tick();
  assert.equal(preflights.length, 2);
  state(a, 3, 'running');
  preflights[1].resolve(target);
  await tick();
  assert.equal(sends.length, 0);
  assert.equal(submit.disabled, true);
  assert.equal(input.value, 'edited input');
  observeRuntimeFrame(frame(a, 5, { type: 'message_start', message: { role: 'user', content: 'another prompt' } }));
  assert.deepEqual(runtimeStore.get(a.conversationId).timeline.filter(row => row.kind === 'user').map(row => row.text),
    ['original', 'another prompt']);
});

test('a lagging busy response or network interruption gives an in-place read-only retry', async t => {
  const { a, d, w, host, input, submit, status, target, blocked, preflights, sends, state, settle,
    tick, refreshRuntimeViews } = await runningEdit(t, 'retry');
  preflights[0].resolve(blocked);
  await tick();
  input.value = 'do not discard this draft';
  input.setSelectionRange(1, 6);
  settle();
  state(a, 2, 'idle');
  await tick();
  assert.equal(preflights.length, 2);
  preflights[1].resolve(blocked);
  await tick();
  state(a, 3, 'idle');
  refreshRuntimeViews();
  assert.equal(preflights.length, 2, 'repaints and repeated idle snapshots do not poll');
  const retry = host.querySelector('.message-edit-recheck');
  assert.equal(retry?.hidden, false, 'the editor offers an explicit retry after native idle lags');
  assert.equal(d.activeElement, input, 'a background recheck cannot steal focus');
  assert.equal(submit.disabled, true);

  retry.focus();
  retry.click();
  retry.click();
  await tick();
  assert.equal(preflights.length, 3, 'double-click starts only one read-only request');
  assert.equal(retry.getAttribute('aria-disabled'), 'true');
  assert.equal(retry.disabled, true, 'native disabled semantics while the recheck is pending');
  preflights[2].resolve(Promise.reject(new Error('fixture network interruption')));
  await tick();
  assert.match(status.textContent, /无法检查/);
  assert.equal(retry.getAttribute('aria-disabled'), 'false');
  assert.equal(retry.disabled, false);
  assert.equal(d.activeElement, retry);
  assert.equal(input.readOnly, false);

  retry.click();
  await tick();
  assert.equal(preflights.length, 4);
  assert.deepEqual(preflights[3].body, preflights[0].body);
  preflights[3].resolve(target);
  await tick();
  assert.equal(retry.hidden, true);
  assert.equal(submit.disabled, false);
  assert.equal(status.textContent, '');
  assert.equal(d.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['do not discard this draft', 1, 6]);
  assert.equal(sends.length, 0, 'the retry is strictly read-only');
});

test('restored tool order is adopted only when it matches the native tool sequence', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const { projectExecutionHistory } = await import('../server/execution-timeline-history.js');
  const wrong = owner('D'), right = owner('E');
  seedRuntimeSnapshot({ backendInstance: wrong.backendInstance, items: [dormant(wrong), dormant(right)] });
  const requests = new Map();
  global.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.action?.startsWith('edit-')) return { ok: true, json: async () => ({ ok: true }) };
    const target = new URL(url, 'http://fixture.invalid').searchParams.get('conversationId');
    if (!target) return { ok: true, json: async () => ({ ok: true }) };
    const response = defer();
    requests.set(target, response);
    return { ok: true, json: () => response.promise };
  };
  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => { view.dispose(); w.close(); });
  const output = view.element.querySelector('.rtc-output');
  Object.defineProperties(output, { scrollHeight: { value: 2400 }, clientHeight: { value: 400 } });
  output.getBoundingClientRect = () => ({ top: 0, height: 400 });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: this.closest('[hidden]') ? 0 : 720 - output.scrollTop, height: 20 };
  };

  const readingWrong = view.openHistory(locator(wrong));
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('D').resolve(twoToolPacket(projectExecutionHistory, wrong, { reversed: true }));
  assert.equal(await readingWrong, true);
  assert.equal(output.querySelector('.execution-turn'), null,
    'restored items whose tool order disagrees with the native blocks are not adopted');
  assert.match(output.textContent, /D task/, 'authorized history still renders through the legacy reader');

  const readingRight = view.openHistory(locator(right));
  await Promise.resolve(); // openHistory first awaits any captured automatic read.
  requests.get('E').resolve(twoToolPacket(projectExecutionHistory, right));
  assert.equal(await readingRight, true);
  const turn = output.querySelector('.execution-turn');
  assert.ok(turn, 'matching restored tool order is adopted');
  turn.querySelector('.execution-activity-group button').click();
  const activities = [...turn.querySelectorAll('.execution-activity-item')];
  assert.equal(activities.length, 2);
  assert.match(activities[0].textContent, /读取文件/);
  assert.match(activities[1].textContent, /搜索内容/);
  assert.match(turn.textContent, /E answer/);
});

test('a matching history cut retains failure and compaction feedback without replaying old input', async () => {
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const current = owner('feedback');
  const store = createRuntimeStore();
  const item = { ...liveItem(current), hasHistory: true, error: 'generation_failed' };
  store.seed({ backendInstance: current.backendInstance, items: [item] });
  const record = store.get(current.conversationId);
  const emit = event => assert.equal(store.apply(frame(current, record.cursor + 1, event)), true);
  emit({ type: 'agent_start', generationRequestId: 'r1' });
  emit({ type: 'message_start', generationRequestId: 'r1', message: { role: 'user', content: 'retry fixture' } });
  emit({ type: 'agent_settled', generationResult: { requestId: 'r1', outcome: 'failed', hasVisibleOutput: false,
    failure: { class: 'rate_limited', statusCode: 429, source: 'pi-assistant', retryable: true } } });
  assert.ok(record.generationFailure.retryInput);
  emit({ type: 'compaction_end', reason: 'manual', compactionCode: 'too_small' });
  const recover = cursor => store.recoverExecutionHistory(record, { owner: current, branchEpoch: 1, cursor: record.cursor,
    serverCursor: cursor, idleItem: item }, packet(current, { cursor }));
  assert.equal(recover(record.cursor), true);
  assert.equal(record.generationFailure?.statusCode, 429);
  assert.equal(record.generationFailure.retryInput, null);
  assert.equal(record.compactionResult?.code, 'too_small');
  assert.equal(recover(record.cursor + 1), true);
  assert.equal(record.generationFailure, null);
  assert.equal(record.compactionResult, null);
});

test('native history retries one fresh cut after metadata-only revision changes, never across execution identity', async () => {
  const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  for (const race of ['title', 'continuous-title', 'draft-focus', 'draft-cursor', 'cursor', 'branch', 'owner', 'approval', 'edit', 'running']) {
    const draft = race.startsWith('draft-');
    const current = owner('native-first-send-' + race), store = createRuntimeStore();
    let item = { ...liveItem(current), hasHistory: !draft, provisional: draft };
    store.seed({ backendInstance: current.backendInstance, items: [item] });
    const record = store.get(current.conversationId), requests = [];
    if (draft) {
      store.apply(frame(current, 2, { type: 'bridge_status', status: 'ready' }));
      assert.equal(record.truncated, true, 'draft starts with an event gap and no native history');
    }
    const seedItem = next => {
      item = next;
      store.seed({ backendInstance: current.backendInstance, items: [item] });
    };
    let historyReads = 0;
    const recover = createRuntimeRecovery({ store, seed: value => store.seed(value), observe: f => store.apply(f),
      readSnapshot: async () => ({ ok: true, backendInstance: current.backendInstance, items: [item] }),
      read: async args => {
        requests.push(args);
        if (args.action === 'events') return { ok: true, owner: current, cursor: record.cursor,
          events: [], approvals: record.approvals, item, historyRequired: true };
        if (args.action === 'execution-history') {
          historyReads++;
          if (historyReads === 1 || race === 'continuous-title') {
            seedItem({ ...item, revision: item.revision + 1, title: 'Native confirmed title' });
            if (race.endsWith('cursor')) store.apply(frame(current, record.cursor + 1, { type: 'message_update',
              assistantMessageEvent: { type: 'text_delta', delta: 'new live body' } }));
            if (race === 'branch') seedItem({ ...item, execution: { ...item.execution, branchEpoch: 2 } });
            if (race === 'owner') seedItem({ ...item, owner: { ...current, runtimeGeneration: 'replacement' } });
            if (race === 'approval') store.reconcileApprovals(current, [{ id: 'approval', method: 'confirm', title: 'pending' }], record.cursor);
            if (race === 'edit') record.pendingEdit = { fixture: true };
            if (race === 'running') seedItem({ ...item, activity: 'running' });
          }
          return { ok: false, code: 'history_unavailable' }; // Native seed has no GUI execution ledger.
        }
        assert.equal(args.action, 'read');
        assert.equal(args.command.type, 'get_messages');
        return { ok: true, data: { messages: draft ? [] : [{ role: 'user', content: 'restored native input' }] } };
      } });
    await Promise.all([recover.one(current.conversationId, current), recover.one(current.conversationId, current)]);
    assert.ok(requests.every(args => JSON.stringify(args.owner) === JSON.stringify(current)), race + ': captured owner only');
    if (race === 'title' || race === 'draft-focus') {
      assert.equal(record.needsNativeHistory, false, 'native first-send synchronizes despite a concurrent title-only readback');
      assert.equal(record.text, draft ? '' : 'restored native input');
      assert.equal(record.truncated, false);
      assert.equal(historyReads, 2, 'one bounded fresh-cut retry shared by concurrent hydration callers');
      assert.equal(requests.filter(args => args.action === 'events').length, 3, 'retry and legacy body are revalidated against authoritative cuts');
      assert.equal(requests.filter(args => args.action === 'read').length, 1);
    } else {
      assert.equal(historyReads, race === 'continuous-title' ? 2 : 1, race + ': no retry loop or cross-execution retry');
      assert.equal(requests.filter(args => args.action === 'read').length, 0, race + ': stale cut never reads legacy body');
      assert.equal(draft ? record.truncated : store.get(current.conversationId)?.needsNativeHistory, true, race + ': no invented synchronized history');
      if (race.endsWith('cursor')) assert.equal(record.text, 'new live body');
      if (race === 'approval') assert.equal(record.approvals[0]?.id, 'approval');
      if (race === 'edit') assert.equal(record.pendingEdit?.fixture, true);
    }
  }
});

test('reconnect settles only the captured idle generation, cursor and branch', async () => {
  const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  for (const race of ['equal', 'newer-cursor', 'newer-branch', 'foreign', 'approval',
    'oversized-frame', 'missed-settle', 'structured-cut-rejected', 'legacy-cut-advanced']) {
    const current = owner('reload-' + race);
    const store = createRuntimeStore();
    const initial = liveItem(current);
    const serverCursor = ['oversized-frame', 'missed-settle', 'structured-cut-rejected', 'legacy-cut-advanced'].includes(race) ? 2 : 0;
    const legacy = ['structured-cut-rejected', 'legacy-cut-advanced'].includes(race);
    let reads = 0;
    store.seed({ backendInstance: current.backendInstance, items: [initial] });
    if (race === 'missed-settle') store.apply(frame(current, 1, { type: 'agent_start' }));
    const request = defer();
    const response = defer();
    const recover = createRuntimeRecovery({ store, seed: snapshot => store.seed(snapshot), observe: f => store.apply(f),
      readSnapshot: async () => ({ ok: true, backendInstance: current.backendInstance, items: [initial] }),
      read: async args => {
        if (args.action === 'events') return { ok: true, owner: current,
          cursor: serverCursor + (race === 'legacy-cut-advanced' && reads++ > 0 ? 1 : 0),
          events: [], approvals: [], item: initial, historyRequired: serverCursor > 0 };
        if (args.action === 'execution-history') { request.resolve(); return response.promise; }
        if (args.action === 'read' && legacy) return { ok: true, data: { messages: [{ role: 'user', content: 'legacy stable' }] } };
        throw new Error('unexpected request ' + args.action);
      } });
    const pending = recover();
    const requested = await Promise.race([request.promise.then(() => true), pending.then(() => false)]);
    assert.ok(requested, 'P5 reconnect requests owner-scoped branch history');
    if (race === 'newer-cursor') store.apply(frame(current, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'live wins' } }));
    if (race === 'newer-branch') store.seed({ backendInstance: current.backendInstance, items: [liveItem(current, 2)] });
    if (race === 'approval') store.reconcileApprovals(current, [{ id: 'approval', method: 'confirm', title: 'still pending' }], 0);
    response.resolve(packet(race === 'foreign' ? owner('foreign') : current, { cursor: legacy ? serverCursor + 1 : serverCursor }));
    await pending;
    const record = store.get(current.conversationId);
    if (['equal', 'oversized-frame', 'missed-settle'].includes(race)) {
      assert.match(record.text, new RegExp('reload-' + race + ' task'));
      assert.equal(record.timeline[0].id, 'h4', 'server block alignment survives the store commit');
      assert.equal(record.cursor, serverCursor);
    } else {
      assert.doesNotMatch(record.text, /answer/);
    }
    if (race === 'newer-cursor') assert.equal(record.text, 'live wins');
    if (race === 'approval') assert.equal(record.approvals[0]?.id, 'approval');
    if (race === 'structured-cut-rejected') assert.equal(record.text, 'legacy stable');
    if (race === 'legacy-cut-advanced') assert.equal(record.text, '');
  }
});

async function sessionSurfaces(t, suffix, { sleeping = false, receipt = 'started', kind, onChooseProject, hydrate } = {}) {
  const { observeRuntimeFrame } = await import('../public/runtime-state.js');
  const w = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  }).window;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { seedRuntimeSnapshot, runtimeStore, setRuntimeTransport } = await import('../public/runtime-state.js');
  const { openRuntimeSessions, configureRuntimeSessions } = await import('../public/runtime-sessions.js');
  const { closeModal } = await import('../public/ui/modal.js');
  const [a, b, c] = ['a', 'b', 'c'].map(key => owner(key + '-' + suffix));
  const snapshot = { ok: true, backendInstance: a.backendInstance,
    items: [a, b, c].map(o => ({ ...(sleeping ? dormant(o) : liveItem(o)), ...(kind ? { kind } : {}),
      workspace: { ...locator(o), repoId: o.repoId, branch: o.conversationId } })) };
  seedRuntimeSnapshot(snapshot);
  const host = document.createElement('div');
  document.body.append(host);
  const calls = [], reads = [], held = new Map();
  const tick = () => new Promise(resolve => setImmediate(resolve));
  global.fetch = async (url, options = {}) => {
    const target = new URL(url, 'http://fixture.invalid').searchParams.get('conversationId');
    const body = options.body ? JSON.parse(options.body) : null;
    if (body) calls.push(body);
    const reply = body ? held.get(body.action + ':' + (body.owner?.conversationId ?? body.conversationId)) : target && defer();
    if (!body && target) reads.push(reply);
    return { ok: true, json: async () => {
      const result = reply ? await reply.promise : body ? { ok: true, data: { messages: [] } } : { ...snapshot };
      if (result.ok && body?.command?.type === 'prompt' && receipt) {
        const cursor = runtimeStore.get(body.owner.conversationId)?.cursor || 0;
        observeRuntimeFrame(frame(body.owner, cursor + 1, { type: 'response', command: 'prompt',
          id: body.command.id, success: receipt !== 'reject', ...(receipt === 'reject' ? {} : { data: { disposition: receipt } }) }));
      }
      return result;
    } };
  };
  const view = createRuntimeConversation({ host, onChooseProject, hydrate });
  configureRuntimeSessions({ focusView: id => view.show(id) });
  t.after(() => { closeModal(); configureRuntimeSessions({}); view.dispose(); setRuntimeTransport({ online: true }); w.close(); });
  const { el } = await import('../public/state.js');
  const modal = el.modalCard;
  const open = async (o, options) => {
    openRuntimeSessions({}, { id: o.workspaceId, epoch: o.workspaceEpoch, repoId: o.repoId }, options);
    await tick();
  };
  const pick = o => modal.querySelector('[data-conversation-id="' + o.conversationId + '"]').click();
  const type = (input, text) => { input.value = text; input.dispatchEvent(new w.Event('input')); };
  return { a, b, c, view, w, host, modal, open, pick, closeModal, type, calls, reads, held, tick, runtimeStore, setRuntimeTransport, snapshot, seedRuntimeSnapshot };
}

for (const tool of ['bash', 'write']) test('cold resume discovers first-turn history at binding: ' + tool, async t => {
  const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
  const { observeRuntimeFrame, refreshRuntimeViews } = await import('../public/runtime-state.js');
  const bound = owner(crypto.randomUUID()), reserved = { ...bound, sessionId: null };
  const id = bound.conversationId, queries = [], reads = [], actions = [];
  let recovery;
  const { view, host, tick, runtimeStore, seedRuntimeSnapshot } = await sessionSurfaces(t, 'cold-' + tool,
    { hydrate: (...args) => recovery.one(...args) });
  const { markPendingRun } = await import('../public/runtime-draft.js');
  let item = { ...dormant(bound), kind: 'project', hasHistory: false, provisional: false };
  const snapshot = () => ({ ok: true, backendInstance: bound.backendInstance, items: [item] });
  assert.ok(markPendingRun({ item, owner: { ...bound, backendInstance: 'old' } }, 'original input', 'prior'));
  seedRuntimeSnapshot(snapshot());
  t.mock.method(global, 'fetch', async (url, options = {}) => {
    const body = options.body && JSON.parse(options.body);
    let result;
    if (body?.parent) {
      queries.push(item.hasHistory);
      result = item.hasHistory ? { ok: true, version: 1, tasks: [] } : { ok: false, code: 'stale_parent_scope' };
    } else if (body) {
      actions.push(body.action);
      item = { ...item, revision: 2, lifecycle: 'starting', owner: reserved };
      result = { ok: true, conversationId: id, owner: reserved };
    } else if (url.includes('conversationId=')) {
      reads.push('dormant-history');
      result = { ok: false, code: 'history_unavailable' };
    } else result = snapshot();
    return { ok: result.ok, json: async () => result };
  });
  recovery = createRuntimeRecovery({ store: runtimeStore, observe: observeRuntimeFrame, changed: refreshRuntimeViews,
    read: async ({ action, command }) => {
      reads.push(command?.type || action);
      if (action === 'events') return { ok: true, owner: bound, cursor: 1, item, approvals: [], events: [] };
      if (action === 'execution-history') return { ok: false, code: 'history_unavailable' };
      return { ok: true, data: { messages: [
        { role: 'user', content: [{ type: 'text', text: 'original input' }] },
        { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'thinking', thinking: 'prior reasoning' },
          { type: 'toolCall', id: 'call', name: tool, arguments: tool === 'bash' ? { command: 'ls' } : { path: 'note', content: 'text' } }] },
      ] } };
    } });
  view.show(id);
  await tick();
  // No gap in the new owner's event ring. Only binding proves the old file exists.
  assert.ok(observeRuntimeFrame(frame(reserved, 1, { type: 'bridge_status', state: 'ready' })));
  item = { ...item, lifecycle: 'ready', eventSequence: 1, revision: 3 };
  seedRuntimeSnapshot(snapshot());
  item = { ...item, owner: bound, hasHistory: true, revision: 4,
    execution: { ...item.execution, sessionBound: true, previousSessionId: null, sessionBoundAtSequence: 1 } };
  assert.ok(observeRuntimeFrame({ type: 'runtime_state', owner: bound, item }));
  await tick();
  refreshRuntimeViews();
  await tick();
  assert.deepEqual(actions, ['resume']);
  assert.deepEqual(reads, ['events', 'execution-history', 'get_messages', 'events']);
  assert.deepEqual(queries, [true]);
  assert.equal(host.querySelector('.native-subagent-tasks,.rtc-approval'), null);
  assert.equal(host.querySelectorAll('.rtc-recovery-record').length, 1);
  assert.equal(host.querySelector('.rtc-history-user-text')?.textContent, 'original input');
  const blocks = runtimeStore.get(id).timeline;
  assert.deepEqual(blocks.map(b => b.kind), ['user', 'thinking', 'tools']);
  assert.equal(blocks[1].text, 'prior reasoning');
  assert.equal(blocks[2].tools[0].name, tool);
  assert.equal(blocks[2].tools[0].state, 'incomplete');
});

test('first live settlement does not rehydrate the running generation on locator confirmation', async () => {
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const store = createRuntimeStore(), current = owner('already-bound');
  for (const hasHistory of [false, true]) {
    store.seed({ backendInstance: current.backendInstance, items: [{ ...liveItem(current), hasHistory }] });
    assert.equal(store.get(current.conversationId).needsNativeHistory, false);
  }
});

async function assertUploadBlocked(host, tick) {
  const win = host.ownerDocument.defaultView, original = global.fetch;
  let uploads = 0;
  global.fetch = (url, opts) => {
    if (String(url).startsWith('/api/upload?')) { uploads++; return { ok: false, json: async () => ({ ok: false }) }; }
    return original(url, opts);
  };
  try {
    for (const type of ['drop', 'paste']) {
      const event = new win.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, type === 'drop' ? 'dataTransfer' : 'clipboardData',
        { value: { files: [new win.File(['example'], 'sample.txt')] } });
      host.querySelector('.rtc-composer').dispatchEvent(event);
    }
    await tick();
    assert.equal(uploads, 0);
    assert.equal(host.querySelector('.rtc-attachment-tray').hidden, true);
  } finally { global.fetch = original; }
}

test('stopping disables upload through the picker, paste and drop', async t => {
  const { a, host, view, tick, snapshot, seedRuntimeSnapshot } = await sessionSurfaces(t, 'stopping-files', { kind: 'project' });
  snapshot.items[0].activity = 'stopping';
  snapshot.items[0].revision++;
  seedRuntimeSnapshot(snapshot);
  view.show(a.conversationId);
  assert.equal(host.querySelector('.rtc-attach').disabled, true);
  await assertUploadBlocked(host, tick);
});

test('cold resume distinguishes a changed workspace from a retryable launch failure', async t => {
  const choices = [];
  const { a, b, host, view, calls, held, tick } = await sessionSurfaces(t, 'cold-stale', {
    sleeping: true, kind: 'project', onChooseProject: (...args) => choices.push(args),
  });
  const retry = host.querySelector('.rtc-retry-resume');
  for (const [target, code] of [[a, 'stale_workspace'], [b, 'runtime_start_failed']]) {
    const reply = defer();
    held.set('resume:' + target.conversationId, reply);
    view.show(target.conversationId, { automaticHistory: false });
    reply.resolve({ ok: false, code });
    await tick();
    assert.equal(retry.hidden, false);
    if (target === a) {
      assert.match(host.querySelector('.rtc-notice').textContent, /工作区已变化/);
      assert.equal(retry.textContent, '选择项目');
      assert.equal(host.querySelector('textarea').readOnly, true);
      await assertUploadBlocked(host, tick);
    } else assert.equal(retry.textContent, '重试');
    retry.click();
    await tick();
    assert.equal(choices.length, 1);
    assert.equal(calls.filter(c => c.action === 'resume' && c.conversationId === target.conversationId).length, target === a ? 1 : 2);
    assert.ok(!calls.some(c => c.command));
  }
});

test('managed workspace selects its exact epoch on every opening and never targets an unrelated row', async t => {
  const { a, c, modal, open, closeModal, calls } = await sessionSurfaces(t, 'managed');
  const selected = () => modal.querySelector('[aria-pressed="true"]')?.dataset.conversationId;
  await open(c);
  assert.equal(selected(), c.conversationId);
  closeModal();
  await open(a);
  assert.equal(selected(), a.conversationId);
  closeModal();
  await open({ ...a, workspaceEpoch: 'replacement' });
  assert.equal(selected(), undefined);
  assert.equal(modal.querySelector('.runtime-body').hidden, true);
  assert.equal(calls.length, 0);
});

test('old modal focus receipts cannot replace the newest central choice or start stale reads', async t => {
  const { a, b, c, view, open, pick, held, calls, tick } = await sessionSurfaces(t, 'intent');
  view.show(a.conversationId);
  await open(a);
  const old = defer();
  held.set('focus:' + b.conversationId, old);
  pick(b); pick(c);
  await tick();
  assert.equal(view.conversationId, c.conversationId);
  old.resolve({ ok: true });
  await tick();
  assert.equal(view.conversationId, c.conversationId);
  assert.equal(calls.some(body => body.action === 'read' && body.owner.conversationId === b.conversationId), false);
});

for (const early of [false, true]) test('dialog preserves accepted worktree prompt until attributed settlement, early=' + early, async t => {
  const { a, view, modal, open, type, tick, calls, runtimeStore, closeModal, held } =
    await sessionSurfaces(t, 'interrupt-' + early, { kind: 'worktree', receipt: null });
  const { interruptedRuns } = await import('../public/runtime-draft.js');
  const { observeRuntimeFrame } = await import('../public/runtime-state.js');
  view.show(a.conversationId);
  await open(a);
  const http = defer();
  held.set('command:' + a.conversationId, http);
  type(modal.querySelector('.runtime-body textarea'), 'review from dialog');
  modal.querySelector('.runtime-controls .primary').click();
  await tick();
  const id = calls.find(body => body.command?.type === 'prompt').command.id;
  closeModal();
  const emit = (n, event) => assert.ok(observeRuntimeFrame(frame(a, n, event)));
  emit(1, { type: 'execution_submission', command: 'prompt', id });
  emit(2, { type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
  emit(3, { type: 'agent_start', generationRequestId: id });
  const terminal = () => emit(4, { type: 'agent_settled', generationRequestId: id, generationResult: { requestId: id, outcome: 'success' } });
  if (early) terminal();
  http.resolve({ ok: true });
  await tick();
  const record = runtimeStore.get(a.conversationId);
  assert.equal(record.draft, '');
  const afterCrash = () => interruptedRuns({ ...record, owner: null }, a.backendInstance);
  if (!early) {
    assert.deepEqual(afterCrash()?.texts, ['review from dialog']);
    terminal();
  }
  assert.equal(afterCrash(), null);
});

for (const surface of ['central', 'dialog']) test(surface + ' preserves displaced input when the runtime exits before HTTP and Pi acknowledgement', async t => {
  const { a, b, host, view, modal, open, type, held, tick, calls, runtimeStore, seedRuntimeSnapshot, snapshot } =
    await sessionSurfaces(t, 'lost-owner-' + surface, { kind: 'worktree', receipt: null });
  const { interruptedRuns } = await import('../public/runtime-draft.js');
  view.show(a.conversationId);
  const isDialog = surface === 'dialog';
  if (isDialog) await open(a);
  const input = isDialog ? modal.querySelector('.runtime-body textarea') : host.querySelector('.rtc-composer textarea');
  const http = defer();
  held.set('command:' + a.conversationId, http);
  type(input, 'unconfirmed input');
  (isDialog ? modal.querySelector('.runtime-controls .primary') :
    [...host.querySelectorAll('button')].find(button => button.textContent === '发送')).click();
  await tick();
  assert.equal(calls.filter(call => call.command?.type === 'prompt').length, 1);
  type(input, 'newer draft');
  snapshot.items[0] = { ...snapshot.items[0], lifecycle: 'dormant', owner: null, error: 'runtime_unavailable', revision: 2 };
  assert.ok(seedRuntimeSnapshot(snapshot));
  http.resolve({ ok: true });
  await tick();
  const after = runtimeStore.get(a.conversationId);
  assert.equal(after.owner, null);
  assert.equal(after.draft, 'newer draft');
  assert.equal(interruptedRuns(runtimeStore.get(b.conversationId), a.backendInstance), null);
  assert.deepEqual(interruptedRuns(after, a.backendInstance)?.texts, ['unconfirmed input']);
});

for (const surface of ['central', 'dialog']) test(surface + ' warns when a review copy cannot be persisted and keeps the new edit', async t => {
  const { a, w, host, view, modal, open, type, tick, calls, runtimeStore } =
    await sessionSurfaces(t, 'quota-' + surface, { kind: 'worktree', receipt: null });
  const { observeRuntimeFrame } = await import('../public/runtime-state.js');
  view.show(a.conversationId);
  const dialog = surface === 'dialog';
  if (dialog) await open(a);
  const field = dialog ? modal.querySelector('.runtime-body textarea') : host.querySelector('.rtc-composer textarea');
  const set = w.Storage.prototype.setItem;
  try {
    w.Storage.prototype.setItem = function(key, value) {
      if (key.endsWith(':unsettled')) throw new w.DOMException('full', 'QuotaExceededError');
      return set.call(this, key, value);
    };
    type(field, 'original');
    (dialog ? modal.querySelector('.runtime-controls .primary') : host.querySelector('.rtc-send')).click();
    await tick();
    type(field, 'new input');
    const prompts = calls.filter(body => body.command?.type === 'prompt');
    assert.equal(prompts.length, 1);
    assert.ok(observeRuntimeFrame(frame(a, runtimeStore.get(a.conversationId).cursor + 1, {
      type: 'response', command: 'prompt', id: prompts[0].command.id, success: false,
    })));
    await tick();
    const warning = dialog ? modal.querySelector('.wt-notice') : host.querySelector('.rtc-notice');
    assert.match(warning.textContent, /暂存失败|未能保存发送原文|原文未保存/);
    assert.equal(field.value, 'new input');
    assert.equal(runtimeStore.get(a.conversationId).draft, 'new input');
  } finally { w.Storage.prototype.setItem = set; }
});

test('isolated session dialog keeps the exact draft after dispatch followed by native rejection', async t => {
  const { a, view, modal, open, type, tick, calls, runtimeStore } = await sessionSurfaces(t, 'reject', { receipt: 'reject' });
  view.show(a.conversationId);
  await open(a);
  const field = modal.querySelector('.runtime-body textarea');
  type(field, 'keep on rejection');
  const send = modal.querySelector('.runtime-controls .primary');
  send.click();
  await tick();
  assert.equal(calls.filter(body => body.command?.type === 'prompt').length, 1);
  assert.equal(runtimeStore.get(a.conversationId).draft, 'keep on rejection');
  assert.equal(field.value, 'keep on rejection');
  assert.equal(send.disabled, false);
});

test('central and modal share one text revision through pending persistence, navigation and a late ACK', async t => {
  const { a, b, host, modal, open, closeModal, view, type, held, tick, runtimeStore } = await sessionSurfaces(t, 'draft');
  const { runtimeDraftKey, restoreRuntimeDraft } = await import('../public/runtime-draft.js');
  const key = runtimeDraftKey(locator(a));
  const main = host.querySelector('.rtc-composer textarea');
  view.show(a.conversationId);
  type(main, 'older');
  await open(a, { selectedId: a.conversationId });
  const field = modal.querySelector('.runtime-body textarea');
  assert.equal(field.value, 'older');
  type(field, 'newer');
  closeModal();
  view.show(b.conversationId);
  assert.equal(main.value, '');
  view.show(a.conversationId);
  assert.equal(main.value, 'newer');
  assert.equal(restoreRuntimeDraft(key), 'newer');
  await open(a);
  const ack = defer();
  held.set('command:' + a.conversationId, ack);
  modal.querySelector('.runtime-controls .primary').click();
  await tick();
  closeModal();
  type(main, 'newest');
  ack.resolve({ ok: true });
  await tick();
  assert.equal(runtimeStore.get(a.conversationId).draft, 'newest');
  held.clear();
  await open(a);
  modal.querySelector('.runtime-controls .primary').click();
  await tick();
  closeModal();
  view.show(b.conversationId);
  view.show(a.conversationId);
  assert.equal(main.value, '');
  assert.equal(restoreRuntimeDraft(key), '');
});

test('history searches during the same read locate only the last requested question, never resume on reconnect', async t => {
  const { a, view, reads, tick, host, setRuntimeTransport, calls } = await sessionSurfaces(t, 'lookup', { sleeping: true });
  const first = view.openHistory(locator(a), { userIndex: 0 });
  await tick();
  const next = view.openHistory(locator(a), { userIndex: 1 });
  await tick();
  assert.equal(reads.length, 1, 'same authoritative cut should not require a second request');
  reads[0].resolve(packet(a));
  assert.deepEqual(await Promise.all([first, next]), [false, true]);
  const output = host.querySelector('.rtc-output');
  assert.equal(output.dataset.historyMatch, '[null,1]');
  assert.equal(output.dataset.historyMatchState, 'found');
  setRuntimeTransport({ online: false });
  setRuntimeTransport({ online: true });
  await tick();
  assert.equal(calls.some(body => body.action === 'resume'), false);
});

test('a live search survives the focus acknowledgement but never a new execution cut', async t => {
  const { a, view, reads, tick, host, snapshot, seedRuntimeSnapshot } = await sessionSurfaces(t, 'search-focus');
  const update = changes => {
    const item = snapshot.items[0];
    snapshot.items[0] = { ...item, ...changes, revision: (item.revision || 0) + 1 };
    seedRuntimeSnapshot(snapshot);
  };
  const execution = { startSequence: 0, branchEpoch: 3, observedAt: 100 };
  update({ activity: 'idle', focused: false, attention: true, outcome: { kind: 'completed' }, execution });
  const opening = view.openHistory(locator(a), { userIndex: 0 });
  await tick();
  update({ focused: true, attention: false, outcome: null, execution: { ...execution, observedAt: 120 } });
  reads.at(-1).resolve(packet(a));
  assert.equal(await opening, true);
  assert.equal(host.querySelector('.rtc-output').dataset.historyMatchState, 'found');
  const next = view.openHistory(locator(a), { userIndex: 1 });
  await tick();
  update({ focused: false, eventSequence: 1 });
  reads.at(-1).resolve(packet(a));
  assert.equal(await next, false, 'a simultaneous cursor change cannot be treated as focus alone');
});

test('pending prompt gives explicit feedback for pasted and dropped files without appending them', async t => {
  const { a, w, view, tick, host, type, calls, held } = await sessionSurfaces(t, 'paste');
  const ack = defer();
  held.set('command:' + a.conversationId, ack);
  view.show(a.conversationId);
  const input = host.querySelector('.rtc-composer textarea');
  type(input, 'first');
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await tick();
  assert.equal(calls.filter(body => body.command?.type === 'prompt').length, 1);
  for (const kind of ['paste', 'drop']) {
    const event = new w.Event(kind, { bubbles: true, cancelable: true });
    const file = new w.File(['data'], 'during.png', { type: 'image/png' });
    Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer',
      { value: { files: [file], types: ['Files'] } });
    input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.match(host.textContent, /附件未添加/);
  }
  ack.resolve({ ok: true });
  await tick();
  assert.equal(calls.length, 1);
});

test('a dirty edit is recovered only after a new matching preflight and never sent by navigation', async t => {
  const { a, b, w, view, host, input, target, blocked, preflights, sends, tick, state, settle } = await runningEdit(t, 'local-draft');
  preflights[0].resolve(blocked);
  await tick();
  input.value = 'dirty edit';
  input.dispatchEvent(new w.Event('input'));
  settle();
  let revision = 1;
  async function reopen(reply) {
    view.show(b.conversationId);
    state(a, ++revision, 'idle');
    view.show(a.conversationId);
    host.querySelector('button.message-edit').click();
    await tick();
    state(a, ++revision, 'running');
    const field = host.querySelector('.message-edit-input');
    assert.equal(field.value, 'original', 'never expose a draft before the fresh proof');
    preflights.at(-1).resolve(reply);
    await tick();
    assert.equal(sends.length, 0);
    assert.equal(host.querySelector('.rtc-composer textarea').value, '');
    return field;
  }
  assert.equal((await reopen(blocked)).value, 'dirty edit');
  assert.equal((await reopen({ ...target, leafId: 'changed' })).value, 'original');
});

test('a retained question beyond the timeline cap opens a bounded native page, not an invented ordinal', async t => {
  const { a, view, host, reads, tick, calls } = await sessionSurfaces(t, 'paging', { sleeping: true });
  const { timelineFromMessages, MAX_BLOCKS } = await import('../public/runtime-timeline.js');
  const messages = Array.from({ length: MAX_BLOCKS + 10 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user', text: 'native ' + i, messageId: 'm' + i, userIndex: Math.floor(i / 2),
  }));
  const timeline = timelineFromMessages(messages.map(m => ({ role: m.role, content: [{ type: 'text', text: m.text }] })), { messageMeta: messages });
  assert.equal(timeline.blocks.length, MAX_BLOCKS);
  assert.equal(timeline.truncated, true);
  const history = { ok: true, sessionId: a.sessionId, locator: locator(a), messages,
    execution: { timeline: timeline.blocks, truncated: true } };
  const output = host.querySelector('.rtc-output');
  const lookup = async payload => {
    const reading = view.openHistory(locator(a), { userIndex: 0 });
    await tick();
    reads.at(-1).resolve(payload);
    assert.equal(await reading, true);
  };
  await lookup(history);
  assert.equal(output.dataset.historyMatchState, 'found');
  assert.match(output.querySelector('[data-history-user-index="0"]').textContent, /native 0/);
  assert.equal(output.querySelectorAll('.rtc-history-message').length, 20);
  output.querySelector('[data-history-page="next"]').click();
  assert.equal(output.ownerDocument.activeElement, output.querySelector('[data-history-page="next"]'));
  assert.doesNotMatch(output.textContent, /native 0\b/);
  for (let i = 2; i < Math.ceil(messages.length / 20); i++) output.querySelector('[data-history-page="next"]').click();
  assert.equal(output.ownerDocument.activeElement, output.querySelector('[data-history-page="prev"]'));
  output.querySelector('[data-history-page="recent"]').click();
  assert.equal(output.ownerDocument.activeElement, output);
  assert.ok(output.textContent.includes('native ' + (messages.length - 1)));
  await lookup({ ...history, messages: messages.map(m => ({ ...m, userIndex: null })) });
  assert.equal(output.dataset.historyMatchState, 'trimmed');
  assert.equal(calls.length, 0);
});

test('failed sibling keeps the recovery gate closed but need not reparse verified unchanged native bodies', async () => {
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
  const [a, b] = [owner('healthy'), owner('retry')];
  const store = createRuntimeStore(), reads = [];
  let ready = false, revision = 1, healthy = a, approvals = [];
  const item = o => ({ ...liveItem(o), revision, eventSequence: 0, hasHistory: true, historyRequired: true });
  const recover = createRuntimeRecovery({
    store, observe: f => store.apply(f), seed: snapshot => store.seed(snapshot),
    readSnapshot: async () => ({ ok: true, backendInstance: a.backendInstance, items: [item(healthy), item(b)] }),
    read: async request => {
      const o = request.owner;
      reads.push(o.conversationId + ':' + request.action);
      if (request.action === 'events') return { ok: o.conversationId !== b.conversationId || ready, owner: o, cursor: 0,
        historyRequired: true, events: [], approvals: o.conversationId === a.conversationId ? approvals : [], item: item(o) };
      assert.equal(request.action, 'execution-history');
      return packet(o);
    },
  });
  const count = key => reads.filter(r => r === key).length;
  assert.equal(await recover(1), false);
  assert.equal(await recover(1), false);
  assert.equal(count('healthy:events'), 2, 'approval and event authority rechecked on every attempt');
  assert.equal(count('healthy:execution-history'), 1);
  revision++;
  assert.equal(await recover(1), false);
  assert.equal(count('healthy:execution-history'), 2, 'a newer revision invalidates the prior proof');
  assert.equal(await recover(2), false);
  assert.equal(count('healthy:execution-history'), 3, 'a new transport generation takes a new cut');
  healthy = { ...a, runtimeGeneration: 'replacement' };
  assert.equal(await recover(2), false);
  assert.equal(count('healthy:execution-history'), 4, 'same revision, different owner cannot reuse the body');
  approvals = [{ id: 'ask', method: 'confirm', title: 'fixture' }];
  assert.equal(await recover(2), false);
  assert.equal(store.get(a.conversationId).approvals[0].id, 'ask', 'replayed approvals stay authoritative');
  assert.equal(count('healthy:execution-history'), 4, 'pending approval blocks a native replacement');
  approvals = [];
  assert.equal(await recover(2), false);
  assert.equal(count('healthy:execution-history'), 5, 'a prior approval invalidates the original clean cut');
  ready = true;
  assert.equal(await recover(2), true);
  assert.equal(count('healthy:execution-history'), 5);
  assert.equal(count('retry:execution-history'), 1);
  assert.equal(await recover(2), true);
  assert.equal(count('healthy:execution-history'), 6, 'completed recovery never keeps retry-only evidence');
});

for (const mode of ['away', 'reopened', 'newer-typing', 'wrong-entry', 'cancel']) {
  test('unsubmitted edit before initial preflight awaits both proofs: ' + mode, async t => {
    const { a, b, w, view, host, input, blocked, preflights, sends, tick, state, settle } = await runningEdit(t, 'early-' + mode);
    const type = (field, value) => { field.value = value; field.dispatchEvent(new w.Event('input')); };
    type(input, 'very early edit');
    if (mode === 'cancel') input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    view.show(b.conversationId);
    if (mode === 'away') { preflights[0].resolve(blocked); await tick(); }
    settle();
    state(a, 2, 'idle');
    view.show(a.conversationId);
    host.querySelector('button.message-edit').click();
    await tick();
    state(a, 3, 'running');
    const field = host.querySelector('.message-edit-input');
    assert.equal(field.value, 'original');
    preflights[1].resolve(blocked);
    await tick();
    if (mode !== 'away') assert.equal(field.value, 'original');
    if (mode === 'newer-typing') type(field, 'new draft');
    preflights[0].resolve(mode === 'wrong-entry' ? { ...blocked, entryId: 'other' } : blocked);
    await tick();
    const expected = mode === 'newer-typing' ? 'new draft'
      : mode === 'wrong-entry' || mode === 'cancel' ? 'original' : 'very early edit';
    assert.equal(field.value, expected);
    assert.equal(sends.length, 0);
  });
}

for (const [from, to] of [['main', 'modal'], ['modal', 'main'], ['modal', 'modal']]) {
  test('one pending prompt across composers: ' + from + ' to ' + to, async t => {
    const { a, b, view, host, modal, open, pick, closeModal, type, held, tick, calls, w, runtimeStore } = await sessionSurfaces(t, from + '-' + to);
    const modalField = () => modal.querySelector('.runtime-body textarea');
    const modalSend = () => modal.querySelector('.runtime-controls .primary');
    const mainField = host.querySelector('.rtc-composer textarea');
    const mainSend = host.querySelector('.rtc-composer [aria-label="发送消息"]');
    const pressEnter = () => mainField.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const messages = id => calls.filter(body => body.owner?.conversationId === id && body.command?.type === 'prompt').map(body => body.command.message);
    view.show(a.conversationId);
    const ack = defer();
    held.set('command:' + a.conversationId, ack);
    type(mainField, 'same prompt');
    if (from === 'main') pressEnter();
    else { await open(a); modalSend().click(); }
    await tick();
    assert.deepEqual(messages(a.conversationId), ['same prompt']);
    if (from === 'modal') closeModal();
    if (to === 'modal') await open(a);
    const isDisabled = (to === 'main' ? mainSend : modalSend()).disabled;
    (to === 'main' ? pressEnter : () => modalSend().click())();
    await tick();
    assert.deepEqual(messages(a.conversationId), ['same prompt']);
    assert.equal(isDisabled, true);
    type(to === 'main' ? mainField : modalField(), 'next draft');
    if (to === 'modal') closeModal();

    // The original flight survives a close, an open, and selecting another row.
    await open(a);
    pick(b);
    await tick();
    assert.equal(modalSend().disabled, false);
    type(modalField(), 'other session');
    modalSend().click();
    await tick();
    assert.deepEqual(messages(b.conversationId), ['other session']);
    closeModal();
    view.show(a.conversationId);
    ack.resolve(from === 'main' ? { ok: false, code: 'runtime_busy' } : { ok: true });
    await tick();
    assert.deepEqual(messages(a.conversationId), ['same prompt'], 'no automatic replay');
    assert.equal(runtimeStore.get(a.conversationId).draft, 'next draft');
    assert.equal(mainSend.disabled, false);
    held.delete('command:' + a.conversationId);
    pressEnter();
    await tick();
    assert.deepEqual(messages(a.conversationId), ['same prompt', 'next draft']);
    assert.equal(mainField.value, '');
  });
}

test('owner replacement skips the old send lock and old receipts cannot unlock or clear the new flight', async t => {
  const { a, view, host, type, held, tick, calls, runtimeStore, snapshot, seedRuntimeSnapshot } = await sessionSurfaces(t, 'new-owner');
  const key = 'command:' + a.conversationId;
  const button = host.querySelector('.rtc-composer [aria-label="发送消息"]');
  const receiptA = defer(), receiptB = defer();
  view.show(a.conversationId);
  type(host.querySelector('.rtc-composer textarea'), 'first');
  held.set(key, receiptA);
  button.click();
  await tick();
  const b = { ...a, runtimeId: 'replacement', runtimeGeneration: 'next' };
  snapshot.items[0] = { ...snapshot.items[0], owner: b, revision: 2 };
  seedRuntimeSnapshot(snapshot);
  assert.equal(button.disabled, false);
  type(host.querySelector('.rtc-composer textarea'), 'replacement draft');
  held.set(key, receiptB);
  button.click();
  await tick();
  assert.equal(calls.filter(body => body.command?.type === 'prompt').length, 2);
  assert.equal(calls.at(-1).owner.runtimeId, 'replacement');
  receiptA.resolve({ ok: true });
  await tick();
  assert.equal(button.disabled, true, 'old owner cannot release the new submission');
  assert.equal(runtimeStore.get(a.conversationId).draft, 'replacement draft');
  receiptB.resolve({ ok: true });
  await tick();
  assert.equal(button.disabled, false);
  assert.equal(runtimeStore.get(a.conversationId).draft, '');
});

for (const mode of ['accepted', 'edited', 'edited-again', 'failure', 'owner-changed', 'same-project-sibling', 'shared-key-with-main', 'edited-before-and-after']) {
  test('modal first prompt reconciles only the proven promoted draft: ' + mode, async t => {
    const { a, b, view, modal, open, closeModal, type, held, tick, calls, runtimeStore, snapshot, seedRuntimeSnapshot } =
      await sessionSurfaces(t, 'promote-' + mode);
    const { projectRuntimeDraftKey, runtimeDraftKey, restoreRuntimeDraft, saveRuntimeDraft } = await import('../public/runtime-draft.js');
    const project = { ...snapshot.items[0], kind: 'project', projectDraft: true, provisional: true };
    const key = projectRuntimeDraftKey(project), native = runtimeDraftKey(locator(a)), sibling = runtimeDraftKey(locator(b));
    snapshot.items[0] = project;
    seedRuntimeSnapshot(snapshot);
    saveRuntimeDraft(sibling, 'sibling draft');
    if (mode === 'edited' || mode === 'shared-key-with-main') view.show(a.conversationId);
    const sharedProject = mode === 'same-project-sibling' || mode === 'shared-key-with-main';
    await open(a);
    const textarea = modal.querySelector('.runtime-body textarea');
    const ack = defer();
    held.set('command:' + a.conversationId, ack);
    type(textarea, 'first prompt');
    modal.querySelector('.runtime-controls .primary').click();
    await tick();
    assert.equal(restoreRuntimeDraft(key), 'first prompt');
    if (mode === 'edited' || mode === 'edited-before-and-after') type(textarea, 'later draft');
    if (mode === 'edited-again') { type(textarea, 'temporary'); type(textarea, 'first prompt'); }
    if (sharedProject) closeModal();
    const replaced = mode === 'owner-changed';
    const promoted = { ...project, owner: replaced ? { ...a, runtimeGeneration: 'replacement' } : a,
      revision: 2, projectDraft: false, provisional: false };
    snapshot.items[0] = promoted;
    if (sharedProject) {
      // A new provisional draft may already own the same project-level key.
      const old = snapshot.items[1];
      snapshot.items[1] = { ...old, kind: 'project', projectDraft: true, provisional: true,
        owner: { ...old.owner, workspaceId: a.workspaceId }, workspace: { ...project.workspace, conversationId: b.conversationId } };
      saveRuntimeDraft(projectRuntimeDraftKey(snapshot.items[1]), 'first prompt');
    }
    seedRuntimeSnapshot(snapshot);
    if (mode === 'edited' || mode === 'edited-before-and-after') {
      assert.equal(restoreRuntimeDraft(native), 'later draft', 'reload before ACK sees the migrated draft');
    }
    if (mode === 'edited-before-and-after') {
      type(textarea, 'after promotion');
      closeModal();
      assert.equal(restoreRuntimeDraft(native), 'after promotion', 'close flushes latest text into the new key');
    }
    ack.resolve(mode === 'failure' ? { ok: false, code: 'tool_guard_unavailable' } : { ok: true });
    await tick();
    const expected = mode === 'edited-before-and-after' ? 'after promotion' : mode === 'edited' ? 'later draft'
      : ['failure', 'edited-again', 'owner-changed'].includes(mode) ? 'first prompt' : '';
    assert.equal(runtimeStore.get(a.conversationId).draft, expected);
    if (sharedProject) assert.equal(restoreRuntimeDraft(projectRuntimeDraftKey(snapshot.items[1])), 'first prompt');
    if (!replaced && !sharedProject) {
      assert.equal(restoreRuntimeDraft(native), expected);
      assert.equal(restoreRuntimeDraft(key), '');
    } else if (replaced) assert.equal(restoreRuntimeDraft(key), 'first prompt');
    assert.equal(restoreRuntimeDraft(sibling), 'sibling draft');
    assert.equal(calls.filter(request => request.command?.type === 'prompt').length, 1);
  });
}

for (const from of ['main', 'modal']) {
  test('shared send blocks same-owner restart and close, without blocking peer, read, stop or recovery: ' + from, async t => {
    const { a, b, view, host, modal, open, pick, closeModal, type, held, tick, calls, snapshot, seedRuntimeSnapshot, runtimeStore } =
      await sessionSurfaces(t, 'lifecycle-' + from);
    const { runtimeSessionAction } = await import('../public/api.js');
    const { createSidebarPreviewRow } = await import('../public/sessions.js');
    const { closeActionMenu } = await import('../public/ui/action-menu.js');
    const button = (label, root = modal) => [...root.querySelectorAll('button')].find(x => x.textContent === label);
    const lifecycleCalls = owner => calls.filter(r => ['restart', 'close'].includes(r.action) && r.owner?.conversationId === owner.conversationId);
    view.show(a.conversationId);
    const ack = defer();
    held.set('command:' + a.conversationId, ack);
    if (from === 'main') {
      type(host.querySelector('.rtc-composer textarea'), 'prompt');
      host.querySelector('.rtc-composer [aria-label="发送消息"]').click();
      await open(a);
    } else {
      await open(a);
      type(modal.querySelector('.runtime-body textarea'), 'prompt');
      modal.querySelector('.runtime-controls .primary').click();
    }
    await tick();
    assert.equal(calls.filter(r => r.command?.type === 'prompt').length, 1);
    const originallyDisabled = ['重启', '关闭会话'].map(label => button(label).disabled);
    for (const label of ['重启', '关闭会话']) {
      button(label).click();
      await tick();
    }
    for (const action of ['restart', 'close']) await runtimeSessionAction({ action, owner: a });
    assert.deepEqual(lifecycleCalls(a), []);
    assert.deepEqual(originallyDisabled, [true, true]);
    // Fresh sidebar menus show the same guard.
    const row = createSidebarPreviewRow({ conversationId: a.conversationId, sessionId: a.sessionId, title: 'fixture' }, () => {}, '/fixture');
    document.body.append(row);
    row.querySelector('.pj-sess-menu-trigger').click();
    assert.equal(button('重启会话', document.querySelector('#actionMenu')).disabled, true);
    assert.equal(button('关闭会话', document.querySelector('#actionMenu')).disabled, true);
    closeActionMenu();
    pick(b);
    await tick();
    assert.equal(button('重启').disabled, false);
    const version = '2'.repeat(64);
    held.set('restart-impact:' + b.conversationId, { promise: Promise.resolve({
      ok: true, version, impact: { turn: false, compaction: false, writes: false, unknown: false,
        processes: 0, approvals: 0, children: 0, deliveries: 0 },
    }) });
    button('重启').click();
    await tick();
    assert.equal(lifecycleCalls(b).length, 1);
    assert.deepEqual(calls.filter(r => r.owner?.conversationId === b.conversationId && r.action?.startsWith('restart'))
      .map(r => r.action), ['restart-impact', 'restart']);
    assert.deepEqual(lifecycleCalls(b)[0].args, { version, confirmed: false });
    const record = { ...snapshot.items[0], revision: 2, activity: 'running' };
    snapshot.items[0] = record; seedRuntimeSnapshot(snapshot);
    pick(a);
    await tick();
    assert.equal(button('停止').disabled, false);
    const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
    held.set('events:' + a.conversationId, { promise: Promise.resolve({
      ok: true, owner: a, cursor: 0, events: [], approvals: [], item: record,
    }) });
    const recover = createRuntimeRecovery({ store: runtimeStore, read: runtimeSessionAction, observe: () => {} });
    assert.equal(await recover.one(a.conversationId, a), true, 'owner recovery still authoritatively reads events');
    assert.equal(calls.at(-1).action, 'events');
    assert.equal(await runtimeSessionAction({ action: 'read', owner: a }).then(r => r.ok), true);
    const stop = runtimeSessionAction({ action: 'command', owner: a, command: { type: 'abort' } });
    await tick();
    assert.equal(calls.at(-1).command?.type, 'abort', 'same-owner explicit Stop can dispatch');
    assert.equal(calls.at(-1).owner.conversationId, a.conversationId);
    ack.resolve({ ok: false, code: 'runtime_busy' });
    await stop;
    await tick();
    assert.equal(button('重启').disabled, false);
    button('关闭会话').click();
    assert.equal(lifecycleCalls(a).length, 0, 'close waits for confirmation');
    const { el } = await import('../public/state.js');
    el.confirmCard.querySelector('button.danger').click();
    await tick();
    assert.equal(lifecycleCalls(a).length, 1, 'the user can explicitly retry after acknowledgement');
    closeModal();
  });
}

for (const switchToSibling of [false, true]) {
  test('same-project sibling keeps its own storage when a modal timer spans a draft promotion: ' + switchToSibling, async t => {
    const { a, b, modal, open, pick, type, held, tick, snapshot, seedRuntimeSnapshot } = await sessionSurfaces(t, 'promotion-timer-' + switchToSibling);
    const { projectRuntimeDraftKey, runtimeDraftKey, restoreRuntimeDraft, saveRuntimeDraft, DRAFT_SAVE_DEBOUNCE_MS } =
      await import('../public/runtime-draft.js');
    const project = { ...snapshot.items[0], kind: 'project', projectDraft: true, provisional: true };
    const key = projectRuntimeDraftKey(project);
    snapshot.items[0] = project;
    seedRuntimeSnapshot(snapshot);
    await open(a);
    const field = modal.querySelector('.runtime-body textarea'), ack = defer();
    held.set('command:' + a.conversationId, ack);
    type(field, 'first');
    modal.querySelector('.runtime-controls .primary').click();
    await tick();
    type(field, 'A next');
    snapshot.items[0] = { ...project, projectDraft: false, provisional: false, revision: 2 };
    const old = snapshot.items[1];
    snapshot.items[1] = { ...old, kind: 'project', projectDraft: true, provisional: true,
      owner: { ...old.owner, workspaceId: a.workspaceId }, workspace: { ...project.workspace, conversationId: b.conversationId } };
    const siblingKey = projectRuntimeDraftKey(snapshot.items[1]);
    saveRuntimeDraft(siblingKey, 'B own draft');
    seedRuntimeSnapshot(snapshot);
    if (switchToSibling) { pick(b); await tick(); type(field, 'B next'); }
    ack.resolve({ ok: true });
    await tick();
    await new Promise(resolve => setTimeout(resolve, DRAFT_SAVE_DEBOUNCE_MS + 10));
    assert.equal(restoreRuntimeDraft(siblingKey), switchToSibling ? 'B next' : 'B own draft');
    assert.equal(restoreRuntimeDraft(runtimeDraftKey(locator(a))), 'A next');
  });
}
