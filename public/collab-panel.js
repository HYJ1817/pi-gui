import { S } from './state.js';
import { collabDocumentAction, gitConversationScope } from './api.js';
import { runtimeStore, onRuntimeChange } from './runtime-state.js';
import { workspaceView } from './ui/workspace-surface.js';
import { openSecondarySurface, secondarySurfaceInstance } from './ui/secondary-surface.js';
import { createPaneHeader } from './right-pane.js';
import { mountCollabCanvas } from './collab-canvas.js';
import { mountCollabProductivity } from './collab-canvas-productivity.js';
import { mountCollabProposal } from './collab-proposal.js';
import { confirmModal, confirmSurfaceMeta, dismissConfirm } from './ui/modal.js';
import { createHelpIcon } from './ui/primitives.js';
import { closePop, currentAnchor } from './ui/popover.js';

const node=(tag,className,text)=>{const domNode=document.createElement(tag);if(className)domNode.className=className;if(text!==undefined)domNode.textContent=text;return domNode;};
function context() {
  const conversationId=gitConversationScope(),view=workspaceView();
  const record=conversationId?runtimeStore.get(conversationId):null;
  const owner=conversationId?record?.owner:S.legacyOwner;
  const headers={...(conversationId?{'X-Pi-Gui-Conversation':conversationId}:{}),'X-Pi-Gui-Owner':JSON.stringify(owner??null)};
  return {valid:Boolean(owner?.sessionId && !S.switching && (view==='chat'&&!conversationId || view==='runtime'&&conversationId&&record?.item?.lifecycle==='ready')),headers,
    draft:record?.item?.provisional===true && record.item.lifecycle==='dormant',
    hasHistory:conversationId ? record?.item?.hasHistory===true
      : S.state?.sessionId===owner?.sessionId && Number.isSafeInteger(S.state?.messageCount) && S.state.messageCount>0,
    signature:JSON.stringify([S.workspaceGeneration,S.cwd,conversationId?null:S.bridgeRun,view,conversationId,headers])};
}

// A second Launcher choice retries a blocked panel. Live editors and in-flight
// opens still use the existing singleton, including any unsaved input.
const blockedPanels = new WeakSet();
export function openCollabPanel({ replace = false } = {}) {
  return openSecondarySurface('collab', mountCollabPanel, {
    label: '协同文档', replace: replace || blockedPanels.has(secondarySurfaceInstance('collab')),
  });
}

/* Only this adapter holds the current server snapshot. Canvas emits intents;
 * request failures preserve that snapshot, and context changes synchronously
 * remove it before any pending response can repaint or enable a new owner.
 * Agent 建议查询独立于用户编辑，每个面板同时只允许一个查询在途。
 * 与生成请求交错时，由服务端回执确认查询结果所属的生成任务。 */
