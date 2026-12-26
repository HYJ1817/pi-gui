import { randomUUID } from 'node:crypto';
import { createSubagentService } from './service.js';
import { isRejectedPrompt, isTaskCleanupRetry } from './protocol.js';
import { createSubagentParent } from './parent.js';
import { appendConversationImpact } from './conversation.js';
import { messageText } from './result.js';
import { taskCreationSettled } from '../worktree-task-scope.js';
import { isSubagentRequestId } from '../runtime-subagent-reservation.js';

const fail = code => { throw Object.assign(Error('Native task execution unavailable.'), {code}); };
const sameOwner = (a,b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key=>a[key]===b[key]);
// sessionId is bound during startup; runtimeId and its generation survive
// that transition and still distinguish every replacement launch.
const sameLaunch = (a,b) => a && b && Object.keys(a).every(key=>key==='sessionId'||a[key]===b[key]);
const reads = new Set(['read','ls','find','grep']);
// Only host-classified generation outcomes cross into the task ledger. Never
// persist exception text, provider payloads or arbitrary provider codes.
function generationError(result) {
  const reason = result?.outcome === 'failed' && result.failure?.class;
  if (['rate_limited','quota_exhausted','auth_error','provider_unavailable','context_overflow',
    'request_incompatible','content_blocked','transport_interrupted'].includes(reason)) return 'child_' + reason;
  if (reason === 'retryable_provider_error') return 'child_provider_unavailable';
  if (reason === 'model_unavailable') return 'model_selection_unavailable';
  return 'child_generation_failed';
}
const workspaceKeys = ['projectId','repoId','workspaceId','workspaceEpoch','cwd','root','branch'];
const workspaceIdentity = value => Object.fromEntries(workspaceKeys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));

