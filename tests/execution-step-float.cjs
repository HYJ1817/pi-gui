'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

async function main() {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  const window = dom.window;
  for (const key of ['document', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent', 'Node', 'MutationObserver']) global[key] = window[key];
  global.window = window;
  global.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  global.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  global.fetch = window.fetch = async () => ({ ok: true, json: async () => ({ ok: true, items: [] }) });
  let checks = 0;
  const check = (name, run) => { run(); checks++; console.log('  ok ' + name); };
  let runtime;
  try {
    const float = await import('../public/thinking-float.js');
    check('shared float mounts on existing step text', () => assert.equal(typeof float.updateThinkingFloatText, 'function'));
    const label = document.createElement('span');
    document.body.append(label);
    const source = 'AV office  e\u0301 👩‍💻，读取 file.ts';
    float.updateThinkingFloatText(label, source, true);
    check('grapheme spans preserve all original text and whitespace', () => {
      assert.equal(label.textContent, source);
      assert.ok([...label.children].some(child => child.textContent === 'e\u0301'));
      assert.ok([...label.children].some(child => child.textContent === '👩‍💻'));
      assert.equal(label.getAttribute('aria-hidden'), null);
      assert.equal(label.dataset.tfActive, 'true');
    });
    const stable = [...label.children];
    float.updateThinkingFloatText(label, source + ' continued', true);
    check('stream append keeps every existing glyph identity', () => stable.forEach((child, index) => assert.strictEqual(label.children[index], child)));
    const selection = window.getSelection(), range = document.createRange();
    range.setStart(label.children[3].firstChild, 0);
    range.setEnd(label.children[9].firstChild, 1);
    selection.addRange(range);
    const selected = selection.toString();
    float.updateThinkingFloatText(label, source + ' continued again', true);
    check('stream append preserves selected original text', () => assert.equal(selection.toString(), selected));
    float.updateThinkingFloatText(label, label.textContent, false);
    check('terminal state stops text animation without replacing original glyphs', () => {
      assert.equal(label.dataset.tfActive, 'false');
      assert.strictEqual(label.firstChild, stable[0]);
      assert.equal(selection.toString(), selected);
    });
    selection.removeAllRanges();

    const { renderEntry, updateEntry, refreshToolLanguage } = await import('../public/tool-view.js');
    const { setUiLanguage } = await import('../public/ui-language.js');
    const { makeEntry, entryFromHistory } = await import('../public/tool-model.js');
    for (const name of ['read', 'edit', 'bash', 'custom_tool']) {
      const entry = makeEntry({ toolCallId: name, toolName: name, args: { path: 'fixture.ts', command: 'echo fixture' } });
      const node = renderEntry(entry);
      document.body.append(node);
      check(name + ' runs float on existing tool label and summary only', () => {
        assert.equal(node._tl.label.dataset.tfActive, 'true');
        assert.equal(node._tl.arg.dataset.tfActive, 'true');
        assert.equal(node.querySelector('.tl-dot .thinking-float-ch'), null);
      });
      const glyph = node._tl.label.firstChild;
      updateEntry(node, { ...entry, output: 'next output', durationMs: 500 });
      check(name + ' output/timing repaint preserves glyph identity', () => assert.strictEqual(node._tl.label.firstChild, glyph));
      for (const status of ['waiting', 'success', 'error', 'cancelled', 'interrupted', 'incomplete', 'unknown']) {
        updateEntry(node, { ...entry, status });
        check(name + ' ' + status + ' is immediately static', () => assert.equal(node._tl.label.dataset.tfActive, 'false'));
      }
    }
    const historyEntry = entryFromHistory({ id: 'history', name: 'read', arguments: { path: 'fixture.ts' } }, null, { timestamp: 1 });
    historyEntry.status = 'running';
    const historyNode = renderEntry(historyEntry);
    check('history running evidence never animates', () => assert.notEqual(historyNode._tl.label.dataset.tfActive, 'true'));
    const task = { version: 1, origin: 'app_owned', taskId: '00000000-0000-4000-8000-000000000001',
      rootJobId: '00000000-0000-4000-8000-000000000002', revision: 1, state: 'running', name: '核对子任务', task: '读取已有文件' };
    const taskNode = renderEntry({ id: 'task', name: 'gui_subagent_task', nativeTask: task });
    check('actual running native subtask text floats', () => assert.equal(taskNode._tl.label.dataset.tfActive, 'true'));
    updateEntry(taskNode, { id: 'task', name: 'gui_subagent_task', nativeTask: { ...task, state: 'waiting', waitReason: 'approval' } });
    check('native subtask waiting for approval is static', () => assert.equal(taskNode._tl.label.dataset.tfActive, 'false'));
    updateEntry(taskNode, { id: 'task', name: 'gui_subagent_task', nativeTask: task, nativeReadOnly: true });
    check('read-only native subtask snapshots are static', () => assert.equal(taskNode._tl.label.dataset.tfActive, 'false'));
    const subagentEntry = { ...makeEntry({ toolCallId: 'children', toolName: 'subagent', args: {} }),
      details: { runId: 'fixture-run', results: [{ index: 0, agent: 'worker', task: 'read fixture', progress: { toolCount: 1 } }] } };
    const subagentNode = renderEntry(subagentEntry);
    const child = subagentNode.querySelector('.tl-subagent-row');
    check('current child task floats its original text', () => assert.equal(child.querySelector('.tl-subagent-task').dataset.tfActive, 'true'));
    const childGlyph = child.querySelector('.tl-subagent-task').firstChild;
    updateEntry(subagentNode, { ...subagentEntry, details: { ...subagentEntry.details,
      results: [{ ...subagentEntry.details.results[0], progress: { toolCount: 2, turnCount: 0, tokens: 16, currentTool: 'read' } }] } });
    check('child progress preserves its row and task glyphs', () => {
      assert.strictEqual(subagentNode.querySelector('.tl-subagent-row'), child);
      assert.strictEqual(child.querySelector('.tl-subagent-task').firstChild, childGlyph);
    });

    const languageHost = document.createElement('div');
    languageHost.append(subagentNode);
    check('language switch preserves running child glyphs and updates status, summary and accessible labels', () => {
      try {
        setUiLanguage('en'); refreshToolLanguage(languageHost);
        assert.equal(subagentNode.querySelector('.tl-subagents').getAttribute('aria-label'), 'Subagents');
        assert.match(subagentNode.querySelector('.tl-subagent-meta').textContent, /Subagents · 1 task · 1 running/);
        assert.equal(child.querySelector('.tl-subagent-state').textContent, 'Running');
        assert.match(child.querySelector('.tl-subagent-metrics').textContent, /Current tool read · Tools 2 · Turns 0 · Tokens 16/);
        assert.strictEqual(subagentNode.querySelector('.tl-subagent-row'), child);
        assert.strictEqual(child.querySelector('.tl-subagent-task').firstChild, childGlyph);
      } finally { setUiLanguage('zh-CN'); refreshToolLanguage(languageHost); }
      assert.equal(child.querySelector('.tl-subagent-state').textContent, '运行中');
      assert.match(subagentNode.querySelector('.tl-subagent-meta').textContent, /子代理 · 1 项 · 运行 1/);
    });

    const { createExecutionTurnView } = await import('../public/execution-timeline-view.js');
    const execution = createExecutionTurnView({ document });
    document.body.append(execution.node);
    const turn = { id: 'float-turn', status: 'running', position: { domain: 'live' } };
    const group = { id: 'float-group', turnId: turn.id, status: 'running' };
    const activity = { id: 'float-activity', parentId: group.id, turnId: turn.id, kind: 'tool', toolName: 'read',
      title: '读取实际文件', status: 'running', position: { domain: 'live', sequence: 1, part: 0 }, summary: { fileName: 'fixture.ts' } };
    execution.update({ turn, group, items: [activity] });
    const activityTitle = execution.node.querySelector('.execution-activity-item .execution-head-title');
    check('P5 live activity floats the original title and facts', () => assert.equal(activityTitle.dataset.tfActive, 'true'));
    execution.update({ turn: { ...turn, status: 'waiting' }, group, items: [activity] });
    check('P5 waiting turn freezes all inherited activity motion', () => assert.equal(execution.node.dataset.tfPaused, 'true'));
    execution.update({ turn: { ...turn, position: { domain: 'history' } }, group,
      items: [{ ...activity, position: { ...activity.position, domain: 'history' } }] });
    check('P5 historical running evidence never animates', () => {
      assert.equal(execution.node.dataset.tfPaused, 'true');
      assert.equal(activityTitle.dataset.tfActive, 'false');
    });
    execution.release();

    const messages = await import('../public/messages.js');
    const { S } = await import('../public/state.js');
    messages.setStreaming(true);
    messages.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '读取边界' } });
    await new Promise(resolve => setTimeout(resolve, 30));
    const thought = S.thread.querySelector('.think-preview');
    check('Classic floats the real thinking preview and removes standalone tail', () => {
      assert.equal(thought.textContent, '读取边界');
      assert.equal(thought.dataset.tfActive, 'true');
      assert.equal(S.thread.querySelector('.working .thinking-float'), null);
    });
    messages.onMessageUpdate({ assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: '回复' } });
    check('Classic transitions to answer stop prior thinking preview immediately', () => assert.equal(thought.dataset.tfActive, 'false'));
    messages.interruptActive();

    const { runtimeStore, observeRuntimeFrame } = await import('../public/runtime-state.js');
    const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
    const owner = { backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws', workspaceEpoch: 'epoch',
      conversationId: 'float', runtimeId: 'rt', runtimeGeneration: 'one', sessionId: 'session' };
    runtimeStore.seed({ backendInstance: 'backend', items: [{ conversationId: 'float', workspace: {}, owner,
      lifecycle: 'ready', activity: 'running', revision: 1, createdAt: '2026-01-01T00:00:00.000Z' }] });
    const host = document.createElement('div'); document.body.append(host);
    runtime = createRuntimeConversation({ host });
    runtime.show('float');
    let sequence = 0;
    const send = event => observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: ++sequence, event });
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '思考实际步骤' } });
    const preview = host.querySelector('.ui2-runtime-thinking-preview');
    check('Runtime floats only current original thinking preview', () => {
      assert.equal(preview.dataset.tfActive, 'true');
      assert.equal(preview.textContent, '思考实际步骤');
      assert.equal(host.querySelector('.rtc-output > .thinking-float'), null);
    });
    const firstGlyph = preview.firstChild;
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '继续' } });
    check('Runtime streaming retains thinking row and existing glyphs', () => {
      assert.strictEqual(host.querySelector('.ui2-runtime-thinking-preview'), preview);
      assert.strictEqual(preview.firstChild, firstGlyph);
    });
    send({ type: 'tool_execution_start', toolCallId: 'parallel-1', toolName: 'read', args: { path: 'fixture.ts' } });
    send({ type: 'tool_execution_start', toolCallId: 'parallel-2', toolName: 'bash', args: { command: 'echo fixture' } });
    check('true parallel tools animate both current rows and stop thinking', () => {
      assert.equal(preview.dataset.tfActive, 'false');
      assert.equal(host.querySelectorAll('.tl-label[data-tf-active="true"]').length, 2);
    });
    send({ type: 'extension_ui_request', id: 'approve', method: 'confirm', title: '继续？' });
    check('Runtime approval immediately freezes all step motion', () => assert.equal(host.querySelector('.rtc-output').dataset.tfPaused, 'true'));
    runtime.leave();
    check('leaving a Runtime freezes its existing output', () => assert.equal(host.querySelector('.rtc-output').dataset.tfPaused, 'true'));
    console.log('Execution step float: ' + checks + '/' + checks);
  } finally {
    runtime?.dispose();
    const messages = await import('../public/messages.js');
    messages.interruptActive();
    dom.window.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
