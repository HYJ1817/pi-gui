/* Offline Pi RPC fixture for the P2 visual driver. It writes only beneath the
 * caller's temporary PI_CODING_AGENT_DIR and never starts a real model. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

if (process.argv.includes('--version')) {
  console.log('1.3.0');
  process.exit(0);
}
if (!process.argv.includes('--mode')) process.exit(0);

const cwd = process.cwd();
const arg = name => { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; };
const digest = createHash('sha256').update(cwd).digest('hex');
const sessionIdFor = key => {
  const value = createHash('sha256').update(key).digest('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-a${value.slice(17, 20)}-${value.slice(20, 32)}`;
};
const sessionId = arg('--session-id') || sessionIdFor(cwd);
const sessionDir = arg('--session-dir') || path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', '--' + cwd.replace(/[\\/:]/gu, '-') + '--');
fs.mkdirSync(sessionDir, { recursive: true });
const sessionFileFor = (id, sequence) => path.join(sessionDir, `2026-12-06T00-00-0${sequence}-000Z_${id}.jsonl`);
const toolCallId = 'global-motion-p2-tool';
const planTasks = [
  { id: 'prepare', title: '准备只读的临时视觉夹具与测试状态', status: 'completed' },
  { id: 'observe', title: '检查折叠内容、邻接位置与 Surface 生命周期', status: 'in_progress' },
  { id: 'verify', title: '记录几何、动画句柄和资源清理情况', status: 'pending' },
];
const toolText = Array.from({ length: 18 }, (_, index) => `fixture output line ${String(index + 1).padStart(2, '0')} · local visual evidence`).join('\n');
function fixtureMessages(key, title) {
  const planId = 'global-motion-p2-plan-' + key;
  const readId = 'global-motion-p2-read-' + key;
  return [
    { role: 'user', content: [{ type: 'text', text: `中文视觉夹具 ${title}：保留消息节点与相邻内容。` }], timestamp: 1 },
    { role: 'assistant', content: [{ type: 'text', text: 'The first neighboring response is fixture-only content.' }], stopReason: 'stop', timestamp: 2 },
    { role: 'user', content: [{ type: 'text', text: 'Fixture request for tool, work-log, and plan disclosure layouts.' }], timestamp: 3 },
    { role: 'assistant', content: [{ type: 'toolCall', id: planId, name: 'gui_plan', arguments: { tasks: planTasks, explanation: 'Offline P2 visual fixture.' } }], stopReason: 'toolUse', timestamp: 4 },
    { role: 'toolResult', toolCallId: planId, toolName: 'gui_plan', content: [{ type: 'text', text: 'Plan fixture accepted.' }], details: {
      tool: 'gui_plan', version: 1, tasks: planTasks.map(task => ({ ...task, status: task.status === 'in_progress' ? 'completed' : task.status })),
      explanation: 'Offline P2 visual fixture.', revision: 1, updatedAt: 5, turnId: 'global-motion-p2-turn-' + key,
    }, timestamp: 5 },
    { role: 'assistant', content: [{ type: 'toolCall', id: readId, name: 'read', arguments: { path: 'fixture.txt' } }], stopReason: 'toolUse', timestamp: 6 },
    { role: 'toolResult', toolCallId: readId, toolName: 'read', content: [{ type: 'text', text: toolText }], timestamp: 7 },
    { role: 'assistant', content: [{ type: 'text', text: `A final stable neighboring response completes temporary history ${title}.` }], stopReason: 'stop', timestamp: 8 },
  ];
}
const sessions = new Map();
function storeSession(id, file, key, title, timestamp) {
  const messages = fixtureMessages(key, title);
  const entries = messages.map((message, index) => ({ type: 'message', id: `${key}-entry-${index + 1}`,
    parentId: index ? `${key}-entry-${index}` : null, timestamp: index + 1, message }));
  const header = { type: 'session', version: 3, id, cwd, timestamp };
  if (!fs.existsSync(file)) fs.writeFileSync(file, [header, ...entries].map(item => JSON.stringify(item)).join('\n') + '\n');
  sessions.set(id, { id, file, messages, entries, header });
}
const firstSession = { id: sessionId, file: sessionFileFor(sessionId, 0), key: 'fixture-a', title: 'fixture A', timestamp: '2026-11-20T00:00:00.000Z' };
const secondId = sessionIdFor(cwd + '|second');
const secondSession = { id: secondId, file: sessionFileFor(secondId, 1), key: 'fixture-b', title: 'fixture B', timestamp: '2026-11-20T00:00:01.000Z' };
storeSession(firstSession.id, firstSession.file, firstSession.key, firstSession.title, firstSession.timestamp);
storeSession(secondSession.id, secondSession.file, secondSession.key, secondSession.title, secondSession.timestamp);
let activeSession = sessions.get(sessionId);
// The real Runtime resumes the selected native file at process launch. Using
// the default fixture ID here would fail the existing tool-guard handshake.
const resumeIndex = process.argv.indexOf('--session');
const resumeFile = resumeIndex >= 0 ? process.argv[resumeIndex + 1] : null;
if (resumeFile && fs.existsSync(resumeFile)) {
  const records = fs.readFileSync(resumeFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const header = records[0];
  const entries = records.slice(1).filter(record => record.type === 'message');
  activeSession = { id: header.id, file: resumeFile, entries, messages: entries.map(entry => entry.message), header };
  sessions.set(header.id, activeSession);
}

const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
let streaming = false;
let promptMessage = null;
let thinkingText = '';
const response = (command, data = {}) => emit({ type: 'response', id: command.id, command: command.type, success: true, data });

const trace = (type, extra = {}) => {
  if (process.env.SYSTEM_PI_TRACE) fs.appendFileSync(process.env.SYSTEM_PI_TRACE, JSON.stringify({ type, ...extra }) + '\n');
};
const hooks = new Map();
const guardContext = { cwd, sessionManager: { getSessionId: () => activeSession.id } };
const guardPath = process.argv.find((value, index) => process.argv[index - 1] === '--extension'
  && /[\\/]pi-gui-tool-guard[\\/]index\.js$/u.test(value));
const ready = guardPath ? import(require('node:url').pathToFileURL(guardPath).href).then(({ installToolGuard, toolTransport }) => {
  const connection = { url: process.env.PI_GUI_TOOL_URL, token: process.env.PI_GUI_TOOL_TOKEN };
  installToolGuard({ on: (type, hook) => hooks.set(type, hook), getAllTools: () => [] }, {
    ...connection, post: async (action, body, options) => {
      try {
        const result = await toolTransport(connection, action, body, options);
        if (action === 'hello') trace('guard_ready', { resumed: Boolean(resumeFile) });
        return result;
      } catch (error) {
        trace('guard_failed', { action, code: error.code || 'unknown' }); throw error;
      }
    },
  });
  hooks.get('session_start')({}, guardContext);
}) : Promise.resolve().then(() => trace('guard_not_installed'));

function settlePrompt(stopReason = 'aborted') {
  if (!streaming) return;
  streaming = false;
  const message = { role: 'assistant', content: [{ type: 'thinking', thinking: thinkingText }], stopReason, timestamp: Date.now() };
  const entry = { type: 'message', id: 'global-motion-p2-assistant-' + Date.now(), parentId: activeSession.entries.at(-1)?.id || null, timestamp: Date.now(), message };
  activeSession.entries.push(entry); activeSession.messages.push(message);
  fs.appendFileSync(activeSession.file, JSON.stringify(entry) + '\n');
  emit({ type: 'message_end', message });
  emit({ type: 'agent_settled', aborted: stopReason === 'aborted' });
  promptMessage = null;
}

require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  await ready;
  let command;
  try { command = JSON.parse(line); } catch { return; }
  if (command.type === 'prompt') {
    trace('prompt_started');
    streaming = true;
    thinkingText = 'Offline fixture thinking state';
    const userMessage = { role: 'user', content: [{ type: 'text', text: String(command.message || '') }], timestamp: Date.now() };
    const userEntry = { type: 'message', id: 'global-motion-p2-user-' + Date.now(), parentId: activeSession.entries.at(-1)?.id || null, timestamp: Date.now(), message: userMessage };
    activeSession.entries.push(userEntry); activeSession.messages.push(userMessage);
    fs.appendFileSync(activeSession.file, JSON.stringify(userEntry) + '\n');
    promptMessage = { role: 'assistant', content: [{ type: 'thinking', thinking: thinkingText }], timestamp: Date.now() };
    response(command, { disposition: 'started' });
    emit({ type: 'agent_start' });
    emit({ type: 'message_start', message: userMessage });
    emit({ type: 'message_end', message: userMessage });
    // A live plan uses the same narrow tool event/result contract as the
    // bundled gui_plan extension; a recovered history plan may be superseded
    // when the new turn is admitted.
    const livePlanId = 'global-motion-p2-live-plan';
    emit({ type: 'tool_execution_start', toolCallId: livePlanId, toolName: 'gui_plan', args: { tasks: planTasks, explanation: 'Offline live plan fixture.' } });
    emit({ type: 'tool_execution_end', toolCallId: livePlanId, toolName: 'gui_plan', isError: false, result: {
      content: [{ type: 'text', text: 'Offline plan.' }], details: { tool: 'gui_plan', version: 1, tasks: planTasks,
        explanation: 'Offline live plan fixture.', revision: 1, updatedAt: Date.now(), turnId: 'global-motion-p2-live' },
    } });
    emit({ type: 'message_start', message: promptMessage });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: thinkingText } });
    return;
  }
  if (command.type === 'abort') {
    response(command, {});
    settlePrompt('aborted');
    return;
  }
  if (command.type === 'new_session') {
    const id = sessionIdFor(cwd + '|global-motion-p2-new|' + Date.now());
    const file = sessionFileFor(id, 2);
    const key = 'fixture-new-' + id.slice(0, 8);
    const message = { role: 'user', content: [{ type: 'text', text: '中文 新增会话的离线搜索夹具。' }], timestamp: Date.now() };
    const session = { id, file, messages: [message], entries: [{ type: 'message', id: key + '-entry-1', parentId: null,
      timestamp: Date.now(), message }], header: { type: 'session', version: 3, id, cwd, timestamp: new Date().toISOString() } };
    fs.writeFileSync(file, [session.header, ...session.entries].map(item => JSON.stringify(item)).join('\n') + '\n');
    sessions.set(id, session); activeSession = session;
    hooks.get('session_start')?.({}, guardContext);
    response(command, { sessionId: id, sessionFile: file, model: { provider: 'fixture', id: 'offline', name: 'Offline fixture' } });
    return;
  }
  if (command.type === 'switch_session') {
    const wanted = [...sessions.values()].find(item => item.file === command.sessionPath);
    if (!wanted) { emit({ type: 'response', id: command.id, command: command.type, success: false, data: { error: 'fixture_session_missing' } }); return; }
    activeSession = wanted;
    hooks.get('session_start')?.({}, guardContext);
    response(command, { sessionId: wanted.id, sessionFile: wanted.file, model: { provider: 'fixture', id: 'offline', name: 'Offline fixture' } });
    return;
  }
  const data = command.type === 'get_state'
    ? { sessionId: activeSession.id, sessionFile: activeSession.file, model: { provider: 'fixture', id: 'offline', name: 'Offline fixture', input: ['text', 'image'], reasoning: false },
      isStreaming: streaming, isCompacting: false, pendingMessageCount: 0, messageCount: activeSession.entries.length }
    : command.type === 'get_messages'
      ? { messages: activeSession.messages }
      : command.type === 'get_entries'
        ? { entries: activeSession.entries, leafId: activeSession.entries.at(-1)?.id || null }
        : command.type === 'get_tree'
          ? { tree: [] }
          : command.type === 'get_available_models'
              ? { models: [
              { provider: 'fixture', id: 'offline', name: 'Offline fixture', input: ['text', 'image'], reasoning: false },
              { provider: 'fixture', id: 'offline-zh', name: '离线中文测试模型', input: ['text', 'image'], reasoning: false },
            ] }
            : command.type === 'get_commands'
              ? { commands: [] }
              : {};
  response(command, data);
});

process.stdin.on('end', () => settlePrompt('aborted'));
