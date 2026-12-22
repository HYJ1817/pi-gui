const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const hash = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
const modules = Promise.all([
  import('../public/runtime-timeline.js'), import('../public/runtime-store.js'),
  import('../public/html-artifact-model.js'), import('../public/tool-history.js'),
  import('../public/html-widget-send.js'), import('../server/html-artifact-projection.js'),
]);
const reference = (version = 1) => ({ schemaVersion: 1, kind: 'html', id: hash('snapshot' + version), contentRef: hash('snapshot' + version),
  title: '互动分析', sessionId: 'native-A', messageId: 'assistant-' + version, toolCallId: 'call-' + version,
  height: 320, createdAt: '2026-12-23T00:00:00.000Z', bytes: 20, digest: hash('html' + version),
  widgetId: hash('widget'), widgetVersion: version, stateSchema: '1' });
const submission = data => ({ kind: 'widget_submission', widgetId: hash('widget'), artifactId: hash('snapshot1'),
  version: 1, requestId: 'request-id-12345678', title: '需求表单', summary: '已选择移动端，预算 3 万元', data });
function messages(refs, details) {
  return refs.flatMap(ref => [
    { role: 'assistant', content: [{ type: 'toolCall', id: ref.toolCallId, name: 'html_widget', arguments: {} }] },
    { role: 'toolResult', toolName: 'html_widget', toolCallId: ref.toolCallId, content: [], details: details(ref) },
  ]);
}
test('Runtime and Classic histories update one widget card at its original position', async () => {
  const [{ timelineFromMessages }, , { htmlArtifactToolDetails }, { planHistory }] = await modules;
  const input = [{ role: 'user', content: '开始分析' }, ...messages([reference(), reference(2), reference(3)], htmlArtifactToolDetails)];
  const { blocks: timeline } = timelineFromMessages(input);
  const cards = timeline.filter(block => block.kind === 'html_artifact');
  assert.equal(cards.length, 1); assert.equal(cards[0].artifact.widgetVersion, 3);
  assert.equal(timeline.indexOf(cards[0]), 2);
  for (const withPosition of [false, true]) {
    const plan = planHistory(input, { withPosition }), cards = plan.filter(block => block.kind === 'html_artifact');
    assert.equal(cards.length, 1); assert.equal(cards[0].artifact.widgetVersion, 3);
    if (withPosition) assert.equal(cards[0].sourceIndex, 2);
  }
});
test('live updates and reopen preserve card identity and session ownership', async () => {
  const [, { createRuntimeStore }, { htmlArtifactToolDetails }] = await modules;
  const store = createRuntimeStore();
  const owner = id => ({ backendInstance: 'backend', conversationId: id, runtimeId: id, runtimeGeneration: 'one', sessionId: 'native-' + id });
  const A = owner('A'), B = owner('B');
  store.seed({ backendInstance: 'backend', items: [A, B].map(owner => ({ conversationId: owner.conversationId, owner })) });
  let seq = 0;
  const send = (ref, reopened = false) => store.apply({ type: 'runtime_event', owner: A, eventSequence: ++seq,
    event: { type: 'tool_execution_end', toolName: 'html_widget', toolCallId: reopened ? 'open-call' : ref.toolCallId,
      result: { details: { ...htmlArtifactToolDetails(ref), ...(reopened ? { reopened: true } : {}) } } } });
  assert.equal(send(reference()), true);
  const first = store.get('A').timeline.find(block => block.kind === 'html_artifact');
  assert.ok(first);
  assert.equal(send(reference(2)), true); assert.equal(send(reference(3)), true);
  assert.equal(send(reference(3), true), true);
  const cards = store.get('A').timeline.filter(block => block.kind === 'html_artifact');
  assert.equal(cards.length, 1); assert.equal(cards[0].id, first.id);
  assert.equal(cards[0].artifact.widgetVersion, 3); assert.equal(cards[0].reopenSequence, 1);
  assert.equal(store.get('B').timeline.length, 0);
  store.dispose?.();
});

