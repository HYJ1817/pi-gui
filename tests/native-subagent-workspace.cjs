const baseAssert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {randomUUID,createHash} = require('node:crypto');
const {writePackage,builtin,control,send} = require('./native-subagent-tool-policy.cjs');
const { createRepositoryFixture } = require('./fixtures/native-subagent-repository.cjs');
let assertions = 0, scenarios = 0;
const assert = new Proxy(baseAssert,{get:(target,name) => typeof target[name] === 'function'
  ? (...args) => {assertions++; return target[name](...args);} : target[name]});
const error = code => e => e.code === code;
const tick = () => new Promise(resolve => setImmediate(resolve));
const delayed = promise => {const state = {done:false};state.promise = promise.then(value => {state.done = true;return value;});return state;};
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function git(cwd,...args) {
  const env = {...process.env}; for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env,{GIT_CONFIG_GLOBAL:path.join(cwd,'.fixture-no-global'),GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'});
  return execFileSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{cwd,env,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
}
(async () => {
  const {canonicalPath} = await import('../lib/safe-path.js');
  const {createWorktrees} = await import('../server/worktrees.js');
  const {createSessionToolScheduler} = await import('../server/session-tool-scheduler.js');
  const {createSubagentWorkspaceCoordinator,resolveToolCommonDir,resolveTaskProject} = await import('../server/subagents/workspace.js');
  const {createOrdinarySessions} = await import('../server/ordinary-sessions.js');
  const {createNativeSubagents} = await import('../server/subagents/orchestration.js');
  const {createSubagentStore} = await import('../server/subagents/store.js');
  const {createSessionToolBridge} = await import('../server/session-tool-bridge.js');
  const {createNativeToolPolicy,createSubagentToolPolicy,bindNativeToolPolicy} = await import('../server/subagents/tool-policy.js');
  const began = Date.now();
  const copyRepository = createRepositoryFixture(git);
  async function fixture(action) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(),'native-workspace-composition-')), world = canonicalPath(temp);
    const repo = path.join(world,'repo 中文'), data = path.join(world,'data'); fs.mkdirSync(data);
    const base = copyRepository(repo);
    const common = canonicalPath(path.join(repo,'.git'));
    const workspace = {root:repo,cwd:repo,projectId:'fixture-project',repoId:'fixture-repo',workspaceId:'fixture-main',workspaceEpoch:'fixture-epoch',branch:'main'};
    const state = {current:true,participants:true,canCreate:true,publicBusy:true,activated:0,scope:1};
    const parent = {workspace,witness:{cwd:repo},check(){if(!state.current)throw Object.assign(Error('stale_parent_scope'),{code:'stale_parent_scope'});},valid:()=>state.current};
    const scheduler = createSessionToolScheduler(), channels = [], bridges = [];
    let coordinator, hook = async () => {}, projectResolver = () => repo, checkpoint = () => {};
    const manager = createWorktrees({dataDir:data,getProjects:()=>[{path:repo}],getContext:()=>({cwd:repo,generation:1}),
      busyReason:()=>state.publicBusy?'busy-parent':null,activate:async()=>{state.activated++;},
      withTaskCreation:(request,run)=>coordinator.withTaskCreation(request,grant=>run({
        ...grant,verify:context=>{checkpoint(context.phase);return grant.verify(context);},
      }))});
    coordinator = createSubagentWorkspaceCoordinator({scheduler,getWorktrees:()=>manager,
      resolveParentWorkspace:async()=>{await hook();return parent.workspace;},resolveProject:(...args)=>projectResolver(...args),
      participantsReady:()=>state.participants,canCreateTask:()=>state.canCreate});
    const task = (access='write',isolation='shared')=>({taskId:randomUUID(),access,isolation});
    const prepare = (request=task(),options={}) => coordinator.prepareWorkspace({scope:state.scope},request,{parent,...options});
    const channel = (root=repo,opts={})=>{const value=scheduler.channel(root,{commonDir:common,...opts});channels.push(value);return value;};
    const records = ()=>fs.existsSync(path.join(data,'worktrees.json'))?JSON.parse(fs.readFileSync(path.join(data,'worktrees.json'),'utf8')).entries:[];
    try {await action({world,repo,data,base,common,workspace,state,parent,scheduler,channels,bridges,manager,coordinator,task,prepare,channel,records,
      setHook:fn=>{hook=fn;},setProjectResolver:fn=>{projectResolver=fn;},setCheckpoint:fn=>{checkpoint=fn;}});}
    finally {for(const b of bridges){await b.dispose();b.confirmCleanup();}for(const c of channels)c.close(true);coordinator.dispose();manager.dispose();scheduler.dispose();fs.rmSync(temp,{recursive:true,force:true});}
  }
  async function check(name,fn) {await fixture(fn);scenarios++;console.log('PASS '+name);}
  await check('registered main checkout resolves through ordinary identity, not managed-only projectFor',async f=>{
    const projects=[{path:f.repo}];
    const ordinarySessions=createOrdinarySessions({getProjects:()=>projects});
    const workspace=await ordinarySessions.workspaceFor(f.repo);f.parent.workspace=workspace;
    assert.equal(f.manager.projectFor(workspace.cwd),null,'legacy managed-only resolver cannot identify the main checkout');
    f.setProjectResolver(value=>f.manager.projectFor(value.cwd));
    await assert.rejects(()=>f.prepare(f.task('read','worktree')),error('unknown_project'));
    assert.equal(f.records().length,0);assert.equal(f.scheduler.busy(),false);
    f.setProjectResolver(value=>resolveTaskProject(value,{ordinarySessions,worktrees:f.manager}));
    const prepared=await f.prepare(f.task('read','worktree'));
    assert.notEqual(prepared.root,f.repo);assert.equal(git(prepared.root,'rev-parse','HEAD'),f.base);
    assert.equal(prepared.taskLease.release({confirmed:true}),true);
    assert.equal(await resolveTaskProject(prepared,{ordinarySessions,worktrees:f.manager}),f.repo);
    await assert.rejects(()=>resolveTaskProject({...workspace,workspaceEpoch:'replaced'},{ordinarySessions,worktrees:f.manager}),error('stale_workspace'));
    projects.length=0;
    await assert.rejects(()=>resolveTaskProject(workspace,{ordinarySessions,worktrees:f.manager}),error('unknown_project'));
    assert.equal(f.records().length,1);assert.equal(f.state.activated,0);
  });
  await check('shared writer composes one queue with ordinary parent/runtime tools and opaque child reentry',async f=>{
    const ordinary=f.channel(),request=f.task(),prepared=await f.prepare(request);
    const child=f.channel(f.repo,f.coordinator.toolOptions(request.taskId));
    await child.acquire('edit',{kind:'native-write'});await child.acquire('shell');
    const blocked=delayed(ordinary.acquire('ordinary-shell'));await tick();assert.equal(blocked.done,false);
    child.release('edit');child.release('shell');child.settle();assert.equal(prepared.taskLease.release({confirmed:false}),false);
    assert.equal(prepared.taskLease.release({confirmed:true}),false);assert.equal(blocked.done,false);
    child.close(true);assert.equal(prepared.taskLease.release({confirmed:true}),true);await blocked.promise;ordinary.release('ordinary-shell');
    assert.equal(prepared.taskLease.release({confirmed:true}),false);assert.throws(()=>f.coordinator.toolOptions(request.taskId),error('invalid_task_lease'));
  });
  await check('active parent control wait does not block enabling coordination or child shared writes',async f=>{
    const c=f.channel();await c.acquire('parent-wait',{readOnly:true,kind:'control'});
    const request=f.task(),prepared=await f.prepare(request),child=f.channel(f.repo,f.coordinator.toolOptions(request.taskId));
    await child.acquire('child-write',{kind:'native-write'});assert.equal(f.scheduler.busy(),true);
    child.close(true);assert.equal(prepared.taskLease.release({confirmed:true}),true);c.release('parent-wait');
  });
  await check('ordinary writer predating coordination cannot be forgotten and unproven backgrounds reject',async f=>{
    const c=f.channel();await c.acquire('old-writer');await assert.rejects(()=>f.prepare(),error('tool_coordination_unproven'));c.release('old-writer');
    f.state.participants=false;await assert.rejects(()=>f.prepare(),error('tool_coordination_unproven'));f.state.participants=true;
    f.state.canCreate=false;await assert.rejects(()=>f.prepare(),error('tool_coordination_unproven'));
    assert.equal(f.scheduler.busy(),false);assert.equal(f.records().length,0);
  });
  await check('queued task cancellation never releases another active task and a stale facade cannot release successor',async f=>{
    const c=f.channel(),first=f.task(),one=await f.prepare(first),second=f.task(),controller=new AbortController();
    const notifications=[];
    const pending=f.prepare(second,{signal:controller.signal,onWaiting:value=>notifications.push(value)}),rejected=assert.rejects(pending,error('tool_wait_cancelled'));
    for(let i=0;i<40&&!f.coordinator.taskLease(second.taskId);i++)await tick();
    // Wait for the real Git common-dir probe, not a timer-based grant assumption.
    const deadline=Date.now()+5000;
    while(f.coordinator.taskLease(second.taskId)?.status()!=='waiting') {
      if(Date.now()>deadline)throw Error('queued task did not reach its actual waiting state');
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.deepEqual(notifications,[true]);
    controller.abort();await rejected;assert.deepEqual(notifications,[true,false,false]);assert.equal(one.taskLease.status(),'active');
    assert.equal(f.coordinator.taskLease(second.taskId),null,'released queued task is evicted');
    const next=delayed(c.acquire('ordinary'));await tick();assert.equal(next.done,false);
    assert.equal(one.taskLease.release({confirmed:true}),true);await next.promise;c.release('ordinary');
  });
  await check('task lease scope forwards real queue and grant notifications without another queue',async f=>{
    const first=await f.prepare(),request=f.task(),notifications=[];
    const pending=f.prepare(request,{onWaiting:value=>notifications.push(value)});
    const deadline=Date.now()+5000;
    while(f.coordinator.taskLease(request.taskId)?.status()!=='waiting') {
      if(Date.now()>deadline)throw Error('task did not join the existing scheduler queue');
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.deepEqual(notifications,[true]);
    assert.equal(first.taskLease.release({confirmed:true}),true);
    const second=await pending;assert.deepEqual(notifications,[true,false]);
    assert.equal(second.taskLease.status(),'active');assert.equal(second.taskLease.release({confirmed:true}),true);
    assert.deepEqual(notifications,[true,false,false]);
  });
  await check('real internal worktree uses parent HEAD, no dirty/index copying or activation, and retains dirty task directory',async f=>{
    fs.writeFileSync(path.join(f.repo,'file.txt'),'staged\n');git(f.repo,'add','file.txt');fs.writeFileSync(path.join(f.repo,'file.txt'),'dirty\n');
    fs.writeFileSync(path.join(f.repo,'private.local'),'ignored fixture');const before=digest(path.join(f.common,'index'));
    const request=f.task('write','worktree'),prepared=await f.prepare(request);
    assert.notEqual(prepared.root,f.repo);assert.equal(git(prepared.root,'rev-parse','HEAD'),f.base);
    assert.equal(fs.readFileSync(path.join(prepared.root,'file.txt'),'utf8'),'base\n');assert.equal(fs.existsSync(path.join(prepared.root,'private.local')),false);
    assert.equal(digest(path.join(f.common,'index')),before);assert.equal(f.state.activated,0);
    await assert.rejects(()=>f.manager.open({id:prepared.workspaceId,epoch:prepared.workspaceEpoch}));
    fs.writeFileSync(path.join(prepared.root,'new.txt'),'keep work');assert.equal(prepared.taskLease.release({confirmed:false}),false);
    assert.equal(prepared.taskLease.release({confirmed:true}),true);assert.equal(fs.existsSync(path.join(prepared.root,'new.txt')),true);
    assert.equal(git(f.repo,'branch','--list',f.records()[0].branch).includes(f.records()[0].branch),true);
  });
  await check('two worktree native edits overlap; ordinary parent shell coordinates every child shell',async f=>{
    const first=f.task('write','worktree'),a=await f.prepare(first),second=f.task('write','worktree'),b=await f.prepare(second);
    const one=f.channel(a.root,f.coordinator.toolOptions(first.taskId)),two=f.channel(b.root,f.coordinator.toolOptions(second.taskId)),parent=f.channel();
    await one.acquire('edit-A',{kind:'native-write'});await two.acquire('edit-B',{kind:'native-write'});
    await parent.acquire('shell-parent');const childShell=delayed(two.acquire('upgrade-shell'));
    await assert.rejects(childShell.promise,error('tool_lease_upgrade'));one.release('edit-A');two.release('edit-B');
    const pending=delayed(two.acquire('shell-B'));await tick();assert.equal(pending.done,false);parent.release('shell-parent');await pending.promise;two.release('shell-B');
    one.close(true);two.close(true);assert.equal(a.taskLease.release({confirmed:true}),true);assert.equal(b.taskLease.release({confirmed:true}),true);
  });
  await check('managed Runtime parent HEAD wins over main and public UI busy gate remains unchanged',async f=>{
    const first=f.task('read','worktree'),a=await f.prepare(first);a.taskLease.release({confirmed:true});
    fs.writeFileSync(path.join(a.root,'file.txt'),'runtime parent\n');git(a.root,'add','.');git(a.root,'commit','-m','runtime fixture');const expected=git(a.root,'rev-parse','HEAD');
    const {taskLease,...runtime}=a;f.parent.workspace=runtime;
    const created=await f.prepare(f.task('write','worktree'));assert.equal(git(created.root,'rev-parse','HEAD'),expected);
    assert.notEqual(expected,f.base);assert.equal(git(f.repo,'rev-parse','HEAD'),f.base);assert.equal(f.state.activated,0);
    assert.equal(created.taskLease.release({confirmed:true}),true);
  });
  await check('task creation never re-enters Classic generation-sensitive withWorkspace',async f=>{
    f.manager.withWorkspace=async()=>{throw Object.assign(Error('Classic focus changed'),{code:'stale_workspace'});};
    const prepared=await f.prepare(f.task('write','worktree'));
    assert.equal(git(prepared.root,'rev-parse','HEAD'),f.base);assert.equal(prepared.taskLease.release({confirmed:true}),true);
  });
  await check('revoked parent during workspace resolution causes no artifacts or active leases',async f=>{
    f.setHook(async()=>{f.state.current=false;});await assert.rejects(()=>f.prepare(),error('stale_parent_scope'));
    assert.equal(f.records().length,0);assert.equal(f.scheduler.busy(),false);
  });
  await check('manager cannot invent a creation grant or replay an accepted task',async f=>{
    await assert.rejects(()=>f.manager.createTask({taskId:randomUUID()}),error('task_creation_denied'));
    const request=f.task('write','worktree'),prepared=await f.prepare(request);
    await assert.rejects(()=>f.prepare(request),error('task_workspace_exists'));assert.equal(f.records().length,1);prepared.taskLease.release({confirmed:true});
  });
  for (const phase of ['before-git', 'git-added']) {
    await check(`service cancellation at ${phase} releases the quiescent Git lease and retains the journal`, async f => {
      const store = createSubagentStore({dataDir:f.data});
      const engine = createNativeSubagents({store,prepareWorkspace:f.coordinator.prepareWorkspace,
        getLease:f.coordinator.taskLease,getRegistry:()=>{throw Error('cancelled task reached Registry');}});
      const scope = {id:randomUUID(),parentAnchor:{kind:'runtime',nativeSessionId:randomUUID(),
        branchId:'fixture-branch',turnId:'fixture-turn',conversationId:randomUUID()}};
      // Capture the live parent before preparation, as the Runtime bridge does.
      // Keep Registry access forbidden throughout this cancellation test.
      const {projectId,repoId,workspaceId,workspaceEpoch} = f.workspace;
      const owner = {backendInstance:randomUUID(),projectId,repoId,workspaceId,workspaceEpoch,
        conversationId:scope.parentAnchor.conversationId,sessionId:scope.parentAnchor.nativeSessionId,
        runtimeId:randomUUID(),runtimeGeneration:randomUUID()};
      engine.registerParent(scope,{...f.parent,witness:{...f.parent.witness,owner},getToolGuard:()=>({captureParentBuiltins:()=>['read']}),
        read:async()=>({model:{provider:'fixture',id:'fixture-model'},thinkingLevel:'off'})});
      try {
        const accepted = await engine.service.spawn(scope,{toolCallId:'create-and-cancel',
          input:{tasks:[{key:'cancel',task:'Cancel this fixture',access:'read',workspace:'worktree'}]}});
        const taskId = accepted.tasks[0].taskId;
        let cancel;
        f.setCheckpoint(at => {
          if (at === phase && !cancel) cancel = engine.service.cancel(scope,{taskIds:[taskId]});
        });
        const deadline = Date.now()+10000;
        while (!cancel && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
        assert.ok(cancel,`real Git creation did not reach ${phase}`);
        await cancel;
        const task = store.listRoots()[0].tasks[0];
        assert.equal(task.state,'cancelled');
        assert.equal(task.cleanup,'confirmed');
        assert.equal(task.childConversationId,null);
        assert.equal(f.coordinator.taskLease(taskId),null,'confirmed task lease is evicted');
        assert.equal(f.scheduler.busy(),false);
        assert.equal(f.scheduler.coordinating(),false);
        const record = f.records().find(row=>row.taskId===taskId);
        assert.equal(record.health,'unavailable');
        const target = path.join(f.data,'worktrees',record.repoId,record.id);
        assert.equal(fs.existsSync(target),phase==='git-added');
        if (phase==='git-added') assert.equal(git(target,'rev-parse','HEAD'),f.base);
      } finally {await engine.dispose();}
    });
  }
  await check('lost workspace identity during creation retains partial journal and active lease until confirmed cleanup',async f=>{
    const original=f.manager.createTask;
    f.manager.createTask=async args=>{await original(args);throw Object.assign(Error('partial_creation'),{code:'partial_creation'});};
    const request=f.task('write','worktree');await assert.rejects(()=>f.prepare(request),error('partial_creation'));
    const lease=f.coordinator.taskLease(request.taskId);assert.equal(lease.status(),'cleanup_pending');assert.equal(f.scheduler.busy(),true);
    assert.equal(lease.release({confirmed:false}),false);assert.equal(fs.existsSync(path.join(f.data,'worktrees',f.records()[0].repoId,f.records()[0].id)),true);
    assert.equal(lease.release({confirmed:true}),true);assert.equal(f.scheduler.busy(),false);
  });
  await check('non-Git is explicit shared-read only; worktree writes cannot manufacture isolation',async f=>{
    const plain=path.join(f.world,'plain');fs.mkdirSync(plain);f.parent.workspace={...f.workspace,root:plain,cwd:plain};
    assert.deepEqual(await resolveToolCommonDir(plain),{commonDir:null});
    const read=await f.prepare(f.task('read','shared'));assert.equal(read.root,plain);read.taskLease.release({confirmed:true});
    await assert.rejects(()=>f.prepare(f.task('write','worktree')),error('isolation_unavailable'));
    await assert.rejects(()=>f.prepare(f.task('write','shared')),error('tool_coordination_unproven'));assert.equal(fs.existsSync(path.join(plain,'.git')),false);
  });
  await check('broken Git metadata is unknown, not a legacy not_git read/write bypass',async f=>{
    const broken=path.join(f.world,'broken');fs.mkdirSync(broken);fs.writeFileSync(path.join(broken,'.git'),'gitdir: no-such-admin\n');
    await assert.rejects(()=>resolveToolCommonDir(broken),error('tool_coordination_unproven'));
    const bare=path.join(f.world,'bare');git(f.world,'init','--bare',bare);
    await assert.rejects(()=>resolveToolCommonDir(bare),error('tool_coordination_unproven'));
  });
  await check('async/rejecting coordination witnesses fail closed without escaping promise rejection',async f=>{
    for(const participantsReady of [async()=>true,async()=>{throw Error('private fixture');}]) {
      const coordinator=createSubagentWorkspaceCoordinator({scheduler:f.scheduler,getWorktrees:()=>f.manager,resolveParentWorkspace:async()=>f.workspace,
        participantsReady,canCreateTask:()=>true});
      await assert.rejects(()=>coordinator.prepareWorkspace({},f.task(),{parent:f.parent}),error('tool_coordination_unproven'));coordinator.dispose();
    }
  });
  await check('bridge dynamically registers actual common-dir before parent control wait and child writer binding',async f=>{
    const pkg=writePackage(f.world),parentPolicy=createNativeToolPolicy({role:'parent',assets:pkg.assets});
    const request=f.task();let childOptions;
    const make=(native,toolPolicy,resolver)=>{const bridge=createSessionToolBridge({scheduler:f.scheduler,launch:pkg.launch,getCwd:()=>f.repo,
      readState:async()=>({sessionId:native}),toolPolicy,bindToolPolicy:bindNativeToolPolicy,resolveCoordination:resolver});f.bridges.push(bridge);return bridge;};
    const parent=make('parent',parentPolicy,({root})=>resolveToolCommonDir(root));
    const ps=await parent.prepare();await send(ps,'hello',{sessionId:'parent'});
    const begin=(spec,native,id,evidence)=>send(spec,'begin',{sessionId:native,callId:id,toolCallId:id,readOnly:true,evidence,launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF});
    assert.equal((await begin(ps,'parent','wait',control('gui_subagent_wait',pkg.control))).ok,true);
    const prepared=await f.prepare(request);childOptions=f.coordinator.toolOptions(request.taskId);
    const child=make('child',createSubagentToolPolicy({kind:'subagent',taskId:request.taskId,access:'write',builtinTools:['read','write','edit','bash'],leaf:true}),()=>childOptions);
    const cs=await child.prepare();await send(cs,'hello',{sessionId:'child'});assert.equal((await begin(cs,'child','write',builtin('write'))).ok,true);
    child.invalidate();assert.equal(prepared.taskLease.release({confirmed:true}),false);child.confirmCleanup();assert.equal(prepared.taskLease.release({confirmed:true}),true);
    await send(ps,'end',{sessionId:'parent',callId:'wait'});
  });
  await check('launch common-dir proof cannot survive in-place Git marker redirection',async f=>{
    const prepared=await f.prepare(f.task('read','worktree')),pkg=writePackage(f.world),policy=createNativeToolPolicy({role:'session'});
    const bridge=createSessionToolBridge({scheduler:f.scheduler,launch:pkg.launch,getCwd:()=>prepared.root,
      readState:async()=>({sessionId:'ordinary'}),toolPolicy:policy,bindToolPolicy:bindNativeToolPolicy,resolveCoordination:({root})=>resolveToolCommonDir(root)});
    f.bridges.push(bridge);const spec=await bridge.prepare();assert.equal((await send(spec,'hello',{sessionId:'ordinary'})).ok,true);
    const marker=path.join(prepared.root,'.git'),original=fs.readFileSync(marker),fd=fs.openSync(marker,'r+');
    try {
      const replacement='gitdir: unproved-admin\n';fs.writeFileSync(fd,replacement);fs.ftruncateSync(fd,Buffer.byteLength(replacement));
      assert.equal(bridge.ready(),false);
      assert.equal((await send(spec,'begin',{sessionId:'ordinary',callId:'write',toolCallId:'write',readOnly:true,evidence:builtin('write'),launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF})).ok,false);
    } finally {fs.writeSync(fd,original,0,original.length,0);fs.ftruncateSync(fd,original.length);fs.closeSync(fd);}
    bridge.confirmCleanup();assert.equal(prepared.taskLease.release({confirmed:true}),true);
  });
  await check('dispose cancels pending admission but cannot free a still-active task',async f=>{
    const request=f.task(),prepared=await f.prepare(request);f.coordinator.dispose();assert.equal(prepared.taskLease.status(),'cleanup_pending');
    assert.equal(prepared.taskLease.release({confirmed:false}),false);assert.equal(f.scheduler.busy(),true);
    assert.throws(()=>f.coordinator.toolOptions(request.taskId),error('stale_parent_scope'));assert.equal(prepared.taskLease.release({confirmed:true}),true);
  });
  console.log(`Native workspace composition: ${scenarios}/${scenarios} scenarios, ${assertions} assertions, 0 skipped, ${Date.now()-began}ms`);
})().catch(error=>{console.error(error);console.error(`Native workspace composition stopped after ${scenarios} passing scenarios`);process.exitCode=1;});
