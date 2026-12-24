const assert = require('node:assert/strict');
(async () => {
  let createRuntimeStore; try { ({ createRuntimeStore } = await import('../public/runtime-store.js')); } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
  assert.equal(typeof createRuntimeStore, 'function'); let checks = 1;
  const store = createRuntimeStore(), owner = id => ({ backendInstance: 'backend', conversationId: id, runtimeId: id, runtimeGeneration: 'one', sessionId: 'native-' + id });
  const A = owner('A'), B = owner('B'); store.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A }, { conversationId: 'B', owner: B }] });
  const event = (o, seq, e) => ({ type: 'runtime_event', owner: o, eventSequence: seq, event: e });
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  {
    const restored = createRuntimeStore();
    restored.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A }] });
    const { data } = projectRuntimeEvent({ type: 'response', command: 'get_messages', success: true, data: { messages: [
      { role: 'compactionSummary', summary: 'PRIVATE' },
      { role: 'assistant', content: [
        { type: 'toolCall', name: 'read', id: 'one', arguments: { path: 'PRIVATE/app.js', offset: 5, limit: 2 } },
        { type: 'toolCall', name: 'bash', id: 'two', arguments: { command: 'git status PRIVATE' }, activity: { command: 'PRIVATE' } },
      ] },
    ] } });
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE/); checks++;
    assert.equal(restored.history('A', data.messages, A, restored.get('A').cursor), true); checks++;
    assert.equal(restored.get('A').timelineTruncated, true); checks++;
    const tools = restored.get('A').timeline[0].tools;
    assert.deepEqual(tools[0].summary, { fileName: 'app.js', requestedRange: { start: 5, end: 6 } }); checks++;
    assert.deepEqual(tools[1].summary, { command: 'git' }); checks++;
  }
  {
    const queued = createRuntimeStore();
    queued.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A }] });
    const snapshot = projectRuntimeEvent({ type: 'queue_update', steering: ['PRIVATE', 'PRIVATE'], followUp: ['PRIVATE'], bridgeRun: 1 });
    assert.deepEqual(snapshot, { type: 'queue_update', count: 3, bridgeRun: 1 }); checks++;
    queued.apply(event(A, 1, snapshot));
    assert.equal(queued.get('A').queueCount, 3); checks++;
    queued.apply(event(A, 2, projectRuntimeEvent({ type: 'queue_update', steering: [], followUp: [] })));
    assert.equal(queued.get('A').queueCount, 0); checks++;
    queued.apply(event(A, 3, projectRuntimeEvent({ type: 'queue_update', steering: [] })));
    assert.equal(queued.get('A').queueCount, null); checks++;
    queued.apply(event(A, 4, snapshot));
    queued.apply(event(A, 6, { type: 'turn_end' }));
    assert.equal(queued.get('A').queueCount, null); checks++;
  }
  const { OPTION_VALUE_MAX, OPTION_TOTAL_MAX_BYTES } = await import('../public/approval-model.js');
  const { MAX_BLOCKS, MAX_TIMELINE_CHARS, blockChars, timelineFromMessages } = await import('../public/runtime-timeline.js');
  {
    const draft = { conversationId: '1c88326d-304a-4a91-bc06-fedb3c1ddc07', owner: null, independentDraft: true, provisional: true };
    const backendInstance = 'backend', snapshot = { backendInstance, items: [draft] };
    const discard = { backendInstance, type: 'runtime_draft_discarded', conversationId: draft.conversationId };
    store.seed(snapshot);
    assert.equal(store.apply({ ...discard, backendInstance: 'other' }), false); checks++;
    assert.ok(store.get(draft.conversationId)); checks++;
    assert.equal(store.apply(discard), true); checks++;
    store.seed(snapshot);
    assert.equal(store.get(draft.conversationId), undefined); checks++;
    assert.equal(store.apply(discard), false); checks++;
    const disconnected = createRuntimeStore();
    disconnected.seed(snapshot);
    disconnected.seed({ backendInstance, liveCount: 0, totalCount: 0, items: [], discardedDrafts: [draft.conversationId] });
    assert.equal(disconnected.get(draft.conversationId), undefined); checks++;
    assert.equal(disconnected.isDiscardedDraft(draft.conversationId), true); checks++;
  }
  function streamingStore() {
    const live = createRuntimeStore();
    const execution = { startSequence: 0, branchEpoch: 3 };
    const item = { conversationId: 'A', owner: A, lifecycle: 'ready', activity: 'running', execution };
    live.seed({ backendInstance: 'backend', items: [item] });
    let seq = 0;
    const send = (type, fields = {}) => {
      const projected = projectRuntimeEvent({ type, ...fields });
      assert.equal(live.apply({ ...event(A, ++seq, projected), execution }), true);
    };
    const delta = (kind, contentIndex, text) => send('message_update', {
      assistantMessageEvent: { type: kind + '_delta', contentIndex, delta: text },
    });
    return { live, record: live.get('A'), send, delta, item };
  }
  {
    const recovering = createRuntimeStore();
    const oldOwner = { ...A, backendInstance: 'backend-before-restart', runtimeId: 'rt-before', runtimeGeneration: 'g-before' };
    const newOwner = { ...oldOwner, backendInstance: 'backend-after-restart', runtimeId: 'rt-after', runtimeGeneration: 'g-after' };
    const workspace = { projectId: 'project', workspaceId: 'workspace-A', workspaceEpoch: 'epoch-A' };
    recovering.seed({ backendInstance: oldOwner.backendInstance, items: [{ conversationId: 'A', nativeSessionId: oldOwner.sessionId,
      workspace, owner: oldOwner, lifecycle: 'ready', activity: 'running' }] });
    const record = recovering.get('A');
    record.draft = '保留的重启前草稿';
    recovering.apply(event(oldOwner, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '已显示的旧输出' } }));
    recovering.seed({ backendInstance: newOwner.backendInstance, items: [{ conversationId: 'A', nativeSessionId: newOwner.sessionId,
      workspace, owner: newOwner, lifecycle: 'ready', activity: 'idle' }] });
    assert.equal(record.backendHandoff, false); checks++;
    assert.equal(record.owner.runtimeGeneration, newOwner.runtimeGeneration); checks++;
    assert.equal(record.text, '已显示的旧输出'); checks++;
    assert.equal(record.draft, '保留的重启前草稿'); checks++;
    assert.equal(record.needsNativeHistory, true); checks++;
    recovering.apply(event(newOwner, 1, { type: 'agent_start' }));
    assert.equal(record.settled, false); checks++;

    const idleStore = createRuntimeStore();
    idleStore.seed({ backendInstance: oldOwner.backendInstance, items: [{ conversationId: 'A', workspace, owner: oldOwner,
      lifecycle: 'ready', activity: 'idle' }] });
    idleStore.seed({ backendInstance: newOwner.backendInstance, items: [{ conversationId: 'A', workspace, owner: newOwner,
      lifecycle: 'ready', activity: 'idle' }] });
    assert.equal(idleStore.get('A').backendHandoff, false); checks++;

    // Manual compaction is active even when the generation slot is idle.
    const compacting = createRuntimeStore();
    const before = { conversationId: 'A', workspace, owner: oldOwner, lifecycle: 'ready', activity: 'idle' };
    compacting.seed({ backendInstance: oldOwner.backendInstance, items: [before] });
    const old = compacting.get('A');
    old.draft = 'unsubmitted';
    compacting.apply(event(oldOwner, 1, { type: 'compaction_start', reason: 'manual', compactionId: 'old' }));
    compacting.apply(event(oldOwner, 2, { type: 'compaction_end', reason: 'manual', compactionId: 'old', success: true }));
    assert.equal(old.compactionId, 'old'); checks++;
    assert.equal(old.compactionResult.code, 'completed'); checks++;
    compacting.seed({ backendInstance: newOwner.backendInstance, items: [{ ...before, owner: newOwner }] });
    const current = compacting.get('A');
    assert.equal(current.backendHandoff, false); checks++;
    assert.equal(current.needsNativeHistory, true); checks++;
    assert.equal(current.draft, 'unsubmitted'); checks++;
    assert.equal(current.compactionId, null); checks++;
    assert.equal(current.compacting, false); checks++;
    compacting.apply(event(oldOwner, 3, { type: 'response', command: 'compact', id: 'old', success: true }));
    assert.equal(current.compactionResult, null); checks++;
  }
  {
    /* 后端换代时 revision 会从零重新开始。旧 owner 的审批、cursor 和
     * 运行中流程不能污染新实例，但同一稳定 native 会话的草稿、已见历史和
     * 未确认提示要保留到新 owner 绑定。 */
    const restarted = createRuntimeStore();
    const oldBackend = 'registry-before-restart', newBackend = 'registry-after-restart';
    const workspace = { projectId: 'project-restart', workspaceId: 'workspace-restart', workspaceEpoch: 'epoch-restart' };
    const oldOwner = { ...A, backendInstance: oldBackend, projectId: workspace.projectId,
      workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, sessionId: 'native-s1' };
    const newOwner = { ...oldOwner, backendInstance: newBackend, runtimeId: 'runtime-new', runtimeGeneration: 'generation-new' };
    const oldItem = { conversationId: 'A', nativeSessionId: 'native-s1', workspace, owner: oldOwner,
      lifecycle: 'ready', activity: 'running', revision: 42 };
    restarted.seed({ backendInstance: oldBackend, items: [oldItem] });
    const oldRecord = restarted.get('A');
    oldRecord.draft = 'draft across backend restart'; oldRecord.draftRevision = 7;
    assert.equal(restarted.apply(event(oldOwner, 1, { type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'history before restart' } })), true);
    assert.equal(restarted.apply(event(oldOwner, 2, { type: 'extension_ui_request', id: 'old-approval', method: 'confirm', title: 'old approval' })), true);
    assert.equal(oldRecord.cursor, 2); assert.equal(oldRecord.approvals.length, 1);
    restarted.seed({ backendInstance: newBackend, items: [{ conversationId: 'A', nativeSessionId: 'native-s1', workspace,
      owner: null, lifecycle: 'dormant', activity: 'idle', revision: 0 }] });
    assert.equal(oldRecord.owner, null); assert.equal(oldRecord.item.revision, 0);
    assert.equal(oldRecord.cursor, 0); assert.equal(oldRecord.approvals.length, 0);
    assert.equal(oldRecord.approvalInvalidated, true);
    assert.equal(oldRecord.text, 'history before restart'); assert.equal(oldRecord.draft, 'draft across backend restart');
    assert.equal(oldRecord.backendHandoff, true); assert.equal(oldRecord.needsNativeHistory, true); checks++;
    restarted.seed({ backendInstance: newBackend, items: [{ conversationId: 'A', nativeSessionId: 'native-s1', workspace,
      owner: newOwner, lifecycle: 'ready', activity: 'idle', revision: 1 }] });
    assert.equal(restarted.get('A'), oldRecord); assert.equal(oldRecord.owner, newOwner);
    assert.equal(oldRecord.item.revision, 1); assert.equal(oldRecord.cursor, 0);
    assert.equal(oldRecord.approvals.length, 0); assert.equal(oldRecord.draft, 'draft across backend restart'); checks++;

    const changedSession = createRuntimeStore();
    const changedOwner = { ...oldOwner, sessionId: 'native-s1' };
    changedSession.seed({ backendInstance: oldBackend, items: [{ ...oldItem, owner: changedOwner }] });
    const changedRecord = changedSession.get('A'); changedRecord.draft = 'must not cross native session';
    changedSession.apply(event(changedOwner, 1, { type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'old native history' } }));
    changedSession.apply(event(changedOwner, 2, { type: 'extension_ui_request', id: 'old-native-approval', method: 'confirm', title: 'old approval' }));
    changedSession.seed({ backendInstance: newBackend, items: [{ conversationId: 'A', nativeSessionId: 'native-s2', workspace,
      owner: null, lifecycle: 'dormant', activity: 'idle', revision: 0 }] });
    assert.equal(changedSession.get('A').text, ''); assert.equal(changedSession.get('A').draft, '');
    assert.ok(!changedSession.get('A').approvalInvalidated);
    assert.equal(changedSession.get('A').approvals.length, 0); assert.equal(changedSession.get('A').cursor, 0);
    assert.equal(changedSession.get('A').item.revision, 0); checks++;
    const emptyReplacement = createRuntimeStore();
    emptyReplacement.seed({ backendInstance: oldBackend, items: [{ ...oldItem, owner: oldOwner }] });
    emptyReplacement.seed({ backendInstance: newBackend, items: [] });
    assert.equal(emptyReplacement.values().length, 0); checks++;
  }
  for (const prefix of ['short', 'A'.repeat(80)]) {
    const options = Array.from({ length: 24 }, (_, i) => prefix + i);
    const request = { type: 'extension_ui_request', id: 'select', method: 'select', title: 'Pick', options };
    const projected = projectRuntimeEvent(request);
    assert.deepEqual(projected.options, options); checks++;
    const { record, send } = streamingStore();
    send(request.type, request);
    assert.deepEqual(record.approvals[0].options, options); checks++;
    const { live } = streamingStore();
    assert.equal(live.reconcileApprovals(A, [projected], 1), true);
    assert.deepEqual(live.get('A').approvals[0].options, options); checks++;
  }
  const bytes = value => Buffer.byteLength(value, 'utf8');
  const manyOptions = Array.from({ length: 150 }, (_, index) => `choice-${index}`);
  const manyProjected = projectRuntimeEvent({ type: 'extension_ui_request', id: 'many', method: 'select', options: manyOptions });
  assert.equal(manyProjected.options.length, 100); checks++;
  assert.deepEqual(manyProjected.options, manyOptions.slice(0, 100)); checks++;
  const boundaryOptions = ['x'.repeat(OPTION_VALUE_MAX + 1), '', '   ', ...Array.from({ length: 100 }, (_, i) => 'q'.repeat(4090) + i)];
  const boundaryProjected = projectRuntimeEvent({ type: 'extension_ui_request', id: 'bounded', method: 'select', options: boundaryOptions });
  assert.ok(boundaryProjected.options.every(value => value.length <= OPTION_VALUE_MAX)); checks++;
  assert.ok(boundaryProjected.options.reduce((sum, value) => sum + bytes(value), 0) <= OPTION_TOTAL_MAX_BYTES); checks++;
  assert.ok(boundaryProjected.options.includes('') && boundaryProjected.options.includes('   ')); checks++;
  const { record: boundaryRecord, send: boundarySend } = streamingStore();
  boundarySend('extension_ui_request', { type: 'extension_ui_request', id: 'bounded-live', method: 'select', options: boundaryOptions });
  assert.deepEqual(boundaryRecord.approvals[0].options, boundaryProjected.options); checks++;
  assert.ok(boundaryRecord.approvals[0].optionLabels.every(label => label.length > 0 && label.length <= 80)); checks++;
  const { live: recoveredBoundary } = streamingStore();
  assert.equal(recoveredBoundary.reconcileApprovals(A, [{ ...boundaryProjected, id: 'bounded-recovered' }], 1), true); checks++;
  assert.deepEqual(recoveredBoundary.get('A').approvals[0].options, boundaryProjected.options); checks++;
  {
    const reusedRequest = createRuntimeStore();
    reusedRequest.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A, lifecycle: 'ready', activity: 'running' }] });
    const sendApproval = (sequence, title) => reusedRequest.apply(event(A, sequence,
      { type: 'extension_ui_request', id: 'same-id', method: 'input', title }));
    assert.equal(sendApproval(1, 'First request'), true);
    const first = reusedRequest.get('A').approvals[0];
    assert.equal(reusedRequest.reconcileApprovals(A, [], 1), true);
    assert.equal(sendApproval(2, 'Replacement request'), true);
    const replacement = reusedRequest.get('A').approvals[0];
    assert.notEqual(replacement, first);
    assert.equal(replacement.id, first.id);
    assert.equal(replacement.title, 'Replacement request'); checks++;

    // A pending list can be ahead of the local stream. An explicit request
    // beyond that read is a new request even when neither has a deadline.
    const recovered = { ...replacement, title: 'From list' };
    assert.equal(reusedRequest.reconcileApprovals(A, [recovered], 3), true);
    const fromList = reusedRequest.get('A').approvals[0];
    assert.ok(reusedRequest.beginApproval(A, fromList));
    reusedRequest.finishApproval(A, fromList, true);
    assert.ok(sendApproval(3, recovered.title));
    assert.equal(reusedRequest.get('A').approvals.length, 0, 'delayed event belongs to the answered list');
    assert.ok(sendApproval(4, 'Next request'));
    assert.ok(reusedRequest.reconcileApprovals(A, [{ ...recovered, title: 'Next request' }], 4));
    assert.equal(reusedRequest.get('A').approvals[0].title, 'Next request'); checks++;

    const reconciled = createRuntimeStore();
    reconciled.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A, lifecycle: 'ready', activity: 'running' }] });
    assert.equal(reconciled.apply(event(A, 1, { type: 'extension_ui_request', id: 'same-reconcile',
      method: 'input', title: 'OLD input' })), true);
    const oldApproval = reconciled.get('A').approvals[0];
    assert.equal(reconciled.reconcileApprovals(A, [{ id: 'same-reconcile', method: 'select',
      title: 'NEW select', options: ['safe', 'danger'] }], 1), true);
    const nextApproval = reconciled.get('A').approvals[0];
    assert.notEqual(nextApproval, oldApproval);
    assert.equal(nextApproval.method, 'select');
    assert.equal(nextApproval.title, 'NEW select');
    assert.deepEqual(nextApproval.options, ['safe', 'danger']);
    assert.deepEqual(nextApproval.optionLabels, ['safe', 'danger']); checks++;

    const deadline = Date.now() + 60000;
    assert.equal(reconciled.apply(event(A, 2, { type: 'extension_ui_request', id: 'same-deadline',
      method: 'input', title: 'OLD timed input', approvalDeadline: deadline })), true);
    const oldTimed = reconciled.get('A').approvals.find(item => item.id === 'same-deadline');
    const oldTimer = reconciled.get('A').approvalTimers.get('same-deadline');
    assert.equal(reconciled.reconcileApprovals(A, [{ id: 'same-deadline', method: 'confirm',
      title: 'NEW timed confirmation', approvalDeadline: deadline }], 2), true);
    const newTimed = reconciled.get('A').approvals.find(item => item.id === 'same-deadline');
    const newTimer = reconciled.get('A').approvalTimers.get('same-deadline');
    assert.notEqual(newTimed, oldTimed);
    assert.equal(newTimed.method, 'confirm');
    assert.equal(newTimed.title, 'NEW timed confirmation');
    assert.notEqual(newTimer.timer, oldTimer.timer);
    assert.equal(reconciled.reconcileApprovals(A, [], 2), true);
    assert.equal(reconciled.get('A').approvalTimers.has('same-deadline'), false); checks++;
  }
  {
    const expiring = createRuntimeStore();
    expiring.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A, lifecycle: 'ready', activity: 'running' }] });
    const deadline = Date.now() + 100;
    assert.equal(expiring.apply(event(A, 1, { type: 'extension_ui_request', id: 'deadline', method: 'confirm',
      approvalDeadline: deadline })), true);
    const approval = expiring.get('A').approvals[0];
    assert.equal(approval.approvalDeadline, deadline);
    assert.equal(expiring.reconcileApprovals(A, [{ id: 'deadline', method: 'confirm', approvalDeadline: deadline }], 1), true);
    assert.equal(expiring.get('A').approvals[0].approvalDeadline, deadline); checks++;
    assert.equal(expiring.apply(event(A, 2, { type: 'extension_ui_expired', id: 'deadline', approvalDeadline: deadline })), true);
    assert.equal(expiring.get('A').approvals.length, 0);
    assert.equal(expiring.get('A').approvalInvalidated, true, 'expiry must leave a notice after the card disappears');
    assert.equal(expiring.beginApproval(A, approval), false); checks++;
    assert.equal(expiring.reconcileApprovals(A, [{ id: 'late-recovery', method: 'confirm', approvalDeadline: Date.now() - 1 }], 2), true);
    assert.equal(expiring.get('A').approvals.length, 0); checks++;
    assert.equal(expiring.apply(event(A, 3, { type: 'extension_ui_request', id: 'already-expired', method: 'confirm',
      approvalDeadline: Date.now() - 1 })), true);
    assert.equal(expiring.get('A').approvals.length, 0); checks++;
    const record = expiring.get('A');
    const request = (sequence, id, approvalDeadline) => {
      assert.equal(expiring.apply(event(A, sequence, { type: 'extension_ui_request', id, method: 'confirm', approvalDeadline })), true);
      return record.approvals.find(item => item.id === id);
    };
    const original = request(4, 'same-id', Date.now() + 10000);
    assert.equal(expiring.beginApproval(A, original), true);
    const next = request(5, 'same-id', original.approvalDeadline + 1000);
    assert.equal(record.approvalInvalidated, false, 'a new approval supersedes the expiry notice'); checks++;
    const nextTimer = record.approvalTimers.get(next.id);
    expiring.finishApproval(A, original, true);
    assert.equal(record.approvals[0], next);
    assert.equal(record.approvalTimers.get(next.id), nextTimer);
    assert.equal(expiring.beginApproval(A, next), true);
    expiring.finishApproval(A, next, false);
    assert.equal(record.approvalTimers.get(next.id), nextTimer);
    assert.equal(expiring.beginApproval(A, next), true);
    expiring.finishApproval(A, next, true);
    assert.equal(record.approvalTimers.size, 0); checks++;
    for (let index = 0; index < 40; index++) {
      const pending = request(6 + index, `answered-${index}`, Date.now() + 10000);
      assert.equal(expiring.beginApproval(A, pending), true);
      expiring.finishApproval(A, pending, true);
    }
    assert.equal(record.approvals.length, 0);
    assert.equal(record.approvalTimers.size, 0); checks++;
    const orphaned = request(46, 'already-removed', Date.now() + 30);
    record.approvals.length = 0;
    assert.equal(orphaned.id, 'already-removed');
    await new Promise(resolve => setTimeout(resolve, 55));
    assert.equal(record.approvalTimers.size, 0); checks++;
  }
  function assertBounded(record) {
    const { timeline, assistant } = record;
    assert.ok(timeline.length <= MAX_BLOCKS);
    assert.ok(record.timelineChars <= MAX_TIMELINE_CHARS);
    assert.equal(record.timelineChars, timeline.reduce((sum, block) => sum + blockChars(block), 0));
    const retained = [...assistant.texts, ...assistant.thinkings, ...assistant.toolGroups];
    assert.equal(retained.length, timeline.length);
    assert.equal(new Set(retained).size, retained.length);
    for (const block of retained) assert.ok(timeline.includes(block));
  }
  for (const count of [101, 240, 300]) {
    for (const streamed of [false, true]) {
      const { live, record, send, delta } = streamingStore();
      send('agent_start');
      send('message_start', { message: { role: 'assistant' } });
      const content = Array.from({ length: count }, (_, index) => {
        const type = index % 2 ? 'text' : 'thinking';
        if (streamed) delta(type, index, 'draft-' + index);
        return { type, [type]: 'final-' + index };
      });
      const message = { role: 'assistant', content, stopReason: 'stop' };
      if (streamed) assertBounded(record);
      const draft = [...record.timeline];
      send('message_end', { message });
      assertBounded(record);
      const expected = content.slice(-MAX_BLOCKS).map(part => part[part.type]);
      assert.deepEqual(record.timeline.map(block => block.text), expected);
      assert.equal(record.timelineTruncated, count > MAX_BLOCKS);
      assert.ok(record.timeline.every(block => block.state === 'complete'));
      draft.forEach((block, index) => assert.equal(record.timeline[index], block));
      const final = [...record.timeline];
      send('message_end', { message });
      final.forEach((block, index) => assert.equal(record.timeline[index], block));
      const history = timelineFromMessages([message], { messageMeta: [{ messageId: 'source' }] });
      assert.equal(live.history('A', [message], A, record.cursor, { timeline: history.blocks, truncated: history.truncated }), true);
      assert.deepEqual(record.timeline.map(block => block.text), expected);
      assert.equal(record.timeline.find(block => block.kind === 'thinking').sourceMessageId, 'source');
      checks++;
    }
  }
  {
    const { record, send, delta } = streamingStore();
    delta('thinking', 0, 'old');
    const content = [{ type: 'thinking', thinking: 'first' }];
    for (let index = 0; index < MAX_BLOCKS; index++) {
      content.push({ type: 'toolCall', id: 'part-' + index, name: 'read' }, { type: 'text', text: 'step-' + index });
    }
    content.push({ type: 'text', text: 'a' }, { type: 'text', text: 'b' });
    send('message_end', { message: { role: 'assistant', content } });
    assertBounded(record);
    assert.equal(record.timeline.length, MAX_BLOCKS);
    assert.equal(record.timeline[0].text, 'step-0');
    assert.equal(record.timeline.at(-1).text, `step-${MAX_BLOCKS - 1}\na\nb`);
    assert.equal(record.assistant.thinking, null);
    assert.equal(record.thinkingBlock, null);
    checks++;
  }
  {
    const { record, send, delta } = streamingStore();
    const content = Array.from({ length: 48 }, (_, index) => {
      const type = index % 2 ? 'text' : 'thinking';
      delta(type, index, 'd'.repeat(40000));
      return { type, [type]: 'x'.repeat(30000) + index };
    });
    assertBounded(record);
    const last = record.timeline.at(-1);
    send('message_end', { message: { role: 'assistant', content } });
    assertBounded(record);
    assert.equal(record.timeline.at(-1), last);
    assert.deepEqual(record.timeline.map(block => block.text.slice(30000)), content.slice(-34).map(part => part[part.type].slice(30000)));
    checks++;
  }
  {
    const { record, send, delta } = streamingStore();
    for (let index = 0; index < 300; index++) {
      delta('text', index, 'step-' + index);
      send('tool_execution_start', { toolName: 'read', toolCallId: 'call-' + index });
    }
    assertBounded(record);
    assert.equal(record.tools.length, 100);
    assert.equal(record.timelineTruncated, true);
    checks++;
  }
  for (const terminal of ['error', 'exited', 'runtime_closed', 'runtime_state', 'execution_stop', 'stop_state']) {
    const { live, record, send, delta, item } = streamingStore();
    send('agent_start');
    send('message_start', { message: { role: 'user', content: 'request' } });
    const input = record.activeTurnInput;
    const attempt = live.turnSettlement(record, input);
    send('message_start', { message: { role: 'assistant' } });
    send('message_end', { message: { role: 'assistant', content: 'complete' } });
    for (const toolCallId of ['done', 'waiting', 'running']) send('tool_execution_start', { toolName: 'read', toolCallId });
    send('tool_execution_end', { toolCallId: 'done', toolName: 'read' });
    send('tool_wait_state', { toolCallId: 'waiting', waiting: true });
    send('message_start', { message: { role: 'assistant' } });
    delta('text', 0, 'a');
    delta('thinking', 1, 'b');
    delta('text', 2, 'c');
    delta('thinking', 3, 'd');
    assert.equal(record.executionLive.input, input);
    assert.equal(record.thinkingActive, true);
    assert.deepEqual(record.tools.map(tool => tool.state), ['done', 'waiting', 'running']);
    if (terminal === 'runtime_closed') {
      assert.equal(live.apply({ type: terminal, conversationId: 'A', owner: A, backendInstance: 'backend', item: { ...item, owner: null, lifecycle: 'dormant' } }), true);
    } else if (terminal === 'runtime_state') {
      assert.equal(live.apply({ type: terminal, owner: A, item: { ...item, lifecycle: 'error', error: 'runtime_unavailable', activity: 'idle' } }), true);
    } else if (terminal === 'stop_state' || terminal === 'execution_stop') {
      send('stop_state', { state: 'stopping', pending: true });
      assert.equal(record.settled, false);
      send(terminal, { pending: false });
    } else send('bridge_status', { state: terminal });
    assert.equal(record.settled, true, terminal);
    assert.ok(Number.isFinite(record.settledAt));
    assert.equal(record.activeTurnInput, null);
    assert.deepEqual(live.turnSettlement(record, input), { ...attempt, settled: true,
      ...(terminal === 'execution_stop' ? { stopped: true } : {}) }, terminal);
    assert.deepEqual(record.executionLive, { frame: null, input: null, echo: null, responseSequence: null });
    assert.equal(record.thinkingActive, false);
    assert.equal(record.timeline[1].state, 'complete');
    assert.deepEqual(record.timeline.slice(-4).map(block => block.state), ['interrupted', 'returned', 'interrupted', 'interrupted']);
    assert.deepEqual(record.tools.map(tool => tool.state), ['done', 'interrupted', 'interrupted']);
    assert.deepEqual(record.timeline[2].tools.map(tool => tool.state), ['success', 'interrupted', 'interrupted']);
    assert.ok(record.timeline[2].tools.every(tool => !tool.waiting));
    checks++;
  }
  for (const [terminal, fields, pending, expected] of [
    ['agent_settled', { aborted: true }, false, false],
    ['agent_settled', { aborted: true, generationRequestId: 'older' }, true, false],
    ['agent_settled', { aborted: true, generationRequestId: 'current' }, false, true],
    ['execution_stop', {}, false, false],
    ['execution_stop', {}, true, true],
    ['stop_state', { state: 'stopped', pending: false }, false, false],
    ['stop_state', { state: 'stopped', pending: false }, true, true],
    ['stop_state', { state: 'reset', pending: false }, true, false],
  ]) {
    const { live, record, send, delta } = streamingStore();
    for (const generationRequestId of ['older', 'current']) {
      send('agent_start', { generationRequestId });
      send('message_start', { generationRequestId, message: { role: 'user', content: generationRequestId } });
      send('message_start', { message: { role: 'assistant' } });
      delta('text', 0, 'partial');
      if (generationRequestId === 'older' || pending) send('stop_state', { state: 'stopping', pending: true });
      if (generationRequestId === 'older') send('agent_settled', { aborted: true, generationRequestId });
    }
    const current = record.activeTurnInput;
    send(terminal, fields);
    assert.equal(live.turnSettlement(record, current).stopped === true, expected, terminal);
    checks++;
  }
  {
    const { record, send } = streamingStore();
    send('bridge_status', { state: 'exited' });
    assert.equal(record.settledAt, null, 'an idle disconnect has no turn to settle');
    checks++;
  }
  {
    const live = createRuntimeStore();
    live.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A }, { conversationId: 'B', owner: B }] });
    let sequence = 0;
    const send = (type, fields = {}) => live.apply(event(A, ++sequence, { type, ...fields }));
    const update = (type, contentIndex, delta) => send('message_update', { assistantMessageEvent: { type, contentIndex, delta } });
    const record = live.get('A');
    send('agent_start'); send('message_start', { message: { role: 'assistant' } });
    update('thinking_delta', 0, 'first'); update('text_delta', 1, 'progress'); update('thinking_delta', 2, 'next');
    assert.deepEqual(record.timeline.map(block => block.text), ['first', 'progress', 'next']);
    assert.equal(record.timeline[0].state, 'returned');
    assert.equal(record.thinkingBlock, record.timeline[2]);
    const blocks = [...record.timeline];
    send('message_end', { message: { role: 'assistant', stopReason: 'toolUse', content: [
      { type: 'thinking', thinking: 'first' }, { type: 'text', text: 'progress' }, { type: 'thinking', thinking: 'next' },
    ] } });
    blocks.forEach((block, index) => assert.equal(record.timeline[index], block));
    checks++;
    send('tool_execution_start', { toolCallId: 'first', toolName: 'read' });
    send('tool_execution_start', { toolCallId: 'plan', toolName: 'gui_plan',
      plan: { version: 1, tasks: [{ id: 'a', title: 'work', status: 'in_progress' }] } });
    send('tool_execution_start', { toolCallId: 'last', toolName: 'bash' });
    assert.deepEqual(record.timeline.slice(-3).map(block => block.kind), ['tools', 'plan', 'tools']);
    send('tool_execution_end', { toolCallId: 'first', toolName: 'read', isError: false });
    send('tool_execution_end', { toolCallId: 'last', toolName: 'bash', isError: true });
    send('agent_settled'); send('agent_start'); send('message_start', { message: { role: 'assistant' } });
    send('tool_execution_start', { toolCallId: 'first', toolName: 'write' });
    send('tool_execution_end', { toolCallId: 'first', toolName: 'read', isError: false });
    assert.equal(record.timeline.at(-1).tools[0].state, 'running');
    send('tool_execution_end', { toolCallId: 'first', toolName: 'write', isError: true });
    assert.deepEqual(record.tools.map(tool => tool.state), ['done', 'error', 'error']);
    checks++;
    send('auto_retry_start', { attempt: 1, maxAttempts: 2, errorMessage: 'discard this' });
    assert.deepEqual(record.retry, { attempt: 1, maxAttempts: 2, waiting: true });
    assert.equal(live.get('B').retry, null);
    send('agent_start'); assert.equal(record.retry.waiting, false);
    send('auto_retry_end', { success: true, attempt: 1 }); assert.equal(record.retry, null);
    send('auto_retry_start', { attempt: 1, maxAttempts: 2 }); send('stop_state', { pending: true });
    assert.equal(record.retry, null);
    checks++;
    send('agent_settled');
    const snapshot = (branchEpoch, owner = A) => live.seed({ backendInstance: 'backend', items: [
      { conversationId: 'A', owner, lifecycle: 'ready', activity: 'idle', execution: { branchEpoch } },
    ] });
    for (const activity of ['running', 'stopping']) {
      live.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: A, lifecycle: 'ready', activity }] });
      send('auto_retry_start', { attempt: 1 });
      send('compaction_start');
      snapshot(0);
      assert.equal(record.retry, null, `${activity} to idle ends the retry`);
      assert.equal(record.compacting, false, `${activity} to idle ends compaction`);
      checks++;
    }
    send('compaction_start', { reason: 'threshold' });
    snapshot(0);
    assert.equal(record.compacting, true);
    assert.equal(live.get('B').compacting, false);
    send('compaction_end', { willRetry: false });
    assert.equal(record.compacting, false);
    for (const [type, fields] of [['stop_state', { pending: true }], ['bridge_status', { state: 'exited' }],
      ['execution_branch'], ['agent_settled'], ['execution_stop']]) {
      send('compaction_start', { reason: 'manual' });
      assert.equal(record.compacting, true);
      send(type, fields);
      assert.equal(record.compacting, false, type);
    }
    send('compaction_start');
    sequence++;
    send('turn_end');
    assert.equal(record.compacting, false, 'event gap');
    send('compaction_start');
    assert.equal(live.history('A', [], A, sequence), true);
    assert.equal(record.compacting, false, 'history reload');
    for (const [branch, identity] of [[1, A], [1, { ...A, sessionId: 'other' }]]) {
      send('auto_retry_start', { attempt: 1 });
      send('compaction_start');
      snapshot(branch, identity);
      assert.equal(record.compacting, false);
      assert.equal(record.retry, null);
    }
    checks++;
  }
  store.apply(event(A, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'only A' } }));
  store.apply(event(B, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'only B' } }));
  assert.equal(store.get('A').text, 'only A'); assert.equal(store.get('B').text, 'only B'); checks++;
  store.apply(event(A, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'duplicate' } })); assert.equal(store.get('A').text, 'only A'); checks++;
  store.apply(event({ ...A, runtimeGeneration: 'old' }, 2, { type: 'stop_state', pending: false })); assert.equal(store.get('A').cursor, 1); checks++;
  store.apply(event(A, 2, { type: 'tool_execution_start', toolCallId: 'same', toolName: 'write', args: { env: 'secret' } })); store.apply(event(B, 2, { type: 'tool_execution_start', toolCallId: 'same', toolName: 'bash' }));
  assert.equal(store.get('A').tools[0].name, 'write'); assert.equal(store.get('B').tools[0].name, 'bash'); assert.ok(!JSON.stringify(store.get('A')).includes('secret')); checks++;
  for (let i = 3; i < 210; i++) store.apply(event(A, i, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x'.repeat(8192) } }));
  assert.ok(store.get('A').text.length <= 1024 * 1024); assert.equal(store.get('A').truncated, true); checks++;
  const retainedAfterRestart = store.get('A').text;
  store.seed({ backendInstance: 'new', items: [{ conversationId: 'A', owner: { ...A, backendInstance: 'new', runtimeGeneration: 'new' } }] });
  store.apply(event(A, 210, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'stale' } }));
  assert.equal(store.get('A').text, retainedAfterRestart); checks++;
  const isolated = createRuntimeStore({ limit: 127 }), oldOwner = owner('history'), newOwner = { ...oldOwner, runtimeId: 'new-child', runtimeGeneration: 'two' };
  const seed = o => isolated.seed({ backendInstance: 'backend', items: [{ conversationId: 'history', owner: o }] });
  const closed = o => ({ type: 'runtime_closed', backendInstance: 'backend', conversationId: 'history', owner: o, item: { conversationId: 'history', owner: null } });
  seed(oldOwner);isolated.apply(event(oldOwner, 1, { type: 'extension_ui_request', id: 'old-approval', method: 'confirm', title: 'fixture approval' }));seed(newOwner);
  isolated.apply(event(newOwner, 1, { type: 'extension_ui_request', id: 'new-approval', method: 'confirm', title: 'fixture approval' }));
  assert.equal(isolated.apply(closed(oldOwner)), false);assert.equal(isolated.get('history').owner.runtimeId, 'new-child');assert.equal(isolated.get('history').approvals[0].id, 'new-approval');checks++;
  assert.equal(isolated.apply({ ...closed(newOwner), owner: undefined }), false);assert.equal(isolated.get('history').owner.runtimeId, 'new-child');checks++;
  const messages = text => [{ role: 'assistant', content: [{ type: 'text', text }] }];
  assert.equal(isolated.history('history', messages('old history'), oldOwner, 1), false);assert.equal(isolated.get('history').text, '');checks++;
  assert.equal(isolated.history('history', messages('valid history'), newOwner, 1), true);assert.equal(isolated.get('history').text, 'valid history');checks++;
  isolated.apply(event(newOwner, 2, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: ' + live' } }));
  assert.equal(isolated.history('history', messages('late readback'), newOwner, 1), false);assert.equal(isolated.get('history').text, 'valid history + live');checks++;
  assert.equal(isolated.history('history', messages('missing scope')), false);assert.equal(isolated.get('history').text, 'valid history + live');checks++;
  isolated.apply(event(newOwner, 3, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '中🙂'.repeat(200) } }));
  assert.ok(Buffer.byteLength(isolated.get('history').text, 'utf8') <= 127);assert.equal(isolated.get('history').truncated, true);assert.ok(!isolated.get('history').text.includes('\uFFFD'));checks++;
  assert.equal(isolated.history('history', messages('中🙂'.repeat(200)), newOwner, 3), true);assert.ok(Buffer.byteLength(isolated.get('history').text, 'utf8') <= 127);assert.ok(!isolated.get('history').text.includes('\uFFFD'));checks++;
  const boundedHistory = createRuntimeStore({ limit: 127 });boundedHistory.seed({ backendInstance: 'backend', items: [{ conversationId: 'history', owner: newOwner }] });
  assert.equal(boundedHistory.history('history', messages('中🙂'.repeat(200)), newOwner, 0), true);
  assert.ok(Buffer.byteLength(boundedHistory.get('history').text, 'utf8') <= 127);assert.equal(boundedHistory.get('history').truncated, true);checks++;
  assert.equal(isolated.apply(closed(newOwner)), true);assert.equal(isolated.get('history').owner, null);assert.equal(isolated.get('history').approvals.length, 0);checks++;
  const revisions = createRuntimeStore(), unbound = { ...A, sessionId: null };
  const revisionItem = (o, revision, activity = 'idle') => ({ conversationId: 'A', owner: o, revision, lifecycle: 'ready', activity });
  const snapshot = item => ({ backendInstance: 'backend', items: [item] });
  const state = item => ({ type: 'runtime_state', owner: item.owner, item });
  revisions.seed(snapshot(revisionItem(unbound, 1)));
  revisions.apply(state(revisionItem(A, 3)));
  revisions.seed(snapshot(revisionItem(unbound, 2)));
  assert.equal(revisions.get('A').owner.sessionId, A.sessionId);assert.equal(revisions.get('A').item.revision, 3);checks++;
  assert.equal(revisions.apply(event(A, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'after native session binding' } })), true);
  assert.equal(revisions.get('A').text, 'after native session binding');checks++;
  revisions.apply(state(revisionItem(A, 5, 'stopping')));
  revisions.seed(snapshot(revisionItem(A, 4, 'running')));
  assert.equal(revisions.get('A').item.activity, 'stopping');assert.equal(revisions.get('A').item.revision, 5);checks++;
  revisions.apply(state(revisionItem(A, 6, 'idle')));
  revisions.apply(state(revisionItem(A, 5, 'stopping')));
  assert.equal(revisions.get('A').item.activity, 'idle');assert.equal(revisions.get('A').item.revision, 6);checks++;
  const resumedA = { ...A, runtimeId: 'resumed-child', runtimeGeneration: 'resumed-generation' };
  revisions.apply(state(revisionItem(resumedA, 8, 'running')));
  revisions.seed(snapshot(revisionItem(A, 7, 'idle')));
  assert.equal(revisions.get('A').owner.runtimeId, resumedA.runtimeId);assert.equal(revisions.get('A').item.activity, 'running');checks++;
  assert.equal(revisions.apply(state(revisionItem(A, 7, 'stopping'))), false);
  assert.equal(revisions.apply(event(A, 2, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'late old owner' } })), false);
  assert.equal(revisions.apply(event(resumedA, 1, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'new owner only' } })), true);
  assert.equal(revisions.get('A').text, 'new owner only');checks++;
  const dormant=createRuntimeStore(),dormantItem={conversationId:'closed',owner:null,revision:2,lifecycle:'dormant',activity:'idle'};
  dormant.seed(snapshot(dormantItem));dormant.get('closed').draft='retained draft';
  assert.doesNotThrow(()=>dormant.seed(snapshot({...dormantItem,revision:3})));
  assert.equal(dormant.get('closed').owner,null);assert.equal(dormant.get('closed').draft,'retained draft');checks++;
  dormant.seed(snapshot({...dormantItem,owner:{...A,conversationId:'closed'},revision:4,lifecycle:'ready'}));
  assert.doesNotThrow(()=>dormant.seed(snapshot({...dormantItem,revision:5})));
  assert.equal(dormant.get('closed').owner,null);assert.equal(dormant.get('closed').item.revision,5);checks++;

  // 验证同一 conversationId 下 Owner/sessionId/workspaceEpoch 变化的草稿继承隔离合同
  const storeA = createRuntimeStore();
  const baseOwnerA = {
    backendInstance: 'backend',
    projectId: 'p1',
    repoId: 'r1',
    workspaceId: 'w1',
    workspaceEpoch: 'e1',
    conversationId: 'conv-A',
    runtimeId: 'rt-1',
    runtimeGeneration: 'g1',
    sessionId: 'native-1'
  };
  const baseItemA = {
    conversationId: 'conv-A',
    nativeSessionId: 'native-1',
    workspace: { projectId: 'p1', workspaceId: 'w1', workspaceEpoch: 'e1' },
    owner: baseOwnerA,
    revision: 1
  };
  storeA.seed({ backendInstance: 'backend', items: [baseItemA] });
  storeA.get('conv-A').draft = 'draft before change';
  storeA.get('conv-A').draftRevision = 5;

  // 1. 同一 conversationId，仅 runtimeId/runtimeGeneration 变化（进程重启），稳定 locator 相同 -> 允许保留草稿
  const restartedOwnerA = { ...baseOwnerA, runtimeId: 'rt-2', runtimeGeneration: 'g2' };
  const restartedItemA = { ...baseItemA, owner: restartedOwnerA, revision: 2 };
  storeA.seed({ backendInstance: 'backend', items: [restartedItemA] });
  assert.equal(storeA.get('conv-A').draft, 'draft before change');
  assert.equal(storeA.get('conv-A').draftRevision, 5);
  checks++;

  // 2. 同一 conversationId，nativeSessionId 变化 -> 禁止继承旧草稿！且单调递增 draftRevision 避免版本碰撞
  const diffSessionOwner = { ...baseOwnerA, runtimeId: 'rt-3', runtimeGeneration: 'g3', sessionId: 'native-2' };
  const diffSessionItem = { ...baseItemA, nativeSessionId: 'native-2', owner: diffSessionOwner, revision: 3 };
  storeA.seed({ backendInstance: 'backend', items: [diffSessionItem] });
  assert.equal(storeA.get('conv-A').draft, '');
  assert.equal(storeA.get('conv-A').draftRevision, 6); // 从 5 递增至 6，绝不重置为 0
  checks++;

  // 3. 同一 conversationId，workspaceEpoch 变化 -> 禁止继承旧草稿！且单调递增 draftRevision
  storeA.get('conv-A').draft = 'draft before epoch change';
  storeA.get('conv-A').draftRevision = 2;
  const diffEpochOwner = { ...diffSessionOwner, workspaceEpoch: 'epoch-2', runtimeId: 'rt-4', runtimeGeneration: 'g4' };
  const diffEpochItem = { ...diffSessionItem, workspace: { ...diffSessionItem.workspace, workspaceEpoch: 'epoch-2' }, owner: diffEpochOwner, revision: 4 };
  storeA.seed({ backendInstance: 'backend', items: [diffEpochItem] });
  assert.equal(storeA.get('conv-A').draft, '');
  assert.equal(storeA.get('conv-A').draftRevision, 3); // 从 2 递增至 3
  checks++;

  // 4. 首次未绑定（sessionId 为 null）-> 首次获得已证明 sessionId：允许接续内存草稿
  const unboundItem = { conversationId: 'conv-unbound', workspace: { projectId: 'p1', workspaceId: 'w1', workspaceEpoch: 'e1' }, owner: null, revision: 1 };
  storeA.seed({ backendInstance: 'backend', items: [unboundItem] });
  storeA.get('conv-unbound').draft = 'unbound input';
  storeA.get('conv-unbound').draftRevision = 1;
  const boundItem = { ...unboundItem, nativeSessionId: 'native-bound', owner: { ...baseOwnerA, conversationId: 'conv-unbound', sessionId: 'native-bound' }, revision: 2 };
  storeA.seed({ backendInstance: 'backend', items: [boundItem] });
  assert.equal(storeA.get('conv-unbound').draft, 'unbound input');
  assert.equal(storeA.get('conv-unbound').draftRevision, 1);
  checks++;

  // 5. 身份冲突（item.nativeSessionId !== owner.sessionId）-> 拒绝继承
  storeA.get('conv-unbound').draft = 'text before conflict';
  const conflictItem = { ...boundItem, nativeSessionId: 'native-one', owner: { ...boundItem.owner, sessionId: 'native-two' }, revision: 3 };
  storeA.seed({ backendInstance: 'backend', items: [conflictItem] });
  assert.equal(storeA.get('conv-unbound').draft, '');
  checks++;

  /* ---- R2-Bug2: Owner 不变但 item 身份变化或身份冲突时，禁止保留旧草稿 ---- */
  const storeB = createRuntimeStore();
  const sharedOwner = {
    backendInstance: 'backend',
    projectId: 'p2',
    repoId: 'r2',
    workspaceId: 'w2',
    workspaceEpoch: 'e1',
    conversationId: 'conv-same-owner',
    runtimeId: 'rt-shared',
    runtimeGeneration: 'g1',
    sessionId: 'native-1',
  };
  const item1 = {
    conversationId: 'conv-same-owner',
    nativeSessionId: 'native-1',
    workspace: { projectId: 'p2', workspaceId: 'w2', workspaceEpoch: 'e1' },
    owner: sharedOwner,
    revision: 1,
  };
  storeB.seed({ backendInstance: 'backend', items: [item1] });
  storeB.get('conv-same-owner').draft = 'draft to be isolated';
  storeB.get('conv-same-owner').draftRevision = 3;

  // 2.1 同一 conversationId、Owner 引用或值完全不变，但 item.nativeSessionId 改变
  const itemDiffNative = {
    ...item1,
    nativeSessionId: 'native-2', // nativeSessionId 变了！
    owner: sharedOwner,          // owner 完全不变！
    revision: 2,
  };
  storeB.seed({ backendInstance: 'backend', items: [itemDiffNative] });
  assert.equal(storeB.get('conv-same-owner').draft, '');
  assert.equal(storeB.get('conv-same-owner').draftRevision, 4); // 从 3 单调递增至 4，绝不回退到 0
  checks++;

  // 2.2 同一 conversationId、Owner 不变，但 item.workspaceEpoch 改变
  storeB.get('conv-same-owner').draft = 'draft before epoch change';
  storeB.get('conv-same-owner').draftRevision = 1;
  const itemDiffEpoch = {
    ...item1,
    nativeSessionId: 'native-1',
    workspace: { projectId: 'p2', workspaceId: 'w2', workspaceEpoch: 'e2' }, // epoch 变了！
    owner: sharedOwner,
    revision: 3,
  };
  storeB.seed({ backendInstance: 'backend', items: [itemDiffEpoch] });
  assert.equal(storeB.get('conv-same-owner').draft, '');
  checks++;

  // 2.3 item.workspace 与 owner 对应身份字段不一致（身份冲突）
  storeB.get('conv-same-owner').draft = 'draft before workspace conflict';
  const itemConflictWorkspace = {
    ...item1,
    workspace: { projectId: 'p2-conflict', workspaceId: 'w2', workspaceEpoch: 'e1' }, // 与 owner.projectId 冲突！
    owner: sharedOwner,
    revision: 4,
  };
  storeB.seed({ backendInstance: 'backend', items: [itemConflictWorkspace] });
  assert.equal(storeB.get('conv-same-owner').draft, '');
  checks++;

  // 3. 相同可信身份、草稿为空时，正常状态快照不得重置 draftRevision
  const storeC = createRuntimeStore();
  const validOwnerC = {
    backendInstance: 'backend',
    projectId: 'p3',
    repoId: 'r3',
    workspaceId: 'w3',
    workspaceEpoch: 'e1',
    conversationId: 'conv-c',
    runtimeId: 'rt-c',
    runtimeGeneration: 'g1',
    sessionId: 'native-c',
  };
  const validItemC = {
    conversationId: 'conv-c',
    nativeSessionId: 'native-c',
    workspace: { projectId: 'p3', workspaceId: 'w3', workspaceEpoch: 'e1' },
    owner: validOwnerC,
    revision: 1,
  };
  storeC.seed({ backendInstance: 'backend', items: [validItemC] });
  storeC.get('conv-c').draft = '';
  storeC.get('conv-c').draftRevision = 7;
  // 相同 Owner、相同 locator 的状态快照进入
  storeC.seed({ backendInstance: 'backend', items: [{ ...validItemC, revision: 2 }] });
  assert.equal(storeC.get('conv-c').draft, '');
  assert.equal(storeC.get('conv-c').draftRevision, 7); // 绝不倒退为 0！
  checks++;

  const counts = createRuntimeStore();
  counts.seed({ backendInstance: 'counts', items: [], liveCount: 4, totalCount: 5 });
  assert.deepEqual(counts.resources(), { liveCount: 4, totalCount: 5 }); checks++;
  counts.seed({ backendInstance: 'counts', items: [], liveCount: 6, totalCount: 7, limit: 2, hardLimit: 3 });
  assert.deepEqual(counts.resources(), { liveCount: 6, totalCount: 7 }); checks++;
  counts.seed({ backendInstance: 'counts', items: [], liveCount: 8, totalCount: 9, limit: null, hardLimit: 'legacy' });
  assert.deepEqual(counts.resources(), { liveCount: 8, totalCount: 9 }); checks++;
  for (const partial of [{ liveCount: 1 }, { totalCount: 1 }, { liveCount: -1, totalCount: 0 }, { liveCount: 0, totalCount: NaN }]) {
    counts.seed({ backendInstance: 'counts', items: [], ...partial });
    assert.deepEqual(counts.resources(), { liveCount: 8, totalCount: 9 }); checks++;
  }
  const many = Array.from({ length: 100 }, (_, n) => ({ conversationId: 'count-' + n, owner: { ...owner('count-' + n), backendInstance: 'counts' } }));
  counts.seed({ backendInstance: 'counts', items: many, liveCount: 100, totalCount: 101 });
  assert.equal(counts.values().length, 100); assert.deepEqual(counts.resources(), { liveCount: 100, totalCount: 101 }); checks++;
  counts.seed({ backendInstance: 'replacement', items: [] });
  assert.equal(counts.resources(), null); checks++;

  const startup = createRuntimeStore(), startupOwner = owner('startup');
  startup.seed({ backendInstance: 'backend', items: [{ conversationId: 'startup', owner: startupOwner }] });
  startup.apply(event(startupOwner, 3, { type: 'bridge_status', state: 'ready' }));
  assert.equal(startup.get('startup').truncated, true); checks++;
  assert.equal(startup.history('startup', [], startupOwner, 2), false);
  assert.equal(startup.get('startup').truncated, true); checks++;
  assert.equal(startup.history('startup', [], { ...startupOwner, runtimeGeneration: 'stale' }, 3), false);
  assert.equal(startup.get('startup').truncated, true); checks++;
  assert.equal(startup.history('startup', undefined, startupOwner, 3), false);
  assert.equal(startup.get('startup').truncated, true, 'missing messages are not a verified empty history'); checks++;
  assert.equal(startup.history('startup', [], startupOwner, 3), true);
  assert.equal(startup.get('startup').text, '');
  assert.equal(startup.get('startup').timeline.length, 0);
  assert.equal(startup.get('startup').truncated, false, 'authoritative empty history clears a startup event gap'); checks++;
  startup.apply(event(startupOwner, 5, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'tail' } }));
  assert.equal(startup.get('startup').truncated, true); checks++;
  assert.equal(startup.history('startup', messages('complete recovered answer'), startupOwner, 5), true);
  assert.equal(startup.get('startup').truncated, false);
  assert.equal(startup.get('startup').text, 'complete recovered answer'); checks++;
  assert.equal(boundedHistory.get('history').truncated, true, 'real bounded history retains its truncation warning'); checks++;

  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame, onRuntimeChange } = await import('../public/runtime-state.js');
  const expiryOwner = { ...owner('expiry-ui'), backendInstance: 'approval-expiry-test', runtimeId: 'expiry-runtime', runtimeGeneration: 'expiry-generation' };
  seedRuntimeSnapshot({ backendInstance: expiryOwner.backendInstance, items: [{ conversationId: expiryOwner.conversationId,
    owner: expiryOwner, lifecycle: 'ready', activity: 'running' }] });
  const expiryFrames = [];
  const unsubscribeExpiry = onRuntimeChange(frame => expiryFrames.push(frame));
  const deadline = Date.now() + 45;
  assert.equal(observeRuntimeFrame({ type: 'runtime_event', owner: expiryOwner, eventSequence: 1,
    event: { type: 'extension_ui_request', id: 'offline-expiry', method: 'confirm', approvalDeadline: deadline } }), true);
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(runtimeStore.get(expiryOwner.conversationId).approvals.length, 0);
  assert.ok(expiryFrames.some(frame => frame.type === 'runtime_approval_expired' && frame.id === 'offline-expiry'
    && frame.approvalDeadline === deadline));
  assert.equal(runtimeStore.get(expiryOwner.conversationId).cursor, 1); checks++;
  unsubscribeExpiry();

  console.log(`Runtime conversation store: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
