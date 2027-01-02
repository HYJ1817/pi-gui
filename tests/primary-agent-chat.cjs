'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPrimaryAgentChat, primaryAgentBindingKey } = require('../public/primary-agent-chat.js');

const selection = { agent: 'claude', model: 'shared', provider: 'claude', permission: 'isolated',
  reasoning: 'default', tools: [] };
const other = { ...selection, agent: 'gemini', provider: 'gemini' };
const nativeSelection = agent => ({ ...selection, agent, provider: agent, model: 'native/default',
  permission: 'full', tools: ['*'] });
const gate = () => Promise.withResolvers();
const tick = () => new Promise(resolve => setImmediate(resolve));
const plan = { proof: { digest: 'fixture' }, summary: 'Current branch, text only', contextText: 'Verified previous question and answer' };
function binding(id, current = () => true, runtimeId = 'runtime-' + id) {
  return { conversationId: id, owner: { sessionId: 'session-' + id, runtimeId, runtimeGeneration: 'one' },
    workspace: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch', cwd: 'fixture-project' },
    branchEpoch: 1, current };
}
function read(commandId, { text = 'answer', status = 'completed', cleanupPending = false, revision = 1,
  execution = selection, anchor = { nativeUserCount: 1 } } = {}) {
  return { id: 'transcript', revision, status: 'idle', commandId, cleanupPending, live: null,
    turns: Array.from({ length: revision }, (_, index) => index === revision - 1
      ? { prompt: 'question', text, status, execution, anchor, turnId: 'turn-' + commandId }
      : { prompt: 'earlier question', text: 'earlier answer', status: 'completed', execution, anchor,
        turnId: 'previous-turn-' + index }) };
}
function controller(t, options) {
  const api = createPrimaryAgentChat({ pollMs: 0, confirm: async () => true, ...options });
  t.after(() => api.dispose());
  return api;
}

test('selection is local, one confirmation contains the question, context and quota disclosure', async t => {
  const calls = [], confirmations = [], notices = [], b = binding('A');
  const api = controller(t, { confirm: async options => { confirmations.push(options); return true; },
    notify: (...args) => notices.push(args),
    invoke: async (method, params, captured) => {
      calls.push({ method, params, binding: captured });
      if (method === 'prepare') return plan;
      if (method === 'submit') return read(params.commandId);
      assert.fail(method);
    } });
  assert.equal(api.select(b, selection), true);
  assert.equal(calls.length, 0);
  const selected = api.snapshot(b);
  assert.equal(selected.busy, false);
  assert.equal(selected.running, false);
  assert.equal(selected.stopping, false);
  assert.equal(selected.cleanupPending, false);
  assert.deepEqual(selected.turns, []);
  assert.equal(selected.live, null);
  selected.selection.model = 'tampered';
  assert.equal(api.snapshot(b).selection.model, 'shared');
  const draft = { text: 'question', revision: 7, attachments: [] };
  const result = await api.submit({ binding: b, text: draft.text, attachments: draft.attachments, draftRevision: draft.revision });
  assert.equal(result.handled, true);
  assert.equal(result.accepted, true);
  assert.equal(result.completed, true);
  assert.equal(result.draftRevision, 7);
  assert.deepEqual(draft, { text: 'question', revision: 7, attachments: [] });
  assert.deepEqual(calls.map(call => call.method), ['prepare', 'submit']);
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].context, plan.contextText);
  assert(confirmations[0].details.some(row => row.text === 'question'));
  assert.match(confirmations[0].message, /额度|Quota/);
  assert.deepEqual(calls[1].params.proof, plan.proof);
  assert.equal(calls[1].params.confirm, true);
  assert.equal(calls[1].binding.owner.sessionId, b.owner.sessionId);
  assert.equal(api.snapshot(b).turns[0].text, 'answer');
  assert.equal(api.snapshot(b).busy, false);
  assert.equal(notices.length, 0);
});

for (const agent of ['codex', 'claude', 'gemini', 'opencode']) {
  test('native full-access send prepares and validates its receipt without a confirmation: ' + agent, async t => {
    const b = binding(agent), current = nativeSelection(agent), calls = [], states = [];
    const api = controller(t, { confirm: async () => assert.fail('full access was already authorized'),
      invoke: async (method, params) => {
        calls.push({ method, params });
        assert.deepEqual(params.selection, current);
        if (method === 'prepare') return plan;
        if (method === 'submit') return read(params.commandId, { execution: current });
        assert.fail(method);
      } });
    api.subscribe(state => states.push(state));
    api.select(b, current);
    const result = await api.submit({ binding: b, text: 'read and update this project', draftRevision: 3 });
    assert.equal(result.accepted, true);
    assert.equal(result.completed, true);
    assert.equal(result.draftRevision, 3);
    assert.deepEqual(calls.map(call => call.method), ['prepare', 'submit']);
    assert.deepEqual(calls[1].params.proof, plan.proof);
    assert.equal(calls[1].params.confirm, true);
    assert.equal(states.some(state => state.confirming), false);
    assert.deepEqual(api.snapshot(b).turns[0].execution, current);
  });
}

