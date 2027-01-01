import { applyPromptSuggestionSettings, loadPromptSuggestionSettings, resetPromptSuggestionSettings } from './prompt-suggestion-settings.js';
import { hydrateIcons } from './ui/icons.js';
import { initSettingsSurface } from './ui/settings-surface.js';
import { initFileLinks } from './file-links-ui.js';
import { initSidebarLayout } from './ui/sidebar-layout.js';
import { initSurfacePreferences } from './surface-preferences.js';
/* Pi GUI — 前端入口。
 *
 * 这个文件只做三件事：
 *   1. 装配：把各模块需要的回调接上（分叉、流式开关）
 *   2. 事件路由：SSE 收到的事件按 type 分发到对应模块
 *   3. 绑定与启动：DOM 事件、快捷键、首次加载
 * 具体逻辑都在同目录的模块里 —— 这个文件应该越薄越好。
 *
 * 数据流：SSE 收 pi 的 RPC 事件 → 渲染；POST /api/command 发命令。
 * 关键约定（来自 pi docs/rpc.md）：
 *   - message_update 只给 delta，不带累积快照；需要按 contentIndex 自行组装，
 *     并以 message_end.message 为最终权威。
 *   - tool_execution_update.partialResult 是「累积」值，直接替换显示即可。
 *   - 权限确认走 extension_ui_request / extension_ui_response 子协议。
 */

import { $, el, S, invalidateStop } from './state.js';
import { fmt } from './util.js';
import { renderModelPicker, rememberRecentModel } from './ui3-model-picker.js';
import { createInlineCommandMenu } from './ui/inline-command-menu.js';
import { observeFallbackEvent, cancelFallback } from './fallback.js';
import { recoveryForFailure } from './error-recovery.js';
import { sendCommand, runtimeSessionAction, setRuntimeOperationObserver, setRequestFailureReporter, fetchSessions, fetchRuntimeSessions, fetchExtensions, messageEditStatus, messageEditRecover, fetchProjectConfig, readCompactionSummary } from './api.js';
import { createCompactionDialogs } from './compaction.js';
import { installRendererLogging, logRendererEvent } from './log-client.js';
import { configureRuntimeSessions } from './runtime-sessions.js';
import { acknowledgeRuntimeExecutionReplay, classicExecutionBranchEpoch, getClassicExecutionTimeline, markClassicExecutionDisconnected, observeClassicExecution,
  retireClassicExecution, runtimeExecutionCursor } from './execution-timeline-state.js';
import { sameExecutionScope } from './execution-timeline-adapter.js';
import { resetClassicExecutionView, scheduleClassicExecutionView, setClassicCompactionReader } from './classic-execution-view.js';
import { observeWebEvent } from './web-access.js';
import { observeSubagentEvent } from './subagents.js';
import { observeMemoryEvent } from './memory.js';
import { observeBrowserEvent } from './browser.js';
import { observeGuiBrowserEvent, initGuiBrowserState } from './gui-browser-capabilities.js';
import { observeMcpEvent } from './mcp-observer.js';
import { createToolReplay } from './tool-observation.js';
import { initEnvironmentSetup, observeEnvironmentEvent, openEnvironmentSettings, environmentNeedsSetup } from './environment-setup.js';
import { cancelPendingApprovals, expireAll, observeApprovalEvent, approvalSnapshot, showClassicApproval } from './approval.js';
import { acceptSubagentEvent } from './subagent-capabilities.js';
import { configureFeedbackContext, configureNotificationLogging, refreshFeedbackContext, toast, withdrawToast, withNotificationSource } from './ui/toast.js';
import { resumePendingMessageEdit, clearPendingMessageEdit, messageEditErrorText } from './ui/message-edit.js';
import { syncExtensionNoticeRun } from './extension-notices.js';
import { mountClassicExtensionUi } from './extension-ui-classic.js';
import { isDialogRequest } from './approval-model.js';
import { closePop, currentAnchor, openPop, pop, popItem, popTitle, popVisible } from './ui/popover.js';
import { closeModal, openModal } from './ui/modal.js';
import { applyProjectState, loadStatus, setBridgeState, setBridgeReconciler, setTransportOnline, setStatus, setRuntimeTitle } from './shell.js';
import { createBridgeRecovery } from './bridge-recovery.js';
import { samePath, sameProjectPath } from './util.js';
import { autoGrow, initComposerLayout, setModelControlsHook, updateSendState } from './composer.js';
import {
  boot,
  captureClassicBootReplay,
  compactNow,
  observeClassicCompaction,
  resetClassicCompaction,
  syncClassicCompaction,
  exportHtml,
  forkFrom, cloneCurrentBranch,
  newSession,
  setNewSessionNavigator,
  onResponse, disconnectClassicSubmission,
  onStopState,
  recoverClassicClone,
  recoverClassicExecutionHistory,
  setModel,
  setSessionListRefresh,
  setThinkingLevel,
  refreshModelState,
  currentClassicModelCatalog,
  refreshModelCatalog,
  stop,
  submit,
} from './rpc.js';
import {
  attachErrorRecovery,
  beginTurn,
  captureTrailingError,
  classicThreadSessionId,
  clearRetryNotice,
  dropTrailingError,
  ensureThread,
  onMessageEnd,
  onMessageStart,
  onMessageUpdate,
  onSettled,
  interruptActive,
  setClassicThinking,
  setStreaming,
  showRetryNotice,
  syncWelcome,
} from './messages.js';
import { beginPlanTaskBoundary } from './plan-live.js';
import { onToolEnd, onToolStart, onToolUpdate, onToolWait } from './tools.js';
import { openBranchPanel, setForkHandler, setRuntimeForkHandler } from './tree.js';
import {
  openCtxTip, renderCtxChip, onTurnUsage, contextUsage, nativeContextUsage, setRuntimeUsageScope,
  observeRuntimeQuotaModel, invalidateQuota, renderRemoteQuota, acceptQuotaState, quotaLabel, statsQuota,
  beginUsageTurn, onAssistantMessageStart, onAssistantMessageEnd, onTurnThroughputSettled,
} from './usage.js';
import { requestSessionStats } from './session-stats.js';
import { bindClassicAttachmentPicker, filesFromDataTransfer, handleFiles, renderAttachments } from './attachments.js';
import { openActionMenu, MENU_ICONS } from './ui/action-menu.js';
import { loadProjects, openDirPicker, setSessionsSlot, setProjectSessionActions, reconcileManagedWorktree, flushProjectSessionAction, registeredProject, registeredProjects, expandConversationProject, projectForConversation, setConversationProject } from './projects.js';
import { loadProviders, openProvidersPanel, openProviderAuthPanel, setProviderModelPicker, restartPi as restartClassicPi } from './providers.js';
import { applyProjectPreferences, openProjectSettings, hasProjectSettingsTarget, setRuntimeModelCatalog } from './project-config.js';
import { loadGitStatus, openChangesPanel, refreshGitNow } from './git.js';
import { openExtensions } from './extensions/page.js';
import { clearSkillsBadge, loadSkillsBadge, openSkillsSettings } from './skills/page.js';
import { openMcpSettings } from './mcp-settings.js';
import { resetDrift } from './schema-drift.js';
import { loadPlannerBadge, onExecutionEvent, openPlanner, requestPlannerReturn, setTaskSessionViewer, setSessionBoardViewer } from './planner.js';
import { clearSessionPlans, mountSessionPlans, refreshSessionPlans } from './session-plans.js';
import { renderSidebarSessions, refreshSidebarSessions, renderProjectPreviewRows, currentSessionTitle, renameCurrentSession, expandSidebarSessions, createSidebarPreviewRow, openSidebarPreviewSession, setRuntimeHistoryHandler, setSessionOpenHandler, setSelectedSession, withSidebarSessionMotion } from './sessions.js';
import { handleSessionTitleEvent, loadSessionTitleSettings, renameSessionTitle } from './session-titles.js';
import { createSessionNavigation } from './session-navigation.js';
import { createSessionFocus, createSessionSelection, sessionSelectionKey, rememberProjectView, rememberedProjectDraft } from './session-selection.js';
import { initSidebarSearch, openSessionSearch as openSessionSearchEntry, toggleSessionSearch, closeSessionSearch } from './sidebar-search.js';
import { initConversationNav } from './conversation-nav.js';
import { createScrollButton } from './scroll-button.js';
import { copyDiagnosticsSummary } from './diagnostics.js';
import { openLogs } from './logs.js';
import { initUpdateAuto } from './update.js';
import { initSidebarNotifications } from './sidebar-notifications.js';
import { initPiUpdateAuto } from './pi-update.js';
import { showChat, showRuntimeConversation, runtimeViewElement, runtimeComposerInput, workspaceView } from './ui/workspace-surface.js';
import { captureTaskScope } from './project-task-query.js';
import { openProjectTasks } from './project-tasks.js';
import { createRuntimeConversation } from './runtime-conversation.js';
import { createChatAgents } from './chat-agents.js';
import { createSubagentTasks } from './subagent-tasks.js';
import { openSubagentConversation, observeSubagentConversation } from './subagent-conversation.js';
import { nativeSubagentStore } from './subagent-model.js';
import { taskDisplayScope } from './subagent-scope.js';
import { createRuntimeSecondary } from './runtime-secondary.js';
import { openBrowserSettings } from './browser-settings.js';
import { setGitConversationScope, gitConversationScope, fetchFiles, searchWorkspaceFiles } from './api.js';
import { setRuntimeFocusHandler, focusRuntimeById } from './runtime-nav.js';
import { flushDeferredRuntimeResources, refreshRuntimeResources, launchRuntimeSession, runtimeActionNotice, runRuntimeLifecycleAction,
  compactionStopPending, stopRuntimeCompaction } from './runtime-resources.js';
import { restartRuntimeSession, showRestartNotice } from './runtime-restart.js';
import { isRuntimeCompacting } from './runtime-store.js';
import { createRuntimeModels } from './runtime-models.js';
import { createRuntimeFallback } from './runtime-fallback.js';
import { createTaskReminders } from './task-reminders.js';
import { openTaskReminderDialog, reminderLabel } from './task-reminder-dialog.js';
import { getClassicBranchHistory } from './api.js';
import { createReconnection } from './reconnection.js';
import { createRuntimeRecovery } from './runtime-recovery.js';
import { extractStableLocator, sameStableLocator, syncApprovalNotice } from './runtime-draft.js';
import { projectDraftSubmission, runtimeSubmissionBlocksLifecycle, onRuntimeChange, runtimeStore, setRuntimeApprovalObserver, setRuntimeStoreRejectObserver, seedRuntimeSnapshot, observeRuntimeFrame, observeRecoveredRuntimeFrame, refreshRuntimeViews, getRuntimeTransport, setRuntimeTransport, runtimeStopPending, stopRuntimeTurn } from './runtime-state.js';
/* P24：日常使用面 —— 命令注册表、快捷键、草稿恢复、状态条。
 * 全部由这一层装配：它们要调的动作都在别的模块里，装配层是唯一同时认识
 * 「谁提供动作」与「谁需要动作」的地方。 */
import { registerShortcut, installShortcuts, assertNoConflicts, loadShortcutOverrides } from './shortcuts.js';
import { openShortcutHelp } from './ui/shortcut-help.js';
import { defineCommands, setDynamicCommands } from './palette-model.js';
import { initDraft, draftSync, clearDraft } from './draft.js';
import { onUiLanguageChange, shouldSendOnEnter, uiText } from './ui-language.js';
import { startupNotice, NOTICE_ACTIONS } from './status-copy.js';
import { showNotice, hideNotice } from './ui/notice.js';
import { knownSessions, switchToSessionById } from './sessions.js';
import { initRightPane } from './right-pane.js';
import { openSpecsPanel } from './specs-panel.js';
import { openCollabPanel } from './collab-panel.js';
import { openTerminalPanel } from './terminal-panel.js';
import { openFilesPanel } from './files-panel.js';
import { openSplitWorkbench } from './ui/split-workbench.js';
import { openSessionChangesPanel } from './session-changes-panel.js';
import { attachBrowserPane, isBrowserAvailable } from './browser-pane.js';
import { configureSecondaryPane, registerSecondaryTool, openSecondaryTool, showSecondaryPane, restoreOrdinaryPanel } from './ui/secondary-surface.js';
import { openProcessPanel as openClassicProcessPanel } from './process-panel.js';
import { openAboutSettings } from './about.js';
import { openSystemSettings } from './system-settings.js';
import { openAppearance } from './appearance.js';
import { initVizIntegration } from './viz-integration.js';

/* 日志只做观察：未捕获异常、网络失败与 SSE 断连在这里接入，
 * 不改变任何业务状态机。 */
installRendererLogging();
configureNotificationLogging(logRendererEvent);
setRequestFailureReporter((route, reason, status) => {
  logRendererEvent('network.request_failed', { route, reason, httpStatus: status });
});
setRuntimeApprovalObserver(syncApprovalNotice);
setRuntimeStoreRejectObserver((reason, extra = {}) => {
  logRendererEvent('ui.runtime_frame_rejected', {
    reason,
    ...(Number.isInteger(extra.sequenceGap) ? { sequenceGap: extra.sequenceGap } : {}),
  });
});
{
  const missing = Object.values(el).filter((node) => !node).length;
  if (missing) logRendererEvent('ui.dom_missing', { module: 'app', operation: 'bootstrap', count: missing });
}

/* ---------- 装配 ---------- */

// Local material preference is application-owned, not tied to an Appearance mount.
const surfacePreferencesOwner = initSurfacePreferences();

// tree.js 的节点点击要触发分叉，但 tree.js 不能 import rpc.js（会成环），
// 所以在这里把回调递进去。
setForkHandler(forkFrom, cloneCurrentBranch);

/* 会话列表挂在当前项目那一行下面（参考 Codex，不单开窗口）。
 * projects.js 不 import sessions.js，由这里把渲染函数递进去。 */
setSessionsSlot(renderSidebarSessions);

/* 侧栏和所有新建入口使用同一个会话选择。后端 focus 只同步
 * Browser/attention 等资源，不决定中央视图，也不启动或停止会话。 */
const runtimeModels = createRuntimeModels({
  isActive: id => runtimeConversation.activeConversationId === id,
  onChange: id => {
    if (runtimeConversation.conversationId !== id) return;
    observeRuntimeQuotaModel(id, runtimeModels.get(id));
    runtimeConversation.draw();
    chatAgents?.refreshProject();
  },
});
setRuntimeModelCatalog(runtimeModels);
const taskReminders = createTaskReminders({
  store: runtimeStore,
  subscribe: onRuntimeChange,
  transport: getRuntimeTransport,
  navigate: focusRuntimeById,
  announce: (kind, open) => toast(reminderLabel(kind), 'info',
    { important: true, dedupeToken: Symbol(), action: { label: uiText('查看', 'View'), run: open } }),
});
window.addEventListener('focus', taskReminders.wake);
document.addEventListener('visibilitychange', taskReminders.wake);
/* P1 自动备用：逐会话故障转移协调器。与 Classic fallback.js 同源的安全重试
 * 条件，但身份判据是 runtime owner 全键 —— A 的切换与 B 的生成互不取消。 */
const runtimeFallback = createRuntimeFallback({
  store: runtimeStore,
  subscribe: onRuntimeChange,
  action: runtimeSessionAction,
  models: runtimeModels,
  taskReminders,
  config: (scope, options) => fetchProjectConfig({ kind: 'runtime', scope }, options),
  notify: (text, kind, id) => {
    // The timeline owns visible results. Only surface an otherwise unreported
    // local failure here. Background results belong to the notification bell.
    if (kind === 'info' || runtimeConversation.activeConversationId !== id
      || runtimeFallback.snapshot(id)?.history.length || runtimeStore.get(id)?.generationFailure) return;
    toast(text, kind);
  },
  onStatusChange: conversationId => {
    if (runtimeConversation.activeConversationId === conversationId) runtimeConversation.draw();
    if (!runtimeFallback.active(conversationId)) sidebarNotifications?.fallbackChanged(conversationId);
  },
});
setRuntimeOperationObserver(runtimeFallback.observeOperation);
const compactionDialogs = createCompactionDialogs({ openModal, read: readCompactionSummary,
  readClassic: getClassicBranchHistory, subscribe: onRuntimeChange });
setClassicCompactionReader(openBranchSummaries);
const runtimeConversation = createRuntimeConversation({ host: runtimeViewElement(), models: runtimeModels, onTitle: setRuntimeTitle,
  onCompactionSummaries: openBranchSummaries,
  onRestart: target => restartSelectedRuntime(target),
  batchToolUpdates: true,
  navigationPending: () => S.openingRuntimeChat,
  onChooseProject: chooseChatProject,
  hydrate: (id, owner) => recoverRuntimes.one(id, owner), subagentOpener: openSubagentConversation, fallback: runtimeFallback,
  onBrowserExpand: target => runtimeSecondary?.openBrowserPreview(target) || Promise.resolve({ ok: false, code: 'desktop_required' }),
  onModelSettings: () => $('navProviders').click(), onAgentWorkspace: openAgentWorkspace,
  agentMentions: () => chatAgents?.mentions,
  agentRoutes: () => chatAgents?.agentRoutes() });
