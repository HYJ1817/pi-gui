'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const text = value => ({ type: 'text', text: value });
const user = content => ({ role: 'user', content });
const assistant = (content, stopReason, model = 'model-a') => ({
  role: 'assistant', content, stopReason, model, provider: 'test-provider',
  usage: { input: 0, output: 3, totalTokens: 3 },
});
const start = message => ({ type: 'message_start', message });
const end = message => ({ type: 'message_end', message });
const call = (id, name) => ({ type: 'toolCall', id, name, arguments: {} });

test('Runtime groups only its current owned live evidence and preserves the original messages', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://fixture.invalid/', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const fetches = [];
  global.fetch = async (url, options) => {
    fetches.push({ url: String(url), options });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  t.after(() => w.close());

  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { observeRuntimeFrame, runtimeStore, seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const makeOwner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo',
    workspaceId: 'work-' + id, workspaceEpoch: '1', conversationId: id,
    runtimeId: 'runtime-' + id, runtimeGeneration: 'generation', sessionId: 'native-' + id });
  const owner = makeOwner('one');
  const other = makeOwner('two');
  const fallback = makeOwner('fallback');
  const imageEdit = makeOwner('image-edit');
  const item = (runtimeOwner, execution) => ({ conversationId: runtimeOwner.conversationId, owner: runtimeOwner,
    revision: 1, lifecycle: 'ready', activity: 'running', execution });
  const meta = { branchEpoch: 0, startSequence: 0, observedAt: 1000 };
  seedRuntimeSnapshot({ backendInstance: owner.backendInstance,
    items: [item(owner, meta), item(other, meta), item(fallback, meta), item(imageEdit, meta)] });

  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => view.dispose());
  view.show(owner.conversationId);
  const output = view.element.querySelector('.rtc-output');
  const sequences = new Map();
  const emit = (event, runtimeOwner = owner, activity = null) => {
    const next = (sequences.get(runtimeOwner.conversationId) || 0) + 1;
    sequences.set(runtimeOwner.conversationId, next);
    assert.equal(observeRuntimeFrame({ type: 'runtime_event', owner: runtimeOwner, eventSequence: next,
      execution: { ...meta, observedAt: 1000 + next }, event: projectRuntimeEvent(event, activity) }), true);
  };
  const turnOf = node => node.closest('.execution-turn');
  const firstInput = user([text('重复的任务文本'), { type: 'image', mimeType: 'image/png',
    data: 'iVBORw0KGgo=' }]);
  emit({ type: 'execution_submission', id: 'p1', command: 'prompt' });
  emit(start(firstInput));
  const authoritativeInput = user([text('重复的任务文本 **授权正文**\n\n<pi-file name="note.txt" meta="text">\n文件正文\n</pi-file>'),
    firstInput.content[1]]);
  emit(end(authoritativeInput));
  emit({ type: 'agent_start' });
  const input = output.querySelector('[data-role="user"]');
  assert.ok(input);
  const turn = turnOf(input);
  assert.ok(turn, 'accepted user event projects to one Timeline');
  assert.equal(input.querySelectorAll('img').length, 1);
  assert.equal(input.querySelector('strong')?.textContent, '授权正文');
  assert.match(input.querySelector('.msg-file')?.textContent || '', /note\.txt/);
  assert.ok(input.querySelector('.message-edit'));

  const progress = assistant([text('执行前说明'), { type: 'thinking', thinking: '公开思考' },
    call('first', 'read'), call('second', 'grep')], 'toolUse');
  emit(start(progress));
  emit(end(progress));
  emit({ type: 'tool_execution_start', toolCallId: 'first', toolName: 'read', args: { path: 'SECRET_RAW_ARGUMENT' } },
    owner, { kind: 'read', title: '读取 state.js', fileName: 'state.js' });
  emit({ type: 'tool_execution_start', toolCallId: 'second', toolName: 'grep' }, owner,
    { kind: 'search', title: '搜索工具条目', hitCount: 2 });
  emit({ type: 'tool_execution_end', toolCallId: 'second', isError: true, result: { output: 'SECRET_RAW_RESULT' } }, owner,
    { kind: 'search', title: '搜索工具条目', hitCount: 2 });
  emit({ type: 'tool_execution_end', toolCallId: 'first', isError: false });
  const plan = { tool: 'gui_plan', version: 1, revision: 1, turnId: 'plan-turn', tasks: [
    { id: 'step-a', title: '审阅代码', status: 'completed' },
    { id: 'step-b', title: '核对结果', status: 'in_progress' },
  ] };
  const planResponse = assistant([call('plan-call', 'gui_plan')], 'toolUse');
  emit(start(planResponse));
  emit(end(planResponse));
  emit({ type: 'tool_execution_start', toolCallId: 'plan-call', toolName: 'gui_plan',
    args: { tasks: plan.tasks } });
  emit({ type: 'tool_execution_end', toolCallId: 'plan-call', result: { details: plan } });
  const steer = user([text('运行期间追加的要求')]);
  emit(start(steer));
  emit(end(steer));
  const final = assistant([text('**最后结果**')], 'stop', 'model-b');
  emit(start(final));
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '**最后' },
    usage: { input: 0, output: 1 } });
  const assistantAction = '[data-role="assistant"] :is(.message-regenerate, .message-copy, .message-usage)';
  assert.equal(turn.querySelector(assistantAction), null, 'no assistant message actions while streaming, including provisional usage');
  assert.equal(turn.querySelector('[data-execution-part="usage"]'), null, 'no separate execution usage part');
  assert.equal(view.element.querySelector('.ui2-runtime-usage'), null, 'no old bottom usage strip');
  emit(end(final));
  assert.equal(turn.querySelector(assistantAction), null, 'the end of one assistant message is not a settled task');
  assert.equal(d.querySelector('#messageUsagePopover:not([hidden])'), null, 'partial usage has no popup entry');
  emit({ type: 'agent_settled', aborted: false });

  assert.equal(turnOf(input), turn, 'render does not replace the input or turn');
  assert.equal(output.querySelectorAll('[data-role="user"]').length, 2);
  assert.equal(output.querySelectorAll('.execution-turn').length, 1);
  assert.match(turn.querySelector('[data-execution-part="plan"]').textContent, /审阅代码/);
  assert.doesNotMatch(turn.querySelector('[data-execution-part="progress"]').textContent, /运行期间追加的要求/);
  assert.match(turn.querySelector('[data-execution-part="activity-flow"]').textContent, /运行期间追加的要求/);
  assert.equal(turn.querySelectorAll('.turn-outcome').length, 1);
  const workHead = turn.querySelector('.execution-activity-group button');
  if (workHead.getAttribute('aria-expanded') === 'false') workHead.click();
  const activities = [...turn.querySelectorAll('.execution-activity-item')];
  assert.deepEqual(activities.map(row => row.dataset.status), ['completed', 'failed']);
  activities[0].querySelector('button').click();
  assert.match(activities[0].textContent, /当前视图无权读取详情/);
  assert.equal(turn.querySelectorAll('.ui2-runtime-tools').length, 0, 'legacy tool cards do not duplicate structured activity');
  const strong = [...turn.querySelectorAll('strong')].find(node => node.textContent === '最后结果');
  assert.ok(strong, 'the existing final Markdown renderer is retained');
  assert.ok([...turn.querySelectorAll('details')].every(node => !node.contains(strong)), 'the answer stays visible outside disclosures');
  const settledButton = turn.querySelector('.message-usage');
  assert.ok(settledButton, 'settled turn keeps one usage action');
  settledButton.click();
  const settledPop = d.querySelector('#messageUsagePopover');
  assert.doesNotMatch(settledPop.textContent, /流式中/);
  assert.equal(settledPop.querySelectorAll('.usage-pop-response, .usage-pop-model').length, 0,
    'settled turn shows only cumulative values, with no response/model details');
  assert.equal(settledPop.querySelector('.usage-pop-total')?.textContent, '9',
    'whole-turn total comes from verified recorded rows');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(turn.querySelectorAll('.message-regenerate').length, 1);
  turn.querySelector('.message-regenerate').click();
  await new Promise(resolve => setImmediate(resolve));
  const preflight = fetches.map(({ options }) => {
    try { return JSON.parse(options?.body); } catch { return null; }
  }).find(body => body?.action === 'edit-preflight');
  assert.equal(preflight?.edit?.userIndex, 0, 'regenerate targets the original task, even with a supplemental user input');
  assert.equal(preflight?.edit?.kind, 'regenerate');
  assert.doesNotMatch(output.innerHTML, /SECRET_RAW_ARGUMENT|SECRET_RAW_RESULT/);
  assert.ok(!fetches.some(({ url }) => /tool.*detail/i.test(url)));

  const otherInput = user([text('重复的任务文本')]);
  emit(start(otherInput), other);
  emit(end(otherInput), other);
  view.show(other.conversationId);
  assert.equal(output.querySelectorAll('.execution-turn').length, 1);
  assert.equal(output.querySelectorAll('img').length, 0);
  assert.doesNotMatch(output.textContent, /最后结果|读取 state.js/);
  view.show(owner.conversationId);
  assert.equal(output.querySelector('[data-role="user"]'), input);
  assert.equal(turnOf(input), turn);
  assert.equal(turn.querySelector('.execution-activity-group button').getAttribute('aria-expanded'), 'true');

  emit({ type: 'execution_submission', id: 'steer-batch', command: 'prompt' });
  emit({ type: 'agent_start' });
  emit(start(otherInput)); emit(end(otherInput));
  const batchTurn = turnOf([...output.querySelectorAll('[data-role="user"]')].at(-1));
  const inFlight = assistant([call('pending-read', 'read')], 'toolUse');
  emit(start(inFlight)); emit(end(inFlight));
  emit({ type: 'tool_execution_start', toolCallId: 'pending-read', toolName: 'read' });
  const batchHead = batchTurn.querySelector('.execution-activity-group > button');
  if (batchHead.getAttribute('aria-expanded') === 'true') batchHead.click();
  for (const id of ['steer-one', 'steer-two']) {
    emit({ type: 'execution_submission', id, command: 'steer' });
    emit({ type: 'response', id, command: 'steer', success: true, data: { disposition: 'queued' } });
  }
  emit({ type: 'tool_execution_end', toolCallId: 'pending-read', toolName: 'read' });
  for (const count of [2, 3]) {
    emit(start(steer)); emit(end(steer));
    const inputs = batchTurn.querySelectorAll('[data-role="user"]');
    assert.equal(inputs.length, count);
    assert.equal(inputs[count - 1].closest('[hidden]'), null);
    assert.equal(batchHead.isConnected, true);
    assert.equal(batchHead.getAttribute('aria-expanded'), 'false');
  }
  emit(start(final)); emit(end(final)); emit({ type: 'agent_settled', aborted: false });
  assert.equal(batchTurn.dataset.status, 'completed');
  emit({ type: 'execution_submission', id: 'after-steers', command: 'prompt' });
  emit({ type: 'agent_start' }); emit(start(otherInput)); emit(end(otherInput));
  assert.equal(output.querySelectorAll('.execution-turn').length, 3);
  assert.equal(batchTurn.querySelectorAll('[data-role="user"]').length, 3);
  emit(start(final)); emit(end(final)); emit({ type: 'agent_settled', aborted: false });

  // A legacy run stays usable when no P5 execution provenance is on the frame.
  assert.equal(observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: sequences.get(owner.conversationId) + 1,
    event: start(user([text('旧协议任务')])) }), true);
  const legacy = [...output.querySelectorAll('[data-role="user"]')].find(node => node.textContent.includes('旧协议任务'));
  assert.ok(legacy);
  assert.equal(turnOf(legacy), null);

  view.show(fallback.conversationId);
  const retriedInput = user([text('相同提交只显示一次')]);
  emit({ type: 'execution_submission', id: 'failed-prompt', command: 'prompt' }, fallback);
  emit(start(retriedInput), fallback);
  emit(end(retriedInput), fallback);
  emit({ type: 'agent_start', generationRequestId: 'failed-prompt' }, fallback);
  const failedResponse = assistant([], 'error');
  emit(start(failedResponse), fallback);
  emit(end(failedResponse), fallback);
  emit({ type: 'agent_settled', generationResult: {
    requestId: 'failed-prompt', outcome: 'failed', hasVisibleOutput: false,
  } }, fallback);
  seedRuntimeSnapshot({ backendInstance: fallback.backendInstance,
    items: [{ ...item(fallback, meta), revision: 2, error: 'generation_failed' }] });
  const retainedInput = output.querySelector('[data-role="user"]');
  const retriedTurn = turnOf(retainedInput);
  assert.equal(retriedTurn?.dataset.status, 'failed');
  assert.equal(retriedTurn.querySelectorAll('.turn-outcome').length, 1);
  assert.match(retriedTurn.querySelector('.turn-outcome-label').textContent, /供应商未返回.*详情/);
  assert.equal(host.querySelector('.rtc-retry-generation'), null, 'the untagged echo gives no manual replay authority');

  emit({ type: 'execution_submission', id: 'fallback-prompt', command: 'prompt', fallbackOf: 'failed-prompt' }, fallback);
  emit({ type: 'agent_start', generationRequestId: 'fallback-prompt' }, fallback);
  emit({ ...start(retriedInput), generationRequestId: 'fallback-prompt' }, fallback);
  emit(end(retriedInput), fallback);
  assert.equal(output.querySelectorAll('[data-role="user"]').length, 1, 'a witnessed fallback echo keeps the original input');
  assert.equal(output.querySelector('[data-role="user"]'), retainedInput);
  assert.equal(turnOf(retainedInput), retriedTurn);
  assert.equal(retriedTurn.dataset.status, 'running');
  assert.equal(retriedTurn.querySelectorAll('.turn-outcome').length, 0);

  const fallbackAnswer = assistant([text('备用模型答复')], 'stop', 'model-b');
  emit(start(fallbackAnswer), fallback);
  emit(end(fallbackAnswer), fallback);
  emit({ type: 'agent_settled', aborted: false }, fallback);
  assert.match(retriedTurn.querySelector('[data-execution-part="answer"]').textContent, /备用模型答复/);
  assert.equal(retriedTurn.dataset.status, 'completed');
  assert.equal(retriedTurn.querySelectorAll('.turn-outcome').length, 1);

  emit({ type: 'execution_submission', id: 'deliberate-repeat', command: 'prompt', fallbackOf: 'unknown-parent' }, fallback);
  emit({ ...start(retriedInput), generationRequestId: 'deliberate-repeat' }, fallback);
  emit(end(retriedInput), fallback);
  const repeated = [...output.querySelectorAll('[data-role="user"]')].at(-1);
  assert.equal(output.querySelectorAll('[data-role="user"]').length, 2, 'unverified fallback provenance cannot deduplicate an input');
  assert.notEqual(turnOf(repeated), retriedTurn);
  assert.equal(repeated.dataset.historyUserIndex, '2', 'the hidden native echo still advances the target ordinal');
  const editButton = repeated.querySelector('button.message-edit');
  assert.equal(editButton.disabled, true);
  assert.equal(repeated.querySelector('.message-copy').disabled, false);
  editButton.click();
  assert.equal(output.querySelector('.message-edit-input'), null);
  emit({ type: 'agent_settled', aborted: false }, fallback);
  assert.equal(observeRuntimeFrame({ type: 'runtime_state', owner: fallback,
    item: { ...item(fallback, meta), activity: 'idle', revision: 2 } }), true);
  assert.equal(repeated.querySelector('button.message-edit'), editButton);
  assert.equal(editButton.disabled, false);
  emit({ type: 'queue_update', steering: ['queued'], followUp: [] }, fallback);
  assert.equal(editButton.disabled, true);
  emit({ type: 'queue_update', steering: [], followUp: [] }, fallback);
  assert.equal(editButton.disabled, false);
  editButton.click();
  await new Promise(resolve => setImmediate(resolve));
  const edit = fetches.map(({ options }) => {
    try { return JSON.parse(options?.body); } catch { return null; }
  }).find(body => body?.action === 'edit-preflight' && body.edit?.kind === 'edit');
  assert.equal(edit?.edit?.userIndex, 2, 'the original edit preflight targets the corresponding native entry');

  const editOriginal = runtimeStore.beginUserEdit(fallback.conversationId, fallback, 0);
  assert.ok(editOriginal);
  assert.equal(runtimeStore.applyUserEdit(fallback.conversationId, fallback, editOriginal, { text: '保留任务，替换旧尾部' }), true);
  emit({ type: 'agent_settled', aborted: false }, fallback);
  emit(start(user([text('编辑分支后的新任务')])), fallback);
  const currentUserIndices = runtimeStore.get(fallback.conversationId).timeline.filter(block => block.kind === 'user')
    .map(block => block.userIndex);
  assert.deepEqual(currentUserIndices, [0, 1], 'accepting a new tail also removes the fallback echo index');

  view.show(imageEdit.conversationId);
  emit(start(firstInput), imageEdit);
  emit(end(firstInput), imageEdit);
  emit({ type: 'agent_settled', aborted: false }, imageEdit);
  const imageTarget = runtimeStore.beginUserEdit(imageEdit.conversationId, imageEdit, 0);
  assert.ok(imageTarget);
  const inputNode = output.querySelector('[data-role="user"]');
  assert.equal(runtimeStore.applyUserEdit(imageEdit.conversationId, imageEdit, imageTarget, { text: '' }), true);
  assert.equal(imageTarget.target.text, '', 'HTTP-first acceptance keeps an intentionally empty body');
  emit(start(user([firstInput.content[1]])), imageEdit);
  emit(end(user([firstInput.content[1]])), imageEdit);
  assert.equal(output.querySelectorAll('[data-role="user"]').length, 1, 'an image-only edit echo replaces the original input');
  assert.equal(output.querySelector('[data-role="user"]'), inputNode);
  assert.equal(inputNode.querySelectorAll('.msg-att-chip img').length, 1, 'the authorized image remains visible');
  assert.equal(imageTarget.target.text, '');
});