test('a native handoff reports omitted history without clipping or asking again', async t => {
  const b = binding('A'), current = nativeSelection('claude'), notices = [];
  const api = controller(t, { confirm: assert.fail, notify: text => notices.push(text),
    invoke: async (method, params) => {
      assert.equal(params.prompt, 'intact');
      if (method === 'prepare') return { ...plan, contextText: '', contextCounts: { omitted: 2 } };
      assert.equal(method, 'submit');
      return read(params.commandId, { execution: current });
    } });
  api.select(b, current);
  assert.equal((await api.submit({ binding: b, text: 'intact' })).completed, true);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /省略了 2|Omitted 2/);
});

test('full access cannot send without a prepare proof or after the selected route changes', async t => {
  const current = nativeSelection('claude'), b = binding('native-prepare'), prepared = gate(), calls = [];
  let response = {};
  const api = controller(t, { confirm: async () => assert.fail('no native modal'),
    invoke: async method => {
      calls.push(method);
      assert.equal(method, 'prepare');
      return response;
    } });
  api.select(b, current);
  const missing = await api.submit({ binding: b, text: 'retain my draft' });
  assert.equal(missing.accepted, false);
  assert.equal(missing.error, 'unavailable');
  response = prepared.promise;
  const pending = api.submit({ binding: b, text: 'retain my draft' });
  await tick();
  api.select(b, nativeSelection('gemini'));
  prepared.resolve(plan);
  const stale = await pending;
  assert.equal(stale.accepted, false);
  assert.equal(stale.error, 'stale_workspace');
  assert.deepEqual(calls, ['prepare', 'prepare']);
});

test('a mismatched full-access receipt stays unknown and never proves acceptance', async t => {
  const b = binding('native-receipt'), current = nativeSelection('opencode'), calls = [];
  const api = controller(t, { confirm: async () => assert.fail('no native modal'),
    invoke: async (method, params) => {
      calls.push(method);
      if (method === 'prepare') return plan;
      assert(['submit', 'read'].includes(method));
      return read('different-command', { execution: current });
    } });
  api.select(b, current);
  const result = await api.submit({ binding: b, text: 'question' });
  assert.equal(result.accepted, false);
  assert.equal(result.unknown, true);
  assert.equal(api.snapshot(b).unknown, true);
  assert.deepEqual(calls, ['prepare', 'submit', 'read']);
});

test('full-access attachments use one prepared message with all original file references, including attachment-only input', async t => {
  const b = binding('native-files'), current = nativeSelection('claude'), calls = [];
  const attachments = [{ id: 'image', kind: 'image', path: 'C:/fixture/image.png' },
    { id: 'document', kind: 'text', text: 'document body', path: 'C:/fixture/document.pdf' }];
  const message = 'document body\nC:/fixture/image.png\nC:/fixture/document.pdf';
  const api = controller(t, { confirm: async () => assert.fail('no native modal'),
    invoke: async (method, params) => {
      calls.push(method);
      assert.equal(params.prompt, message);
      return method === 'prepare' ? plan : read(params.commandId, { execution: current });
    } });
  api.select(b, current);
  assert.equal((await api.submit({ binding: b, text: '', attachments, message })).accepted, true);
  assert.deepEqual(calls, ['prepare', 'submit']);
});

test('full-access attachments cannot silently omit pending, failed, missing-path or unreferenced files', async t => {
  const b = binding('native-files-rejected'), current = nativeSelection('opencode');
  const api = controller(t, { invoke: () => assert.fail('invalid attachment must not dispatch') });
  api.select(b, current);
  for (const attachment of [{ loading: true, path: 'C:/fixture/x' }, { uploadFailed: true, path: 'C:/fixture/x' },
    { kind: 'text', text: 'no original path' }, { path: 'C:/fixture/not-referenced' }]) {
    const result = await api.submit({ binding: b, text: 'keep', attachments: [attachment], message: 'C:/fixture/x' });
    assert.equal(result.accepted, false);
    assert.equal(result.error, 'attachments_unavailable');
  }
});