const classicSubagentTasks = createSubagentTasks({ getHost: () => S.thread || ensureThread(), openHistory: openSubagentConversation });
let replacedClassicSubagentSession = null;
function syncClassicSubagentTasks() {
  const threadId = classicThreadSessionId();
  const sessionId = threadId || S.legacyOwner?.sessionId || S.state?.sessionId;
  const blocked = !threadId && sessionId === replacedClassicSubagentSession;
  const owner = S.legacyOwner?.sessionId === sessionId ? S.legacyOwner : null;
  classicSubagentTasks.setParent(!S.hasProject || S.switching || blocked || !sessionId ? null
    : { kind: 'classic', nativeSessionId: sessionId,
      scope: taskDisplayScope(owner, sessionId, owner && classicExecutionBranchEpoch(owner)) }, { readOnly: !owner });
}
for (const name of ['pi-gui:classic-history-rendered', 'pi-gui:session-evidence-context'])
  document.addEventListener(name, syncClassicSubagentTasks);
document.addEventListener('pi-gui:session-switch', () => {
  replacedClassicSubagentSession = classicThreadSessionId() || S.legacyOwner?.sessionId || S.state?.sessionId;
  classicSubagentTasks.setParent(null);
});
document.addEventListener('pi-gui:workspace-generation', () => classicSubagentTasks.setParent(null));
configureFeedbackContext(() => {
  if (workspaceView() !== 'runtime') return null;
  const id = runtimeConversation.conversationId, owner = runtimeStore.get(id)?.owner;
  return [id, ...['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'].map(key => owner?.[key] ?? null)];
});
onRuntimeChange(refreshFeedbackContext);
const conversationScopeActive = () => Boolean(gitConversationScope());

const syncRuntimeFocus = createSessionFocus({
  focus: owner => runtimeSessionAction({ action: 'focus', owner }),
  blur: owner => runtimeSessionAction({ action: 'blur', owner }),
});
let chatAgents;
let navigatedDuringRecovery = false;
function syncSelectedFocus(frame, navigation = false) {
  const showingRuntime = workspaceView() === 'runtime' && !chatAgents?.inChat();
  const covered = !showingRuntime && gitConversationScope() && ['settings', 'planner', 'tasks'].includes(workspaceView());
  const record = showingRuntime || covered ? runtimeStore.get(sessionSelection.selected) : null;
  const owner = record?.owner;
  const transport = getRuntimeTransport();
  // A manual recheck is read-only through trailing snapshots and redraws.
  // Selecting or leaving a view explicitly resumes ordinary focus tracking.
  if (frame?.type === 'runtime_transport' && transport.recovering) navigatedDuringRecovery = false;
  if (navigation) navigatedDuringRecovery = true;
  if (transport.online && !transport.recovering && (!transport.readOnly || navigatedDuringRecovery)) {
    syncRuntimeFocus(showingRuntime && owner?.sessionId ? owner : null);
  }
  // 同一 owner 在离线期间也可能完成一轮，恢复快照不会重放全部收尾事件。
  const recovered = frame?.type === 'runtime_transport' && frame.online && !frame.recovering;
  const event = frame?.type === 'runtime_event' && !frame._replay && owner
    && frame.owner?.conversationId === owner.conversationId ? frame.event : null;
  // 长任务会连续调用工具，不能等整轮结束才显示最新一次模型调用的占用。
  const refreshStats = event?.type === 'message_end' && event.message?.role === 'assistant'
    || event?.type === 'response' && event.success && ['set_model', 'cycle_model'].includes(event.command)
    || ['agent_settled', 'compaction_end'].includes(event?.type);
  // Keep owner changes and invalidations live behind overlays, without
  // entering Git/worktree admission just to repaint the usage indicator.
  setRuntimeUsageScope(showingRuntime || covered ? (owner?.sessionId ? owner : null) : undefined, recovered || refreshStats, {
    deferRead: Boolean(covered),
    lifecycle: record?.item.lifecycle,
    modelState: () => owner && runtimeModels.get(owner.conversationId),
    modelChanged: event?.type === 'response' && event.success && ['set_model', 'cycle_model'].includes(event.command),
  });
  if (showingRuntime) {
    void refreshSessionPlans(record?.item.nativeSessionId, record?.item.conversationId);
  }
}

function runtimeLocator(item) {
  if (!item?.nativeSessionId) return null;
  const { projectId, workspaceId, workspaceEpoch } = item.workspace;
  return { conversationId: item.conversationId, projectId, workspaceId, workspaceEpoch, nativeSessionId: item.nativeSessionId };
}

const sessionSetupNotice = Symbol('session-setup');
let draftWaitingNotice = null;
const sessionSelection = createSessionSelection({
  lookup: id => runtimeStore.get(id),
  pendingDraftSubmission: projectDraftSubmission,
  pendingRecovery() {
    if (getRuntimeTransport().failed) {
      toast(uiText('请先重新核对会话，再打开对话。', 'Check sessions again before opening a conversation.'), 'warn');
    }
    return reconnection.pending();
  },
  onDraftOpening(phase) {
    // While the old conversation remains readable, it is no longer the
    // intended input destination. Never queue input into the old or new chat.
    S.openingRuntimeChat = phase !== null;
    el.input.toggleAttribute('inert', S.openingRuntimeChat);
    el.btnAttach.toggleAttribute('inert', S.openingRuntimeChat);
    if (S.openingRuntimeChat) inlineCommandMenu?.resetContext();
    updateSendState();
    if (workspaceView() === 'runtime') runtimeConversation.draw();
    if (draftWaitingNotice) withdrawToast(draftWaitingNotice);
    draftWaitingNotice = null;
    if (!phase) return;
    draftWaitingNotice = Symbol('project-draft-opening');
    const text = phase === 'waiting'
      ? uiText('上一条消息提交后打开新对话…', 'Opening a new chat after the previous message is submitted…')
      : uiText('正在打开新对话…', 'Opening a new chat…');
    toast(text, 'info', { dedupeToken: draftWaitingNotice, important: true, persistent: true,
      action: { label: uiText('留在当前对话', 'Stay in this chat'), run: () => {
        sessionSelection.cancelPending();
        if (workspaceView() === 'runtime') runtimeViewElement().querySelector('.rtc-composer textarea:enabled')?.focus();
        else if (workspaceView() === 'chat') el.input.focus();
      } },
    });
  },
  register: args => launchRuntimeSession({ action: 'open-session', args }),
  failed(result, draftProject) {
    if (draftProject && result?.code === 'workspace_unavailable') {
      chooseChatProject($('navNew'), draftProject.path);
      return;
    }
    const notice = runtimeActionNotice(result);
    // A missing registration/readback can coincide with an incomplete setup.
    // Do not claim it caused a specific owner, resource or transport failure.
    const generic = !result?.network && (!result?.code || ['session_unavailable', 'runtime_unavailable'].includes(result.code));
    if (!notice && generic && environmentNeedsSetup(S.bridgeState)) {
      const hint = uiText('运行环境未就绪，请检查环境与依赖。', 'The runtime is not ready. Check the environment and dependencies.');
      const message = result?.error || uiText('会话未能打开。', 'Could not open the session.');
      toast(`${message} ${hint}`, 'warn', {
        dedupeToken: sessionSetupNotice,
        action: { label: uiText('环境与依赖', 'Environment and dependencies'), run: () => {
          withdrawToast(sessionSetupNotice);
          openEnvironmentSettings();
        } },
      });
      return;
    }
    toast(notice || result?.error || '会话未能打开，请重试。', 'warn');
  },
  present(target) {
    chatAgents?.returnToPi();
    compactionDialogs.reconcile();
    if (!target) {
      setSelectedSession(null);
      showChat({ focusComposer: true });
      return;
    }
    const item = runtimeStore.get(target.id)?.item;
    if (!item) return;
    const focusedSession = document.activeElement?.closest('.pj-sess-primary');
    if (item.kind === 'project') {
      try { rememberProjectView(localStorage, item, projectForConversation(item)); } catch { /* preference only */ }
    }
    const changed = gitConversationScope() !== target.id;
    setGitConversationScope(target.id);
    if (workspaceView() !== 'runtime') showRuntimeConversation();
    const project = projectForConversation(item);
    setConversationProject(project);
    setSelectedSession(target.id);
    const locator = runtimeLocator(item);
    if (target.history || (locator && Number.isInteger(target.userIndex))) {
      void runtimeConversation.openHistory(locator, Number.isInteger(target.userIndex) ? { userIndex: target.userIndex } : null);
    } else {
      runtimeConversation.show(target.id);
    }
    expandConversationProject(project?.path || item.workspace?.cwd);
    if (target.focusComposer || (focusedSession && !focusedSession.isConnected && document.activeElement === document.body)) {
      runtimeViewElement().querySelector('.rtc-composer textarea:enabled')?.focus({ preventScroll: true });
    }
    if (changed) {
      runtimeSecondary?.focus(target.id);
      void refreshGitNow();
    }
    syncSelectedFocus(null, true);
  },
});
onRuntimeChange(syncSelectedFocus);
onRuntimeChange(frame => {
  if (frame?.type === 'runtime_transport' && !frame.online && !frame.recovering) sessionSelection.invalidateRegistrations();
});
onRuntimeChange(() => {
  const id = sessionSelection.selected;
  const returnToChat = workspaceView() === 'runtime' && sessionSelection.selectionIsLatest();
  if (!runtimeStore.isDiscardedDraft(id) || !sessionSelection.forget(id)) return;
  if (workspaceView() === 'runtime') runtimeConversation.show(null);
  else runtimeConversation.leave();
  runtimeSecondary?.leave();
  setGitConversationScope(null);
  setConversationProject(null);
  setSelectedSession(null);
  syncSelectedFocus();
  if (returnToChat) showChat({ focusComposer: true });
});
let taskPage;
function switchFromTasks(next) {
  return taskPage?.isCurrent() ? taskPage.switchSession(next) : next();
}
const selectRuntime = id => switchFromTasks(() => sessionSelection.select(id));
setRuntimeFocusHandler(selectRuntime);
setRuntimeForkHandler(sourceId => {
  const current = sessionSelection.captureIntent();
  return {
    current: () => current() && workspaceView() === 'runtime' && sessionSelection.selected === sourceId,
    select: id => sessionSelection.select(id),
  };
});
setRuntimeHistoryHandler((locator, match) => {
  const current = runtimeLocator(runtimeStore.get(locator.conversationId)?.item);
  if (!current || Object.keys(current).some(key => current[key] !== locator[key])) {
    toast('会话历史身份已变化，请重新搜索。', 'warn');
    return;
  }
  switchFromTasks(() => sessionSelection.select(locator.conversationId, match?.userIndex, { history: true }));
});

document.addEventListener('pi-gui:workspace-view', event => {
  invalidateQuota();
  if (event.detail?.view === 'runtime') return;
  /* 覆盖页（planner/settings）保留归属作用域，但**资源焦点**仍随离开
   * runtime 视图解除：离开期间完成的轮次要能点亮侧栏注意力，返回时重新
   * 聚焦。进入 Classic 聊天才解除运行时归属 —— 覆盖页的作用域必须存活，
   * 否则页面按普通会话应答、徽标却回落 Classic。
   * 归属解除时同时复位会话项目 —— conversationProjectPath 不归零会让
   * Classic 的「项目设置」入口错指到那条会话所属的项目。 */
  syncSelectedFocus(null, true);
  if (event.detail?.view !== 'chat') return;
  sessionSelection.cancelPending();
  setConversationProject(null);
  if (!conversationScopeActive()) return;
  runtimeConversation.leave();
  runtimeSecondary?.leave();
  clearSessionPlans();
  setGitConversationScope(null);
  setSelectedSession(null);
  syncSelectedFocus();
  void refreshGitNow();
});

const taskHistory = createSessionNavigation();
setTaskSessionViewer(result => taskHistory.openResolvedHistory(result, result.project || { path: S.cwd }, result.project ? goChat : null));
setSessionBoardViewer(locator => {
  const record = runtimeStore.get(locator?.conversationId);
  if (!record || record.item.kind === 'subagent' || !sameStableLocator(locator, extractStableLocator(record.item, record.owner))) return false;
  return sessionSelection.select(locator.conversationId, null, { history: true });
});

function selectedProject() {
  const item = runtimeStore.get(sessionSelection.selected)?.item;
  return projectForConversation(item) || registeredProject(S.cwd);
}
let startedOrdinarySelection = false;
function openProjectSession(session, project, userIndex = null) {
  if (!registeredProject(project?.path) && !session.conversationId) return false;
  return switchFromTasks(() => {
    startedOrdinarySelection = true;
    if (session.conversationId) return sessionSelection.select(session.conversationId, userIndex);
    void sessionSelection.open(project, session, userIndex);
    return true;
  });
}
function chooseChatProject(anchor, unavailable) {
  const choices = registeredProjects().filter(project => project.path !== unavailable);
  openActionMenu(anchor, [
    ...choices.map(project => ({ label: project.name || project.path, icon: MENU_ICONS.folder,
      onClick: () => newOrdinarySession(project) })),
    ...(choices.length ? [{ separator: true }] : []),
    { label: uiText('添加文件夹', 'Add folder'), icon: MENU_ICONS.folder, onClick: openDirPicker },
  ]);
}

function newOrdinarySession(project = selectedProject()) {
  if (!project?.path) return false;
  return switchFromTasks(() => {
    startedOrdinarySelection = true;
    void withSidebarSessionMotion(project, () => sessionSelection.openDraft(project));
    return true;
  });
}
setSessionOpenHandler(openProjectSession);
setNewSessionNavigator(() => newOrdinarySession());
setProjectSessionActions({ newSession, search: openSessionSearch, renderPreviewRows: renderProjectPreviewRows, previewRow: createSidebarPreviewRow, openPreviewSession: openSidebarPreviewSession,
  beginSelectionIntent: () => { sessionSelection.cancelPending(); return sessionSelection.captureIntent(); },
  captureSelectionIntent: () => sessionSelection.captureIntent(),
  openBackgroundSession: openProjectSession,
  newBackgroundSession: newOrdinarySession,
  browseProject: project => {
    if (!registeredProject(project.path)) return false;
    return switchFromTasks(() => {
      startedOrdinarySelection = true;
      void openProjectConversation(project);
      return true;
    });
  },
});

async function openProjectConversation(project) {
  const remembered = runtimeStore.get(sessionSelection.selected)?.item;
  if (remembered?.kind === 'project' && sameProjectPath(remembered.workspace.cwd, project.path))
    return sessionSelection.select(remembered.conversationId);
  const blank = runtimeStore.values().find(({ item }) => item.kind === 'project' && item.projectDraft === true
    && item.lifecycle === 'dormant' && sameProjectPath(item.workspace.cwd, project.path));
  if (blank) return sessionSelection.select(blank.item.conversationId);
  return sessionSelection.openLatest(project, async () => {
    const listing = await fetchSessions(project.path);
    if (listing?.ok !== true) throw Error('session_unavailable');
    return (listing.sessions || []).find(item => !item.pending && !item.archived) || null;
  });
}

setSessionListRefresh(refreshSidebarSessions);

/* 会话内提问导航：只装配一次（挂 scroll / resize / ResizeObserver）。
 * 标记本身由 messages.js 在渲染消息时注册。 */
initConversationNav();
/* Classic 滚动容器是 #stream。按钮只认它 —— 不碰 document / window。
 * 真实思考态时在圆形按钮内部展示原有四点/三点思考动画，非思考态恢复向下箭头。 */
const classicScrollButton = createScrollButton({
  host: el.composerBox,
  scroller: el.stream,
  running: () => S.thinkingActive === true,
  label: '回到最新消息',
});
document.addEventListener('pi-gui:classic-activity', () => {
  classicScrollButton.setRunning(S.thinkingActive === true);
  classicScrollButton.update();
});

/* P7：会话标题旁的「关联任务」窄条。这里只把容器交给它 —— 拉数据与显隐
 * 由 session-plans.js 自己决定（没有关联时整块 hidden，不占位）。 */
mountSessionPlans($('sessionPlans'));

/* The shell owns geometry; the Surface registry owns real open tool tabs.
 * Identity comes from the existing Api scope, Runtime owner and Classic owner,
 * never from a button, title or a second conversation registry. */
const rightPane = initRightPane();
const secondaryOwnerFields = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
configureSecondaryPane(rightPane, {
  // Navigation descriptors survive a return to this session/workspace. The
  // transient full owner remains a separate live-result guard, never a grant.
  getScope: () => {
    const id = gitConversationScope(), record = id ? runtimeStore.get(id) : null;
    return JSON.stringify([id || 'classic', record?.item?.workspace?.workspaceId || record?.owner?.workspaceId || S.cwd,
      record?.item?.nativeSessionId || record?.owner?.sessionId || (!id ? S.legacyOwner?.sessionId || S.state?.sessionId : null)]);
  },
  getIdentity: () => {
    const id = gitConversationScope(), record = id ? runtimeStore.get(id) : null;
    const owner = id ? record?.owner : S.legacyOwner;
    return JSON.stringify([S.workspaceGeneration, id || 'classic',
      ...secondaryOwnerFields.map(key => owner?.[key] ?? null)]);
  },
  // A restart briefly has no live owner. The Registry snapshot still identifies
  // the backend, workspace and native session that can re-open an ordinary tab.
  getRebindKey: () => {
    const record = runtimeStore.get(gitConversationScope());
    const locator = extractStableLocator(record?.item, record?.owner);
    if (!locator) return null;
    const { repoId, cwd } = record.item.workspace;
    return JSON.stringify([S.workspaceGeneration, runtimeStore.backendInstance(), locator, repoId, cwd]);
  },
});
const runtimeSecondary = rightPane ? createRuntimeSecondary({ pane: rightPane }) : null;

