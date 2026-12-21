const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const now = 1_000;
const owner = { backendInstance:'back', projectId:'project', repoId:'repo', workspaceId:'ws', workspaceEpoch:'we',
  conversationId:'conversation', runtimeId:'runtime', runtimeGeneration:'generation', sessionId:'session' };
const asked = 'Add a test for empty form submissions.';
const reply = 'The validation now rejects blank names.';
const frame = (eventSequence, event, branchEpoch = 2) => ({ type:'runtime_event', owner, eventSequence,
  execution:{ branchEpoch, observedAt:now },event });
const settled = frame(4,{ type:'agent_settled',generationResult:{ requestId:'turn-a',outcome:'success',hasVisibleOutput:true } });
const verifiedRoute = { providerId:'provider-one',modelId:'model-one',api:'openai-completions',baseUrl:'https://fixture.invalid/v1',native:'generation-1',stamp:'files-1' };
const settings = { grant:()=> 'verified-user-consent' };
const readPromptCredentialGeneration = async () => ({ native:verifiedRoute.native,stamp:verifiedRoute.stamp });
function makeSnapshot(user = asked, assistant = reply, tools = []) {
  return { item:{ kind:'project', activity:'idle', lifecycle:'ready', execution:{ branchEpoch:2 } }, events:[
    frame(1,{ type:'execution_submission',command:'prompt',id:'turn-a' }),
    frame(2,{ type:'message_start',generationRequestId:'turn-a',message:{role:'user',content:user} }),
    ...tools,
    frame(3,{ type:'message_end',generationRequestId:'turn-a',message:{role:'assistant',content:assistant,provider:'provider-one',model:'model-one',stopReason:'stop'} }), settled,
  ] };
}
test('prediction uses only the proven current turn, exact provider and scoped text', async () => {
  const { predictionContext, normalizePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  const ctx = predictionContext(makeSnapshot(), 4, now);
  assert.equal(ctx.providerId,'provider-one'); assert.equal(ctx.modelId,'model-one');
  assert.deepEqual(JSON.parse(ctx.user),{ previousMessage:asked,previousReply:reply });
  const withTool = makeSnapshot(asked,'quoted file SECRET-OUTPUT',[frame(2,{ type:'tool_execution_end',result:'raw-file' })]);
  const guarded = predictionContext(withTool,4,now);
  assert.deepEqual(JSON.parse(guarded.user),{previousMessage:asked});
  assert.equal(predictionContext(makeSnapshot([{type:'image',data:'raw bytes'}]),4,now),null);
  for (const input of ['<pi-file name="secret" meta="x">internal</pi-file>','API_KEY=personalsecret', '/settings']) {
    assert.equal(predictionContext(makeSnapshot(input),4,now),null,input);
  }
  assert.equal(predictionContext(makeSnapshot(),4,now+20_001),null);
  const stale = makeSnapshot();
  stale.events.push(frame(5,{type:'execution_submission',command:'prompt',id:'turn-b'}));
  assert.equal(predictionContext(stale,4,now),null);
  const wrong = makeSnapshot(); wrong.item.execution.branchEpoch = 3;
  assert.equal(predictionContext(wrong,4,now),null);
  for (const word of ['/shell', '…', 'I can help\nNew issue', 'Bearer provider-token-123456', 'A\u202eB', 'first\u2028second', 'first\u2029second']) assert.equal(normalizePromptSuggestion(word),null);
  assert.equal(normalizePromptSuggestion('  再加一个异常场景的测试。 '), '再加一个异常场景的测试。');
});

test('server dedupes by owner/cursor and rejects late results after workspace, branch or new turn', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  let state = makeSnapshot(), count = 0, resolver;
  const service = createRuntimePromptSuggestion({
    settings, readPromptCredentialGeneration, registry:{ promptSuggestionRoute:async()=>verifiedRoute, promptSuggestionSnapshot(expected){ assert.deepEqual(expected,owner); return state; } },
    validateWorkspace: async expected => assert.deepEqual(expected,owner),
    sdk:{ generate(args){ count++; assert.equal(args.providerId,'provider-one'); assert.equal(args.modelId,'model-one');
      return new Promise(resolve => { resolver = resolve; }); } }, now:()=>now,
  });
  const [badOwner, disconnected] = await Promise.all([service({...owner,runtimeGeneration:'retired'},4), service(owner,4,{connected:()=>false})]);
  assert.deepEqual(badOwner,{ok:true,suggestion:null,reason:'session_unavailable'});
  assert.deepEqual(disconnected,{ok:true,suggestion:null,reason:'cancelled'}); assert.equal(count,0);
  const a=service(owner,4), b=service(owner,4);
  await wait(0); assert.equal(count,1);
  state.item.execution.branchEpoch=3;
  resolver({ok:true,text:'Add another fixture.',stopReason:'stop'});
  assert.deepEqual(await a,{ok:true,suggestion:null,reason:'stale'});
  assert.deepEqual(await b,{ok:true,suggestion:null,reason:'stale'});
});

