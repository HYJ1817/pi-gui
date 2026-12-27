/* Offline production chain: parent bridge/policy -> task ledger -> Registry ->
 * SessionRuntime -> guardian/RPC process -> model selection -> branch -> outbox.
 * Pi 1.7.0 shapes reuse the reviewed source-contract fixtures. No real Pi/model. */
const test = require('node:test');
const baseAssert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const {randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const policyFixture = require('./native-subagent-tool-policy.cjs');
const modelContract = require('./fixtures/native-subagent-model-contract.cjs');
let assertions = 0;
const assert = new Proxy(baseAssert,{get:(target,key)=>typeof target[key] === 'function'
  ? (...args)=>{const value=target[key](...args);assertions++;return value;} : target[key]});
test.after(()=>console.log(`native-subagent-production: ${assertions} assertions passed`));
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn) {
  const end=Date.now()+15000;
  while(!await fn()){if(Date.now()>end)throw Error('native_production_fixture_timeout');await delay(10);}
}
function post(spec,route,body) {
  return new Promise((resolve,reject)=>{
    const req=http.request(spec.env.PI_GUI_SUBAGENT_URL+route,{method:'POST',headers:{'content-type':'application/json',
      'x-pi-gui-subagent-token':spec.env.PI_GUI_SUBAGENT_TOKEN}},res=>{
      let text='';res.on('data',part=>text+=part);res.on('end',()=>{
        try{resolve({status:res.statusCode,...JSON.parse(text)});}catch(error){reject(error);}
      });
    });req.on('error',reject);req.end(JSON.stringify(body));
  });
}
const FAKE_PI=String.raw`
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const rl=require('node:readline').createInterface({input:process.stdin});
const arg=name=>{const i=process.argv.indexOf(name);return i<0?null:process.argv[i+1];};
const dir=arg('--session-dir'),resumed=arg('--session');
const previous=resumed?fs.readFileSync(resumed,'utf8').trim().split('\n').map(line=>JSON.parse(line)):null;
const sessionId=previous?previous[0].id:randomUUID();
const file=resumed||path.join(dir,new Date().toISOString().replace(/[:.]/g,'-')+'_'+sessionId+'.jsonl');
fs.mkdirSync(dir,{recursive:true});
const header=JSON.stringify({type:'session',version:3,id:sessionId,cwd:process.cwd(),timestamp:new Date().toISOString()})+'\n';
if(!resumed&&!process.env.FIXTURE_LATE_HISTORY)fs.writeFileSync(file,header);
const hooks=new Map(),entries=previous?previous.filter(entry=>entry.type==='message'):[];let leafId=entries.at(-1)?.id||null,streaming=false,current=null;
let model={provider:'initial',id:'initial'},thinkingLevel='medium';
const trace=value=>fs.appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify({sessionId,...value})+'\n');
const send=value=>console.log(JSON.stringify(value));
const reply=(cmd,data={},success=true)=>send({type:'response',id:cmd.id,command:cmd.type,success,data});
const append=message=>{const entry={type:'message',id:randomUUID(),parentId:leafId,timestamp:new Date().toISOString(),message};leafId=entry.id;entries.push(entry);
  if(!resumed&&entries.length===1&&process.env.FIXTURE_LATE_HISTORY)fs.writeFileSync(file,header,{flag:'wx'});
  fs.appendFileSync(file,JSON.stringify(entry)+'\n');};
const ctx={cwd:process.cwd(),sessionManager:{getSessionId:()=>sessionId}};
const ready=process.env.FIXTURE_SETTINGS_CONTROL==='1'?Promise.resolve():import(process.env.FIXTURE_GUARD).then(({installToolGuard})=>{
  installToolGuard({on:(name,fn)=>hooks.set(name,fn),getAllTools:()=>['read','ls','find','grep'].map(name=>({name,
    sourceInfo:{source:'builtin',path:'builtin:'+name,scope:'temporary',origin:'top-level'}}))},
    {url:process.env.PI_GUI_TOOL_URL,token:process.env.PI_GUI_TOOL_TOKEN,policyProof:process.env.PI_GUI_TOOL_POLICY_PROOF});
  hooks.get('session_start')({},ctx);
});
trace({kind:'launch',pid:process.pid,args:process.argv.slice(2)});
async function finish(aborted=false){
  if(!current)return;const message={role:'assistant',content:[{type:'text',text:'verified-'+current}],
    stopReason:aborted?'aborted':current.includes('UNKNOWN')?'unknown':'stop'};
  if(current.includes('RATE-LIMIT')) Object.assign(message,{stopReason:'error',content:[],errorMessage:'429 PRIVATE_FIXTURE'});
  if(current.includes('BLOCKED-CONTENT')) Object.assign(message,{stopReason:'error',content:[],
    errorMessage:'400 '+JSON.stringify({error:{code:'content_blocked',message:'PRIVATE_FIXTURE'}})});
  append(message);send({type:'message_end',message});streaming=false;current=null;
  await hooks.get('agent_settled')({},ctx);send({type:'agent_settled',aborted});
}
rl.on('line',async line=>{
  await ready;const cmd=JSON.parse(line);trace({kind:'command',type:cmd.type,...(cmd.type==='prompt'?{message:cmd.message}:{}),
    ...(cmd.type==='set_model'?{provider:cmd.provider,modelId:cmd.modelId,persist:cmd.persist}:{}),
    ...(cmd.type==='set_thinking_level'?{level:cmd.level}:{}),
    ...(cmd.type==='prompt'?{selected:{...model,thinkingLevel}}:{})});
  if(cmd.type==='get_state'){reply(cmd,{sessionId,sessionFile:file,isStreaming:streaming,isCompacting:false,model,thinkingLevel});return;}
  if(cmd.type==='get_available_models'){reply(cmd,{models:[{provider:'fixture',id:'model-a'},{provider:'fixture',id:'model-b'}]});return;}
  if(cmd.type==='set_model'){
    model={provider:cmd.provider,id:cmd.modelId};
    if(cmd.persist===true)fs.writeFileSync(path.join(process.env.PI_CODING_AGENT_DIR,'settings.json'),JSON.stringify({defaultProvider:cmd.provider,defaultModel:cmd.modelId})+'\n');
    reply(cmd,model);return;
  }
  if(cmd.type==='set_thinking_level'){thinkingLevel=cmd.level;reply(cmd);return;}
  if(cmd.type==='get_entries'){reply(cmd,{entries,leafId});return;}
  if(cmd.type==='get_messages'){reply(cmd,{messages:entries.map(entry=>entry.message)});return;}
  if(cmd.type==='prompt'){
    if(cmd.message.includes('PREFLIGHT')){
      send({type:'response',command:'prompt',success:false,id:'unrelated',error:'429 PRIVATE_FIXTURE',
        generationResult:{requestId:cmd.id,outcome:'failed'}});
      send({type:'response',command:'prompt',success:false,id:cmd.id,error:'429 PRIVATE_FIXTURE'});
      return;
    }
    current=cmd.message;streaming=true;append({role:'user',content:[{type:'text',text:current}]});
    send({type:'agent_start'});reply(cmd,{disposition:'started'});
    if(current.includes('CRASH')){setImmediate(()=>process.exit(23));return;}
    if(!current.includes('HOLD'))void finish();
    else send({type:'extension_ui_request',id:'fixture-finish',method:'confirm',title:'Complete fixture task'});
    return;
  }
  if(cmd.type==='extension_ui_response'){await finish();reply(cmd);return;}
  if(cmd.type==='abort'){await finish(true);reply(cmd);return;}
  reply(cmd);
});
`;