test('regenerate and edit-resend invalidate prior settlement across intermediate replies, tools, steers, fallback, and parallel sessions', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://fixture.invalid/', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  global.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });

  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { observeRuntimeFrame, runtimeStore, seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const makeOwner = id => ({ backendInstance: 'backend-settle', projectId: 'project', repoId: 'repo',
    workspaceId: 'work-' + id, workspaceEpoch: '1', conversationId: id,
    runtimeId: 'runtime-' + id, runtimeGeneration: 'gen-1', sessionId: 'native-' + id });
  const ownerA = makeOwner('settle-a');
  const ownerB = makeOwner('settle-b');
  const ownerFb = makeOwner('settle-fb');
  const ownerFbReuse = makeOwner('settle-fb-reuse');
  const branchEpochs = new Map([[ownerA.conversationId, 0], [ownerB.conversationId, 0], [ownerFb.conversationId, 0], [ownerFbReuse.conversationId, 0]]);
  const sequences = new Map();
  const makeItem = (o, activity = 'idle', revision = 1) => ({
    conversationId: o.conversationId, owner: o, revision, lifecycle: 'ready', activity,
    execution: { branchEpoch: branchEpochs.get(o.conversationId) || 0, startSequence: 0, observedAt: 1000 },
  });
  seedRuntimeSnapshot({ backendInstance: 'backend-settle', items: [makeItem(ownerA), makeItem(ownerB), makeItem(ownerFb), makeItem(ownerFbReuse)] });

  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => { view.dispose(); w.close(); });
  view.show(ownerA.conversationId);
  const output = view.element.querySelector('.rtc-output');

  const emit = (event, runtimeOwner = ownerA, activity = null) => {
    const next = (sequences.get(runtimeOwner.conversationId) || 0) + 1;
    sequences.set(runtimeOwner.conversationId, next);
    if (event.type === 'execution_branch') {
      const nextEpoch = (branchEpochs.get(runtimeOwner.conversationId) || 0) + 1;
      branchEpochs.set(runtimeOwner.conversationId, nextEpoch);
      assert.equal(observeRuntimeFrame({
        type: 'runtime_state', owner: runtimeOwner,
        item: makeItem(runtimeOwner, 'running', nextEpoch + 1),
      }), true);
    }
    const epoch = branchEpochs.get(runtimeOwner.conversationId) || 0;
    assert.equal(observeRuntimeFrame({
      type: 'runtime_event', owner: runtimeOwner, eventSequence: next,
      execution: { branchEpoch: epoch, startSequence: 0, observedAt: 1000 + next },
      event: projectRuntimeEvent(event, activity),
    }), true);
  };
  const assistantActions = () => output.querySelectorAll('[data-role="assistant"] :is(.message-copy, .message-regenerate, .message-usage)');

  // Turn 1 on Session A runs and settles normally.
  emit({ type: 'agent_start' });
  emit(start(user([text('第一轮问题')])));
  emit(end(user([text('第一轮问题')])));
  const firstReply = assistant([text('第一轮最终答案')], 'stop');
  emit(start(firstReply));
  emit(end(firstReply));
  assert.equal(assistantActions().length, 0, 'single message_end before agent_settled shows no actions');
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-regenerate').length, 1);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-usage').length, 1);

  // Regenerate Turn 1 (reuses the exact same user block object).
  const pendingRegen = runtimeStore.beginUserEdit(ownerA.conversationId, ownerA, 0);
  assert.ok(pendingRegen);
  assert.equal(runtimeStore.applyUserEdit(ownerA.conversationId, ownerA, pendingRegen, { text: '第一轮问题', entryId: 'u-regen-1' }), true);
  emit({ type: 'execution_branch' });
  emit({ type: 'agent_start' });
  emit(start(user([text('第一轮问题')])));
  emit(end(user([text('第一轮问题')])));
  // Intermediate reply + tool execution + steer + final message_end (still before agent_settled).
  const midReply = assistant([text('先查一下文件'), call('t1', 'read')], 'toolUse');
  emit(start(midReply));
  emit(end(midReply));
  assert.equal(assistantActions().length, 0, 'regenerated turn intermediate message_end must not inherit old settlement');
  emit({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'read' }, ownerA, { kind: 'read', title: '读取文件' });
  assert.equal(assistantActions().length, 0, 'regenerated turn during tool execution shows no actions');
  emit({ type: 'tool_execution_end', toolCallId: 't1', isError: false });
  emit(start(user([text('顺便补一句')])));
  emit(end(user([text('顺便补一句')])));
  assert.equal(assistantActions().length, 0, 'supplemental steer during regenerated turn does not settle prior assistant reply');
  const regenFinal = assistant([text('重新生成后的最终答复')], 'stop');
  emit(start(regenFinal));
  emit(end(regenFinal));
  assert.equal(assistantActions().length, 0, 'final message_end before agent_settled still shows no actions');

  // Parallel Session B settles independently while Session A is still running its regenerated turn.
  emit({ type: 'agent_start' }, ownerB);
  emit(start(user([text('并行会话 B 任务')])), ownerB);
  emit(end(user([text('并行会话 B 任务')])), ownerB);
  const replyB = assistant([text('并行会话 B 答案')], 'stop');
  emit(start(replyB), ownerB);
  emit(end(replyB), ownerB);
  emit({ type: 'agent_settled', aborted: false }, ownerB);
  view.show(ownerB.conversationId);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1, 'parallel session B settled actions appear');
  view.show(ownerA.conversationId);
  assert.equal(assistantActions().length, 0, 'switching back to running session A keeps regenerated turn unsettled');

  // Session A finally settles.
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-regenerate').length, 1);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-usage').length, 1);

  // Turn 2 starts while Turn 1 is settled: Turn 1 keeps its action bar, Turn 2 stays without actions until settled.
  emit({ type: 'agent_start' });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1, 'prior settled turn keeps action bar when next run starts');
  emit(start(user([text('第二轮问题')])));
  emit(end(user([text('第二轮问题')])));
  const turn2Mid = assistant([text('第二轮中间回复')], 'stop');
  emit(start(turn2Mid));
  emit(end(turn2Mid));
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1, 'only Turn 1 has actions while Turn 2 is unsettled');
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 2, 'both Turn 1 and Turn 2 show actions once Turn 2 settles');

  // Edit-resend on Turn 2: Turn 1 keeps its actions, Turn 2 loses old settlement until re-settled.
  const pendingEdit = runtimeStore.beginUserEdit(ownerA.conversationId, ownerA, 2);
  assert.ok(pendingEdit);
  assert.equal(runtimeStore.applyUserEdit(ownerA.conversationId, ownerA, pendingEdit, { text: '第二轮修改后问题', entryId: 'u-edit-2' }), true);
  emit({ type: 'execution_branch' });
  emit({ type: 'agent_start' });
  emit(start(user([text('第二轮修改后问题')])));
  emit(end(user([text('第二轮修改后问题')])));
  const editedMid = assistant([text('修改后的中间回复')], 'stop');
  emit(start(editedMid));
  emit(end(editedMid));
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1, 'edit-resend keeps Turn 1 actions and suppresses unsettled Turn 2 actions');
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 2, 'edited Turn 2 shows actions after agent_settled');

  // Failed edit/regenerate that emitted execution_branch during nav before prompt_rejected rollback:
  // cancelUserEdit must preserve prior settlement and not merge the next new turn as supplemental.
  const usageBeforeCancel = output.querySelectorAll('[data-role="assistant"] .message-usage').length;
  assert.ok(usageBeforeCancel >= 1, 'settled turn has usage before failed edit');
  const cancelledEdit = runtimeStore.beginUserEdit(ownerA.conversationId, ownerA, 2);
  assert.ok(cancelledEdit);
  emit({ type: 'execution_branch' });
  assert.equal(runtimeStore.cancelUserEdit(ownerA.conversationId, ownerA, cancelledEdit), true);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 2, 'rolled-back edit keeps both settled turns action bars');
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-regenerate').length, 2, 'rolled-back edit keeps regenerate actions');
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-usage').length, usageBeforeCancel, 'rolled-back edit keeps usage actions');
  emit({ type: 'agent_start' });
  emit(start(user([text('回滚后的全新第三轮')])));
  emit(end(user([text('回滚后的全新第三轮')])));
  const turn3Block = runtimeStore.get(ownerA.conversationId).timeline.find(b => b.kind === 'user' && b.text === '回滚后的全新第三轮');
  assert.ok(turn3Block);
  assert.equal(runtimeStore.isSupplementalRunInput(turn3Block), false, 'next turn after cancelled edit is not misclassified as supplemental');
  const turn3Reply = assistant([text('第三轮最终答案')], 'stop');
  emit(start(turn3Reply));
  emit(end(turn3Reply));
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 2, 'Turn 3 stays unsettled before agent_settled');
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 3, 'Turn 3 shows actions after agent_settled');

  // Model fallback reusing user input after failed agent_settled must not leak old settlement.
  view.show(ownerFb.conversationId);
  emit({ type: 'execution_submission', id: 'p-fb-1', command: 'prompt' }, ownerFb);
  emit(start(user([text('触发回退的问题')])), ownerFb);
  emit(end(user([text('触发回退的问题')])), ownerFb);
  emit({ type: 'agent_start', generationRequestId: 'p-fb-1' }, ownerFb);
  const partialErr = assistant([text('失败前残句')], 'error');
  emit(start(partialErr), ownerFb);
  emit(end(partialErr), ownerFb);
  emit({ type: 'agent_settled', generationResult: { requestId: 'p-fb-1', outcome: 'failed', hasVisibleOutput: true } }, ownerFb);
  emit({ type: 'execution_submission', id: 'p-fb-2', command: 'prompt', fallbackOf: 'p-fb-1' }, ownerFb);
  emit({ type: 'agent_start', generationRequestId: 'p-fb-2' }, ownerFb);
  emit({ ...start(user([text('触发回退的问题')])), generationRequestId: 'p-fb-2' }, ownerFb);
  emit(end(user([text('触发回退的问题')])), ownerFb);
  const fbMid = assistant([text('备用模型中间段')], 'stop', 'model-fallback');
  emit(start(fbMid), ownerFb);
  emit(end(fbMid), ownerFb);
  assert.equal(assistantActions().length, 0, 'model fallback intermediate reply must not inherit failed turn settlement');
  emit({ type: 'agent_settled', aborted: false }, ownerFb);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1, 'fallback turn shows actions only after fallback settles');

  // Model fallback with hasVisibleOutput: false reuses the exact user block object via P5 fallbackInput.
  view.show(ownerFbReuse.conversationId);
  emit({ type: 'execution_submission', id: 'p-fbr-1', command: 'prompt' }, ownerFbReuse);
  emit(start(user([text('回退复用输入对象')])), ownerFbReuse);
  emit(end(user([text('回退复用输入对象')])), ownerFbReuse);
  emit({ type: 'agent_start', generationRequestId: 'p-fbr-1' }, ownerFbReuse);
  emit(start(assistant([], 'error')), ownerFbReuse);
  emit(end(assistant([], 'error')), ownerFbReuse);
  emit({ type: 'agent_settled', generationResult: { requestId: 'p-fbr-1', outcome: 'failed', hasVisibleOutput: false } }, ownerFbReuse);
  emit({ type: 'execution_submission', id: 'p-fbr-2', command: 'prompt', fallbackOf: 'p-fbr-1' }, ownerFbReuse);
  emit({ type: 'agent_start', generationRequestId: 'p-fbr-2' }, ownerFbReuse);
  emit({ ...start(user([text('回退复用输入对象')])), generationRequestId: 'p-fbr-2' }, ownerFbReuse);
  emit(end(user([text('回退复用输入对象')])), ownerFbReuse);
  const fbrMid = assistant([text('回退复用后的中间答复'), call('t-fb', 'read')], 'toolUse', 'model-fallback');
  emit(start(fbrMid), ownerFbReuse);
  emit(end(fbrMid), ownerFbReuse);
  assert.equal(assistantActions().length, 0, 'reused-input fallback intermediate reply has no actions before agent_settled');
  emit({ type: 'agent_settled', aborted: false }, ownerFbReuse);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-copy').length, 1);
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-usage').length, 1);
});