function openAgentWorkspace(anchor) { chatAgents.menu(anchor); }
chatAgents = createChatAgents({ pane: rightPane, toast,
  projectModels: {
    runtime: runtimeModels,
    canSelectRuntime: id => runtimeConversation.canSelectProjectModel(id),
    classic: { catalog: currentClassicModelCatalog, refreshModelCatalog, setModel, setThinkingLevel },
    readExtensions: fetchExtensions,
  },
  cancelPending: () => { if (!sessionSelection.selectionIsLatest()) sessionSelection.cancelPending(); },
  onSwitch: () => syncSelectedFocus(null, true),
});
const agentWorkspaceTrigger = $('btnAgentWorkspace');
if (agentWorkspaceTrigger) agentWorkspaceTrigger.onclick = () => openAgentWorkspace(agentWorkspaceTrigger);

// Only the Classic process panel brings chat to the foreground.
const openProcessPanel = () => conversationScopeActive() ? runtimeSecondary?.openProcesses() : switchFromTasks(openClassicProcessPanel);
configureRuntimeSessions({ pane: rightPane, focusView: selectRuntime, openBrowser: () => runtimeSecondary?.openBrowser() });
const browserPane = rightPane && isBrowserAvailable() ? attachBrowserPane(rightPane, { openWorkbench: openSplitWorkbench }) : null;
for (const tool of [
  { id: 'changes', label: '文件变更', icon: 'changes', key: 'g', shortcutId: 'work-changes', open: openChangesPanel },
  { id: 'terminal', label: '终端', icon: 'terminal', key: 't', shortcutId: 'work-terminal', open: openTerminalPanel },
  { id: 'files', label: '文件', icon: 'folder', key: 'f', shortcutId: 'work-files', open: openFilesPanel },
  { id: 'specs', label: 'Specs', icon: 'fileText', key: 's', open: openSpecsPanel },
  { id: 'browser', views: ['runtime-browser'], label: '浏览器', icon: 'globe', key: 'b',
    available: () => Boolean(conversationScopeActive() ? window.piGuiDesktop?.runtimeBrowser : browserPane),
    open: () => conversationScopeActive() ? runtimeSecondary?.openBrowser() : browserPane?.open() },
  { id: 'tree', label: '分支树', icon: 'branch', key: 'r', open: () => openBranchPanel(selectedRuntimeActionTarget()) },
  { id: 'collab', label: '协同文档', icon: 'diagram', key: 'c', open: openCollabPanel },
  { id: 'process', label: '开发进程', icon: 'terminal', key: 'p', open: openProcessPanel },
]) registerSecondaryTool(tool);
const workPanelToggle = $('btnWorkPanel');
workPanelToggle.onclick = () => {
  if (rightPane.isOpen()) { rightPane.close(); workPanelToggle.focus(); }
  else showSecondaryPane();
};
document.addEventListener('pi-gui:right-pane', event => {
  workPanelToggle.setAttribute('aria-expanded', String(event.detail?.open === true));
  workPanelToggle.classList.toggle('is-active', event.detail?.open === true);
});
initGuiBrowserState();
initVizIntegration();

document.addEventListener('pi-gui:open-split-workbench', (event) => {
  if (!rightPane) return;
  openSplitWorkbench({ returnSurface: event.detail?.source === 'changes' ? 'changes' : 'specs' });
});

/* ---------- SSE ---------- */

let sseWasDown = false;
let sseDownAt = 0;
let runtimeRecoveryEpoch = 0;
const toolReplay = createToolReplay();
function observeCapabilities(evt) {
  observeWebEvent(evt);
  observeSubagentEvent(evt);
  observeMemoryEvent(evt);
  observeBrowserEvent(evt);
  observeGuiBrowserEvent(evt);
  observeMcpEvent(evt);
}
let reportedRegistryFailure = false;
const recoverRuntimes = createRuntimeRecovery({ readSnapshot: fetchRuntimeSessions, read: runtimeSessionAction,
  seed: seedRuntimeSnapshot, store: runtimeStore, changed: refreshRuntimeViews,
  observe: observeRecoveredRuntimeFrame,
  executionCursor: runtimeExecutionCursor, executionReplay: acknowledgeRuntimeExecutionReplay,
  failed(code) {
    logRendererEvent('ui.action_failed', { action: 'runtime_resync', reason: 'read_failed' });
    if (code !== 'registry_unavailable' || reportedRegistryFailure) return;
    reportedRegistryFailure = true;
    toast(uiText('无法读取或校验会话状态文件。恢复该文件后，请重启应用。',
      'The conversation state file could not be read or verified. Recover the file and restart the app.'),
    'error', { scope: 'application', persistent: true });
  } });
const reconnection = createReconnection({ recover: recoverRuntimes, setRuntimeTransport, setTransportOnline,
  onVerified: () => { void flushDeferredRuntimeResources().catch(() => {}); },
  onReady: epoch => { void restoreStartupProject(epoch); } });
function connect() {
  let source = null;

  function markDisconnected() {
    if (S.transportOnline === false && !S.transportRecovering) return;
    toolReplay.clear();
    runtimeRecoveryEpoch++;
    reconnection.disconnect(runtimeRecoveryEpoch);
    /* A Classic submit may be suspended while its fallback configuration is
     * read. Invalidate that intent before the read can resume and dispatch. */
    disconnectClassicSubmission();
    cancelFallback('transport-loss');
    if (!sseWasDown) {
      runtimeFallback.cancelAll();
      sseWasDown = true;
      sseDownAt = Date.now();
      try { markClassicExecutionDisconnected(); } catch { /* observation only */ }
      if (S.streaming) classicExecutionOutcome = 'transport-unknown';
      syncNotice();
      logRendererEvent('network.sse_disconnect', { reason: 'error' });
    }
  }

  function openSource() {
    if (source) return;
    const es = source = new EventSource('/api/events');
    es.onopen = () => {
      if (source !== es) return;
      toolReplay.clear();
      resetPromptSuggestionSettings();
      void loadPromptSuggestionSettings(true);
      const recoveryEpoch = ++runtimeRecoveryEpoch;
      /* EventSource 已连接只代表 SSE 通道可读，Runtime 的 owner/状态还要等
       * 权威快照和历史裁决完成。恢复期间继续锁住 Runtime 的发送/停止。 */
      void reconnection.start(recoveryEpoch);
      syncClassicSubagentTasks();
      void classicSubagentTasks.refresh();
      void runtimeConversation.refreshSubagents();
      /* Runtime recovery is still authoritative work. Keep Classic send/stop
       * behind the same connection gate until that work has settled. */
      if (sseWasDown) {
        logRendererEvent('network.sse_reconnect', {}, { durationMs: Date.now() - sseDownAt });
        sseWasDown = false;
        void recoverClassicExecutionHistory();
      }
    };
    es.onerror = () => {
      if (source === es) { resetPromptSuggestionSettings(); markDisconnected(); }
    };
    es.onmessage = (e) => {
      if (source !== es) return;
      let evt;
      try {
        evt = JSON.parse(e.data);
      } catch {
        return;
      }
      // 新后端的序号可能比旧序号小。观察等待快照确认，原消息仍按序号去重。
      if (evt._replay) toolReplay.capture(evt, S);
      // 断线重连时服务端会补发历史事件，用序号去重
      if (typeof evt._seq === 'number') {
        if (evt._seq <= S.seq) return;
        S.seq = evt._seq;
      }
      handle(evt, e.data.length);
      if (evt.type === 'bridge_snapshot') toolReplay.clear();
    };
  }

  function browserOffline() {
    // A browser can go offline without closing a previously established SSE
    // socket. Retire that socket before changing state so queued callbacks
    // cannot publish stale facts or complete an obsolete recovery.
    const retired = source;
    source = null;
    retired?.close();
    markDisconnected();
    // A local backend can still be reachable with every network adapter
    // offline. Only a real new connection and its snapshots may thaw the UI.
    openSource();
  }

  window.addEventListener('offline', browserOffline);
  // Browser "online" only permits a new handshake. It is not proof that the
  // backend is reachable, and neither timers nor mutation gates resume yet.
  window.addEventListener('online', () => {
    if (source?.readyState === 2) source = null; // CLOSED cannot retry natively.
    openSource();
  });
  if (navigator.onLine === false) browserOffline();
  else openSource();
}

function handle(evt, frameLength) {
  return withNotificationSource(evt._replay ? 'history' : 'live', () => handleEvent(evt, frameLength));
}

/* ---------- P4-B：结构化生成失败的恢复入口 ----------
 *
 * 失败证据只来自服务端 `model-generation.js` 的 `generationResult.failure`
 * （类别、来源、状态码）。这里从不解析错误文本、不重发 prompt、不改模型、
 * 不切会话；动作只复用已有的设置入口，并在点击时重新核对会话/模型身份。
 * 历史重建与 Runtime 的 `generation_failed` 不经过这里，保持原展示。 */
function recoveryIdentity() {
  const model = S.state?.model || null;
  return {
    bridgeRun: S.bridgeRun,
    workspaceGeneration: S.workspaceGeneration,
    cwd: S.cwd,
    session: S.state?.sessionId || S.state?.sessionFileName || null,
    model: model
      ? `${model.providerId || model.provider || ''}/${model.modelId || model.id || ''}`
      : '',
  };
}

function recoveryActionAvailable(id) {
  if (!S.hasProject || !['ready', 'maintenance'].includes(S.bridgeState)) return false;
  /* 供应商设置是全局入口，不依赖当前模型身份 —— 认证错误本身已经可信。 */
  if (id === 'provider_auth') return true;
  if (id === 'model_picker') {
    const model = S.state?.model;
    return Boolean(model && (model.providerId || model.provider) && (model.modelId || model.id))
      && Array.isArray(S.models) && S.models.length > 0
      && !S.streaming && !S.stopping && !S.switching && !S.modelSwitchPending;
  }
  return false;
}

async function runRecoveryAction(id, expected) {
  const now = recoveryIdentity();
  if (!now.session) return { ok: false, message: '当前没有会话上下文，未执行操作。' };
  if (['bridgeRun', 'workspaceGeneration', 'cwd', 'session', 'model'].some(key => now[key] !== expected[key])) {
    return { ok: false, message: '会话或模型已变化，未执行操作。' };
  }
  if (!recoveryActionAvailable(id)) return { ok: false, message: '当前状态无法打开该设置，请稍后重试。' };
  try {
    if (id === 'provider_auth') {
      openProviderAuthPanel();
      if ($('modal').hidden) return { ok: false, message: '模型供应商设置没有打开，请重试。' };
      return { ok: true, message: '已打开模型供应商设置。' };
    }
    if (id === 'model_picker') {
      openModelPicker();
      if (!popVisible()) return { ok: false, message: '模型列表没有打开，请重试。' };
      return { ok: true, message: '已打开模型列表。' };
    }
  } catch {
    return { ok: false, message: '打开设置失败，请重试。' };
  }
  return { ok: false, message: '没有可用的恢复操作。' };
}

function attachGenerationRecovery(evt) {
  if (evt?._replay || evt?.type !== 'agent_settled') return;
  const result = evt.generationResult;
  if (!result || result.outcome !== 'failed' || typeof result.requestId !== 'string') return;
  /* 自动备用正在接管 model_unavailable 时，不并排再给一个手动入口。 */
  if (S.fallbackActive && result.failure?.class === 'model_unavailable') return;
  const action = recoveryForFailure(result.failure);
  if (!action || !recoveryActionAvailable(action.id)) return;
  const expected = recoveryIdentity();
  if (!expected.session) return;
  attachErrorRecovery(action, { run: id => runRecoveryAction(id, expected) });
}

function clearClassicTransportUncertainty() {
  if (classicExecutionOutcome !== 'transport-unknown') return;
  classicExecutionOutcome = '';
  syncNotice();
}

// The owner is installed before RPC matches the read id. Protect it both
// during boot and after the new transcript and draft agree on their session.
// A real session handoff clears the transcript before booting the next one.
function acceptsSwitchRead(evt) {
  if (evt.type !== 'response'
    || !['get_state', 'get_messages', 'get_available_thinking_levels'].includes(evt.command)) return true;
  const pending = S.syncPending;
  const owner = S.legacyOwner;
  if (pending) {
    if (!currentProjectSync(pending)) return false;
    const expected = evt.command === 'get_state' ? pending.stateId
      : evt.command === 'get_messages' ? pending.messagesId : pending.levelsId;
    if (evt.id !== expected) return false;
    if (evt.command === 'get_state' && evt.success && evt.legacyOwner?.sessionId
      && evt.data?.sessionId !== evt.legacyOwner.sessionId) return false;
  }
  if (!owner || !evt.legacyOwner) return true;
  if (!pending && (!owner.sessionId || owner.sessionId !== S.state?.sessionId
    || owner.sessionId !== classicThreadSessionId() || owner.runtimeId !== S.bridgeInstance
    || Number(owner.runtimeGeneration) !== S.bridgeRun)) return true;
  const binding = pending && evt.command === 'get_state' && evt.id === pending.stateId && evt.success
    && owner.sessionId === null && evt.data?.sessionId === evt.legacyOwner.sessionId;
  return secondaryOwnerFields.every(key => (binding && key === 'sessionId') || owner[key] === evt.legacyOwner[key]);
}

function currentProjectSync(pending) {
  return pending?.stateId && pending === S.syncPending && S.switching && S.bridgeState === 'ready'
    && pending.workspace === S.workspaceGeneration && pending.bridgeRun === S.bridgeRun && pending.bridgeInstance === S.bridgeInstance;
}

function finishProjectSync() {
  const pending = S.syncPending;
  if (!currentProjectSync(pending)) return;
  // applyState binds the draft only after the thinking-level read settles.
  // Until then typing would go to the temporary "nosession" draft.
  if (pending.state || pending.messages || !pending.sessionId || S.state?.sessionId !== pending.sessionId
    || classicThreadSessionId() !== pending.sessionId || (S.legacyOwner && S.legacyOwner.sessionId !== pending.sessionId)) {
    if (pending.retryAvailable) syncNotice();
    return;
  }
  S.switching = false;
  S.syncPending = null;
  renderRemoteQuota();
  if (pending.retryAvailable) syncNotice();
  applyProjectState();
  flushProjectSessionAction();
}

