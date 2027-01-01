import { primaryAgentRouting } from './primary-agent-routing.js';
import { recoveryRead } from './recovery-read.js';
/* pi 的 RPC 命令层：发命令、处理应答、以及由会话生命周期触发的动作。
 *
 * 约定（踩过的坑，别改回去）：
 *   - 应答事件必须**同时**带 type:'response' 和 command:'xxx'。
 *     只有 command 会被前端静默丢弃 —— 症状是「流式能渲染，但模型名/统计/对话区全空」。
 *   - set_model 需要 provider + modelId 两个字段；只传 model 会报
 *     "Model not found: <provider>/undefined"（官方文档没写）。
 *   - pi 对非法的思考档位也回 {ok:true}（medium 被静默夹成 high、bogus 被忽略），
 *     所以设置类命令一律**回读 get_state**，不然界面会显示一个 pi 根本没接受的值。 */

import { el, S, confirmStop, invalidateStop, pageId } from './state.js';
import { logRendererEvent } from './log-client.js';
import { sendCommand, downloadSessionHtml, getClassicExecutionHistory, fetchStatus, checkClassicClone } from './api.js';
import { uiText } from './ui-language.js';
import { createClassicCompaction } from './compaction.js';
import { feedbackContext, toast, withNotificationSource } from './ui/toast.js';
import { setStatus, setTitleText } from './shell.js';
import { classicHistoryFence, classicHistoryHasLiveChanges, classicThreadSessionId, clearThread, rebuildFromMessages, noteLoadFailure,
  onMessageStart, onMessageUpdate, onMessageEnd, interruptActive, finishClassicHistoryBeforeLive, showWorking,
  saveClassicReadingPosition, setClassicThinking, setStreaming } from './messages.js';
import { applyTree } from './tree.js';
import { applyState, applyStats, onModels, onThinkingLevels, renderUsageState, invalidateClassicQuota } from './usage.js';
import { invalidateSessionStats, requestSessionStats, takeSessionStatsRequest } from './session-stats.js';
import { autoGrow, updateSendState, renderModelControls, imageInputBlocked, playSendFlight, classicDelivery } from './composer.js';
import { attachmentImages, buildMessage, buildNativeAgentMessage, renderAttachments, retainSubmittedUploads, acceptSubmittedUploads } from './attachments.js';
import { attachmentSendBlocked } from './attachment-types.js';
import { clearChanges } from './changes.js';
import { showChat, workspaceView } from './ui/workspace-surface.js';
import { clearDraft, draftSync, draftKey, draftEditRevision, flushPendingDraft, watchClassicDraft } from './draft.js';
import { createTurnReceipt } from './turn-receipt.js';
import { runtimePromptId } from './runtime-draft.js';
import { closePop, currentAnchor } from './ui/popover.js';
import { thinkingAvailability } from './thinking-availability.js';
import { modelIdentity } from './model-capabilities.js';
import { pickerProviderEnabled } from './provider-management/picker-visibility.js';
import { startFallbackRequest, cancelFallback, setFallbackModelSwitcher } from './fallback.js';
import { classicExecutionBranchEpoch } from './execution-timeline-state.js';
import { activeMessageEditor } from './ui/message-edit.js';
import { onToolStart, onToolUpdate, onToolWait, onToolEnd } from './tools.js';

/** pi 就绪后拉一遍初始状态。切换项目 / 重载配置也会走这里。 */
export function boot() {
  clearTimeout(sessionBootTimer);
  sessionBootTimer = null;
  cancelHistoryLoad();
  cancelFallback('boot');
  activeModelSwitch = null;
  activeThinkingSwitch?.resolve?.(false);
  clearTimeout(activeThinkingSwitch?.timer);
  activeThinkingSwitch = null;
  S.modelWriteUnconfirmed = false;
  queuedModelSwitch = null;
  // A ready bridge can still have a provisional Classic owner. Native get_state
  // binds its sessionId on the server before this renderer sees the response;
  // a sibling POST sent meanwhile can lose the exact-owner admission race.
  const provisional = S.legacyOwner?.sessionId === null ? { ...S.legacyOwner } : null;
  const stateId = refreshModelState({ pending: false, afterState: provisional ? evt => {
    if (!isCurrentHistoryLoad(load)) return false;
    const owner = evt.legacyOwner;
    if (!evt.success || !owner?.sessionId || evt.data?.sessionId !== owner.sessionId
      || !sameOwner({ ...provisional, sessionId: owner.sessionId }, owner)
      || !sameOwner(owner, S.legacyOwner)) {
      historyReadFailed(load, '会话身份尚未同步，请刷新重试。', { inlineOnly: true });
      return false;
    }
    requestHistory();
    return true;
  } : null });
  const sequence = ++historySequence;
  const load = historyLoad = {
    stateId, messagesId: `classic-history-${pageId}-${sequence}`, treeId: `classic-tree-${pageId}-${sequence}`,
    workspace: S.workspaceGeneration, bridgeRun: S.bridgeRun, bridgeInstance: S.bridgeInstance,
    fence: classicHistoryFence(), initial: sequence === 1, activeAtBoot: S.streaming, frames: [], frameLength: 0,
  };
  if (S.switching && S.syncPending) {
    S.syncPending = {
      state: true, messages: true, stateId: load.stateId, messagesId: load.messagesId, levelsId: modelRefresh.levelsId,
      workspace: load.workspace, bridgeRun: load.bridgeRun, bridgeInstance: load.bridgeInstance,
    };
  }
  load.deadline = setTimeout(() => {
    if (!isCurrentHistoryLoad(load) || load.messages) return;
    if (provisional && !load.historyRequested) {
      onResponse({ command: 'get_state', id: stateId, success: false });
      if (isCurrentHistoryLoad(load)) historyReadFailed(load, '读取超时，请刷新重试。', { inlineOnly: true });
      return;
    }
    historyReadFailed(load, '读取超时，请刷新重试。', { inlineOnly: true });
    requestDetails();
  }, HISTORY_READ_TIMEOUT);
  const recovering = load.initial && S.streaming;
  if (recovering && S.working && S.thread?.childElementCount === 1) {
    if (el.title?.textContent === '新会话') setTitleText('当前会话');
    load.hint = S.working;
    load.hint.setAttribute('role', 'status');
    load.hint.textContent = '正在恢复执行记录…';
    load.hint.hidden = false;
  }
  function requestDetails() {
    if (load.statsId || sequence !== historySequence || load.workspace !== S.workspaceGeneration
        || load.bridgeRun !== S.bridgeRun || load.bridgeInstance !== S.bridgeInstance) return;
    load.statsId = requestSessionStats();
    sendCommand({ type: 'get_tree', id: load.treeId });
    refreshModelCatalog();
  }
  function requestHistory() {
    load.historyRequested = true;
    // 切换项目 / 重载配置后用 get_messages 重建对话区。
    sendCommand({ type: 'get_messages', id: load.messagesId }, { notify: false }).then(result => {
      if (!result?.ok) historyReadFailed(load, result?.error);
      if (recovering) requestDetails();
    });
    // 活动会话先给事件流和停止请求留出连接。
    if (!recovering) requestDetails();
  }
  if (!provisional) requestHistory();
}

// Pi 原生回传 request id。仅在前端关联，不改变 RPC 或后端发现来源。
let modelGeneration = 0;
let activeModelSwitch = null;
let activeThinkingSwitch = null;
let queuedModelSwitch = null;
let modelRefresh = null;
const modelRequestPrefix = `composer-model-${pageId}-`;
let historyLoad = null;
let historySequence = 0;
let initialBacklog = true;
let backlogAuthority = null;
let sessionBootTimer = null;
let modelCatalog = null;
let modelCatalogRevision = 0;
let reconnectRead = null;
const HISTORY_SUPPLEMENT_TIMEOUT = 650;
const HISTORY_READ_TIMEOUT = 5000;
// Count the full SSE strings, including Pi's cumulative partial messages.
const HISTORY_FRAME_LIMIT = 800;
const HISTORY_LENGTH_LIMIT = 8 * 1024 * 1024;

const catalogOwner = () => JSON.stringify([S.workspaceGeneration, S.bridgeInstance, S.bridgeRun]);