export function mountCollabPanel(host,view) {
  const captured=context();
  const help=createHelpIcon({
    ariaLabel:'画布快捷键',
    tooltipText:'拖动节点或空白处，Shift+拖动框选，滚轮缩放。\nCtrl+点击多选，Ctrl+A 全选，Ctrl+C/V 复制粘贴，Ctrl+D 创建副本。\nDelete 删除所选，方向键移动所选。',
  });
  help.hidden=true;
  const {el:head,subtitle}=createPaneHeader({title:'协同文档',actions:[help]});head.classList.add('collab-head');
  const closeHelp=()=>{if(currentAnchor()===help)closePop();};
  const body=node('div','collab-panel-body'),status=node('p','collab-panel-status','正在读取文档…');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const controls=node('div','collab-panel-actions'),create=node('button','','新建流程图'),reload=node('button','','重新打开');
  const recheck = node('button', 'btn', '重新检查');
  create.type = reload.type = recheck.type = 'button';
  create.hidden = reload.hidden = recheck.hidden = true;
  controls.append(create, reload, recheck);
  const agentRow=node('div','collab-agent-row');
  const instruction=node('input','collab-agent-input');instruction.type='text';instruction.maxLength=2000;
  instruction.placeholder='描述要让 Agent 修改的内容，例如：把流程拆成三个分支，再增加一个异常处理节点。';
  const generateBtn=node('button','','让 Agent 修改');generateBtn.type='button';generateBtn.hidden=true;
  agentRow.append(instruction,generateBtn);
  const canvasHost=node('div','collab-canvas-host'),productivityHost=node('div','collab-productivity-host'),proposalHost=node('div','collab-proposal-host');
  const source=node('p','collab-panel-source','Agent 建议来源尚未接入；当前支持用户编辑与保存。');
  agentRow.hidden=source.hidden=true;
  body.append(status,controls,agentRow,canvasHost,productivityHost,proposalHost,source);host.append(head,body);
  let alive=true,invalid=false,busy=false,generating=false,sequence=0,snapshot=null,canvas=null,productivity=null,proposal=null;
  let polling=null,pollPending=null,lastInstruction='';
  let waitingForHistory=false;
  let editorToClose = null;
  const confirmationOwner=crypto.randomUUID();
  const dismissOwnedConfirmation=()=>{if(confirmSurfaceMeta()?.collabSurface===confirmationOwner)dismissConfirm();};
  const current=()=>alive && !invalid && view.isCurrent() && context().valid && context().signature===captured.signature;
  const closeEditor=id=>{if(id)void collabDocumentAction({action:'close',editorId:id},captured.headers);};
  /* 导出结果提示合成：adapter 在 onExport 之后还会发「导出完成」通知，
   * 面板把下载去向并入同一条状态，避免下载提示被立即覆盖。 */
  let downloadPending=null,downloadFailed=null;
  const productivityNotice=notice=>{
    if(!current())return;
    let text=notice.message;
    if(notice.level!=='error'&&(downloadPending||downloadFailed)&&notice.message.includes('导出完成')){
      if(downloadPending){text=`${notice.message} 已开始下载 ${downloadPending}。`;downloadPending=null;}
      else{text=`${notice.message}（${downloadFailed}）`;downloadFailed=null;}
    }
    status.textContent=text;
  };
  /* Canvas and productivity toolbar speak the same intent dialect; one shared
   * completion path adds the envelope and submits through the guarded request
   * channel — Owner/CAS authority stays entirely server-side.
   * 返回是否实际受理：busy/只读/会话失效时返回 false，生产力工具条据此保留预览。 */
  const submitIntents=intents=>{
    if(!current()||busy||!snapshot?.document)return false;
    const baseRevision=snapshot.document.revision;
    const ops=intents.map(intent=>({opId:crypto.randomUUID(),type:intent.type,params:intent.params,baseRevision,actor:'user'}));
    void request('operations',{ops});
    return true;
  };
  /* Blob URL 生命周期：不在 click 事件里同步释放（会与浏览器启动下载竞争），
   * 改为登记后由定时器延后释放；面板失效/销毁时立即释放全部未决 URL。 */
  const liveDownloadUrls=new Map();
  const scheduleRevoke=url=>{
    const timer=window.setTimeout(()=>{if(liveDownloadUrls.delete(url))URL.revokeObjectURL(url);},60000);
    liveDownloadUrls.set(url,timer);
  };
  const revokeDownloads=()=>{for(const [url,timer] of liveDownloadUrls){window.clearTimeout(timer);URL.revokeObjectURL(url);}liveDownloadUrls.clear();};
  const downloadExport=result=>{
    if (!current()) return;
    // 文件名绑定导出开始时的快照（adapter 附带的 source）；异步导出期间文档变化
    // 不会造成文件名与内容版本不一致。
    const source=result.source??{documentId:snapshot?.document?.documentId,revision:snapshot?.document?.revision,title:snapshot?.document?.title};
    const safe=(source.title||source.documentId||'flowchart').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'-').slice(0,60)||'flowchart';
    const name=`${safe}-r${source.revision??0}.${result.format==='png'?'png':'svg'}`;
    try{
      const anchor=document.createElement('a');anchor.download=name;
      if(result.format==='png'&&result.image?.dataUrl){anchor.href=result.image.dataUrl;}
      else{
        if(typeof URL?.createObjectURL!=='function'){downloadFailed='当前环境不支持文件下载';return;}
        anchor.href=URL.createObjectURL(new Blob([result.svg],{type:'image/svg+xml;charset=utf-8'}));
        scheduleRevoke(anchor.href);
      }
      document.body.append(anchor);anchor.click();anchor.remove();
      downloadPending=name;
    }catch{downloadFailed='导出下载失败，请重试';}
  };
  function render(error='') {
    const doc=snapshot?.document;
    subtitle.textContent=doc?.title||'';
    subtitle.hidden=!subtitle.textContent;
    subtitle.title=subtitle.textContent;
    help.hidden=!doc;
    agentRow.hidden=source.hidden=!doc;
    status.textContent=error || (busy?(doc?'正在保存…':'正在读取文档…'):generating?'正在生成建议…（可在会话工具栏停止 Agent 取消）':doc?`版本 ${doc.revision} · 已保存`:'当前会话还没有协同文档。');
    source.textContent=snapshot?.proposalSourceAvailable===false
      ?'Agent 建议来源尚未接入；当前支持用户编辑与保存。'
      :'建议由当前 Pi 会话生成；预览确认后才会应用，生成不会直接修改文档。';
    create.hidden=Boolean(doc)||!snapshot;create.disabled=busy||generating||!current();reload.disabled=busy;
    generateBtn.hidden=!doc||!snapshot;generateBtn.disabled=busy||generating||!current()||!instruction.value.trim();
    instruction.disabled=!current()||generating;
    if(!doc)return;
    if(!canvas)canvas=mountCollabCanvas(canvasHost,{document:doc,onOperations:intents=>{
      submitIntents(intents);
    },onUndo:()=>void request('undo'),onRedo:()=>void request('redo'),confirmDelete:message=>confirmModal({title:'删除图形',message,okText:'删除',danger:true,
      surface:'collab-delete',meta:{collabSurface:confirmationOwner}})});
    canvas.update({document:doc,readOnly:!current(),busy,error,canUndo:!!snapshot.canUndo,canRedo:!!snapshot.canRedo});
    if(!productivity)productivity=mountCollabProductivity(productivityHost,{document:doc,
      onOperations:submitIntents,
      onExport:downloadExport,
      onNotice:productivityNotice});
    productivity.update({document:doc,readOnly:!current(),busy});
    if(!proposal)proposal=mountCollabProposal(proposalHost,{onAccept:proposalId=>void request('accept',{proposalId}),onReject:proposalId=>void request('reject',{proposalId}),
      onRegenerate:()=>void regenerate()});
    proposal.update({document:doc,proposal:snapshot.proposal??null,preview:snapshot.preview??null,busy,error,readOnly:!current()});
  }
  /* ---------- Z4-3：Agent 建议生成与轮询 ----------
   * 通道接收 prompt 之前已登记运行中的任务。若此时重开面板，通道拒绝后
   * 任务会被直接移除，下一次查询能确认空闲，但没有一次性失败通知。 */
  function stopPolling(){ if(polling!==null){window.clearInterval(polling);polling=null;} }
  function releaseEditor({ deferClose = false } = {}) {
    invalid = true;
    sequence++;
    stopPolling();
    busy = generating = waitingForHistory = false;
    // While Git or the native history is unavailable, even `close` cannot be
    // authorized. Retain only the id to retire on replacement or disposal.
    const editorId = snapshot?.editorId ?? editorToClose;
    editorToClose = deferClose ? editorId : null;
    if (!deferClose) closeEditor(editorId);
    snapshot = null;
    dismissOwnedConfirmation();
    revokeDownloads();
    closeHelp(); help.hidden = subtitle.hidden = true;
    subtitle.textContent = subtitle.title = '';
    canvas?.destroy(); productivity?.destroy(); proposal?.destroy();
    canvas = productivity = proposal = null;
    canvasHost.replaceChildren(); productivityHost.replaceChildren(); proposalHost.replaceChildren();
    instruction.value = lastInstruction = '';
    create.hidden = agentRow.hidden = source.hidden = true;
  }
  function offerReopenAfterHistory() {
    if (!alive || !waitingForHistory) return;
    const next = context();
    if (!next.valid || next.signature !== captured.signature || !next.hasHistory || captured.hasHistory) return;
    waitingForHistory = false;
    status.textContent = '会话记录已更新，可以重新打开协同文档。';
    const transferFocus = document.activeElement === recheck;
    recheck.hidden = true;
    reload.hidden = false;
    if (transferFocus) reload.focus();
  }
  function showBlockedEditor(result) {
    const missing = result?.code === 'collab_git_required' || result?.code === 'collab_session_pending';
    if (!missing && result?.code !== 'collab_scope_unavailable' && result?.code !== 'collab_editor_expired') return false;
    releaseEditor({ deferClose: missing });
    blockedPanels.add(view);
    waitingForHistory = result.code === 'collab_session_pending';
    reload.disabled = false;
    reload.hidden = missing;
    recheck.hidden = !missing;
    status.textContent = result.error;
    offerReopenAfterHistory();
    return true;
  }
  function startPolling(){ if(polling===null)polling=window.setInterval(()=>void pollStatus(),1500); }
  async function pollStatus() {
    if(!current()||busy||pollPending)return false;
    pollPending = { generate: null };
    try {
      const editorId = snapshot?.editorId, requestSequence = sequence;
      const result=await collabDocumentAction({action:'proposal_status',editorId,expectedRevision:snapshot?.document?.revision??null},captured.headers);
      // 先发查询也可能先读走新任务的一次性终态。只有受理回执或已有
      // 任务的拒绝回执能确认归属，普通拒绝保留原错误并丢弃旧查询。
      if (pollPending.generate) {
        const receipt = await pollPending.generate;
        if (!receipt?.attemptId || result?.attemptId !== receipt.attemptId) return false;
      }
      if (!current() || editorId !== snapshot?.editorId) return false;
      if (!result?.ok && requestSequence !== sequence) return false;
      if(showBlockedEditor(result))return false;
      if(!result?.ok){stopPolling();generating=false;reload.hidden=false;render(result?.error||'建议状态查询失败。');return false;}
      if(result.generating){generating=true;render();return true;}
      const generation=result.generation||null;
      const proposalId=generation?.proposalId??result.proposal?.proposalId??null;
      if (generation?.state === 'failed') {
        stopPolling(); generating = false;
        render(generation.error || '生成失败，请重试。');
        return false;
      }
      if (proposalId && busy) return true;
      if (proposalId) {
        stopPolling(); generating = false;
        void request('preview', {proposalId});
      } else if (generating && result.generating === false) {
        stopPolling(); generating = false;
        render('当前没有进行中的生成任务，请重试。');
      }
      return false;
    } finally { pollPending = null; }
  }
  async function regenerate() {
    if(!alive||busy||generating||!snapshot?.editorId)return;
    const text=instruction.value.trim()||lastInstruction;
    if(!text){status.textContent='请先输入修改需求，再重新生成。';return;}
    lastInstruction=text;stopPolling();generating=false;
    // 冲突或旧版本建议的重新生成 = 新的受控任务：先按最新 revision 重开编辑器。
    closeEditor(snapshot?.editorId);snapshot=null;invalid=false;busy=false;
    await request('open');
    if(snapshot?.editorId)void request('generate',{instruction:text});
  }
  generateBtn.onclick=()=>{
    if(!current()||busy||generating)return;
    const text=instruction.value.trim();
    if(!text){status.textContent='请先输入修改需求。';return;}
    lastInstruction=text;
    void request('generate',{instruction:text});
  };
  instruction.addEventListener('input',()=>{generateBtn.disabled=busy||generating||!current()||!instruction.value.trim();});
  instruction.addEventListener('keydown',event=>{if(event.key==='Enter'&&!generateBtn.disabled)generateBtn.onclick();});
  async function request(action,extra={}) {
    if(!current()||busy)return;
    const requestSequence=++sequence;
    const payload=action==='open'?{action}:{action,editorId:snapshot?.editorId,expectedRevision:snapshot?.document?.revision??null,...extra};
    busy=true;render();
    const response = collabDocumentAction(payload,captured.headers);
    if (action === 'generate' && pollPending) pollPending.generate = response;
    const result = await response;
    if(!current()||requestSequence!==sequence){if(action==='open'&&result?.ok)closeEditor(result.editorId);return;}
    busy=false;
    if (action === 'generate' && ((result?.ok && result.generating) || result?.code === 'collab_generation_active')) {
      if (result.ok) snapshot = result;
      generating = true;
      render(result.error);
      startPolling();
      void pollStatus();
      return;
    }
    if(!result?.ok) {
      if(showBlockedEditor(result))return;
      if (action === 'open' || result?.network || result?.code === 'collab_conflict') blockedPanels.add(view);
      reload.hidden=false;
      if(result?.code==='collab_conflict'){canvas?.update({readOnly:true,canUndo:false,canRedo:false});invalid=true;}
      render(result?.network?'保存结果尚未确认，请重新打开核对文档。':result?.error||'文档操作失败。');
      // Unknown network outcomes must not allow history retries against a
      // potentially committed revision. Reopen obtains a fresh authority.
      if(result?.network){invalid=true;reload.hidden=false;canvas?.update({readOnly:true,canUndo:false,canRedo:false});}
      return;
    }
    if (action === 'open') blockedPanels.delete(view);
    snapshot=result;render();
    if(action==='open'&&result.proposalSourceAvailable){void pollStatus().then(stillGenerating=>{if(stillGenerating&&current())startPolling();});}
  }
  function invalidate(event) {
    if (!alive) return;
    const hardBoundary=['pi-gui:session-switch','pi-gui:workspace-generation'].includes(event?.type);
    const next = context();
    if (!hardBoundary && next.signature === captured.signature && next.valid === captured.valid) {
      // Classic announces the owner synchronously before applying get_state.
      if (waitingForHistory && event?.type === 'pi-gui:session-evidence-context') queueMicrotask(offerReopenAfterHistory);
      else if (waitingForHistory) offerReopenAfterHistory();
      return;
    }
    releaseEditor();
    blockedPanels.add(view);
    recheck.hidden = true;
    reload.hidden=reload.disabled=false;
    status.textContent='会话或工作区已变化，旧编辑器已失效。请重新打开。';
  }
  create.onclick=()=>void request('create');
  // Recovery is a fresh content intent, unlike an ordinary singleton activation.
  // Dispose first so the old editor, polling, downloads and confirmation retire.
  reload.onclick = recheck.onclick = event => {
    if (alive && !busy && !event.currentTarget.hidden && view.isCurrent()) openCollabPanel({ replace: true });
  };
  const events=['pi-gui:workspace-generation','pi-gui:session-switch','pi-gui:git-scope','pi-gui:workspace-view','pi-gui:session-evidence-context'];
  for(const event of events)document.addEventListener(event,invalidate);
  const offRuntime=onRuntimeChange(invalidate);
  view.onDispose(()=>{
    alive = false;
    releaseEditor();
    offRuntime();for(const event of events)document.removeEventListener(event,invalidate);
    create.onclick = reload.onclick = recheck.onclick = generateBtn.onclick = null;
  });
  if(captured.valid)void request('open');
  else {
    invalid = true;
    blockedPanels.add(view);
    status.textContent = captured.draft ? '请先在 Git 项目的会话中发送一条消息，收到回复后再打开协同文档。' : '请先打开一个已就绪的会话。';
  }
}