// Relations and task callbacks only: Registry and Runtime retain all process,
// native-session and workspace authority. No process/SDK/session pool lives here.
export function createNativeSubagents({ store, getRegistry, prepareWorkspace, getLease = () => null, publish = () => {}, stopConversations = () => Promise.resolve([]) } = {}) {
  const parents = new Map(), children = new Map(), byConversation = new Map();
  const waiters = new Map(), receipts = new WeakSet();
  let disposed = false;
  const registry = () => { const value=getRegistry(); if(!value) fail('registry_unavailable'); return value; };
  const parent = scope => {const record=parents.get(scope);if(disposed||!record||record.valid()!==true)fail('stale_parent_scope');return record;};
  const child = task => {const record=children.get(task.taskId);if(!record||record.conversationId!==task.childConversationId)fail('child_unavailable');return record;};
  function adapter(record) {
    const owner=registry().getOwner(record.conversationId);
    if(!owner?.sessionId)fail('child_not_ready');
    return {owner,adapter:registry().getAdapter(owner)};
  }
  function ready(record) {
    try {const target=adapter(record);return target.adapter.getState().state==='ready'?target:null;}catch{return null;}
  }
  function awaitReady(record, signal) {
    if(signal?.aborted) return Promise.reject(Object.assign(Error('stale_parent_scope'),{code:'stale_parent_scope'}));
    const now=ready(record);if(now)return Promise.resolve(now);
    return new Promise((resolve,reject)=>{
      const finish=(error,value)=>{clearTimeout(timer);if (waiters.get(record) === check) waiters.delete(record);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
      const abort=()=>finish(Object.assign(Error('stale_parent_scope'),{code:'stale_parent_scope'}));
      const check=()=>{
        if(record.stopRequested||record.failed) return finish(Object.assign(Error('child_runtime_failed'),{code:'child_runtime_failed'}));
        const value=ready(record);if(value)finish(null,value);
      };
      const timer=setTimeout(()=>finish(Object.assign(Error('child_readiness_unconfirmed'),{code:'child_readiness_unconfirmed'})),30000);
      waiters.set(record,check);signal?.addEventListener('abort',abort,{once:true});check();
    });
  }
  async function releaseWorkspace(record) {
    if (!record) fail('workspace_cleanup_unconfirmed');
    if (record.released) return { confirmed:true, cleanup:'confirmed' };
    if (record.preparing) fail('workspace_cleanup_unconfirmed');
    if (!record.releasing) record.releasing = Promise.resolve().then(async () => {
      const lease = record.workspace?.taskLease || getLease(record.taskId);
      // A partial creation is not permission to free an unknown Git writer.
      // Its coordinator may already have the opaque quiescence witness, or an
      // explicit backend cleanup decision may have released that exact lease.
      if (record.preparationUnknown && lease?.status?.() !== 'released') fail('workspace_cleanup_unconfirmed');
      if (lease) {
        if (lease.status?.() !== 'released' && await lease.release({confirmed:true}) !== true && lease.status?.() !== 'released') fail('workspace_cleanup_unconfirmed');
      } else if (await record.workspace?.release?.({confirmed:true}) === false) fail('workspace_cleanup_unconfirmed');
      record.released = true;
    }).finally(() => { record.releasing = null; });
    await record.releasing;
    return { confirmed:true, cleanup:'confirmed' };
  }
  function ownsCleanup(record, owner) {
    if (record.failedLaunchOwner) return sameOwner(record.failedLaunchOwner, owner);
    return sameLaunch(record.launchOwner, owner) && (!record.owner || sameOwner(record.owner, owner));
  }
  async function stopChild(task) {
    const record = child(task);
    if (record.stopping) return record.stopping;
    record.stopRequested = true;
    clearImmediate(record.progressFlush);
    record.progressFlush = null;
    record.tools.clear(); record.waitingTools.clear();
    waiters.get(record)?.();
    record.stopping = (async () => {
      if (!record.closed) {
        if (!registry().getOwner(record.conversationId)) await record.launch?.catch(() => {});
        const owner = registry().getOwner(record.conversationId);
        if (owner) {
          if (!ownsCleanup(record, owner)) fail('child_owner_changed');
          // Registry already attempted retirement before rejecting the launch.
          if (record.failedLaunchOwner && !isTaskCleanupRetry(task)) fail('cleanup_pending');
          await registry().close(owner);
        } else {
          // An unknown Registry cleanup retains the owner. An exact dormant
          // reservation confirms there is no process left for this task.
          const reservation = registry().findByRequestId(task.taskId);
          if (reservation?.conversationId !== record.conversationId) fail('child_unavailable');
        }
        record.closed = true;
      }
      await releaseWorkspace(record);
      return {confirmed:true,cleanup:'confirmed'};
    })().finally(() => { record.stopping = null; });
    return record.stopping;
  }
  const service = createSubagentService({store,
    conversationImpact:(impact,owned,anchor)=>appendConversationImpact(getRegistry(),impact,owned,anchor),
    validateScope:scope=>{try{return parent(scope).valid()===true;}catch{return false;}},
    captureSelection:async scope=>{
      const record=parent(scope), state=await record.read('get_state');parent(scope);
      if(!state.model?.provider || !state.model?.id || typeof state.thinkingLevel!=='string')fail('parent_model_unavailable');
      return {provider:state.model.provider,modelId:state.model.id,thinkingLevel:state.thinkingLevel};
    },
    capturePolicy:(scope,item,{toolCallId})=>{
      const record=parent(scope), ceiling=record.getToolGuard()?.captureParentBuiltins(toolCallId);
      if(!ceiling)fail('task_policy_unavailable');
      const builtinTools=ceiling.filter(name=>item.access==='write'||reads.has(name));
      if(!builtinTools.length)fail('task_policy_unavailable');
      return {version:1,leaf:true,builtinTools};
    },
    prepareWorkspace:async(scope,task,options)=>{
      const record=parent(scope);
      // Own preparation before the first await: failure may retain a coordinator
      // lease without ever returning a workspace or reserving a conversation.
      const prepared={scope,taskId:task.taskId,task:task.task,conversationId:null,workspace:null,preparing:true,
        parentLaunchCurrent:record.launchCurrent,
        parentOwner:record.witness?.owner ?? (task.parentAnchor.kind === 'runtime'
          ? registry().getOwner(task.parentAnchor.conversationId) : null),
        preparationUnknown:false,prompted:false,settling:false,
        builtinTools:new Set(task.executionPolicy?.builtinTools || []),progress:{toolCount:0,turnCount:0},tools:new Map(),waitingTools:new Set(),lastSequence:0};
      children.set(task.taskId,prepared);
      try {
        const workspace=await prepareWorkspace(scope,task,{...options,parent:record});
        prepared.workspace=workspace; prepared.preparing=false;
        parent(scope);
        if(options.signal?.aborted)fail('stale_parent_scope');
        return workspaceIdentity(workspace);
      } catch(error) {
        prepared.preparing=false;
        prepared.preparationUnknown=error?.code==='partial_creation' && !taskCreationSettled(error);
        // The service drains this preparation before requesting cleanup. Never
        // discard the error's owner or release unknown resources in a catch.
        throw error;
      }
    },
    releaseWorkspace:task=>releaseWorkspace(children.get(task.taskId)),
    reserveChild:async args=>{
      const record=children.get(args.requestId);if(!record)fail('task_not_found');parent(record.scope);
      const reservation=await registry().reserveInternal(args);
      record.conversationId=reservation.conversationId;
      if (children.get(record.taskId) === record) byConversation.set(record.conversationId,record);
      return reservation;
    },
    launchChild:args=>{
      const record=children.get(args.requestId);if(!record)fail('task_not_found');parent(record.scope);
      if (registry().getOwner(record.conversationId)) fail('child_owner_changed');
      record.launchStarted = true;
      const launch = registry().launchReserved(args, (original, retained) => {
        if (sameLaunch(record.launchOwner, original) && (!record.owner || sameOwner(record.owner, original))) {
          record.failedLaunchOwner = retained;
        }
      });
      record.launch = launch;
      return launch.then(result => {
        record.launchOwner ||= result.owner || registry().getOwner(record.conversationId);
        if (!sameLaunch(record.launchOwner, result.owner || registry().getOwner(record.conversationId))) fail('child_owner_changed');
        return result;
      }).finally(() => { record.launch = null; });
    },
    configureChild:async(scope,task,_handle,{signal})=>{
      const record=child(task), target=await awaitReady(record,signal);parent(scope);
      if (!sameLaunch(record.launchOwner,target.owner)) fail('child_owner_changed');
      record.owner=target.owner;
      const isCurrent=()=>{try{return !record.stopRequested&&parent(scope).valid()===true&&sameOwner(target.owner,registry().getOwner(record.conversationId));}catch{return false;}};
      const selection=await target.adapter.configureTaskSelection(task.requestedModel,{isCurrent});parent(scope);
      return {actualModel:selection};
    },
    promptChild:async(scope,task)=>{
      const record=child(task), target=adapter(record);parent(scope);
      if (!sameOwner(record.owner, target.owner)) fail('child_owner_changed');
      record.prompted=true;record.startedAt=performance.now();
      record.promptId=randomUUID();
      try { await registry().command(target.owner,{type:'prompt',id:record.promptId,message:task.task}); }
      catch (error) {
        // A synchronous terminal frame can already have retired this owner
        // before command() performs its final owner check.
        if (!record.settling) throw error;
      }
      parent(scope);
    },
    stopChild,
    canCleanupResources(task) {
      const record = children.get(task.taskId);
      if (!record || record.preparing || record.conversationId !== task.childConversationId) return false;
      try {
        if (record.parentLaunchCurrent && !record.parentLaunchCurrent()) return false;
        if (task.parentAnchor.kind === 'runtime') {
          const parentOwner = registry().getOwner(task.parentAnchor.conversationId);
          if (!sameLaunch(record.parentOwner, parentOwner) || parentOwner.sessionId !== task.parentAnchor.nativeSessionId) return false;
        }
        if (!record.conversationId || record.closed) return true;
        const owner = registry().getOwner(record.conversationId);
        return owner ? ownsCleanup(record, owner)
          : registry().findByRequestId(task.taskId)?.conversationId === record.conversationId;
      } catch { return false; }
    },
    verifyDelivery:(_scope,_delivery,receipt)=>({state:receipts.has(receipt)?'recorded':'unknown'}),
    onCleanupConfirmed(task) {
      const record = children.get(task.taskId);
      if (!record?.released) return;
      children.delete(task.taskId);
      if (byConversation.get(record.conversationId) === record) byConversation.delete(record.conversationId);
    },
    publish,
  });
  async function finishChild(record, outcome) {
    // A Stop during branch/locator verification owns cleanup and the ledger.
    // A late proof (or its rejection) cannot implicitly retry a failed Stop.
    if (record.stopRequested) return;
    let cleanup = 'unknown';
    try { await stopChild({ taskId: record.taskId, childConversationId: record.conversationId }); cleanup = 'confirmed'; }
    catch { /* Retain the original owner and lease for explicit retry. */ }
    try { service.settle(record.scope, record.taskId, { ...outcome, cleanup }); }
    catch { /* Stop owns cancellation. The service retains uncertain terminal writes without repeating disposal. */ }
  }
  async function settleChild(record,event) {
    if(record.settling||!record.prompted)return;
    record.settling=true;
    let outcome;
    try {
      parent(record.scope);
      const target=adapter(record);let path=null;
      const branch=await registry().executionBranch(target.owner,null,entries=>{path=structuredClone(entries);},{settleChild:true});
      parent(record.scope);
      if(!branch||!path||!sameOwner(target.owner,registry().getOwner(record.conversationId)))fail('child_result_unconfirmed');
      const userIndex=path.findLastIndex(entry=>entry.type==='message'&&entry.message?.role==='user');
      if(userIndex<0||messageText(path[userIndex].message)!==record.task)fail('child_result_unconfirmed');
      const message=path.slice(userIndex+1).findLast(entry=>entry.type==='message'&&entry.message?.role==='assistant')?.message;
      const text=messageText(message);
      const success=event.aborted!==true&&(!event.generationResult||event.generationResult.outcome==='success')
        && ['stop','length'].includes(message?.stopReason)&&Boolean(text.trim());
      outcome={state:success?'completed':event.aborted?'interrupted':'failed',
        result:success?{summary:text,truncated:message.stopReason==='length'}:null,
        errorCode:success?null:generationError(event.generationResult)};
    } catch {
      outcome={state:'failed',result:null,errorCode:'child_result_unconfirmed'};
    }
    await finishChild(record, outcome);
  }
  function observeWaiting(record,native) {
    if (!record.prompted || record.stopRequested) return;
    const calls=record.waitingTools, wasWaiting=calls.size>0;
    if (native?.type==='tool_wait_state') {
      if (typeof native.waiting!=='boolean' || typeof native.toolCallId!=='string'
        || !native.toolCallId || native.toolCallId.length>256) return;
      if (native.waiting && calls.size<128) calls.add(native.toolCallId);
      else if (!native.waiting) calls.delete(native.toolCallId);
    } else if (native?.type==='tool_execution_end') calls.delete(native.toolCallId);
    else if (native?.type==='agent_settled') calls.clear();
    if (wasWaiting!==(calls.size>0)) {
      try {service.recordWaiting(record.scope,record.taskId,{waiting:calls.size>0,reason:'resource',resumeState:'running'});}
      catch { /* Revoked parent/storage never grants a new execution state. */ }
    }
  }
  function observeProgress(record,native) {
    if (!record.prompted || record.stopRequested) return;
    if (!['agent_start','turn_start','tool_execution_start','tool_execution_end','agent_settled'].includes(native?.type)) return;
    const facts=record.progress;
    if (native.type==='turn_start') facts.turnCount=Math.min(Number.MAX_SAFE_INTEGER,facts.turnCount+1);
    if (native.type==='tool_execution_start' && record.builtinTools.has(native.toolName)
      && typeof native.toolCallId==='string' && native.toolCallId.length<=256 && record.tools.size<128 && !record.tools.has(native.toolCallId)) {
      record.tools.set(native.toolCallId,native.toolName);facts.toolCount=Math.min(Number.MAX_SAFE_INTEGER,facts.toolCount+1);
    }
    if (native.type==='tool_execution_end') record.tools.delete(native.toolCallId);
    if (native.type==='agent_settled') record.tools.clear();
    const currentTool=[...record.tools.values()].at(-1);
    if (currentTool) facts.currentTool=currentTool; else delete facts.currentTool;
    facts.durationMs=Math.max(facts.durationMs || 0,Math.floor(performance.now()-record.startedAt));
    // RPC commonly emits several progress frames in one read. Persist their
    // latest cumulative facts once, keeping lifecycle transitions synchronous.
    if (native.type === 'agent_settled') flushProgress(record);
    else record.progressFlush ||= setImmediate(() => flushProgress(record));
  }
  function flushProgress(record) {
    clearImmediate(record.progressFlush);
    record.progressFlush = null;
    if (record.stopRequested) return;
    try { service.recordProgress(record.scope, record.taskId, record.progress); }
    catch { /* Revoked scope or storage never authorizes invented progress. */ }
  }
  function observe(event) {
    const id=event.owner?.conversationId||event.conversationId;
    const record=byConversation.get(id);
    if (!record) return;
    const owner=registry().getOwner(id);
    if (record.launchStarted && !record.launchOwner && event.type === 'runtime_state' && sameOwner(event.owner,owner)) {
      record.launchOwner = owner;
    }
    // A conversation ID is not execution authority: delayed callbacks from a
    // retired runtime must not settle or stop its replacement owner.
    const current=record&&event.type==='runtime_event'&&sameOwner(event.owner,owner)
      &&sameLaunch(record.launchOwner,owner)&&(!record.owner||sameOwner(record.owner,owner));
    const native=current?event.event:null;
    if(native?.type==='bridge_status'&&['error','exited'].includes(native.state)&&!record.stopRequested)record.failed=true;
    waiters.get(record)?.();
    if(!current || record.stopRequested || !Number.isSafeInteger(event.eventSequence)
      || event.eventSequence<=record.lastSequence) return;
    try {parent(record.scope);} catch {return;}
    record.lastSequence=event.eventSequence;
    observeWaiting(record,native);
    observeProgress(record,native);
    if(native?.type==='agent_start') {try{service.markRunning(record.scope,record.taskId);}catch{ /* Revoked parent. */ }}
    if(native?.type==='agent_settled')void settleChild(record,native);
    const rejected = isRejectedPrompt(native, record.promptId);
    if ((rejected || native?.type === 'bridge_status' && ['error', 'exited'].includes(native.state))
      && !record.settling && !record.stopRequested) {
      record.settling=true;
      void finishChild(record, { state: 'failed', result: null,
        errorCode: rejected ? generationError(native.generationResult) : 'child_runtime_failed' });
    }
  }
  function scopeForAnchor(anchor) {
    for (const [scope] of parents) {
      try {
        parent(scope);
        if (sameOwner(scope.parentAnchor,anchor)) return scope;
      } catch { /* An absent anchor, revoked launch or historical root is read-only. */ }
    }
    fail('stale_parent_scope');
  }
  async function stopConversationsConfirmed(scope) {
    let anchor = null;
    try { anchor = scope.parentAnchor; } catch { /* A historical follow-up needs only its live scope. */ }
    try {
      const result = await stopConversations(anchor, scope);
      return { confirmed: Array.isArray(result)
        && result.every(item => item?.status === 'fulfilled' && item.value?.confirmed === true), result };
    } catch {
      // Still drain the parent's other children before reporting failure.
      return { confirmed: false, result: [] };
    }
  }
  const engine={service,observe,stopConversations,stopConversationsConfirmed,
    canCancelTask(task) { return service.canStopFromUi(task); },
    async cancelFromUi(parentAnchor,taskIds,selected) {
      if (selected?.length && selected.every(isTaskCleanupRetry)) {
        if (selected.length !== taskIds.length || selected.some(task => !sameOwner(task.parentAnchor, parentAnchor)
          || !taskIds.includes(task.taskId))) fail('stale_parent_scope');
        // The HTTP route freshly verifies each native anchor. Retry uses the
        // original in-memory cleanup owner only, even when delivery is revoked.
        return Promise.all(selected.map(task => service.retryCleanupFromUi(task)));
      }
      // The GUI route proves the persisted parent branch first. Resolve only
      // against private live scopes; a native session ID alone is never enough.
      return service.cancel(scopeForAnchor(parentAnchor),{taskIds});
    },
    registerParent(scope,record) {if(disposed||parents.has(scope))fail('stale_parent_scope');parents.set(scope,record);},
    invalidateParent(scope, info = {}) {
      try{service.freeze(scope);}catch{ /* Memory authority was already revoked by the RPC parent. */ }
      parents.delete(scope);
      if (info.reason === 'parent_stopped') return;
      const followups = Promise.resolve().then(() => stopConversationsConfirmed(scope));
      return Promise.all([followups, service.stopScope(scope)]).then(([conversations, result]) => ({
        ...result, conversations: conversations.result,
        confirmed: conversations.confirmed && result.confirmed === true,
      }));
    },
    createParent(options) {return createSubagentParent({...options,engine});},
    async dispatch(scope,command,options) {
      parent(scope);
      if(command.tool==='gui_subagent_spawn')return service.spawn(scope,command,options);
      if(command.tool==='gui_subagent_status')return service.status(scope,command.input);
      if(command.tool==='gui_subagent_wait')return service.wait(scope,command.input,options);
      if(command.tool==='gui_subagent_cancel')return service.cancel(scope,command.input);
      fail('invalid_tool_call');
    },
    async confirmReceipt(scope,receipt) {
      parent(scope);
      if(!receipt?.proof?.sourceIdentity||!receipt.proof.entryId||receipt.nativeSessionId!==scope.nativeSessionId)fail('delivery_unproven');
      receipts.add(receipt);
      try{return await service.confirmDelivery(scope,receipt);}finally{receipts.delete(receipt);}
    },
    resolveExecutionProfile:args=>isSubagentRequestId(args.requestId)?service.resolveExecutionProfile(args):null,
    async dispose() {if(disposed)return;await service.dispose();disposed=true;parents.clear();},
  };
  return Object.freeze(engine);
}