// S.models can still contain the last display list after an invalidation.
export function currentClassicModelCatalog() {
  return modelCatalog?.valid && modelCatalog.owner === catalogOwner() ? S.models : null;
}

export function refreshModelCatalog() {
  const owner = catalogOwner();
  if (modelCatalog?.owner === owner && (modelCatalog.pending || modelCatalog.valid)) return modelCatalog.done.promise;
  modelCatalog?.done.resolve();
  const catalog = modelCatalog = { owner, id: `composer-catalog-${pageId}-${++modelCatalogRevision}`,
    pending: true, valid: false, done: Promise.withResolvers() };
  sendCommand({ type: 'get_available_models', id: catalog.id }).then(result => {
    if (!result?.ok && modelCatalog === catalog) {
      catalog.pending = false;
      catalog.done.resolve();
    }
  });
  return catalog.done.promise;
}
document.addEventListener('pi-gui:model-catalog-change', () => {
  modelCatalog?.done.resolve();
  modelCatalog = null;
});

function clearRecoveryHint(load) {
  const hint = load?.hint;
  if (hint) {
    hint.hidden = true;
    hint.textContent = '';
    hint.removeAttribute('role');
    load.hint = null;
  }
}

function cancelClassicReconnectRead() {
  const retired = reconnectRead;
  reconnectRead = null;
  retired?.abort();
}

document.addEventListener('pi-gui:classic-transport-loss', cancelClassicReconnectRead);

function cancelHistoryLoad() {
  clearRecoveryHint(historyLoad);
  if (historyLoad) clearBootFrames(historyLoad);
  clearTimeout(historyLoad?.timer);
  clearTimeout(historyLoad?.deadline);
  clearTimeout(historyLoad?.supplementTimer);
  historyLoad?.controller?.abort();
  historyLoad = null;
  cancelClassicReconnectRead();
}

function historyReadFailed(load, error, { inlineOnly = false } = {}) {
  if (historyLoad !== load || load.messages) return;
  if (!isCurrentHistoryLoad(load) || load.fence !== classicHistoryFence()) return cancelHistoryLoad();
  if (initialBacklog && load.initial) backlogAuthority = bootAuthority(load);
  clearRecoveryHint(load);
  const sync = S.syncPending;
  if (sync?.messagesId === load.messagesId && sync.onProgress) {
    // The workspace has a persistent retry action. Keep retries out of the
    // conversation, where each attempt would append the same failure again.
    sync.retryAvailable = true;
    sync.onProgress();
  } else {
    if (!inlineOnly) toast(error || '命令 get_messages 执行失败', 'error');
    noteLoadFailure(`无法读取历史消息：${error || '上游没有说明原因'}`);
  }
  flushBootFrames(load);
  cancelHistoryLoad();
}

function bootAuthority(load) {
  const owner = S.legacyOwner;
  const branchEpoch = classicExecutionBranchEpoch(owner) ?? load.stateAuthority?.branchEpoch;
  if (!owner?.sessionId || !Number.isSafeInteger(branchEpoch) || owner.runtimeId !== load.bridgeInstance
      || Number(owner.runtimeGeneration) !== load.bridgeRun || load.sessionId && load.sessionId !== owner.sessionId
      || load.stateAuthority && !sameOwner(load.stateAuthority.owner, owner)) return null;
  return { owner, branchEpoch };
}

function clearBootFrames(load) {
  load.frames = [];
  load.frameLength = 0;
  load.replayedSettlement = null;
}

// Only replay presentation. Dispatching the same events through app.js again
// would repeat settlement RPCs and tool side effects.
function flushBootFrames(load) {
  const authority = bootAuthority(load);
  const frames = load.frames;
  clearBootFrames(load);
  if (!authority) return;
  withNotificationSource('history', () => {
    for (const frame of frames) {
      if (!matchesBranch(authority, frame)) continue;
      switch (frame.type) {
        case 'message_start':
          if (frame.message.role === 'assistant') onMessageStart(frame);
          break;
        case 'message_update': onMessageUpdate(frame); break;
        case 'message_end':
          if (frame.message.role !== 'assistant') break;
          if (!S.current) onMessageStart(frame);
          onMessageEnd(frame);
          break;
        case 'tool_execution_start': onToolStart(frame); break;
        case 'tool_execution_update': onToolUpdate(frame); break;
        case 'tool_wait_state': onToolWait(frame); break;
        case 'tool_execution_end': onToolEnd(frame, { recovered: true }); break;
      }
    }
  });
}

function settleBootFrames(load, replay) {
  load.settled = true;
  clearRecoveryHint(load);
  flushBootFrames(load);
  if (replay) interruptActive(); // Live settlement still goes through onSettled.
  // The provisional answer may be replaced by this page's complete native
  // history until the original deadline, unless another turn intervenes.
  load.fence = classicHistoryFence();
}

function isCurrentHistoryLoad(load) {
  return historyLoad === load && load.workspace === S.workspaceGeneration
    && load.bridgeRun === S.bridgeRun && load.bridgeInstance === S.bridgeInstance;
}

function sameOwner(left, right) {
  return Boolean(left && right && Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every(key => left[key] === right[key]));
}

function recoveryAuthority(sessionId, native = null) {
  const owner = S.legacyOwner;
  if (!sessionId || owner?.sessionId !== sessionId || owner.runtimeId !== S.bridgeInstance
      || Number(owner.runtimeGeneration) !== S.bridgeRun || S.streaming || S.current || activeMessageEditor()) return null;
  const branchEpoch = classicExecutionBranchEpoch(owner) ?? native?.branchEpoch;
  if (!Number.isSafeInteger(branchEpoch)) return null;
  return { owner: { ...owner }, branchEpoch, native, workspace: S.workspaceGeneration, fence: classicHistoryFence() };
}

function authorityStillCurrent(authority) {
  return !S.streaming && !S.current && !activeMessageEditor() && authority.workspace === S.workspaceGeneration
    && authority.owner.runtimeId === S.bridgeInstance && Number(authority.owner.runtimeGeneration) === S.bridgeRun
    && authority.fence === classicHistoryFence() && sameOwner(authority.owner, S.legacyOwner)
    && (classicExecutionBranchEpoch(authority.owner) ?? authority.native?.branchEpoch) === authority.branchEpoch;
}

function useRecoveredHistory(response, authority) {
  const p5 = response?.execution?.p5;
  return response?.ok === true && sameOwner(response.owner, authority.owner)
    && response.branchEpoch === authority.branchEpoch && response.sessionId === authority.owner.sessionId
    && Array.isArray(response.messages) && p5?.version === 1 && p5.sessionId === response.sessionId
    && Array.isArray(p5.turns) && p5.turns.length > 0;
}

function matchesBranch(authority, event) {
  return authority && sameOwner(event.legacyOwner, authority.owner)
    && event.executionClassic?.sessionId === authority.owner.sessionId
    && event.executionClassic?.branchEpoch === authority.branchEpoch;
}

function stateAuthority(event) {
  const owner = event.legacyOwner;
  const source = event.executionClassic;
  if (!event.success || !owner?.sessionId || event.data?.sessionId !== owner.sessionId
      || source?.sessionId !== owner.sessionId || !Number.isSafeInteger(source.branchEpoch)) return null;
  return { owner, branchEpoch: source.branchEpoch };
}

const bootWorkEvents = new Set(['agent_start', 'message_start', 'message_update', 'message_end',
  'tool_execution_start', 'tool_execution_update', 'tool_wait_state', 'tool_execution_end']);

