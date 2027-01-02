const assert = require('node:assert/strict');
(async () => {
  const { JSDOM } = require('jsdom'); const dom = new JSDOM('<div id="toasts"></div>', { url: 'http://127.0.0.1/' });
  global.document = dom.window.document; global.window = dom.window; global.CustomEvent = dom.window.CustomEvent;
  const { setUiLanguage } = await import('../public/ui-language.js');
  const { createRuntimeModels } = await import('../public/runtime-models.js');
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  let checks = 0; const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'one', sessionId: 'session-' + id });
  const item = id => ({ conversationId: id, owner: owner(id), lifecycle: 'ready', activity: 'idle', revision: 1 });
  const store = createRuntimeStore(); store.seed({ backendInstance: 'backend', items: ['A', 'B'].map(item) });
  const model = (id, reasoning = true) => ({ provider: 'fixture', id, name: id, reasoning, input: ['text'] });
  const measuredReads = [];
  const measured = createRuntimeModels({ store, subscribe: () => () => {}, request: async payload => {
    measuredReads.push({ type: payload.command.type, at: performance.now() });
    await new Promise(resolve => setTimeout(resolve, 35));
    return { ok: true, data: payload.command.type === 'get_state' ? { model: model('a'), thinkingLevel: 'low' }
      : payload.command.type === 'get_available_models' ? { models: [model('a')] } : { levels: ['off', 'low'] } };
  } });
  const measuredStart = performance.now();
  await measured.refresh('A');
  const coldMs = performance.now() - measuredStart;
  const warmStart = performance.now();
  for (let attempt = 0; attempt < 3; attempt++) await measured.refresh('A');
  console.log('  fixture model timing ' + JSON.stringify({ delayMs: 35, coldMs: Math.round(coldMs), warmThreeMs: Math.round(performance.now() - warmStart), reads: measuredReads.length, catalogReads: measuredReads.filter(read => read.type === 'get_available_models').length }));
  measured.dispose();
  ok('state and levels start in the same read round', measuredReads.find(read => read.type === 'get_available_thinking_levels').at - measuredReads[0].at < 20);
  ok('successful owner catalog is reused by three warm refreshes', measuredReads.length === 9 && measuredReads.filter(read => read.type === 'get_available_models').length === 1);
  const native = { A: { model: model('a'), thinkingLevel: 'low', sessionName: 'Native A' }, B: { model: model('b'), thinkingLevel: 'high', sessionName: 'Native B' } };
  const listeners = new Set(), posts = [], changes = [];
  let readFailure = null, deferredState = null, deferredAck = null, unsupported = false, writeFailure = false;
  const levels = ['off', 'low', 'high'];
  const request = async p => {
    posts.push(p);
    if (p.action === 'command') { if (deferredAck) return new Promise(resolve => { deferredAck.resolve = resolve; }); return { ok: !writeFailure }; }
    if (p.command.type === 'get_state' && deferredState) { const gate = deferredState; deferredState = null; return new Promise(resolve => { gate.resolve = resolve; }); }
    if (readFailure) return { ok: false, code: readFailure, error: 'secret raw failure' };
    const id = p.owner.conversationId;
    if (p.command.type === 'get_state') return { ok: true, data: structuredClone(native[id]) };
    if (p.command.type === 'get_available_models') return { ok: true, data: { models: [model('a'), model('b'), model('next'), model('false', false), model('unknown', undefined)] } };
    if (p.command.type === 'get_available_thinking_levels') return unsupported ? { ok: false, code: 'pi_request_failed' } : { ok: true, data: { levels } };
    throw Error('unexpected_fixture_command');
  };
  const controller = createRuntimeModels({ store, request, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, onChange: id => changes.push(id), timeoutMs: 80 });
  const seq = { A: 0, B: 0 };
  const emit = (id, event, overrideOwner = owner(id)) => {
    const frame = { type: 'runtime_event', owner: overrideOwner, eventSequence: ++seq[id], event };
    if (store.apply(frame)) for (const listener of [...listeners]) listener(frame);
  };
  const until = async test => { for (let n = 0; n < 100; n++) { if (test()) return; await new Promise(r => setImmediate(r)); } throw Error('model_fixture_timeout'); };
  const mutation = () => posts.filter(p => p.action === 'command').at(-1);
  const respond = (p, success = true, extras = {}) => emit(p.owner.conversationId, { type: 'response', id: p.command.id, command: p.command.type, success, ...extras });
  await Promise.all([controller.refresh('A'), controller.refresh('B')]);
  ok('A and B show independent native models', controller.get('A').model.id === 'a' && controller.get('B').model.id === 'b');
  ok('native thinking levels and values are per conversation', controller.get('A').thinkingLevel === 'low' && controller.get('B').thinkingLevel === 'high' && controller.get('A').levels.join(',') === levels.join(','));
  ok('capability projection uses shared reasoning evidence', controller.get('A').reasoning === true && controller.get('A').capability.evidence.reasoning === 'pi-runtime');
  ok('native sessionName is projected', controller.get('A').sessionName === 'Native A');
  const joinedGate = {}; deferredState = joinedGate;
  const joinedStart = posts.length, joinedFirst = controller.refresh('A'), joinedSecond = controller.refresh('A');
  await until(() => joinedGate.resolve);
  joinedGate.resolve({ ok: true, data: structuredClone(native.A) });
  ok('same owner refreshes join one state and levels read', await joinedFirst && await joinedSecond && posts.length === joinedStart + 2);
  const reloadStart = posts.length;
  await controller.refresh('A', { force: true });
  ok('explicit refresh invalidates the owner catalog', posts.slice(reloadStart).some(post => post.command.type === 'get_available_models'));
  let releaseCatalog, heldCatalogReads = 0;
  const heldCatalog = createRuntimeModels({ store, subscribe: () => () => {}, request: async payload => {
    if (payload.command.type === 'get_available_models') {
      heldCatalogReads++;
      if (heldCatalogReads === 1) return new Promise(resolve => { releaseCatalog = resolve; });
      return { ok: true, data: { models: [model('fresh-directory')] } };
    }
    return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(native.A) : { levels } };
  } });
  const invalidatedFlight = heldCatalog.refresh('A');
  await until(() => releaseCatalog);
  document.dispatchEvent(new window.CustomEvent('pi-gui:model-catalog-change'));
  releaseCatalog({ ok: true, data: { models: [model('old-directory')] } }); await invalidatedFlight;
  await heldCatalog.refresh('A');
  ok('catalog invalidation rejects a directory that was already in flight', heldCatalogReads === 2 && heldCatalog.get('A').models[0].modelId === 'fresh-directory');
  heldCatalog.dispose();
  const count = posts.length; const setting = controller.setModel('A', { providerId: 'fixture', modelId: 'next' }); await until(() => mutation()); const first = mutation();
  ok('model command captures complete A owner and unique string ID', first.command.provider === 'fixture' && first.command.modelId === 'next' && typeof first.command.id === 'string' && Object.keys(first.owner).length === 9 && first.owner.conversationId === 'A');
  ok('HTTP ack keeps old selection pending without optimistic reads', controller.get('A').model.id === 'a' && controller.get('A').pending && posts.length === count + 1);
  emit('A', { type: 'response', id: 'wrong', command: 'set_model', success: true });
  emit('A', { type: 'response', id: first.command.id, command: 'set_thinking_level', success: true });
  emit('A', { type: 'response', id: first.command.id, command: 'set_model', success: true }, { ...owner('A'), runtimeGeneration: 'old' });
  ok('wrong id command and stale owner never trigger readback', posts.length === count + 1);
  native.A.model = model('next'); native.A.thinkingLevel = 'high'; respond(first); ok('successful delayed A does not change B', controller.get('B').model.id === 'b');
  ok('matching native success performs readback', await setting);
  ok('selection updates only after authoritative state', controller.get('A').model.id === 'next' && !controller.get('A').pending);
  ok('setter readback includes native thinking levels', posts.slice(count + 1).some(p => p.command.type === 'get_available_thinking_levels'));
  const errorStart = posts.length; const rejected = controller.setModel('A', { providerId: 'fixture', modelId: 'bad' }); await until(() => posts.length > errorStart); respond(mutation(), false, { error: 'secret unsafe backend payload' });
  ok('native model error is not HTTP success', await rejected === false);
  ok('native failure leaves prior model and no readback', controller.get('A').model.id === 'next' && posts.length === errorStart + 1);
  ok('safe notice never renders raw native error', controller.get('A').notice && !controller.get('A').notice.includes('secret'));
  const thinkStart = posts.length; const thinking = controller.setThinking('B', 'low'); await until(() => posts.length > thinkStart); const thinkingCommand = mutation();
  ok('thinking captures B and exact requested level', thinkingCommand.owner.conversationId === 'B' && thinkingCommand.command.type === 'set_thinking_level' && thinkingCommand.command.level === 'low');
  native.B.thinkingLevel = 'low'; respond(thinkingCommand); ok('thinking native success is read back', await thinking && controller.get('B').thinkingLevel === 'low');
  ok('B thinking does not change A', controller.get('A').thinkingLevel === 'high');
  native.B.model = model('false', false); await controller.refresh('B');
  const { thinkingAvailability } = await import('../public/ui3-model-picker.js');
  const classicConflict = thinkingAvailability({ model: native.B.model, levels });
  console.log('  conflict probe: Classic=' + classicConflict.state + ', Runtime levels=' + JSON.stringify(controller.get('B').levels));
  ok('same native readback is adjustable in Classic and Runtime despite static false', classicConflict.state === 'ready' && controller.get('B').levels?.join(',') === levels.join(','));
  ok('static false is preserved while native levels remain available', controller.get('B').reasoning === false && controller.get('B').capability.capabilities.reasoning === false && controller.get('B').levels.join(',') === levels.join(','));
  const beforeFalse = posts.length; const falseThinking = controller.setThinking('B', 'high'); await until(() => posts.length > beforeFalse); native.B.thinkingLevel = 'high'; respond(mutation());
  ok('native levels permit confirmed thinking despite static false', await falseThinking && controller.get('B').thinkingLevel === 'high' && controller.get('B').reasoning === false);
  native.B.model = { provider: 'fixture', id: 'unknown' }; await controller.refresh('B');
  ok('unknown reasoning remains unknown while native levels are available', controller.get('B').reasoning === null && controller.get('B').capability.capabilities.reasoning === null && controller.get('B').levels.join(',') === levels.join(','));
  native.B.model = model('b'); unsupported = true; await controller.refresh('B');
  ok('failed native levels never become guessed defaults', controller.get('B').reasoning === null && controller.get('B').availability.state === 'read-failed'); unsupported = false;
  const readStart = posts.length; const readRejected = controller.setModel('A', { providerId: 'fixture', modelId: 'a' }); await until(() => posts.length > readStart); readFailure = 'pi_request_failed'; respond(mutation());
  ok('failed native readback does not confirm selection', await readRejected === false && controller.get('A').model.id === 'next'); readFailure = null;
  const gate = {}; deferredState = gate; const oldRefresh = controller.refresh('A'); await until(() => gate.resolve); native.A.model = model('latest'); await controller.refresh('A', { force: true }); gate.resolve({ ok: true, data: { model: model('stale'), thinkingLevel: 'off' } });
  ok('same-owner late refresh cannot overwrite newer readback', await oldRefresh === false && controller.get('A').model.id === 'latest');
  let start = posts.length; const oldMutation = controller.setModel('A', { providerId: 'fixture', modelId: 'old' }); await until(() => posts.length > start); const oldCommand = mutation();
  start = posts.length; const newMutation = controller.setModel('A', { providerId: 'fixture', modelId: 'new' });
  await new Promise(resolve => setImmediate(resolve));
  ok('same-owner model writes wait for the preceding native response', posts.length === start && mutation() === oldCommand);
  respond(oldCommand); await until(() => posts.length > start); const newCommand = mutation(); native.A.model = model('new'); respond(newCommand);
  ok('same-owner concurrent mutations reject superseded confirmation', await oldMutation === false && await newMutation === true && controller.get('A').model.id === 'new' && oldCommand.command.id !== newCommand.command.id);
  const ackGate = {}; deferredAck = ackGate; start = posts.length; const beforeAck = controller.setModel('A', { providerId: 'fixture', modelId: 'after-ack' }); await until(() => ackGate.resolve); const ackCommand = mutation(); respond(ackCommand);
  await new Promise(r => setImmediate(r)); ok('native success before delayed transport ack waits for both', posts.length === start + 1 && controller.get('A').pending);
  native.A.model = model('after-ack'); deferredAck = null; ackGate.resolve({ ok: true }); ok('delayed HTTP ack then native readback succeeds', await beforeAck && controller.get('A').model.id === 'after-ack');
  const lostAck = {}; deferredAck = lostAck; start = posts.length;
  const acceptedWithoutAck = controller.setModel('A', { providerId: 'fixture', modelId: 'native-after-lost-ack' }); await until(() => lostAck.resolve);
  const lostAckCommand = mutation(); native.A.model = model('native-after-lost-ack'); respond(lostAckCommand);
  deferredAck = null; lostAck.resolve({ ok: false, network: true });
  ok('native success after unknown HTTP ack still reads the authoritative selection', await acceptedWithoutAck === false && controller.get('A').model.id === 'native-after-lost-ack' && posts.slice(start + 1).some(post => post.command.type === 'get_state'));
  const hangGate = {}; deferredAck = hangGate; const timed = controller.setModel('A', { providerId: 'fixture', modelId: 'timeout' }); await until(() => hangGate.resolve); respond(mutation());
  ok('combined ack/native wait timeout clears pending without success', await timed === false && !controller.get('A').pending && controller.get('A').model.id === 'native-after-lost-ack'); deferredAck = null; hangGate.resolve({ ok: true });
  const nativeTimeout = controller.setModel('A', { providerId: 'fixture', modelId: 'late-after-timeout' }); const timedCommand = mutation();
  ok('missing native response never confirms the timed out write', await nativeTimeout === false);
  const protectedCount = posts.length;
  ok('unconfirmed native write blocks later model commands and refreshes', await controller.setModel('A', { providerId: 'fixture', modelId: 'blocked' }) === false && await controller.refresh('A') === false && posts.length === protectedCount);
  native.A.model = model('late-after-timeout'); respond(timedCommand); await until(() => !controller.get('A').pending && controller.get('A').model.id === 'late-after-timeout');
  ok('late matching native response releases the write barrier through authoritative readback', controller.get('A').readStatus === 'success');
  start = posts.length; const stalePending = controller.setModel('A', { providerId: 'fixture', modelId: 'lost-owner' }); await until(() => posts.length > start);
  store.seed({ backendInstance: 'backend', items: [{ ...item('A'), owner: null, lifecycle: 'dormant', revision: 20 }] }); for (const listener of [...listeners]) listener();
  ok('owner retirement cancels pending and clears model UI', await stalePending === false && controller.get('A') === null);
  ok('dormant refresh does not spawn or issue reads', await controller.refresh('A') === false);
  ok('async state changes notify captured conversation IDs', changes.includes('A') && changes.includes('B'));
  writeFailure = true; const writeBefore = posts.length;
  ok('transport rejection requires no native wait or readback', await controller.setModel('B', { providerId: 'fixture', modelId: 'a' }) === false && posts.length === writeBefore + 1 && !controller.get('B').pending); writeFailure = false;
  const partial = { ...owner('B') }; delete partial.runtimeId;
  store.seed({ backendInstance: 'backend', items: [{ ...item('B'), owner: partial, revision: 30 }] });
  const partialBefore = posts.length;
  ok('incomplete owner cannot render active model controls', controller.get('B') === null);
  ok('incomplete owner never issues model reads', await controller.refresh('B') === false && posts.length === partialBefore);
  controller.dispose(); ok('dispose unsubscribes accepted frame observer', listeners.size === 0);
  const draftStore = createRuntimeStore(), draftScope = id => ({ conversationId: id, workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', owner: null });
  const draftItem = id => ({ conversationId: id, owner: null, provisional: true, lifecycle: 'dormant', workspace: { projectId: 'project', workspaceId: 'ws-' + id, workspaceEpoch: 'epoch' } });
  draftStore.seed({ backendInstance: 'backend', items: [draftItem('draft-A'), draftItem('draft-B')] });
  for (const code of ['secure_files_unsupported', 'stale_workspace']) {
    const denied = createRuntimeModels({ store: draftStore, subscribe: () => () => {},
      draftRequest: async () => ({ ok: false, code, error: 'PRIVATE_DETAIL' }) });
    ok('BUG-V100-04: failed draft directory stays unauthorized: ' + code, await denied.prepareDraft('draft-A') === false);
    const value = denied.get('draft-A');
    ok('BUG-V100-04: only explicit platform denial gets Windows guidance: ' + code,
      value.models.length === 0 && !value.notice.includes('PRIVATE_DETAIL')
        && /当前平台.*Windows/.test(value.notice) === (code === 'secure_files_unsupported'));
    if (code === 'secure_files_unsupported') {
      setUiLanguage('en');
      ok('BUG-V100-04: cached platform denial changes language without another read',
        /platform.*Windows/i.test(denied.get('draft-A').notice) && !/当前平台/.test(denied.get('draft-A').notice));
      setUiLanguage('zh-CN');
      ok('BUG-V100-04: cached platform denial restores Chinese', /当前平台.*Windows/.test(denied.get('draft-A').notice));
    }
    denied.dispose();
  }
  let draftGate = null, draftListener; const draftRequests = [], draftWrites = [];
  const draftNative = { model: model('a'), thinkingLevel: 'low' };
  const draftController = createRuntimeModels({ store: draftStore, subscribe: listener => { draftListener = listener; return () => {}; }, request: async payload => {
    draftWrites.push(payload);
    if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(draftNative)
      : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b')] } : { levels } };
    if (payload.command.type === 'set_model') draftNative.model = model(payload.command.modelId);
    if (payload.command.type === 'set_thinking_level') draftNative.thinkingLevel = payload.command.level;
    queueMicrotask(() => draftListener({ type: 'runtime_event', owner: payload.owner, event: { type: 'response', id: payload.command.id, command: payload.command.type, success: true } }));
    return { ok: true };
  }, draftRequest: async scope => {
    draftRequests.push(scope);
    if (draftGate) { const gate = draftGate; draftGate = null; return new Promise(resolve => { gate.resolve = resolve; }); }
    return { ok: true, scope, models: [model('a'), model('b')], defaultModel: { provider: 'fixture', id: 'a' }, thinkingLevel: 'high', thinkingOverride: 'high', modelOverride: true, catalogRevision: 'one' };
  } });
  await Promise.all([draftController.prepareDraft('draft-A'), draftController.prepareDraft('draft-A')]);
  ok('new draft prepares one scoped directory without Runtime reads or writes', draftRequests.length === 1 && draftWrites.length === 0 && JSON.stringify(draftRequests[0]) === JSON.stringify(draftScope('draft-A')));
  ok('draft catalog confirmation is separate from thinking availability', draftController.get('draft-A').catalogValid === true && draftController.get('draft-A').readStatus === 'unconfirmed');
  ok('new draft default is a preference without native levels', draftController.get('draft-A').preview === true && draftController.get('draft-A').model.id === 'a' && draftController.get('draft-A').levels === null && draftController.get('draft-A').thinkingLevel === null);
  await draftController.prepareDraft('draft-A');
  ok('settings can bypass a warm draft catalog without launching Pi', draftRequests.length === 1 &&
    await draftController.prepareDraft('draft-A', { force: true }) && draftRequests.length === 2 && !draftWrites.length);
  ok('manual draft model selection needs no Pi and retains no fake native authority', await draftController.setModel('draft-A', { providerId: 'fixture', modelId: 'b' }) && draftWrites.length === 0 && draftController.get('draft-A').readStatus === 'unconfirmed');
  draftController.invalidate(); const preferenceGate = {}; draftGate = preferenceGate;
  const preferenceRefresh = draftController.prepareDraft('draft-A'); await until(() => preferenceGate.resolve);
  await draftController.setModel('draft-A', { providerId: 'fixture', modelId: 'b' });
  preferenceGate.resolve({ ok: true, scope: draftScope('draft-A'), models: [model('a'), model('b')], defaultModel: { provider: 'fixture', id: 'a' }, thinkingLevel: 'high', thinkingOverride: 'high', modelOverride: true, catalogRevision: 'two' });
  await preferenceRefresh;
  ok('late initialization cannot replace a user selected draft preference', draftController.get('draft-A').model.id === 'b');
  const eventStart = draftRequests.length;
  document.dispatchEvent(new window.CustomEvent('pi-gui:model-catalog-change'));
  await draftController.prepareDraft('draft-A');
  ok('catalog change event invalidates cached draft directory while preserving user preference', draftRequests.length === eventStart + 1 && draftController.get('draft-A').model.id === 'b');
  draftStore.seed({ backendInstance: 'backend', items: [{ ...draftItem('draft-A'), owner: owner('draft-A'), lifecycle: 'ready', revision: 2 }] });
  ok('first draft send confirms both selected model and prepared thinking preference', await draftController.applyDraft('draft-A') && draftController.get('draft-A').model.id === 'b' && draftController.get('draft-A').thinkingLevel === 'high'
    && draftWrites.filter(payload => payload.action === 'command').map(payload => payload.command.type).join(',') === 'set_model,set_thinking_level');
  const warmDraftReads = draftWrites.length;
  const warmIntent = draftController.captureSendIntent('draft-A');
  ok('same owner confirmed send intent reuses state and levels without any RPC', await warmIntent.confirm(owner('draft-A'))
    && warmIntent.current(owner('draft-A')) && draftWrites.length === warmDraftReads);
  await draftController.setModel('draft-A', { providerId: 'fixture', modelId: 'a' });
  ok('new explicit Runtime selection cancels previously captured send intent', !warmIntent.current(owner('draft-A')));
  const replacementDraftReads = draftWrites.length;
  ok('new Runtime model supersedes consumed draft preference without restoring old B', await draftController.applyDraft('draft-A')
    && draftController.get('draft-A').model.id === 'a' && draftWrites.length === replacementDraftReads);
  const explicitReplacementOwner = { ...owner('draft-A'), runtimeId: 'rt-replacement-explicit', runtimeGeneration: 'two', sessionId: 'session-replacement-explicit' };
  draftStore.seed({ backendInstance: 'backend', items: [{ ...draftItem('draft-A'), owner: explicitReplacementOwner, lifecycle: 'ready', revision: 3 }] });
  const explicitReplacementCommands = draftWrites.filter(payload => payload.action === 'command').length;
  ok('owner replacement preserves the latest explicit Runtime model over stale draft B', await draftController.captureSendIntent('draft-A').confirm(explicitReplacementOwner)
    && draftController.get('draft-A').model.id === 'a' && draftController.get('draft-A').thinkingLevel === 'high'
    && draftWrites.filter(payload => payload.action === 'command').length === explicitReplacementCommands);
  await draftController.setThinking('draft-A', 'low');
  const explicitThinkingOwner = { ...explicitReplacementOwner, runtimeId: 'rt-replacement-thinking', runtimeGeneration: 'three', sessionId: 'session-replacement-thinking' };
  draftStore.seed({ backendInstance: 'backend', items: [{ ...draftItem('draft-A'), owner: explicitThinkingOwner, lifecycle: 'ready', revision: 4 }] });
  const explicitThinkingCommands = draftWrites.filter(payload => payload.action === 'command').length;
  ok('owner replacement preserves the latest explicit Runtime thinking over stale draft high', await draftController.captureSendIntent('draft-A').confirm(explicitThinkingOwner)
    && draftController.get('draft-A').model.id === 'a' && draftController.get('draft-A').thinkingLevel === 'low'
    && draftWrites.filter(payload => payload.action === 'command').length === explicitThinkingCommands);
  {
    const store = createRuntimeStore(), id = 'draft-unavailable';
    store.seed({ backendInstance: 'backend', items: [draftItem(id)] });
    const writes = [], nativeState = { model: model('a'), thinkingLevel: 'low' }; let accept;
    const scoped = createRuntimeModels({ store, subscribe: listener => { accept = listener; return () => { accept = null; }; },
      draftRequest: async scope => ({
        ok: true, scope, models: [model('a'), model('b')], defaultModel: null, modelOverride: true, notice: '模型偏好当前不可用，请重新选择模型。',
      }), request: async payload => {
        writes.push(payload);
        if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(nativeState)
          : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b')] } : { levels } };
        if (payload.command.type === 'set_model') nativeState.model = model(payload.command.modelId);
        queueMicrotask(() => accept?.({ type: 'runtime_event', owner: payload.owner,
          event: { type: 'response', id: payload.command.id, command: payload.command.type, success: true } }));
        return { ok: true };
      } });
    try {
      await scoped.prepareDraft(id);
      store.seed({ backendInstance: 'backend', items: [{ ...draftItem(id), owner: owner(id), lifecycle: 'ready', revision: 2 }] });
      ok('unresolved explicit draft preference blocks send without silently using a native model',
        !await scoped.applyDraft(id) && scoped.get(id).model === null && writes.length === 0);
      ok('manual replacement resolves the blocked draft preference', await scoped.setModel(id, { providerId: 'fixture', modelId: 'b' })
        && scoped.get(id).model.id === 'b' && !scoped.get(id).notice);
    } finally { scoped.dispose(); }
  }
  {
    const store = createRuntimeStore(), id = 'draft-owner-replacement';
    store.seed({ backendInstance: 'backend', items: [draftItem(id)] });
    const writes = [], nativeState = { model: model('a'), thinkingLevel: 'low' };
    let accept, failModel = true;
    const scoped = createRuntimeModels({ store, timeoutMs: 50, subscribe: listener => { accept = listener; return () => { accept = null; }; },
      draftRequest: async scope => ({ ok: true, scope, models: [model('a'), model('b')], defaultModel: { provider: 'fixture', id: 'a' },
        thinkingLevel: 'low', thinkingOverride: 'high', modelOverride: false }),
      request: async payload => {
        writes.push(payload);
        if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(nativeState)
          : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b')] } : { levels } };
        const success = payload.command.type !== 'set_model' || !failModel;
        if (success && payload.command.type === 'set_model') nativeState.model = model(payload.command.modelId);
        if (success && payload.command.type === 'set_thinking_level') nativeState.thinkingLevel = payload.command.level;
        queueMicrotask(() => accept?.({ type: 'runtime_event', owner: payload.owner,
          event: { type: 'response', id: payload.command.id, command: payload.command.type, success } }));
        return { ok: true };
      } });
    try {
      await scoped.prepareDraft(id);
      await scoped.setModel(id, { providerId: 'fixture', modelId: 'b' });
      store.seed({ backendInstance: 'backend', items: [{ ...draftItem(id), owner: owner(id), lifecycle: 'ready', revision: 2 }] });
      ok('failed model write on the first owner is blocked before send', !await scoped.captureSendIntent(id).confirm(owner(id)));
      const replacementOwner = { ...owner(id), runtimeId: 'rt-replacement', runtimeGeneration: 'two', sessionId: 'session-replacement' };
      store.seed({ backendInstance: 'backend', items: [{ ...draftItem(id), owner: replacementOwner, lifecycle: 'ready', revision: 3 }] });
      failModel = false;
      const replacementIntent = scoped.captureSendIntent(id);
      ok('owner replacement reconfirms the unconsumed draft model and thinking preference',
        await replacementIntent.confirm(replacementOwner) && replacementIntent.current(replacementOwner)
        && nativeState.model.id === 'b' && nativeState.thinkingLevel === 'high'
        && writes.filter(payload => payload.action === 'command' && payload.command.type === 'set_model').length === 2);
    } finally { scoped.dispose(); }
  }
  const lateDraftGate = {}; draftGate = lateDraftGate; const lateDraft = draftController.prepareDraft('draft-B'); await until(() => lateDraftGate.resolve);
  const handoffDraft = draftStore.get('draft-B');
  draftStore.seed({ backendInstance: 'replacement', items: [draftItem('draft-B')] });
  ok('backend handoff keeps the dormant recovery object but changes the request identity',
    draftStore.get('draft-B') === handoffDraft && !draftController.get('draft-B')?.preparing);
  lateDraftGate.resolve({ ok: true, scope: draftScope('draft-B'), models: [model('a')], defaultModel: { provider: 'fixture', id: 'a' } });
  ok('late draft catalog is rejected after backend identity replacement', await lateDraft === false && !draftController.get('draft-B')?.model);
  draftController.dispose();
  for (const available of [true, false]) {
    const scopedStore = createRuntimeStore(), id = 'draft-level-' + available, writes = [];
    scopedStore.seed({ backendInstance: 'backend', items: [draftItem(id)] });
    const native = { model: model('a'), thinkingLevel: 'low' };
    let listener;
    const scoped = createRuntimeModels({ store: scopedStore, subscribe: callback => { listener = callback; return () => {}; },
      draftRequest: async scope => ({ ok: true, scope, models: [
        { ...model('a'), previewThinkingLevels: ['off', 'low'] }, { ...model('b'), previewThinkingLevels: ['off', 'medium', 'future'] },
      ], defaultModel: { provider: 'fixture', id: 'a' }, thinkingLevel: 'low' }),
      request: async payload => {
        if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? { ...native }
          : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b')] }
            : { levels: native.model.id === 'a' ? ['off', 'low'] : available ? ['off', 'medium', 'future'] : ['off', 'medium'] } };
        const { command, owner } = payload;
        writes.push(command.type);
        if (command.type === 'set_model') { native.model = model(command.modelId); native.thinkingLevel = 'medium'; }
        else native.thinkingLevel = command.level;
        queueMicrotask(() => listener({ type: 'runtime_event', owner, event: { type: 'response', id: command.id, command: command.type, success: true } }));
        return { ok: true };
      } });
    try {
      await scoped.prepareDraft(id);
      ok('draft SDK levels are model-specific and initially show the SDK preference', scoped.get(id).thinkingLevel === 'low'
        && scoped.get(id).availability.levels.join(',') === 'off,low');
      await scoped.setModel(id, { providerId: 'fixture', modelId: 'b' });
      ok('first-send draft accepts only the selected model levels, with no Runtime write', !await scoped.setThinking(id, 'low')
        && await scoped.setThinking(id, 'future') && scoped.get(id).thinkingLevel === 'future' && !writes.length);
      const intent = scoped.captureSendIntent(id);
      scopedStore.seed({ backendInstance: 'backend', items: [{ ...draftItem(id), owner: owner(id), lifecycle: 'ready', revision: 2 }] });
      ok('explicit draft level is verified against the native model before send; available=' + available,
        await intent.confirm(owner(id)) === available
          && writes.join(',') === (available ? 'set_model,set_thinking_level' : 'set_model')
          && native.thinkingLevel === (available ? 'future' : 'medium'));
    } finally { scoped.dispose(); }
  }
  for (const scenario of [
    { name: 'native preview remains a preference and never overwrites the actual project default', preferred: 'a', nativeId: 'b', nativeLevel: 'low' },
    { name: 'unknown initial default waits for native confirmation without an arbitrary model write', preferred: null, nativeId: 'b', nativeLevel: 'low' },
    { name: 'manually selected model keeps its own native thinking instead of the preview model preference', preferred: 'a', nativeId: 'a', nativeLevel: 'high', selected: 'b' },
  ]) {
    const scopedStore = createRuntimeStore(), scopedId = 'draft-native', commands = [];
    scopedStore.seed({ backendInstance: 'backend', items: [draftItem(scopedId)] });
    let acceptResponse; const scopedNative = { model: model(scenario.nativeId), thinkingLevel: scenario.nativeLevel };
    const scoped = createRuntimeModels({ store: scopedStore, subscribe: listener => { acceptResponse = listener; return () => {}; }, draftRequest: async scope => ({
      ok: true, scope, models: [model('a'), model('b')], defaultModel: scenario.preferred ? { provider: 'fixture', id: scenario.preferred } : null,
      thinkingLevel: 'high', thinkingOverride: null, modelOverride: false,
    }), request: async payload => {
      if (payload.action === 'read') return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(scopedNative)
        : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b')] } : { levels } };
      commands.push(payload.command.type);
      if (payload.command.type === 'set_model') { scopedNative.model = model(payload.command.modelId); scopedNative.thinkingLevel = 'low'; }
      if (payload.command.type === 'set_thinking_level') scopedNative.thinkingLevel = payload.command.level;
      queueMicrotask(() => acceptResponse({ type: 'runtime_event', owner: payload.owner, event: { type: 'response', id: payload.command.id, command: payload.command.type, success: true } }));
      return { ok: true };
    } });
    await scoped.prepareDraft(scopedId);
    if (scenario.selected) await scoped.setModel(scopedId, { providerId: 'fixture', modelId: scenario.selected });
    scopedStore.seed({ backendInstance: 'backend', items: [{ ...draftItem(scopedId), owner: owner(scopedId), lifecycle: 'ready', revision: 2 }] });
    ok(scenario.name, await scoped.applyDraft(scopedId) && scoped.get(scopedId).model.id === (scenario.selected || scenario.nativeId)
      && scoped.get(scopedId).thinkingLevel === 'low' && commands.join(',') === (scenario.selected ? 'set_model' : ''));
    scoped.dispose();
  }
  {
    const intentStore = createRuntimeStore(), id = 'send-intent', peer = 'send-peer';
    const intentItem = target => ({ ...item(target), workspace: { projectId: 'project', workspaceId: 'ws-' + target, workspaceEpoch: 'epoch' } });
    intentStore.seed({ backendInstance: 'backend', items: [intentItem(id), intentItem(peer)] });
    const nativeState = { model: model('a'), thinkingLevel: 'low' }, calls = [], pending = [];
    let accept, gate = null, commandReply = true, sequence = 0;
    const emitResponse = (payload, success = true, captured = payload.owner) => {
      const frame = { type: 'runtime_event', owner: captured, eventSequence: ++sequence,
        event: { type: 'response', id: payload.command.id, command: payload.command.type, success } };
      if (intentStore.apply(frame)) accept(frame);
    };
    const scoped = createRuntimeModels({ store: intentStore, timeoutMs: 35,
      subscribe: listener => { accept = listener; return () => {}; }, request: async payload => {
        calls.push(payload);
        if (payload.action === 'read') {
          if (payload.command.type === 'get_state' && gate) {
            const held = gate; gate = null; return new Promise(resolve => { held.resolve = resolve; });
          }
          return { ok: true, data: payload.command.type === 'get_state' ? structuredClone(nativeState)
            : payload.command.type === 'get_available_models' ? { models: [model('a'), model('b'), model('c')] } : { levels } };
        }
        pending.push(payload);
        if (commandReply !== null) queueMicrotask(() => {
          if (commandReply === true && payload.command.type === 'set_model') nativeState.model = model(payload.command.modelId);
          if (commandReply === true && payload.command.type === 'set_thinking_level') nativeState.thinkingLevel = payload.command.level;
          emitResponse(payload, commandReply === true || commandReply === 'mismatch');
        });
        return { ok: true };
      } });
    try {
      for (const variant of ['resume', 'ready-unbound', 'generation', 'session', 'selection']) {
        const target = 'starting-' + variant, ready = owner(target);
        const starting = { ...intentItem(target), lifecycle: variant === 'ready-unbound' ? 'ready' : 'starting', nativeSessionId: ready.sessionId,
          owner: { ...ready, sessionId: null } };
        intentStore.seed({ backendInstance: 'backend', items: [starting] });
        scoped.get(target);
        const intent = scoped.captureSendIntent(target);
        if (variant === 'generation') ready.runtimeGeneration = 'two';
        if (variant === 'session') ready.sessionId = 'another-session';
        const frame = { type: 'runtime_state', owner: ready, item: { ...intentItem(target),
          revision: 2, owner: ready, nativeSessionId: ready.sessionId } };
        assert.ok(intentStore.apply(frame));
        accept(frame);
        if (variant === 'selection') await scoped.setModel(target, { providerId: 'fixture', modelId: 'a' });
        const count = calls.length;
        if (variant === 'resume' || variant === 'ready-unbound') {
          ok('send captured during ' + variant + ' binds to the ready native session after fresh readback',
            await intent.confirm(ready) && intent.current(ready) && calls.length === count + 3
            && calls.slice(count).every(call => call.owner.sessionId === ready.sessionId));
        } else {
          ok('resume rejects a changed ' + variant + ' before any additional RPC',
            !await intent.confirm(ready) && !intent.current(ready) && calls.length === count);
        }
      }
      const initial = scoped.captureSendIntent(id);
      ok('captured send requires an authoritative state and levels pair', !initial.current(owner(id)) && await initial.confirm(owner(id)) && initial.current(owner(id)));
      const cachedCalls = calls.length;
      ok('repeated confirmed ready sends perform zero additional reads', await scoped.captureSendIntent(id).confirm(owner(id)) && calls.length === cachedCalls);
      scoped.invalidate(); const readGate = {}; gate = readGate;
      const superseded = scoped.captureSendIntent(id), confirming = superseded.confirm(owner(id));
      await until(() => readGate.resolve);
      await scoped.setModel(id, { providerId: 'fixture', modelId: 'c' });
      readGate.resolve({ ok: true, data: { model: model('a'), thinkingLevel: 'low' } });
      ok('manual selection during old send readback prevents confirmation and retains C', await confirming === false && !superseded.current(owner(id)) && scoped.get(id).model.id === 'c');
      commandReply = false;
      ok('native model failure rejects manual requested B', await scoped.setModel(id, { providerId: 'fixture', modelId: 'b' }) === false);
      const failedModelCalls = calls.length;
      ok('failed model B cannot be silently replaced by a thinking selection on old C', await scoped.setThinking(id, 'high') === false
        && calls.length === failedModelCalls);
      const failed = scoped.captureSendIntent(id), failureCommands = pending.length;
      ok('explicit send retries the latest failed B command instead of authorizing old C', await failed.confirm(owner(id)) === false
        && pending.length === failureCommands + 1 && !failed.current(owner(id)) && scoped.get(id).model.id === 'c');
      commandReply = 'mismatch';
      const mismatch = scoped.captureSendIntent(id);
      ok('native success with mismatched model readback never authorizes send', await mismatch.confirm(owner(id)) === false
        && !mismatch.current(owner(id)) && scoped.get(id).model.id === 'c');
      commandReply = null;
      const uncertain = scoped.setModel(id, { providerId: 'fixture', modelId: 'b' });
      const delayed = pending.at(-1);
      ok('ACK without native response leaves model operation unconfirmed', await uncertain === false && scoped.get(id).writeUnconfirmed);
      const blockedCalls = calls.length;
      ok('unknown mutation barrier rejects send confirmation without replaying B', await scoped.captureSendIntent(id).confirm(owner(id)) === false && calls.length === blockedCalls);
      ok('unknown mutation in A does not block another conversation', await scoped.captureSendIntent(peer).confirm(owner(peer)));
      emitResponse(delayed, true, { ...owner(id), runtimeGeneration: 'old' });
      ok('stale native response cannot unlock a pending send model', scoped.get(id).writeUnconfirmed);
      nativeState.model = model('b'); emitResponse(delayed);
      await until(() => !scoped.get(id).pending && scoped.get(id).readStatus === 'success');
      const late = scoped.captureSendIntent(id), lateCalls = calls.length;
      ok('late native response permits only a new explicit intent after state and levels readback', await late.confirm(owner(id)) && late.current(owner(id)) && calls.length === lateCalls);
      const external = { owner: owner(id), command: { type: 'cycle_model', id: 'external-model-cycle' } };
      nativeState.model = model('c'); emitResponse(external);
      ok('external native model success revokes an older send confirmation', !late.current(owner(id)) && scoped.get(id).readStatus === 'stale');
      const replaced = scoped.captureSendIntent(id);
      intentStore.seed({ backendInstance: 'backend', items: [{ ...intentItem(id), owner: { ...owner(id), sessionId: 'replacement-session' }, nativeSessionId: 'replacement-session', revision: 4 }] });
      const replacementCalls = calls.length;
      ok('native session replacement rejects the captured full owner before any RPC', await replaced.confirm(owner(id)) === false && calls.length === replacementCalls);
    } finally { scoped.dispose(); }
  }
  // Real RPC child fixtures prove native error data is not wrapped as a
  // successful model read, and the registry admits the native levels read.
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'p32-runtime-models-')));
  const packageDir = path.join(dir, 'node_modules/@earendil-works/pi-coding-agent'); fs.mkdirSync(packageDir, { recursive: true });
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.4', bin: { pi: 'cli.cjs' } }));
  const cli = path.join(packageDir, 'cli.cjs');
  fs.writeFileSync(cli, `const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const c=JSON.parse(line);console.log(JSON.stringify(['get_available_thinking_levels','set_thinking_level','cycle_thinking_level'].includes(c.type)?{type:'response',id:c.id,command:c.type,success:false,error:'secret fixture upstream error',data:{credential:'secret fixture data'},workerPayload:'secret fixture worker'}:{type:'response',id:c.id,command:c.type,success:true,data:{sessionId:'fixture-native',model:{provider:'fixture',id:'native',reasoning:true},thinkingLevel:'low',isStreaming:false}}));});`);
  const { createSessionRuntime, projectRuntimeEvent } = await import('../server/session-runtime.js');
  for (const command of ['set_thinking_level', 'cycle_thinking_level']) {
    const projected = projectRuntimeEvent({ type: 'response', id: 'safe-correlation', command, success: false, error: 'secret upstream details', data: { token: 'secret' }, workerPayload: 'secret', bridgeRun: 4 });
    ok(`${command} failure keeps correlation but drops all raw payloads`, projected.id === 'safe-correlation' && projected.command === command && projected.success === false && projected.bridgeRun === 4 && typeof projected.error === 'string' && !JSON.stringify(projected).includes('secret') && !Object.hasOwn(projected, 'workerPayload') && !Object.hasOwn(projected, 'data'));
  }
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const cwd = path.join(dir, 'workspace'); fs.mkdirSync(cwd);
  let adapter, registry, fixtureFailure; const emitted = [], transport = [];
  const { createPiSupervisor } = await import('../server/pi-supervisor.js');
  const { launchOwnedProcess, processAssets } = await import('../server/process-runner.js');
  // Add fixed stage markers to a private copy; never print the guardian spec.
  const diagnosticAssets = path.join(dir, 'guardian-assets'); fs.mkdirSync(diagnosticAssets);
  for (const name of ['runner-win.ps1', 'runner-posix.cjs', 'runtime-child.cjs']) {
    let source = fs.readFileSync(path.join(processAssets(), name), 'utf8');
    if (name === 'runner-win.ps1') {
      for (const [anchor, stage] of [
        ["$ErrorActionPreference = 'Stop'", 'before_script'],
        ['  Import-Module ', 'before_import'],
        ['  Add-Type -TypeDefinition', 'before_compile'],
        ['  $inputReader = [PiGuiJob]::OpenInput()', 'after_compile'],
        ['  $spec = $inputReader.ReadLine()', 'after_reader'],
        ['  [string[]]$entries =', 'after_read'],
        ['  [PiGuiJob]::Run(', 'before_run'],
      ]) {
        if (!source.includes(anchor)) throw Error('guardian_fixture_anchor_missing');
        source = source.replace(anchor, `[Console]::Error.WriteLine('fixture_guardian_phase:${stage}')\n` + anchor);
      }
    }
    fs.writeFileSync(path.join(diagnosticAssets, name), source);
  }
  const transportStart = Date.now();
  const trace = (stage, code) => { if (transport.length < 32) transport.push({ stage, code, elapsedMs: Date.now() - transportStart }); };
  const supervisorFactory = options => {
    const supervisor = createPiSupervisor({ ...options, launch(spec, launchOptions) {
      const guardian = launchOwnedProcess(spec, { ...launchOptions, assets: diagnosticAssets });
      for (const stage of ['started', 'failure', 'close']) guardian.on(stage, () => trace('guardian_' + stage));
      let diagnosticTail = ''; const diagnosticStages = new Set();
      guardian.on('log', chunk => {
        const text = diagnosticTail + chunk.toString();
        diagnosticTail = text.slice(-128);
        for (const match of text.matchAll(/fixture_guardian_phase:(before_script|before_import|before_compile|after_compile|after_reader|after_read|before_run)/g)) {
          if (!diagnosticStages.has(match[1])) { diagnosticStages.add(match[1]); trace(match[1]); }
        }
        for (const code of ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'SyntaxError', 'ENOENT', 'EACCES']) {
          if (text.includes(code)) trace('guardian_diagnostic', code);
        }
      });
      return guardian;
    } });
    return { ...supervisor, spawnProcess(...args) {
      const child = supervisor.spawnProcess(...args);
      child.on('spawn', () => trace('native_spawn'));
      child.on('error', error => trace('native_error', ['pi_connect_timeout', 'pi_spawn_failed', 'pi_guardian_failed', 'stop_unconfirmed', 'pi_channel_closed'].includes(error.code) ? error.code : 'other'));
      return child;
    } };
  };
  try {
    adapter = await createSessionRuntime({ piBin: cli, supervisorFactory, env: { ...process.env, PI_NO_CONTINUE: '1' }, dataDir: path.join(dir, 'adapter-data'), context: { cwd, isCurrent: () => true }, emit: event => emitted.push(event) });
    let failure; try { await adapter.request({ type: 'get_state' }); } catch (e) { failure = e; }
    ok('unstarted native read is unconfirmed rather than fake success', failure?.code === 'pi_request_unconfirmed');
    adapter.start();
    const deadline = Date.now() + 20000; while (adapter.getState().state !== 'ready') {
      if (Date.now() > deadline) throw Error('native_model_fixture_ready_timeout:' + JSON.stringify({
        state: adapter.getState().state,
        events: emitted.map(event => ({ type: event.type, state: event.state, code: event.code })),
        transport,
      }));
      await new Promise(r => setTimeout(r, 20));
    }
    ok('real native child state read preserves model shape', (await adapter.request({ type: 'get_state' })).model.id === 'native');
    failure = null; try { await adapter.request({ type: 'get_available_thinking_levels' }); } catch (e) { failure = e; }
    ok('native private __error is rejected before success projection', failure?.code === 'pi_request_failed' && !failure.message.includes('secret'));
    for (const command of ['set_thinking_level', 'cycle_thinking_level']) {
      adapter.send({ type: command, id: 'safe-' + command, level: 'high' });
      const untilResponse = Date.now() + 10000; while (!emitted.some(e => e.id === 'safe-' + command)) { if (Date.now() > untilResponse) throw Error('native_thinking_fixture_response_timeout'); await new Promise(r => setTimeout(r, 20)); }
      const event = emitted.find(e => e.id === 'safe-' + command);
      ok(`real native ${command} error is safe before SSE publication`, event.command === command && event.success === false && !JSON.stringify(event).includes('secret') && typeof event.error === 'string' && !Object.hasOwn(event, 'data'));
    }
    await adapter.dispose(); failure = null; try { await adapter.request({ type: 'get_state' }); } catch (e) { failure = e; }
    ok('disposed adapter read is stale', failure?.code === 'stale_runtime');
    registry = createRuntimeRegistry({ dataDir: path.join(dir, 'registry-data'), resolveWorkspace: async () => ({ projectId: 'project', repoId: 'repo', workspaceId: 'workspace', workspaceEpoch: 'epoch', root: cwd, cwd, branch: 'fixture' }), factory: async (_context, emit) => ({
      start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
      getState: () => ({ state: 'ready', stop: null }), request: async command => command.type === 'get_state' ? { sessionId: null } : { levels }, send() {}, dispose: async () => {}, cleanupConfirmed: () => true,
    }) });
    await registry.start({ id: 'workspace', epoch: 'epoch' }); await new Promise(r => setImmediate(r));
    const scopedOwner = registry.snapshot().items[0].owner;
    const answer = await registry.read(scopedOwner, { type: 'get_available_thinking_levels' });
    ok('registry reads native available thinking levels under captured owner', answer.levels.join(',') === levels.join(','));
    failure = null; try { await registry.read({ ...scopedOwner, runtimeGeneration: 'old' }, { type: 'get_available_thinking_levels' }); } catch (e) { failure = e; }
    ok('native levels read rejects stale owner', failure?.code === 'stale_runtime');
    await registry.dispose(); registry = null;
    let failIdentity = true, nativeEmit, rejectOld;
    const failedEvents = [], unhandled = [];
    const onUnhandled = error => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    try {
      registry = createRuntimeRegistry({ dataDir: path.join(dir, 'failed-identity'), publish: event => failedEvents.push(event), resolveWorkspace: async () => ({ projectId: 'project', repoId: 'repo', workspaceId: 'workspace', workspaceEpoch: 'epoch', root: cwd, cwd, branch: 'fixture' }), factory: async (_context, emit) => {
        nativeEmit = emit; return {
          start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }), getState: () => ({ state: 'ready', stop: null }),
          request: async () => { if (failIdentity) throw Error('secret native identity failure'); return { sessionId: 'safe-native-identity' }; },
          send() {}, dispose: async () => {}, cleanupConfirmed: () => true,
        };
      } });
      await registry.start({ id: 'workspace', epoch: 'epoch' });
      for (let n = 0; n < 3; n++) await new Promise(r => setImmediate(r));
      ok('ready identity failure produces zero unhandled rejections', unhandled.length === 0);
      const failed = registry.snapshot().items[0];
      ok('failed identity stays occupied and blocks commands', failed.lifecycle === 'error' && failed.attention === true && failed.error === 'session_state_unconfirmed' && registry.snapshot().totalCount === 1 && failed.owner.sessionId === null);
      ok('failed identity error is safe in runtime state publication', !JSON.stringify(failedEvents).includes('secret') && !registry.historyTarget(failed.conversationId).sessionLocator);
      let denied; try { await registry.command(failed.owner, { type: 'prompt', message: 'fixture' }); } catch (e) { denied = e; }
      ok('unconfirmed native identity fails command admission', denied?.code === 'runtime_not_ready');
      await registry.close(failed.owner); failIdentity = false; await registry.start({ id: 'workspace', epoch: 'epoch' }); await new Promise(r => setImmediate(r));
      ok('explicit close reclaims lease and later launch works', registry.snapshot().totalCount === 1 && registry.snapshot().items.find(i => i.owner)?.owner.sessionId === 'safe-native-identity');
      await registry.dispose(); registry = null;
      let requests = 0;
      registry = createRuntimeRegistry({ dataDir: path.join(dir, 'late-identity'), resolveWorkspace: async () => ({ projectId: 'project', repoId: 'repo', workspaceId: 'workspace', workspaceEpoch: 'epoch', root: cwd, cwd, branch: 'fixture' }), factory: async (_context, emit) => {
        nativeEmit = emit; return {
          start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }), getState: () => ({ state: 'ready', stop: null }),
          request: async () => { requests++; if (requests === 1) return new Promise((_resolve, reject) => { rejectOld = reject; }); return { sessionId: 'safe-current-generation' }; },
          send() {}, dispose: async () => {}, cleanupConfirmed: () => true,
        };
      } });
      await registry.start({ id: 'workspace', epoch: 'epoch' }); nativeEmit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 }); await new Promise(r => setImmediate(r));
      rejectOld(Error('secret late old generation error')); for (let n = 0; n < 3; n++) await new Promise(r => setImmediate(r));
      const latest = registry.snapshot().items[0];
      ok('late prior-generation identity rejection cannot poison new owner', latest.lifecycle === 'ready' && latest.error === null && latest.owner.sessionId === 'safe-current-generation' && unhandled.length === 0);
      await registry.dispose(); registry = null;
      let rejectRetired;
      registry = createRuntimeRegistry({ dataDir: path.join(dir, 'retired-identity'), resolveWorkspace: async () => ({ projectId: 'project', repoId: 'repo', workspaceId: 'workspace', workspaceEpoch: 'epoch', root: cwd, cwd, branch: 'fixture' }), factory: async (_context, emit) => ({
        start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }), getState: () => ({ state: 'ready', stop: null }), request: () => new Promise((_resolve, reject) => { rejectRetired = reject; }),
        send() {}, dispose: async () => {}, cleanupConfirmed: () => true,
      }) });
      await registry.start({ id: 'workspace', epoch: 'epoch' }); await registry.close(registry.snapshot().items[0].owner);
      rejectRetired(Error('secret retired identity failure')); for (let n = 0; n < 3; n++) await new Promise(r => setImmediate(r));
      ok('retired child identity rejection cannot resurrect error or slot', unhandled.length === 0 && registry.snapshot().totalCount === 0 && registry.snapshot().items[0].lifecycle === 'dormant' && registry.snapshot().items[0].error === null);
    } finally { process.off('unhandledRejection', onUnhandled); }
  } catch (error) { fixtureFailure = error; throw error; }
  finally {
    const cleanup = await Promise.allSettled([adapter?.dispose(), registry?.dispose()]);
    if (cleanup.some(result => result.status === 'rejected')) {
      console.error('native_model_fixture_cleanup_unconfirmed');
      if (!fixtureFailure) fixtureFailure = Error('native_model_fixture_cleanup_unconfirmed');
    }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    catch (error) {
      if (!fixtureFailure) fixtureFailure = error;
      else console.error('native_model_fixture_remove_failed:' + error.code);
    }
    if (fixtureFailure) throw fixtureFailure;
  }
  console.log(`Runtime models: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exit(1); });
