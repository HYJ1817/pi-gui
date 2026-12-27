'use strict';
const assert = require('node:assert/strict');

// Real hold timer, real pointer submission and the production confirmation.
// Only the Runtime/Pi receipts are injected, after recording the pending UI.
async function restartDuringHold({ i, trial, state, call, page, send, capture, delay, until, pointer, seed, check }) {
  const en = i === 1 || i === 2;
  const text = en ? 'Review the example' : '回头核对一下示例';
  const draft = en ? 'Keep this draft' : '保留这条草稿';
  const actionList = () => state.calls.map(c => c.action).filter(action => action.startsWith('restart'));
  const visible = () => page(() => !document.querySelector('#confirmLayer').hidden);
  const controls = () => page(() => {
    const card = document.querySelector('#confirmCard');
    return {
      visible: !document.querySelector('#confirmLayer').hidden,
      body: card.querySelector('#ui4ConfirmMessage')?.textContent,
      draft: document.querySelector('#runtimeView .rtc-composer textarea').value,
      overflow: card.scrollWidth - card.clientWidth,
      buttons: [...card.querySelectorAll('button')].map(b => {
        const box = b.getBoundingClientRect(), x = Math.round(box.left + box.width / 2), y = Math.round(box.top + box.height / 2);
        return { label: b.innerText, danger: b.classList.contains('danger'), disabled: b.disabled, focus: b === document.activeElement,
          hit: b.contains(document.elementFromPoint(x, y)), x, y };
      }),
    };
  });
  const stage = async name => {
    await delay(270);
    const snap = await controls();
    snap.screenshot = await capture(trial.id + '-' + name);
    trial.stages[name] = snap;
    check(snap.draft === draft && !snap.overflow, 'preserve draft and fit card ' + name);
    return snap;
  };
  const click = async button => {
    assert.ok(button?.hit && !button.disabled);
    await pointer('mouseMoved', button);
    for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, button, { button: 'left', clickCount: 1 });
  };
  async function activity(value) {
    state.item.activity = value;
    state.item.eventSequence = (await call('snapshot')).cursor;
    await seed();
  }
  const fixture = state.restart = { checks: 0, busy: false, text };
  const id = 'first-prompt';
  await call('emit', { type: 'execution_submission', command: 'prompt', id });
  await call('emit', { type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
  await call('emit', { type: 'agent_start', generationRequestId: id });
  await activity('running');
  await call('emit', { type: 'message_start', generationRequestId: id,
    message: { role: 'user', content: [{ type: 'text', text: 'A006 · Continue.' }] } });
  await page(() => document.querySelector('#runtimeView .rtc-composer textarea').focus());
  await send('Input.insertText', { text });
  const start = Date.now();
  await click(await call('point', '#runtimeView .rtc-enqueue'));
  await until(() => page(() => !!document.querySelector('.rtc-queue-cancel')), 'actual queued row');
  await call('emit', { type: 'message_end', generationRequestId: id,
    message: { role: 'assistant', content: [{ type: 'text', text: 'A007 · Done.' }], stopReason: 'stop' } });
  await call('emit', { type: 'agent_settled', generationRequestId: id, aborted: false,
    generationResult: { requestId: id, outcome: 'success', hasVisibleOutput: true } });
  await activity('idle');
  await page(() => document.querySelector('#runtimeView .rtc-composer textarea').focus());
  await send('Input.insertText', { text: draft });
  const release = state.hold('command');
  await call('restart');
  await until(visible, 'restart dialog');
  const before = await stage('before');
  check(before.buttons.length === 2 && before.buttons[1].danger && before.buttons[0].focus, 'explicit initial decision');
  await delay(Math.max(0, 8000 - (Date.now() - start)));
  await until(() => fixture.promptId, 'held prompt sent after expiry');
  trial.elapsedMs = Date.now() - start;
  const pending = await stage('pending');
  check(pending.visible && pending.buttons.length === 2 && pending.buttons[0].focus && pending.buttons[0].hit
    && pending.buttons[1].disabled && !pending.buttons.some(b => b.danger), 'expiry keeps cancel and disables recheck while sending');
  assert.deepEqual(actionList(), ['restart-impact']);
  await call('emit', { type: 'response', command: 'prompt', id: fixture.promptId, success: true, data: { disposition: 'started' } });
  release();
  await until(() => state.calls.some(c => c.action === 'command' && c.returnOrder), 'prompt receipt');
  const changed = await stage('changed');
  check(changed.visible && changed.buttons.length === 2 && changed.buttons[0].focus
    && changed.buttons.every(b => !b.danger && !b.disabled && b.hit)
    && changed.buttons[1].label === (en ? 'Recheck' : '重新核对'), 'settlement enables only a new check and cancel');
  if (!changed.visible) return;
  if (i === 0) {
    await click(changed.buttons[0]);
  } else if (i === 1) {
    state.owner.runtimeGeneration = 'replacement';
    await seed('ready');
  } else {
    fixture.busy = i === 3;
    await click(changed.buttons[1]);
    await until(() => fixture.checks === 2, 'second preflight');
    assert.deepEqual(actionList(), ['restart-impact', 'restart-impact']);
    if (fixture.busy) {
      const fresh = await stage('fresh');
      check(fresh.visible && fresh.buttons[0].focus && fresh.buttons[1].danger, 'new impact requires a fresh decision');
      await click(fresh.buttons[1]);
    }
  }
  await until(() => page(() => typeof reading.restarted === 'boolean'), 'decision returned');
  const after = await stage('end');
  check(!after.visible && (await page(() => reading.restarted)) === (i === 3), 'only fresh explicit confirmation restarts');
  assert.deepEqual(actionList(), ['restart-impact', ...(i >= 2 ? ['restart-impact'] : []), ...(i === 3 ? ['restart'] : [])]);
  assert.equal(state.calls.filter(c => c.action === 'command').length, 1);
}

module.exports = { restartDuringHold };
