'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const timestamp = '2026-12-29T10:00:00.000Z';

test('task checkpoints keep bounded goals, plans, facts and safe tool summaries', async () => {
  const { buildTaskCheckpoint, compareTaskCheckpoint, validCheckpointSummary } =
    await import('../public/task-checkpoint-model.js');
  const blocks = [
    { kind: 'user', text: '完成 src/app.js 的会话恢复验收，保留失败证据', messageId: 'u1', at: timestamp },
    { kind: 'plan', at: timestamp, plan: {
      tasks: [
        { id: 'read', title: '核对当前调用链', status: 'completed' },
        { id: 'test', title: '补充离线回归', status: 'pending' },
      ],
      explanation: '只读核对后再修改', revision: 3, turnId: 'turn-1',
    } },
    { kind: 'tools', at: timestamp, tools: [{ name: 'read', state: 'success', durationMs: 14,
      summary: { fileName: 'src/app.js', lineRange: { start: 12, end: 18 } } }] },
    { kind: 'assistant', state: 'complete', text: '已核对调用链，下一步补测试。', at: timestamp },
  ];
  const checkpoint = buildTaskCheckpoint(blocks);
  assert.equal(checkpoint.hasEvidence, true);
  assert.equal(checkpoint.goals[0].text.startsWith('完成 src/app.js'), true);
  assert.equal(checkpoint.plan.completed, 1);
  assert.equal(checkpoint.plan.total, 2);
  assert.equal(checkpoint.next.id, 'test');
  assert.match(checkpoint.tools[0].text, /read/);
  assert.match(checkpoint.tools[0].text, /src\/app\.js:12–18/);
  assert.ok(checkpoint.facts.length >= 1);

  const comparison = compareTaskCheckpoint(checkpoint, { text: '完成 src/app.js 的会话恢复验收\n核对当前调用链' });
  assert.ok(comparison.unmatched >= 1, 'plan or file evidence may require review when absent from a summary');
  assert.equal(validCheckpointSummary({ ok: true, leafId: 'leaf', summary: {
    entryId: 'summary', text: '核对当前调用链', source: 'pi',
  } }), true);
  assert.equal(validCheckpointSummary({ ok: true, leafId: 'leaf', summary: {
    entryId: 'summary', text: '<unsafe>', source: 'pi', newerEntryId: 'later',
  } }), false);
});

test('a native boundary can rebuild a partial checkpoint without guessing text', async () => {
  const { rebuildTaskCheckpoint } = await import('../public/task-checkpoint-model.js');
  const packet = {
    messages: [
      { role: 'user', text: '保留这个目标', messageId: 'old-user', timestamp },
      { role: 'user', text: '保留范围后的消息', messageId: 'kept-user', timestamp },
    ],
    execution: { timeline: [
      { kind: 'user', text: '保留这个目标', messageId: 'old-user', at: timestamp },
      { kind: 'user', text: '保留范围后的消息', messageId: 'kept-user', at: timestamp },
    ] },
  };
  const rebuilt = rebuildTaskCheckpoint(packet, {
    originalEntryId: 'old-user', firstKeptEntryId: 'kept-user',
  });
  assert.equal(rebuilt.hasEvidence, true);
  assert.equal(rebuilt.partial, true);
  assert.equal(rebuilt.goals[0].text, '保留这个目标');
  assert.equal(rebuildTaskCheckpoint(packet, {
    originalEntryId: 'missing', firstKeptEntryId: 'kept-user',
  }), null);
});

test('real native history keeps message IDs while excluding unanchored tool evidence', async () => {
  const { projectBranchMessages } = await import('../server/session-history.js');
  const text = text => ({ type: 'text', text });
  const plan = { version: 1, tool: 'gui_plan', revision: 1, turnId: 'turn-1', explanation: '只保留计划事实',
    tasks: [{ id: 'one', status: 'pending', title: '核对原生边界' }] };
  const entries = [
    { role: 'user', content: [text('压缩前目标')] },
    { role: 'assistant', content: [text('已开始核对'), { type: 'toolCall', id: 'plan-1', name: 'gui_plan', arguments: plan }], stopReason: 'toolUse' },
    { role: 'toolResult', toolCallId: 'plan-1', toolName: 'gui_plan', details: plan, isError: false,
      content: [text('private tool result must not be returned')] },
    { role: 'user', content: [text('保留范围从这里开始')] },
    { role: 'assistant', content: [text('后续回答')] },
  ].map((message, index) => ({ type: 'message', id: 'native-' + index,
    parentId: index ? 'native-' + (index - 1) : null, timestamp: timestamp,
    message: { ...message, timestamp: Date.parse(timestamp) } }));
  const packet = projectBranchMessages(entries, 32);
  assert.equal(packet.ok, true);
  assert.deepEqual(packet.messages.map(row => row.messageId), ['native-0', 'native-1', 'native-3', 'native-4']);
  assert.equal(JSON.stringify(packet).includes('private tool result'), false);
  assert.equal(packet.execution.timeline.some(block => block.kind === 'plan'), true);
});