test('cancelled confirmation and unsupported attachments retain input without any submit', async t => {
  const b = binding('A'), calls = [];
  const api = controller(t, { confirm: async () => false, invoke: async method => { calls.push(method); return plan; } });
  api.select(b, selection);
  const draft = { text: 'do not clear', attachments: [{ id: 'uploaded', kind: 'image' }] };
  const denied = await api.submit({ binding: b, ...draft, draftRevision: 4 });
  assert.deepEqual(calls, []);
  assert.equal(denied.error, 'attachments_unsupported');
  assert.equal(denied.accepted, false);
  const cancelled = await api.submit({ binding: b, text: draft.text, draftRevision: 4 });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.accepted, false);
  assert.deepEqual(calls, ['prepare']);
  assert.equal(draft.text, 'do not clear');
  assert.equal(draft.attachments.length, 1);
  assert.equal(api.snapshot(b).busy, false);
});

test('duplicate clicks share one preparation, confirmation and command while selection affects the next turn', async t => {
  const prepared = gate(), sent = gate(), calls = [], b = binding('A');
  let confirms = 0;
  const api = controller(t, { confirm: async () => { confirms++; return true; },
    invoke: async (method, params) => {
      calls.push({ method, params });
      if (method === 'prepare') return prepared.promise;
      if (method === 'submit') return sent.promise;
      assert.fail(method);
    } });
  api.select(b, selection);
  const options = { binding: b, text: 'question' };
  const first = api.submit(options), second = api.submit(options);
  assert.equal(first, second);
  await tick();
  assert.equal(api.snapshot(b).preparing, true);
  assert.equal(calls.length, 1);
  prepared.resolve(plan);
  await tick();
  const command = calls.find(call => call.method === 'submit');
  api.select(b, other);
  assert.equal(api.snapshot(b).activeSelection.agent, 'claude');
  assert.equal(api.snapshot(b).selection.agent, 'gemini');
  assert.equal(api.submit(options), first);
  sent.resolve(read(command.params.commandId));
  assert.equal((await first).accepted, true);
  assert.equal(confirms, 1);
  assert.equal(calls.filter(call => call.method === 'submit').length, 1);
});

for (const order of ['A-first', 'B-first']) test('A-B-A late replies remain with their captured transcript: ' + order, async t => {
  let focused = 'A';
  const a = binding('A', () => focused === 'A'), b = binding('B', () => focused === 'B');
  const pending = { A: gate(), B: gate() }, commands = {}, notifications = [];
  const drafts = { A: 'original A', B: 'original B' };
  const api = controller(t, { invoke: async (method, params, captured) => {
    if (method === 'prepare') return plan;
    if (method === 'submit') { commands[captured.conversationId] = params.commandId; return pending[captured.conversationId].promise; }
    assert.fail(method);
  } });
  api.subscribe(state => notifications.push({ key: state.key, text: state.turns.at(-1)?.text }));
  api.select(a, selection);
  const requestA = api.submit({ binding: a, text: drafts.A });
  await tick();
  focused = 'B';
  api.select(b, other);
  const requestB = api.submit({ binding: b, text: drafts.B });
  await tick();
  for (const id of order === 'A-first' ? ['A', 'B'] : ['B', 'A']) {
    pending[id].resolve(read(commands[id], { text: id + ' reply' }));
    await tick();
  }
  await Promise.all([requestA, requestB]);
  assert.equal(api.snapshot(b).turns[0].text, 'B reply');
  focused = 'A';
  assert.equal(api.snapshot(a).turns[0].text, 'A reply');
  assert.equal(api.snapshot(a).selection.agent, 'claude');
  assert.deepEqual(drafts, { A: 'original A', B: 'original B' });
  assert(!notifications.some(row => row.key === primaryAgentBindingKey(b) && row.text === 'A reply'));
});

test('full request owners are captured; replacing runtime under a stable key rejects late writes', async t => {
  const sent = gate(), old = binding('A'), replacement = binding('A', () => true, 'new-runtime');
  let command;
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'prepare') return plan;
    if (method === 'submit') { command = params.commandId; return sent.promise; }
    assert.fail(method);
  } });
  assert.equal(primaryAgentBindingKey(old), primaryAgentBindingKey(replacement));
  assert.notEqual(primaryAgentBindingKey(old), primaryAgentBindingKey({ ...old, branchEpoch: 2 }));
  assert.notEqual(primaryAgentBindingKey(old), primaryAgentBindingKey({ ...old, owner: { ...old.owner, sessionId: 'another' } }));
  api.select(old, selection);
  const request = api.submit({ binding: old, text: 'question' });
  await tick();
  api.snapshot(replacement);
  sent.resolve(read(command, { text: 'old owner answer' }));
  const result = await request;
  assert.equal(result.accepted, false);
  assert.equal(result.unknown, true);
  assert.deepEqual(api.snapshot(replacement).turns, []);
  assert.equal(api.snapshot(replacement).busy, true);
});

