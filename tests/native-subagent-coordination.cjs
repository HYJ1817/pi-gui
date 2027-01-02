const test = require('node:test');
const base = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const vm = require('node:vm');
let assertions = 0;
const assert = new Proxy(base, {get:(target,key)=>typeof target[key] === 'function' ? (...args)=>{const result=target[key](...args);assertions++;return result;} : target[key]});
test.after(()=>console.log(`native-subagent-coordination: ${assertions} assertions passed`));
function executionBlockedSource(source) {
  const callbacks=[...source.matchAll(/^  executionBlocked: (cwd => \{[\s\S]*?^  \}),$/gm)];
  assert.equal(callbacks.length,1,'the production planner has one execution gate');
  return callbacks[0][1];
}
async function fixture(t) {
  const [{createSubagentCoordinationProof},{createSubagentMutationAdmission},{createSessionToolScheduler},{createSessionRevertAdmission}] = await Promise.all([
    import('../server/subagents/coordination.js'),import('../server/subagents/mutation-admission.js'),
    import('../server/session-tool-scheduler.js'),import('../server/session-revert-admission.js'),
  ]);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pi-native-coordination-'));
  const admission=createSessionRevertAdmission(), scheduler=createSessionToolScheduler({admission});
  const guard={coordinationReady:()=>true};
  const state={blocked:false,primary:{running:true,stopping:false,guard},items:[],managers:[],restricted:new Set()};
  const registry={snapshot:()=>({ok:true,items:state.items}),getAdapter:item=>({toolGuard:item.guard || guard})};
  const proof=createSubagentCoordinationProof({scheduler,admission,classic:()=>state.primary,registry:()=>registry,
    restrictedStarting:id=>state.restricted.has(id),managers:()=>state.managers,blocked:()=>state.blocked});
  const external=createSubagentMutationAdmission({admission,isCoordinating:()=>scheduler.coordinating()});
  t.after(()=>{scheduler.dispose();fs.rmSync(root,{recursive:true,force:true});});
  return {root,admission,scheduler,state,registry,proof,external};
}
test('only exact synchronous all-participant proof enables coordination',async t=>{
  const f=await fixture(t);assert.equal(f.proof(),true);
  for(const blocked of [true,undefined,null,Promise.resolve(false)]){f.state.blocked=blocked;assert.equal(f.proof(),false);}
  f.state.blocked=false;f.state.primary.guard={};assert.equal(f.proof(),false);
  f.state.primary={running:false,stopping:false};assert.equal(f.proof(),true);
  f.state.primary.stopping=true;assert.equal(f.proof(),false);
});
test('unguarded, stale, stopping and cleanup-unknown runtimes deny admission',async t=>{
  const f=await fixture(t), owner={conversationId:'known-child'};
  f.state.items=[{owner,lifecycle:'ready'}];assert.equal(f.proof(),true);
  for(const extra of [{owner:{...owner,guard:{}}},{error:'cleanup_pending'},{stop:{pending:true}},{lifecycle:'stopping'},{lifecycle:'dormant'}]){
    f.state.items=[{owner,lifecycle:'ready',...extra}];assert.equal(f.proof(),false);
  }
  f.registry.snapshot=()=>({ok:false,items:[]});assert.equal(f.proof(),false);
});
test('only backend-known restricted starting children get readiness exemption',async t=>{
  const f=await fixture(t),owner={conversationId:'leaf',guard:{}};
  f.state.items=[{owner,lifecycle:'starting'}];assert.equal(f.proof(),false);
  f.state.restricted.add('leaf');assert.equal(f.proof(),true);
  f.state.items[0].lifecycle='ready';assert.equal(f.proof(),false);
  f.state.items[0].lifecycle='starting';f.state.items[0].error='cleanup_pending';assert.equal(f.proof(),false);
});
test('managed preflight, live processes and unknown cleanup exclude write tasks',async t=>{
  const f=await fixture(t);let snapshot={activeCount:0,cleanupPending:false,processes:[]};
  f.state.managers=[{snapshot:()=>snapshot}];assert.equal(f.proof(),true);
  for(const change of [{activeCount:1},{cleanupPending:true},{processes:[{cleanupConfirmed:false}]},{processes:[{}]}]){
    snapshot={activeCount:0,cleanupPending:false,processes:[],...change};assert.equal(f.proof(),false);
  }
  snapshot={activeCount:0,cleanupPending:false,processes:[{cleanupConfirmed:true}]};assert.equal(f.proof(),true);
});
test('external writers and exclusive revert leases drain before coordination',async t=>{
  const f=await fixture(t),done=f.external.enterWriter(f.root);assert.equal(f.proof(),false);
  assert.throws(()=>f.scheduler.coordinateCommonDir(f.root,{participantsReady:f.proof}),{code:'tool_coordination_unproven'});
  done();const lease=f.external.acquire(f.root);assert.equal(f.proof(),false);lease.release();assert.equal(f.proof(),true);
});
test('one authority blocks Git/revert/candidate writers while allowing cooperating tools',async t=>{
  const f=await fixture(t),scope=f.scheduler.coordinateCommonDir(f.root,{participantsReady:f.proof});
  assert.equal(f.scheduler.coordinating(),true);
  assert.throws(()=>f.external.enterWriter(f.root),{code:'tool_coordination_active'});
  assert.throws(()=>f.external.acquire(f.root),{code:'tool_coordination_active'});
  const channel=f.scheduler.channel(f.root,{commonDir:f.root});await channel.acquire('write',{kind:'native-write'});
  assert.equal(f.admission.busy(),true);assert.equal(f.proof(),true);
  channel.release('write');channel.close(true);assert.equal(scope.close(),true);
  const done=f.external.enterWriter(f.root);assert.equal(f.admission.busy(),true);done();
});
test('unconfirmed cancellation keeps coordination closed to external mutations',async t=>{
  const f=await fixture(t),scope=f.scheduler.coordinateCommonDir(f.root,{participantsReady:f.proof});
  const task=f.scheduler.requestTaskLease(scope,f.root);await task.ready;
  task.cancel();assert.equal(task.release(false),false);assert.equal(scope.closeWhenIdle(),false);
  assert.equal(f.scheduler.coordinating(),true);assert.throws(()=>f.external.acquire(f.root),{code:'tool_coordination_active'});
  assert.equal(task.release(true),true);assert.equal(f.scheduler.coordinating(),false);
});
test('closing group retains protection until last ordinary common-dir writer drains',async t=>{
  const f=await fixture(t),scope=f.scheduler.coordinateCommonDir(f.root,{participantsReady:f.proof});
  const channel=f.scheduler.channel(f.root,{commonDir:f.root});await channel.acquire('shell');
  assert.equal(scope.closeWhenIdle(),false);assert.equal(f.scheduler.coordinating(),true);
  assert.throws(()=>f.external.enterWriter(f.root),{code:'tool_coordination_active'});
  channel.release('shell');assert.equal(f.scheduler.coordinating(),false);channel.close(true);
});
test('actual policy-bound guard proves coordination only while source and witness stay current',async t=>{
  const f=await fixture(t),policyFixture=require('./native-subagent-tool-policy.cjs');
  const [{createSessionToolBridge},policy]=await Promise.all([import('../server/session-tool-bridge.js'),import('../server/subagents/tool-policy.js')]);
  const source=policyFixture.writePackage(f.root);let current=true;
  const guard=createSessionToolBridge({scheduler:f.scheduler,launch:source.launch,getCwd:()=>f.root,supported:true,
    resolveCoordination:async()=>({commonDir:f.root}),toolPolicy:policy.createNativeToolPolicy({role:'parent'}),bindToolPolicy:policy.bindNativeToolPolicy,
    readState:async()=>({sessionId:'native'}),capture:()=>({}),isCurrent:()=>current});
  t.after(async()=>{await guard.dispose();guard.confirmCleanup();});
  const spec=await guard.prepare();assert.equal(guard.coordinationReady(),false);
  assert.equal((await policyFixture.send(spec,'hello',{sessionId:'native'})).ok,true);assert.equal(guard.coordinationReady(),true);
  current=false;assert.equal(guard.coordinationReady(),false);current=true;
  guard.pause();assert.equal(guard.coordinationReady(),false);guard.resume();assert.equal(guard.coordinationReady(),true);
  guard.invalidate();assert.equal(guard.coordinationReady(),false);
});
test('unproven parent source keeps legacy chat but never joins or downgrades a native scope',async t=>{
  const f=await fixture(t),{createSessionToolBridge}=await import('../server/session-tool-bridge.js');
  const guard=createSessionToolBridge({scheduler:f.scheduler,launch:{identityKey:()=> 'fixture'},getCwd:()=>f.root,supported:true,
    resolveCoordination:async()=>({commonDir:f.root}),toolPolicy:Object.freeze({}),bindToolPolicy:()=>{throw Object.assign(Error('unproven'),{code:'tool_policy_unproven'});},
    allowLegacyPolicy:()=>!f.scheduler.coordinating(),readState:async()=>({sessionId:'native'})});
  t.after(async()=>{await guard.dispose();guard.confirmCleanup();});
  const spec=await guard.prepare();assert.equal(spec.args.length,2);assert.equal(spec.env.PI_GUI_TOOL_POLICY_PROOF,undefined);
  assert.equal(guard.coordinationReady(),false);
  assert.throws(()=>f.scheduler.coordinateCommonDir(f.root,{participantsReady:()=>true}),{code:'tool_coordination_unproven'});
  guard.confirmCleanup();const scope=f.scheduler.coordinateCommonDir(f.root,{participantsReady:()=>true});
  await assert.rejects(guard.prepare(),{code:'tool_policy_unproven'});assert.equal(scope.close(),true);
});
test('production root wires every mutation path without creating another admission owner',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  assert.match(source,/prepareWorkspace:nativeWorkspaceRef\.prepareWorkspace/);
  assert.match(source,/withTaskCreation:\(args,run\)=>nativeWorkspaceRef\.withTaskCreation/);
  assert.match(source,/resolveToolCoordination: context\.executionProfile/);
  assert.match(source,/nativeWorkspaceRef\.toolOptions\(context\.executionProfile\.taskId\)/);
  assert.match(source,/createGitRoutes\(\{\s*runtime,\s*admission: externalMutationAdmission/);
  assert.match(source,/createSessionRevertMutationAuthority\(\{[^\n]+admission: externalMutationAdmission/);
  assert.match(source,/admission:externalMutationAdmission,contextGeneration/);
  assert.match(source,/const processAdmission = \(\) => !toolScheduler\.coordinating\(\)/);
  assert.match(source,/runCli: async[^]*?toolScheduler\.coordinating\(\)/);
  assert.match(source,/function runPiCliCommand[^]*?toolScheduler\.coordinating\(\)/);
  assert.match(executionBlockedSource(source),/if \(toolScheduler\.coordinating\(\)\) return \{ kind: 'coordination' \};/);
  /* I-3：执行闸门必须按 git common-dir 协调，不能只做路径包含 —— 本应用自建的
   * worktree 在项目根之外，同库跨 worktree 的并发没有路径重叠却共享 refs/objects。 */
  assert.match(source,/inUseOverlapping\(root\)/);
  const registry=fs.readFileSync(path.join(__dirname,'../server/runtime-registry.js'),'utf8');
  assert.match(registry,/syncGitCommonKey/);
  assert.match(registry,/gitCoordinationUnknown\(key\) \|\| gitCoordinationUnknown\(live\.gitCommon\)/);
  assert.equal((source.match(/createSessionRevertAdmission\(\)/g)||[]).length,1);
  assert.match(source,/nativeWorkspaceRef\.dispose\(\)/);
});
test('production execution gate preserves coordination and shared admission around provider updates',async t=>{
  const f=await fixture(t),source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  const state={piUpdating:false,overlap:false,summary:null,lookupError:false},calls=[];
  const context={
    updatingProvider:false,piUpdate:{isRunning:()=>state.piUpdating},toolScheduler:f.scheduler,
    fs:{realpathSync(cwd){calls.push('path');return fs.realpathSync(cwd);}},
    runtimeRegistryRef:{
      inUseOverlapping(root){
        calls.push('overlap');assert.equal(root,fs.realpathSync(f.root));
        if(state.lookupError)throw Error('unavailable');
        return state.overlap;
      },
      overlapSummary(){calls.push('summary');return state.summary;},
    },
    mutationAdmission:{assertAllowed(root){calls.push('admission');return f.admission.assertAllowed(root);}},
  };
  const executionBlocked=vm.runInNewContext(`(${executionBlockedSource(source)})`,context);
  assert.equal(executionBlocked(f.root),false);
  assert.deepEqual(calls.splice(0),['path','overlap','admission']);
  for(const [provider,pi] of [[true,false],[false,true],[true,true]]){
    context.updatingProvider=provider;state.piUpdating=pi;
    assert.equal(executionBlocked(f.root).kind,'provider-update');
    assert.deepEqual(calls.splice(0),[],'updates reject before workspace lookup');
  }
  context.updatingProvider=false;state.piUpdating=false;
  const scope=f.scheduler.coordinateCommonDir(f.root,{participantsReady:f.proof});
  try{
    assert.equal(executionBlocked(f.root).kind,'coordination');
    assert.deepEqual(calls.splice(0),[],'coordination rejects before workspace lookup');
    context.updatingProvider=true;
    assert.equal(executionBlocked(f.root).kind,'provider-update','an update cannot bypass active coordination');
    context.updatingProvider=false;state.piUpdating=true;
    assert.equal(executionBlocked(f.root).kind,'provider-update');
  }finally{context.updatingProvider=false;state.piUpdating=false;scope.close();}
  assert.equal(executionBlocked(f.root),false);
  assert.deepEqual(calls.splice(0),['path','overlap','admission']);
  const lease=f.external.acquire(f.root);
  try{
    assert.equal(executionBlocked(f.root),true,'the original admission lease still blocks execution');
    assert.deepEqual(calls.splice(0),['path','overlap','admission']);
  }finally{lease.release();}
  state.overlap=true;
  assert.equal(executionBlocked(f.root),true,'missing overlap diagnostics cannot reopen admission');
  assert.deepEqual(calls.splice(0),['path','overlap','summary']);
  state.summary={kind:'runtime'};
  assert.equal(executionBlocked(f.root),state.summary);
  assert.deepEqual(calls.splice(0),['path','overlap','summary']);
  state.lookupError=true;
  assert.equal(executionBlocked(f.root),true,'failed coordination lookup remains closed');
  assert.deepEqual(calls.splice(0),['path','overlap']);
  assert.equal(executionBlocked(path.join(f.root,'missing')),true);
  assert.deepEqual(calls.splice(0),['path']);
});
