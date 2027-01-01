const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
let passed=0;async function check(name,run){await run();passed++;console.log('PASS '+name);}const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const {createRuntimeRegistry}=await import('../server/runtime-registry.js');
 const world=fs.mkdtempSync(path.join(os.tmpdir(),'pi-ordinary-runtime-'));const children=[];const titleCalls=[];let nativeNameForGetState='';
 const workspace={projectId:'project',repoId:'repo',workspaceId:'project-project',workspaceEpoch:'epoch',cwd:world,root:world,branch:''};let shared=true;
 const registry=createRuntimeRegistry({dataDir:path.join(world,'data'),resolveWorkspace:async()=>workspace,validateWorkspace:async()=>{},sharedAdmission:async()=>{if(!shared)throw Object.assign(Error(),{code:'tool_guard_unavailable'});return ()=>shared;},
 sessionTitle:{resolve:(record,options)=>{titleCalls.push({name:record.sessionName||'',confirmed:options?.nativeConfirmed===true,source:record.nameSource});return {title:record.sessionName||'并行会话',source:'manual',revision:0};}},
 factory:async(context,emit)=>{let disposed=false;const child={context,emit,commands:[],start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},request:async()=>({sessionId:context.sessionId||'native-new',sessionName:nativeNameForGetState}),getState:()=>({state:'ready'}),send(cmd){child.commands.push(cmd);},abortAndWait:async()=>({ok:true}),dispose:async()=>{disposed=true;},cleanupConfirmed:()=>disposed};children.push(child);return child;}});
 try{
  if (process.platform === 'linux') await check('D4-1: recover a late native flush only inside the exact project and identity', async () => {
    const { resolveLinuxRuntimeHistory } = await import('../server/runtime-history-source.js');
    const root = path.join(world, 'sessions'), bucket = path.join(root, 'pi-bucket');
    const sessionId = require('node:crypto').randomUUID();
    const file = path.join(bucket, '2026-12-16_' + sessionId + '.jsonl');
    const payload = (cwd = world, id = sessionId) => JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n';
    const read = (extra = {}) => resolveLinuxRuntimeHistory({ root, sessionId, cwd: world, ...extra });
    fs.mkdirSync(bucket, { recursive: true });
    assert.equal(await read(), null, 'no fake history before a flush');
    fs.writeFileSync(file, payload());
    const bound = await read();
    assert.equal(bound.file, file);
    assert.equal(bound.sessionIdentity.ino, fs.statSync(file).ino);
    const { createSessions } = await import('../server/sessions.js');
    const dataDir = path.join(world, 'data');
    const target = { cwd: world, sessionId, sessionLocator: file, sessionIdentity: bound.sessionIdentity, conversationId: 'first' };
    const listing = createSessions({ runtime: { getCurrentCwd: () => null }, dataDir,
      env: { PI_CODING_AGENT_DIR: world }, getProjects: () => [{ path: world }],
      runtimeHistoryTargets: () => [target, { ...target, conversationId: 'peer', cwd: world.toUpperCase() }] });
    const listed = () => listing.list(world);
    const visible = await listed();
    assert.deepEqual(visible.runtimeHistory, [{ conversationId: 'first', nativeSessionId: sessionId }]);
    assert.equal(visible.nativeHistoryIssue, 'secure_files_unsupported');
    assert.deepEqual(visible.sessions, [], 'never a Classic or mutable history row');
    assert.equal(JSON.stringify(visible).includes(file), false);
    const flags = path.join(dataDir, 'session-flags.json');
    fs.writeFileSync(flags, JSON.stringify({ archived: [sessionId] }));
    assert.deepEqual((await listed()).runtimeHistory, []);
    fs.writeFileSync(flags, '{');
    assert.deepEqual((await listed()).runtimeHistory, []);
    fs.unlinkSync(flags);
    assert.equal(await read({ file: path.join(world, 'outside.jsonl') }), null);
    assert.equal(await read({ sessionIdentity: { ...bound.sessionIdentity, ino: -1 }, file }), null);
    fs.writeFileSync(file, payload(path.join(world, 'peer')));
    assert.equal(await read(), null);
    fs.writeFileSync(file, payload(world, require('node:crypto').randomUUID()));
    assert.equal(await read(), null);
    fs.writeFileSync(file, payload());
    const other = path.join(root, path.basename(file));
    fs.copyFileSync(file, other);
    await assert.rejects(read, { code: 'session_lookup_unconfirmed' });
    fs.unlinkSync(other);
    fs.renameSync(file, other);
    fs.symlinkSync(other, file);
    assert.deepEqual((await listed()).runtimeHistory, []);
    assert.equal(await read({ file }), null);
    fs.unlinkSync(file);
    fs.linkSync(other, file);
    assert.equal(await read({ file }), null);
    fs.unlinkSync(file);
    fs.renameSync(other, file);
    fs.renameSync(bucket, path.join(world, 'external'));
    fs.symlinkSync(path.join(world, 'external'), bucket, 'dir');
    assert.equal(await read({ file }), null);
  });
  assert.equal(typeof registry.openProjectSession,'function','ordinary sessions require owner-scoped runtime binding');
  const a=await registry.openProjectSession({workspace,sessionId:'native-A',sessionLocator:null,sessionName:'A'});await tick();
  const b=await registry.openProjectSession({workspace,sessionId:'native-B',sessionLocator:null,sessionName:'B'});await tick();
  const ao=registry.getOwner(a.conversationId),bo=registry.getOwner(b.conversationId);
  await check('opened-session display seed is not treated as a confirmed Pi native name',()=>{const call=titleCalls.find(c=>c.name==='A');assert.ok(call,'title resolution did not see the seeded record');assert.equal(call.confirmed,false);assert.equal(call.source,'seed');});
  await check('a get_state native name upgrades the record to confirmed',async()=>{nativeNameForGetState='Pi 原生 A';await registry.read(ao,{type:'get_state'});const call=titleCalls.filter(c=>c.name==='Pi 原生 A').at(-1);assert.ok(call,'title resolution did not see the confirmed native name');assert.equal(call.confirmed,true);assert.equal(call.source,'native');});
  await check('ordinary A/B get independent native sessions at the exact same cwd',()=>{assert.equal(children.length,2);assert.equal(children[0].context.cwd,children[1].context.cwd);assert.notEqual(ao.runtimeId,bo.runtimeId);assert.equal(ao.sessionId,'native-A');assert.equal(bo.sessionId,'native-B');});
  await check('opening the same native session twice returns its existing owner',async()=>{const again=await registry.openProjectSession({workspace,sessionId:'native-B',sessionLocator:null});assert.equal(again.conversationId,b.conversationId);assert.equal(children.length,2);});
  await check('two same-cwd tasks enter separate children; duplicate prompt remains blocked per session',async()=>{
   await registry.command(ao,{type:'prompt',message:'task A'});await registry.command(bo,{type:'prompt',message:'task B'});
   await assert.rejects(()=>registry.command(ao,{type:'prompt',message:'duplicate'}),e=>e.code==='runtime_busy');assert.equal(children[0].commands[0].message,'task A');assert.equal(children[1].commands[0].message,'task B');
  });
  await check('closing A retains B workspace occupancy and live control',async()=>{await registry.close(ao);assert.equal(registry.inUse(world),true);await registry.command(bo,{type:'abort'});assert.equal(registry.getOwner(b.conversationId).runtimeId,bo.runtimeId);});
  await registry.close(bo);
  await check('sharing requires guard admission, not a deleted lease check',async()=>{shared=false;await assert.rejects(()=>registry.openProjectSession({workspace,sessionId:'native-C'}),e=>e.code==='tool_guard_unavailable');assert.equal(children.length,2);});
  shared=true;
  await check('five ordinary sessions at the same cwd run independently without extra confirmation',async()=>{
   const opened=[];
   for(const native of ['C','D','E','F','G'])opened.push(await registry.openProjectSession({workspace,sessionId:'native-'+native}));
   await tick();const owners=opened.map(item=>registry.getOwner(item.conversationId));
   await Promise.all(owners.map(owner=>registry.command(owner,{type:'prompt',message:'parallel '+owner.sessionId,id:'same'})));
   assert.equal(registry.liveCount(),5);assert.equal(registry.runningCount(),5);assert.equal(registry.inUse(world),true);
   assert.equal(new Set(owners.map(owner=>owner.runtimeId)).size,5);
   const report=registry.restartImpact(owners[0]);assert.equal(report.impact.turn,true);
   const changed=await registry.restart(owners[0],{version:report.version,confirmed:true});await tick();assert.notEqual(changed.owner.runtimeId,owners[0].runtimeId);
   assert.equal(registry.liveCount(),5);assert.equal(registry.runningCount(),4);
   assert.deepEqual(owners.slice(1).map(owner=>registry.getOwner(owner.conversationId)),owners.slice(1));
  });
  // Match production's split authority: initial worktree admission must never
  // resolve a project-* identity; only a stored project resume target may use
  // the ordinary resolver, which rechecks registration/epoch/native ownership.
  const {createOrdinarySessions,isProjectWorkspace}=await import('../server/ordinary-sessions.js');
  const cwd=path.join(world,'resume-project');fs.mkdirSync(cwd);
  const projects=[{path:cwd}],spawned=[];let primary=null,guard=true,maintenance=false,external=0,worktreeCalls=0,takeover=false,resuming;
  const ordinary=createOrdinarySessions({getProjects:()=>projects,resolveRoot:async p=>p,currentNative:async()=>primary});
  const resumeOptions={dataDir:path.join(world,'resume-data'),validateWorkspace:ordinary.validate,
   beforeStart:()=>maintenance?'maintenance':null,externalCount:()=>external,
   admission:(args,action,target)=>{
    if(target&&isProjectWorkspace(target.workspace))return ordinary.withResume(target,action);
    worktreeCalls++;throw Object.assign(Error('unknown_workspace'),{code:'unknown_workspace'});
   },sharedAdmission:async()=>{if(!guard)throw Object.assign(Error('tool_guard_unavailable'),{code:'tool_guard_unavailable'});if(takeover)primary='native-resume';return ()=>guard;},
   factory:async(context,emit)=>{let disposed=false;const child={context,start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},
    request:async()=>({sessionId:context.sessionId||'native-resume',sessionName:''}),getState:()=>({state:'ready'}),send(){},
    sessionLocator:async()=>context.sessionLocator,
    dispose:async()=>{disposed=true;},cleanupConfirmed:()=>disposed};spawned.push(child);return child;}};
  resuming=createRuntimeRegistry(resumeOptions);
  try{
   const w=await ordinary.workspaceFor(cwd),opened=await resuming.openProjectSession({workspace:w,sessionId:'native-resume'});await tick();
   const previous=resuming.getOwner(opened.conversationId);
   await check('restart cannot retire an active owner when Classic has taken the native session or maintenance blocks launch',async()=>{
    for(const reason of ['session_in_use','maintenance']) {
     primary=reason==='session_in_use'?previous.sessionId:null;maintenance=reason==='maintenance';
     try {
      await assert.rejects(()=>resuming.restart(previous),{code:reason});
      assert.deepEqual(resuming.getOwner(opened.conversationId),previous);
      assert.equal(resuming.getAdapter(previous),spawned[0]);assert.equal(spawned.length,1);
     } finally {primary=null;maintenance=false;}
    }
   });
   await check('project restart reuses ordinary authority and native session, not worktree admission',async()=>{
    const restarted=await resuming.restart(previous);await tick();const current=resuming.getOwner(opened.conversationId);
    assert.equal(restarted.ok,true);assert.equal(current.sessionId,previous.sessionId);assert.notEqual(current.runtimeId,previous.runtimeId);
    assert.notEqual(current.runtimeGeneration,previous.runtimeGeneration);assert.equal(worktreeCalls,0);assert.equal(spawned.length,2);
    await assert.rejects(()=>resuming.command(previous,{type:'get_state'}),e=>e.code==='stale_runtime');
   });
   await resuming.close(resuming.getOwner(opened.conversationId));
   await check('project resume refuses a native session now owned by Classic without spawning',async()=>{
    primary='native-resume';await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='session_in_use');primary=null;
    assert.equal(spawned.length,2);assert.equal(resuming.liveCount(),0);
   });
   await check('unconfirmed Classic native identity cannot authorize a project resume',async()=>{
    primary=undefined;try{await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='session_unavailable');assert.equal(spawned.length,2);}
    finally{primary=null;}
   });
   await check('project resume rechecks project registration before creating a replacement',async()=>{
    projects.length=0;await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='unknown_project');projects.push({path:cwd});
    assert.equal(spawned.length,2);
   });
   await check('project resume rejects replacement directory epochs instead of rebinding',async()=>{
    fs.renameSync(cwd,cwd+'-old');fs.mkdirSync(cwd);
    try{await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='stale_workspace');assert.equal(spawned.length,2);}
    finally{fs.rmdirSync(cwd);fs.renameSync(cwd+'-old',cwd);}
   });
   await check('project resume retains tool guard and maintenance gates without a count quota',async()=>{
    guard=false;await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='tool_guard_unavailable');guard=true;
    maintenance=true;await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='maintenance');maintenance=false;
    assert.equal(spawned.length,2);
   });
   await check('Classic native takeover during shared admission is rechecked before child creation',async()=>{
    takeover=true;
    try{await assert.rejects(()=>resuming.resume(opened.conversationId),e=>e.code==='session_in_use');assert.equal(spawned.length,2);}
    finally{takeover=false;primary=null;}
   });
   await check('Classic external count does not prevent ordinary recovery',async()=>{
    external=30;
    try{const result=await resuming.resume(opened.conversationId);await tick();assert.equal(result.ok,true);
     assert.equal(resuming.snapshot().totalCount,31);assert.equal(spawned.length,3);
     await resuming.close(resuming.getOwner(opened.conversationId));
    }finally{external=0;}
   });
   await resuming.dispose();resuming=createRuntimeRegistry(resumeOptions);
   await check('backend restart keeps project dormant until explicitly resumed with fresh owner',async()=>{
    const snapshot=resuming.snapshot();assert.equal(snapshot.items.length,1);assert.equal(snapshot.items[0].owner,null);assert.equal(snapshot.liveCount,0);
    const restored=await resuming.resume(opened.conversationId);await tick();const current=resuming.getOwner(opened.conversationId);
    assert.equal(restored.ok,true);assert.equal(current.sessionId,previous.sessionId);assert.notEqual(current.backendInstance,previous.backendInstance);
    assert.equal(spawned.length,4);assert.equal(worktreeCalls,0);
   });
   await check('an unrelated missing registered project cannot block target project restoration',async()=>{
    await resuming.close(resuming.getOwner(opened.conversationId));projects.unshift({path:path.join(world,'offline-project')});
    const restored=await resuming.resume(opened.conversationId);await tick();assert.equal(restored.ok,true);
    assert.equal(resuming.getOwner(opened.conversationId).sessionId,previous.sessionId);assert.equal(spawned.length,5);
   });
   await check('a missing project is unavailable for both resume and new chat and is never recreated', async () => {
    const cwd = projects[0].path;
    const unavailable = error => error.code === 'workspace_unavailable';
    await assert.rejects(ordinary.withResume({workspace:{...workspace,cwd}}, () => assert.fail('admitted')), unavailable);
    await assert.rejects(ordinary.open({project:cwd,requestId:require('node:crypto').randomUUID(),readOnly:true,reuseDraft:true}), unavailable);
    assert.equal(fs.existsSync(cwd),false);
    assert.equal(spawned.length,5);
   });
  }finally{await resuming.dispose();}
  let enterShared, releaseShared;
  const entered = new Promise(resolve => { enterShared = resolve; });
  const sharedGate = new Promise(resolve => { releaseShared = resolve; });
  const isolatedRoot=path.join(world,'unrelated');fs.mkdirSync(isolatedRoot);
  const unrelated={...workspace,workspaceId:'project-unrelated',cwd:isolatedRoot,root:isolatedRoot};
  let holdShared=false;
  const isolated=createRuntimeRegistry({...resumeOptions,dataDir:path.join(world,'selection-data'),
   admission:(_args,action,target)=>action(target.workspace),
   validateWorkspace:async()=>{},
   sharedAdmission:async w=>{if(holdShared&&w===workspace){enterShared();await sharedGate;}return ()=>true;}});
  try{
   await check('history-only registration persists a reusable record without spawning or taking a lease',async()=>{
    const count=spawned.length;
    const sessionLocator=path.join(world,'retained.jsonl');
    fs.writeFileSync(sessionLocator,JSON.stringify({type:'session',version:3,id:'native-retained',cwd:workspace.cwd,timestamp:new Date().toISOString()})+'\n');
    const st=fs.statSync(sessionLocator);
    const args={workspace,sessionId:'native-retained',sessionLocator,sessionIdentity:{dev:st.dev,ino:st.ino,birthtimeMs:st.birthtimeMs},readOnly:true};
    const registered=await isolated.openProjectSession(args);
    const again=await isolated.openProjectSession(args);
    assert.equal(registered.conversationId,again.conversationId);
    assert.equal(registered.backendInstance,isolated.snapshot().backendInstance);
    assert.equal(again.backendInstance,registered.backendInstance);
    assert.equal(registered.item.lifecycle,'dormant');
    assert.equal(registered.owner,null);
    assert.equal(isolated.historyTarget(registered.conversationId).sessionLocator,sessionLocator);
    const disk=JSON.parse(fs.readFileSync(path.join(world,'selection-data','conversations.json'),'utf8'));
    assert.equal(disk.items[0].conversationId,registered.conversationId);
    assert.equal(spawned.length,count);
    assert.equal(isolated.inUse(world),false);
    assert.equal(isolated.ownsNativeSession(args.sessionId),false);
   });
   await check('shared proof for a pending resume keeps unrelated focus available and coalesces repeated resume',async()=>{
    const other=await isolated.openProjectSession({workspace:unrelated,sessionId:'native-unrelated'});await tick();
    const dormant=isolated.snapshot().items.find(item=>item.nativeSessionId==='native-retained');
    holdShared=true;
    const count=spawned.length;
    const first=isolated.resume(dormant.conversationId), second=isolated.resume(dormant.conversationId);
    try {
     await entered;
     assert.equal(isolated.ownsNativeSession(dormant.nativeSessionId),true,'startup must reserve its native UUID');
     const focus=isolated.focus(isolated.getOwner(other.conversationId));
     const completion=await Promise.race([focus,new Promise(resolve=>setTimeout(()=>resolve(null),1000))]);
     assert.equal(completion?.ok,true,'unrelated focus waited for the shared proof');
     assert.equal(spawned.length,count);
    } finally { releaseShared(); await Promise.allSettled([first,second]); }
    const [a,b]=await Promise.all([first,second]);await tick();
    assert.equal(a.owner.runtimeId,b.owner.runtimeId);
    assert.equal(spawned.length,count+1);
    const copy=await isolated.openProjectSession({workspace:unrelated,sessionId:dormant.nativeSessionId,readOnly:true});
    await assert.rejects(()=>isolated.resume(copy.conversationId),e=>e.code==='session_in_use');
    assert.equal(spawned.length,count+1);
   });
   await check('replacing a pinned native file leaves its dormant identity untouched and starts no adapter',async()=>{
    const file=path.join(world,'replaced.jsonl'), sessionId='native-replaced';
    const header=JSON.stringify({type:'session',version:3,id:sessionId,cwd:workspace.cwd,timestamp:new Date().toISOString()})+'\n';
    fs.writeFileSync(file,header);
    const stat=fs.statSync(file), sessionIdentity={dev:stat.dev,ino:stat.ino,birthtimeMs:stat.birthtimeMs};
    const opened=await isolated.openProjectSession({workspace,sessionId,sessionLocator:file,sessionIdentity,readOnly:true});
    fs.renameSync(file,file+'.original'); fs.writeFileSync(file,header,{flag:'wx'});
    const count=spawned.length;
    await assert.rejects(()=>isolated.resume(opened.conversationId),e=>e.code==='session_unavailable');
    assert.equal(spawned.length,count);
    assert.deepEqual(isolated.historyTarget(opened.conversationId).sessionIdentity,sessionIdentity);
    assert.equal(isolated.getOwner(opened.conversationId),null);
   });
  }finally{releaseShared();await isolated.dispose();}
  let nativeHistory = null;
  let nativeTitle = '';
  let emitTitleSession;
  const titles = createRuntimeRegistry({
   dataDir:path.join(world,'title-data'),sharedAdmission:async()=>()=>true,
   sessionTitle:{readHistoryTitle:target=>{
    assert.equal(target.sessionLocator,nativeHistory);
    assert.equal(target.sessionId,'native-title');
    assert.ok(target.sessionIdentity.ino);
    return fs.readFileSync(target.sessionLocator,'utf8');
   }},
   factory:async(_context,emit)=>{
    emitTitleSession=emit;
    let disposed=false;
    return {start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},getState:()=>({state:'ready'}),
     request:async()=>({sessionId:'native-title',sessionName:nativeTitle}),sessionLocator:async()=>nativeHistory,
     dispose:async()=>{disposed=true;},cleanupConfirmed:()=>disposed};
   },
  });
  try {
   await check('first verified native history supplies a durable fallback below native naming',async()=>{
    const args={workspace,requestId:require('node:crypto').randomUUID(),readOnly:true};
    const opened=await titles.openProjectSession(args);
    assert.equal((await titles.openProjectSession(args)).conversationId,opened.conversationId);
    assert.equal(opened.owner,null);
    assert.equal(opened.item.lifecycle,'dormant');
    assert.equal(opened.item.nativeSessionId,null);
    assert.equal(titles.liveCount(),0);
    await titles.resume(opened.conversationId);await tick();
    assert.equal(titles.snapshot().items.length,1);
    assert.equal(titles.snapshot().items[0].hasHistory,false);
    nativeHistory=path.join(world,'recorded-title.jsonl');
    fs.writeFileSync(nativeHistory,'My first question');
    emitTitleSession({type:'agent_settled',bridgeRun:1});await tick();
    let item=titles.snapshot().items[0];
    assert.equal(item.hasHistory,true);
    assert.equal(item.title,'My first question');
    assert.equal(item.titleSource,'fallback');
    assert.equal(titles.historyTarget(opened.conversationId).title,item.title);
    const disk=JSON.parse(fs.readFileSync(path.join(world,'title-data','conversations.json'),'utf8'));
    assert.equal(disk.items[0].sessionName,item.title);
    assert.equal(disk.items[0].nameSource,'seed');
    assert.equal(Object.hasOwn(disk.items[0],'fallbackTitle'),false);
    nativeTitle='Explicit native title';
    await titles.read(item.owner,{type:'get_state'});
    item=titles.snapshot().items[0];
    assert.equal(item.title,nativeTitle);
   });
  } finally { await titles.dispose(); }
  /* 分叉收尾回归：分支 RPC 成功后 retire 失败（cleanup 未确认）不得把
   * live.branching 留在 true —— 否则 close/restart 被 resolve 的 runtime_busy
   * 挡死，租约永久占用，同工作区新建会话全部 session_in_use。 */
  let cleanupConfirmed = false;
  let emitBranchSession;
  const branchLocatorFile=path.join(world,'source.jsonl');
  const branchCopyFile=path.join(world,'copy.jsonl');
  const branchLocators={'native-branch-source':branchLocatorFile,'native-branch-copy':branchCopyFile};
  const branched = createRuntimeRegistry({
   dataDir:path.join(world,'branch-data'),sharedAdmission:async()=>()=>true,
   factory:async(context,emit)=>{
    emitBranchSession=emit;
    return {start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},getState:()=>({state:'ready'}),
     request:async()=>({sessionId:context.sessionId||'native-branch-source',sessionName:''}),
     sessionLocator:async state=>branchLocators[state?.sessionId]||null,
     branchNative:async()=>({state:{sessionId:'native-branch-copy',sessionFile:branchCopyFile,sessionName:''}}),
     dispose:async()=>{},cleanupConfirmed:()=>cleanupConfirmed};
   },
  });
  try {
   await check('branch cleanup failure releases the branch marker so close/restart can finish cleanup',async()=>{
    const locator=branchLocatorFile;
    fs.writeFileSync(locator,JSON.stringify({type:'session',version:3,id:'native-branch-source',cwd:workspace.cwd,timestamp:new Date().toISOString()})+'\n');
    fs.writeFileSync(branchCopyFile,JSON.stringify({type:'session',version:3,id:'native-branch-copy',cwd:workspace.cwd,timestamp:new Date().toISOString()})+'\n');
    const st=fs.statSync(locator);
    const opened=await branched.openProjectSession({workspace,sessionId:'native-branch-source',sessionLocator:locator,
     sessionIdentity:{dev:st.dev,ino:st.ino,birthtimeMs:st.birthtimeMs},sessionName:'source'});await tick();
    const owner=branched.getOwner(opened.conversationId);
    assert.ok(owner,'source must reach ready with a bound owner before branching');
    await assert.rejects(()=>branched.branch(owner,{type:'clone'}),e=>e.code==='cleanup_pending');
    const fresh=branched.getOwner(opened.conversationId);
    assert.ok(fresh,'cleanup failure must keep the conversation listed with a fresh owner');
    assert.equal(fresh.sessionId,'native-branch-source');
    await assert.rejects(()=>branched.resume(opened.conversationId),e=>e.code==='workspace_in_use');
    cleanupConfirmed=true;
    await branched.close(fresh);
    assert.equal(branched.inUse(world),false);
    assert.equal(branched.liveCount(),0);
    const reopened=await branched.openProjectSession({workspace,sessionId:'native-branch-source',sessionLocator:locator,
     sessionIdentity:{dev:st.dev,ino:st.ino,birthtimeMs:st.birthtimeMs},sessionName:'source'});
    assert.equal(reopened.conversationId,opened.conversationId);
    assert.ok(reopened.owner,'a failed branch cleanup must not wedge the workspace lease');
   });
   await check('confirmed clone registers a distinct, resumable copy and preserves the original identity',async()=>{
    await tick();
    const source=branched.snapshot().items.find(item=>item.nativeSessionId==='native-branch-source');
    const copy=await branched.branch(source.owner,{type:'clone'});await tick();
    assert.equal(copy.ok,true);
    assert.notEqual(copy.conversationId,source.conversationId);
    assert.equal(copy.item.nativeSessionId,'native-branch-copy');
    assert.equal(copy.item.lifecycle,'dormant');
    assert.equal(copy.item.hasHistory,true);
    assert.deepEqual(copy.item.workspace,source.workspace);
    await branched.resume(copy.conversationId);await tick();
    assert.equal(branched.getOwner(copy.conversationId).sessionId,'native-branch-copy');
    assert.equal(branched.getOwner(source.conversationId).sessionId,'native-branch-source');
    await branched.close(branched.getOwner(copy.conversationId));
   });
   await check('unflushed branch proof lives in a side-car, keeping the manifest shape rollback-compatible',async()=>{
    cleanupConfirmed=true;
    const uuid='123e4567-e89b-42d3-a456-426614174000';
    const data=path.join(world,'branch-data');
    /* 直接登记一条带 side-car 的待落盘分支记录，验证三件事：
     * 1. manifest 不含 unflushedBranch（旧版本白名单不破坏）
     * 2. side-car 文件存在且形状受控
     * 3. 重新构造 registry 时 side-car 恢复内存标记、刷新后随身份落盘清除 */
    const opened=await branched.openProjectSession({workspace,sessionId:uuid,sessionLocator:null,sessionIdentity:null,
     sessionName:'copy',readOnly:true,unflushedBranch:true});
    const manifestText=fs.readFileSync(path.join(data,'conversations.json'),'utf8');
    assert.equal(manifestText.includes('unflushedBranch'),false,'manifest must keep the rollback-compatible shape');
    const sidecar=path.join(data,'branch-pending',opened.conversationId);
    assert.equal(fs.existsSync(sidecar),true,'branch proof must be durable outside the manifest');
    assert.equal(fs.lstatSync(sidecar).isSymbolicLink(),false);
    const {createRuntimeRegistry:recreate}=await import('../server/runtime-registry.js');
    const reloaded=recreate({dataDir:data,sharedAdmission:async()=>()=>true,
     factory:async(_context,emit)=>({start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},getState:()=>({state:'ready'}),
      request:async()=>({sessionId:uuid,sessionName:''}),sessionLocator:async()=>branchCopyFile,
      dispose:async()=>{},cleanupConfirmed:()=>true})});
    try {
     const item=reloaded.snapshot().items.find(entry=>entry.conversationId===opened.conversationId);
     assert.ok(item,'reloaded registry must list the side-car backed record');
     const resumed=await reloaded.resume(opened.conversationId);await tick();
     assert.equal(resumed.ok,true);
     await tick();await tick();
     const itemAfter=reloaded.snapshot().items.find(entry=>entry.conversationId===opened.conversationId);
     assert.equal(itemAfter?.nativeSessionId,uuid);
     assert.equal(fs.existsSync(sidecar),false,'identity landing must clear the side-car proof');
     const manifestAfter=fs.readFileSync(path.join(data,'conversations.json'),'utf8');
     assert.equal(manifestAfter.includes('unflushedBranch'),false);
    } finally { await reloaded.dispose().catch(()=>{}); }
   });
  } finally { await branched.dispose().catch(()=>{}); }
  const draftData=path.join(world,'draft-data'),draftChildren=[];
  let rejectDraft=false,disconnectDraft=false,interruptDraft=false,connected=true,metadataDuringSend=null;
  const draftOptions={dataDir:draftData,validateWorkspace:async()=>{},sharedAdmission:async()=>()=>true,
   beforeCommand:()=>rejectDraft?'maintenance':null,
   factory:async(context,emit)=>{
    let disposed=false;
    const child={context,emit,commands:[],start(){emit({type:'bridge_status',state:'ready',bridgeRun:1});},
     request:async()=>({sessionId:context.sessionId||'native-'+context.owner.conversationId,sessionName:''}),
     getState:()=>({state:'ready'}),sessionLocator:async()=>null,
     async send(command,{beforeSend}={}){
      if(disconnectDraft)throw Object.assign(Error('fixture preflight rejection'),{code:'tool_guard_unavailable'});
      if(interruptDraft)connected=false;
      beforeSend?.();
      metadataDuringSend=JSON.parse(fs.readFileSync(path.join(draftData,'conversations.json'),'utf8'));
      child.commands.push(command);
     },dispose:async()=>{disposed=true;},cleanupConfirmed:()=>disposed};
    draftChildren.push(child);return child;
   }};
  let drafts=createRuntimeRegistry(draftOptions);
  try{
   const args={workspace,requestId:require('node:crypto').randomUUID(),readOnly:true};
   const fresh=await drafts.openProjectSession(args);
   const disk=()=>JSON.parse(fs.readFileSync(path.join(draftData,'conversations.json'),'utf8')).items;
   await check('a new unsent ordinary session is an in-memory draft, not permanent history',()=>{
    assert.equal(fresh.item.provisional,true);
    assert.equal(disk().some(item=>item.conversationId===fresh.conversationId),false);
    assert.equal(drafts.snapshot().items.length,1);
   });
   await check('repeated draft registration is idempotent without merging independent drafts',async()=>{
    const again=await drafts.openProjectSession(args);
    const another=await drafts.openProjectSession({...args,requestId:require('node:crypto').randomUUID()});
    assert.equal(again.conversationId,fresh.conversationId);
    assert.notEqual(another.conversationId,fresh.conversationId);
    assert.equal(drafts.snapshot().items.length,2);
    assert.equal(disk().length,0);
   });
   await drafts.resume(fresh.conversationId);await tick();
   const owner=drafts.getOwner(fresh.conversationId);
   await check('startup native identity binding and read-only commands do not persist the draft',async()=>{
    await drafts.read(owner,{type:'get_state'});
    assert.ok(owner.sessionId);
    assert.equal(drafts.snapshot().items.find(item=>item.conversationId===fresh.conversationId).provisional,true);
    assert.equal(disk().length,0);
   });
   await check('rejected and disconnected sends leave the unsent draft transient',async()=>{
    rejectDraft=true;
    await assert.rejects(()=>drafts.command(owner,{type:'prompt',message:'blocked'}),error=>error.code==='maintenance');
    rejectDraft=false;disconnectDraft=true;
    try{await assert.rejects(()=>drafts.command(owner,{type:'prompt',message:'not admitted'}),error=>error.code==='tool_guard_unavailable');}
    finally{disconnectDraft=false;}
    await assert.rejects(()=>drafts.command(owner,{type:'prompt',message:'  '}),error=>error.code==='empty_message');
    assert.equal(disk().length,0);
    assert.equal(draftChildren[0].commands.length,0);
   });
   await check('a connection lost during adapter admission cannot promote or send the draft',async()=>{
    interruptDraft=true;
    try{await assert.rejects(()=>drafts.command(owner,{type:'prompt',message:'lost connection'},
     {requestConnected:()=>connected}),error=>error.code==='cancelled');}
    finally{interruptDraft=false;connected=true;}
    assert.equal(disk().length,0);
    assert.equal(draftChildren[0].commands.length,0);
   });
   await check('metadata write failure restores provisional state and prevents transport',async()=>{
    const manifest=path.join(draftData,'conversations.json'),backup=manifest+'.fixture-backup';
    fs.renameSync(manifest,backup);fs.mkdirSync(manifest);
    try{await assert.rejects(()=>drafts.command(owner,{type:'prompt',message:'must not send without durable identity'}),error=>error.code==='metadata_write_failed');}
    finally{fs.rmdirSync(manifest);fs.renameSync(backup,manifest);}
    assert.equal(disk().length,0);
    assert.equal(draftChildren[0].commands.length,0);
    assert.equal(drafts.snapshot().items.find(item=>item.conversationId===fresh.conversationId).provisional,true);
   });
   await check('the local capture command does not turn the draft into conversation history',async()=>{
    await drafts.command(owner,{type:'prompt',message:'/gui-capture disable'});
    assert.equal(disk().length,0);
    assert.equal(drafts.snapshot().items.find(item=>item.conversationId===fresh.conversationId).provisional,true);
   });
   await check('first admitted content is persisted before transport and remains after a model failure',async()=>{
    await drafts.command(owner,{type:'prompt',id:'first-draft-send',message:'first real content'});
    assert.equal(metadataDuringSend.items.some(item=>item.conversationId===fresh.conversationId),true);
    assert.equal(disk().length,1);
    assert.equal(Object.hasOwn(disk()[0],'provisional'),false,'manifest shape must stay rollback-compatible');
    assert.equal(drafts.snapshot().items.find(item=>item.conversationId===fresh.conversationId).provisional,false);
    draftChildren[0].emit({type:'response',command:'prompt',id:'first-draft-send',success:false});
    assert.equal(disk().length,1,'a sent but failed attempt must retain its identity');
   });
   await check('concurrent New Chat registrations reserve one read-only project draft across clients',async()=>{
    const makeArgs=()=>({workspace,requestId:require('node:crypto').randomUUID(),readOnly:true,reuseDraft:true});
    const [a,b]=await Promise.all([drafts.openProjectSession(makeArgs()),drafts.openProjectSession(makeArgs())]);
    assert.equal(a.conversationId,b.conversationId);
    assert.equal(a.item.projectDraft,true);
    assert.equal(a.item.owner,null);
    assert.equal(a.item.reusableDraft,true);
    assert.equal(disk().some(item=>item.conversationId===a.conversationId && !item.sessionId && !item.sessionLocator),true);
   });
   const legacy=await drafts.openProjectSession({workspace,sessionId:'legacy-native-without-file',readOnly:true});
   await check('existing native identities with unavailable history stay durable instead of being guessed empty',()=>{
    assert.equal(legacy.item.provisional,false);
    assert.equal(disk().some(item=>item.conversationId===legacy.conversationId),true);
   });
   await drafts.dispose();drafts=createRuntimeRegistry(draftOptions);
   await check('backend restart retains the reusable GUI draft without inventing native history',()=>{
    const items=drafts.snapshot().items;
    assert.equal(items.length,3);
    assert.equal(items.some(item=>item.conversationId===fresh.conversationId),true);
    assert.equal(items.some(item=>item.conversationId===legacy.conversationId),true);
    assert.equal(items.filter(item=>item.provisional===false).length,2);
    assert.equal(items.filter(item=>item.provisional && item.reusableDraft && !item.nativeSessionId && !item.owner).length,1);
   });
   for (const boundary of ['admission','profile','factory','start','resume','open']) {
    await check('draft index revoked during '+boundary+' fails closed and releases its lease',async()=>{
     const dataDir=path.join(world,'cut-'+boundary), file=path.join(dataDir,'project-drafts.json');
     let created=0,started=0,disposed=0,revoked=false;
     const cut=async phase=>{
      await tick();
      if(phase===boundary&&!revoked){
       revoked=true;
       if(phase==='factory')fs.writeFileSync(file,'{broken');else fs.unlinkSync(file);
      }
     };
     const registry=createRuntimeRegistry({...draftOptions,dataDir,
      sharedAdmission:async()=>{await cut('admission');return ()=>true;},
      resolveExecutionProfile:async()=>{await cut('profile');return null;},
      factory:async(context,emit)=>{
       created++;await cut('factory');
       let closed=false;
       return {async start(){started++;await cut('start');emit({type:'bridge_status',state:'ready',bridgeRun:1});},
        getState:()=>({state:'ready'}),request:async()=>({sessionId:'cut-'+boundary}),
        sessionLocator:async()=>null,dispose:async()=>{closed=true;disposed++;},cleanupConfirmed:()=>closed};
      }});
     try{
      const requestId=require('node:crypto').randomUUID();
      const {conversationId:id}=await registry.openProjectSession({workspace,requestId,readOnly:true,freshDraft:true});
      const original=fs.readFileSync(file),manifest=fs.readFileSync(path.join(dataDir,'conversations.json'));
      const reuse=['resume','open'].includes(boundary);
      if(reuse){await registry.resume(id);await tick();await tick();await cut(boundary);}
      const result=boundary==='open'?registry.openProjectSession({workspace,requestId}):registry.resume(id);
      await assert.rejects(result,error=>error.code==='draft_unavailable');
      for(let i=0;i<10&&registry.liveCount();i++)await tick();
      assert.ok(revoked);
      assert.equal(created,['admission','profile'].includes(boundary)?0:1);
      assert.equal(started,reuse||boundary==='start'?1:0);
      assert.equal(disposed,created);
      assert.equal(registry.liveCount(),0);
      assert.equal(registry.inUse(workspace.root),false);
      assert.equal(registry.getOwner(id),null);
      if(boundary==='factory')assert.equal(fs.readFileSync(file,'utf8'),'{broken');
      else assert.equal(fs.existsSync(file),false);
      assert.deepEqual(fs.readFileSync(path.join(dataDir,'conversations.json')),manifest);
      const history=await registry.openProjectSession({workspace,sessionId:'unrelated-'+boundary});
      assert.ok(history.owner);
      await registry.close(history.owner);
      fs.writeFileSync(file,original);
      assert.ok((await registry.resume(id)).owner,'restoring the proof permits an explicit retry');
     }finally{await registry.dispose();}
    });
   }
   await check('unused primary reservations roll back across restart without releasing a newer claim',async()=>{
    const args=()=>({workspace,requestId:require('node:crypto').randomUUID(),readOnly:true});
    const opts={...draftOptions,dataDir:fs.mkdtempSync(path.join(draftData,'rollback-'))};
    const isolated=createRuntimeRegistry(opts);
    const fresh=await isolated.openProjectSession({...args(),freshDraft:true});
    const slot=await isolated.openProjectSession({...args(),reuseDraft:true});
    for(const row of [fresh,slot]){
      const cancel=isolated.preservePrimaryDraft(row.conversationId);
      assert.equal(cancel(),true);
      assert.equal(cancel(),false);
    }
    const held=await isolated.openProjectSession({...args(),freshDraft:true});
    const obsolete=isolated.preservePrimaryDraft(held.conversationId);
    isolated.preservePrimaryDraft(held.conversationId);
    assert.equal(obsolete(),false);
    await isolated.dispose();
    const restored=createRuntimeRegistry(opts);
    assert.equal(restored.snapshot().items.filter(item=>item.primaryHistory).length,1);
    await restored.discardDraft(fresh.conversationId);
    assert.equal((await restored.openProjectSession({...args(),reuseDraft:true})).conversationId,slot.conversationId);
    await restored.dispose();
   });
   await check('external-first ownership survives a rejected first Pi prompt after provisional promotion',async()=>{
    const opts={...draftOptions,dataDir:fs.mkdtempSync(path.join(draftData,'promote-'))};
    const registry=createRuntimeRegistry(opts);
    try{
     const fresh=await registry.openProjectSession({workspace,requestId:require('node:crypto').randomUUID(),readOnly:true,freshDraft:true});
     registry.preservePrimaryDraft(fresh.conversationId);
     await registry.resume(fresh.conversationId);await tick();
     const owner=registry.getOwner(fresh.conversationId);
     assert.ok(owner.sessionId);
     await registry.command(owner,{type:'prompt',id:'handoff',message:'first Pi handoff'});
     draftChildren.at(-1).emit({type:'response',command:'prompt',id:'handoff',success:false});
     assert.equal(registry.snapshot().items[0].provisional,false);
     assert.equal(registry.ownsPrimaryDraft(owner),true);
     assert.equal(registry.ownsPrimaryDraft({...owner,sessionId:'replacement'}),false);
    }finally{await registry.dispose();}
   });
   await check('external-first drafts survive restart and cannot be discarded or reused',async()=>{
    const args=()=>({workspace,requestId:require('node:crypto').randomUUID(),readOnly:true});
    const opts={...draftOptions,dataDir:fs.mkdtempSync(path.join(draftData,'mixed-'))};
    const isolated=createRuntimeRegistry(opts);
    const fresh=await isolated.openProjectSession({...args(),freshDraft:true});
    const slot=await isolated.openProjectSession({...args(),reuseDraft:true});
    for(const row of [fresh,slot]) isolated.preservePrimaryDraft(row.conversationId);
    await assert.rejects(isolated.discardDraft(fresh.conversationId),{code:'draft_unavailable'});
    assert.notEqual((await isolated.openProjectSession({...args(),reuseDraft:true})).conversationId,slot.conversationId);
    await isolated.dispose();
    const restored=createRuntimeRegistry(opts);
    assert.equal(restored.snapshot().items.filter(item=>item.primaryHistory).length,2);
    await assert.rejects(restored.discardDraft(fresh.conversationId),{code:'draft_unavailable'});
    await restored.dispose();
   });
   await check('separately opened draft identities survive restart without starting Pi',async()=>{
    const makeArgs=()=>({workspace,requestId:require('node:crypto').randomUUID(),readOnly:true,freshDraft:true});
    const before=draftChildren.length, first=makeArgs(), second=makeArgs();
    const reusableArgs={...makeArgs(),freshDraft:false,reuseDraft:true};
    const shared=await drafts.openProjectSession(reusableArgs);
    const [a,b]=await Promise.all([drafts.openProjectSession(first),drafts.openProjectSession(second)]);
    assert.notEqual(a.conversationId,b.conversationId);
    assert.equal(a.item.projectDraft,true);
    assert.equal(b.item.independentDraft,true);
    assert.equal((await drafts.openProjectSession(second)).conversationId,b.conversationId);
    const metadata=path.join(draftData,'conversations.json');
    const {version,items}=JSON.parse(fs.readFileSync(metadata,'utf8'));
    fs.writeFileSync(metadata,JSON.stringify({version,items})); // An older release writes only these fields.
    await drafts.dispose();drafts=createRuntimeRegistry(draftOptions);
    const indexFile=path.join(draftData,'project-drafts.json');
    const original=fs.readFileSync(indexFile);
    const originalManifest=fs.readFileSync(metadata);
    for(const target of [indexFile, metadata]){
      const rename=fs.renameSync;
      fs.renameSync=(from,to)=>{
        if(to===target)throw Object.assign(new Error('injected replacement failure'),{code:'EACCES'});
        return rename(from,to);
      };
      const attempted=makeArgs();
      try {
        await assert.rejects(()=>drafts.openProjectSession(attempted),error=>error.code==='metadata_write_failed');
      } finally { fs.renameSync=rename; }
      assert.deepEqual(fs.readFileSync(metadata),originalManifest);
      const index=JSON.parse(fs.readFileSync(indexFile,'utf8'));
      assert.equal(index.drafts.some(([,request])=>request===attempted.requestId),target===metadata);
      // Restart from the exact cut after publishing only the index. The
      // orphan must be inert. Neither the old manifest nor its peers change.
      await drafts.dispose();drafts=createRuntimeRegistry(draftOptions);
      assert.deepEqual(drafts.snapshot().items.filter(row=>row.independentDraft).map(row=>row.conversationId).sort(),
        [a.conversationId,b.conversationId].sort());
    }
    const { createUploadConversationGuard } = await import('../server/uploads.js');
    const uploadScope=JSON.stringify({conversationId:a.conversationId, workspaceId:workspace.workspaceId, workspaceEpoch:workspace.workspaceEpoch});
    const uploadGuard=()=>createUploadConversationGuard({registry:drafts,withWorkspace:(_identity,fn)=>fn()})(uploadScope);
    assert.ok(await uploadGuard());
    for(const damaged of [null,'{broken',JSON.stringify({version:1,drafts:[]})]){
      await drafts.dispose();
      if(damaged===null)fs.unlinkSync(indexFile);else fs.writeFileSync(indexFile,damaged);
      drafts=createRuntimeRegistry(draftOptions);
      const rows=drafts.snapshot().items;
      assert.ok(rows.some(item=>item.conversationId===legacy.conversationId),'history must survive index failure');
      assert.equal(rows.find(item=>item.conversationId===a.conversationId)?.draftUnavailable,true);
      assert.equal(await uploadGuard(),false,'unverified draft must not authorize a new attachment');
      assert.ok(drafts.workspaceIdentityOf(legacy.conversationId));
      await assert.rejects(()=>drafts.resume(a.conversationId),error=>error.code==='draft_unavailable');
      await assert.rejects(()=>drafts.discardDraft(a.conversationId),error=>error.code==='draft_unavailable');
      await assert.rejects(()=>drafts.openProjectSession(makeArgs()),error=>error.code==='draft_unavailable');
      assert.equal(fs.existsSync(indexFile)?fs.readFileSync(indexFile,'utf8'):null,damaged);
      await drafts.dispose();fs.writeFileSync(indexFile,original);drafts=createRuntimeRegistry(draftOptions);
    }
    assert.ok(await uploadGuard());
    fs.unlinkSync(indexFile);
    try {
      assert.equal(await uploadGuard(),false,'loss of index after boot revokes draft authority');
    } finally { fs.writeFileSync(indexFile,original); }
    const loaded=drafts.snapshot().items.filter(item=>item.independentDraft);
    assert.deepEqual(loaded.map(item=>item.conversationId).sort(),[a.conversationId,b.conversationId].sort());
    assert.ok(loaded.every(item=>item.owner===null&&item.projectDraft&&item.provisional));
    assert.equal((await drafts.openProjectSession({...reusableArgs,requestId:require('node:crypto').randomUUID()})).conversationId,shared.conversationId);
    assert.equal(draftChildren.length,before);
    await assert.rejects(()=>drafts.discardDraft(b.conversationId,()=>false),error=>error.code==='cancelled');
    const discarded=await drafts.discardDraft(b.conversationId);
    assert.equal(discarded.event.type,'runtime_draft_discarded');
    await assert.rejects(()=>drafts.discardDraft(shared.conversationId),error=>error.code==='draft_unavailable');
    await drafts.dispose();drafts=createRuntimeRegistry(draftOptions);
    assert.equal(drafts.snapshot().items.some(item=>item.conversationId===b.conversationId),false);
    assert.equal(drafts.snapshot().items.find(item=>item.conversationId===a.conversationId).projectDraft,true);
    assert.equal(draftChildren.length,before);
   });
  }finally{await drafts.dispose();}
  await check('authenticated runner exit keeps old writers fenced until cleanup and enables explicit history resume',async()=>{
    const {assertSharedSessionTools}=await import('../server/ordinary-sessions.js');
    const disposed=Promise.withResolvers(), launched=[], sent=[];
    const guard=createRuntimeRegistry({dataDir:path.join(world,'runner-exit'),validateWorkspace:async()=>{},
      sharedAdmission:assertSharedSessionTools,factory:async(context,emit)=>{
        let state={state:'ready',piRunning:true,bridgeRun:1},clean=false;
        const index=launched.length;
        const child={start:()=>emit({type:'bridge_status',...state}),getState:()=>state,
          request:async()=>({sessionId:context.sessionId}),send:cmd=>sent.push(cmd.message),
          lostRunner:run=>state.state==='exited'&&!state.piRunning&&state.bridgeRun===run,
          exit:()=>{state={state:'exited',piRunning:false,bridgeRun:1};emit({type:'bridge_status',...state});},
          assertToolGuardReady:async()=>()=>context.isCurrent()&&state.piRunning,
          async dispose(){if(!index)await disposed.promise;clean=true;},cleanupConfirmed:()=>clean};
        launched.push(child);return child;
      }});
    try {
      const lost=await guard.openProjectSession({workspace,sessionId:'lost-native'});await tick();
      const old=guard.getOwner(lost.conversationId);
      await guard.command(old,{type:'prompt',message:'only-once'});
      launched[0].exit();await tick();
      assert.equal(guard.inUse(workspace.root),true);
      assert.equal(guard.snapshot().items[0].cleanupState,'cleaning');
      assert.equal(launched.length,1);
      disposed.resolve();await tick();
      assert.equal(guard.getOwner(lost.conversationId),null);
      assert.equal(guard.inUse(workspace.root),false);
      await guard.resume(lost.conversationId);await tick();
      const fresh=guard.getOwner(lost.conversationId);
      assert.notEqual(fresh.runtimeId,old.runtimeId);assert.equal(fresh.sessionId,old.sessionId);
      await assert.rejects(()=>guard.command(old,{type:'prompt',message:'late'}),{code:'stale_runtime'});
      await guard.command(fresh,{type:'prompt',message:'new-turn'});
      assert.deepEqual(sent,['only-once','new-turn']);
    } finally { disposed.resolve();await guard.dispose(); }
  });
  await check('ten parallel ordinary sessions launch and execute without any concurrency cap', async () => {
    const capRoot = path.join(world, 'cap-ten'); fs.mkdirSync(capRoot);
    const capWs = { ...workspace, projectId: 'cap-project', workspaceId: 'project-cap-project', cwd: capRoot, root: capRoot };
    const capChildren = [];
    const capReg = createRuntimeRegistry({
      dataDir: path.join(world, 'cap-data'),
      validateWorkspace: async () => {},
      sharedAdmission: async () => () => true,
      factory: async (context, emit) => {
        let disposed = false;
        const child = { context, emit, commands: [],
          start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: context.sessionId, sessionName: '' }),
          getState: () => ({ state: 'ready' }),
          send(cmd) { child.commands.push(cmd); },
          abortAndWait: async () => ({ ok: true }),
          dispose: async () => { disposed = true; },
          cleanupConfirmed: () => disposed };
        capChildren.push(child);
        return child;
      },
    });
    try {
      const opened = await Promise.all(Array.from({ length: 12 }, (_, i) =>
        capReg.openProjectSession({ workspace: capWs, sessionId: `native-cap-${i}`, sessionLocator: null, sessionName: `S${i}` })));
      await tick();
      const owners = opened.map(item => capReg.getOwner(item.conversationId));
      await Promise.all(owners.map((o, i) => capReg.command(o, { type: 'prompt', message: `task-${i}` })));
      assert.equal(capReg.liveCount(), 12);
      assert.equal(capReg.runningCount(), 12);
      assert.equal(new Set(owners.map(o => o.runtimeId)).size, 12);
      // After turning idle, sessions remain live and immediately reusable.
      for (const child of capChildren) child.emit({ type: 'agent_settled', bridgeRun: 1 });
      assert.equal(capReg.liveCount(), 12);
      assert.equal(capReg.runningCount(), 0);
      const reused = await capReg.resume(opened[0].conversationId);
      assert.equal(reused.owner.runtimeId, owners[0].runtimeId);
      assert.equal(capChildren.length, 12);
    } finally { await capReg.dispose(); }
  });

  await check('concurrent same-project peer startup failure does not poison sibling resume after clean retirement', async () => {
    const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
    const isoRoot = path.join(world, 'peer-fail-iso'); fs.mkdirSync(isoRoot);
    const isoWs = { ...workspace, projectId: 'iso-p', workspaceId: 'project-iso-p', cwd: isoRoot, root: isoRoot };
    let failFirst = true;
    const isoReg = createRuntimeRegistry({
      dataDir: path.join(world, 'peer-fail-data'),
      admission: (_args, action, target) => action(target.workspace),
      validateWorkspace: async () => {},
      sharedAdmission: (target, others) => assertSharedSessionTools(target, others),
      factory: async (context, emit) => {
        let disposed = false;
        const shouldFail = failFirst && context.sessionId === 'native-fail-peer';
        if (shouldFail) failFirst = false;
        return {
          context,
          assertToolGuardReady: async () => () => !disposed,
          async start() {
            if (shouldFail) throw Object.assign(Error('runtime_start_failed'), { code: 'runtime_start_failed' });
            emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });
          },
          request: async () => ({ sessionId: context.sessionId, sessionName: '' }),
          getState: () => ({ state: 'ready' }),
          send() {},
          abortAndWait: async () => ({ ok: true }),
          dispose: async () => { disposed = true; },
          cleanupConfirmed: () => disposed,
        };
      },
    });
    try {
      const a = await isoReg.openProjectSession({ workspace: isoWs, sessionId: 'native-fail-peer', readOnly: true });
      const b = await isoReg.openProjectSession({ workspace: isoWs, sessionId: 'native-good-peer', readOnly: true });
      const [resA, resB] = await Promise.all([isoReg.resume(a.conversationId), isoReg.resume(b.conversationId)]);
      await tick(); await tick();
      assert.equal(resB.ok, true);
      assert.equal(isoReg.getOwner(b.conversationId)?.sessionId, 'native-good-peer');
      assert.equal(isoReg.getOwner(a.conversationId), null);
      assert.equal(isoReg.liveCount(), 1);
    } finally { await isoReg.dispose(); }
  });

  await check('B-2: restart during starting clears pendingResumes instead of reusing dying launch', async () => {
    const b2Root = path.join(world, 'b2-restart'); fs.mkdirSync(b2Root);
    const b2Ws = { ...workspace, projectId: 'b2-p', workspaceId: 'project-b2-p', cwd: b2Root, root: b2Root };
    let releaseFirstFactory, enteredFirstFactory;
    const firstEntered = new Promise(r => { enteredFirstFactory = r; });
    const firstGate = new Promise(r => { releaseFirstFactory = r; });
    let factoryCalls = 0;
    const b2Reg = createRuntimeRegistry({
      dataDir: path.join(world, 'b2-data'),
      admission: (_args, action, target) => action(target.workspace),
      validateWorkspace: async () => {},
      sharedAdmission: async () => () => true,
      factory: async (context, emit) => {
        const callNo = ++factoryCalls;
        if (callNo === 1) { enteredFirstFactory(); await firstGate; }
        let disposed = false;
        return {
          context,
          start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: context.sessionId, sessionName: '' }),
          getState: () => ({ state: 'ready' }),
          send() {},
          abortAndWait: async () => ({ ok: true }),
          dispose: async () => { disposed = true; },
          cleanupConfirmed: () => disposed,
        };
      },
    });
    try {
      const rec = await b2Reg.openProjectSession({ workspace: b2Ws, sessionId: 'native-b2', readOnly: true });
      const firstResume = b2Reg.resume(rec.conversationId);
      await firstEntered;
      const startingOwner = b2Reg.getOwner(rec.conversationId);
      assert.ok(startingOwner, 'starting owner published before factory finishes');
      const pending = b2Reg.restartImpact(startingOwner); assert.equal(pending.impact.unknown, true);
      const restartedPromise = b2Reg.restart(startingOwner, { version: pending.version, confirmed: true });
      releaseFirstFactory();
      await assert.rejects(() => firstResume, e => e.code === 'stale_runtime');
      const restarted = await restartedPromise;
      await tick();
      assert.equal(restarted.ok, true);
      assert.notEqual(restarted.owner.runtimeId, startingOwner.runtimeId);
      assert.equal(b2Reg.getOwner(rec.conversationId)?.sessionId, 'native-b2');
    } finally { await b2Reg.dispose(); }
  });

  await check('Sec I-1: concurrent same-project peer failure inside factory retires cleanly without poisoning sibling', async () => {
    const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
    const fRoot = path.join(world, 'factory-fail-iso'); fs.mkdirSync(fRoot);
    const fWs = { ...workspace, projectId: 'ff-p', workspaceId: 'project-ff-p', cwd: fRoot, root: fRoot };
    const fReg = createRuntimeRegistry({
      dataDir: path.join(world, 'factory-fail-data'),
      admission: (_args, action, target) => action(target.workspace),
      validateWorkspace: async () => {},
      sharedAdmission: (target, others) => assertSharedSessionTools(target, others),
      factory: async (context, emit) => {
        if (context.sessionId === 'native-ff-fail') throw Object.assign(Error('session_unavailable'), { code: 'session_unavailable' });
        let disposed = false;
        return {
          context,
          assertToolGuardReady: async () => () => !disposed,
          start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: context.sessionId, sessionName: '' }),
          getState: () => ({ state: 'ready' }),
          send() {},
          abortAndWait: async () => ({ ok: true }),
          dispose: async () => { disposed = true; },
          cleanupConfirmed: () => disposed,
        };
      },
    });
    try {
      const a = await fReg.openProjectSession({ workspace: fWs, sessionId: 'native-ff-fail', readOnly: true });
      const b = await fReg.openProjectSession({ workspace: fWs, sessionId: 'native-ff-good', readOnly: true });
      const [resA, resB] = await Promise.allSettled([fReg.resume(a.conversationId), fReg.resume(b.conversationId)]);
      await tick(); await tick();
      assert.equal(resA.status, 'rejected');
      assert.equal(resB.status, 'fulfilled');
      assert.equal(resB.value.ok, true);
      assert.equal(fReg.getOwner(b.conversationId)?.sessionId, 'native-ff-good');
      assert.equal(fReg.liveCount(), 1);
    } finally { await fReg.dispose(); }
  });

  console.log(`Ordinary session runtime: ${passed}/${passed}`);
 }finally{await registry.dispose();fs.rmSync(world,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
