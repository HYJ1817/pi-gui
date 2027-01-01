const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TINY_PNG_BASE64 } = require('./fixtures/attachment-files.cjs');
let pass=0,fail=0;
async function check(name,fn){try{await fn();pass++;console.log('  ok '+name);}catch(e){fail++;console.error(' FAIL '+name+': '+e.message);}}
const A={providerId:'a',modelId:'m'},B={providerId:'b',modelId:'m'},C={providerId:'c',modelId:'other/x'};
async function main(){
  let pure;
  await check('P28 pure module exposes fallback contracts',async()=>{pure=await import('../lib/model-fallback.js');assert.equal(typeof pure.normalizeFallbackConfig,'function');});
  if(pure){
    const {normalizeFallbackConfig:n,classifyGenerationError:classify,nextFallbackCandidate:next,createFallbackRuntime:create}=pure;
    await check('default disabled',()=>assert.deepEqual(n(),{enabled:false,chain:[]}));
    await check('native model-configuration failures give a fixed actionable diagnostic without automatic replay', async () => {
      const { generationFailureText } = await import('../public/runtime-feedback.js');
      const message = 'Invalid models.json schema:\n  - /providers/PRIVATE/apiKey: must NOT have fewer than 1 characters\n\nFile: PRIVATE_PATH';
      const result = classify({ message, source: 'pi-prompt-preflight' });
      assert.equal(result.class, 'model_config_invalid');
      assert.equal(result.retryable, false);
      const text = generationFailureText({ ...result, preflight: true });
      assert.match(text, /models.json/);
      assert.match(text, /apiKey/);
      assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
      assert.equal(text.includes('PRIVATE'), false);
      assert.equal(classify({ message, source: 'tool' }).class, 'unknown');
      const native = 'No model selected.\n\nUse /login to log into a provider via OAuth or API key. See:\n  PRIVATE_PATH';
      const missing = classify({ message: native, source: 'pi-prompt-preflight' });
      assert.equal(missing.class, 'model_not_selected');
      assert.equal(missing.retryable, false);
      assert.match(generationFailureText({ ...missing, preflight: true }), /apiKey/);
      assert.equal(JSON.stringify(missing).includes('PRIVATE'), false);
    });
    await check('identity/order/slash preserved without credentials',()=>{const cfg=n({enabled:true,chain:[{...B,apiKey:'SECRET'},C]},A);assert.deepEqual(cfg,{enabled:true,chain:[B,C]});assert.ok(!JSON.stringify(cfg).includes('SECRET'));});
    await check('duplicate and primary excluded',()=>assert.deepEqual(n({enabled:true,chain:[A,B,B,C]},A).chain,[B,C]));
    await check('enabled empty chain downgraded',()=>assert.equal(n({enabled:true,chain:[A]},A).enabled,false));
    const cases=[
      ['429 {"error":{"code":"rate_limit_exceeded"}}','rate_limited',true],
      ['429 {"error":{"code":"insufficient_quota"}}','quota_exhausted',true],
      ['402: {"message":"Insufficient Balance"}','quota_exhausted',true],
      ['503 service unavailable','provider_unavailable',true],
      ['500 status code (no body)','retryable_provider_error',true],
      ['Connection error.','provider_unavailable',true],
      ['Request timed out.','provider_unavailable',true],
      ['UND_ERR_SOCKET','transport_interrupted',false],
      ['terminated','transport_interrupted',false],
      ['TypeError: terminated','transport_interrupted',false],
      ['{"code":"UND_ERR_SOCKET","message":"SECRET"}','transport_interrupted',false],
      ['worker terminated by user','unknown',false],
      ['tool mentioned UND_ERR_SOCKET','unknown',false],
      ['404 {"error":{"code":"model_not_found"}}','model_unavailable',true],
      ['401 {"error":{"code":"insufficient_quota"}}','auth_error',false],
      ['403 forbidden','auth_error',false],
      ['400 {"error":{"code":"context_length_exceeded"}}','context_overflow',false],
      ['400 invalid parameters','request_incompatible',false],
      ['400 image unsupported','request_incompatible',false],
      ['404 page missing','unknown',false],
      ['a tool failed with 429','unknown',false],
      ['network somehow maybe bad','unknown',false],
    ];
    for(const [message,cls,retryable] of cases) await check('classification '+message,()=>{const e=classify({message,source:'pi-assistant'});assert.equal(e.class,cls);assert.equal(e.retryable,retryable);assert.ok(!e.reason.includes(message));});
    await check('content blocking requires trusted structured HTTP 400 evidence and never retries',async()=>{
      const {projectRuntimeEvent}=await import('../server/session-runtime.js');
      const {generationFailureText}=await import('../public/runtime-feedback.js');
      for(const [source,message] of [
        ['pi-assistant','400 {"error":{"code":"content_blocked","type":"invalid_request_error","message":"PRIVATE"}}'],
        ['pi-prompt-preflight','OpenAI API error (400): {"error":{"code":"other","type":"content-blocked"}}'],
        ['pi-assistant','400: {"code":"content_policy_violation"}'],
        ['pi-assistant','400 {"error":{"type":"content_filter"}}'],
      ]) {
        const failure=classify({message,source});
        const projected=projectRuntimeEvent({type:'agent_settled',generationResult:{requestId:'r',outcome:'failed',failure}}).generationResult.failure;
        assert.equal(projected.class,'content_blocked');
        assert.equal(projected.retryable,false);
        assert.equal(pure.safeFallbackFailure({...projected,retryable:true}).retryable,false);
        assert.match(projected.reason,/内容.*拦截/);
        assert.match(generationFailureText(projected),/内容.*拦截.*HTTP 400.*调整/);
        assert.doesNotMatch(JSON.stringify(projected)+generationFailureText(projected),/PRIVATE|不兼容|输入类型/);
        assert.equal(classify({message,source:'tool'}).class,'unknown');
        assert.equal(classify({message,source,stopReason:'aborted'}).class,'user_cancelled');
      }
      for(const body of ['content-blocked','{"message":"content_blocked"}','{"code":["content_blocked"]}',
        '{"error":{"message":"content_blocked","code":"other"}}','{"type":"content_blocked_suffix"}']) {
        assert.equal(classify({message:'400 '+body,source:'pi-assistant'}).class,'request_incompatible');
      }
      assert.equal(classify({message:'403 {"code":"content_blocked"}',source:'pi-assistant'}).class,'auth_error');
    });
    await check('transport evidence stays bounded, private and subordinate to abort/HTTP authority',()=>{
      const raw='{"code":"UND_ERR_SOCKET","message":"SECRET"}';
      assert.equal(classify({message:'terminated',source:'tool'}).class,'unknown');
      assert.equal(classify({message:'terminated',source:'pi-assistant',stopReason:'aborted'}).class,'user_cancelled');
      assert.equal(classify({message:'403 '+raw,source:'pi-assistant'}).class,'auth_error');
      assert.ok(!JSON.stringify(classify({message:raw,source:'pi-assistant'})).includes('SECRET'));
      assert.equal(pure.safeFallbackFailure({class:'transport_interrupted',retryable:true}).retryable,false);
    });
    await check('fixed connection details survive projection without widening retry or exposing arbitrary values',async()=>{
      const {projectRuntimeEvent}=await import('../server/session-runtime.js');
      const project=failure=>projectRuntimeEvent({type:'agent_settled',generationResult:{requestId:'r',outcome:'failed',failure}}).generationResult.failure;
      for(const [raw,detail] of [['Connection error.','connection_failed'],['Request timed out.','request_timeout'],
        ['fetch failed','connection_failed'],['Provider finish_reason: network_error','provider_network_error']]){
        const value=project(classify({message:raw,source:'pi-assistant'}));
        assert.equal(value.class,'provider_unavailable');assert.equal(value.retryable,true);assert.equal(value.detail,detail);
        assert.equal(project(classify({message:raw+' RAW_BODY',source:'pi-assistant'})).detail,undefined);
      }
      const old={class:'provider_unavailable',source:'pi-assistant',retryable:false};
      for(const value of [old,{...old,detail:'RAW_BODY'},{...old,detail:['request_timeout']},
        {...old,detail:'request_timeout',statusCode:503},{...old,detail:'request_timeout',source:'tool'},
        {...old,detail:'request_timeout',class:'unknown'}]){
        const safe=project(value);assert.equal(safe.detail,undefined);assert.equal(safe.retryable,false);
        assert.doesNotMatch(JSON.stringify(safe),/RAW_BODY/);
      }
    });
    await check('aborted forbidden',()=>assert.equal(classify({stopReason:'aborted',source:'pi-assistant'}).class,'user_cancelled'));
    await check('non-generation source cannot retry',()=>assert.equal(classify({message:'429 too many requests',source:'tool'}).retryable,false));
    await check('history strips raw error body',()=>assert.ok(!JSON.stringify(classify({message:'503 {"Authorization":"SECRET"}',source:'pi-assistant'})).includes('SECRET')));
    await check('image false skipped unknown allowed and no cross-provider capability',()=>{const r=next({chain:[B,C],attemptedModels:[A],models:[{...B,input:['text']},C],requirements:{textInput:true,imageInput:true}});assert.deepEqual(r.candidate,C);assert.ok(r.unconfirmed.includes('imageInput'));assert.equal(r.skipped[0].reason,'imageInput-unsupported');});
    await check('text false filtered but tools false not hard constraint',()=>{const r=next({chain:[B,C],models:[{...B,input:['image']},{...C,capabilities:{toolCalling:false}}],requirements:{textInput:true}});assert.deepEqual(r.candidate,C);});
    await check('missing models skipped',()=>assert.equal(next({chain:[B],models:[]}).candidate,null));
    await check('runtime records each candidate once no loop',()=>{const rt=create({generation:1,originalModel:A});rt.attempt(B,classify({message:'429 x',source:'pi-assistant'}),[],1);assert.equal(rt.attempt(B,{},[],2),false);rt.attempt(C,classify({message:'503 x',source:'pi-assistant'}),[],3);rt.finish('exhausted');const s=rt.snapshot();assert.deepEqual(s.attemptedModels,[A,B,C]);assert.equal(s.exhausted,true);assert.equal(s.active,false);assert.ok(!JSON.stringify(s).includes('message'));});
    await check('capability transition allowlists reason and discards previous error and private payload',()=>{
      const rt=create({generation:1,originalModel:B});
      rt.attempt(C,{transitionType:'capability_mismatch',capability:'imageInput',class:'rate_limited',statusCode:429,reason:'SECRET',message:'SECRET',images:['SECRET'],credential:'SECRET'});
      const h=rt.snapshot().history[0];assert.equal(h.transitionType,'capability_mismatch');assert.equal(h.capability,'imageInput');
      assert.equal(h.errorClass,null);assert.equal(h.statusCode,null);assert.equal(h.source,'pi-model-state');
      assert.ok(!JSON.stringify(h).includes('SECRET'));assert.equal(h.reason,pure.safeFallbackTransition({transitionType:'capability_mismatch',capability:'imageInput'}).reason);
      assert.equal(pure.safeFallbackTransition({transitionType:'capability_mismatch',capability:'unknown'}).transitionType,'generation_failure');
    });
  }
  await backendChecks();
  await check('project v1 reads disabled fallback without rewriting disk',async()=>{
    const {normalizeConfig,CONFIG_VERSION}=await import('../server/project-config.js');
    assert.equal(CONFIG_VERSION,2);const r=normalizeConfig({version:1,instructions:'keep'});
    assert.deepEqual(r.config.fallback,{enabled:false,chain:[]});assert.equal(r.config.instructions,'keep');
    const s=normalizeConfig({version:2,model:{provider:'a',id:'m'},fallback:{enabled:true,chain:[A,B,B],token:'SECRET'}}).config;
    assert.deepEqual(s.fallback.chain,[B]);assert.ok(!JSON.stringify(s).includes('SECRET'));
  });
  await uiChecks();
  console.log(`\nModel fallback: ${pass}/${pass+fail} 通过`);process.exitCode=fail?1:0;
}
async function backendChecks(){
  let create;
  await check('generation owner module available',async()=>{({createModelGeneration:create}=await import('../server/model-generation.js'));assert.equal(typeof create,'function');});
  if(!create)return;
  const start=()=>{const o=create();o.noteCommandAccepted({type:'prompt',id:'owned'});o.observe({type:'response',command:'prompt',id:'owned',success:true,data:{disposition:'started'}});return o;};
  await check('interactive approval carries only an observed current host prompt ID',async()=>{
    const { projectRuntimeEvent } = await import('../server/session-runtime.js');
    const approval={type:'extension_ui_request',id:'approval',method:'confirm',title:'confirm'};
    const o=start();
    assert.equal(projectRuntimeEvent(o.observe(approval)).generationRequestId,undefined);
    o.observe({type:'agent_start'});
    assert.equal(projectRuntimeEvent(o.observe(approval)).generationRequestId,'owned');
    assert.equal(projectRuntimeEvent(o.observe({...approval,method:'notify'})).generationRequestId,undefined);
    assert.equal(o.observe({type:'agent_settled'}).generationRequestId,'owned');
    assert.equal(projectRuntimeEvent(o.observe(approval)).generationRequestId,undefined);
    for(const type of ['steer','abort','switch_session']){
      const cut=start();cut.observe({type:'agent_start'});cut.noteCommandAccepted({type});
      assert.equal(projectRuntimeEvent(cut.observe(approval)).generationRequestId,undefined);
    }
    const cut=start();cut.observe({type:'agent_start'});cut.revokeReplay();
    assert.equal(projectRuntimeEvent(cut.observe(approval)).generationRequestId,undefined);
  });
  await check('only settled current owned generation yields safe failure',()=>{const o=start();const end=o.observe({type:'message_end',message:{role:'assistant',content:[],stopReason:'error',errorMessage:'429 {"apiKey":"SECRET"}'}});assert.ok(!JSON.stringify(end).includes('SECRET'));assert.equal(o.observe({type:'agent_end',messages:[]}).generationResult,undefined);const done=o.observe({type:'agent_settled'}).generationResult;assert.equal(done.requestId,'owned');assert.equal(done.failure.class,'rate_limited');assert.equal(done.hasVisibleOutput,false);});
  await check('visible text / thinking / tool activity blocks replay',()=>{for(const event of [{type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'part'}},{type:'message_start',message:{role:'assistant',content:[{type:'thinking',thinking:'private'}]}},{type:'tool_execution_start'}]){const o=start();o.observe(event);o.observe({type:'message_end',message:{role:'assistant',content:[],stopReason:'error',errorMessage:'503 x'}});assert.equal(o.observe({type:'agent_settled'}).generationResult.hasVisibleOutput,true);}});
  await check('whitespace in partials and deltas is not a successful reply, but still blocks replay after failure',()=>{
    for(const stopReason of ['stop','error']) {
      const o=start();
      const partial={role:'assistant',content:[{type:'text',text:' \t\n\u3000'}]};
      const update={type:'message_update',message:partial,assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:'\n\u3000',partial}};
      const original=structuredClone(update);
      const projected=o.observe(update);
      assert.deepEqual(projected.message,original.message);
      assert.deepEqual(projected.assistantMessageEvent,original.assistantMessageEvent);
      o.observe({type:'message_end',message:{role:'assistant',content:[],stopReason,...(stopReason==='error'?{errorMessage:'503 x'}:{})}});
      const result=o.observe({type:'agent_settled',aborted:false}).generationResult;
      assert.equal(result.hasVisibleOutput,stopReason==='error');
      if(stopReason==='error')assert.equal(result.failure.retryable,true);
      assert.throws(()=>o.guardCommand({type:'prompt',__fallbackOwner:'owned'}),{code:'stale_runtime'});
    }
  });
  await check('earlier text, thinking and tools survive a blank final snapshot',()=>{
    for(const update of [
      {type:'text_delta',delta:'  partial\n'},
      {type:'text_delta',delta:' ',partial:{role:'assistant',content:'  partial\n'}},
      {type:'thinking_delta',delta:'reason'}, {type:'toolcall_start',contentIndex:0},
    ]) {
      const o=start();
      o.observe({type:'message_update',assistantMessageEvent:update});
      o.observe({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'\u3000'}],stopReason:'stop'}});
      assert.equal(o.observe({type:'agent_settled',aborted:false}).generationResult.hasVisibleOutput,true);
    }
  });
  await check('transport interruption settles once without replay authority, with or without a prior tool',()=>{
    for(const channel of ['assistant','tool','preflight','retry-end']) {
      const o=channel==='preflight'?create():start();
      if(channel==='preflight')o.noteCommandAccepted({type:'prompt',id:'owned'});
      if(channel==='tool')o.observe({type:'tool_execution_start'});
      const first=channel==='preflight'
        ? o.observe({type:'response',command:'prompt',id:'owned',success:false,error:'UND_ERR_SOCKET'})
        : channel==='retry-end'
          ? o.observe({type:'auto_retry_end',success:false,finalError:'terminated'})
          : o.observe({type:'message_end',message:{role:'assistant',content:[],stopReason:'error',errorMessage:'terminated'}});
      if(channel!=='preflight')assert.equal(first.generationResult,undefined);
      const result=first.generationResult||o.observe({type:'agent_settled'}).generationResult;
      assert.equal(result.outcome,'failed');assert.equal(result.failure.class,'transport_interrupted');
      assert.equal(result.hasVisibleOutput,channel==='tool');assert.equal(result.failure.retryable,false);
      assert.throws(()=>o.guardCommand({type:'prompt',__fallbackOwner:'owned'}),{code:'stale_runtime'});
      assert.equal(o.observe({type:'agent_settled'}).generationResult,undefined);
    }
  });
  await check('native retry success replaces earlier failure',()=>{const o=start();o.observe({type:'message_end',message:{role:'assistant',content:[],stopReason:'error',errorMessage:'429 x'}});o.observe({type:'auto_retry_start',errorMessage:'429 SECRET'});o.observe({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'ok'}],stopReason:'stop'}});assert.equal(o.observe({type:'agent_settled'}).generationResult.outcome,'success');});
  await check('queued/handled never own fallback generation',()=>{for(const disposition of ['queued','handled']){const o=create();o.noteCommandAccepted({type:'prompt',id:'owned'});o.observe({type:'response',command:'prompt',id:'owned',success:true,data:{disposition}});assert.equal(o.observe({type:'agent_settled'}).generationResult,undefined);}});
  await check('all unsafe generation error channels removed',()=>{const o=start();for(const event of [{type:'auto_retry_start',errorMessage:'SECRET'},{type:'auto_retry_end',finalError:'SECRET'},{type:'message_update',message:{role:'assistant',errorMessage:'SECRET'},assistantMessageEvent:{type:'error',error:{role:'assistant',errorMessage:'SECRET'},partial:{role:'assistant',errorMessage:'SECRET'}}},{type:'agent_end',messages:[{role:'assistant',errorMessage:'SECRET'}]}])assert.ok(!JSON.stringify(o.observe(event)).includes('SECRET'));});
  await check('tree history strips nested Provider errors without touching user content',()=>{const o=create();const event={type:'response',command:'get_tree',success:true,data:{tree:[{entry:{type:'message',message:{role:'assistant',stopReason:'error',errorMessage:'503 SECRET'}},children:[{entry:{type:'message',message:{role:'user',content:'keep'}},children:[]}]}]}};const out=o.observe(event);assert.ok(!JSON.stringify(out).includes('SECRET'));assert.equal(out.data.tree[0].children[0].entry.message.content,'keep');});
  await check('deep Pi tree safely normalizes without recursive stack overflow',()=>{const root={entry:{message:{role:'assistant',errorMessage:'503 SECRET'}},children:[]};let n=root;for(let i=0;i<12000;i++){const child={entry:{message:{role:'assistant',errorMessage:'503 SECRET'}},children:[]};n.children.push(child);n=child;}const out=create().observe({type:'response',command:'get_tree',success:true,data:{tree:[root]}});let count=0;for(let p=out.data.tree[0];p;p=p.children[0]){assert.ok(!p.entry.message.errorMessage.includes('SECRET'));count++;}assert.equal(count,12001);});
  for(const type of ['steer','follow_up','abort','new_session','fork','clone','set_model'])await check(type+' cancels generation ownership',()=>{const o=start();o.noteCommandAccepted({type});assert.equal(o.observe({type:'agent_settled'}).generationResult,undefined);});
  await check('bridge reset cancels ownership',()=>{const o=start();o.observe({type:'bridge_status',state:'restarting'});assert.equal(o.observe({type:'agent_settled'}).generationResult,undefined);});
  await check('backend owner token refuses late automatic commands after manual override',()=>{const o=start();o.observe({type:'agent_settled'});o.guardCommand({type:'set_model',__fallbackOwner:'owned'});o.noteCommandAccepted({type:'set_model'});assert.throws(()=>o.guardCommand({type:'prompt',__fallbackOwner:'owned'}));});
  await check('revoking fallback on Stop preserves terminal attribution but denies replay',()=>{
    const o=start(); o.revokeReplay();
    const done=o.observe({type:'agent_settled'}).generationResult;
    assert.equal(done.requestId,'owned');
    assert.throws(()=>o.guardCommand({type:'set_model',__fallbackOwner:'owned'}), {code:'stale_runtime'});
  });
  await check('revoking a completed turn invalidates both replay command types',()=>{
    const o=start(); o.observe({type:'agent_settled'});
    o.guardCommand({type:'set_model',__fallbackOwner:'owned'});
    o.revokeReplay();
    for(const type of ['set_model','prompt']) {
      assert.throws(()=>o.guardCommand({type,__fallbackOwner:'owned'}), {code:'stale_runtime'});
    }
  });
  await check('new unowned agent invalidates backend replay token',()=>{const o=start();o.observe({type:'agent_settled'});o.observe({type:'agent_start'});o.observe({type:'agent_settled'});assert.throws(()=>o.guardCommand({type:'prompt',__fallbackOwner:'owned'}));});
  await check('unowned error never acquires fallback ownership',()=>{const o=create();o.observe({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'429 x'}});assert.equal(o.observe({type:'agent_settled'}).generationResult,undefined);});
}
main().catch(e=>{console.error(e);process.exitCode=1;});

