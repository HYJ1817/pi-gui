import { fetchRuntimeSessions, runtimeSessionAction } from './api.js';
import { getRuntimeTransport, runtimeStore as store, observeRuntimeFrame, onRuntimeChange, seedRuntimeSnapshot, respondToRuntimeApproval,
  beginRuntimeSubmission, runtimeSubmissionPending, onRuntimeSubmissionChange, runtimeStopPending, stopRuntimeTurn } from './runtime-state.js';
import { restartRuntimeSession } from './runtime-restart.js';
import { launchRuntimeSession, resourceText, runtimeActionNotice, runtimeClosePrompt, runRuntimeLifecycleAction, runtimeLifecyclePending,
  compactionStopPending, runtimeCompactionStatus, stopRuntimeCompaction } from './runtime-resources.js';
import { isRuntimeCompacting } from './runtime-store.js';
import { createRuntimeDraftCoordinator, textDraftKey, onRuntimeTextChange, editRuntimeText, writeRuntimeText,
  clearRuntimeDraft, restoreRuntimeDraft, saveRuntimeDraft, captureRuntimeTextDraft, textDraftPromoted,
  DRAFT_MAX_CHARS, reconcileFirstSend, showRecoveryNotice, runtimePromptId, watchSubmittedPrompt } from './runtime-draft.js';
import { createTurnReceipt } from './turn-receipt.js';
import { isMemoryOnlyDraft } from './draft.js';
import { el } from './state.js';
import { openModal, confirmModal } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { onUiLanguageChange, uiText } from './ui-language.js';
import { approvalResponseCommand } from './approval-model.js';
import { approvalChoice, appendChoiceDetails } from './ui/approval-choice.js';

const same = (a, b) => a && b && Object.keys(a).every(k => a[k] === b[k]);
const approvalIdentity = (owner, approval) => JSON.stringify([
  owner?.backendInstance, owner?.conversationId, owner?.runtimeId,
  owner?.runtimeGeneration, owner?.sessionId, approval?.id, approval?.method,
]);
const node = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (text, action) => { const e = node('button', 'btn', text); e.type = 'button'; e.onclick = action; return e; };
const sessionNoticePairs = [
  ['此会话已有任务正在执行，草稿已保留；可以切到其它会话继续。', 'This session already has a task running. The draft was kept, so you can switch to another session.'],
  ['工具写入协调未能就绪，输入已保留；请等待任务结束后，手动重启受影响会话再试。', 'Tool-write coordination is unavailable. The input was kept. Wait for the task to finish, then restart the affected session and try again.'],
  ['清理未完成。请等待清理完成后再试。', 'Cleanup is still in progress. Wait for it to finish, then try again.'],
  ['操作未完成', 'Operation was not completed'],
];
const sessionNoticeText = value => {
  const pair = sessionNoticePairs.find(([chinese, english]) => value === chinese || value === english);
  return pair ? uiText(pair[0], pair[1]) : value;
};
const labelFor = value => ({
  dormant: uiText('已关闭', 'Closed'),
  starting: uiText('启动中', 'Starting'),
  ready: uiText('就绪', 'Ready'),
  error: uiText('错误', 'Error'),
  disposing: uiText('清理中', 'Cleaning up'),
  idle: uiText('空闲', 'Idle'),
  running: uiText('运行中', 'Running'),
  stopping: uiText('正在停止', 'Stopping'),
}[value] || value);
const outcomeLabel = value => ({
  completed: uiText('已完成', 'Completed'),
  failed: uiText('失败', 'Failed'),
  interrupted: uiText('已中断', 'Interrupted'),
  unknown: uiText('已结束', 'Ended'),
}[value] || value);
const outcomeOf = item => ['completed', 'failed', 'interrupted', 'unknown'].includes(item?.outcome?.kind)
  ? item.outcome.kind : null;
let pane, render = null;
let focusView = null, openBoundBrowser = null;
/* P32.4：帧到达时统一由 runtime-state.js 广播；本模块只订阅自己的重画。 */
onRuntimeChange(() => render?.());
onUiLanguageChange(() => render?.());
export function observeRuntimeEvent(frame) { observeRuntimeFrame(frame); }
export function configureRuntimeSessions(options) {
  pane = options.pane;
  focusView = options.focusView || null; openBoundBrowser = options.openBrowser || null;
}