test('composer is opt-in and only accepts a current empty-draft offer; no typing requests or auto-send', async () => {
  const dom = new JSDOM('<main><textarea></textarea><button id="after">Next control</button></main>', { url:'http://localhost/' });
  const original = Object.fromEntries(['window','document','localStorage','Event'].map(k=>[k,global[k]]));
  Object.assign(global,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,Event:dom.window.Event});
  const { createRuntimePromptSuggestion } = await import('../public/runtime-prompt-suggestion.js');
  const { applyPromptSuggestionSettings,resetPromptSuggestionSettings } = await import('../public/prompt-suggestion-settings.js');
  resetPromptSuggestionSettings();
  let revision=0;
  const setPromptSuggestionsEnabled = enabled => applyPromptSuggestionSettings({ok:true,enabled,revision:++revision,
    instance:'2d9a9341-873e-402d-b811-abf9d0176ebf'});
  const input=document.querySelector('textarea'), scopes = { epoch:1,branch:2,owner,eligible:true,competing:false };
  let writes=0, requests=0, finish, requestSignal;
  input.addEventListener('input',()=>writes++);
  const suggestion=createRuntimePromptSuggestion({input,scope:()=>scopes,delay:0,request:async (_owner,_cursor,signal) => {
    requests++; requestSignal=signal;
    return new Promise(resolve=>{finish=resolve});
  }});
  input.after(suggestion.button,suggestion.announcement);
  assert.equal(suggestion.announcement.getAttribute('aria-live'),'polite');
  assert.equal(suggestion.announcement.textContent,'');
  const textNode=suggestion.announcement.firstChild;
  const mutations=new window.MutationObserver(()=>{}); mutations.observe(textNode,{characterData:true});
  input.addEventListener('keydown',suggestion.handleKeydown);
  const press=(key,extra)=>input.dispatchEvent(new window.KeyboardEvent('keydown',{key,cancelable:true,bubbles:true,...extra}));
  try {
    input.focus();
    localStorage.setItem('pi-gui:runtime-next-prompt:v1','on'); // never migrate an old browser preference into consent
    suggestion.listen(settled); await wait(10); assert.equal(requests,0);
    assert.equal(setPromptSuggestionsEnabled(true),true);
    assert.equal(press('Tab'),true);
    suggestion.listen(settled); await wait(10);
    assert.equal(requests,1);
    finish({ok:true,suggestion:'补一个取消时的测试。'}); await wait(10);
    assert.equal(suggestion.button.hidden,false);
    assert.equal(suggestion.announcement.firstChild,textNode);
    assert.match(textNode.data,/按 Tab 补全/);
    assert.doesNotMatch(textNode.data,/取消时/);
    assert.equal(press('Tab',{shiftKey:true}),true);
    assert.equal(press('Tab',{isComposing:true}),true);
    scopes.competing=true;
    assert.equal(press('Tab'),true);
    scopes.competing=false;
    assert.equal(press('Tab'),false);
    assert.equal(input.value,'补一个取消时的测试。'); assert.equal(writes,1);
    assert.equal(document.activeElement,input);
    assert.equal(press('Tab'),true); // native focus escape after insertion
    input.value=''; input.dispatchEvent(new window.Event('input',{bubbles:true}));
    suggestion.listen({...settled,eventSequence:5}); await wait(10);
    input.value='my draft'; input.dispatchEvent(new window.Event('input',{bubbles:true}));
    finish({ok:true,suggestion:'should not overwrite'}); await wait(10);
    assert.equal(suggestion.button.hidden,true); assert.equal(input.value,'my draft'); assert.equal(press('Tab'),true);
    input.value=''; input.dispatchEvent(new window.Event('input',{bubbles:true}));
    suggestion.listen({...settled,eventSequence:6}); await wait(10);
    scopes.epoch=2; suggestion.refresh();
    finish({ok:true,suggestion:'old backend'}); await wait(10);
    assert.equal(suggestion.button.hidden,true);
    assert.equal(requests,3);
    suggestion.listen({...settled,eventSequence:7}); await wait(10);
    assert.equal(requests,4);
    assert.equal(setPromptSuggestionsEnabled(false),true);
    finish({ok:true,suggestion:'do not reappear after opt-out'}); await wait(10);
    assert.equal(suggestion.button.hidden,true);
    assert.equal(press('Tab'),true);
    setPromptSuggestionsEnabled(true);
    suggestion.listen({...settled,eventSequence:8}); await wait(10);
    finish({ok:true,suggestion:'first\u2028second'}); await wait(10);
    assert.equal(suggestion.button.hidden,true);
    suggestion.listen({...settled,eventSequence:9}); await wait(10);
    finish({ok:true,suggestion:'first\u2029second'}); await wait(10);
    assert.equal(suggestion.button.hidden,true);
    assert.equal(input.value,'');
    assert.equal(press('Tab'),true);
    document.querySelector('#after').focus();
    scopes.eligible=false;
    suggestion.listen({...settled,eventSequence:10}); await wait(10);
    assert.equal(requests,6); // recent terminal observed, but busy Snapshot has not caught up
    scopes.eligible=true; suggestion.refresh(); suggestion.refresh(); await wait(10);
    assert.equal(requests,7);
    finish({ok:true,suggestion:'do not speak this text'}); await wait(10);
    assert.equal(textNode.data,''); assert.equal(suggestion.button.hidden,false);
    mutations.takeRecords();
    input.focus();
    assert.match(textNode.data,/按 Tab 补全/);
    assert.equal(mutations.takeRecords().length,1);
    suggestion.refresh();document.querySelector('#after').focus();input.focus();
    assert.equal(mutations.takeRecords().length,0);
    scopes.competing=true;
    suggestion.listen({...settled,eventSequence:11}); await wait(10);
    assert.equal(requests,7); assert.equal(suggestion.button.hidden,true);
    scopes.competing=false; suggestion.refresh(); await wait(10);
    assert.equal(requests,8); assert.equal(requestSignal.aborted,false);
    scopes.competing=true; suggestion.refresh();
    assert.equal(requestSignal.aborted,true);
    scopes.competing=false; suggestion.refresh();
    finish({ok:true,suggestion:'result under blocked input'}); await wait(10);
    assert.equal(requests,8); assert.equal(suggestion.button.hidden,true);

    const firstSend = { promptId: settled.event.generationResult.requestId };
    scopes.pendingSubmission = firstSend;
    input.value = 'first message awaiting its receipt';
    input.readOnly = true;
    suggestion.listen({...settled,eventSequence:12});
    input.value = '';
    scopes.pendingSubmission = null;
    suggestion.confirm(firstSend,true);
    await wait(10);
    assert.equal(requests,8,'the first-send journal still holds the input');
    input.readOnly = false;
    suggestion.refresh();
    await wait(10);
    assert.equal(requests,9,'the confirmed first turn gets one request when the composer is ready');
    finish({ok:true,suggestion:'Use the confirmed result.'}); await wait(10);
    assert.equal(suggestion.button.hidden,false);

  } finally { mutations.disconnect(); suggestion.dispose(); resetPromptSuggestionSettings(); dom.window.close(); Object.assign(global,original); }
});