function handleEvent(evt, frameLength) {
  /* 授权撤销可能来自另一个 HTTP 调用（例如设置页/另一个客户端），不一定经过
   * preload 的本地事件。SSE 是后端通知所有窗口关闭外部标签、清缓存的通道。 */
  if (evt.type === 'external_grants') {
    document.dispatchEvent(new CustomEvent('pi-gui:external-grants', { detail: evt.detail || {} }));
    return;
  }
  if (evt.type === 'subagent_task') {
    syncClassicSubagentTasks();
    nativeSubagentStore.observe(evt);
    observeSubagentConversation(evt);
    return;
  }
  if (evt.type === 'subagent_conversation') { observeSubagentConversation(evt); return; }
  if (['runtime_event', 'runtime_state', 'runtime_closed', 'runtime_draft_discarded'].includes(evt.type)) {
    const ending = evt.event?.type === 'agent_settled' && runtimeStore.get(evt.owner?.conversationId)?.settled === false;
    if (observeRuntimeFrame(evt) && ending) sidebarNotifications?.settledWhileAway(evt.owner, evt.event);
    return;
  }
  /* 标题服务是**应用级**的：事件可能属于另一个项目、或侧栏里并非当前会话的
   * 那一行。它必须在「没有项目」与 bridgeRun 的过滤之前到达，否则后台会话
   * 生成的标题会被静默丢掉，用户切回去看到的还是旧标题。 */
  if (evt.type === 'prompt_suggestion_settings') { applyPromptSuggestionSettings(evt); return; }
  if (evt.type === 'session_title' || evt.type === 'session_title_settings') { handleSessionTitleEvent(evt); return; }
  /* 环境安装是整机级任务，不属于任何项目/会话：在项目与 bridgeRun 的过滤之前
   * 就交给它，否则「还没选项目」时首次安装的进度会被静默丢掉。 */
  if (evt.type === 'environment_job') { observeEnvironmentEvent(evt); return; }
  if (evt.type === 'execution_event') {
    if (evt._replay) return;
    onExecutionEvent(evt);
    const record = runtimeStore.get(sessionSelection.selected);
    if (workspaceView() === 'runtime' && record?.item.nativeSessionId && record.item.nativeSessionId === evt.data?.sessionId) {
      void refreshSessionPlans(record.item.nativeSessionId, record.item.conversationId, { force: true });
    }
    return;
  }
  if (evt.type === 'bridge_status' || evt.type === 'bridge_snapshot') {
    if (evt._replay) return;
    if (evt.type === 'bridge_snapshot') captureClassicBootReplay(evt, frameLength);
    return reconcileBridgeSnapshot(evt);
  }
  if (!S.hasProject && evt.type !== 'bridge_status' && Number.isInteger(evt.bridgeRun)) return;
  if (!acceptSubagentEvent(evt, S)) return;
  if (Number.isInteger(evt.bridgeRun) && Number.isInteger(S.bridgeRun) && evt.bridgeRun < S.bridgeRun) return;
  if (evt.type !== 'bridge_status' && Number.isInteger(evt.bridgeRun)) {
    if (evt.bridgeRun !== S.bridgeRun) return;
  }
  if (evt._replay && evt.legacyOwner && (evt.legacyOwner.runtimeId !== S.bridgeInstance
      || Number(evt.legacyOwner.runtimeGeneration) !== S.bridgeRun)) return;
  if (evt._replay && evt.type === 'response' && evt.command === 'clone') return;
  if (!acceptsSwitchRead(evt)) return;
  if (evt.type === 'response' && acceptQuotaState(evt)) return;
  // A late compact reply or lifecycle event cannot establish a new owner.
  if (evt.type === 'compaction_start' || evt.type === 'compaction_end' || evt.type === 'response' && evt.command === 'compact') {
    if (evt._replay || S.switching || !S.legacyOwner || !evt.legacyOwner ||
      !secondaryOwnerFields.every(key => evt.legacyOwner[key] === S.legacyOwner[key])) return;
    const epoch = classicExecutionBranchEpoch(S.legacyOwner);
    if (evt.executionClassic && (evt.executionClassic.sessionId !== S.legacyOwner.sessionId
      || Number.isSafeInteger(epoch) && evt.executionClassic.branchEpoch < epoch)) return;
  }
  // A passive extension event must not adopt its own claimed session or
  // interrupt thinking. Dialogs continue through the existing approval path.
  if (evt.type === 'extension_ui_request' && !isDialogRequest(evt)) {
    if (evt._replay) return;
    observeCapabilities(evt);
    return classicExtensionUi.receive(evt);
  }
  if (evt._replay && captureClassicBootReplay(evt, frameLength, clearClassicTransportUncertainty)) return;
  if (evt.legacyOwner && evt.bridgeRun === S.bridgeRun) {
    const previousSession = S.legacyOwner?.sessionId;
    S.legacyOwner = evt.legacyOwner;
    document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-context'));
    /* bridge ready 可能先于会话身份到达，那时 resumeClassicPendingEdit
     * 会因为没有 sessionId 直接返回。身份一确定就补一次查询，否则刷新后
     * 持久化的 requestId 不会被接回，恢复入口永远不出现。 */
    if (S.legacyOwner?.sessionId && S.legacyOwner.sessionId !== previousSession) {
      void resumeClassicPendingEdit();
    }
  }
  if (!S.switching && evt.legacyOwner?.runtimeId === S.bridgeInstance) {
    classicExtensionUi.observeBranch(evt);
    try {
      observeClassicExecution(evt);
      if (evt.type === 'execution_branch' || evt.executionClassic?.sessionBound) syncClassicSubagentTasks();
      compactionDialogs.reconcile();
      scheduleClassicExecutionView(evt);
    } catch { /* optional projection; native rendering stays available */ }
  }
  if (!evt._replay && ['agent_start','tool_execution_start','tool_execution_end','agent_settled'].includes(evt.type))
    document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-changed', {detail:{
      workspaceId:S.legacyOwner?.workspaceId,workspaceEpoch:S.legacyOwner?.workspaceEpoch }}));
  if (evt.type !== 'bridge_status') { observeCapabilities(evt); observeApprovalEvent(evt); }
  observeFallbackEvent(evt);
  if (!evt._replay && captureClassicBootReplay(evt, frameLength)) return;
  switch (evt.type) {
    case 'bridge_status':
      return onBridge(evt);
    case 'bridge_stderr':
      return onStderr(evt);
    case 'bridge_parse_error':
      return;
    case 'project_config_notice':
      // 后端在同步项目指令、应用项目配置时的警告（写入失败、版本不认识…）
      return toast(evt.message, evt.level === 'error' ? 'error' : 'warn');
    case 'response':
      return onResponse(evt);
    case 'agent_start':
      if (!evt._replay) S.classicTurnId = evt.classicTurnId ?? null;
      /* 与 Runtime store 同一条协议判据（见 pi agent-session.js）：
       * 上一轮已收尾（S.streaming=false）时到来的 agent_start 是新 session 级
       * run = 真正的新任务；运行中重试/压缩也会重发 agent_start，但此时
       * S.streaming 仍为 true，不得重置计划。回放事件不参与。 */
      if (!evt._replay && !S.streaming) {
        classicExecutionOutcome = '';
        if (!S.stopping && el.statusText.textContent === '已停止') setStatus('');
        beginPlanTaskBoundary();
        beginTurn();
        beginUsageTurn();
      }
      return setStreaming(true);
    case 'agent_end':
      return;
    case 'agent_settled':
      if (!evt._replay) S.classicTurnId = null;
      clearClassicTransportUncertainty();
      /* Pi 已经收尾：还挂在 pending 的 approval 对话框不可能再被应答（Pi 侧
       * 在 abort/timeout 时已自行 resolve），本地作废，别留一张永远等的卡。 */
      expireAll('agent-settled');
      void refreshSidebarSessions();
      /* ⚠️ 这里**不动 S.stopping**。agent_settled 与 abort 应答的先后不确定；
       * 它先到时如果就把 stopping 落下去，用户能在屏障还挂着的时候发新消息
       * —— 那正是要修的 bug。停止的收口只有 stop_state 事件与 HTTP 应答。 */
      onTurnThroughputSettled();
      onSettled();
      /* 恢复入口必须在 onSettled 收口 streaming / 当前消息之后判断：
       * agent_start 到 agent_settled 之间 S.streaming 为真，提前判断会把
       * 真实的模型 404 当成“仍在运行”而吞掉按钮。 */
      attachGenerationRecovery(evt);
      return;
    case 'stop_state':
      /* 后端停止屏障的状态广播（见 server/rpc-bridge.js）。它覆盖的是
       * 「HTTP 等超时了、屏障稍后才解除」那条路径。 */
      return onStopState(evt);
    case 'message_start':
      onAssistantMessageStart(evt);
      return onMessageStart(evt);
    case 'message_update':
      if (evt.usage) onTurnUsage(evt.usage, { source: 'message_update' });
      return onMessageUpdate(evt);
    case 'message_end':
      onAssistantMessageEnd(evt);
      if (evt.message?.usage) {
        onTurnUsage(evt.message.usage, {
          provider: evt.message.provider,
          model: evt.message.model,
          source: 'message_end',
        });
      }
      return onMessageEnd(evt);
    case 'tool_execution_start':
      return onToolStart(evt);
    case 'tool_wait_state':
      return onToolWait(evt);
    case 'tool_execution_update':
      return onToolUpdate(evt);
    case 'tool_execution_end':
      return onToolEnd(evt);
    case 'extension_ui_request':
      setClassicThinking(false);
      return;
    case 'compaction_start':
      observeClassicCompaction(evt);
      if (evt.reason === 'manual' && !S.manualCompaction) return;
      setClassicThinking(false);
      return setStatus('正在压缩上下文…');
    case 'compaction_end':
      observeClassicCompaction(evt);
      if (el.statusText.textContent === '正在压缩上下文…') setStatus('');
      return;
    case 'auto_retry_start': {
      setClassicThinking(false);
      if (evt._replay) return;
      // pi 会为每次重试单独发一轮 message_start / message_end，上一次那轮的
      // 错误卡片和已经空掉的外壳一起撤掉，否则重试成功后对话区里会留下
      // 一张失败卡片 + 一串没有正文的空白「Pi」（见 dropTrailingError）。
      // 撤掉之前先把已经显示过的安全错误文本搬进一条紧凑摘要：重试期间
      // 用户仍然看得到失败原因，重试结束/最终失败时摘要移除。
      const captured = captureTrailingError();
      const retryError = captured || (evt.errorMessage ? { raw: String(evt.errorMessage) } : null);
      dropTrailingError();
      return showRetryNotice({ attempt: evt.attempt, maxAttempts: evt.maxAttempts, error: retryError });
    }
    case 'auto_retry_end':
      return clearRetryNotice();
    case 'extension_error':
      setClassicThinking(false);
      return toast(`扩展错误：${evt.error}`, 'error');
    default:
      return;
  }
}

let lastBridgeError = '';
/* 最近一次启动失败的原因与下一步（后端 bridge_status.error 与 .hint）。
 * 只活在内存里：它是「当前这个进程为什么没起来」的说明，不属于任何持久状态。 */
let bridgeErrorText = '';
let bridgeHintText = '';

/* ---------- P24：状态条（启动 / 连接 / 兼容）----------
 *
 * toast 是一次性的，状态是持续的：pi 起不来时用户随时回来都该看到同一句说明
 * 与同一个下一步。这里只做「把状态翻译成一条 notice」，具体文案在 status-copy.js。
 * 动作一律指向既有入口（重启走 restartPi、诊断走日志与诊断的导出标签），
 * **不自动修复任何东西**（不装、不改 PATH、不删配置）。 */
const NOTICE_HANDLERS = {
  resync: () => loadStatus(),
  restart: () => restartClassicPi(),
  diagnostics: () => openLogSettings('export'),
};

function noticeActions(ids) {
  return (ids || [])
    .map((id) => {
      const meta = NOTICE_ACTIONS[id];
      const run = NOTICE_HANDLERS[id];
      return meta && run ? { label: meta.label, title: meta.title, run } : null;
    })
    .filter(Boolean);
}

function syncNotice() {
  const pending = S.syncPending;
  if (pending?.retryAvailable && currentProjectSync(pending)) {
    return showNotice({ id: 'classic-sync-retry', tone: 'warn',
      title: uiText('会话尚未同步', 'Session sync incomplete'),
      detail: uiText('重新读取当前工作区的会话状态和历史后才能发送。', 'Sync this workspace’s session and history before sending.'),
      actions: [{ label: uiText('重新同步', 'Sync again'), run: () => {
        if (currentProjectSync(pending)) bootWorkspace();
      } }],
    });
  }
  const model = classicExecutionOutcome && S.bridgeState === 'ready'
    ? {
      id: classicExecutionOutcome === 'interrupted' ? 'classic-execution-interrupted'
        : classicExecutionOutcome === 'transport-unknown' ? 'classic-execution-transport-unknown' : 'classic-execution-ended-unknown',
      tone: 'warn',
      title: classicExecutionOutcome === 'interrupted' ? uiText('执行已中断', 'Execution interrupted')
        : classicExecutionOutcome === 'transport-unknown' ? uiText('连接中断，执行状态未知', 'Connection interrupted. Execution status unknown.')
          : uiText('执行状态未同步', 'Execution state not synchronized'),
      detail: classicExecutionOutcome === 'interrupted'
        ? uiText('Pi 后端在执行期间退出或重启，这一轮没有继续执行。可以重新发送。', 'The Pi backend exited or restarted during execution. This turn did not continue. You can send again.')
        : classicExecutionOutcome === 'transport-unknown'
          ? uiText('正在恢复连接，尚未确认这一轮是否结束。恢复后请查看会话历史，再决定是否重试。', 'The connection is recovering. This turn’s completion is unconfirmed. Check session history before retrying.')
          : uiText('连接中断时任务已不再运行，但没有收到结束状态。请查看会话历史确认结果，再决定是否重试。', 'The task stopped during the connection loss, but no completion result arrived. Check session history before retrying.'),
      actions: [],
    }
    : startupNotice({
      bridgeState: S.bridgeState,
      bridgeError: bridgeErrorText,
      bridgeHint: bridgeHintText,
      hasProject: S.hasProject,
      compat: S.compat,
      /* 维护态说哪一句话由 reason 决定（Pi 自更新 vs 正在安装扩展）。 */
      maintenanceReason: S.maintenanceReason,
      recoveryOverdue,
    });
  if (!model) {
    hideNotice();
    return false;
  }
  showNotice({ ...model, actions: noticeActions(model.actions) });
  return true;
}
onUiLanguageChange(() => { if (classicExecutionOutcome || S.syncPending?.retryAvailable) syncNotice(); });

let recoveryOverdue = false;
let lastReadyRun;
/* SSE 断线期间无法判断本轮是否收尾。下次权威 ready 快照明确报告
 * classicRunActive=false 时，不能继续把旧的「执行中」计时器留在页面上。 */
let classicExecutionOutcome = '';
for (const name of ['pi-gui:session-switch', 'pi-gui:workspace-generation']) {
  document.addEventListener(name, () => { classicExecutionOutcome = ''; syncNotice(); });
}
const bridgeRecovery = createBridgeRecovery({
  readStatus: () => loadStatus(),
  reconcile: snapshot => reconcileBridgeSnapshot(snapshot),
  overdue: value => { recoveryOverdue = value; syncNotice(); },
});
setBridgeReconciler(reconcileBridgeSnapshot);

function bootWorkspace({ retry = false } = {}) {
  const retryAvailable = S.syncPending?.retryAvailable;
  boot();
  if (retryAvailable) syncNotice();
  const pending = S.syncPending;
  if (!pending) return;
  pending.onProgress = finishProjectSync;
  setTimeout(() => {
    if (!currentProjectSync(pending)) return;
    // Only repeat reads, at most once. In particular do not re-activate the
    // project, reapply preferences, or unlock with an unconfirmed transcript.
    if (!retry && (!pending.sessionId || pending.messages)) return bootWorkspace({ retry: true });
    pending.retryAvailable = true;
    syncNotice();
  }, 12000);
}

let resumedEditRequestId = null;
/* 渲染器刷新后，sessionStorage 里还留着未解决事务的 requestId。这里用原
 * requestId 查一次权威状态：已收口就重载历史；仍未解决就给出“重新同步”
 * 入口。作用域（native session + backend instance）不匹配时原样保留。 */
async function resumeClassicPendingEdit() {
  const sessionId = S.legacyOwner?.sessionId;
  if (!sessionId) return;
  const resumed = await resumePendingMessageEdit({
    scope: { kind: 'classic', sessionId, backendInstance: S.bridgeInstance },
    status: requestId => messageEditStatus(requestId),
    onSettled: bootWorkspace,
  });
  if (!resumed || !['acceptance_unknown', 'recovery_pending'].includes(resumed.state)) return;
  if (resumedEditRequestId === resumed.record.requestId) return;
  resumedEditRequestId = resumed.record.requestId;
  const sync = async () => {
    let result = null;
    try { result = await messageEditRecover(resumed.record.requestId); } catch { result = null; }
    if (result?.state === 'accepted' || result?.state === 'failed'
      || result?.state === 'recovery_required' || result?.state === 'stale_session') {
      clearPendingMessageEdit(resumed.record.requestId);
      bootWorkspace();
      if (result.state === 'accepted') toast('已重新同步，会话已按新消息更新。', 'success', { important: true });
      else toast(messageEditErrorText(result.result?.code || result.state), 'error');
      return;
    }
    if (result && result.ok === false && ['stale_runtime', 'stale_session', 'unavailable'].includes(result.code)) {
      clearPendingMessageEdit(resumed.record.requestId);
      toast(messageEditErrorText(result.code), 'error');
      return;
    }
    toast(messageEditErrorText('recovery_pending'), 'error', { action: { label: '重新同步', run: sync } });
  };
  toast(messageEditErrorText('acceptance_unknown'), 'error', { action: { label: '重新同步', run: sync } });
}

document.addEventListener('pi-gui:reload-classic-history', bootWorkspace);

