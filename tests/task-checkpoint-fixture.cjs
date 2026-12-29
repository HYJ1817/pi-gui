'use strict';

// Native fixtures follow server/session-history.js and extensions/pi-gui-plan.
// Both Chromium and jsdom use the product timeline and Store, never synthetic DOM.
async function history() {
  const { projectBranchMessages } = await import('../server/session-history.js');
  const at = Date.now() - 360000;
  const plan = { version: 1, tool: 'gui_plan', revision: 2, turnId: 'turn-1',
    explanation: '验证归属和读取范围，保留中断记录。',
    tasks: [
      { id: 'one', status: 'completed', title: '核对消息归属' },
      { id: 'two', status: 'failed', title: '复现切换会话后的中断' },
      { id: 'three', status: 'pending', title: '补充离线回归' },
      { id: 'four', status: 'cancelled', title: '替换存储格式' },
    ] };
  const text = text => ({ type: 'text', text });
  const messages = [
    { role: 'user', content: [text('修复会话恢复，保留失败证据。\n只运行离线测试，不要推送。')] },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'PRIVATE_THINKING' },
      { type: 'toolCall', id: 'p1', name: 'gui_plan', arguments: { tasks: plan.tasks } },
      { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'src/session.js', offset: 4, limit: 9 } },
    ], stopReason: 'toolUse' },
    { role: 'toolResult', toolCallId: 'p1', toolName: 'gui_plan', details: plan, isError: false, content: [text('PRIVATE_RESULT')] },
    { role: 'toolResult', toolCallId: 'r1', toolName: 'read', isError: false, content: [text('PRIVATE_TOOL_OUTPUT')] },
    { role: 'assistant', content: [text('12 项已通过，1 项失败。\n是否需要查看失败记录？')], stopReason: 'stop' },
  ];
  return projectBranchMessages(messages.map((message, i) => ({
    type: 'message', id: 'm' + i, parentId: i ? 'm' + (i - 1) : null,
    timestamp: new Date(at + i * 100).toISOString(), message: { ...message, timestamp: at + i * 100 },
  })), 4096);
}

function setup(packet, rs, nav) {
  const f = window.extensionTest;
  const backendInstance = 'backend';
  const sessions = f.sessions;
  for (const item of sessions) {
    item.kind = 'project';
    item.workspace.cwd = 'C:/fixture';
    item.nativeSessionId = item.owner.sessionId;
    item.hasHistory = true;
    item.title = item.conversationId === 'A' ? '会话恢复与验证' : '另一个任务';
  }
  const previous = window.fetch;
  const branches = [], reads = [], requests = [];
  const summary = { ok: true, leafId: 'cut', summary: { text: '核对消息归属，保留 session.js 的处理结果。',
    source: 'pi', entryId: 'cut', firstKeptEntryId: 'cut', originalEntryId: 'm4', truncated: false } };
  const response = body => ({ ok: true, json: async () => JSON.parse(JSON.stringify(body)) });
  const payload = item => ({
    ...packet, owner: item.owner, cursor: rs.runtimeStore.get(item.conversationId).cursor,
    sessionId: item.owner.sessionId, branchEpoch: item.execution.branchEpoch,
    locator: { conversationId: item.conversationId, projectId: item.owner.projectId, workspaceId: item.owner.workspaceId,
      workspaceEpoch: item.owner.workspaceEpoch, nativeSessionId: item.owner.sessionId },
  });
  window.fetch = async (url, init = {}) => {
    if (url === '/api/compaction-summary') {
      const req = { body: JSON.parse(init.body), signal: init.signal };
      reads.push(req);
      if (f.hold) return response(await new Promise(resolve => { req.resolve = resolve; }));
      return response(summary);
    }
    if (url === '/api/execution-history') {
      const { owner, branchEpoch } = JSON.parse(init.body);
      return response({ ...packet, owner, branchEpoch, sessionId: owner.sessionId,
        execution: { ...packet.execution, p5: { version: 1, sessionId: owner.sessionId, leafId: 'cut', turns: [{ id: 'one' }] } } });
    }
    if (url === '/api/runtime-sessions' && init.body) {
      const body = JSON.parse(init.body);
      requests.push(body.action);
      if (['branch-history', 'execution-history'].includes(body.action)) {
        const item = sessions.find(item => item.owner.conversationId === body.owner.conversationId);
        if (body.action === 'branch-history') branches.push(body.owner);
        if (item.conversationId === 'A') return response(f.override || payload(item));
      }
    }
    return previous(url, init);
  };
  rs.seedRuntimeSnapshot({ backendInstance, items: sessions });
  const record = rs.runtimeStore.get('A');
  function install() {
    const packet = payload(sessions[0]);
    return rs.runtimeStore.recoverExecutionHistory(record,
      { owner: record.owner, cursor: record.cursor, branchEpoch: record.branchEpoch }, packet);
  }
  if (!install()) throw Error('native branch fixture was not installed');
  const focus = id => nav.focusRuntimeById(id);
  function emit(event, branch = record.branchEpoch) {
    return rs.observeRuntimeFrame({ type: 'runtime_event', owner: record.owner, execution: { branchEpoch: branch },
      eventSequence: record.cursor + 1, event });
  }
  function compact(result = { success: true }, reason = 'manual') {
    emit({ type: 'compaction_start', reason });
    emit({ type: 'compaction_end', reason, ...result });
  }
  Object.assign(f, { record, focus, emitEvent: emit, compact, install, reads, branches, requests, summary });
}

module.exports = { history, setup };