// Pi commits messages at message_end. Only the unfinished suffix before this
// page's own get_messages reply needs to be joined to the native branch.
export function captureClassicBootReplay(event, frameLength, onConfirmedSettlement = null) {
  if (event.type === 'bridge_snapshot') {
    initialBacklog = false;
    backlogAuthority = null;
    return false;
  }
  const started = event.type === 'agent_start';
  const settled = event.type === 'agent_settled';
  const load = historyLoad;
  const reading = load?.initial && isCurrentHistoryLoad(load) && load.fence === classicHistoryFence();
  if (event._replay && event.type === 'response' && event.command === 'get_messages') {
    return !load || event.id !== load.messagesId;
  }
  // The first SSE backlog can arrive after the read timed out. Never let it
  // update S.legacyOwner or render a previous session as live output.
  if (event._replay && initialBacklog && !reading && historySequence > 0) {
    if ((bootWorkEvents.has(event.type) || settled || event.type === 'execution_branch')
        && !matchesBranch(backlogAuthority, event)) return true;
    if (event.type === 'response' && event.command === 'get_state') {
      if (!modelRefresh || event.id !== modelRefresh.stateId) return true;
      backlogAuthority = stateAuthority(event);
      return false;
    }
    if (event.legacyOwner && !sameOwner(event.legacyOwner, S.legacyOwner)) return true;
  }
  // Thinking levels may arrive after both history reads and the end of the run.
  if (modelRefresh?.stateResult && (started || settled)) modelRefresh.streamingAfterRead = started;
  if (!reading) return false;
  if (event._replay && event.type === 'response') {
    if (event.command === 'get_session_stats') return event.id !== load.statsId;
    if (event.command === 'get_tree') return event.id !== load.treeId;
    if (event.command === 'get_available_models') return event.id !== modelCatalog?.id;
    if (event.command === 'get_state' || event.command === 'get_available_thinking_levels') {
      return event.id !== load.stateId && event.id !== modelRefresh?.levelsId;
    }
    return false;
  }
  if (load.messages) {
    if (event._replay && (bootWorkEvents.has(event.type) || settled) && !matchesBranch(load.nativeAuthority, event)) return true;
    // get_messages won the race. A subsequent end or delta is absent from
    // that snapshot. Restore its authenticated prefix before normal dispatch.
    if (load.sessionId === undefined && (bootWorkEvents.has(event.type) || settled)
        && matchesBranch(load.nativeAuthority, event) && sameOwner(S.legacyOwner, load.nativeAuthority.owner)) {
      load.sessionId = load.nativeAuthority.owner.sessionId;
      load.streaming = Boolean(load.frames.length || S.streaming);
      renderLoadedHistory(load);
    }
    return false;
  }
  if (event.type === 'execution_branch') {
    clearBootFrames(load);
    return Boolean(event._replay);
  }
  if (settled) {
    const confirmed = event._replay && matchesBranch(bootAuthority(load), event);
    if (!event._replay || confirmed) {
      settleBootFrames(load, event._replay);
      if (confirmed) onConfirmedSettlement?.();
    }
    else if (load.activeAtBoot && load.sessionId === undefined) {
      load.replayedSettlement = { legacyOwner: event.legacyOwner, executionClassic: event.executionClassic };
    } else clearBootFrames(load);
    return Boolean(event._replay);
  }
  if (!bootWorkEvents.has(event.type)) return false;
  const userInput = event.type === 'message_start' && event.message?.role === 'user';
  if (!event._replay && (userInput || started && !S.streaming)) {
    flushBootFrames(load);
    cancelHistoryLoad();
    return false;
  }
  if (load.replayedSettlement) clearBootFrames(load);
  if (started) {
    load.settled = false;
    if (load.sessionId !== undefined) load.streaming = true;
    return Boolean(event._replay);
  }
  if (!event._replay && !load.frames.length && !load.streaming && !S.streaming) return false;
  if ((event.type === 'message_start' || event.type === 'message_end')
      && !['assistant', 'toolResult'].includes(event.message?.role)) return true;
  if (load.frames.length >= HISTORY_FRAME_LIMIT || load.frameLength + frameLength > HISTORY_LENGTH_LIMIT) {
    if (event._replay && !matchesBranch(bootAuthority(load), event)) {
      // Unconfirmed backlog cannot displace a healthy native history read.
      clearBootFrames(load);
      if (frameLength > HISTORY_LENGTH_LIMIT) return true;
    } else {
      historyReadFailed(load, '恢复内容过多，请刷新重试。', { inlineOnly: true });
      return false;
    }
  }
  load.frames.push(event);
  load.frameLength += frameLength;
  return true;
}

function collectUncommitted(tail, event) {
  switch (event.type) {
    case 'message_start':
      if (event.message?.role === 'assistant') {
        tail.partial = [event];
        tail.tools.clear();
      }
      break;
    case 'message_update': tail.partial.push(event); break;
    case 'message_end':
      if (event.message?.role === 'assistant') tail.partial = [];
      if (event.message?.role === 'toolResult') tail.tools.delete(event.message.toolCallId);
      break;
    case 'tool_execution_start': tail.tools.set(event.toolCallId, { start: event }); break;
    case 'tool_execution_update': case 'tool_wait_state': {
      const tool = tail.tools.get(event.toolCallId);
      if (tool) tool[event.type] = event;
      break;
    }
    case 'tool_execution_end': {
      // Parallel calls emit individual ends before Pi commits the batch.
      const tool = tail.tools.get(event.toolCallId);
      if (tool) tool.end = event;
      break;
    }
  }
}

function restoreActiveHistory(load, data, frames) {
  const tools = new Map();
  const tail = { tools, partial: [] };
  for (const event of frames) {
    if (matchesBranch(load.nativeAuthority, event)) collectUncommitted(tail, event);
  }
  // A result in Pi's committed suffix wins even if SSE evicted its end frame.
  const messages = Array.isArray(data) ? data : data.messages || [];
  for (let i = messages.length - 1; i >= 0 && tools.size; i--) {
    const message = messages[i];
    if (message.role === 'assistant' || message.role === 'user') break;
    if (message.role === 'toolResult') tools.delete(message.toolCallId);
  }
  rebuildFromMessages(data, load.sessionId, { activeTools: tools });
  finishClassicHistoryBeforeLive();
  if (S.streaming) showWorking();
  else setStreaming(true);
  for (const tool of tools.values()) {
    onToolStart(tool.start);
    if (tool.tool_execution_update) onToolUpdate(tool.tool_execution_update);
    if (tool.tool_wait_state) onToolWait(tool.tool_wait_state);
    if (tool.end) onToolEnd(tool.end, { recovered: true });
  }
  for (const frame of tail.partial) {
    if (frame.type === 'message_start') onMessageStart(frame);
    else onMessageUpdate(frame);
  }
}

function finishLoadedHistory(load, data = load.messages, authority = null) {
  if (!isCurrentHistoryLoad(load)) return;
  const frames = load.frames;
  cancelHistoryLoad();
  if (load.fence !== classicHistoryFence() || authority && !authorityStillCurrent(authority)) return;
  if (initialBacklog && load.initial) backlogAuthority = load.nativeAuthority;
  withNotificationSource('history', () => {
    if (load.initial && load.streaming && !load.settled && load.sessionId) restoreActiveHistory(load, data, frames);
    else rebuildFromMessages(data, load.sessionId || null);
  });
  const sync = S.syncPending;
  if (sync?.messagesId === load.messagesId) {
    sync.messages = false;
    sync.onProgress?.();
  }
}

function renderLoadedHistory(load) {
  if (!isCurrentHistoryLoad(load) || load.controller) return;
  clearTimeout(load.timer);
  const activeBranch = classicExecutionBranchEpoch(S.legacyOwner);
  if (load.nativeAuthority && (!sameOwner(load.nativeAuthority.owner, S.legacyOwner)
      || load.sessionId && load.sessionId !== load.nativeAuthority.owner.sessionId
      || activeBranch !== null && load.nativeAuthority.branchEpoch !== activeBranch)) {
    cancelHistoryLoad();
    return;
  }
  if (load.streaming || load.settled) return finishLoadedHistory(load);
  const authority = recoveryAuthority(load.sessionId, load.initial ? load.nativeAuthority : null);
  if (!authority || load.fence !== authority.fence) return finishLoadedHistory(load);
  load.controller = new AbortController();
  load.supplementTimer = setTimeout(() => finishLoadedHistory(load, load.messages, authority), HISTORY_SUPPLEMENT_TIMEOUT);
  void getClassicExecutionHistory(authority, { signal: load.controller.signal }).then(response => {
    finishLoadedHistory(load, useRecoveredHistory(response, authority) ? response : load.messages, authority);
  });
}

/** Reconnect reads the existing idle owner, without booting, replaying writes
 * or clearing the current DOM when a newer event wins the read race. */
