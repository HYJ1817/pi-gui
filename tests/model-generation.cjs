// Pi 1.12.0: queue_update precedes both the queued RPC response and, on
// delivery, message_start. There is no RPC ID on the native user message.
const assert = require('node:assert/strict');

async function verifySteeringGeneration() {
  const { createModelGeneration } = await import('../server/model-generation.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const user = { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'same' }], timestamp: 1 } };
  const answer = (stopReason = 'stop') => ({ type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason } });
  const queue = (s = 0, f = 0) => ({ type: 'queue_update', steering: Array(s).fill('same'), followUp: Array(f).fill('same') });
  const receipt = (command, id, disposition = 'queued') => ({ type: 'response', command, id, success: true, data: { disposition } });
  const settled = { type: 'agent_settled', aborted: false };
  function run() {
    const generation = createModelGeneration();
    const send = (type, id) => generation.noteCommandAccepted({ type, id, message: 'same' });
    const emit = event => projectRuntimeEvent(generation.observe({ bridgeRun: 1, ...event }));
    send('prompt', 'root');
    emit(receipt('prompt', 'root', 'started'));
    emit({ type: 'agent_start' }); emit(user); emit(answer());
    generation.revokeReplay(); // Registry admission
    return { generation, send, emit };
  }
  let checks = 0;
  for (const command of ['steer', 'follow_up']) {
    const { generation, send, emit } = run();
    send(command, 'server-id');
    assert.deepEqual(emit(command === 'steer' ? queue(1) : queue(0, 1)), { type: 'queue_update', count: 1, bridgeRun: 1 });
    emit(receipt(command, 'server-id'));
    const { sanitizeModelEvent } = await import('../server/provider-auth-sdk.js');
    generation.observe(sanitizeModelEvent({ type: 'bridge_stderr', bridgeRun: 1, text: 'fixture diagnostic' }, null));
    // session-runtime.request() sanitizes private read replies with no bridgeRun.
    generation.observe({ type: 'response', command: 'get_state', success: true, data: { isStreaming: true } });
    assert.equal(emit({ type: 'extension_ui_request', method: 'confirm', id: 'dialog' }).generationRequestId, undefined);
    emit(queue());
    assert.equal(emit(user).generationRequestId, undefined);
    emit(answer()); emit({ type: 'agent_end', messages: [], willRetry: false });
    const terminal = emit(settled);
    assert.deepEqual(terminal.generationResult, { requestId: 'root', outcome: 'success', hasVisibleOutput: true }, command);
    assert.equal(terminal.generationRequestId, 'root');
    assert.equal(emit(settled).generationResult, undefined);
    assert.throws(() => generation.guardCommand({ type: 'prompt', __fallbackOwner: 'root' }), { code: 'stale_runtime' });
    checks++;
  }
  {
    const { send, emit } = run();
    send('follow_up', 'a'); send('steer', 'b');
    emit(queue(0, 1)); emit(queue(1, 1));
    emit(receipt('steer', 'b')); emit(receipt('follow_up', 'a'));
    emit(queue(0, 1)); emit(user); emit(answer());
    emit(queue()); emit(user); emit(answer());
    assert.equal(emit(settled).generationResult?.requestId, 'root');
    checks++;
  }
  for (const mode of ['missing', 'wrong-id', 'wrong-command', 'rejected', 'no-update', 'not-drained', 'missing-user',
    'old-answer', 'aborted', 'stopped', 'parse-error', 'bridge', 'new-session', 'next-prompt', 'wrong-queue',
    'missing-aborted', 'failed', 'unknown', 'partial', 'duplicate-id', 'changed-bridge', 'invalid-snapshot',
    'retry-no-answer', 'incomplete-tool', 'invalid-start', 'stale-receipt', 'shutdown']) {
    const { send, emit } = run();
    send('steer', 's');
    if (mode === 'duplicate-id') send('steer', 's');
    if (mode === 'invalid-snapshot') emit({ ...queue(), steering: [null] });
    else if (mode !== 'no-update') emit(mode === 'wrong-queue' ? queue(0, 1) : queue(1));
    if (mode !== 'missing') emit({ ...receipt(mode === 'wrong-command' ? 'follow_up' : 'steer',
      mode === 'wrong-id' ? 'other' : 's', mode === 'handled' ? 'handled' : 'queued'), success: mode !== 'rejected' });
    if (mode === 'stale-receipt') emit(receipt('steer', 's'));
    if (mode === 'shutdown') emit({ type: 'stop_state', state: 'stopping', pending: true, stopOrigin: 'shutdown' });
    if (mode === 'stopped') emit({ type: 'stop_state', state: 'stopping', pending: true });
    if (mode === 'bridge') emit({ type: 'bridge_status', state: 'exited' });
    if (mode === 'parse-error') emit({ type: 'bridge_parse_error' });
    if (mode === 'new-session') send('new_session', 'new');
    if (mode === 'next-prompt') send('prompt', 'next');
    if (mode === 'partial') {
      send('steer', 's2'); emit(queue(2)); emit(receipt('steer', 's2')); emit(queue(1));
    } else if (!['not-drained', 'no-update'].includes(mode)) emit(queue());
    if (mode === 'invalid-start') emit({ type: 'message_start', message: { role: 'user' } });
    else if (mode !== 'missing-user') emit(user);
    if (mode !== 'old-answer') emit(answer(mode === 'failed' ? 'error' : mode === 'unknown' ? 'pending' : 'stop'));
    if (mode === 'changed-bridge') emit({ ...answer(), bridgeRun: 2 });
    if (mode === 'retry-no-answer') emit({ type: 'agent_start' });
    if (mode === 'incomplete-tool') emit(answer('toolUse'));
    const terminal = emit(mode === 'missing-aborted' ? { type: 'agent_settled' } : { ...settled, aborted: mode === 'aborted' });
    assert.notEqual(terminal.generationResult?.outcome, 'success', mode);
    assert.ok(!terminal.generationRequestId || terminal.generationResult, mode + ' must not expose a bare settlement ID');
    checks++;
  }
  {
    const { send, emit } = run();
    send('steer', 'handled');
    const handled = emit({ ...receipt('steer', 'handled', 'handled') });
    assert.equal(handled.generationRequestId, undefined);
    const terminal = emit(settled);
    assert.deepEqual(terminal.generationResult, { requestId: 'root', outcome: 'success', hasVisibleOutput: true });
    checks++;
  }
  {
    const { send, emit } = run();
    send('follow_up', 'rejected');
    emit({ ...receipt('follow_up', 'rejected'), success: false });
    const terminal = emit(settled);
    assert.deepEqual(terminal.generationResult, { requestId: 'root', outcome: 'success', hasVisibleOutput: true });
    checks++;
  }
  return checks;
}

module.exports = verifySteeringGeneration;
if (require.main === module) verifySteeringGeneration().then(count => console.log('Steering generation checks passed:', count));