test('get_messages recovery keeps a typed widget through the Runtime wire projection', async () => {
  const [{ timelineFromMessages }, , { htmlArtifactToolDetails }] = await modules;
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const input = messages([reference()], htmlArtifactToolDetails);
  const projected = projectRuntimeEvent({ type: 'response', command: 'get_messages', success: true, data: { messages: input } });
  const cards = timelineFromMessages(projected.data.messages).blocks.filter(block => block.kind === 'html_artifact');
  assert.equal(cards.length, 1); assert.equal(cards[0].artifact.widgetId, reference().widgetId);
});

test('provider compound call IDs preserve live cards, updates and native history', async () => {
  const [{ timelineFromMessages }, { createRuntimeStore }, { htmlArtifactToolDetails }] = await modules;
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  // Pi openai-responses emits call_id|item_id, not a host request/path ID.
  const callId = 'call_fixture_42|fc_fixture_42';
  const owner = { backendInstance: 'backend', conversationId: 'A', runtimeId: 'A', runtimeGeneration: 'one', sessionId: 'native-A' };
  for (const toolName of ['html_widget', 'html_render']) {
    const ref = { ...reference(), toolCallId: callId };
    if (toolName === 'html_render') { delete ref.widgetId; delete ref.widgetVersion; delete ref.stateSchema; }
    const result = { details: htmlArtifactToolDetails(ref), content: [] };
    const native = [
      { role: 'assistant', content: [{ type: 'toolCall', id: callId, name: toolName, arguments: { private: true } }] },
      { role: 'toolResult', toolName, toolCallId: callId, ...result },
    ];
    const live = createRuntimeStore();
    live.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner }] });
    let seq = 0;
    for (const input of [
      { type: 'message_start', message: native[0] },
      { type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: callId, toolName } },
      { type: 'message_update', message: native[0], assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0,
        delta: 'PRIVATE_ARGUMENT_FRAGMENT', partial: native[0] } },
      { type: 'tool_execution_start', toolCallId: callId, toolName },
      { type: 'tool_execution_end', toolCallId: callId, toolName, result },
    ]) {
      const projected = projectRuntimeEvent(input);
      if (input.toolCallId) assert.equal(projected.toolCallId, callId);
      if (input.message) assert.equal(projected.message.content[0].id, callId);
      if (input.assistantMessageEvent?.id) assert.equal(projected.assistantMessageEvent.id, callId);
      assert.doesNotMatch(JSON.stringify(projected), /PRIVATE_ARGUMENT_FRAGMENT|"private"/);
      assert.equal(live.apply({ type: 'runtime_event', owner, eventSequence: ++seq, event: projected }), true);
    }
    const cards = live.get('A').timeline.filter(block => block.kind === 'html_artifact');
    assert.equal(cards.length, 1); assert.equal(cards[0].artifact.toolCallId, callId);
    const history = projectRuntimeEvent({ type: 'response', command: 'get_messages', success: true, data: { messages: native } });
    assert.equal(history.data.messages[1].toolCallId, callId);
    const recovered = timelineFromMessages(history.data.messages).blocks.filter(block => block.kind === 'html_artifact');
    assert.equal(recovered.length, 1); assert.equal(recovered[0].artifact.id, cards[0].artifact.id);
    live.dispose?.();
  }
  assert.equal(projectRuntimeEvent({ type: 'agent_start', parentToolCallId: callId }).parentToolCallId, callId);
  for (const invalid of ['call\nitem', 'x'.repeat(161)]) {
    assert.equal(projectRuntimeEvent({ type: 'tool_execution_start', toolCallId: invalid }).toolCallId, undefined);
  }
  // Expanding a provider's structural call syntax must not expand host request IDs.
  assert.equal(projectRuntimeEvent({ type: 'extension_ui_request', id: callId, method: 'input' }).id, undefined);
});

