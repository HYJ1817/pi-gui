/* Main chat generation ownership and safe error normalization, before SSE.
 * Never stores user message/images. Pi's own retries finish at agent_settled. */
import { classifyGenerationError } from '../lib/model-fallback.js';
const INTERACTIVE_APPROVALS=new Set(['select','confirm','input','editor']);
const TURN_EVENTS=new Set(['agent_start','agent_end','agent_settled','message_start','message_update','message_end','auto_retry_start','auto_retry_end','tool_execution_start','tool_execution_update','tool_execution_end']);
export function safeMessage(message) {
  if(!message || typeof message!=='object') return message;
  if(typeof message.errorMessage!=='string') return message;
  return {...message,errorMessage:classifyGenerationError({message:message.errorMessage,source:'pi-assistant',stopReason:message.stopReason}).reason};
}
function noteText(owner, text) {
  if(typeof text!=='string' || !text) return;
  if(/\S/.test(text)) owner.visible=true;
  else owner.whitespace=true;
}
function noteContent(owner, message) {
  if(owner.visible || message?.role!=='assistant') return;
  if(typeof message.content==='string') return noteText(owner,message.content);
  if(!Array.isArray(message.content)) return;
  for(const part of message.content) {
    if(part?.type==='text') noteText(owner,part.text);
    if(part?.type==='toolCall' || (part?.type==='thinking' && typeof part.thinking==='string' && part.thinking)) owner.visible=true;
    if(owner.visible) return;
  }
}
function safeTree(tree) {
  const clone=node=>({...node,...(node?.entry?.message?{entry:{...node.entry,message:safeMessage(node.entry.message)}}:{})});
  const roots=tree.map(clone),stack=tree.map((node,i)=>[node,roots[i]]);
  while(stack.length){const [node,copy]=stack.pop();if(!Array.isArray(node?.children))continue;
    copy.children=node.children.map(clone);node.children.forEach((child,i)=>stack.push([child,copy.children[i]]));}
  return roots;
}
export function createModelGeneration({ subagent = false } = {}) {
  let owner=null,replayOwner=null,busy=false;
  function reset(){owner=null;replayOwner=null;}
  // An interruption revokes replay admission immediately. Keep the old
  // generation observation until Pi settles so its outcome remains attributable.
  function revokeReplay() { replayOwner=null; if(owner) owner.replayRevoked=true; }
  function finishOwner(result) {
    // Whitespace alone is not a successful answer. Keep the conservative
    // no-replay rule for partial output, including failed or unknown turns.
    const anyOutput=owner.visible || owner.whitespace;
    replayOwner=owner.replayRevoked || anyOutput
      || result.outcome==='failed' && !result.failure?.retryable ? null : owner.id;
    return {requestId:owner.id,...result,hasVisibleOutput:result.outcome==='success'?owner.visible:anyOutput};
  }
  function guardCommand(cmd) {
    if(!cmd?.__fallbackOwner) return;
    if(cmd.__fallbackOwner!==replayOwner || busy || !['set_model','prompt'].includes(cmd.type)) throw Object.assign(Error('自动备用请求已失效，未执行'), { code: 'stale_runtime' });
  }
  function noteCommandAccepted(cmd) {
    if(cmd.type==='prompt') {
      if(busy || owner){reset();return;}
      replayOwner=null;
      // A delegated task may begin with an absolute path. Keep its prompt ID
      // for preflight errors without granting slash commands fallback replay.
      const slash = cmd.message?.trimStart().startsWith('/');
      owner=typeof cmd.id==='string' && (!slash || subagent === true)
        ? {id:cmd.id,started:false,visible:false,whitespace:false,last:null,replayRevoked:slash} : null;
      busy=true;
    } else if(['steer','follow_up','abort','new_session','switch_session','fork','clone','set_model'].includes(cmd.type)) {
      if(cmd.type==='set_model' && cmd.__fallbackOwner===replayOwner && replayOwner) return;
      reset();
    }
  }
  function observe(event) {
    let out={...event};
    if(event.type==='bridge_status' && event.state!=='ready'){reset();busy=false;}
    if(event.type==='agent_start'){busy=true;if(owner)owner.observedStart=true;else replayOwner=null;}
    if(event.type==='response' && ['new_session','fork','clone','switch_session'].includes(event.command) && event.success){reset();busy=false;}
    // Correlate an approval only to an already observed, host-admitted
    // prompt. A renderer may subscribe after agent_start. The relation is
    // retired by the same cuts as generation ownership (including Stop).
    const ownedApproval=event.type==='extension_ui_request' && INTERACTIVE_APPROVALS.has(event.method)
      && owner?.observedStart && !owner.replayRevoked;
    if(owner && (TURN_EVENTS.has(event.type) || ownedApproval)) out.generationRequestId=owner.id;
    if(event.type==='message_update') {
      const ae=event.assistantMessageEvent;
      if(owner && !owner.visible) {
        if(ae?.type==='text_delta') noteText(owner,ae.delta);
        if(ae?.type==='toolcall_start' || (ae?.type==='thinking_delta' && typeof ae.delta==='string' && ae.delta)) owner.visible=true;
        noteContent(owner,ae?.partial);
      }
      if(ae) out.assistantMessageEvent={...ae,...(ae.partial?{partial:safeMessage(ae.partial)}:{}),...(ae.error?{error:safeMessage(ae.error)}:{})};
    }
    if(event.message) out.message=safeMessage(event.message);
    if(Array.isArray(event.messages)) out.messages=event.messages.map(safeMessage);
    for(const key of ['errorMessage','finalError']) if(typeof event[key]==='string') out[key]=classifyGenerationError({message:event[key],source:'pi-assistant'}).reason;
    if(owner && !owner.visible) {
      if(['tool_execution_start','compaction_start','extension_error'].includes(event.type)) owner.visible=true;
      noteContent(owner,event.message);
    }
    if(owner && event.type==='message_end' && event.message?.role==='assistant') {
      const m=event.message;
      owner.last=m.stopReason==='error' || m.stopReason==='aborted'
        ? {outcome:'failed',failure:classifyGenerationError({message:m.errorMessage,source:'pi-assistant',stopReason:m.stopReason})}
        : ['stop','toolUse','length'].includes(m.stopReason)?{outcome:'success'}:{outcome:'unknown'};
    }
    if(owner && event.type==='auto_retry_end' && event.success===false && typeof event.finalError==='string') {
      // Some failed native retries end without another assistant message.
      // Keep the turn live until settled and allow a later success to supersede it.
      const failure=classifyGenerationError({message:event.finalError,source:'pi-assistant'});
      if(failure.class==='transport_interrupted' && (!owner.last || owner.last.failure?.retryable || owner.last.outcome==='unknown')) {
        owner.last={outcome:'failed',failure};
      }
    }
    if(event.type==='response' && ['prompt','steer','follow_up'].includes(event.command)) {
      if(event.success===false) out.error=classifyGenerationError({message:event.error,source:'pi-prompt-preflight'}).reason;
      if(owner && event.command==='prompt' && event.id===owner.id) {
        if(event.success===true && event.data?.disposition==='started') owner.started=true;
        else if(event.success===false){out.generationResult=finishOwner({outcome:'failed',
          failure:classifyGenerationError({message:event.error,source:'pi-prompt-preflight'})});owner=null;busy=false;}
        else {reset();if(event.data?.disposition==='handled')busy=false;}
      }
    }
    if(event.type==='agent_settled') {
      if(owner?.started) out.generationResult=finishOwner(owner.last||{outcome:'unknown'});
      owner=null;busy=false;
    }
    // History carries no ownership; normalize error fields there too.
    if(event.type==='response' && event.command==='get_messages' && event.success){
      if(Array.isArray(event.data)) out.data=event.data.map(safeMessage);
      else if(Array.isArray(event.data?.messages))out.data={...event.data,messages:event.data.messages.map(safeMessage)};
    }
    if(event.type==='response' && event.command==='get_tree' && event.success && Array.isArray(event.data?.tree))out.data={...event.data,tree:safeTree(event.data.tree)};
    return out;
  }
  return {noteCommandAccepted,observe,guardCommand,reset,revokeReplay};
}