test('editing a supplemental/steer user message creates a fresh unsettled turn and targets its own userIndex on regenerate', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://fixture.invalid/', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
    'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
  global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  const fetches = [];
  global.fetch = async (url, options) => {
    fetches.push({ url: String(url), options });
    return { ok: true, json: async () => ({ ok: true }) };
  };

  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { observeRuntimeFrame, runtimeStore, seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const owner = { backendInstance: 'backend-steer-edit', projectId: 'project', repoId: 'repo',
    workspaceId: 'work-steer', workspaceEpoch: '1', conversationId: 'conv-steer-edit',
    runtimeId: 'runtime-steer', runtimeGeneration: 'gen-1', sessionId: 'native-steer' };
  let branchEpoch = 0;
  let seq = 0;
  const makeItem = (activity = 'idle', revision = 1) => ({
    conversationId: owner.conversationId, owner, revision, lifecycle: 'ready', activity,
    execution: { branchEpoch, startSequence: 0, observedAt: 1000 },
  });
  seedRuntimeSnapshot({ backendInstance: 'backend-steer-edit', items: [makeItem()] });

  const host = d.createElement('div');
  d.body.append(host);
  const view = createRuntimeConversation({ host });
  t.after(() => { view.dispose(); w.close(); });
  view.show(owner.conversationId);
  const output = view.element.querySelector('.rtc-output');

  const emit = (event, activity = null) => {
    seq++;
    if (event.type === 'execution_branch') {
      branchEpoch++;
      assert.equal(observeRuntimeFrame({ type: 'runtime_state', owner, item: makeItem('running', branchEpoch + 1) }), true);
    }
    assert.equal(observeRuntimeFrame({
      type: 'runtime_event', owner, eventSequence: seq,
      execution: { branchEpoch, startSequence: 0, observedAt: 1000 + seq },
      event: projectRuntimeEvent(event, activity),
    }), true);
  };

  // Turn 1: primary user input (userIndex 0) -> mid assistant -> supplemental steer (userIndex 1) -> final assistant -> settled.
  emit({ type: 'agent_start' });
  emit(start(user([text('主任务问题')])));
  emit(end(user([text('主任务问题')])));
  const midA = assistant([text('主任务前半段说明')], 'stop');
  emit(start(midA));
  emit(end(midA));
  emit(start(user([text('运行中补充要求')])));
  emit(end(user([text('运行中补充要求')])));
  const steerBlock = runtimeStore.get(owner.conversationId).timeline.find(b => b.kind === 'user' && b.userIndex === 1);
  assert.ok(steerBlock);
  assert.equal(runtimeStore.isSupplementalRunInput(steerBlock), true, 'mid-run steer is marked supplemental');
  const finalA = assistant([text('合并补充后的答案')], 'stop');
  emit(start(finalA));
  emit(end(finalA));
  emit({ type: 'agent_settled', aborted: false });
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-regenerate').length, 1);

  // Cancelling an edit on the supplemental input must preserve its supplemental status and settled actions.
  const cancelled = runtimeStore.beginUserEdit(owner.conversationId, owner, 1);
  assert.ok(cancelled);
  assert.equal(runtimeStore.cancelUserEdit(owner.conversationId, owner, cancelled), true);
  assert.equal(runtimeStore.isSupplementalRunInput(steerBlock), true, 'cancelled edit preserves supplemental flag');
  assert.equal(output.querySelectorAll('[data-role="assistant"] .message-regenerate').length, 1);

  // Now edit & resend the supplemental steer (userIndex 1) into an independent new turn!
  const pendingSteerEdit = runtimeStore.beginUserEdit(owner.conversationId, owner, 1);
  assert.ok(pendingSteerEdit);
  assert.equal(runtimeStore.applyUserEdit(owner.conversationId, owner, pendingSteerEdit, { text: '编辑后的独立补充任务', entryId: 'u-steer-edited' }), true);
  assert.equal(runtimeStore.isSupplementalRunInput(steerBlock), false, 'applied edit clears old supplemental mark');
  emit({ type: 'execution_branch' });
  emit({ type: 'agent_start' });
  emit(start(user([text('编辑后的独立补充任务')])));
  emit(end(user([text('编辑后的独立补充任务')])));

  // Intermediate reply + tool execution + final message_end before agent_settled MUST NOT show actions on the new turn.
  const newMid = assistant([text('补充任务中间回复'), call('t-steer', 'read')], 'toolUse');
  emit(start(newMid));
  emit(end(newMid));
  const newMidRow = [...output.querySelectorAll('[data-role="assistant"]')].find(r => r.textContent.includes('补充任务中间回复'));
  assert.ok(newMidRow);
  assert.equal(newMidRow.querySelector('.message-actions'), null, 'edited supplemental turn intermediate message_end must not inherit Turn 1 settlement');
  emit({ type: 'tool_execution_start', toolCallId: 't-steer', toolName: 'read' }, { kind: 'read', title: '读取文件' });
  assert.equal(newMidRow.querySelector('.message-actions'), null, 'edited supplemental turn during tool execution has no actions');
  emit({ type: 'tool_execution_end', toolCallId: 't-steer', isError: false });

  const newFinal = assistant([text('补充任务最终答案')], 'stop');
  emit(start(newFinal));
  emit(end(newFinal));
  const newFinalRow = [...output.querySelectorAll('[data-role="assistant"]')].find(r => r.textContent.includes('补充任务最终答案'));
  assert.ok(newFinalRow);
  assert.equal(newFinalRow.querySelector('.message-actions'), null, 'edited supplemental final message_end before agent_settled has no actions');

  // Settle the new turn: actions appear on newFinalRow and Regenerate targets userIndex 1 (NOT 0!).
  emit({ type: 'agent_settled', aborted: false });
  assert.ok(newFinalRow.querySelector('.message-copy'), 'settled edited supplemental turn shows copy');
  assert.ok(newFinalRow.querySelector('.message-usage'), 'settled edited supplemental turn shows usage');
  const regenBtn = newFinalRow.querySelector('.message-regenerate');
  assert.ok(regenBtn, 'settled edited supplemental turn shows regenerate');
  fetches.length = 0;
  regenBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  const preflight = fetches.map(({ options }) => {
    try { return JSON.parse(options?.body); } catch { return null; }
  }).find(body => body?.action === 'edit-preflight' && body.edit?.kind === 'regenerate');
  assert.equal(preflight?.edit?.userIndex, 1, 'regenerate on edited supplemental turn targets userIndex 1, not Turn 1 userIndex 0');
});