export function reconcileBridgeSnapshot(snapshot) {
  const classicOwnerChanged = Boolean(snapshot.bridgeInstance && S.bridgeInstance && snapshot.bridgeInstance !== S.bridgeInstance)
    || Number.isInteger(snapshot.bridgeRun) && Number.isInteger(S.bridgeRun) && snapshot.bridgeRun !== S.bridgeRun;
  if (snapshot.bridgeInstance && S.bridgeInstance && snapshot.bridgeInstance !== S.bridgeInstance
    || Number.isInteger(snapshot.bridgeRun) && Number.isInteger(S.bridgeRun) && snapshot.bridgeRun !== S.bridgeRun
    || ['starting', 'restarting', 'exited', 'error', 'no-project', 'maintenance', 'environment-required'].includes(snapshot.bridgeState || snapshot.state)) {
    cancelFallback('bridge-lifecycle');
    /* 换了进程/换了一代执行线：还在飞的停止应答已经不属于任何东西，
     * 覆盖它是错的。后端同样会在这些时刻解除屏障（releaseStop）。 */
    invalidateStop();
  }
  const evt = { ...snapshot, type: 'bridge_status', state: snapshot.bridgeState || snapshot.state,
    error: snapshot.bridgeError ?? snapshot.error, hint: snapshot.bridgeHint ?? snapshot.hint,
    reason: snapshot.maintenance?.reason ?? snapshot.reason };
  if (!['no-project', 'environment-required', 'starting', 'ready', 'restarting', 'maintenance', 'exited', 'error'].includes(evt.state)) return;
  if (typeof snapshot.bridgeInstance === 'string' && snapshot.bridgeInstance !== S.bridgeInstance) {
    // Only a current snapshot may establish a new backend epoch. Counters are
    // monotonic inside that epoch, not across GUI server process restarts.
    const authoritative = snapshot.type === 'bridge_snapshot' || (!snapshot.type && snapshot.bridgeState);
    if (S.bridgeInstance && !authoritative) return;
    if (S.bridgeInstance) expireAll('bridge-instance-changed');
    S.bridgeInstance = snapshot.bridgeInstance;
    S.bridgeRun = null; S.bridgeRevision = null; S.seq = 0;
    lastReadyRun = undefined;
  }
  if (Number.isInteger(evt.bridgeRun) && Number.isInteger(S.bridgeRun) && evt.bridgeRun < S.bridgeRun) return;
  if (Number.isInteger(evt.bridgeRevision) && Number.isInteger(S.bridgeRevision) && evt.bridgeRevision < S.bridgeRevision) return;
  if (!S.hasProject && S.desiredCwd === null && evt.cwd) return;
  // The first accepted bridge snapshot for a managed worktree is the authority
  // to move the Classic workspace generation. Match a newer open before
  // filtering by the previous switch, whose history may still be in flight.
  reconcileManagedWorktree(evt.cwd);
  if (S.switching && evt.cwd && !sameProjectPath(evt.cwd, S.desiredCwd)) return;
  if (evt.state !== 'ready' || evt.bridgeInstance && evt.bridgeInstance !== S.bridgeInstance || evt.bridgeRun !== S.bridgeRun) {
    classicExtensionUi.reset();
    resetClassicCompaction();
    compactionDialogs.retireClassic();
    try { retireClassicExecution(); } catch { /* observation only */ }
    resetClassicExecutionView({ restore: true });
  }
  if (Number.isInteger(evt.bridgeRun)) S.bridgeRun = evt.bridgeRun;
  if (snapshot.classicRunActive !== undefined) S.classicTurnId = snapshot.classicTurnId ?? null;
  if (Number.isInteger(evt.bridgeRevision)) S.bridgeRevision = evt.bridgeRevision;
  syncExtensionNoticeRun();
  if (typeof evt.cwd === 'string') S.cwd = evt.cwd;
  // The HTTP readback and ready event can describe the same run. Its earlier
  // provisional snapshot must not undo the completed get_state handoff.
  const staleProvisional = evt.state === 'ready' && snapshot.legacyOwner?.sessionId === null
    && S.legacyOwner?.sessionId && secondaryOwnerFields.every(key =>
      key === 'sessionId' || snapshot.legacyOwner[key] === S.legacyOwner[key]);
  if (snapshot.legacyOwner && !staleProvisional) {
    S.legacyOwner = snapshot.legacyOwner;
    document.dispatchEvent(new CustomEvent('pi-gui:session-evidence-context'));
  }
  S.hasProject = evt.hasProject ?? Boolean(S.cwd);
  if (workspaceView() === 'chat' && (classicOwnerChanged || evt.state !== 'ready')) invalidateQuota();
  else renderRemoteQuota();
  // Classic children share the backend budget with independent conversations.
  // Reconnection already owns the Registry read. A second list requested by
  // the Classic bridge snapshot could overtake it and invalidate its seed.
  if (!getRuntimeTransport().recovering) void refreshRuntimeResources().catch(() => {});
  bridgeRecovery.observe({ ...evt, hasProject: S.hasProject });
  observeCapabilities(evt);
  if (snapshot.type === 'bridge_snapshot') {
    toolReplay.confirm(snapshot, S, observeCapabilities);
    void recoverClassicClone();
  }
  observeApprovalEvent(evt);
  switch (evt.state) {
    case 'environment-required':
      setClassicThinking(false);
      resetDrift();
      S.switching = false;
      S.syncPending = null;
      setStatus('');
      setBridgeState('environment-required');
      return syncNotice();
    case 'starting':
      /* P23：bridge 生命周期一变，前端看到的 schema 漂移也不再属于当前运行 ——
       * 与各 feature 的运行观察同一条纪律（旧 run 的结论不许留在表里）。 */
      setClassicThinking(false);
      resetDrift();
      setBridgeState('starting');
      return syncNotice();
    case 'ready':
      if (snapshot.classicRunActive === false && (S.streaming || classicExecutionOutcome === 'transport-unknown')) {
        classicExecutionOutcome = classicOwnerChanged ? 'interrupted' : 'unknown-ended';
        if (S.streaming) interruptActive();
      }
      if (snapshot.classicRunActive === true) classicExecutionOutcome = '';
      if (typeof snapshot.classicCompacting === 'boolean') {
        syncClassicCompaction(snapshot.classicCompacting, { recover: snapshot.type === 'bridge_snapshot' });
      }
      if (lastReadyRun === S.bridgeRun && (Number.isInteger(S.bridgeRun) || S.bridgeState === 'ready')) {
        setBridgeState('ready');
        if (snapshot.classicRunActive === true && !S.streaming) setStreaming(true);
        return syncNotice();
      }
      lastReadyRun = S.bridgeRun;
      if (Number.isInteger(evt.bridgeRun)) S.bridgeRun = evt.bridgeRun;
      S.cwd = evt.cwd || S.cwd;
      S.hasProject = Boolean(S.cwd);
      S.models = [];
      lastBridgeError = '';
      bridgeErrorText = '';
      bridgeHintText = '';
      setStatus('');
      setBridgeState('ready');
      document.dispatchEvent(new CustomEvent('pi-gui:capability-bridge-ready'));
      syncNotice();
      /* pi 起来了 → 会话身份可能刚变（新 cwd / 新会话），草稿要对齐。
       * 这个调用与「会话 id 变化时」那一条是同一个函数，重复调用无副作用。 */
      draftSync();
      loadSkillsBadge();
      loadPlannerBadge();
      // The initial backlog can be large. Expose Stop as soon as the bridge
      // confirms agent_start, before the native transcript arrives.
      if (snapshot.classicRunActive === true && !S.streaming) setStreaming(true);
      bootWorkspace();
      void resumeClassicPendingEdit();
      /* 项目偏好要在 pi 起来之后再落到会话上。
       * 模型不能当启动参数传（过期引用会让 pi 退出，见 project-config.js 的说明），
       * 只能等 get_available_models 回来核对过再 set_model —— 所以它排在这里，
       * 而不是跟 --thinking 一起进启动参数。 */
      applyProjectPreferences();
      return;
    case 'exited':
      if (S.streaming) classicExecutionOutcome = 'interrupted';
      setBridgeState('exited', `pi 已退出 (${evt.code ?? evt.signal ?? '?'})`);
      interruptActive();
      return syncNotice();
    case 'maintenance':
      /* 短时维护态：Pi 正在被官方 self-update 替换（`server/pi-update.js`），
       * 或者正在跑一次 Capability 一键安装（`server/capability-install.js`）。
       * **这不是崩溃**：进程是我们自己停的，停之前后端已经拒绝了新命令。
       *
       * 所以这里刻意**不**做「exited」那三件事：不清当前会话、不弹
       * 「pi 已退出」、不把这一轮说成失败。只把状态条换成一句维护说明，
       * 让用户知道为什么这会儿发不出消息。维护结束后端会推 ready。
       * `evt.reason` 决定说哪一句 —— 装扩展被说成「正在更新 Pi」是在骗人。 */
      setClassicThinking(false);
      setBridgeState('maintenance', '', typeof evt.reason === 'string' ? evt.reason : null);
      return syncNotice();
    case 'restarting':
      setClassicThinking(false);
      setBridgeState('restarting');
      return syncNotice();
    case 'no-project':
      /* 后端明确告知「没有项目所以没启动 pi」。
       * 这不是错误状态 —— 底部连接指示不能说「连接断开」，那会让用户以为网络坏了。
       * 传空 kind 用 .conn 的默认灰点：中性、不刺眼。 */
      setClassicThinking(false);
      S.cwd = '';
      S.hasProject = false;
      S.switching = false;
      S.syncPending = null;
      setBridgeState('no-project');
      return hideNotice();
    case 'error': {
      setClassicThinking(false);
      setBridgeState('error');
      if (S.switching) {
        S.switching = false;
        S.syncPending = null;
        applyProjectState();
      }
      bridgeErrorText = evt.error || '';
      bridgeHintText = evt.hint || '';
      const message = [evt.error, evt.hint].filter(Boolean).join('\n');
      setStatus(message);
      /* P24：这一条现在有**常驻**状态条了（底部连接指示 + 输入区也各有一份说明）。
       * 再弹一个一次性 toast 就是同一件事说三遍 —— 只在没有常驻条时兜底提醒。 */
      const permanent = syncNotice();
      if (!permanent && message !== lastBridgeError) toast(message, 'error');
      lastBridgeError = message;
      return;
    }
    default:
      return;
  }
}

function onStderr(evt) {
  const text = (evt.text || '').trim();
  if (!text) return;
  if (/error|enoent|not found|failed/i.test(text)) {
    setStatus(text.slice(0, 180));
  }
}

/* ---------- 扩展 UI ---------- */
const classicExtensionUi = mountClassicExtensionUi({ input: el.input, session: S,
  visible: () => workspaceView() === 'chat', legacyStatus: setStatus });

/* ---------- 选择器 ---------- */

let inlineCommandMenu = null;

function modelPickerOptions(overrides = {}) {
  const catalog = currentClassicModelCatalog();
  return {
    agentRoutes: () => chatAgents?.agentRoutes(),
    models: catalog ?? [],
    catalogValid: Array.isArray(catalog),
    onRetryCatalog: refreshModelCatalog,
    current: S.state?.model || null,
    pending: S.modelSwitchPending,
    levels: S.thinkingLevels,
    currentLevel: S.state?.thinkingLevel || null,
    readStatus: S.thinkingReadStatus,
    /* 先走既有 setModel；只有 Pi 回读确认 provider + modelId 与目标完全一致
     * （setModel 的 completion 才 resolve true）后才写入最近使用。失败、超时、
     * 被后一次选择顶掉时 completion 为 false，不写。 */
    onSelect: (provider, modelId) => {
      if (currentClassicModelCatalog() !== catalog || !catalog) return;
      const switched = setModel(provider, modelId);
      Promise.resolve(switched).then((ok) => {
        if (ok === true) rememberRecentModel(provider, modelId);
      });
    },
    onSelectThinking: (level) => setThinkingLevel(level),
    /* 齿轮走既有的「模型供应商」设置页，不新建第二套配置入口。 */
    onOpenSettings: () => $('navProviders').click(),
    onRefresh: () => refreshOpenModelMenu(),
    ...overrides,
  };
}

function refreshOpenModelMenu(overrides = {}) {
  if (!popVisible() || currentAnchor() !== el.btnModel || !pop.classList.contains('model-menu')) return;
  renderModelPicker(modelPickerOptions({ preserve: true, ...overrides }));
}

/* renderModelControls 会在模型回读、档位回读、pending 变化时调用；合并到一次
 * 微任务里重绘，避免同一个状态连续画两遍。 */
let modelMenuRefreshTimer = null;
function scheduleModelMenuRefresh() {
  if (workspaceView() === 'chat') chatAgents?.refreshProject();
  if (!popVisible() || currentAnchor() !== el.btnModel) return;
  clearTimeout(modelMenuRefreshTimer);
  modelMenuRefreshTimer = setTimeout(() => {
    modelMenuRefreshTimer = null;
    refreshOpenModelMenu();
  }, 0);
}
setModelControlsHook(scheduleModelMenuRefresh);

function openModelPicker() {
  inlineCommandMenu?.close();
  refreshModelCatalog();
  renderModelPicker(modelPickerOptions());
}
setProviderModelPicker(() => {
  if (!$('settingsReturn').hidden) $('settingsReturn').click();
  queueMicrotask(() => openModelPicker());
});

/* 兼容/诊断镜像：真实入口已合并进 #btnModel。隐藏节点被程序化点击时
 * 仍打开同一份统一菜单，避免出现第二套选择状态。 */
const thinkingInfo = document.createElement('button');
thinkingInfo.id = 'btnThinkInfo';
thinkingInfo.type = 'button';
thinkingInfo.className = 'chip ui3-thinking-info';
thinkingInfo.textContent = '思考说明';
thinkingInfo.hidden = true;
thinkingInfo.setAttribute('aria-haspopup', 'dialog');
thinkingInfo.setAttribute('aria-controls', 'composerPopover');
thinkingInfo.setAttribute('aria-expanded', 'false');
el.btnThink.after(thinkingInfo);
thinkingInfo.onclick = () => {
  if (popVisible() && currentAnchor() === el.btnModel) return closePop();
  openModelPicker();
};

/* ---------- 会话统计 / 重命名 / 更多 ---------- */

function renderStatsPanel(card, s, owner = null) {
  const classic = !owner;
  const t = s.tokens || {};
  // Runtime stats are read from the captured Pi owner in one response.
  const ctx = classic ? contextUsage() : nativeContextUsage(s);
  const rows = [
    ['用户消息', s.userMessages],
    ['助手消息', s.assistantMessages],
    ['工具调用', s.toolCalls],
    ['输入 token', t.input],
    ['输出 token', t.output],
    ['缓存读取', t.cacheRead],
    ['缓存写入', t.cacheWrite],
    ['上下文占用', ctx.used == null ? '—'
      : `${fmt(ctx.used)} / ${ctx.pending ? '同步中' : ctx.limit == null ? '未知' : fmt(ctx.limit)}`],
    ['累计成本', typeof s.cost === 'number' ? '$' + s.cost.toFixed(4) : '—'],
  ];

  if (classic && S.localUsage?.lastTurn?.reasoningTokens != null) {
    rows.push(['思考 token', S.localUsage.lastTurn.reasoningTokens]);
  }

  const quota = statsQuota(owner, s.sessionId);
  if (quota) {
    // Reuse the same formatting and revoke these two snapshot rows together.
    rows.push(['模型供应商', quota.providerId || '—', true], ['远端额度', quotaLabel(quota), true]);
  }

  const box = document.createElement('div');
  box.className = 'stat-rows';
  for (const [k, v, quota] of rows) {
    const r = document.createElement('div');
    if (quota) r.dataset.quotaSnapshot = '';
    const a = document.createElement('span');
    a.textContent = k;
    const b = document.createElement('b');
    b.textContent = v == null || v === '' ? '—' : String(v);
    r.append(a, b);
    box.appendChild(r);
  }
  card.appendChild(box);

  if (s.sessionFileName) {
    const f = document.createElement('div');
    f.className = 'selected-path';
    f.textContent = s.sessionFileName;
    card.appendChild(f);
  }
}

function runtimeActionTargetFor(id, record = runtimeStore.get(id)) {
  if (!id || !record) return null;
  return { id, owner: record.owner ? { ...record.owner } : null, title: record.item?.title || '',
    titleRevision: record.item?.titleRevision || 0, nativeSessionId: record.item?.nativeSessionId || null };
}

function selectedRuntimeActionTarget() {
  if (workspaceView() !== 'runtime') return null;
  return runtimeActionTargetFor(sessionSelection.selected);
}

function currentActionOwner(target) {
  const owner = runtimeStore.get(target.id)?.owner;
  return target.owner && owner && secondaryOwnerFields.every(key => target.owner[key] === owner[key]);
}

async function restartSelectedRuntime(target = selectedRuntimeActionTarget(), checkWorkspace = null) {
  if (!target?.owner || !currentActionOwner(target)) {
    const error = uiText('请先恢复这条会话，再重启。', 'Resume the session before restarting it.');
    if (workspaceView() === 'runtime') toast(error, 'warn');
    return { ok: false, error };
  }
  if (runtimeSubmissionBlocksLifecycle(target.owner)) {
    return { ok: false, error: runtimeActionNotice({ code: 'runtime_submission_pending' }, 'restart') };
  }
  const intent = sessionSelection.captureIntent();
  const current = () => intent() && sessionSelection.selected === target.id
    && gitConversationScope() === target.id && (!checkWorkspace || checkWorkspace());
  return runRuntimeLifecycleAction(target.id, async () => {
    if (!currentActionOwner(target)) return { ok: false, error: '会话状态已变化，请核对后再重启。' };
    if (checkWorkspace && !checkWorkspace()) return { ok: false, error: '工作区已变化，请回到对应会话后重启。' };
    const result = await restartRuntimeSession(target.owner, current);
    if (result.cancelled) return result;
    if (result?.code === 'runtime_submission_pending') return { ...result, error: runtimeActionNotice(result, 'restart') };
    try { if (!result.checkedOnly) await refreshRuntimeResources({ afterMutation: true }); }
    catch { /* Readback must not hide an accepted restart or trigger another one. */ }
    if (workspaceView() === 'runtime' && intent() && sessionSelection.selected === target.id) {
      const notice = runtimeActionNotice(result, 'restart');
      if (!result?.ok) showRestartNotice(target.id, notice || result?.error || '会话重启未获确认。');
    }
    return result;
  });
}

function transportReady() {
  const runtime = getRuntimeTransport();
  return S.transportOnline !== false && S.transportRecovering !== true
    && (workspaceView() !== 'runtime' || runtime.online && !runtime.recovering);
}

function captureCompactionTarget(target = selectedRuntimeActionTarget()) {
  const intent = sessionSelection.captureIntent();
  const transportEpoch = getRuntimeTransport().epoch;
  const owner = target ? target.owner : S.legacyOwner && { ...S.legacyOwner };
  const branchEpoch = target ? runtimeStore.get(target.id)?.branchEpoch : classicExecutionBranchEpoch(owner);
  function owned({ capturedAction = false } = {}) {
    if (!owner?.sessionId || S.openingRuntimeChat) return false;
    if (target) {
      const record = runtimeStore.get(target.id);
      const transport = getRuntimeTransport();
      // Dialogs and late responses belong to the active selection. A running
      // compaction stays owned while another workspace page is visible.
      return transport.epoch === transportEpoch && currentActionOwner(target)
        && (capturedAction || intent() && sessionSelection.selected === target.id)
        && record?.item.lifecycle === 'ready' && record.branchEpoch === branchEpoch;
    }
    return intent() && S.hasProject && !S.switching && S.bridgeState === 'ready'
      && owner.runtimeId === S.bridgeInstance && Number(owner.runtimeGeneration) === S.bridgeRun
      && secondaryOwnerFields.every(key => S.legacyOwner?.[key] === owner[key])
      && (!classicThreadSessionId() || classicThreadSessionId() === owner.sessionId)
      && classicExecutionBranchEpoch(owner) === branchEpoch;
  }
  function current(options = {}) {
    if (!transportReady() || !owned(options)) return false;
    if (target) {
      const transport = getRuntimeTransport();
      return transport.online && !transport.recovering && workspaceView() === 'runtime';
    }
    return workspaceView() === 'chat';
  }
  return { owner, branchEpoch, current, owned, submit: instructions => dispatchSessionCommand('compact', target, instructions, owned, branchEpoch) };
}