test('live turns recover an unavailable preference without replaying turns or overriding opt-out', async t => {
  const { bundle } = require('./esm-bundle.cjs');
  const dom = new JSDOM('<textarea></textarea>', { url:'http://fixture.invalid/', runScripts:'outside-only' });
  const w = dom.window, input = w.document.querySelector('textarea');
  w.eval(bundle(require.resolve('../public/runtime-prompt-suggestion.js')).code);
  const state = { ok:true, instance:'2d9a9341-873e-402d-b811-abf9d0176ebf', revision:1, enabled:true };
  const calls = [], reads = [];
  w.fetch = async url => {
    reads.push(url);
    if (reads.length === 1) throw Error('temporary disconnect');
    return { json:async () => state };
  };
  const suggestion = w.createRuntimePromptSuggestion({ input, delay:0,
    scope:() => ({ epoch:1, branch:2, owner, eligible:true, competing:false }),
    request:async (_,cursor) => { calls.push(cursor); return { ok:true, suggestion:reply }; },
  });
  t.after(() => { suggestion.dispose(); w.close(); });
  w.resetPromptSuggestionSettings();
  assert.equal(await w.loadPromptSuggestionSettings(true), null);
  suggestion.listen({ ...frame(3,{ type:'agent_start' }), _replay:true });
  await wait(0);
  assert.equal(reads.length,1);
  suggestion.listen(settled);
  const turn = async n => {
    const requestId = 'turn-' + n;
    suggestion.listen(frame(n-1,{ type:'agent_start', generationRequestId:requestId }));
    await wait(0);
    suggestion.listen(frame(n,{ type:'agent_settled', generationRequestId:requestId,
      generationResult:{ requestId, outcome:'success', hasVisibleOutput:true } }));
    await wait(10);
  };
  for (const n of [6,8,10]) await turn(n);
  assert.deepEqual(calls,[6,8,10]);
  w.applyPromptSuggestionSettings({ ...state, enabled:false, revision:2 });
  await turn(12);
  assert.deepEqual(calls,[6,8,10]);
  assert.deepEqual(reads,Array(2).fill('/api/prompt-suggestions/settings'));
});

test('a successful turn settling before the enabled setting arrives is replayed once', async t => {
  const { bundle } = require('./esm-bundle.cjs');
  const dom = new JSDOM('<textarea></textarea>', { url:'http://fixture.invalid/', runScripts:'outside-only' });
  const w = dom.window, input = w.document.querySelector('textarea');
  w.eval(bundle(require.resolve('../public/runtime-prompt-suggestion.js')).code);
  w.resetPromptSuggestionSettings();
  let resolveSettings, calls = 0;
  w.fetch = async () => new Promise(resolve => { resolveSettings = (enabled = true, changedAt = now-1) => resolve({ json:async()=>({
    ok:true, instance:'2d9a9341-873e-402d-b811-abf9d0176ebf', revision:1, enabled, changedAt,
  }) }); });
  const suggestion = w.createRuntimePromptSuggestion({ input, delay:0,
    scope:() => ({ epoch:1, branch:2, owner, eligible:true, competing:false }),
    request:async()=>{ calls++; return { ok:true, suggestion:'继续补一个例子。' }; },
  });
  input.after(suggestion.button, suggestion.announcement);
  t.after(() => { suggestion.dispose(); w.close(); });
  void w.loadPromptSuggestionSettings(true);
  suggestion.listen(settled);
  assert.equal(calls,0);
  await wait(0);
  resolveSettings();
  await wait(20);
  assert.equal(calls,1);

  for (const changedAt of [now, now+1]) {
    w.resetPromptSuggestionSettings();
    suggestion.listen({...settled,eventSequence:7});
    await wait(0);
    resolveSettings(true, changedAt);
    await wait(10);
    w.applyPromptSuggestionSettings({ok:true,enabled:true,instance:'2d9a9341-873e-402d-b811-abf9d0176ebf',revision:1,changedAt});
    assert.equal(calls,1,'GET before broadcast must not authorize earlier or simultaneous turns');
  }

  for (const invalidate of [
    () => w.applyPromptSuggestionSettings({ok:true, enabled:true, instance:'2d9a9341-873e-402d-b811-abf9d0176ebf', revision:2}),
    () => input.dispatchEvent(new w.Event('input')),
    () => suggestion.listen(frame(9,{type:'agent_start'})),
    () => w.resetPromptSuggestionSettings(),
  ]) {
    w.resetPromptSuggestionSettings();
    suggestion.listen({...settled,eventSequence:8});
    await wait(0);
    invalidate();
    resolveSettings(w.promptSuggestionSettings() === null);
    await wait(15);
    assert.equal(calls,1,'later opt-in cannot authorize an earlier turn');
  }
});