test('changing binding or route before confirmation cannot send the captured preview', async t => {
  const approved = gate(), b = binding('A'), calls = [];
  const api = controller(t, { confirm: () => approved.promise, invoke: async method => { calls.push(method); return plan; } });
  api.select(b, selection);
  const request = api.submit({ binding: b, text: 'question' });
  await tick();
  api.select(b, other);
  approved.resolve(true);
  assert.equal((await request).accepted, false);
  assert.deepEqual(calls, ['prepare']);
  assert.equal(api.snapshot(b).busy, false);
});

test('stop targets the active command and owner after switching choice; repeated stops are deduplicated', async t => {
  const sent = gate(), stopped = gate(), b = binding('A'), calls = [];
  const api = controller(t, { invoke: async (method, params, captured) => {
    calls.push({ method, params, captured });
    if (method === 'prepare') return plan;
    if (method === 'submit') return sent.promise;
    if (method === 'interrupt') return stopped.promise;
    assert.fail(method);
  } });
  api.select(b, selection);
  const request = api.submit({ binding: b, text: 'question' });
  await tick();
  const command = calls.find(call => call.method === 'submit').params.commandId;
  api.select(b, null);
  const stopA = api.interrupt(b), stopB = api.interrupt(b);
  await tick();
  const stops = calls.filter(call => call.method === 'interrupt');
  assert.equal(stops.length, 1);
  assert.equal(stops[0].params.commandId, command);
  assert.equal(stops[0].captured.owner.runtimeId, b.owner.runtimeId);
  assert.equal(api.snapshot(b).stopping, true);
  stopped.resolve({ requested: true });
  await Promise.all([stopA, stopB]);
  assert.equal(api.snapshot(b).stopping, true, 'a stop request is not terminal evidence');
  sent.resolve(read(command, { status: 'interrupted', text: '' }));
  await request;
  assert.equal(api.snapshot(b).busy, false);
  assert.equal(api.snapshot(b).stopping, false);
  assert.equal(api.snapshot(b).turns[0].status, 'interrupted');
});

test('unknown send performs only matching read reconciliation and cannot automatically resend', async t => {
  const b = binding('A'), calls = [];
  let command, matched = false;
  const api = controller(t, { invoke: async (method, params) => {
    calls.push(method);
    if (method === 'prepare') return plan;
    if (method === 'submit') { command = params.commandId; throw Error('lost POST'); }
    if (method === 'read') return read(matched ? command : 'another-command');
    assert.fail(method);
  } });
  api.select(b, selection);
  const unknown = await api.submit({ binding: b, text: 'question' });
  assert.equal(unknown.handled, true);
  assert.equal(unknown.accepted, false);
  assert.equal(unknown.unknown, true);
  assert.deepEqual(api.snapshot(b).turns, []);
  assert.equal(api.status(b).running, false);
  assert.equal(api.status(b).sessionPreview.unknown, true);
  await api.submit({ binding: b, text: 'question' });
  assert.equal(calls.filter(method => method === 'submit').length, 1);
  matched = true;
  await api.refresh(b);
  assert.equal(api.snapshot(b).turns[0].text, 'answer');
  assert.equal(api.snapshot(b).busy, false);
  assert.deepEqual(calls, ['prepare', 'submit', 'read', 'read']);
});

test('a lost POST with matching completed command is accepted and preserves cleanup-pending answer', async t => {
  const b = binding('A'), calls = [];
  let command, released = false;
  const api = controller(t, { invoke: async (method, params) => {
    calls.push(method);
    if (method === 'prepare') return plan;
    if (method === 'submit') { command = params.commandId; throw Error('lost acknowledgement'); }
    if (method === 'read') return read(command, { text: 'kept answer', cleanupPending: !released });
    if (method === 'cleanup') { released = true; return { released: true }; }
    assert.fail(method);
  } });
  api.select(b, selection);
  const result = await api.submit({ binding: b, text: 'question' });
  assert.equal(result.accepted, true);
  assert.equal(result.completed, true);
  assert.equal(api.snapshot(b).cleanupPending, true);
  assert.equal(api.snapshot(b).turns[0].text, 'kept answer');
  assert.equal((await api.submit({ binding: b, text: 'another question' })).accepted, false);
  assert.equal(calls.filter(method => method === 'submit').length, 1);
  await api.cleanup(b);
  assert.equal(api.snapshot(b).cleanupPending, false);
  assert.equal(api.snapshot(b).turns[0].text, 'kept answer');
  assert.equal(api.snapshot(b).busy, false);
});