export async function recoverClassicExecutionHistory() {
  const sessionId = classicThreadSessionId();
  const authority = recoveryAuthority(sessionId);
  // A reconnect snapshot has no certified aliases for already-mounted live
  // nodes. Keep them intact until normal session-history hydration.
  if (S.transportOnline === false || !authority || historyLoad || reconnectRead || S.switching || classicHistoryHasLiveChanges()) return false;
  const controller = reconnectRead = new AbortController();
  try {
    const response = await recoveryRead(controller, HISTORY_SUPPLEMENT_TIMEOUT,
      signal => getClassicExecutionHistory(authority, { signal })).catch(() => null);
    if (controller.signal.aborted || reconnectRead !== controller || historyLoad || S.switching
        || !authorityStillCurrent(authority) || !useRecoveredHistory(response, authority)) return false;
    withNotificationSource('history', () => rebuildFromMessages(response, sessionId));
    return true;
  } finally {
    if (reconnectRead === controller) reconnectRead = null;
  }
}

/* get_messages 只有消息数组。用同次 boot 的 get_state 确定线程归属，
 * 两个响应的到达顺序不影响恢复，迟到的上一轮应答也不能覆盖新线程。 */
function acceptHistoryResponse(evt) {
  const load = historyLoad;
  if (evt.command === 'get_state' && load && evt.id === load.stateId) {
    // During a workspace switch the history must remain unbound until a
    // successful read confirms the session. A model preference may retry it.
    if (S.syncPending?.stateId === evt.id && (!evt.success || !evt.data?.sessionId)) return false;
    load.streaming = evt.success && evt.data?.isStreaming === true;
    load.sessionId = evt.success ? evt.data?.sessionId || null : null;
    load.stateAuthority = stateAuthority(evt);
    if (load.replayedSettlement && isCurrentHistoryLoad(load) && load.fence === classicHistoryFence()) {
      if (!load.streaming && matchesBranch(load.stateAuthority, load.replayedSettlement)) settleBootFrames(load, true);
      else clearBootFrames(load);
    }
    if (load.messages) renderLoadedHistory(load);
    return false; // get_state 仍由模型回读逻辑处理
  }
  if (evt.command !== 'get_messages') return false;
  if (typeof evt.id !== 'string' || !evt.id.startsWith('classic-history-')) {
    return Boolean((load && isCurrentHistoryLoad(load)) || sessionBootTimer !== null);
  }
  if (!load || evt.id !== load.messagesId || !isCurrentHistoryLoad(load)) return true;
  if (!evt.success) {
    historyReadFailed(load, evt.error);
    return true;
  }
  clearTimeout(load.deadline);
  load.messages = evt.data || [];
  const { legacyOwner: owner, executionClassic: source } = evt;
  if (owner?.sessionId && owner.sessionId === source?.sessionId && Number.isSafeInteger(source.branchEpoch)
      && owner.runtimeId === load.bridgeInstance && Number(owner.runtimeGeneration) === load.bridgeRun) {
    load.nativeAuthority = { owner, branchEpoch: source.branchEpoch };
  }
  if (load.sessionId !== undefined) renderLoadedHistory(load);
  else if (load.timer === undefined && S.syncPending?.messagesId !== load.messagesId) {
    // 旧构建若不回 get_state，仍显示历史，但不给无明确归属的线程恢复书签。
    load.timer = setTimeout(() => renderLoadedHistory(load), 3000);
  }
  return true;
}

function pendingModel() {
  S.thinkingLevels = [];
  S.thinkingReadStatus = 'unconfirmed';
  S.modelSwitchPending = true;
  renderModelControls();
  /* 容量进入「同步中」：已用 token 保留，旧模型容量不再冒充新模型。 */
  renderUsageState();
  if (currentAnchor() === el.btnThink) closePop();
}

export function refreshModelState({ pending = true, completion = null, afterState = null } = {}) {
  S.thinkingLevels = [];
  S.thinkingReadStatus = 'pending';
  S.modelSwitchPending = pending;
  if (pending) renderUsageState();
  renderModelControls();
  const generation = ++modelGeneration;
  const prefix = modelRequestPrefix + generation;
  const refresh = modelRefresh = { generation, workspace: S.workspaceGeneration, stateId: prefix + '-state', levelsId: prefix + '-levels', completion, afterState };
  refresh.bridgeRun = S.bridgeRun; refresh.bridgeInstance = S.bridgeInstance;
  const sync = S.syncPending;
  if (S.switching && sync?.stateId && sync.workspace === refresh.workspace
    && sync.bridgeRun === refresh.bridgeRun && sync.bridgeInstance === refresh.bridgeInstance) {
    // A model read supersedes the original pair. Reuse only this boot's
    // history, never a response from another workspace, run or retry.
    if (historyLoad && isCurrentHistoryLoad(historyLoad) && historyLoad.messagesId === sync.messagesId) {
      historyLoad.stateId = refresh.stateId;
    }
    sync.state = true;
    sync.sessionId = null;
    sync.stateId = refresh.stateId;
    sync.levelsId = refresh.levelsId;
  }
  refresh.readLevels = () => read('get_available_thinking_levels', refresh.levelsId);
  read('get_state', refresh.stateId);
  if (!afterState) refresh.readLevels();
  function read(type, id) {
    sendCommand({ type, id }, { backgroundRead: true }).then((result) => {
      if (!result?.ok && (modelRefresh === refresh || historyLoad?.stateId === id)) {
        onResponse({ command: type, id, success: false });
      }
    });
  }
  return refresh.stateId;
}

function queuedModelAvailable({ catalog, owner, branch, provider, modelId }) {
  if (!catalog || catalog !== currentClassicModelCatalog() || !pickerProviderEnabled(provider)) return false;
  if (owner ? !sameOwner(owner, S.legacyOwner) : S.legacyOwner) return false;
  if (branch !== classicExecutionBranchEpoch(S.legacyOwner)) return false;
  return catalog.some(row => {
    const identity = modelIdentity(row);
    return identity.providerId === provider && identity.modelId === modelId;
  });
}

// A queued choice can outlive its menu. All three paths (model, thinking,
// fallback timeout) must check it immediately before the actual write.
function dispatchQueuedModel() {
  const request = queuedModelSwitch;
  queuedModelSwitch = null;
  if (!queuedModelAvailable(request)) {
    request.resolve(false);
    // The preceding write may have succeeded. Read it back before unlocking.
    refreshModelState();
    toast('模型列表或会话已变化，请重新选择模型。', 'info');
    return;
  }
  sendModelSwitch(request);
}

function sendModelSwitch(request) {
  activeModelSwitch = request;
  sendCommand({ type: 'set_model', id: request.id, provider: request.provider, modelId: request.modelId, ...(request.fallbackOwner ? { __fallbackOwner: request.fallbackOwner } : {}) }).then((result) => {
    if (!result?.ok && activeModelSwitch === request) onResponse({ command: 'set_model', id: request.id, success: false });
  });
}

