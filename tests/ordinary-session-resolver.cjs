const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
let passed=0;async function check(name,run){await run();passed++;console.log('PASS '+name);}
(async()=>{
 const {createOrdinarySessions,createClassicNativeReader}=await import('../server/ordinary-sessions.js');const {createSessions}=await import('../server/sessions.js');
 const world=fs.mkdtempSync(path.join(os.tmpdir(),'pi-ordinary-resolver-')),a=path.join(world,'A'),b=path.join(world,'B'),agent=path.join(world,'agent');fs.mkdirSync(a);fs.mkdirSync(b);
 let primary=null;const calls=[],projects=[{path:a},{path:b}];
 const sessions=createSessions({runtime:{getCurrentCwd:()=>a},env:{PI_CODING_AGENT_DIR:agent},getProjects:()=>projects});
 function fixture(cwd){const native=randomUUID(),dir=path.join(agent,'sessions',sessions._internals.dirNameFor(cwd));fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'2026-10-20_'+native+'.jsonl');fs.writeFileSync(file,JSON.stringify({type:'session',version:3,id:native,cwd})+'\n');return {native,id:sessions._internals.sessionId(file),file};}
 const one=fixture(a),two=fixture(b);
 const ordinary=createOrdinarySessions({getProjects:()=>projects,sessions,currentNative:async()=>primary,resolveRoot:async p=>p,
  getRegistry:()=>({openProjectSession:async(value,options)=>{calls.push({value,options});return {ok:true};}})});
 try{
  await check('ordinary resume waits for the same Classic launch to prove a real native identity',async()=>{
   const {EventEmitter}=require('node:events');const {createRpcBridge}=await import('../server/rpc-bridge.js');
   let child,shutdown=false,acted=0,releaseLaunch;const requests=[];
   const launchGate=new Promise(resolve=>{releaseLaunch=resolve;});
   const runtime={getCurrentCwd:()=>a,getWorkspaceGeneration:()=>1,isShuttingDown:()=>shutdown};
   const bridge=createRpcBridge({runtime,publish(){},piBin:'fixture-pi',isWin:false,autoRestart:false,
    browserLaunch:{available:()=>true,prepare:async()=>{await launchGate;return null;},invalidate(){}},
    spawnProcess(){child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
     child.stdout.setEncoding=child.stderr.setEncoding=()=>{};
     child.stdin={on(){},end(){},write(line){const command=JSON.parse(line);requests.push(command);
      if(requests.length>1)queueMicrotask(()=>child.stdout.emit('data',JSON.stringify({type:'response',id:command.id,command:'get_state',success:true,data:{sessionId:'classic-other'}})+'\n'));}};
     child.kill=()=>{};return child;}});
   const resolver=createOrdinarySessions({getProjects:()=>projects,resolveRoot:async p=>p,
    currentNative:createClassicNativeReader({getCwd:runtime.getCurrentCwd,getWorkspaceGeneration:runtime.getWorkspaceGeneration,
     getState:bridge.getState,getOwner:()=>({runtimeId:bridge.getState().bridgeInstance,runtimeGeneration:bridge.getState().bridgeRun,sessionId:null}),
     getSessionEpoch:bridge.providerSessionEpoch,isShuttingDown:runtime.isShuttingDown,isSessionChanging:bridge.providerSessionChanging,
     isMaintenance:bridge.maintenanceState,readState:options=>bridge.request({type:'get_state'},options)})});
   try{
    const starting=bridge.start();assert.equal(bridge.getState().state,'starting');assert.equal(requests.length,0);
    const workspace=await resolver.workspaceFor(a);
    const pending=resolver.withResume({workspace,sessionId:one.native},()=>{acted++;return 'resumed';});
    // Record the outcome before yielding: an early rejection is the production race.
    const outcome=pending.then(value=>({value}),error=>({error}));
    await new Promise(resolve=>setImmediate(resolve));assert.equal(acted,0);
    releaseLaunch();await starting;child.emit('spawn');assert.equal(requests.length,1);
    const hello=requests[0];child.stdout.emit('data',JSON.stringify({type:'response',id:hello.id,command:'get_state',success:true,data:{sessionId:'classic-other'}})+'\n');
    const result=await outcome;assert.ifError(result.error);assert.equal(result.value,'resumed');assert.equal(acted,1);
    assert.equal(bridge.getState().state,'ready');assert.equal(requests.length,2,'read native identity once after the actual readiness reply');
   }finally{shutdown=true;child?.emit('exit',0,null);}
  });
  function classicFixture(initial='starting',options={}){
   const state={state:initial,bridgeInstance:'classic-bridge',bridgeRun:4},owner={backendInstance:'backend',runtimeId:'classic-bridge',runtimeGeneration:'4',sessionId:null};
   const values={cwd:a,generation:1,epoch:2,shutdown:false,maintenance:false,changing:false,reads:0,native:'classic-other'};
   let onRead=async()=>({sessionId:values.native});
   const read=createClassicNativeReader({getCwd:()=>values.cwd,getWorkspaceGeneration:()=>values.generation,
    getState:()=>({...state}),getOwner:()=>({...owner}),getSessionEpoch:()=>values.epoch,
    isShuttingDown:()=>values.shutdown,isMaintenance:()=>values.maintenance,isSessionChanging:()=>values.changing,
    readState:async request=>{values.reads++;assert.deepEqual(request,{strict:true,timeoutMs:1000});return onRead();}},options);
   return {state,owner,values,read,setRead:run=>{onRead=run;}};
  }
  await check('Classic native lookup waits only for actual ready and confirms its session with strict RPC',async()=>{
   const c=classicFixture();const pending=c.read();await new Promise(resolve=>setImmediate(resolve));assert.equal(c.values.reads,0);
   c.state.state='ready';c.owner.sessionId='classic-other';assert.equal(await pending,'classic-other');assert.equal(c.values.reads,1);
  });
  await check('Classic startup timeout is bounded and never treats an unknown native as absent',async()=>{
   const c=classicFixture('starting',{startupTimeoutMs:5});await assert.rejects(c.read,e=>e.code==='session_unavailable');assert.equal(c.values.reads,0);
  });
  for(const mode of ['exited','error','restarting','bridge-run','bridge-instance','owner','cwd','cwd-generation','session-epoch','shutdown','maintenance','session-changing'])
   await check('Classic startup identity rejects '+mode+' before native admission',async()=>{
    const c=classicFixture(),pending=c.read();const rejected=assert.rejects(()=>pending,e=>e.code==='session_unavailable');
    if(['exited','error','restarting'].includes(mode))c.state.state=mode;
    if(mode==='bridge-run')c.state.bridgeRun++;
    if(mode==='bridge-instance')c.state.bridgeInstance='replacement';
    if(mode==='owner')c.owner.backendInstance='replacement';
    if(mode==='cwd')c.values.cwd=b;
    if(mode==='cwd-generation')c.values.generation++;
    if(mode==='session-epoch')c.values.epoch++;
    if(mode==='shutdown')c.values.shutdown=true;
    if(mode==='maintenance')c.values.maintenance=true;
    if(mode==='session-changing')c.values.changing=true;
    await rejected;assert.equal(c.values.reads,0);
   });
  for(const mode of ['exit','owner','cwd-generation','session-epoch','shutdown','maintenance','session-changing','native-mismatch'])
   await check('Classic native response cannot outlive '+mode,async()=>{
    const c=classicFixture('ready');let settle;
    c.setRead(()=>new Promise(resolve=>{settle=resolve;}));const pending=c.read();
    const rejected=assert.rejects(()=>pending,e=>e.code==='session_unavailable');assert.equal(c.values.reads,1);
    if(mode==='exit')c.state.state='exited';if(mode==='owner')c.owner.runtimeId='replacement';
    if(mode==='cwd-generation')c.values.generation++;if(mode==='session-epoch')c.values.epoch++;
    if(mode==='shutdown')c.values.shutdown=true;if(mode==='maintenance')c.values.maintenance=true;
    if(mode==='session-changing')c.values.changing=true;if(mode==='native-mismatch')c.owner.sessionId='different-native';
    settle({sessionId:'classic-other'});await rejected;
   });
  await check('Classic ready with missing or failed native proof remains unknown and refuses resume',async()=>{
   for(const response of [null,undefined,{}, {sessionId:null},{sessionId:''},{sessionId:7},{__error:'fixture failure'},{sessionId:'classic-other',__error:'fixture failure'}]){
    const c=classicFixture('ready');c.setRead(async()=>response);await assert.rejects(c.read,e=>e.code==='session_unavailable');
   }
   const c=classicFixture('ready');c.setRead(async()=>{throw Error('fixture transport');});await assert.rejects(c.read,e=>e.code==='session_unavailable');
  });
  await check('only an actual absent Classic cwd reports no native writer without RPC',async()=>{
   const c=classicFixture('no-project');c.values.cwd=null;assert.equal(await c.read(),null);assert.equal(c.values.reads,0);
   for(const state of ['exited','environment-required','maintenance','unknown']){
    const present=classicFixture(state);await assert.rejects(present.read,e=>e.code==='session_unavailable');assert.equal(present.values.reads,0);
   }
  });
  await check('delayed ready Classic still refuses its own native session as session_in_use',async()=>{
   const c=classicFixture();c.values.native=one.native;
   const resolver=createOrdinarySessions({getProjects:()=>projects,resolveRoot:async p=>p,currentNative:c.read});
   const workspace=await resolver.workspaceFor(a);let acted=0;
   const pending=resolver.withResume({workspace,sessionId:one.native},()=>{acted++;});
   const rejected=assert.rejects(()=>pending,e=>e.code==='session_in_use');await new Promise(resolve=>setImmediate(resolve));
   c.state.state='ready';await rejected;assert.equal(acted,0);assert.equal(c.values.reads,1);
  });
  for(const mode of ['registration','directory'])await check('Classic startup wait cannot retain revoked target '+mode,async()=>{
   const c=classicFixture(),cwd=path.join(world,'wait-'+mode);fs.mkdirSync(cwd);let registered=[{path:cwd}],acted=0;
   const resolver=createOrdinarySessions({getProjects:()=>registered,resolveRoot:async p=>p,currentNative:c.read});
   const workspace=await resolver.workspaceFor(cwd),pending=resolver.withResume({workspace,sessionId:one.native},()=>{acted++;});
   const outcome=pending.then(()=>({ok:true}),error=>({error}));await new Promise(resolve=>setImmediate(resolve));assert.equal(c.values.reads,0);
   if(mode==='registration')registered=[];else{fs.renameSync(cwd,cwd+'-old');fs.mkdirSync(cwd);}
   c.state.state='ready';const result=await outcome;
   assert.equal(result.error?.code,mode==='registration'?'unknown_project':'stale_workspace');assert.equal(acted,0);
  });
  await check('stable ID is resolved to its native file at the exact registered cwd',async()=>{await ordinary.open({project:a,session:one.id});assert.equal(calls[0].value.sessionId,one.native);assert.equal(calls[0].value.workspace.cwd,a);assert.equal(calls[0].value.sessionLocator,one.file);assert.ok(calls[0].value.sessionIdentity.ino);});
  await check('paths, native UUIDs and cross-project stable IDs cannot be substituted',async()=>{
   for(const args of [{project:a,session:one.native},{project:a,session:two.id},{project:a,session:one.id,sessionPath:one.file},{project:world,session:one.id}])await assert.rejects(()=>ordinary.open(args));assert.equal(calls.length,1);
  });
  await check('a native session already owned by classic cannot be opened by another child',async()=>{primary=one.native;await assert.rejects(()=>ordinary.open({project:a,session:one.id}),e=>e.code==='session_in_use');primary=null;});
  await check('ordinary history uses the async locator and rechecks workspace identity after it settles',async()=>{
   let asyncCalls=0,registrations=0;
   const resolve=createOrdinarySessions({getProjects:()=>projects,currentNative:async()=>null,resolveRoot:async p=>p,
    sessions:{resolveProjectSession:()=>assert.fail('synchronous native helper on HTTP resume'),resolveProjectSessionAsync:async()=>{asyncCalls++;return {sessionId:one.native,file:one.file,title:'fixture'};}},
    getRegistry:()=>({openProjectSession:async()=>{registrations++;return {ok:true};}})});
   assert.equal((await resolve.open({project:a,session:one.id})).ok,true);assert.equal(asyncCalls,1);assert.equal(registrations,1);
   let registered=[{path:a}];
   const raced=createOrdinarySessions({getProjects:()=>registered,currentNative:async()=>null,resolveRoot:async p=>p,
    sessions:{resolveProjectSessionAsync:async()=>{registered=[];return {sessionId:one.native,file:one.file,title:'fixture'};}},
    getRegistry:()=>({openProjectSession:async()=>assert.fail('revoked workspace was accepted')})});
   await assert.rejects(()=>raced.open({project:a,session:one.id}),e=>e.code==='unknown_project');
  });
  await check('read-only registration resolves the native file without consulting the Classic writer',async()=>{
   primary=one.native;
   try {
    await ordinary.open({project:a,session:one.id,readOnly:true});
    const registered=calls.pop().value;
    assert.equal(registered.readOnly,true);
    assert.equal(registered.sessionId,one.native);
    assert.equal(registered.sessionLocator,one.file);
    await assert.rejects(()=>ordinary.open({project:a,readOnly:true}),e=>e.code==='invalid_request');
    await assert.rejects(()=>ordinary.open({project:a,session:one.id,readOnly:'true'}),e=>e.code==='invalid_request');
   } finally { primary=null; }
  });
  await check('an idempotent read-only blank registration requires a request identity',async()=>{
   const requestId=randomUUID();
   await ordinary.open({project:a,requestId,readOnly:true});
   const registered=calls.pop().value;
   assert.equal(registered.readOnly,true);
   assert.equal(registered.requestId,requestId);
   assert.equal(registered.sessionId,null);
   assert.equal(registered.sessionLocator,null);
  });
  await check('legacy input flag is accepted but not forwarded to ordinary runtime admission',async()=>{const requestId=randomUUID();await ordinary.open({project:a,requestId,allowThird:true});assert.equal(calls[1].value.requestId,requestId);assert.equal(calls[1].value.sessionId,null);assert.equal(calls[1].value.workspace.cwd,a);assert.equal(calls[1].options,undefined);assert.equal(Object.hasOwn(calls[1].value,'allowThird'),false);});
  await check('every retained history session is listed and opens without a fixed scan/window cap',async()=>{
   for(let i=0;i<805;i++)fixture(a);
   const dir=path.join(agent,'sessions',sessions._internals.dirNameFor(a)),file=path.join(dir,fs.readdirSync(dir).filter(f=>f.endsWith('.jsonl')).sort().at(-1));
   const id=sessions._internals.sessionId(file),list=await sessions.list(a);
   assert.equal(list.sessions.length,806);assert.equal(list.sessions.some(s=>s.id===id),true);
   assert.equal((await sessions.forSearch.ownedSessions(a)).items.some(s=>s.id===id),true);
   await ordinary.open({project:a,session:id});const opened=calls.at(-1).value;
   assert.equal(opened.sessionLocator,file);assert.equal(opened.sessionId,JSON.parse(fs.readFileSync(file,'utf8')).id);
   await assert.rejects(()=>ordinary.open({project:b,session:id}),e=>e.code==='session_unavailable');
  });
  await check('an unrelated offline registration cannot block captured workspace reads or settings',async()=>{
   const workspace=await ordinary.workspaceFor(b),identity={id:workspace.workspaceId,epoch:workspace.workspaceEpoch};
   projects.unshift({path:path.join(world,'unavailable-project')});
   try {
    let invoked=0;
    await ordinary.withWorkspace(identity,current=>{invoked++;assert.equal(current.cwd,b);});
    assert.equal(invoked,1);
    await assert.rejects(()=>ordinary.withWorkspace({...identity,epoch:'stale'},()=>{throw Error('must not run');}),e=>e.code==='stale_workspace');
    await assert.rejects(()=>ordinary.withWorkspace({...identity,id:'project-unknown'},()=>{throw Error('must not run');}),e=>e.code==='unknown_workspace');
   } finally {projects.shift();}
  });
  await check('a registration removed during async root resolution cannot authorize the pending action',async()=>{
   let releaseRace;const race=new Promise(resolve=>{releaseRace=resolve;});let holding=false;
   const raced=createOrdinarySessions({getProjects:()=>projects,sessions,
     resolveRoot:async p=>{if(holding)await race;return p;}});
   const workspace=await raced.workspaceFor(b),identity={id:workspace.workspaceId,epoch:workspace.workspaceEpoch};
   holding=true;let invoked=false;
   const pending=raced.withWorkspace(identity,()=>{invoked=true;});
   await new Promise(resolve=>setImmediate(resolve));
   const index=projects.findIndex(p=>p.path===b);assert.notEqual(index,-1);
   projects.splice(index,1);
   releaseRace();
   await assert.rejects(()=>pending,e=>['unknown_project','unknown_workspace','stale_workspace'].includes(e.code));
   assert.equal(invoked,false);assert.equal(holding,true);projects.splice(index,0,{path:b});
  });
  await check('directory replacement invalidates recorded workspace epoch',async()=>{const w=await ordinary.workspaceFor(b);fs.renameSync(b,b+'-old');fs.mkdirSync(b);await assert.rejects(()=>ordinary.validate(w),e=>e.code==='stale_workspace');});
  await check('workspace action requires a registration that is still current after root resolution', async () => {
   const workspace = await ordinary.workspaceFor(b);
   let registered = [{ path: b }];
   const resolver = createOrdinarySessions({
    getProjects: () => registered,
    resolveRoot: async cwd => {
     registered = [];
     return cwd;
    },
   });
   const scope = { id: workspace.workspaceId, epoch: workspace.workspaceEpoch };
   await assert.rejects(() => resolver.withWorkspace(scope, () => assert.fail('unverified workspace action')),
    error => error.code === 'unknown_project');
  });
  await check('workspace action requires the original directory identity after root resolution', async () => {
   const workspace = await ordinary.workspaceFor(b);
   const resolver = createOrdinarySessions({
    getProjects: () => [{ path: b }],
    resolveRoot: async cwd => {
     fs.renameSync(cwd, cwd + '-previous');
     fs.mkdirSync(cwd);
     return cwd;
    },
   });
   const scope = { id: workspace.workspaceId, epoch: workspace.workspaceEpoch };
   await assert.rejects(() => resolver.withWorkspace(scope, () => assert.fail('workspace identity changed')),
    error => error.code === 'stale_workspace');
  });
  await check('removing project registration revokes later workspace operations',async()=>{const w=await ordinary.workspaceFor(a);projects.shift();await assert.rejects(()=>ordinary.validate(w),e=>e.code==='unknown_project');});
  await check('ordinary startup instructions use a private file instead of mutating the shared project',async()=>{
    const {createProjectConfig,instructionsPath}=await import('../server/project-config.js');
    const privateFile=path.join(world,'private-instructions.md'),config=createProjectConfig({runtime:{getCurrentCwd:()=>a},instructionsFile:privateFile,instructionsRoot:world});
    config.write({instructions:'fixture instructions'});const launch=config.prepareLaunch();
    assert.ok(launch.args.includes(privateFile));assert.equal(fs.readFileSync(privateFile,'utf8'),'fixture instructions');assert.equal(fs.existsSync(instructionsPath(a)),false);
  });
  const {resolveCompatibilityRpcEnv}=await import('../server/projects.js');
  const {createRpcBridge}=await import('../server/rpc-bridge.js');
  const projectsFile=path.join(world,'startup-projects.json');
  fs.writeFileSync(projectsFile,JSON.stringify({active:a,items:[{path:a}]}));
  const argsFor=env=>createRpcBridge({runtime:{getCurrentCwd:()=>a,getShuttingDown:()=>false},publish:()=>{},piBin:'fixture-pi',isWin:false,env}).buildArgs();
  await check('registered PI_CWD keeps Classic fresh so ordinary history retains its native writer',()=>{
    const original={PI_CWD:a,PI_PROVIDER:'fixture',PI_MODEL:'model',PI_THINKING:'high'};
    const resolved=resolveCompatibilityRpcEnv(projectsFile,original);
    assert.equal(argsFor(resolved).includes('--continue'),false);
    assert.equal(resolved.PI_PROVIDER,'fixture');assert.equal(resolved.PI_MODEL,'model');assert.equal(resolved.PI_THINKING,'high');
    assert.equal(Object.hasOwn(original,'PI_NO_CONTINUE'),false,'startup policy must not mutate ambient environment');
    assert.equal(resolveCompatibilityRpcEnv(projectsFile,{...original,PI_NO_CONTINUE:'0'}).PI_NO_CONTINUE,'1');
  });
  await check('unregistered explicit cwd preserves Classic continuation and explicit opt-out',()=>{
    const original={PI_CWD:b};assert.equal(resolveCompatibilityRpcEnv(projectsFile,original),original);
    assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,original)).includes('--continue'),true);
    assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,{PI_CWD:b,PI_NO_CONTINUE:'1'})).includes('--continue'),false);
  });
  await check('desktop remembered project and equivalent explicit paths never claim its latest log',()=>{
    assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,{})).includes('--continue'),false);
    assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,{PI_CWD:path.join(a,'.')})).includes('--continue'),false);
    if(process.platform==='win32'||process.platform==='darwin')assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,{PI_CWD:a.toUpperCase()})).includes('--continue'),false);
  });
  await check('missing or malformed registration does not silently change an explicit Classic launch',()=>{
    const original={PI_CWD:b};
    assert.equal(resolveCompatibilityRpcEnv(path.join(world,'absent.json'),original),original);
    fs.writeFileSync(projectsFile,'{broken');assert.equal(resolveCompatibilityRpcEnv(projectsFile,original),original);
    fs.writeFileSync(projectsFile,JSON.stringify({items:[null,{}, {path:42}]}));assert.equal(resolveCompatibilityRpcEnv(projectsFile,original),original);
  });
  await check('whitespace-normalized PI_CWD follows the same registered startup policy',()=>{
    fs.writeFileSync(projectsFile,JSON.stringify({items:[{path:a}]}));
    const env={PI_CWD:' '+a+' '};
    assert.equal(argsFor(resolveCompatibilityRpcEnv(projectsFile,env)).includes('--continue'),false);
  });
  await check('one existing compatibility bridge recomputes registration and active cwd on every launch',()=>{
    let cwd=b;const env={PI_CWD:b,PI_PROVIDER:'fixture',PI_MODEL:'model',PI_THINKING:'high'};
    fs.writeFileSync(projectsFile,JSON.stringify({items:[{path:a}]}));
    const bridge=createRpcBridge({runtime:{getCurrentCwd:()=>cwd,isShuttingDown:()=>false},publish:()=>{},piBin:'fixture-pi',isWin:false,env,
      hasRuntimeDependencies:()=>false,allowSessionRestore:()=>resolveCompatibilityRpcEnv(projectsFile,env,cwd).PI_NO_CONTINUE!=='1'});
    assert.equal(bridge.buildArgs().includes('--continue'),true,'unregistered explicit initial cwd retains compatibility');
    fs.writeFileSync(projectsFile,JSON.stringify({items:[{path:a},{path:b}]}));
    assert.equal(bridge.buildArgs().includes('--continue'),false,'registration must affect the same captured bridge');
    cwd=a;assert.equal(bridge.buildArgs().includes('--continue'),false,'activation uses its actual cwd, not the initial PI_CWD');
    bridge.restart({sessionPath:one.file});
    assert.equal(bridge.buildArgs().includes('--session'),false,'a pinned restart must not reclaim ordinary native history');
    assert.deepEqual(bridge.buildArgs(),['--mode','rpc','--provider','fixture','--model','model','--thinking','high']);
    fs.writeFileSync(projectsFile,JSON.stringify({items:[]}));cwd=b;
    assert.equal(bridge.buildArgs().includes('--continue'),true,'legacy compatibility remains when no project is registered');
    assert.equal(Object.hasOwn(env,'PI_NO_CONTINUE'),false,'dynamic policy never mutates ambient input');
  });
  await check('a failing restoration policy is fresh while default Classic pinned restart remains compatible',()=>{
    const options={runtime:{getCurrentCwd:()=>a,isShuttingDown:()=>false},publish:()=>{},piBin:'fixture-pi',isWin:false,env:{},hasRuntimeDependencies:()=>false};
    const fresh=createRpcBridge({...options,allowSessionRestore:()=>{throw Error('fixture policy unavailable');}});
    fresh.restart({sessionPath:one.file});assert.deepEqual(fresh.buildArgs(),['--mode','rpc']);
    const classic=createRpcBridge(options);classic.restart({sessionPath:one.file});
    assert.deepEqual(classic.buildArgs(),['--mode','rpc','--session',one.file]);
  });
  console.log(`Ordinary session resolver: ${passed}/${passed}`);
 }finally{fs.rmSync(world,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
