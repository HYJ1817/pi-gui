'use strict';
const assert = require('node:assert/strict');
const { tag, createBackend } = require('./history-reading-backend.cjs');

const sequence = (first, count = 20, prefix = 'A') => Array.from({ length: count }, (_, i) => tag(first + i, prefix));
const samePage = (snapshot, first, prefix) => snapshot.page && snapshot.count === 20 && snapshot.visible !== null
  && sequence(first, 20, prefix).every((label, i) => snapshot.sequence[i] === label);
const samePosition = (a, b) => a.visible && a.visible === b.visible && a.messageId && a.messageId === b.messageId
  && Math.abs(a.offset - b.offset) <= 1;
const sameReading = (a, b) => samePosition(a, b) && a.focus === b.focus && b.focusHit;
const frozenReading = (a, b) => samePosition(a, b) && a.focus === 'next' && b.focus === a.focus
  && !b.focusHit && b.controls.next?.disabled && b.controls.next.exposed;
const noRetry = snap => snap.controls.recheck?.hidden && snap.controls.recheck.disabled && !snap.controls.recheck.hit;

async function exercise({ report, backend, call, page, render, capture, send, save, delay }) {
  const matrix = [
    { id: 'wide-light-zh', width: 1320, height: 820, theme: 'light', language: 'zh-CN', scale: 100 },
    { id: 'wide-dark-en', width: 1320, height: 820, theme: 'dark', language: 'en', scale: 100 },
    { id: 'narrow-light-en', width: 700, height: 600, theme: 'light', language: 'en', scale: 100 },
    { id: 'narrow-dark-zh', width: 700, height: 600, theme: 'dark', language: 'zh-CN', scale: 100 },
  ];
  let config, trial, state;
  const until = async (check, why) => {
    const limit = Date.now() + 5000;
    do {
      const value = await check();
      if (value) return value;
      await delay(25);
    } while (Date.now() < limit);
    throw Error('timeout ' + why);
  };
  const check = (pass, label) => {
    trial.assertions++;
    if (!pass) trial.failures.push(label);
  };
  const snapshot = () => call('snapshot');
  const stage = async (name, screenshot = false) => {
    await call('paint');
    const result = await snapshot();
    trial.stages[name] = result;
    if (screenshot) result.screenshot = await capture(trial.id + '-' + name);
    return result;
  };
  const seed = async (phase, advance = true) => {
    if (phase) state.phase(phase);
    if (advance) state.item.revision++;
    await call('seed', [state.item]);
  };
  const pointer = (type, { x, y }, fields = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...fields });
  const wheel = async (deltaY, interrupt = false) => {
    const point = await call('point', '#runtimeView .rtc-output');
    assert.ok(point?.hit, 'scroll target obscured');
    const before = await snapshot();
    const count = before.inputCount;
    await pointer('mouseWheel', point, { deltaX: 0, deltaY });
    const event = await until(() => page(n => reading.inputs.slice(n).find(e => e.type === 'wheel'), count), 'trusted wheel');
    assert.ok(event.trusted && event.dy === deltaY);
    // Normal passive wheel events can arrive after the compositor has moved.
    // During an active jump the product listens synchronously to intercept it.
    const origin = interrupt ? event.scrollTop : before.scrollTop;
    await until(async () => Math.sign((await snapshot()).scrollTop - origin) === Math.sign(deltaY), 'wheel movement');
    await call('paint');
    return event.scrollTop;
  };
  const click = async key => {
    const selector = key === 'jump' ? '#runtimeView .scroll-bottom' : '[data-history-page="' + key + '"]';
    const p = await call('point', selector);
    assert.ok(p?.hit, 'unreachable ' + key);
    const n = await page(() => reading.inputs.length);
    await pointer('mouseMoved', p);
    for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, p, { button: 'left', clickCount: 1 });
    const trusted = await page((n, target) => reading.inputs.slice(n).some(e => e.type === 'click' && e.target === target && e.trusted),
      n, key === 'jump' ? 'scroll-bottom' : key);
    assert.ok(trusted, 'missed real ' + key + ' click');
  };
  const key = async (key, shift = false) => {
    const code = { Enter: 13, Tab: 9, Home: 36, End: 35 }[key];
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key, code: key, modifiers: shift ? 8 : 0, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}),
    });
    await call('paint');
  };
  async function open(phase, { change, branchEpoch, ...options } = {}) {
    state = backend.create(trial.id, config, phase, options);
    if (branchEpoch !== undefined) state.item.execution.branchEpoch = branchEpoch;
    trial.calls = state.calls;
    const release = change && state.hold('native');
    await seed(null, false);
    await call('select', state.id);
    if (change) {
      await until(() => state.calls.some(r => r.action === 'native'), 'pending history read');
      try { await seed(change === 'handoff' ? 'starting' : null); } finally { release(); }
    }
    if (phase === 'ready') await call('hydrate');
    const count = options.count || 320;
    await until(async () => (await snapshot()).count === Math.min(count, 240), 'initial messages');
    await page(() => document.fonts.ready.then(() => reading.paint()));
    const initial = await stage('initial');
    check(initial.selected === state.id && initial.first === tag(Math.max(0, count - 240)) && initial.last === tag(count - 1), 'recent timeline boundaries');
    return initial;
  }
  async function earlier() {
    const before = await snapshot();
    if (before.scrollTop > 0) await wheel(-before.scrollHeight);
    await until(async () => (await snapshot()).controls.earlier?.hit, 'earlier visible');
    await click('earlier');
    await until(async () => (await snapshot()).page, 'first page');
    const first = await stage('entered', trial.group === 'recovery');
    trial.entered = samePage(first, 0);
    check(trial.entered && first.focus === 'next' && first.controls.next?.hit, 'enter 0–19 and focus next');
    return first;
  }
  async function run(group, name, fn) {
    trial = { id: config.id + '-' + name, group, assertions: 0, failures: [], stages: {} };
    report.cases.push(trial);
    const inputStart = await page(() => reading.inputs.length);
    try {
      await fn();
    } catch (error) {
      trial.failures.push(String(error.stack).split('\n').slice(0, 4).join('\n'));
      try { await stage('failure', true); } catch (e) { trial.failures.push(e.message); }
    } finally {
      state?.releaseAll();
      trial.input = await page(n => reading.inputs.slice(n), inputStart);
      check(trial.input.every(e => e.trusted), 'trusted input');
      console.log(trial.id, trial.failures.length ? trial.failures.join(' | ') : 'passed');
      save();
    }
  }
  async function paging(group, timing) {
    const stable = group === 'stable', recovering = group === 'recovery';
    const initial = await open(stable ? 'ready' : recovering ? 'dormant' : 'starting', {
      change: recovering ? 'handoff' : timing === 'in-flight' ? 'revision' : null,
    });
    if (timing === 'before-earlier') await seed();
    await earlier();
    if (timing === 'before-next' || timing === 'noop') await seed(null, timing !== 'noop');
    const before = await stage('beforeNext');
    if (!stable && !recovering) {
      check(before.sameRecord && before.lifecycle === 'starting' && before.cursor === 0 && before.branch === 0
        && before.revision === (group === 'unchanged' ? 1 : 2), 'controlled revision only');
    }
    if (recovering) {
      check(!initial.sameRecord && !before.bound && before.needsNative, 'dormant → starting before response');
      check(before.sourceVisible && before.notice && noRetry(before) && before.controls.recent?.hit
        && before.actions === 0 && before.links === 0 && before.copyButtons > 0, 'identified read-only snapshot with exit');
    }
    await click('next');
    const next = await stage('next', true);
    trial.advanced = samePage(next, 20);
    check(trial.advanced && next.focus === 'next' && next.focusHit, 'advance to 20–39 with focus');
    if (!stable) check(next.actions === 0 && next.links === 0, 'unverified page cannot activate links');
    check(next.overflow <= 1 && Object.values(next.controls).every(b => b.hidden ? b.disabled && !b.hit : b.hit && !b.clipped), 'visible controls without overflow');
    await wheel(170);
    const reading = await stage('reading', recovering);
    check(reading.visible && reading.scrollTop > 0 && reading.focus === 'next', 'reading after wheel');
    if (!stable) {
      await seed('ready');
      const bound = await stage('bound', recovering);
      check(sameReading(reading, bound), 'binding preserves reading');
      await call('hydrate');
    } else await seed();
    const final = await stage('settled', recovering || stable);
    trial.preserved = samePage(final, 20) && sameReading(reading, final) && final.bound && !final.needsNative;
    check(trial.preserved, 'hydration or refresh preserves 20–39, visible ID, offset and focus');
    check(final.links === 1 && !final.controls.recheck, 'verified page renders the current branch link');
    if (!stable) check(!state.calls.some(c => c.action === 'branch-history'), 'execution history reused without a new request');
    if (final.controls.recent?.hit) {
      await click('recent');
      const recent = await stage('recent');
      check(recent.first === 'A080' && recent.last === 'A319' && recent.count === 240 && recent.focus === 'output' && recent.gap <= 1, 'return to live bottom');
    } else check(false, 'recent still actionable');
  }
  async function traverse() {
    await open('ready', { long: true });
    const first = await earlier();
    check(!first.controls.prev && !first.tools.length, 'no previous page or misplaced boundary tool');
    await key('Tab');
    check((await snapshot()).focus === 'recent', 'Tab to recent');
    await key('Tab', true);
    const tabbed = await stage('keyboard', true);
    check(tabbed.focus === 'next' && tabbed.focusVisible && tabbed.focusHit && tabbed.outline.includes('solid'), 'Shift+Tab returns visible focus');
    const visited = [...first.sequence];
    trial.pages = [];
    for (let n = 1; n < 16; n++) {
      await key('Enter');
      const current = await snapshot();
      trial.pages.push([current.first, current.last, current.focus, current.scrollTop, current.tools.length]);
      visited.push(...current.sequence);
      check(samePage(current, n * 20) && current.focus === (n === 15 ? 'prev' : 'next') && current.focusVisible
        && current.focusHit && current.scrollTop === 0, 'keyboard page ' + (n + 1));
      if (n === 1) {
        check(current.tools.length === 1 && current.tools[0].join('/') === 'read/completed', 'tool exactly once at page boundary');
        await stage('tool', true);
        await wheel(650);
        const reading = await stage('long', true);
        check(reading.visible === 'A021' && reading.rowHeight > reading.viewport && reading.paragraph > 1, 'within long message');
        await seed();
        check(sameReading(reading, await stage('refreshed')), 'refresh keeps long message and focus');
        try {
          trial.reflow = await call('enlarge');
          const larger = await stage('larger', true);
          check(larger.rowHeight > reading.rowHeight && larger.scrollHeight > reading.scrollHeight
            && larger.visible === reading.visible && larger.focus === reading.focus && larger.focusHit
            && larger.paragraph === reading.paragraph && Math.abs(larger.paragraphOffset - reading.paragraphOffset) <= 1,
          '120% font reflow anchors the same paragraph');
          check(larger.overflow <= 1 && Object.values(larger.controls).every(b => b.hidden || b.hit && !b.clipped), 'scaled controls remain reachable');
        } finally { await call('applyFontScale', 100); }
        await call('paint');
      } else check(!current.tools.length, 'no duplicate read action, page ' + (n + 1));
    }
    assert.deepEqual(visited, sequence(0, 320));
    const last = await stage('last', true);
    check(!last.controls.next && last.controls.prev?.hit, 'last page has previous only');
    // Use the real button at full input cadence. Its left edge stays stable
    // through each interior navigation. Never re-focus it from the fixture.
    for (let n = 14; n >= 0; n--) {
      await click('prev');
      const current = await snapshot();
      trial.pages.push([current.first, current.last, current.focus, current.scrollTop, current.tools.length]);
      check(samePage(current, n * 20) && current.focus === (n ? 'prev' : 'next') && current.focusHit,
        'continuous pointer return to page ' + (n + 1));
    }
    await click('recent');
    const latest = await stage('latest');
    check(!latest.page && latest.focus === 'output' && latest.last === 'A319' && latest.gap <= 1, 'exit from page one');
  }
  async function stream() {
    await open('ready', { long: true });
    await call('start');
    await call('delta', 'A321 · In progress.');
    await call('paint');
    try { await until(async () => (await snapshot()).gap <= 1, 'initial bottom follow'); }
    catch (error) {
      if (error.message !== 'timeout initial bottom follow') throw error;
      // Keep the failure, but exercise the rest of the stream on affected builds.
      check(false, error.message);
      await stage('missedBottom', true);
    }
    await wheel(-1250);
    const before = await stage('up', true);
    check(before.released && before.visible && before.gap > 1000 && before.jump.shown, 'wheel releases follow during generation');
    const grow = n => call('delta', Array.from({ length: n }, (_, i) => '  \nParagraph ' + i + ' · more output while reading.').join(''));
    await grow(15);
    const added = await stage('growth', true);
    check(added.scrollHeight > before.scrollHeight && added.gap > before.gap && added.released
      && added.visible === before.visible && Math.abs(added.offset - before.offset) <= 1, 'live growth preserves visible anchor');
    await click('jump');
    await until(async () => (await snapshot()).gap <= 1, 'intentional return to bottom');
    const bottom = await stage('back', true);
    check(!bottom.released && bottom.focus === 'output', 'focus and follow restored');
    await grow(8);
    const following = await stage('following', true);
    check(following.scrollHeight > bottom.scrollHeight && following.gap <= 1 && !following.released, 'new live growth follows bottom');
    await wheel(-1250);
    await until(async () => (await snapshot()).jump.hit, 'visible jump button');
    await click('jump');
    await until(async () => { const rec = await snapshot(); return rec.gap < 1180 && rec.gap > 250; }, 'motion in progress');
    await stage('moving');
    const atInput = await wheel(-200, true);
    const taken = await stage('interrupted');
    await grow(4);
    await delay(1000); // Cross the production 900 ms end correction.
    const after = await stage('afterInterrupt', true);
    check(taken.released && after.released && after.gap > 200 && taken.scrollTop < atInput
      && Math.abs(after.scrollTop - taken.scrollTop) <= 1, 'wheel takes over active jump and survives delayed correction');
    await key('End');
    await until(async () => (await snapshot()).gap <= 1, 'End returns to latest');
    await call('end');
    const final = await stage('final');
    check(!final.released && final.gap <= 1 && final.last === 'A321', 'End resumes follow through settlement');
  }
  async function compareFork() {
    await open('dormant', { change: 'handoff' });
    const old = await earlier();
    state.fork();
    assert.deepEqual(state.disk.messages.slice(0, 20).map(m => m.messageId), state.active.messages.slice(0, 20).map(m => m.messageId));
    assert.notEqual(state.disk.messages[20].messageId, state.active.messages[20].messageId);
    await seed('ready');
    await call('hydrate');
    const current = await stage('fork', true);
    check(samePage(old, 0) && !current.page && !current.controls.next && current.first === 'B080' && current.last === 'B319'
      && current.visible?.startsWith('B'), 'shared first page cannot keep old branch navigation');
    check(!state.calls.some(call => call.action === 'branch-history'), 'no second branch read after execution history');
  }
  async function handoffFork(returnToLatest = true) {
    await open('ready', { branchEpoch: 1 });
    await earlier();
    await until(async () => (await snapshot()).links === 1, 'verified before handoff');
    await click('next');
    check(samePage(await stage('old'), 20), 'second page before handoff');
    state.fork();
    state.fallback = state.failMessages = true;
    state.owner.backendInstance = 'replacement';
    state.item.execution.branchEpoch = 0;
    await seed('starting');
    await seed('ready');
    await until(async () => (await snapshot()).controls.recheck?.hit, 'recheck after failed recovery');
    const frozen = await stage('frozen');
    check(frozen.needsNative && !frozen.actions && state.calls.some(c => c.action === 'read'), 'both recovery paths failed');
    await click('recheck');
    await until(async () => !(await snapshot()).controls.recheck, 'new branch verified');
    state.item.focused = true;
    await seed(null);
    check(samePage(await stage('verified'), 0), 'fresh read-only page at the common prefix');
    await click('next');
    const fork = await stage('fork', true);
    check(fork.first === 'B020' && fork.last === 'B039', 'second page now on the new branch');
    if (!returnToLatest) return;
    await click('recent');
    const tail = await stage('tail', true);
    check(tail.needsNative && tail.last === 'B319' && tail.gap <= 1, 'no return to previous backend summary');
  }
  async function shortSearch() {
    const initial = await open('ready', { count: 6 });
    check(initial.links === 1, 'current link before search');
    for (const reselect of [false, true]) {
      check(await call('search', state.disk.locator, 1) === 'found', 'located the requested question');
      const result = await stage(reselect ? 'repeat' : 'match', !reselect);
      check(!result.links && result.controls.recent?.hit && result.controls.recent.exposed && !result.controls.recent.clipped && result.overflow <= 1,
        'unverified links inert and exit available');
      if (reselect) await call('select', state.id);
      else await click('recent');
      const live = await stage(reselect ? 'selected' : 'latest', !reselect);
      check(live.links === 1 && !live.controls.recent && live.last === 'A005' && live.gap <= 1
        && (reselect || live.focus === 'output'), 'return restores only live links and latest position');
    }
  }
  async function append() {
    await open('dormant', { change: 'handoff' });
    await earlier();
    await click('next');
    await wheel(170);
    const reading = await stage('reading');
    state.append();
    await seed('ready');
    await call('hydrate');
    const settled = await stage('settled', true);
    check(samePage(settled, 20) && sameReading(reading, settled) && settled.range.endsWith('/ 322') && settled.links === 1,
      'appending a new turn preserves the prior window and verifies the new total');
    for (let n = 2; n <= 16; n++) await click('next');
    const tail = await stage('tail', true);
    check(tail.count === 2 && tail.first === 'A320' && tail.last === 'A321' && !tail.controls.next && tail.focus === 'prev',
      'newly appended two-message page reachable');
    await click('prev');
    check(samePage(await snapshot(), 300), 'return from the partial last page');
    await click('recent');
    const latest = await stage('recent');
    check(!latest.page && latest.first === 'A082' && latest.last === 'A321' && latest.gap <= 1, 'current live window after append');
  }
  async function retry() {
    await open('dormant', { change: 'handoff', fallback: true });
    await earlier();
    await click('next');
    await wheel(170);
    const reading = await stage('reading');
    state.failBranch = true;
    await seed('ready');
    await call('hydrate');
    assert.ok((await snapshot()).controls.recheck, 'fallback must leave a way to recheck the original page');
    await until(async () => state.calls.some(c => c.action === 'branch-history') && (await snapshot()).controls.recheck?.hit,
      'recheck after unavailable proof');
    const failed = await stage('failed', true);
    check(samePage(failed, 20) && failed.notice && !failed.controls.recheck.disabled && failed.controls.recent?.hit && !failed.actions,
      'failed check offers retry and exit with page retained');
    check(frozenReading(reading, failed) && failed.overflow <= 1
      && Object.values(failed.controls).every(b => b.exposed && b.hit !== b.disabled && !b.clipped),
      'failure notice does not hide the first visible row or obstruct a control');
    check(failed.controls.next.disabled && failed.controls.prev.disabled, 'failed proof disables both paging directions');
    await key('Enter');
    const blocked = await stage('blocked');
    check(samePage(blocked, 20) && frozenReading(failed, blocked) && !blocked.actions, 'no keyboard paging on failed proof');
    for (const button of [blocked.controls.next, blocked.controls.prev]) {
      for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, button, { button: 'left', clickCount: 1 });
      await call('paint');
      const after = await snapshot();
      check(samePage(after, 20) && samePosition(failed, after) && !after.actions, 'no pointer paging on failed proof');
    }
    state.failBranch = false;
    const release = state.hold('branch-history');
    await click('recheck');
    const checking = await stage('retrying', true);
    check(noRetry(checking) && checking.focus === 'recent' && checking.focusHit && !checking.actions && samePosition(reading, checking),
      'retry hands focus to recent before the response');
    release();
    await until(async () => !(await snapshot()).controls.recheck, 'successful retry');
    const retried = await stage('retried', true);
    check(samePage(retried, 20) && samePosition(reading, retried) && retried.links === 1
      && retried.focusHit && retried.focus === 'recent', 'retry retains position and focus');
    check(state.calls.filter(c => c.action === 'branch-history').length === 2
      && state.calls.filter(c => c.action === 'events').length === 2 && state.calls.some(c => c.action === 'read'), 'legacy read, confirmation and one retry');
  }
  async function exitWhileChecking() {
    await open('ready');
    const release = state.hold('branch-history');
    const first = await earlier();
    assert.ok(first.sourceVisible, 'missing branch verification status');
    await until(() => state.calls.some(c => c.action === 'branch-history'), 'pending branch validation');
    const pending = await stage('checking', true);
    check(noRetry(pending) && pending.controls.recent?.hit && !pending.actions, 'checking leaves recent reachable');
    await click('recent');
    const exited = await stage('exited');
    release();
    await until(() => state.calls.find(c => c.action === 'branch-history')?.returnPhase, 'late branch result');
    const late = await stage('late');
    check(!exited.page && !late.page && late.focus === 'output' && late.last === 'A319' && late.gap <= 1, 'late branch result cannot re-open page');
  }
  async function freeze(reason) {
    const offline = reason === 'offline';
    await open('ready');
    const first = await earlier();
    assert.ok(first.sourceVisible, 'missing current branch status');
    await until(async () => (await snapshot()).links === 1, 'verified first page');
    await click('next');
    await wheel(170);
    const before = await stage('reading');
    check(samePage(before, 20) && before.links === 1 && before.focus === 'next', 'verified before freeze');
    const calls = state.calls.length;
    try {
      if (offline) await call('setRuntimeTransport', { online: false });
      else {
        // A replacement service can reuse both the runtime generation and
        // the native session. Only the backend identity changes in this case.
        if (reason === 'backend') state.owner.backendInstance = 'replacement';
        else state.owner.runtimeGeneration = 'two';
        await seed('starting');
      }
      const frozen = await stage('frozen', true);
      // The Store deliberately reuses the record across backend handoff to
      // preserve drafts. Its retained text must still require fresh history.
      check(offline ? !frozen.transport.online && frozen.sameRecord : reason === 'backend'
        ? frozen.sameRecord && frozen.backend !== before.backend && frozen.generation === before.generation && frozen.needsNative
        : !frozen.sameRecord && frozen.backend === before.backend && frozen.generation === 'two', 'observed ' + reason + ' change');
      check(samePage(frozen, 20) && samePosition(before, frozen) && frozen.controls.prev?.disabled && frozen.controls.next?.disabled
        && !frozen.actions && frozen.copyButtons > 0 && frozen.notice && frozen.notice !== before.notice
        && frozen.controls.recent?.hit && frozen.focus === 'recent' && frozen.focusHit, 'freeze only the affected controls');
      await wheel(125);
      const read = await stage('readFrozen');
      check(samePage(read, 20) && read.scrollTop > frozen.scrollTop && read.focus === 'recent', 'frozen page still scrolls');
      if (offline) await call('setRuntimeTransport', { online: true, recovering: true });
      else await seed('ready');
      const waiting = await stage('waiting');
      check(sameReading(read, waiting) && waiting.controls.next?.disabled && !waiting.actions && state.calls.length === calls,
        'reconnecting or first binding cannot authorize old content');
      if (offline) await call('setRuntimeTransport', { online: true });
      else await call('hydrate');
      await until(async () => (await snapshot()).links === 1, 'verified replacement branch');
      const restored = await stage('restored', true);
      check(sameReading(read, restored) && !restored.controls.next.disabled && !restored.controls.prev.disabled,
        'new proof restores current branch controls and position');
      check(state.calls.slice(calls).map(c => c.action).join('/') === (offline ? 'branch-history' : 'events/execution-history'),
        'one new proof after reconnection or new generation');
      await click('recent');
      const latest = await stage('recent');
      check(!latest.page && latest.focus === 'output' && latest.last === 'A319' && latest.gap <= 1, 'exit after reconfirmation');
    } finally {
      if (offline) await call('setRuntimeTransport', { online: true });
    }
  }
  async function switchBack(oldFirst) {
    await open('ready');
    const other = backend.create(trial.id + '-B', config, 'dormant', { count: 6, prefix: 'B' });
    trial.otherCalls = other.calls;
    await call('seed', [state.item, other.item]);
    const current = state.active;
    // If the cancelled request is ever consumed, this incompatible result
    // would evict A's second page even though page one is a shared ancestor.
    state.fork();
    const stale = state.hold('branch-history');
    const first = await earlier();
    assert.ok(first.sourceVisible, 'missing initial branch check');
    const requests = () => state.calls.filter(c => c.action === 'branch-history');
    await until(() => requests().length === 1, 'first A request');
    await click('next');
    await wheel(170);
    const reading = await stage('reading');
    check(samePage(reading, 20) && !reading.actions, 'read the original A snapshot');
    await call('select', other.id);
    await until(async () => (await snapshot()).count === 6, 'B messages');
    const b = await stage('other', true);
    check(b.selected === other.id && b.first === 'B000' && b.last === 'B005' && !b.page && !b.controls.earlier,
      'only B is visible after leaving A');
    state.active = current;
    const fresh = state.hold('branch-history');
    await call('select', state.id);
    await until(() => requests().length === 2, 'second A request');
    const restored = await stage('returned');
    check(restored.selected === state.id && samePage(restored, 20) && samePosition(reading, restored) && !restored.actions,
      'return to the same unverified reading position in A');
    const order = oldFirst ? [0, 1] : [1, 0];
    for (const i of order) {
      [stale, fresh][i]();
      await until(() => requests()[i].returnOrder, 'A response ' + i);
      if (i === 1) await until(async () => (await snapshot()).links === 1, 'current A proof');
      const after = await stage(i ? 'fresh' : 'stale', true);
      check(after.selected === state.id && samePage(after, 20) && samePosition(reading, after)
        && after.links === (oldFirst && i === 0 ? 0 : 1), 'only the latest A response can change authority ' + i);
    }
    check(requests().length === 2 && requests()[order[0]].returnOrder < requests()[order[1]].returnOrder
      && other.calls.length === 1 && other.calls[0].action === 'native', 'verified A response order and isolated B read');
    await click('next');
    const next = await stage('afterSwitch');
    check(samePage(next, 40) && next.focus === 'next' && next.focusHit, 'navigation still belongs to A');
  }
  async function short() {
    const snap = await open('ready', { count: 6 });
    check(!snap.page && !snap.controls.earlier && snap.visible && snap.gap <= 1, 'short history without paging');
  }
  async function switchDuringGet(oldFirst) {
    await open('ready');
    const other = backend.create(trial.id + '-B', config, 'dormant', { count: 6, prefix: 'B' });
    await call('seed', [state.item, other.item]);
    const disk = state.disk, current = state.active;
    state.fork();
    state.disk = state.active;
    const old = state.hold('native');
    const requests = () => state.calls.filter(c => c.action === 'native');
    await wheel(-(await snapshot()).scrollHeight);
    await click('earlier');
    await until(() => requests().length === 1, 'first GET');
    await call('select', other.id);
    await until(async () => (await snapshot()).first === 'B000', 'B body');
    state.disk = disk;
    state.active = current;
    const fresh = state.hold('native');
    await call('select', state.id);
    const returned = await stage('returned');
    check(!returned.page && returned.last === 'A319' && !returned.controls.earlier?.disabled, 'old loading state retired');
    if (returned.scrollTop > 0) await wheel(-returned.scrollHeight);
    await click('earlier');
    await until(() => requests().length === 2, 'second GET');
    for (const index of oldFirst ? [0, 1] : [1, 0]) {
      [old, fresh][index]();
      await until(() => requests()[index].returnOrder, 'GET response ' + index);
      if (index) {
        await until(async () => (await snapshot()).links === 1, 'fresh native read verified');
        await click('next');
        await wheel(170);
      }
      const after = await stage(index ? 'fresh' : 'stale', true);
      if (!index && oldFirst) check(!after.page && after.last === 'A319' && after.controls.earlier.disabled,
        'stale GET cannot release a newer pending request');
      else check(samePage(after, 20) && after.focus === 'next' && after.focusHit && after.links === 1
        && (index || sameReading(trial.stages.fresh, after)), 'no stale navigation or focus after GET ' + index);
    }
    check(requests().length === 2 && (requests()[0].returnOrder < requests()[1].returnOrder) === oldFirst, 'native response order');
    await click('recent');
  }
  async function timeoutAndRetry() {
    await open('ready');
    const current = state.active;
    state.fork();
    const late = state.hold('branch-history');
    const start = Date.now();
    await earlier();
    await click('next');
    await wheel(170);
    const reading = await stage('reading');
    check(noRetry(reading) && !reading.links, 'unverified before timeout');
    await delay(Math.max(0, 15000 - (Date.now() - start)));
    await until(async () => (await snapshot()).controls.recheck?.hit, '15 second timeout');
    trial.elapsedMs = Date.now() - start;
    const failed = await stage('timeout', true);
    check(frozenReading(reading, failed) && samePage(failed, 20) && !failed.actions, 'timeout retains snapshot and focus');
    check(failed.controls.next.disabled && failed.controls.prev.disabled, 'timeout cannot authorize paging');
    state.active = current;
    state.gate = null;
    await click('recheck');
    await until(async () => (await snapshot()).links === 1, 'retry after timeout');
    const retried = await stage('retried', true);
    late();
    await until(() => state.calls.find(c => c.action === 'branch-history').returnOrder, 'timed out response');
    const after = await stage('late', true);
    check(sameReading(retried, after) && samePosition(reading, after) && samePage(after, 20)
      && after.focus === 'recent' && after.links === 1, 'late fork rejected after retry');
    check(state.calls.filter(c => c.action === 'branch-history').length === 2, 'one user retry');
  }
  async function openAfterProofTimeout() {
    const initial = await open('ready', { count: 6 });
    check(initial.links === 1, 'current link is actionable before opening history');
    const startCall = state.calls.length;
    const release = state.hold('branch-history');
    const start = performance.now();
    const opened = call('search', state.disk.locator).then(() => true, error => {
      trial.failures.push(error.message);
      return false;
    });
    try {
      const requests = () => state.calls.slice(startCall);
      await until(() => requests().some(c => c.action === 'branch-history'), 'branch proof pending');
      check(requests().map(c => c.action).join('/') === 'branch-history', 'no saved read before timeout');
      if (!await opened) return;
      trial.elapsedMs = Math.round(performance.now() - start);
      const saved = await stage('saved', true);
      check(trial.elapsedMs >= 15000 && requests().map(c => c.action).join('/') === 'branch-history/native'
        && requests()[0].returnOrder === undefined, 'saved read starts after branch timeout without retry');
      check(saved.first === 'A000' && saved.last === 'A005' && saved.count === 6 && saved.links === 0
        && saved.controls.recent?.hit && saved.overflow === 0, 'saved text and return control are visible without the link');
      release();
      await until(() => requests()[0].returnOrder, 'late branch response');
      const after = await stage('late');
      check(after.first === saved.first && after.last === saved.last && after.count === saved.count
        && after.links === 0 && after.controls.recent?.hit, 'late proof cannot replace or authorize the snapshot');
      await click('recent');
      check((await stage('recent')).links === 1, 'return to current conversation restores the link');
    } finally { release(); }
  }
  async function openKnownForkAfterProofTimeout() {
    await compareFork();
    const startCall = state.calls.length;
    const requests = () => state.calls.slice(startCall);
    const release = state.hold('branch-history');
    const start = performance.now();
    try {
      const opened = await call('openHistory', state.disk.locator);
      trial.elapsedMs = Math.round(performance.now() - start);
      const retained = await stage('retained', true);
      check(!opened && trial.elapsedMs >= 15000 && requests().map(c => c.action).join('/') === 'branch-history'
        && requests()[0].returnOrder === undefined, 'known fork timeout does not read the saved sibling');
      check(!retained.page && retained.first === 'B080' && retained.last === 'B319', 'current branch remains visible');
      release();
      await until(() => requests()[0].returnOrder, 'late branch response');
      const after = await stage('late');
      check(!after.page && after.first === retained.first && after.last === retained.last, 'late response does not open history');
      state.gate = null;
      check(await call('openHistory', state.disk.locator), 'another explicit open verifies the active branch');
      const reopened = await stage('reopened');
      check(reopened.last === 'B319' && requests().map(c => c.action).join('/') === 'branch-history/branch-history',
        'a fresh verification opens the current branch without a snapshot read');
    } finally { release(); }
  }
  async function reopenRecheckedForkAfterProofTimeout() {
    await handoffFork();
    const before = await snapshot();
    const startCall = state.calls.length;
    const requests = () => state.calls.slice(startCall);
    const release = state.hold('branch-history');
    const start = performance.now();
    try {
      const opened = await call('openHistory', state.disk.locator);
      trial.elapsedMs = Math.round(performance.now() - start);
      const retained = await stage('retained', true);
      check(!opened && trial.elapsedMs >= 15000 && requests().map(c => c.action).join('/') === 'branch-history'
        && requests()[0].returnOrder === undefined, 'rechecked fork timeout does not reopen the saved sibling');
      check(samePage(retained, 300, 'B') && retained.needsNative && retained.gap <= 1
        && retained.messageId === before.messageId, 'keep the proved page pinned to latest without a live Store body');
      release();
      await until(() => requests()[0].returnOrder, 'late proof after rechecked fork');
      const after = await stage('late');
      check(samePage(after, 300, 'B'), 'late proof cannot replace the page');
    } finally { release(); }
  }
  async function exitDuringTitleReopen(keepSnapshot) {
    if (keepSnapshot) await handoffFork(false);
    else {
      await compareFork();
      await earlier();
      await until(async () => (await snapshot()).links === 1, 'verified fork');
      await click('next');
    }
    const startCall = state.calls.length;
    const requests = () => state.calls.slice(startCall);
    const release = state.hold('branch-history');
    const reopening = call('openHistory', state.disk.locator);
    try {
      await until(() => requests()[0]?.action === 'branch-history', 'pending title reopen');
      const pending = await stage('pending');
      check(samePage(pending, 20, 'B') && pending.controls.recent?.hit, 'reopening leaves the verified page and exit available');
      await click('recent');
      const exited = await stage('latest', true);
      const atLatest = snap => (keepSnapshot ? samePage(snap, 300, 'B') : !snap.page && snap.first === 'B080')
        && snap.last === 'B319' && snap.focus === 'output' && snap.gap <= 1;
      check(atLatest(exited), 'return to the latest active branch content');
      release();
      await until(() => requests()[0].returnOrder, 'late response from the title reopen');
      check(!await reopening, 'the superseded title reopen reports cancellation');
      const after = await stage('late', true);
      check(atLatest(after) && requests().map(c => c.action).join('/') === 'branch-history', 'late response leaves latest content in place');
    } finally { release(); }
  }
  async function alignSavedBranch(recent = false) {
    await compareFork();
    state.fork(true);
    const startCall = state.calls.length;
    const requests = () => state.calls.slice(startCall).map(c => c.action).join('/');
    await call('search', state.disk.locator, recent ? 150 : 12);
    if (recent) {
      const hit = await snapshot();
      check(hit.last === 'B319' && !hit.controls.next && requests() === 'native', 'search hit in the recent timeline');
      if (hit.scrollTop > 0) await wheel(-hit.scrollHeight);
      await click('earlier');
      await until(async () => (await snapshot()).controls.next?.hit, 'active branch opened from a recent hit');
      await click('next');
    }
    await until(async () => (await snapshot()).links === 1, 'saved branch verified');
    const verified = await stage('verified', true);
    const expected = recent ? 'native/branch-history/native' : 'native/branch-history';
    check(samePage(verified, 20, 'B') && requests() === expected, 'a fresh saved page agrees with the active branch');
    await click('recent');
    return requests;
  }
  async function browseAfterSavedBranchCatchesUp(recent = false) {
    const requests = await alignSavedBranch(recent);
    state.item.activity = 'streaming';
    await seed();
    const live = await snapshot();
    if (live.scrollTop > 0) await wheel(-live.scrollHeight);
    const available = await stage('available', true);
    check(available.controls.earlier?.hit && !available.controls.earlier.disabled, 'earlier messages remain available while streaming');
    if (!available.controls.earlier?.hit || available.controls.earlier.disabled) return;
    await click('earlier');
    await until(async () => (await snapshot()).page, 'saved page while streaming');
    const opened = await stage('opened', true);
    const expected = recent ? 'native/branch-history/native/native' : 'native/branch-history/native';
    check(samePage(opened, 0) && opened.links === 0 && requests() === expected,
      'read earlier saved messages without waiting for an idle proof or making unverified links actionable');
  }
  async function rejectRevertedRecentSnapshot() {
    await compareFork();
    state.fork(true);
    const startCall = state.calls.length;
    const requests = () => state.calls.slice(startCall).map(c => c.action).join('/');
    await call('search', state.disk.locator, 150);
    const hit = await snapshot();
    check(hit.last === 'B319' && !hit.controls.next && requests() === 'native', 'recent search first reads the saved branch B');
    state.resumeOriginalOnDisk();
    if (hit.scrollTop > 0) await wheel(-hit.scrollHeight);
    await click('earlier');
    await until(async () => (await snapshot()).page, 'idle earlier reads the active branch');
    const active = await stage('active', true);
    check(samePage(active, 0) && active.links === 1 && requests() === 'native/branch-history/native',
      'the fresh disk read keeps the reverted snapshot from lifting the conflict');
    await click('next');
    check(samePage(await snapshot(), 20, 'B'), 'the active branch page continues past the shared prefix');
    await click('recent');
    state.item.activity = 'streaming';
    await seed();
    const live = await snapshot();
    if (live.scrollTop > 0) await wheel(-live.scrollHeight);
    const waiting = await stage('waiting', true);
    const button = waiting.controls.earlier;
    check(!waiting.page && waiting.last === 'B319' && button?.disabled && !button.hidden && !button.clipped
      && button.width && button.height, 'a reverted disk cannot reopen earlier while streaming');
    const before = state.calls.length;
    if (button) for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, button, { button: 'left', clickCount: 1 });
    await call('paint');
    check(state.calls.length === before && !(await snapshot()).page, 'the disabled earlier control performs no read');
  }
  async function expireSavedAlignment(reason) {
    await alignSavedBranch();
    const before = await snapshot();
    if (reason === 'reconnect') await call('setRuntimeTransport', { online: false });
    try {
      state.resumeOriginalOnDisk();
      assert.equal(state.disk.messages[39].messageId, 'entry-A039');
      assert.equal(state.active.messages[39].messageId, 'entry-B039');
    } finally {
      if (reason === 'reconnect') await call('setRuntimeTransport', { online: true });
    }
    if (reason === 'backend') {
      state.owner.backendInstance = 'replacement';
      await seed('ready');
      await call('hydrate');
    }
    const startCall = state.calls.length;
    state.item.activity = 'streaming';
    await seed();
    const live = await snapshot();
    if (live.scrollTop > 0) await wheel(-live.scrollHeight);
    const waiting = await stage('waiting', true);
    check(reason === 'reconnect' ? waiting.transport.epoch !== before.transport.epoch && waiting.backend === before.backend
      : waiting.backend !== before.backend && waiting.transport.epoch === before.transport.epoch, 'only the intended scope changed');
    const button = waiting.controls.earlier;
    check(!waiting.page && waiting.last === 'B319' && button?.disabled && !button.hidden && !button.clipped && !button.hit,
      'streaming cannot use agreement from before the change');
    assert.ok(button && button.width && button.height);
    for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, button, { button: 'left', clickCount: 1 });
    await call('paint');
    check(state.calls.length === startCall && !(await snapshot()).page, 'no saved sibling read while waiting');
    state.item.activity = 'idle';
    await seed();
    await earlier();
    await click('next');
    const active = await stage('active', true);
    check(samePage(active, 20, 'B') && state.calls.slice(startCall).map(c => c.action).join('/') === 'branch-history',
      'idle navigation uses the active branch, including the first different row');
  }
  // Regression cases from the first independent rendering review. Real input
  // creates the selection and moves focus. Probes only read layout and state.
  async function interaction(copy) {
    await open('ready');
    const release = state.hold('branch-history');
    await earlier();
    await until(() => state.calls.some(c => c.action === 'branch-history'), 'pending proof');
    if (copy) {
      await key('Tab');
      await key('Tab');
    } else {
      await click('next');
      await call('paint');
      const { x, y } = await page(() => {
        const rect = document.querySelector('[data-history-message-id="entry-A021"] .rtc-markdown p').getBoundingClientRect();
        return { x: rect.left + 1, y: rect.top + 10 };
      });
      await pointer('mouseMoved', { x, y });
      await pointer('mousePressed', { x, y }, { button: 'left', clickCount: 1 });
      for (let dx = 2; dx < 84; dx += 6) await pointer('mouseMoved', { x: x + dx, y }, { button: 'left', buttons: 1 });
      await pointer('mouseReleased', { x: x + 84, y }, { button: 'left', clickCount: 1 });
    }
    const inspect = () => page(() => ({
      text: getSelection().toString(), copy: document.activeElement.matches('.message-copy'),
      row: document.activeElement.closest('.rtc-history-message')?.dataset.historyMessageId,
    }));
    const before = await stage('marked', true);
    trial.marked = await inspect();
    release();
    await until(async () => (await snapshot()).links === 1, 'verified message');
    const after = await stage('verified', true);
    trial.verified = await inspect();
    check(samePosition(before, after), 'no movement when restoring interaction');
    check(copy ? trial.marked.copy && trial.verified.copy && trial.marked.row === 'entry-A000' && trial.verified.row === trial.marked.row
      : trial.marked.text.length > 0 && trial.verified.text === trial.marked.text, 'same copy target or exact selection after proof');
  }
  async function splitReading() {
    await open('ready', { split: true, worktree: true });
    const release = state.hold('branch-history');
    await earlier();
    const target = await page(() => {
      const p = document.querySelector('[data-history-message-id="entry-A001"] p');
      const node = p.lastChild, start = node.textContent.indexOf('SELECT-ME');
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, start + 9);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 1, end: rect.right - 1, y: rect.top + rect.height / 2 };
    });
    await pointer('mousePressed', target, { button: 'left', clickCount: 1 });
    for (let x = target.x; x < target.end; x += 4) await pointer('mouseMoved', { x, y: target.y }, { button: 'left', buttons: 1 });
    await pointer('mouseReleased', { x: target.end, y: target.y }, { button: 'left', clickCount: 1 });
    trial.before = await page(() => getSelection().toString());
    release();
    await until(() => page(() => !!document.querySelector('.rtc-output .md-file-link')), 'verified file chip');
    trial.after = await page(() => getSelection().toString());
    check(trial.before === 'SELECT-ME' && trial.after === trial.before, 'same words after link verification');
    await stage('selection', true);
    await click('next'); await call('paint');
    const distance = await page(() => {
      const body = document.querySelectorAll('[data-history-message-id="entry-A021"] .rtc-markdown')[1];
      return Math.round(body.children[8].getBoundingClientRect().top - document.querySelector('.rtc-history-pages').getBoundingClientRect().bottom + 7);
    });
    await wheel(distance);
    const before = await stage('reading', true);
    try {
      await call('enlarge');
      const after = await stage('larger', true);
      check(before.visible === 'A021' && before.paragraph >= 8 && before.paragraph === after.paragraph
        && Math.abs(before.paragraphOffset - after.paragraphOffset) <= 1, 'same paragraph below a chart after font change');
    } finally { await call('applyFontScale', 100); }
  }
  async function worktreeFile() {
    await open('ready', { worktree: true, attachment: true });
    const release = state.hold('branch-history');
    await earlier();
    trial.kind = state.item.kind;
    trial.workspace = state.item.workspace.workspaceId;
    const target = await call('point', '.rtc-output .msg-file-head');
    assert.ok(target.hit);
    for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, target, { button: 'left', clickCount: 1 });
    const inspect = () => page(() => {
      const body = document.querySelector('.rtc-output .msg-file-body');
      return { focused: document.activeElement.matches('.msg-file-head'), top: body.getBoundingClientRect().top,
        shown: body.getBoundingClientRect().height > 0 && body.textContent.includes('Fixture attachment content') };
    });
    await stage('open', true);
    trial.before = await inspect();
    release();
    await until(async () => (await snapshot()).links === 1, 'verified worktree');
    await stage('verified', true);
    trial.after = await inspect();
    check([trial.before, trial.after].every(p => p.focused && p.shown)
      && Math.abs(trial.before.top - trial.after.top) <= 1, 'attachment still visible, same focus and offset');
    await click('next');
    check(samePage(await snapshot(), 20), 'worktree page two');
  }
  async function reflowUser() {
    await open('ready', { long: true, longUser: true });
    await earlier();
    await until(async () => (await snapshot()).links === 1, 'verified user page');
    await click('next');
    await call('paint');
    const distance = await page(() => {
      const row = document.querySelector('[data-history-message-id="entry-A022"] .rtc-history-user-text');
      return Math.round(row.getBoundingClientRect().top - document.querySelector('.rtc-history-pages').getBoundingClientRect().bottom + 1950);
    });
    const firstLine = () => page(() => {
      const body = document.querySelector('[data-history-message-id="entry-A022"] .rtc-history-user-text');
      const nav = document.querySelector('.rtc-history-pages').getBoundingClientRect();
      const caret = document.caretRangeFromPoint(body.getBoundingClientRect().left + 22, nav.bottom + 12);
      if (!caret || !body.contains(caret.startContainer)) return null;
      const range = document.createRange();
      range.selectNodeContents(body);
      range.setEnd(caret.startContainer, caret.startOffset);
      const offset = range.toString().length;
      return { offset, line: Number(body.textContent.slice(Math.max(0, offset - 10)).match(/Line-(\d+)/)?.[1]) };
    });
    await wheel(distance);
    await stage('before', true);
    trial.before = await firstLine();
    try {
      await call('applyFontScale', 120);
      await call('paint');
      await delay(120);
      await stage('larger', true);
      trial.larger = await firstLine();
      check(Number.isFinite(trial.before?.line) && Number.isFinite(trial.larger?.line)
        && Math.abs(trial.before.line - trial.larger.line) <= 1, 'single user block keeps the visible line at 120%');
    } finally {
      await call('applyFontScale', 100);
      await call('paint');
    }
  }
  async function reconnectExit(phase, early) {
    await open(phase);
    await earlier();
    await click('next');
    await wheel(170);
    try {
      await call('setRuntimeTransport', { online: false });
      const offline = await stage('offline');
      check(samePage(offline, 20) && !offline.actions && offline.controls.next.disabled, 'old page readable while offline');
      if (early) await click('recent');
      await call('setRuntimeTransport', { online: true, recovering: true });
      await call('paint');
      await call('setRuntimeTransport', { online: true });
      if (!early) await click('recent');
      await until(async () => (await snapshot()).last === 'A319', 'recent body without reselecting');
      const after = await stage('after', true);
      const returnedToLatest = phase === 'ready'
        ? !after.page && after.first === 'A080' && after.count === 240 && after.last === 'A319' && after.gap <= 1
        : after.page && after.first === 'A300' && after.count === 20 && after.last === 'A319'
          && after.controls.recent?.hit && !after.actions;
      check(returnedToLatest && after.focus === 'output',
        'return to the real timeline when ready, or the readable snapshot tail while dormant');
      if (phase === 'dormant') {
        await until(async () => (await snapshot()).controls.prev?.hit, 'dormant paging restored');
        await click('prev');
        check(samePage(await stage('previous', true), 280), 'previous saved page still accessible');
      }
    } finally { await call('setRuntimeTransport', { online: true }); }
  }
  if (report.restart) {
    const { restartDuringHold } = require('./history-reading-restart.cjs');
    for (const [i, appearance] of matrix.entries()) {
      config = appearance;
      await render(config);
      await run('restart', 'hold', async () => {
        await open('ready', { count: 6 });
        await restartDuringHold({ i, trial, state, call, page, send, capture, delay, until, key, pointer, seed, check });
      });
      await call('dispose');
    }
    const passed = report.cases.filter(t => !t.failures.length).length;
    report.totals = { restart: { planned: matrix.length, passed } };
    return;
  }
  for (const [i, appearance] of matrix.entries()) {
    config = appearance;
    await render(config);
    await run('stable', 'stable', () => paging('stable'));
    await run('recovery', 'recovery', () => paging('recovery'));
    for (const timing of ['constant', 'noop']) await run('unchanged', timing, () => paging('unchanged', timing));
    for (const timing of [i % 2 ? 'in-flight' : 'before-earlier', 'before-next']) {
      await run('revision', timing, () => paging('revision', timing));
    }
    await run('navigation', 'continuous', traverse);
    await run('stream', 'stream', stream);
    await run('branch', 'shared-prefix', compareFork);
    await run('append', 'append', append);
    await run('fallback', 'retry', retry);
    await run('late', 'exit', exitWhileChecking);
    for (const reason of ['offline', 'generation', 'backend']) await run(reason, reason, () => freeze(reason));
    await run('switch', 'old-first', () => switchBack(true));
    await run('switch', 'new-first', () => switchBack(false));
    await run('nativeSwitch', 'native-old-first', () => switchDuringGet(true));
    await run('nativeSwitch', 'native-new-first', () => switchDuringGet(false));
    if (i === 2) await run('timeout', 'timeout', timeoutAndRetry);
    if (i >= 2) await run('proofTimeout', 'proof-timeout', openAfterProofTimeout);
    if (i >= 2) await run('forkProofTimeout', 'fork-proof-timeout', openKnownForkAfterProofTimeout);
    await run('short', 'short', short);
    if (i >= 2) await run('exitTitleReopen', 'exit-title-reopen-live', () => exitDuringTitleReopen(false));
    if (i >= 2) await run('savedBranchCatchup', 'saved-branch-catchup', browseAfterSavedBranchCatchesUp);
    if (i >= 2) await run('recentAlignment', 'recent-alignment', () => browseAfterSavedBranchCatchesUp(true));
    if (i >= 2) await run('revertedAlignment', 'reverted-alignment', rejectRevertedRecentSnapshot);
    if (i >= 2) for (const reason of ['reconnect', 'backend']) {
      await run('expiredAlignment', 'expired-' + reason, () => expireSavedAlignment(reason));
    }
    await run('shortSearch', 'search', shortSearch);
    await run('selection', 'selection', () => interaction(false));
    await run('copyFocus', 'copy', () => interaction(true));
    await run('worktreeFile', 'file', worktreeFile);
    if (i < 2) await run('splitReading', 'split', splitReading);
    await run('reflowUser', 'user', reflowUser);
    if (i === 2) for (const phase of ['dormant', 'starting', 'ready']) for (const early of [false, true]) {
      await run('reconnectExit', phase + (early ? '-early' : '-late'), () => reconnectExit(phase, early));
    }
    await call('dispose');
    await render({ ...config, autoHydrate: true });
    await run('handoffFork', 'handoff-fork', handoffFork);
    if (i >= 2) await run('recheckedForkTimeout', 'rechecked-fork-timeout', reopenRecheckedForkAfterProofTimeout);
    if (i >= 2) await run('exitTitleReopen', 'exit-title-reopen-snapshot', () => exitDuringTitleReopen(true));
    await call('dispose');
  }
  report.totals = {};
  for (const [group, expected] of Object.entries({ stable: 4, recovery: 4, unchanged: 8, revision: 8,
    navigation: 4, stream: 4, branch: 4, append: 4, fallback: 4, late: 4, offline: 4, generation: 4, backend: 4, switch: 8,
    nativeSwitch: 8, timeout: 1, proofTimeout: 2, forkProofTimeout: 2, short: 4, shortSearch: 4, handoffFork: 4,
    recheckedForkTimeout: 2, exitTitleReopen: 4, savedBranchCatchup: 2, recentAlignment: 2, revertedAlignment: 2,
    expiredAlignment: 4,
    selection: 4, copyFocus: 4, worktreeFile: 4, splitReading: 2, reflowUser: 4, reconnectExit: 6 })) {
    const cases = report.cases.filter(t => t.group === group);
    assert.equal(cases.length, expected);
    report.totals[group] = { planned: expected, passed: cases.filter(t => !t.failures.length).length };
    if (['stable', 'recovery', 'unchanged', 'revision'].includes(group)) {
      for (const field of ['entered', 'advanced', 'preserved']) report.totals[group][field] = cases.filter(t => t[field]).length;
    }
  }
}
module.exports = { createBackend, exercise };
