'use strict';
// A real local child with no network or provider dependency. Only the published
// headless events are simulated. Output errors are deliberately not user text.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
// Native provider discovery does not send a prompt or enter the restricted
// review protocol below.
if (args.length === 1 && args[0] === '--version') {
  console.log('2.1.142 (Claude Code)');
  process.exit(0);
}
if (args.join(' ') === 'auth status --json') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }));
  process.exit(0);
}
const model = args[args.indexOf('--model') + 1];
const id = process.env.GEMINI_CLI_HOME ? 'gemini' : process.env.CLAUDE_CONFIG_DIR ? 'claude' : 'opencode';
const expectedKey = { gemini: 'GEMINI_API_KEY', claude: 'ANTHROPIC_API_KEY', opencode: 'OPENAI_API_KEY' }[id];
const key = 'offline-' + id;
assert.equal(process.env[expectedKey], key);
assert.deepEqual(Object.keys(process.env).filter(name => name.endsWith('_API_KEY')), [expectedKey]);
assert.equal(process.env.PI_GUI_TOKEN, undefined);
assert.equal(process.env.NODE_OPTIONS, undefined);
assert.equal(process.env.HOME, process.env.USERPROFILE);
assert.notEqual(process.cwd(), process.env.HOME);
assert.deepEqual(fs.readdirSync('.'), []);
assert(!args.includes('auto_edit') && !args.includes('acceptEdits'));
const send = frame => console.log(JSON.stringify(frame));
const session_id = 'native-session';
if (id === 'gemini') {
  assert.deepEqual(JSON.parse(fs.readFileSync(require('node:path').join(process.env.GEMINI_CLI_HOME, '.gemini/settings.json'))).tools.core, []);
  assert.match(fs.readFileSync(args[args.indexOf('--policy') + 1], 'utf8'), /decision = "deny"/);
} else if (id === 'claude') {
  assert(args.includes('--bare') && args.includes('--tools') && args[args.indexOf('--tools') + 1] === '');
} else {
  assert(args.includes('--pure') && args.includes('json'));
  assert.equal(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).permission['*'], 'deny');
}
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.once('end', () => {
  assert(prompt.trim() && !args.includes(prompt));
  if (prompt === 'no-receipt') return;
  if (id === 'gemini') {
    send({ type: 'init', session_id, model });
    send({ type: 'message', role: 'user', content: prompt });
  } else if (id === 'claude') {
    send({ type: 'system', subtype: 'init', session_id, model, tools: [] });
  } else send({ type: 'step_start', sessionID: session_id, part: { type: 'step-start' } });
  if (prompt === 'cancel') return void setInterval(() => {}, 5000);
  if (prompt === 'failure') send({ type: 'error', severity: 'error', message: 'PRIVATE' });
  if (prompt === 'failure') return send({ type: 'result', status: 'error', error: 'PRIVATE' });
  if (prompt === 'tool') return send({ type: 'tool_use', parameters: { content: 'PRIVATE' } });
  const answer = prompt.startsWith('独立核对一条主张。')
    ? JSON.stringify({ verdict: 'supports', claim: 'Selected evidence received', quote: 'Example 0' })
    : id + ' 你好🌿\n' + (prompt.includes('Conversation history') ? 'with history' : 'done');
  if (id === 'gemini') {
    for (const content of [answer.slice(0, 3), answer.slice(3)]) send({ type: 'message', role: 'assistant', content, delta: true });
    send({ type: 'result', status: 'success' });
  } else if (id === 'claude') {
    send({ type: 'assistant', session_id, message: { model, content: [{ type: 'thinking', thinking: 'PRIVATE' }, { type: 'text', text: answer }] } });
    send({ type: 'result', subtype: 'success', session_id, is_error: false, result: answer });
  } else {
    send({ type: 'text', sessionID: session_id, part: { type: 'text', text: answer } });
    send({ type: 'step_finish', sessionID: session_id, part: { type: 'step-finish', reason: 'stop' } });
  }
});