test('native live acceptance requires the exact command, not a successful transport response', async t => {
  const b = binding('A');
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'prepare') return plan;
    if (method === 'submit') return { revision: 0, turns: [], status: 'running', commandId: params.commandId,
      live: { commandId: params.commandId, turnId: 'live', prompt: 'question', text: '' } };
    assert.fail(method);
  } });
  api.select(b, selection);
  const result = await api.submit({ binding: b, text: 'question' });
  assert.equal(result.accepted, true);
  assert.equal(result.completed, false);
  assert.equal(api.snapshot(b).busy, true);
  assert.equal(api.snapshot(b).running, true);
  assert.deepEqual(api.status(b).sessionPreview, { title: 'question', hasMessages: true, unknown: false });
});

test('backend pending live data alone does not prove native acceptance, read is bound to the pending command', async t => {
  const b = binding('A');
  let command;
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'prepare') return { ...plan, summary: { included: 2, omitted: 1, bytes: 128 } };
    if (method === 'submit') {
      command = params.commandId;
      return { revision: 0, turns: [], status: 'running', commandId: command,
        live: { text: '', commandId: command, execution: selection } };
    }
    if (method === 'read') {
      assert.deepEqual(params, { commandId: command });
      return read(command);
    }
    assert.fail(method);
  } });
  api.select(b, selection);
  const pending = await api.submit({ binding: b, text: 'question' });
  assert.equal(pending.accepted, false);
  assert.equal(api.snapshot(b).live.prompt, 'question');
  assert.equal(api.snapshot(b).busy, true);
  await api.refresh(b);
  assert.equal(api.snapshot(b).busy, false);
  assert.equal(api.snapshot(b).turns[0].commandId, command);
});

for (const status of ['unknown', 'running']) test('old completed turns cannot acknowledge a new ' + status + ' command', async t => {
  const b = binding('A');
  let command;
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'prepare') return plan;
    if (method === 'submit') {
      command = params.commandId;
      throw Error('lost acknowledgement');
    }
    if (method === 'read') return { ...read('previous-command', { text: 'previous command answer', revision: 4 }),
      commandId: command, status,
      ...(status === 'running' && { live: { commandId: command, text: '', execution: selection } }) };
    assert.fail(method);
  } });
  api.select(b, selection);
  const result = await api.submit({ binding: b, text: 'new question' });
  assert.equal(result.accepted, false);
  assert.equal(result.completed, false);
  assert.equal(api.snapshot(b).busy, true);
  assert.equal(api.snapshot(b).error, 'unknown');
});

test('backend interrupt and cleanup read DTOs retain the original answer without another send', async t => {
  const b = binding('A'), calls = [];
  let command;
  const api = controller(t, { invoke: async (method, params) => {
    calls.push(method);
    if (method === 'prepare') return plan;
    if (method === 'submit') {
      command = params.commandId;
      return { revision: 0, turns: [], status: 'running', commandId: command,
        live: { commandId: command, text: 'partial', execution: selection } };
    }
    if (method === 'interrupt') {
      assert.deepEqual(params, { commandId: command });
      return read(command, { text: 'kept despite cleanup', cleanupPending: true });
    }
    if (method === 'cleanup') {
      assert.deepEqual(params, { id: 'transcript', commandId: command });
      return read(command, { text: 'kept despite cleanup' });
    }
    if (method === 'read') {
      assert.deepEqual(params, { commandId: command });
      return read(command, { text: 'kept despite cleanup' });
    }
    assert.fail(method);
  } });
  api.select(b, selection);
  await api.submit({ binding: b, text: 'question' });
  assert.equal((await api.interrupt(b)).requested, true);
  assert.equal(api.snapshot(b).cleanupPending, true);
  assert.equal(api.snapshot(b).running, false);
  assert.equal(api.snapshot(b).turns[0].text, 'kept despite cleanup');
  await api.cleanup(b);
  assert.equal(api.snapshot(b).busy, false);
  assert.equal(api.snapshot(b).turns[0].text, 'kept despite cleanup');
  assert.equal(calls.filter(method => method === 'submit').length, 1);
});

test('an explicit not-sent reconciliation unlocks a retained draft without claiming acceptance', async t => {
  const b = binding('A');
  let command, rejected = false, sends = 0;
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'prepare') return plan;
    if (method === 'submit') { sends++; command = params.commandId; throw Error('lost response'); }
    if (method === 'read') return { revision: 0, turns: [], live: null, status: rejected ? 'idle' : 'unknown',
      commandId: command, sendError: rejected ? 'cli_not_sent' : undefined };
    assert.fail(method);
  } });
  api.select(b, selection);
  assert.equal((await api.submit({ binding: b, text: 'question' })).unknown, true);
  rejected = true;
  await api.refresh(b);
  assert.equal(api.snapshot(b).busy, false);
  assert.equal(api.snapshot(b).error, 'cli_not_sent');
  assert.equal(sends, 1);
});