function acceptModelResponse(evt) {
  if (typeof evt.id === 'string' && evt.id.startsWith('composer-catalog-')) {
    if (evt.command !== 'get_available_models' || !modelCatalog || evt.id !== modelCatalog.id
      || modelCatalog.owner !== catalogOwner()) return true;
    modelCatalog.pending = false;
    modelCatalog.done.resolve();
    if (evt.success && Array.isArray(evt.data?.models)) { modelCatalog.valid = true; onModels(evt.data); renderModelControls(); }
    return true;
  }
  if (evt.command === 'set_thinking_level' && activeThinkingSwitch) {
    const request = activeThinkingSwitch;
    if (evt.id !== request.id) return true;
    clearTimeout(request.timer);
    activeThinkingSwitch = null;
    S.modelWriteUnconfirmed = false;
    if (request.workspace !== S.workspaceGeneration || request.bridgeRun !== S.bridgeRun || request.bridgeInstance !== S.bridgeInstance) { request.resolve(false); return true; }
    if (queuedModelSwitch) {
      request.resolve(false);
      dispatchQueuedModel();
      return true;
    }
    refreshModelState({ completion: { ...request, success: evt.success === true } });
    return true;
  }
  if (typeof evt.id === 'string' && evt.id.startsWith('composer-state-')) {
    // 旧 composer 的回包仍可能迟到，不能落入通用 get_state 处理。
    return true;
  }
  if (evt.command === 'set_model' && activeModelSwitch) {
    const request = activeModelSwitch;
    if (evt.id !== request.id) return true;
    activeModelSwitch = null;
    if (request.workspace !== S.workspaceGeneration) {
      request.resolve?.(false);
      queuedModelSwitch = null;
      return true;
    }
    if (queuedModelSwitch) {
      request.resolve?.(false);
      dispatchQueuedModel();
      return true;
    }
    if (evt.success) toast('已切换到 ' + (evt.data?.name || evt.data?.id || request.modelId), 'info');
    else if (evt.error) { logRendererEvent('ui.model_switch_failed', { phase: 'response', code: 'command_failed' }); toast(evt.error, 'error'); }
    // 失败也读取 Pi 的实际模型，绝不保留乐观选择。
    refreshModelState({ completion: { resolve: request.resolve, success: evt.success === true, provider: request.provider, modelId: request.modelId } });
    return true;
  }
  if (typeof evt.id === 'string' && evt.id.startsWith('composer-model-')) {
    const refresh = modelRefresh;
    if (!refresh || refresh.generation !== modelGeneration || refresh.workspace !== S.workspaceGeneration
      || refresh.bridgeRun !== S.bridgeRun || refresh.bridgeInstance !== S.bridgeInstance) return true;
    if (evt.id === refresh.stateId && evt.command === 'get_state') {
      if (refresh.stateResult && refresh.afterState) return true;
      refresh.stateResult = evt;
      if (S.syncPending?.stateId === evt.id && evt.success) S.syncPending.sessionId = evt.data?.sessionId;
      if (refresh.afterState) {
        if (refresh.afterState(evt)) refresh.readLevels();
        else {
          refresh.stateResult = { success: false };
          refresh.levelsResult = { success: false };
        }
      }
    }
    else if (evt.id === refresh.levelsId && evt.command === 'get_available_thinking_levels') refresh.levelsResult = evt;
    else return true;
    if (refresh.stateResult && refresh.levelsResult) {
      S.modelSwitchPending = false;
      if (refresh.stateResult.success) {
        const state = refresh.stateResult.data || {};
        applyState(refresh.streamingAfterRead === undefined ? state : { ...state, isStreaming: refresh.streamingAfterRead });
      }
      else renderUsageState();
      if (refresh.stateResult.success && refresh.levelsResult.success) onThinkingLevels(refresh.levelsResult.data || {});
      else S.thinkingReadStatus = 'error';
      modelRefresh = null;
      renderModelControls();
      const sync = S.syncPending;
      if (sync?.stateId === refresh.stateId && refresh.stateResult.success) {
        sync.state = false;
        sync.onProgress?.();
      }
      const c = refresh.completion;
      const confirmed = modelIdentity(S.state?.model);
      c?.resolve?.(c.success && refresh.stateResult.success && refresh.levelsResult.success
        && confirmed.providerId === c.provider && confirmed.modelId === c.modelId
        && (!c.level || S.state?.thinkingLevel === c.level && S.thinkingLevels.includes(c.level)));
    }
    return true;
  }
  // 未关联的旧 state/levels 不能插进正在同步的模型。
  return S.modelSwitchPending && (evt.command === 'get_state' || evt.command === 'get_available_thinking_levels');
}

let classicReceipt = null;
export function disconnectClassicSubmission() {
  classicReceipt?.cancel();
}

export function onResponse(evt) {
  if (evt.bridgeRun === S.bridgeRun) classicReceipt?.observe(evt);
  if (evt.command === 'compact') return observeClassicCompaction(evt);
  // Only the matching page may present this server-verified clone.
  if (evt.command === 'clone') {
    if (!evt._replay && cloneReply && evt.id === cloneReply.id) cloneReply.finish(evt);
    return;
  }
  // Replayed mutation acknowledgements must not initiate another session rebuild.
  if (evt._replay && ['new_session', 'fork', 'set_model'].includes(evt.command)) return;
  // 另一页也能切换 Classic 的模型。先撤下旧额度，再按本页的命令代号分发。
  if (!evt._replay && evt.success && ['set_model', 'cycle_model'].includes(evt.command)) invalidateClassicQuota();
  const modelHandled = acceptModelResponse(evt);
  if (acceptHistoryResponse(evt) || modelHandled) return;
  if (!evt.success) {
    if (evt.command === 'set_thinking_level') logRendererEvent('ui.thinking_failed', { phase: 'response', code: 'command_failed' });
    if (evt.command !== 'get_available_thinking_levels') {
      toast(evt.error || `命令 ${evt.command} 执行失败`, 'error');
    }
    /* 历史读不出来时对话区会是一片空白 —— 用户会以为「对话丢了」。
     * toast 会自己消失，所以再在对话区留一条**留得住**的说明。
     * （降级路径之一：某些 pi 版本 / 构建可能没有 get_messages。） */
    if (evt.command === 'get_messages') {
      noteLoadFailure(`无法读取历史消息：${evt.error || '上游没有说明原因'}`);
    }
    // 设置类命令失败后，之前乐观更新的显示会与 pi 不一致，回读一次纠正
    if (evt.command === 'set_model') refreshModelState();
    if (evt.command === 'set_thinking_level') refreshModelState();
    if (evt.command === 'get_available_thinking_levels') {
      S.thinkingLevels = []; S.thinkingReadStatus = 'error'; renderModelControls();
    }
    return;
  }
  const d = evt.data || {};
  switch (evt.command) {
    case 'get_state':
      return applyState(d);
    case 'get_session_stats':
      if (evt.id?.startsWith?.('session-stats-') && !evt.id.startsWith(`session-stats-${pageId}-`)) return;
      return applyStats(d, takeSessionStatsRequest(evt.id));
    case 'get_tree':
      return applyTree(d);
    case 'get_messages':
      return withNotificationSource('history', () => rebuildFromMessages(d));
    case 'get_available_models':
      return onModels(d);
    case 'get_available_thinking_levels':
      return onThinkingLevels(d);
    case 'set_model':
      toast('已切换到 ' + (d.name || d.id), 'info');
      refreshModelState();
      return;
    case 'cycle_model':
      if (!evt._replay) refreshModelState();
      return;
    case 'new_session':
      if (d.cancelled) return;
      afterSessionSwitch(classicThreadSessionId(), { title: '新会话', newSession: true });
      toast('已开始新会话（旧会话还在侧栏项目下面，点一下就能切回去）', 'info');
      return;
    case 'fork':
      if (d.cancelled) return;
      afterSessionSwitch(classicThreadSessionId(), { title: '新会话', newSession: true });
      toast('已从该节点分叉', 'info');
      return;
    case 'export_html':
      return;
    default:
      return;
  }
}

/* ---------- 会话动作 ---------- */

export function respond(id, payload) {
  sendCommand({ type: 'extension_ui_response', id, ...payload });
}