for (const verified of [true, false]) {
  test('BUG-V100-18: Runtime disconnect freezes ' + (verified ? 'verified P5' : 'native fallback') + ' clocks until authoritative sync', async t => {
    const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
      { url: 'http://fixture.invalid/', pretendToBeVisual: true });
    const w = dom.window, d = w.document;
    for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent',
      'Node', 'MutationObserver']) global[key] = key === 'window' ? w : w[key];
    global.requestAnimationFrame = w.requestAnimationFrame.bind(w);
    global.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
    global.fetch = async () => ({ ok: true, json: async () => ({ ok: true, items: [] }) });
    const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
    const { observeRuntimeFrame, runtimeStore, seedRuntimeSnapshot, setRuntimeTransport } = await import('../public/runtime-state.js');
    const { projectRuntimeEvent } = await import('../server/session-runtime.js');
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const clocks = new Map();
    const schedule = w.setInterval.bind(w), cancel = w.clearInterval.bind(w);
    t.mock.method(w, 'setInterval', (fn, period) => {
      const handle = schedule(fn, period);
      if (period === 1000) clocks.set(handle, fn);
      return handle;
    });
    t.mock.method(w, 'clearInterval', handle => { clocks.delete(handle); cancel(handle); });
    const advance = ms => { now += ms; for (const paint of clocks.values()) paint(); };
    const backendInstance = 'clock-' + verified;
    const items = ['a', 'b'].map(conversationId => ({
      conversationId, revision: 1, lifecycle: 'ready', activity: 'running',
      owner: { backendInstance, projectId: 'project', repoId: 'repo', workspaceId: backendInstance + '-ws-' + conversationId,
        workspaceEpoch: '1', conversationId, runtimeId: 'runtime-' + conversationId, runtimeGeneration: '1', sessionId: backendInstance + '-session-' + conversationId },
      execution: verified ? { branchEpoch: 0, startSequence: 0, observedAt: now } : undefined,
    }));
    seedRuntimeSnapshot({ backendInstance, items });
    const host = d.createElement('div'); d.body.append(host);
    const view = createRuntimeConversation({ host });
    t.after(() => { view.dispose(); setRuntimeTransport({ online: true }); w.close(); });
    view.show('a');
    const sequences = [0, 0];
    const emit = (i, event) => assert.equal(observeRuntimeFrame({
      type: 'runtime_event', owner: items[i].owner, eventSequence: ++sequences[i],
      execution: verified ? { ...items[i].execution, observedAt: now } : undefined, event: projectRuntimeEvent(event),
    }), true);
    for (const i of [0, 1]) {
      emit(i, { type: 'agent_start' });
      const question = user([text('clock-' + i)]);
      emit(i, start(question)); emit(i, end(question));
      const reading = assistant([call('read-' + i, 'read')], 'toolUse');
      emit(i, start(reading)); emit(i, end(reading));
      advance(1000);
      emit(i, { type: 'tool_execution_start', toolCallId: 'read-' + i, toolName: 'read' });
    }
    const head = () => host.querySelector(verified ? '.execution-activity-group > button' : '.conversation-work-head');
    const title = () => head().querySelector(verified ? '.execution-head-title' : '.conversation-work-title').textContent;
    const row = () => host.querySelector(verified ? '.execution-activity-item' : '.ui2-runtime-tool');
    const elapsed = () => row().querySelector('.execution-time')?.textContent;
    advance(3000);
    assert.match(title(), /执行中 · 已运行 5 秒/);
    assert.equal(clocks.size, 1);
    now += 300; // Drop between ticks: freeze at loss, not at the last paint.
    setRuntimeTransport({ online: false });
    const frozen = title();
    assert.match(frozen, /状态未知.*5\.3 秒/);
    assert.match(head().title, /状态未知/);
    assert.doesNotMatch(head().title, /运行中|执行中|已停止|中断/);
    assert.match(row().textContent, /状态未知/);
    if (verified) assert.equal(elapsed(), '4.3s');
    assert.equal(clocks.size, 0, 'no live interval survives transport loss');
    assert.equal(runtimeStore.get('a').settled, false);
    assert.equal(runtimeStore.get('a').tools[0].state, 'running');
    const { setUiLanguage } = await import('../public/ui-language.js');
    try {
      setUiLanguage('en');
      assert.match(title(), /Status unknown.*5\.3s/);
      assert.match(row().textContent, /Status unknown/);
    } finally { setUiLanguage('zh-CN'); }
    head().click();
    advance(1800);
    setRuntimeTransport({ online: false, recovering: true });
    assert.equal(head().getAttribute('aria-expanded'), 'false');
    assert.equal(head().querySelector('.execution-current-step').hidden, true);
    head().click();
    assert.equal(title(), frozen);
    if (verified) assert.equal(elapsed(), '4.3s', 'lazy rows must not read a later wall clock');
    view.show('b');
    assert.match(title(), /状态未知.*4\.3 秒/, 'inactive session uses its own start and the same disconnect cut');
    assert.equal(clocks.size, 0);
    view.show('a');
    assert.equal(title(), frozen);
    setRuntimeTransport({ online: true, recovering: true });
    advance(2000);
    assert.equal(title(), frozen, 'transport alone is not authoritative recovery');
    const { createRuntimeRecovery } = await import('../public/runtime-recovery.js');
    const recover = createRuntimeRecovery({
      seed: seedRuntimeSnapshot, store: runtimeStore, observe: observeRuntimeFrame,
      readSnapshot: async () => ({ ok: true, backendInstance, items: items.map(item => ({ ...item, revision: 2 })) }),
      read: async ({ action, owner, cursor }) => {
        assert.equal(action, 'events');
        return { ok: true, owner, cursor, approvals: [], events: [] };
      },
    });
    assert.equal(await recover(1), true);
    assert.equal(title(), frozen, 'snapshot redraws cannot thaw the view before the transport guard clears');
    setRuntimeTransport({ online: true, recovering: false });
    advance(1000);
    assert.equal(clocks.size, 1);
    assert.match(title(), /执行中 · 已运行 10 秒/);
    if (verified) assert.equal(elapsed(), '9.1s');
    emit(0, { type: 'tool_execution_end', toolCallId: 'read-0', isError: false });
    const answer = assistant([text('read finished')], 'stop');
    emit(0, start(answer)); emit(0, end(answer));
    emit(0, { type: 'agent_settled', aborted: false });
    assert.equal(clocks.size, 0);
    const settled = title();
    assert.match(settled, /执行了 10 秒/);
    setRuntimeTransport({ online: false }); advance(3000);
    assert.equal(title(), settled, 'confirmed final evidence stays intact');
    view.show('b');
    assert.match(title(), /状态未知.*9\.1 秒/);
    setRuntimeTransport({ online: true });
    assert.equal(clocks.size, 1);
    const plan = { tool: 'gui_plan', version: 1, revision: 1, turnId: 'plan-b', tasks: [
      { id: 'one', title: 'Inspect', status: 'in_progress' },
      { id: 'two', title: 'Verify', status: 'in_progress' },
    ] };
    emit(1, { type: 'tool_execution_start', toolName: 'gui_plan', toolCallId: 'plan-b', args: { tasks: plan.tasks } });
    emit(1, { type: 'tool_execution_end', toolCallId: 'plan-b', result: { details: plan } });
    const card = host.querySelector('.plan-card');
    assert.match(card.textContent, /进行中/);
    setRuntimeTransport({ online: false });
    assert.match(card.textContent, /状态未知/);
    assert.doesNotMatch(card.textContent, /正在执行|进行中|未完成/);
    assert.match(card.querySelector('.plan-item').getAttribute('aria-label'), /状态未知/);
    setRuntimeTransport({ online: true });
    assert.match(card.textContent, /进行中/);
    view.leave();
    assert.equal(clocks.size, 0, 'leaving a resumed view releases its clock');
  });
}