test('refresh rediscovers a running command for Stop without replaying it', async t => {
  const b = binding('restored'), calls = [], command = 'restored-command';
  const api = controller(t, { invoke: async (method, params, captured) => {
    calls.push(method);
    assert.equal(captured.owner.runtimeId, b.owner.runtimeId);
    if (method === 'read') return { ...read('previous-command', { revision: 2 }), status: 'running', commandId: command,
      live: { commandId: command, execution: other, text: 'restored partial' } };
    if (method === 'interrupt') {
      assert.deepEqual(params, { commandId: command });
      return read(command, { revision: 3, status: 'interrupted' });
    }
    assert.fail('restored jobs may only be read or stopped: ' + method);
  } });
  await api.refresh(b);
  assert.equal(api.snapshot(b).running, true);
  assert.equal(api.snapshot(b).selection, null);
  assert.equal(api.snapshot(b).activeSelection.agent, 'gemini');
  const blocked = await api.submit({ binding: b, text: 'do not replay' });
  assert.equal(blocked.accepted, false);
  assert.equal((await api.interrupt(b)).requested, true);
  assert.equal(api.snapshot(b).busy, false);
  assert.deepEqual(calls, ['read', 'interrupt']);
});

test('reordered reads cannot erase a newer terminal receipt; disposal cannot publish late replies', async t => {
  const b = binding('A'), sent = gate(), oldRead = gate(), calls = [], states = [];
  let command;
  const api = controller(t, { invoke: async (method, params) => {
    calls.push(method);
    if (method === 'prepare') return plan;
    if (method === 'submit') { command = params.commandId; return sent.promise; }
    if (method === 'read') return oldRead.promise;
    assert.fail(method);
  } });
  api.subscribe(state => states.push(state));
  api.select(b, selection);
  const request = api.submit({ binding: b, text: 'question' });
  await tick();
  const refresh = api.refresh(b);
  sent.resolve(read(command));
  await request;
  oldRead.resolve({ revision: 0, turns: [], status: 'running', commandId: command,
    live: { commandId: command, turnId: 'old-live' } });
  await refresh;
  assert.equal(api.snapshot(b).turns[0].text, 'answer');
  const count = states.length;
  api.dispose();
  await tick();
  assert.equal(states.length, count);
});