export async function submit() {
  if (S.manualCompaction) return;
  if (S.openingRuntimeChat || S.submitting || S.fallbackActive) return;
  if (S.transportOnline === false || S.transportRecovering) return;
  /* 停止中**一律不发**。这一条是 Stop 语义的核心：停止期间发出去的消息，
   * 会在下面被 `S.streaming` 判成 steer，排进那个还没停干净的旧 run
   * —— 旧任务继续跑、新任务被吞。后端也有同样的闸门（stop_in_progress），
   * 两层都要有：这里是为了不产生一次注定失败的往返与错误提示。 */
  if (S.stopping) return;
  if (!S.hasProject || S.switching || S.bridgeState !== 'ready') {
    toast('还没有选择项目：先在左侧「添加文件夹」选一个目录。', 'info');
    return;
  }
  const original = el.input.value, text = original.trim();
  const atts = S.attachments.slice();
  const scope = () => JSON.stringify([S.bridgeInstance, S.bridgeRun, S.workspaceGeneration, S.cwd,
    S.state?.sessionId || S.localUsage?.sessionId, Object.entries(S.legacyOwner || {}).sort(([a], [b]) => a.localeCompare(b))]);
  const initial = scope(), key = draftKey();
  const turn = S.classicTurnId, steer = S.streaming, mode = steer ? classicDelivery() : 'prompt';
  const current = () => scope() === initial && !S.switching && S.bridgeState === 'ready'
    && S.transportOnline !== false && !S.transportRecovering;
  const revision = draftEditRevision();
  if (!text && !atts.length) return;
  const primary = primaryAgentRouting();
  const primaryState = primary?.snapshot();
  if (primaryState?.selection || primaryState?.busy || primaryState?.cleanupPending) {
    S.submitting = true;
    updateSendState();
    try {
      const message = primaryState.selection?.permission === 'full' ? buildNativeAgentMessage(text, atts) : undefined;
      retainSubmittedUploads(atts);
      const result = await primary.submit({ text, attachments: atts, message, draftRevision: revision });
      if (result?.accepted === true) acceptSubmittedUploads(atts);
      if (result?.accepted === true && current()) {
        S.attachments = S.attachments.filter(item => !atts.includes(item));
        renderAttachments();
        if (revision === draftEditRevision() && el.input.value === original) {
          el.input.value = '';
          clearDraft(original);
        }
        autoGrow();
      }
    } catch {
      toast(uiText('发送未获确认，草稿已保留。', 'Sending was not confirmed. Draft kept.'), 'warn');
    } finally { S.submitting = false; updateSendState(); }
    return;
  }
  if (atts.some(a => a.loading)) return toast('附件正在上传或解析，请稍后发送。', 'info');
  if (atts.some(attachmentSendBlocked)) return toast('有附件未能上传，请移除后重新添加。', 'error');
  if (S.modelSwitchPending) return toast('正在确认当前模型，请稍后发送。', 'info');
  if (imageInputBlocked() && atts.some(a => a.kind === 'image')) {
    toast('当前模型不支持图片，请移除图片或切换模型。', 'info');
    return;
  }

  const message = buildMessage(text);
  const images = attachmentImages();

  const cmd = { message };
  if (images.length) cmd.images = images;

  S.submitting = true;
  updateSendState();
  let titleNotified = false;
  const notifyPrompt = () => {
    if (titleNotified || !text || !current()) return;
    titleNotified = true;
    document.dispatchEvent(new window.CustomEvent('pi-gui:classic-prompt-sent', { detail: { text } }));
  };
  const finishDraft = watchClassicDraft(key, original, () => toast(uiText(
    '未确认原文超过窗口暂存上限，本条未保存，请核对会话。', 'Review limit reached. This input was not saved. Check the session.',
  ), 'error', { important: true }));
  const cleanup = () => {
    finishDraft(true);
    if (!current()) return;
    const unchanged = revision === draftEditRevision() && el.input.value === original;
    if (unchanged) el.input.value = '';
    S.attachments = S.attachments.filter(item => !atts.includes(item));
    renderAttachments();autoGrow();
    if (unchanged) clearDraft(original);
  };
  const retain = () => finishDraft(false, revision !== draftEditRevision() || scope() === initial && el.input.value !== original);
  flushPendingDraft();
  retainSubmittedUploads(atts);
  try {
    playSendFlight();
    if (primaryState && !steer) {
      const prepared = await primary.preparePi(message);
      if (!current()) return;
      if (typeof prepared?.message !== 'string') return;
      cmd.message = prepared.message;
    }
    if (!S.streaming && await startFallbackRequest({ type: 'prompt', ...cmd }, cleanup, retain, notifyPrompt)) return;
    if (!current()) return;
    if (steer !== S.streaming || turn !== S.classicTurnId) return;
    const steerContext = feedbackContext();
    const command = { type: mode, id: runtimePromptId(), ...cmd,
      ...(steer && turn ? { __classicTurn: turn } : {}) };
    const local = !steer && message.trim() === '/gui-capture disable';
    const receipt = local ? null : createTurnReceipt(command, current);
    classicReceipt = receipt;
    const result = await sendCommand(command, { signal: AbortSignal.timeout(30000) });
    if (!current() || !result?.ok && !(result?.network && receipt?.status)) return;
    const disposition = receipt ? await receipt.result : 'handled';
    if (!current() || disposition === 'rejected') return;
    if (disposition === 'unknown') {
      toast('发送未获确认，草稿已保留。请核对会话后再发送。', 'error');
      return;
    }
    if (steer) {
      if (disposition === 'queued' && feedbackContext() === steerContext) {
        toast(command.type === 'follow_up'
          ? uiText('已排队，本轮结束后处理。停止或 Esc 会清空队列。', 'Queued for after this turn. Stop or Esc clears the queue.')
          : uiText('已作为引导消息排队；停止或 Esc 会清空全部排队消息', 'Steering message queued. Stop or Esc clears the queue.'), 'info', {
          important: true,
          context: steerContext,
        });
      } else if (disposition === 'handled' && feedbackContext() === steerContext) {
        toast(uiText('扩展已处理这条消息。', 'An extension handled this message.'), 'info', { context: steerContext });
      }
    }
    cleanup();
    /* 首条消息已经交给 pi：让侧栏把「新会话」就地换成临时兜底标题。
     * 走 DOM 事件而不是 import —— sessions.js 在上游，反向 import 会成环。
     * 只在新会话（titleSource=default）上有可见效果，普通后续消息不改标题。 */
    if (!steer && disposition !== 'handled') notifyPrompt();
  } finally {
    // An active fallback owns both callbacks until its own terminal boundary.
    if (!S.fallbackActive) retain();
    classicReceipt?.cancel();
    classicReceipt = null;
    S.submitting = false;
    updateSendState();
  }
}

/* ---------- 停止（Stop = 权威停止，不是「请求一下」）----------
 *
 * 旧实现是「写一条 abort → 立刻 setStatus('已请求停止…')」，而 HTTP 200 只代表
 * 命令写进了 stdin。于是用户看到「已请求停止」就发下一条，新消息被 `S.streaming`
 * 判成 steer 排进旧 run —— 旧任务继续完成，新任务也被执行。
 *
 * 现在：点下 Stop 先进 `S.stopping`（发送键禁用 / Enter 不提交 / 重复点击不重发），
 * 等**后端**拿到 Pi 的权威确认（abort 应答保证会话已空闲）才落回可发送状态。
 * 后端还立着一道屏障：停止未确认期间 prompt / steer / follow_up 一律拒绝
 * （`stop_in_progress`），前端 disabled 只是第一层，不是唯一一层。 */

/** 停止已被后端确认。HTTP 与 SSE 两条路径谁先到都调它，**幂等**。
 *
 *  `confirmStop()` 会 ++stopGeneration：可能还在飞的另一次等待（HTTP 超时前
 *  那一条、或用户点的第二次 Stop）据此认领失败，不会再写一次状态。 */
function applyStopConfirmed() {
  confirmStop();
  /* abort 应答的官方语义是「会话已经空闲」，所以这一刻 streaming 必然为假 ——
   * 不必等 agent_settled。不收口的话，agent_settled 到达前的那几毫秒里
   * 下一条消息仍会被判成 steer。 */
  setStreaming(false);
  setStatus('已停止');
  updateSendState();
}

/** 后端广播的停止状态（SSE）。**只在权威确认时用** —— 它覆盖的是
 *  「HTTP 已经超时、屏障稍后才解除」那条路径。 */
export function onStopState(evt) {
  /* 断线重连会补发 backlog：那时候的「已停止」是历史，不是现在 ——
   * 不能拿它往刚打开的界面上写状态栏。 */
  if (evt?._replay) return;
  if (evt?.pending === true || evt?.state === 'stopping') {
    S.stopping = true;
    setClassicThinking(false);
    updateSendState();
    setStatus('正在停止…');
    return;
  }
  if (evt?.state === 'stopped') applyStopConfirmed();
  else if (evt?.state === 'reset') invalidateStop();
}

