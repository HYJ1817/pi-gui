/* Single coordinator for a single owned user prompt. Payload stays in closure,
 * never in the public runtime/history. Model switching is injected by rpc.js. */
import { S, el } from './state.js';
import { fetchProjectConfig, sendCommand } from './api.js';
import { toast } from './ui/toast.js';
import { updateSendState } from './composer.js';
import { modelIdentity } from './model-capabilities.js';
import { refreshClassicExecutionView } from './classic-execution-view.js';
import { normalizeFallbackConfig, sameModel, safeFallbackFailure, safeFallbackTransition, nextFallbackCandidate, createFallbackRuntime } from './model-fallback.js';
let active=null,epoch=0,sequence=0,switchModel=null;
const requestPrefix='composer-generation-'+Math.random().toString(36).slice(2)+'-';
const sessionIdentity=()=>S.state?.sessionId || S.state?.sessionFileName || null;
function identity(){return {workspace:S.workspaceGeneration,cwd:S.cwd,session:sessionIdentity(),run:S.bridgeRun,instance:S.bridgeInstance};}
function owns(s){const i=identity();return active===s && s.epoch===epoch && !S.switching && S.bridgeState==='ready'
  && S.transportOnline !== false && !S.transportRecovering && Object.keys(i).every(k=>i[k]===s.identity[k]);}
export function setFallbackModelSwitcher(fn){switchModel=fn;}
function publish(s){
  S.fallbackRuntime=s.runtime.snapshot();
  S.fallbackActive=S.fallbackRuntime.active;
  renderFallbackStatus();
  updateSendState();
  refreshClassicExecutionView();
}
function finish(s,result,{cleanup=false,notice=''}={}) {
  if(active!==s)return;
  clearTimeout(s.receiptTimer);
  if(cleanup && owns(s))s.cleanup();
  else s.retain?.();
  s.runtime.finish(result);active=null;publish(s);
  // Release large request/image buffers at the terminal boundary.
  s.command=null;s.cleanup=null;s.retain=null;s.notifyPrompt=null;
  if(notice)toast(notice,result==='completed'?'info':'warn');
}
export function cancelFallback(reason='user-operation') {
  epoch++;
  if(active)finish(active,'cancelled');
  if (['workspace-switch','session-switch','session-changed','boot','bridge-lifecycle'].includes(reason)) {
    S.fallbackRuntime=null;renderFallbackStatus();
  }
}
S.cancelFallback=cancelFallback;
async function dispatchAttempt(s, previous) {
  const id = s.requestId;
  clearTimeout(s.receiptTimer);
  s.receiptTimer = setTimeout(() => {
    if (owns(s) && s.requestId === id) finish(s, 'stopped', { notice: '提交未获 Pi 确认，自动备用已停止。' });
  }, 45000);
  const result = await sendCommand({ ...s.command, id, ...(previous ? { __fallbackOwner: previous } : {}) },
    { signal: AbortSignal.timeout(30000) });
  if (active === s && s.requestId === id && !result?.ok) finish(s, 'stopped');
}