test('recent widget updates survive the block and character history windows', async () => {
  const [{ timelineFromMessages }, , { htmlArtifactToolDetails }] = await modules;
  for (const filler of [
    Array.from({ length: 245 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: '消息 ' + i }] })),
    Array.from({ length: 30 }, () => ({ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(48000) }] })),
  ]) {
    const input = [...messages([reference()], htmlArtifactToolDetails), ...filler,
      ...messages([reference(2), reference(3)], htmlArtifactToolDetails)];
    const history = timelineFromMessages(input);
    const cards = history.blocks.filter(block => block.kind === 'html_artifact');
    assert.equal(cards.length, 1); assert.equal(cards[0].artifact.widgetVersion, 3);
    assert.equal(history.truncated, true);
    assert.ok(history.blocks.length <= 240);
  }
});
test('large widget input keeps a readable valid summary before history and live bounds', async () => {
  const [{ timelineFromMessages }, { createRuntimeStore }, , , { encodeWidgetSubmission, parseWidgetSubmission }] = await modules;
  const raw = encodeWidgetSubmission(submission({ notes: '需求'.repeat(15000) }));
  const { blocks } = timelineFromMessages([{ role: 'user', content: raw }]);
  assert.ok(blocks[0].text.length < 2000);
  assert.equal(parseWidgetSubmission(blocks[0].text).summary, submission().summary);
  assert.equal(parseWidgetSubmission(blocks[0].text).dataOmitted, true);
  const store = createRuntimeStore(), owner = { backendInstance: 'backend', conversationId: 'A', runtimeId: 'A', runtimeGeneration: 'one', sessionId: 'native-A' };
  store.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner }] });
  store.apply({ type: 'runtime_event', owner, eventSequence: 1, event: { type: 'message_start', message: { role: 'user', content: raw } } });
  const live = store.get('A').timeline.find(block => block.kind === 'user');
  assert.equal(live.text, blocks[0].text); assert.equal(live.truncated, false);
  // The native input itself has not been changed by either display projection.
  assert.equal(parseWidgetSubmission(raw).data.notes.length, 30000);
  store.dispose?.();
});
test('submitted values are escaped and kept behind details; omitted large data stays compact', async t => {
  const [, , , , { encodeWidgetSubmission, compactWidgetSubmission, widgetSubmissionBody, widgetSubmissionText }] = await modules;
  const dom = new JSDOM(); t.after(() => dom.window.close());
  const raw = encodeWidgetSubmission(submission({ choice: '<img src=x onerror=alert(1)>' }));
  const node = widgetSubmissionBody(raw, dom.window.document);
  assert.equal(node.querySelector('img'), null); assert.equal(node.querySelector('details').open, false);
  assert.match(node.querySelector('pre').textContent, /onerror/);
  assert.equal(widgetSubmissionText(raw), submission().summary);
  const large = compactWidgetSubmission(encodeWidgetSubmission(submission({ long: 'x'.repeat(20000) })));
  const compact = widgetSubmissionBody(large, dom.window.document);
  assert.equal(compact.querySelector('pre'), null); assert.equal(compact.textContent, submission().summary);
});
test('successful nonpublishing tools remain successful without disclosing state, docs or source', async () => {
  const [, , , , , { projectHtmlArtifacts, projectHtmlToolResult }] = await modules;
  const result = { content: [{ type: 'text', text: 'PRIVATE source and form data' }],
    details: { kind: 'html_widget', schemaVersion: 1, ok: true, action: 'read' } };
  const shown = projectHtmlToolResult(result, 'html_widget');
  assert.notEqual(shown.isError, true); assert.doesNotMatch(JSON.stringify(shown), /PRIVATE/);
  const native = projectHtmlArtifacts({ role: 'toolResult', toolName: 'html_widget', toolCallId: 'read', ...result });
  assert.notEqual(native.isError, true); assert.doesNotMatch(JSON.stringify(native), /PRIVATE/);
  assert.equal(projectHtmlToolResult({ ...result, isError: true }, 'html_widget').isError, true);
});