export async function stop() {
  if (primaryAgentRouting()?.interrupt()) return;
  if (S.transportOnline === false || S.transportRecovering) return;
  /* 停止中再点 Stop：**不重发**。后端会用同一个屏障去重（不会写出第二条
   * clear_queue / abort），这里只是不做无意义的第二次往返。 */
  if (S.stopping) return;
  const fallbackWasActive = S.fallbackActive;
  cancelFallback('stop');
  if (!S.streaming && !fallbackWasActive && !S.manualCompaction) return;

  const generation = ++S.stopGeneration;
  S.stopping = true;
  setClassicThinking(false);
  /* 这一轮 run 期间用户点过 Stop：之后 provider 报回的 cancelled / aborted
   * 只有在这个标记还在时才按「用户停止」呈现（见 messages.js 的说明）。 */
  S.stopOwnedTurn = !S.manualCompaction;
  updateSendState();
  /* 「正在停止…」而不是「已请求停止…」—— 后者会让用户以为已经停了。 */
  setStatus('正在停止…');

  const stopStartedAt = Date.now();
  const result = await sendCommand({ type: 'abort' });
  /* 代对不上 = 这次停止已经作废（换了工作区 / Pi 换代 / 又点了一次 /
   * SSE 已经先行确认）。迟到的应答不许再动界面。 */
  if (S.stopGeneration !== generation) return;

  logRendererEvent('ui.stop_result', {
    result: result?.ok ? 'confirmed' : result?.code === 'browser_cancel_unconfirmed' ? 'browser_cancel_unconfirmed' : result?.network ? 'unknown' : result?.code || 'failed',
  }, { durationMs: Date.now() - stopStartedAt });
  if (result?.ok) return applyStopConfirmed();

  /* 浏览器取消确认失败：Pi 那边**照旧收到 abort 了**（两件事，不能因为浏览器
   * 不可用就不停 Pi），所以保持 stopping，等屏障解除。错误提示由 sendCommand
   * 统一弹（安全文案来自后端），这里不覆盖状态栏。 */
  if (result?.code === 'browser_cancel_unconfirmed') return updateSendState();

  if (result?.code === 'stop_unconfirmed' || result?.network) {
    /* 等不到 Pi 的权威应答：**不解除保护**。宁可暂时不让发，也不把新任务
     * 塞进旧 run。后台屏障仍然挂着，后端的 stop_state 事件会来收口；
     * 用户仍可重启 Pi 作为恢复路径。 */
    setStatus('停止尚未得到 Pi 确认，请等待或重启 Pi');
    return updateSendState();
  }

  /* 其余情况（bridge 已换代 / 环境不允许发出停止）：这次停止不成立，
   * 放回可发送状态。 */
  invalidateStop();
  updateSendState();
}

let newSessionNavigator = null;
export function setNewSessionNavigator(fn) { newSessionNavigator = typeof fn === 'function' ? fn : null; }
export const newSession = () => newSessionNavigator?.() || sendCommand({ type: 'new_session' });

/* 会话列表的刷新回调。
 *
 * 用注册而不是 import：sessions.js 要 import 本模块的 afterSessionSwitch，
 * 本模块再 import 回去就成环了（ESM 链接器会把环断掉，症状是「某个导出是 undefined」）。
 * 由 app.js 在装配阶段把 sessions.js 的 refreshSidebarSessions 注进来。 */
let refreshSessionList = () => {};
export function setSessionListRefresh(fn) {
  refreshSessionList = typeof fn === 'function' ? fn : () => {};
}

/**
 * 会话换掉之后要做的界面收尾：回到 Chat，清空对话区与变更账本，
 * 再 boot() 按新会话重建。
 *
 * 抽出来是因为**有三条路径**都会换会话：pi 主动报的 `new_session` / `fork`
 * （走 onResponse）、以及用户在侧栏点某条旧会话（走后端 HTTP，不经过这里）。
 * 三条路径必须做同一件事 —— 否则切完会话界面还挂着上一个会话的消息，
 * 看起来就像「切了但没生效」。
 *
 * ⚠️ **必须顺带重画侧栏的会话列表**：列表只在 renderProjects() 里渲染，
 * 不在这里刷的话它会停在旧状态 —— 旧会话仍然带着 current 标记，而当前项是
 * 不给点的，用户就再也回不到那条对话（这正是「开新对话后旧对话消失」的根因）。
 */
export function afterSessionSwitch(previousSessionId = classicThreadSessionId(), options = {}) {
  const title = options?.title || '新会话';
  const sessionKey = options?.sessionKey || null;
  const newSession = options?.newSession === true;
  saveClassicReadingPosition(previousSessionId);
  cancelHistoryLoad();
  /* 切换前发出的 get_session_stats 可能还在路上；它的已用 token
   * 属于上一条会话，绝不能写进新会话。 */
  invalidateSessionStats();
  /* 顶部标题先落到目标会话的权威标题（或新会话的默认标题），
   * 后面的异步 boot / 列表请求只做同一来源的校正。 */
  // A late Classic confirmation must not tear down a newer Runtime Surface.
  if (!options.background) {
    setTitleText(title);
    document.dispatchEvent(new window.CustomEvent('pi-gui:session-switch', { detail: { title, sessionKey, newSession } }));
  }
  cancelFallback('session-switch');
  pendingModel();
  modelRefresh = null;
  ++modelGeneration;
  activeModelSwitch = null;
  activeThinkingSwitch?.resolve?.(false);
  clearTimeout(activeThinkingSwitch?.timer);
  activeThinkingSwitch = null;
  S.modelWriteUnconfirmed = false;
  queuedModelSwitch = null;
  if (!options.background) showChat({ focusComposer: true });
  clearThread();
  // 换了一条工作线，上一段的文件变更记录不再适用。
  // 注意 fork 也不清：分叉不改磁盘，之前改过的文件依然处于改动状态。
  clearChanges();
  refreshSessionList();
  /* P24：换会话 = 换草稿身份。**立刻对齐一次**（把上一条会话里没发出去的字
   * 归到上一条会话的 key，并把新会话的草稿填回来），而不是等 get_state
   * 回来才动 —— 那中间用户可能已经开始打字了。 */
  draftSync();
  clearTimeout(sessionBootTimer);
  const workspace = S.workspaceGeneration;
  sessionBootTimer = setTimeout(() => {
    sessionBootTimer = null;
    if (workspace === S.workspaceGeneration) boot();
  }, 250);
}

// HTTP confirms dispatch only. The bridge owns the Pi readback, including
// after this page disconnects. A slow response never authorizes a second copy.
let cloneReply = null, cloneSequence = 0;
for (const name of ['pi-gui:session-switch', 'pi-gui:workspace-generation']) {
  document.addEventListener(name, () => {
    disconnectClassicSubmission();
    cloneReply?.finish({ success: false, code: 'stale_session' });
  });
}

// A replayed event alone cannot tell us whether a later session switch won.
// Ask the writer about this page's original request after the bridge snapshot.
export async function recoverClassicClone() {
  const op = cloneReply;
  if (!op?.revision) return;
  if (op.checking) {
    op.checkAgain = true;
    return;
  }
  if (!op.current()) return op.finish({ success: false, code: 'stale_session' });
  clearTimeout(op.retry);
  op.checking = true;
  op.checkAgain = false;
  const timeout = setTimeout(() => op.abort.abort(), 5000);
  const result = await checkClassicClone(op.id, op.revision, op.owner, op.abort.signal);
  clearTimeout(timeout);
  if (cloneReply !== op) return;
  op.checking = false;
  if (!op.current()) return op.finish({ success: false, code: 'stale_session' });
  // A later bridge snapshot supersedes even a successful copy that is no
  // longer the writer's active session.
  if (op.checkAgain) {
    op.abort = new AbortController();
    return recoverClassicClone();
  }
  if (result?.network || result?.pending && result.id === op.id) {
    op.abort = new AbortController();
    if (result.pending) return;
    op.retry = setTimeout(recoverClassicClone, op.delay);
    op.delay = Math.min(op.delay * 2, 12000);
    return;
  }
  if (result?.ok !== true || result.id !== op.id) {
    return op.finish({ success: false, code: 'branch_unconfirmed' });
  }
  if (result.success === true && !result.data?.cancelled) {
    const target = { ...op.owner, sessionId: result.data?.sessionId };
    if (!target.sessionId || target.sessionId === op.owner.sessionId || !sameOwner(target, result.legacyOwner)
        || !(sameOwner(op.owner, S.legacyOwner) || sameOwner(target, S.legacyOwner))) {
      return op.finish({ success: false, code: 'branch_unconfirmed' });
    }
    S.legacyOwner = result.legacyOwner;
    document.dispatchEvent(new window.CustomEvent('pi-gui:session-evidence-context'));
  }
  op.finish(result);
}