test('closing a modal without a Runtime redraw wakes only a fresh unsent suggestion', async t => {
  const { bundle } = require('./esm-bundle.cjs');
  const dom = new JSDOM('<textarea></textarea><div class="modal"></div>', { url:'http://fixture.invalid/', runScripts:'outside-only' });
  const w = dom.window, input = w.document.querySelector('textarea'), modal = w.document.querySelector('.modal');
  w.eval(bundle(require.resolve('../public/runtime-prompt-suggestion.js')).code);
  w.applyPromptSuggestionSettings({ ok:true, instance:'2d9a9341-873e-402d-b811-abf9d0176ebf', revision:1, enabled:true });
  const calls = [];
  const suggestion = w.createRuntimePromptSuggestion({ input, delay:0,
    scope:() => ({ epoch:1, branch:2, owner, eligible:true, competing:!modal.hidden }),
    request:async (_,cursor) => { calls.push(cursor); return { ok:true, suggestion:reply }; },
  });
  t.after(() => { suggestion.dispose(); w.close(); });
  suggestion.listen(settled);
  await wait(10);
  assert.deepEqual(calls,[]);
  modal.hidden = true;
  await wait(10);
  assert.deepEqual(calls,[4]);

  suggestion.listen({ ...settled, eventSequence:5 });
  modal.hidden = false; // opens during debounce
  await wait(10);
  assert.deepEqual(calls,[4]);
  modal.hidden = true;
  await wait(10);
  assert.deepEqual(calls,[4,5]);

  modal.hidden = false;
  suggestion.listen({ ...settled, eventSequence:6 });
  input.value = 'new draft';
  input.dispatchEvent(new w.Event('input'));
  input.value = '';
  modal.hidden = true;
  await wait(10);
  assert.deepEqual(calls,[4,5]);

  modal.hidden = false;
  suggestion.listen({ ...settled, eventSequence:7 });
  const later = w.Date.now() + 45_000;
  w.Date.now = () => later;
  modal.hidden = true;
  await wait(10);
  assert.deepEqual(calls,[4,5],'an old result cannot be sampled when the dialog finally closes');
});

test('preflight skips identify the failed check and never invoke the model', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  let calls = 0;
  for (const [snapshot, route, reason] of [
    [makeSnapshot('example /tmp/sample'), verifiedRoute, 'context_unavailable'],
    [makeSnapshot(asked, 'a'.repeat(2401)), verifiedRoute, 'context_unavailable'],
    [makeSnapshot(), null, 'route_unverified'],
    [makeSnapshot(), {...verifiedRoute,modelId:'another-model'}, 'route_unverified'],
    [makeSnapshot(), {...verifiedRoute,stamp:'changed'}, 'profile_unverified'],
    [makeSnapshot(), new Error('PRIVATE'), 'unavailable'],
  ]) {
    const service = createRuntimePromptSuggestion({
      settings, readPromptCredentialGeneration, validateWorkspace:async()=>{}, now:()=>now,
      registry:{promptSuggestionSnapshot:()=>snapshot, promptSuggestionRoute:async()=>{
        if (route instanceof Error) throw route;
        return route;
      }},
      sdk:{ generate(){ calls++; } },
    });
    assert.deepEqual(await service(owner,4), {ok:true,suggestion:null,reason});
    assert.equal(calls,0);
  }
});

test('capacity limits and route timeouts report a skip without extra sampling', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  let calls = 0;
  const gate = Promise.withResolvers();
  const options = { settings, readPromptCredentialGeneration, validateWorkspace:async()=>{}, now:()=>now,
    registry:{promptSuggestionSnapshot:()=>makeSnapshot(),promptSuggestionRoute:()=>gate.promise},
    sdk:{generate(){ calls++; return {ok:true,stopReason:'stop',text:'One more example?'}; }},
  };
  const service = createRuntimePromptSuggestion(options);
  const active = [service(owner,4), service({...owner,conversationId:'other'},4)];
  const empty = reason => ({ok:true,suggestion:null,reason});
  assert.deepEqual(await service({...owner,conversationId:'third'},4),empty('busy'));
  assert.equal(calls,0);
  gate.resolve(verifiedRoute);
  for (const response of await Promise.all(active)) assert.equal(response.suggestion,'One more example?');
  assert.equal(calls,2);
  const timedOut = createRuntimePromptSuggestion({...options,timeoutMs:5,registry:{...options.registry,
    promptSuggestionRoute:async()=>{await wait(20);return verifiedRoute;}}});
  assert.deepEqual(await timedOut(owner,4),empty('timeout'));
  assert.equal(calls,2);
});

