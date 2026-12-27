'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const tag = (i, prefix = 'A') => prefix + String(i).padStart(3, '0');

// Temporary v3 entries follow tests/session-ux-p5-recovery.cjs. The 320 native
// messages, 240-block window and P5 projection all come from production readers.
function entries(count, language, { long = false, longUser = false, prefix = 'A', from = 0, parent = null } = {}) {
  const rows = [];
  for (let i = from; i < count; i++) {
    const role = i % 2 ? 'assistant' : 'user';
    const line = language === 'en' ? 'Check the last paragraph and the next example in this section.' : '请核对这一段和下一段示例中的记录。';
    // A local anchor only. It must disappear on unverified pages and become
    // actionable only after the branch supplying that exact row is verified.
    const link = i === 3 || i === 25 ? ' [§](#example)' : '';
    const text = tag(i, prefix) + ' · ' + line + link + (long && [21, 315].includes(i) ? ('\n\n' + line).repeat(48) : '');
    const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    const lines = longUser && i === 22
      ? '\n' + Array.from({ length: 170 }, (_, n) => 'Line-' + n + '  The line character marker for reading.').join('\n') : '';
    const content = [{ type: 'text', text: text + lines }];
    if (long && i === 19) content.push({ type: 'toolCall', name: 'read', id: 'fixture-read', arguments: { path: 'example.txt' } });
    const entry = { type: 'message', id: 'entry-' + tag(i, prefix), parentId: rows.at(-1)?.id || parent, timestamp,
      message: { role, content, ...(role === 'assistant' ? { stopReason: 'stop' } : {}) } };
    rows.push(entry);
    if (long && i === 19) rows.push({ type: 'message', id: 'tool-result', parentId: entry.id, timestamp,
      message: { role: 'toolResult', toolCallId: 'fixture-read', toolName: 'read', isError: false, content: [{ type: 'text', text: 'done' }] } });
  }
  return rows;
}
function createBackend({ readSessionMessages, projectExecutionHistory, workspace }) {
  const data = new Map();
  function create(id, config, phase, { count = 320, long = false, longUser = false, fallback = false, prefix = 'A',
    worktree = false, attachment = false, split = false } = {}) {
    const cwd = path.join(workspace, id);
    fs.mkdirSync(cwd);
    const sessionId = 'native-' + id, conversationId = id;
    const workspaceId = worktree ? 'feature' : 'main';
    const locator = { projectId: 'project', workspaceId, workspaceEpoch: 'one', conversationId, nativeSessionId: sessionId };
    const { nativeSessionId, ...base } = locator;
    const owner = { ...base, backendInstance: 'offline', repoId: 'repo', runtimeId: 'runtime-' + id, runtimeGeneration: 'one', sessionId };
    const item = { conversationId, nativeSessionId, kind: worktree ? 'worktree' : 'project', activity: 'idle', hasHistory: true,
      revision: 1, eventSequence: 0, title: config.language === 'en' ? 'Reviewing history' : '长会话阅读记录',
      workspace: { projectId: 'project', repoId: 'repo', workspaceId, workspaceEpoch: 'one', cwd, ...(worktree && { branch: 'feature' }) } };
    const state = { id, item, owner, calls: [], fallback, phase(name) {
      item.lifecycle = name;
      item.owner = name === 'dormant' ? null : { ...owner, sessionId: name === 'ready' ? sessionId : null };
      if (item.owner) item.execution ??= { branchEpoch: 0, startSequence: 0, observedAt: 1000 };
    } };
    state.phase(phase);
    const initial = entries(count, config.language, { long, longUser, prefix });
    if (attachment) initial[0].message.content[0].text += '\n<pi-file name="sample.txt" meta="text">Fixture attachment content</pi-file>';
    if (split) {
      const chart = { version: '1', type: 'line', title: 'History', unit: 'ms',
        labels: ['a', 'b'], series: [{ name: 'Time', data: [1, 2] }] };
      initial[1].message.content[0].text = 'A001 · See [source](src/example.js) before SELECT-ME and other words.';
      initial[21].message.content[0].text += '\n\n```pi-gui-viz\n' + JSON.stringify(chart) + '\n```\n\n'
        + 'A paragraph below the chart.\n\n'.repeat(40);
    }
    const header = { type: 'session', version: 3, id: sessionId, cwd };
    const file = path.join(cwd, 'session.jsonl');
    const save = (rows, flag) => {
      fs.writeFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''), { flag });
      state.disk = { ...readSessionMessages(file, { nativeBranch: true }), sessionId, locator };
    };
    save([header, ...initial], 'wx');
    const disk = state.disk;
    assert.ok(disk.ok && disk.messages.length === count);
    assert.equal(disk.execution.timeline.length, Math.min(count, 240));
    state.project = rows => {
      const [input, answer] = rows.slice(-2);
      const turn = { inputId: input.id, beforeLeafId: input.parentId, leafId: answer.id, finalResponseId: answer.id,
        entries: [input, answer].map(r => ({ id: r.id, role: r.message.role })), timing: { startedAt: 10, endedAt: 20 }, status: 'completed', tools: [] };
      const active = projectExecutionHistory(rows, [turn], { sessionId, leafId: answer.id, editable: true });
      assert.ok(active?.ok && active.execution.p5.leafId === answer.id, 'missing branch projection');
      state.active = { ...active, locator };
      state.raw = rows.map(r => r.message);
    };
    state.project(initial);
    state.append = () => state.project([...initial, ...entries(count + 2, config.language, { from: count, parent: initial.at(-1).id })]);
    state.fork = (persist = false) => {
      const rows = [...initial.slice(0, 20), ...entries(320, config.language, { from: 20, prefix: 'B', parent: initial[19].id })];
      state.project(rows);
      if (persist) save(rows.slice(20), 'a');
    };
    state.resumeOriginalOnDisk = () => save(entries(count + 1, config.language, { from: count, parent: initial.at(-1).id }), 'a');
    const releases = [];
    state.hold = action => {
      const { promise, resolve } = Promise.withResolvers();
      state.gate = { action, promise, resolve };
      releases.push(resolve);
      return resolve;
    };
    state.releaseAll = () => releases.forEach(release => release());
    data.set(id, state);
    return state;
  }
  async function respond(request, url) {
    if (url.pathname === '/api/diagnostics') return Response.json({ ok: false });
    if (url.pathname === '/api/prompt-suggestions/settings' && request.method === 'GET') {
      return Response.json({ ok: true, enabled: false, revision: 1, instance: '11111111-2222-4333-8444-555555555555' });
    }
    assert.equal(url.pathname, '/api/runtime-sessions');
    const body = request.method === 'POST' ? await request.json() : null;
    const id = body?.owner?.conversationId || url.searchParams.get('conversationId');
    const state = data.get(id);
    assert.ok(state, 'unknown fixture request');
    const { item, owner } = state;
    const action = body?.action || 'native';
    const call = { action, revision: item.revision, phase: item.lifecycle, generation: item.owner?.runtimeGeneration };
    state.calls.push(call);
    const scope = { owner, branchEpoch: item.execution?.branchEpoch, cursor: item.eventSequence };
    if (body) assert.deepEqual(body.owner, item.owner);
    if (action === 'branch-history' || action === 'execution-history') assert.deepEqual(body, { action, owner });
    let result;
    if (action === 'native') result = state.disk;
    else if (action === 'events') result = { ok: true, owner, item, cursor: scope.cursor, events: [], approvals: [], historyRequired: true };
    else if (action === 'execution-history') result = state.fallback ? { ok: false, code: 'history_unavailable' } : { ...state.active, ...scope };
    else if (action === 'read' && state.fallback && body.command?.type === 'get_messages') {
      result = state.failMessages ? { ok: false, code: 'runtime_unavailable' } : { ok: true, data: { messages: state.raw } };
    }
    else if (action === 'branch-history') result = state.failBranch ? { ok: false, code: 'history_unavailable' }
      : { ...state.active, ...scope };
    else if (state.restart && action === 'command' && body.command?.type === 'prompt') {
      assert.equal(body.command.message, state.restart.text);
      state.restart.promptId = body.command.id;
      result = { ok: true, disposition: 'started' };
    } else if (state.restart && action === 'restart-impact') {
      result = { ok: true, version: (++state.restart.checks).toString().repeat(64),
        impact: { turn: state.restart.busy, compaction: false, writes: false, unknown: false,
          processes: 0, approvals: 0, children: 0, deliveries: 0 } };
    } else if (state.restart && action === 'restart') {
      assert.deepEqual(body.args, { version: '2'.repeat(64), confirmed: true });
      result = { ok: true };
    }
    else throw Error('unexpected runtime action ' + action);
    // Freeze the response now, even when a different owner or branch takes
    // over before the renderer receives it. Resolve each pending read separately.
    const response = Response.json(result, { status: result.ok ? 200 : 409 });
    if (state.gate?.action === action) await state.gate.promise;
    call.returnOrder = state.calls.filter(c => c.returnOrder).length + 1;
    call.returnRevision = item.revision;
    call.returnPhase = item.lifecycle;
    return response;
  }
  return { create, respond };
}

module.exports = { tag, createBackend };