function compactionAction(action, target = captureCompactionTarget(), scope = null) {
  if (!target.current({ capturedAction: action === 'compact' }) || !Number.isSafeInteger(target.branchEpoch)
      || scope && !sameExecutionScope(scope, target.owner.conversationId === 'classic-chat'
        ? getClassicExecutionTimeline()?.scope : { kind: 'runtime', owner: target.owner, branchEpoch: target.branchEpoch })) {
    return toast(uiText('请先恢复当前会话，再执行压缩相关操作。', 'Resume this conversation to access compaction.'), 'warn');
  }
  if (action === 'compact') return target.submit();
  if (action === 'recap' && workspaceView() === 'runtime') return runtimeConversation.openTaskRecap(target.owner.conversationId);
  compactionDialogs[action](target);
}

function openBranchSummaries(scope) { compactionAction('summaries', captureCompactionTarget(), scope); }

function dispatchSessionCommand(type, target = selectedRuntimeActionTarget(), customInstructions, current = () => true, branchEpoch) {
  if (!transportReady()) return toast('后端连接中，恢复同步后再试。', 'warn');
  if (!target) return type === 'abort' ? stop() : compactNow(customInstructions, current, branchEpoch);
  if (!currentActionOwner(target)) return toast('会话未运行或已变化。请恢复会话后重试。', 'warn');
  const record = runtimeStore.get(target.id);
  if (type === 'abort' && isRuntimeCompacting(record)) return stopRuntimeCompaction(record);
  if (type === 'compact') {
    if (isRuntimeCompacting(record)) return toast('正在压缩上下文，请稍候。', 'warn');
    if (record.item.activity !== 'idle') return toast('请等当前任务结束后再压缩上下文。', 'warn');
  }
  const command = { type, ...(type === 'compact' ? { branchEpoch } : {}), ...(customInstructions ? { customInstructions } : {}) };
  const request = type === 'abort' ? stopRuntimeTurn(record, runtimeSessionAction)
    : runtimeSessionAction({ action: 'command', owner: target.owner, command });
  return request.then(result => {
    if (!result) return;
    if (!current() || workspaceView() !== 'runtime' || sessionSelection.selected !== target.id || !currentActionOwner(target)) return;
    const notice = runtimeActionNotice(result);
    if (!result.ok) toast(notice || '会话操作未获确认。', 'warn');
    return result;
  });
}

function canExportSession(target = selectedRuntimeActionTarget()) {
  return target ? Boolean(target.owner?.sessionId)
    : Boolean(S.hasProject && S.state?.sessionId && S.state?.messageCount !== 0);
}

async function exportSelectedSession(target = selectedRuntimeActionTarget()) {
  if (!canExportSession(target)) return toast(target?.nativeSessionId
    ? '请恢复这条会话后再导出。' : '请先发送一条消息，再导出会话。', 'warn');
  if (target && !currentActionOwner(target)) return toast('请恢复这条会话后再导出。', 'warn');
  if (target) {
    const result = await runtimeSessionAction({ action: 'read', owner: target.owner, command: { type: 'get_state' } });
    if (!currentActionOwner(target)) return toast('会话已变化，请恢复后再导出。', 'warn');
    if (!result?.ok || result.data?.sessionId !== target.owner.sessionId) return toast('会话状态未确认，请稍后重试导出。', 'warn');
    if (result.data.messageCount === 0) return toast('请先发送一条消息，再导出会话。', 'warn');
  }
  return exportHtml(target?.owner || null);
}

function openStatsPanel(target = selectedRuntimeActionTarget()) {
  if (target && !currentActionOwner(target)) return toast('请恢复这条会话后再查看统计。', 'warn');
  let slot = null;

  openModal((card, close) => {
    card.classList.add('wide');
    const h = document.createElement('h3');
    h.textContent = '会话统计';
    card.appendChild(h);

    slot = document.createElement('div');
    slot.innerHTML = '<div class="hint-empty">加载中…</div>';
    card.appendChild(slot);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const done = document.createElement('button');
    done.className = 'btn';
    done.textContent = '关闭';
    done.onclick = close;
    actions.appendChild(done);
    card.appendChild(actions);
  });

  if (target) {
    void runtimeSessionAction({ action: 'read', owner: target.owner, command: { type: 'get_session_stats' } }).then(result => {
      if (!slot?.isConnected || workspaceView() !== 'runtime' || sessionSelection.selected !== target.id) return;
      slot.replaceChildren();
      if (result.ok && result.data?.sessionId === target.owner.sessionId && currentActionOwner(target)) renderStatsPanel(slot, result.data, target.owner);
      else slot.textContent = '会话已变化或统计读取失败。';
    });
    return;
  }
  S.onStats = (d) => {
    if (!slot?.isConnected) return;
    slot.innerHTML = '';
    renderStatsPanel(slot, d);
  };
  requestSessionStats();
}

function renameSession(target = selectedRuntimeActionTarget()) {
  if (target && !target.id) return;
  openModal((card, close) => {
    const h = document.createElement('h3');
    h.id = 'sessionRenameTitle';
    h.textContent = '重命名会话';
    card.appendChild(h);

    const input = document.createElement('input');
    input.className = 'modal-input';
    input.placeholder = '例如 my-feature-work';
    /* 预填「当前会话的权威标题」，不是 get_state.sessionName —— 顶部与
     * 侧栏必须显示同一个答案，否则确认过的 AI 标题会被原生名盖掉。 */
    input.value = target ? target.title : currentSessionTitle() || S.state?.sessionName || '';
    input.maxLength = 80;
    input.required = true;
    input.setAttribute('aria-label', '会话名称');
    const error = document.createElement('div');
    error.id = 'sessionRenameError';
    error.className = 'session-rename-error';
    error.setAttribute('role', 'alert');
    error.textContent = '会话名称不能为空。';
    card.append(input, error);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.textContent = '取消';
    cancel.onclick = close;

    const ok = document.createElement('button');
    ok.className = 'btn primary';
    ok.textContent = '保存';
    function validate() {
      const name = input.value.trim();
      error.hidden = Boolean(name);
      if (!name) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
      ok.disabled = input.readOnly || !name;
      return name;
    }
    input.addEventListener('input', validate);
    validate();
    ok.onclick = async () => {
      const name = validate();
      if (!name || input.readOnly) return;
      input.readOnly = true;
      ok.disabled = true;
      ok.setAttribute('aria-busy', 'true');
      const res = target ? await renameSessionTitle({ scope: 'runtime', conversationId: target.id,
        expectedRevision: target.titleRevision }, name) : await renameCurrentSession(name);
      if (!input.isConnected) return;
      if (!res || res.ok !== true) {
        input.readOnly = false;
        ok.removeAttribute('aria-busy');
        validate();
        toast((res && res.error) || '改名失败，已保留原标题', 'error');
        return;
      }
      close();
      /* 只有走 Pi 原生名（未落盘的新会话）才更新 footName；元数据改名不会
       * 改变 Pi 的 sessionName，不能假装同步了。 */
      if (res.native) el.footName.textContent = res.title;
      toast('已重命名为 ' + res.title, 'info');
    };

    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      validate();
      ok.click();
    });

    actions.append(cancel, ok);
    card.appendChild(actions);
  }, null, { labelledBy: 'sessionRenameTitle' });
}

function reminderTarget() {
  const target = selectedRuntimeActionTarget();
  return target && taskReminders.capture(target.id);
}
function openReminders(key = reminderTarget()) {
  openTaskReminderDialog({ key, service: taskReminders, openModal, notify: toast,
    selected: () => selectedRuntimeActionTarget()?.id });
}
function openNextAttention() {
  if (!sidebarNotifications?.openNext()) toast(uiText('暂时没有其他待处理项', 'No other pending items'), 'info', { important: true });
}
function openMoreMenu() {
  const target = selectedRuntimeActionTarget();
  const compaction = captureCompactionTarget(target);
  const reminder = reminderTarget();
  openModal((card, close) => {
    const h = document.createElement('h3');
    h.textContent = '更多';
    card.appendChild(h);

    const list = document.createElement('div');
    list.className = 'modal-list';

    const entries = [
      ['从消息分叉', () => openBranchPanel(target)],
      ['本会话变更', () => openSessionChangesPanel()],
      ['开发进程', openProcessPanel],
      ...(taskReminders.available(reminder) ? [[uiText('任务预算与提醒', 'Task budget and reminders'),
        () => openReminders(reminder), 'btnTaskReminders']] : []),
      [uiText('任务回顾', 'Task recap'), () => compactionAction('recap', compaction), 'btnTaskRecap'],
      ['重命名会话', () => renameSession(target)],
      ...(canExportSession(target) ? [['导出会话 HTML', () => exportSelectedSession(target)]] : []),
      ['压缩上下文', () => compactionAction('compact', compaction)],
      [uiText('定向压缩…', 'Compact with instructions…'), () => compactionAction('configure', compaction), 'btnCompactInstructions'],
      [uiText('已保存的压缩摘要', 'Saved compaction summaries'), () => compactionAction('summaries', compaction), 'btnCompactionSummaries'],
      ['会话统计', () => openStatsPanel(target)],
    ];

    for (const [label, fn, id] of entries) {
      const item = document.createElement('button');
      item.type = 'button';
      if (id) item.id = id;
      if (label === '导出会话 HTML') item.id = 'btnShare';
      if (label === '会话统计') item.id = 'btnStats';
      item.className = 'modal-item';
      item.textContent = label;
      item.onclick = () => {
        close();
        fn();
      };
      list.appendChild(item);
    }
    card.appendChild(list);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const done = document.createElement('button');
    done.className = 'btn';
    done.textContent = '关闭';
    done.onclick = close;
    actions.appendChild(done);
    card.appendChild(actions);
  });
}

function openInputHelp() {
  openModal((card, close) => {
    card.classList.add('wide');
    const title = document.createElement('h3');
    title.textContent = uiText('输入帮助', 'Input help');
    card.appendChild(title);
    const body = document.createElement('div');
    body.className = 'modal-copy';
    body.textContent = uiText(
      '在行首输入 / 可打开可用命令，输入 @ 后可搜索当前项目文件。方向键选择，Enter 或 Tab 接受，Esc 关闭菜单。',
      'Type / at the start of a line to open commands, or @ to search project files. Use arrow keys to choose, Enter or Tab to accept, and Esc to close.',
    );
    card.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'btn';
    done.textContent = uiText('关闭', 'Close');
    done.onclick = close;
    actions.appendChild(done);
    card.appendChild(actions);
  });
}

async function classicFileCandidates({ query, signal, contextKey }) {
  if (workspaceView() !== 'chat' || !S.hasProject || !String(query || '').trim()) return [];
  const conversationId = null;
  const currentKey = () => JSON.stringify([workspaceView(), S.cwd || '', S.workspaceGeneration, S.bridgeInstance || '', S.bridgeRun || '']);
  if (currentKey() !== contextKey) return [];
  try {
    const listed = await fetchFiles('', { conversationId, signal });
    if (signal?.aborted || currentKey() !== contextKey) return [];
    if (!listed?.ok || !listed.workspace) return { ok: false };
    const result = await searchWorkspaceFiles(query, conversationId, {
      workspace: listed.workspace, generation: listed.workspace.generation, signal,
    });
    if (signal?.aborted || currentKey() !== contextKey) return [];
    if (!result?.ok) return { ok: false };
    return { ok: true, matches: (Array.isArray(result.matches) ? result.matches : []).map(file => ({
      path: file.path, title: file.path, hint: file.type === 'dir' ? uiText('目录', 'Directory') : uiText('文件', 'File'),
    })), truncated: result.truncated === true };
  } catch {
    return signal?.aborted || currentKey() !== contextKey ? [] : { ok: false };
  }
}

function classicInputContext() {
  return { mode: 'classic', attachments: !!S.attachments?.length, contextKey: JSON.stringify([workspaceView(), S.cwd || '', S.workspaceGeneration, S.bridgeInstance || '', S.bridgeRun || '']) };
}

/* ---------- 事件绑定 ---------- */

el.input.addEventListener('input', () => {
  autoGrow();
  updateSendState();
});

el.input.addEventListener('keydown', (e) => {
  if (S.openingRuntimeChat) return;
  if (inlineCommandMenu?.handleKeydown(e)) return;
  if (e.defaultPrevented) return;
  if (e.isComposing || e.keyCode === 229 || inlineCommandMenu?.isComposing()) return;
  if (shouldSendOnEnter(e)) {
    e.preventDefault();
    if (!inlineCommandMenu?.acceptSendCommand()) submit();
  } else if (e.key === 'Escape') {
    // 浮层开着时 Esc 先关浮层，别把正在跑的对话也停掉
    if (popVisible()) {
      closePop({ restoreFocus: true });
      return;
    }
    stop();
  }
});

// 输入区
el.btnSend.onclick = () => {
  if (S.openingRuntimeChat) return;
  /* `/help`、`/fork` 等内置动作必须在发送按钮路径上也被本地消费。
   * acceptSendCommand() 仅消费独立且精确匹配的命令，普通正文继续走 submit。 */
  if (inlineCommandMenu?.acceptSendCommand()) return;
  submit();
};
/* Stop 之前先把还挂着的 approval 对话框按 fail-closed 取消掉：
 * 用户按了「停止」就不该留一张永远等的卡片，Pi 侧也要收到明确的取消
 *（confirm 的取消被 rpc-mode 解析成 false，也就是拒绝）。 */
el.btnStop.onclick = () => {
  cancelPendingApprovals();
  stop();
};
el.btnModel.onclick = () => {
  if (popVisible() && currentAnchor() === el.btnModel) return closePop();
  openModelPicker();
};
el.btnThink.onclick = () => {
  if (popVisible() && currentAnchor() === el.btnModel) return closePop();
  openModelPicker();
};

// 上下文占用：悬停出提示，带一点延迟避免扫过就闪
let ctxTimer = null;
el.btnCtx.addEventListener('mouseenter', () => {
  clearTimeout(ctxTimer);
  ctxTimer = setTimeout(openCtxTip, 110);
});
el.btnCtx.addEventListener('mouseleave', () => {
  clearTimeout(ctxTimer);
  ctxTimer = setTimeout(() => {
    if (!pop.matches(':hover')) closePop();
  }, 200);
});
pop.addEventListener('mouseleave', () => {
  if (pop.classList.contains('tip-mode')) closePop();
});
// 悬停已经会打开提示，此时再点一下不该把它关掉 —— 所以点击只在关闭时起作用
el.btnCtx.addEventListener('click', () => {
  if (!popVisible()) openCtxTip();
});

/* --- 附件 --- */

const presentClassicPicker = bindClassicAttachmentPicker();
function syncAttachmentPicker() {
  const view = workspaceView();
  presentClassicPicker(view === 'chat');
  runtimeConversation.presentAttachmentPicker(view === 'runtime');
}
document.addEventListener('pi-gui:workspace-view', syncAttachmentPicker);
syncAttachmentPicker();

