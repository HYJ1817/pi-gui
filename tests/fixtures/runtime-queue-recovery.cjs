// Use the real composer, Store, receipt listener and localStorage. Only the
// cancellation clock and the existing HTTP/SSE boundary are synthetic.
const assert = require('node:assert/strict');

module.exports = async function verifyRuntimeQueue({
  createRuntimeConversation, runtimeStore, observeRuntimeFrame, owner, workspace, host, dom, tick, ok,
}) {
  const { markPendingRun, interruptPendingRun, recoveredInputTexts, textDraftKey } = await import('../../public/runtime-draft.js');
  const { window } = dom;
  const failures = [];
  const editor = () => host.querySelector('.rtc-composer textarea');
  const type = text => { editor().value = text; editor().dispatchEvent(new window.Event('input')); };
  const enter = text => {
    type(text);
    editor().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(editor().value, '');
  };
  const cards = () => [...host.querySelectorAll('.rtc-recovery-record')];
  const texts = () => cards().map(card => card.querySelector('.rtc-recovery-record-text').textContent);
  const chooseAfter = () => {
    host.querySelector('.composer-delivery').click();
    document.querySelectorAll('#composerPopover .pop-item')[1].click();
  };
  async function scenario(name, exercise) {
    const target = 'held-' + name;
    const original = { fetch: global.fetch, setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
    const timers = new Map(), commands = [];
    let now = 0, view, who = owner(target), seq = 0, revision = 1;
    const item = activity => ({ owner: who, conversationId: target, kind: 'project', workspace: workspace(target),
      nativeSessionId: who.sessionId, lifecycle: 'ready', activity, hasHistory: false, revision: ++revision, eventSequence: seq });
    const record = () => runtimeStore.get(target);
    const emit = (event, step = 1) => assert.ok(observeRuntimeFrame({ type: 'runtime_event', owner: who, eventSequence: seq += step, event }));
    const state = activity => assert.ok(observeRuntimeFrame({ type: 'runtime_state', owner: who, item: item(activity) }));
    const start = (id, text, fallbackOf) => {
      emit({ type: 'execution_submission', command: 'prompt', id, ...(fallbackOf ? { fallbackOf } : {}) });
      emit({ type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
      emit({ type: 'agent_start', generationRequestId: id });
      state('running');
      emit({ type: 'message_start', generationRequestId: id, message: { role: 'user', content: [{ type: 'text', text }] } });
    };
    const end = (id, outcome = 'success', step = 1) => {
      emit({ type: 'message_end', generationRequestId: id, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' } });
      emit({ type: 'agent_settled', generationRequestId: id, aborted: outcome === 'aborted',
        generationResult: { requestId: id, outcome, hasVisibleOutput: true } }, step);
      state('idle');
    };
    const open = (backend, options = {}) => {
      view?.dispose();
      if (backend !== who.backendInstance) { seq = 0; who = { ...who, backendInstance: backend, runtimeId: 'replacement' }; }
      runtimeStore.seed({ backendInstance: backend, items: [item('idle')] });
      if (record().needsNativeHistory) assert.ok(runtimeStore.history(target, [], who, record().cursor));
      view = createRuntimeConversation({ host, ...options });
      view.show(target);
    };
    const advance = async elapsed => {
      now += elapsed;
      for (const [timer, due] of timers) if (due <= now) { timers.delete(timer); void timer(); }
      await tick();
    };
    const pending = () => recoveredInputTexts(record(), 'next-boot');
    try {
      global.setTimeout = (fn, ms, ...args) => {
        if (ms !== 8000 && ms !== 15000) return original.setTimeout(fn, ms, ...args);
        timers.set(fn, now + ms);
        return fn;
      };
      global.clearTimeout = timer => { if (!timers.delete(timer)) original.clearTimeout(timer); };
      global.fetch = async (url, options = {}) => {
        const data = options.body && JSON.parse(options.body);
        if (!data?.command) return original.fetch(url, options);
        commands.push(data.command);
        if (data.command.type === 'prompt') start(data.command.id, data.command.message);
        return { json: async () => ({ ok: true, disposition: 'queued' }) };
      };
      open(who.backendInstance);
      await exercise({ record, commands, start, end, emit, state, advance, open, pending, target, show: id => view.show(id) });
      ok('Runtime 排队与暂存 ' + name, true);
    } catch (error) {
      console.error(name, error);
      failures.push(name);
    } finally {
      view?.dispose();
      Object.assign(global, original);
    }
  }

  for (const refusal of ['rejected', 'network', 'after-settlement']) {
    await scenario('unconfirmed-peer-' + refusal, async ({ start, end, target, record, pending, open }) => {
      const { writeRuntimeText } = await import('../../public/runtime-draft.js');
      start('parent', 'start');
      type('identical input'); host.querySelector('.rtc-send').click(); await tick();
      assert.deepEqual(pending(), ['identical input']);
      const gate = Promise.withResolvers();
      let requests = 0;
      global.fetch = async (_, options) => {
        assert.equal(JSON.parse(options.body).command.type, 'steer');
        requests++;
        return gate.promise;
      };
      type('identical input'); host.querySelector('.rtc-send').click(); await tick();
      assert.equal(requests, 1);
      writeRuntimeText(record(), 'new peer draft');
      if (refusal === 'after-settlement') end('parent');
      if (refusal === 'rejected') gate.resolve({ json: async () => ({ ok: false, code: 'prompt_rejected' }) });
      else gate.reject(new Error('fixture disconnected'));
      await tick();
      if (refusal !== 'after-settlement') end('parent');
      assert.deepEqual(pending(), ['identical input'], 'only unconfirmed B remains');
      assert.equal(record().draft, 'new peer draft');
      open('replacement-' + target);
      assert.deepEqual(texts(), ['identical input']);
      assert.equal(requests, 1);
    });
  }

  // Seven slow prompts plus two steers each. Drive the real composer, HTTP
  // receipt handling and journal. Raw events go through both production
  // projections so this fixture cannot invent a tagged terminal.
  const { createModelGeneration } = await import('../../server/model-generation.js');
  const { projectRuntimeEvent } = await import('../../server/session-runtime.js');
  const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
  for (const mode of ['steer', 'follow_up', 'partial', 'anonymous', 'late-http', 'aborted', 'expired', 'expired-21',
    'mixed-short', 'mixed-long', 'mixed-partial', 'mixed-stop', 'mixed-delayed', 'mixed-double-delay',
    'mixed-click-timeout', 'mixed-click-split', 'mixed-click-in-time', 'mixed-click-stalled']) {
    await scenario('native-' + mode, async ({ record, emit, state, advance, open, pending, commands }) => {
      const generation = createModelGeneration();
      const rpc = event => emit(projectRuntimeEvent(generation.observe({ bridgeRun: 1, ...event })));
      const user = { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'expanded' }], timestamp: 1 } };
      const assistant = { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' } };
      const snapshot = () => captureRecoveredInputs(record(), 'next-boot').entries;
      // An old backend's identical text has no execution proof in this run.
      const old = { ...record(), owner: { ...record().owner, backendInstance: 'expired' } };
      const unproven = mode === 'expired' ? 24 : mode === 'expired-21' ? 21 : 3;
      for (let i = 0; i < unproven; i++) assert.ok(markPendingRun(old, 'same', 'old-' + i, { held: i === 0 }));
      const kept = snapshot().map(entry => entry.source);
      const late = Promise.withResolvers();
      const clicked = mode.startsWith('mixed-click-');
      const native = { steering: [], followUp: [] };
      global.fetch = async (_, options) => {
        const { command, cursor } = JSON.parse(options.body);
        const prompt = command.type === 'prompt';
        const id = prompt ? command.id : 'server-' + commands.length;
        commands.push(command);
        if (!prompt) assert.ok(Number.isSafeInteger(cursor) && !command.id);
        generation.revokeReplay();
        generation.noteCommandAccepted({ ...command, id });
        emit({ type: 'execution_submission', command: command.type, id });
        if (!prompt) {
          native[command.type === 'steer' ? 'steering' : 'followUp'].push('expanded');
          rpc({ type: 'queue_update', ...native });
        }
        rpc({ type: 'response', command: command.type, id, success: true, data: { disposition: prompt ? 'started' : 'queued' } });
        if (prompt) { rpc({ type: 'agent_start' }); state('running'); rpc(user); }
        if (['late-http', 'mixed-delayed', 'mixed-double-delay'].includes(mode) && commands.length === 3) await late.promise;
        if (clicked && commands.length === 2) await late.promise;
        return { json: async () => ({ ok: true, disposition: prompt ? 'started' : 'queued' }) };
      };
      if (mode.startsWith('mixed-')) {
        const consume = lane => {
          rpc(assistant);
          assert.equal(lane.shift(), 'expanded');
          rpc({ type: 'queue_update', ...native });
          rpc(user);
        };
        const finish = () => {
          rpc(assistant);
          rpc({ type: 'agent_end', messages: [], willRetry: false });
          rpc({ type: 'agent_settled', aborted: mode === 'mixed-stop' });
          if (mode !== 'mixed-double-delay' && !clicked) state('idle');
        };
        type('parent'); host.querySelector('.rtc-send').click(); await tick();
        if (clicked) {
          // A direct submission owns the composer lease, but has no row in held.
          enter('queued'); await advance(1000);
          chooseAfter(); type('immediate'); host.querySelector('.rtc-send').click(); await tick();
          assert.deepEqual(commands.map(c => c.type), ['prompt', 'follow_up']);
          consume(native.followUp); finish();
          await advance(7000);
          if (mode === 'mixed-click-stalled') {
            // After renderer suspension, receipt microtasks can beat expired timers.
            const now = performance.now.bind(performance);
            performance.now = () => now() + 16000;
            try {
              late.resolve();
              state('idle'); await tick();
            } finally { delete performance.now; }
          } else {
            await advance(mode === 'mixed-click-timeout' ? 15500 : 14000);
            assert.equal(commands.length, 2);
            late.resolve(); await tick();
            await advance(mode === 'mixed-click-split' ? 2000 : 100);
            state('idle'); await tick();
          }
          const expired = mode !== 'mixed-click-in-time';
          assert.deepEqual(commands.map(c => c.message), expired ? ['parent', 'immediate'] : ['parent', 'immediate', 'queued']);
          if (!expired) {
            assert.equal(commands[2].type, 'prompt');
            finish(); state('idle');
          }
          assert.equal(texts().includes('queued'), expired);
          open('restarted'); await advance(16000);
          assert.equal(texts().includes('queued'), expired);
          assert.equal(commands.length, expired ? 2 : 3);
          return;
        }
        enter('first'); await advance(1000);
        chooseAfter(); enter('second'); await advance(1000);
        host.querySelector('.composer-delivery').click();
        document.querySelectorAll('#composerPopover .pop-item')[0].click();
        enter('third'); await advance(6000);
        consume(native.steering);
        await advance(1000);
        assert.deepEqual(commands.map(c => c.type), ['prompt', 'steer', 'follow_up']);
        if (mode !== 'mixed-partial') consume(native.followUp);
        if (mode !== 'mixed-long') finish();
        await advance(999);
        assert.equal(commands.length, 3);
        await advance(1);
        if (mode === 'mixed-delayed' || mode === 'mixed-double-delay') {
          await advance(15000);
          assert.equal(commands.length, 3, 'delayed predecessor must keep the successor local');
          assert.ok(pending().includes('third'), 'delayed predecessor keeps the successor in recovery');
          late.resolve();
          await advance(1);
          if (mode === 'mixed-double-delay') {
            await advance(999);
            state('idle');
            await advance(1);
          }
          assert.equal(commands.length, 3, 'a successor released after its wait deadline must stay local');
          assert.ok(pending().includes('third'), 'a successor released after its wait deadline remains staged');
        } else if (mode === 'mixed-stop' || mode === 'mixed-partial') {
          assert.equal(commands.length, 3);
          assert.ok(pending().includes('third'));
        } else {
          assert.deepEqual(commands.map(c => c.message), ['parent', 'first', 'second', 'third']);
          assert.equal(commands[3].type, mode === 'mixed-long' ? 'steer' : 'prompt');
          if (mode === 'mixed-long') consume(native.steering);
          finish();
          assert.deepEqual(snapshot().map(entry => entry.source), kept);
        }
        const count = commands.length;
        open('restarted'); await advance(16000);
        assert.equal(commands.length, count);
        assert.equal(texts().includes('third'), count === 3);
        return;
      }
      const rounds = mode === 'steer' ? 7 : 1;
      let validRows = 0;
      for (let round = 0; round < rounds; round++) {
        const prior = pending().length;
        type('same'); host.querySelector('.rtc-send').click(); await tick();
        assert.equal(pending().length, prior + 1);
        if (mode === 'follow_up') chooseAfter();
        enter('same'); await advance(2000); enter('same'); await advance(5999);
        const local = snapshot().slice(-3);
        assert.deepEqual(local.map(row => row.held), [false, true, true]);
        assert.equal(commands.length, round * 3 + 1);
        await advance(1);
        const first = snapshot().slice(-3);
        // Acceptance appends a new slot under the parent request, then
        // removes the first hold. The second hold is still the original.
        assert.deepEqual(first.map(row => row.held), [false, true, false]);
        assert.equal(first[1].source, local[2].source);
        assert.equal(JSON.parse(first[2].source).writer, JSON.parse(local[0].source).writer);
        assert.equal(record().queueCount, 1);
        await advance(2000);
        const kind = mode === 'follow_up' ? 'follow_up' : 'steer';
        assert.deepEqual(commands.slice(-3).map(c => c.type), ['prompt', kind, kind]);
        assert.equal(record().queueCount, 2);
        const retained = snapshot().slice(-3).map(row => JSON.parse(row.source));
        if (mode === 'late-http') {
          assert.equal(retained[1].delivery, 'held');
          assert.equal(snapshot().at(-2).held, false);
        } else {
          assert.ok(retained.every(row => row.writer === retained[0].writer && !row.delivery));
          assert.deepEqual(retained.map(row => !!row.hasSteer), [false, true, true]);
          assert.equal(host.querySelectorAll('.rtc-queue-cancel').length, 0);
        }
        assert.equal(pending().length, prior + 3);
        const lane = mode === 'follow_up' ? native.followUp : native.steering;
        while (lane.length) {
          rpc(assistant);
          lane.shift(); rpc({ type: 'queue_update', ...native }); rpc(user);
          assert.equal(pending().length, prior + 3);
          if (mode === 'partial') break;
        }
        rpc(assistant);
        if (mode === 'anonymous') emit({ type: 'agent_settled', aborted: false });
        else rpc({ type: 'agent_settled', aborted: mode === 'aborted' });
        state('idle');
        late.resolve(); await tick();
        validRows += 3;
      }
      assert.equal(validRows, mode === 'steer' ? 21 : 3);
      const expected = unproven + (['partial', 'anonymous', 'aborted'].includes(mode) ? 3 : 0);
      assert.equal(pending().length, expected);
      assert.deepEqual(snapshot().slice(0, unproven).map(entry => entry.source), kept);
      open('restarted'); await advance(16000);
      assert.equal(texts().length, expected);
      assert.equal(commands.length, rounds * 3);
    });
  }
  await scenario('rejected-steer-edited', async ({ record, start, state, emit, pending, open }) => {
    const generation = createModelGeneration();
    generation.noteCommandAccepted({ type: 'prompt', id: 'parent', message: 'initial' });
    generation.observe({ type: 'response', id: 'parent', command: 'prompt', success: true, data: { disposition: 'started' } });
    generation.observe({ type: 'agent_start' });
    start('parent', 'initial');
    assert.ok(markPendingRun(record(), 'initial', 'parent'));
    const reject = Promise.withResolvers();
    const rpc = event => emit(projectRuntimeEvent(generation.observe(event)));
    global.fetch = async (_, options) => {
      const { command } = JSON.parse(options.body);
      generation.noteCommandAccepted({ ...command, id: 'rejected' });
      emit({ type: 'execution_submission', command: 'steer', id: 'rejected' });
      await reject.promise;
      rpc({ type: 'response', command: 'steer', id: 'rejected', success: false });
      return { json: async () => ({ ok: false, code: 'prompt_rejected' }) };
    };
    type('not delivered'); host.querySelector('.rtc-send').click(); await tick();
    type('new draft'); reject.resolve(); await tick();
    assert.deepEqual(pending(), ['initial', 'not delivered']);
    rpc({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'stop' } });
    rpc({ type: 'agent_settled', aborted: false }); state('idle');
    open('replacement'); await tick();
    assert.ok(texts().includes('not delivered'), 'parent success cannot retire a rejected steer');
  });
  ok('Runtime 原生排队结算及归属反例', await require('../model-generation.cjs')() > 0);

  for (const mode of ['short', 'cancel', 'long', 'now', 'lost']) {
    await scenario('default-steer-' + mode, async ({ start, end, commands, advance, pending }) => {
      start('initial', 'first');
      assert.match(host.querySelector('.composer-delivery').textContent, /尽快补充/);
      enter('queued');
      if (mode === 'now') { host.querySelector('.rtc-queue-now').click(); await tick(); }
      if (mode !== 'long') end('initial');
      type('independent');
      if (mode === 'lost') global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command);
        throw new Error('lost transport');
      };
      await advance(7999);
      if (mode !== 'now') {
        assert.deepEqual(commands, []);
        assert.ok(host.querySelector('.rtc-queue-cancel'), 'must keep the entire undo interval');
        if (mode === 'cancel') host.querySelector('.rtc-queue-cancel').click();
      }
      await advance(1);
      const expected = mode === 'cancel' ? [] : [[['long', 'now'].includes(mode) ? 'steer' : 'prompt', 'queued']];
      assert.deepEqual(commands.map(c => [c.type, c.message]), expected);
      if (mode === 'long') end('initial');
      if (mode === 'short') end(commands[0].id);
      await advance(60000);
      assert.equal(commands.length, expected.length);
      assert.equal(editor().value, 'independent');
      assert.deepEqual(pending(), mode === 'lost' ? ['queued'] : []);
    });
  }

  await scenario('short-turn', async ({ start, end, advance, commands, pending }) => {
    start('first', 'initial');
    await advance(5000);
    chooseAfter(); enter('after this turn');
    await advance(6000); end('first');
    type('independent draft');
    await advance(1999);
    assert.equal(commands.length, 0);
    const cancellable = !!host.querySelector('.rtc-queue-cancel');
    await advance(1);
    assert.deepEqual(commands.map(c => [c.type, c.message]), [['prompt', 'after this turn']], 'must dispatch after 8 s even if the 11 s run ended at 6 s');
    assert.ok(cancellable, 'keep Cancel through the entire interval');
    assert.equal(editor().value, 'independent draft');
    assert.deepEqual(pending(), ['after this turn']);
    end(commands[0].id); await advance(9000);
    assert.equal(commands.length, 1);
    assert.deepEqual(pending(), []);
  });

  for (const mode of ['shutdown', 'shutdown-late-click', 'user', 'other-window', 'unknown', 'mismatch']) {
    await scenario('stop-origin-' + mode, async ({ start, record, emit, open, advance, commands, pending }) => {
      start('active', 'original');
      assert.ok(markPendingRun(record(), 'original', 'active'));
      enter('still local');
      type('new draft');
      const clicked = ['user', 'shutdown-late-click'].includes(mode);
      if (clicked) host.querySelector('.rtc-stop').click();
      const user = ['user', 'other-window'].includes(mode);
      const stopOrigin = mode === 'unknown' ? undefined : user || mode === 'mismatch' ? 'user' : 'shutdown';
      emit({ type: 'stop_state', state: 'stopping', pending: true, stopOrigin });
      emit({ type: 'agent_settled', aborted: true, generationRequestId: 'active' });
      emit({ type: 'stop_state', state: 'stopped', pending: false, queue: 'cleared', clearedCount: 0,
        evidence: 'abort-response', stopOrigin: mode === 'mismatch' ? 'shutdown' : stopOrigin });
      assert.equal(editor().value, 'new draft');
      assert.equal(host.querySelector('.rtc-queue-cancel'), null);
      const expected = user ? [] : ['original', 'still local'];
      assert.deepEqual(pending(), expected);
      open('replacement'); await advance(60000);
      assert.deepEqual(texts(), expected);
      if (!user) assert.match(cards()[1].textContent, /本地排队.*未见提交记录/);
      open('replacement'); await advance(60000);
      assert.deepEqual(texts(), expected);
      assert.deepEqual(commands.map(command => command.type), clicked ? ['abort'] : []);
    });
  }

  for (const mode of ['cancel', 'confirm', 'elapsed', 'already-cancelled']) {
    await scenario('restart-during-hold-' + mode, async ({ start, open, record, commands, advance, end }) => {
      const { restartRuntimeSession } = await import('../../public/runtime-restart.js');
      const send = global.fetch, actions = [];
      global.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        if (body.command) return send(url, options);
        actions.push(body);
        return { json: async () => body.action === 'restart-impact' ? { ok: true, version: '1'.repeat(64),
          impact: { turn: false, writes: false, compaction: false, unknown: false,
            approvals: 0, processes: 0, children: 0, deliveries: 0 } } : { ok: true } };
      };
      start('first', 'initial'); enter('scheduled'); end('first');
      if (mode === 'already-cancelled') host.querySelector('.rtc-queue-cancel').click();
      type('independent draft');
      const result = restartRuntimeSession({ ...record().owner }, () => true);
      await tick();
      if (mode !== 'already-cancelled') {
        assert.deepEqual(actions.map(row => row.action), ['restart-impact']);
        assert.match(document.querySelector('#confirmCard').textContent, /本地排队/);
        if (mode === 'elapsed') {
          const card = document.querySelector('#confirmCard'), old = card.querySelector('button.danger');
          await advance(7999);
          assert.equal(card.querySelector('button.danger'), old);
          assert.deepEqual(commands, []);
          await advance(1);
          assert.equal(document.querySelector('#confirmLayer').hidden, false, 'keep the restart decision visible after delivery');
          assert.match(card.textContent, /队列已变化/);
          assert.equal(card.querySelector('button.danger'), null);
          assert.equal(document.activeElement.textContent, '取消');
          old.click(); await tick();
          assert.deepEqual(actions.map(row => row.action), ['restart-impact']);
          assert.equal(editor().value, 'independent draft');
          assert.ok([...card.querySelectorAll('button')].some(b => b.textContent === '重新核对' && !b.disabled));
          document.activeElement.click();
        } else document.querySelector('#confirmCard ' + (mode === 'cancel' ? 'button:not(.danger)' : 'button.danger')).click();
      }
      assert.equal(document.querySelector('#confirmLayer').hidden, true);
      const response = await result;
      const restarted = mode === 'confirm' || mode === 'already-cancelled';
      assert.equal(response.ok, restarted);
      assert.deepEqual(actions.map(row => row.action), restarted ? ['restart-impact', 'restart'] : ['restart-impact']);
      if (restarted) {
        assert.equal(actions[1].args.confirmed, mode === 'confirm');
        open('replacement');
      }
      await advance(9000);
      assert.deepEqual(commands.map(item => [item.type, item.message]), restarted ? [] : [['prompt', 'scheduled']]);
      if (mode === 'confirm') assert.deepEqual(texts(), ['scheduled']);
    });
  }

  for (const reply of ['success', 'stale', 'lost']) {
    await scenario('confirmed-restart-in-flight-' + reply, async ({ start, open, record, commands, advance, end, pending, target }) => {
      const { restartRuntimeSession } = await import('../../public/runtime-restart.js');
      const { runRuntimeLifecycleAction, runtimeLifecyclePending } = await import('../../public/runtime-resources.js');
      const send = global.fetch, requests = [], gate = Promise.withResolvers();
      global.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        if (body.command) return send(url, options);
        requests.push(body.action);
        if (body.action === 'restart') {
          await gate.promise;
          if (reply === 'lost') throw Error('reply lost');
          return { json: async () => reply === 'success' ? { ok: true } : { ok: false, code: 'restart_impact_changed' } };
        }
        return { json: async () => ({ ok: true, version: '2'.repeat(64), impact: { turn: false, writes: false,
          compaction: false, unknown: false, approvals: 0, processes: 0, children: 0, deliveries: 0 } }) };
      };
      start('first', 'initial'); enter('scheduled'); end('first');
      type('independent draft');
      await advance(7900);
      const result = runRuntimeLifecycleAction(target, () => restartRuntimeSession({ ...record().owner }, () => true));
      await tick();
      document.querySelector('#confirmCard button.danger').click();
      try {
        await tick();
        assert.ok(runtimeLifecyclePending(target));
        assert.deepEqual(requests, ['restart-impact', 'restart']);
        await advance(100);
        assert.deepEqual(commands, []);
        assert.deepEqual(texts(), ['scheduled']);
        assert.equal(editor().value, 'independent draft');
      } finally { gate.resolve(); await result; }
      await advance(60000);
      assert.deepEqual(commands, []);
      assert.deepEqual(pending(), ['scheduled']);
      open('replacement');
      assert.deepEqual(texts(), ['scheduled']);
    });
  }

  for (const running of [false, true]) for (const mode of ['confirm', 'process', 'cancel']) {
    await scenario('restart-during-history-' + mode + '-' + running, async ({ start, record, commands, advance, end, target, pending }) => {
      const { restartRuntimeSession } = await import('../../public/runtime-restart.js');
      const { runRuntimeLifecycleAction } = await import('../../public/runtime-resources.js');
      const send = global.fetch, requests = [], history = Promise.withResolvers(), restart = Promise.withResolvers();
      global.fetch = async (url, options) => {
        if (!options?.body && String(url).includes('conversationId=')) {
          requests.push('history');
          await history.promise;
          return { json: async () => ({ ok: false, code: 'history_unavailable' }) };
        }
        const body = options?.body && JSON.parse(options.body);
        if (!body || body.command) return send(url, options);
        requests.push(body.action);
        if (body.action === 'restart') {
          await restart.promise;
          return { json: async () => ({ ok: true }) };
        }
        return { json: async () => ({ ok: true, version: '3'.repeat(64), impact: { turn: running, writes: false,
          compaction: false, unknown: false, approvals: 0, processes: mode === 'process' ? 1 : 0, children: 0, deliveries: 0 } }) };
      };
      assert.ok(runtimeStore.history(target, [], record().owner, record().cursor, { timeline: [], truncated: true }));
      start('first', 'initial'); enter('scheduled');
      if (!running) end('first');
      await advance(7900);
      host.querySelector('[data-history-page="earlier"]').click(); await tick();
      assert.deepEqual(requests, ['history']);
      const result = runRuntimeLifecycleAction(target, () => restartRuntimeSession({ ...record().owner }, () => true));
      await tick();
      const card = document.querySelector('#confirmCard'), shown = !document.querySelector('#confirmLayer').hidden;
      const warned = shown && card.textContent.includes('本地排队');
      if (shown) card.querySelector(mode === 'cancel' ? 'button:not(.danger)' : 'button.danger').click();
      try {
        await tick();
        history.resolve(); await tick();
        await advance(100);
        assert.deepEqual(commands.map(c => c.type), mode === 'cancel' ? [running ? 'steer' : 'prompt'] : []);
        assert.ok(warned, 'history loading must not hide this window’s pending timers');
        assert.deepEqual(requests, mode === 'cancel' ? ['history', 'restart-impact'] : ['history', 'restart-impact', 'restart']);
        if (mode !== 'cancel') assert.deepEqual(pending(), ['scheduled']);
      } finally { restart.resolve(); await result; }
    });
  }

  await scenario('restart', async ({ start, open, record, commands, advance, end }) => {
    start('submitted', 'received');
    assert.ok(markPendingRun(record(), 'received', 'submitted'));
    chooseAfter(); enter('local only');
    open('restarted'); await advance(12000);
    assert.equal(commands.length, 0);
    assert.deepEqual(texts(), ['received', 'local only']);
    assert.match(cards()[0].textContent, /执行状态未确认/);
    assert.match(cards()[1].textContent, /本地排队.*未见提交记录/);
    assert.equal(editor().value, '');
    cards()[1].querySelector('.rtc-recovery-edit').click();
    assert.equal(editor().value, 'local only');
    assert.equal(commands.length, 0);
    host.querySelector('.rtc-send').click(); await tick();
    assert.equal(commands[0].message, 'local only');
    end(commands[0].id);
    open('reloaded'); await tick();
    assert.deepEqual(texts(), ['received']);
    assert.equal(commands.length, 1);
  });

  await scenario('single-discard', async ({ start, end, open, record, commands }) => {
    assert.ok(markPendingRun(record(), 'same', 'a'));
    assert.ok(markPendingRun(record(), 'same', 'a', { steer: true }));
    interruptPendingRun(record(), 'a');
    open('new');
    start('unrelated', 'same'); end('unrelated');
    type('do not overwrite');
    const discard = host.querySelector('.rtc-recovery-discard');
    assert.ok(discard, 'a recovery card needs its own disposition action');
    discard.click(); await tick();
    document.querySelector('#confirmCard button.danger').click(); await tick();
    assert.deepEqual(texts(), ['same']);
    assert.equal(editor().value, 'do not overwrite');
    open('newer'); await tick();
    assert.deepEqual(texts(), ['same']);
    assert.equal(commands.length, 0);
  });

  await scenario('cancel-after-end', async ({ start, end, commands, advance, pending }) => {
    start('turn', 'original'); chooseAfter(); enter('cancel');
    await advance(4000); end('turn'); await advance(3999);
    host.querySelector('.rtc-queue-cancel').click(); await advance(8000);
    assert.deepEqual(commands, []);
    assert.deepEqual(pending(), []);
  });

  await scenario('pagehide', async ({ start, end, commands, advance, record, open }) => {
    start('turn', 'initial'); chooseAfter(); enter('after reload'); end('turn');
    window.dispatchEvent(new window.Event('pagehide'));
    assert.deepEqual(recoveredInputTexts(record(), record().owner.backendInstance), ['after reload']);
    await advance(12000);
    open(record().owner.backendInstance);
    assert.deepEqual(texts(), ['after reload']);
    assert.match(cards()[0].textContent, /本地排队.*未见提交记录/);
    assert.deepEqual(commands, []);
  });

  await scenario('fallback-id', async ({ start, end, advance, commands, pending, open }) => {
    open('backend', { fallback: { snapshot: () => null, arm: async (_, command) => ({ ...command, id: 'armed-id' }) } });
    start('turn', 'initial'); chooseAfter(); enter('preserve id'); end('turn');
    await advance(8000);
    assert.deepEqual(commands.map(c => c.id), ['armed-id']);
    assert.deepEqual(pending(), ['preserve id']);
    end('armed-id'); assert.deepEqual(pending(), []);
  });

  await scenario('ordered-successors', async ({ start, end, commands, advance, pending }) => {
    start('turn', 'original'); chooseAfter(); enter('first');
    await advance(100); enter('second');
    await advance(6900); end('turn'); await advance(1000);
    assert.deepEqual(commands.map(c => c.message), ['first']);
    await advance(100);
    assert.deepEqual(commands.map(c => [c.type, c.message]), [['prompt', 'first'], ['follow_up', 'second']]);
    assert.deepEqual(pending(), ['first', 'second']);
  });

  for (const mode of ['within', 'between', 'after', 'cancel']) {
    await scenario('wait-order-' + mode, async ({ start, end, commands, advance, emit, state }) => {
      start('turn', 'original'); chooseAfter(); enter('setup');
      await advance(200); enter('prepare'); await advance(600); enter('execute');
      await advance(4400); end('turn');
      const send = global.fetch;
      global.fetch = async (url, options) => {
        const command = options?.body && JSON.parse(options.body).command;
        if (command?.type !== 'prompt') return send(url, options);
        commands.push(command);
        const { id } = command;
        emit({ type: 'execution_submission', command: 'prompt', id });
        emit({ type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
        emit({ type: 'agent_start', generationRequestId: id }); state('running');
        return { json: async () => ({ ok: true }) };
      };
      await advance(2800); await advance(200); await advance(600);
      if (mode === 'cancel') host.querySelector('.rtc-queue-cancel').click();
      await advance(mode === 'within' ? 14399 : mode === 'after' ? 15001 : 14401);
      assert.deepEqual(commands.map(c => c.message), ['setup']);
      emit({ type: 'message_start', generationRequestId: commands[0].id,
        message: { role: 'user', content: [{ type: 'text', text: 'setup' }] } });
      await tick(12);
      assert.deepEqual(commands.map(c => c.message), mode === 'within' ? ['setup', 'prepare', 'execute']
        : mode === 'cancel' ? ['setup', 'execute'] : ['setup']);
      assert.deepEqual(texts(), ['between', 'after'].includes(mode) ? ['prepare', 'execute'] : []);
    });
  }

  for (const mode of ['edit', 'resend']) {
    await scenario('attempted-reopen-' + mode, async ({ open, start, end, advance, commands, pending }) => {
      start('turn', 'first'); chooseAfter(); enter('retry once'); end('turn'); await advance(8000);
      assert.equal(commands.length, 1);
      open('next-backend'); await advance(16000);
      assert.deepEqual(texts(), ['retry once']);
      assert.match(cards()[0].textContent, /执行状态未确认/);
      cards()[0].querySelector('.rtc-recovery-' + mode).click(); await tick();
      if (mode === 'edit') editor().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      else document.querySelector('#confirmCard button.primary').click();
      await tick();
      assert.deepEqual(commands.map(c => c.message), ['retry once', 'retry once']);
      assert.notEqual(commands[0].id, commands[1].id);
      assert.deepEqual(texts(), []);
      assert.deepEqual(pending(), ['retry once']);
      end(commands[1].id); open('third-backend'); await advance(20000);
      assert.deepEqual(texts(), []);
      assert.equal(commands.length, 2);
    });
  }

  for (const delivery of ['steer', 'follow_up']) for (const mode of ['aborted', 'unknown', 'failed', 'gap', 'mismatch', 'different-run', 'stop', 'anonymous', 'generation', 'compaction']) {
    await scenario(delivery + '-' + mode, async ({ start, end, commands, advance, emit, state, record, pending }) => {
      start('run', 'first');
      if (delivery === 'follow_up') chooseAfter();
      enter('never auto-replay');
      if (mode === 'stop') emit({ type: 'stop_state', state: 'stopping', pending: true });
      if (mode === 'anonymous') { emit({ type: 'agent_settled', aborted: false }); state('idle'); }
      else end(mode === 'mismatch' ? 'wrong' : 'run', ['failed', 'unknown', 'aborted'].includes(mode) ? mode : 'success', mode === 'gap' ? 2 : 1);
      if (mode === 'different-run') { start('other', 'second'); end('other'); }
      if (mode === 'compaction') { emit({ type: 'compaction_start' }); emit({ type: 'compaction_end' }); }
      if (mode === 'generation') {
        const next = { ...record().owner, runtimeGeneration: 'two' };
        observeRuntimeFrame({ type: 'runtime_state', owner: next, item: { ...record().item, revision: 100, owner: next } });
      }
      await advance(12000);
      assert.deepEqual(commands, []);
      assert.deepEqual(pending(), ['never auto-replay']);
    });
  }

  await scenario('manual-confirm', async ({ record, open, commands, end }) => {
    assert.ok(markPendingRun(record(), 'old text', 'a'));
    open('new');
    type('another draft');
    cards()[0].querySelector('.rtc-recovery-edit').click();
    assert.equal(editor().value, 'another draft');
    const resend = () => cards()[0].querySelector('.rtc-recovery-resend').click();
    resend(); await tick();
    assert.equal(commands.length, 0);
    document.querySelector('#confirmCard button:not(.primary)').click(); await tick();
    assert.deepEqual(texts(), ['old text']);
    resend(); await tick();
    document.querySelector('#confirmCard button.primary').click(); await tick();
    assert.deepEqual(commands.map(c => c.message), ['old text']);
    assert.equal(editor().value, 'another draft');
    end(commands[0].id);
    open('reloaded'); await tick();
    assert.deepEqual(texts(), []);
    assert.equal(editor().value, 'another draft');
  });

  await scenario('inflight-reload', async ({ start, end, open, commands, advance, record }) => {
    start('turn', 'initial'); chooseAfter(); enter('might have arrived'); end('turn');
    const key = textDraftKey(record()) + ':unsettled';
    const slot = Object.keys(localStorage).find(name => name.startsWith(key + ':input:'));
    const before = localStorage.getItem(slot);
    const marker = key + ':attempted:' + encodeURIComponent(JSON.parse(before)[0].writer);
    let release;
    global.fetch = async (_, options) => {
      commands.push(JSON.parse(options.body).command);
      assert.equal(localStorage.getItem(marker), 'queued:' + commands[0].id);
      return new Promise(resolve => { release = () => resolve({ json: async () => ({ ok: false }) }); });
    };
    await advance(8000);
    assert.equal(commands.length, 1);
    assert.equal(localStorage.getItem(slot), before, 'never overwrite the input when handing off a timer');
    assert.equal(localStorage.getItem(marker), 'queued:' + commands[0].id);
    const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
    assert.equal(captureRecoveredInputs(record(), 'cold-start').entries[0].held, false);
    open('restarted'); release(); await advance(12000);
    assert.deepEqual(texts(), ['might have arrived']);
    assert.match(cards()[0].textContent, /执行状态未确认/);
    assert.equal(commands.length, 1);
  });
  await scenario('preflight', async ({ start, end, commands, advance, open, pending }) => {
    let confirm;
    const models = { get: () => null, refresh: async () => true, captureSendIntent: () => ({
      current: () => true, confirm: () => new Promise(resolve => { confirm = resolve; }),
    }) };
    open('backend', { models });
    start('first', 'initial'); chooseAfter(); enter('follow');
    await advance(8000);
    const before = confirm;
    end('first'); before(true); await tick();
    assert.notEqual(confirm, before, 'the new prompt must recheck the model');
    assert.equal(commands.length, 0);
    confirm(true); await tick();
    assert.deepEqual(commands.map(c => [c.type, c.message]), [['prompt', 'follow']]);
    end(commands[0].id); assert.deepEqual(pending(), []);
  });

  await scenario('failed-write', async ({ start, end, commands, advance, pending }) => {
    start('first', 'initial'); chooseAfter(); enter('keep on quota failure'); end('first');
    const proto = window.Storage.prototype, set = proto.setItem;
    try {
      proto.setItem = function(key, value) {
        if (key.endsWith(':unsettled') || key.includes(':unsettled:attempted:')) throw new Error('quota');
        return set.call(this, key, value);
      };
      await advance(8000);
    } finally { proto.setItem = set; }
    assert.deepEqual(commands, []);
    assert.deepEqual(pending(), ['keep on quota failure']);
    assert.match(cards()[0].textContent, /本地排队.*未见提交记录/);
  });

  await scenario('concurrent-writers', async ({ record, start, commands, advance, pending }) => {
    start('turn', 'first'); chooseAfter(); enter('window A');
    const journal = textDraftKey(record()) + ':unsettled';
    const proto = window.Storage.prototype, set = proto.setItem;
    let appended = false;
    const appendInPeer = () => {
      if (appended) return;
      appended = true;
      assert.ok(markPendingRun(record(), 'window B', 'other-writer', { held: true }));
      assert.deepEqual(pending(), ['window A', 'window B']);
    };
    try {
      proto.setItem = function(key, value) {
        if (key === journal || key.startsWith(journal + ':attempted:')) appendInPeer();
        return set.call(this, key, value);
      };
      global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command);
        return new Promise(() => {});
      };
      await advance(8000);
      assert.ok(appended);
      assert.deepEqual(commands.map(item => item.message), ['window A']);
      assert.deepEqual(pending(), ['window A', 'window B']);
    } finally { proto.setItem = set; }
  });

  for (const mode of ['add', 'marker-read', 'marker-write', 'refused', 'queued', 'cancel']) {
    await scenario('peer-write-' + mode, async ({ start, record, advance, commands, open, pending }) => {
      start('turn', 'first'); chooseAfter();
      const scope = textDraftKey(record()) + ':unsettled';
      const proto = window.Storage.prototype;
      const methods = { getItem: proto.getItem, setItem: proto.setItem, removeItem: proto.removeItem };
      let injected = false, fault = false;
      const peer = key => {
        if (injected || !key.startsWith(scope) || key.includes(':attempted:')) return;
        if (mode.startsWith('marker') && !fault) return;
        injected = true;
        assert.ok(markPendingRun(record(), 'pending B', 'peer', { held: true }));
        assert.ok(pending().includes('pending B'));
      };
      if (mode !== 'add') enter('pending A');
      try {
        for (const [name, fn] of Object.entries(methods)) proto[name] = function(key, ...args) {
          if (key.startsWith(scope + ':attempted:') && !fault
            && (mode === 'marker-read' && name === 'getItem' || mode === 'marker-write' && name === 'setItem')) {
            fault = true; throw new Error('marker failure');
          }
          if (name !== 'getItem') peer(key);
          return fn.call(this, key, ...args);
        };
        if (mode === 'add') enter('pending A');
        else if (mode === 'cancel') host.querySelector('.rtc-queue-cancel').click();
        else {
          if (mode === 'refused') global.fetch = async (_, options) => {
            commands.push(JSON.parse(options.body).command);
            return { json: async () => ({ ok: false, code: 'prompt_rejected' }) };
          };
          await advance(8000);
        }
      } finally { Object.assign(proto, methods); }
      assert.equal(fault, mode.startsWith('marker'));
      assert.ok(injected, 'peer saves an independent queue row at the write boundary');
      assert.deepEqual(commands.map(c => c.message), ['queued', 'refused'].includes(mode) ? ['pending A'] : []);
      open('fresh'); await advance(20000);
      assert.deepEqual(texts().sort(), mode === 'cancel' ? ['pending B'] : ['pending A', 'pending B']);
    });
  }
  await scenario('attempt-not-flushed', async ({ start, end, record, open, advance, commands }) => {
    start('turn', 'first'); chooseAfter(); enter('separate local queue');
    const scope = textDraftKey(record()) + ':unsettled';
    const copy = Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith(scope))
      .map(key => [key, localStorage.getItem(key)]));
    end('turn'); await advance(8000);
    assert.deepEqual(commands.map(c => c.message), ['separate local queue']);
    for (const key of Object.keys(localStorage)) if (key.startsWith(scope)) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(copy)) localStorage.setItem(key, value);
    open('new'); await advance(12000);
    assert.equal(commands.length, 1);
    assert.deepEqual(texts(), ['separate local queue']);
    assert.match(cards()[0].textContent, /本地排队.*执行状态未确认/);
    assert.doesNotMatch(cards()[0].textContent, /尚未提交/);
  });

  for (const fault of ['model', 'storage', 'rejected', 'lost']) {
    await scenario('predecessor-' + fault, async ({ start, end, open, commands, pending, advance }) => {
      let checks = 0;
      if (fault === 'model') open('backend', { models: { get: () => null, refresh: async () => true,
        captureSendIntent: () => ({ current: () => true, confirm: async () => ++checks > 1 }) } });
      start('turn', 'initial'); chooseAfter(); enter('prepare'); await advance(200); enter('execute');
      if (fault === 'rejected' || fault === 'lost') {
        global.fetch = async (_, options) => {
          commands.push(JSON.parse(options.body).command);
          if (fault === 'lost') throw new Error('lost');
          return { json: async () => ({ ok: false, code: 'prompt_rejected' }) };
        };
      } else end('turn');
      const proto = window.Storage.prototype, set = proto.setItem;
      let hit = false;
      try {
        if (fault === 'storage') proto.setItem = function(key, value) {
          if (!hit && (key.endsWith(':unsettled') || key.includes(':unsettled:attempted:'))) {
            hit = true; throw new Error('quota');
          }
          return set.call(this, key, value);
        };
        await advance(7800); await advance(200);
      } finally { proto.setItem = set; }
      if (fault === 'storage') assert.ok(hit);
      if (fault === 'model') assert.equal(checks, 1);
      assert.deepEqual(commands.map(item => item.message), ['lost', 'rejected'].includes(fault) ? ['prepare'] : []);
      assert.deepEqual(pending(), ['prepare', 'execute']);
      assert.deepEqual(texts(), ['prepare', 'execute']);
      assert.match(cards()[1].textContent, /本地排队.*未见提交记录/);
    });
  }

  for (const delivery of ['steer', 'follow_up']) await scenario('draft-file-' + delivery, async ({ start, end, commands, advance }) => {
    start('first', 'initial');
    if (delivery === 'follow_up') chooseAfter();
    enter('only queued text');
    const send = global.fetch;
    global.fetch = async (url, options) => String(url).includes('/api/upload?')
      ? { json: async () => ({ ok: true, id: 'a'.repeat(32) + '_draft.txt', name: 'draft.txt', kind: 'text',
        text: 'file contents', chars: 13, path: 'C:/fixture/.uploads/draft.txt', size: options.body.size }) }
      : send(url, options);
    const drop = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new window.File(['file contents'], 'draft.txt', { type: 'text/plain' })] } });
    host.querySelector('.rtc-composer').dispatchEvent(drop); await tick();
    type('keep this draft'); end('first'); await advance(8000);
    assert.deepEqual(commands.map(c => [c.type, c.message, c.images]), [['prompt', 'only queued text', undefined]]);
    assert.match(host.querySelector('.rtc-attachment-tray').textContent, /draft.txt/);
    assert.equal(editor().value, 'keep this draft');
  });

  for (const action of ['resend', 'discard']) {
    await scenario('confirm-switch-' + action, async ({ record, open, target, show, commands }) => {
      assert.ok(markPendingRun(record(), 'protected', 'old'));
      open('new');
      const peer = { ...owner('peer'), backendInstance: 'new' };
      runtimeStore.seed({ backendInstance: 'new', items: [{ ...record().item, owner: peer, conversationId: 'peer',
        nativeSessionId: peer.sessionId, workspace: workspace('peer') }] });
      cards()[0].querySelector('.rtc-recovery-' + action).click(); await tick();
      show('peer'); show(target);
      document.querySelector('#confirmCard button.' + (action === 'resend' ? 'primary' : 'danger')).click(); await tick();
      assert.equal(document.querySelector('#confirmLayer').hidden, false);
      assert.match(document.querySelector('#ui4ConfirmStatus').textContent, /变化/);
      document.querySelector('#confirmCard .modal-actions button').click(); await tick();
      assert.deepEqual(commands, []);
      assert.deepEqual(texts(), ['protected']);
    });
  }
  await scenario('edit-new-text', async ({ record, open, commands, end }) => {
    assert.ok(markPendingRun(record(), 'old', 'old'));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    type('unrelated'); type('old');
    host.querySelector('.rtc-send').click(); await tick(); end(commands[0].id);
    open('next'); assert.deepEqual(texts(), ['old']);
  });
  for (const mode of ['enter', 'button', 'lost', 'retyped', 'new-edit', 'independent']) {
    await scenario('restore-submit-' + mode, async ({ record, open, commands, end, pending, advance }) => {
      const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
      assert.ok(markPendingRun(record(), 'same', 'another'));
      assert.ok(markPendingRun(record(), 'same', 'selected', { held: true }));
      open('retry');
      const original = captureRecoveredInputs(record(), 'retry').entries;
      if (mode === 'independent') type('same');
      else cards()[1].querySelector('.rtc-recovery-edit').click();
      assert.equal(editor().value, 'same');
      if (mode === 'retyped') { type('changed'); type('same'); }
      const send = global.fetch;
      global.fetch = async (url, options) => {
        if (mode === 'lost') {
          commands.push(JSON.parse(options.body).command);
          throw Error('lost before receipt');
        }
        if (mode === 'new-edit') type('my next draft');
        return send(url, options);
      };
      if (mode === 'button') host.querySelector('.rtc-send').click();
      else editor().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await tick();
      assert.deepEqual(commands.map(command => command.message), ['same']);
      if (mode !== 'lost') end(commands[0].id);
      await advance(60000);
      assert.equal(editor().value, mode === 'lost' ? 'same' : mode === 'new-edit' ? 'my next draft' : '');
      const expected = ['lost', 'retyped', 'independent'].includes(mode) ? original : original.slice(0, 1);
      assert.deepEqual(pending(), expected.map(entry => entry.text));
      open('reloaded');
      assert.deepEqual(captureRecoveredInputs(record(), 'reloaded').entries.map(entry => entry.source),
        expected.map(entry => entry.source));
      assert.equal(commands.length, 1);
    });
  }
  await scenario('edit-discard-send', async ({ record, open, commands }) => {
    assert.ok(markPendingRun(record(), 'keep editor', 'old', { held: true }));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    cards()[0].querySelector('.rtc-recovery-discard').click(); await tick();
    document.querySelector('#confirmCard button.danger').click(); await tick();
    assert.deepEqual(texts(), []);
    assert.equal(editor().value, 'keep editor');
    host.querySelector('.rtc-send').click(); await tick();
    assert.deepEqual(commands.map(c => c.message), ['keep editor']);
  });
  await scenario('edit-discard-peer-draft', async ({ record, open, commands }) => {
    const { saveRuntimeDraft, restoreRuntimeDraft } = await import('../../public/runtime-draft.js');
    assert.ok(markPendingRun(record(), 'local projection', 'old', { held: true }));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    cards()[0].querySelector('.rtc-recovery-discard').click(); await tick();
    const key = textDraftKey(record()), proto = window.Storage.prototype, set = proto.setItem;
    let competed = false;
    try {
      proto.setItem = function(k, v) {
        if (k === key && !competed) {
          competed = true;
          assert.equal(saveRuntimeDraft(key, 'peer draft').status, 'saved');
        }
        return set.call(this, k, v);
      };
      document.querySelector('#confirmCard button.danger').click(); await tick();
      proto.setItem = set;
      if (!competed) assert.equal(saveRuntimeDraft(key, 'peer draft').status, 'saved');
      window.dispatchEvent(new window.Event('beforeunload'));
    } finally { proto.setItem = set; }
    assert.equal(editor().value, 'local projection');
    assert.equal(restoreRuntimeDraft(key), 'peer draft');
    assert.equal(competed, false, 'discarding a card must not claim the ordinary draft slot');
    assert.deepEqual(texts(), []);
    // A backend reconnect in the same tab intentionally preserves its
    // in-memory editor. Drop that record to exercise a cold start from disk.
    runtimeStore.seed({ backendInstance: 'cold-empty', items: [] });
    open('next'); assert.equal(editor().value, 'peer draft');
    assert.deepEqual(commands, []);
  });

  await scenario('edit-discard-peer-same-send', async ({ record, open, commands }) => {
    const { saveRuntimeDraft, restoreRuntimeDraft } = await import('../../public/runtime-draft.js');
    assert.ok(markPendingRun(record(), 'same text', 'old', { held: true }));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    const key = textDraftKey(record());
    saveRuntimeDraft(key, 'same text');
    const peerRaw = localStorage.getItem(key);
    cards()[0].querySelector('.rtc-recovery-discard').click(); await tick();
    document.querySelector('#confirmCard button.danger').click(); await tick();
    host.querySelector('.rtc-send').click(); await tick();
    assert.deepEqual(commands.map(c => c.message), ['same text']);
    assert.equal(restoreRuntimeDraft(key), 'same text');
    assert.equal(localStorage.getItem(key), peerRaw, 'sending must not rewrite the same-text draft owned by another window');
  });
  await scenario('edit-discard-peer-same-cancel', async ({ record, open, commands, advance, start }) => {
    const { saveRuntimeDraft, restoreRuntimeDraft } = await import('../../public/runtime-draft.js');
    assert.ok(markPendingRun(record(), 'same text', 'old', { held: true }));
    open('new'); start('ongoing', 'busy'); cards()[0].querySelector('.rtc-recovery-edit').click();
    const key = textDraftKey(record());
    saveRuntimeDraft(key, 'same text');
    const peerRaw = localStorage.getItem(key);
    cards()[0].querySelector('.rtc-recovery-discard').click(); await tick();
    document.querySelector('#confirmCard button.danger').click(); await tick();
    chooseAfter();
    editor().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(editor().value, '');
    assert.ok(host.querySelector('.rtc-queue-cancel'));
    host.querySelector('.rtc-queue-cancel').click();
    await advance(8000);
    assert.deepEqual(commands, []);
    assert.equal(restoreRuntimeDraft(key), 'same text');
    assert.equal(localStorage.getItem(key), peerRaw, 'cancelling must not rewrite the same-text draft owned by another window');
  });
  await scenario('external-draft', async ({ record, open, commands }) => {
    const { saveRuntimeDraft, restoreRuntimeDraft } = await import('../../public/runtime-draft.js');
    assert.ok(markPendingRun(record(), 'local', 'old'));
    open('new');
    const key = textDraftKey(record());
    saveRuntimeDraft(key, 'other window');
    cards()[0].querySelector('.rtc-recovery-edit').click();
    assert.equal(editor().value, '');
    assert.equal(restoreRuntimeDraft(key), 'other window');
    assert.deepEqual(commands, []);
  });
  for (const mode of ['unreadable', 'after-edit', 'unload']) {
    await scenario('restore-draft-' + mode, async ({ record, open, commands }) => {
      const { saveRuntimeDraft, restoreRuntimeDraft } = await import('../../public/runtime-draft.js');
      assert.ok(markPendingRun(record(), 'saved', 'prior', { held: true }));
      open('new');
      const key = textDraftKey(record()), proto = window.Storage.prototype, get = proto.getItem;
      if (mode === 'unreadable') saveRuntimeDraft(key, 'other window');
      try {
        if (mode === 'unreadable') proto.getItem = function(k) {
          if (k === key) throw new Error('access denied');
          return get.call(this, k);
        };
        cards()[0].querySelector('.rtc-recovery-edit').click();
      } finally { proto.getItem = get; }
      if (mode !== 'unreadable') saveRuntimeDraft(key, 'other window');
      if (mode === 'after-edit') await new Promise(resolve => setTimeout(resolve, 450));
      else window.dispatchEvent(new window.Event('beforeunload'));
      assert.equal(restoreRuntimeDraft(key), 'other window');
      assert.equal(editor().value, mode === 'unreadable' ? '' : 'saved');
      assert.deepEqual(texts(), ['saved']);
      assert.deepEqual(commands, []);
    });
  }
  await scenario('restore-unreadable-journal', async ({ record, open, commands }) => {
    assert.ok(markPendingRun(record(), 'protected', 'prior', { held: true }));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    const proto = window.Storage.prototype, get = proto.getItem;
    try {
      proto.getItem = function(key) {
        if (key.endsWith(':unsettled')) throw new Error('access denied');
        return get.call(this, key);
      };
      host.querySelector('.rtc-send').click(); await tick();
    } finally { proto.getItem = get; }
    assert.deepEqual(commands, []);
    assert.equal(editor().value, 'protected');
    assert.deepEqual(texts(), ['protected']);
  });
  for (const mode of ['short', 'running', 'cancel', 'lost']) {
    await scenario('restore-queue-' + mode, async ({ start, end, record, open, commands, advance }) => {
      assert.ok(markPendingRun(record(), 'same', 'one'));
      assert.ok(markPendingRun(record(), 'same', 'two', { held: true }));
      open('new'); start('ongoing', 'first'); chooseAfter();
      cards()[1].querySelector('.rtc-recovery-edit').click();
      editor().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert.equal(editor().value, '');
      if (mode === 'cancel') host.querySelector('.rtc-queue-cancel').click();
      if (mode !== 'running') end('ongoing');
      if (mode === 'lost') global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command); throw new Error('lost');
      };
      await advance(7999);
      assert.deepEqual(commands, []);
      await advance(1);
      const expected = mode === 'cancel' ? [] : [[mode === 'running' ? 'follow_up' : 'prompt', 'same']];
      assert.deepEqual(commands.map(item => [item.type, item.message]), expected);
      if (mode === 'running') {
        await advance(60000);
        assert.deepEqual(commands.map(item => [item.type, item.message]), expected);
      }
      if (mode === 'short') end(commands[0].id);
      open('next'); await advance(20000);
      assert.deepEqual(texts(), mode === 'short' ? ['same'] : ['same', 'same']);
      assert.match(cards()[0].textContent, /执行状态未确认/);
      if (mode !== 'short') assert.match(cards()[1].textContent, mode === 'cancel'
        ? /本地排队.*未见提交记录/ : /暂存输入.*执行状态未确认/);
    });
  }
  for (const quota of [false, true]) {
    await scenario('manual-resend-early-failure-' + quota, async ({ record, open, commands, start, end, pending }) => {
      const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
      assert.ok(markPendingRun(record(), 'keep me', 'source', { held: true }));
      open('retry');
      const proto = window.Storage.prototype, set = proto.setItem;
      let blocked = false;
      global.fetch = async (_, options) => {
        const { command } = JSON.parse(options.body);
        commands.push(command);
        try {
          proto.setItem = function(key, value) {
            if (quota && key.includes(':unsettled:input:')) { blocked = true; throw Error('quota'); }
            return set.call(this, key, value);
          };
          start(command.id, command.message);
        } finally { proto.setItem = set; }
        end(command.id, 'failed');
        return { json: async () => ({ ok: true }) };
      };
      cards()[0].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
      assert.equal(commands.length, 1);
      assert.equal(blocked, quota);
      assert.deepEqual(pending(), ['keep me']);
      open('reloaded');
      assert.deepEqual(texts(), ['keep me']);
      const [entry] = captureRecoveredInputs(record(), 'reloaded').entries;
      assert.equal(JSON.parse(JSON.parse(entry.source).writer)[3], quota ? 'source' : commands[0].id);
    });
  }
  const timings = ['running', 'failed-before-http', 'failed-after-http', 'success-before-http', 'lost-http'];
  const retries = timings.flatMap(timing => [false, true].map(duplicate => ({ timing, duplicate })));
  for (const timing of ['lost-before-failure', 'lost-after-failure']) {
    for (const edit of ['unchanged', 'new-draft', 'retyped']) retries.push({ timing, edit });
  }
  for (const { timing, duplicate, edit } of retries) {
    await scenario('manual-resend-fallback-' + timing + '-' + (edit || duplicate), async ({ record, open, commands, start, end, emit, pending }) => {
      const { createRuntimeFallback } = await import('../../public/runtime-fallback.js');
      const { onRuntimeChange } = await import('../../public/runtime-state.js');
      const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
      if (duplicate) assert.ok(markPendingRun(record(), 'same', 'independent'));
      assert.ok(markPendingRun(record(), 'same', 'retry'));
      const models = ['primary', 'backup'].map(id => ({ provider: 'fixture', id, input: ['text'] }));
      let selected = models[0];
      const fallback = createRuntimeFallback({
        store: runtimeStore, subscribe: onRuntimeChange,
        config: async () => ({ ok: true, config: { fallback: { enabled: true, chain: models.slice(1) } } }),
        models: { get: () => ({ model: selected, models, readStatus: 'success' }), refresh: async () => true },
        action: async ({ command }) => {
          if (command.type === 'set_model') {
            selected = models.find(model => model.id === command.modelId);
            emit({ type: 'response', command: 'set_model', id: command.id, success: true });
          } else {
            commands.push(command);
            if (edit === 'new-draft') type('keep this edit');
            if (edit === 'retyped') { type('new'); type('same'); }
            start(command.id, command.message, command.__fallbackOwner);
            if (timing === 'failed-before-http' || timing === 'lost-after-failure') end(command.id, 'failed');
            if (timing === 'success-before-http') end(command.id);
            if (timing.startsWith('lost-')) throw Error('lost backup HTTP acknowledgement');
          }
          return { ok: true };
        },
      });
      try {
        open('retry', { fallback });
        const send = global.fetch;
        global.fetch = async (_, options) => {
          const { command } = JSON.parse(options.body);
          commands.push(command);
          emit({ type: 'response', command: 'prompt', id: command.id, success: false,
            generationResult: { requestId: command.id, outcome: 'failed', hasVisibleOutput: false,
              failure: { class: 'rate_limited', retryable: true, source: 'pi-prompt-preflight', statusCode: 429 } } });
          return { json: async () => ({ ok: true }) };
        };
        if (edit) {
          cards()[0].querySelector('.rtc-recovery-edit').click();
          assert.equal(editor().value, 'same');
          host.querySelector('.rtc-send').click(); await tick();
        } else {
          cards().at(-1).querySelector('.rtc-recovery-resend').click(); await tick();
          document.querySelector('#confirmCard button.primary').click(); await tick();
        }
        assert.equal(commands.length, 2);
        assert.equal(commands[1].__fallbackOwner, commands[0].id);
        if (timing === 'failed-after-http' || timing === 'lost-before-failure') end(commands[1].id, 'failed');
        if (edit) {
          const draft = edit === 'new-draft' ? 'keep this edit' : edit === 'retyped' ? 'same' : '';
          assert.equal(editor().value, draft);
          assert.equal(record().draft, draft);
          assert.deepEqual(texts(), ['same']);
          global.fetch = send;
          if (!draft) type('same');
          host.querySelector('.rtc-send').click(); await tick();
          assert.equal(commands.length, 3);
          assert.equal(commands[2].message, draft || 'same');
          end(commands[2].id);
        }
        const remaining = duplicate ? ['independent'] : [];
        if (timing !== 'success-before-http') remaining.push(commands[1].id);
        const expected = remaining.map(() => 'same');
        assert.deepEqual(pending(), expected);
        if (timing === 'running' || timing === 'lost-http') interruptPendingRun(record(), commands[1].id);
        open('reloaded');
        assert.deepEqual(texts(), expected);
        const writers = captureRecoveredInputs(record(), 'reloaded')?.entries.map(entry => JSON.parse(JSON.parse(entry.source).writer)[3]) || [];
        assert.deepEqual(writers, remaining);
      } finally { fallback.dispose(); }
    });
  }

  await scenario('retry-restored-editor', async ({ record, open, commands, end }) => {
    assert.ok(markPendingRun(record(), 'retry me', 'old', { held: true }));
    open('new'); cards()[0].querySelector('.rtc-recovery-edit').click();
    const send = global.fetch;
    global.fetch = async () => { throw new Error('response lost'); };
    host.querySelector('.rtc-send').click(); await tick();
    assert.equal(editor().value, 'retry me');
    assert.match(cards()[0].textContent, /执行状态未确认/);
    global.fetch = send;
    host.querySelector('.rtc-send').click(); await tick();
    assert.deepEqual(commands.map(c => c.message), ['retry me']);
    end(commands[0].id); open('reloaded'); assert.deepEqual(texts(), []);
  });
  for (const held of [true, false]) {
    await scenario('missing-receipt-' + held, async ({ record, open, commands }) => {
      assert.ok(markPendingRun(record(), 'do not guess', 'prior', { held }));
      open('restarted');
      global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command);
        throw new Error('lost transport');
      };
      cards()[0].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
      assert.equal(commands.length, 1);
      open('reloaded'); await tick();
      assert.deepEqual(texts(), ['do not guess']);
      assert.match(cards()[0].textContent, /执行状态未确认/);
      assert.equal(commands.length, 1);
    });
  }
  for (const held of [true, false]) for (const proof of ['success', 'started', 'handled', 'rejected', 'aborted', 'owner-change', 'changed-source', 'stop']) {
    await scenario('reload-before-' + proof + '-' + held, async ({ record, open, commands, end, emit, pending, advance }) => {
      const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
      assert.ok(markPendingRun(record(), 'same', 'independent', { held: true }));
      // Equal text is a valid independent input. Give it a different writer
      // identity so a late receipt can retire only the selected row.
      assert.ok(markPendingRun(record(), 'same', 'selected', { held }));
      open('retry');
      const selected = captureRecoveredInputs(record(), 'retry').entries[1];
      global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command);
        throw new Error('lost HTTP reply');
      };
      cards()[1].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
      const id = commands[0].id;
      open(proof === 'owner-change' ? 'replacement' : 'retry');
      assert.deepEqual(texts(), ['same', 'same']);
      type('independent draft');
      // The transport marks the outer frame on reconnect. Even a matching
      // replayed receipt or terminal must leave the link for live proof.
      for (const event of [
        { type: 'response', command: 'prompt', success: true, id, data: { disposition: 'handled' } },
        { type: 'agent_settled', generationRequestId: id, generationResult: { requestId: id, outcome: 'success' } },
      ]) assert.equal(observeRuntimeFrame({ type: 'runtime_event', owner: record().owner,
        _replay: true, eventSequence: record().cursor + 1, event }), false);
      assert.deepEqual(pending(), ['same', 'same']);
      const receipt = (id, disposition) => emit({ type: 'response', command: 'prompt', success: true, id, data: { disposition } });
      receipt('unrelated', 'handled'); end('unrelated');
      emit({ type: 'agent_settled', generationRequestId: id, generationResult: { requestId: 'wrong', outcome: 'success' } });
      assert.deepEqual(texts(), ['same', 'same']);
      if (proof === 'changed-source') {
        const row = JSON.parse(selected.source);
        localStorage.setItem(selected.key + ':input:' + row.slot + ':unsettled', JSON.stringify([{ ...row, texts: ['peer update'] }]));
      }
      if (proof === 'started' || proof === 'handled') {
        receipt(id, proof); await tick();
        assert.deepEqual(texts(), ['same'], 'only the selected input retires on a late receipt');
        assert.deepEqual(pending(), proof === 'started' ? ['same', 'same'] : ['same']);
        if (proof === 'started') end(id);
      } else if (proof === 'rejected') {
        emit({ type: 'response', command: 'prompt', id, success: false });
        receipt(id, 'handled');
      } else {
        if (proof === 'stop') emit({ type: 'stop_state', state: 'stopping', pending: true });
        end(id, proof === 'aborted' ? 'aborted' : 'success');
        if (proof === 'aborted') receipt(id, 'handled');
      }
      await advance(60000);
      assert.equal(editor().value, 'independent draft');
      open('next');
      const expected = ['success', 'started', 'handled'].includes(proof) ? ['same']
        : ['same', proof === 'changed-source' ? 'peer update' : 'same'];
      assert.deepEqual(texts(), expected);
      assert.equal(JSON.parse(JSON.parse(captureRecoveredInputs(record(), 'next').entries[0].source).writer)[3], 'independent');
      assert.equal(commands.length, 1);
    });
  }
  await scenario('reload-local-queue', async ({ start, end, open, commands, advance }) => {
    start('first', 'busy'); enter('keep queued text');
    open('backend'); end('first'); await advance(60000);
    assert.deepEqual(commands, []);
    assert.deepEqual(texts(), ['keep queued text']);
    assert.match(cards()[0].textContent, /本地排队.*未见提交记录/);
    assert.equal(cards()[0].querySelector('.rtc-recovery-resend').disabled, false);
  });
  await scenario('independent-continuation', async ({ record, open, commands, end, advance, target, show }) => {
    assert.ok(markPendingRun(record(), 'old unknown', 'old'));
    assert.ok(markPendingRun(record(), 'not sent', 'local', { held: true }));
    open('continued');
    const peer = { ...owner('peer'), backendInstance: 'continued' };
    runtimeStore.seed({ backendInstance: 'continued', items: [{ ...record().item, owner: peer, conversationId: 'peer',
      nativeSessionId: peer.sessionId, workspace: workspace('peer') }] });
    const visible = () => cards().filter(c => !c.hidden).map(c => c.querySelector('.rtc-recovery-record-text').textContent);
    type('different'); host.querySelector('.rtc-send').click(); await tick();
    assert.deepEqual(visible(), ['old unknown', 'not sent'], 'a receipt alone cannot fold unrelated inputs');
    assert.ok(markPendingRun(record(), 'new copy', 'concurrent'));
    interruptPendingRun(record(), 'concurrent');
    end(commands[0].id); await tick();
    assert.deepEqual(visible(), ['old unknown', 'not sent', 'new copy']);
    show('peer'); show(target);
    open('continued'); await advance(60000);
    assert.deepEqual(visible(), ['old unknown', 'not sent', 'new copy']);
    assert.equal(commands.length, 1);
    assert.deepEqual(recoveredInputTexts(record(), 'continued'), ['old unknown', 'not sent', 'new copy']);
  });
  for (const timing of ['before', 'after']) {
    await scenario('same-terminal-' + timing, async ({ record, open, commands, end, emit, state }) => {
      assert.ok(markPendingRun(record(), 'same', 'first'));
      assert.ok(markPendingRun(record(), 'same', 'second', { held: true }));
      open('restart');
      global.fetch = async (_, options) => {
        const { command } = JSON.parse(options.body);
        commands.push(command);
        emit({ type: 'execution_submission', command: 'prompt', id: command.id });
        emit({ type: 'agent_start', generationRequestId: command.id });
        state('running');
        emit({ type: 'message_start', generationRequestId: command.id, message: { role: 'user', content: [{ type: 'text', text: command.message }] } });
        if (timing === 'before') end(command.id);
        throw new Error('HTTP reply lost');
      };
      cards()[1].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
      if (timing === 'after') {
        assert.deepEqual(texts(), ['same', 'same'], 'an echo is insufficient');
        end(commands[0].id); await tick();
      }
      open('reloaded');
      assert.deepEqual(texts(), ['same'], 'exact successful generation can retire only its source');
      const snapshot = (await import('../../public/runtime-draft.js')).captureRecoveredInputs(record(), 'reloaded');
      assert.equal(JSON.parse(JSON.parse(snapshot.entries[0].source).writer)[3], 'first');
    });
  }
  await scenario('manual-resend-exact-retirement', async ({ record, open, commands, end, pending }) => {
    const { captureRecoveredInputs } = await import('../../public/runtime-draft.js');
    assert.ok(markPendingRun(record(), 'same', 'source'));
    assert.ok(markPendingRun(record(), 'same', 'source'));
    assert.ok(markPendingRun(record(), 'same', 'independent'));
    open('retry');
    const before = captureRecoveredInputs(record(), 'retry').entries;
    const selected = before[1];
    const selectedKey = selected.key + ':input:' + JSON.parse(selected.source).slot + ':unsettled';
    const proto = window.Storage.prototype, set = proto.setItem;
    try {
      proto.setItem = function(key, value) {
        if (key.includes(':unsettled:discarded:')) throw Error('quota');
        return set.call(this, key, value);
      };
      cards()[1].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
    } finally { proto.setItem = set; }
    assert.equal(commands.length, 1);
    assert.equal(localStorage.getItem(selectedKey), null, 'only the selected slot retires despite marker quota');
    const remaining = [before[0], before[2]];
    assert.deepEqual(captureRecoveredInputs(record(), 'retry').entries, remaining);
    assert.deepEqual(pending(), ['same', 'same', 'same']);
    const backup = captureRecoveredInputs(record(), 'next-boot').entries.at(-1);
    assert.equal(JSON.parse(JSON.parse(backup.source).writer)[3], commands[0].id);
    end(commands[0].id);
    assert.deepEqual(pending(), ['same', 'same']);
    open('reloaded');
    assert.deepEqual(captureRecoveredInputs(record(), 'reloaded').entries, remaining);
    assert.deepEqual(texts(), ['same', 'same']);
    assert.equal(commands.length, 1);
  });
  for (const disposition of ['handled', 'started']) {
    await scenario('late-receipt-' + disposition, async ({ record, open, commands, emit, pending, end }) => {
      assert.ok(markPendingRun(record(), 'manual', 'old', { held: true }));
      open('restart');
      global.fetch = async (_, options) => {
        commands.push(JSON.parse(options.body).command);
        throw new Error('response lost');
      };
      cards()[0].querySelector('.rtc-recovery-resend').click(); await tick();
      document.querySelector('#confirmCard button.primary').click(); await tick();
      const receipt = id => emit({ type: 'response', command: 'prompt', success: true, id, data: { disposition } });
      receipt('unrelated'); assert.deepEqual(texts(), ['manual']);
      receipt(commands[0].id); await tick();
      assert.deepEqual(texts(), []);
      if (disposition === 'started') {
        assert.deepEqual(pending(), ['manual']);
        end(commands[0].id);
      }
      open('again'); assert.deepEqual(texts(), []);
      assert.equal(commands.length, 1);
    });
  }
  await scenario('delayed-idle', async ({ start, emit, state, advance, commands }) => {
    start('initial', 'first'); chooseAfter(); enter('continue');
    emit({ type: 'agent_settled', generationRequestId: 'initial', aborted: false,
      generationResult: { requestId: 'initial', outcome: 'success', hasVisibleOutput: true } });
    await advance(8000); assert.deepEqual(commands, []);
    state('idle'); await tick();
    assert.deepEqual(commands.map(c => c.message), ['continue']);
  });
  await scenario('lost-first-receipt', async ({ start, end, emit, state, advance, commands, pending }) => {
    start('initial', 'first'); chooseAfter(); enter('second'); enter('third'); end('initial');
    let fail;
    global.fetch = async (_, options) => {
      const { command } = JSON.parse(options.body);
      commands.push(command);
      if (command.type !== 'prompt') return { json: async () => ({ ok: true, disposition: 'queued' }) };
      emit({ type: 'execution_submission', command: 'prompt', id: command.id });
      emit({ type: 'agent_start', generationRequestId: command.id }); state('running');
      emit({ type: 'message_start', generationRequestId: command.id, message: { role: 'user', content: [{ type: 'text', text: command.message }] } });
      return new Promise((_, reject) => { fail = reject; });
    };
    await advance(8000); assert.equal(commands.length, 1);
    fail(new Error('missing receipt')); await tick();
    assert.deepEqual(commands.map(c => c.message), ['second']);
    assert.deepEqual(pending(), ['second', 'third']);
  });
  await scenario('transport', async ({ start, end, advance, commands, pending }) => {
    const { setRuntimeTransport } = await import('../../public/runtime-state.js');
    start('initial', 'first'); chooseAfter(); enter('second'); end('initial');
    setRuntimeTransport({ online: false }); setRuntimeTransport({ online: true });
    await advance(9000);
    assert.deepEqual(commands, []); assert.deepEqual(pending(), ['second']);
  });
  assert.deepEqual(failures, [], 'Runtime queue and saved input regressions');
};
