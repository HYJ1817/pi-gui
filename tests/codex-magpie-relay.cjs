'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openMagpie } = require('../server/agents/codex-magpie.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');
const { relayBody, relayHistory } = require('../lib/agent-magpie-wire.js');

test('budget and relay use complete native exchanges and the same rejection classification', () => {
  const user = { role: 'user', text: 'a\n"问"' };
  const answer = { role: 'assistant', text: '答' };
  const messages = [user, answer, answer];
  const model = MAGPIE_MODELS[0];
  const history = relayHistory([{ status: 'completed', messages },
    { status: 'failed', messages: [user] }, { status: 'interrupted', messages }]);
  assert.equal(relayBody(model, history, 'next'), JSON.stringify({ model, input: [
    { role: 'user', content: user.text }, { role: 'assistant', content: '答' },
    { role: 'assistant', content: '答' }, { role: 'user', content: 'next' },
  ], stream: true, store: false }));
  for (const turn of [{ status: 'completed', messages: [user] }, { status: 'running', messages },
    { status: 'interrupted', messages: [answer] }, { status: 'failed', messages: [user, user] }]) {
    assert.throws(() => relayHistory([turn]), { code: 'history_mismatch', acceptance: 'not_sent' });
  }
});

test('local relay forwards only completed history and the admitted input once', async t => {
  const model = MAGPIE_MODELS[0];
  const post = globalThis.fetch;
  const calls = [];
  const reply = { type: 'response.completed', response: { model, status: 'completed',
    output: [{ type: 'reasoning', text: 'private' }, { type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'approved answer' }] }] } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), headers: options.headers, redirect: options.redirect });
    return new Response('data: ' + JSON.stringify(reply) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const relay = await openMagpie(() => true);
  t.after(() => relay.close());
  const base = JSON.parse(relay.args.find(a => a.includes('.base_url=')).split('=')[1]);
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const send = (text, token = relay.env.PI_GUI_LOCAL_REVIEW) => post(base + '/responses', {
    method: 'POST', headers: { authorization: 'Bearer ' + token },
    body: JSON.stringify({ model, instructions: 'private', tools: [{ name: 'private' }],
      input: [{ role: 'developer', content: 'private' }, { role: 'user', content: [{ type: 'input_text', text }] }] }),
  });
  relay.restore(['completed', 'failed', 'interrupted'].map(status => ({ status,
    messages: [{ role: 'user', text: status }, { role: 'assistant', text: 'reply-' + status }] })));
  relay.admit(model, 'new question');
  assert.equal((await send('new question', 'another')).status, 400);
  assert.equal((await send('wrong question')).status, 400);
  assert.deepEqual(calls, []);
  const result = await send('new question');
  assert.equal(result.status, 200);
  const text = await result.text();
  assert.match(text, /approved answer/);
  assert.doesNotMatch(text, /private/);
  assert.equal((await send('new question')).status, 400);
  assert.deepEqual(calls, [{ url: 'http://127.0.0.1:3425/v1/responses', redirect: 'error',
    headers: { 'content-type': 'application/json' }, body: { model, stream: true, store: false, input: [
      { role: 'user', content: 'completed' }, { role: 'assistant', content: 'reply-completed' },
      { role: 'user', content: 'new question' },
    ] } }]);
});