async function fixture(t,{kind='classic',prepareGate=null,prepareFails=false,getLease,closeFails=false,reserveFails=false,withConversations=false,
  parentBuiltins=['read','ls','find','grep'],thinkingLevel='high',lateHistory=false}={}) {
  const [{createNativeSubagents},{createSubagentStore},{createRuntimeRegistry},{createSessionRuntime},
    {createSessionToolScheduler},{createSessionToolBridge},policy] = await Promise.all([
    import('../server/subagents/orchestration.js'),import('../server/subagents/store.js'),import('../server/runtime-registry.js'),
    import('../server/session-runtime.js'),import('../server/session-tool-scheduler.js'),import('../server/session-tool-bridge.js'),
    import('../server/subagents/tool-policy.js'),
  ]);
  const world=fs.mkdtempSync(path.join(os.tmpdir(),'pi-native-production-'));
  const source=policyFixture.writePackage(world),dataDir=path.join(world,'data'),cwd=path.join(world,'workspace');
  fs.mkdirSync(cwd);fs.mkdirSync(dataDir);
  const packageRoot=path.join(world,'node_modules','@earendil-works','pi-coding-agent');
  fs.mkdirSync(path.dirname(packageRoot),{recursive:true});fs.renameSync(source.pkg,packageRoot);source.pkg=packageRoot;
  source.launch={packageDir:()=>source.pkg,identityKey:()=> 'fixture-launch'};
  modelContract.writeModelContract(source.pkg,{agent:fs.readFileSync(path.join(source.pkg,'dist/core/agent-session.js'),'utf8')+'\n'+modelContract.sources.agent});
  fs.writeFileSync(path.join(source.pkg,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.7.0',bin:{pi:'dist/cli.cjs'}}));
  const cli=path.join(source.pkg,'dist','cli.cjs');fs.writeFileSync(cli,FAKE_PI);
  const agentDir=path.join(world,'agent');fs.mkdirSync(agentDir);
  const settings=path.join(agentDir,'settings.json'),settingsBytes=Buffer.from('{"fixture":"unchanged"}\n');fs.writeFileSync(settings,settingsBytes);
  const traceFile=path.join(world,'trace.jsonl'),scheduler=createSessionToolScheduler(),store=createSubagentStore({dataDir});
  const workspace={projectId:'fixture-project',repoId:'fixture-repo',workspaceId:'project-fixture',workspaceEpoch:'epoch',cwd,root:cwd,branch:''};
  const frames=[],releases=[],adapters=[],parents=[],preparing=[],emitters=new Map();
  let registry,engine,conversations=null,currentCloseFails=closeFails;
  engine=createNativeSubagents({store,getLease,getRegistry:()=>registry,publish:event=>frames.push(event),
    stopConversations:anchor=>conversations ? conversations.stopParent(anchor) : [],
    prepareWorkspace:async(_scope,task)=>{
      preparing.push(task.taskId);if(prepareGate)await prepareGate.promise;
      if(prepareFails)throw Object.assign(Error('fixture partial creation remains coordinator-owned'),{code:'partial_creation'});
      return {...workspace,taskLease:{release:async evidence=>{
        assert.deepEqual(evidence,{confirmed:true});
        const reservation=registry.findByRequestId(task.taskId);
        assert.equal(reservation?registry.getOwner(reservation.conversationId):null,null,'lease release follows Registry cleanup');
        releases.push(task.taskId);return true;
      }}};
    },
  });
  const {assertSharedSessionTools}=await import('../server/ordinary-sessions.js');
  const {probeSubagentModelSelection}=await import('../server/subagents/capabilities.js');
  const realRegistry=createRuntimeRegistry({dataDir,validateWorkspace:async()=>{},sharedAdmission:assertSharedSessionTools,
    resolveExecutionProfile:args=>conversations?.resolveExecutionProfile(args)||engine.resolveExecutionProfile(args),
    beforeCommand:(command,live)=>conversations?.beforeCommand(command,live.record),
    publish:event=>{frames.push(event);engine.observe(event);conversations?.observe(event);},factory:async(context,emit)=>{
      emitters.set(context.owner.conversationId,emit);
      const adapter=await createSessionRuntime({context,emit,piBin:cli,dataDir,sessionDir:path.join(world,'sessions'),
        toolScheduler:scheduler,createSubagentToolPolicy:policy.createSubagentToolPolicy,bindToolPolicy:policy.bindNativeToolPolicy,probeSubagentModelSelection,
        env:{...process.env,HOME:world,USERPROFILE:world,PI_CODING_AGENT_DIR:path.join(world,'agent'),PI_NO_CONTINUE:'1',
          FIXTURE_LATE_HISTORY:lateHistory?'1':'',FIXTURE_TRACE:traceFile,FIXTURE_GUARD:pathToFileURL(path.join(__dirname,'../extensions/pi-gui-tool-guard/index.js')).href}});
      adapters.push(adapter);return adapter;
    }});
  registry={...realRegistry,close:async owner=>{if(currentCloseFails)throw Object.assign(Error('fixture cleanup unknown'),{code:'cleanup_pending'});return realRegistry.close(owner);},
    reserveInternal:async args=>{if(reserveFails)throw Object.assign(Error('fixture reserve failed'),{code:'resource_pressure'});return realRegistry.reserveInternal(args);}};
  if(withConversations) {
    const [{createSubagentConversations},{createSubagentConversationStore}]=await Promise.all([
      import('../server/subagents/conversation.js'),import('../server/subagents/conversation-store.js')]);
    conversations=createSubagentConversations({getRegistry:()=>registry,journal:createSubagentConversationStore({dataDir}),
      prepareWorkspace:async(_scope,task)=>({...workspace,taskLease:{release:()=>{
        const reservation=registry.findByRequestId(store.listRoots()[0].tasks[0].taskId);
        assert.equal(registry.getOwner(reservation.conversationId),null);releases.push(task.taskId);return true;
      },status:()=> 'active'}}),toolOptions:()=>({})});
  }
  async function makeParent(parentKind=kind){
    const nativeSessionId=randomUUID(),conversationId=parentKind==='runtime'?randomUUID():null;
    let live=true,selection={provider:'fixture',id:'model-a'},native={entries:[],leafId:null},persisted={entries:[],leafId:null};
    const witness=Object.freeze({nativeSessionId,launch:randomUUID()});
    const guard=createSessionToolBridge({scheduler,launch:source.launch,getCwd:()=>cwd,
      readState:async()=>({sessionId:nativeSessionId}),toolPolicy:policy.createNativeToolPolicy({role:'parent'}),bindToolPolicy:policy.bindNativeToolPolicy});
    const guardSpec=await guard.prepare();
    assert.equal((await policyFixture.send(guardSpec,'hello',{sessionId:nativeSessionId})).ok,true);
    const parent=engine.createParent({launch:source.launch,kind:parentKind,conversationId,workspace,supported:true,
      capture:id=>id===nativeSessionId?witness:null,isCurrent:value=>live&&value===witness,
      read:async type=>type==='get_state'?{sessionId:nativeSessionId,model:selection,thinkingLevel,isStreaming:false}:structuredClone(native),
      readPersisted:async()=>({...structuredClone(persisted),identity:'fixture-native-'+nativeSessionId}),getToolGuard:()=>guard});
    const spec=await parent.prepare();
    const send=(route,body={})=>post(spec,route,{sessionId:nativeSessionId,...body});
    assert.equal((await send('/hello')).ok,true);
    async function spawn(tasks,callId='call-'+randomUUID()){
      const user={type:'message',id:randomUUID(),parentId:native.leafId,message:{role:'user',content:[{type:'text',text:'delegate'}]}};
      const entry={type:'message',id:randomUUID(),parentId:user.id,message:{role:'assistant',content:[{type:'toolCall',id:callId,name:'gui_subagent_spawn',arguments:{}}]}};
      native.entries.push(user,entry);native.leafId=entry.id;persisted=structuredClone(native);
      const evidence=policyFixture.control('gui_subagent_spawn',guardSpec.args[1]);
      const begun=await policyFixture.send(guardSpec,'begin',{sessionId:nativeSessionId,callId,toolCallId:callId,readOnly:true,evidence,
        registry:parentBuiltins.map(policyFixture.builtin),launchProof:guardSpec.env.PI_GUI_TOOL_POLICY_PROOF});
      assert.equal(begun.ok,true);
      const result=await send('/tool',{messageId:entry.id,toolCallId:callId,tool:'gui_subagent_spawn',input:{tasks}});
      await policyFixture.send(guardSpec,'end',{sessionId:nativeSessionId,callId});
      assert.equal(result.ok,true,JSON.stringify(result));return result.result;
    }
    const value={parent,guard,send,spawn,nativeSessionId,readBranch:()=>structuredClone(native),
      idle:()=>guard.observe({type:'agent_settled'}),select:model=>{selection={provider:'fixture',id:model};},
      appendDelivery(row,durable=true){const entry={type:'custom_message',id:randomUUID(),parentId:native.leafId,customType:'pi-gui-subagent-delivery',
        content:JSON.stringify({deliveryId:row.deliveryId,digest:row.digest,summary:row.summary})};native.entries.push(entry);native.leafId=entry.id;if(durable)persisted=structuredClone(native);},
      replace(){live=false;parent.sessionChanged();},
    };
    parents.push(value);return value;
  }
  const parent=await makeParent();
  const tasks=()=>store.listRoots().flatMap(root=>root.tasks);
  const trace=()=>fs.existsSync(traceFile)?fs.readFileSync(traceFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
  t.after(async()=>{
    currentCloseFails=false;
    for(const entry of parents){await entry.parent.dispose();await entry.guard.dispose();entry.guard.confirmCleanup();}
    await engine.dispose();await conversations?.dispose();await realRegistry.dispose();scheduler.dispose();
    assert.ok(adapters.every(adapter=>adapter.cleanupConfirmed()));
    assert.deepEqual(fs.readFileSync(settings),settingsBytes);
    fs.rmSync(world,{recursive:true,force:true});
  });
  return {world,workspace,store,engine,registry,conversations,parent,makeParent,frames,releases,preparing,trace,tasks,adapters,cli,settings,settingsBytes,agentDir,
    allowClose:()=>{currentCloseFails=false;},
    emitChild:(task,event)=>{emitters.get(task.childConversationId)(event);return frames.at(-1);},
    finish:async task=>{
      const owner=registry.getOwner(task.childConversationId);
      assert.ok(owner);
      // The running task state can precede the RPC approval request. Reply to
      // the same owner/generation and exact deadline a real UI observes.
      const findRequest=()=>frames.findLast(frame=>frame.type==='runtime_event'
        && Object.keys(owner).every(key=>owner[key]===frame.owner?.[key])
        && frame.event?.type==='extension_ui_request'&&frame.event.id==='fixture-finish');
      await until(findRequest);
      const frame=findRequest();
      await registry.command(owner,{type:'extension_ui_response',id:frame.event.id,confirmed:true,
        ...(Number.isSafeInteger(frame.event.approvalDeadline)?{approvalDeadline:frame.event.approvalDeadline}:{})});
    },
  };
}
const input=(key,text='HOLD-'+key)=>({key,task:text});
const getTask=(f,id)=>f.tasks().find(task=>task.taskId===id);

test('review P-A: only restricted prompt ownership correlates a slash rejection and cannot authorize replay', async () => {
  const { createModelGeneration } = await import('../server/model-generation.js');
  const command = { type: 'prompt', id: randomUUID(), message: '/src/README.md', subagent: true };
  const response = { type: 'response', command: 'prompt', id: command.id, success: false, error: '429 fixture' };
  for (const subagent of [false, true]) {
    const tracker = createModelGeneration({ subagent });
    tracker.noteCommandAccepted(command);
    assert.equal(tracker.observe({ ...response, id: randomUUID() }).generationResult, undefined);
    assert.equal(tracker.observe(response).generationResult?.requestId, subagent ? command.id : undefined);
    assert.equal(tracker.observe(response).generationResult, undefined);
    assert.throws(() => tracker.guardCommand({ type: 'prompt', __fallbackOwner: command.id }), { code: 'stale_runtime' });
  }
});

for (const mode of ['ordinary', 'child', 'followup']) test('review P-A: slash-prefixed preflight over RPC for ' + mode, async t => {
  const f = await fixture(t, { withConversations: mode === 'followup' });
  const message = '/src/README.md PREFLIGHT', requestId = randomUUID();
  let taskId, journal;
  if (mode === 'ordinary') {
    const { conversationId } = await f.registry.openProjectSession({ workspace: f.workspace });
    await until(() => f.registry.getOwner(conversationId)?.sessionId);
    await f.registry.command(f.registry.getOwner(conversationId), { type: 'prompt', message, id: requestId });
  } else {
    const receipt = await f.parent.spawn([input('request', mode === 'child' ? message : 'DONE')]);
    taskId = receipt.tasks[0].taskId;
    if (mode === 'followup') {
      await until(() => getTask(f, taskId).cleanup === 'confirmed');
      const { createSubagentConversationStore } = await import('../server/subagents/conversation-store.js');
      journal = createSubagentConversationStore({ dataDir: path.join(f.world, 'data') });
      f.conversations.send(getTask(f, taskId), { message, requestId }, () => true);
    }
  }
  const responses = () => f.frames.filter(frame => frame.type === 'runtime_event' && frame.event?.type === 'response'
    && frame.event.command === 'prompt' && frame.event.success === false).map(frame => frame.event);
  await until(() => responses().length === 2);
  const [other, refusal] = responses();
  assert.equal(other.generationResult, undefined);
  assert.deepEqual(f.trace().filter(row => row.type === 'prompt').map(row => row.message), mode === 'followup' ? ['DONE', message] : [message]);
  if (mode === 'ordinary') {
    assert.equal(refusal.id, requestId); assert.equal(refusal.generationResult, undefined); return;
  }
  assert.ok(refusal.id); assert.equal(refusal.generationResult?.requestId, refusal.id);
  assert.equal(refusal.generationResult.outcome, 'failed');
  const outcome = () => journal ? journal.read(requestId) : getTask(f, taskId);
  await until(() => outcome().cleanup === 'confirmed');
  assert.equal(outcome().state, 'failed');
  if (journal) assert.equal(getTask(f, taskId).state, 'completed');
  else assert.equal(outcome().errorCode, 'child_rate_limited');
  assert.equal(f.registry.getOwner(getTask(f, taskId).childConversationId), null);
  assert.equal(f.releases.length, journal ? 2 : 1); assert.equal(f.store.listRoots()[0].deliveries.length, 1);
  assert.doesNotMatch(JSON.stringify(f.store.listRoots()), /PRIVATE_FIXTURE/);
});

test('parallel provider errors retain only the normalized cause while siblings finish',async t=>{
  const f=await fixture(t);
  const receipt=await f.parent.spawn([input('first','RATE-LIMIT'),input('second','DONE'),input('third','RATE-LIMIT')]);
  const rows=()=>receipt.tasks.map(row=>getTask(f,row.taskId));
  await until(()=>rows().every(task=>['completed','failed'].includes(task.state)));
  assert.deepEqual(rows().map(task=>task.errorCode||task.state),['child_rate_limited','completed','child_rate_limited']);
  assert.doesNotMatch(JSON.stringify(f.store.listRoots()),/PRIVATE_FIXTURE/);
});

test('content policy errors retain a safe reason in the child ledger',async t=>{
  const f=await fixture(t);
  const receipt=await f.parent.spawn([input('first','BLOCKED-CONTENT')]);
  const row=()=>getTask(f,receipt.tasks[0].taskId);
  await until(()=>row().state==='failed');
  assert.equal(row().errorCode,'child_content_blocked');
  assert.doesNotMatch(JSON.stringify(f.store.listRoots()),/PRIVATE_FIXTURE/);
});

test('default delegation launches with the parent native write tools and explicit read stays read-only',async t=>{
  const f=await fixture(t,{parentBuiltins:['read','bash','write']});
  const receipt=await f.parent.spawn([input('default-write'),{...input('explicit-read'),access:'read'}]);
  await until(()=>f.tasks().every(task=>task.state==='running'));
  const [writer,reader]=receipt.tasks.map(row=>getTask(f,row.taskId));
  assert.equal(writer.access,'write');assert.equal(writer.isolation,'worktree');
  assert.equal(reader.access,'read');assert.equal(reader.isolation,'shared');
  for(const [task,tools] of [[writer,'read,write,bash'],[reader,'read']]) {
    const owner=f.registry.getOwner(task.childConversationId);
    const launch=f.trace().find(row=>row.kind==='launch'&&row.sessionId===owner.sessionId);
    assert.equal(launch.args[launch.args.indexOf('--tools')+1],tools);
  }
});

for (const target of ['running','completed']) {
  test('three guarded siblings keep independent startup proofs through '+target,async t=>{
    const f=await fixture(t);
    const receipt=await f.parent.spawn(['first','second','third'].map(key=>input(key,target==='running'?undefined:'DONE-'+key)));
    const rows=()=>receipt.tasks.map(row=>getTask(f,row.taskId));
    const prompts=()=>f.trace().filter(row=>row.type==='prompt');
    await until(()=>rows().every(task=>[target,'failed'].includes(task.state))
      && (rows().some(task=>task.state==='failed') || prompts().length>=3));
    assert.deepEqual(rows().map(task=>task.errorCode||task.state),[target,target,target]);
    assert.equal(new Set(rows().map(task=>task.childConversationId)).size,3);
    assert.equal(new Set(prompts().map(row=>row.sessionId)).size,3);
    assert.equal(prompts().length,3);
  });
}

test('child completion preserves first-flush history when the branch proof finishes before the locator',async t=>{
  const f=await fixture(t,{lateHistory:true});
  const receipt=await f.parent.spawn([{...input('late-history'),access:'read'}]),id=receipt.tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');
  const task=getTask(f,id), childId=task.childConversationId, owner=f.registry.getOwner(childId);
  assert.equal(f.registry.historyTarget(childId).sessionLocator,null);
  const adapter=f.registry.getAdapter(owner), locate=adapter.sessionLocator, branch=adapter.executionBranch;
  let release;
  const branchChecked=new Promise(resolve=>{release=resolve;});
  adapter.sessionLocator=async(...args)=>{await branchChecked;return locate(...args);};
  adapter.executionBranch=async(...args)=>{
    const result=await branch(...args);
    setImmediate(release);
    return result;
  };
  await f.finish(task);
  await until(()=>getTask(f,id).state==='completed'&&getTask(f,id).cleanup==='confirmed');
  const target=f.registry.historyTarget(childId);
  assert.equal(target.sessionId,owner.sessionId);
  assert.ok(target.sessionLocator&&target.sessionIdentity,'final locator is committed before child cleanup');
  const {createSubagentDisplaySources}=await import('../server/subagents/display-source.js');
  const {createRuntimeRegistry}=await import('../server/runtime-registry.js');
  const cold=createRuntimeRegistry({dataDir:path.join(f.world,'data')});
  try {
    const source=createSubagentDisplaySources({getRegistry:()=>cold});
    const display=await source.resolveChild(task);
    assert.equal(display.sessionId,owner.sessionId);
    assert.deepEqual(display.entries.map(row=>row.message.role),['user','assistant']);
    assert.equal(cold.liveCount(),0);
    await assert.rejects(source.resolveChild({...task,taskId:randomUUID()}),{code:'history_unavailable'});
  } finally {await cold.dispose();}
});

test('write continuation resumes the same native session through Registry and RPC',async t=>{
  const f=await fixture(t,{withConversations:true,parentBuiltins:['read','bash','write']});
  const receipt=await f.parent.spawn([input('write-continuation')]),id=receipt.tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');
  const initial=getTask(f,id),before=f.registry.getOwner(initial.childConversationId);
  await f.finish(initial);
  await until(()=>getTask(f,id).state==='completed'&&getTask(f,id).cleanup==='confirmed');
  const task=getTask(f,id),requestId=randomUUID(),message='HOLD-write-followup';
  const accepted=f.conversations.send(task,{requestId,message},()=>true);
  assert.equal(accepted.accepted,true);
  await until(()=>f.trace().some(row=>row.type==='prompt'&&row.message===message));
  const after=f.registry.getOwner(task.childConversationId);
  assert.equal(after.sessionId,before.sessionId);assert.notEqual(after.runtimeGeneration,before.runtimeGeneration);
  const launch=f.trace().filter(row=>row.kind==='launch'&&row.sessionId===after.sessionId).at(-1);
  assert.equal(launch.args[launch.args.indexOf('--tools')+1],'read,write,bash');
  await until(()=>f.frames.some(frame=>frame.type==='runtime_event'&&frame.owner?.runtimeGeneration===after.runtimeGeneration
    &&frame.event?.type==='extension_ui_request'&&frame.event.id==='fixture-finish'));
  await f.finish(task);
  await until(()=>f.conversations.query(task).canSend);
  assert.deepEqual(getTask(f,id),task);
  assert.deepEqual(f.releases,[id,requestId]);
});

test('settings sentry watches the actual injected agent config and detects persist:true',async t=>{
  const f=await fixture(t);
  try {
    const result=require('node:child_process').spawnSync(process.execPath,[f.cli,'--session-dir',path.join(f.world,'settings-control')],{
      cwd:f.world,env:{...process.env,PI_CODING_AGENT_DIR:f.agentDir,FIXTURE_TRACE:path.join(f.world,'control-trace.jsonl'),FIXTURE_SETTINGS_CONTROL:'1'},
      input:JSON.stringify({type:'set_model',id:'control',provider:'fixture',modelId:'persisted',persist:true})+'\n',encoding:'utf8',timeout:10000,
    });
    assert.equal(result.status,0,result.stderr);
    assert.notDeepEqual(fs.readFileSync(f.settings),f.settingsBytes,'a persistent model RPC must trip the same bytes check used after every production case');
  } finally {fs.writeFileSync(f.settings,f.settingsBytes);}
});

for (const thinkingLevel of ['high','max']) test('actual child Registry/RPC chain inherits '+thinkingLevel+', survives normal parent idle, settles and records delivery',async t=>{
  const f=await fixture(t,{thinkingLevel}),receipt=await f.parent.spawn([input('a')]),id=receipt.tasks[0].taskId;
  await until(()=>{const task=getTask(f,id);if(task.state==='failed')throw Error('unexpected_fixture_failure:'+task.errorCode);return task.state==='running';});f.parent.idle();f.parent.select('model-b');
  const task=getTask(f,id),commands=f.trace().filter(row=>row.sessionId===f.registry.getOwner(task.childConversationId).sessionId&&row.kind==='command');
  assert.deepEqual(task.actualModel,{provider:'fixture',modelId:'model-a',thinkingLevel});
  assert.deepEqual(commands.filter(row=>['set_model','set_thinking_level','prompt'].includes(row.type)).map(row=>row.type),['set_model','set_thinking_level','prompt']);
  assert.deepEqual(commands.find(row=>row.type==='prompt').selected,{provider:'fixture',id:'model-a',thinkingLevel});
  assert.equal(commands.find(row=>row.type==='set_model').persist,undefined);
  assert.equal(getTask(f,id).state,'running');assert.equal(f.engine.canCancelTask(task),true);
  await f.finish(task);await until(()=>getTask(f,id).state==='completed');
  assert.equal(getTask(f,id).result.summary,'verified-HOLD-a');assert.equal(getTask(f,id).cleanup,'confirmed');
  assert.deepEqual(f.releases,[id]);assert.equal(f.registry.getOwner(task.childConversationId),null);
  const delivery=await f.parent.send('/deliveries',{waitMs:0});assert.equal(delivery.ok,true);assert.equal(delivery.deliveries.length,1);
  const row=delivery.deliveries[0];f.parent.appendDelivery(row);
  assert.deepEqual(await f.parent.send('/ack',{deliveryId:row.deliveryId,digest:row.digest,contentDigest:row.contentDigest}),{status:200,ok:true,state:'recorded'});
  assert.equal(f.store.listRoots()[0].deliveries[0].state,'recorded');assert.deepEqual((await f.parent.send('/deliveries',{waitMs:0})).deliveries,[]);
});

test('runtime resource waits retain all calls and ignore stale owners, duplicate sequences and malformed facts',async t=>{
  const f=await fixture(t),id=(await f.parent.spawn([input('waiting')])).tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');const task=getTask(f,id),owner=f.registry.getOwner(task.childConversationId);
  const first=f.emitChild(task,{type:'tool_wait_state',toolCallId:'wait-a',waiting:true});
  assert.equal(getTask(f,id).state,'waiting');assert.equal(getTask(f,id).waitReason,'resource');
  const second=f.emitChild(task,{type:'tool_wait_state',toolCallId:'wait-b',waiting:true});
  for(const frame of [
    {...second,owner:{...owner,runtimeGeneration:'retired'},eventSequence:second.eventSequence+100,event:{type:'tool_wait_state',toolCallId:'wait-b',waiting:false}},
    {...first,event:{type:'tool_wait_state',toolCallId:'wait-a',waiting:false}},
    {...second,event:{type:'tool_wait_state',toolCallId:'wait-b',waiting:false}},
    {...second,eventSequence:NaN,event:{type:'tool_wait_state',toolCallId:'wait-b',waiting:false}},
  ]) f.engine.observe(frame);
  assert.equal(getTask(f,id).state,'waiting');
  f.emitChild(task,{type:'tool_wait_state',toolCallId:'wait-a',waiting:false});assert.equal(getTask(f,id).state,'waiting');
  f.emitChild(task,{type:'tool_wait_state',toolCallId:'wait-b',waiting:false});assert.equal(getTask(f,id).state,'running');
  assert.equal(getTask(f,id).waitReason,null);const revision=getTask(f,id).revision;
  for(const event of [
    {type:'tool_wait_state',waiting:true},
    {type:'tool_wait_state',toolCallId:'x'.repeat(257),waiting:true},
    {type:'tool_wait_state',toolCallId:'bad',waiting:'true'},
  ]) f.emitChild(task,event);
  assert.equal(getTask(f,id).revision,revision);
  await f.finish(task);await until(()=>getTask(f,id).state==='completed');assert.equal(getTask(f,id).waitReason,null);
});

test('runtime progress derives from current owner builtin events without projecting raw tool payloads',async t=>{
  const f=await fixture(t),id=(await f.parent.spawn([input('progress')])).tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');const task=getTask(f,id);
  f.emitChild(task,{type:'turn_start'});
  const frame=f.emitChild(task,{type:'tool_execution_start',toolCallId:'read-a',toolName:'read',args:{path:'private-fixture-value'}});
  await until(()=>getTask(f,id).progress?.currentTool==='read');
  assert.equal(getTask(f,id).progress.currentTool,'read');assert.equal(getTask(f,id).progress.toolCount,1);
  assert.equal(getTask(f,id).progress.turnCount,1);assert.ok(getTask(f,id).progress.durationMs>=0);
  f.engine.observe(frame);assert.equal(getTask(f,id).progress.toolCount,1);
  f.emitChild(task,{type:'tool_execution_start',toolCallId:'unknown',toolName:'extension-fixture-private'});
  assert.equal(getTask(f,id).progress.toolCount,1);
  f.emitChild(task,{type:'tool_execution_end',toolCallId:'read-a',result:{secret:'private-fixture-value'}});
  await until(()=>getTask(f,id).progress?.currentTool===undefined);
  assert.equal(getTask(f,id).progress.currentTool,undefined);
  assert.ok(!JSON.stringify(f.frames.filter(event=>event.type==='subagent_task')).includes('private-fixture-value'));
});

test('parent Stop while a tool is waiting clears the terminal reason and never revives from delayed wait events',async t=>{
  const f=await fixture(t),id=(await f.parent.spawn([input('stop-waiting')])).tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');const task=getTask(f,id);
  const frame=f.emitChild(task,{type:'tool_wait_state',toolCallId:'waiting',waiting:true});
  assert.equal(getTask(f,id).state,'waiting');
  await f.parent.parent.stop(async()=>({ok:true}));
  assert.equal(getTask(f,id).state,'cancelled');assert.equal(getTask(f,id).waitReason,null);
  const revision=getTask(f,id).revision;
  f.engine.observe({...frame,eventSequence:frame.eventSequence+100,event:{type:'tool_wait_state',toolCallId:'waiting',waiting:false}});
  assert.equal(getTask(f,id).revision,revision);assert.deepEqual(f.releases,[id]);
});

test('Classic and Runtime parents bind disjoint roots and only exact live anchors authorize GUI cancellation',async t=>{
  const f=await fixture(t),other=await f.makeParent('runtime');
  const a=(await f.parent.spawn([input('classic')])).tasks[0],b=(await other.spawn([input('runtime')])).tasks[0];
  await until(()=>f.tasks().every(task=>task.state==='running'));
  const first=getTask(f,a.taskId),second=getTask(f,b.taskId);
  assert.equal(first.parentAnchor.kind,'classic');assert.equal(second.parentAnchor.kind,'runtime');
  assert.notEqual(first.rootJobId,second.rootJobId);assert.equal(f.engine.canCancelTask(first),true);
  for(const bad of [{nativeSessionId:first.parentAnchor.nativeSessionId},{...first.parentAnchor,branchId:'other-branch'},
    {...first.parentAnchor,turnId:'other-turn'},{...first.parentAnchor,conversationId:'injected'}]){
    await assert.rejects(()=>f.engine.cancelFromUi(bad,[first.taskId]),{code:'stale_parent_scope'});
  }
  await assert.rejects(()=>f.engine.cancelFromUi(first.parentAnchor,[second.taskId]),{code:'task_not_found'});
  const cancelled=await f.engine.cancelFromUi(structuredClone(first.parentAnchor),[first.taskId]);
  assert.equal(cancelled.tasks[0].state,'cancelled');assert.equal(getTask(f,second.taskId).state,'running');
  assert.equal(f.engine.canCancelTask(first),false);assert.equal(f.engine.canCancelTask(second),true);
  await f.finish(second);await until(()=>getTask(f,second.taskId).state==='completed');
});

test('parent Stop freezes wake before all children cleanup and late stale-owner events cannot affect a sibling',async t=>{
  const f=await fixture(t),receipt=await f.parent.spawn([input('one'),input('two')]);
  await until(()=>f.tasks().every(task=>task.state==='running'));
  const task=getTask(f,receipt.tasks[0].taskId),owner=f.registry.getOwner(task.childConversationId);
  f.engine.observe({type:'runtime_event',owner:{...owner,runtimeGeneration:'retired'},event:{type:'bridge_status',state:'exited'}});
  f.engine.observe({type:'runtime_event',owner:{...owner,runtimeGeneration:'retired'},event:{type:'agent_settled'}});
  await delay(25);assert.equal(getTask(f,task.taskId).state,'running');
  let stopped=0;const result=await f.parent.parent.stop(async()=>{stopped++;assert.ok(f.store.listRoots()[0].closed);return {ok:true};});
  assert.equal(stopped,1);assert.equal(result.parent.status,'fulfilled');assert.equal(result.children.length,2);
  assert.ok(f.tasks().every(value=>value.state==='cancelled'&&value.cleanup==='confirmed'));
  assert.equal(f.releases.length,2);assert.equal(f.store.listRoots()[0].deliveries.length,0);
  assert.equal(f.frames.filter(frame=>frame.type==='subagent_task').at(-1).task.capabilities.cancel,false);
  assert.equal(f.engine.canCancelTask(task),false);
  await assert.rejects(()=>f.engine.cancelFromUi(task.parentAnchor,[task.taskId]),{code:'stale_parent_scope'});
});

test('backend shutdown aborts active turns once without replay or interrupting idle owners',async t=>{
  const f=await fixture(t);
  const open=async()=>{
    const {conversationId}=await f.registry.openProjectSession({workspace:f.workspace});
    await until(()=>f.registry.getOwner(conversationId)?.sessionId);
    return f.registry.getOwner(conversationId);
  };
  const active=await open(), idle=await open();
  await f.registry.command(active,{type:'prompt',message:'HOLD-shutdown'});
  await until(()=>f.trace().some(row=>row.message==='HOLD-shutdown'));
  assert.deepEqual(await Promise.all([f.registry.prepareShutdown(),f.registry.prepareShutdown()]),[true,true]);
  const trace=f.trace().filter(row=>['prompt','clear_queue','abort'].includes(row.type));
  assert.deepEqual(trace.map(row=>row.type),['prompt','clear_queue','abort']);
  assert.ok(trace.every(row=>row.sessionId===active.sessionId));
  assert.deepEqual(f.registry.getOwner(idle.conversationId),idle);
  await assert.rejects(()=>f.registry.command(idle,{type:'prompt',message:'HOLD-late'}),{code:'stale_runtime'});
});

test('an exited ordinary Pi releases only its own guard after cleanup, without prompt replay',async t=>{
  const f=await fixture(t);
  const open=async()=>{
    const {conversationId}=await f.registry.openProjectSession({workspace:f.workspace});
    await until(()=>f.registry.getOwner(conversationId)?.sessionId);
    return f.registry.getOwner(conversationId);
  };
  const crashed=await open(),healthy=await open();
  await f.registry.command(crashed,{type:'prompt',message:'CRASH-ordinary'});
  await until(()=>f.frames.some(row=>row.owner?.runtimeId===crashed.runtimeId&&row.event?.state==='exited'));
  const fresh=await open();
  await f.registry.command(fresh,{type:'prompt',message:'HOLD-fresh'});
  await until(()=>f.trace().some(row=>row.message==='HOLD-fresh'));
  assert.equal(f.registry.getOwner(crashed.conversationId),null);
  assert.deepEqual(f.registry.getOwner(healthy.conversationId),healthy);
  assert.equal(f.registry.snapshot().items.find(row=>row.conversationId===crashed.conversationId).nativeSessionId,crashed.sessionId);
  assert.deepEqual(f.trace().filter(row=>row.type==='prompt').map(row=>row.message),['CRASH-ordinary','HOLD-fresh']);
  assert.ok(f.adapters[0].cleanupConfirmed());
  assert.ok(f.frames.some(row=>row.owner?.runtimeId===crashed.runtimeId&&row.item?.outcome?.kind==='interrupted'));
});

test('one process crash fails only its task; sibling and parent retain their source and requested model',async t=>{
  const f=await fixture(t),receipt=await f.parent.spawn([input('crash','CRASH-child'),input('survivor')]);
  const [crashed,survivor]=receipt.tasks;
  await until(()=>getTask(f,crashed.taskId).state==='failed'&&getTask(f,survivor.taskId).state==='running');
  assert.equal(getTask(f,crashed.taskId).errorCode,'child_runtime_failed');assert.equal(getTask(f,crashed.taskId).cleanup,'confirmed');
  assert.equal(f.engine.canCancelTask(getTask(f,survivor.taskId)),true);
  await f.finish(getTask(f,survivor.taskId));await until(()=>getTask(f,survivor.taskId).state==='completed');
  assert.equal(f.store.listRoots()[0].deliveries.length,2);assert.equal(f.trace().filter(row=>row.type==='prompt').length,2);
});

test('native source replacement stops old work and forbids old delivery or renderer cancellation',async t=>{
  const f=await fixture(t),receipt=await f.parent.spawn([input('old')]),id=receipt.tasks[0].taskId;
  await until(()=>getTask(f,id).state==='running');const task=getTask(f,id);f.parent.replace();
  await until(()=>getTask(f,id).state==='cancelled');assert.equal(f.store.listRoots()[0].closed,true);
  assert.equal(f.engine.canCancelTask(task),false);assert.equal((await f.parent.send('/deliveries',{waitMs:0})).ok,false);
  const next=await f.makeParent('classic'),row=(await next.spawn([input('new')])).tasks[0];
  await until(()=>getTask(f,row.taskId).state==='running');assert.notEqual(getTask(f,row.taskId).parentAnchor.nativeSessionId,task.parentAnchor.nativeSessionId);
  assert.equal(f.store.listRoots()[0].deliveries.length,0);
});

test('unknown Registry cleanup retains the task lease until explicit confirmed retry',async t=>{
  const f=await fixture(t,{closeFails:true}),row=(await f.parent.spawn([input('unknown')])).tasks[0];
  await until(()=>getTask(f,row.taskId).state==='running');const task=getTask(f,row.taskId);
  const result=await f.engine.cancelFromUi(task.parentAnchor,[task.taskId]);
  assert.equal(result.tasks[0].state,'cancelling');assert.equal(getTask(f,task.taskId).cleanup,'unknown');assert.deepEqual(f.releases,[]);
  f.allowClose();await f.engine.cancelFromUi(task.parentAnchor,[task.taskId]);
  assert.equal(getTask(f,task.taskId).state,'cancelled');assert.deepEqual(f.releases,[task.taskId]);
});

test('parent Stop disposal failure allows only an exact child cleanup retry and releases both leases once', async t => {
  const { createSubagentRoutes } = await import('../server/subagents/routes.js');
  const f = await fixture(t, { lateHistory: true });
  const [{ taskId }] = (await f.parent.spawn([input('stop-disposal')])).tasks;
  await until(() => getTask(f, taskId).state === 'running');
  const { childConversationId } = getTask(f, taskId), owner = f.registry.getOwner(childConversationId);
  const adapter = f.registry.getAdapter(owner), dispose = adapter.dispose, getOwner = f.registry.getOwner;
  let attempts = 0, failDisposal = true, canControl = true;
  adapter.dispose = async () => {
    attempts++;
    if (failDisposal) throw Object.assign(Error('fixture cleanup failed'), { code: 'cleanup_pending' });
    return dispose();
  };
  const body = { parent: { kind: 'classic', nativeSessionId: f.parent.nativeSessionId }, taskIds: [taskId] };
  const routes = createSubagentRoutes({ store: f.store,
    resolveParent: async () => ({ ...f.parent.readBranch(), sessionId: f.parent.nativeSessionId, canControl, isCurrent: () => true }),
    canCancelTask: f.engine.canCancelTask, cancelTasks: f.engine.cancelFromUi });
  try {
    await f.parent.parent.stop(async () => ({ ok: true }));
    const task = getTask(f, taskId), summary = f.registry.snapshot().items.find(item => item.conversationId === childConversationId);
    assert.equal(task.state, 'cancelling'); assert.equal(task.cleanup, 'unknown'); assert.equal(task.errorCode, 'child_stop_unconfirmed');
    assert.equal(summary.kind, 'subagent'); assert.equal(summary.cleanupState, 'failed'); assert.equal(summary.error, 'cleanup_pending');
    assert.equal(f.registry.liveCount(), 1); assert.equal(f.registry.busy(), true); assert.deepEqual(f.releases, []);
    assert.equal(f.store.listRoots()[0].closed, true);
    const sessions = path.join(f.world, 'sessions');
    const file = fs.readdirSync(sessions, { recursive: true }).find(name => name.endsWith('_' + owner.sessionId + '.jsonl'));
    const original = fs.readFileSync(path.join(sessions, file), 'utf8');
    const [projected] = (await routes.query(body)).tasks;
    assert.equal(projected.canCancel, true, 'fresh parent task query must restore cleanup-only access');
    assert.equal(projected.state, 'cancelling'); assert.equal(projected.errorCode, 'child_stop_unconfirmed');
    assert.equal(f.frames.filter(frame => frame.type === 'subagent_task').at(-1).task.canCancel, true);
    await assert.rejects(f.engine.cancelFromUi(task.parentAnchor, [taskId]), { code: 'stale_parent_scope' });
    await assert.rejects(f.engine.cancelFromUi({ ...task.parentAnchor, branchId: 'other' }, [taskId], [task]), { code: 'stale_parent_scope' });
    const foreignAnchor = { ...task.parentAnchor, branchId: 'different-turn' };
    const misplaced = { ...task, parentAnchor: foreignAnchor };
    assert.equal(f.engine.canCancelTask(misplaced), false);
    await assert.rejects(f.engine.cancelFromUi(foreignAnchor, [taskId], [misplaced]), { code: 'stale_parent_scope' });
    await assert.rejects(f.engine.cancelFromUi(task.parentAnchor, [taskId], [{ ...task, childConversationId: randomUUID() }]), { code: 'stale_parent_scope' });
    await assert.rejects(f.engine.cancelFromUi(task.parentAnchor, [taskId], [{ ...task, requestKey: 'stale' }]), { code: 'stale_parent_scope' });
    assert.equal(f.engine.canCancelTask({ ...task, errorCode: null }), false);
    assert.equal(f.engine.canCancelTask({ ...task, cleanup: 'pending' }), false);
    canControl = false;
    assert.equal((await routes.query(body)).tasks[0].canCancel, false);
    await assert.rejects(routes.cancel(body), { code: 'stale_parent_scope' });
    canControl = true;
    f.registry.getOwner = id => id === childConversationId ? { ...owner, runtimeGeneration: 'replacement' } : getOwner(id);
    assert.equal((await routes.query(body)).tasks[0].canCancel, false);
    await assert.rejects(routes.cancel(body), { code: 'stale_parent_scope' });
    f.registry.getOwner = getOwner;
    assert.equal(attempts, 1); assert.deepEqual(f.releases, []);
    const [retry] = (await routes.cancel(body)).tasks;
    assert.equal(retry.canCancel, true); assert.equal(retry.cleanup, 'unknown'); assert.equal(attempts, 2);
    assert.deepEqual(f.releases, []);
    failDisposal = false;
    const [result] = await Promise.all([routes.cancel(body), routes.cancel(body)]);
    assert.equal(result.tasks[0].state, 'cancelled'); assert.equal(result.tasks[0].cleanup, 'confirmed');
    assert.equal(result.tasks[0].canCancel, false);
    assert.equal(f.registry.liveCount(), 0); assert.equal(f.registry.busy(), false); assert.equal(f.registry.inUse(f.workspace.root), false);
    assert.equal(f.registry.getOwner(childConversationId), null); assert.deepEqual(f.releases, [taskId]);
    assert.equal(f.store.listRoots()[0].deliveries.length, 0); assert.equal(f.trace().filter(row => row.type === 'prompt').length, 1);
    await routes.cancel(body);
    assert.equal(attempts, 3); assert.deepEqual(f.releases, [taskId]);
    assert.ok(fs.readFileSync(path.join(sessions, file), 'utf8').startsWith(original));
    const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
    const cold = createRuntimeRegistry({ dataDir: path.join(f.world, 'data') });
    try {
      assert.equal(cold.findByRequestId(taskId).conversationId, childConversationId);
      assert.equal(cold.historyTarget(childConversationId).restricted, true);
      assert.equal(cold.subagentSessionIds(f.workspace.cwd).has(owner.sessionId), true);
      await assert.rejects(cold.openProjectSession({ workspace: f.workspace, sessionId: owner.sessionId, readOnly: true }),
        { code: 'session_unavailable' });
      assert.equal(cold.liveCount(), 0);
    } finally { await cold.dispose(); }
  } finally { failDisposal = false; f.registry.getOwner = getOwner; }
});

test('terminal cleanup retries the exact original owner after parent Stop and keeps the original result', async t => {
  const f = await fixture(t, { closeFails: true });
  const [{ taskId }] = (await f.parent.spawn([input('terminal-cleanup')])).tasks;
  await until(() => getTask(f, taskId).state === 'running');
  await f.finish(getTask(f, taskId));
  await until(() => getTask(f, taskId).state === 'completed');
  const task = getTask(f, taskId);
  assert.equal(task.cleanup, 'unknown');
  assert.equal(f.engine.canCancelTask(task), true);
  await f.parent.parent.stop(async () => ({ ok: true }));
  assert.equal(f.store.listRoots()[0].closed, true);
  assert.equal(f.engine.canCancelTask(task), true);
  const getOwner = f.registry.getOwner, close = f.registry.close;
  let calls = 0;
  f.registry.close = owner => { calls++; return close(owner); };
  f.registry.getOwner = id => {
    const owner = getOwner(id);
    return id === task.childConversationId ? { ...owner, runtimeGeneration: 'replacement' } : owner;
  };
  try {
    assert.equal(f.engine.canCancelTask(task), false);
    await assert.rejects(f.engine.cancelFromUi(task.parentAnchor, [taskId], [task]), { code: 'stale_parent_scope' });
    assert.equal(calls, 0);
    assert.deepEqual(f.releases, []);
  } finally { f.registry.getOwner = getOwner; }
  f.allowClose();
  await Promise.all(Array.from({ length: 2 }, () => f.engine.cancelFromUi(task.parentAnchor, [taskId], [task])));
  const cleaned = getTask(f, taskId);
  assert.equal(calls, 1);
  assert.equal(cleaned.state, 'completed');
  assert.deepEqual(cleaned.result, task.result);
  assert.equal(cleaned.cleanup, 'confirmed');
  assert.equal(f.engine.canCancelTask(task), false);
  assert.deepEqual(f.releases, [taskId]);
  assert.equal(f.store.listRoots()[0].deliveries[0].state, 'disposed');
});

test('unknown assistant semantics and unavailable model never become successful tasks or silent fallbacks',async t=>{
  const f=await fixture(t),receipt=await f.parent.spawn([input('unknown','UNKNOWN-answer'),{...input('missing'),target:{provider:'missing',modelId:'missing'}}]);
  await until(()=>f.tasks().every(task=>task.state==='failed'));
  const [unknown,missing]=receipt.tasks.map(row=>getTask(f,row.taskId));
  assert.equal(unknown.errorCode,'child_generation_failed');assert.equal(missing.errorCode,'model_selection_unavailable');
  assert.equal(f.trace().filter(row=>row.type==='prompt').length,1);assert.equal(f.releases.length,2);
});

test('Stop during successful workspace prepare drains the late resource without reserving or launching',async t=>{
  let release;const gate={promise:new Promise(resolve=>{release=resolve;})};
  const f=await fixture(t,{prepareGate:gate}),row=(await f.parent.spawn([input('queued')])).tasks[0];
  await until(()=>f.preparing.length===1);let ended=false;
  const stopping=f.parent.parent.stop(async()=>({ok:true})).then(value=>{ended=true;return value;});
  await delay(25);assert.equal(ended,false);release();await stopping;
  assert.equal(getTask(f,row.taskId).state,'cancelled');assert.equal(f.registry.findByRequestId(row.taskId),null);
  assert.equal(f.trace().length,0);assert.deepEqual(f.releases,[row.taskId]);
});

test('immediate natural completion creates one terminal result and racing cancellation cannot duplicate its delivery',async t=>{
  const f=await fixture(t),receipt=await f.parent.spawn([input('immediate','finish-inline'),input('race')]);
  const [first,race]=receipt.tasks;await until(()=>getTask(f,first.taskId).state==='completed'&&getTask(f,race.taskId).state==='running');
  assert.equal(getTask(f,first.taskId).result.summary,'verified-finish-inline');
  const task=getTask(f,race.taskId);
  const owner=f.registry.getOwner(task.childConversationId);
  await until(()=>f.frames.some(frame=>frame.type==='runtime_event'
    && Object.keys(owner).every(key=>owner[key]===frame.owner?.[key])
    && frame.event?.type==='extension_ui_request'&&frame.event.id==='fixture-finish'));
  await Promise.allSettled([f.finish(task),f.engine.cancelFromUi(task.parentAnchor,[task.taskId])]);
  await until(()=>['cancelled','completed'].includes(getTask(f,race.taskId).state));
  const before=getTask(f,race.taskId);await f.engine.cancelFromUi(task.parentAnchor,[task.taskId]);
  assert.equal(getTask(f,race.taskId).state,before.state);
  const root=f.store.listRoots()[0];assert.equal(root.deliveries.length,2);
  assert.equal(new Set(root.deliveries.map(row=>row.taskId)).size,2);assert.equal(f.releases.length,2);
});

test('a failed partial workspace preparation is not an authority to release coordinator-owned unknown resources',async t=>{
  let releasedId;
  const f=await fixture(t,{prepareFails:true,getLease:id=>id===releasedId ? {status:()=> 'released'} : null});
  const row=(await f.parent.spawn([input('partial')])).tasks[0];
  await until(()=>getTask(f,row.taskId).state==='failed');
  assert.equal(getTask(f,row.taskId).errorCode,'partial_creation');assert.deepEqual(f.releases,[]);
  assert.equal(getTask(f,row.taskId).cleanup,'unknown','a missing returned workspace is not proof of no retained resources');
  assert.equal(f.engine.canCancelTask(getTask(f,row.taskId)),true,'live parent retains a cleanup retry capability');
  assert.equal(f.registry.findByRequestId(row.taskId),null);assert.equal(f.trace().length,0);
  try {
    await assert.rejects(f.parent.parent.dispose(),{code:'cleanup_pending'});
    assert.equal(getTask(f,row.taskId).cleanup,'unknown');
    assert.deepEqual(f.releases,[]);
  } finally {
    // Only a subsequent release by the actual workspace coordinator permits disposal.
    releasedId=row.taskId;
  }
  await f.parent.parent.dispose();
  assert.equal(getTask(f,row.taskId).cleanup,'confirmed');
  assert.deepEqual(f.releases,[]);
});

test('cold engine and Registry preserve active task history without relaunching or acquiring cancellation authority',async t=>{
  const f=await fixture(t),row=(await f.parent.spawn([input('active-history')])).tasks[0];
  await until(()=>getTask(f,row.taskId).state==='running');
  const [{createNativeSubagents},{createSubagentStore},{createRuntimeRegistry}]=await Promise.all([
    import('../server/subagents/orchestration.js'),import('../server/subagents/store.js'),import('../server/runtime-registry.js')]);
  const history=createSubagentStore({dataDir:path.join(f.world,'data')});let invoked=0;
  const coldRegistry=createRuntimeRegistry({dataDir:path.join(f.world,'data'),factory:()=>{invoked++;throw Error('no cold execution');}});
  const cold=createNativeSubagents({store:history,getRegistry:()=>coldRegistry,prepareWorkspace:()=>{invoked++;throw Error('no replay');}});
  try {
    const task=history.listRoots()[0].tasks.find(task=>task.taskId===row.taskId);
    assert.equal(task.state,'running');assert.equal(coldRegistry.findByRequestId(task.taskId).conversationId,task.childConversationId);
    assert.equal(coldRegistry.getOwner(task.childConversationId),null);assert.equal(cold.canCancelTask(task),false);
    await assert.rejects(()=>cold.cancelFromUi(task.parentAnchor,[task.taskId]),{code:'stale_parent_scope'});
    await delay(25);assert.equal(invoked,0);assert.equal(f.trace().filter(row=>row.kind==='launch').length,1);
  } finally {await cold.dispose();await coldRegistry.dispose();}
  assert.equal(invoked,0);assert.equal(getTask(f,row.taskId).state,'running');
});

test('failed Registry reserve releases only returned preparation; cold reading never starts or replays tasks',async t=>{
  const f=await fixture(t,{reserveFails:true}),row=(await f.parent.spawn([input('not-launched')])).tasks[0];
  await until(()=>getTask(f,row.taskId).state==='failed'&&f.releases.length===1);
  assert.equal(getTask(f,row.taskId).errorCode,'resource_pressure');assert.equal(f.trace().length,0);
  const [{createNativeSubagents},{createSubagentStore}]=await Promise.all([import('../server/subagents/orchestration.js'),import('../server/subagents/store.js')]);
  let invoked=0;const cold=createNativeSubagents({store:createSubagentStore({dataDir:path.join(f.world,'data')}),
    getRegistry:()=>{invoked++;throw Error('history must not create Registry');},prepareWorkspace:()=>{invoked++;throw Error('no replay');}});
  assert.equal(cold.canCancelTask(getTask(f,row.taskId)),false);await delay(25);assert.equal(invoked,0);await cold.dispose();assert.equal(invoked,0);
});
