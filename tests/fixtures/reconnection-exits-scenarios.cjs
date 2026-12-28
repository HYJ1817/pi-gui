'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const epoch = 12;
const ids = ['A', 'B'];
const drafts = { A: 'A · 未发送的草稿', B: 'B · Unsent draft' };
const approvalDraft = 'A · approval draft';
const views = [
  ['wide-light-zh', 1320, 820, 'light', 'zh-CN'],
  ['wide-dark-en', 1320, 820, 'dark', 'en'],
  ['narrow-light-en', 700, 600, 'light', 'en'],
  ['narrow-dark-zh', 700, 600, 'dark', 'zh-CN'],
];

// Shape: server/runtime-registry.js owner, summary and events. A is waiting
// without an answer. B makes progress despite the pending A read.
function createBackend(config, cwd, calls) {
  const en = config.language === 'en';
  const scope = { projectId: config.id, repoId: 'repo', workspaceId: 'main', workspaceEpoch: 'one' };
  const backendInstance = 'offline';
  const approvals = {};
  const frames = [];
  const items = ids.map(conversationId => {
    const id = conversationId;
    const owner = { backendInstance, ...scope, conversationId, runtimeId: 'runtime-' + id,
      runtimeGeneration: 'generation-' + id, sessionId: 'native-' + id };
    const execution = { branchEpoch: 0, startSequence: 0, observedAt: Date.now() };
    const title = id + (en ? ' · Review the project changes' : ' · 核对项目改动');
    const message = { role: 'user', content: [{ type: 'text', text: title }], timestamp: Date.now() };
    const events = [{ type: 'agent_start' }, { type: 'turn_start' },
      { type: 'message_start', message }, { type: 'message_end', message }];
    if (id === 'A') {
      const input = config.reason === 'read_timeout';
      approvals.A = { type: 'extension_ui_request', method: input ? 'input' : 'confirm', id: 'approval-A',
        title: input ? (en ? 'A · Review note' : 'A · 核对备注') : (en ? 'A · Allow this check?' : 'A · 是否允许这次核对？') };
      events.push(approvals.A);
    } else events.push({ type: 'message_start', message: { role: 'assistant', content: [], timestamp: Date.now() } });
    events.forEach((event, i) => frames.push({ type: 'runtime_event', owner, execution,
      eventSequence: i + 1, event: { ...event, bridgeRun: 1 } }));
    return { owner, conversationId, title, nativeSessionId: owner.sessionId, workspace: { ...scope, cwd },
      kind: 'project', lifecycle: 'ready', activity: 'running', eventSequence: events.length, revision: 7,
      hasHistory: false, execution, stopTarget: randomUUID() };
  });
  const [a, b] = items;
  const registry = { ok: true, backendInstance, liveCount: 2, totalCount: 2, items };
  const initial = { registry, frames };
  const text = en ? 'B-REPLY · The second session is still running.' : 'B-REPLY · 第二个会话仍在执行。';
  const partial = { role: 'assistant', content: [{ type: 'text', text }], timestamp: Date.now() };
  approvals.B = { type: 'extension_ui_request', method: 'confirm', id: 'approval-B',
    title: en ? 'B · Allow this check?' : 'B · 是否允许这次核对？' };
  const updates = [{ type: 'message_update', message: partial,
    assistantMessageEvent: { type: 'text_delta', delta: text, partial, contentIndex: 0 } }, approvals.B]
    .map((event, i) => ({ type: 'runtime_event', owner: b.owner, execution: b.execution,
      eventSequence: b.eventSequence + i + 1, event: { ...event, bridgeRun: 1 } }));
  const progressed = { ...b, eventSequence: updates.at(-1).eventSequence, revision: 8 };
  const old = Promise.withResolvers(), retry = Promise.withResolvers(), stop = Promise.withResolvers();
  const count = (action, id) => calls.filter(c => c.action === action && (!id || c.id === id)).length;
  async function respond(request, url) {
    if (url.pathname === '/api/diagnostics') return Response.json({ ok: false });
    if (url.pathname === '/api/prompt-suggestions/settings' && request.method === 'GET') {
      return Response.json({ ok: true, enabled: false, revision: 1, instance: '11111111-2222-4333-8444-555555555555' });
    }
    assert.equal(url.pathname + url.search, '/api/runtime-sessions');
    if (request.method === 'GET') {
      calls.push({ action: 'snapshot' });
      return Response.json({ ...registry, items: [a, progressed] });
    }
    assert.equal(request.method, 'POST');
    const body = await request.json();
    const id = body.owner?.conversationId, action = body.command?.type || body.action;
    const call = { action, id, owner: body.owner, cursor: body.cursor, stopTarget: body.stopTarget };
    calls.push(call);
    const item = id === 'A' ? a : progressed;
    assert.deepEqual(body.owner, item.owner);
    let response;
    if (action === 'events') {
      const first = count(action, id) === 1;
      const cursor = id === 'B' && first ? b.eventSequence : item.eventSequence;
      assert.deepEqual(body, { action: 'events', owner: item.owner, cursor });
      // Another client resolves A's approval before retry. The obsolete
      // reply would resurrect it even with equal owner and event cursor.
      response = Response.json({ ok: true, item, owner: item.owner, historyRequired: false, cursor: item.eventSequence,
        approvals: id === 'A' && !first ? [] : [approvals[id]], events: id === 'B' && first ? updates : [] });
      if (id === 'A') await (first ? old : retry).promise;
    } else if (action === 'abort') {
      assert.deepEqual(body, { action: 'command', owner: a.owner, command: { type: 'abort' }, stopTarget: a.stopTarget });
      await stop.promise;
      response = Response.json({ ok: true });
    } else {
      assert.deepEqual(body, { action: 'command', owner: b.owner,
        command: { type: 'extension_ui_response', id: approvals.B.id, confirmed: true } });
      response = Response.json({ ok: true });
    }
    call.returnOrder = calls.filter(c => c.returnOrder).length + 1;
    return response;
  }
  const stopping = { ...a, activity: 'stopping', revision: 9, stop: { pending: true, state: 'stopping' } };
  return { initial, respond, count, old, retry, stop, a, b,
    stopping: [{ type: 'runtime_state', owner: a.owner, item: stopping }],
    release() { old.resolve(); retry.resolve(); stop.resolve(); } };
}

