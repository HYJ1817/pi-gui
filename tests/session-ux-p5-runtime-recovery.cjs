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

async function runningEdit(t, suffix) {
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
  seedRuntimeSnapshot({ backendInstance: a.backendInstance, items: [busyItem(a), busyItem(b)] });
  const preflights = [], sends = [];
  const target = { ok: true, canEdit: true, sessionId: a.sessionId, userIndex: 0, text: 'original',
    entryId: 'u1', parentId: null, leafId: 'a1', hasImages: false, hasToolsAfter: true };
  const blocked = { ...target, canEdit: false, reason: 'runtime_busy' };
  global.fetch = async (_, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (body?.action === 'edit-preflight') {
      const reply = defer();
      preflights.push({ ...reply, body });
      return { ok: true, json: () => reply.promise };
    }
    if (body?.action === 'edit-resend') sends.push(body);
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
  const message = { role: 'user', content: 'original' };
  emit(a, 1, { type: 'message_start', message });
  emit(a, 2, { type: 'message_end', message });
  emit(a, 3, { type: 'agent_start' });
  const open = host.querySelector('button.message-edit');
  open.click();
  await tick();
  await new Promise(resolve => w.requestAnimationFrame(resolve));
  const input = host.querySelector('.message-edit-input');
  const submit = host.querySelector('.message-edit-submit');
  const status = host.querySelector('.message-edit-status');
  const settle = () => emit(a, 4, { type: 'agent_settled' });
  return { w, d, view, host, open, input, submit, status, target, blocked, preflights, sends,
    a, b, state, settle, tick, seedRuntimeSnapshot, refreshRuntimeViews };
}

test('Runtime rechecks a busy message edit in place only after its own idle transition', async t => {
  const { w, d, view, host, input, submit, status, target, blocked, preflights, sends,
    a, b, state, settle, tick, refreshRuntimeViews } = await runningEdit(t, 'success');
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
  state(a, 2, 'idle');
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
  state(a, 3, 'running');
  open.click();
  await tick();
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
  preflights[2].resolve(Promise.reject(new Error('fixture network interruption')));
  await tick();
  assert.match(status.textContent, /无法检查/);
  assert.equal(retry.getAttribute('aria-disabled'), 'false');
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