test('renderer interleaves at native user cuts, reuses nodes and never offers Pi editing', async t => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="classic"></div><div id="runtime"></div>' +
    '<div id="modal" hidden><div id="modalCard"></div></div>' +
    '<div id="confirmLayer" hidden><div id="confirmCard"></div></div>', { url: 'http://127.0.0.1/' });
  const previous = Object.fromEntries(['window', 'document', 'localStorage', 'Node', 'HTMLElement'].map(key => [key, global[key]]));
  Object.assign(global, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    Node: dom.window.Node, HTMLElement: dom.window.HTMLElement });
  t.after(() => { dom.window.close(); Object.assign(global, previous); });
  const { projectPrimaryAgentTimeline } = await import('../public/primary-agent-timeline.js');
  const { rememberNativeInput } = await import('../public/primary-agent-routing.js');
  const { messageActions } = await import('../public/ui/message-actions.js');
  let copied;
  dom.window.navigator.clipboard = { writeText: async text => { copied = text; } };
  for (const mode of ['classic', 'runtime']) {
    const host = document.getElementById(mode);
    for (let i = 0; i < 2; i++) {
      const row = document.createElement('article');
      row.className = 'msg user';
      row.dataset.role = 'user';
      row.dataset.userIndex = String(i);
      row.dataset.native = String(i);
      row.textContent = 'native ' + i;
      host.append(row);
    }
    const turn = (id, count, text) => ({ turnId: id, prompt: 'question ' + id, text, status: 'completed',
      anchor: { nativeUserCount: count }, execution: selection });
    const state = { key: 'A', turns: [turn('one', 1, '**answer one**'), turn('two', 1, '<img src=x onerror=bad()>'),
      turn('tail', 2, 'answer tail')], live: null };
    const nodes = projectPrimaryAgentTimeline(host, state, { mode });
    assert.equal(nodes.length, 3);
    assert.deepEqual([...host.children].map(node => node.dataset.primaryTurn || node.dataset.native), ['0', 'one', 'two', '1', 'tail']);
    assert.equal(host.querySelector('[data-primary-turn="one"] strong').textContent, 'answer one');
    assert.equal(host.querySelector('[data-primary-turn="two"] img'), null);
    assert.equal(host.querySelector('[data-primary-turn] [data-user-index]'), null);
    assert.equal(host.querySelector('[data-primary-turn] .message-edit,[data-primary-turn] .message-regenerate'), null);
    assert.equal(host.querySelector('[data-primary-turn="one"] [data-role="assistant"]').dataset.roleLabel, 'Claude Code · shared');
    const observer = new dom.window.MutationObserver(() => {});
    observer.observe(host, { childList: true });
    const again = projectPrimaryAgentTimeline(host, state, { mode });
    assert.equal(again[0], nodes[0]);
    assert.equal(observer.takeRecords().length, 0, 'unchanged projection does not move message rows');
    observer.disconnect();
    const native = [...host.querySelectorAll('[data-native]')];
    host.replaceChildren(...native);
    assert.equal(projectPrimaryAgentTimeline(host, state, { mode })[0], nodes[0], 'native rebuild reattaches the original external nodes');
    if (mode === 'runtime') {
      for (const item of state.turns) Object.assign(item.anchor, {
        nativeSessionId: 'session-A', afterEntryId: item.turnId === 'tail' ? 'last' : 'first',
      });
      const history = { sessionId: 'session-A', messages: [{ messageId: 'first' }, { messageId: 'last' }],
        page: { from: 0 }, pageEnd: 1 };
      assert.deepEqual(projectPrimaryAgentTimeline(host, state, { mode, history }), nodes.slice(0, 2));
      history.page.from = 1;
      history.pageEnd = 2;
      assert.equal(projectPrimaryAgentTimeline(host, state, { mode, history })[0].dataset.primaryTurn, 'tail');
      history.sessionId = 'session-B';
      assert.deepEqual(projectPrimaryAgentTimeline(host, state, { mode, history }), []);
      const long = { ...history, sessionId: 'session-A', truncated: true, messagesTruncated: false,
        page: { from: 0 }, pageEnd: 2 };
      const initial = { ...state.turns[0], anchor: { nativeSessionId: 'session-A', nativeUserCount: 0, afterEntryId: null } };
      const first = { key: 'A', turns: [initial] };
      assert.equal(projectPrimaryAgentTimeline(host, first, { mode, history: long }).length, 1);
      long.messagesTruncated = true;
      assert.equal(projectPrimaryAgentTimeline(host, first, { mode, history: long }).length, 0);
    }
    projectPrimaryAgentTimeline(host, { key: 'B', turns: [] }, { mode });
    assert.equal(host.querySelector('[data-primary-turn]'), null);
    assert.equal(host.querySelectorAll('[data-native]').length, 2);
    const live = { commandId: 'command-live', prompt: 'live question', text: 'partial', execution: other,
      anchor: { afterUserIndex: 0 } };
    projectPrimaryAgentTimeline(host, { key: 'B', turns: [], live }, { mode });
    const liveNode = host.querySelector('[data-primary-turn="command-live"]');
    assert.equal(liveNode.nextElementSibling.dataset.native, '1', 'backend afterUserIndex anchors are accepted');
    projectPrimaryAgentTimeline(host, { key: 'B', turns: [{ ...live, turnId: 'settled-live', text: 'final',
      status: 'completed' }], live: null }, { mode });
    assert.equal(host.querySelector('[data-primary-turn="command-live"]'), liveNode);
    assert.match(liveNode.textContent, /final/);
    const wireText = 'Conversation history for reference only. private context\ncurrent';
    const prompt = 'current';
    for (const [index, row] of native.entries()) {
      const text = wireText + (index ? '-handwritten' : '');
      const body = document.createElement('div');
      body.className = mode === 'runtime' ? 'rtc-history-user-text' : 'msg-body';
      body.textContent = text;
      row.replaceChildren(body, messageActions(text, { onEdit() {} }));
      rememberNativeInput(row, text);
    }
    const echo = { key: 'B', turns: [], nativeInputs: [{ wireText, prompt }] };
    projectPrimaryAgentTimeline(host, echo, { mode });
    assert.equal(native[0].firstChild.textContent, prompt);
    assert.equal(native[0].querySelector('.message-edit'), null);
    assert.equal(native[1].firstChild.textContent, wireText + '-handwritten');
    copied = null;
    native[0].querySelector('.message-copy').click();
    assert.equal(copied, prompt);
    if (mode === 'runtime') {
      const { boundUserText } = await import('../public/runtime-timeline.js');
      const wire = 'Conversation history for reference only. ' + 'x'.repeat(20000) +
        'End of history. Current user request:\ncurrent';
      const clipped = boundUserText(wire).text;
      for (const [index, row] of native.entries()) {
        row.dataset.historyMessageId = 'message-' + index;
        row.firstChild.textContent = clipped;
        rememberNativeInput(row, clipped);
      }
      projectPrimaryAgentTimeline(host, { key: 'B', turns: [], nativeInputs: [
        { messageId: 'message-0', wireText: wire, prompt },
      ] }, { mode });
      assert.equal(native[0].firstChild.textContent, prompt);
      assert.equal(native[1].firstChild.textContent, clipped);
      copied = null;
      native[0].querySelector('.message-copy').click();
      assert.equal(copied, prompt);
    }
  }
  const b = binding('confirm'), calls = [];
  const api = controller(t, { confirm: undefined, invoke: async (method, params) => {
    calls.push(method);
    if (method === 'prepare') return plan;
    if (method === 'submit') return read(params.commandId);
    assert.fail(method);
  } });
  api.select(b, selection);
  const submitted = api.submit({ binding: b, text: 'actual modal question' });
  for (let i = 0; i < 20 && !document.querySelector('#confirmCard button.primary'); i++) await tick();
  assert.equal(document.querySelector('#confirmLayer').hidden, false);
  assert.match(document.querySelector('#confirmCard').textContent, /actual modal question/);
  assert.match(document.querySelector('#confirmCard').textContent, /Verified previous question and answer/);
  document.querySelector('#confirmCard button.primary').click();
  assert.equal((await submitted).accepted, true);
  assert.deepEqual(calls, ['prepare', 'submit']);
});

