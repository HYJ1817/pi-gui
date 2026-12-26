/* Offline continuation control plane: native history and Runtime shapes match
 * Registry, but no Pi/provider or real project is launched or modified. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { const deadline=Date.now()+8000; while (!check()) { if(Date.now()>deadline) throw Error('fixture_timeout'); await tick(); } }
const gate = () => { let resolve; const promise=new Promise(done=>resolve=done); return {promise,resolve}; };
async function fixture(t, options={}) {
  const [{createSubagentConversations},{createSubagentConversationStore}] = await Promise.all([
    import('../server/subagents/conversation.js'),import('../server/subagents/conversation-store.js')]);
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'pi-child-chat-'));
  const journal=createSubagentConversationStore({dataDir});
  const taskId=randomUUID().slice(0,14)+'8'+randomUUID().slice(15), conversationId=randomUUID(), nativeSessionId=randomUUID();
  const workspace={projectId:'p',repoId:'r',workspaceId:'project-p',workspaceEpoch:'epoch-a',root:dataDir,cwd:dataDir,branch:''};
  const access=options.access || 'read';
  const task={taskId,childConversationId:conversationId,state:'completed',cleanup:'confirmed',access,isolation:'shared',
    workspaceRef:{id:workspace.workspaceId,epoch:workspace.workspaceEpoch},requestedModel:{provider:'fixture',modelId:'m',thinkingLevel:'high'},
    parentAnchor:{kind:'runtime',nativeSessionId:'parent',conversationId:randomUUID(),branchId:'spawn',turnId:'turn'},
    executionPolicy:{version:1,leaf:true,builtinTools:access==='write'?['read','write','bash']:['read','ls']},result:{summary:'Original result'}};
  const original=structuredClone(task), messages=[],leases=[],profiles=[],commands=[],closes=[];
  let live=null,sequence=0,current=true,closeFails=false,service,changedWorkspace=false;
  const registry={
    findByRequestId:id=>id===taskId?{conversationId,item:{workspace:changedWorkspace?{...workspace,workspaceEpoch:'changed'}:workspace}}:null,
    historyTarget:id=>id===conversationId?{sessionId:nativeSessionId,sessionLocator:path.join(dataDir,'session.jsonl'),sessionIdentity:{dev:1,ino:2},
      cwd:dataDir,locator:{conversationId,nativeSessionId,workspaceId:workspace.workspaceId,workspaceEpoch:workspace.workspaceEpoch}}:null,
    getOwner:id=>id===conversationId?live:null,
    getAdapter:owner=>{assert.deepEqual(owner,live);return {getState:()=>({state:'ready'}),configureTaskSelection:async selection=>options.mismatch?{...selection,modelId:'wrong'}:structuredClone(selection)};},
    launchReserved:async args=>{
      assert.equal(journal.list().length>0,true,'attempt committed before launch');
      assert.equal(args.requestId,taskId);assert.equal(args.conversationId,conversationId);
      const profile=service.resolveExecutionProfile({requestId:taskId,conversationId,workspace,sessionId:nativeSessionId});
      assert.equal(profile.leaf,true);assert.deepEqual(profile.builtinTools,task.executionPolicy.builtinTools);profiles.push(profile);
      live={backendInstance:'b',projectId:'p',repoId:'r',workspaceId:workspace.workspaceId,workspaceEpoch:workspace.workspaceEpoch,
        conversationId,runtimeId:randomUUID(),runtimeGeneration:randomUUID(),sessionId:nativeSessionId};
      if(options.launchGate)await options.launchGate.promise;
      return {ok:true,owner:live};
    },
    command:async(owner,command)=>{assert.deepEqual(owner,live);assert.equal(service.beforeCommand(command,{requestId:taskId}),null);commands.push(command);messages.push(command.message);
      if (options.commandGate) { await options.commandGate.promise; throw Object.assign(Error(), { code: 'stale_runtime' }); }
      return {ok:true};},
    close:async owner=>{assert.deepEqual(owner,live);closes.push(owner);if(closeFails)throw Error('cleanup failed');live=null;},
  };
  service=createSubagentConversations({journal,getRegistry:()=>registry,toolOptions:id=>({leaseId:id}),getLease:id=>leases.find(item=>item.id===id),
    prepareWorkspace:async(scope,input,{parent,signal})=>{
      assert.notEqual(input.taskId,taskId);assert.equal(scope.id,input.taskId);assert.equal(input.access,task.access);
      if(options.prepareGate)await options.prepareGate.promise;
      parent.check();if(signal.aborted)throw Error('aborted');
      const lease={id:input.taskId,released:false,release(){this.released=true;return true;},status(){return this.released?'released':'active';}};
      leases.push(lease);return {...workspace,taskLease:lease};
    }});
  t.after(async()=>{closeFails=false;options.prepareGate?.resolve();options.launchGate?.resolve();options.commandGate?.resolve();await service.dispose();fs.rmSync(dataDir,{recursive:true,force:true});});
  return {service,journal,task,original,messages,leases,profiles,registry,workspace,nativeSessionId,commands,closes,
    reopen(getOwner) { return createSubagentConversations({ journal: createSubagentConversationStore({ dataDir }),
      getRegistry: () => ({ ...registry, getOwner }), getLease: id => leases.find(item => item.id === id) }); },
    send:(text='Child followup',requestId=randomUUID())=>service.send(task,{requestId,message:text},()=>current),
    emit(event,override={}) { const frame={type:'runtime_event',owner:live,eventSequence:++sequence,event,...override};service.observe(frame);return frame; },
    revoke:()=>{current=false;},changeWorkspace:()=>{changedWorkspace=true;},failClose:value=>{closeFails=value;}};
}

test('viewing is inert and a followup keeps the child identity with a new execution resource key',async t=>{
  const f=await fixture(t);assert.equal(f.service.query(f.task).canSend,true);assert.equal(f.profiles.length,0);
  const answer=f.send();assert.equal(answer.accepted,true);assert.equal(answer.conversationId,f.task.childConversationId);
  await until(()=>f.messages.length===1);assert.equal(f.profiles.length,1);assert.equal(f.leases[0].id,answer.attemptId);
  assert.deepEqual(f.task,f.original,'original terminal task/result remain unchanged');
  assert.equal(f.service.resolveExecutionProfile({requestId:f.task.taskId}),null,'launch permission is revoked after launch');
  f.emit({type:'agent_settled',generationResult:{outcome:'success'}});
  await until(()=>f.journal.read(answer.attemptId).cleanup==='confirmed');
  assert.equal(f.service.query(f.task).canSend,true);assert.equal(f.leases[0].released,true);assert.deepEqual(f.task,f.original);
});

test('a completed write task can continue with the same native tool ceiling',async t=>{
  const f=await fixture(t,{access:'write'});
  assert.equal(f.service.query(f.task).state,'idle');
  assert.equal(f.service.query(f.task).canSend,true);
  const answer=f.send();
  await until(()=>f.messages.length===1);
  assert.equal(f.profiles[0].access,'write');
  assert.deepEqual(f.profiles[0].builtinTools,['read','write','bash']);
  f.emit({type:'agent_settled',generationResult:{outcome:'success'}});
  await until(()=>f.journal.read(answer.attemptId).cleanup==='confirmed');
  assert.deepEqual(f.task,f.original);
  assert.equal(f.leases[0].released,true);
});

test('old task history remains visible when no executable policy was saved',async t=>{
  const f=await fixture(t);
  f.task.executionPolicy=null;
  const status=f.service.query(f.task);
  assert.equal(status.state,'execution_unavailable');
  assert.equal(status.canSend,false);
  assert.throws(()=>f.send(),{code:'conversation_busy'});
  assert.equal(f.journal.list().length,0);
});

test('same request is idempotent, conflicts and concurrent child turns are rejected',async t=>{
  const f=await fixture(t),requestId=randomUUID(),first=f.send('message',requestId);
  assert.equal(f.send('message',requestId).requestId,requestId);
  assert.throws(()=>f.send('other',requestId),{code:'subagent_idempotency_conflict'});
  assert.throws(()=>f.send(),{code:'conversation_busy'});
  await until(()=>f.messages.length===1);assert.deepEqual(f.messages,['message']);
  assert.equal(f.service.beforeCommand({type:'prompt',message:'injected'},{requestId:f.task.taskId}),'runtime_busy');
  assert.equal(f.service.beforeCommand({type:'set_model',modelId:'elevated'},{requestId:f.task.taskId}),'runtime_busy');
  assert.equal(f.service.beforeCommand({type:'abort'},{requestId:f.task.taskId}),null);
  await f.service.stop(f.task,first.attemptId);assert.equal(f.leases[0].released,true);
});

test('active original task, unconfirmed cleanup and revoked parent never launch a followup',async t=>{
  const f=await fixture(t);f.task.state='running';assert.equal(f.service.query(f.task).canSend,false);
  assert.throws(()=>f.send(),{code:'conversation_busy'});f.task.state='completed';f.task.cleanup='unknown';
  assert.throws(()=>f.send(),{code:'conversation_busy'});f.task.cleanup='confirmed';f.revoke();
  assert.throws(()=>f.send(),{code:'stale_parent_scope'});assert.equal(f.journal.list().length,0);assert.equal(f.profiles.length,0);
});

test('workspace replacement and model mismatch never prompt',async t=>{
  const f=await fixture(t,{mismatch:true});const sent=f.send();
  await until(()=>f.journal.read(sent.attemptId).state==='failed');assert.equal(f.messages.length,0);assert.equal(f.leases[0].released,true);
  f.changeWorkspace();assert.throws(()=>f.send(),{code:'history_unavailable'});
});

test('parent Stop cancels queued preparation and does not revive from a delayed launch',async t=>{
  const preparation=gate(),f=await fixture(t,{prepareGate:preparation});const sent=f.send();
  await until(()=>f.journal.read(sent.attemptId).state==='preparing');
  const stopping=f.service.stopParent(f.task.parentAnchor);preparation.resolve();await stopping;
  assert.equal(f.journal.read(sent.attemptId).state,'cancelled');assert.equal(f.messages.length,0);assert.equal(f.profiles.length,0);
});

test('unknown process cleanup retains the resource and blocks all new messages until explicit retry',async t=>{
  const f=await fixture(t),sent=f.send();await until(()=>f.messages.length===1);f.failClose(true);
  await f.service.stop(f.task,sent.attemptId);assert.equal(f.service.query(f.task).state,'cleanup_pending');
  assert.equal(f.leases[0].released,false);assert.throws(()=>f.send(),{code:'conversation_busy'});
  f.failClose(false);await f.service.stop(f.task,sent.attemptId);assert.equal(f.leases[0].released,true);
});

test('a delayed old attempt Stop cannot stop the next followup',async t=>{
  const f=await fixture(t),old=f.send();await until(()=>f.messages.length===1);await f.service.stop(f.task,old.attemptId);
  const next=f.send('second');await until(()=>f.messages.length===2);
  await assert.rejects(f.service.stop(f.task,old.attemptId),{code:'stale_conversation'});
  assert.equal(f.service.query(f.task).attemptId,next.attemptId);assert.equal(f.leases[1].released,false);
});

test('foreign owners and duplicate or invalid sequences do not settle a continuation',async t=>{
  const f=await fixture(t),sent=f.send();await until(()=>f.messages.length===1);
  const live=f.registry.getOwner(f.task.childConversationId);
  f.emit({type:'agent_settled'},{owner:{...live,runtimeGeneration:randomUUID()}});
  f.emit({type:'agent_start'},{eventSequence:10});
  f.emit({type:'agent_settled'},{eventSequence:10});f.emit({type:'agent_settled'},{eventSequence:NaN});
  assert.equal(f.journal.read(sent.attemptId).state,'running');assert.equal(f.leases[0].released,false);
  f.emit({type:'agent_settled'},{eventSequence:11});await until(()=>f.leases[0].released);
});

test('a correlated preflight rejection ends only the followup without a settled event', async t => {
  const f = await fixture(t), sent = f.send();
  await until(() => f.commands.length === 1);
  const reject = id => f.emit({ type: 'response', command: 'prompt', id, success: false,
    generationResult: { requestId: id, outcome: 'failed' } });
  reject(randomUUID()); await tick();
  assert.equal(f.leases[0].released, false);
  reject(f.commands[0].id); await tick();
  assert.equal(f.journal.read(sent.attemptId).state, 'failed');
  assert.equal(f.leases[0].released, true); assert.deepEqual(f.task, f.original);
});

for (const event of ['settled', 'preflight']) test('review P-B: failed followup survives cleanup retry after ' + event, async t => {
  const f = await fixture(t), sent = f.send();
  await until(() => f.commands.length === 1);
  const id = f.commands[0].id, read = () => f.journal.read(sent.attemptId);
  f.failClose(true);
  if (event === 'settled') f.emit({ type: 'agent_settled', generationResult: { requestId: id, outcome: 'failed' } });
  else f.emit({ type: 'response', command: 'prompt', id, success: false, generationResult: { requestId: id, outcome: 'failed' } });
  await tick();
  assert.equal(f.service.query(f.task).state, 'cleanup_pending');
  assert.equal(f.service.query(f.task).canStop, true);
  assert.throws(() => f.send(), { code: 'conversation_busy' });
  const first = read();
  assert.equal(first.cleanup, 'unknown'); assert.equal(f.leases[0].released, false);
  await f.service.stop(f.task, sent.attemptId);
  assert.equal(read().cleanup, 'unknown');
  f.failClose(false); await f.service.stop(f.task, sent.attemptId);
  assert.deepEqual([read().state, read().cleanup, f.leases[0].released], ['failed', 'confirmed', true]);
  assert.equal(first.state, 'failed'); assert.equal(f.commands.length, 1);
  assert.equal(f.service.query(f.task).state, 'idle'); assert.deepEqual(f.task, f.original);
});

test('review P-B: a cold retry preserves failure and cannot stop a replacement owner', async t => {
  const f = await fixture(t), sent = f.send();
  await until(() => f.commands.length === 1);
  f.failClose(true);
  f.emit({ type: 'agent_settled', generationResult: { outcome: 'failed' } }); await tick();
  assert.equal(f.journal.read(sent.attemptId).cleanup, 'unknown');
  let owner = { ...f.registry.getOwner(f.task.childConversationId), runtimeGeneration: randomUUID() };
  let closes = 0;
  f.registry.close = async () => { closes++; };
  const cold = f.reopen(() => owner);
  t.after(() => cold.dispose());
  assert.equal(cold.query(f.task).canStop, false);
  await assert.rejects(cold.stop(f.task, sent.attemptId), { code: 'stale_conversation' });
  assert.equal(closes, 0); assert.equal(f.leases[0].released, false);
  owner = null;
  assert.equal(cold.query(f.task).canStop, true);
  await cold.stop(f.task, sent.attemptId);
  const saved = f.journal.read(sent.attemptId);
  assert.deepEqual([saved.state, saved.cleanup, f.leases[0].released], ['failed', 'confirmed', true]);
  assert.equal(closes, 0); assert.equal(f.commands.length, 1); assert.deepEqual(f.task, f.original);
});

test('review P-B: a late command rejection cannot implicitly retry failed followup cleanup', async t => {
  const commandGate = gate(), f = await fixture(t, { commandGate }), sent = f.send();
  await until(() => f.commands.length === 1);
  const id = f.commands[0].id;
  f.failClose(true);
  f.emit({ type: 'response', command: 'prompt', id, success: false, generationResult: { requestId: id, outcome: 'failed' } });
  await tick(); assert.equal(f.closes.length, 1);
  f.failClose(false); commandGate.resolve(); await tick();
  assert.equal(f.closes.length, 1); assert.equal(f.leases[0].released, false);
  await f.service.stop(f.task, sent.attemptId);
  assert.equal(f.closes.length, 2); assert.equal(f.leases[0].released, true);
  assert.equal(f.journal.read(sent.attemptId).state, 'failed');
});