test('prediction failures expose only closed reasons after validation and never resample', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  const empty = {ok:true,suggestion:null};
  for (const [result, reason] of [
    [{ok:false,code:'timeout'},'timeout'], [{ok:false,code:'unsupported'},'unsupported'],
    [{ok:false,code:'model_unavailable'},'model_unavailable'], [{ok:false,code:'native-failed'},'generation_failed'],
    [{ok:false,code:'unavailable'},'unavailable'], [{ok:false,code:'PRIVATE'},'generation_failed'],
    [new Error('PRIVATE'),'generation_failed'], [{ok:true,stopReason:'length'},'output_limit'],
    [{ok:false,code:'cancelled'},'generation_failed'],
    ...['', '   ', '无建议', 'none', 'first\nsecond', 'a'.repeat(241), 'Bearer PRIVATE01234567890']
      .map(text => [{ok:true,stopReason:'stop',text},'no_suggestion']),
  ]) {
    let calls = 0, timeout;
    const service = createRuntimePromptSuggestion({
      settings, readPromptCredentialGeneration, registry:{promptSuggestionRoute:async()=>verifiedRoute,promptSuggestionSnapshot:()=>makeSnapshot()},
      validateWorkspace:async()=>{}, now:()=>now,
      sdk:{generate(args) {
        calls++; timeout=args.timeout;
        if (result instanceof Error) throw result;
        return {error:'PRIVATE',text:'PRIVATE',...result};
      }},
    });
    const expected = {...empty,reason};
    assert.deepEqual(await Promise.all([service(owner,4),service(owner,4)]),[expected,expected]);
    assert.deepEqual(await service(owner,4),{...empty,reason:'duplicate'});
    assert.equal(calls,1);
    assert.equal(timeout,12_000);
  }
});

test('only current prediction failures and preflight skips show a non-insertable status', async t => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  const { bundle } = require('./esm-bundle.cjs');
  const dom = new JSDOM('<textarea></textarea>', { url:'http://fixture.invalid/', runScripts:'outside-only' });
  const w = dom.window, input = w.document.querySelector('textarea');
  w.eval(bundle(require.resolve('../public/runtime-prompt-suggestion.js')).code);
  w.applyPromptSuggestionSettings({ok:true,instance:'2d9a9341-873e-402d-b811-abf9d0176ebf',revision:1,enabled:true});
  const state = {owner,epoch:1,branch:2,eligible:true};
  let scenario, snapshot, calls = 0, requests = 0;
  const service = createRuntimePromptSuggestion({
    settings, readPromptCredentialGeneration, validateWorkspace:async()=>{}, now:()=>now,
    registry:{promptSuggestionRoute:async()=>verifiedRoute,promptSuggestionSnapshot:()=>snapshot},
    sdk:{generate(){
      calls++;
      if (scenario === 'stale') snapshot.item.execution.branchEpoch++;
      if (scenario === 'cancelled') return {ok:false,code:'cancelled'};
      return {ok:true,stopReason:'stop',text:'Bearer PRIVATE01234567890'};
    }},
  });
  const suggestion = w.createRuntimePromptSuggestion({input,delay:0,scope:()=>state,
    request:(target,cursor,signal)=>{ requests++; return service(target,cursor,{signal}); }});
  input.after(suggestion.button,suggestion.announcement);
  t.after(()=>{ suggestion.dispose(); w.close(); });
  input.focus();
  for (scenario of ['not sampled','stale','cancelled','filtered']) {
    snapshot = makeSnapshot();
    if (scenario === 'not sampled') snapshot.item.compacting = true;
    const offset = requests * snapshot.events.length;
    snapshot.events = snapshot.events.map(e=>({...e,eventSequence:e.eventSequence+offset}));
    const previousCalls = calls;
    suggestion.listen(snapshot.events.at(-1));
    await wait(10);
    assert.equal(calls - previousCalls,scenario === 'not sampled' ? 0 : 1,scenario);
    if (scenario === 'not sampled') assert.match(suggestion.announcement.textContent,/本轮内容/);
    else if (scenario === 'cancelled') assert.match(suggestion.announcement.textContent,/预测失败/,
      'a worker may exit without any client or consent cancellation');
    else if (scenario !== 'filtered') assert.equal(suggestion.announcement.textContent,'',scenario);
  }
  assert.match(suggestion.announcement.textContent,/预测.*没有可用建议/);
  assert.doesNotMatch(w.document.body.textContent,/PRIVATE/);
  assert.equal(suggestion.announcement.className,'rtc-draft-notice');
  assert.equal(suggestion.button.hidden,true);
  assert.equal(suggestion.handleKeydown(new w.KeyboardEvent('keydown',{key:'Tab'})),false);
  assert.equal(input.value,'');
  input.value='draft'; input.dispatchEvent(new w.Event('input'));
  assert.equal(suggestion.announcement.textContent,'');
  assert.equal(requests,4);
});