async function until(check, label) {
  const deadline = Date.now() + 8000;
  do {
    const result = await check();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  throw Error('timeout: ' + label);
}

function checkPanel(state, config, waiting) {
  const panel = state.panel, en = config.language === 'en';
  assert.equal(state.overflow, 0);
  assert.equal(panel.count, 1);
  assert.equal(panel.button.label, waiting ? (en ? 'Stop waiting' : '结束等待') : (en ? 'Check again' : '重新核对'));
  assert.match(panel.status, waiting ? /正在核对|Checking sessions/ : /执行状态未知|status unknown/i);
  assert.ok(panel.sameButton && panel.button.focus && panel.button.ring, 'keep keyboard focus on the original action');
  assert.match(panel.outline, /solid 2px|2px solid/);
  assert.equal(panel.offset, '2px');
  for (const box of [panel.box, panel.statusBox, panel.button.box]) {
    assert.ok(box?.inside && !box.clipped && box.hit, 'unclipped and hit-testable banner');
  }
  const outer = panel.box, button = panel.button.box;
  assert.ok(Math.min(button.left - outer.left, button.top - outer.top,
    outer.left + outer.width - button.left - button.width, outer.top + outer.height - button.top - button.height) >= 4,
  'space for the entire focus ring');
  for (const name of ['draft', 'stop', 'approve']) assert.ok(!panel.coverage[name]?.covered, 'banner covered ' + name);
  assert.ok(panel.colors.bg[3] === 255 && panel.contrast >= 4.5 && panel.statusContrast >= 4.5 &&
    panel.ringContrast >= 3, 'AA text and focus contrast');
}

async function exercise({ report, workspace, render, call, send, capture, save }) {
  const pointer = (type, { x, y }) => send('Input.dispatchMouseEvent', { type, x, y,
    ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
  const click = async (name, disabled = false) => {
    const p = await call('point', name);
    // Disabled .btn uses pointer-events:none. Exercise its real coordinates
    // and check that no request was issued, including on repeated Stop.
    assert.ok(p?.inside && (disabled || p.hit), 'unreachable ' + name);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await pointer(type, p);
  };
  async function key(key, shift = false) {
    const code = { Tab: 9, Enter: 13, Escape: 27 }[key];
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key, code: key, modifiers: shift ? 8 : 0, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}),
    });
  }
  const snap = () => call('snapshot');
  const log = () => call('log');
  for (const [name, width, height, theme, language] of views) {
    for (const reason of ['cancelled', 'read_timeout', 'round_timeout']) {
      const id = name + '-' + reason;
      const config = { id, reason, width, height, theme, language, scale: width === 700 && reason === 'round_timeout' ? 125 : 100,
        readTimeoutMs: reason === 'read_timeout' ? 2600 : 10000, roundTimeoutMs: reason === 'round_timeout' ? 2600 : 15000 };
      const trial = { id, config, calls: [], stages: {}, observations: [], passed: false };
      report.cases.push(trial);
      const backend = createBackend(config, workspace, trial.calls);
      const { a, b, count } = backend;
      const stage = async (name, screenshot = false) => {
        trial.step = name;
        await call('paint');
        const state = trial.stages[name] = await snap();
        if (screenshot) state.screenshot = await capture(id + '-' + name);
        if (state.panel) {
          const covered = Object.entries(state.panel.coverage).filter(([, box]) => box?.covered).map(([key]) => key);
          if (covered.length) trial.observations.push({ stage: name, covered });
        }
        if (!state.transport.online && state.approvalButtons.some(button => !button.disabled)) {
          trial.observations.push({ stage: name, approvalControlsEnabled: true });
        }
        if (['offline', 'waiting', 'failed', 'retry', 'blockedSibling'].includes(name)) {
          const form = reason === 'read_timeout' && name !== 'blockedSibling';
          assert.equal(state.approvalButtons.length, form ? 2 : 3, name + ' pending approval');
          assert.ok(state.approvalButtons.every(button => button.disabled), name + ' blocks all approval actions');
          assert.ok(state.stop.disabled && state.send.disabled && !state.draft.disabled, name + ' transport gate');
          if (form) {
            assert.ok(state.approvalEditable);
            assert.equal(state.approvalInput, name === 'offline' ? '' : approvalDraft);
          }
        }
        return state;
      };
      function checkReads(n) {
        assert.equal(count('snapshot'), n);
        for (const id of ids) assert.equal(count('events', id), n);
        assert.equal(trial.calls.length, n * 3, 'only recovery reads');
      }
      try {
        console.log(id);
        trial.actual = await render(config, backend);
        const actual = trial.actual;
        assert.deepEqual([actual.width, actual.height, actual.theme, actual.language, actual.scale],
          [width, height, theme, language, config.scale]);
        for (const sheet of ['/tokens.css', '/ui/primitives.css', '/styles.css', '/runtime-conversation.css']) {
          assert.ok(actual.css.includes(sheet), sheet);
        }
        for (const id of ['B', 'A']) {
          await call('select', id);
          await call('paint');
          await click('draft');
          await send('Input.insertText', { text: drafts[id] });
        }
        const initial = await stage('initial');
        assert.equal(initial.input, drafts.A);
        assert.equal(initial.b.draft, drafts.B);
        assert.ok(!initial.stop.disabled && initial.approve?.box?.hit);
        assert.notEqual(a.stopTarget, b.stopTarget);
        await call('disconnect', epoch - 1);
        const offline = await stage('offline');
        assert.ok(!offline.transport.online && !offline.classic.online && !offline.panel);
        assert.ok(offline.stop.disabled && offline.send.disabled && !offline.draft.disabled);
        await click('approve', offline.approve.disabled);
        await click('stop', true);
        if (reason === 'read_timeout') {
          await click('approvalInput');
          await send('Input.insertText', { text: approvalDraft });
        }
        await click('draft');
        await key('Escape');
        await key('Enter');
        assert.equal(trial.calls.length, 0);
        await call('start', epoch);
        await until(() => count('events', 'A') === 1, 'old A request');
        await call('join');
        await until(async () => (await snap()).panel, 'delayed action');
        // Reach the appended action via the real tab order, then reverse and return.
        for (let n = 0; n < 60 && !await call('focused', 'exit'); n++) await key('Tab');
        assert.ok(await call('focused', 'exit'), 'Tab reaches exit');
        await key('Tab', true);
        assert.ok(!await call('focused', 'exit'), 'Shift+Tab leaves exit');
        await key('Tab');
        const waiting = await stage('waiting', true);
        checkPanel(waiting, config, true);
        assert.ok(!waiting.transport.online && waiting.transport.recovering && waiting.classic.recovering);
        assert.ok(waiting.stop.disabled && waiting.send.disabled && waiting.input === drafts.A);
        assert.ok(waiting.b.text.includes('B-REPLY') && !waiting.a.text);
        assert.deepEqual(waiting.a.approvals, ['approval-A']);
        checkReads(1);
        if (reason === 'cancelled') await key('Enter');
        await until(async () => (await snap()).transport.failed, reason);
        const failed = await stage('failed', true);
        checkPanel(failed, config, false);
        assert.match(failed.panel.status, {
          cancelled: /已结束等待|Stopped waiting/, read_timeout: /读取会话超时|read timed out/,
          round_timeout: /会话核对超时|check timed out/,
        }[reason]);
        assert.ok(!failed.transport.online && !failed.transport.recovering && failed.classic.online && !failed.classic.recovering);
        assert.ok(failed.stop.disabled && failed.send.disabled && !failed.draft.disabled);
        assert.equal(failed.transport.frozenAt, offline.transport.frozenAt);
        const first = await log();
        trial.bannerDelayMs = first.appeared - first.rounds[0].start;
        assert.ok(trial.bannerDelayMs >= 349, 'no flash during first 350ms');
        assert.deepEqual(first.failures, [reason]);
        assert.equal(first.joined, false);
        assert.deepEqual(first.rounds.map(r => r.result), [false]);
        assert.ok(first.reads.some(r => r.hold && !r.done && r.aborted && r.reason === reason));
        await delay(600); // beyond the old 500ms automatic retry
        checkReads(1);
        if (reason === 'cancelled') await key('Enter');
        else {
          await call('select', 'B');
          const blocked = await stage('blockedSibling', true);
          assert.ok(blocked.output && blocked.input === drafts.B && blocked.panel.button.box.hit);
          await click('approve', true);
          await call('select', 'A');
          await call('paint');
          checkReads(1);
          const point = await call('point', 'exit');
          await pointer('mouseMoved', point);
          await delay(190);
          const hover = await stage('hover');
          assert.ok(hover.panel.hover && hover.panel.contrast >= 4.5);
          await pointer('mousePressed', point);
          await delay(190);
          const pressed = await stage('pressed');
          assert.ok(pressed.panel.pressed && pressed.panel.contrast >= 4.5);
          await pointer('mouseReleased', point);
        }
        await until(() => count('events', 'A') === 2 && count('events', 'B') === 2, 'fresh A and B reads');
        const retry = await stage('retry');
        assert.ok(retry.transport.recovering && !retry.transport.online && retry.stop.disabled && retry.send.disabled);
        assert.equal(retry.transport.frozenAt, offline.transport.frozenAt);
        assert.ok(retry.panel.sameButton && retry.panel.button.box.hit);
        checkReads(2);
        backend.retry.resolve();
        await until(async () => (await snap()).transport.online, 'same epoch retry');
        const success = await stage('success', true);
        assert.ok(!success.panel && !success.stop.disabled && success.stop.box.hit);
        assert.ok(success.transport.readOnly && success.classic.online && !success.classic.recovering);
        assert.ok(!success.transport.recovering && !success.transport.failed && success.transport.frozenAt === null);
        assert.deepEqual(success.a.approvals, []);
        assert.deepEqual(success.b.approvals, ['approval-B']);
        assert.equal(success.a.draft, drafts.A);
        assert.equal(success.b.draft, drafts.B);
        assert.equal(success.input, drafts.A);
        assert.deepEqual(success.a.owner, a.owner);
        assert.deepEqual(success.b.owner, b.owner);
        const done = await log();
        assert.deepEqual(done.rounds.map(r => [r.epoch, r.result]), [[epoch, false], [epoch, true]]);
        assert.deepEqual(done.ready, [], 'manual recheck cannot open a startup project');
        assert.ok(done.reads.some(r => r.hold && !r.done), 'old request still pending after retry success');
        checkReads(2);
        backend.old.resolve();
        await until(async () => (await log()).reads.some(r => r.hold && r.done && r.ok), 'old A reply consumed by API');
        const late = await stage('late');
        for (const field of ['transport', 'classic', 'counts', 'selected', 'panel', 'a', 'b', 'input', 'stop', 'approve']) {
          assert.deepEqual(late[field], success[field], 'late response changed ' + field);
        }
        await call('select', 'B');
        const sibling = await stage('sibling', true);
        assert.ok(sibling.output && sibling.selected === 'B' && sibling.input === drafts.B);
        assert.ok(sibling.approve?.box?.hit && !sibling.approve.disabled);
        assert.ok(sibling.approvalButtons.length === 3 && sibling.approvalButtons.every(button => !button.disabled));
        assert.equal(sibling.stop.disabled, false);
        await call('select', 'A');
        const returned = await stage('return');
        assert.ok(returned.selected === 'A' && !returned.output && !returned.a.text && returned.stop.box.hit);
        assert.equal(returned.a.saved, drafts.A);
        assert.equal(returned.b.saved, drafts.B);
        checkReads(2);
        await click('stop');
        await until(() => count('abort') === 1, 'first stop');
        const stopping = await stage('stopping', true);
        assert.ok(stopping.stop.disabled);
        await call('select', 'B');
        const pendingSibling = await stage('pendingSibling');
        assert.ok(pendingSibling.output && !pendingSibling.stop.disabled && !pendingSibling.approve.disabled);
        await call('select', 'A');
        assert.ok((await stage('pendingReturn')).stop.disabled);
        await click('stop', true);
        await click('draft');
        await key('Escape');
        await call('apply', backend.stopping);
        backend.stop.resolve();
        await call('select', 'B');
        await call('paint');
        assert.equal(count('abort'), 1);
        assert.equal(trial.calls.length, 7);
        assert.equal(trial.calls.at(-1).stopTarget, a.stopTarget);
        await click('approve');
        await until(async () => !(await snap()).b.approvals.length, 'explicit B approval');
        const final = await stage('final');
        assert.equal(count('extension_ui_response', 'B'), 1);
        assert.equal(count('abort', 'A'), 1);
        assert.equal(trial.calls.length, 8);
        assert.equal(final.a.activity, 'stopping');
        assert.equal(final.a.draft, drafts.A);
        assert.equal(final.b.draft, drafts.B);
        assert.equal(final.input, drafts.B);
        trial.log = await log();
        assert.equal(trial.log.inputs.filter(e => e.trusted && e.type === 'click' && e.target === 'stop').length, 1);
        assert.equal(trial.log.inputs.filter(e => e.trusted && e.type === 'click' && e.target === 'exit').length,
          reason === 'cancelled' ? 2 : 1);
        assert.equal(trial.log.inputs.filter(e => e.trusted && e.type === 'input' && e.target === 'draft').length, 2);
        assert.equal(trial.log.inputs.filter(e => e.trusted && e.type === 'click' && e.target === 'approve').length, 1);
        trial.passed = true;
      } catch (error) {
        trial.failure = String(error.stack).slice(0, 1500);
        console.error(id, trial.step, trial.failure);
        try {
          trial.log = await log();
          await stage('error', true);
        } catch { /* retain the original renderer error */ }
      } finally {
        backend.release();
        await call('dispose').catch(() => {});
        save();
      }
    }
  }
}

module.exports = { exercise };