export async function startFallbackRequest(command,cleanup,retain,notifyPrompt) {
  if(command.type!=='prompt' || command.message.trimStart().startsWith('/') || !sessionIdentity() || !switchModel) return false;
  if(S.transportOnline === false || S.transportRecovering) return true;
  const before=identity(),startEpoch=epoch;
  const j=await fetchProjectConfig(null, { signal: AbortSignal.timeout(30000) });
  if(startEpoch!==epoch || Object.keys(before).some(k=>before[k]!==identity()[k]) || S.switching || S.bridgeState!=='ready'
    || S.transportOnline === false || S.transportRecovering)return true;
  if(!j?.ok || !j.hasProject || !j.config || (j.cwd && j.cwd!==S.cwd))return false;
  const config=normalizeFallbackConfig(j.config.fallback,S.state?.model);
  if(!config.enabled)return false;
  const model=modelIdentity(S.state?.model);
  if(!model.providerId || !model.modelId || S.streaming)return false;
  const s=active={epoch,identity:before,config,command:{...command,images:command.images?.map(i=>({...i}))},cleanup,
    requestId:requestPrefix+(++sequence),processing:false,retain,notifyPrompt,
    requirements:{textInput:true,imageInput:!!command.images?.length},runtime:createFallbackRuntime({generation:epoch,originalModel:model})};
  publish(s);
  await dispatchAttempt(s);
  return true;
}
export function observeFallbackState(data) {
  if(active && (data?.sessionId || data?.sessionFileName) && (data.sessionId || data.sessionFileName)!==active.identity.session)cancelFallback('session-changed');
}
export function observeFallbackEvent(evt) {
  if(evt?._replay)return;
  const s=active;
  if(!s)return;
  if(!owns(s)){cancelFallback('identity-changed');return;}
  if(evt.type==='agent_start' && evt.generationRequestId!==s.requestId){cancelFallback('other-generation');return;}
  if(evt.type==='agent_settled' && !evt.generationResult){finish(s,'stopped',{notice:'Pi 未提供可归属的生成结果，自动备用未执行。'});return;}
  const result=evt.generationResult;
  if (evt.type === 'response' && evt.command === 'prompt' && evt.id === s.requestId) {
    if (evt.success === true && ['started', 'queued'].includes(evt.data?.disposition)) s.notifyPrompt?.();
    if (evt.success === true && ['queued', 'handled'].includes(evt.data?.disposition)) return finish(s, 'completed', { cleanup: true });
    if (evt.success === true && evt.data?.disposition === 'started') clearTimeout(s.receiptTimer);
    if (evt.success === false && result?.requestId !== s.requestId) return finish(s, 'stopped');
  }
  if(!result || result.requestId!==s.requestId || s.processing)return;
  clearTimeout(s.receiptTimer);
  s.processing=true;
  // Let agent_settled UI finish first; Pi native retry lifecycle has priority.
  queueMicrotask(()=>completeAttempt(s,result));
}
async function completeAttempt(s,result) {
  if(!owns(s))return;
  if(result.outcome==='success')return finish(s,'completed',{cleanup:true,
    notice:s.runtime.snapshot().history.length?'已使用备用模型完成请求，当前模型保持不变。':''});
  const mismatch=result.transitionType==='capability_mismatch' && ['textInput','imageInput'].includes(result.capability);
  const failure=mismatch?safeFallbackTransition(result):safeFallbackFailure(result.failure);
  if(!mismatch && (result.outcome!=='failed' || result.hasVisibleOutput!==false || !failure.retryable)) {
    return finish(s,'stopped',{notice:result.hasVisibleOutput?'已有回答或工具活动，自动备用未执行。':failure.reason});
  }
  const chosen=nextFallbackCandidate({...s.config,attemptedModels:s.runtime.snapshot().attemptedModels,models:S.models,requirements:s.requirements});
  if(!chosen.candidate)return finish(s,'exhausted',{notice:'备用模型已耗尽或不适合当前请求，已停止自动切换。'});
  const id=chosen.candidate;
  s.runtime.attempt(id,failure,chosen.unconfirmed);publish(s);
  toast(`${failure.reason}，正在尝试 ${id.providerId} / ${id.modelId}${chosen.unconfirmed.length?'（输入能力未确认）':''}。`,'info');
  const confirmed=await switchModel(id,s.requestId);
  if(!owns(s))return;
  if(!confirmed || !sameModel(S.state?.model,id))return finish(s,'stopped',{notice:'Pi 未确认备用模型，已停止自动切换。'});
  s.runtime.confirmed(S.state.model);publish(s);
  // Recheck actual Pi-reported capabilities, not the older discovery list.
  const check=nextFallbackCandidate({chain:[id],models:[S.state.model],requirements:s.requirements});
  if(!check.candidate){s.processing=false;return completeAttempt(s,{transitionType:'capability_mismatch',capability:check.skipped[0]?.capability});}
  if(S.streaming)return finish(s,'stopped',{notice:'Pi 已开始另一轮工作，自动备用未执行。'});
  const previous=s.requestId;s.requestId=requestPrefix+(++sequence);s.processing=false;
  await dispatchAttempt(s,previous);
}
export function renderFallbackStatus() {
  let box=document.getElementById('fallbackStatus');
  if(!box){box=document.createElement('details');box.id='fallbackStatus';box.className='fallback-status';el.composerBox.prepend(box);}
  const state=S.fallbackRuntime;
  box.hidden=!state;box.replaceChildren();if(!state)return;
  const summary=document.createElement('summary');
  const labels={running:'自动备用已启用，正在等待 Pi 结果',switching:'正在切换备用模型',completed:'请求已完成',stopped:'自动备用已停止',exhausted:'备用模型已耗尽',cancelled:'自动备用已取消'};
  summary.textContent=labels[state.phase] || '自动备用';box.appendChild(summary);
  const results={switching:'切换中',running:'生成中',failed:'失败',completed:'已完成',cancelled:'已取消',exhausted:'已耗尽',stopped:'已停止'};
  for(const h of state.history){const row=document.createElement('div');row.textContent=`${h.from.providerId}/${h.from.modelId} → ${h.to.providerId}/${h.to.modelId} · ${h.reason} · ${results[h.result] || '已结束'}${h.unconfirmed.length?' · 输入能力未确认':''}`;box.appendChild(row);}
  el.btnStop.hidden=!(S.streaming || S.fallbackActive);
}