test('prediction failure is a local status, never an insertable suggestion or raw error', async t => {
  const { bundle } = require('./esm-bundle.cjs');
  const dom = new JSDOM('<textarea></textarea>', { url:'http://fixture.invalid/', runScripts:'outside-only' });
  const w = dom.window, input = w.document.querySelector('textarea');
  w.eval(bundle(require.resolve('../public/runtime-prompt-suggestion.js')).code);
  w.applyPromptSuggestionSettings({ok:true,instance:'2d9a9341-873e-402d-b811-abf9d0176ebf',revision:1,enabled:true});
  const state = {owner,epoch:1,branch:2,eligible:true};
  let reason='timeout', calls=0;
  const suggestion = w.createRuntimePromptSuggestion({input,delay:0,scope:()=>state,
    request:async()=>{ calls++; return {ok:true,suggestion:null,reason,error:'PRIVATE'}; }});
  input.after(suggestion.button,suggestion.announcement);
  t.after(()=>{ suggestion.dispose(); w.close(); });
  input.focus();
  suggestion.listen(settled); await wait(10);
  assert.equal(suggestion.button.hidden,true);
  assert.match(suggestion.announcement.textContent,/预测.*超时/);
  assert.equal(suggestion.announcement.classList.contains('rtc-prompt-announcer'),false);
  assert.equal(suggestion.handleKeydown(new w.KeyboardEvent('keydown',{key:'Tab'})),false);
  assert.equal(input.value,'');
  input.value='my draft'; input.dispatchEvent(new w.Event('input'));
  assert.equal(suggestion.announcement.textContent,'');
  input.value=''; reason='PRIVATE';
  suggestion.listen({...settled,eventSequence:5}); await wait(10);
  assert.doesNotMatch(w.document.body.textContent,/PRIVATE/);
  assert.match(suggestion.announcement.textContent,/没有可用建议/);
  for (const [code, label] of [
    ['not_enabled',/未确认开启/], [undefined,/没有可用建议/], ['context_unavailable',/本轮内容/], ['profile_unverified',/重新连接/],
    ['route_unverified',/核实.*模型/], ['busy',/繁忙/], ['duplicate',/已处理/],
  ]) {
    reason = code;
    suggestion.listen({...settled,eventSequence:5+calls}); await wait(10);
    assert.match(suggestion.announcement.textContent,label);
    assert.equal(suggestion.button.hidden,true);
    assert.equal(suggestion.handleKeydown(new w.KeyboardEvent('keydown',{key:'Tab'})),false);
    assert.equal(input.value,'');
  }
  reason='model_unavailable';
  suggestion.listen({...settled,eventSequence:20}); await wait(10);
  assert.match(suggestion.announcement.textContent,/模型不可用/);
  state.epoch++;
  suggestion.refresh();
  assert.equal(suggestion.announcement.textContent,'');
  assert.equal(calls,10);
});

for (const phase of ['route','postflight']) {
  test('cancellation while awaiting '+phase+' skips further reads and isolates later callers', async () => {
    const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
    const waiting = Promise.withResolvers(), resume = Promise.withResolvers();
    let reads = 0, samples = 0, checks = 0;
    const pause = async () => { waiting.resolve(); await resume.promise; };
    const service = createRuntimePromptSuggestion({
      settings, now:()=>now, validateWorkspace:async()=>{
        if (++checks === 2 && phase === 'postflight') await pause();
      },
      readPromptCredentialGeneration:async()=>{ reads++; return readPromptCredentialGeneration(); },
      registry:{promptSuggestionSnapshot:()=>makeSnapshot(),promptSuggestionRoute:async()=>{
        if (phase === 'route') await pause();
        return verifiedRoute;
      }},
      sdk:{generate(){ samples++; return {ok:true,stopReason:'stop',text:'Do not replay.'}; }},
    });
    const client = new AbortController();
    const first = service(owner,4,{signal:client.signal});
    await waiting.promise;
    client.abort();
    assert.equal((await first).reason,'cancelled');
    const later = service(owner,4);
    await wait(0);
    resume.resolve();
    const response = await later;
    await wait(0);
    assert.deepEqual({reads,samples,reason:response.reason}, phase === 'route'
      ? {reads:0,samples:0,reason:'duplicate'} : {reads:1,samples:1,reason:'duplicate'});
  });
}

test('last waiter cancellation releases both slots without postflight reads', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  const bothStarted = Promise.withResolvers(), delayed = Promise.withResolvers();
  let reads = 0, calls = 0, workspaces = 0, released = false;
  const service = createRuntimePromptSuggestion({
    settings, now:()=>now, validateWorkspace:async()=>{workspaces++;},
    readPromptCredentialGeneration:async()=>{
      if (++reads > 2 && !released) await delayed.promise;
      return readPromptCredentialGeneration();
    },
    registry:{promptSuggestionRoute:async()=>verifiedRoute,promptSuggestionSnapshot:()=>makeSnapshot()},
    sdk:{generate({signal}){
      if (++calls === 2) bothStarted.resolve();
      if (calls > 2) return {ok:true,stopReason:'stop',text:'Try again?'};
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({ok:false,code:'cancelled'}),{once:true}));
    }},
  });
  const client = new AbortController();
  const requests = ['one','two'].map(conversationId=>service({...owner,conversationId},4,{signal:client.signal}));
  try {
    await bothStarted.promise;
    client.abort();
    for (const result of await Promise.all(requests)) assert.equal(result.reason,'cancelled');
    await wait(0);
    released = true;
    assert.equal(reads,2);
    assert.equal(workspaces,2);
    assert.equal((await service(owner,4)).suggestion,'Try again?');
  } finally { delayed.resolve(); }
});

test('deduped windows retain other readers on cancellation, but final reader or timeout aborts SDK', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  let hits = 0, sdkSignal, complete;
  const build = timeoutMs => createRuntimePromptSuggestion({
    settings, readPromptCredentialGeneration, registry:{ promptSuggestionRoute:async()=>verifiedRoute, promptSuggestionSnapshot:()=>makeSnapshot() }, validateWorkspace:async()=>{},
    sdk:{ generate({signal}){ hits++; sdkSignal=signal;
      return new Promise(resolve=>{complete=resolve; signal.addEventListener('abort',()=>resolve({ok:false,code:'cancelled'}),{once:true});}); } },
    now:()=>now, timeoutMs,
  });
  const first = new AbortController(), second = new AbortController(), multi = build(2000);
  const p = multi(owner,4,{signal:first.signal}), q = multi(owner,4,{signal:second.signal});
  await wait(10); assert.equal(hits,1);
  first.abort(); assert.equal((await p).suggestion,null); assert.equal(sdkSignal.aborted,false);
  complete({ok:true,text:'Use a second test fixture.',stopReason:'stop'});
  assert.equal((await q).suggestion,'Use a second test fixture.');
  assert.equal((await multi(owner,4)).suggestion,null); assert.equal(hits,1); // in-flight readers share one result; no post-completion replay
  const third=new AbortController(), one=build(2000);
  const pending=one(owner,4,{signal:third.signal});
  await wait(10); third.abort(); assert.equal((await pending).suggestion,null); assert.equal(sdkSignal.aborted,true);
  const timeout=build(10);
  assert.deepEqual(await timeout(owner,4),{ok:true,suggestion:null,reason:'timeout'}); assert.equal(sdkSignal.aborted,true);
});