test('late selection and stale reads never undo a switch back to project Pi', async t => {
  const b = binding('A'), gate = Promise.withResolvers(), saves = [];
  const api = controller(t, { invoke: async (method, params) => {
    if (method === 'read') return { revision: 0, turns: [], selection, status: 'idle' };
    saves.push(params.selection);
    if (params.selection) await gate.promise;
    return params;
  } });
  api.select(b, selection);
  const first = api.persistSelection(b, selection);
  await tick();
  api.select(b, null);
  const last = api.persistSelection(b, null);
  gate.resolve();
  await Promise.all([first, last, api.refresh(b)]);
  assert.deepEqual(saves, [selection, null]);
  assert.equal(api.snapshot(b).selection, null);
});

test('an external choice rejected during streaming is persisted on idle discovery before sending', async t => {
  const b = binding('streaming');
  let saved = null, calls = 0;
  const invoke = async (method, params) => {
    if (method === 'read') return { revision: 0, turns: [], selection: saved, status: 'idle' };
    if (method === 'select') {
      if (!calls++) throw Error('history_unavailable');
      saved = params.selection;
      return params;
    }
    if (method === 'prepare') { assert.deepEqual(saved, selection); return plan; }
    return read(params.commandId);
  };
  const api = controller(t, { invoke });
  api.select(b, selection);
  assert.equal(await api.persistSelection(b, selection), false);
  await api.restore(b);
  assert.deepEqual(saved, selection);
  assert.equal((await api.submit({ binding: b, text: 'next' })).accepted, true);
  assert.deepEqual((await controller(t, { invoke }).restore(b)).selection, selection);
});

test('Pi switch waits for the persisted choice, retries a failed clear and survives reload', async t => {
  const b = binding('persist'), delayed = gate();
  let stored = selection, attempts = 0, ready = false;
  const invoke = async (method, params) => {
    if (method === 'read') return { revision: 0, turns: [], status: 'idle', selection: stored };
    assert.equal(method, 'select');
    if (++attempts === 1) await delayed.promise;
    stored = params.selection;
    return params;
  };
  const api = controller(t, { invoke });
  await api.restore(b);
  api.select(b, null);
  const clear = api.persistSelection(b, null);
  const first = api.readyForPi(b).then(result => { ready = true; return result; });
  await tick();
  assert.equal(ready, false);
  delayed.reject(Error('unavailable'));
  assert.equal(await clear, false);
  assert.equal(await first, false);
  assert.equal(api.status(b).saving, false, 'recovery card can initiate another attempt');
  assert.equal(stored, selection);
  assert.equal(await api.readyForPi(b), true);
  assert.equal(attempts, 2);
  assert.equal((await controller(t, { invoke }).restore(b)).selection, null);
});

test('Pi send waits for discovery and never falls through on an unknown or restored external selection', async t => {
  const b = binding('lookup'), delayed = gate();
  let lookups = 0;
  const api = controller(t, { invoke: async method => {
    assert.equal(method, 'read');
    if (++lookups === 1) return delayed.promise;
    if (lookups === 2) throw Error('unavailable');
    return { revision: 0, turns: [], selection, status: 'idle' };
  } });
  const pending = api.restore(b);
  const ready = api.readyForPi(b);
  assert.equal(lookups, 1);
  delayed.reject(Error('unavailable'));
  await pending;
  assert.equal(await ready, false);
  assert.equal(await api.readyForPi(b), false);
  assert.equal(await api.readyForPi(b), false);
  assert.equal(api.status(b).selection.agent, 'claude');
  api.select(b, null);
  assert.equal(await api.readyForPi(b), true);
  assert.equal(lookups, 3);
});