test('native message truncation drops a later same-turn plan update', async () => {
  const { projectBranchMessages } = await import('../server/session-history.js');
  const { rebuildTaskCheckpoint } = await import('../public/task-checkpoint-model.js');
  const text = text => ({ type: 'text', text });
  const firstPlan = { version: 1, tool: 'gui_plan', revision: 1, turnId: 'turn-1', explanation: '首次计划',
    tasks: [{ id: 'old', status: 'pending', title: '边界前的计划' }] };
  const laterPlan = { ...firstPlan, revision: 2, explanation: '边界后的更新',
    tasks: [{ id: 'new', status: 'pending', title: '边界后的计划更新' }] };
  const raw = [
    { role: 'user', content: [text('压缩前目标')] },
    { role: 'assistant', content: [text('首次计划'), { type: 'toolCall', id: 'plan-1', name: 'gui_plan', arguments: firstPlan }], stopReason: 'toolUse' },
    { role: 'toolResult', toolCallId: 'plan-1', toolName: 'gui_plan', details: firstPlan, isError: false, content: [text('result')] },
    { role: 'user', content: [text('保留范围从这里开始')] },
    { role: 'assistant', content: [text('更新计划'), { type: 'toolCall', id: 'plan-2', name: 'gui_plan', arguments: laterPlan }], stopReason: 'toolUse' },
    { role: 'toolResult', toolCallId: 'plan-2', toolName: 'gui_plan', details: laterPlan, isError: false, content: [text('result')] },
    { role: 'assistant', content: [text('后续回答')] },
  ].map((message, index) => ({ type: 'message', id: 'native-' + index,
    parentId: index ? 'native-' + (index - 1) : null, timestamp: timestamp,
    message: { ...message, timestamp: Date.parse(timestamp) } }));
  const packet = projectBranchMessages(raw, 4096);
  const rebuilt = rebuildTaskCheckpoint(packet, { originalEntryId: 'native-1', firstKeptEntryId: 'native-3' });
  assert.ok(rebuilt);
  assert.equal(rebuilt.goals[0].messageId, 'native-0');
  assert.equal(rebuilt.plan, null, 'the full timeline plan was updated after the native boundary');
  assert.equal(rebuilt.answer?.messageId, 'native-1');
});

test('task recap renders source excerpts as text and exposes them on demand', async t => {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://fixture.invalid/' });
  const previous = { document: global.document, window: global.window };
  global.document = dom.window.document;
  global.window = dom.window;
  t.after(() => {
    global.document = previous.document;
    global.window = previous.window;
    dom.window.close();
  });
  const { mountTaskRecap } = await import('../public/task-checkpoint-view.js?task-checkpoint-test');
  const card = dom.window.document.createElement('section');
  const data = {
    hasEvidence: true, partial: false, goals: [{ kind: 'user', text: '<script>unsafe</script>', position: 1 }],
    plan: null, facts: [], answer: null, tools: [], approvals: 0, question: null, laterInput: false, next: null,
  };
  mountTaskRecap({ card, close() {}, current: () => true, signal: new AbortController().signal,
    data, before: null, historyLabel: 'fixture', readSummary: null, readHistory: null });
  assert.equal(card.querySelector('.task-recap-line').textContent.includes('<script>unsafe</script>'), true);
  assert.equal(card.querySelector('script'), null);
  const source = card.querySelector('.task-recap-show');
  source.click();
  assert.match(card.querySelector('.task-recap-quote').textContent, /<script>unsafe<\/script>/);
});
