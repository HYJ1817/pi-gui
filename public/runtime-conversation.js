import { primaryAgentRouting, rememberNativeInput } from './primary-agent-routing.js';
import { iconMarkup } from './ui/icons.js';
import { createSubagentTasks } from './subagent-tasks.js';
import { runtimeTaskParent } from './subagent-scope.js';
import { createBrowserLivePreview } from './browser-live-preview.js';
import { allCommands } from './palette-model.js';
import { primaryDisplayTitle, runtimeDisplayTitle } from './session-title.js';
/* 普通会话的唯一呈现入口；显式 channel 可复用为受限子聊天。
 *
 * ---------- 它是什么 ----------
 *
 * 侧栏选择会话后，在中央呈现它自己的输出/工具/审批、草稿和发送/停止。
 * 恢复、重启、关闭由普通会话侧栏/顶部入口持有，不在正文上方重复一套管理栏。
 *
 * ---------- 为什么不是第二套状态 ----------
 *
 * runtime 真相（text/tools/approvals/owner/lifecycle）一律读 runtime-state.js 里
 * 那**同一份** store，本模块只做投影与动作，不缓存它们。
 *
 * ---------- 视图态必须**按会话**存，不能是模块级单值 ----------
 *
 * `pending` / `notice` / `history` / `pendingHistory` 都是**纯 UI 态**，但它们属于
 * 具体的某条会话。写成模块级单值会出两个真实缺陷：
 *   1) A 的 Stop 还在飞时切到 B，那个 `busy` 会让 **B 的控件被禁用** —— 用户看到
 *      「B 不能操作」，而 B 其实完全可用；
 *   2) A 的迟到响应会写进**当前**会话的 notice / history：切到 B 时，A 的历史会
 *      画到 B 上，A 的错误会显示在 B 的提示条里。
 * 所以这里按 conversationId 保存这些视图态；动作一律在**开始时捕获 target**，
 * 响应回来只写 target 自己的那一格，并且只在「当前看的还是 target」时才重画 DOM。
 *
 * 另外给历史请求记**代次**：同一会话连点两次「打开历史」，先发的后回也不覆盖。
 *
 * ---------- dormant：看历史 vs 恢复 Agent ----------
 *
 * 选择休眠会话只读后端已证明的 sessionLocator，**不 spawn**；提交新任务才按
 * 原生身份恢复并发送。侧栏仍能显式恢复，不设按运行数量准入的第二套会话入口。
 *
 * 本模块**不发**focus —— focus 是侧栏/组合根的职责。
 *
 * ---------- 执行时间线与只读投影 ----------
 *
 * 本模块读 store 拿生命周期、有界执行时间线（计划/思考/工具/正文）与审批。
 * thinking 的展示上限仍经过 runtime-display.js 的只读投影，usage 也从那里读；
 * 那份投影只订阅 store 已经接受并广播的帧，不可能接受一条 store 拒掉的帧，
 * 也不复制 lifecycle/tools/approvals —— 不构成第二个事实源。
 *
 * 历史接口（`server/session-history.js`）现在返回正文与同一条纯投影生成的有界
 * `execution.timeline`：计划、thinking 可见文本、工具名/状态/耗时、最终回答。
 * 工具原始 args/result、环境变量与凭据不进入历史。旧响应没有 `execution` 时
 * 退回原来的「只含正文」路径，状态行如实说明缺了什么。
 */
import { runtimeSessionAction, fetchRuntimeHistory, runtimeEditPreflight, runtimeEditResend, runtimeEditStatus, runtimeEditRecover,
  uploadFile, rehydrateUploads, readUploadFile, retireUpload, fetchFiles, searchWorkspaceFiles } from './api.js';
import { bindAttachmentPicker, buildMessage, buildNativeAgentMessage, discardAttachment, filesFromDataTransfer, intakeAttachments, releaseAttachment, readNativeDraftImage } from './attachments.js';
import { attachmentFileType, attachmentSendBlocked } from './attachment-types.js';
import { prepareAttachmentPreview } from './attachment-preview.js';
import { renderAttachmentTray } from './attachment-view.js';
import { runtimeStore as store, getRuntimeTransport, onRuntimeChange, respondToRuntimeApproval, refreshRuntimeViews,
  beginRuntimeSubmission, runtimeSubmissionPending, onRuntimeSubmissionChange, settleRuntimeSubmission, runtimeStopPending, stopRuntimeTurn } from './runtime-state.js';
import { launchRuntimeSession, runtimeActionNotice, runRuntimeLifecycleAction, runtimeLifecyclePending,
  compactionStopPending, runtimeCompactionStatus, stopRuntimeCompaction } from './runtime-resources.js';
import { createRuntimePromptSuggestion } from './runtime-prompt-suggestion.js';
import { createRuntimeDisplay, shouldFollow } from './runtime-display.js';
import { messageActions } from './ui/message-actions.js';
import { closeUsagePopover } from './ui/usage-popover.js';
import { popVisible } from './ui/popover.js';
import { preserveTextSelection } from './ui/text-selection.js';
import { userBody } from './ui/user-message-body.js';
import { parseWidgetSubmission, widgetSubmissionText } from './html-widget-send.js';
import { createMessageImagePreviews } from './ui/message-image-preview.js';
import { messageImageReferences, messageImageText } from './message-image-model.js';
import { openMessageEditor, closeMessageEditor, messageEditErrorText, messageEditRequestId, messageEditorBusy, resolveEditAcceptance, rememberPendingMessageEdit, retainMessageEditDraft, clearPendingMessageEdit, readPendingMessageEdit, resumePendingMessageEdit, isEditInProgress, offerCleanupRetry } from './ui/message-edit.js';
import { confirmModal } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { md, renderVizCardHtml, updateMessageMarkdown } from './markdown.js';
import { createRuntimeModelPicker } from './runtime-picker.js';
import { autoGrowTextarea, bindComposerPointerFocus, playSendFlight } from './composer.js';
import { thinkingAvailability } from './thinking-availability.js';
import { thinkingPreview } from './ui/work-presentation.js';
import { approvalResponseCommand } from './approval-model.js';
import { mountExtensionUi } from './extension-ui.js';
import { approvalChoice, appendChoiceDetails } from './ui/approval-choice.js';
import { setThinkingFloatPaused, updateThinkingFloatText } from './thinking-float.js';
import { normalizePlan } from './plan-model.js';
import { boundText, boundUserText, contentText, MAX_BLOCK_TEXT, MAX_USER_TEXT, usageProjection } from './runtime-timeline.js';
import { projectHtmlArtifactReference } from './html-artifact-model.js';
import { createHtmlArtifactViewer, mountHtmlArtifacts } from './html-artifact-viewer.js';
import { renderPlan, setPlanStalled, updatePlan } from './plan-view.js';
import { labelFor } from './tool-model.js';
import {
  createGroup,
  addToGroup,
  renderEntry,
  setGroupExpanded,
  setEntryExpanded,
  updateEntry,
  removeFromGroup,
} from './tool-view.js';
import { getRuntimeExecutionTimeline, resolveRuntimeExecutionMessage } from './execution-timeline-state.js';
import { createExecutionTurnView, executionTurnForInput, summaryText } from './execution-timeline-view.js';
import { executionLivePreferenceKey, executionViewPreferences } from './execution-view-preferences.js';
import { deriveTurnOutcome, renderTurnOutcome, updateTurnOutcome } from './turn-outcome.js';
import { safeFallbackFailure } from './model-fallback.js';
import {
  conversationPhase, draftStartNotice, generationFailureText, historyTargetText, runtimeNoticeText, stoppingRun, waitingForReply,
} from './runtime-feedback.js';
import { createScrollButton } from './scroll-button.js';
import { boundedHistoryRead, capturePageInteraction, createHistoryPages, HISTORY_PAGE_SIZE, observationChange,
  runtimeObservation } from './runtime-history-reading.js';
import { captureReadingPosition, restoreReadingPosition, preserveScrollAround, isScrollNavigationPending,
  cancelScrollNavigation, releasedFollow, setFollowReleased, bindReadingIntent, observeReadingLayout } from './reading-position.js';
import { createConversationNav } from './conversation-nav.js';
import { createConversationFlow, orderConversationNodes } from './conversation-work-log.js';
import {
  extractStableLocator,
  sameStableLocator,
  runtimeDraftKey,
  projectRuntimeDraftKey,
  pendingProjectDraftSend, reconcileFirstSend, showRecoveryNotice,
  beginProjectDraftSend,
  finishProjectDraftSend,
  saveRuntimeDraft,
  restoreRuntimeDraft,
  clearRuntimeDraft,
  createRuntimeDraftCoordinator, textDraftKey, onRuntimeTextChange, editRuntimeText, writeRuntimeText,
  captureRuntimeTextDraft, textDraftPromoted,
  runtimePromptId, watchSubmittedPrompt, markPendingRun, preserveUnconfirmedSteer, settlePendingRun, interruptPendingRun,
  beginRecoveredDelivery, rememberRecoveredDelivery, readRecoveredDelivery, clearRecoveredDelivery,
  captureRecoveredInputs, discardRecoveredInputs, retireRecoveredInput, sameRecoveredInputs,
  DRAFT_MAX_CHARS,
} from './runtime-draft.js';
import { draftSlotEmpty, isMemoryOnlyDraft } from './draft.js';
import { createTurnReceipt } from './turn-receipt.js';
import { createRuntimeQueue } from './runtime-queue.js';
import { createRecoveryCards } from './runtime-recovery-cards.js';
import { createDeliveryPicker } from './composer-delivery.js';
import { hasRuntimeStartupGap, isRuntimeCompacting, runtimeCompactionId } from './runtime-store.js';
import {
  saveAttachmentDraft,
  readAttachmentSnapshot,
  provisionalAttachmentKey,
  clearAttachmentDraft,
  clearAcceptedAttachments,
  attachmentFromRehydrated,
} from './runtime-attachment-draft.js';
import { createInlineCommandMenu } from './ui/inline-command-menu.js';
import { onUiLanguageChange, shouldSendOnEnter, uiText } from './ui-language.js';
import { createTaskCheckpoints } from './task-checkpoint.js';

const VIZ_BLOCK_RE = /(?:^|\n)```pi-gui-viz\r?\n([\s\S]*?)\r?\n```(?=\n|$)/g;

function createVizCardNode(code) {
  const html = renderVizCardHtml(code);
  if (!html) return null;
  const temp = document.createElement('div');
  temp.innerHTML = html;
  return temp.firstElementChild;
}

function fileLinksForRecord(record) {
  const cwd = record?.item?.workspace?.cwd;
  if (typeof cwd !== 'string' || !cwd) return null;
  const conversationId = record?.item?.conversationId;
  return { cwd, conversationId: typeof conversationId === 'string' ? conversationId : '' };
}

function appendRuntimeContent(container, text, { isBlock = false, fileLinks = null } = {}) {
  const appendMarkdown = value => {
    if (!value) return;
    const body = el('div', 'rtc-markdown msg-body');
    body.innerHTML = md(value, { fileLinks, message: true }); // Existing escape-first renderer; never raw model HTML.
    container.append(body);
  };
  VIZ_BLOCK_RE.lastIndex = 0;
  let lastIndex = 0;
  let match;
  let hasCard = false;

  while ((match = VIZ_BLOCK_RE.exec(text)) !== null) {
    const fullMatch = match[0];
    const code = match[1];
    const cardNode = createVizCardNode(code);

    if (cardNode) {
      hasCard = true;
      const beforeText = text.slice(lastIndex, match.index);
      if (beforeText) {
        appendMarkdown(beforeText);
      }
      if (isBlock) {
        const wrap = el('div', 'rtc-output-block');
        wrap.append(cardNode);
        container.append(wrap);
      } else {
        container.append(cardNode);
      }
      lastIndex = match.index + fullMatch.length;
    }
  }

  if (hasCard) {
    const remaining = text.slice(lastIndex);
    if (remaining) {
      appendMarkdown(remaining);
    }
  } else {
    appendMarkdown(text);
  }
}

/* 历史状态提示与文案映射 */
const HISTORY_NOTE_LEGACY = '历史只含正文（无工具、思考、用量）';
const HISTORY_NOTE_WITH_TOOLS = '历史正文与只读工具摘要；不含思考及用量';
const HISTORY_NOTE_WITH_TIMELINE = '历史按真实记录恢复计划、思考、工具、正文与用量；不含原始参数/输出';
const HISTORY_NOTE_WITH_TIMELINE_NO_USAGE = '历史按真实记录恢复计划、思考、工具与正文；记录中无可显示的用量；不含原始参数/输出';
const HISTORY_NOTE_PLAN_UNKNOWN = '计划按用户消息分组，历史缺少运行边界，归属不确定';
const HISTORY_NOTE_PLAN_MIXED = '部分计划缺少运行边界，归属不确定';
const TOOL_UNAVAILABLE_REASONS = {
  invalid_records: '工具记录格式无法解析',
  unmatched_results: '工具结果关联不完整',
  summary_limit: '工具记录超出摘要预算',
  history_window: '工具记录超出历史保留窗口',
  history_unavailable: '历史记录不可用'
};
const TOOL_HISTORY_STATUS = {
  completed: '已记录完成',
  error: '结果报错',
  unknown: '状态未知'
};

// Text and execution have separate retention budgets. An omitted execution
// block is not evidence that an indexed native message was also dropped.
// Never infer ordinals when the server lost the beginning of a JSONL file.
function historyPageEnd(page, count) {
  // A sliding retention window can leave a shorter first page. Keep the
  // established boundary when going back and forth across it.
  return Math.min(count, page.from + (page.size ?? HISTORY_PAGE_SIZE));
}
function retainedHistoryPage({ match, messages, execution }) {
  if (!match || !Array.isArray(messages) || !execution?.truncated
    || !Array.isArray(execution.timeline) || !execution.timeline.length) return null;
  const identifies = (item, kind) => match.messageId ? item.messageId === match.messageId
    : kind === 'user' && Number.isSafeInteger(match.userIndex) && match.userIndex >= 0
      && item.userIndex === match.userIndex;
  if (execution.timeline.some(block => identifies(block, block.kind))) return null;
  const index = messages.findIndex(message => identifies(message, message.role));
  if (index === -1) return null;
  return { from: Math.floor(index / HISTORY_PAGE_SIZE) * HISTORY_PAGE_SIZE };
}

function formatHistoryState(history, owner) {
  if (history.page) return uiText('只读历史正文 · 此页不含已截断的执行步骤。', 'Read-only messages. Trimmed execution steps are not available on this page.');
  const count = Array.isArray(history?.messages) ? history.messages.length : 0;
  const executionTruncated = history?.execution?.truncated === true;
  const truncatedMsg = history?.truncated || executionTruncated ? uiText('（仅显示最近部分）', ' (showing recent items)') : '';
  let note = '';
  const hasTimeline = Array.isArray(history?.execution?.timeline) && history.execution.timeline.length > 0;
  if (hasTimeline) {
    const boundary = history?.execution?.planBoundary;
    const boundaryNote = boundary === 'unknown'
      ? `；${uiText(HISTORY_NOTE_PLAN_UNKNOWN, 'Plans are grouped by user message. History lacks run boundaries, so ownership is uncertain.')}`
      : boundary === 'mixed'
        ? `；${uiText(HISTORY_NOTE_PLAN_MIXED, 'Some plans lack run boundaries, so ownership is uncertain.')}` : '';
    /* 提示只能描述这次记录里**实际有**的东西：旧记录没有 usage 时
     * 不声称「已恢复用量」，也不补一个 0。 */
    const hasUsage = history.execution.timeline.some(block => block?.usage
      || (Array.isArray(block?.usages) && block.usages.length > 0));
    note = (hasUsage
      ? uiText(HISTORY_NOTE_WITH_TIMELINE, 'History restores plans, thinking, tools, content, and usage from the recorded timeline. Raw parameters and output are omitted.')
      : uiText(HISTORY_NOTE_WITH_TIMELINE_NO_USAGE, 'History restores plans, thinking, tools, and content from the recorded timeline. No displayable usage was recorded. Raw parameters and output are omitted.'))
      + boundaryNote + (executionTruncated ? uiText('；更早的执行记录已截断', '; Earlier execution records were truncated.') : '');
  } else if (!history?.toolSummary) {
    note = uiText(HISTORY_NOTE_LEGACY, 'History contains content only. Tools, thinking, and usage are unavailable.');
  } else {
    const ts = history.toolSummary;
    const badges = [];
    if (ts.truncated) badges.push(uiText('仅显示部分工具', 'Only some tools are shown'));
    if (ts.uncertain || (Array.isArray(ts.items) && ts.items.some(i => i.status === 'unknown'))) {
      badges.push(uiText('状态证据不完整', 'Status evidence is incomplete'));
    }
    if (ts.unavailableReason && ts.unavailableReason !== 'no_tool_calls') {
      badges.push(uiText(TOOL_UNAVAILABLE_REASONS[ts.unavailableReason] || '工具记录不可用', 'Tool records are unavailable'));
    }
    const badgeText = badges.length ? `（${badges.join(uiText('，', ', '))}）` : '';
    note = `${uiText(HISTORY_NOTE_WITH_TOOLS, 'History contains content and read-only tool summaries. Thinking and usage are unavailable')}${badgeText}`;
  }
  const launchText = owner ? uiText('查看记录不会启动新运行', 'Viewing the record will not start a new run') : uiText('未被启动', 'Not started');
  return `${uiText('只读历史', 'Read-only history')} · ${count} ${uiText('条', 'items')}${truncatedMsg} · ${note} · ${launchText}`;
}