let dragDepth = 0;
el.composerBox.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  el.composerBox.classList.add('drop');
});
el.composerBox.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
el.composerBox.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) el.composerBox.classList.remove('drop');
});
el.composerBox.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  el.composerBox.classList.remove('drop');
  if (workspaceView() === 'chat' && !S.openingRuntimeChat && e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

// 剪贴板可能同时含文本和图片。仅当前可编辑的对话输入框拥有附件粘贴权。
el.input.addEventListener('paste', (e) => {
  if (e.defaultPrevented || workspaceView() !== 'chat' || el.input.disabled || el.input.readOnly
      || el.input.closest('[hidden], [inert], [aria-hidden="true"]')) return;
  const files = filesFromDataTransfer(e.clipboardData);
  if (!files?.length) return;
  e.preventDefault();
  handleFiles(files);
});

// 顶栏
$('btnMore').onclick = openMoreMenu;

// 侧栏导航
$('navNew').onclick = newSession;
$('navSearch').onclick = () => toggleSessionSearch($('navSearch'));
/* 「回到对话」的既有语义：关掉二级弹层与 More 菜单、切回 Chat、把焦点给输入框。
 * P24 起它被两处复用（侧栏 Home、切到对话快捷键），所以抽成一个函数 ——
 * 各写一份迟早会出现「从某条路回去焦点不对」。 */
function returnFromTasks() {
  if (requestPlannerReturn({ workspace: true })) return true;
  if (!taskPage?.isCurrent()) return false;
  taskPage.resume();
  return true;
}

function goChat() {
  if (returnFromTasks()) return;
  if (!$('modal').hidden) closeModal();
  if (!sessionSelection.selected || !sessionSelection.select(sessionSelection.selected, null, { focusComposer: true })) {
    showChat({ focusComposer: true });
  }
}

/* 运行时归属的唯一解析入口：只认 gitConversationScope —— 它在进入 Classic
 * 聊天时被解除，存活于 runtime 与它的覆盖页（planner/settings）。绝不能从
 * sessionSelection.selected 推：那个选择在 Classic 视图下不清空，会把
 * Classic 的设置页错误定到上一条普通会话。 */
function scopedRuntimeConversation() {
  const id = gitConversationScope();
  return id && runtimeStore.get(id) ? id : null;
}

function openSelectedPlanner({ currentTarget } = {}) {
  if (requestPlannerReturn()) return;
  if (taskPage?.isCurrent() && taskPage.current()) return taskPage.focus();
  const scope = captureTaskScope();
  const fromSettings = currentTarget === $('navPlanner') || ['settings', 'planner'].includes(workspaceView());
  const { conversationId } = scope;
  const unavailable = () => toast(uiText('来源已变化，请重新选择会话。', 'Source changed. Reselect the conversation.'), 'warn');

  // The covered view is still mounted. Selecting it again could resume a
  // sleeping session or replace a search bookmark with ordinary history.
  function resume() {
    if (!conversationId) {
      if (gitConversationScope()) return unavailable();
      showChat({ focusComposer: true });
      return true;
    }
    if (!scope.current() || runtimeConversation.conversationId !== conversationId
        || sessionSelection.selected !== conversationId) return unavailable();
    showRuntimeConversation();
    runtimeConversation.draw({ passiveReturn: true });
    syncSelectedFocus(null, true);
    runtimeComposerInput()?.focus({ preventScroll: true });
    return true;
  }
  function navigate(row, restore) {
    if (row === undefined) return mount(restore);
    if (!scope.current()) return unavailable();
    if (!row || row.kind === 'planner') {
      return openPlanner({ conversationId, planId: row?.planId, taskId: row?.taskId, attempt: row?.attempt,
        isScopeCurrent: scope.current, returnToTasks: () => mount(restore), returnToWorkspace: resume });
    }
    const target = row.locator?.conversationId;
    if (target) {
      const record = runtimeStore.get(target);
      if (!record || !sameStableLocator(row.locator, extractStableLocator(record.item, record.owner))) return unavailable();
      if (target === conversationId) {
        if (!resume()) return;
      } else if (!sessionSelection.select(target, null, { history: true })) return unavailable();
      if (!runtimeConversation.revealTask(row)) unavailable();
    } else if (conversationId) unavailable();
    else if (row.kind === 'approval') {
      if (!showClassicApproval(row.requestId)) unavailable();
    } else if (resume() && row.kind === 'child' && !classicSubagentTasks.reveal(row.parent, row.taskId)) unavailable();
  }
  function mount(restore) {
    taskPage = openProjectTasks({ scope, fromSettings, resume, navigate, restore,
      onCollaborate: () => sessionSelection.cancelPending(),
      onLeave: () => { taskPage = null; } });
  }
  mount();
}

$('navHome').onclick = goChat;
// The pending approval button owns its own showChat + dialog sequence.
// Keep both behind the same decision and never substitute a later request.
$('btnMore').parentElement.addEventListener('click', event => {
  if (event.target.id !== 'btnPendingClassicApproval' || !taskPage?.isCurrent() || !taskPage.hasDraft()) return;
  event.stopPropagation();
  const requestId = approvalSnapshot().pending[0]?.requestId;
  if (requestId) taskPage.switchSession(() => showClassicApproval(requestId));
}, true);
/* MCP 是完整的设置页（管理 + 市场）。原生能力证据留在服务端诊断，
 * 管理页只负责服务器、配置与运行状态。 */
function openMcpPage() {
  const id = scopedRuntimeConversation();
  const record = runtimeStore.get(id);
  /* F3：归属作用域还在但 store 里已没有这条会话时，绝不能静默退回 Classic
   * 项目 —— 用户以为自己在这条普通会话的项目里管理 MCP，写操作却会落到
   * Classic cwd。明确报错、不打开页面。 */
  if (gitConversationScope() && !record) {
    toast('所选会话已不可用，请重新选择会话后再管理 MCP。', 'warn');
    return null;
  }
  const workspace = record ? { conversationId: id, projectPath: record.item.workspace.cwd } : null;
  return openMcpSettings({
    workspace,
    restart: workspace ? async target => {
      const owner = target?.conversationId === id && runtimeStore.get(id)?.owner;
      if (!owner) return { ok: false, error: '会话未运行或工作区已变化。' };
      return restartSelectedRuntime({ id, owner: { ...owner } },
        () => samePath(runtimeStore.get(id)?.item?.workspace?.cwd, workspace.projectPath));
    } : undefined,
    present: (build, dispose, options) => settingsSurface.presentDetail('navMcp', build, dispose, options),
  });
}
$('navMcp').onclick = openMcpPage;

// 侧栏头部 / 项目
// 「添加文件夹」在项目操作菜单和未选项目的欢迎块里共用目录选择器。
$('btnAddProject').onclick = openDirPicker;
$('btnPickProject').onclick = openDirPicker;
$('btnProjectSettings').onclick = openProjectSettings;

// 扩展是应用主导航里的独立页面；技能与 MCP 在设置里（Agent 能力 / 扩展与 MCP）。
$('navExtensions').onclick = () => openScopedExtensions();
$('navPlanner').onclick = openSelectedPlanner;
$('projectTasks').onclick = openSelectedPlanner;

hydrateIcons(document);
initFileLinks();

const settingsSurface = initSettingsSurface({
  interceptReturn: returnFromTasks,
  navigate: switchFromTasks,
  captureRuntimeReturn: () => {
    const id = runtimeConversation.conversationId;
    const identity = item => item && JSON.stringify([item.nativeSessionId, item.workspace?.projectId, item.workspace?.workspaceId, item.workspace?.workspaceEpoch]);
    const captured = identity(runtimeStore.get(id)?.item);
    return async ({ isCurrent }) => {
      if (!captured || identity(runtimeStore.get(id)?.item) !== captured) return 'missing';
      if (isCurrent()) sessionSelection.select(id);
      if (workspaceView() === 'runtime' && gitConversationScope() === id) return 'restored';
      return isCurrent() ? 'failed' : 'cancelled';
    };
  },
});
const presentSettingsDetail = (id) => (build, dispose, options) => settingsSurface.presentDetail(id, build, dispose, options);
function openLogSettings(initialTab = 'overview') {
  return openLogs({ initialTab, present: presentSettingsDetail('navLogs') });
}
// 向导及旧诊断入口声明导航意图；页面归属与生命周期统一由设置工作面持有。
document.addEventListener('pi-gui:open-logs', event => {
  event.preventDefault();
  openLogSettings(event.detail?.initialTab);
});
$('navAgentProfiles').onclick = () => chatAgents.settings(presentSettingsDetail('navAgentProfiles'));
$('navLogs').onclick = () => openLogSettings();
for (const [id, render] of [
  ['navProviders', openProvidersPanel],
  ['navAppearance', openAppearance],
  ['navShortcutHelp', openShortcutHelp],
  ['navSystem', openSystemSettings],
]) {
  $(id).onclick = () => render({ present: presentSettingsDetail(id) });
}
$('navSkills').onclick = () => {
  const id = gitConversationScope();
  const record = id && runtimeStore.get(id);
  // Worktrees share a sidebar group but each Pi process reads its own cwd.
  const cwd = record?.item?.workspace?.cwd;
  const registered = id ? registeredProject(cwd) : null;
  // 空字符串表示「当前 Runtime 工作区」。Worktree 不在项目列表里，不能落到 none。
  const project = !id ? undefined : (registered?.skillsProjectId || '');
  const target = record?.owner && { id, owner: { ...record.owner } };
  function canRestart(targetProject) {
    const workspace = runtimeStore.get(id)?.item?.workspace;
    if (!target?.owner || !workspace?.cwd || gitConversationScope() !== id || !currentActionOwner(target)
      || !samePath(workspace.cwd, cwd)) return false;
    if (['projectId', 'repoId', 'workspaceId', 'workspaceEpoch'].some(key => workspace[key] !== target.owner[key])) return false;
    if (registered) return registered.skillsProjectId === targetProject;
    return Boolean(targetProject) && targetProject !== 'none'
      && !registeredProjects().some(item => item.skillsProjectId === targetProject);
  }
  openSkillsSettings({
    present: presentSettingsDetail('navSkills'),
    project,
    canRestart: id ? canRestart : undefined,
    restart: id ? async targetProject => {
      if (!canRestart(targetProject)) {
        return { ok: false, error: '会话未运行或工作区已变化，请回到对应会话后重启。' };
      }
      return restartSelectedRuntime(target, () => canRestart(targetProject));
    } : undefined,
  });
};
$('navBrowser').onclick = () => {
  const record = runtimeStore.get(scopedRuntimeConversation());
  const { repoId, ...session } = record?.owner || {};
  const project = record?.item?.workspace?.projectId || registeredProject(S.cwd)?.worktreeProjectId;
  openBrowserSettings({ present: presentSettingsDetail('navBrowser'), project, session: record?.owner ? session : null });
};
/* 信息页独占更新区块；支持入口只导航到统一的日志与诊断，不复制其状态。 */
$('navInfo').onclick = () => openAboutSettings({
  present: presentSettingsDetail('navInfo'),
  openLogs: openLogSettings,
});
$('navEnvironment').onclick = () => openEnvironmentSettings();
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !projectMenu.hidden) {
    projectMenu.hidden = true;
    projectMenuButton.setAttribute('aria-expanded', 'false');
    projectMenuButton.focus();
  }
  if (event.key === 'Escape' && $('projectSidebar').classList.contains('search-open') && $('projectSidebar').contains(document.activeElement)) {
    /* 关闭走统一入口：清空搜索、作废在途请求、重画列表并把焦点还给入口。 */
    closeSessionSearch({ focusTarget: $('navSearch') });
  }
});

const projectMenu = $('projectActions');
const projectMenuButton = $('btnProjectMenu');
projectMenuButton.onclick = () => {
  projectMenu.hidden = !projectMenu.hidden;
  projectMenuButton.setAttribute('aria-expanded', String(!projectMenu.hidden));
};
for (const action of projectMenu.querySelectorAll('button')) action.addEventListener('click', () => {
  projectMenu.hidden = true;
  projectMenuButton.setAttribute('aria-expanded', 'false');
});

const sidebar = $('projectSidebar');
const globalRail = $('globalRail');
const expandSidebar = $('btnSidebarExpand');
const collapseSidebar = $('btnSidebarCollapse');
const sidebarLayout = initSidebarLayout({
  sidebar,
  handle: $('sidebarResizeHandle'),
  isCollapsed: () => sidebar.hidden,
  onPersistenceError: () => toast('宽度已应用，但未能保存，重启后可能恢复原值。', 'warn'),
});
window.addEventListener('pagehide', event => {
  // A bfcache return resumes this document and its existing application owners.
  if (event.persisted) return;
  runtimeFallback.dispose();
  window.removeEventListener('focus', taskReminders.wake);
  document.removeEventListener('visibilitychange', taskReminders.wake);
  taskReminders.dispose();
  sidebarNotifications?.dispose();
  sidebarLayout?.dispose();
  surfacePreferencesOwner.dispose();
});
/* 侧栏可见性只在这里改：hidden、aria-expanded 与折叠后的展开入口必须同步。
 * 展开入口是 .stage-head 拖拽区内的 no-drag 子元素（见 index.html），
 * 否则原生标题栏命中测试可能把点击当成拖拽起手，按钮看着在却点不动。 */
function setSidebarCollapsed(collapsed) {
  /* 整个侧栏被收起时，搜索框也一起不可见；保留 search-open 会让顶栏图标
   * 继续亮着，下一次点击只关掉一个看不见的搜索。关闭走统一入口，但不抢
   * 焦点 —— 折叠动作本身要把焦点交给右侧的展开按钮。 */
  if (collapsed && sidebar.classList.contains('search-open')) {
    closeSessionSearch({ restoreFocus: false });
  }
  const expanded = !collapsed;
  sidebar.closest('.app').classList.toggle('sidebar-collapsed', collapsed);
  sidebar.hidden = collapsed;
  globalRail.hidden = expanded;
  expandSidebar.hidden = expanded;
  collapseSidebar.setAttribute('aria-expanded', String(expanded));
  expandSidebar.setAttribute('aria-expanded', String(expanded));
  sidebarLayout?.reconcile();
}
/* 只保存手动切换。打开搜索所需的临时展开不覆盖偏好，也不影响项目行状态。 */
const sidebarCollapsedKey = 'pi-gui.sidebar-collapsed.v1';
function chooseSidebarCollapsed(collapsed) {
  setSidebarCollapsed(collapsed);
  (collapsed ? expandSidebar : collapseSidebar).focus();
  try { localStorage.setItem(sidebarCollapsedKey, String(collapsed)); }
  catch { toast('侧栏状态未能保存，刷新后可能恢复原值。', 'warn'); }
}
let initiallyCollapsed = document.documentElement.dataset.initialSidebarCollapsed === 'true';
try { initiallyCollapsed = localStorage.getItem(sidebarCollapsedKey) === 'true'; }
catch { /* 沿用首屏状态，默认展开。 */ }
if (initiallyCollapsed) setSidebarCollapsed(true);
delete document.documentElement.dataset.initialSidebarCollapsed;
collapseSidebar.onclick = () => chooseSidebarCollapsed(true);
expandSidebar.onclick = () => chooseSidebarCollapsed(false);
$('btnTopbarNew').onclick = () => $('navNew').click();
$('btnTopbarSearch').onclick = () => toggleSessionSearch($('btnTopbarSearch'));

// 项目分组折叠状态记忆
const group = $('groupHead').closest('.rail-group');
try {
  group.classList.toggle('open', localStorage.getItem('pi-group-open') !== '0');
} catch {
  group.classList.add('open');
}
$('groupHead').setAttribute('aria-expanded', String(group.classList.contains('open')));
$('groupHead').onclick = () => {
  group.classList.toggle('open');
  $('groupHead').setAttribute('aria-expanded', String(group.classList.contains('open')));
  try {
    localStorage.setItem('pi-group-open', group.classList.contains('open') ? '1' : '0');
  } catch {
    /* 忽略隐私模式下的写入失败 */
  }
  /* 整组收起会连搜索框一起藏掉；此时必须走搜索的统一关闭入口，
   * 否则图标继续亮着，下一次点击只会「关掉」一个看不见的搜索。 */
  if (!group.classList.contains('open')) {
    document.dispatchEvent(new CustomEvent('pi-gui:project-group-collapsed'));
  }
};

/* 搜索开关只有一个家：侧栏图标、顶栏图标、Escape 与折叠项目分组 /
 * 当前项目都走这里，不再由某个模块单独改 `search-open` 或 `aria-expanded`。 */
initSidebarSearch({
  sidebar,
  navSearch: $('navSearch'),
  topbarSearch: $('btnTopbarSearch'),
  group,
  groupHead: $('groupHead'),
  ensureSidebarExpanded: () => setSidebarCollapsed(false),
});

/* ---------- P24：命令注册表 / 快捷键 / 草稿 ----------
 *
 * **全部复用既有 handler**：这里不实现任何「切视图」「重启」「复制」的细节，
 * 只把「动作 → 名字 → 键位 / 行内命令」接起来。加一个动作 = 加一行，不是加一套逻辑。 */

export { restartClassicPi as restartPi };

/** 弹层开着时不要抢键位（弹层有自己的 Esc / Tab 处理）。 */
const noOverlay = () => el.modal.hidden && el.confirmLayer.hidden;
const canRun = () => noOverlay();
const canPrompt = () => S.hasProject && !S.switching && S.bridgeState === 'ready' && transportReady();
const canUseLiveSession = () => workspaceView() === 'runtime'
  ? transportReady() && Boolean(selectedRuntimeActionTarget()?.owner?.sessionId) : canPrompt();

/* 明确要求「打开搜索」的路径（命令 / 快捷键 / 项目菜单）只开不关，
 * 因此不会被 toggle 逻辑误关；聚焦前先把侧栏、项目分组和会话列表展开。 */
function openSessionSearch() {
  openSessionSearchEntry();
}

function extensionRestartTarget() {
  const id = gitConversationScope();
  if (!id) {
    return { mode: 'classic', allowed: S.hasProject && !S.switching, reason: '打开项目后可以重启 Pi' };
  }
  const record = runtimeStore.get(id);
  if (!record) return { mode: 'runtime', allowed: false, reason: '所选会话已不可用，请重新选择会话。' };
  if (!record.owner) return { mode: 'runtime', allowed: false, reason: '会话当前没有运行中的 Pi，先恢复会话再重启。' };
  if (runtimeSubmissionBlocksLifecycle(record.owner)) {
    return { mode: 'runtime', allowed: false, reason: '等待当前 Pi 操作完成' };
  }
  return { mode: 'runtime', allowed: true, reason: '', id, owner: { ...record.owner } };
}

function openScopedExtensions(options = {}) {
  return switchFromTasks(() => openExtensions({
    ...options,
    restartState: () => {
      const state = extensionRestartTarget();
      return { allowed: state.allowed, reason: state.reason };
    },
    canRestart: () => extensionRestartTarget().allowed,
    restart: async () => {
      const state = extensionRestartTarget();
      if (state.mode === 'classic') {
        if (!S.hasProject || S.switching) return { ok: false, error: '打开项目后可以重启 Pi' };
        return restartClassicPi();
      }
      if (!state.allowed) return { ok: false, error: state.reason };
      return restartSelectedRuntime({ id: state.id, owner: state.owner });
    },
  }));
}
const openView = (view) => () => {
  if (view === 'chat') return goChat();
  if (view === 'planner') return openSelectedPlanner();
  if (view === 'changes') return openChangesPanel();
  return openScopedExtensions();
};

registerShortcut({ id: 'shortcut-help', combo: 'primary+/', label: '键盘快捷键帮助', group: '通用', when: canRun, run: () => $('navShortcutHelp').click() });
registerShortcut({ id: 'view-chat', combo: 'alt+1', label: '切到对话', group: '视图', when: canRun, run: openView('chat') });
registerShortcut({ id: 'view-planner', combo: 'alt+2', label: '切到任务', group: '视图', when: canRun, run: openView('planner') });
registerShortcut({ id: 'view-changes', combo: 'alt+3', label: '切到文件变更', group: '视图', when: canRun, run: openView('changes') });
registerShortcut({ id: 'view-extensions', combo: 'alt+4', label: '切到扩展', group: '视图', when: canRun, run: openView('extensions') });
registerShortcut({ id: 'session.nextAttention', combo: 'alt+n', label: '打开下一个待处理', group: '会话',
  when: canRun, run: openNextAttention });