export async function cloneCurrentBranch(onWaiting) {
  if (cloneReply && !cloneReply.current()) cloneReply.finish({ success: false, code: 'stale_session' });
  if (cloneReply || S.streaming || S.stopping || S.switching) return { ok: false, code: 'runtime_busy' };
  const owner = { ...S.legacyOwner };
  if (!owner.sessionId) return { ok: false, code: 'session_unavailable' };
  const workspace = S.workspaceGeneration, run = S.bridgeRun, instance = S.bridgeInstance;
  const current = () => !S.switching && S.workspaceGeneration === workspace && S.bridgeRun === run && S.bridgeInstance === instance;
  const id = `classic-clone-${pageId}-${++cloneSequence}`;
  const receipt = await new Promise(resolve => {
    const finish = event => {
      if (cloneReply?.id !== id) return;
      clearTimeout(timer);
      clearTimeout(cloneReply.retry);
      cloneReply.abort.abort();
      cloneReply = null;
      resolve(event);
    };
    const timer = setTimeout(() => {
      if (!op.revision) return finish({ success: false, code: 'not_dispatched' });
      onWaiting?.();
      void recoverClassicClone();
    }, 12000);
    const op = cloneReply = { id, owner, current, finish, abort: new AbortController(), delay: 1000 };
    void fetchStatus(op.abort.signal).then(async status => {
      if (cloneReply !== op) return;
      if (!status?.cloneRevision) return finish({ success: false, code: 'not_dispatched' });
      if (!current() || !sameOwner(owner, S.legacyOwner) || !sameOwner(owner, status.legacyOwner)
          || S.streaming || S.stopping) return finish({ success: false, code: 'stale_session' });
      op.revision = status.cloneRevision;
      const result = await sendCommand({ type: 'clone', id, __cloneRevision: op.revision }, { notify: false });
      if (cloneReply !== op || result?.ok) return;
      // A reused HTTP connection can transparently submit the same request
      // twice. Even a busy/stale reply may belong to that second submission.
      if (result?.network || ['stale_runtime', 'runtime_busy', 'command_failed'].includes(result?.code)) {
        return recoverClassicClone();
      }
      finish({ success: false, code: result?.code || 'pi_request_failed' });
    });
  });
  if (!current()) return { ok: false, code: 'stale_session' };
  if (receipt?.success !== true) return { ok: false, code: receipt?.code || 'pi_request_failed' };
  if (receipt.data?.cancelled) return { ok: false, code: 'cancelled' };
  const sessionId = receipt.data?.sessionId;
  if (typeof sessionId !== 'string' || !sessionId || sessionId === owner.sessionId
      || !sameOwner({ ...owner, sessionId }, receipt.legacyOwner) || !sameOwner(receipt.legacyOwner, S.legacyOwner)) {
    return { ok: false, code: 'branch_unconfirmed' };
  }
  afterSessionSwitch(owner.sessionId, { title: receipt.data.sessionName || '新会话',
    newSession: true, background: workspaceView() !== 'chat' });
  return { ok: true };
}

export const forkFrom = (entryId) => sendCommand({ type: 'fork', entryId });

export async function exportHtml(owner = null) {
  const result = await downloadSessionHtml(owner);
  toast(result.ok ? '会话 HTML 已下载' : result.error || '导出失败', result.ok ? 'info' : 'error');
  return result;
}

export const setSessionName = (name) => sendCommand({ type: 'set_session_name', name });

const classicCompaction = createClassicCompaction({ pageId, send: cmd => sendCommand(cmd, { notify: false }), notify: toast,
  active(on) {
    S.manualCompaction = on;
    el.btnStop.hidden = !on && !S.streaming;
    if (!on && el.statusText.textContent === '正在压缩上下文…') setStatus('');
    updateSendState();
  } });
for (const name of ['pi-gui:session-switch', 'pi-gui:workspace-generation']) {
  document.addEventListener(name, classicCompaction.reset);
}
for (const name of ['pi-gui:workspace-view', 'pi-gui:session-evidence-context', 'pi-gui:classic-transport-loss', 'pi-gui:classic-transport']) {
  document.addEventListener(name, () => {
    classicCompaction.reconcile();
    classicCompaction.restore();
  });
}

export function observeClassicCompaction(event) {
  if (event._replay || event.bridgeRun !== S.bridgeRun || !sameOwner(event.legacyOwner, S.legacyOwner)) return;
  classicCompaction.observe(event);
}

export function resetClassicCompaction() { classicCompaction.reset(); }

export function restoreClassicCompaction() { classicCompaction.restore({ recreate: true }); }

export function syncClassicCompaction(compacting, { recover = false } = {}) {
  if (compacting === true) classicCompaction.restore({ recreate: true });
  else if (compacting === false) classicCompaction.settleIdle({ recover });
}

export function compactNow(customInstructions, current, branchEpoch) {
  if (S.transportOnline === false || S.transportRecovering || S.switching) return;
  if (S.streaming || S.submitting || S.stopping || S.fallbackActive) {
    toast(uiText('请等当前任务结束后再压缩上下文。', 'Wait for the current task to finish before compacting.'), 'warn');
    return { ok: false };
  }
  const owner = S.legacyOwner;
  return classicCompaction.start(customInstructions, current || (() => sameOwner(owner, S.legacyOwner)), branchEpoch);
}

/* 模型与思考档位完全由 Pi 确认后回读。 */
export function setModel(provider, modelId, options = null) {
  if (S.modelWriteUnconfirmed) return Promise.resolve(false);
  const fallbackOwner = options && typeof options === 'object' ? options.fallbackOwner : null;
  if (!fallbackOwner) cancelFallback('manual-model');
  modelRefresh?.completion?.resolve?.(false);
  queuedModelSwitch?.resolve?.(false);
  pendingModel();
  modelRefresh = null;
  const generation = ++modelGeneration;
  let resolve, timer;
  const completed = new Promise(r => { resolve = value => { clearTimeout(timer); r(value); }; });
  const request = { id: modelRequestPrefix + generation + '-set', provider, modelId, workspace: S.workspaceGeneration, resolve, fallbackOwner };
  if (fallbackOwner) timer = setTimeout(() => {
    resolve(false);
    if (activeModelSwitch === request) {
      activeModelSwitch = null;
      if (queuedModelSwitch) dispatchQueuedModel();
      else refreshModelState();
    } else if (modelRefresh?.completion?.resolve === resolve) refreshModelState();
  }, 30000);
  if (activeModelSwitch?.workspace === S.workspaceGeneration || activeThinkingSwitch?.workspace === S.workspaceGeneration) {
    request.catalog = currentClassicModelCatalog();
    request.owner = S.legacyOwner && { ...S.legacyOwner };
    request.branch = classicExecutionBranchEpoch(S.legacyOwner);
    queuedModelSwitch = request;
  } else {
    queuedModelSwitch = null;
    sendModelSwitch(request);
  }
  return completed;
}

setFallbackModelSwitcher((identity, fallbackOwner) => setModel(identity.providerId, identity.modelId, { fallbackOwner }));

export function setThinkingLevel(level) {
  const availability = thinkingAvailability({ model: S.state?.model, levels: S.thinkingLevels,
    pending: S.modelSwitchPending, readStatus: S.thinkingReadStatus });
  if (availability.state !== 'ready' || !availability.levels.includes(level)) return;
  const identity = modelIdentity(S.state?.model);
  let resolve;
  const completed = new Promise(done => { resolve = done; });
  const request = activeThinkingSwitch = { id: modelRequestPrefix + (++modelGeneration) + '-thinking',
    provider: identity.providerId, modelId: identity.modelId, level, resolve, workspace: S.workspaceGeneration, bridgeRun: S.bridgeRun, bridgeInstance: S.bridgeInstance };
  pendingModel();
  request.timer = setTimeout(() => {
    if (activeThinkingSwitch !== request || request.workspace !== S.workspaceGeneration
      || request.bridgeRun !== S.bridgeRun || request.bridgeInstance !== S.bridgeInstance) return;
    request.resolve(false);
    S.modelWriteUnconfirmed = true;
    S.thinkingReadStatus = 'stale';
    renderModelControls();
    toast('Pi 尚未确认思考等级操作，请等待原生确认或重启 Pi。', 'error', { important: true });
  }, 10000);
  sendCommand({ type: 'set_thinking_level', id: request.id, level }).then(result => {
    if (!result?.ok && !result?.network && activeThinkingSwitch === request) onResponse({ command: 'set_thinking_level', id: request.id, success: false });
  });
  return completed;
}