async function uiChecks(){
  const {JSDOM}=require('jsdom'),{bundle}=require('./esm-bundle.cjs');
  const pub=path.resolve(__dirname,'../public');
  const dom=new JSDOM(fs.readFileSync(path.join(pub,'index.html'),'utf8'),{url:'http://localhost:7788',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];let emit,eventSource,holdProjectConfig=false,releaseProjectConfig=null;
  w.matchMedia=()=>({matches:false,addEventListener(){}});w.ResizeObserver=class{observe(){}};w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.EventSource=class{constructor(){eventSource=this;emit=e=>this.onmessage?.({data:JSON.stringify(e)});}close(){}};
  let cfg={fallback:{enabled:true,chain:[B,C]}};
  w.fetch=async(url,opts={})=>{if(url==='/api/provider-management')return{status:422,json:async()=>({ok:false,code:'unsupported'})};if(url==='/api/command'){
      const command=JSON.parse(opts.body);
      calls.push(command);
      if (!w.S.fallbackActive && ['steer','prompt'].includes(command.type)) queueMicrotask(()=>emit({type:'response',
        command:command.type,bridgeRun:1,id:command.id,success:true,data:{disposition:command.type==='steer'?'queued':'started'}}));
    }
    if(url==='/api/project-config'&&holdProjectConfig)return new Promise(resolve=>{releaseProjectConfig=()=>resolve({ok:true,json:async()=>({ok:true,hasProject:true,cwd:'fixture',config:cfg,defaults:{},thinkingLevels:[]})});});
    return {ok:true,json:async()=>url==='/api/project-config'?{ok:true,hasProject:true,cwd:'fixture',config:cfg,defaults:{},thinkingLevels:[]}:({ok:true,items:[],sessions:[]})};};
  w.eval(bundle(path.join(pub,'app.js')).code);await new Promise(r=>setTimeout(r,30));
  const tick=()=>new Promise(r=>setTimeout(r,5));
  const reset=()=>{w.cancelFallback?.('test');w.S.hasProject=true;w.S.switching=false;w.S.bridgeState='ready';w.S.bridgeRun=1;w.S.cwd='fixture';w.S.streaming=false;w.S.modelSwitchPending=false;
    w.S.transportOnline=true;w.S.transportRecovering=false;w.onModels({models:[A,B,C]});w.applyState({model:A,sessionId:'session',thinkingLevel:'off'});w.onThinkingLevels({levels:[]});calls.length=0;w.el.input.value='original';w.S.attachments=[];cfg={fallback:{enabled:true,chain:[B,C]}};};
  const begin=async()=>{reset();await w.submit();await tick();return calls.find(c=>c.type==='prompt');};
  const failed=async(id,cls='rate_limited',visible=false)=>{emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:id,outcome:'failed',hasVisibleOutput:visible,failure:{class:cls,retryable:['rate_limited','provider_unavailable'].includes(cls),source:'pi-assistant',statusCode:429}}});await tick();};
  const confirm=async(model)=>{const set=calls.filter(c=>c.type==='set_model').at(-1);w.onResponse({command:'set_model',id:set.id,success:true,data:{provider:model.providerId,id:model.modelId}});
    const st=calls.filter(c=>c.type==='get_state'&&c.id).at(-1),lv=calls.filter(c=>c.type==='get_available_thinking_levels').at(-1);
    w.onResponse({command:'get_state',id:st.id,success:true,data:{model,sessionId:'session',thinkingLevel:'off'}});
    w.onResponse({command:'get_available_thinking_levels',id:lv.id,success:true,data:{levels:[]}});await tick();};
  await check('one immediate flight per local submission, never for fallback retries, blocked sends or reduced motion', async () => {
    const matchMedia = w.matchMedia, plane = w.el.btnSend.querySelector('[data-icon="paperPlane"]');
    assert.ok(plane); let flights = 0;
    w.matchMedia = q => ({matches:q.includes('no-preference'),addEventListener(){}});
    plane.getAnimations = () => []; plane.animate = (_, options) => { assert.equal(options.id, 'composer-send-flight'); flights++; };
    try {
      reset(); const starting = w.submit();
      assert.equal(flights, 1, 'the click flies synchronously, even before fallback configuration returns');
      await w.submit(); await starting;
      const cmd = calls.find(c => c.type === 'prompt');
      assert.equal(calls.filter(c => c.type === 'prompt').length, 1); assert.equal(flights, 1); assert.equal(w.el.input.value, 'original');
      await failed(cmd.id); await confirm(B); assert.equal(flights, 1);
      reset(); w.S.streaming = true; await w.submit(); assert.equal(flights, 2); assert.equal(calls.at(-1).type, 'steer');
      reset(); w.S.stopping = true; await w.submit(); w.S.stopping = false; assert.equal(flights, 2);
      w.matchMedia = () => ({matches:false,addEventListener(){}}); reset(); await w.submit(); assert.equal(flights, 2);
    } finally { w.matchMedia = matchMedia; delete plane.animate; delete plane.getAnimations; }
  });
  await check('fallback coordinator wired into submit',async()=>{const cmd=await begin();assert.equal(w.S.fallbackActive,true);assert.ok(cmd.id);assert.equal(w.el.input.value,'original');});
  await check('SSE disconnect during fallback config read cancels the suspended prompt intent',async()=>{
    reset();holdProjectConfig=true;w.el.input.value='keep after disconnect';
    const sending=w.submit();await tick();assert.equal(typeof releaseProjectConfig,'function');
    eventSource.onerror();await tick();releaseProjectConfig();await sending;await tick();holdProjectConfig=false;releaseProjectConfig=null;
    assert.equal(w.S.transportOnline,false);assert.equal(w.S.fallbackActive,false);assert.equal(calls.filter(c=>c.type==='prompt').length,0);
    assert.equal(w.el.input.value,'keep after disconnect');
  });
  if(typeof w.cancelFallback!=='function'){dom.window.close();return;}
  await check('A -> B confirmed success preserves B and cleans once',async()=>{const cmd=await begin();w.S.attachments=[{kind:'text',name:'later',text:'keep'}];await failed(cmd.id);assert.equal(calls.filter(c=>c.type==='set_model').length,1);await confirm(B);const replay=calls.filter(c=>c.type==='prompt').at(-1);assert.equal(replay.message,cmd.message);assert.equal(replay.__fallbackOwner,cmd.id);
    emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:replay.id,outcome:'success',hasVisibleOutput:true}});await tick();assert.equal(w.el.input.value,'');assert.equal(w.S.attachments.length,1);assert.equal(w.S.state.model.providerId,'b');assert.equal(w.S.fallbackRuntime.phase,'completed');});
  await check('A -> B fails -> C succeeds ordered and finite',async()=>{const cmd=await begin();await failed(cmd.id);await confirm(B);const b=calls.filter(c=>c.type==='prompt').at(-1);await failed(b.id,'provider_unavailable');await confirm(C);const c=calls.filter(c=>c.type==='prompt').at(-1);emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:c.id,outcome:'success',hasVisibleOutput:true}});await tick();assert.equal(calls.filter(c=>c.type==='prompt').length,3);assert.equal(w.S.state.model.providerId,'c');});
  await check('exhausted stops preserves original input no duplicate replay',async()=>{const cmd=await begin();await failed(cmd.id);await confirm(B);await failed(calls.filter(c=>c.type==='prompt').at(-1).id);await confirm(C);const last=calls.filter(c=>c.type==='prompt').at(-1);await failed(last.id);await failed(last.id);assert.equal(calls.filter(c=>c.type==='prompt').length,3);assert.equal(w.S.fallbackRuntime.exhausted,true);assert.equal(w.el.input.value,'original');});
  for(const cls of ['auth_error','context_overflow','request_incompatible','content_blocked','unknown','user_cancelled'])await check(cls+' stops without switching',async()=>{const cmd=await begin();await failed(cmd.id,cls);assert.equal(calls.filter(c=>c.type==='set_model').length,0);});
  await check('transport failure clears progress and keeps input without switching or resending',async()=>{
    const cmd=await begin();await failed(cmd.id,'transport_interrupted');
    assert.equal(w.S.fallbackActive,false);assert.equal(w.S.fallbackRuntime.phase,'stopped');
    assert.equal(w.el.input.value,'original');assert.equal(calls.filter(c=>c.type==='prompt').length,1);
    assert.equal(calls.filter(c=>c.type==='set_model').length,0);
  });
  await check('visible output forbids replay',async()=>{const cmd=await begin();await failed(cmd.id,'rate_limited',true);assert.equal(calls.filter(c=>c.type==='set_model').length,0);});
  await check('history replay cannot trigger fallback',async()=>{const cmd=await begin();emit({type:'agent_settled',_replay:true,bridgeRun:1,generationResult:{requestId:cmd.id,outcome:'failed',hasVisibleOutput:false,failure:{class:'rate_limited',retryable:true}}});await tick();assert.equal(calls.filter(c=>c.type==='set_model').length,0);});
  await check('stop cancels while Pi not streaming',async()=>{const cmd=await begin();await failed(cmd.id);await w.stop();assert.equal(w.S.fallbackActive,false);await confirm(B);assert.equal(calls.filter(c=>c.type==='prompt').length,1);});
  await check('manual choice overrides in-flight fallback and stale set reply', async () => {
    const cmd = await begin();
    await failed(cmd.id);
    const auto = calls.findLast(c => c.type === 'set_model');
    require('./fixtures/classic-model-catalog.cjs').confirmClassicCatalog(w, calls,
      [...w.S.models, { provider: 'manual', id: 'chosen' }]);
    w.setModel('manual', 'chosen');
    assert.equal(w.S.fallbackActive, false);
    w.onResponse({ command: 'set_model', id: auto.id, success: true });
    await tick();
    const manual = calls.findLast(c => c.type === 'set_model');
    assert.equal(manual.provider, 'manual');
    assert.equal(manual.modelId, 'chosen');
    assert.equal(calls.filter(c => c.type === 'prompt').length, 1);
    w.onResponse({ command: 'set_model', id: manual.id, success: false });
  });
  await check('workspace switch invalidates pending fallback',async()=>{const cmd=await begin();await failed(cmd.id);w.beginWorkspaceSwitch('next');assert.equal(w.S.fallbackActive,false);await tick();assert.equal(calls.filter(c=>c.type==='prompt').length,1);});
  await check('session request immediately invalidates fallback',async()=>{await begin();await w.switchSession('another');assert.equal(w.S.fallbackActive,false);});
  await check('restart immediately invalidates fallback',async()=>{await begin();await w.restartBackend();assert.equal(w.S.fallbackActive,false);});
  await check('changed session readback cannot replay',async()=>{const cmd=await begin();await failed(cmd.id);w.applyState({model:B,sessionId:'other'});await confirm(B);assert.equal(calls.filter(c=>c.type==='prompt').length,1);});
  await check('steer and slash command retain normal send semantics',async()=>{reset();w.S.streaming=true;await w.submit();assert.equal(calls.at(-1).type,'steer');assert.equal(w.S.fallbackActive,false);reset();w.el.input.value='/skill';await w.submit();assert.equal(w.S.fallbackActive,false);});
  await check('fallback-enabled Classic prompt signals the temporary title once after Pi acceptance', async () => {
    const titles=[];
    const record=e=>titles.push(e.detail.text);
    w.document.addEventListener('pi-gui:classic-prompt-sent',record);
    try {
      const cmd=await begin();
      assert.deepEqual(titles,[]);
      const response={type:'response',command:'prompt',id:cmd.id,success:true,bridgeRun:1,data:{disposition:'started'}};
      emit({...response,_replay:true});
      emit({...response,id:'unrelated'});
      assert.deepEqual(titles,[]);
      emit(response); emit(response);
      emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:cmd.id,outcome:'success',hasVisibleOutput:true}});
      await tick();
      assert.deepEqual(titles,['original']);
    } finally { w.document.removeEventListener('pi-gui:classic-prompt-sent',record); }
  });
  await check('fallback keeps edits made after dispatch even when the new text equals the submitted text',async()=>{
    const request=await begin();
    for (const text of ['edited', 'original']) {
      w.el.input.value=text;
      w.el.input.dispatchEvent(new w.Event('input'));
    }
    emit({type:'response',command:'prompt',id:request.id,bridgeRun:1,success:true,data:{disposition:'started'}});
    emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:request.id,outcome:'success',hasVisibleOutput:true}});
    await tick();
    assert.equal(w.S.fallbackActive,false);
    assert.equal(w.el.input.value,'original');
    assert.equal(calls.filter(c=>c.type==='prompt').length,1);
  });
  await check('unclassified Pi preflight rejection stops fallback and releases the original input',async()=>{
    const request=await begin();
    emit({type:'response',command:'prompt',id:request.id,bridgeRun:1,success:false});
    await tick();
    assert.equal(w.S.fallbackActive,false);
    assert.equal(w.el.input.value,'original');
    assert.equal(calls.filter(c=>c.type==='prompt').length,1);
  });
  await check('disabled fallback clears the draft after native acceptance',async()=>{reset();cfg={fallback:{enabled:false,chain:[B]}};await w.submit();assert.equal(w.el.input.value,'');assert.equal(w.S.fallbackActive,false);});
  await check('project settings exposes ordered fallback editor',async()=>{reset();await w.openProjectSettings();assert.ok(w.document.querySelector('.fallback-settings'));assert.ok(w.document.querySelector('[data-fallback-add]'));});
  await check('settings option retains identity across live catalog reorder',()=>{reset();const ed=w.createFallbackSettings({chain:[]},()=>A);w.el.modalCard.appendChild(ed.element);assert.ok(ed.element.querySelector('.fallback-model-picker button'));assert.equal(ed.element.querySelector('select'),null);w.S.models=[A,C,B];ed.element.querySelector('[data-fallback-add]').click();assert.equal(ed.value().chain[0].providerId,'b');});
  await check('runtime project settings use the injected catalog when classic models are empty',()=>{reset();w.S.models=[];const live=[{providerId:'mock',modelId:'gpt',provider:'mock',id:'gpt',name:'Mock GPT'}];const ed=w.createFallbackSettings({chain:[]},()=>null,live);w.el.modalCard.appendChild(ed.element);ed.element.querySelector('[data-fallback-add]').click();const id=JSON.parse(JSON.stringify(ed.value().chain[0]));assert.deepEqual(id,{providerId:'mock',modelId:'gpt'});});
  await check('runtime model catalog prefers the live session list',async()=>{const {settingsModelCatalog}=await import('../public/settings-model-catalog.js');const live=[{provider:'mock',id:'gpt'}];const fetched=[{provider:'other',id:'x'}];assert.equal(settingsModelCatalog({kind:'runtime',live,fetched,classic:[]})[0].id,'gpt');assert.equal(settingsModelCatalog({kind:'runtime',live:[],fetched,classic:[{id:'classic'}]})[0].id,'x');assert.equal(settingsModelCatalog({kind:'classic',live,fetched,classic:[{id:'classic'}]})[0].id,'classic');});
  await check('attachments survive retries and original images clean only after actual success',async()=>{reset();const att={kind:'image',name:'original.png',dataUrl:'data:image/png;base64,'+TINY_PNG_BASE64,data:TINY_PNG_BASE64,mimeType:'image/png'};w.S.attachments=[att];w.onModels({models:[A,{...B,input:['text']},C]});await w.submit();const cmd=calls.find(c=>c.type==='prompt');assert.equal(w.S.attachments.length,1);await failed(cmd.id);assert.equal(calls.filter(c=>c.type==='set_model').at(-1).provider,'c');await confirm(C);const replay=calls.filter(c=>c.type==='prompt').at(-1);assert.deepEqual(replay.images,cmd.images);assert.equal(w.S.attachments.length,1);emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:replay.id,outcome:'success',hasVisibleOutput:true}});await tick();assert.equal(w.S.attachments.length,0);emit({type:'agent_settled',bridgeRun:1,generationResult:{requestId:replay.id,outcome:'success',hasVisibleOutput:true}});await tick();assert.equal(calls.filter(c=>c.type==='prompt').length,2);});
  await check('fallback confirmation timeout stops and preserves draft',async()=>{const timer=w.setTimeout;w.setTimeout=(fn,ms,...args)=>timer(fn,ms===30000?5:ms,...args);const cmd=await begin();await failed(cmd.id);await new Promise(r=>setTimeout(r,20));assert.equal(w.S.fallbackActive,false);assert.equal(w.el.input.value,'original');w.setTimeout=timer;});
  for(const capability of ['imageInput','textInput'])await check('Pi confirmed '+capability+' mismatch records real B -> C reason without sending B',async()=>{
    reset();assert.equal(w.modelCapability(B).capabilities[capability],null);
    if(capability==='imageInput')w.S.attachments=[{kind:'image',name:'a.png',dataUrl:'data:image/png;base64,'+TINY_PNG_BASE64}];
    await w.submit();const cmd=calls.find(c=>c.type==='prompt');await failed(cmd.id);
    await confirm({...B,input:capability==='imageInput'?['text']:['image']});
    const state=w.S.fallbackRuntime,[ab,bc]=state.history;
    assert.equal(state.currentModel.providerId,'b');assert.equal(bc.from.providerId,'b');
    assert.equal(ab.transitionType,'generation_failure');assert.equal(ab.errorClass,'rate_limited');
    assert.equal(bc.transitionType,'capability_mismatch');assert.equal(bc.capability,capability);
    assert.equal(bc.errorClass,null);assert.equal(bc.statusCode,null);assert.equal(bc.source,'pi-model-state');
    assert.notEqual(bc.reason,ab.reason);assert.ok(w.document.getElementById('fallbackStatus').textContent.includes(bc.reason));
    assert.equal(calls.filter(c=>c.type==='prompt').length,1);
    assert.deepEqual(calls.filter(c=>c.type==='set_model').map(c=>c.provider),['b','c']);
    await confirm(C);const replay=calls.filter(c=>c.type==='prompt').at(-1);
    assert.equal(calls.filter(c=>c.type==='prompt').length,2);assert.equal(replay.__fallbackOwner,cmd.id);
    await failed(replay.id);await failed(replay.id);
    assert.equal(w.S.fallbackRuntime.exhausted,true);
    assert.deepEqual([...w.S.fallbackRuntime.attemptedModels].map(m=>m.providerId),['a','b','c']);
    assert.equal(calls.filter(c=>c.type==='set_model').length,2);assert.equal(calls.filter(c=>c.type==='prompt').length,2);
    assert.ok(!JSON.stringify(w.S.fallbackRuntime.history).includes('original'));
  });
  await check('fallback status participates in composer height and uses readable results',async()=>{const cmd=await begin();await failed(cmd.id);const box=w.document.getElementById('fallbackStatus');assert.ok(w.el.composerBox.contains(box));assert.ok(box.textContent.includes('切换中'));assert.ok(!box.textContent.includes('switching'));w.cancelFallback();});
  dom.window.close();
}