/* 起始页「变更」卡片显示的就是这一条 —— 提示从注册表读，不另写一份组合键。 */
registerShortcut({ id: 'work-changes', combo: 'primary+shift+g', label: '打开文件变更面板', group: '工作面板', when: canRun, run: () => openChangesPanel() });
registerShortcut({ id: 'work-terminal', combo: 'primary+`', label: '打开终端面板', group: '工作面板', when: canRun, run: () => openSecondaryTool('terminal') });
registerShortcut({ id: 'work-files', combo: 'primary+p', label: '打开项目文件面板', group: '工作面板', when: canRun, run: () => openSecondaryTool('files') });
/* 冲突检查放在装配末尾：注册完立刻验，重复键位在启动时就炸出来，
 * 而不是等用户按下那个键才发现有两个功能抢。
 * 随后从 `pi-gui.keybindings.v1` 恢复用户覆盖值 —— 必须在注册之后，
 * 否则加载时没有 id 可以校验。 */
assertNoConflicts();
loadShortcutOverrides();
installShortcuts({});

const commandGroups = { '视图': 'View', '全局': 'Application', '会话': 'Session', '执行': 'Run' };
const commandTitles = {
  'view.processes': 'Development processes', 'app.preferences': 'Preferences', 'app.system': 'System',
  'app.info': 'About', 'app.environment': 'Environment and dependencies', 'view.chat': 'Chat',
  'view.planner': 'Project tasks (Planner)', 'view.changes': 'File changes', 'view.extensions': 'Extensions',
  'view.browser': 'Open built-in browser', 'view.skills': 'Skills', 'view.mcp': 'MCP servers', 'view.usage': 'Usage and quota',
  'session.new': 'New conversation', 'app.help': 'Input help', 'session.fork': 'Fork from a message',
  'session.nextAttention': 'Open next attention item',
  'session.taskRecap': 'Task recap', 'session.reminders': 'Task budget and reminders',
  'session.search': 'Search sessions', 'session.stats': 'Session statistics', 'session.rename': 'Rename session',
  'session.export': 'Export session as HTML', 'run.stop': 'Stop generation', 'run.compact': 'Compact context',
  'run.compactWithInstructions': 'Compact with instructions', 'session.compactionSummaries': 'Saved compaction summaries',
  'session.restart': 'Restart session', 'run.restart': 'Restart Pi', 'app.settings': 'Project settings',
  'app.providers': 'Model providers', 'app.providerAuth': 'Model providers', 'app.diagnostics': 'Diagnostics and error reports',
  'app.logs': 'Logs and diagnostics', 'app.copy-diagnostics': 'Copy diagnostics summary', 'app.shortcuts': 'Keyboard shortcuts',
};
defineCommands([
  { id:'view.processes',title:'开发进程',group:'视图',keywords:'process dev server 服务 进程 日志',run:openProcessPanel },
  { id: 'app.preferences', slashTokens: ['settings', 'preferences'], title: '设置', group: '全局', keywords: 'settings 偏好 账户 updates 更新', run: () => settingsSurface.open() },
  { id: 'app.system', title: '系统', group: '全局', keywords: '系统 网络 代理 存储 缓存 电源 唤醒 休眠 托盘 关闭 退出 system network storage cache power tray quit', run: () => $('navSystem').click() },
  { id: 'app.info', title: '信息', group: '全局', keywords: 'about info 信息 更新 版本 重启 日志 update restart logs version pi gui', run: () => $('navInfo').click() },
  { id: 'app.environment', title: '环境与依赖', group: '全局', keywords: 'environment 环境 node npm pi git 安装 修复', run: () => openEnvironmentSettings() },
  { id: 'view.chat', title: '对话', group: '视图', keywords: 'chat 会话 首页 home', shortcutId: 'view-chat', run: goChat },
  { id: 'view.planner', title: '项目任务', group: '视图', keywords: 'planner 计划 任务与审阅 plan tasks reviews', shortcutId: 'view-planner', run: openSelectedPlanner },
  { id: 'view.changes', title: '文件变更', group: '视图', keywords: 'git diff changes 变更', shortcutId: 'view-changes', run: () => openChangesPanel() },
  { id: 'view.extensions', title: '扩展（Extensions）', group: '视图', keywords: 'extension 扩展 注册表 已安装 插件 市场', shortcutId: 'view-extensions', run: () => openScopedExtensions() },
  /* 内置浏览器：只是**右栏的一个面板**，不是第四个一级视图 —— 所以它在这里，
   * 不进左侧全局导航栏。when 为假（网页版）时压根不进列表，不灰着骗人。 */
  { id: 'view.browser', title: '打开内置浏览器', group: '视图', keywords: 'browser 浏览器 web preview localhost 预览 网页 内置', when: () => Boolean(browserPane), run: () => conversationScopeActive() ? runtimeSecondary?.openBrowser() : browserPane.open() },
  { id: 'view.skills', title: '技能（Skills）', group: '视图', keywords: 'skill skills 技能 SKILL.md', run: () => $('navSkills').click() },
  { id: 'view.mcp', title: 'MCP 服务器', group: '视图', keywords: 'mcp server 原生 市场 配置', run: () => openMcpPage() },
  { id: 'view.usage', title: '用量与额度', group: '视图', keywords: 'usage quota 用量 额度 token 上下文', run: () => {
    if (!conversationScopeActive()) return openCtxTip();
    const details = $('usageDetails');
    if (sidebar.hidden) setSidebarCollapsed(false);
    details.open = true;
    details.querySelector('summary')?.focus();
  } },
  { id: 'session.new', title: '新对话', group: '会话', keywords: 'new session 新会话', when: () => Boolean(selectedProject()) || canPrompt(), run: () => newSession() },
  { id: 'app.help', title: '输入帮助', group: '全局', keywords: 'help input slash at command 文件 补全', run: openInputHelp },
  { id: 'session.fork', title: '从消息分叉', group: '会话', keywords: 'fork branch 分叉 分支',
    when: () => transportReady() && (workspaceView() === 'runtime' ? Boolean(selectedRuntimeActionTarget()?.owner) : Boolean(S.hasProject)),
    run: () => openBranchPanel(selectedRuntimeActionTarget()) },
  { id: 'session.search', title: '搜索会话', group: '会话', keywords: 'search session 查找 历史', run: openSessionSearch },
  { id: 'session.nextAttention', title: '打开下一个待处理', group: '会话',
    keywords: 'next attention needs you 待我处理 通知', shortcutId: 'session.nextAttention', run: openNextAttention },
  { id: 'session.taskRecap', title: '任务回顾', group: '会话', keywords: 'recap checkpoint 压缩 检查点',
    when: canUseLiveSession, run: () => compactionAction('recap') },
  { id: 'session.reminders', title: '任务预算与提醒', group: '会话', keywords: 'reminder budget rate limit 限流 备用',
    when: () => taskReminders.available(reminderTarget()), run: () => openReminders() },
  { id: 'session.stats', title: '会话统计', group: '会话', keywords: 'stats 统计 token 成本', when: canUseLiveSession, run: () => openStatsPanel() },
  { id: 'session.rename', title: '重命名会话', group: '会话', keywords: 'rename 改名 标题', when: () => workspaceView() === 'runtime' || S.hasProject, run: () => renameSession() },
  { id: 'session.export', title: '导出会话为 HTML', group: '会话', keywords: 'export share 导出 分享', when: () => canUseLiveSession() && canExportSession(), run: () => exportSelectedSession() },
  { id: 'run.stop', title: '停止生成', group: '执行', keywords: 'stop abort 中断 取消',
    when: () => {
      if (!transportReady()) return false;
      if (workspaceView() !== 'runtime') return workspaceView() === 'chat' && (S.streaming || S.manualCompaction);
      const record = runtimeStore.get(sessionSelection.selected);
      return isRuntimeCompacting(record) ? !compactionStopPending(record) : record?.item.activity === 'running' && !runtimeStopPending(record);
    },
    run: () => dispatchSessionCommand('abort') },
  { id: 'run.compact', title: '压缩上下文', group: '执行', keywords: 'compact 压缩 context', when: canUseLiveSession, run: () => compactionAction('compact') },
  { id: 'run.compactWithInstructions', title: '定向压缩', group: '执行', keywords: 'compact instructions 保留', when: canUseLiveSession, run: () => compactionAction('configure') },
  { id: 'session.compactionSummaries', title: '已保存的压缩摘要', group: '会话', keywords: 'compact summaries history 原文', when: canUseLiveSession, run: () => compactionAction('summaries') },
  { id: 'session.restart', title: '重启会话', group: '会话', keywords: 'restart conversation 重启恢复', when: () => {
    const owner = selectedRuntimeActionTarget()?.owner;
    return workspaceView() === 'runtime' && Boolean(owner) && !runtimeSubmissionBlocksLifecycle(owner);
  }, run: () => restartSelectedRuntime() },
  /* Classic 的 pi 重启保留既有确认流程，不作用于 Runtime 会话。 */
  { id: 'run.restart', title: '重启 Pi', group: '执行', keywords: 'restart 重载 reload pi', when: () => workspaceView() === 'chat' && S.hasProject, run: () => restartClassicPi() },
  { id: 'app.settings', slashTokens: ['project-settings'], title: '项目设置', group: '全局', keywords: 'settings 设置 配置', when: () => hasProjectSettingsTarget(), run: () => openProjectSettings() },
  { id: 'app.providers', title: '模型供应商', group: '全局', keywords: 'provider providers 供应商 模型 key authentication OAuth login 认证 账户 account subscription 订阅', run: () => $('navProviders').click() },
  // Keep the old command ID callable without offering a duplicate search row.
  { id: 'app.providerAuth', title: '模型供应商', group: '全局', when: () => false, run: () => $('navProviders').click() },
  { id: 'app.diagnostics', title: '诊断与故障报告', group: '全局', keywords: 'diagnostics 诊断 兼容 能力 摘要 json report zip 导出', run: () => openLogSettings('export') },
  { id: 'app.logs', title: '日志与诊断', group: '全局', keywords: 'logs diagnostics 日志 诊断 错误 崩溃 故障报告 bug report', run: () => openLogSettings() },
  { id: 'app.copy-diagnostics', title: '复制诊断摘要', group: '全局', keywords: 'copy diagnostics 复制 摘要 issue', run: () => copyDiagnosticsSummary() },
  { id: 'app.shortcuts', title: '键盘快捷键', group: '全局', keywords: 'keyboard shortcut 快捷键 帮助', shortcutId: 'shortcut-help', run: () => $('navShortcutHelp').click() },
].map(command => ({ ...command,
  ...((command.group === '执行' || command.group === '会话' &&
    !['session.new', 'session.search', 'session.nextAttention'].includes(command.id)) && {
    when: (...args) => !chatAgents.inChat() && (!command.when || command.when(...args)),
  }),
  title: () => uiText(command.title, commandTitles[command.id] || command.title),
  group: () => uiText(command.group, commandGroups[command.group] || command.group) })));

/* 动态条目：已加载的会话列表（复用侧栏那一份数据，不重新拉）。
 * **只在有查询时才出现** —— 否则 Composer 行内 `/` 菜单会被十几条会话刷屏，
 * 常用动作反而要往下找。 */
setDynamicCommands((ctx = {}) => {
  const q = String(ctx.query || '').trim();
  if (!q) return [];
  return knownSessions()
    .filter((s) => !s.current)
    .slice(0, 12)
    .map((s) => ({
      id: `session.switch.${s.id}`,
      title: uiText(`切换到会话：${s.title}`, `Switch to session: ${s.title}`),
      group: uiText('会话', 'Session'),
      hint: s.archived ? uiText('已归档', 'Archived') : '',
      keywords: 'switch session 会话 切换',
      run: () => switchToSessionById(s.id),
    }));
});

/* 草稿：绑定输入监听 + 首次恢复。身份（项目/会话）变化时由 draftSync 对齐。 */
initDraft();
inlineCommandMenu = createInlineCommandMenu({
  input: el.input, injectStyles: false,
  getContext: () => classicInputContext(),
  getFileCandidates: classicFileCandidates,
  agentMentions: () => chatAgents?.mentions,
  onError: () => toast('命令执行失败，请重试。', 'error'),
});
inlineCommandMenu.attach();

/* ---------- 启动 ---------- */

/* 欢迎块自动显隐。挂在整个对话区上（subtree），这样无论消息是从哪条路径
 * 进来的 —— 实时流式、历史重建、清空重画 —— 都能跟上。 */
new MutationObserver(syncWelcome).observe(el.stream, { childList: true, subtree: true });
syncWelcome();

const projectsLoaded = loadProjects();
loadProviders();
/* 标题设置（自动生成开关 / 能力探测）。失败不阻塞启动：缓存为 null 时
 * 设置页显示默认开启，手动入口按「未验证」照常显示。 */
void loadSessionTitleSettings();
/* 设置菜单「技能」右边那个数字：发现了几条 skill。
 * 只做展示，失败就留空 —— 这个数字不该在启动路径上弹任何错。
 * 切换 Runtime 会话后徽标跟当前工作区走，不留上一份。 */
loadSkillsBadge();
document.addEventListener('pi-gui:git-scope', () => { void loadSkillsBadge(); });
let skillsBadgeOwnerKey = '';
onRuntimeChange(() => {
  const id = gitConversationScope();
  const owner = id ? runtimeStore.get(id)?.owner : null;
  const next = owner ? [id, owner.runtimeId, owner.runtimeGeneration, owner.sessionId || ''].join('|') : '';
  if (next === skillsBadgeOwnerKey) return;
  skillsBadgeOwnerKey = next;
  if (taskPage?.isCurrent()) return clearSkillsBadge();
  void loadSkillsBadge();
});

/* Git 工作区状态先拉一次，把侧栏的「文件变更 N」填上。
 * 失败也无所谓 —— 不是 Git 仓库、没装 git、还没选项目都是正常情况，
 * 面板会各自给出中性文案（见 git.js 的 renderChangesBody）。 */
loadGitStatus();
autoGrow();
/* 先按「还没选项目」摆一次，锁住输入区。
 * 真的有项目时 loadStatus 会立刻把它打开 —— 那一瞬间两块引导都是藏着的，
 * 所以不会闪出错误文案（页面里的默认态也是都藏，见 index.html 的说明）。 */
applyProjectState();
updateSendState();
renderAttachments();
renderCtxChip();
initComposerLayout();
el.input.focus();

// 先拿到 cwd 再连事件流，保证导出提示里的路径一开始就是绝对的
let startupProjectPending = true;
const startupSelectionCurrent = sessionSelection.captureIntent();
// The first Runtime registry read belongs to reconnection recovery. Prevent a
// bridge-ready callback from seeding a competing snapshot before EventSource
// recovery has established the new authority boundary.
setRuntimeTransport({ online: true, recovering: true });
loadStatus().then(() => {
  /* 草稿与状态条都依赖 cwd / hasProject / compat，等状态回来再对齐一次。 */
  draftSync();
  syncNotice();
  connect();
  void initEnvironmentSetup();
});

// A failed or superseded snapshot is not proof the previous draft vanished.
// The first current success (including SSE retry) may restore it exactly once.
async function restoreStartupProject(epoch) {
  await projectsLoaded;
  if (!startupProjectPending || epoch !== runtimeRecoveryEpoch) return;
  startupProjectPending = false;
  if (startupSelectionCurrent() && !sessionSelection.selected && !startedOrdinarySelection) {
    let restored = null;
    try { restored = runtimeStore.get(localStorage.getItem(sessionSelectionKey)); } catch { /* preference only */ }
    if (restored?.item.kind === 'project' && registeredProject(restored.item.workspace.cwd)) {
      if (!sessionSelection.select(restored.item.conversationId)) return;
    } else {
      let draftProject = null;
      try { draftProject = rememberedProjectDraft(localStorage, registeredProjects()); } catch { /* optional storage */ }
      if (draftProject) {
        // Reopen only the project draft. Never pick a different conversation
        // or activate/restart Classic to restore a Runtime selection.
        if (!await sessionSelection.openDraft(draftProject, false)) return;
      } else {
        const project = registeredProject(S.cwd);
        if (project && ['ready', 'starting'].includes(S.bridgeState) && !await openProjectConversation(project)) return;
      }
    }
    if (startedOrdinarySelection || rightPane?.isOpen()) return;
    const id = gitConversationScope();
    if (id ? workspaceView() === 'runtime' && sessionSelection.selected === id : S.hasProject) restoreOrdinaryPanel();
  }
}

/* 版本检查：启动后**延迟**跑一次，不阻塞启动、不在启动瞬间请求
 * （那时 pi 桥接正在拉起，任何并发都只会互相干扰）。
 * 失败与无更新都完全静默，只有真的发现新版才给一次轻提示 ——
 * 不弹 Modal、不重复打扰。详见 public/update.js。 */
const sidebarNotifications = initSidebarNotifications({
  selected: () => workspaceView() === 'runtime' ? sessionSelection.selected : null,
  fallbackState: runtimeFallback.noticeState,
  reminders: taskReminders,
});
initUpdateAuto();

/* Pi 运行时（外部程序 pi）的版本检查：同样延迟、同样静默、同样只检查。
 * **它只是检查** —— 真正的更新必须由用户在诊断面板里点、并再确认一次，
 * 见 public/pi-update.js 的文件头。 */
initPiUpdateAuto();
