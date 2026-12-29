/* tests/runtime-fallback.cjs
 * P1：Runtime 逐会话模型故障转移协调器的契约测试。
 *
 * 只测协调纪律（身份归属、安全重试条件、逐会话隔离、服务端 __fallbackOwner
 * 证据链），不发真实网络、不启 Pi。Classic 单会话协调器的对应用例在
 * tests/model-fallback.cjs。 */

const assert = require('node:assert/strict');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };

  const { createRuntimeFallback } = await import('../public/runtime-fallback.js');

  const owner = (id, gen = 'g1') => ({
    backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: gen, sessionId: 's-' + id,
  });
  const readyItem = id => ({ conversationId: id, nativeSessionId: 's-' + id, lifecycle: 'ready', activity: 'idle',
    workspace: { cwd: 'C:/fixture', projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch' } });
  const modelA = { provider: 'prov-a', id: 'model-a', input: ['text', 'image'] };
  const modelB = { provider: 'prov-b', id: 'model-b', input: ['text', 'image'] };
  const modelC = { provider: 'prov-c', id: 'model-c', input: ['text'] };

  /** 造一套可编程的 store/models/config/action。 */
  function world({ configEnabled = true, actionHook, configHook, refreshHook, timeoutMs, submissionTimeoutMs, taskReminders } = {}) {
    const records = new Map();
    const frames = [];
    const listeners = new Set();
    const actions = [];
    const notices = [];
    const refreshes = [];
    const configCalls = [];
    const store = {
      get: id => records.get(id) || null,
      seed(id, gen = 'g1') { records.set(id, { owner: owner(id, gen), item: readyItem(id), draft: '', draftRevision: 0 }); },
      replaceOwner(id, gen) { const r = records.get(id); r.owner = owner(id, gen); },
      setActivity(id, activity) { records.get(id).item = { ...records.get(id).item, activity }; },
      setLifecycle(id, lifecycle) { records.get(id).item.lifecycle = lifecycle; },
    };
    const currentModels = new Map();
    const models = {
      get: id => ({ model: currentModels.get(id) ?? modelA, readStatus: 'success', models: [modelA, modelB, modelC] }),
      setModel(id, model) { currentModels.set(id, model); },
      refresh: async (id, options) => { refreshes.push(id); return refreshHook ? refreshHook(id, options) : true; },
    };
    const config = async scope => { configCalls.push(scope); return configEnabled
      ? { ok: true, config: { fallback: { enabled: true, chain: [modelB, modelC] } } }
      : { ok: true, config: { fallback: { enabled: false, chain: [] } } }; };
    const emit = frame => { for (const fn of listeners) fn(frame); };
    function nativeResponse(payload, success = true) {
      emit({ type: 'runtime_event', owner: payload.owner, event: {
        type: 'response', command: payload.command.type, id: payload.command.id, success,
      } });
    }
    const action = async (payload, options) => {
      actions.push(payload);
      const injected = actionHook?.(payload, options, nativeResponse);
      if (injected !== undefined) return injected;
      /* 模拟 Pi：set_model 成功后读回的就是新模型（确认判据依赖这一点）。 */
      if (payload.command?.type === 'set_model') {
        const source = [modelA, modelB, modelC].find(m => m.provider === payload.command.provider && m.id === payload.command.modelId);
        currentModels.set(payload.owner.conversationId, source);
        nativeResponse(payload);
      }
      return { ok: true };
    };
    const fallback = createRuntimeFallback({
      store, taskReminders, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      action, models, config: configHook || config, timeoutMs, submissionTimeoutMs, notify: (text, kind) => notices.push({ text, kind }), onStatusChange: () => {},
    });
    const arm = async (id, cmd) => {
      const command = await fallback.arm(id, cmd);
      if (command) fallback.submissionResult?.(id, command.id, true);
      return command;
    };
    return { records, store, models, fallback, actions, notices, refreshes, configCalls, emit, arm,
      generationFailed: (id, requestId, failure = { class: 'rate_limited', retryable: true, reason: '当前模型触发限流', source: 'pi-assistant', statusCode: 429 }) =>
        emit({ type: 'runtime_event', owner: owner(id), eventSequence: 9, event: { type: 'agent_settled',
          generationResult: { requestId, outcome: 'failed', hasVisibleOutput: false, failure } } }),
      settled: (id, requestId, outcome = 'success', extra = {}) =>
        emit({ type: 'runtime_event', owner: owner(id), eventSequence: 9, event: { type: 'agent_settled',
          generationResult: { requestId, outcome, hasVisibleOutput: true, ...extra } } }),
    };
  }
  const tick = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

  /* ---- 1. arm 的前提条件 ---- */
  {
    const w = world(); w.store.seed('A');
    const plain = await w.arm('A', { type: 'prompt', message: '/compact 这是一条斜杠命令' });
    ok('斜杠命令不装配', plain === null && w.configCalls.length === 0);
    const noSession = await w.arm('unknown-conversation', { type: 'prompt', message: 'hi' });
    ok('未知会话不装配', noSession === null);
    w.store.setActivity('A', 'running');
    ok('会话正在执行时不装配', await w.arm('A', { type: 'prompt', message: 'hi' }) === null);
    w.store.setActivity('A', 'idle');
    const armed = await w.arm('A', { type: 'prompt', message: '普通任务' });
    ok('启用时装配并绑客户端 requestId', typeof armed?.id === 'string' && armed.type === 'prompt' && armed.message === '普通任务');
    ok('装配读取按会话守卫的项目配置', w.configCalls.length >= 1 && w.configCalls[0].conversationId === 'A'
      && w.configCalls[0].workspaceId === 'ws-A' && w.configCalls[0].workspaceEpoch === 'epoch'
      && w.configCalls[0].owner?.runtimeId === 'rt-A');
    ok('装配后协调器处于 active', w.fallback.active('A') === true);
    ok('快照呈现原始模型', w.fallback.snapshot('A').originalModel.providerId === 'prov-a');
    w.fallback.dispose();
  }
  {
    const w = world({ configEnabled: false }); w.store.seed('A');
    ok('项目配置未启用备用时不装配', await w.arm('A', { type: 'prompt', message: 'hi' }) === null && w.fallback.active('A') === false);
    w.fallback.dispose();
  }

  /* ---- 2. 可重试失败 → 切换 → 重发，证据链完整 ---- */
  {
    const w = world(); w.store.seed('A');
    const armed = await w.arm('A', { type: 'prompt', message: '树屋任务' });
    w.generationFailed('A', armed.id);
    await tick();
    const switchCall = w.actions.find(a => a.command?.type === 'set_model');
    ok('失败后发起 set_model 切换', Boolean(switchCall) && switchCall.command.provider === 'prov-b' && switchCall.command.modelId === 'model-b');
    ok('set_model 携带 __fallbackOwner 证据链', switchCall.command.__fallbackOwner === armed.id);
    ok('切换后触发模型读回确认', w.refreshes.includes('A'));
    const retry = w.actions.find(a => a.command?.type === 'prompt');
    ok('确认后重发原 prompt', Boolean(retry) && retry.command.message === '树屋任务' && retry.command.id !== armed.id);
    ok('重发携带 __fallbackOwner 指向上一次 requestId', retry.command.__fallbackOwner === armed.id);
    ok('切换广播通知用户', w.notices.some(n => n.text.includes('备用') || n.text.includes('限流')));
    ok('备用仍可接管时暂缓同一请求的失败通知', w.fallback.noticeState(owner('A'), 9) === 'retrying');
    w.settled('A', armed.id, 'success');
    ok('原模型迟到的成功不能冒充备用成功', w.fallback.noticeState(owner('A'), 9) !== 'completed');
    w.settled('A', retry.command.id, 'success');
    ok('原生结果先于 HTTP 收尾也能识别备用完成', w.fallback.noticeState(owner('A'), 9) === 'completed');
    await tick();
    ok('备用模型成功完成请求', w.fallback.snapshot('A').phase === 'completed' && w.fallback.active('A') === false);
    ok('完成提示说明模型配置未改写', w.notices.some(n => n.text.includes('备用模型完成请求')));
    ok('只为精确会话、代次和结束帧标记备用完成', w.fallback.noticeState(owner('A'), 9) === 'completed'
      && !w.fallback.noticeState(owner('A', 'g2'), 9) && !w.fallback.noticeState(owner('B'), 9)
      && !w.fallback.noticeState(owner('A'), 10));
    const next = await w.arm('A', { type: 'prompt', message: '下一轮' });
    w.settled('A', next.id, 'success');
    await tick();
    ok('下一轮原模型成功不继承上次备用记录', !w.fallback.noticeState(owner('A'), 9));
    w.fallback.dispose();
  }

  /* ---- 3. 安全重试条件的否定面（原样保留 Classic 纪律） ---- */
  {
    for (const [label, failure, hasVisible] of [
      ['已有可见输出不重试', { class: 'rate_limited', retryable: true, reason: '限流', source: 'pi-assistant', statusCode: 429 }, true],
      ['auth_error 不重试', { class: 'auth_error', retryable: false, reason: '当前模型认证失败，自动备用未执行', source: 'pi-assistant', statusCode: 401 }, false],
      ['context_overflow 不重试', { class: 'context_overflow', retryable: false, reason: '上下文超出上限，自动备用未执行', source: 'pi-assistant', statusCode: 400 }, false],
      ['user_cancelled 不重试', { class: 'user_cancelled', retryable: false, reason: '请求已取消', source: 'pi-assistant', statusCode: null }, false],
      ['unknown 不重试', { class: 'unknown', retryable: false, reason: '模型请求失败，无法确认可安全重试', source: 'unknown', statusCode: null }, false],
    ]) {
      const w = world(); w.store.seed('A');
      const armed = await w.arm('A', { type: 'prompt', message: 't' });
      emit_settled_failed(w, 'A', armed.id, failure, hasVisible);
      await tick();
      ok(label, !w.actions.some(a => a.command?.type === 'set_model') && w.fallback.snapshot('A').phase === 'stopped');
      w.fallback.dispose();
    }
    function emit_settled_failed(w, id, requestId, failure, hasVisibleOutput) {
      w.emit({ type: 'runtime_event', owner: owner(id), eventSequence: 9, event: { type: 'agent_settled',
        generationResult: { requestId, outcome: 'failed', hasVisibleOutput, failure } } });
    }
  }

  /* ---- 4. 链耗尽与能力不匹配 ---- */
  {
    const w = world(); w.store.seed('A');
    const armed = await w.arm('A', { type: 'prompt', message: '带图任务', images: [{ type: 'image', data: 'x', mimeType: 'image/png' }] });
    w.generationFailed('A', armed.id);
    await tick();
    const retry = w.actions.find(a => a.command?.type === 'prompt');
    /* modelC 不支持图片（input 只有 text）→ capability 不匹配直接跳过，链耗尽 */
    w.generationFailed('A', retry.command.id);
    await tick();
    const switches = w.actions.filter(a => a.command?.type === 'set_model');
    ok('能力不匹配的候选不切换第二次', switches.length === 1);
    ok('链耗尽停在 exhausted', w.fallback.snapshot('A').phase === 'exhausted'
      && w.notices.some(n => n.text.includes('备用模型已耗尽')));
    w.fallback.dispose();
  }

  /* ---- 5. 逐会话隔离：A 的故障转移不碰 B ---- */
  {
    const w = world(); w.store.seed('A'); w.store.seed('B');
    const armedA = await w.arm('A', { type: 'prompt', message: 'A任务' });
    const armedB = await w.arm('B', { type: 'prompt', message: 'B任务' });
    ok('两个会话各自装配', armedA.id !== armedB.id && w.fallback.active('A') && w.fallback.active('B'));
    w.generationFailed('A', armedA.id);
    await tick();
    ok('A 失败后 B 仍然 active 不受影响', w.fallback.active('B') === true);
    ok('A 的切换只带 A 的 owner', w.actions.filter(a => a.command?.type === 'set_model')
      .every(a => a.owner.conversationId === 'A'));
    /* B 自己的生成正常完成 */
    w.settled('B', armedB.id, 'success');
    await tick();
    ok('B 独立完成不牵连 A', w.fallback.snapshot('B').phase === 'completed' && w.fallback.active('A') === true);
    w.fallback.dispose();
  }

  /* ---- 6. owner 变化（重启/关闭）取消故障转移 ---- */
  {
    const w = world(); w.store.seed('A');
    const armed = await w.arm('A', { type: 'prompt', message: 't' });
    w.store.replaceOwner('A', 'g2');
    /* 新 owner 的帧到达即判失效 */
    w.emit({ type: 'runtime_event', owner: owner('A', 'g2'), eventSequence: 1, event: { type: 'agent_start' } });
    ok('owner 变化后故障转移取消', w.fallback.active('A') === false && w.fallback.snapshot('A') === null);
    w.fallback.dispose();
  }

  /* ---- 7. 其他生成的 agent_start 取消故障转移 ---- */
  {
    const w = world(); w.store.seed('A');
    const armed = await w.arm('A', { type: 'prompt', message: 't' });
    w.emit({ type: 'runtime_event', owner: owner('A'), eventSequence: 2, event: { type: 'agent_start', generationRequestId: 'other-request' } });
    ok('另一轮生成开始时取消故障转移', w.fallback.active('A') === false);
    w.fallback.dispose();
  }

  /* ---- 8. arm 期间 owner 变化 → 放弃装配，普通发送 ---- */
  {
    const w = world(); w.store.seed('A');
    let resolveConfig;
    const slow = { ...w };
    /* 换掉 config 为可控异步 */
    const actions = [];
    const fb = createRuntimeFallback({
      store: w.store, subscribe: () => () => {}, action: async p => { actions.push(p); return { ok: true }; },
      models: w.models, config: () => new Promise(r => { resolveConfig = r; }), notify: () => {}, onStatusChange: () => {},
    });
    const pending = fb.arm('A', { type: 'prompt', message: 't' });
    w.store.replaceOwner('A', 'g2');
    resolveConfig({ ok: true, config: { fallback: { enabled: true, chain: [modelB] } } });
    const result = await pending;
    ok('装配期间 owner 变化则放弃（调用方按普通发送处理 null）', result === null && fb.active('A') === false);
    fb.dispose();
  }

  /* ---- 9. queued/handled 直收即完成，不进入故障转移 ---- */
  {
    const w = world(); w.store.seed('A');
    const armed = await w.arm('A', { type: 'prompt', message: 't' });
    w.emit({ type: 'runtime_event', owner: owner('A'), eventSequence: 3, event: { type: 'response', command: 'prompt', id: armed.id, success: true, data: { disposition: 'queued' } } });
    await tick();
    ok('queued 直接完成（进入队列不是失败）', w.fallback.snapshot('A').phase === 'completed' && !w.actions.some(a => a.command?.type === 'set_model'));
    w.fallback.dispose();
  }

  /* ---- 10. Parallel switch, close/stop and late response. ---- */  for (const cancelKind of ['close', 'stop']) {
    const pending = new Map();
    const w = world({ actionHook: (payload, options, nativeResponse) => {
      if (payload.owner.conversationId === 'A' && payload.command.type === 'set_model') {
        return new Promise(resolve => pending.set('A', () => { nativeResponse(payload); resolve({ ok: true }); }));
      }
    } });
    w.store.seed('A'); w.store.seed('B');
    const a = await w.arm('A', { type: 'prompt', message: 'a', images: [{ type: 'image', data: 'x' }] });
    const b = await w.arm('B', { type: 'prompt', message: 'b' });
    w.generationFailed('A', a.id);
    w.generationFailed('B', b.id);
    await tick();
    ok(`both sessions begin switching (${cancelKind})`, pending.has('A')
      && w.actions.some(p => p.owner.conversationId === 'B' && p.command.type === 'set_model'));
    if (cancelKind === 'close') {
      w.records.get('A').owner = null;
      w.emit({ type: 'runtime_closed', owner: owner('A'), conversationId: 'A' });
    } else {
      w.fallback.observeOperation({ action: 'command', owner: owner('A'), command: { type: 'abort' } });
    }
    ok(`cancel releases only A (${cancelKind})`, !w.fallback.active('A') && w.fallback.active('B'));
    pending.get('A')();
    const retryB = w.actions.find(p => p.owner.conversationId === 'B' && p.command.type === 'prompt');
    w.settled('B', retryB.command.id);
    await tick();
    ok(`late A reply does not replay and B completes (${cancelKind})`, !w.actions.some(p =>
      p.owner.conversationId === 'A' && p.command.type === 'prompt') && w.fallback.snapshot('B').phase === 'completed');
    w.fallback.dispose();
  }

  /* ---- 11. Native and transport rejection, missing response, failed readback. ---- */
  for (const fault of ['native', 'transport', 'network', 'timeout', 'readback']) {
    const w = world({ timeoutMs: 25, actionHook(payload, _options, nativeResponse) {
      if (payload.command.type !== 'set_model' || fault === 'readback') return;
      if (fault === 'native') { nativeResponse(payload, false); return { ok: true }; }
      if (fault === 'transport') return { ok: false };
      if (fault === 'network') return Promise.reject(Error('injected network failure'));
      return { ok: true }; // Transport acknowledged, native Pi response missing.
    }, refreshHook: fault === 'readback' ? () => Promise.reject(Error('injected readback failure')) : undefined });
    w.store.seed('A');
    const a = await w.arm('A', { type: 'prompt', message: 'a' });
    w.generationFailed('A', a.id);
    await new Promise(resolve => setTimeout(resolve, 50));
    ok(`switch failure stops without replay (${fault})`, !w.fallback.active('A') && w.fallback.snapshot('A').phase === 'stopped'
      && !w.actions.some(p => p.command.type === 'prompt'));
    w.fallback.dispose();
  }

  /* ---- 12. Cancellation entry points and request correlation. ---- */
  for (const cause of ['snapshot', 'backend', 'state', 'restart', 'model', 'new prompt', 'disconnect', 'initial rejection']) {
    const w = world(); w.store.seed('A');
    const a = await w.arm('A', { type: 'prompt', message: 'a' });
    const signal = w.fallback.signal('A', a.id);
    if (cause === 'snapshot' || cause === 'backend') {
      w.store.replaceOwner('A', 'g2');
      if (cause === 'backend') w.records.get('A').owner.backendInstance = 'another-backend';
      w.emit();
    } else if (cause === 'state') {
      w.store.setLifecycle('A', 'error');
      w.emit({ type: 'runtime_state', owner: owner('A') });
    } else if (cause === 'disconnect') w.fallback.cancelAll();
    else if (cause === 'initial rejection') w.fallback.submissionResult('A', a.id, false);
    else w.fallback.observeOperation(cause === 'restart' ? { action: 'restart', owner: owner('A') }
      : { action: 'command', owner: owner('A'), command: { type: cause === 'model' ? 'set_model' : 'prompt' } });
    w.generationFailed('A', a.id);
    await tick();
    ok(`old attempt releases its I/O (${cause})`, signal.aborted && !w.fallback.active('A') && w.actions.length === 0);
    ok(`cancelled ID cannot fall through to an ordinary transport (${cause})`, w.fallback.signal('A', a.id).aborted);
    w.fallback.dispose();
  }
  {
    let resolveConfig;
    const w = world({ configHook: () => new Promise(resolve => { resolveConfig = resolve; }) });
    w.store.seed('A');
    const arm = w.fallback.arm('A', { type: 'prompt', message: '???' });
    w.fallback.observeOperation({ action: 'command', owner: owner('A'), command: { type: 'abort' } });
    ok('aborted arming does not submit without fallback', await arm === false && !w.fallback.active('A'));
    resolveConfig({ ok: true, config: { fallback: { enabled: true, chain: [modelB] } } });
    await tick();
    ok('late configuration cannot rearm', !w.fallback.active('A') && w.actions.length === 0);
    w.fallback.dispose();
  }
  {
    const w = world(); w.store.seed('A');
    const a = await w.fallback.arm('A', { type: 'prompt', message: '?? HTTP ??' });
    w.generationFailed('A', a.id);
    await tick();
    ok('early SSE result waits for HTTP acceptance', w.actions.length === 0 && w.fallback.active('A'));
    w.fallback.submissionResult('A', a.id, true);
    await tick();
    ok('confirmed HTTP submits the retry using the earlier native failure', w.actions.filter(p => p.command.type === 'prompt').length === 1);
    w.fallback.dispose();
  }

  {
    let answerSwitch;
    const w = world({ actionHook: (payload, _options, nativeResponse) => {
      if (payload.command.type !== 'set_model') return;
      answerSwitch = () => { w.models.setModel('A', modelB); nativeResponse(payload); };
      return { ok: true };
    } });
    w.store.seed('A');
    const a = await w.arm('A', { type: 'prompt', message: 'request body' });
    // The transport publishes the settled event before its idle state frame.
    w.store.setActivity('A', 'running');
    w.generationFailed('A', a.id);
    await tick();
    ok('settled SSE can precede the idle state frame without losing the switch', Boolean(answerSwitch));
    w.store.setActivity('A', 'idle');
    answerSwitch();
    await tick();
    ok('retry begins after native switch confirmation and idle state', w.actions.some(p => p.command.type === 'prompt'));
    w.fallback.dispose();
  }
  {
    let completeReadback, signal;
    const w = world({ refreshHook: (_id, opts) => new Promise(resolve => {
      signal = opts.signal;
      completeReadback = resolve;
    }) });
    w.store.seed('A');
    const a = await w.arm('A', { type: 'prompt', message: 'request body', images: [{ type: 'image', data: 'fixture' }] });
    w.generationFailed('A', a.id);
    await tick();
    ok('native switch waits for the matching Pi readback', Boolean(completeReadback)
      && w.fallback.active('A') && !w.actions.some(p => p.command.type === 'prompt'));
    w.store.replaceOwner('A', 'g2');
    w.emit({ type: 'runtime_state', owner: owner('A', 'g2') });
    completeReadback(true);
    await tick();
    ok('late readback after owner replacement cannot replay', signal.aborted
      && !w.fallback.active('A') && !w.actions.some(p => p.command.type === 'prompt'));
    const b = await w.arm('A', { type: 'prompt', message: 'new request' });
    w.emit({ type: 'runtime_closed', owner: owner('A'), conversationId: 'A' });
    ok('late previous-owner close cannot invalidate the new request', Boolean(b) && w.fallback.active('A'));
    w.fallback.dispose();
  }
  {
    const w = world({ submissionTimeoutMs: 25 }); w.store.seed('A');
    const cmd = await w.arm('A', { type: 'prompt', message: 'request body' });
    const signal = w.fallback.signal('A', cmd.id);
    await new Promise(resolve => setTimeout(resolve, 45));
    ok('missing native prompt receipt expires the initial attempt', signal.aborted
      && w.fallback.snapshot('A').phase === 'stopped');
    w.fallback.dispose();
  }
  {
    let rejectRetry;
    const w = world({ actionHook: payload => {
      if (payload.command.type === 'prompt') return new Promise((_resolve, reject) => { rejectRetry = reject; });
    } }); w.store.seed('A');
    const cmd = await w.arm('A', { type: 'prompt', message: 'request body' });
    w.generationFailed('A', cmd.id);
    await tick();
    rejectRetry(Error('retry network rejected'));
    await tick();
    ok('retry transport rejection releases request and blocks a second replay', !w.fallback.active('A')
      && w.fallback.snapshot('A').phase === 'stopped' && w.actions.filter(p => p.command.type === 'prompt').length === 1);
    w.fallback.dispose();
  }

  {
    const w = world(); w.store.seed('A');
    const cmd = await w.arm('A', { type: 'prompt', message: 'pending' });
    const event = { type: 'agent_settled', generationResult: { requestId: cmd.id, outcome: 'failed',
      hasVisibleOutput: false, failure: { class: 'rate_limited', retryable: true, source: 'pi-assistant', statusCode: 429 } } };
    w.emit({ type: 'runtime_event', owner: owner('A'), _replay: true, event });
    w.emit({ type: 'runtime_event', owner: owner('A'), event: { ...event, _replay: true } });
    await tick();
    ok('history replay cannot authorize a model switch or another prompt', w.actions.length === 0);
    w.fallback.dispose();
  }

  for (const scenario of ['zero', 'one', 'in-flight']) {
    let cap = scenario === 'zero' ? 0 : 1;
    const w = world({ taskReminders: { allowFallback: (id, failure, ordinal) =>
      id === 'A' && failure.class === 'rate_limited' && ordinal <= cap },
      refreshHook() { if (scenario === 'in-flight') cap = 0; return true; } });
    w.store.seed('A');
    const cmd = await w.arm('A', { type: 'prompt', message: 'bounded' });
    w.generationFailed('A', cmd.id);
    await tick();
    if (scenario === 'one') {
      ok('允许一次备用时原模型不占预算', w.actions[1]?.command.type === 'prompt');
      w.generationFailed('A', w.actions[1].command.id);
      await tick();
    }
    const expected = scenario === 'zero' ? '' : scenario === 'one' ? 'set_model,prompt' : 'set_model';
    ok('切换前与重发前均核对预算 ' + scenario, !w.fallback.active('A') && w.actions.map(p => p.command.type).join(',') === expected);
    w.fallback.dispose();
  }
  {
    let paused = false;
    const w = world({ taskReminders: { allowFallback: (id, failure) => !(paused && failure.class === 'rate_limited') },
      refreshHook() {
        paused = true;
        w.models.setModel('A', { ...modelB, input: ['image'] });
        return true;
      } });
    w.store.seed('A');
    const cmd = await w.arm('A', { type: 'prompt', message: 'requires text' });
    w.generationFailed('A', cmd.id);
    await tick();
    ok('能力回读不匹配时保留原限流原因，不能继续切换或重发',
      w.actions.length === 1 && w.actions[0].command.type === 'set_model' && !w.fallback.active('A'));
    w.fallback.dispose();
  }
  console.log(`Runtime fallback tests: ${checks}/${checks}`);
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