test('eligibility follows the actual model-generation and Runtime event projection contract', async () => {
  const [{ createModelGeneration }, { executionSubmission }, { projectRuntimeEvent }, { predictionContext }] = await Promise.all([
    import('../server/model-generation.js'),import('../server/execution-timeline.js'),
    import('../server/session-runtime.js'),import('../server/runtime-prompt-suggestion.js'),
  ]);
  const tracker = createModelGeneration(), prompt = {id:'real-turn',type:'prompt',message:asked};
  tracker.noteCommandAccepted(prompt);
  const projection = [
    executionSubmission(prompt),
    {type:'response',command:'prompt',id:prompt.id,success:true,data:{disposition:'started'}},
    {type:'agent_start'},
    {type:'message_start',message:{role:'user',content:[{type:'text',text:asked}]}},
    {type:'message_end',message:{role:'assistant',provider:'tested',model:'tested/model',stopReason:'stop',content:[{type:'text',text:reply}]}},
    {type:'agent_settled',aborted:false},
  ].map((event,i)=>frame(i+1,projectRuntimeEvent(tracker.observe(event))));
  const state = makeSnapshot();
  state.events = projection;
  assert.equal(predictionContext(state,projection.length,now)?.modelId,'tested/model');
  const foreign = structuredClone(state);
  foreign.events.at(-1).event.generationResult.requestId='other-turn';
  assert.equal(predictionContext(foreign,projection.length,now),null);
});

test('only the live route for the exact model can reach SDK; no provider metadata reaches the renderer', async () => {
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  let hits = 0, route = null, phases = makeSnapshot();
  const build = () => createRuntimePromptSuggestion({
    settings, readPromptCredentialGeneration, registry:{ promptSuggestionRoute:async()=>route,promptSuggestionSnapshot:()=>phases }, validateWorkspace:async()=>{},
    sdk:{ generate(args) {
      hits++; assert.deepEqual(args.modelRoute,{api:verifiedRoute.api,baseUrl:verifiedRoute.baseUrl}); assert.equal(args.profileStamp,'files-1');
      assert.equal(args.providerId,verifiedRoute.providerId);
      return {ok:true,text:'Add one more example.',stopReason:'stop'};
    } }, now:()=>now,
  });
  for (const mismatch of [null,{...verifiedRoute,modelId:'not-this-model'}, {...verifiedRoute,baseUrl:'https://account:secret@foo.invalid'}]) {
    route=mismatch;
    assert.equal((await build()(owner,4)).suggestion,null);
  }
  assert.equal(hits,0); route=verifiedRoute;
  const approved=await build()(owner,4);
  assert.deepEqual(approved,{ok:true,suggestion:'Add one more example.'});
  assert.equal(hits,1);
  phases.events.push(frame(5,{type:'response',command:'set_model',success:true}));
  assert.equal((await build()(owner,4)).suggestion,null);
  assert.equal(hits,1);
});

