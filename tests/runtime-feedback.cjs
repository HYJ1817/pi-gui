/* Offline renderer regression. Use the production generation owner and SSE
 * projection so a successful command acknowledgement cannot stand in for a
 * settled assistant response. No Pi, persistent history or network. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));
const model = id => ({ provider: 'fixture', id, name: id, reasoning: true });
const owner = (id, generation = 'one') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo',
  workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id,
  runtimeGeneration: generation, sessionId: 's-' + id });
const item = (id, generation, revision = 1) => ({ conversationId: id, workspace: { projectId: 'project', branch: id },
  owner: owner(id, generation), lifecycle: 'ready', activity: 'idle', revision, kind: 'project' });

(async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'),
    { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  const { window } = dom;
  Object.assign(global, { window, document: window.document, localStorage: window.localStorage, CustomEvent: window.CustomEvent });
  const writes = [];
  global.fetch = async (_url, options = {}) => {
    if (options.body) writes.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, items: [] }) };
  };
  const { runtimeStore: store, observeRuntimeFrame, seedRuntimeSnapshot, setRuntimeTransport } = await import('../public/runtime-state.js');
  const { createRuntimeConversation } = await import('../public/runtime-conversation.js');
  const { createRuntimeModels } = await import('../public/runtime-models.js');
  const { createModelGeneration } = await import('../server/model-generation.js');
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const { setUiLanguage } = await import('../public/ui-language.js');
  const { stopThinkingDotsCycle } = await import('../public/thinking-dots.js');
  const host = document.querySelector('#runtimeView');
  host.hidden = false;
  const native = { A: { model: model('Alpha'), thinkingLevel: 'low' }, B: { model: model('Beta'), thinkingLevel: 'off' } };
  const calls = [];
  let view, heldState, fail = false, checks = 0;
  const failures = [];
  const check = (label, value) => {
    checks++;
    if (!value) { failures.push(label); console.error('FAIL', label); }
    else console.log('  ok', label);
  };
  const models = createRuntimeModels({
    isActive: id => view?.activeConversationId === id,
    onChange: id => { if (view?.conversationId === id) view.draw(); },
    async request({ action, owner, command }) {
      calls.push({ action, owner, command });
      if (action === 'command') return { ok: true };
      if (command.type === 'get_state' && heldState) {
        const flight = heldState;
        heldState = null;
        return flight.promise;
      }
      if (fail) return { ok: false, error: 'private error' };
      if (command.type === 'get_state') return { ok: true, data: structuredClone(native[owner.conversationId]) };
      if (command.type === 'get_available_models') return { ok: true, data: { models: [model('Alpha'), model('Beta')] } };
      assert.equal(command.type, 'get_available_thinking_levels');
      return { ok: true, data: { levels: ['off', 'low', 'high'] } };
    },
  });
  const show = id => view.show(id, { automaticHistory: false, autoResume: false });
  const emit = (id, event, extra = {}) => observeRuntimeFrame({ type: 'runtime_event', owner: store.get(id).owner,
    eventSequence: store.get(id).cursor + 1, event: projectRuntimeEvent(event), ...extra });
  const response = (id, command = 'set_model', success = true, requestId = 'other-window', extra) =>
    emit(id, { type: 'response', command, success, id: requestId }, extra);
  const chip = () => host.querySelector('.rtc-model-trigger');
  const confirmed = (name, level) => chip().querySelector('.model-chip-text').textContent === name
    && chip().querySelector('.model-chip-badge').textContent === level && !chip().disabled
    && !host.querySelector('.rtc-model-notice').textContent;
  const output = () => host.querySelector('.rtc-output');
  const notices = () => output().querySelectorAll('.turn-outcome[data-state="empty"]');
  const textPart = text => ({ type: 'text', text });
  const wire = (id, requestId) => {
    const generation = createModelGeneration();
    const send = event => emit(id, generation.observe(event));
    generation.noteCommandAccepted({ type: 'prompt', id: requestId, message: '你好' });
    send({ type: 'response', id: requestId, command: 'prompt', success: true, data: { disposition: 'started' } });
    send({ type: 'agent_start' });
    send({ type: 'message_start', message: { role: 'user', content: '你好' } });
    send({ type: 'message_end', message: { role: 'user', content: '你好' } });
    return {
      send,
      assistant(content, stopReason = 'stop', deltas = []) {
        send({ type: 'message_start', message: { role: 'assistant', content: [], stopReason: 'pending' } });
        let text = '';
        for (const delta of deltas) {
          text += delta;
          const partial = { role: 'assistant', content: [textPart(text)] };
          send({ type: 'message_update', message: partial, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta, partial } });
        }
        send({ type: 'message_end', message: { role: 'assistant', content, stopReason } });
      },
      settle(aborted = false, extra = {}) {
        const terminal = generation.observe({ type: 'agent_settled', aborted });
        emit(id, { ...terminal, ...extra });
        return terminal;
      },
    };
  };
  try {
    seedRuntimeSnapshot({ backendInstance: 'backend', items: [item('A'), item('B')] });
    view = createRuntimeConversation({ host, models });
    show('A'); await tick();
    assert.ok(confirmed('Alpha', 'low'), 'initial authoritative read');
    const previous = models.captureSendIntent('A');
    assert.ok(await previous.confirm(owner('A')));
    let start = calls.length;
    native.A = { model: model('Gamma'), thinkingLevel: 'high' };
    response('A'); response('A', 'set_thinking_level');
    check('a remote mutation immediately disarms the old send confirmation', !previous.current(owner('A')));
    await tick();
    check('another window updates the active chip and level without reload', confirmed('Gamma', 'high'));
    check('a burst joins one state + levels read and reuses the catalog', calls.slice(start).map(c => c.command.type).sort().join() === 'get_available_thinking_levels,get_state');
    start = calls.length;
    response('A', 'get_state'); response('A', 'get_available_thinking_levels'); response('A', 'set_model', false);
    response('A', 'set_model', true, 'late', { eventSequence: 1 });
    response('A', 'set_model', true, 'old', { owner: owner('A', 'expired') });
    await tick();
    check('read echoes, failed writes and rejected owner/sequence events do not loop', calls.length === start);
    show('B'); await tick(); start = calls.length;
    native.A = { model: model('Delta'), thinkingLevel: 'low' };
    response('A', 'cycle_model'); await tick();
    check('inactive A stays stale without waking it or changing B', calls.length === start && confirmed('Beta', '') && models.get('A').readStatus === 'stale');
    show('A'); await tick();
    check('revisiting A refreshes the same owner once', confirmed('Delta', 'low') && calls.length === start + 2);

    const old = heldState = Promise.withResolvers();
    const read = models.refresh('A');
    native.A = { model: model('Epsilon'), thinkingLevel: 'high' };
    response('A', 'cycle_thinking_level'); await tick();
    old.resolve({ ok: true, data: { model: model('Old'), thinkingLevel: 'off' } });
    const oldAccepted = await read; await tick();
    check('a read started before the external receipt cannot confirm stale data', !oldAccepted && confirmed('Epsilon', 'high'));

    const write = models.setModel('A', { providerId: 'fixture', modelId: 'Local' });
    const own = calls.at(-1).command;
    start = calls.length;
    response('A'); await tick();
    check('remote receipt cannot bypass the local write barrier', calls.length === start && models.get('A').pending);
    native.A = { model: model('Local'), thinkingLevel: 'low' };
    response('A', own.type, true, own.id);
    const written = await write; await tick();
    check('local acknowledgement consumes prior invalidation in its own paired read', written && confirmed('Local', 'low') && calls.length === start + 2);

    const interrupted = heldState = Promise.withResolvers();
    const unreliable = models.refresh('A');
    setRuntimeTransport({ online: false }); start = calls.length;
    response('A', 'cycle_model'); setRuntimeTransport({ online: true, recovering: true });
    interrupted.resolve({ ok: true, data: { model: model('Disconnected'), thinkingLevel: 'off' } });
    const acceptedOffline = await unreliable; await tick();
    check('no authoritative read or adoption during disconnect and recovery', !acceptedOffline && calls.length === start && models.get('A').model.id !== 'Disconnected');
    native.A = { model: model('Reconnected'), thinkingLevel: 'high' };
    setRuntimeTransport({ online: true, recovering: false }); await tick();
    check('authoritative reconnect refreshes only the active owner', confirmed('Reconnected', 'high') && calls.length === start + 2);
    fail = true; start = calls.length; response('A'); await tick();
    response('A', 'get_state'); emit('A', { type: 'agent_end' }); await tick();
    check('failed automatic read is visible and bounded without raw errors', calls.length === start + 2 && models.get('A').readStatus === 'error'
      && !host.querySelector('.rtc-model-notice').hidden && !host.textContent.includes('private error'));
    fail = false; response('A'); await tick();
    check('a later successful change recovers the chip', confirmed('Reconnected', 'high'));

    const initial = wire('A', 'first');
    initial.assistant(''); initial.send({ type: 'agent_end', messages: [] });
    check('message_end and agent_end alone do not announce an empty reply', notices().length === 0);
    const terminal = initial.settle();
    assert.equal(terminal.generationResult.hasVisibleOutput, false);
    check('a confirmed empty string produces one accessible terminal notice', notices().length === 1
      && notices()[0].querySelector('[role=status]')?.textContent.includes('模型未返回内容'));
    emit('A', terminal); view.draw();
    check('repeat settlement and redraw cannot duplicate the notice or synthesize assistant history', notices().length === 1
      && store.get('A').timeline.every(block => block.kind === 'user') && !output().querySelector('[data-role=assistant]'));
    show('B'); await tick();
    check('the notice is scoped to its conversation', notices().length === 0);
    const background = wire('A', 'background'); background.assistant([{ type: 'text', text: '' }]); background.settle();
    check('an empty reply in A does not appear over B', notices().length === 0);
    show('A'); await tick();
    check('the background result appears exactly once on return', notices().length === 2);
    setUiLanguage('en');
    check('the existing status line follows the UI language', notices().length === 2 && notices()[0].textContent.includes('no content'));
    setUiLanguage('zh-CN');
    for (const [name, content, reason, deltas] of [
      ['spaces', '   '], ['line-breaks', '\r\n\t'], ['full-width', '\u3000'],
      ['parts', [textPart(' '), textPart('\n'), textPart('\u3000')], 'length'],
      ['streamed', [textPart(' \n\u3000')], 'stop', [' ', '\n', '\u3000']],
      ['streamed-empty-end', [], 'stop', ['\t', '\n']],
    ]) {
      const count = notices().length;
      const turn = wire('A', name);
      const record = store.get('A'), input = record.timeline.at(-1), chars = record.timelineChars;
      turn.assistant(content, reason, deltas);
      check(name + ' waits for settlement', notices().length === count);
      const end = turn.settle();
      emit('A', end); view.draw();
      check(name + ' yields one notice and no blank assistant row', end.generationResult.hasVisibleOutput === false
        && notices().length === count + 1 && notices()[count].querySelector('[role=status]')?.textContent.includes('模型未返回内容')
        && record.timeline.at(-1) === input && record.timelineChars === chars
        && (!deltas || record.text.endsWith(deltas.join(''))));
    }
    const before = notices().length;
    for (const [name, content, reason, cancelled, overrides] of [
      ['text', 'visible', 'stop'], ['thinking', [{ type: 'thinking', thinking: 'analysis' }], 'stop'],
      ['tool only', [{ type: 'toolCall', id: 'call', name: 'read' }], 'toolUse'], ['empty tool message', [], 'toolUse'],
      ['cancelled', '', 'stop', true], ['aborted', [], 'aborted'], ['failed', [], 'error'],
      ['unknown outcome', [], 'pending'], ['incomplete projection', [null], 'stop'], ['missing result', [], 'stop', false, { generationResult: null }],
      ['different prompt', [], 'stop', false, { generationRequestId: 'older' }],
      ['blank stopped', ' \t', 'stop', true], ['blank failed', [textPart('\n')], 'error'],
      ['blank with thinking', [textPart(' '), { type: 'thinking', thinking: 'analysis' }], 'stop'],
      ['blank with tool', [textPart(' '), { type: 'toolCall', id: 'read-1', name: 'read', arguments: {} }], 'stop'],
      ['blank with unknown part', [textPart('\n'), null], 'stop'],
    ]) {
      const turn = wire('A', 'test-' + name.replaceAll(' ', '-'));
      turn.assistant(content, reason); turn.settle(cancelled, overrides);
      check(name + ' does not claim a successful empty reply', notices().length === before);
    }
    for (const [name, content, expected, deltas] of [
      ['indented string', '  answer  \n', '  answer  \n'],
      ['mixed parts', [textPart(' '), textPart('  正文'), textPart('\u3000')], ' \n  正文\n\u3000'],
      ['streamed text', [textPart('  ok\n')], '  ok\n', [' ', ' ok', '\n']],
      ['blank after text', [textPart('\u3000')], '  earlier\n', ['  earlier', '\n']],
    ]) {
      const turn = wire('A', name.replaceAll(' ', '-'));
      turn.assistant(content, 'stop', deltas);
      const end = turn.settle();
      check(name + ' keeps its original spacing and suppresses empty feedback', end.generationResult.hasVisibleOutput === true
        && notices().length === before && store.get('A').timeline.at(-1).text === expected);
    }
    const tools = wire('A', 'tool-and-text');
    tools.assistant([textPart('  before  '), { type: 'toolCall', id: 'read-2', name: 'read', arguments: {} }], 'toolUse');
    tools.send({ type: 'tool_execution_start', toolCallId: 'read-2', toolName: 'read' });
    tools.send({ type: 'tool_execution_end', toolCallId: 'read-2', toolName: 'read', isError: false });
    tools.assistant([textPart('\n')]); tools.settle();
    const tail = store.get('A').timeline.slice(-3);
    check('a blank final message cannot discard preceding text or tool activity', notices().length === before
      && tail[0].text === '  before  ' && tail[1].tools?.[0].id === 'read-2' && tail[2].text === '\n');
    const mixed = wire('A', 'mixed');
    mixed.assistant([]); mixed.send({ type: 'agent_end', willRetry: true });
    mixed.send({ type: 'agent_start' }); mixed.assistant([{ type: 'text', text: 'done' }]); mixed.settle();
    check('intermediate empty response followed by real output remains silent', notices().length === before);
    check('feedback never dispatches a prompt or edits history', !writes.some(w => ['prompt', 'steer', 'follow_up'].includes(w.command?.type) || w.action === 'message-edit')
      && calls.every(c => c.action === 'read' || c.command.id === own.id));
  } finally {
    view?.dispose(); models.dispose(); stopThinkingDotsCycle(); window.close();
  }
  console.log('Runtime feedback: ' + (checks - failures.length) + '/' + checks);
  assert.deepEqual(failures, []);
})().catch(error => { console.error(error); process.exitCode = 1; });
