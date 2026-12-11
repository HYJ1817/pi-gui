/* Pi 1.4.0 SessionManager/agent-loop shapes; artificial TEMP data only. */
let assertions = 0;
const assert = new Proxy(require('node:assert/strict'), { get(target, key) {
  const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args); } : value;
} });
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
(async () => {
  const { readSessionMessages } = await import('../server/session-history.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'z53-history-'));
  const file = path.join(root, 'session.jsonl');
  const metrics = {};
  let checks = 0;
  const check = (name, fn) => { fn(); checks++; console.log('  ok  ' + name); };
  const entry = (id, parentId, message) => ({ type: 'message', id, parentId, timestamp: '2026-10-27T00:00:00Z', message });
  const call = (id = 'c', name = 'read', node = 'a', parent = null, args = {}) => entry(node, parent,
    { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] });
  const result = (id = 'c', isError = false, node = 'r', parent = 'a', name = 'read') => entry(node, parent,
    { role: 'toolResult', toolCallId: id, toolName: name, isError, content: [{ type: 'text', text: 'PRIVATE_OUTPUT' }], details: { path: 'C:/PRIVATE_PATH' } });
  const user = entry('u', null, { role: 'user', content: [{ type: 'text', text: 'question' }] });
  const answer = entry('answer', 'u', { role: 'assistant', content: [{ type: 'text', text: 'answer' }] });
  const write = (entries, target = file, sessionId = 'fixture-session') => {
    fs.writeFileSync(target, [JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: root }),
      ...entries.map(e => typeof e === 'string' ? e : JSON.stringify(e)), ''].join('\n'));
  };
  const read = (entries, options) => { write(entries); return readSessionMessages(file, options); };
  const summary = (entries, options) => read(entries, options).toolSummary;
  const expected = (toolName, status, messagePosition = 0) => ({ toolName, status,
    source: status === 'unknown' ? 'unconfirmed' : 'confirmed', messagePosition });
  try {
    check('history execution groups plan updates by real turnId across steer', () => {
      const planCall = (id, node, parent, tasks) => entry(node, parent,
        { role: 'assistant', content: [{ type: 'toolCall', id, name: 'gui_plan', arguments: { tasks } }] });
      const planResult = (id, node, parent, turnId, tasks) => entry(node, parent,
        { role: 'toolResult', toolCallId: id, toolName: 'gui_plan', content: [{ type: 'text', text: 'ok' }],
          details: { version: 1, tool: 'gui_plan', tasks, counts: { total: tasks.length, completed: tasks.filter(t => t.status === 'completed').length },
            revision: 1, updatedAt: 1, ...(turnId ? { turnId } : {}) } });
      const value = read([
        entry('u1', null, { role: 'user', content: '任务一' }),
        planCall('p1', 'a1', 'u1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
        planResult('p1', 'r1', 'a1', 'run-1', [{ id: 'a', title: 'A', status: 'in_progress' }]),
        entry('u2', 'r1', { role: 'user', content: '执行中补充指令' }),
        planCall('p2', 'a2', 'u2', [{ id: 'a', title: 'A', status: 'completed' }, { id: 'b', title: 'B', status: 'in_progress' }]),
        planResult('p2', 'r2', 'a2', 'run-1', [{ id: 'a', title: 'A', status: 'completed' }, { id: 'b', title: 'B', status: 'in_progress' }]),
        entry('u3', 'r2', { role: 'user', content: '新任务' }),
        planCall('p3', 'a3', 'u3', [{ id: 'a', title: 'A', status: 'in_progress' }]),
        planResult('p3', 'r3', 'a3', 'run-2', [{ id: 'a', title: 'A', status: 'in_progress' }]),
      ]);
      const plans = value.execution.timeline.filter(block => block.kind === 'plan');
      assert.equal(plans.length, 2);
      assert.equal(plans[0].plan.tasks.find(task => task.id === 'a').status, 'completed');
      assert.equal(plans[1].plan.tasks[0].status, 'in_progress');
      assert.equal(value.execution.planBoundary, 'verified');
      assert.equal(value.messages.length, 3);
    });

    check('history execution preserves legacy plans without a fabricated boundary', () => {
      const call = entry('a1', 'u1', { role: 'assistant', content: [{ type: 'toolCall', id: 'p1', name: 'gui_plan', arguments: { tasks: [{ id: 'a', title: 'A', status: 'pending' }] } }] });
      const result = entry('r1', 'a1', { role: 'toolResult', toolCallId: 'p1', toolName: 'gui_plan', content: [{ type: 'text', text: 'ok' }],
        details: { version: 1, tool: 'gui_plan', tasks: [{ id: 'a', title: 'A', status: 'pending' }], counts: { total: 1, completed: 0 } } });
      const value = read([entry('u1', null, { role: 'user', content: '任务' }), call, result]);
      assert.equal(value.execution.planBoundary, 'unknown');
      assert.equal(value.execution.timeline.filter(block => block.kind === 'plan')[0].plan.turnId, null);
    });

    check('tool positions identify insertion boundaries without exposing native IDs', () => {
      const a = call(); a.message.content.unshift({ type: 'text', text: 'before tools' });
      a.message.content.push({ type: 'toolCall', id: 'c2', name: 'write', arguments: {} });
      const next = entry('u2', 'r2', { role: 'user', content: 'after tools' });
      const value = read([user, a, result('c', false, 'r1'), result('c2', false, 'r2', 'r1', 'write'), next]);
      assert.deepEqual(value.toolSummary.items.map(i => i.messagePosition), [2, 2]);
      assert.equal(value.messages[1].text, 'before tools'); assert.equal(value.messages[2].text, 'after tools');
      assert.ok(value.toolSummary.items.every(i => Number.isInteger(i.messagePosition)
        && i.messagePosition >= 0 && i.messagePosition <= value.messages.length));
    });
    check('tool-only and thinking-only assistant entries retain their physical insertion boundary', () => {
      const a = call(); a.message.content.unshift({ type: 'thinking', thinking: 'PRIVATE_THINKING' });
      const value = read([user, a, result(), answer]);
      assert.deepEqual(value.messages.map(m => m.messageId), ['u', 'answer']);
      assert.equal(value.toolSummary.items[0].messagePosition, 1);
      const noBody = read([call(), result()]);
      assert.deepEqual(noBody.messages, []); assert.equal(noBody.toolSummary.items[0].messagePosition, 0);
      assert.equal(summary([call(), user]).items[0].messagePosition, 0);
    });
    check('800-body and 100-tool limits rebase retained positions independently', () => {
      const entries = Array.from({ length: 850 }, (_, i) => [
        entry('u' + i, null, { role: 'user', content: 'body ' + i }), call('c' + i, 'read', 'a' + i, 'u' + i),
      ]).flat();
      const value = read(entries);
      assert.equal(value.messages.length, 800); assert.equal(value.messages[0].messageId, 'u50');
      assert.equal(value.messages[0].userIndex, 50); assert.equal(value.messages.at(-1).messageId, 'u849');
      assert.equal(value.toolSummary.returned, 100); assert.equal(value.toolSummary.truncated, true);
      assert.deepEqual(value.toolSummary.items.map(i => i.messagePosition), Array.from({ length: 100 }, (_, i) => 701 + i));
      assert.ok(Buffer.byteLength(JSON.stringify(value.toolSummary)) < 12 * 1024);
    });
    check('a call whose body context was discarded has no fabricated current-message anchor', () => {
      const entries = [user, call(), result(), ...Array.from({ length: 801 }, (_, i) =>
        entry('new' + i, null, { role: 'user', content: 'new turn ' + i })), call('late', 'write', 'late')];
      const value = read(entries);
      assert.equal(value.messages.length, 800); assert.equal(value.messages[0].messageId, 'new1');
      assert.deepEqual(value.toolSummary.items.map(i => i.messagePosition), [null, 800]);
      assert.equal(value.toolSummary.items[0].status, 'completed');
      assert.equal(value.toolSummary.historyTruncated, true);
    });
    check('branch-local text positions never use duplicate call IDs as message anchors', () => {
      const a = call(); a.message.content.unshift({ type: 'text', text: 'branch A' });
      const b = call('c', 'write', 'b', 'u'); b.message.content.unshift({ type: 'text', text: 'branch B' });
      const value = read([user, a, result(), b, result('c', false, 'rb', 'b', 'write')]);
      assert.deepEqual(value.toolSummary.items.map(i => i.messagePosition), [2, 3]);
      assert.deepEqual(value.toolSummary.items.map(i => i.status), ['unknown', 'unknown']);
      assert.deepEqual(value.messages.map(m => m.text), ['question', 'branch A', 'branch B']);
      assert.equal(value.messages[1].messageId, 'a'); assert.equal(value.messages[2].messageId, 'b');
    });
    check('summary line truncation cannot reset positions of body messages retained outside it', () => {
      const entries = [user, answer, ...Array.from({ length: 4100 }, (_, i) =>
        ({ type: 'custom', id: 'm' + i, parentId: null })), call()];
      const value = read(entries); assert.equal(value.toolSummary.truncated, true);
      assert.equal(value.toolSummary.items[0].messagePosition, 2);
      assert.deepEqual(value.messages.map(m => m.messageId), ['u', 'answer']);
    });
    check('byte-truncated positions refer only to the same returned body window', () => {
      const a = call(); a.message.content.unshift({ type: 'text', text: 'visible answer' });
      const value = read([entry('large', null, { role: 'user', content: 'X'.repeat(5000) }), user, a, result()], { maxBytes: 900 });
      assert.equal(value.truncated, true); assert.deepEqual(value.messages.map(m => m.text), ['question', 'visible answer']);
      assert.equal(value.toolSummary.items[0].messagePosition, 2);
      assert.equal(value.messages[0].userIndex, null); assert.equal(value.messages[0].messageId, 'u');
    });
    check('body-only history remains identical and explains no tool calls', () => {
      const value = read([user, answer]);
      assert.deepEqual(value.messages.map(m => [m.role, m.text, m.messageId, m.userIndex]),
        [['user', 'question', 'u', 0], ['assistant', 'answer', 'answer', 0]]);
      assert.equal(value.truncated, false);
      assert.deepEqual(value.toolSummary, { items: [], returned: 0, limit: 100, truncated: false,
        historyTruncated: false, unavailableReason: 'no_tool_calls', uncertain: false });
    });
    check('native successful result proves only recorded completion', () => {
      assert.deepEqual(summary([call(), result()]).items, [expected('read', 'completed')]);
    });
    check('native error result does not guess failure/cancel/interruption cause', () => {
      assert.deepEqual(summary([call(), result('c', true)]).items, [expected('read', 'error')]);
    });
    check('missing result remains unknown, never failed/interrupted', () => {
      const s = summary([call()]); assert.deepEqual(s.items, [expected('read', 'unknown')]); assert.equal(s.uncertain, true);
    });
    check('missing or nonboolean isError cannot prove status', () => {
      for (const value of [undefined, null, 'false', 0]) {
        const r = result(); r.message.isError = value;
        assert.deepEqual(summary([call(), r]).items, [expected('read', 'unknown')]);
      }
    });
    check('malformed result content cannot masquerade as a native completed record', () => {
      for (const content of [undefined, null, 'PRIVATE_OUTPUT', {}]) {
        const r = result(); r.message.content = content;
        const s = summary([call(), r]); assert.equal(s.items[0].status, 'unknown'); assert.equal(s.uncertain, true);
      }
    });
    check('out-of-order and duplicate result records stay unknown', () => {
      for (const entries of [[result(), call()], [call(), result(), result('c', true, 'r2', 'r')]]) {
        assert.deepEqual(summary(entries).items, [expected('read', 'unknown')]);
      }
    });
    check('duplicate calls never borrow another occurrence result', () => {
      const s = summary([call(), call('c', 'read', 'a2', 'a'), result('c', false, 'r', 'a2')]);
      assert.deepEqual(s.items, [expected('read', 'unknown'), expected('read', 'unknown')]);
    });
    check('different call IDs do not pair', () => {
      assert.deepEqual(summary([call(), result('other')]).items, [expected('read', 'unknown')]);
    });
    check('same ID in separate sessions has no shared state', () => {
      const other = path.join(root, 'other.jsonl');
      write([call(), result('c', true)], other, 'other-session');
      assert.equal(summary([call(), result()]).items[0].status, 'completed');
      assert.equal(readSessionMessages(other).toolSummary.items[0].status, 'error');
      assert.equal(summary([call()]).items[0].status, 'unknown');
    });
    check('same ID on a different branch cannot establish completion', () => {
      assert.deepEqual(summary([user, call('c', 'read', 'a', 'u'), result('c', false, 'r', 'u')]).items,
        [expected('read', 'unknown', 1)]);
    });
    check('result name mismatch cannot establish completion', () => {
      assert.equal(summary([call(), result('c', false, 'r', 'a', 'write')]).items[0].status, 'unknown');
    });
    check('multiple native calls can finish in result order along the parent chain', () => {
      const a = call(); a.message.content.push({ type: 'toolCall', id: 'c2', name: 'write', arguments: {} });
      assert.deepEqual(summary([a, result('c2', false, 'r1', 'a', 'write'), result('c', true, 'r2', 'r1')]).items,
        [expected('read', 'error'), expected('write', 'completed')]);
    });
    check('missing, cyclic, reused or forward entry identity invalidates pairing', () => {
      for (const entries of [
        [call(), result('c', false, 'r', 'missing')],
        [call(), result('c', false, 'r', 'r')],
        [call(), result(), result('other', false, 'a', null)],
        [call(), result('c', false, 'r', 'later'), { type: 'model_change', id: 'later', parentId: 'a' }],
        [{ ...call(), id: undefined }, result()],
      ]) assert.equal(summary(entries).items[0].status, 'unknown');
    });
    check('cross-turn assistant/user prevents accidental ancestor matching', () => {
      assert.equal(summary([call(), entry('u2', 'a', { role: 'user', content: 'next' }),
        result('c', false, 'r', 'u2')]).items[0].status, 'unknown');
    });
    check('raw credentials, commands, paths, outputs, thinking and approvals are absent', () => {
      const a = call('PRIVATE_ID', 'bash', 'PRIVATE_NODE', null, { command: 'PRIVATE_COMMAND',
        token: 'sk-PRIVATE_KEY', Cookie: 'PRIVATE_COOKIE', path: 'C:/PRIVATE_PATH', env: 'PRIVATE_ENV' });
      a.message.content.push({ type: 'thinking', thinking: 'PRIVATE_THINKING' });
      const r = result('PRIVATE_ID', false, 'r', 'PRIVATE_NODE', 'bash');
      const s = summary([a, r, { type: 'custom', id: 'approval', parentId: 'r', data: { approval: 'PRIVATE_APPROVAL' } }]);
      assert.equal(JSON.stringify(s).includes('PRIVATE'), false);
      assert.deepEqual(s.items, [expected('bash', 'completed')]);
      assert.deepEqual(Object.keys(s.items[0]).sort(), ['messagePosition', 'source', 'status', 'toolName']);
    });
    check('malicious, huge and unknown legal tool names use a fixed safe label', () => {
      for (const name of ['<img src=x onerror=alert(1)>', 'read<script>', 'x'.repeat(50000), 'read\n',
        '../read', 'C:\\private', 'sk_private_token', 'constructor', '__proto__', null, {}, '']) {
        const s = summary([call('c', name), result('c', false, 'r', 'a', name)]);
        assert.equal(s.items[0].toolName, 'unknown_tool');
        assert.ok(Buffer.byteLength(JSON.stringify(s)) < 400);
      }
    });
    check('all verified builtins preserve exact names', () => {
      for (const name of ['read', 'bash', 'powershell', 'edit', 'write', 'grep', 'find', 'ls']) {
        assert.equal(summary([call('c', name)]).items[0].toolName, name);
      }
    });
    check('a malformed complete JSONL row withholds the history and tool summary', () => {
      const malformedRow = '{"broken":';
      for (const entries of [[call(), malformedRow], [call(), malformedRow, result()]]) {
        assert.deepEqual(read(entries), { ok: false, code: 'history_unavailable' });
      }
    });
    check('unexpected but parseable JSONL has explicit missing-information reason', () => {
      for (const entries of [['null', '42', '[]'],
        [{ type: 'message', id: 'a', parentId: null, message: { role: 'assistant', content: {} } }],
        [{ type: 'message', role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'read' }] }]]) {
        const s = summary(entries); assert.deepEqual(s.items, []); assert.equal(s.unavailableReason, 'invalid_records');
        assert.equal(s.uncertain, true);
      }
    });
    check('orphan result does not fabricate a call', () => {
      const s = summary([result()]); assert.deepEqual(s.items, []); assert.equal(s.unavailableReason, 'unmatched_results');
      assert.equal(s.uncertain, true);
    });
    check('a second session header cannot bridge evidence between sessions', () => {
      const s = summary([call(), { type: 'session', id: 'foreign', cwd: root }, result()]);
      assert.deepEqual(s.items, []); assert.equal(s.unavailableReason, 'invalid_records');
    });
    check('byte-window truncation never searches outside the window for a missing result', () => {
      const entries = [call(), entry('big', 'a', { role: 'user', content: 'X'.repeat(2000) }), result()];
      const value = read(entries, { maxBytes: 450 }); const s = value.toolSummary;
      assert.equal(value.truncated, true); assert.equal(s.historyTruncated, true); assert.equal(s.uncertain, true);
      assert.deepEqual(s.items, []); assert.equal(s.unavailableReason, 'unmatched_results');
    });
    check('a complete pair within a truncated window can still prove its local result', () => {
      const s = summary([entry('big', null, { role: 'user', content: 'X'.repeat(2000) }), call(), result()], { maxBytes: 650 });
      assert.equal(s.historyTruncated, true); assert.equal(s.uncertain, true);
      assert.deepEqual(s.items, [expected('read', 'completed')]);
    });
    check('summary cap reports actual count, truncation and bounded response bytes', () => {
      const calls = Array.from({ length: 150 }, (_, i) => call('c' + i, i < 50 ? 'write' : 'read', 'a' + i));
      const s = summary(calls); assert.equal(s.returned, 100); assert.equal(s.limit, 100); assert.equal(s.truncated, true);
      assert.equal(s.items.length, 100); assert.ok(s.items.every(i => i.toolName === 'read'));
      assert.ok(Buffer.byteLength(JSON.stringify(s)) < 12 * 1024);
      const largest = summary(Array.from({ length: 100 }, (_, i) => call('c' + i, 'unknown_name', 'a' + i)));
      const confirmed = summary(Array.from({ length: 100 }, (_, i) => [call('c' + i, 'unknown_name', 'a' + i),
        result('c' + i, false, 'r' + i, 'a' + i, 'unknown_name')]).flat());
      const positioned = summary([...Array.from({ length: 800 }, (_, i) =>
        entry('u' + i, null, { role: 'user', content: 'body' })),
        ...Array.from({ length: 100 }, (_, i) => [call('c' + i, 'unknown_name', 'a' + i),
          result('c' + i, false, 'r' + i, 'a' + i, 'unknown_name')]).flat()]);
      metrics.maxSummaryBytes = Math.max(...[largest, confirmed, positioned].map(value => Buffer.byteLength(JSON.stringify(value))));
      assert.ok(metrics.maxSummaryBytes < 12 * 1024);
    });
    check('line cap is independent of the existing text message cap', () => {
      const entries = [call(), ...Array.from({ length: 4100 }, (_, i) => ({ type: 'custom', id: 'meta' + i, parentId: null }))];
      const s = summary(entries); assert.deepEqual(s.items, []); assert.equal(s.truncated, true);
      assert.equal(s.unavailableReason, 'summary_limit'); assert.equal(s.uncertain, true);
    });
    check('text count truncation preserves text order/identity and marks summary context incomplete', () => {
      const value = read([user, answer, call(), result()], { maxMessages: 1 });
      assert.equal(value.messages.length, 1); assert.equal(value.messages[0].messageId, 'answer');
      assert.equal(value.messages[0].userIndex, 0); assert.equal(value.truncated, true);
      assert.equal(value.toolSummary.historyTruncated, true);
    });
    check('large file reads remain bounded and never expand to recover an old call', () => {
      write([call(), entry('huge', 'a', { role: 'user', content: 'X'.repeat(5 * 1024 * 1024) }), result()]);
      const original = fs.readSync; let bytes = 0, value;
      fs.readSync = (...args) => { const n = original(...args); bytes += n; return n; };
      const started = performance.now();
      try { value = readSessionMessages(file); } finally { fs.readSync = original; }
      metrics.largeFileReadMs = Number((performance.now() - started).toFixed(3));
      metrics.largeFileBytes = fs.statSync(file).size; metrics.largeFileReadBytes = bytes;
      assert.equal(bytes, 4 * 1024 * 1024);
      assert.equal(value.truncated, true); assert.deepEqual(value.toolSummary.items, []);
      assert.ok(Buffer.byteLength(JSON.stringify(value)) < 12 * 1024);
    });
    check('unauthorized session/cwd/file proofs reject the complete payload', () => {
      write([call(), result()]); const st = fs.statSync(file);
      const proof = { sessionId: 'fixture-session', cwd: root, sessionIdentity: { dev: st.dev, ino: st.ino, birthtimeMs: st.birthtimeMs } };
      assert.equal(readSessionMessages(file, { expected: proof }).ok, true);
      for (const expectedProof of [{ ...proof, sessionId: 'foreign' }, { ...proof, cwd: path.join(root, 'foreign') },
        { ...proof, sessionIdentity: { ...proof.sessionIdentity, ino: 0 } }]) {
        assert.deepEqual(readSessionMessages(file, { expected: expectedProof }), { ok: false, code: 'history_unavailable' });
      }
    });
    check('native branch projection isolates sibling tools and repeated user ordinals', () => {
      const entries = [
        entry('root', null, { role: 'user', content: 'root' }),
        entry('old-u', 'root', { role: 'user', content: 'same prompt' }),
        call('reused-call', 'write', 'old-call', 'old-u'),
        result('reused-call', false, 'old-result', 'old-call', 'write'),
        { type: 'model_change', id: 'selected-model', parentId: 'root', timestamp: '2026-10-27T00:00:00Z', provider: 'fixture', modelId: 'fixture' },
        entry('active-u', 'selected-model', { role: 'user', content: 'same prompt' }),
        call('reused-call', 'read', 'active-call', 'active-u'),
        result('reused-call', false, 'active-result', 'active-call'),
        entry('active-answer', 'active-result', { role: 'assistant', content: [{ type: 'text', text: 'active answer' }] }),
        { type: 'session_info', id: 'name', parentId: 'active-answer', timestamp: '2026-10-27T00:00:00Z', name: 'fixture' },
      ];
      const value = read(entries, { nativeBranch: true });
      assert.equal(value.ok, true);
      assert.deepEqual(value.messages.map(m => [m.messageId, m.userIndex]), [['root', 0], ['active-u', 1], ['active-answer', 1]]);
      assert.deepEqual(value.toolSummary.items, [expected('read', 'completed', 2)]);
      assert.equal(value.toolSummary.uncertain, false);
      assert.equal(JSON.stringify(value.execution).includes('"write"'), false);
      const capped = read(entries, { nativeBranch: true, maxMessages: 1 });
      assert.deepEqual(capped.messages.map(m => [m.messageId, m.userIndex]), [['active-answer', 1]]);
      assert.equal(capped.truncated, true);
      assert.equal(capped.toolSummary.items[0].messagePosition, null);
    });
    check('native tail branch keeps only a contiguous suffix without claiming a user ordinal', () => {
      const entries = [entry('large-root', null, { role: 'user', content: 'X'.repeat(5000) }),
        entry('old-u', 'large-root', { role: 'user', content: 'ABANDONED_SUFFIX' }),
        entry('old-a', 'old-u', { role: 'assistant', content: [{ type: 'text', text: 'ABANDONED_ANSWER' }] }),
        entry('active-u', 'large-root', { role: 'user', content: 'active suffix' }),
        call('suffix-call', 'read', 'active-call', 'active-u'),
        result('suffix-call', false, 'active-result', 'active-call'),
        entry('active-a', 'active-result', { role: 'assistant', content: [{ type: 'text', text: 'active suffix answer' }] })];
      const maxBytes = Buffer.byteLength(entries.slice(1).map(e => JSON.stringify(e)).join('\n') + '\n') + 16;
      const value = read(entries, { nativeBranch: true, maxBytes });
      assert.equal(value.ok, true); assert.equal(value.truncated, true);
      assert.deepEqual(value.messages.map(m => [m.messageId, m.userIndex]), [['active-u', null], ['active-a', null]]);
      assert.deepEqual(value.toolSummary.items, [expected('read', 'completed', 1)]);
      assert.equal(value.toolSummary.historyTruncated, true); assert.equal(value.toolSummary.uncertain, true);
      assert.equal(JSON.stringify(value).includes('ABANDONED'), false);
    });
    check('native branch rejects malformed identity and foreign headers instead of falling back to append order', () => {
      for (const records of [
        [user, '{"broken":'],
        [user, entry('u', null, { role: 'user', content: 'duplicate' })],
        [user, entry('orphan', 'absent', { role: 'user', content: 'orphan' })],
        [user, entry('forward', 'later', { role: 'user', content: 'forward' }), entry('later', 'u', { role: 'user', content: 'later' })],
        [user, entry('self', 'self', { role: 'user', content: 'self' })],
        [user, { id: 'no-type', parentId: 'u' }],
        [user, { type: 'session', version: 3, id: 'foreign', parentId: 'u', cwd: root }],
      ]) assert.deepEqual(read(records, { nativeBranch: true }), { ok: false, code: 'history_unavailable' });
    });
    check('native v1 linear and v2 tree histories keep their respective ordinal rules', () => {
      for (const version of [1, 2]) {
        write([user, answer]);
        let source = fs.readFileSync(file, 'utf8').replace('"version":3', '"version":' + version);
        if (version === 1) source = source.replace(/,"parentId":(?:null|"u")/g, '');
        fs.writeFileSync(file, source);
        const value = readSessionMessages(file, { nativeBranch: true });
        assert.equal(value.ok, true);
        assert.deepEqual(value.messages.map(m => [m.text, m.userIndex]), [['question', 0], ['answer', 0]]);
      }
    });
    check('repeated dormant reads never change native bytes or start a process', () => {
      write([call(), result()]); const before = fs.readFileSync(file);
      const cp = require('node:child_process'), original = cp.spawn;
      cp.spawn = () => { throw Error('history must not spawn'); };
      try { for (let i = 0; i < 5; i++) assert.equal(readSessionMessages(file).toolSummary.items[0].status, 'completed'); }
      finally { cp.spawn = original; }
      assert.deepEqual(fs.readFileSync(file), before);
    });
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  if (process.env.Z53_PROJECTION_OUTPUT) fs.writeFileSync(process.env.Z53_PROJECTION_OUTPUT, JSON.stringify({ checks, assertions,
    failed: 0, metrics }, null, 2) + '\n');
  console.log(`History tool summary: ${checks}/${checks} cases; ${assertions}/${assertions} assertions; skipped=0`);
})().catch(e => { console.error(e); process.exitCode = 1; });