test('real local settings and Runtime HTTP routes enforce default denial, version, owner and revocation', async t => {
  const { createServer } = require('node:http');
  const { once } = require('node:events');
  const { mkdtempSync, rmSync } = require('node:fs');
  const directory = mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'pi-prompt-consent-'));
  const { createAuth } = await import('../server/auth.js');
  const { createRouter } = await import('../server/router.js');
  const { createRuntimeRoutes } = await import('../server/runtime-routes.js');
  const { createPromptSuggestionSettings } = await import('../server/prompt-suggestion-settings.js');
  const { createRuntimePromptSuggestion } = await import('../server/runtime-prompt-suggestion.js');
  const broadcasts = [];
  const authority = createPromptSuggestionSettings({ dataDir:directory, now:()=>now-1, publish: event => broadcasts.push(event) });
  let preflight, routeReads = 0, calls = 0, recalls = 0, router, markStarted, sdkSignal, snapshot = makeSnapshot();
  const reached = new Promise(resolve => { markStarted = resolve; });
  const registry = {
    promptSuggestionSnapshot(expected) { assert.deepEqual(expected,owner); return snapshot; },
    async promptSuggestionRoute(expected) { assert.deepEqual(expected,owner); routeReads++; return preflight ? await preflight : verifiedRoute; },
  };
  const validateWorkspace = async expected => assert.deepEqual(expected, owner);
  const suggestPrompt = createRuntimePromptSuggestion({
    settings:authority, readPromptCredentialGeneration, registry, validateWorkspace, now:()=>now,
    sdk:{ generate({signal}) {
      calls++; sdkSignal = signal;
      return new Promise(resolve => {
        signal.addEventListener('abort', () => { recalls++; resolve({ok:false}); }, {once:true});
        markStarted();
      });
    } },
  });
  const server = createServer((req,res) => { Promise.resolve(router(req,res)).catch(() => res.writeHead(500).end()); });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(directory,{recursive:true,force:true}); });
  const port = server.address().port;
  router = createRouter({ auth:createAuth({token:'synthetic-fixture-token',port}), promptSuggestionSettings:authority,
    runtimeSessions:createRuntimeRoutes({registry,validateWorkspace,suggestPrompt}) });
  const url = 'http://127.0.0.1:'+port;
  async function call(path, method='GET', body, changed={}) {
    const r = await fetch(url+path,{method,headers:{'content-type':'application/json','x-pi-gui-token':'synthetic-fixture-token',...changed},
      body:body === undefined ? undefined : JSON.stringify(body)});
    return [r.status,await r.json()];
  }
  const preferences='/api/prompt-suggestions/settings', route='/api/runtime-sessions';
  const suggest = (cursor=4, target=owner) => call(route,'POST',{action:'prompt-suggestion',owner:target,cursor});
  const update = (state, enabled, changed={}) => call(preferences,'PUT',{instance:state.instance,revision:state.revision,enabled,...changed});
  const empty = reason => [200, {ok:true,suggestion:null,reason}];
  const [status,initial] = await call(preferences);
  assert.equal(status,200); assert.equal(initial.enabled,false); assert.equal(initial.revision,0);
  assert.deepEqual(await suggest(),empty('not_enabled')); assert.equal(routeReads,0); assert.equal(calls,0);
  assert.equal((await call(preferences,'PUT',{instance:initial.instance,revision:0,enabled:true},{origin:'https://unrelated.invalid'}))[0],403);
  assert.equal((await call(preferences,'PUT',{instance:initial.instance,revision:0,enabled:true},{'x-pi-gui-token':'incorrect'}))[0],401);
  assert.equal((await update(initial,true,{owner}))[0],400);
  assert.equal((await update(initial,true,{instance:'another-app-instance'}))[0],409);
  const [accepted,on] = await update(initial,true);
  assert.equal(accepted,200); assert.equal(on.enabled,true); assert.equal(on.revision,1);
  assert.equal((await update(initial,false))[0],409);
  assert.equal(createPromptSuggestionSettings({dataDir:directory}).get().enabled,true);
  assert.deepEqual(await suggest(4,{...owner,runtimeGeneration:'retired'}),empty('session_unavailable'));
  assert.equal(routeReads,0); assert.equal(calls,0);

  const original = snapshot;
  snapshot = {...original,events:original.events.map(e=>({...e, execution:{...e.execution, observedAt:now-1}}))};
  assert.deepEqual(await suggest(),empty('stale'));
  assert.equal(routeReads,0,'server must reject a terminal that did not postdate consent');
  snapshot = original;
  let release;
  preflight=new Promise(resolve=>{release=resolve;});
  const first=suggest();
  for (let i=0; routeReads===0 && i<100; i++) await wait(5);
  assert.equal(routeReads,1);
  const [,off]=await update(on,false);
  release(verifiedRoute); preflight=null;
  assert.deepEqual(await first,empty('stale')); assert.equal(calls,0);
  const [,enabledAgain]=await update(off,true);
  assert.deepEqual(await suggest(),empty('duplicate')); assert.equal(calls,0); // same cursor cannot retry even with a new consent grant
  snapshot={...snapshot,events:snapshot.events.map(e=>({...e,eventSequence:e.eventSequence+4}))};
  const second=suggest(8);
  await Promise.race([reached,wait(1000).then(()=>assert.fail('never reached the synthetic SDK'))]);
  assert.equal(sdkSignal.aborted,false);
  const [,finalOff]=await update(enabledAgain,false);
  assert.deepEqual(await second,empty('stale')); assert.equal(calls,1); assert.equal(recalls,1);
  assert.equal(finalOff.enabled,false); assert.equal(createPromptSuggestionSettings({dataDir:directory}).get().enabled,false);
  assert.deepEqual(broadcasts.map(x => [x.type,x.revision,x.enabled]),[true,false,true,false].map((v,i)=>['prompt_suggestion_settings',i+1,v]));
  assert.deepEqual(await suggest(8),empty('not_enabled')); assert.equal(calls,1);
});

test('credential generation must match at admission and is revoked in flight without retry', async () => {
  const { createRuntimePromptSuggestion }=await import('../server/runtime-prompt-suggestion.js');
  let calls=0, witnessed = null, signal, markStarted;
  const began = new Promise(resolve => { markStarted=resolve; });
  const options={
    settings, readPromptCredentialGeneration:async()=>witnessed,
    registry:{promptSuggestionRoute:async()=>verifiedRoute,promptSuggestionSnapshot:()=>makeSnapshot()},
    validateWorkspace:async()=>{}, now:()=>now, timeoutMs:2000,
    sdk:{generate(value){ calls++; signal=value.signal; markStarted();
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({ok:true,text:'do not surface',stopReason:'stop'}),{once:true}));
    }},
  };
  const empty={ok:true,suggestion:null,reason:'profile_unverified'};
  assert.deepEqual(await createRuntimePromptSuggestion(options)(owner,4),empty); assert.equal(calls,0);
  witnessed={native:'replaced-account-same-endpoint',stamp:verifiedRoute.stamp};
  assert.deepEqual(await createRuntimePromptSuggestion(options)(owner,4),empty); assert.equal(calls,0);
  witnessed=await readPromptCredentialGeneration();
  const service=createRuntimePromptSuggestion(options);
  const request=service(owner,4);
  await began;
  assert.equal(signal.aborted,false);
  witnessed={...witnessed,stamp:'replaced-file-same-provider'};
  assert.deepEqual(await request,empty); assert.equal(signal.aborted,true);
  witnessed=await readPromptCredentialGeneration();
  assert.deepEqual(await service(owner,4),{ok:true,suggestion:null,reason:'duplicate'});
  assert.equal(calls,1);
});
