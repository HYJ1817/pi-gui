'use strict';
// Public Pi 1.12 docs/rpc-commands.md and docs/json.md. No provider or SDK.
const fs = require('node:fs'), path = require('node:path');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const [mode, ...args] = process.argv.slice(2);
const home = process.env.PI_CODING_AGENT_DIR;
const sessionId = randomUUID(), messages = [];
const model = { provider: 'fixture', id: 'reader', name: 'Reader', headers: { private: 'not projected' } };
let selected, retry = true, compact = true, running = false;
const send = frame => process.stdout.write(JSON.stringify(frame) + '\n');
const write = (name, text) => fs.appendFileSync(path.join(home, name), text + '\n');
write('launch', JSON.stringify({ args, keys: Object.keys(process.env), cwd: process.cwd(), home: process.env.HOME }));
function settle(aborted) {
  const msg = { role: 'assistant', provider: model.provider, model: model.id,
    content: [{ type: 'thinking', thinking: 'hidden reasoning' }, { type: 'text', text: aborted ? '' : '核查 ' + messages.length }],
    stopReason: aborted ? 'aborted' : mode === 'error' ? 'error' : 'stop', timestamp: Date.now() };
  messages.push(msg);
  send({ type: 'message_end', message: msg });
  send({ type: 'turn_end', message: msg, toolResults: [] });
  send({ type: 'agent_end', messages: messages.slice(-2), willRetry: false });
  running = false;
  send({ type: 'agent_settled', aborted });
}
createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line);
  const { type, id } = command;
  write('calls', type);
  const reply = data => send({ type: 'response', command: type, id, success: true, data });
  switch (type) {
    case 'get_commands': return reply({ commands: mode === 'extension' ? [{ name: 'unexpected' }] : [] });
    case 'get_state': return reply({ sessionId: mode === 'switched' && messages.length ? 'other' : sessionId,
      model: selected, pendingMessageCount: 0, isStreaming: running, isCompacting: false,
      autoCompactionEnabled: compact, messageCount: messages.length });
    case 'set_auto_retry': retry = command.enabled; return reply();
    case 'set_auto_compaction': compact = command.enabled; return reply();
    case 'get_available_models': return reply({ models: [model] });
    case 'set_model':
      if (command.modelId !== model.id || command.provider !== model.provider) process.exit(4);
      selected = model;
      return reply(selected);
    case 'prompt': {
      if (running || retry || compact || !selected) process.exit(5);
      running = true;
      const message = { role: 'user', content: [{ type: 'text', text: command.message }], timestamp: Date.now() };
      messages.push(message);
      if (mode === 'disconnect') process.exit(0);
      if (mode !== 'early') reply({ disposition: 'started' });
      send({ type: 'agent_start' });
      send({ type: 'turn_start' });
      send({ type: 'message_end', message });
      if (mode === 'approval') return send({ type: 'extension_ui_request', method: 'confirm', id: 'private' });
      if (mode === 'tool') return send({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'never' });
      if (mode === 'hold') return;
      settle(false);
      if (mode === 'early') reply({ disposition: 'started' });
      return;
    }
    case 'get_messages': return reply({ messages: mode === 'wrong-history' ? messages.slice(1) : messages });
    case 'abort': reply(); if (running) settle(true); return;
    default: process.exit(6);
  }
});