// A narrow phase-3 control surface. It never changes the legacy renderer's S or
// guesses a target from the selected project. Every request captures its owner.
export function openRuntimeSessions(project, workspace = null, options = {}) {
  let alive = true, request = 0, busy = false, keepBrowser = false, approvalKey = '', forceApprovalRebuild = false, renderedId = null, transportNotice = false;
  let selected = null, intent = 0, renderedDraft = null, offDraft = () => {}, offSubmission = () => {};
  let selection = new AbortController();
  function nextIntent() {
    selection.abort();
    selection = new AbortController();
    return ++intent;
  }
  let processView = null;
  let draftStatus = () => {};
  const drafts = createRuntimeDraftCoordinator({ onStatus: () => draftStatus() });
  const flush = () => drafts.flush();
  const approvalDrafts = new WeakMap();
  let offLanguage = () => {};
  const transportReady = epoch => {
    const transport = getRuntimeTransport();
    return transport.online && !transport.recovering && (epoch == null || transport.epoch === epoch);
  };
  /* 从侧栏聚合结果进入时，预选最近变化的那条；只是选中，不发送 focus，
   * 不切换中央会话 —— 换不换由用户在列表里点。只应用一次：用户改选后，
   * 后续 refresh 不得把他拽回预选项。 */
  const initialSelected = typeof options?.selectedId === 'string' ? options.selectedId : null;
  const selectable = () => store.values().filter(record => record.item.kind !== 'subagent');
  const workspaceMatches = item => Boolean(workspace.id && workspace.epoch) && item?.workspace?.workspaceId === workspace.id
    && item.workspace.workspaceEpoch === workspace.epoch
    && (!workspace.repoId || item.workspace.repoId === workspace.repoId)
    && (!workspace.projectId || item.workspace.projectId === workspace.projectId);
  openModal((card, close) => {
    card.classList.add('wide', 'runtime-dialog'); card.setAttribute('aria-label', '独立会话');
    const head = node('div', 'wt-head'); const headClose=button(uiText('关闭', 'Close'), close); headClose.classList.add('ghost'); head.append(node('h3', '', uiText('独立会话', 'Isolated sessions')), headClose); card.append(head);
    card.setAttribute('aria-label', uiText('独立会话', 'Isolated sessions'));
    const description = node('p', 'modal-desc');
    const describeWorkspace = () => uiText('每个会话独占工作区。关闭会话会停止其 Browser 和开发进程；记录保留。', 'Each session has its own workspace. Closing a session stops its Browser and development processes. Its record is kept.');
    description.textContent = describeWorkspace(); card.append(description);
    const resources = node('p', 'runtime-resource-count'); resources.setAttribute('role', 'status'); card.append(resources);
    const notice = node('p', 'wt-notice'); notice.setAttribute('role', 'status'); card.append(notice);
    const layout = node('div', 'runtime-layout'), list = node('div', 'runtime-list'), body = node('div', 'runtime-body'); layout.append(list, body); card.append(layout);
    const controls = node('div', 'runtime-controls'), title = node('div', 'wt-name'), state = node('div', 'modal-desc'); body.append(title, state, controls);
    const output = node('pre', 'runtime-output'); output.tabIndex = 0; output.setAttribute('aria-label', uiText('当前独立会话输出', 'Current isolated session output')); body.append(output);
    const tools = node('div', 'modal-desc'), approvals = node('div', 'runtime-approvals'); body.append(tools, approvals);
    const input = node('textarea'); input.rows = 3; input.maxLength = 256 * 1024; input.setAttribute('aria-label', uiText('给当前独立会话的任务', 'Task for the current isolated session')); body.append(input);
    const draftNote = node('p', 'rtc-draft-notice');
    draftNote.setAttribute('role', 'status');
    body.append(draftNote);
    draftStatus = () => {
      const r = store.get(selected);
      draftNote.textContent = input.value.length > DRAFT_MAX_CHARS
          ? uiText('草稿超过本地恢复上限，请复制保存完整文本。', 'Draft exceeds the restore limit. Copy it before leaving.')
          : input.value && isMemoryOnlyDraft(textDraftKey(r), input.value)
            ? uiText('草稿仅保存在内存中，请在刷新前复制。', 'Draft is only in memory. Copy it before refreshing.')
            : runtimeSubmissionPending(selected)
              ? uiText('正在确认消息发送，草稿仍可编辑。', 'Confirming the send. You can keep editing the draft.') : '';
      draftNote.hidden = !draftNote.textContent;
    };
    input.oninput = () => {
      const r = store.get(selected);
      if (!alive || !r || renderedId !== selected || input.readOnly) return;
      editRuntimeText(r, input.value, drafts);
      draftStatus();
    };
    offDraft = onRuntimeTextChange((record, source) => {
      if (source === drafts || store.get(selected) !== record) return;
      drafts.cancel();
      input.value = record.draft;
      draftStatus();
    });
    window.addEventListener('beforeunload', flush);
    const captureDraft = record => captureRuntimeTextDraft(record, store.backendEpoch());
    const ownsProjectKey = (record, key) => !store.values().some(other => other !== record && textDraftKey(other) === key);
    function migratePromotedDraft(record, previous, latest) {
      if (!textDraftPromoted(previous, latest)) return false;
      const exclusive = ownsProjectKey(record, previous.key);
      // A timer from before promotion must not recreate the old draft.
      // Compare its record, not just the old key a sibling may now be using.
      drafts.cancelFor(previous.key, record);
      if (!record.draft?.trim()) return !restoreRuntimeDraft(latest.key);
      const saved = saveRuntimeDraft(latest.key, record.draft);
      if (saved.status !== 'saved') return false;
      if (exclusive) clearRuntimeDraft(previous.key, record.draft);
      return true;
    }
    const send = button(uiText('发送', 'Send'), async () => {
      const transport = getRuntimeTransport();
      const r = store.get(selected), text = input.value.trim();
      if (!transport.online || transport.recovering || !r?.owner || r.item.draftUnavailable || !text || busy || r.item.activity !== 'idle' || isRuntimeCompacting(r)) return;
      const owner = { ...r.owner }, id = selected;
      const draft = input.value, draftRevision = r.draftRevision;
      const captured = captureDraft(r), lease = beginRuntimeSubmission(id);
      if (!lease) return;
      let finishBackup;
      try {
        flush();
        const command = { type: 'prompt', id: runtimePromptId(), message: text };
        const local = text === '/gui-capture disable';
        lease.promptId = command.id;
        if (!local) {
          lease.receipt = createTurnReceipt(command, lease.current);
          finishBackup = watchSubmittedPrompt(r, draft, lease, () => {
            toast(uiText('发送原文未保存。', 'Original input not saved.'), 'warn', { important: true });
          });
        }
        const result = await action({ action: 'command', owner, command }, null, lease);
        const disposition = result?.ok ? (local ? 'handled' : await lease.receipt.result) : result?.network ? lease.receipt?.status : 'unknown';
        const current = store.get(id);
        const latest = captureDraft(current);
        if (!lease.current() || !transportReady(transport.epoch) || !same(current?.owner, owner) || !same(owner, current.owner)) return;
        const accepted = ['started', 'handled', 'queued'].includes(disposition);
        if (!accepted && alive && selected === id && (result?.ok || result?.network)) {
          notice.textContent = uiText('发送未获确认，草稿已保留。', 'Send unconfirmed. Draft kept.');
        }
        if (finishBackup?.(disposition) === false && alive && selected === id) {
          notice.textContent = uiText('发送原文未保存。', 'Original input not saved.');
        }
        const promoted = textDraftPromoted(captured, latest), sameKey = latest.key === captured.key;
        if (!promoted && !sameKey) return;
        const oldKeyOwned = !captured.project || ownsProjectKey(current, captured.key);
        // A consumed project draft can disappear or gain a native storage key
        // before HTTP settles. Do not clear newer edits (even identical text
        // typed again), an unconfirmed request, or a sibling's project draft.
        if (accepted && current.draftRevision === draftRevision && current.draft === draft) {
          drafts.cancelFor(captured.key, current);
          if (promoted) drafts.cancelFor(latest.key, current);
          writeRuntimeText(current, '', drafts);
          if (oldKeyOwned) clearRuntimeDraft(captured.key, draft);
          if (promoted) clearRuntimeDraft(latest.key, draft);
          if (alive && selected === id && input.value === draft) { input.value = ''; draftStatus(); }
        } else if (promoted && migratePromotedDraft(current, captured, latest) && oldKeyOwned) {
          clearRuntimeDraft(captured.key, draft);
        }
      } finally { finishBackup?.(); lease.receipt?.cancel(); lease.release(); }
    }); send.classList.add('primary'); controls.append(send);
    const stop = button(uiText('停止', 'Stop'), () => {
      const record = store.get(selected);
      if (isRuntimeCompacting(record)) return stopRuntimeCompaction(record);
      return stopRuntimeTurn(record, runtimeSessionAction).then(result => {
        if (result && alive && store.get(selected) === record) notice.textContent = runtimeActionNotice(result) || '';
      });
    });
    stop.classList.add('ghost'); controls.append(stop);
    const restart = button(uiText('重启', 'Restart'), () => owned('restart')); restart.classList.add('ghost'); controls.append(restart);
    const end = button(uiText('关闭会话', 'Close session'), () => owned('close')); end.classList.add('ghost'); controls.append(end);
    const browse = button('Browser', async () => {
      const r = store.get(selected); if (!r?.owner || !pane || !openBoundBrowser || !window.piGuiDesktop?.runtimeBrowser) return;
      const transport = getRuntimeTransport(); if (!transportReady(transport.epoch)) return;
      const token = nextIntent(), owner = { ...r.owner }, result = await runtimeSessionAction({ action: 'focus', owner });
      if (!alive || token !== intent || !transportReady(transport.epoch) || !result.ok || !same(store.get(selected)?.owner, owner)) return;
      focusView?.(owner.conversationId);
      keepBrowser = true; close(); await openBoundBrowser();
    }); browse.hidden = !window.piGuiDesktop?.runtimeBrowser; browse.classList.add('ghost'); controls.append(browse);
    const processes = button(uiText('开发进程', 'Development processes'), () => showProcesses()); processes.classList.add('ghost'); controls.append(processes);
    const processBox = node('div', 'runtime-processes'); body.append(processBox);
    let start = null;
    if (workspace) { start=button(uiText('启动此工作区', 'Start this workspace'), () => launch({ action: 'start', args: { id: workspace.id, epoch: workspace.epoch } })); start.classList.add('primary'); head.insertBefore(start, head.lastChild); }

    const updateLanguage = () => {
      description.textContent = describeWorkspace();
      card.setAttribute('aria-label', uiText('独立会话', 'Isolated sessions'));
      head.firstElementChild.textContent = uiText('独立会话', 'Isolated sessions');
      headClose.textContent = uiText('关闭', 'Close');
      send.textContent = uiText('发送', 'Send');
      stop.textContent = uiText('停止', 'Stop');
      restart.textContent = uiText('重启', 'Restart');
      end.textContent = uiText('关闭会话', 'Close session');
      processes.textContent = uiText('开发进程', 'Development processes');
      if (start) start.textContent = uiText('启动此工作区', 'Start this workspace');
      input.setAttribute('aria-label', uiText('给当前独立会话的任务', 'Task for the current isolated session'));
      output.setAttribute('aria-label', uiText('当前独立会话输出', 'Current isolated session output'));
      approvalKey = ''; forceApprovalRebuild = true;
      draw();
    };
    offLanguage = onUiLanguageChange(updateLanguage);

    let pendingRegistryEpoch = null;
    function selectFromRegistry() {
      pendingRegistryEpoch = null;
      if (intent || store.get(selected)) return;
      const choices = selectable();
      const match = workspace ? choices.find(r => workspaceMatches(r.item))
        : initialSelected ? choices.find(r => r.item.conversationId === initialSelected) : choices[0];
      selected = match?.item.conversationId || null;
    }
    async function refresh({ preserveNotice = false } = {}) {
      const n = ++request, transport = getRuntimeTransport();
      pendingRegistryEpoch = transport.epoch;
      // Recovery owns the registry until it finishes. The shared Store
      // broadcasts the accepted snapshot and the transport transition.
      if (transport.recovering) { draw(); return; }
      const snapshot = await fetchRuntimeSessions({ signal: AbortSignal.timeout(10000) });
      if (!alive || n !== request || transport.epoch !== getRuntimeTransport().epoch) return;
      pendingRegistryEpoch = null;
      if (!snapshot.ok) {
        if (!preserveNotice) notice.textContent = snapshot.error || uiText('无法读取会话', 'Unable to read sessions');
        return;
      }
      if (!seedRuntimeSnapshot(snapshot)) return;
      selectFromRegistry();
      draw();
    }
    async function action(payload, after, submission = null) {
      const transport = getRuntimeTransport();
      const approval = payload.command?.type === 'extension_ui_response';
      if (!transport.online || transport.recovering || (busy && !approval) || !alive || (submission && !submission.current())) return;
      if (!submission && !approval) busy = true;
      draw();
      try { const result = await (['start', 'resume'].includes(payload.action) ? launchRuntimeSession(payload) : runtimeSessionAction(payload, submission ? { signal: AbortSignal.timeout(30000) } : undefined)); if (!alive) return result;
        if (!transportReady(transport.epoch)) return result;
        const owner = store.get(payload.owner?.conversationId)?.owner;
        const staleApproval = payload.command?.type === 'extension_ui_response'
          && (!same(owner, payload.owner) || !same(payload.owner, owner));
        if (!staleApproval && (!submission || (submission.current() && selected === payload.owner.conversationId))) {
          notice.textContent = result.cancelled || submission && result.network ? '' : runtimeActionNotice(result, payload.action) || (result.ok === false ? `${result.error || uiText('操作未完成', 'Operation was not completed')}${result.code ? ' (' + result.code + ')' : ''}` : '');
          after?.(result);
        }
        await refresh(); return staleApproval ? null : result;
      } finally { if (!submission && !approval) busy = false; if (alive) draw(); }
    }
    async function launch(payload) {
      const token = nextIntent();
      await action(payload, r => {
        if (r.ok && token === intent) { flush(); selected = r.conversationId; }
      });
    }
    async function owned(name, extra = {}) {
      const id = selected, r = store.get(id);
      if (!r?.owner) return;
      const owner = { ...r.owner };
      if (name === 'restart') {
        if (busy || runtimeLifecyclePending(id) || runtimeSubmissionPending(id)) return;
        const token = intent, epoch = getRuntimeTransport().epoch;
        const current = () => alive && id === selected && token === intent && transportReady(epoch);
        notice.textContent = '';
        busy = true; draw();
        return runRuntimeLifecycleAction(id, async () => {
          try {
            const result = await restartRuntimeSession(owner, current, selection.signal);
            if (!current() || result.cancelled) return result;
            notice.textContent = result.ok ? '' : result.error || uiText('会话重启未获确认。', 'Session restart was not confirmed.');
            if (!result.checkedOnly) await refresh({ preserveNotice: !result.ok });
            return result;
          } finally {
            busy = false;
            if (alive) draw();
            if (current() && el.confirmLayer.hidden && document.activeElement === document.body) restart.focus();
          }
        });
      }
      if (name === 'close') {
        if (!el.confirmLayer.hidden || !await confirmModal(runtimeClosePrompt(r))) return;
        const latest = store.get(id)?.owner;
        if (!alive || selected !== id || !same(owner, latest) || !same(latest, owner) || runtimeSubmissionPending(id)) return;
      }
      await action({ action: name, owner, ...extra });
    }
    async function choose(id) {
      const token = nextIntent();
      if (selected !== id) notice.textContent = '';
      flush(); selected = id; processView = null; processBox.replaceChildren(); draw(); const r = store.get(id); if (!r?.owner) return;
      const transport = getRuntimeTransport(); if (!transportReady(transport.epoch)) return;
      const owner = { ...r.owner }; const focused = await runtimeSessionAction({ action: 'focus', owner });
      if (!alive || token !== intent || selected !== id || !transportReady(transport.epoch) || !same(store.get(id)?.owner, owner)) return;
      if (!focused.ok) { notice.textContent = focused.error; return; }
      focusView?.(id);
      if (!owner.sessionId || r.text && (!r.truncated || r.item.activity !== 'idle')) return;
      const cursor = r.cursor, result = await runtimeSessionAction({ action: 'read', owner, command: { type: 'get_messages' } });
      if (alive && token === intent && selected === id && transportReady(transport.epoch) && result.ok && store.history(id, result.data?.messages, owner, cursor)) draw();
    }
    async function showProcesses() {
      const r = store.get(selected); if (!r?.owner) return;
      const transport = getRuntimeTransport(); if (!transportReady(transport.epoch)) return;
      const owner = { ...r.owner }, id = selected;
      const view = processView = { owner, epoch: transport.epoch };
      processBox.replaceChildren();
      const current = () => alive && view === processView && id === selected && transportReady(view.epoch)
        && same(store.get(id)?.owner, owner) && same(owner, store.get(id)?.owner);
      const result = await runtimeSessionAction({ action: 'process', owner, args: { action: 'status' } });
      if (!current()) return;
      if (!result.ok) { notice.textContent = result.error; return; }
      if (!result.available) { processBox.append(node('p', 'modal-desc', uiText('此 Pi 版本的 Process 扩展不可用。', 'The Process extension is unavailable in this Pi version.'))); return; }
      processBox.append(button(result.enabled ? uiText('禁用 Process', 'Disable Process') : uiText('允许此会话的 Process', 'Allow Process for this session'), async () => {
        if (!current()) return;
        await action({ action: 'process', owner, args: { action: 'permission', generation: result.generation, enabled: !result.enabled } });
        if (current()) await showProcesses();
      }));
      for (const p of result.processes || []) {
        const row = node('div', 'wt-row'); row.append(node('span', '', `${p.name || p.command || '开发进程'} · ${p.state}`));
        for (const [label, command] of [[uiText('日志', 'Logs'), 'logs'], [uiText('停止', 'Stop'), 'stop'], [uiText('重启', 'Restart'), 'restart']]) {
          const rowBtn = button(label, async () => {
            if (!current()) return;
            const next = await runtimeSessionAction({ action: 'process', owner, args: { action: command, generation: result.generation, id: p.id, revision: p.revision, ...(command === 'logs' ? { cursor: 0 } : {}) } });
            if (!current()) return;
            if (!next.ok) { notice.textContent = next.error || next.code; return; }
            if (command === 'logs') { processBox.querySelector('pre')?.remove(); const log = node('pre', 'runtime-output', (next.lines || []).map(l => l.text || '').join('\n')); processBox.append(log); } else await showProcesses();
          });
          rowBtn.classList.add('ghost');
          row.append(rowBtn);
        }
        processBox.append(row);
      }
    }
    function draw() {
      if (pendingRegistryEpoch !== null && pendingRegistryEpoch !== getRuntimeTransport().epoch && transportReady()) selectFromRegistry();
      resources.textContent = resourceText();
      notice.textContent = sessionNoticeText(notice.textContent);
      const focused = document.activeElement, focusId = focused?.dataset.conversationId;
      list.replaceChildren();
      for (const r of selectable()) {
        const compacting = isRuntimeCompacting(r);
        const kind = compacting ? null : outcomeOf(r.item);
        const runtimeState = compacting ? uiText('压缩中', 'Compacting') : labelFor(r.item.lifecycle !== 'ready' ? r.item.lifecycle : r.item.activity);
        const b = button(`${r.item.workspace.branch || uiText('工作区', 'Workspace')} · ${kind ? outcomeLabel(kind) : runtimeState}${r.item.attention ? uiText(' · 未读', ' · Unread') : ''}`, () => choose(r.item.conversationId)); b.classList.add('ghost');
        b.dataset.conversationId = r.item.conversationId; b.setAttribute('aria-pressed', String(selected === r.item.conversationId));
        if (kind) b.dataset.outcome = kind;
        list.append(b);
      }
      if (focusId) list.querySelector(`[data-conversation-id="${focusId}"]`)?.focus();
      const r = store.get(selected); body.hidden = !r;
      if (processView && (!transportReady(processView.epoch) || !same(processView.owner, r?.owner) || !same(r?.owner, processView.owner))) {
        processView = null; processBox.replaceChildren();
      }
      const transportBlocked = !transportReady();
      if (start) start.disabled = transportBlocked || busy;
      const empty = uiText('从工作区菜单启动独立会话。', 'Start an isolated session from the workspace menu.');
      if (!r) { notice.textContent ||= empty; return; }
      if (notice.textContent === empty) notice.textContent = '';
      const transport = getRuntimeTransport();

      const kind = outcomeOf(r.item);
      title.textContent = r.item.workspace.branch || uiText('独立会话', 'Isolated session');
      state.textContent = `${labelFor(r.item.lifecycle)} · ${labelFor(r.item.activity)}${kind ? ' · ' + outcomeLabel(kind) : ''}`
        + `${r.item.error === 'generation_failed' && kind !== 'interrupted' ? uiText(' · 生成失败，请重试或检查模型', ' · Generation failed. Try again or check the model.') : r.item.error && kind !== 'interrupted' ? uiText(' · 运行异常', ' · Runtime error') : ''}`;
      if (r.item.error === 'cleanup_pending') state.textContent = uiText('清理未完成', 'Cleanup incomplete');
      const compacting = isRuntimeCompacting(r);
      if (compacting && r.item.lifecycle === 'ready') state.textContent = runtimeCompactionStatus(r);
      if (r.approvalInvalidated) state.textContent += uiText(' · 上次运行的待审批请求已失效', ' · Previous pending approvals expired');
      output.textContent = r.text || uiText('等待任务', 'Waiting for a task'); tools.textContent = r.tools.map(t => `${t.name} · ${t.state}`).join(' / ');
      if (!runtimeSubmissionPending(selected)) {
        if (renderedId !== selected && r.item.kind === 'project') reconcileFirstSend(r);
        showRecoveryNotice(r);
      }
      const latestDraft = captureDraft(r);
      if (renderedId === selected && renderedDraft) migratePromotedDraft(r, renderedDraft, latestDraft);
      if (renderedId !== selected && !r.draft && !r.draftRevision) r.draft = restoreRuntimeDraft(latestDraft.key);
      renderedDraft = latestDraft;
      if (input.value !== r.draft) input.value = r.draft;
      renderedId = selected;
      input.readOnly = Boolean(r.item.draftUnavailable);
      draftStatus();
      send.disabled = transportBlocked || busy || runtimeSubmissionPending(selected) || input.readOnly || r.item.lifecycle !== 'ready' || r.item.activity !== 'idle' || compacting;
      stop.disabled = transportBlocked || busy || !r.owner || (compacting ? compactionStopPending(r) : r.item.activity !== 'running' || runtimeStopPending(r));
      if (transportBlocked) {
        transportNotice = true;
        notice.textContent = transport.failed
          ? uiText('执行状态未知，重新核对后可停止任务。', 'Task status unknown. Check again before stopping.')
          : transport.recovering
          ? uiText('正在重连并同步会话，执行状态未知。', 'Reconnecting and syncing sessions. Execution status is unknown.')
          : uiText('与后端断开，正在重连，执行状态未知。', 'Disconnected from the backend. Reconnecting. Execution status is unknown.');
      } else if (transportNotice) {
        transportNotice = false;
        notice.textContent = '';
      }
      processes.disabled = browse.disabled = busy || !r.owner || transportBlocked;
      restart.disabled = end.disabled = processes.disabled || runtimeSubmissionPending(selected);
      const existingResume = controls.querySelector('[data-resume]');
      if (existingResume) existingResume.disabled = transportBlocked || busy;
      processBox.querySelectorAll('button,textarea').forEach(control => { control.disabled = transportBlocked || busy; });
      if (!r.owner && !existingResume) { const resume = button(uiText('恢复会话', 'Resume session'), () => launch({ action: 'resume', conversationId: selected })); resume.dataset.resume = 'true'; resume.disabled = transportBlocked || busy; resume.classList.add('primary'); controls.append(resume); }
      if (r.owner) controls.querySelector('[data-resume]')?.remove();
      const nextApprovalKey = JSON.stringify([selected, r.owner, r.approvals, transportBlocked]);
      if (nextApprovalKey === approvalKey) return;
      /* Rebuilding for a language change must keep an unfinished input tied to
       * its owner and request. A and B may reuse the same Pi request id. */
      const priorValues = forceApprovalRebuild
        ? new Map([...approvals.children].map(row => {
          const field = row.querySelector('textarea');
          return [approvalIdentity(row._runtimeOwner, row._runtimeApproval), field?.value];
        }))
        : null;
      const priorRows = forceApprovalRebuild ? new Map() : new Map([...approvals.children].map(row => [row._runtimeApproval, row]));
      forceApprovalRebuild = false;
      approvalKey = nextApprovalKey; approvals.replaceChildren();
      for (const a of r.approvals) {
        const priorRow = priorRows.get(a);
        if (priorRow && same(r.owner, priorRow._runtimeOwner) && same(priorRow._runtimeOwner, r.owner)) {
          priorRow.querySelectorAll('button,textarea').forEach(control => { control.disabled = a.submitting === true || transportBlocked && control.tagName === 'BUTTON'; });
          approvals.append(priorRow); continue;
        }
        const approvalOwner = { ...r.owner }, approvalConversation = selected;
        const choice = approvalChoice(a);
        const row = node('div', 'runtime-approval'); row.append(node('p', '', choice?.title || a.title));
        const actions = node('div', 'rtc-approval-actions');
        appendChoiceDetails(row, choice);
        if (a.message) row.append(node('p', '', a.message));
        row._runtimeApproval = a;
        row._runtimeOwner = approvalOwner;
        if (!choice || choice.note) row.append(node('p', 'rtc-approval-note', choice ? choice.note : a.method === 'select' ? uiText(
          '请核对选项的适用范围。取消会拒绝本次请求。', 'Check the scope of your choice. Cancel rejects this request.',
        ) : uiText(
          '一次性决定；取消会拒绝本次请求。',
          'One-time decision. Cancel rejects this request.',
        )));
        const respond = response => {
          if (!same(store.get(approvalConversation)?.owner, approvalOwner)) return;
          row.querySelectorAll('button,textarea').forEach(control => { control.disabled = true; });
          return respondToRuntimeApproval(approvalOwner, a, () => action({ action: 'command', owner: approvalOwner, command: approvalResponseCommand(a, response) }));
        };
        if (a.method === 'confirm') { const yes=button(uiText('允许一次', 'Allow once'), () => respond({ confirmed: true })); yes.classList.add('primary'); actions.append(yes, button(uiText('拒绝', 'Reject'), () => respond({ confirmed: false }))); }
        else if (a.method === 'select') for (const [index, value] of a.options.entries()) {
          const label = choice?.labels[index] || a.optionLabels?.[index] || value;
          const b = button(label, () => respond({ value }));
          if (choice && index === choice.primaryIndex) b.classList.add('primary');
          actions.append(b);
        }
        else {
          const value = node('textarea'); value.setAttribute('aria-label', a.title || uiText('审批输入', 'Approval input'));
          const priorDraft = approvalDrafts.get(a);
          if (priorDraft && same(priorDraft.owner, approvalOwner) && same(approvalOwner, priorDraft.owner)) value.value = priorDraft.value;
          value.addEventListener('input', () => approvalDrafts.set(a, { owner: approvalOwner, value: value.value }));
          const submit=button(uiText('提交', 'Submit'), () => respond({ value: value.value })); submit.classList.add('primary'); row.append(value); actions.append(submit);
        }
        const cancel=button(uiText('取消', 'Cancel'), () => respond({ cancelled: true })); cancel.classList.add('ghost'); actions.append(cancel); row.append(actions);
        row.querySelectorAll('button,textarea').forEach(control => { control.disabled = a.submitting === true || transportBlocked && control.tagName === 'BUTTON'; }); approvals.append(row);
      }
    }
    render = draw;
    offSubmission = onRuntimeSubmissionChange(target => {
      if (!alive || selected !== target) return;
      if (runtimeSubmissionPending(target)) flush();
      draw();
    });
    void refresh();
  }, () => {
    window.removeEventListener('beforeunload', flush);
    offSubmission(); offDraft(); flush();
    offLanguage(); offLanguage = () => {}; alive = false; request++; render = null;
    selection.abort();
    // 中央视图接管 focus 后，关 modal 只关闭覆盖层；不能把仍可见的会话 blur。
    const owner = store.get(selected)?.owner; if (!focusView && !keepBrowser && owner && transportReady()) void runtimeSessionAction({ action: 'blur', owner });
  });
}