function createHistoryToolRow(item) {
  const row = el('span', 'rtc-history-tool');
  const toolName = (typeof item?.toolName === 'string' && item.toolName.trim()) ? item.toolName : 'unknown_tool';
  const status = (typeof item?.status === 'string' && TOOL_HISTORY_STATUS[item.status]) ? item.status : 'unknown';
  row.dataset.toolName = toolName;
  row.dataset.status = status;
  const statusText = {
    completed: uiText('已记录完成', 'Recorded complete'),
    error: uiText('结果报错', 'Result error'),
    unknown: uiText('状态未知', 'Status unknown'),
  }[status] || uiText('状态未知', 'Status unknown');
  row.textContent = `${toolName} · ${statusText}`;
  return row;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
const same = (a, b) => a && b && Object.keys(a).every(k => a[k] === b[k]);
const runnerExited = record => !record?.owner && record?.item?.lifecycle === 'dormant'
  && record.item.error === 'runtime_unavailable';
const EMPTY = { pending: false, notice: '', locateNotice: '', history: null, pendingHistory: false, historyToken: 0, draftRestored: false, autoResuming: false, resumeFailure: '', autoResumeFlight: null, returnToLiveIntent: false };

/* 执行时间线的 DOM 节点与展开状态是**每个会话自己的视图态**。节点缓存让流式
 * 更新只改变化的块；展开状态在切换会话后重建时按会话恢复。 */
const EMPTY_TIMELINE_VIEW = () => ({
  nodes: new Map(),
  outcomeNodes: new Map(),
  settledTurns: new Set(),
  ownerKey: null,
  historyRef: null,
  mode: null,
  thinkingOpen: new Map(),
  groupOpen: new Map(),
  entryOpen: new Map(),
  execution: new Map(),
  executionSource: null,
  recordRef: null,
  flow: null,
  workOpen: new Map(),
});

/**
 * 历史消息搜索跳转滚动：严格限定在 output 容器内部，居中对齐目标行，
 * 绝不使用 scrollIntoView，避免连带滚动 .stage、work surface 或 Composer。
 */
export function scrollRowIntoView(output, row, block = 'center') {
  if (!output || !row || typeof output.scrollTop !== 'number') return;
  row.dataset.historyScrolled = 'true';
  const outRect = output.getBoundingClientRect ? output.getBoundingClientRect() : { top: 0, height: output.clientHeight || 0 };
  const rowRect = row.getBoundingClientRect ? row.getBoundingClientRect() : { top: 0, height: row.clientHeight || 0 };
  const relativeTop = rowRect.top - outRect.top;
  let targetScrollTop = output.scrollTop + relativeTop;

  if (block === 'center') {
    const centerOffset = ((outRect.height || output.clientHeight || 0) - (rowRect.height || row.clientHeight || 0)) / 2;
    targetScrollTop -= centerOffset;
  } else if (block === 'end') {
    targetScrollTop -= ((outRect.height || output.clientHeight || 0) - (rowRect.height || row.clientHeight || 0));
  }

  const maxScroll = Math.max(0, (output.scrollHeight || 0) - (output.clientHeight || 0));
  output.scrollTop = Math.max(0, Math.min(maxScroll, targetScrollTop));
}

export function createRuntimeConversation({ host, onNotice = () => {}, onTitle = () => {}, models = null, display = null, channel = null, subagentOpener = null, hydrate = null, onResume = null, onRestart = null, fallback = null, onChooseProject = null, onModelSettings = null, onAgentWorkspace = null, agentRoutes, agentMentions, onBrowserExpand = null, onCompactionSummaries = null, batchToolUpdates = false, navigationPending = () => false }) {
  // An embedded restricted child shares rendering, never the ordinary runtime
  // action transport. Its channel owns explicit send/stop authorization.
  // Restricted children never arm model failover: their execution profile owns
  // a fixed task selection, and failover must never rewrite it.
  if (channel) { models = null; fallback = null; onCompactionSummaries = null; }
  const channelCurrent = () => !channel || channel.isCurrent() === true;
  const channelState = () => channel?.getState() || {};
  const scrollTops = new Map();       // conversationId -> display bookmark (ID + offset)
  const views = new Map();            // conversationId -> 该会话自己的纯 UI 态
  const modelOwners = new Map();
  /* thinking / usage 的只读投影。**本视图自己建一份**（和 scrollTops/views 一样是按
   * 会话的视图态），这样每个实例独立 dispose，测试之间也不共享残留记录。 */
  const projection = display || createRuntimeDisplay();
  const ownsProjection = !display;
  let id = null, alive = true, active = false, focusEpoch = 0, languageRevision = 0, approvalKey = '', forceApprovalRebuild = false, renderedId = null, renderedHistory = null, renderedLocatorKey = null;
  const approvalDrafts = new WeakMap();

  function viewOf(conversationId) {
    let view = views.get(conversationId);
    if (!view) {
      view = { ...EMPTY, get pendingStop() { return !channel && runtimeStopPending(store.get(conversationId)); }, timeline: EMPTY_TIMELINE_VIEW(), attachments: [], attachmentRevision: 0 };
      views.set(conversationId, view);
    }
    return view;
  }
  /* 当前会话的视图态；没有选中会话时给一个不会被写回的占位对象。 */
  const current = () => (id ? viewOf(id) : EMPTY);

  const root = el('div', 'runtime-conversation');
  root.dataset.conversationId = '';
  if (channel) root.dataset.channel = 'subagent';
  host.append(root);
  // Settings and Planner retain the session scope while hiding its host.
  // Keep reducing events there, but don't treat it as a visible conversation.
  const presented = () => alive && active && !host.hidden && !root.hidden && root.isConnected;
  /* store 一变就重画。本模块只**订阅**、不自己 apply —— 各视图各自 apply 会把
   * eventSequence 游标吃两遍，第二个视图就再也看不到那一帧。 */
  const historyStamp = record => JSON.stringify([record?.owner, record?.item?.lifecycle, record?.item?.revision,
    record?.item?.nativeSessionId, record?.item?.workspace, record?.item?.execution?.branchEpoch, record?.cursor]);
  const observeHistory = record => runtimeObservation(record, store.backendEpoch());
  const historyPages = !channel && createHistoryPages({ store, getTransport: getRuntimeTransport,
    selected: () => presented() ? current() : null, visit: () => focusEpoch, redraw: () => draw(),
    retire(view, branchChanged) {
      cancelHistoryRead(view);
      view.history = view.historyPosition = view.nativeHistory = null;
      view.autoHistoryRecord = null;
      view.notice = branchChanged ? '历史分支已变化，已返回当前会话。' : '会话历史身份已变化，请重新搜索。';
    } });
  // Ordinary streaming and focus updates may advance the cursor or revision
  // during an explicit read. Owner and branch changes invalidate that request.
  const pageScope = record => JSON.stringify([record?.owner, record?.item?.lifecycle,
    record?.item?.nativeSessionId, record?.item?.workspace, record?.item?.execution?.branchEpoch, record?.branchEpoch]);
  // Focusing a live search hit publishes a revision even when the message
  // stream did not move. Only the focus/attention acknowledgement is cosmetic.
  function searchCut(record) {
    if (!record?.owner || record.item.activity !== 'idle') return null;
    const { revision, focused, attention, outcome, execution, ...content } = record.item;
    // The registry samples observedAt anew on every summary, including focus.
    const { observedAt, ...binding } = execution || {};
    return JSON.stringify([record.owner, record.cursor, content, binding]);
  }
  function invalidateHistory() {
    for (const [target, view] of views) {
      if (!view.history && !view.pendingHistory) continue;
      const record = store.get(target);
      if (!channel && view.history?.page && !view.pendingHistory) {
        historyPages.sync(view, record);
        continue;
      }
      if (!channel && view.pendingHistory && view.readOrigin) {
        const change = observationChange(view.readOrigin, observeHistory(record));
        if (change === 'branch' || change === 'handoff' || view.readOrigin.transport !== getRuntimeTransport().epoch) {
          cancelHistoryRead(view);
          if (view.history?.page) historyPages.sync(view, record);
          if (view.autoHistoryOrdinary) view.autoHistoryRecord = view.autoHistoryAttemptRecord = null;
          continue;
        }
        // A dormant read may span the initial binding, never a second owner.
        if (change === 'starting') Object.assign(view.readOrigin, observeHistory(record));
      }
      if (record === view.historyRecord && historyStamp(record) === view.historyStamp) continue;
      if (record === view.historyRecord && view.earlierScope === pageScope(record)
        && (view.pendingHistory || view.history?.returnToLive) && matchesLocator(record?.item, view.historyLocator)) {
        view.historyStamp = historyStamp(record);
        continue;
      }
      if (record === view.historyRecord && view.searchCut && record.item.focused !== view.historyFocused
        && searchCut(record) === view.searchCut) {
        view.historyFocused = record.item.focused;
        view.historyStamp = historyStamp(record);
        continue;
      }
      if (!channel && view.pendingHistory && view.autoHistoryOrdinary && view.historyLocator
        && matchesLocator(record?.item, view.historyLocator) && (!record?.owner || record.needsNativeHistory)) continue;
      if (!channel && view.history && view.history === view.nativeHistory?.payload
        && nativeHistoryFor(record, view) && (record.owner || record === view.nativeHistory.record)) {
        if (record.owner && !record.needsNativeHistory) {
          if (view.history.match) view.pendingLiveLocate = view.history.match;
          view.history = null;
        }
        continue;
      }
      // Child history is an explicit read-only snapshot, not an alternate
      // reducer. Live frames switch back only when a real live timeline exists.
      if (channel && matchesLocator(record?.item, view.historyLocator)) {
        if (record?.owner && record.cursor > 0 && record.timeline?.length) {
          view.history = null; view.pendingHistory = false; view.historyToken++;
        }
        continue;
      }
      if (view.historyLocator && !matchesLocator(record?.item, view.historyLocator)) {
        view.notice = '会话历史身份已变化，请重新搜索。';
        view.childHistoryBase = null;
      }
      view.history = null; view.historyPosition = null; view.nativeHistory = null;
      cancelHistoryRead(view);
    }
  }
  let paintFrame = 0, pendingTail = null;
  function cancelPendingPaint() {
    if (paintFrame) window.cancelAnimationFrame(paintFrame);
    paintFrame = 0;
    pendingTail = null;
  }

  // Only the paint is deferred. Receipt, authorization, cursor and all reducer
  // transitions have already run. A structural update dominates a tail patch.
  function schedulePaint(tail = null) {
    if (paintFrame) {
      if (pendingTail !== tail) pendingTail = null;
      return;
    }
    const epoch = focusEpoch;
    pendingTail = tail;
    paintFrame = window.requestAnimationFrame(() => {
      const type = pendingTail;
      pendingTail = null;
      paintFrame = 0;
      if (presented() && epoch === focusEpoch && !(type && updateStreamingTail(type))) draw();
    });
  }
  // Follow the server-admitted prompt, not the selected view or the most
  // recent HTTP call. Steers belong to that run; they do not start a new one.
  const submittedRuns = new WeakMap();
  function submittedRun(record) {
    const run = submittedRuns.get(record);
    return run && same(run.owner, record.owner) && same(record.owner, run.owner) ? run : null;
  }
  function terminalPromptId(event) {
    const resultId = event.generationResult?.requestId;
    if (resultId && event.generationRequestId && event.generationRequestId !== resultId) return null;
    return resultId ?? event.generationRequestId;
  }
  // Presentation only: the live cue can outlast the HTTP lease, never the
  // selected conversation, its owner, or its backend/branch generation.
  let spokenRun = null;
  function speakSendStatus(text = '') {
    if (sendAnnouncement && sendAnnouncement.data !== text) sendAnnouncement.data = text;
  }
  function resetSpokenRun() {
    spokenRun = null;
    speakSendStatus();
  }
  function spokenRunCurrent(run) {
    const record = store.get(run.target);
    return presented() && id === run.target
      && store.backendEpoch() === run.epoch && (!run.owner || same(run.owner, record?.owner)
        && same(record?.owner, run.owner) && record.branchEpoch === run.branch);
  }
  function spokenFallback(run) {
    const snapshot = fallback?.snapshot?.(run.target);
    return snapshot?.generation === run.originalRequestId ? snapshot : null;
  }
  function completeSpokenRun(run, failure) {
    run.done = true;
    run.pendingFailure = null;
    speakSendStatus(failure && failure.class !== 'user_cancelled' ? generationFailureText(failure) : '');
  }
  function announceRuntimeEvent(frame) {
    const run = spokenRun;
    if (!run?.requestId || run.done || frame.owner?.conversationId !== run.target || !spokenRunCurrent(run)) return;
    const view = views.get(run.target), event = frame.event;
    if (view?.pendingHistory || isBlockingHistory(view) || !same(run.owner, frame.owner) || !same(frame.owner, run.owner)) return;
    if (run.pendingFailure && event.type === 'execution_submission' && event.command === 'prompt'
      && event.fallbackOf === run.requestId && typeof event.id === 'string' && event.id !== run.requestId
      && spokenFallback(run)?.active) {
      // Only the backend's admitted prompt links the replacement attempt.
      run.requestId = event.id;
      run.assistantFailed = false;
      run.pendingFailure = null;
      return;
    }
    if (run.pendingFailure) return; // A repeated receipt cannot replace the attempt already owned by fallback.
    const result = event.generationResult;
    const preflight = event.type === 'response' && event.command === 'prompt' && event.success === false
      && event.id === result?.requestId;
    const terminal = event.type === 'agent_settled';
    // Steering can revoke the generation ID. Retire the live announcement
    // without claiming a result for the original prompt or clearing its draft.
    if (run.started && event.type === 'execution_submission' && ['steer', 'follow_up'].includes(event.command)) run.steered = true;
    if (terminal && run.steered && !event.generationRequestId && !result?.requestId) {
      resetSpokenRun();
      return;
    }
    const requestId = terminal || preflight ? terminalPromptId(event) : event.generationRequestId;
    if (requestId !== run.requestId) return;
    if (event.type === 'agent_start' || event.type === 'message_start' && event.message?.role === 'user') {
      run.started = true;
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      // A native retry can supersede an intermediate error. Wait for terminal.
      run.assistantFailed = event.message.stopReason === 'error';
    } else if (preflight || terminal) {
      const failed = event.aborted !== true && (result?.outcome === 'failed'
        || terminal && (!result || result.outcome === 'unknown') && run.assistantFailed);
      const failure = failed ? { ...safeFallbackFailure(result?.failure), preflight } : null;
      // A model can fail while an authorized fallback is still deciding.
      // Defer just this eligible outcome, not arbitrary or ambiguous errors.
      if (failure?.retryable && result?.hasVisibleOutput === false && spokenFallback(run)?.active) {
        run.pendingFailure ||= failure;
      } else {
        completeSpokenRun(run, failure);
      }
    }
  }
  function announceWorking(record, view) {
    const run = spokenRun;
    if (!run || run.done || !spokenRunCurrent(run)) return;
    if (run.pendingFailure) {
      const phase = spokenFallback(run)?.phase;
      if (phase === 'stopped' || phase === 'exhausted') completeSpokenRun(run, run.pendingFailure);
      else if (!phase || phase === 'cancelled' || phase === 'completed') completeSpokenRun(run, null);
      return;
    }
    // The running snapshot may trail a tagged start and replace the old error.
    if (run.started && !run.working && waitingForOutput(record, view)) {
      run.working = true;
      speakSendStatus(uiText('正在处理…', 'Working…'));
    }
  }
  // An abort may lose generation attribution after steering. Bind the
  // bridge handshake before agent_settled clears the store's active input.
  const stoppingInputs = new WeakMap();
  function trackStop(record, frame) {
    const { event, eventSequence } = frame;
    const prior = stoppingInputs.get(record);
    if (!prior && event.type !== 'stop_state') return;
    // Pi also acknowledges clear_queue and abort on graceful exit. Only a
    // live interactive Stop may retire this window's unsent copies.
    if (event.type === 'stop_state' && (event.stopOrigin !== 'user' || event._replay)) {
      stoppingInputs.delete(record);
      queue.interrupt(record.item.conversationId);
      return;
    }
    const matches = prior && prior.branch === record.branchEpoch && prior.sequence + 1 === eventSequence
      && same(prior.owner, record.owner) && same(record.owner, prior.owner);
    if (event.type === 'stop_state' && event.state === 'stopping' && event.pending === true) {
      const ids = queue.interrupt(record.item.conversationId, record);
      if (matches && prior.turn === record.activeTurnInput) ids.push(...prior.ids);
      stoppingInputs.set(record, { owner: record.owner, branch: record.branchEpoch, sequence: eventSequence,
        request: record.activePromptId, turn: record.activeTurnInput, ids, started: true });
      return;
    }
    if (!prior) return;
    if (!matches || ['execution_branch', 'bridge_status'].includes(event.type)
      // The stop barrier rejects every new prompt/steer. An anonymous
      // agent_start during that barrier can therefore only be the same run
      // continuing after Pi dropped generation attribution.
      || event.type === 'agent_start' && event.generationRequestId
        && event.generationRequestId !== prior.request
      || event.type === 'execution_submission' && event.command === 'prompt') {
      stoppingInputs.delete(record);
      return;
    }
    prior.sequence = eventSequence;
    if (event.type !== 'stop_state') return;
    stoppingInputs.delete(record);
    if (!prior.started || event.state !== 'stopped' || event.pending !== false) return;
    const cleared = event.queue === 'cleared';
    for (const row of prior.ids) {
      if (!row.sending || cleared) settlePendingRun(record, row.id);
    }
    if (!prior.request) return;
    // Prompt and accepted steers share one journal entry. Keep that entry
    // if Pi could not confirm clearance of its own queue.
    const settled = settlePendingRun(record, prior.request, { promptOnly: !cleared });
    if (!settled) interruptPendingRun(record, prior.request);
    settleRuntimeSubmission(record.item.conversationId, prior.request, !settled, { promptOnly: !cleared });
  }
  // A manual send can lose HTTP before its native response or settlement.
  // Retain a single source association per view. Never infer it from an echo.
  function trackRecoveryAttempt(record, event) {
    if (event._replay) return;
    const view = views.get(record.item.conversationId);
    if (['stop_state', 'execution_stop', 'execution_branch', 'bridge_status'].includes(event.type)) {
      clearRecoveredDelivery(record);
      if (view) view.recoveryAttempt = null;
      return;
    }
    let attempt = view?.recoveryAttempt;
    if (!attempt && view && (event.type === 'response' && event.command === 'prompt' || event.type === 'agent_settled')) {
      const request = event.type === 'response' ? event.id : terminalPromptId(event);
      const entry = readRecoveredDelivery(record, store.backendInstance(), request);
      if (entry) {
        attempt = view.recoveryAttempt = { entry, request, owner: record.owner, record,
          branch: record.branchEpoch, epoch: store.backendEpoch() };
      }
    }
    if (!attempt) return;
    if (attempt.record !== record || attempt.branch !== record.branchEpoch || attempt.epoch !== store.backendEpoch()
      || !same(attempt.owner, record.owner) || !same(record.owner, attempt.owner)) {
      clearRecoveredDelivery(record, attempt.request);
      view.recoveryAttempt = null;
      return;
    }
    const id = attempt.request;
    if (event.type === 'response' && event.command === 'prompt' && event.id === id && event.success === false) {
      clearRecoveredDelivery(record, id);
      view.recoveryAttempt = null;
      return;
    }
    if (event.type === 'agent_settled' && terminalPromptId(event) === id) {
      view.recoveryAttempt = null;
      clearRecoveredDelivery(record, id);
      if (event.aborted || event.generationResult?.outcome !== 'success') return;
    } else if (event.type === 'response' && event.command === 'prompt' && event.id === id
      && event.success === true && ['started', 'queued', 'handled'].includes(event.data?.disposition)) {
      // Transfer on the native receipt, whether it precedes HTTP or arrives
      // after reload. A failed generation can also precede the HTTP reply.
      if (!currentSavedEntry(record, attempt.entry)) { view.recoveryAttempt = null; return; }
      if (event.data.disposition !== 'handled' && !markPendingRun(record, attempt.entry.text, id)) return;
      view.recoveryAttempt = null;
      clearRecoveredDelivery(record, id);
    } else return;
    if (view.unconfirmedPromptId === id && view.notice === '发送未获确认，草稿已保留。') view.notice = '';
    attempt.confirmed = true;
    // A restored editor can outlive a lost HTTP reply. Clear only the
    // submitted projection, never a later edit (even with identical text).
    if (attempt.editor && view.restoredInput === attempt.editor) {
      attempt.cleared = clearSubmittedDraft(record.item.conversationId, attempt.owner,
        attempt.locator, attempt.entry.text, attempt.editor.revision, true);
    }
    retireSavedEntry(record, attempt.entry, view);
  }
  function trackSubmittedRun(record, event) {
    if (!['execution_submission', 'agent_start', 'agent_settled'].includes(event.type)) return;
    const run = submittedRun(record);
    if (event.type === 'execution_submission' && event.command === 'prompt') {
      // Only a server-admitted retry links a failed request to its successor.
      // Keep the old recovery copy until that exact chain succeeds.
      const previous = event.fallbackOf && event.fallbackOf === run?.id
        ? [...(run.previous || []), run.id] : [];
      submittedRuns.set(record, { owner: record.owner, id: event.id, started: false, previous });
    } else if (event.type === 'agent_start' && event.generationRequestId) {
      const id = event.generationRequestId;
      if (run?.id && !run.started && run.id !== id) return;
      submittedRuns.set(record, { owner: record.owner, id, started: true, previous: run?.id === id ? run.previous : [] });
    } else if (event.type === 'agent_settled') {
      // Steering and abort can revoke generation attribution. Even a known
      // start cannot prove an anonymous terminal; keep its read-only copy.
      const id = terminalPromptId(event);
      if (!id) return;
      const abnormal = event.aborted === true || event.generationResult && event.generationResult.outcome !== 'success';
      if (abnormal) interruptPendingRun(record, id);
      else {
        settlePendingRun(record, id);
        if (event.generationResult?.requestId === id) {
          if (run?.id === id) for (const previous of run.previous || []) settlePendingRun(record, previous);
        }
      }
      const retryable = abnormal && !event.aborted && event.generationResult?.hasVisibleOutput === false
        && safeFallbackFailure(event.generationResult.failure).retryable;
      if (run?.id === id && !retryable) submittedRuns.delete(record);
      settleRuntimeSubmission(record.item.conversationId, id, abnormal);
    }
  }
  let promptSuggestion = null, extensionUi = null, taskCheckpoints = null;
  const unsubscribe = onRuntimeChange(frame => {
    if (!alive) return;
    promptSuggestion?.listen(frame);
    taskCheckpoints?.observe(frame);
    if (frame?.type === 'runtime_transport') extensionUi?.refresh();
    if (extensionUi && frame?.type === 'runtime_event' && frame.event.method === 'set_editor_text'
      && frame.owner.conversationId === id && presented()) {
      const state = store.get(id)?.extensionUi;
      if (state?.editorSequence === frame.eventSequence) {
        extensionUi.refresh();
        extensionUi.offer(frame.event, state.editorRevision);
      }
    }
    if (!channel && frame?.type === 'runtime_event' && ['execution_branch',
      'execution_stop', 'bridge_status'].includes(frame.event?.type)) {
      queue.interrupt(frame.owner.conversationId);
    }
    if (!channel && frame?.type === 'runtime_transport') {
      const transport = getRuntimeTransport();
      if (!transport.online || transport.recovering) {
        queue.interrupt();
        resetSpokenRun();
        for (const candidate of views.values()) {
          candidate.autoResumeController?.abort();
          candidate.cancelReady?.();
        }
      }
    }
    if (spokenRun && !spokenRunCurrent(spokenRun)) resetSpokenRun();
    if (!channel && frame?.type === 'runtime_event') {
      const source = store.get(frame.owner?.conversationId);
      if (['project', 'worktree'].includes(source?.item.kind) && same(frame.owner, source.owner) && same(source.owner, frame.owner)) {
        if (frame.event.type === 'execution_submission' && frame.event.command === 'prompt') {
          const view = views.get(source.item.conversationId);
          if (view) view.exitAttempted = false;
        }
        trackStop(source, frame);
        queue.observe(source, frame);
        trackRecoveryAttempt(source, frame.event);
        trackSubmittedRun(source, frame.event);
        const view = views.get(source.item.conversationId);
        const queued = view?.queuedInput;
        // A zero snapshot drains only rows already present when it arrived.
        // A later Pi receipt may precede the next queue_update on SSE.
        if (queued && frame.event.type === 'queue_update' && source.queueCount === 0) view.queuedInput = null;
        if (queued && frame.event.type === 'message_start' && frame.event.message?.role === 'user'
          && queued.input === source.activeTurnInput && queued.sentFrom < source.userIndexSeq) {
          // Timeline rows are bounded to 16 KiB. Compare the full event and
          // never use a truncated prefix or suffix as an identity witness.
          // Pi drains steering before follow-up. Preserve FIFO within each
          // queue and consume only one full echo, even for identical inputs.
          const echo = contentText(frame.event.message.content);
          const heads = ['steer', 'follow_up'].map(type => queued.rows.find(row => row.type === type));
          const matched = heads.find(row => row && row.message === echo);
          const rows = matched ? queued.rows.filter(row => row !== matched) : queued.rows;
          if (matched && view.submission?.steerIndex === queued.sentFrom
            && source.userIndexSeq === queued.sentFrom + 1) view.submission.steerIndex = source.userIndexSeq;
          view.queuedInput = rows.length ? { ...queued, rows, sentFrom: source.userIndexSeq } : null;
        }
      }
      const delta = frame.event?.type === 'message_update' && frame.event.assistantMessageEvent;
      if (delta?.type === 'text_delta' || delta?.type === 'thinking_delta') {
        if (!presented() || frame.owner?.conversationId !== id) return;
        // First visible token and changes of role/type take the structural path.
        const stream = current().timeline?.stream;
        if (batchToolUpdates && stream && stream.tail === source?.assistant?.tail
          && stream.tail.kind === (delta.type === 'text_delta' ? 'assistant' : 'thinking')
          && stream.thinking === source.thinkingActive) return schedulePaint(delta.type);
        if (!paintFrame && updateStreamingTail(delta.type)) return;
      }
    }
    invalidateHistory();
    if (!channel && frame?.type !== 'runtime_event') {
      if (frame?.type === 'runtime_state') queue.observe(store.get(frame.owner.conversationId), frame);
      for (const [target, view] of views) {
        reconcileTextDraftKey(target, view);
        if (view.restoreFlight && !restoreOwnerIsCurrent(target, view.restoreFlight)) cancelAttachmentRestore(view);
        if (view.submission && !view.submission.current()) {
          const stale = view.submission;
          view.submitController?.abort();
          finishSubmission(view, stale);
          stale.release();
        }
        const latest = store.get(target);
        if (frame?.type === 'runtime_closed' && frame.conversationId === target && runnerExited(latest)) {
          // A failed bind is not another running session to restart. Permit
          // one replacement per run even if it reaches ready then dies idle.
          // The bound generation can exit before its launch HTTP reply.
          // Retire that wait so its finally rechecks the current exit once.
          if (view.autoResumeSawBoundReady) {
            view.autoResumeController?.abort();
            view.cancelReady?.();
          }
          if (!frame.owner?.sessionId || view.exitAttempted) view.resumeFailure = 'runtime_unavailable';
        }
        if (view.autoResuming && latest?.owner?.sessionId && latest.item.lifecycle === 'ready') {
          view.autoResumeSawBoundReady = true;
        }
        if (latest?.owner && latest.item.lifecycle === 'ready' && latest.item.hasHistory && !latest.needsNativeHistory
          && view.autoHistoryOrdinary && HISTORY_READ_NOTICES.includes(view.notice)) view.notice = '';
        if (latest?.owner && latest.item.lifecycle === 'ready' && view.resumeFailure) {
          view.resumeFailure = '';
        }
      }
    }
    if (!channel && frame?.type === 'runtime_event') {
      // The transport receipt may trail the entire run. Retire the local cue
      // on real progress or settlement even while this session is off screen.
      const event = frame.event;
      const lease = views.get(frame.owner?.conversationId)?.submission;
      // No event can belong to an unsent lease. A stop_state or an older
      // terminal on the same owner does not identify the newly sent prompt.
      if (lease?.promptId && lease.current()) {
        const requestId = event?.type === 'response' && event.command === 'prompt' && event.success === false
          ? event.id : event?.type === 'agent_settled' ? terminalPromptId(event)
            : event?.type === 'agent_start' || event?.type === 'message_start' ? event.generationRequestId : null;
        if (requestId === lease.promptId) lease.launchEpoch = null;
      }
      if (frame.owner?.conversationId !== id) return;
      if (!frame._replay && frame.event?.type === 'agent_settled') subagentTasks?.allowInventory();
      announceRuntimeEvent(frame);
    }
    if (!channel && !active) return;
    // The store has already applied every event in order. Paint a burst of
    // parallel tool rows together, but never defer approvals or settlement.
    const event = frame?.event;
    if (batchToolUpdates && !channel && frame?.type === 'runtime_event' && (event?.type?.startsWith('tool_execution_')
      || event?.assistantMessageEvent?.type?.startsWith('toolcall_') || event?.message?.role === 'toolResult')) {
      return schedulePaint();
    }
    ensureModels(); draw();
    if (active && !channel) loadOrdinaryHistory();
    if (!channel && active && id && (frame?.type === 'runtime_transport' && !frame.readOnly
      || frame?.type === 'runtime_closed' && frame.conversationId === id && runnerExited(store.get(id)) && !current().resumeFailure)) {
      void autoResumeOrdinarySession(id);
    }
  });
  const offSubmission = onRuntimeSubmissionChange(target => {
    if (alive && active && !channel && target === id) {
      if (runtimeSubmissionPending(target)) flushCurrentDraft(target);
      draw();
    }
  });
  const unsubscribeLanguage = onUiLanguageChange(() => {
    if (!alive) return;
    languageRevision++;
    renderedHistory = null;
    approvalKey = ''; forceApprovalRebuild = true;
    updateComposerLanguage();
    draw();
  });
  /* 标题就地更新（AI 自动标题 / 手动生成）：store 里已经 patch 过，但
   * patchRuntimeTitle 刻意不广播（见 runtime-state.js），所以这里只改标题
   * 文本与顶部标题 —— 不触发整块 draw，更不动滚动位置、草稿和审批状态。 */
  const onTitleEvent = (e) => {
    const detail = e && e.detail;
    if (!alive || !detail || detail.conversationId !== id) return;
    const item = store.get(id)?.item;
    const next = runtimeDisplayTitle(item, item?.title || detail.title, uiText('未命名会话', 'Untitled session'));
    if (typeof next !== 'string' || !next || next === title.textContent) return;
    title.textContent = next;
    title.title = next;
    if (active) publishTitle(next, store.get(id)?.item);
  };
  document.addEventListener('pi-gui:runtime-title', onTitleEvent);
  function publishTitle(text, item) {
    onTitle(text, item?.workspace?.cwd || '', item?.kind === 'worktree' ? item.workspace : null);
  }
  function isBlockingHistory(view) {
    return Boolean(view?.history && (channel || view.history.page || view.history !== view.nativeHistory?.payload));
  }
  function ensureModels(target = id, revisit = false) {
    if (!target || !models) return;
    if (target === id && !active) return;
    const record = store.get(target);
    const view = views.get(target);
    if (!record?.owner && record?.item.provisional === true && record.item.lifecycle === 'dormant') {
      void models.prepareDraft?.(target);
      return;
    }
    if (isBlockingHistory(view) || record?.item.lifecycle !== 'ready' || !record.owner?.sessionId) return;
    const key = JSON.stringify(record.owner);
    if (modelOwners.get(target) === key && !(revisit && models.get(target)?.readStatus === 'stale')) return;
    const transport = getRuntimeTransport();
    if (!transport.online || transport.recovering) return;
    modelOwners.set(target, key);
    void models.refresh(target);
  }
  const head = channel ? el('div', 'rtc-head') : null;
  const title = el('div', 'rtc-title');
  title.setAttribute('role', 'heading'); title.setAttribute('aria-level', '2');
  const state = el('div', 'rtc-state');
  state.setAttribute('role', 'status');
  const stateText = document.createTextNode('');
  state.append(stateText);
  const controls = channel ? el('div', 'rtc-controls') : null;
  if (channel) { head.append(title, state, controls); root.append(head); }
  const working = el('div', 'rtc-working');
  working.setAttribute('aria-live', 'off'); // The mounted composer region is this cue's only live source.
  const modelRow = el('div', 'rtc-models'); modelRow.hidden = !models;
  // Keep non-focusable native mirrors for diagnostics; the shared chip is the
  // only visible control. Neither mirror owns another copy of model state.
  const modelSelect = el('select'); modelSelect.setAttribute('aria-label', '当前会话模型');
  const thinkingSelect = el('select'); thinkingSelect.setAttribute('aria-label', '当前会话推理强度');
  for (const select of [modelSelect, thinkingSelect]) {
    select.hidden = true; select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
  }
  const modelNotice = el('span', 'rtc-model-notice'); modelNotice.setAttribute('role', 'status');
  modelSelect.onchange = () => {
    const target = id, choice = modelSelect.value;
    if (!active || modelSelect.disabled || !choice) return;
    draw(); void models?.setModel(target, JSON.parse(choice));
  };
  thinkingSelect.onchange = () => {
    const target = id, level = thinkingSelect.value;
    if (!active || thinkingSelect.disabled || !level) return;
    draw(); void models?.setThinking(target, level);
  };
  const pickerScope = () => {
    const record = store.get(id);
    return JSON.stringify([active, id, focusEpoch, record?.owner, record?.branchEpoch]);
  };
  function canConfigureModels(record, view) {
    return Boolean(alive && active && models && !view?.pending && !isBlockingHistory(view)
      && (record?.owner && record.item.lifecycle === 'ready' || !record?.owner && record?.item.provisional === true && record.item.lifecycle === 'dormant'));
  }
  const modelPicker = createRuntimeModelPicker({
    scope: pickerScope,
    agentRoutes: channel ? undefined : agentRoutes,
    getState: () => {
      const record = store.get(id), data = models?.get(id), view = views.get(id);
      const options = [...(data?.models || [])];
      if (data?.model && !options.some(model => (model.providerId || model.provider) === data.model.providerId
        && (model.modelId || model.id) === data.model.modelId)) options.unshift(data.model);
      return { models: options, current: data?.model || null, levels: data?.levels || [],
        primary: !channel && primaryAgentRouting()?.snapshot(id, true)?.selection || null,
        currentLevel: data?.thinkingLevel || null, readStatus: data?.readStatus || 'success', pending: Boolean(data?.pending),
        preview: data?.preview === true, preparing: data?.preparing === true, catalogValid: data?.catalogValid === true,
        available: canConfigureModels(record, view) };
    },
    onSelect: choice => {
      const target = id, router = !channel && primaryAgentRouting();
      return router ? router.switchProject(target, () => models?.setModel(target, choice)) : models?.setModel(target, choice);
    },
    onSelectThinking: level => models?.setThinking(id, level),
    onOpen: () => {
      const data = models?.get(id);
      if (data?.preview) void models?.prepareDraft?.(id);
      else if (!data?.pending && (data?.catalogValid === false || !data?.models?.length || data?.readStatus && data.readStatus !== 'success')) void models?.refresh(id);
    },
    onOpenSettings: () => { models?.invalidate?.(); onModelSettings?.(); },
  });
  modelRow.append(modelSelect, thinkingSelect, modelPicker.button); root.append(modelRow);

  const notice = el('p', 'rtc-notice'); notice.setAttribute('role', 'status');
  const workspaceChanged = code => ['stale_workspace', 'unknown_workspace', 'unknown_project'].includes(code);
  const needsProject = code => code === 'workspace_unavailable' || workspaceChanged(code);
  const restartGuard = el('button', 'btn ghost tiny rtc-restart-guard');
  restartGuard.type = 'button';
  restartGuard.hidden = true;
  function canRestartGuard(record, view) {
    const fault = view.guardFault;
    return onRestart && fault && view.notice === fault.notice && same(fault.owner, record?.owner)
      && record.item.lifecycle === 'ready' && record.item.activity === 'idle' && !record.approvals.length
      && !isRuntimeCompacting(record) && !view.pending && !view.pendingStop && !view.history
      && !runtimeSubmissionPending(id) && !runtimeLifecyclePending(id);
  }
  restartGuard.onclick = async () => {
    const target = id, view = current(), fault = view.guardFault;
    if (!presented() || restartGuard.hidden || !channelCurrent() || !canRestartGuard(store.get(target), view)) return;
    restartGuard.disabled = true;
    try {
      const result = await onRestart({ id: target, owner: fault.owner });
      if (result?.ok && view.guardFault === fault) {
        view.guardFault = null;
        if (view.notice === fault.notice) view.notice = '';
      }
    } finally {
      restartGuard.disabled = false;
      if (alive && id === target) draw();
    }
  };
  const retryResume = channel ? null : el('button', 'btn ghost tiny rtc-retry-resume', '重试');
  if (retryResume) {
    retryResume.type = 'button';
    retryResume.hidden = true;
    retryResume.onclick = () => {
      if (!alive || !active || !id) return;
      const failure = current().resumeFailure;
      if (needsProject(failure) && onChooseProject) {
        // A replacement folder may have the same path. Explicit selection opens
        // a project draft under freshly verified identity, never rebinds history.
        onChooseProject(retryResume, failure === 'workspace_unavailable' ? store.get(id)?.item.workspace?.cwd : undefined);
      } else void autoResumeOrdinarySession(id, { force: true });
    };
  }
  /* 历史搜索定位的独立状态行：与读取/身份错误分开，避免一次定位失败
   * 覆盖掉真正的错误，也避免把「历史已打开」误当成「目标已定位」。 */
  const locateNotice = el('p', 'rtc-notice rtc-history-locate');
  locateNotice.setAttribute('role', 'status');
  if (channel) root.append(notice, locateNotice);
  /* 类名**故意与 modal 的 `.runtime-output` 不同**：官方 modal 用的是全局选择器
   * （测试也这么取），中央再挂一个同名元素会让 `document.querySelector('.runtime-output')`
   * 命中中央那个（它在 DOM 里更靠前），看起来像「modal 的输出不更新」。
   *
   * 执行过程（用户任务 → 计划 → 思考 → 工具 → 正文）全部进入**同一个**
   * `.rtc-output` 滚动容器，按 store/历史投影的真实 block 顺序渲染。没有
   * 任何「按类别摆位置」的 DOM 重排。 */
  const output = el('div', 'rtc-output');
  output.tabIndex = 0;
  output.setAttribute('aria-label', '当前会话输出');
  /* role=log 表示「持续追加的会话记录」；但这里**不**开 aria-live：
   * Runtime 时间线每个流式 delta 都会重建正文节点，若让容器播报 additions，
   * 读屏会被整段消息反复打断。状态变化继续由局部 role=status/alert 承担。 */
  output.setAttribute('role', 'log');
  output.setAttribute('aria-live', 'off');
  output.setAttribute('aria-relevant', 'additions');
  output.setAttribute('aria-atomic', 'false');
  root.append(output);

  const renderRecoveryRecord = createRecoveryCards(output, actOnRecovery);
  const rail = channel ? null : el('nav', 'convo-nav rtc-convo-nav');
  if (rail) { rail.setAttribute('aria-label', '会话内提问导航'); output.before(rail); }
  const conversationNav = rail ? createConversationNav({ scroller: () => output, rail: () => rail, content: () => output,
    selector: '.rtc-history-message[data-role="user"]', observeMutations: true,
    getUserIndex: node => node.dataset.historyUserIndex,
    reveal: node => {
      const { timeline } = current();
      for (const execution of timeline?.execution.values() || []) {
        if (execution.node.contains(node)) { execution.reveal(node); break; }
      }
      timeline?.flow?.reveal(node);
    } }) : null;
  conversationNav?.initConversationNav();
  const messageImages = createMessageImagePreviews({ scroller: output });
  const subagentTasks = channel ? null : createSubagentTasks({ getHost: () => output,
    ...(subagentOpener ? { openHistory: subagentOpener } : {}) });
  const browserPreview = createBrowserLivePreview({ getHost: () => output, onExpand: onBrowserExpand });
  const followsOutput = () => !releasedFollow(output) && shouldFollow(output);
  const captureOutput = () => captureReadingPosition(output, output,
    { isPinned: output.clientHeight > 0 && followsOutput() });
  const restoreOutput = bookmark => {
    setFollowReleased(output, bookmark?.isPinned === false);
    if (!bookmark) return false;
    // A hidden surface has no geometry yet. Keep its raw offset as a fallback
    // instead of declaring it pinned or clamping its bookmark to a false zero.
    if (!output.clientHeight && Number.isFinite(bookmark.scrollTop)) {
      output.scrollTop = bookmark.scrollTop;
      return true;
    }
    return restoreReadingPosition(output, output, bookmark);
  };
  const resetReadingIntent = bindReadingIntent(output, () => {
    if (id) current().returnToLiveIntent = false;
  });
  const readingLayout = observeReadingLayout(output, {
    active: () => presented() && Boolean(id) && renderedId === id,
    follows: () => !current().history && followsOutput(),
  });
  output.addEventListener('scroll', () => {
    if (id && active && renderedId === id && !current().history) scrollTops.set(id, captureOutput());
  }, { passive: true });

  /* 本轮用量：只显示 Pi 报过的数字（见 runtime-display.js）。刻意**不加** aria-live ——
   * 它每帧都在变，做成 live region 会不停打断读屏。
   * 外面这层只负责占位/显隐，摘要与明细由 message-meta.js 与 Classic 共用。 */

  const approvals = el('div', 'rtc-approvals'); root.append(approvals);
  let composing = false;
  const input = el('textarea'); input.rows = 3; input.maxLength = 256 * 1024; input.setAttribute('aria-label', '给当前会话的任务'); root.append(input);
  bindComposerPointerFocus(input);
  let inlineCommandMenu = null;
  const fileContext = () => {
    const record = id ? store.get(id) : null;
    const item = record?.item;
    const workspace = item?.workspace;
    const contextKey = JSON.stringify([store.backendEpoch(), id || '', item?.conversationId || '', item?.nativeSessionId || '',
      workspace?.projectId || '', workspace?.workspaceId || '', workspace?.workspaceEpoch || '',
      record?.owner?.backendInstance, record?.owner?.runtimeId, record?.owner?.runtimeGeneration, record?.owner?.sessionId]);
    return { conversationId: id || '', contextKey, workspace };
  };
  const getFileCandidates = async ({ query, signal, contextKey }) => {
    if (channel || !id || !String(query || '').trim()) return [];
    const captured = fileContext();
    if (!captured.conversationId || captured.contextKey !== contextKey) return [];
    const isCurrent = () => fileContext().contextKey === contextKey;
    try {
      const listed = await fetchFiles('', { conversationId: captured.conversationId, signal });
      if (signal?.aborted || !isCurrent()) return [];
      if (!listed?.ok || !listed.workspace) return { ok: false };
      const result = await searchWorkspaceFiles(query, captured.conversationId, {
        workspace: listed.workspace, generation: listed.workspace.generation, signal,
      });
      if (signal?.aborted || !isCurrent()) return [];
      if (!result?.ok) return { ok: false };
      return { ok: true, matches: (Array.isArray(result.matches) ? result.matches : []).map(file => ({
        path: file.path, title: file.path, hint: file.type === 'dir' ? uiText('目录', 'Directory') : uiText('文件', 'File'),
      })), truncated: result.truncated === true };
    } catch {
      return signal?.aborted || !isCurrent() ? [] : { ok: false };
    }
  };
  const channelCommands = ctx => {
    if (ctx?.canStop !== true) return [];
    return [{
      id: 'child.stop', title: uiText('停止子任务', 'Stop child task'), group: uiText('子会话', 'Child session'),
      keywords: 'stop abort 停止 中断', run: () => { void childAction('stop'); },
    }];
  };
  inlineCommandMenu = createInlineCommandMenu({
    input,
    injectStyles: false,
    getContext: () => {
      const context = fileContext();
      const transport = getRuntimeTransport();
      const canStop = channel ? alive && active && channelCurrent() && !current().pending
        && transport.online && !transport.recovering && channelState().canStop === true : null;
      const record = store.get(id);
      const stopKey = JSON.stringify([record?.compactionRevision, isRuntimeCompacting(record), runtimeCompactionId(record), record?.generationInputId]);
      return { ...context, stopKey, attachments: !!(id && current()?.attachments?.length),
        mentionDraftKey: JSON.stringify([id, context.workspace?.projectId, context.workspace?.workspaceId]),
        ...(channel ? { contextKey: JSON.stringify([context.contextKey, canStop]), canStop } : {}), mode: 'runtime' };
    },
    listCommands: channel ? channelCommands : allCommands,
    isKnownCommandToken: channel ? query => ['stop', 'compact', 'fork'].includes(query) : undefined,
    getFileCandidates,
    agentMentions: channel ? undefined : agentMentions,
    onError: () => toast('文件搜索失败，请重试。', 'error'),
  });
  inlineCommandMenu.attach();
  let inputWidth = 0;
  let inputLayoutFrame = 0;
  const layoutObserver = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(entries => {
    if (!alive) return;
    for (const { target, contentRect } of entries) {
      if (target === approvals) {
        // The jump button belongs to the composer, but must clear any approval
        // above it, including multi-line choices and the capped scroll area.
        root.style.setProperty('--rtc-approval-height', approvals.offsetHeight + 'px');
      } else if (target === output) {
        // A new approval, taller input or narrower window can consume the
        // viewport without adding a single pixel of content. Use the bookmark
        // from before layout, never the already enlarged distance to the end.
        if (active && id && renderedId === id && output.clientHeight && !current().history
          && scrollTops.get(id)?.isPinned && !releasedFollow(output) && !isScrollNavigationPending(output)) {
          output.scrollTop = output.scrollHeight;
        }
      } else if (active && contentRect.width > 0 && contentRect.width !== inputWidth) {
        inputWidth = contentRect.width;
        if (!inputLayoutFrame) inputLayoutFrame = window.requestAnimationFrame(() => {
          inputLayoutFrame = 0;
          if (alive && active) autoGrowTextarea(input);
        });
      }
    }
  }) : null;
  for (const target of [input, output, approvals]) layoutObserver?.observe(target);
  const draftNotice = el('div', 'rtc-draft-notice');
  draftNotice.setAttribute('role', 'status'); draftNotice.hidden = true;
  function updateDraftNotice() {
    // 是否超限只由当前可见的输入决定，不能依赖稳定 locator 或已翻译的提示文案。
    const message = input.value.length > DRAFT_MAX_CHARS
      ? runtimeNoticeText('草稿超过本地恢复上限，刷新前请复制完整文本。')
      : input.value && isMemoryOnlyDraft(textDraftKey(store.get(id)), input.value)
        ? runtimeNoticeText('草稿仅在本次窗口保留，刷新前请复制完整文本。') : '';
    if (draftNotice.textContent !== message) draftNotice.textContent = message;
    draftNotice.hidden = !message;
    if (!channel && id) syncFeedbackVisibility();
  }

  function reconcileTextDraftKey(target, view) {
    const record = store.get(target), latest = captureRuntimeTextDraft(record, store.backendEpoch());
    const previous = view.textDraftScope, nextKey = latest?.key || null;
    if (previous?.key && store.isDiscardedDraft(target)) {
      draftCoordinator.cancelFor(previous.key, view.textDraftRecord);
      clearRuntimeDraft(previous.key);
      clearAttachmentDraft(view.attachmentKey);
      discardDraftAttachments(view);
    }
    view.textDraftScope = latest;
    view.textDraftRecord = record;
    if (view.textDraftKey === nextKey) return;
    if (textDraftPromoted(previous, latest) && !pendingProjectDraftSend(record.item)) {
      // A newly created provisional session may already own the old shared
      // project slot. Save the new native draft, but do not consume that slot.
      if (target === id) draftCoordinator.cancelFor(previous.key, record);
      const text = record.draft || '';
      if (text && saveRuntimeDraft(nextKey, text).status === 'saved'
        && !store.values().some(other => other !== record && textDraftKey(other) === previous.key)) {
        clearRuntimeDraft(previous.key, text);
      }
    }
    view.textDraftKey = nextKey;
    view.draftRestored = false;
  }

  const draftCoordinator = createRuntimeDraftCoordinator({
    onStatus: key => {
      if (textDraftKey(store.get(id)) === key) updateDraftNotice();
    },
  });

  const offDraft = onRuntimeTextChange((record, source) => {
    const view = views.get(record.item.conversationId);
    if (view?.restoredInput?.record === record) view.restoredInput = null;
    if (view?.detachedRecoveryDraft?.record === record
      && record.draft !== view.detachedRecoveryDraft.text) view.detachedRecoveryDraft = null;
    if (!alive || !id || source === draftCoordinator || store.get(id) !== record) return;
    draftCoordinator.cancel();
    if (input.value !== record.draft) {
      input.value = record.draft;
      autoGrowTextarea(input);
    }
    updateDraftNotice();
  });

  function flushCurrentDraft(targetId = id) {
    if (!targetId) return;
    const r = store.get(targetId);
    if (!r) return;
    // Navigation is not an edit. A different window may have written this
    // key after the last local keystroke (including during a send).
    draftCoordinator.flush();
  }

  function maybeRestoreDraft(targetId) {
    if (!targetId) return;
    const view = viewOf(targetId);
    if (view.draftRestored) return;
    const r = store.get(targetId);
    if (!r) return;
    view.draftRestored = true;
    if (!channel && !runtimeSubmissionPending(targetId)) reconcileFirstSend(r);
    if (r.draft) return;
    const key = textDraftKey(r);
    if (!key) return;
    const saved = restoreRuntimeDraft(key) || (r.item.independentDraft === true && !r.item.hasHistory
      ? restoreRuntimeDraft(projectRuntimeDraftKey(r.item)) : '');
    if (saved && !r.draft) {
      r.draft = saved;
      if (targetId === id && !input.value) input.value = saved;
    }
  }

  const unloadHandler = () => { flushCurrentDraft(id); };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', unloadHandler);
  }

  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  input.oninput = () => {
    autoGrowTextarea(input);
    const r = store.get(id);
    if (r && !input.disabled && !navigationPending()) {
      editRuntimeText(r, input.value, draftCoordinator);
      if (!channel && (current().unsent || r.generationFailure?.retryInput)) {
        current().unsent = '';
        drawSubmissionNotice(r, current());
        drawGenerationRetry(r, current());
      }
      updateDraftNotice();
    }
  };
  input.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing || !alive || !active) return;
    if (navigationPending()) {
      // The old editor may still have keyboard focus while its history and
      // explicit Stop control remain readable/actionable. No shortcut owns it.
      if (event.key === 'Escape' || shouldSendOnEnter(event)) event.preventDefault();
      return;
    }
    if (inlineCommandMenu?.handleKeydown(event) || promptSuggestion?.handleKeydown(event)) return;
    if (event.key === 'Escape' && !channel && !event.repeat && !stop.disabled && !stop.hidden
      && !popVisible() && !document.querySelector('.modal:not([hidden])')) {
      event.preventDefault();
      stop.click();
      return;
    }
    if (shouldSendOnEnter(event)) {
      event.preventDefault();
      if (!send.disabled) {
        if (!channel && !enqueue.hidden) enqueue.click();
        else send.click();
      }
      else if (!channel && id && !input.readOnly && (input.value.trim() || current().attachments.length)) {
        const view = current(), r = store.get(id);
        // The same first draft is already being sent. Keep its startup cue;
        // only a subsequent edit needs a separate unsent warning.
        if (view.submission?.firstRevision != null && view.submission.firstRevision === r?.draftRevision
          && input.value === r.draft) return;
        view.unsent = view.pending ? '正在确认上次发送，请稍后再试。'
          : view.pendingStop || r?.item.activity === 'stopping' ? '任务正在停止，消息未发送，草稿已保留。'
            : isRuntimeCompacting(r) ? '压缩期间消息未发送，草稿已保留。'
              : r?.item.activity === 'running' ? '当前任务暂时无法追加指令，消息未发送，草稿已保留。'
                : '消息未发送，草稿已保留。请在发送按钮可用后重试。';
        drawSubmissionNotice(r, view);
      }
    }
  };

  const send = el('button', 'btn primary', '发送'); send.type = 'button';
  const enqueue = el('button', 'btn ghost rtc-enqueue');
  const delivery = channel ? null : createDeliveryPicker();
  enqueue.type = 'button'; enqueue.hidden = true;
  const stop = el('button', 'btn ghost', '停止'); stop.type = 'button';
  const agent = onAgentWorkspace && !channel ? el('button', 'btn ghost rtc-agent-workspace', 'Agent') : null;
  if (agent) {
    agent.type = 'button';
    agent.innerHTML = iconMarkup('layers');
    agent.setAttribute('aria-haspopup', 'menu');
    agent.onclick = () => onAgentWorkspace(agent);
  }
  send.classList.add('rtc-send'); send.setAttribute('aria-label', '发送消息'); send.title = '发送消息';
  stop.classList.add('rtc-stop'); stop.setAttribute('aria-label', '停止当前会话'); stop.title = '停止当前会话';
  send.innerHTML = iconMarkup('paperPlane') + '<span>发送</span>';
  stop.innerHTML = iconMarkup('stop') + '<span>停止</span>';
  const historyBtn = channel ? el('button', 'btn ghost', '刷新记录') : null;
  const liveBtn = channel ? el('button', 'btn ghost', '返回实时会话') : null;
  let refreshButton = null;
  if (channel) {
    historyBtn.type = liveBtn.type = 'button';
    historyBtn.onclick = () => {
      const record = store.get(id);
      void loadHistory(extractStableLocator(record?.item, record?.owner));
    };
    liveBtn.onclick = () => { if (id) { current().history = null; draw(); } };
    refreshButton = el('button', 'btn ghost', '刷新状态'); refreshButton.type = 'button';
    refreshButton.onclick = () => { if (channelCurrent()) void channel.refresh(); };
    controls.append(refreshButton, historyBtn, liveBtn);
    input.setAttribute('aria-label', '给子代理发送消息');
  }

  function updateComposerLanguage() {
    const sendLabel = uiText('发送', 'Send');
    const stopLabel = uiText('停止', 'Stop');
    const sendSpan = send.querySelector('span');
    const stopSpan = stop.querySelector('span');
    if (sendSpan) sendSpan.textContent = sendLabel;
    else send.textContent = sendLabel;
    if (stopSpan) stopSpan.textContent = stopLabel;
    else stop.textContent = stopLabel;
    send.title = uiText('发送消息', 'Send message');
    send.setAttribute('aria-label', send.title);
    stop.title = uiText('停止当前会话', 'Stop current session');
    stop.setAttribute('aria-label', stop.title);
    if (agent) {
      agent.title = uiText('Agent 协作', 'Agent collaboration');
      agent.setAttribute('aria-label', agent.title);
    }
    historyBtn && (historyBtn.textContent = uiText('刷新记录', 'Refresh history'));
    liveBtn && (liveBtn.textContent = uiText('返回实时会话', 'Back to live session'));
    refreshButton && (refreshButton.textContent = uiText('刷新状态', 'Refresh status'));
    input.setAttribute('aria-label', channel
      ? uiText('给子代理发送消息', 'Message the subagent')
      : uiText('给当前会话的任务', 'Task for the current session'));
    attachmentTray.setAttribute('aria-label', uiText('待发送的附件', 'Attachments to send'));
    output.setAttribute('aria-label', uiText('当前会话输出', 'Current session output'));
    rail?.setAttribute('aria-label', uiText('会话内提问导航', 'Conversation question navigation'));
    scrollButton?.element?.setAttribute('aria-label', uiText('回到最新输出', 'Back to latest output'));
    scrollButton?.element?.setAttribute('title', uiText('回到最新输出', 'Back to latest output'));
  }
  const composer = el('div', 'rtc-composer ds-composer-field');
  const composerBar = el('div', 'rtc-composer-bar');
  const composerActions = el('div', 'rtc-composer-actions');
  /* 常用发送/换行快捷键不再在普通会话输入区常驻占位；子代理会话继续保留
   * 执行权限与恢复状态提示节点，内容为空时自动隐藏。 */
  const composerNote = channel ? el('div', 'rtc-composer-note') : null;
  if (composerNote) composerNote.hidden = true;
  const attach = el('button', 'icon-btn rtc-attach');
  attach.type = 'button'; attach.innerHTML = iconMarkup('plus');
  const fileInput = el('input'); fileInput.type = 'file'; fileInput.multiple = true; fileInput.hidden = true;
  const attachmentTray = el('div', 'attach-tray rtc-attachment-tray'); attachmentTray.hidden = true;
  attachmentTray.setAttribute('role', 'list'); attachmentTray.setAttribute('aria-label', '待发送的附件');
  let renderedAttachments = null, renderedAttachmentRevision = -1, renderedImageBlocked = false;
  const imageBlocked = target => !(!channel && primaryAgentRouting()?.snapshot(target, true)?.selection?.permission === 'full') &&
    models?.get(target)?.capability?.capabilities?.imageInput === false;
  const uploadScope = target => {
    const item = store.get(target)?.item;
    if (item?.draftUnavailable || !resumeWorkspace(item)) return null;
    return { conversationId: target, workspaceId: item.workspace.workspaceId, workspaceEpoch: item.workspace.workspaceEpoch };
  };
  let attachmentPageActive = true, attachmentPageEpoch = 0;
  const ownsUpload = (target, scope) => alive && attachmentPageActive && same(scope, uploadScope(target));
  const attachmentKey = target => {
    const record = store.get(target);
    return runtimeDraftKey(extractStableLocator(record?.item, record?.owner))
      || provisionalAttachmentKey(record, store.backendInstance());
  };
  function persistAttachmentDraft(target, view) {
    const key = attachmentKey(target);
    if (!ownsUpload(target, view.uploadScope)) return;
    if (!key) {
      view.attachmentNotice = view.attachments.length ? '此会话尚不能恢复附件，刷新后需重新添加。' : '';
      return;
    }
    if (key !== view.attachmentKey) return;
    const saved = saveAttachmentDraft(key, view.attachments);
    // Keep the window-scoped receipt until its native replacement is durable.
    if (saved && view.temporaryBackup && clearAttachmentDraft(view.temporaryBackup)) view.temporaryBackup = null;
    view.attachmentNotice = saved && !view.temporaryBackup ? '' : '附件草稿未能保存到本地，刷新前请保留原文件。';
  }
  function attachmentsChanged(target, view) {
    view.attachmentRevision++;
    persistAttachmentDraft(target, view);
    if (alive && active && target === id) draw();
  }
  function discardDraftAttachments(view) {
    cancelAttachmentRestore(view);
    for (const a of [...view.attachments]) discardAttachment(view.attachments, a.id);
    view.attachmentRevision++;
  }
  function cancelAttachmentRestore(view) {
    const flight = view.restoreFlight;
    view.restoreFlight = null;
    flight?.controller.abort();
  }
  function restoreOwnerIsCurrent(target, flight) {
    const record = store.get(target);
    const owner = record?.owner || null;
    return store.backendEpoch() === flight.backendEpoch && record === flight.record && ownsUpload(target, flight.scope) && attachmentKey(target) === flight.key
      && (owner === flight.owner || same(flight.owner, owner));
  }
  function syncAttachmentDraft(target, view) {
    const key = attachmentKey(target), scope = uploadScope(target);
    if (!key || !scope || key === view.attachmentKey) return;
    const record = store.get(target);
    const temporary = provisionalAttachmentKey(record, store.backendInstance(), {
      binding: Boolean(view.temporaryKey) || pendingProjectDraftSend(record.item) === target,
    });
    const binding = temporary && temporary !== key && view.attachmentKey === temporary && same(view.uploadScope, scope);
    if (binding) cancelAttachmentRestore(view);
    else if (view.attachmentKey || (view.uploadScope && !same(view.uploadScope, scope))) discardDraftAttachments(view);
    view.attachmentKey = key;
    view.temporaryKey = key === temporary ? key : null;
    view.temporaryBackup = binding ? temporary : null;
    view.uploadScope = scope;
    let saved = readAttachmentSnapshot(key);
    view.attachmentNotice = saved.unavailable ? '无法读取本地附件草稿，请核对附件后再发送。' : '';
    // The server may have bound the first native session while this renderer
    // was away. Reuse only this conversation's exact receipt, never a peer's.
    if (!binding && temporary && temporary !== key && !saved.items.length && !saved.missing) {
      saved = readAttachmentSnapshot(temporary);
      if (saved.items.length || saved.missing) view.temporaryBackup = temporary;
    }
    const existing = new Set(view.attachments.map(a => a.serverId));
    const stored = saved.items.filter(item => !existing.has(item.serverId));
    view.attachments.unshift(...stored.map(item => ({
      ...item, id: 'attachment-restored-' + item.serverId, name: item.name || item.serverId.slice(25),
      loading: true, restore: 'pending',
    })));
    if (saved.missing && !view.attachments.some(a => a.interrupted)) {
      view.attachments.push({ id: 'attachment-interrupted', name: '未恢复的附件', kind: 'binary', size: 0,
        interrupted: true, uploadFailed: true, error: '附件未保存或已过期，请移除后重新添加。' });
    }
    view.attachmentRevision++;
    if (view.attachments.length) persistAttachmentDraft(target, view);
  }
  function maybeRestoreAttachments(target, view) {
    if (!active || !attachmentPageActive) return;
    syncAttachmentDraft(target, view);
    const scope = uploadScope(target), key = attachmentKey(target);
    if (!key || !scope || !same(view.uploadScope, scope) || view.restoreFlight) return;
    if (store.get(target)?.item?.lifecycle === 'disposing') return;
    const items = view.attachments.filter(a => a.restore === 'pending');
    if (!items.length) return;
    const record = store.get(target);
    const flight = { key, scope, record, backendEpoch: store.backendEpoch(), owner: record?.owner || null, controller: new AbortController() };
    view.restoreFlight = flight;
    const current = () => view.restoreFlight === flight && restoreOwnerIsCurrent(target, flight);
    void (async () => {
      // Batch responses so a long list of documents cannot create a single
      // unbounded JSON response. The tray retains its complete list and order.
      for (let offset = 0; offset < items.length && current(); offset += 16) {
        const batch = items.slice(offset, offset + 16).filter(a => view.attachments.includes(a));
        if (!batch.length) continue;
        const signal = AbortSignal.any([flight.controller.signal, AbortSignal.timeout(30_000)]);
        const result = await rehydrateUploads(batch.map(({ serverId }) => ({ serverId })), scope, { signal });
        if (!current()) return;
        const byId = new Map((result?.ok === true && Array.isArray(result.results) ? result.results : []).map(entry => [entry?.serverId, entry]));
        for (const item of batch) {
          const index = view.attachments.indexOf(item);
          if (index < 0) continue; // Explicitly removed while the response was in flight.
          const recovered = attachmentFromRehydrated(byId.get(item.serverId), item.mimeType);
          if (recovered) view.attachments[index] = recovered;
          else {
            const retry = result?.network || (result?.ok && !byId.has(item.serverId));
            Object.assign(item, { loading: false, uploadFailed: true, restore: retry ? 'retry' : 'failed',
              error: retry ? '附件恢复未获确认，重新进入会话可重试。'
                : result?.code === 'stale_workspace' ? '附件所属工作区已变化，请移除后重新添加。'
                : '附件无法恢复，请移除后重新添加。' });
          }
        }
        attachmentsChanged(target, view);
      }
    })().finally(() => {
      if (view.restoreFlight !== flight) return;
      view.restoreFlight = null;
      if (alive && active && target === id) draw();
    });
  }
  function removeDraftFile(target, view, key) {
    if (view.dispatching) return;
    const item = view.attachments.find(a => a.id === key);
    if (!item || !discardAttachment(view.attachments, key)) return;
    view.submitController?.abort();
    const scope = view.uploadScope;
    if (!view.attachments.some(a => a.restore === 'pending')) cancelAttachmentRestore(view);
    attachmentsChanged(target, view);
    if (!item.serverId || !ownsUpload(target, scope)) return;
    void retireUpload(item.serverId, scope).then(result => {
      if (result.ok || result.code === 'upload_unavailable' || !ownsUpload(target, scope)) return;
      view.notice = '附件已从草稿移除，服务端未确认撤销附件。';
      if (active && target === id) draw();
    });
  }
  function addDraftFiles(files, target, scope) {
    if (!files?.length) return;
    const record = store.get(target);
    const view = views.get(target);
    if (!view || navigationPending() || !ownsUpload(target, scope) || stoppingRun(record, view)
      || (!record?.owner && needsProject(view.resumeFailure))) {
      if (active && id === target) toast(uiText('附件未添加，请在会话就绪后重新选择。', 'Files not added. Select them again when the conversation is ready.'), 'info');
      return;
    }
    if (view.pending || runtimeSubmissionPending(target)) {
      // Files must never join a prompt that is already awaiting acceptance.
      view.filesDeferred = true;
      if (active && id === target) drawSubmissionNotice(store.get(target), view);
      return;
    }
    view.filesDeferred = false;
    syncAttachmentDraft(target, view);
    if (view.attachments.length && !same(view.uploadScope, scope)) {
      view.notice = '附件所属会话已变化，请移除后重新添加。'; draw(); return;
    }
    view.uploadScope = scope;
    const redraw = () => attachmentsChanged(target, view);
    const pageEpoch = attachmentPageEpoch;
    void intakeAttachments(files, { attachments: view.attachments,
      owned: () => pageEpoch === attachmentPageEpoch && ownsUpload(target, scope),
      redraw, imageBlocked: () => imageBlocked(target), previewScope: view.attachments, deferImageData: true,
      uploadFileForDraft: (file, name, options) => uploadFile(file, name, { ...options, conversation: scope }),
      remove: key => removeDraftFile(target, view, key),
      notify: (...args) => { if (active && id === target) toast(...args); },
    });
  }
  const presentAttachmentPicker = channel ? null : bindAttachmentPicker(attach, fileInput, () => {
    if (!active || !attachmentPageActive) return null;
    const target = id, scope = uploadScope(target), key = attachmentKey(target), pageEpoch = attachmentPageEpoch;
    const backendEpoch = store.backendEpoch();
    const temporary = provisionalAttachmentKey(store.get(target), store.backendInstance());
    return files => {
      if (!files?.length || pageEpoch !== attachmentPageEpoch || !alive) return;
      const current = store.get(target);
      // The first native binding changes the storage key while the picker is open.
      // Only carry that selection over for the exact same registered draft.
      const binding = temporary && key === temporary && extractStableLocator(current?.item, current?.owner)
        && temporary === provisionalAttachmentKey(current, store.backendInstance(), { binding: true });
      if (backendEpoch !== store.backendEpoch() || (key && key !== attachmentKey(target) && !binding)) {
        if (active && id === target) toast(uiText('会话已变化，附件未添加，请重新选择。', 'Conversation changed. Select the files again.'), 'info');
        return;
      }
      addDraftFiles(files, target, scope);
    };
  });
  if (!channel) {
    composer.addEventListener('paste', event => {
      const files = filesFromDataTransfer(event.clipboardData);
      if (!active || !files.length) return;
      event.preventDefault(); addDraftFiles(files, id, uploadScope(id));
    });
    composer.addEventListener('dragover', event => {
      if (active && [...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
    });
    composer.addEventListener('drop', event => {
      if (!active || !event.dataTransfer?.files?.length) return;
      event.preventDefault(); addDraftFiles(event.dataTransfer.files, id, uploadScope(id));
    });
    composerBar.append(attach, fileInput);
    composer.append(attachmentTray);
  }
  function drawAttachments(target, view, blocked) {
    if (view === renderedAttachments && view.attachmentRevision === renderedAttachmentRevision && blocked === renderedImageBlocked) return;
    renderedAttachments = view; renderedAttachmentRevision = view.attachmentRevision; renderedImageBlocked = blocked;
    const scope = view.uploadScope, selection = focusEpoch;
    const ownsDraft = () => active && id === target && selection === focusEpoch && ownsUpload(target, scope);
    renderAttachmentTray(attachmentTray, active && id === target ? view.attachments : [], {
      imageBlocked: blocked, emptyFocus: attach,
      removeDisabled: view.dispatching,
      remove: key => { if (active && id === target) removeDraftFile(target, view, key); },
      draft: { scope: view.attachments, contains: a => ownsDraft() && view.attachments.includes(a),
        loadFile: async a => {
          if (!a.serverId || !ownsDraft()) return null;
          try { return await loadDraftFile(a, scope, AbortSignal.timeout(30_000)); }
          catch {
            if (ownsDraft() && view.attachments.includes(a)) {
              view.notice = '附件预览未能读取原文件，请重试。';
              draw();
            }
            return null;
          }
        } },
    });
  }
  async function loadDraftFile(attachment, scope, signal) {
    if (attachment.file) return attachment.file;
    const result = await readUploadFile(attachment.serverId, scope, { signal });
    if (!result.ok || result.blob?.size !== attachment.size) throw new Error('附件原文件未能读取或已变化，请重试或重新添加。');
    return new File([result.blob], attachment.name, { type: attachment.mimeType });
  }
  const attachmentPageHide = () => {
    queue?.interrupt();
    attachmentPageActive = false; attachmentPageEpoch++;
    messageImages.clear();
    for (const view of views.values()) {
      cancelAttachmentRestore(view);
      view.submitController?.abort();
      for (const a of view.attachments) {
        releaseAttachment(a);
        if (a.loading && !a.restore) {
          a.loading = false; a.uploadFailed = true; a.error = '页面已离开，请重新添加此附件';
        }
      }
      view.attachmentRevision++;
    }
  };
  const attachmentPageShow = () => {
    attachmentPageActive = true;
    for (const [target, view] of views) {
      if (!ownsUpload(target, view.uploadScope)) continue;
      for (const a of view.attachments) {
        if (a.file && !a.uploadFailed) prepareAttachmentPreview(a, a.file, attachmentFileType(a.name, a.mimeType),
          () => attachmentsChanged(target, view), view.attachments);
      }
    }
    renderedAttachments = null;
    if (alive && active) draw();
  };
  if (!channel) {
    window.addEventListener('pagehide', attachmentPageHide);
    window.addEventListener('pageshow', attachmentPageShow);
  }
  if (!channel) composerActions.append(delivery.button, enqueue, ...(agent ? [agent] : []));
  composerActions.append(stop, send); composerBar.append(modelRow, composerActions);
  /* P1 自动备用的按会话状态：与 Classic 的 fallbackStatus 同一个交互形状
   * （details/summary + 转移明细），但数据源是逐会话协调器的快照。 */
  const fallbackStatus = el('details', 'rtc-fallback fallback-status'); fallbackStatus.hidden = true;
  modelNotice.hidden = true;
  composer.append(input, composerBar, modelNotice, fallbackStatus, draftNotice, ...(composerNote ? [composerNote] : [])); root.append(composer);
  // Register the empty region now, not on dispatch or when a row appears.
  const sendAnnouncement = channel ? null : document.createTextNode('');
  if (sendAnnouncement) {
    const announcer = el('div', 'rtc-composer-announcer');
    announcer.setAttribute('role', 'status');
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
    announcer.append(sendAnnouncement);
    composer.append(announcer);
  }
  // Keep navigation and the reading area clear. Non-turn notices belong to the composer.
  const queueStatus = el('div', 'rtc-queue');
  const queue = channel ? null : createRuntimeQueue({
    host: composer, owns: ownsQueuedInput, current: currentQueuedInput,
    deliver: row => submitOrdinary(row.target, row.record, row.text.trim(), [], row),
    refresh: () => { if (alive && active) draw(); },
  });
  queueStatus.setAttribute('role', 'status');
  if (!channel) {
    const feedback = el('div', 'rtc-feedback');
    feedback.append(state, queueStatus, notice, retryResume, restartGuard, locateNotice);
    composer.append(feedback);
  }
  if (!channel) {
    taskCheckpoints = createTaskCheckpoints({
      store,
      transport: getRuntimeTransport,
      selection: () => ({ id, view: current() }),
      historyPages,
      presented,
      busy: (target, view) => target !== id || Boolean(view?.pending || view?.pendingHistory || view?.pendingStop
        || view?.dispatching || view?.submission?.current()),
      notify: text => onNotice(text, 'warn'),
    });
    composerActions.insertBefore(taskCheckpoints.shortcut, stop);
    composer.append(taskCheckpoints.banner);
    promptSuggestion = createRuntimePromptSuggestion({
      input,
      scope: () => {
        const r = store.get(id), view = id && current(), transport = getRuntimeTransport();
        if (!alive || !active || !root.isConnected || !id || !r?.owner || !view || !transport.online || transport.recovering
          || isBlockingHistory(view) || view.pendingHistory || r.needsNativeHistory || navigationPending()) return null;
        return {
          epoch: store.backendEpoch(), branch: r.branchEpoch, owner: r.owner,
          pendingSubmission: view.dispatching && view.submission?.current()
            && view.submission.suggestionRevision === r.draftRevision && r.draft === input.value
            ? view.submission : null,
          eligible: !view.pending && !view.pendingStop && !view.attachments.length && !r.approvals.length
            && !isRuntimeCompacting(r) && r.item.lifecycle === 'ready' && r.item.activity === 'idle' && !r.item.error,
          competing: inlineCommandMenu?.isOpen() || popVisible() || !!document.querySelector('.modal:not([hidden])'),
        };
      },
      request: (owner, cursor, signal) => runtimeSessionAction({ action: 'prompt-suggestion', owner, cursor }, { signal }),
    });
    input.after(promptSuggestion.button, promptSuggestion.announcement);
    extensionUi = mountExtensionUi({ input, editRecord: () => store.get(id), scope: () => {
      if (!presented() || !id) return null;
      const record = store.get(id), view = current(), transport = getRuntimeTransport();
      if (!record?.owner || !transport.online || transport.recovering || record.item.error) return null;
      return { record, state: record.extensionUi, revision: record.draftRevision, text: record.draft,
        attachments: view.attachments.length, busy: view.pending || view.pendingStop || runtimeSubmissionPending(id),
        canSuggest: !!record.owner.sessionId && record.item.lifecycle === 'ready' && !navigationPending()
          && !isBlockingHistory(view) && !view.pendingHistory && !record.needsNativeHistory,
        editable: !composing && !view.pendingSteer && !record.item.draftUnavailable };
    } });
  }
  let fallbackScope = null;
  function drawFallbackStatus() {
    const state = id && fallback?.snapshot(id);
    const visible = Boolean(state?.history?.length);
    const scope = visible ? JSON.stringify([id, state.generation]) : null;
    if (scope !== fallbackScope) {
      fallbackStatus.open = false;
      fallbackStatus.replaceChildren();
      fallbackScope = scope;
    }
    fallbackStatus.hidden = !visible;
    if (!visible) return;
    const summary = fallbackStatus.firstElementChild || fallbackStatus.appendChild(el('summary'));
    const labels = {
      running: uiText('备用模型正在生成', 'Generating with fallback model'),
      switching: uiText('正在切换备用模型', 'Switching fallback model'),
      completed: uiText('备用模型已完成 · 默认模型未变', 'Completed with fallback · Default model unchanged'),
      stopped: uiText('自动备用已停止', 'Automatic fallback stopped'),
      exhausted: uiText('备用模型已耗尽', 'Fallback models exhausted'),
      cancelled: uiText('自动备用已取消', 'Automatic fallback cancelled'),
    };
    const label = labels[state.phase] || uiText('自动备用', 'Automatic fallback');
    if (summary.textContent !== label) summary.textContent = label;
    const results = {
      switching: uiText('切换中', 'Switching'), running: uiText('生成中', 'Generating'), failed: uiText('失败', 'Failed'),
      completed: uiText('已完成', 'Completed'), cancelled: uiText('已取消', 'Cancelled'), exhausted: uiText('已耗尽', 'Exhausted'), stopped: uiText('已停止', 'Stopped'),
    };
    for (const [index, h] of state.history.entries()) {
      const row = fallbackStatus.children[index + 1] || fallbackStatus.appendChild(el('div'));
      const text = `${h.from.providerId}/${h.from.modelId} → ${h.to.providerId}/${h.to.modelId} · ${h.reason} · ${results[h.result] || uiText('已结束', 'Ended')}${h.unconfirmed.length ? uiText(' · 输入能力未确认', ' · Input capabilities unconfirmed') : ''}`;
      if (row.textContent !== text) row.textContent = text;
    }
  }
  /* 只绑 .rtc-output。按钮放在 composer 内（绝对定位到它上方），因此不会
   * 挡住发送键，也不会因为输出区滚动而移动。 */
  /* 运行态回调必须和 draw 共用同一个判据。只靠 draw 里显式 setRunning 不够：
   * 按钮自己的 sync() 会在 MutationObserver / scroll / resize 后再次调用
   * running()，默认的 false 会把刚点亮的四点动画又关掉。 */
  const scrollButton = createScrollButton({
    host: composer,
    scroller: output,
    running: () => isSessionThinking(store.get(id)?.item, store.get(id), current()),
    label: uiText('回到最新输出', 'Back to latest output'),
  });
  updateComposerLanguage();
  async function childAction(kind, text = '') {
    const target = id, view = current(), record = store.get(target);
    const transport = getRuntimeTransport();
    if (!alive || !active || !channelCurrent() || !target || view.pending
      || !transport.online || transport.recovering
      || channelState()[kind === 'send' ? 'canSend' : 'canStop'] !== true) return;
    const draft = input.value, revision = record?.draftRevision;
    const locator = extractStableLocator(record?.item, record?.owner);
    view.pending = true; view.notice = ''; draw();
    try {
      const result = await (kind === 'send' ? channel.send(text) : channel.stop());
      if (!alive || !channelCurrent() || target !== id) return;
      if (result?.ok !== true || (kind === 'send' && result.accepted !== true)) {
        view.notice = kind === 'send' ? '发送未获确认，草稿已保留。请刷新状态；不会自动重试。' : '停止未获确认，请刷新状态。';
        return;
      }
      const currentRecord = store.get(target);
      const currentLocator = extractStableLocator(currentRecord?.item, currentRecord?.owner);
      if (kind === 'send' && sameStableLocator(locator, currentLocator)
        && currentRecord?.draftRevision === revision && currentRecord.draft === draft) {
        currentRecord.draft = ''; currentRecord.draftRevision++;
        if (input.value === draft) input.value = '';
        const key = runtimeDraftKey(locator); if (key) clearRuntimeDraft(key, draft);
        draftCoordinator.cancel(); draftNotice.hidden = true;
      }
      // A durable HTTP receipt is not a runtime frame or completion evidence.
      // Keep the transcript until the single shared store receives real output.
    } catch { if (alive && channelCurrent()) view.notice = '操作未获确认，请刷新状态；不会自动重试。'; }
    finally { view.pending = false; if (alive && target === id) draw(); }
  }

  function resumeWorkspace(item) {
    const identity = [item?.conversationId, item?.workspace?.projectId, item?.workspace?.workspaceId, item?.workspace?.workspaceEpoch];
    return identity.every(value => typeof value === 'string' && value.length) ? JSON.stringify(identity) : null;
  }

  function waitForReadyOwner(target, expected, workspace, locator, view) {
    if (!expected?.runtimeId || expected.conversationId !== target) return Promise.resolve(null);
    return new Promise(resolve => {
      let seen = false;
      const finish = owner => {
        clearTimeout(timer); off(); view.cancelReady = null; resolve(owner);
      };
      const check = () => {
        const record = store.get(target), now = record?.owner;
        const currentLocator = extractStableLocator(record?.item, now);
        if (!alive || !record || resumeWorkspace(record.item) !== workspace
          || (locator && !sameStableLocator(locator, currentLocator))) return finish(null);
        if (!now) { if (seen || record.item.lifecycle === 'error') finish(null); return; }
        seen = true;
        // Startup receipts can precede native identity binding; every other
        // owner field must match the reserved runtime throughout that transition.
        // The launch response can already carry the native ID while the
        // renderer still has the reservation. Wait for that exact binding.
        if (expected.sessionId && record.item.nativeSessionId && expected.sessionId !== record.item.nativeSessionId) return finish(null);
        const reserved = expected.sessionId == null || now.sessionId === null ? { ...now, sessionId: expected.sessionId } : now;
        if (!same(reserved, expected) || !same(expected, reserved)) return finish(null);
        if (record.item.lifecycle === 'error' || record.item.lifecycle === 'disposing') return finish(null);
        if (record.item.lifecycle === 'ready' && now.sessionId && currentLocator) finish({ ...now });
      };
      const off = onRuntimeChange(check);
      const timer = setTimeout(() => finish(null), 30_000);
      view.cancelReady = () => finish(null);
      check();
    });
  }

  function clearSubmittedDraft(target, owner, loc, draft, revision, restored = false) {
    const still = store.get(target);
    const stillLoc = extractStableLocator(still?.item, still?.owner);
    const locatorMatched = (!loc && !stillLoc) || sameStableLocator(loc, stillLoc);
    const sameDraft = still?.item.projectDraft === true && owner === null && still.owner === null;
    if (!still || !sameDraft && (!same(still.owner, owner) || !same(owner, still.owner)) || !locatorMatched
      || still.draftRevision !== revision || still.draft !== draft) return false;
    writeRuntimeText(still, '', draftCoordinator);
    const clearedVisibleDraft = id === target && input.value === draft;
    if (clearedVisibleDraft) {
      input.value = '';
      extensionUi?.clean(still);
      draftNotice.hidden = true;
    }
    const key = runtimeDraftKey(loc);
    if (key && !restored) clearRuntimeDraft(key, draft);
    if (!restored && still.item.projectDraft === true) clearRuntimeDraft(textDraftKey(still), draft);
    return clearedVisibleDraft;
  }

  function autoResumeOrdinarySession(target, { force = false } = {}) {
    if (channel || !alive || !target) return null;
    const transport = getRuntimeTransport();
    if (!transport.online || transport.recovering) return null;
    const record = store.get(target);
    if (!record || record.owner || record.item.lifecycle !== 'dormant' || record.item.error === 'cleanup_pending'
      || record.item.draftUnavailable || (record.item.provisional === true && !runnerExited(record))) return null;
    const workspace = resumeWorkspace(record.item);
    if (!workspace) return null;
    const view = viewOf(target);
    if (view.historyOnly || !force && runnerExited(record) && view.resumeFailure) return null;
    if (view.autoResumeFlight) return view.autoResumeFlight;
    const locator = extractStableLocator(record.item, null);
    const controller = new AbortController();
    const backendEpoch = store.backendEpoch();
    const attemptCurrent = () => alive && !controller.signal.aborted && store.backendEpoch() === backendEpoch
      && view.autoResumeController === controller;
    const mayShowFailure = () => {
      const latest = store.get(target);
      // A successful native binding supersedes the old failure even after
      // that owner closes. A failed startup's revisions are not such proof.
      return attemptCurrent() && !view.autoResumeSawBoundReady && latest?.item.lifecycle === 'dormant' && !latest.owner
        && resumeWorkspace(latest.item) === workspace
        && (!locator || sameStableLocator(locator, extractStableLocator(latest.item, null)));
    };
    view.autoResumeController = controller;
    view.autoResuming = true;
    view.autoResumeSawBoundReady = false;
    view.resumeFailure = '';
    if (alive && id === target) draw();
    const flight = (async () => {
      try {
        // If a sidebar/command lifecycle action (e.g. close or resume) is already
        // in flight for this conversation, wait for it to finish cleanly before
        // re-evaluating whether this conversation still needs auto-resume.
        if (runtimeLifecyclePending(target)) {
          await runRuntimeLifecycleAction(target, () => {});
          if (!attemptCurrent()) return { ok: false, owner: null };
        }
        const currentRecord = store.get(target);
        if (!attemptCurrent() || !currentRecord || resumeWorkspace(currentRecord.item) !== workspace
          || (locator && !sameStableLocator(locator, extractStableLocator(currentRecord.item, currentRecord.owner)))) {
          return { ok: false, owner: null };
        }
        if (currentRecord.owner) {
          const existing = currentRecord.item.lifecycle === 'ready' && currentRecord.owner.sessionId
            ? { ...currentRecord.owner }
            : await waitForReadyOwner(target, currentRecord.owner, workspace, locator, view);
          if (existing) {
            view.resumeFailure = '';
            return { ok: true, owner: existing };
          }
          return { ok: false, owner: null };
        }
        if (currentRecord.item.lifecycle !== 'dormant') {
          return { ok: false, owner: null };
        }
        // Only the short HTTP resume + readback holds runRuntimeLifecycleAction;
        // waitForReadyOwner runs outside so explicit close/restart stay responsive.
        const skipped = Symbol('resume-now-stale');
        const resume = () => runRuntimeLifecycleAction(target, () => {
          const next = store.get(target);
          // Recheck inside the serialized callback: an exit may have arrived
          // while the old attempt waited for a sidebar action or its turn.
          if (!attemptCurrent() || next?.item.draftUnavailable || next?.item.error === 'cleanup_pending' || next?.owner || next?.item.lifecycle !== 'dormant'
            || resumeWorkspace(next.item) !== workspace
            || (next.item.provisional === true && !runnerExited(next))
            || (locator && !sameStableLocator(locator, extractStableLocator(next.item, null)))) return skipped;
          if (runnerExited(next)) view.exitAttempted = true;
          return launchRuntimeSession({ action: 'resume', conversationId: target },
            { signal: controller.signal });
        });
        let result = await resume();
        // A short startup maintenance window or broken HTTP connection can
        // outlive the first snapshot. Recheck admission once, never a command.
        if (attemptCurrent() && !force && (result?.network || result?.code === 'maintenance') && mayShowFailure()) {
          await new Promise(resolve => setTimeout(resolve, 600));
          if (active && id === target && !runtimeLifecyclePending(target) && mayShowFailure()) result = await resume();
        }
        if (result === skipped || !attemptCurrent()) return { ok: false, owner: null };
        if (result?.ok !== true) {
          if (mayShowFailure()) view.resumeFailure = result?.code || 'runtime_unavailable';
          return { ok: false, result, owner: null };
        }
        const readyOwner = await waitForReadyOwner(target, result.owner, workspace, locator, view);
        if (!attemptCurrent()) return { ok: false, owner: null };
        if (!readyOwner) {
          if (mayShowFailure()) {
            view.resumeFailure = 'runtime_unavailable';
          }
          return { ok: false, owner: null };
        }
        view.resumeFailure = '';
        const readyRecord = store.get(target);
        if (hydrate && readyRecord && (readyRecord.needsNativeHistory || hasRuntimeStartupGap(readyRecord))
          && same(readyRecord.owner, readyOwner)) {
          hydrateReading(view, readyRecord);
        }
        ensureModels(target);
        return { ok: true, owner: readyOwner };
      } catch {
        if (mayShowFailure()) {
          view.resumeFailure = 'runtime_unavailable';
        }
        return { ok: false, owner: null };
      } finally {
        const reconnect = controller.signal.aborted || store.backendEpoch() !== backendEpoch;
        if (view.autoResumeController === controller) view.autoResumeController = null;
        if (view.autoResumeFlight === flight) view.autoResumeFlight = null;
        view.autoResuming = false;
        if (alive && id === target) {
          draw();
          if (active && reconnect && !getRuntimeTransport().readOnly) void autoResumeOrdinarySession(target);
        }
      }
    })();
    view.autoResumeFlight = flight;
    return flight;
  }

  function steeringInput(record, view) {
    if (record?.item.activity !== 'running' || isRuntimeCompacting(record) || record.settled !== false || record.pendingEdit
      || stoppingRun(record, view) || view.pendingHistory || isBlockingHistory(view)) return null;
    return record.activeTurnInput;
  }

  function finishSubmission(view, lease) {
    lease.receipt?.cancel();
    if (view.submission !== lease) return false;
    if (spokenRun?.lease === lease) {
      if (!spokenRun.requestId) resetSpokenRun();
      else if (!spokenRun.done && !spokenRun.working) speakSendStatus();
    }
    view.submission = null;
    view.submitController = null;
    view.pendingSteer = false;
    if (view.dispatching) { view.dispatching = false; view.attachmentRevision++; }
    view.pending = false;
    return true;
  }

  function bindingFirstDraft(record) {
    return record?.item.projectDraft === true && record.item.provisional === true
      && !record.item.hasHistory && !record.item.error && record.item.activity === 'idle'
      && record.owner?.sessionId === null && ['starting', 'ready'].includes(record.item.lifecycle)
      && Boolean(resumeWorkspace(record.item));
  }

  function ownsQueuedInput(row) {
    const record = store.get(row.target), transport = getRuntimeTransport();
    return alive && record === row.record && record?.item.conversationId === row.target
      && transport.epoch === row.transport
      && store.backendEpoch() === row.backend && record.branchEpoch === row.branch
      && record.compactionRevision === row.compaction && same(row.owner, record.owner) && same(record.owner, row.owner)
      && textDraftKey(record) === row.key;
  }

  function currentQueuedInput(row) {
    const { record } = row, transport = getRuntimeTransport();
    return ownsQueuedInput(row) && record.item.lifecycle === 'ready' && !record.item.draftUnavailable
      && !record.needsNativeHistory && transport.online && !transport.recovering && (row.after
        ? !record.item.error && !record.pendingEdit && !stoppingRun(record, row.view) && !isRuntimeCompacting(record)
          && !row.view.pendingHistory && !isBlockingHistory(row.view)
          && (row.successor ? !record.activePromptId || record.activePromptId === row.successor
            : record.settled && !record.activeTurnInput && !record.activePromptId)
        : steeringInput(record, row.view) === row.turn);
  }

  enqueue.onclick = () => {
    if (!presented() || !id || navigationPending() || send.disabled || enqueue.hidden || channel) return;
    const record = store.get(id), view = current(), text = input.value;
    const turn = steeringInput(record, view);
    if (!turn || view.attachments.length || !text.trim() || inlineCommandMenu?.acceptSendCommand()) return;
    flushCurrentDraft(id);
    const key = textDraftKey(record), restored = restoredEditorEntry(record, view, text);
    if (restored === false) { draw(); return; }
    if (text !== record.draft || !key || !queue.enqueue({ target: id, record, view, key, turn, restored, type: delivery.mode,
      owner: { ...record.owner }, transport: getRuntimeTransport().epoch, backend: store.backendEpoch(),
      compaction: record.compactionRevision, branch: record.branchEpoch }, text)) {
      view.notice = uiText('未能保存排队消息，草稿已保留。', 'Could not queue the message. Draft retained.');
    } else {
      view.notice = '';
      clearSubmittedDraft(id, record.owner, extractStableLocator(record.item, record.owner), text, record.draftRevision, !!restored);
      autoGrowTextarea(input);
    }
    draw();
  };

  function currentSavedEntry(record, entry) {
    const snapshot = captureRecoveredInputs(record, store.backendInstance());
    if (!snapshot || snapshot.key !== entry.key) return null;
    const found = snapshot?.entries.find(item => item.source === entry.source && item.index === entry.index);
    return found && { snapshot, found };
  }

  // A missing association is an ordinary draft. An unverified association
  // must never silently fall through to a new prompt or a new queue entry.
  function restoredEditorEntry(record, view, text) {
    const link = view.restoredInput;
    const detached = view.detachedRecoveryDraft;
    if (detached && detached.record === record && detached.revision === record.draftRevision
      && detached.epoch === store.backendEpoch() && detached.owner === JSON.stringify(record.owner)
      && detached.branch === record.branchEpoch && detached.text === text) {
      return { ...detached.entry, detached: true };
    }
    if (!link || link.revision !== record.draftRevision || link.entry.text !== text) return null;
    const current = link.record === record && link.epoch === store.backendEpoch()
      && link.owner === JSON.stringify(record.owner) && link.branch === record.branchEpoch
      && currentSavedEntry(record, link.entry);
    if (current) return current.found;
    view.notice = uiText('无法核对暂存输入，请检查本地存储后重试。', 'Could not verify the saved input. Check local storage and retry.');
    return false;
  }

  function retireSavedEntry(record, entry, view) {
    // A positive receipt transfers ownership to this new request's backup.
    // Look up the exact old entry again, as that backup changes the journal.
    if (!retireRecoveredInput(record, store.backendInstance(), entry)) {
      view.notice = uiText('消息已接纳，请核对暂存副本。', 'Message accepted. Check the saved copy.');
    }
    if (view.restoredInput?.entry === entry) view.restoredInput = null;
  }

  async function actOnRecovery(action, snapshot, entry) {
    if (!presented() || navigationPending() || !document.querySelector('#confirmLayer')?.hidden) return;
    const target = id, view = current(), record = store.get(id), selection = focusEpoch;
    const epoch = store.backendEpoch(), owner = JSON.stringify(record.owner), branch = record.branchEpoch;
    const valid = () => presented() && !navigationPending() && id === target && selection === focusEpoch
      && store.backendEpoch() === epoch && store.get(id) === record && record.branchEpoch === branch
      && owner === JSON.stringify(record.owner) && sameRecoveredInputs(snapshot, captureRecoveredInputs(record, store.backendInstance()));
    const changed = uiText('会话或暂存输入已变化，请重新核对。', 'The conversation or saved inputs changed. Check again.');
    if (!valid()) { view.notice = changed; draw(); return; }
    if (action === 'edit') {
      if (input.disabled || input.readOnly || view.pending || runtimeSubmissionPending(target) || composing) return;
      if (record.draft || input.value || view.attachments.length || !draftSlotEmpty(textDraftKey(record))) {
        view.notice = uiText('请先处理输入框中的草稿和附件，再恢复编辑。', 'Finish the current draft and attachments before restoring text.');
        draw();
        return;
      }
      // The card already persists this text. Project it without scheduling a
      // draft write that could overwrite another window during the debounce.
      draftCoordinator.cancel();
      input.value = entry.text;
      writeRuntimeText(record, entry.text, draftCoordinator);
      autoGrowTextarea(input);
      updateDraftNotice();
      view.restoredInput = { record, revision: record.draftRevision, epoch, owner, branch, entry };
      view.notice = uiText('仅恢复了文字，请核对内容和附件后再发送。', 'Only text was restored. Check the message and attachments before sending.');
      draw(); input.focus();
      return;
    }
    const discard = action === 'discard';
    const confirmed = await confirmModal({
      title: discard ? uiText('丢弃这条暂存输入？', 'Discard this saved input?')
        : entry.held ? uiText('发送这条排队消息？', 'Send this queued message?') : uiText('重新发送这条暂存输入？', 'Resend this saved input?'),
      message: discard ? uiText('仅标记这条本地副本为已丢弃，不撤回已发送的任务。', 'Only this local copy will be marked as discarded. Sent tasks are not cancelled.')
        : uiText('只发送以下文字，不包含附件。若之前已送达，可能重复执行。', 'Only the text below will be sent, without attachments. A previously delivered task could run twice.'),
      surface: 'runtime-recovery', details: [{ text: entry.text }], danger: discard,
      okText: discard ? uiText('丢弃', 'Discard') : uiText('确认发送', 'Send'), cancelText: uiText('取消', 'Cancel'),
      onDecide(answer) {
        if (answer !== true) return true;
        if (!valid()) return { ok: false, error: changed };
        if (!discard) return !send.disabled && record.item.activity === 'idle' ? true : { ok: false, error: changed };
        const result = discardRecoveredInputs(record, store.backendInstance(), snapshot, entry);
        draw();
        return result === 'discarded' || { ok: false, error: result === 'changed' ? changed
          : uiText('无法丢弃，请检查本地存储后重试。', 'Could not discard. Check local storage and retry.') };
      },
    });
    if (confirmed !== true || !presented() || id !== target || selection !== focusEpoch) return;
    if (discard) {
      const linked = view.restoredInput?.entry;
      if (linked?.source === entry.source && linked.key === entry.key && linked.index === entry.index) {
        // The restored text was a projection only. Cancel its pending ordinary
        // draft write before the user can navigate, send, queue, or unload.
        // Otherwise a late peer draft with the same text could be overwritten.
        draftCoordinator.cancel();
        view.restoredInput = null;
        view.detachedRecoveryDraft = { record, revision: record.draftRevision, epoch,
          owner, branch, entry, text: entry.text };
        // Leave the visible projection alone. Discarding a card is not an
        // edit and must never replace a different window's ordinary draft.
        view.notice = uiText('已丢弃暂存副本，输入框中的文字尚未保存。', 'Saved copy discarded. The text in the composer is unsaved.');
      }
      draw(); input.focus(); return;
    }
    if (!valid() || send.disabled || record.item.activity !== 'idle') { view.notice = changed; draw(); return; }
    void submitOrdinary(target, record, entry.text.trim(), [], null, entry);
  }

  async function submitOrdinary(target, record, text, attachments, held = null, resend = null) {
    const firstProjectSend = record.item.projectDraft === true && textDraftKey(record);
    const view = viewOf(target), draft = held?.text ?? resend?.text ?? input.value, revision = record.draftRevision;
    const restored = held ? held.restored : resend || restoredEditorEntry(record, view, draft);
    if (restored === false) { draw(); return; }
    const editor = restored && !held && !resend ? view.restoredInput : null;
    if (held && (firstProjectSend || !currentQueuedInput(held))) return false;
    const transportAtStart = channel ? { online: true, recovering: false, epoch: null } : getRuntimeTransport();
    if (!transportAtStart.online || transportAtStart.recovering) return;
    const primary = !channel && primaryAgentRouting();
    const primaryState = primary?.snapshot(target);
    if (primaryState?.selection || primaryState?.busy || primaryState?.cleanupPending) {
      if (held || resend || view.pending) return;
      view.pending = true;
      draw();
      const owner = record.owner && { ...record.owner }, loc = extractStableLocator(record.item, record.owner);
      const scope = view.uploadScope, epoch = store.backendEpoch();
      const submittedKeys = attachments.length ? [view.attachmentKey, view.temporaryBackup].filter(Boolean) : [];
      try {
        if (attachments.length && (!ownsUpload(target, scope) || !attachments.every(a => view.attachments.includes(a)))) {
          view.notice = uiText('附件所属会话已变化，草稿已保留。', 'Attachment ownership changed. Draft kept.');
          return;
        }
        const message = primaryState.selection?.permission === 'full' ? buildNativeAgentMessage(text, attachments) : undefined;
        const result = await primary.submit({ conversationId: target, text, attachments, message, draftRevision: revision });
        const current = store.get(target), nowLoc = extractStableLocator(current?.item, current?.owner);
        const sameOwner = current?.owner === owner || same(current?.owner, owner) && same(owner, current?.owner);
        if (store.backendEpoch() !== epoch || current !== record || !sameOwner ||
            !((!loc && !nowLoc) || sameStableLocator(loc, nowLoc))) return;
        if (result?.accepted === true || result?.unknown) {
          if (firstProjectSend && store.get(target) === record) record.item.primaryHistory = true;
          if (result.accepted) {
            clearSubmittedDraft(target, owner, loc, draft, revision);
            if (attachments.length && ownsUpload(target, scope) && same(view.uploadScope, scope)) {
              for (const attachment of attachments) {
                if (view.attachments.includes(attachment)) discardAttachment(view.attachments, attachment.id);
              }
              view.attachmentRevision++;
              view.attachmentNotice = '';
              for (const key of submittedKeys) {
                if (!clearAcceptedAttachments(key, attachments)) {
                  view.attachmentNotice = uiText('附件已发送，请刷新后核对本地草稿。', 'Attachments sent. Check the local draft after refreshing.');
                }
              }
            }
          }
        }
      } catch {
        view.notice = uiText('发送未获确认，草稿已保留。', 'Sending was not confirmed. Draft kept.');
      } finally { view.pending = false; if (alive && id === target) draw(); }
      return;
    }
    const lease = beginRuntimeSubmission(target);
    if (!lease) return;
    view.submission = lease;
    if (firstProjectSend) lease.firstRevision = revision;
    const steer = steeringInput(record, view);
    const deliveryType = steer ? held?.type ?? delivery.mode : 'prompt';
    if (steer) lease.steerIndex = record.userIndexSeq;
    view.pendingSteer = Boolean(steer);
    lease.launchEpoch = steer ? null : transportAtStart.epoch;
    view.unconfirmedPromptId = null;
    const steerCursor = record.cursor;
    // Compaction can start and finish while model or attachment reads await.
    // Finishing a stopped operation must never resume an old send intent.
    const compactionRevision = record.compactionRevision;
    const sameTurn = current => current.compactionRevision === compactionRevision && !isRuntimeCompacting(current)
      && (steer ? steeringInput(current, view) === steer : current.item.activity === 'idle');
    const locator = extractStableLocator(record.item, record.owner), selection = focusEpoch;
    const workspace = resumeWorkspace(record.item);
    const bindingDraft = bindingFirstDraft(record);
    const fromDormant = !record.owner || Boolean(view.autoResumeFlight) || bindingDraft;
    const inFlightRestore = view.autoResumeFlight;
    const scope = view.uploadScope, backendEpoch = store.backendEpoch();
    const controller = new AbortController();
    view.submitController = controller;
    let armedId, modelIntent, finishBackup, attempt, suggestionReceipt = false, accepted = false;
    const ownsBackend = () => alive && !controller.signal.aborted && store.backendEpoch() === backendEpoch && lease.current()
      && (!held || queue.has(held));
    const attached = () => held ? currentQueuedInput(held) : resend ? !controller.signal.aborted && presented() && id === target
      && focusEpoch === selection && !navigationPending() && !!currentSavedEntry(record, resend)
      : !controller.signal.aborted && view.attachments.length === attachments.length
      && (!attachments.length || ownsUpload(target, scope)
        && attachments.every(a => view.attachments.includes(a) && !a.loading && !attachmentSendBlocked(a)));
    view.guardFault = null;
    view.pending = true; view.notice = ''; view.unsent = ''; view.filesDeferred = false;
    if (!steer && !channel) {
      const run = { target, lease, epoch: backendEpoch };
      if (spokenRunCurrent(run)) {
        spokenRun = run;
        speakSendStatus(uiText('正在启动…', 'Starting…'));
      }
    }
    try {
      // The new user intent supersedes any previous replay before image I/O,
      // history hydration, or even the next fallback configuration read.
      fallback?.cancel?.(target, { dropSnapshot: true });
      playSendFlight(send); draw();
      // A first Pi launch replaces the ownerless draft. Prepare its confirmed
      // external exchanges while the registered draft still owns that history.
      const draftBridge = !record.owner && firstProjectSend && primaryState && !held && !resend
        ? await primary.preparePi(buildMessage(text, attachments, a => a.kind === 'image'), target) : null;
      if (draftBridge && (!ownsBackend() || !attached() || typeof draftBridge.message !== 'string')) return;
      if (!record.owner && record.item.provisional === true) await models?.prepareDraft?.(target);
      if (!ownsBackend() || resumeWorkspace(store.get(target)?.item) !== workspace) return;
      modelIntent = models?.captureSendIntent?.(target);
      let owner = record.owner?.sessionId ? { ...record.owner } : null;
      if (fromDormant) {
        await view.autoHistory;
        if (!ownsBackend()) return;
        if (inFlightRestore) {
          const resumed = await inFlightRestore;
          if (!ownsBackend()) return;
          if (!resumed?.ok || !resumed.owner?.sessionId) return;
          owner = { ...resumed.owner };
        } else if (!owner?.sessionId) {
          if (runtimeLifecyclePending(target)) {
            await runRuntimeLifecycleAction(target, () => {});
            if (!ownsBackend()) return;
          }
          const dormant = store.get(target);
          if (!ownsBackend() || !dormant || resumeWorkspace(dormant.item) !== workspace
            || (locator && !sameStableLocator(locator, extractStableLocator(dormant.item, dormant.owner)))) return;
          if (dormant.owner) {
            owner = dormant.item.lifecycle === 'ready' && dormant.owner.sessionId
              ? { ...dormant.owner }
              : await waitForReadyOwner(target, dormant.owner, workspace, locator, view);
          } else if (dormant.item.lifecycle === 'dormant' && !inFlightRestore) {
            const resume = () => launchRuntimeSession({ action: 'resume', conversationId: target });
            let result = await runRuntimeLifecycleAction(target, () => ownsBackend() ? resume() : { ok: false });
            // Retry only a rejected startup, never a network-ambiguous launch
            // or a prompt. Revalidate the untouched draft after the wait.
            if (firstProjectSend && result?.ok === false && result.code === 'maintenance' && !result.network) {
              const unchanged = () => ownsBackend() && id === target && active && selection === focusEpoch
                && getRuntimeTransport().epoch === transportAtStart.epoch && store.get(target) === dormant
                && !dormant.owner && dormant.item.lifecycle === 'dormant' && dormant.item.provisional
                && !dormant.item.draftUnavailable && !dormant.item.hasHistory && !dormant.item.nativeSessionId
                && !dormant.item.error && sameTurn(dormant) && attached() && textDraftKey(dormant) === firstProjectSend
                && dormant.draftRevision === revision && dormant.draft === draft;
              if (unchanged()) await new Promise(resolve => setTimeout(resolve, 600));
              if (unchanged() && !runtimeLifecyclePending(target)) {
                result = await runRuntimeLifecycleAction(target, () => unchanged() ? resume() : result);
              }
            }
            if (!ownsBackend()) return;
            if (!result?.ok) {
              if (needsProject(result?.code)) view.resumeFailure = result.code;
              else if (dormant.item.provisional) view.notice = draftStartNotice(store.get(target), result?.code)
                || runtimeActionNotice(result) || '会话尚未就绪或运行身份已变化，草稿已保留。';
              else view.resumeFailure = 'runtime_unavailable';
              return;
            }
            owner = await waitForReadyOwner(target, result.owner, workspace, locator, view);
          } else {
            return;
          }
        }
      }
      if (!ownsBackend()) return;
      if (owner && store.get(target)?.needsNativeHistory) await hydrate?.(target, owner);
      const currentRecord = store.get(target);
      if (!ownsBackend()) return;
      if (!owner?.sessionId || !same(currentRecord?.owner, owner) || !same(owner, currentRecord?.owner)
        || currentRecord.item.lifecycle !== 'ready' || !sameTurn(currentRecord)) {
        view.notice = '会话尚未就绪或运行身份已变化，草稿已保留。';
        return;
      }
      if (currentRecord.needsNativeHistory) {
        view.notice = '历史尚未同步，草稿已保留。请重试发送。';
        return;
      }
      if (attachments.length) syncAttachmentDraft(target, view);
      const modelConfirmed = modelIntent ? await modelIntent.confirm(owner) : !models?.applyDraft || await models.applyDraft(target);
      if (!ownsBackend()) return;
      if (!modelConfirmed) {
        if (held) held.preflightFailed = true;
        view.notice = '模型偏好尚未得到 Pi 确认，草稿已保留。请重新选择模型后发送。';
        return;
      }
      if (!lease.bind(owner)) return;
      if (fromDormant && active && target === id && selection === focusEpoch) onResume?.(target, owner);
      if (view.history !== view.nativeHistory?.payload) view.history = null;
      const submittedLocator = extractStableLocator(currentRecord.item, owner);
      if (!attached()) {
        view.notice = '附件尚未就绪或已变化，草稿已保留。'; return;
      }
      const imageAttachments = attachments.filter(a => a.kind === 'image');
      if (imageAttachments.length && imageBlocked(target)) {
        view.notice = '当前模型不支持图片，请移除图片或切换模型。';
        return;
      }
      // Pi's existing NDJSON transport has a 96 MiB frame budget. Detect
      // oversized image combinations before materializing their Base64.
      if (imageAttachments.reduce((bytes, a) => bytes + 4 * Math.ceil(a.size / 3), 0) >= 96 * 1024 * 1024) {
        view.notice = '图片总大小超出发送容量，请分次发送。'; return;
      }
      const currentOwner = () => {
        const current = store.get(target);
        const transport = channel ? transportAtStart : getRuntimeTransport();
        return ownsBackend() && transport.online && !transport.recovering
          && (channel || transport.epoch === transportAtStart.epoch)
          && (!modelIntent || modelIntent.current(owner)) && same(current?.owner, owner) && same(owner, current?.owner)
          && current.item.lifecycle === 'ready' && sameTurn(current);
      };
      const images = [];
      for (const image of imageAttachments) {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
          const file = await loadDraftFile(image, scope, signal);
          if (!currentOwner() || !attached()) return;
          images.push(await readNativeDraftImage(image, file, signal));
        } catch (error) {
          if (!controller.signal.aborted && currentOwner()) view.notice = error.message || '无法读取待发送的图片，草稿已保留。';
          return;
        }
        if (!currentOwner() || !attached()) return;
      }
      let command = { type: deliveryType, message: buildMessage(text, attachments, a => a.kind === 'image'),
        ...(images.length ? { images } : {}) };
      const needsRoute = primary && !steer && !held &&
        (primaryState || fromDormant && record.item.kind === 'project');
      const sameRoute = () => {
        if (!needsRoute) return true;
        const now = primary.snapshot(target, true);
        return id === target && focusEpoch === selection && now && !now.selection && !now.busy &&
          (!primaryState || draftBridge || bindingDraft ||
            now.key === primaryState.key && now.selectionRevision === primaryState.selectionRevision);
      };
      if (needsRoute) {
        if (!sameRoute()) return;
        const prepared = draftBridge || await primary.preparePi(command.message, target);
        if (!sameRoute() || !ownsBackend() || !currentOwner() || !attached()) return;
        if (typeof prepared?.message !== 'string') return;
        command.message = prepared.message;
      }
      /* P1 自动备用：发送前装配逐会话故障转移。装配内部会按会话守卫读项目
       * 配置，可能改变命令（绑上客户端生成的 requestId）；装配失败一律返回
       * null —— 这里继续走普通发送，用户输入绝不因备用配置问题丢失。
       * await 之后 owner 可能已变化：重新证明后才发送（arm 内部也有判据，
       * 但发送判据属于这里）。 */
      if (fallback && !steer) {
        try {
          const armed = await fallback.arm(target, command);
          if (armed === false) return;
          if (armed) { command = armed; armedId = command.id; }
        } catch { /* 自动备用是增强：装配异常不阻断普通发送 */ }
        if (!ownsBackend()) return;
      }
      if (!sameRoute() || !currentOwner() || !attached() || (images.length && imageBlocked(target))) {
        view.notice = '会话或附件状态已变化，草稿已保留。'; return;
      }
      if (firstProjectSend) {
        if (currentRecord.draftRevision !== revision || currentRecord.draft !== draft) {
          view.notice = '草稿已更新，请重新确认发送。'; return;
        }
        saveRuntimeDraft(firstProjectSend, draft);
        if (!beginProjectDraftSend(currentRecord.item)) {
          view.notice = '无法保存发送状态，草稿已保留。'; return;
        }
      }
      if (!currentOwner() || !attached()) {
        view.notice = '连接或附件状态已变化，草稿已保留。'; return;
      }
      const submittedKeys = attachments.length ? [view.attachmentKey, view.temporaryBackup].filter(Boolean) : [];
      view.dispatching = true; view.attachmentRevision++;
      if (active && id === target) draw();
      if (!currentOwner() || !attached()) return;
      if (!steer) {
        // One ID for startup, draft backup and settlement. Preserve the fallback's
        // ID if armed; runtimePromptId also works on non-secure LAN origins.
        if (!command.id) command = { ...command, id: held?.id ?? runtimePromptId() };
        lease.promptId = command.id;
        if (!attachments.length && !held && !resend) lease.suggestionRevision = revision;
      } else if (['project', 'worktree'].includes(currentRecord.item.kind)) {
        const run = submittedRun(currentRecord);
        lease.promptId = run?.started ? run.id : currentRecord.generationInputId;
      }
      if (held && !queue.beginDelivery(held, steer ? null : command.id)) {
        view.notice = uiText('暂存状态已变化，未发送排队消息。', 'Saved input changed. The queued message was not sent.');
        return;
      }
      if (restored && !restored.detached && !beginRecoveredDelivery(currentRecord, store.backendInstance(), restored)) {
        view.notice = uiText('无法核对暂存输入，请检查本地存储后重试。', 'Could not verify the saved input. Check local storage and retry.');
        return;
      }
      if (restored && !restored.detached && !steer) {
        rememberRecoveredDelivery(currentRecord, restored, command.id);
        attempt = view.recoveryAttempt = { entry: restored, request: command.id, owner, record: currentRecord,
          branch: currentRecord.branchEpoch, epoch: backendEpoch, editor, locator: submittedLocator };
      }
      if (spokenRun?.lease === lease && lease.promptId) {
        Object.assign(spokenRun, { requestId: lease.promptId, originalRequestId: lease.promptId, owner, branch: currentRecord.branchEpoch });
      }
      // Cursor-bound steers already wait for Pi in the registry. Local
      // capture is handled synchronously by the adapter, outside Pi.
      if (!steer && command.message.trim() !== '/gui-capture disable') {
        lease.receipt = createTurnReceipt(command, ownsBackend);
        // A recovered prompt already owns a durable copy. Only
        // trackRecoveryAttempt may replace it, including on fallback.
        if (!attempt) finishBackup = watchSubmittedPrompt(currentRecord, draft, lease, () => {
          toast(uiText('发送原文未保存。', 'Original input not saved.'), 'warn', { important: true });
        }, { saved: Boolean(held && !restored) });
      }
      // The fallback coordinator has its own submission deadline and must
      // retain cancellation authority over the entire attempt.
      const signal = fallback?.signal?.(target, armedId) ?? AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
      const result = await runtimeSessionAction({ action: 'command', owner, command, ...(steer ? { cursor: steerCursor } : {}) },
        { signal });
      // A receipt from a retired writer cannot consume the durable draft or attachments.
      const latestOwner = store.get(target)?.owner;
      if (!ownsBackend() || !same(owner, latestOwner) || !same(latestOwner, owner)) return;
      // The HTTP reply can be lost after the tagged native receipt arrived.
      let disposition = result.ok && lease.receipt ? await lease.receipt.result : result.network ? lease.receipt?.status : null;
      if (steer && result.ok) disposition = result.disposition === 'handled' || result.disposition === 'queued'
        ? result.disposition : 'unknown';
      const admitted = result.ok || ['started', 'handled', 'queued'].includes(disposition);
      if (!ownsBackend()) return;
      if (armedId) {
        const watchRetry = retry => {
          if (!ownsBackend() || getRuntimeTransport().epoch !== transportAtStart.epoch) return null;
          lease.promptId = retry.id;
          if (attempt) {
            // The rejection cleared the association. Bind the same source
            // to the replacement before its first possible native receipt.
            attempt.request = retry.id;
            view.recoveryAttempt = attempt;
            rememberRecoveredDelivery(currentRecord, attempt.entry, retry.id);
          }
          lease.settled = lease.interrupted = false;
          lease.receipt = createTurnReceipt(retry, ownsBackend);
          return lease.receipt;
        };
        const following = fallback.submissionResult?.(target, armedId, admitted && disposition !== 'unknown',
          disposition === 'rejected' ? watchRetry : undefined);
        armedId = undefined;
        if (following) disposition = await following;
        if (!ownsBackend()) return;
      }
      if (disposition === 'unknown' || disposition === 'rejected' || !admitted && result.network) {
        if (attempt?.confirmed) return;
        if (firstProjectSend && disposition === 'rejected') {
          const nativeKey = runtimeDraftKey(submittedLocator);
          if (currentRecord.draft === draft && nativeKey && !restoreRuntimeDraft(nativeKey)) saveRuntimeDraft(nativeKey, draft);
          finishProjectDraftSend(currentRecord.item, target);
        }
        view.notice = '发送未获确认，草稿已保留。';
        return;
      }
      if (admitted) {
        accepted = true;
        const sentFrom = lease.steerIndex;
        if (steer && disposition === 'handled') view.notice = uiText('扩展已处理这条消息。', 'An extension handled this message.');
        if (steer && disposition === 'queued' && !lease.settled && currentRecord.activeTurnInput === steer && currentRecord.userIndexSeq === sentFrom) {
          const previous = view.queuedInput;
          const rows = previous?.input === steer && previous.sentFrom === sentFrom ? previous.rows : [];
          const row = { type: deliveryType, message: command.message, text: draft || uiText('附件', 'Attachment') };
          view.queuedInput = { input: steer, sentFrom, rows: [...rows, row].slice(-12) };
        }
        const saveSteer = steer && disposition === 'queued' && !lease.settled && ['project', 'worktree'].includes(currentRecord.item.kind);
        const saved = !saveSteer || markPendingRun(currentRecord, draft, lease.promptId, { steer: true });
        const backedUp = attempt ? attempt.confirmed === true : finishBackup?.(disposition) !== false && saved;
        if (!backedUp) {
          view.notice = attempt ? uiText('消息已接纳，请核对暂存副本。', 'Message accepted. Check the saved copy.')
            : uiText('已发送，原文未保存。', 'Sent. Original input not saved.');
        }
        if (saveSteer && lease.interrupted) interruptPendingRun(currentRecord, lease.promptId);
        if (steer && restored && !restored.detached && backedUp && !lease.interrupted
          && ['started', 'queued', 'handled'].includes(disposition)) {
          retireSavedEntry(currentRecord, restored, view);
        }
        if (held) {
          if (!steer && !attempt && !finishBackup) settlePendingRun(currentRecord, lease.promptId);
          return backedUp;
        }
        if (resend) return;
        const cleared = attempt?.cleared ?? clearSubmittedDraft(target, owner, submittedLocator, draft, revision, restored);
        suggestionReceipt = cleared && !steer && !attachments.length;
        if (firstProjectSend) {
          clearRuntimeDraft(firstProjectSend, draft);
          finishProjectDraftSend(currentRecord.item, target);
        }
        if (attachments.length && attachments.every(a => view.attachments.includes(a))) {
          for (const a of attachments) discardAttachment(view.attachments, a.id);
          view.attachmentRevision++;
          view.attachmentNotice = '';
        }
        for (const key of submittedKeys) {
          if (!clearAcceptedAttachments(key, attachments)) view.attachmentNotice = '附件已发送，请刷新后核对本地草稿。';
        }
      } else {
        if (firstProjectSend && ['maintenance', 'auth_syncing', 'runtime_busy', 'tool_guard_unavailable',
          'stop_in_progress', 'empty_message', 'cleanup_pending', 'metadata_write_failed'].includes(result.code)) finishProjectDraftSend(currentRecord.item, target);
        view.notice = steer && result.code === 'prompt_rejected' ? 'Pi 拒绝了追加指令，草稿已保留。'
          : steer && result.code === 'stale_history' ? '任务已变化，追加指令未发送，草稿已保留。'
            : runtimeActionNotice(result) || '发送未获确认，草稿已保留。';
        if (result.code === 'tool_guard_unavailable' && owner.sessionId) {
          view.guardFault = { owner: { ...owner }, notice: view.notice };
        }
      }
    } catch {
      if (ownsBackend()) {
        view.notice = '发送未获确认，草稿已保留。';
      }
    } finally {
      try { if (armedId) fallback?.submissionResult?.(target, armedId, false); } catch { /* feedback only */ }
      if (view.submission === lease && view.notice === '发送未获确认，草稿已保留。') view.unconfirmedPromptId = lease.promptId;
      if (finishBackup?.() === false && view.submission === lease) {
        view.notice = uiText('发送原文未保存。', 'Original input not saved.');
      }
      if (!held && !restored && steer && !accepted && ownsBackend() && view.dispatching && record.draftRevision !== revision
        && draft && ['project', 'worktree'].includes(record.item.kind) && !preserveUnconfirmedSteer(record, draft)) {
        view.notice = uiText('发送原文未保存。', 'Original input not saved.');
      }
      const owned = finishSubmission(view, lease);
      promptSuggestion?.confirm(lease, owned && suggestionReceipt);
      if (owned && view.unsent) {
        const latest = store.get(target);
        view.unsent = latest?.draft && latest.draftRevision !== revision ? '新消息未发送，草稿已保留。' : '';
      }
      lease.release();
      if (owned && alive && id === target) draw();
    }
  }

  send.onclick = () => {
    if (navigationPending()) return;
    if (inlineCommandMenu?.acceptSendCommand()) return;
    if (channel) {
      if (!send.disabled && input.value.trim()) { flushCurrentDraft(id); void childAction('send', input.value.trim()); }
      return;
    }
    const target = id;
    flushCurrentDraft(target);
    const r = store.get(target), text = input.value.trim();
    const view = current();
    if (alive && active && !send.disabled && target && r && !view.pending && (text || view.attachments.length)) {
      void submitOrdinary(target, r, text, [...view.attachments]);
    }
  };
  stop.onclick = () => {
    if (stop.disabled || stop.hidden || !alive || !active) return;
    if (channel) return void childAction('stop');
    if (primaryAgentRouting()?.interrupt(id)) return;
    const record = store.get(id);
    if (isRuntimeCompacting(record)) return void stopRuntimeCompaction(record);
    owned('command', { command: { type: 'abort' } });
  };

  /** 发一个动作。target 在**开始时捕获**，响应只写 target 自己的视图态。 */
  async function action(target, payload) {
    const view = viewOf(target);
    const stopping = payload.command?.type === 'abort';
    if (stopping && view.pendingSteer && !view.dispatching) view.submitController?.abort();
    const transport = channel ? { online: true, recovering: false, epoch: null } : getRuntimeTransport();
    // Each approval already owns its in-flight state in respondToRuntimeApproval.
    // A new dialog can arrive before the previous HTTP response.
    const approval = payload.command?.type === 'extension_ui_response';
    if (channel || !alive || !transport.online || transport.recovering || (view.pending && !stopping && !approval) || (stopping && stoppingRun(store.get(target), view))) return null;
    const pendingKey = approval || stopping ? null : 'pending';
    if (stopping) {
      const record = store.get(target);
      const ids = queue.interrupt(target, record);
      if (ids.length) stoppingInputs.set(record, { owner: record.owner, branch: record.branchEpoch,
        sequence: record.cursor, turn: record.activeTurnInput, ids });
    }
    const backendEpoch = store.backendEpoch();
    if (pendingKey) view[pendingKey] = true;
    if (id === target) draw();
    try {
      const currentTransport = channel ? transport : getRuntimeTransport();
      if (!channel && (currentTransport.epoch !== transport.epoch || !currentTransport.online || currentTransport.recovering)) return null;
      const result = stopping ? await stopRuntimeTurn(store.get(target), runtimeSessionAction) : await runtimeSessionAction(payload);
      if (!result || getRuntimeTransport().epoch !== transport.epoch) return null;
      const currentOwner = store.get(target)?.owner;
      if (store.backendEpoch() !== backendEpoch || !same(currentOwner, payload.owner)
        || !same(payload.owner, currentOwner)) return null;
      // Closing one view must not prevent the shared approval store from
      // settling this exact current request for other mounted surfaces.
      if (!alive) return result;
      /* 迟到响应只更新 **target** 那一格：切到别的会话时既不改当前 DOM，
       * 也不改当前会话的 notice —— 切回去才看得到它自己的结果。 */
      view.notice = result.cancelled ? '' : runtimeActionNotice(result) || (result.ok === false ? `${result.error || '操作未完成'}${result.code ? ' (' + result.code + ')' : ''}` : '');
      return result;
    } finally {
      if (pendingKey) view[pendingKey] = false;
      if (alive && id === target) draw();
    }
  }
  /* 每个动作都把 **captured owner** 随请求带走：执行结束时再读「当前 focused」
   * 会把 A 的停止/重启打到 B 上。 */
  function owned(name, extra = {}) { const target = id, r = store.get(target); if (target && r?.owner) void action(target, { action: name, owner: { ...r.owner }, ...extra }); }

  function nativeHistoryFor(record, view) {
    const base = view.nativeHistory;
    if (!base || !matchesLocator(record?.item, base.locator)) return null;
    if (!record.owner) return record === base.record ? base : null;
    const change = observationChange(base.payload.origin, observeHistory(record));
    if (change === 'handoff' || change === 'branch') return null;
    if (change === 'starting') Object.assign(base.payload.origin, observeHistory(record));
    return base;
  }

  function hydrateReading(view, record) {
    const owner = view.hydrationOwner = { ...record.owner };
    view.hydrationRecord = record;
    view.hydrationCursor = record.cursor;
    view.hydrationTransport = getRuntimeTransport().epoch;
    view.hydrationFailed = false;
    void hydrate(owner.conversationId, owner).catch(() => false).then(() => {
      // A failed hydration need not publish a new frame. Offer an explicit
      // recheck in that case, never on every idle render during startup.
      const history = view.history;
      if (!alive || view.hydrationOwner !== owner || store.get(owner.conversationId) !== record
        || !same(owner, record.owner) || !record.needsNativeHistory
        || view.hydrationTransport !== getRuntimeTransport().epoch || view.hydrationCursor !== record.cursor) return;
      view.hydrationFailed = true;
      if (history?.page && !history.check && history.source !== 'verified') {
        historyPages.fail(history);
        if (active && current() === view) draw();
      }
    });
  }

  function loadOrdinaryHistory() {
    const record = store.get(id), view = current();
    if (!record) return;
    const transport = getRuntimeTransport();
    if (!transport.online || transport.recovering) return;
    if (view.history?.page) void historyPages.verify(view, record);
    if (record.owner) {
      const owner = record.owner;
      // Side-menu resume, restart and renderer reconnect bind the same native
      // history cut as first-send resume; none starts another turn.
      // Recover startup gaps in new drafts without re-reading capped transcripts.
      if (hydrate && (record.needsNativeHistory || hasRuntimeStartupGap(record)) && owner.sessionId && record.item.lifecycle === 'ready'
        && record.item.activity === 'idle' && (view.hydrationRecord !== record || !same(owner, view.hydrationOwner)
          || view.hydrationCursor !== record.cursor || view.hydrationTransport !== transport.epoch)) {
        hydrateReading(view, record);
      }
      // While a resumed historical session is still starting, keep displaying
      // its verified native history immediately so switching back never flashes blank.
      if (record.item.lifecycle !== 'starting' || !record.needsNativeHistory || view.history || view.pendingHistory
        || view.autoHistoryRecord === record
        || (view.autoHistoryAttemptRecord === record && view.autoHistoryAttemptEpoch === focusEpoch)) return;
      const locator = extractStableLocator(record.item, record.owner);
      if (!locator) return;
      view.autoHistoryAttemptRecord = record;
      view.autoHistoryAttemptEpoch = focusEpoch;
      view.autoHistoryRecord = record;
      view.autoHistory = loadHistory(locator, null, { ordinary: true });
      return;
    }
    if (record.item.lifecycle !== 'dormant' || record.item.hasHistory === false || view.history?.page
      || view.pendingHistory || view.autoHistoryRecord === record
      || (view.autoHistoryAttemptRecord === record && view.autoHistoryAttemptEpoch === focusEpoch)) return;
    const locator = extractStableLocator(record.item, null);
    if (!locator) return;
    // A failure may retry on explicit selection, never on background redraws.
    view.autoHistoryAttemptRecord = record;
    view.autoHistoryAttemptEpoch = focusEpoch;
    view.autoHistoryRecord = record;
    view.autoHistory = loadHistory(locator, null, { ordinary: true });
  }

  /** 只读历史不启动运行。请求归属、缓存键、结果归属都用 captured target。 */
  /* 历史读取这条路径自己会写的全部提示 —— 成功读取只允许清掉它们，
   * 不许碰别的功能（附件恢复、发送纪律）写下的 notice。 */
  const HISTORY_READ_NOTICES = [
    '暂时无法读取子会话历史，请刷新记录重试。',
    '暂时读不到原生历史。请重试恢复，或新建对话。',
    '读取历史失败。',
    '会话历史身份已变化，请重新搜索。',
  ];

  function cancelHistoryRead(view) {
    view.historyToken++;
    view.historyController?.abort();
    view.historyController = null;
    view.pendingHistory = false;
  }

  function leaveHistory(view) {
    view.returnToLiveIntent = false;
    historyPages.cancel(view.history);
    // View earlier belongs to the visit that requested focus. A background
    // dormant read can still populate its own cache while the user is away.
    if (view.pendingHistory && view.earlierScope) cancelHistoryRead(view);
  }

  async function loadHistory(expectedLocator = null, search = null, { ordinary = false, earlier = false } = {}) {
    const target = id;
    if (!target || !channelCurrent()) return;
    const view = viewOf(target);
    if (view.pendingHistory && !search) return;
    if (!ordinary) view.returnToLiveIntent = false;
    view.historyController?.abort();
    if (!channel) historyPages.cancel(view.history);
    const record = store.get(target), stamp = historyStamp(record), backendEpoch = store.backendEpoch();
    const transport = getRuntimeTransport();
    const openWithoutMatch = !channel && search && !search.match;
    const preferBranch = openWithoutMatch && historyPages.canVerify(record);
    // A search ordinal belongs to the saved snapshot. A title-only open
    // cannot use a saved sibling whose conflict is already known.
    const branchOnly = (earlier || openWithoutMatch) && historyPages.needsActiveBranch(view, record, expectedLocator);
    const prior = view.history;
    const savedSearch = branchOnly && earlier && prior?.searchSnapshot && prior.completeSnapshot
      && sameStableLocator(expectedLocator, view.historyLocator);
    const keepPage = branchOnly && prior?.page && prior.source === 'verified' && view.historyRecord === record
      && sameStableLocator(expectedLocator, view.historyLocator) && transport.online && !transport.recovering
      && prior.transport === transport.epoch && !observationChange(prior.origin, observeHistory(record));
    if (expectedLocator && !earlier && !keepPage) view.history = null;
    view.locateNotice = '';
    const controller = view.historyController = new AbortController();
    const origin = view.readOrigin = { ...observeHistory(record), transport: transport.epoch };
    view.historyRecord = record; view.historyStamp = stamp;
    view.earlierScope = earlier ? pageScope(record) : null;
    view.searchCut = !channel && search ? searchCut(record) : null;
    view.historyFocused = record?.item?.focused;
    view.historyLocator = expectedLocator && { ...expectedLocator };
    view.autoHistoryOrdinary = ordinary === true;
    const token = ++view.historyToken;
    let succeeded = false;
    view.pendingHistory = true; if (id === target) draw();
    try {
      const branch = branchOnly || preferBranch ? await historyPages.readBranch(record, expectedLocator, controller) : null;
      if (!branchOnly && preferBranch && !branch?.ok && (controller.signal.aborted || !alive || !active || id !== target
        || search.visit !== focusEpoch || getRuntimeTransport().epoch !== origin.transport)) return;
      // A saved search snapshot may predate a disk change. Lifting the conflict
      // requires a fresh saved read after the active branch was confirmed.
      const searchScope = savedSearch && branch?.ok ? historyPages.savedReadScope(record) : null;
      const searchRead = searchScope ? await boundedHistoryRead(controller.signal,
        signal => fetchRuntimeHistory(target, { signal })) : null;
      const savedScope = !channel && !branchOnly && !branch?.ok ? historyPages.savedReadScope(record) : null;
      let verifiedSearch = false;
      let result = branchOnly || branch?.ok ? branch
        : await boundedHistoryRead(controller.signal, signal => fetchRuntimeHistory(target, { signal }));
      // A search ordinal belongs to the saved file. Use the verified live
      // branch only when every retained message (including that hit) agrees.
      if (!channel && search?.match && !branch && result?.ok && Array.isArray(result.messages) &&
          result.sessionId === expectedLocator?.nativeSessionId && sameStableLocator(result.locator, expectedLocator) &&
          !controller.signal.aborted && search.visit === focusEpoch && historyPages.canVerify(record) &&
          primaryAgentRouting()?.snapshot(target, true)) {
        const activeBranch = await historyPages.readBranch(record, expectedLocator, controller);
        if (activeBranch?.ok && activeBranch.messages.length === result.messages.length &&
            result.messages.every((row, i) => row.messageId && ['messageId', 'userIndex', 'role', 'text']
              .every(key => activeBranch.messages[i][key] === row[key]))) {
          result = activeBranch;
          verifiedSearch = true;
        }
      }
      /* 代次对不上（同一会话又发了一次）或已销毁 → 丢弃这个响应。 */
      const latest = store.get(target);
      if (!alive || !channelCurrent() || view.historyToken !== token || !latest || store.backendEpoch() !== backendEpoch
        || search && search.visit !== focusEpoch && (latest.owner || id === target && active)
        || (ordinary
          ? !matchesLocator(latest.item, expectedLocator) || (latest.owner && !latest.needsNativeHistory)
          : latest !== record || historyStamp(latest) !== view.historyStamp)) return;
      if (result?.ok !== true || !Array.isArray(result.messages)) {
        if (store.backendEpoch() !== backendEpoch) return;
        if (channel) view.notice = '暂时无法读取子会话历史，请刷新记录重试。';
        else view.notice = result.code === 'history_unavailable' ? '暂时读不到原生历史。请重试恢复，或新建对话。' : '读取历史失败。';
        return;
      }
      if (expectedLocator && (!matchesLocator(latest.item, expectedLocator)
        || result.sessionId && result.sessionId !== expectedLocator.nativeSessionId
        || !result.locator || Object.keys(expectedLocator).some(key => result.locator[key] !== expectedLocator[key]))) {
        if (store.backendEpoch() === backendEpoch) {
          view.history = null; view.notice = '会话历史身份已变化，请重新搜索。';
        }
        return;
      }
      const payload = { origin, messages: result.messages, truncated: result.truncated === true,
        messagesTruncated: result.messagesTruncated, sessionId: result.sessionId,
        toolSummary: result.toolSummary || null, execution: result.execution || null, match: search?.match || null };
      // A recent search hit has no page yet. Compare its saved rows before
      // displaying the active branch, but never use the older search snapshot
      // as proof that the disk still agrees.
      if (searchRead?.ok === true && Array.isArray(searchRead.messages)
        && expectedLocator && sameStableLocator(searchRead.locator, expectedLocator)
        && searchRead.sessionId === expectedLocator.nativeSessionId) {
        historyPages.compareSaved(view, latest, searchRead, searchScope, branch);
      }
      if (savedScope && !verifiedSearch) payload.completeSnapshot = historyPages.savedSnapshot(result, savedScope);
      /* 只写 **target** 的历史：中央已经切到别的会话时，B 的 DOM 一个字都不动。 */
      payload.page = earlier ? { from: 0 } : retainedHistoryPage(payload);
      if (branch?.ok || verifiedSearch) payload.source = 'verified';
      if (!channel && search && !payload.page) payload.searchSnapshot = true;
      if (earlier) payload.returnToLive = true;
      view.history = payload;
      if (!channel && payload.page) historyPages.begin(view, latest, Boolean(branch?.ok));
      succeeded = true;
      /* 成功的历史读取只清**历史读取自己**的失败提示。历史上这里是无条件清空，
       * 会把同时异步完成的附件草稿恢复降级提示（P2）一起吃掉 —— 用户因此以为
       * 丢掉的附件从未存在过。 */
      if (HISTORY_READ_NOTICES.includes(view.notice)) view.notice = '';
      view.historyPosition = null;
      if (!channel && expectedLocator && (!latest.owner || latest.needsNativeHistory)) {
        // A successful explicit search read is the same proven dormant cache;
        // returning to its row must not discard it and issue another read.
        view.autoHistoryRecord = latest;
        view.nativeHistory = { record: latest, payload, locator: expectedLocator };
      }
      if (channel) {
        // A native snapshot read with no writer is a proven prefix of a later
        // runtime, not a guessed overlap with its deltas. Never concatenate a
        // snapshot captured from the same live runtime (that would duplicate it).
        view.childHistoryBase = !record?.owner && Array.isArray(payload.execution?.timeline)
          ? { record, blocks: payload.execution.timeline.map((block, index) => ({ ...block, id: 'child-history:' + index })) }
          : null;
      }
      return true;
    } catch {
      if (alive && view.historyToken === token && store.backendEpoch() === backendEpoch) {
        view.notice = channel ? '暂时无法读取子会话历史，请刷新记录重试。' : '读取历史失败。';
      }
    }
    finally {
      if (view.historyToken === token) {
        view.pendingHistory = false;
        view.historyController = null;
        if (ordinary && !succeeded && view.autoHistoryRecord === record) view.autoHistoryRecord = null;
      }
      if (alive && id === target && view.historyToken === token) {
        draw();
        if (earlier && active && succeeded && view.historyToken === token) focusHistoryPage();
        if (!channel && succeeded && view.history?.page) void historyPages.verify(view, store.get(target));
      }
    }
  }

  function syncFeedbackVisibility() {
    // A storage warning needs immediate attention while editing. Restore the
    // previous feedback when the warning clears, without losing its state.
    const storage = !draftNotice.hidden, transport = getRuntimeTransport(), view = current();
    notice.hidden = storage;
    restartGuard.textContent = uiText('重启当前会话', 'Restart this session');
    restartGuard.hidden = storage || !transport.online || transport.recovering
      || notice.textContent !== runtimeNoticeText(view.notice) || !canRestartGuard(store.get(id), view);
    retryResume.hidden = storage || !view.resumeFailure || view.historyOnly
      || !transport.online || transport.recovering || Boolean(store.get(id)?.owner) || view.autoResuming;
    modelNotice.hidden = storage || !!notice.textContent || !modelNotice.textContent;
    locateNotice.hidden = storage || !!notice.textContent || !modelNotice.hidden || !locateNotice.textContent;
    state.hidden = storage || !!notice.textContent || !modelNotice.hidden || !locateNotice.hidden || !stateText.data;
  }

  function drawSubmissionNotice(record, view, childNotice = '') {
    const transport = getRuntimeTransport();
    // Either HTTP or the structured preflight response can arrive first.
    // Keep the independent draft fact, not a contradictory second error.
    const rejected = view.notice === '发送未获确认，草稿已保留。' && view.unconfirmedPromptId
      && record?.generationFailure?.preflightId === view.unconfirmedPromptId;
    const reading = view.autoResuming && view.autoHistoryOrdinary && HISTORY_READ_NOTICES.includes(view.notice);
    const text = [
      view.resumeFailure && !view.historyOnly && !record?.owner && transport.online && !transport.recovering
        ? workspaceChanged(view.resumeFailure) ? uiText('工作区已变化，请选择项目开始新对话', 'Workspace changed. Choose a project for a new chat.')
          : view.resumeFailure === 'workspace_unavailable' ? uiText('项目目录不可用', 'Project folder unavailable')
          : uiText('会话恢复失败', 'Session recovery failed') : '',
      record?.item.draftUnavailable ? uiText('草稿不可用', 'Draft unavailable') : '',
      view.filesDeferred ? uiText('附件未添加。请等发送结果确认后重新添加。', 'Files were not added. Add them again after sending is confirmed.') : '',
      runtimeNoticeText(view.attachmentNotice),
      rejected || reading ? '' : runtimeNoticeText(view.notice),
      view.pendingSteer ? uiText('正在确认追加指令…', 'Confirming follow-up instruction…') : '',
      runtimeNoticeText(view.unsent),
      childNotice,
    ].find(Boolean) || '';
    const visible = record?.item.compactionUnconfirmed && isRuntimeCompacting(record) ? '' : text;
    if (notice.textContent !== visible) notice.textContent = visible;
    if (!channel && id) syncFeedbackVisibility();
  }

  let retryButton = null, retryFailure = null;
  function drawGenerationRetry(record, view) {
    const failure = record?.generationFailure;
    const outcome = failure?.retryInput && view.timeline.outcomeNodes.get(failure.retryInput.id + ':' + failure.attemptId)?.node;
    const canRetry = outcome && output.contains(outcome) && outcome.dataset.state === 'failed' && record.item.error === 'generation_failed' && record.item.activity === 'idle'
      && record.timeline.at(-1) === failure.retryInput && !record.pendingEdit && !record.needsNativeHistory
      && !view.pendingHistory && !view.history && !view.attachments.length && !input.value && !send.disabled
      && !fallback?.active?.(id);
    if (retryButton && (!canRetry || failure !== retryFailure)) {
      retryButton.remove(); retryButton = null; retryFailure = null;
    }
    if (!canRetry) return;
    const retryLabel = uiText('重试发送', 'Retry sending');
    if (retryButton) {
      if (retryButton.textContent !== retryLabel) retryButton.textContent = retryLabel;
      return;
    }
    const target = id;
    const button = el('button', 'btn tiny rtc-retry-generation', retryLabel);
    button.type = 'button';
    button.onclick = () => {
      if (!alive || !active || id !== target || button !== retryButton || store.get(target) !== record
        || record.generationFailure !== failure || input.value || view.attachments.length || send.disabled) return;
      // Re-enter the normal send path, including model confirmation, draft
      // persistence and rejection handling. Never replay without a user click.
      input.value = failure.retryInput.text;
      failure.retryInput = null;
      if (document.activeElement === button) input.focus({ preventScroll: true });
      drawGenerationRetry(record, view);
      input.oninput();
      send.click();
    };
    retryButton = button; retryFailure = failure;
    outcome.append(button);
  }

  function waitingForOutput(record, view) {
    return !channel && active && getRuntimeTransport().frozenAt === null
      && waitingForReply(record, view) && !isRuntimeCompacting(record);
  }

  function currentPhase(record, view, transport, primaryState = null) {
    const compacting = isRuntimeCompacting(record) && record.item.lifecycle === 'ready';
    const alreadyVisible = compacting && executionSource(view.timeline, record).snapshot?.items?.some(item =>
      item.kind === 'compaction' && item.status === 'running' && view.timeline.execution.has(item.turnId));
    return conversationPhase(record, view, {
      blocked: !transport.online || transport.recovering,
      launching: active && view.submission?.current() && view.submission.launchEpoch === transport.epoch,
      waiting: waitingForOutput(record, view),
      compacting,
      compactText: compacting ? runtimeCompactionStatus(record, { alreadyVisible }) : '',
      recovery: runnerExited(record),
      fallbackBusy: fallback?.active?.(id),
      primaryState,
      attributed: () => {
        const failure = record.generationFailure;
        if (!failure) return record.timeline.at(-1)?.state === 'error';
        return failure.attemptId && record.timeline.some(block =>
          store.turnSettlement(record, block)?.attemptId === failure.attemptId);
      },
    });
  }

  /* 仅以当前会话真实的思考协议状态为依据：工具执行、审批等待、正文生成、
   * 启动/恢复连接、停止、错误、历史视图和空闲均返回 false。 */
  function isSessionThinking(item, record, view) {
    if (!alive || !active || !channelCurrent()) return false;
    if (view?.history || view?.pendingHistory || view?.pendingStop || !item || item.error) return false;
    if (record?.approvals?.length || getRuntimeTransport().frozenAt !== null) return false;
    if (item.lifecycle !== 'ready' || item.activity !== 'running') return false;
    if (record?.tools?.some(t => t.state === 'running' || t.state === 'waiting')) return false;
    return record?.thinkingActive === true;
  }

  function setState(text, runCue = false) {
    // Keep recovery, history and Stop semantics; only the dedicated region
    // announces send cues. Their visual text is still available to navigate.
    if (!channel) {
      if (runCue && state.getAttribute('aria-live') !== 'off') state.setAttribute('aria-live', 'off');
      if (!runCue) state.removeAttribute('aria-live');
    }
    if (stateText.data !== text) stateText.data = text;
    if (!channel) state.hidden = !text;
  }

  function saveScroll() {
    if (!id) return;
    const view = current();
    if (!view.history) {
      scrollTops.set(id, captureOutput());
      return;
    }
    view.historyPosition = { history: view.history, bookmark: captureOutput(), top: output.scrollTop,
      match: output.dataset.historyMatch, state: output.dataset.historyMatchState };
  }
  function matchesLocator(item, locator) {
    return Boolean(item && locator) && item.conversationId === locator.conversationId && item.nativeSessionId === locator.nativeSessionId
      && ['projectId', 'workspaceId', 'workspaceEpoch'].every(key => item.workspace?.[key] === locator[key]);
  }
  /* 仅在输入区展示真正需要用户关注或处理的模型/思考异常状态。 */
  const COMPOSER_MODEL_NOTICE_STATES = new Set(['read-failed', 'stale', 'invalid', 'unknown']);

  function drawModels(record, view) {
    const blockingHistory = isBlockingHistory(view);
    const liveModels = Boolean(models && record?.owner && !blockingHistory);
    const canConfigure = Boolean(models && !record?.owner && record?.item.provisional === true
      && record.item.lifecycle === 'dormant');
    modelRow.hidden = !liveModels && !canConfigure;
    modelPicker.button.hidden = !liveModels && !canConfigure;
    if (!liveModels) {
      modelSelect.disabled = thinkingSelect.disabled = true;
      modelNotice.textContent = canConfigure ? models.get(id)?.notice || '' : '';
      modelNotice.hidden = !modelNotice.textContent;
      modelPicker.sync();
      return;
    }
    const data = models.get(id), identity = model => JSON.stringify({ providerId: model.providerId || model.provider, modelId: model.modelId || model.id });
    const selected = data?.model ? identity(data.model) : '';
    const options = [...(data?.models || [])];
    if (data?.model && !options.some(model => identity(model) === selected)) options.unshift(data.model);
    const signature = JSON.stringify(options);
    if (modelSelect.dataset.options !== signature) {
      modelSelect.dataset.options = signature; modelSelect.replaceChildren();
      const empty = el('option', '', '模型暂不可用'); empty.value = ''; modelSelect.append(empty);
      for (const model of options) { const option = el('option', '', `${model.name || model.id || model.modelId} · ${model.providerId || model.provider}`); option.value = identity(model); modelSelect.append(option); }
    }
    modelSelect.value = selected;
    const availability = data?.availability || thinkingAvailability(data || {});
    const levels = availability.levels;
    if (thinkingSelect.dataset.options !== JSON.stringify(levels)) {
      thinkingSelect.dataset.options = JSON.stringify(levels); thinkingSelect.replaceChildren();
      const empty = el('option', '', '暂不可用'); empty.value = ''; thinkingSelect.append(empty);
      for (const level of levels) { const option = el('option', '', level); option.value = level; thinkingSelect.append(option); }
    }
    thinkingSelect.value = levels.includes(data?.thinkingLevel) ? data.thinkingLevel : '';
    thinkingSelect.options[0].textContent = availability.label || '暂不可用';
    thinkingSelect.title = availability.detail;
    const disabled = !record?.owner || record.item.lifecycle !== 'ready' || view.pending || data?.pending || blockingHistory;
    modelSelect.disabled = disabled || !options.length;
    thinkingSelect.disabled = disabled || availability.state !== 'ready';
    const detail = COMPOSER_MODEL_NOTICE_STATES.has(availability.state) ? availability.detail : '';
    modelNotice.textContent = [data?.notice, detail].filter(Boolean).join(' ');
    modelNotice.hidden = !modelNotice.textContent;
    modelPicker.sync();
  }

  /* ---------- 执行时间线渲染 ----------
   *
   * block 顺序来自 runtime-store（实时）或 server 的历史投影；本模块只按这个
   * 顺序放节点，不按「计划/思考/工具」类别重新排序。节点按 block.id 缓存，
   * 流式更新只改变化的块；展开状态按会话存，切换回来时恢复。
   */
  const TOOL_STATUS = { running: 'running', waiting: 'running', success: 'success', error: 'error', incomplete: 'incomplete', interrupted: 'interrupted' };
  const LEGACY_STATE = { running: 'running', waiting: 'waiting', success: 'done', error: 'error', incomplete: 'interrupted', interrupted: 'interrupted' };
  const thinkingStateText = value => ({
    streaming: uiText('生成中', 'Generating'),
    returned: uiText('已返回', 'Returned'),
    complete: uiText('已完成', 'Completed'),
    error: uiText('发生错误', 'Error'),
    interrupted: uiText('已中断', 'Interrupted'),
  }[value] || '');

  function toolEntryOf(tool, frozen) {
    const name = typeof tool?.name === 'string' ? tool.name : '';
    const { label, known } = labelFor(name);
    const summary = summaryText(tool?.summary, label, frozen);
    return {
      id: String(tool?.id || ''),
      name,
      label,
      known,
      summary,
      runtimeSummary: summary,
      args: null,
      details: null,
      output: '',
      resultLine: '',
      detailState: 'restricted',
      status: frozen ? 'unknown' : TOOL_STATUS[tool?.state] || 'unknown',
      waiting: tool?.waiting === true,
      durationMs: Number.isFinite(tool?.durationMs) ? tool.durationMs : null,
      diffStat: null,
      gitStat: null,
      truncated: null,
    };
  }

  function runtimeOwnerOf(record) {
    return record?.owner && typeof record.owner === 'object' ? { ...record.owner } : null;
  }

  /* 结果未知时的事务恢复：先按原 requestId 向**当前 owner** 读权威状态。
   * accepted 才应用新消息；failed 才释放 UI 里的 pending；其余保持未确认，
   * 不伪造“已发送”或“已恢复”。 */
  async function recoverRuntimeEdit(owner, conversationId, requestId, pending) {
    /* The captured owner, not the live store owner: retirement rotates
     * runtimeGeneration, and the receipt belongs to the pre-retire identity the
     * editor was opened with. The backend re-verifies workspace and session. */
    const activeOwner = runtimeOwnerOf(store.get(conversationId)) || owner;
    let status = null;
    try { status = await runtimeEditRecover(owner, requestId); } catch { return null; }
    if (status?.state === 'accepted') {
      clearPendingMessageEdit(requestId);
      if (pending) {
        const text = pending?.editText ?? pending?.target?.text ?? '';
        store.applyUserEdit(conversationId, activeOwner, pending, { text, entryId: status.result?.newEntryId });
      } else if (hydrate && activeOwner?.sessionId) {
        void hydrate(conversationId, activeOwner).catch(() => {});
      }
      refreshRuntimeViews();
    } else if (status?.state === 'failed' || status?.state === 'recovery_required' || status?.state === 'stale_session') {
      if (status.result?.isolated === true) retainMessageEditDraft(requestId);
      else clearPendingMessageEdit(requestId);
      if (pending) store.cancelUserEdit(conversationId, activeOwner, pending);
      if ((!pending || status.state === 'recovery_required' || status.state === 'stale_session') && hydrate && activeOwner?.sessionId) {
        void hydrate(conversationId, activeOwner).catch(() => {});
      }
      if (!pending || status.state === 'recovery_required' || status.state === 'stale_session') refreshRuntimeViews();
    }
    /* 隔离卸载旧时间线后编辑器已不在，清理重试入口不能跟着消失。 */
    offerCleanupRetry(status, () => recoverRuntimeEdit(owner, conversationId, requestId, pending));
    return status;
  }

  function showRuntimeEditRecovery(owner, conversationId, requestId, pending, notify) {
    const sync = async () => {
      const status = await recoverRuntimeEdit(owner, conversationId, requestId, pending);
      if (status?.state === 'accepted') { notify(''); return; }
      if (status?.state === 'failed' || status?.state === 'recovery_required' || status?.state === 'stale_session') {
        notify(messageEditErrorText(status.result?.code || status.state));
        return;
      }
      notify(messageEditErrorText('recovery_pending'));
    };
    toast(messageEditErrorText('acceptance_unknown'), 'error', {
      action: { label: '重新同步', run: sync },
    });
  }

  let resumedEditRequestId = null;
  /* 渲染器刷新后，未解决事务的 requestId 还在 sessionStorage 里。切回目标
   * conversation 时用原 requestId 查一次；仍未解决就显示“重新同步”入口。
   * 作用域不匹配（别的会话、别的 backend 代次）时不动记录。 */
  async function resumeRuntimePendingEdit(conversationId) {
    if (channel || !conversationId) return;
    const record = readPendingMessageEdit({ kind: 'runtime', conversationId });
    if (!record || record.scope?.kind !== 'runtime' || record.scope.conversationId !== conversationId) return;
    /* The persisted transaction owner, not the live snapshot: retirement
     * rotates runtimeGeneration, and only the original owner may retry the
     * cleanup that already started. */
    const owner = record.owner || runtimeOwnerOf(store.get(conversationId));
    if (!owner) return;
    const resumed = await resumePendingMessageEdit({
      scope: { kind: 'runtime', conversationId, sessionId: owner.sessionId, backendInstance: owner.backendInstance },
      status: requestId => runtimeEditStatus(owner, requestId),
      onSettled: () => refreshRuntimeViews(),
    });
    if (!resumed || !['acceptance_unknown', 'recovery_pending'].includes(resumed.state)) return;
    if (resumedEditRequestId === record.requestId) return;
    resumedEditRequestId = record.requestId;
    const notify = text => {
      const target = viewOf(conversationId);
      if (!target) return;
      target.notice = text || '';
      draw();
    };
    showRuntimeEditRecovery(owner, conversationId, record.requestId, null, notify);
  }

  function currentEditBlock(record, owner, block) {
    return store.get(owner.conversationId) === record && same(owner, record.owner)
      && !record.needsNativeHistory && record.timeline.includes(block);
  }

  function editTargetIdle(record, view) {
    const transport = getRuntimeTransport();
    return alive && active && id === record.item.conversationId && !view.history && !view.pendingStop
      && transport.online && !transport.recovering && record.item.lifecycle === 'ready'
      && record.item.activity === 'idle' && !record.approvals.length && !isRuntimeCompacting(record)
      && !runtimeSubmissionPending(id);
  }

  function canEditUserMessage(record, view) {
    // A live agent_start can precede the corresponding activity snapshot.
    return Boolean(record?.owner) && !record.needsNativeHistory && record.settled !== false
      && !(record.queueCount > 0) && editTargetIdle(record, view);
  }

  async function preflightRuntimeMessage(record, owner, block, kind) {
    const targetEntryId = block.messageId;
    const result = await runtimeEditPreflight(owner, { userIndex: block.userIndex, kind });
    if (!currentEditBlock(record, owner, block) || result?.ok
        && targetEntryId && result.entryId !== targetEntryId) return { ok: false, code: 'stale_history' };
    return result;
  }

  function openRuntimeUserEdit(row, block, record, notify) {
    if (channel) return null;
    const owner = runtimeOwnerOf(record);
    if (!owner || !Number.isInteger(block.userIndex)) return null;
    const conversationId = record.item.conversationId;
    const textEl = row.querySelector('.rtc-history-user-text');
    const actions = row.querySelector('.message-actions');
    let pendingRef = null;
    const view = viewOf(conversationId);
    if (!canEditUserMessage(record, view) || !currentEditBlock(record, owner, block)) return null;
    // Unsubmitted edits never enter the composer or persistent request log.
    // A new owner/branch receives a fresh bucket even if Store reused a row.
    const epoch = store.backendEpoch(), branch = record.item.execution?.branchEpoch;
    if (!same(view.editDrafts?.owner, owner) || !same(owner, view.editDrafts?.owner)
      || view.editDrafts.epoch !== epoch || view.editDrafts.branch !== branch) {
      view.editDrafts = { epoch, branch, owner, drafts: new Map() };
    }
    const editor = openMessageEditor({
      navigationDrafts: view.editDrafts.drafts,
      isNavigationCurrent: () => alive && active && id === conversationId
        && epoch === store.backendEpoch() && branch === record.item.execution?.branchEpoch
        && currentEditBlock(record, owner, block),
      text: block.text,
      userIndex: block.userIndex,
      hasImages: block.hasImages === true,
      /* Runtime 时间线不投影图片，文本也可能被截断；身份仍由首次 preflight
       * 的 entryId/parentId/leafId/sessionId 锁定，这里只放宽文本/图片的
       * 前端交叉核对，不放宽事务目标。 */
      imageStateKnown: false,
      textTruncated: block.truncated === true,
      kind: 'edit',
      mount: row,
      originals: [textEl, actions].filter(Boolean),
      returnFocus: actions?.querySelector('.message-edit'),
      pendingScope: { kind: 'runtime', conversationId, backendInstance: owner.backendInstance },
      pendingOwner: owner,
      isTargetIdle: () => row.isConnected && canEditUserMessage(record, view) && currentEditBlock(record, owner, block),
      onClose: () => { view.messageEditor = null; },
      preflight: ({ kind }) => preflightRuntimeMessage(record, owner, block, kind),
      resend: async payload => {
        if (!currentEditBlock(record, owner, block)) return { ok: false, code: 'stale_history' };
        const pending = store.beginUserEdit(conversationId, owner, block.userIndex);
        if (!pending) return { ok: false, code: 'stale_history' };
        pending.editText = payload.text;
        pendingRef = pending;
        let result;
        try { result = await runtimeEditResend(owner, payload); }
        catch { result = { ok: false, code: 'network', network: true }; }
        /* 传输失败不等于事务失败：按 requestId 读权威状态，避免双发。 */
        if (!result?.ok && (result?.network === true || result?.code === 'network')) {
          const resolved = await resolveEditAcceptance(id => runtimeEditStatus(owner, id), payload.requestId);
          result = resolved || { ok: false, code: 'acceptance_unknown' };
        }
        if (!result?.ok) {
          /* 未确认时保留 pending：迟到的 message_start 仍应就地更新目标，
           * 而不是再追加一条用户消息。 */
          if (!result?.unresolved) store.cancelUserEdit(conversationId, owner, pending);
          return result;
        }
        const acceptedText = typeof result.text === 'string' ? result.text : payload.text;
        store.applyUserEdit(conversationId, owner, pending, { text: acceptedText, entryId: result.newEntryId });
        refreshRuntimeViews();
        return result;
      },
      readStatus: requestId => runtimeEditStatus(owner, requestId),
      recover: requestId => recoverRuntimeEdit(owner, conversationId, requestId, pendingRef),
      onRecovered: () => {
        const latest = runtimeOwnerOf(store.get(conversationId)) || owner;
        if (!pendingRef && hydrate && latest?.sessionId) void hydrate(conversationId, latest).catch(() => {});
        refreshRuntimeViews();
      },
    });
    if (editor) view.messageEditor = editor;
    return editor;
  }

  async function regenerateRuntimeTurn(button, userIndex, record, notify) {
    if (channel) return;
    const owner = runtimeOwnerOf(record);
    if (!owner || !Number.isInteger(userIndex) || button?.disabled) return;
    if (messageEditorBusy()) { notify('请先完成当前的编辑操作。'); return; }
    /* 同一时刻只允许一个编辑事务：先收起已打开的就地编辑器。 */
    closeMessageEditor({ restore: true, focus: false });
    const conversationId = record.item.conversationId;
    /* 点击时这一轮对应的用户 block；preflight 必须指向同一条消息。 */
    const target = Array.isArray(record?.timeline)
      ? record.timeline.find(block => block?.kind === 'user' && block.userIndex === userIndex)
      : null;
    if (!target) { notify(messageEditErrorText('stale_history')); return; }
    if (button) button.disabled = true;
    try {
      const pre = await preflightRuntimeMessage(record, owner, target, 'regenerate');
      const busy = isEditInProgress(pre);
      if (!pre?.ok || busy) {
        if (busy) {
          const pendingRecord = readPendingMessageEdit({ kind: 'runtime', conversationId });
          if (pendingRecord && pendingRecord.scope?.kind === 'runtime'
            && pendingRecord.scope.conversationId === conversationId) {
            showRuntimeEditRecovery(owner, conversationId, pendingRecord.requestId, null, notify);
            return;
          }
          notify(messageEditErrorText('edit_in_progress'));
          return;
        }
        notify(messageEditErrorText(pre?.code)); return;
      }
      if (pre.canEdit !== true) { notify(messageEditErrorText(pre.reason)); return; }
      const textOk = target.truncated === true
        ? typeof pre.text === 'string' && (pre.text.startsWith(target.text)
          || boundText(pre.text, MAX_USER_TEXT).text === target.text)
        : pre.text === target.text;
      if (!textOk) { notify(messageEditErrorText('stale_history')); return; }
      if (pre.hasToolsAfter === true) {
        const confirmed = await confirmModal({
          title: '重新生成',
          message: '重新发送会替换后续对话，之前已经执行的文件修改和命令操作不会自动撤销。',
          okText: '重新生成',
          cancelText: '取消',
        });
        if (confirmed !== true) return;
      }
      if (!currentEditBlock(record, owner, target)) { notify(messageEditErrorText('stale_history')); return; }
      if (!editTargetIdle(record, viewOf(conversationId))) { notify(messageEditErrorText('runtime_busy')); return; }
      const pending = store.beginUserEdit(conversationId, owner, userIndex);
      if (!pending) { notify(messageEditErrorText('stale_history')); return; }
      pending.editText = pre.text;
      const requestId = messageEditRequestId();
      rememberPendingMessageEdit({
        requestId,
        text: target.text,
        userIndex,
        entryId: pre.entryId,
        kind: 'regenerate',
        scope: { kind: 'runtime', conversationId, sessionId: pre.sessionId, backendInstance: owner.backendInstance },
        at: Date.now(),
      });
      let result;
      try {
        result = await runtimeEditResend(owner, {
          userIndex,
          kind: 'regenerate',
          text: pre.text,
          expectedEntryId: pre.entryId,
          expectedParentId: pre.parentId ?? null,
          expectedLeafId: pre.leafId,
          expectedSessionId: pre.sessionId,
          requestId,
        });
      } catch {
        result = { ok: false, code: 'network', network: true };
      }
      if (!result?.ok && (result?.network === true || result?.code === 'network')) {
        const resolved = await resolveEditAcceptance(id => runtimeEditStatus(owner, id), requestId);
        result = resolved || { ok: false, code: 'acceptance_unknown' };
      }
      if (!result?.ok) {
        if (!result?.unresolved) {
          clearPendingMessageEdit(requestId);
          store.cancelUserEdit(conversationId, owner, pending);
        }
        if (result?.unresolved || result?.code === 'acceptance_unknown' || result?.code === 'recovery_pending') {
          showRuntimeEditRecovery(owner, conversationId, requestId, pending, notify);
        } else {
          notify(messageEditErrorText(result?.code));
        }
        return;
      }
      clearPendingMessageEdit(requestId);
      const acceptedText = typeof result.text === 'string' ? result.text : pre.text;
      store.applyUserEdit(conversationId, owner, pending, { text: acceptedText, entryId: result.newEntryId });
      notify('');
      refreshRuntimeViews();
    } catch {
      notify(messageEditErrorText('network'));
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }

  function unverifiedSnapshot(record, history) {
    if (channel || !history) return false;
    const transport = getRuntimeTransport();
    if (!transport.online || transport.recovering) return true;
    if (history.page) return !['saved', 'verified'].includes(history.source);
    if (history.origin?.transport !== transport.epoch) return true;
    if (history.source === 'verified') return !record?.owner || record.owner.sessionId !== history.sessionId
      || Boolean(observationChange(history.origin, observeHistory(record)));
    return Boolean(record?.owner);
  }
  function restrictSnapshotActions(row) {
    for (const link of row.querySelectorAll('a')) link.replaceWith(...link.childNodes);
    // The global file observer must not upgrade an inert filename later.
    for (const candidate of row.querySelectorAll('[data-file-candidate]')) {
      const plain = document.createElement(candidate.localName);
      plain.textContent = candidate.textContent;
      candidate.replaceWith(plain);
    }
    for (const button of row.querySelectorAll('[data-viz-open]')) button.remove();
  }

  function resolveHtmlArtifactScope(record, view, history) {
    const conversationId = record?.item?.conversationId;
    if (!conversationId) return null;
    const liveOwner = runtimeOwnerOf(record);
    const lifecycle = record?.item?.lifecycle || 'dormant';
    const branchEpoch = record?.item?.execution?.branchEpoch ?? '';
    /* 只在真正处于启动/两阶段 native sessionId 绑定期间暂缓读取；
     * error / exited / disposing 等终态/异常态绝不能退化成无限加载中，
     * 否则已加载的可视化会被销毁并永久卡在“正在加载可视化…”。 */
    const awaitingBinding = Boolean(liveOwner) && (lifecycle === 'starting' || (lifecycle === 'ready' && !liveOwner.sessionId));
    if (history) {
      const historySessionId = view?.history?.sessionId || null;
      // During automatic resume the HTML endpoint independently verifies the
      // artifact on the bound owner's active branch before and after its read.
      // This grants no authority to other actions on the saved snapshot.
      const transport = getRuntimeTransport();
      const resumed = view.autoHistoryOrdinary && !view.history.page && lifecycle === 'ready'
        && historySessionId && historySessionId === liveOwner?.sessionId
        && transport.online && !transport.recovering && view.history.origin.transport === transport.epoch
        && !observationChange(view.history.origin, observeHistory(record));
      if (!resumed && unverifiedSnapshot(record, view.history)) return { scope: null, deferred: true, key: 'snapshot:' + conversationId };
      if (liveOwner) {
        if (awaitingBinding) {
          return { scope: null, deferred: true, key: `pending:${conversationId}:${liveOwner.runtimeId}:${liveOwner.runtimeGeneration}` };
        }
        if (historySessionId && liveOwner.sessionId && historySessionId !== liveOwner.sessionId) {
          return { scope: null, deferred: false, unavailableCode: 'stale_runtime', key: `mismatch:${conversationId}:${historySessionId}` };
        }
        return {
          scope: { conversationId, owner: liveOwner },
          deferred: false,
          key: `live:${conversationId}:${liveOwner.runtimeId}:${liveOwner.runtimeGeneration}:${liveOwner.sessionId}:${branchEpoch}`,
        };
      }
      if (view?.autoResuming) {
        return { scope: null, deferred: true, key: `resuming:${conversationId}` };
      }
      return { scope: { conversationId }, deferred: false, key: `dormant:${conversationId}:${historySessionId || ''}` };
    }
    if (liveOwner) {
      if (awaitingBinding) {
        return { scope: null, deferred: true, key: `pending:${conversationId}:${liveOwner.runtimeId}:${liveOwner.runtimeGeneration}` };
      }
      return {
        scope: { conversationId, owner: liveOwner },
        deferred: false,
        key: `live:${conversationId}:${liveOwner.runtimeId}:${liveOwner.runtimeGeneration}:${liveOwner.sessionId}:${branchEpoch}`,
      };
    }
    return { scope: { conversationId }, deferred: false, key: `dormant:${conversationId}` };
  }

  function messageImageBinding(record, view, history) {
    if (channel) return null; // Embedded child previews remain on their restricted transport.
    if (history && unverifiedSnapshot(record, view.history)) return null;
    const conversationId = record?.item?.conversationId;
    const owner = runtimeOwnerOf(record);
    const sessionId = record?.item?.nativeSessionId || owner?.sessionId || view.history?.sessionId;
    if (!conversationId || !sessionId || history && view.history?.sessionId && view.history.sessionId !== sessionId) return null;
    if (!owner) return history && !record.owner ? { conversationId, sessionId } : null;
    const branchEpoch = Number.isSafeInteger(record.branchEpoch)
      ? record.branchEpoch
      : record.item?.execution?.branchEpoch;
    return record.item.lifecycle === 'ready' && owner.sessionId === sessionId && Number.isSafeInteger(branchEpoch)
      ? { conversationId, sessionId, owner, branchEpoch } : null;
  }
  function messageImageCurrent(record, view, history, binding) {
    return alive && active && !channel && id === binding.conversationId && store.get(id) === record
      && Boolean(view.history) === history && JSON.stringify(messageImageBinding(record, view, history)) === JSON.stringify(binding);
  }

  function createTimelineBlockNode(block, view, record, history, options = {}) {
    /* 展开状态按「模式 + block/tool id」存：历史与实时各有一份，互不覆盖；
     * 切换会话、切换模式后都能恢复用户自己的选择。 */
    const openKey = key => (history ? 'history:' : 'live:') + key;
    if (block.kind === 'user' || block.kind === 'assistant') {
      const row = el('div', 'rtc-history-message rtc-timeline-message');
      row.dataset.role = block.kind === 'user' ? 'user' : 'assistant';
      row.setAttribute('aria-label', block.kind === 'user' ? uiText('你', 'You') : uiText('助手', 'Assistant'));
      row.dataset.roleLabel = block.kind === 'user' ? uiText('你', 'You') : 'Pi';
      if (block.kind === 'user') {
        if (!channel) rememberNativeInput(row, block.text);
        const textBody = el('div', 'rtc-history-user-text', block.text);
        if (parseWidgetSubmission(block.text)) textBody.replaceChildren(...userBody({ content: block.text }).childNodes);
        const missingAttachment = el('div', 'msg-att-chips', uiText('附件暂不可恢复', 'Attachment cannot be restored'));
        missingAttachment.hidden = true;
        row.append(textBody, missingAttachment);
        const editAction = channel || history || options.readOnly || parseWidgetSubmission(block.text) || !Number.isInteger(block.userIndex)
          ? null
          : () => openRuntimeUserEdit(row, block, record, options.notify);
        const actionBar = messageActions(widgetSubmissionText(block.text), editAction ? { onEdit: editAction } : {});
        const editButton = editAction ? actionBar.querySelector('button.message-edit') : null;
        // A Pi user-message echo is stronger evidence than HTTP dispatch or
        // queue acceptance. Do not infer a receipt for historic/provisional rows.
        const sent = !channel && !history && !options.nativePrefix && store.isEchoedInput?.(block)
          ? el('span', 'rtc-sent', uiText('已发送', 'Sent')) : null;
        if (sent) row.append(sent);
        row.append(actionBar);
        if (block.messageId) row.dataset.historyMessageId = block.messageId;
        if (Number.isInteger(block.userIndex)) row.dataset.historyUserIndex = String(block.userIndex);
        let contentKey = '';
        let actionText = block.text;
        let imagesKey = '';
        let imageRow = null;
        function drawImages(next) {
          const binding = messageImageBinding(record, view, history);
          const refs = messageImageReferences(next.imageRefs).filter(ref => next.messageId || ref.digest);
          const key = refs.length && binding ? JSON.stringify([binding, next.messageId, refs]) : '';
          const shown = key ? messageImageText(next.text, refs.length) : { text: next.text, names: [] };
          if (key !== imagesKey) {
            if (imageRow) messageImages.releaseRow(imageRow);
            imageRow?.remove(); imageRow = null; imagesKey = key;
            if (key) {
              imageRow = messageImages.row(refs, { scope: binding, messageId: next.messageId || undefined, names: shown.names,
                isCurrent: () => messageImageCurrent(record, view, history, binding) });
              textBody.after(imageRow);
            }
            contentKey = '';
          }
          return { ...shown, available: Boolean(imageRow) };
        }
        const updateActions = value => {
          if (!channel) rememberNativeInput(row, value);
          value = widgetSubmissionText(value);
          if (actionText === value) return;
          actionText = value;
          actionBar.updateText(value);
        };
        return {
          node: row,
          editButton,
          update(next, _, recovered) {
            row.setAttribute('aria-label', uiText('你', 'You'));
            row.dataset.roleLabel = uiText('你', 'You');
            if (sent) sent.textContent = uiText('已发送', 'Sent');
            missingAttachment.textContent = uiText('附件暂不可恢复', 'Attachment cannot be restored');
            contentKey = '';
            if (history || recovered || options.nativePrefix) {
              const images = drawImages(next);
              textBody.hidden = !images.text;
              missingAttachment.hidden = images.available || next.hasImages !== true;
              if ((recovered || !channel) && images.text) {
                const body = userBody({ role: 'user', content: images.text });
                textBody.replaceChildren(...body.childNodes);
              } else {
                textBody.textContent = images.text;
              }
              updateActions(images.text);
            }
          },
          updateInput(snapshot, input) {
            if (options.nativePrefix) return;
            const ref = input?.content;
            const proof = store.executionWitness(record, block);
            const images = drawImages(block);
            const key = JSON.stringify([ref?.id, ref?.state, proof?.contentSequence, block.text, block.hasImages === true, imagesKey]);
            if (key === contentKey) return;
            contentKey = key;
            const resolved = !images.available && ref?.state === 'available' ? resolveRuntimeExecutionMessage(snapshot?.scope, ref) : null;
            textBody.hidden = !resolved && !images.text;
            if (resolved) {
              const body = userBody(resolved);
              textBody.replaceChildren(...body.childNodes);
              updateActions(resolved.content.filter(part => part.type === 'text').map(part => part.text).join('\n'));
            } else if (!channel && images.text) {
              textBody.replaceChildren(...userBody({ content: images.text }).childNodes);
              updateActions(images.text);
            } else {
              textBody.textContent = images.text;
              updateActions(images.text);
            }
            missingAttachment.hidden = images.available || Boolean(resolved) || !input?.attachments?.length && !block.hasImages;
          },
        };
      }
      const body = el('div', 'rtc-assistant-text');
      row.append(body);
      if (block.messageId) row.dataset.historyMessageId = block.messageId;
      row.dataset.state = block.state || '';
      let actionBar = null;
      let renderedText, markdown, streaming = false;
      let regenerateIndex = null;
      /* 正文不混入重复角色文本；流式替换保留选区，状态更新不重建正文。
       * 操作按钮保持身份，但重新生成的用户目标仍由当前真实轮次边界决定。
       * 历史只读视图也用同一条动作条（复制/用量），但不提供重新生成。 */
      return { node: row, update(next, actionTarget) {
        row.setAttribute('aria-label', uiText('助手', 'Assistant'));
        row.dataset.roleLabel = 'Pi';
        if (renderedText !== next.text || streaming && next.state !== 'streaming') {
          const fileLinks = fileLinksForRecord(record);
          streaming = next.state === 'streaming';
          VIZ_BLOCK_RE.lastIndex = 0;
          if (!VIZ_BLOCK_RE.test(next.text)) {
            if (!markdown) {
              markdown = el('div', 'rtc-markdown msg-body');
              preserveTextSelection(body, () => {
                updateMessageMarkdown(markdown, next.text, { fileLinks, streaming });
                body.replaceChildren(markdown);
              });
            } else updateMessageMarkdown(markdown, next.text, { fileLinks, streaming });
          } else if (renderedText !== next.text) {
            markdown = null;
            preserveTextSelection(body, () => {
              body.replaceChildren();
              appendRuntimeContent(body, next.text, { isBlock: true, fileLinks });
            });
          }
          renderedText = next.text;
        }
        if (row.dataset.state !== next.state) row.dataset.state = next.state || '';
        regenerateIndex = actionTarget?.userIndex;
        if (!channel && actionTarget && next.state !== 'streaming') {
          if (!actionBar) {
            actionBar = messageActions(next.text, !history && !options.readOnly && Number.isInteger(regenerateIndex) ? { onRegenerate: event =>
              regenerateRuntimeTurn(event.currentTarget, regenerateIndex, record, options.notify) } : {});
            row.append(actionBar);
          } else actionBar.updateText(next.text);
        } else if (actionBar) {
          if (actionBar.contains(document.activeElement)) output.focus({ preventScroll: true });
          if (actionBar.querySelector('.message-usage[aria-expanded="true"]')) closeUsagePopover();
          actionBar.remove();
          actionBar = null;
        }
      } };
    }

    if (block.kind === 'html_artifact') {
      const artifact = projectHtmlArtifactReference(block.artifact);
      const conversationId = record?.item?.conversationId;
      if (!artifact || !conversationId) return null;
      const binding = resolveHtmlArtifactScope(record, view, history);
      if (!binding) return null;
      const historyRef = history ? view.history : null;
      const viewer = createHtmlArtifactViewer(artifact, {
        scope: binding.scope,
        deferred: binding.deferred,
        unavailableCode: binding.unavailableCode || null,
        isCurrent: () => alive && active && id === conversationId
          && store.get(conversationId) === record
          && (history ? view.history === historyRef : !view.history)
          && resolveHtmlArtifactScope(record, view, history)?.key === binding.key,
        preserveLayout(change) {
          const reading = output.clientHeight > 0 && !isScrollNavigationPending(output)
            ? captureReadingPosition(output, output, { isPinned: !history && followsOutput() }) : null;
          change();
          if (reading) restoreReadingPosition(output, output, reading);
        },
      });
      let reopenSequence = block.reopenSequence || 0;
      return viewer && { node: viewer.node, artifactScopeKey: binding.key,
        update(next) {
          if (next?.artifact?.widgetId) void viewer.update?.(next.artifact);
          if ((next?.reopenSequence || 0) > reopenSequence) viewer.reopen?.();
          reopenSequence = next?.reopenSequence || 0;
        }, dispose: viewer.dispose };
    }
    if (block.kind === 'thinking') {
      /* 只有带真实历史 usage 的 Thinking 才包一层，用来在折叠区外显示用量；
       * 实时 Thinking 的 DOM 保持原来的 details 直接子节点，不改变动画/滚动。 */
      const wrap = block.usage ? el('div', 'ui2-runtime-thinking-wrap') : null;
      const details = el('details', 'ui2-runtime-thinking');
      const head = el('summary', 'ui2-runtime-thinking-head');
      /* Flat reasoning row: brain glyph, one-line preview, hidden canonical
       * label/state, trailing disclosure chevron. */
      const icon = el('span', 'think-icon');
      icon.innerHTML = iconMarkup('brain'); // local constant only
      const label = el('span', 'think-label', uiText('思考过程', 'Thinking'));
      const preview = el('span', 'ui2-runtime-thinking-preview');
      const stateText = el('span', 'ui2-runtime-thinking-state');
      const chevron = el('span', 'think-chevron');
      chevron.innerHTML = iconMarkup('chevronRight'); // local constant only
      head.append(icon, label, preview, stateText, chevron);
      const body = el('pre', 'ui2-runtime-thinking-body');
      details.append(head, body);
      wrap?.append(details);
      details.open = view.timeline.thinkingOpen.get(openKey(block.id)) === true;
      details.addEventListener('toggle', () => { view.timeline.thinkingOpen.set(openKey(block.id), details.open); });
      head.addEventListener('click', event => {
        event.preventDefault();
        preserveScrollAround(head, () => {
          details.open = !details.open;
          view.timeline.thinkingOpen.set(openKey(block.id), details.open);
        });
      });
      return {
        node: wrap || details,
        setMotion(enabled) {
          updateThinkingFloatText(preview, preview.textContent, enabled && details.dataset.state === 'streaming'
            && record?.thinkingBlock?.id === block.id);
        },
        update(next, _, recovered) {
          label.textContent = uiText('思考过程', 'Thinking');
          /* 当前 assistant 消息的思考仍经过展示投影的 maxThinkingBytes 上限；
           * 更早的消息已由 store / 历史投影各自按 64KiB 有界，不再二次裁剪。 */
          const viewed = record && record.thinkingBlock === next ? projection.thinkingOf(id) : null;
          const text = viewed ? viewed.text : next.text;
          const state = viewed ? viewed.state : next.state;
          const truncated = viewed ? viewed.truncated : next.truncated === true;
          const stateLabel = state === 'streaming' && !history && !recovered && getRuntimeTransport().frozenAt !== null
            ? uiText('状态未知', 'Status unknown') : thinkingStateText(state);
          details.dataset.state = state || '';
          if (body.textContent !== text) preserveTextSelection(body, () => { body.textContent = text; });
          updateThinkingFloatText(preview, String(text ?? '').trim() ? thinkingPreview(text) : '思考中…',
            !history && !recovered && isSessionThinking(record?.item, record, view)
              && record?.thinkingBlock?.id === next.id && state === 'streaming');
          stateText.textContent = (truncated ? uiText('（已截断）', ' (truncated)') : '') + (stateLabel ? ' · ' + stateLabel : '');
        },
      };
    }

    if (block.kind === 'tools') {
      const wrapper = el('div', 'ui2-runtime-tools');
      const group = createGroup(expanded => view.timeline.groupOpen.set(openKey(block.id), expanded));
      group.dataset.blockId = block.id;
      wrapper.append(group);
      const entries = new Map();
      return {
        node: wrapper,
        update(next, _, recovered) {
          const wanted = new Set(next.tools.map(tool => String(tool.id)));
          for (const [key, node] of entries) {
            if (wanted.has(key)) continue;
            if (node.contains(document.activeElement)) {
              /* 被工作记录接管时原生组头是隐藏的；优先把焦点交给可见的记录头。 */
              const workHead = node.closest('[data-conversation-work]')?.querySelector('.conversation-work-head');
              (workHead?.isConnected && !workHead.closest('[hidden]') ? workHead : group._tlGroup.head)
                .focus({ preventScroll: true });
            }
            removeFromGroup(group, node);
            entries.delete(key);
          }
          const ordered = [];
          const blocked = !history && !recovered && getRuntimeTransport().frozenAt !== null;
          for (const tool of next.tools) {
            const frozen = blocked && TOOL_STATUS[tool.state] === 'running';
            const entry = toolEntryOf(tool, frozen);
            let node = entries.get(entry.id);
            if (!node) {
              node = renderEntry(entry, expanded => view.timeline.entryOpen.set(openKey(entry.id), expanded));
              node.classList.add('ui2-runtime-tool');
              node.dataset.anchorId = 'tool-' + block.id + ':' + entry.id;
              entries.set(entry.id, node);
              if (view.timeline.entryOpen.get(openKey(entry.id)) === true) setEntryExpanded(node, true);
              addToGroup(group, node);
            } else updateEntry(node, entry);
            if (frozen) node.dataset.lastKnownStatus = tool.state;
            else delete node.dataset.lastKnownStatus;
            node.dataset.state = frozen ? 'unknown' : LEGACY_STATE[tool.state] || String(tool.state || 'unknown');
            node.dataset.toolName = entry.name;
            ordered.push(node);
          }
          orderConversationNodes(group._tlGroup.list, ordered);
          if (view.timeline.groupOpen.has(openKey(next.id))) setGroupExpanded(group, view.timeline.groupOpen.get(openKey(next.id)));
        },
      };
    }

    if (block.kind === 'plan') {
      const host = el('div', 'ui2-runtime-plan');
      let card = null;
      let signature = '';
      return {
        node: host,
        update(next, _, recovered) {
          const plan = normalizePlan(next.plan);
          if (!plan) {
            host.replaceChildren();
            host.hidden = true;
            host._planUsageMetas = null;
            host._planUsageKey = '';
            return;
          }
          host.hidden = false;
          if (!card) { card = renderPlan(plan); host.append(card); }
          const nextSignature = JSON.stringify([plan.tasks, plan.explanation, plan.completed, plan.total]);
          if (nextSignature !== signature) { signature = nextSignature; updatePlan(card, plan); }
          const activeRun = record?.item?.lifecycle === 'starting'
            || (record?.item?.lifecycle === 'ready' && (record.item.activity === 'running' || (record?.approvals?.length || 0) > 0));
          /* 旧回合的计划不再呼吸；当前回合按真实运行态决定。 */
          const currentPlan = record?.planBlock?.id === next.id;
          const stalled = history || recovered || !currentPlan || !activeRun;
          setPlanStalled(card, stalled, !stalled && getRuntimeTransport().frozenAt !== null
            ? uiText('状态未知', 'Status unknown') : '');
        },
      };
    }
    return null;
  }

  /* 从有界 block 派生轮次终态。只读视图需要的证据，不改 timeline 契约：
   * assistant/thinking 取最后一个终态；工具错误只计失败数，不把整轮判失败。 */
  function timelineTurnOutcomes(blocks, record, supplemental, history = false) {
    const turns = [];
    let current = null;
    let blockIndex = -1;
    for (const block of blocks) {
      if (!block || typeof block.id !== 'string') continue;
      blockIndex += 1;
      if (block.kind === 'user' && !supplemental.has(block)) {
        if (current) turns.push(current);
        current = {
          key: block.id,
          input: block,
          lastBlockId: block.id,
          lastContentState: null,
          lastContentIndex: -1,
          lastInterruptedToolIndex: -1,
          lastToolIndex: -1,
          tools: [],
          hasEvidence: false,
        };
        continue;
      }
      if (!current) continue;
      current.lastBlockId = block.id;
      if (block.kind === 'tools') {
        const tools = Array.isArray(block.tools) ? block.tools : [];
        if (tools.length) {
          current.tools.push(...tools);
          current.hasEvidence = true;
          current.lastToolIndex = blockIndex;
          if (tools.some(tool => tool?.state === 'interrupted')) {
            current.lastInterruptedToolIndex = blockIndex;
          }
        }
      } else if (block.kind === 'assistant' || block.kind === 'thinking') {
        current.lastContentState = block.state || null;
        current.lastContentIndex = blockIndex;
        current.hasEvidence = true;
      }
    }
    if (current) turns.push(current);
    const settled = record?.settled === true;
    return turns.map((turn, index) => {
      const isLast = index === turns.length - 1;
      // A failed assistant may have no body. A session-level error is not
      // proof of ownership; only consume the exact input's settled attempt.
      const settlement = history ? null : store.turnSettlement(record, turn.input);
      const failure = settlement?.settled && settlement.branchEpoch === record?.branchEpoch ? settlement.failure : null;
      const stopped = settlement?.settled && settlement.branchEpoch === record?.branchEpoch && settlement.stopped;
      const emptyReply = settlement?.settled && settlement.branchEpoch === record?.branchEpoch && settlement.emptyReply
        && !failure && !stopped && turn.lastBlockId === turn.key;
      if (!turn.hasEvidence && !failure && !stopped && !emptyReply) return null;
      const lastAssistant = turn.lastContentState || failure || stopped || emptyReply ? {
        failed: Boolean(failure) || !stopped && turn.lastContentState === 'error',
        interrupted: turn.lastContentState === 'interrupted',
        stopped: Boolean(stopped),
      } : null;
      const outcome = deriveTurnOutcome({
        tools: turn.tools,
        lastAssistant,
        contentUnsettled: turn.lastContentState === 'streaming',
        /* 中断工具只有在最后一次成功内容之后、且是最后一个工具块时才是
         * 轮次终态；更早的中断被后续回答/工具覆盖，不能误报为“已停止”。 */
        interruptedToolTerminal: turn.lastInterruptedToolIndex >= 0
          && turn.lastInterruptedToolIndex === turn.lastToolIndex
          && turn.lastInterruptedToolIndex > turn.lastContentIndex,
      });
      if (!outcome) return null;
      if (outcome.state === 'failed') outcome.label = generationFailureText(failure);
      if (emptyReply) {
        outcome.state = 'empty';
        outcome.label = uiText('模型未返回内容', 'The model returned no content');
      }
      const key = settlement ? `${turn.key}:${settlement.attemptId}` : turn.key;
      const complete = history || (settlement ? settlement.settled === true : (!isLast || settled));
      return { key, inputId: turn.key, lastBlockId: turn.lastBlockId, outcome, complete };
    }).filter(Boolean);
  }

  /* Native fallback timing stays on the display nodes only. It is derived from
   * real message/tool observation times already held by the record, never from
   * the next user message or a made-up settle point. Missing evidence simply
   * leaves the duration off the fold label. */
  function annotateNativeTurnTiming(blocks, view, supplemental, outcomeByKey, history, record) {
    const segments = [];
    let current = null;
    for (const block of blocks) {
      if (!block || typeof block.id !== 'string') continue;
      if (block.kind === 'user' && !supplemental.has(block)) {
        current = { initial: block, startAt: Number.isFinite(block.at) ? block.at : null,
          answerEnd: null, toolEnd: null, contentEnd: null, steers: [], blocks: [block] };
        segments.push(current);
        continue;
      }
      if (!current) continue;
      current.blocks.push(block);
      if (block.kind === 'user') current.steers.push(block);
      if (!Number.isFinite(block.at)) continue;
      current.contentEnd = Math.max(current.contentEnd ?? 0, block.at);
      if (block.kind === 'assistant') current.answerEnd = Math.max(current.answerEnd ?? 0, block.at);
      if (block.kind === 'tools') current.toolEnd = Math.max(current.toolEnd ?? 0, block.at);
    }
    const annotate = (block, startAt, endAt, status, continued) => {
      const node = view.timeline.nodes.get(block.id)?.node;
      if (!node) return;
      if (Number.isFinite(startAt)) node.dataset.turnStartAt = String(Math.round(startAt));
      else delete node.dataset.turnStartAt;
      if (Number.isFinite(endAt)) node.dataset.turnEndedAt = String(Math.round(endAt));
      else delete node.dataset.turnEndedAt;
      if (status) node.dataset.turnStatus = status;
      else delete node.dataset.turnStatus;
      if (continued) node.dataset.turnContinued = '';
      else delete node.dataset.turnContinued;
    };
    for (const [index, segment] of segments.entries()) {
      const entry = outcomeByKey.get(segment.initial.id) || null;
      const complete = history || entry?.complete === true;
      const last = index === segments.length - 1;
      const status = complete
        ? entry?.outcome?.status || 'unknown'
        : last && record?.item.activity === 'stopping' ? 'stopping'
          : last && (record?.retry?.waiting || record?.approvals?.length) ? 'waiting' : 'running';
      const settledAt = last && !history && Number.isFinite(record?.settledAt) ? record.settledAt : null;
      const observedEnd = Math.max(segment.answerEnd ?? 0, segment.toolEnd ?? 0,
        segment.contentEnd ?? 0, settledAt ?? 0);
      const endAt = !['running', 'queued', 'waiting', 'stopping'].includes(status)
        && Number.isFinite(segment.startAt) && observedEnd > segment.startAt ? observedEnd : null;
      annotate(segment.initial, segment.startAt, endAt, status, false);
      /* Each supplemental input owns the work up to the next supplemental
       * input, not the rest of the turn. T3 slices later folds at the steer
       * boundary; reusing the whole segment's end would overstate every early
       * steer. Missing observed work leaves the duration off. */
      const activeStatus = ['running', 'queued', 'waiting', 'stopping'].includes(status);
      for (const [steerIndex, steer] of segment.steers.entries()) {
        const start = segment.blocks.indexOf(steer);
        const next = segment.steers[steerIndex + 1];
        const stop = next ? segment.blocks.indexOf(next) : segment.blocks.length;
        const observed = segment.blocks.slice(start + 1, stop)
          .reduce((end, block) => block.kind !== 'user' && Number.isFinite(block.at)
            ? Math.max(end, block.at) : end, -Infinity);
        /* Only the final supplemental segment of the final turn may use the
         * real settle point; an earlier steer ends at its own last observed
         * work. The top fold keeps the whole turn's time, as T3 does. */
        const finalSteer = last && steerIndex === segment.steers.length - 1;
        const steerObserved = Math.max(observed, finalSteer ? settledAt ?? -Infinity : -Infinity);
        const steerEnd = !activeStatus && Number.isFinite(steer.at) && steerObserved > steer.at
          ? steerObserved : null;
        annotate(steer, Number.isFinite(steer.at) ? steer.at : null, steerEnd, status, true);
      }
    }
  }

  /* ---------- 用量动作 ----------
   * 用量只作为助手动作条上的一个统计入口。原生 block 的 usage 先按真实
   * turn 边界聚合；P5 已验证回合随后用 turn.usage 覆盖为整轮记录。
   * 没有真实数字时不创建按钮。 */
  function usageTimingOf(owner) {
    const startedAt = Number(owner?.dataset?.turnStartAt);
    const endedAt = Number(owner?.dataset?.turnEndedAt);
    const status = owner?.dataset?.turnStatus || '';
    if (!Number.isFinite(startedAt) && !Number.isFinite(endedAt) && !status) return null;
    return {
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
      endedAt: Number.isFinite(endedAt) ? endedAt : null,
      durationMs: null,
      evidence: Number.isFinite(startedAt) || Number.isFinite(endedAt) ? 'observed' : 'unknown',
    };
  }

  function usageRecordsFromBlocks(blocks) {
    const records = [];
    for (const block of blocks) {
      const raw = Array.isArray(block?.usages) ? block.usages : (block?.usage ? [block.usage] : []);
      for (const usage of raw) {
        const recorded = usageProjection(usage);
        if (recorded) records.push({ usage: recorded });
      }
    }
    return records;
  }

  /** Place usage on the turn's terminal assistant; if the turn has no text,
   * the last visible record still carries the entry so real data stays
   * reachable, exactly once per turn. */
  function applyTurnUsage(anchorNode, records, options) {
    if (!anchorNode) return;
    let bar = anchorNode.querySelector?.(':scope > .message-actions') || null;
    if (!bar) {
      bar = anchorNode._usageBar;
      const workHost = anchorNode.closest?.('[data-conversation-work]') || null;
      if (!bar || (!anchorNode.contains(bar) && (!workHost || bar.parentElement !== workHost))) {
        if (!records.length) return;
        bar = messageActions('', { usage: records, usageOptions: options });
        bar._usageOnly = true;
        bar.classList.add('message-actions-usage-only');
        anchorNode.append(bar);
        anchorNode._usageBar = bar;
        return;
      }
    }
    if (!bar.updateUsage) return;
    bar.updateUsage(records, options);
    if (bar._usageOnly && !records.length) {
      bar.remove();
      anchorNode._usageBar = null;
    }
  }

  function syncNativeUsageActions(blocks, view, supplemental, canShow) {
    let owner = null;
    let turnBlocks = [];
    const turns = [];
    for (const block of blocks) {
      if (!block || typeof block.id !== 'string') continue;
      if (block.kind === 'user' && !supplemental.has(block)) {
        if (owner) turns.push({ owner, blocks: turnBlocks });
        owner = block;
        turnBlocks = [];
      }
      if (owner) turnBlocks.push(block);
    }
    if (owner) turns.push({ owner, blocks: turnBlocks });
    for (const turn of turns) {
      const records = canShow(turn.owner) ? usageRecordsFromBlocks(turn.blocks) : [];
      let anchor = null;
      for (let index = turn.blocks.length - 1; index >= 0; index--) {
        const block = turn.blocks[index];
        if (block.kind !== 'assistant') continue;
        const node = view.timeline.nodes.get(block.id)?.node;
        if (node) { anchor = node; break; }
      }
      if (!anchor) {
        for (let index = turn.blocks.length - 1; index >= 0; index--) {
          const block = turn.blocks[index];
          if (block.kind === 'user') continue;
          const node = view.timeline.nodes.get(block.id)?.node;
          if (node) { anchor = node; break; }
        }
      }
      if (!anchor) continue;
      const ownerNode = view.timeline.nodes.get(turn.owner.id)?.node || null;
      applyTurnUsage(anchor, records, {
        label: '本轮用量',
        timing: usageTimingOf(ownerNode),
        status: ownerNode?.dataset?.turnStatus || '',
      });
    }
  }

  /* Native fallback may use the final recorded usage, never partial counts. */
  function syncSettledUsageAction(blocks, view, supplemental, record, canShow) {
    if (!record?.owner) return;
    const currentUsage = projection.usageOf(record.owner.conversationId);
    const recorded = usageProjection(currentUsage);
    if (!recorded || currentUsage?.source === 'message_update') return;
    let owner = null;
    let terminal = null;
    let hasRecorded = false;
    for (const block of blocks) {
      if (!block || typeof block.id !== 'string') continue;
      if (block.kind === 'user' && !supplemental.has(block)) {
        owner = block;
        terminal = null;
        hasRecorded = false;
        continue;
      }
      /* 没有用户消息的残段（重连/截断历史）也可以把用量挂在自己的助手
       * 回复上；此时不猜任何轮次时间或状态。 */
      if (block.kind === 'assistant') terminal = block;
      if (block.usage || (Array.isArray(block.usages) && block.usages.length)) hasRecorded = true;
    }
    if (!terminal || hasRecorded || !canShow(owner)) return;
    const node = view.timeline.nodes.get(terminal.id)?.node;
    if (!node) return;
    const ownerNode = owner ? view.timeline.nodes.get(owner.id)?.node || null : null;
    applyTurnUsage(node, [{ usage: recorded }], {
      label: '本轮用量',
      timing: usageTimingOf(ownerNode),
      status: ownerNode?.dataset?.turnStatus || '',
    });
  }

  function verifiedUsageRecords(turn) {
    const records = [];
    for (const row of Array.isArray(turn?.usage) ? turn.usage : []) {
      const recorded = usageProjection(row?.recorded);
      if (!recorded) continue;
      records.push({ usage: recorded });
    }
    return records;
  }

  function verifiedUsageOptions(turn) {
    return { label: '本轮用量', timing: turn?.timing || null, status: turn?.status || '' };
  }

  function disposeTimelineArtifacts(timeline) {
    for (const [key, info] of timeline.nodes) if (info.kind === 'html_artifact') {
      info.dispose?.(); info.node.remove(); timeline.nodes.delete(key);
    }
  }

  function suspendTimeline(timeline) {
    disposeTimelineArtifacts(timeline);
    timeline.flow?.suspend();
    for (const execution of timeline.execution.values()) execution.suspend();
  }

  function clearExecutionViews(timeline) {
    timeline.stream = null;
    disposeTimelineArtifacts(timeline);
    timeline.flow?.restore();
    timeline.flow = null;
    for (const execution of timeline.execution.values()) execution.release();
    timeline.execution.clear();
    timeline.executionSource = null;
  }

  function executionSource(timeline, record) {
    const meta = record?.item?.execution;
    let source = timeline.executionSource;
    // Text/thinking deltas update the original nodes. Execution and ledger
    // semantics only need a new snapshot at an accepted structural boundary.
    if (source?.owner === record?.owner && source?.revision === record?.executionRevision
        && source?.branchEpoch === meta?.branchEpoch && source?.startSequence === meta?.startSequence) return source;
    const snapshot = getRuntimeExecutionTimeline(record?.owner);
    const groups = new Map();
    const items = new Map();
    for (const group of snapshot?.groups || []) groups.set(group.turnId, group);
    for (const item of snapshot?.items || []) {
      if (!items.has(item.turnId)) items.set(item.turnId, []);
      items.get(item.turnId).push(item);
    }
    source = { owner: record?.owner, revision: record?.executionRevision,
      branchEpoch: meta?.branchEpoch, startSequence: meta?.startSequence, snapshot, groups, items };
    timeline.executionSource = source;
    return source;
  }

  function recoveredExecutions(blocks, record, history) {
    const restored = record?.recoveredExecution;
    const packet = history
      ? history.execution?.p5
      : restored?.scope.branchEpoch === record?.item?.execution?.branchEpoch ? restored?.data : null;
    if (!packet) return null;
    const locator = extractStableLocator(record?.item, record?.owner);
    const sessionId = locator?.nativeSessionId;
    if (!sessionId || packet?.version !== 1 || packet.sessionId !== sessionId || !packet.leafId
        || history && history.sessionId !== sessionId || !Array.isArray(packet.turns)) return null;
    const byStart = new Map();
    const members = new Set();
    const positions = new Map(blocks.map((block, index) => [block?.id, index]));
    const ids = new Set();
    for (const turn of packet.turns) {
      if (typeof turn?.id !== 'string' || ids.has(turn.id) || turn.sessionId !== sessionId
          || !['completed', 'failed', 'interrupted', 'cancelled'].includes(turn.status)
          || turn.completeness !== 'complete' || !Array.isArray(turn.blockIds) || !turn.blockIds.length
          || !Array.isArray(turn.additionalInputs) || !Array.isArray(turn.items) || !Array.isArray(turn.usage)
          || turn.usage.some(row => typeof row?.responseId !== 'string' || !row.recorded)) continue;
      const start = positions.get(turn.blockIds[0]);
      if (start === undefined || turn.blockIds.some((id, offset) => blocks[start + offset]?.id !== id || members.has(id))) continue;
      const owned = blocks.slice(start, start + turn.blockIds.length);
      const inputs = [turn.input, ...turn.additionalInputs];
      const users = owned.filter(block => block.kind === 'user');
      if (owned[0].kind !== 'user' || users.length !== inputs.length
          || users.some((block, index) => block.messageId !== inputs[index]?.id
            || block.userIndex !== inputs[index]?.userIndex)) continue;
      if (turn.finalResponseId && !owned.some(block => block.kind === 'assistant' && block.messageId === turn.finalResponseId)) continue;
      if (owned.filter(block => block.kind === 'plan').length > 1
          || turn.items.length && (turn.group?.turnId !== turn.id || !turn.group?.id
            || turn.items.some(item => item?.turnId !== turn.id || item.parentId !== turn.group.id
              || !Number.isSafeInteger(item.position?.sequence) || !Number.isSafeInteger(item.position?.part)))) continue;
      const nativeNames = owned.filter(block => block.kind === 'tools')
        .flatMap(block => block.tools?.map(tool => tool.name) ?? []);
      const toolNames = [...turn.items].sort((a, b) => a.position.sequence - b.position.sequence || a.position.part - b.position.part)
        .filter(item => item.callId).map(item => item.toolName);
      if (nativeNames.length !== toolNames.length || nativeNames.some((name, index) => name !== toolNames[index])) continue;
      ids.add(turn.id);
      turn.blockIds.forEach(id => members.add(id));
      byStart.set(turn.blockIds[0], turn);
    }
    return byStart.size ? { byStart, members, locator } : null;
  }

  function recoveredTurnView(timeline, turn, rows, locator) {
    const cut = turn.id + ':' + (turn.entryIds?.at(-1) ?? turn.finalResponseId ?? turn.input.id);
    const key = 'history:' + cut;
    let execution = timeline.execution.get(key);
    if (!execution) {
      const preferences = executionViewPreferences({ kind: 'runtime', sessionId: locator.nativeSessionId,
        workspaceId: locator.workspaceId, conversationId: locator.conversationId }, cut,
      { alias: turn.viewAlias, items: turn.items });
      execution = createExecutionTurnView({ document, preferences });
      const tools = turn.items.filter(item => item.callId)
        .map(item => ({ status: item.status === 'failed' ? 'error' : item.status }));
      const lastAssistant = { failed: turn.status === 'failed', interrupted: turn.status === 'interrupted',
        stopped: turn.status === 'cancelled' };
      execution.outcomeModel = deriveTurnOutcome({ tools, lastAssistant });
      execution.outcome = renderTurnOutcome(execution.outcomeModel);
      if (!channel) execution.outcome?.querySelector('.turn-outcome-line')?.setAttribute('aria-live', 'off');
      timeline.execution.set(key, execution);
    }
    if (execution.outcomeModel?.state === 'failed') {
      execution.outcomeModel.label = generationFailureText(null);
      updateTurnOutcome(execution.outcome, execution.outcomeModel);
    }
    const progress = [], steers = [], answer = [], boundaries = [], workOrder = [];
    const activities = [...turn.items].sort((a, b) => a.position.sequence - b.position.sequence || a.position.part - b.position.part);
    let activityIndex = 0;
    let plan = null, lastAnswer;
    for (const { block, info } of rows.slice(1)) {
      if (block.kind === 'plan') plan = info.node;
      else if (turn.finalResponseId && (block.kind === 'assistant' && block.messageId === turn.finalResponseId
        || block.kind === 'thinking' && lastAnswer && block.sourceMessageId === turn.finalResponseId)) {
        if (block.kind === 'assistant') lastAnswer = info.node;
        answer.push(info.node);
      }
      else if (block.kind === 'tools') {
        for (const tool of block.tools) workOrder.push({ activityId: activities[activityIndex++]?.id });
      } else if (block.kind === 'user') {
        steers.push(info.node);
        workOrder.push({ node: info.node, steer: true, startedAt: block.at,
          steerKey: block.id });
      } else if (block.kind === 'html_artifact') {
        boundaries.push(info.node); workOrder.push({ node: info.node, boundary: true });
      } else { progress.push(info.node); workOrder.push({ node: info.node }); }
    }
    execution.update({ turn, group: turn.group, items: turn.items, input: rows[0].info.node,
      plan, progress, steers, answer, boundaries, workOrder, outcomes: execution.outcome ? [execution.outcome] : [] });
    /* Verified whole-turn usage replaces the per-block fallback on the closing
     * assistant answer. */
    applyTurnUsage(lastAnswer, verifiedUsageRecords(turn), verifiedUsageOptions(turn));
    return { key, node: execution.node };
  }

  function composeExecutionRows(rows, timeline, record, recovered, history, canShow, frozenAt) {
    const { snapshot, groups, items: itemsByTurn } = history ? {} : executionSource(timeline, record);
    const used = new Set();
    const nodes = [];
    for (let index = 0; index < rows.length;) {
      const row = rows[index];
      if (!history && row.block.kind === 'user' && store.followsManualCompaction(row.block)) {
        const marker = row.info.compaction ??= el('div', 'rtc-compaction-boundary');
        const text = uiText('上下文已压缩', 'Context compacted');
        if (marker.firstChild?.textContent !== text) marker.textContent = text;
        if (onCompactionSummaries && record.owner?.sessionId && !marker.querySelector('.compaction-open')) {
          const scope = { kind: 'runtime', owner: { ...record.owner }, branchEpoch: record.branchEpoch };
          const open = el('button', 'btn tiny ghost compaction-open', uiText('查看本分支摘要', 'View branch summaries'));
          open.type = 'button';
          open.addEventListener('click', () => onCompactionSummaries(scope));
          marker.append(open);
        }
        nodes.push(marker);
      }
      const restored = recovered?.byStart.get(row.block.id);
      if (restored) {
        const through = index + restored.blockIds.length;
        const view = recoveredTurnView(timeline, restored, rows.slice(index, through), recovered.locator);
        nodes.push(view.node);
        used.add(view.key);
        index = through;
        continue;
      }
      const proof = store.executionWitness(record, row.block);
      const turn = row.block.kind === 'user' && proof?.sequence === proof?.inputSequence
        ? executionTurnForInput(snapshot, proof?.sequence) : null;
      const legacy = ({ info, outcome }) => {
        info.updateInput?.(null, null);
        nodes.push(info.node);
        if (outcome) nodes.push(outcome);
      };
      if (!turn) { legacy(row); index++; continue; }

      let end = index + 1;
      while (end < rows.length && store.executionWitness(record, rows[end].block)?.inputSequence === proof.sequence) end++;
      const members = rows.slice(index, end);
      index = end;
      const group = groups.get(turn.id);
      const items = itemsByTurn.get(turn.id) || [];
      const byStart = new Map(items.map(item => [item.position.sequence, item]));
      const toolsCovered = members.every(({ block }) => block.kind !== 'tools' || block.tools.every(tool => {
        const start = store.executionWitness(record, tool)?.sequence;
        return byStart.get(start)?.callId === tool.id && Number.isSafeInteger(start);
      }));
      const planCovered = !turn.plan || members.some(({ block, info }) => block.kind === 'plan' && !info.node.hidden);
      const inputCount = members.filter(({ block }) => block.kind === 'user').length;
      if (!toolsCovered || !planCovered || inputCount !== turn.additionalInputs.length + 1) {
        members.forEach(legacy);
        continue;
      }

      const answerResponses = new Set(turn.parts.filter(part => part.kind === 'answer' || part.kind === 'partial-answer')
        .map(part => part.message.id));
      const inputsByStart = new Map(turn.additionalInputs.map(input => [input.id, input]));
      const progress = [], steers = [], thinking = [], answer = [], outcomes = [], boundaries = [];
      let answerSequence, lastAnswer;
      const fallbackRunning = turn.attempts.some(attempt => attempt.kind === 'fallback' && attempt.status === 'running');
      let plan = null;
      for (const member of members) {
        const { block, info, outcome } = member;
        if (outcome && !fallbackRunning) outcomes.push(outcome);
        const { sequence, responseSequence } = store.executionWitness(record, block);
        if (block.kind === 'user') {
          info.updateInput?.(snapshot, member === row ? turn.input : inputsByStart.get(turn.id + ':input:' + sequence));
          if (member !== row) steers.push({ node: info.node, sequence, part: 0, at: block.at });
        } else if (block.kind === 'plan') {
          if (!info.node.hidden) plan = info.node;
        } else if (block.kind === 'html_artifact') {
          boundaries.push(info.node);
        } else if (block.kind === 'thinking' && block.state === 'streaming' && !answer.length) {
          thinking.push(info.node);
        } else if (block.kind === 'thinking' && answer.length && responseSequence === answerSequence) {
          answer.push(info.node);
        } else if (block.kind === 'assistant' && (answerResponses.has(turn.id + ':response:' + responseSequence)
            || block.state === 'streaming' && responseSequence === record.executionLive.responseSequence)) {
          answerSequence = responseSequence;
          lastAnswer = info.node;
          answer.push(info.node);
        } else if (block.kind !== 'tools') {
          progress.push(info.node);
        }
      }
      let execution = timeline.execution.get(turn.id);
      if (!execution) {
        const scope = snapshot.scope;
        const preferences = executionViewPreferences({ kind: 'runtime', sessionId: scope.owner.sessionId,
          workspaceId: scope.owner.workspaceId, conversationId: scope.owner.conversationId },
        executionLivePreferenceKey(scope, proof.sequence));
        execution = createExecutionTurnView({ document, preferences,
          onCompactionSummaries: onCompactionSummaries ? () => onCompactionSummaries(scope) : null });
        timeline.execution.set(turn.id, execution);
      }
      const positions = new Map(members.map((member, part) => [member.info.node,
        { sequence: store.executionWitness(record, member.block).sequence, part }]));
      const workOrder = [
        ...boundaries.map(node => ({ node, ...positions.get(node), boundary: true })),
        ...progress.map(node => ({ node, ...positions.get(node) })),
        ...steers.map(steer => ({ node: steer.node, ...positions.get(steer.node), steer: true,
          startedAt: steer.at, steerKey: steer.node.dataset.anchorId || steer.node.dataset.blockId
            || String(steer.sequence) })),
        ...items.map(item => ({ activityId: item.id, ...item.position })),
      ].sort((a, b) => a.sequence - b.sequence || a.part - b.part);
      execution.update({ turn, group, items, input: row.info.node, plan, progress, frozenAt,
        steers: steers.map(steer => steer.node), thinking, answer, outcomes, boundaries, workOrder });
      if (canShow(row.block) && !fallbackRunning) applyTurnUsage(lastAnswer, verifiedUsageRecords(turn), verifiedUsageOptions(turn));
      else applyTurnUsage(lastAnswer, [], verifiedUsageOptions(turn));
      nodes.push(execution.node);
      used.add(turn.id);
    }
    for (const [key, execution] of timeline.execution) {
      if (!used.has(key)) { execution.release(); timeline.execution.delete(key); }
    }
    return { nodes };
  }

  function supplementalInputs(blocks, record, snapshot) {
    const initial = new Set();
    const supplemental = new Set();
    for (const block of blocks) {
      if (block.kind !== 'user') continue;
      const proof = store.executionWitness(record, block);
      if (!proof) continue;
      if (proof.sequence === proof.inputSequence) {
        if (executionTurnForInput(snapshot, proof.sequence)) initial.add(proof.sequence);
      } else if (initial.has(proof.inputSequence)) supplemental.add(block);
    }
    return supplemental;
  }
  function renderTimeline(blocks, view, record, history, prefixBlocks = null) {
    if (!view.timeline) view.timeline = EMPTY_TIMELINE_VIEW();
    const mode = history ? 'history' : 'live';
    const frozenAt = history ? null : getRuntimeTransport().frozenAt;
    const ownerKey = record?.owner
      ? `${record.owner.runtimeId || ''}:${record.owner.runtimeGeneration || ''}:${record.owner.sessionId || ''}`
      : 'none';
    const restricted = history && unverifiedSnapshot(record, view.history);
    const historyChanged = history && (view.timeline.historyRef !== view.history || view.timeline.restricted !== restricted);
    view.timeline.restricted = restricted;
    const recordChanged = !history && view.timeline.recordRef !== record;
    if (view.timeline.mode !== mode || recordChanged || historyChanged) {
      clearExecutionViews(view.timeline);
      messageImages.clear();
      output.replaceChildren();
      view.timeline.nodes.clear();
      view.timeline.outcomeNodes.clear();
      view.timeline.settledTurns.clear();
      view.timeline.mode = mode;
    } else if (view.timeline.ownerKey !== ownerKey) {
      /* 换 runtime / 换一份历史时，旧终态的 block id 可能被复用；
       * 不清掉会把上一代运行的终态误挂到新记录上。 */
      disposeTimelineArtifacts(view.timeline);
      messageImages.prune(output);
      view.timeline.outcomeNodes.clear();
      view.timeline.settledTurns.clear();
    }
    view.timeline.ownerKey = ownerKey;
    view.timeline.recordRef = record;
    view.timeline.historyRef = history ? view.history : null;
    const recovered = recoveredExecutions(blocks, record, history ? view.history : null);
    const supplemental = history ? new Set() : supplementalInputs(blocks, record,
      executionSource(view.timeline, record).snapshot);
    if (recovered) {
      for (const block of blocks) if (block.kind === 'user' && recovered.members.has(block.id)
        && !recovered.byStart.has(block.id)) supplemental.add(block);
    }
    const actionsByBlock = new Map();
    const actionSupplemental = new Set(supplemental);
    if (!history) for (const block of blocks) if (store.isSupplementalRunInput(block)) actionSupplemental.add(block);
    const turnOutcomes = timelineTurnOutcomes(blocks, record, actionSupplemental, history);
    const outcomeByLastBlock = new Map();
    for (const turn of turnOutcomes) outcomeByLastBlock.set(turn.lastBlockId, turn);
    const outcomeByKey = new Map(turnOutcomes.map(turn => [turn.inputId, turn]));
    /* 每一轮只在最后一条 assistant 正文上放“重新生成”：它代表该轮回复的
     * 可见终点，点它重跑的是这一轮的用户消息。 */
    const turnOwnerByInput = new Map();
    let activeOwnerInput = null;
    for (const block of blocks) {
      if (block?.kind !== 'user') continue;
      if (actionSupplemental.has(block)) {
        if (activeOwnerInput) turnOwnerByInput.set(block, activeOwnerInput);
      } else {
        activeOwnerInput = block;
      }
    }
    const currentInput = blocks.findLast(block => block?.kind === 'user' && !actionSupplemental.has(block));
    const fallbackPhase = record ? fallback?.snapshot(record.item.conversationId)?.phase : null;
    const fallbackBusy = ['running', 'switching'].includes(fallbackPhase);
    const currentSettled = record?.settled === true && (record.settledAt != null || record.item?.activity === 'idle')
      && !fallbackBusy;
    const canShow = input => {
      if (history) return true;
      const ownerInput = input && actionSupplemental.has(input) ? (turnOwnerByInput.get(input) ?? currentInput) : input;
      if (!ownerInput) return currentSettled;
      if (ownerInput === currentInput && fallbackBusy) return false;
      const settlement = store.turnSettlement(record, ownerInput);
      if (settlement) return settlement.settled === true;
      return ownerInput !== currentInput || currentSettled;
    };
    let turnInput = null, turnLastAssistant = null;
    const recordActions = () => {
      if (turnLastAssistant && canShow(turnInput)) actionsByBlock.set(turnLastAssistant.id, { userIndex: turnInput?.userIndex });
    };
    for (const block of blocks) {
      if (block?.kind === 'user' && !actionSupplemental.has(block)) {
        recordActions();
        turnInput = block;
        turnLastAssistant = null;
      } else if (block?.kind === 'assistant') {
        turnLastAssistant = block;
      }
    }
    recordActions();
    const notify = text => {
      const target = viewOf(record?.item?.conversationId);
      if (!target) return;
      target.notice = text || '';
      draw();
    };
    const rows = history && !recovered ? null : [];
    const wanted = new Set();
    // Presentation may fold earlier text only when the next actual display
    // boundary is a tool block. It does not invent a run/attempt association.
    const workText = new Set();
    let pendingText = [];
    for (const block of blocks) {
      if (block.kind === 'assistant' && block.state !== 'streaming' && !['error', 'interrupted'].includes(block.state)) pendingText.push(block.id);
      else if (block.kind === 'tools') { pendingText.forEach(key => workText.add(key)); pendingText = []; }
      else if (block.kind !== 'thinking') pendingText = [];
    }
    const artifactScopeKey = resolveHtmlArtifactScope(record, view, history)?.key || 'none';
    const editDisabled = !history && !channel && !canEditUserMessage(record, view);
    for (const block of blocks) {
      if (!block || typeof block.id !== 'string') continue;
      let info = view.timeline.nodes.get(block.id);
      const sameWidget = info && block.kind === 'html_artifact' && block.artifact?.widgetId
        && info.block?.artifact?.widgetId === block.artifact.widgetId && info.artifactScopeKey === artifactScopeKey;
      if (sameWidget && info.block !== block) info.block = block;
      if (info && (info.block !== block || (block.kind === 'html_artifact' && info.artifactScopeKey !== artifactScopeKey))) {
        info.dispose?.();
        info.node.remove();
        view.timeline.nodes.delete(block.id);
        info = null;
      }
      if (!info) {
        info = createTimelineBlockNode(block, view, record, history, { notify,
          nativePrefix: Boolean(prefixBlocks && block.id.startsWith('native-prefix:')), readOnly: Boolean(prefixBlocks) });
        if (!info) continue;
        info.block = block;
        info.kind = block.kind;
        info.signature = '';
        view.timeline.nodes.set(block.id, info);
      }
      // Activity changes independently of the cached message content.
      if (info.editButton && info.editButton.disabled !== editDisabled) info.editButton.disabled = editDisabled;
      info.node.dataset.blockId = block.id;
      if (Number.isFinite(block.at)) info.node.dataset.turnObservedAt = String(block.at);
      else delete info.node.dataset.turnObservedAt;
      const work = block.kind === 'thinking' && !['streaming', 'error', 'interrupted'].includes(block.state)
        || block.kind === 'assistant' && workText.has(block.id);
      if (work) info.node.dataset.conversationWorkKind = block.kind;
      else delete info.node.dataset.conversationWorkKind;
      const actionTarget = actionsByBlock.get(block.id);
      const recoveredBlock = recovered?.members.has(block.id) === true;
      const signature = `lang:${languageRevision}|` + JSON.stringify(block) + (recoveredBlock ? '|recovered' : '')
        + (frozenAt !== null && !recoveredBlock && ['tools', 'thinking', 'plan'].includes(block.kind) ? '|frozen' : '')
        + (block.kind === 'user' && block.hasImages ? '|images:' + artifactScopeKey : '')
        + (block.kind === 'assistant' && actionTarget ? '|actions:' + (actionTarget.userIndex ?? '') : '')
        + (block.kind === 'plan'
        ? `|${record?.item?.lifecycle || ''}|${record?.item?.activity || ''}|${record?.approvals?.length || 0}|${record?.planBlock?.id || ''}`
        : '');
      if (info.signature !== signature) {
        info.signature = signature;
        info.update(block, actionTarget, recoveredBlock);
        if (restricted && ['user', 'assistant'].includes(block.kind)) restrictSnapshotActions(info.node);
      }
      info.setMotion?.(active && !history && !recoveredBlock && isSessionThinking(record?.item, record, view));
      const row = rows && { block, info, outcome: null };
      if (row) rows.push(row);
      wanted.add(info.node);

      const turn = outcomeByLastBlock.get(block.id);
      if (!turn) continue;
      /* 最后一轮只有 store 明确 settled 后才算终态；更早的轮次以用户消息为
       * 边界，已经结束。settledTurns 让已展示的终态在下一轮 agent_start 后
       * 仍然保留，不会因为 settled 翻转而消失。 */
      if (turn.complete) view.timeline.settledTurns.add(turn.key);
      if (!view.timeline.settledTurns.has(turn.key)) continue;
      let outcomeInfo = view.timeline.outcomeNodes.get(turn.key);
      if (!outcomeInfo) {
        const node = renderTurnOutcome(turn.outcome);
        if (!node) continue;
        outcomeInfo = { node, signature: '' };
        view.timeline.outcomeNodes.set(turn.key, outcomeInfo);
      }
      const outcomeSignature = JSON.stringify(turn.outcome);
      if (outcomeInfo.signature !== outcomeSignature) {
        outcomeInfo.signature = outcomeSignature;
        if (!channel) {
          const line = outcomeInfo.node.querySelector('.turn-outcome-line');
          if (history || turn.outcome.state === 'failed') line.setAttribute('aria-live', 'off');
          else line.removeAttribute('aria-live');
        }
        updateTurnOutcome(outcomeInfo.node, turn.outcome);
      }
      if (row) row.outcome = outcomeInfo.node;
      wanted.add(outcomeInfo.node);
    }
    for (const [key, info] of [...view.timeline.nodes]) {
      if (!wanted.has(info.node)) { info.dispose?.(); info.node.remove(); view.timeline.nodes.delete(key); }
    }
    for (const [key, info] of [...view.timeline.outcomeNodes]) {
      if (!wanted.has(info.node)) { info.node.remove(); view.timeline.outcomeNodes.delete(key); }
    }
    /* 有界视图态：清理当前模式下已经被截断的 block/tool 展开记录，
     * 另一模式（历史/实时）的记录保留，切回时仍能恢复。 */
    const prefix = mode + ':';
    const blockIds = new Set(blocks.map(block => block.id));
    const toolIds = new Set();
    for (const block of blocks) if (block.kind === 'tools') for (const tool of block.tools) toolIds.add(String(tool.id));
    for (const key of view.timeline.thinkingOpen.keys()) if (key.startsWith(prefix) && !blockIds.has(key.slice(prefix.length))) view.timeline.thinkingOpen.delete(key);
    for (const key of view.timeline.groupOpen.keys()) if (key.startsWith(prefix) && !blockIds.has(key.slice(prefix.length))) view.timeline.groupOpen.delete(key);
    for (const key of view.timeline.entryOpen.keys()) if (key.startsWith(prefix) && !toolIds.has(key.slice(prefix.length))) view.timeline.entryOpen.delete(key);
    for (const key of view.timeline.workOpen.keys()) if (key.startsWith(prefix) && !blockIds.has(key.slice(prefix.length))) view.timeline.workOpen.delete(key);
    const turnKeys = new Set(blocks.filter(block => block && block.kind === 'user').map(block => {
      const settlement = history ? null : store.turnSettlement(record, block);
      return settlement ? `${block.id}:${settlement.attemptId}` : block.id;
    }));
    for (const key of view.timeline.settledTurns) if (!turnKeys.has(key)) view.timeline.settledTurns.delete(key);
    /* 顺序由数据决定；这里只是把 DOM 对齐到数据，不猜测事件先后。
     * 只读历史没有 P5 恢复包时也使用原生消息自带的真实时间戳标注，
     * 否则带历史正文的旧会话永远看不到时长。归属仍只认本段用户消息。 */
    annotateNativeTurnTiming(blocks, view, actionSupplemental, outcomeByKey, history, record);
    syncNativeUsageActions(blocks, view, actionSupplemental, canShow);
    syncSettledUsageAction(blocks, view, actionSupplemental, record, canShow);
    const { nodes } = rows
      ? composeExecutionRows(rows, view.timeline, record, recovered, history, canShow, frozenAt)
      : { nodes: [...wanted] };
    if (!view.timeline.flow) view.timeline.flow = createConversationFlow({ document, preferences: {
      get: key => view.timeline.workOpen.get(prefix + key),
      set: (key, value) => view.timeline.workOpen.set(prefix + key, value),
    } });
    if (!history && waitingForOutput(record, view) && record.activeTurnInput && currentInput === record.activeTurnInput) {
      const text = uiText('正在处理…', 'Working…');
      if (working.textContent !== text) working.textContent = text;
      nodes.push(working);
    }
    const historyNav = historyNavigation(record, view);
    if (historyNav) nodes.unshift(historyNav);
    view.timeline.flow.render(output, nodes, { frozenAt });
    const tail = blocks.at(-1);
    view.timeline.stream = !history && tail?.state === 'streaming' && tail === record?.assistant?.tail
      ? { tail, owner: record.owner, revision: record.executionRevision, input: record.executionLive.input,
        branch: record.branchEpoch, size: blocks.length, truncated: record.truncated, clipped: record.timelineTruncated,
        thinking: record.thinkingActive } : null;
    mountHtmlArtifacts(output);
    /* 只有工作记录的回合没有助手正文可挂动作条；把统计入口放到折叠头
     * 所属的工作记录外层，避免入口随折叠列表一起藏掉。 */
    for (const bar of output.querySelectorAll('.message-actions-usage-only')) {
      const log = bar.closest('[data-conversation-work]');
      if (log && bar.parentElement !== log) log.append(bar);
    }
  }

  // The store has already accepted the frame. Only a stable, previously drawn
  // live tail can bypass grouping, ownership checks and history reconciliation.
  function updateStreamingTail(type) {
    const view = current(), record = store.get(id), timeline = view.timeline;
    const stream = timeline?.stream;
    if (!stream || !record || id !== renderedId || view.history || view.pendingHistory || view.pendingStop
      || timeline.recordRef !== record || stream.owner !== record.owner || stream.revision !== record.executionRevision
      || stream.input !== record.executionLive.input || stream.branch !== record.branchEpoch
      || stream.size !== record.timeline.length || stream.truncated !== record.truncated
      || stream.clipped !== record.timelineTruncated || stream.thinking !== record.thinkingActive) return false;
    const block = stream.tail, info = timeline.nodes.get(block.id);
    if (block.kind !== (type === 'text_delta' ? 'assistant' : 'thinking') || block.state !== 'streaming'
      || block !== record.assistant?.tail || block !== record.timeline.at(-1)
      || info?.block !== block || !output.contains(info.node)) return false;
    const navigating = isScrollNavigationPending(output);
    const follow = !navigating && followsOutput();
    const reading = !navigating && !follow && output.clientHeight > 0
      ? captureReadingPosition(output, output, { isPinned: false }) : null;
    const height = output.scrollHeight;
    info.update(block);
    info.signature = null;
    if (follow && output.scrollHeight > height) output.scrollTop = output.scrollHeight;
    else if (reading) restoreReadingPosition(output, output, reading);
    scrollButton.update();
    readingLayout.remember();
    return true;
  }

  // The live execution window can evict whole user turns. Open the separately
  // bounded native message list without merging it into the live reducer.
  let renderedPage = null, renderedRestricted = false;
  const earlierButton = el('button', 'btn ghost tiny');
  earlierButton.type = 'button';
  earlierButton.dataset.historyPage = 'earlier';
  // A search inside the execution window has no paging bar. Leave the disk
  // snapshot read-only and return to the Store's own, already recovered rows.
  function canLeaveSearch(view, record) {
    return view?.history?.searchSnapshot && !view.history.page && !view.pendingHistory
      && record?.owner?.sessionId && !record.needsNativeHistory && record === view.historyRecord
      && matchesLocator(record.item, view.historyLocator);
  }
  function leaveSearch(view) {
    view.history = view.historyPosition = view.nativeHistory = null;
    view.historyOnly = false;
    view.returnToLiveIntent = true;
  }
  const searchNav = el('nav', 'runtime-controls rtc-history-pages');
  const searchLabel = el('span', 'modal-desc');
  const latestButton = el('button', 'btn ghost tiny');
  searchNav.append(searchLabel, latestButton);
  function historyNavigation(record, view) {
    const earlier = canBrowseEarlier(record, view);
    if (!canLeaveSearch(view, record)) return earlier ? earlierButton : null;
    const label = uiText('只读历史', 'Read-only history');
    searchNav.setAttribute('aria-label', label);
    searchLabel.textContent = label;
    latestButton.textContent = uiText('返回最新', 'Latest');
    if (earlier && !searchNav.contains(earlierButton)) searchNav.insertBefore(earlierButton, latestButton);
    if (!earlier && searchNav.contains(earlierButton)) earlierButton.remove();
    return searchNav;
  }
  latestButton.type = 'button';
  latestButton.dataset.historyPage = 'recent';
  latestButton.onclick = () => {
    if (!presented() || !output.contains(latestButton) || !canLeaveSearch(current(), store.get(id))) return;
    leaveSearch(current());
    resetOutputNavigation();
    draw();
    output.focus({ preventScroll: true });
  };
  function canBrowseEarlier(record, view) {
    if (channel || view.history?.page || !record?.item.nativeSessionId) return false;
    const available = view.history
      ? view.history.execution?.truncated && view.history.messages?.length
      : record.timelineTruncated && record.owner?.sessionId;
    const transport = getRuntimeTransport();
    const offline = !transport.online || transport.recovering;
    const waiting = historyPages.needsActiveBranch(view, record, extractStableLocator(record.item, record.owner))
      && !historyPages.canVerify(record);
    earlierButton.disabled = Boolean(view.pendingHistory || offline || waiting);
    earlierButton.textContent = view.pendingHistory ? uiText('正在读取…', 'Loading…')
      : offline ? uiText('连接恢复后可查看更早消息', 'Earlier messages available after reconnecting')
      : waiting ? uiText('会话空闲后可查看更早消息', 'Earlier messages available when idle')
        : uiText('查看更早的消息', 'View earlier messages');
    return Boolean(available);
  }
  function focusHistoryPage() {
    resetOutputNavigation();
    setFollowReleased(output, true);
    output.scrollTop = 0;
    output.querySelector('[data-history-page="next"]:enabled, [data-history-page="recent"]')?.focus({ preventScroll: true });
    readingLayout.remember();
  }
  function resetOutputNavigation() {
    readingLayout.reset();
    scrollButton.cancelFollow();
    cancelScrollNavigation(output);
  }
  earlierButton.onclick = () => {
    const record = store.get(id), view = current();
    if (!presented() || !canBrowseEarlier(record, view) || earlierButton.disabled) return;
    view.returnToLiveIntent = false;
    const history = view.history;
    const locator = extractStableLocator(record.item, record.owner);
    if (history && (history.transport ?? history.origin?.transport) === getRuntimeTransport().epoch
      && !historyPages.needsActiveBranch(view, record, locator)) {
      view.history.page = { from: 0 };
      view.history.match = null;
      historyPages.begin(view, record);
      renderedHistory = null;
      draw();
      focusHistoryPage();
      void historyPages.verify(view, record);
    } else {
      if (locator) void loadHistory(locator, null, { earlier: true });
    }
  };

  /** 只读历史里的搜索落点。
   *
   * 只有真的找到对应行才滚动并标记 found；目标被 240 block / 1 MiB 窗口裁掉时
   * 明确说明「位于已裁剪范围之外」，不再把「历史打开了」当成「已定位」。
   * 这里只读当前 history 投影和已渲染 DOM，不重读历史、不跨会话、不改保留上限。 */
  function appendHistoryPages(view, page, count) {
    const history = view.history;
    const controls = el('nav', 'runtime-controls rtc-history-pages');
    controls.setAttribute('aria-label', uiText('浏览历史正文', 'Browse message history'));
    const ownsPage = (refresh = true) => presented() && controls.isConnected && current() === view && view.history === history
      && history.page === page && (!refresh || (channel || historyPages.sync(view, store.get(id))) && history.page === page);
    const navigate = (key, title, from) => {
      const button = el('button', 'btn ghost tiny', title);
      button.type = 'button';
      button.dataset.historyPage = key;
      button.onclick = () => {
        if (!ownsPage() || from !== null && history.source === 'frozen') return;
        // A title reopen can keep this page visible while checking the branch.
        // Returning to latest supersedes that read even if we keep a snapshot.
        if (from === null && view.historyController && !view.autoHistoryOrdinary) cancelHistoryRead(view);
        const latestRecord = from === null ? store.get(id) : null;
        const awaitingLatest = from === null && !latestRecord?.timeline?.length
          && (!latestRecord?.text || latestRecord.needsNativeHistory);
        const keepSnapshot = awaitingLatest && Array.isArray(history.messages) && history.messages.length > 0;
        if (from === null && !channel && !keepSnapshot) historyPages.cancel(history);
        history.page = from === null
          ? keepSnapshot ? { from: Math.max(0, history.messages.length - HISTORY_PAGE_SIZE) } : null
          : key === 'prev' ? { from, size: page.from - from } : { from };
        history.match = null;
        if (from === null && !keepSnapshot && (history.returnToLive || history.source === 'frozen')) {
          if (latestRecord?.owner?.sessionId) view.historyOnly = false;
          view.history = view.nativeHistory = null;
          view.autoHistoryRecord = null;
          view.autoHistoryAttemptRecord = null;
        }
        view.historyPosition = null;
        renderedHistory = null;
        // If exiting a frozen page requires an asynchronous reload, settle
        // the bottom on that new window, not on the temporary empty output.
        // Remember an explicit return-to-latest while hydration is still
        // building the live window. The retained snapshot may be the only
        // readable content for a moment, but it must not consume the user's
        // intent before the newly recovered messages arrive.
        view.returnToLiveIntent = awaitingLatest && (keepSnapshot || !view.history);
        draw();
        resetOutputNavigation();
        setFollowReleased(output, from !== null);
        output.scrollTop = from === null ? output.scrollHeight : 0;
        const next = from === null ? null : output.querySelector('[data-history-page="' + key + '"]')
          || output.querySelector('[data-history-page="' + (key === 'next' ? 'prev' : 'next') + '"]');
        (next || output).focus({ preventScroll: true });
        readingLayout.remember();
        if (from === null && !keepSnapshot && !view.history) loadOrdinaryHistory();
      };
      controls.append(button);
    };
    const end = historyPageEnd(page, count);
    const label = el('span', 'modal-desc');
    const source = el('span', 'rtc-history-source');
    source.setAttribute('role', 'status');
    label.append(source, ' ' + (page.from + 1) + '–' + end + ' / ' + count);
    source.textContent = uiText('历史正文', 'Messages');
    controls.append(label);
    if (!channel && !['saved', 'verified'].includes(history.source)) {
      const retry = el('button', 'btn ghost tiny', uiText('重新核对', 'Recheck'));
      retry.type = 'button';
      retry.dataset.historyPage = 'recheck';
      retry.onclick = () => {
        if (ownsPage(false)) void historyPages.verify(view, store.get(id), true);
      };
      controls.append(retry);
    }
    if (page.from) navigate('prev', uiText('上一页', 'Previous'), Math.max(0, page.from - HISTORY_PAGE_SIZE));
    if (end < count) navigate('next', uiText('下一页', 'Next'), end);
    navigate('recent', uiText('返回最新', 'Latest'), null);
    output.append(controls);
  }

  function updatePageStatus(history, record, pageFocus) {
    const controls = output.querySelector('.rtc-history-pages');
    const retry = controls?.querySelector('[data-history-page="recheck"]');
    if (!retry) return;
    const source = controls.querySelector('.rtc-history-source');
    const text = history.check ? uiText('核对中…', 'Checking…')
      : history.failed ? uiText('未核实', 'Unverified')
        : uiText('先前历史', 'Saved');
    if (source.textContent !== text) source.textContent = text;
    const hideRetry = !history.failed || Boolean(history.check);
    const disabled = hideRetry || !historyPages.canVerify(record) && !historyPages.canRefreshSaved(record);
    // Chromium drops focus to BODY when disabling a focused button. Transfer
    // it synchronously, before the request, and respect later user input.
    if (disabled && document.activeElement === retry) {
      controls.querySelector('[data-history-page="recent"]').focus({ preventScroll: true });
    }
    retry.disabled = disabled;
    retry.hidden = hideRetry;
    for (const button of controls.querySelectorAll('[data-history-page="prev"], [data-history-page="next"]')) {
      // Keep a reader's keyboard position on failed verification. The click
      // handler checks the frozen source independently of disabled styling.
      const frozen = history.source === 'frozen';
      const focused = button === document.activeElement || button.dataset.historyPage === pageFocus;
      const retainFocus = frozen && history.failed && !history.check && focused;
      button.disabled = frozen && !retainFocus;
      if (retainFocus) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
  }

  function updateHistoryLocate(view, surfaceActive) {
    const match = view.history?.match || null;
    if (!match) {
      view.locateNotice = '';
      locateNotice.textContent = '';
      delete output.dataset.historyMatch;
      delete output.dataset.historyMatchState;
      return;
    }
    /* 中央没显示 Runtime 时先不判定；等切回来再滚，避免后台视图偷偷改滚动位置。 */
    if (!surfaceActive) return;
    const messageId = match.messageId;
    const index = match.userIndex;
    const matchKey = JSON.stringify([messageId, index]);
    if (output.dataset.historyMatch === matchKey) {
      locateNotice.textContent = runtimeNoticeText(view.locateNotice || '');
      return;
    }
    const rows = [...output.querySelectorAll('.rtc-history-message')];
    const row = messageId ? rows.find(item => item.dataset.historyMessageId === messageId)
      : Number.isInteger(index) && index >= 0 ? rows.find(item => item.dataset.historyUserIndex === String(index)) : null;
    let state;
    if (row) {
      for (const execution of view.timeline.execution.values()) {
        if (execution.node.contains(row)) { execution.reveal(row); break; }
      }
      view.timeline.flow?.reveal(row);
      scrollRowIntoView(output, row, 'center');
      view.locateNotice = '';
      state = 'found';
    } else {
      const trimmed = view.history.truncated === true || view.history.execution?.truncated === true;
      view.locateNotice = historyTargetText(trimmed);
      state = trimmed ? 'trimmed' : 'missing';
    }
    output.dataset.historyMatch = matchKey;
    output.dataset.historyMatchState = state;
    locateNotice.textContent = runtimeNoticeText(view.locateNotice);
  }

  function draw({ passiveReturn = false } = {}) {
    cancelPendingPaint();
    if (!host || !alive) return;
    // Settings and Planner keep the selected conversation alive. Store updates,
    // receipts and reconnect handling continue. show() paints the current cut
    // on return, including a first selection where root.hidden is still true.
    if (!channel && (host.hidden || !root.isConnected)) return;
    const r = store.get(id), view = current(), child = channelState();
    const transport = getRuntimeTransport();
    const transportBlocked = !transport.online || transport.recovering;
    setThinkingFloatPaused(output, transportBlocked || !active || Boolean(view.history) || view.pendingHistory || view.pendingStop
      || r?.item?.lifecycle !== 'ready' || r?.item?.activity !== 'running' || Boolean(r?.item?.error)
      || (r?.approvals?.length || 0) > 0);
    if (channel && !channelCurrent()) {
      browserPreview.leave();
      setThinkingFloatPaused(output, true);
      scrollButton.setRunning(false);
      setState(child.statusText || '子聊天身份已失效，请重新打开');
      input.disabled = send.disabled = stop.disabled = historyBtn.disabled = true;
      return; // Never project a replacement native identity into an old tab.
    }
    /* 「这一次 draw 是不是刚切到这条会话」——必须在下面写 renderedId 之前取。
     * 滚动策略要用它区分「用户主动切过来」与「同一条会话内的流式更新」。 */
    const entered = renderedId !== id;
    const restricted = unverifiedSnapshot(r, view.history);
    const pageFocus = !entered && renderedPage && renderedPage !== view.history?.page && output.contains(document.activeElement)
      ? document.activeElement.dataset.historyPage || 'output' : null;
    const restoreInteraction = !entered && renderedHistory && renderedPage && view.history?.page
      && renderedPage !== view.history.page && (renderedHistory === view.history || ['verified', 'saved'].includes(view.history.source))
      ? capturePageInteraction(output) : null;
    if (entered || renderedHistory !== (view.history || null) || renderedPage !== (view.history?.page || null)) resetOutputNavigation();
    /* 切换会话/视图时，旧的就地编辑器不能留在 detached DOM 里继续持有
     * “正在编辑”状态；恢复原节点，但不抢新视图的焦点。用量弹层锚在旧
     * 会话的动作条上，也必须随视图一起关闭，不能浮在另一条会话上。 */
    if (entered && !channel) {
      closeUsagePopover();
      try { closeMessageEditor({ restore: true, focus: false }); } catch { /* editor may be detached */ }
    }
    // Capture intent before text/thinking/tool changes can increase scrollHeight.
    const navigating = !entered && isScrollNavigationPending(output);
    const wasNearBottom = !navigating && !entered && !view.history && followsOutput();
    const prevScrollHeight = output.scrollHeight || 0;
    const reading = !navigating && !entered && !wasNearBottom && output.clientHeight > 0
      ? captureReadingPosition(output, output, { isPinned: false }) : null;
    root.hidden = !id;
    if (!id) { setThinkingFloatPaused(output, true); scrollButton.setRunning(false); subagentTasks?.setParent(null); browserPreview.leave(); messageImages.clear(); return; }
    const primaryState = !channel ? primaryAgentRouting()?.snapshot(id, true) : null;
    const externalHistory = primaryState?.turnCount > 0 || !!primaryState?.live || primaryState?.unknown ||
      r?.item.primaryHistory && !primaryState?.restored;
    const heading = r?.item?.title || r?.item?.sessionName || models?.get(id)?.sessionName || r?.item?.workspace?.branch || '并行会话';
    title.textContent = runtimeDisplayTitle(r?.item,
      primaryDisplayTitle(r?.item, heading, primaryState, uiText('未命名会话', 'Untitled session')),
      uiText('未命名会话', 'Untitled session'));
    title.title = title.textContent;
    if (active) publishTitle(title.textContent, r?.item);
    drawModels(r, view);
    drawSubmissionNotice(r, view, child.notice);
    const missingFolder = !r?.owner && needsProject(view.resumeFailure);
    if (retryResume) {
      retryResume.textContent = missingFolder && onChooseProject ? uiText('选择项目', 'Choose project') : uiText('重试', 'Retry');
      retryResume.disabled = !active || view.autoResuming || transportBlocked;
    }
    if (composerNote) {
      composerNote.textContent = child.hint || '';
      composerNote.hidden = !composerNote.textContent;
    }
    locateNotice.textContent = runtimeNoticeText(view.locateNotice || '');
    const thinkingNow = isSessionThinking(r?.item, r, view);
    if (!channel) {
      announceWorking(r, view);
      const phase = currentPhase(r, view, transport, primaryState);
      root.dataset.phase = phase.kind;
      if (view.queuedInput && (view.queuedInput.input !== r?.activeTurnInput
        || view.queuedInput.sentFrom !== r?.userIndexSeq)) view.queuedInput = null;
      const queued = (r?.queueCount > 0 || view.queuedInput) && ['running', 'waiting'].includes(phase.kind);
      let queueText = '';
      if (r?.owner && !view.history && transport.online && !transport.recovering) {
        if (r.queueCount > 0) queueText = uiText(`${r.queueCount} 条消息排队中，Esc 将停止并清空队列`,
          `Queued messages: ${r.queueCount}. Esc stops the run and clears the queue.`);
        else if (queued) queueText = uiText('Esc 将停止并清空队列', 'Esc stops the run and clears the queue.');
        else if (r.queueNotice === 'unconfirmed') queueText = uiText('队列清空未获确认，请核对消息后再发送。', 'Queue clearing unconfirmed. Check your messages before resending.');
        else if (r.queueNotice) queueText = uiText(`已清空 ${r.queueNotice} 条排队消息`, `Queued messages cleared: ${r.queueNotice}`);
      }
      if (queueStatus.textContent !== queueText) queueStatus.textContent = queueText;

      setState(notice.textContent || view.autoResuming && !view.pending ? '' : queued ? uiText('追加指令已排队', 'Follow-up queued')
        : phase.text, !queued && phase.runCue);
    } else setState(child.statusText || uiText('读取子聊天状态…', 'Reading subagent status…'));

    // History remains a read-only native snapshot. Its evidence limits belong
    // to the transcript's accessible description, not a second management bar.
    if (view.history) output.setAttribute('aria-description', formatHistoryState(view.history, r?.owner));
    else output.removeAttribute('aria-description');
    if (view.history) {
      setThinkingFloatPaused(output, true);
      const executionBlocks = Array.isArray(view.history.execution?.timeline) ? view.history.execution.timeline : [];
      if (executionBlocks.length && !view.history.page) {
        if (renderedHistory !== view.history || renderedId !== id) {
          delete output.dataset.renderedText;
          renderedHistory = view.history; delete output.dataset.historyMatch; delete output.dataset.historyMatchState;
        }
        renderTimeline(executionBlocks, view, r, true);
      } else if (renderedHistory !== view.history || renderedId !== id || view.timeline.mode !== null
        || renderedPage !== (view.history.page || null) || renderedRestricted !== restricted) {
        clearExecutionViews(view.timeline);
        view.timeline.mode = null;
        view.timeline.nodes.clear();
        view.timeline.outcomeNodes.clear();
        view.timeline.settledTurns.clear();
        output.replaceChildren(); let userIndex = 0;
        delete output.dataset.renderedText;
        const messages = Array.isArray(view.history.messages) ? view.history.messages : [];
        const page = view.history.page;
        const snapshot = restricted;
        if (page) messageImages.clear();
        if (page) appendHistoryPages(view, page, messages.length);
        const toolSummary = view.history.toolSummary;
        const toolItems = Array.isArray(toolSummary?.items) ? toolSummary.items : [];

        const placedTools = new Map();
        const unconfirmedTools = [];
        for (const item of toolItems) {
          const pos = item?.messagePosition;
          if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos <= messages.length) {
            let list = placedTools.get(pos);
            if (!list) { list = []; placedTools.set(pos, list); }
            list.push(item);
          } else {
            unconfirmedTools.push(item);
          }
        }

        if (!page && unconfirmedTools.length) {
          const unconfirmedBox = el('div', 'rtc-history-unconfirmed');
          unconfirmedBox.append(el('div', 'rtc-history-unconfirmed-title', uiText('位置未确认', 'Position unconfirmed')));
          for (const item of unconfirmedTools) {
            unconfirmedBox.append(createHistoryToolRow(item), document.createTextNode('\n'));
          }
          output.append(unconfirmedBox);
        }

        const end = page ? historyPageEnd(page, messages.length) : messages.length;
        // The final tool position is after the last message. Intermediate
        // pages must leave that boundary to the next page.
        const through = end === messages.length ? end : end - 1;
        for (let i = page?.from || 0; i <= through; i++) {
          const toolsAtPos = placedTools.get(i);
          if (toolsAtPos) {
            for (const item of toolsAtPos) {
              output.append(createHistoryToolRow(item), document.createTextNode('\n'));
            }
          }
          if (i < messages.length) {
            const source = messages[i];
            const limit = source.role === 'user' ? MAX_USER_TEXT : MAX_BLOCK_TEXT;
            const message = source.role === 'user' ? { ...source, text: boundUserText(source.text).text }
              : page && source.text?.length > limit ? { ...source, text: source.text.slice(0, limit) + '…' } : source;
            const row = el('div', 'rtc-history-message');
            row.dataset.role = message.role;
            row.setAttribute('aria-label', message.role === 'user' ? uiText('你', 'You') : uiText('助手', 'Assistant'));
            row.append(el('div', 'rtc-history-role', message.role === 'user' ? uiText('我', 'You') : uiText('助手', 'Assistant')));
            if (message.messageId) row.dataset.historyMessageId = message.messageId;
            if (message.role === 'user') {
              if (!channel) rememberNativeInput(row, source.text);
              const index = page || Object.hasOwn(message, 'userIndex') ? message.userIndex : userIndex;
              if (Number.isInteger(index)) row.dataset.historyUserIndex = String(index);
              userIndex++;
            }
            if (message.role === 'assistant') {
              // Keep the same visible file label on both sides of verification
              // so selection offsets remain valid. Strip actions before mount.
              appendRuntimeContent(row, message.text, { fileLinks: fileLinksForRecord(r) });
            } else {
              const body = el('div', 'rtc-history-user-text', message.text);
              const binding = snapshot ? null : messageImageBinding(r, view, true);
              const refs = messageImageReferences(message.imageRefs).filter(ref => message.messageId || ref.digest);
              const visibleImages = binding && refs.length;
              const shown = messageImageText(message.text, visibleImages ? refs.length : 0);
              if (!channel && message.role === 'user' && shown.text) body.replaceChildren(...userBody({ content: shown.text }).childNodes);
              else body.textContent = shown.text;
              body.hidden = !shown.text;
              row.append(body);
              if (visibleImages) row.append(messageImages.row(refs, { scope: binding, messageId: message.messageId, names: shown.names,
                isCurrent: () => messageImageCurrent(r, view, true, binding) }));
              if (message.role === 'user') row.append(messageActions(widgetSubmissionText(message.text)));
            }
            // Both roles accept Markdown. Keep local reading, disclosure and
            // copying, never launch a link or chart against an unverified owner.
            if (snapshot) restrictSnapshotActions(row);
            output.append(row);
          }
        }
        if (!page && !messages.length && !toolItems.length) {
          output.textContent = uiText('（没有可显示的正文）', '(No content to display)');
        } else if (!messages.length) {
          output.append(el('span', 'rtc-history-empty', uiText('（没有可显示的正文）', '(No content to display)')));
        }
        const historyNav = historyNavigation(r, view);
        if (historyNav) output.prepend(historyNav);
        renderedHistory = view.history; delete output.dataset.historyMatch; delete output.dataset.historyMatchState;
      }
      if (!channel && view.history.page) updatePageStatus(view.history, r, pageFocus);
    } else {
      renderedHistory = null;
      view.locateNotice = '';
      locateNotice.textContent = '';
      delete output.dataset.historyMatch;
      delete output.dataset.historyMatchState;
      const liveBlocks = Array.isArray(r?.timeline) ? r.timeline : [];
      const prefix = channel && view.childHistoryBase?.record !== r ? view.childHistoryBase?.blocks : null;
      // Native history is installed at a verified cut in the runtime store.
      // Never concatenate a separate ordinary history request with live frames.
      const blocks = prefix?.length ? [...prefix, ...liveBlocks] : liveBlocks;
      if (blocks.length) {
        delete output.dataset.renderedText;
        renderTimeline(blocks, view, r, false);
      } else {
        clearExecutionViews(view.timeline);
        messageImages.clear();
        view.timeline.mode = null;
        view.timeline.nodes.clear();
        view.timeline.outcomeNodes.clear();
        view.timeline.settledTurns.clear();
        const curText = r?.text || '';
        const emptyText = !curText && !channel && root.dataset.phase === 'draft' && !externalHistory
          ? uiText('发送第一条消息，开始会话', 'Send a message to start this conversation')
          : !curText && !channel && !externalHistory && !r?.owner && r?.item.lifecycle === 'dormant'
            && !r.item.hasHistory && r.item.provisional !== true && !view.pendingHistory
            ? uiText('没有可显示的历史内容。', 'No history content to display.') : '';
        // A backend handoff retains a plain summary while the execution
        // timeline is empty. Never turn that summary into live file actions.
        const summaryOnly = !channel && !!curText && (!r?.owner || r.needsNativeHistory || !transport.online || transport.recovering);
        if (output.dataset.renderedText !== curText || output.dataset.renderedEmptyText !== emptyText || renderedId !== id
          || output.dataset.summaryOnly !== String(summaryOnly)) {
          output.dataset.summaryOnly = String(summaryOnly);
          output.dataset.renderedText = curText;
          output.dataset.renderedEmptyText = emptyText;
          output.replaceChildren();
          if (emptyText) {
            const empty = el('span', 'rtc-history-empty', emptyText);
            if (root.dataset.phase === 'draft') {
              const mascot = document.querySelector('#welcomeReady .welcome-mascot');
              if (mascot) empty.prepend(mascot.cloneNode(true));
            }
            output.append(empty);
          }
          else if (curText) {
            appendRuntimeContent(output, curText, { isBlock: true, fileLinks: fileLinksForRecord(r) });
            if (summaryOnly) restrictSnapshotActions(output);
          }
        }
      }
    }

    if (!view.history && !r?.timeline?.length && canBrowseEarlier(r, view) && !output.contains(earlierButton)) {
      output.prepend(earlierButton);
    }
    if (subagentTasks) subagentTasks.setParent(runtimeTaskParent(r, store.backendInstance()), {
      passiveReturn,
      readOnly: Boolean(view.history) || !r?.owner,
      // After an interrupted first turn even a dormant session can lack a
      // verified file. Wait for binding before querying its native branch.
      deferInventory: r?.item.hasHistory === false
        || Boolean(r?.owner && (r.item.lifecycle !== 'ready' || !r.owner.sessionId)),
    });
    if (active && attachmentPageActive) messageImages.mount(output);
    else messageImages.prune(output);
    if (active) conversationNav?.rebuildConversationNav();
    browserPreview.show(id, { visible: active, history: Boolean(view.history) });

    const curLoc = r ? extractStableLocator(r?.item, r?.owner) : null;
    const curLocKey = runtimeDraftKey(curLoc);
    const locatorChanged = curLocKey !== renderedLocatorKey;
    renderedLocatorKey = curLocKey;

    reconcileTextDraftKey(id, view);

    if (!view.draftRestored) {
      maybeRestoreDraft(id);
    }
    if (!channel) {
      // Focus is re-established after the new backend's first snapshot. The
      // mounted composer is already visible even when focused is still false.
      if (active && r && !runtimeSubmissionPending(id)) showRecoveryNotice(r);
      const previousNotice = view.attachmentNotice;
      maybeRestoreAttachments(id, view);
      if (view.attachmentNotice !== previousNotice) drawSubmissionNotice(r, view, child.notice);
    }

    if (renderedId !== id || locatorChanged || document.activeElement !== input) {
      const text = r?.draft || '';
      if (input.value !== text || entered) { input.value = text; autoGrowTextarea(input); }
    }
    updateDraftNotice();
    renderedId = id;
    void view.messageEditor?.refreshAvailability();
    /* 断线只锁定发送/停止，草稿仍可继续编辑并持久化。 */
    input.disabled = !channelCurrent();
    const selecting = navigationPending();
    input.readOnly = missingFolder || selecting || Boolean(r?.item.draftUnavailable) || Boolean(view.pendingSteer);
    input.placeholder = missingFolder ? uiText('仅可查看历史消息', 'History is read-only') : channel ? uiText('给子代理发送消息…', 'Message the subagent…')
      : r?.item.provisional === true && !externalHistory ? uiText('输入第一条消息…', 'Enter the first message…') : uiText('给当前会话发送任务…', 'Give the current session a task…');

    /* 这些判据全部来自**当前会话自己的**视图态 —— A 的 pending 不会禁用 B 的控件。 */
    const live = Boolean(r?.owner), stopping = stoppingRun(r, view);
    const busy = view.pending || stopping;
    stop.disabled = busy || !live || r?.item?.activity === 'idle';
    if (!channel) {
      const blocked = imageBlocked(id);
      const attachmentsInvalid = view.attachments.length && (!ownsUpload(id, view.uploadScope)
        || view.attachments.some(a => a.loading || attachmentSendBlocked(a) || blocked && a.kind === 'image'));
      const fallbackActive = fallback?.active?.(id) === true;
      const modelState = models?.get(id);
      const joiningRead = r?.item.projectDraft === true && r.item.provisional === true && !r.item.hasHistory
        && !r.item.error && r.item.activity === 'idle' && modelState?.initialRead;
      const modelBlocked = modelState?.writeUnconfirmed || (modelState?.pending && !joiningRead);
      // Bridge readiness can arrive before Pi's native session ID is bound.
      // During automatic background restore of an opened historical session,
      // allow submitting so submitOrdinary joins the in-flight restore flight.
      const restoringInFlight = bindingFirstDraft(r) || (Boolean(view.autoResumeFlight)
        && (r?.item?.lifecycle === 'starting' || r?.item?.lifecycle === 'ready' && live && !r.owner.sessionId));
      const steer = steeringInput(r, view);
      enqueue.hidden = !steer || !!view.attachments.length || !['project', 'worktree'].includes(r?.item.kind)
        || r.item.projectDraft === true || !textDraftKey(r);
      enqueue.textContent = uiText('排队 8 秒', 'Queue 8s');
      send.title = !enqueue.hidden ? uiText('立即追加，不经过本地队列', 'Send immediately without queuing')
        : steer ? uiText('追加指令', 'Add instruction') : uiText('发送消息', 'Send message');
      send.setAttribute('aria-label', send.title);
      if (steer) input.placeholder = enqueue.hidden ? uiText('向当前任务追加指令…', 'Add an instruction to the current task…')
        : uiText('回车排队，8 秒内可取消。点发送立即追加。', 'Enter to queue for 8s. Click Send to add now.');
      const compacting = isRuntimeCompacting(r);
      const submitting = runtimeSubmissionPending(id);
      send.disabled = missingFolder || selecting || Boolean(r?.item.draftUnavailable) || transportBlocked || busy || submitting || Boolean(modelBlocked) || Boolean(attachmentsInvalid) || compacting || (live && !restoringInFlight
        ? !r.owner.sessionId || r.item.lifecycle !== 'ready' || (r.item.activity !== 'idle' && !steer)
        : !restoringInFlight && (r?.item?.lifecycle !== 'dormant' || !resumeWorkspace(r.item) || (!curLoc && r.item.hasHistory === true)));
      const attachReason = missingFolder ? uiText('项目文件夹不可用，仅可查看历史消息', 'Project folder unavailable. History is read-only.')
        : selecting ? uiText('正在切换会话，请稍后添加附件', 'Switching conversations. Add files when ready.')
        : r?.item.draftUnavailable ? uiText('草稿不可用，请重新打开会话后添加附件', 'Draft unavailable. Reopen the conversation to add files.')
        : stopping ? uiText('正在停止任务，请稍后添加附件', 'Stopping the task. Add files when ready.')
        : busy || submitting ? uiText('正在发送，请稍后添加附件', 'Sending. Add files after sending finishes.')
        : !uploadScope(id) ? uiText('工作区尚未就绪，暂时无法添加附件', 'Workspace not ready. Files cannot be added yet.') : '';
      attach.disabled = Boolean(attachReason);
      enqueue.disabled = send.disabled;
      delivery.refresh(steer, send.disabled);
      const recovered = queue.render(r, view, store.backendInstance(), languageRevision, !isBlockingHistory(view) && !missingFolder);
      const route = !channel && primaryAgentRouting()?.snapshot(id, true);
      renderRecoveryRecord(recovered, { canSend: (!route || route.restored && !route.selection && !route.busy && !route.saving) &&
        !send.disabled && r?.item.activity === 'idle' && !r.item.projectDraft && !r.needsNativeHistory,
        canEdit: !selecting && !r?.item.draftUnavailable && !submitting && !busy, queued: queue.holdsEntry });
      attach.title = attachReason || (blocked
        ? uiText('添加文件：当前模型不支持图片，普通文件仍可用', 'Add files. This model does not support images, but regular files are available.')
        : uiText('添加文件：图片 / PDF / Word / 文本', 'Add files: image / PDF / Word / text'));
      attach.setAttribute('aria-label', attach.title);
      drawAttachments(id, view, blocked);
      drawFallbackStatus();
      drawGenerationRetry(r, view);
      stop.hidden = !live || (r?.item?.activity === 'idle' && !fallbackActive && !compacting);
      stop.disabled = transportBlocked || stop.hidden || stopping || (compacting ? compactionStopPending(r) : busy && !fallbackActive && !view.pendingSteer);
      stop.title = transportBlocked ? uiText('核对会话后可停止任务', 'Check sessions before stopping a task') : compacting ? uiText('停止上下文压缩', 'Stop context compaction')
        : r?.item?.activity === 'running' || r?.item?.activity === 'stopping' || view.pendingStop
          ? uiText('停止当前会话并清空全部排队消息（Esc）', 'Stop the current session and clear all queued messages (Esc)')
          : uiText('停止当前会话', 'Stop current session');
      stop.setAttribute('aria-label', stop.title);
      send.setAttribute('aria-busy', String(busy || submitting || view.attachments.some(a => a.restore === 'pending')));
    }
    if (primaryState?.selection || primaryState?.busy || primaryState?.running || primaryState?.cleanupPending) {
      const attachmentsBlocked = primaryState.selection?.permission === 'full' && view.attachments.length &&
        (!ownsUpload(id, view.uploadScope) || view.attachments.some(a => a.loading || attachmentSendBlocked(a) || !a.path));
      send.disabled = Boolean(missingFolder || selecting || r?.item.draftUnavailable || transportBlocked ||
        busy || runtimeSubmissionPending(id) || primaryState.busy || primaryState.running || primaryState.cleanupPending ||
        attachmentsBlocked || r?.item.activity === 'running' || r?.item.activity === 'stopping');
      send.title = uiText('发送消息', 'Send message');
      send.setAttribute('aria-label', send.title);
      // An uncertain receipt locks resubmission, but it isn't ongoing work.
      send.setAttribute('aria-busy', String(!primaryState.unknown && (primaryState.busy || primaryState.running)));
      enqueue.hidden = true; delivery.refresh(null, true);
      const nativeBusy = r?.item.activity === 'running' || r?.item.activity === 'stopping' || isRuntimeCompacting(r);
      if (!nativeBusy) {
        stop.hidden = !primaryState.running;
        stop.disabled = Boolean(transportBlocked || primaryState.stopping);
        stop.title = uiText('停止当前回复', 'Stop the current reply');
        stop.setAttribute('aria-label', stop.title);
      }
    }
    if (channel) {
      const current = channelCurrent();
      send.disabled = transportBlocked || busy || !current || child.canSend !== true;
      stop.disabled = transportBlocked || busy || !current || child.canStop !== true;
      stop.hidden = child.canStop !== true;
      historyBtn.disabled = busy || !current || view.pendingHistory;
      liveBtn.hidden = !live || !view.history; liveBtn.disabled = busy;
      send.setAttribute('aria-busy', String(busy));
    }

    const key = JSON.stringify([id, r?.owner, r?.approvals, transportBlocked]);
    if (key !== approvalKey) {
      for (const row of approvals.children) {
        const field = row.querySelector('textarea');
        if (field && row._runtimeApproval && row._runtimeOwner) {
          approvalDrafts.set(row._runtimeApproval, { owner: row._runtimeOwner, value: field.value });
        }
      }
      /* Language changes rebuild the controls so their labels/ARIA are
       * localized. Preserve an unsubmitted input by its owner and approval
       * identity while rebuilding. The owner is part of the key so A's draft
       * can never be shown in B when both Pi requests reuse an id. */
      const priorRows = forceApprovalRebuild ? new Map() : new Map([...approvals.children].map(row => [row._runtimeApproval, row]));
      forceApprovalRebuild = false;
      approvalKey = key; approvals.replaceChildren();
      for (const a of channel ? [] : r?.approvals || []) {
        const priorRow = priorRows.get(a);
        if (priorRow && same(r.owner, priorRow._runtimeOwner) && same(priorRow._runtimeOwner, r.owner)) {
          priorRow.querySelectorAll('button,textarea').forEach(control => { control.disabled = a.submitting === true || transportBlocked && control.tagName === 'BUTTON'; });
          approvals.append(priorRow); continue;
        }
        const approvalOwner = { ...r.owner }, approvalId = id;
        const choice = approvalChoice(a);
        const row = el('div', 'rtc-approval'); row.append(el('p', '', choice?.title || a.title));
        const actions = el('div', 'rtc-approval-actions');
        appendChoiceDetails(row, choice);
        if (a.message) row.append(el('p', '', a.message));
        if (Number.isSafeInteger(a.approvalDeadline)) {
          const deadline = el('p', 'rtc-approval-deadline');
          row.append(deadline);
          // Match the server deadline; this text never sends an approval decision.
          // Stop scheduling once the row is removed or the deadline elapses.
          const updateDeadline = () => {
            const remaining = Math.max(0, a.approvalDeadline - Date.now());
            const seconds = Math.ceil(remaining / 1000);
            deadline.textContent = seconds ? uiText(
              `约 ${seconds} 秒后到期，Pi 将按默认值处理。`,
              `Expires in about ${seconds} s. Pi will use the default.`,
            ) : uiText('Pi 审批期限已到。', 'The Pi approval deadline has passed.');
            if (remaining > 0) setTimeout(() => {
              if (deadline.isConnected) updateDeadline();
            }, Math.max(20, remaining % 1000 || 1000));
          };
          updateDeadline();
        }
        row._runtimeApproval = a;
        row._runtimeOwner = approvalOwner;
        const respond = response => {
          if (!same(store.get(approvalId)?.owner, approvalOwner)) return Promise.resolve(null);
          row.querySelectorAll('button,textarea').forEach(control => { control.disabled = true; });
          return respondToRuntimeApproval(approvalOwner, a, () => action(approvalId, { action: 'command', owner: approvalOwner, command: approvalResponseCommand(a, response) }));
        };
        if (!choice || choice.note) row.append(el('p', 'rtc-approval-note', choice ? choice.note : a.method === 'select' ? uiText(
          '请核对选项的适用范围。取消会拒绝本次请求。', 'Check the scope of your choice. Cancel rejects this request.',
        ) : uiText(
          '一次性决定；取消会拒绝本次请求。',
          'One-time decision. Cancel rejects this request.',
        )));
        if (a.method === 'confirm') { const yes = el('button', 'btn primary', uiText('允许一次', 'Allow once')); const no = el('button', 'btn', uiText('拒绝', 'Reject')); yes.type = no.type = 'button'; yes.onclick = () => respond({ confirmed: true }); no.onclick = () => respond({ confirmed: false }); actions.append(yes, no); }
        else if (a.method === 'select') for (const [index, value] of a.options.entries()) {
          const label = choice?.labels[index] || a.optionLabels?.[index] || value;
          const b = el('button', 'btn', label);
          b.type = 'button'; b.onclick = () => respond({ value });
          if (choice && index === choice.primaryIndex) b.classList.add('primary');
          actions.append(b);
        }
        else {
          const value = el('textarea');
          value.setAttribute('aria-label', a.title || uiText('审批输入', 'Approval input'));
          const priorDraft = approvalDrafts.get(a);
          if (priorDraft && same(priorDraft.owner, approvalOwner) && same(approvalOwner, priorDraft.owner)) value.value = priorDraft.value;
          value.addEventListener('input', () => approvalDrafts.set(a, { owner: approvalOwner, value: value.value }));
          const submit = el('button', 'btn primary', uiText('提交', 'Submit'));
          submit.type = 'button'; submit.onclick = () => respond({ value: value.value }); row.append(value); actions.append(submit);
        }
        const cancel = el('button', 'btn ghost', uiText('取消', 'Cancel')); cancel.type = 'button'; cancel.onclick = () => respond({ cancelled: true }); actions.append(cancel); row.append(actions);
        row.querySelectorAll('button,textarea').forEach(control => { control.disabled = a.submitting === true || transportBlocked && control.tagName === 'BUTTON'; });
        approvals.append(row);
      }
    }
    renderedPage = view.history?.page || null;
    renderedRestricted = restricted;
    if (!channel) {
      const history = view.history;
      const verified = history && !restricted && history.source === 'verified' &&
        history.sessionId === r?.owner?.sessionId && matchesLocator(r?.item, view.historyLocator) &&
        view.historyRecord === r && !observationChange(history.origin, observeHistory(r));
      if (!history || verified) primaryAgentRouting()?.project(output, id, 'runtime', history?.page
        ? { ...history, pageEnd: historyPageEnd(history.page, history.messages.length) } : history);
      else for (const row of output.querySelectorAll('[data-primary-turn]')) row.remove();
    }
    if (pageFocus && !output.contains(document.activeElement)) {
      const buttons = [...output.querySelectorAll('.rtc-history-pages button:not(:disabled):not([hidden])')];
      (buttons.find(button => button.dataset.historyPage === pageFocus) || buttons.at(-1) || output).focus({ preventScroll: true });
    }
    // Restore by conversation. During streaming, explicit reading intent takes
    // precedence over bottom proximity, including the first small wheel step.
    if (view.history) {
      restoreInteraction?.();
      if (view.returnToLiveIntent && view.history.page && !entered) output.scrollTop = output.scrollHeight;
      else if (!entered && reading) restoreOutput(reading);
      const position = view.historyPosition;
      if (entered && position?.history === view.history) {
        if (!restoreOutput(position.bookmark)) output.scrollTop = position.top;
        if (position.match) {
          output.dataset.historyMatch = position.match;
          output.dataset.historyMatchState = position.state;
        }
      }
      updateHistoryLocate(view, active);
    } else if (view.pendingLiveLocate && active) {
      const match = view.pendingLiveLocate;
      view.pendingLiveLocate = null;
      const rows = [...output.querySelectorAll('.rtc-history-message')];
      const row = match.messageId ? rows.find(item => item.dataset.historyMessageId === match.messageId)
        : Number.isInteger(match.userIndex) && match.userIndex >= 0
          ? rows.find(item => item.dataset.historyUserIndex === String(match.userIndex)) : null;
      if (row) {
        for (const execution of view.timeline.execution.values()) {
          if (execution.node.contains(row)) { execution.reveal(row); break; }
        }
        view.timeline.flow?.reveal(row);
        scrollRowIntoView(output, row, 'center');
      } else if (reading) {
        restoreReadingPosition(output, output, reading);
      }
    } else if (entered) {
      const bookmark = scrollTops.get(id);
      if (!restoreOutput(bookmark)) output.scrollTop = output.scrollHeight;
      // A short transcript may fit without emitting its first scroll event.
      if (output.clientHeight > 0) scrollTops.set(id, captureOutput());
    } else if (wasNearBottom && (output.scrollHeight || 0) > prevScrollHeight) {
      output.scrollTop = output.scrollHeight;
    } else if (reading && !view.history?.match) {
      restoreReadingPosition(output, output, reading);
    }
    if (view.returnToLiveIntent && active && !view.history?.page && (view.history || r?.timeline?.length || r?.text)) {
      view.returnToLiveIntent = false;
      setFollowReleased(output, false);
      output.scrollTop = output.scrollHeight;
    }
    /* 回到底部按钮：滚的是 output 自己；仅在真实思考态展示原有思考动画，
     * 非思考态恢复向下箭头。切会话后根据新会话状态决定展示内容。 */
    scrollButton.setRunning(thinkingNow, { restart: entered });
    scrollButton.update();
    readingLayout.remember();
    extensionUi?.refresh();
    promptSuggestion?.refresh();
    taskCheckpoints?.update();
  }

  return {
    element: root,
    presentAttachmentPicker,
    get conversationId() { return id; },
    get activeConversationId() { return presented() ? id : null; },
    // The independent chat keeps this composer mounted. Only its current,
    // editable project session may accept a model selection from that chat.
    canSelectProjectModel(target) {
      if (channel || !target || id !== target || !presented() || navigationPending()) return false;
      const record = store.get(id), view = views.get(id);
      return canConfigureModels(record, view) && !record.item.error && !record.item.draftUnavailable
        && !view?.pendingHistory && !view?.pendingStop && !view?.dispatching && !runtimeSubmissionPending(id)
        && !isRuntimeCompacting(record) && !fallback?.active?.(id);
    },
    /** 会话选择只影响显示。普通历史会话立即呈现历史并在后台自动恢复运行实例。 */
    show(next, { automaticHistory = true, autoResume = true } = {}) {
      subagentTasks?.allowInventory();
      if (next !== id) {
        if (!channel && id) leaveHistory(current());
        resetReadingIntent();
        extensionUi?.leave();
        promptSuggestion?.clear();
      }
      focusEpoch++;
      renderedAttachments = null;
      modelPicker.close();
      const nextView = next && !channel ? viewOf(next) : null;
      if (automaticHistory && canLeaveSearch(nextView, store.get(next))) leaveSearch(nextView);
      if ((next !== id || !active) && nextView?.pendingHistory) {
        cancelHistoryRead(nextView);
        nextView.autoHistoryRecord = null;
      }
      active = true;
      if (nextView) nextView.historyOnly = !autoResume;
      for (const a of nextView?.attachments || []) {
        if (a.restore !== 'retry') continue;
        Object.assign(a, { restore: 'pending', loading: true, uploadFailed: false, error: '' });
        nextView.attachmentRevision++;
      }
      if (next === id) {
        ensureModels(id, true);
        draw();
        if (!channel && automaticHistory) loadOrdinaryHistory();
        if (!channel && autoResume && !nextView?.resumeFailure) void autoResumeOrdinarySession(id);
        void resumeRuntimePendingEdit(id);
        return;
      }
      resetSpokenRun();
      composing = false;
      inlineCommandMenu?.resetContext();
      flushCurrentDraft(id);
      saveScroll();
      if (id) suspendTimeline(viewOf(id).timeline);
      messageImages.clear();
      conversationNav?.clearConversationNav();
      id = next || null;
      root.dataset.conversationId = id || '';
      ensureModels(id, true);
      approvalKey = ''; renderedId = null; renderedLocatorKey = null;
      draw();
      if (!channel && automaticHistory) loadOrdinaryHistory();
      if (!channel && autoResume) void autoResumeOrdinarySession(id);
      void resumeRuntimePendingEdit(id);
    },
    draw,
    refreshSubagents: () => subagentTasks?.refresh({ reconnect: true }),
    revealTask(row) {
      if (!presented() || row.locator?.conversationId !== id) return false;
      if (row.kind === 'child') return subagentTasks?.reveal(row.parent, row.taskId);
      if (row.kind !== 'approval') return true;
      const target = [...approvals.children].find(node => node._runtimeApproval?.id === row.requestId
        && store.get(id)?.approvals.includes(node._runtimeApproval));
      if (!target) return false;
      target.tabIndex = -1;
      target.focus();
      return true;
    },
    /** Embedded child reads use the same proven history endpoint; never resume. */
    async readHistory() {
      const record = store.get(id), locator = extractStableLocator(record?.item, record?.owner);
      if (!alive || !channelCurrent() || !locator) return false;
      await loadHistory(locator);
      return alive && channelCurrent() && Boolean(current().history);
    },
    async openHistory(locator, match = null) {
      if (!matchesLocator(store.get(locator?.conversationId)?.item, locator)) return false;
      resetOutputNavigation();
      resetSpokenRun();
      this.show(locator.conversationId, { automaticHistory: false, autoResume: false });
      const intent = focusEpoch, view = current(), expected = { ...locator };
      const stillSelected = () => alive && active && intent === focusEpoch && id === expected.conversationId
        && matchesLocator(store.get(id)?.item, expected);
      if (!channel) await view.autoHistory;
      if (!stillSelected()) return false;
      // Share only an in-flight read of the very same cut. A new click owns
      // the destination; the server response does not know the UI's match.
      let search = view.search;
      if (search && view.pendingHistory && view.historyToken === search.token
        && Boolean(search.match) === Boolean(match)
        && view.historyRecord === store.get(id) && view.historyStamp === historyStamp(store.get(id))
        && search.backendEpoch === store.backendEpoch() && sameStableLocator(search.locator, expected)) {
        search.match = match;
        search.visit = focusEpoch;
      } else {
        search = { locator: expected, match, visit: focusEpoch, backendEpoch: store.backendEpoch() };
        view.search = search;
        search.read = loadHistory(expected, search);
        search.token = view.historyToken;
      }
      let opened;
      try { opened = await search.read; }
      finally { if (view.search === search) view.search = null; }
      if (!opened || !stillSelected() || view.historyToken !== search.token || !view.history) return false;
      void resumeRuntimePendingEdit(expected.conversationId);
      return true;
    },
    /** 离开中央视图时记下滚动位置。 */
    leave() {
      if (!channel && id) leaveHistory(current());
      extensionUi?.leave();
      delivery?.close();
      promptSuggestion?.clear();
      taskCheckpoints?.leave();
      cancelPendingPaint();
      resetReadingIntent();
      resetOutputNavigation();
      active = false;
      resetSpokenRun();
      working.remove();
      if (!channel) setState('');
      setThinkingFloatPaused(output, true);
      scrollButton.setRunning(false);
      browserPreview.leave();
      messageImages.clear();
      conversationNav?.clearConversationNav();
      modelPicker.close();
      composing = false;
      inlineCommandMenu?.resetContext();
      focusEpoch++;
      flushCurrentDraft(id);
      saveScroll();
      if (id) suspendTimeline(viewOf(id).timeline);
    },
    dispose() {
      cancelPendingPaint();
      resetReadingIntent();
      queue?.dispose();
      alive = false;
      inlineCommandMenu?.destroy();
      setThinkingFloatPaused(output, true);
      modelPicker.dispose();
      layoutObserver?.disconnect();
      if (inputLayoutFrame) window.cancelAnimationFrame(inputLayoutFrame);
      composing = false;
      flushCurrentDraft(id);
      offDraft(); draftCoordinator.dispose();
      subagentTasks?.dispose();
      browserPreview.dispose();
      messageImages.dispose();
      if (!channel) historyPages.dispose();
      conversationNav?.dispose();
      readingLayout.dispose();
      scrollButton.dispose();
      if (typeof window !== 'undefined' && unloadHandler) {
        window.removeEventListener('beforeunload', unloadHandler);
      }
      window.removeEventListener('pagehide', attachmentPageHide);
      window.removeEventListener('pageshow', attachmentPageShow);
      for (const view of views.values()) {
        cancelHistoryRead(view);
        view.history?.check?.abort();
        view.autoResumeController?.abort(); view.cancelReady?.(); view.submitController?.abort(); discardDraftAttachments(view); clearExecutionViews(view.timeline);
      }
      extensionUi?.dispose();
      delivery?.close();
      promptSuggestion?.dispose();
      taskCheckpoints?.dispose();
      offSubmission(); unsubscribe(); unsubscribeLanguage(); root.remove();
      document.removeEventListener('pi-gui:runtime-title', onTitleEvent);
      /* 只拆自己建的那一份投影；外部传进来的（`display`）归外部管。 */
      if (ownsProjection) projection.dispose();
    },
    openTaskRecap(targetId = id) {
      if (channel || targetId !== id) return false;
      taskCheckpoints?.open(targetId);
      return true;
    },
  };
}
