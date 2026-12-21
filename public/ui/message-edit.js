/* 历史用户消息的就地编辑器。
 *
 * 只负责 DOM、键盘、IME 与一次提交的忙/错状态；历史定位、事务、身份校验
 * 全部由调用方注入的 `preflight` / `resend` 完成。这样 Classic 与 Runtime
 * 共用同一套编辑器，而两边各自保留自己的 owner / conversationId 语义。
 *
 * 关键约束：
 *   - 原消息位置就地展开，不跳到底部输入区，也不弹页面级对话框；
 *   - 首次预检锁定的 nativeSessionId / entryId / parentId / leafId 就是本次
 *     事务的目标；提交时只核对，绝不用新的 userIndex 投影替换目标；
 *   - Escape / 取消恢复原消息；组合输入期间不响应 Escape；
 *   - 空白消息不提交；提交中按钮禁用，双击不会发第二次；
 *   - 失败保留用户已经输入的全部文本，只有成功才关闭；
 *   - 结果未知时保留 requestId，提供“重新同步会话状态”入口，不盲目重试；
 *   - 只有 preflight 确认后续历史含工具/文件操作时才显示“不会自动撤销”警告。
 */
let active = null;
let editorSeq = 0;
import { toast } from './toast.js';

const TEMPORARY_BUSY = new Set(['runtime_busy', 'session_streaming', 'session_compacting', 'session_queued', 'session_busy', 'stop_in_progress']);

const ERROR_TEXT = {
  session_streaming: '当前会话正在生成，完成后再试。',
  session_compacting: '当前会话正在压缩历史，完成后再试。',
  session_queued: '当前会话还有排队中的消息，完成后再试。',
  session_busy: '当前会话正在处理，完成后再试。',
  runtime_busy: '当前会话正在生成或等待审批，完成后再试。',
  edit_in_progress: '这个会话已经有一个编辑事务在进行中，请稍候。',
  stop_in_progress: '正在停止当前生成，完成后再试。',
  stale_runtime: '会话已经切换或重启，请关闭编辑器后重新操作。',
  runtime_not_ready: '当前会话正在恢复或尚未就绪，请稍候重试。',
  stale_session: '会话已经切换，请刷新后重新操作。',
  stale_history: '会话历史已经变化，请关闭编辑器后重新打开这条消息。',
  history_diverged: '会话历史已变化，旧执行通道已隔离；请重新打开会话核对历史。',
  cleanup_pending: '旧执行通道清理失败，发送仍被保护；点击“重新同步会话状态”可安全重试。',
  missing_target_identity: '无法确认要编辑的原始消息，请关闭编辑器后重新打开。',
  unknown_user_message: '这条消息已不在当前对话路径上，请刷新后重试。',
  history_unparsable: '无法解析当前会话历史，未发送。',
  navigate_unavailable: '当前 Pi 版本不支持在原会话内移动历史，未发送。',
  navigate_failed: '无法移动会话历史，未发送。',
  navigate_unverified: '历史移动结果未能确认，已尝试恢复原对话。',
  restore_unconfirmed: '无法确认已经恢复原对话，请刷新会话检查后再操作。',
  restore_unavailable: '当前 Pi 版本无法安全恢复原对话，未发送。',
  attachments_unsupported: '这条消息包含无法安全重发的附件，请重新附上文件后再发送。',
  command_text_conflict: '消息以已注册的命令开头，会被当成命令执行；请修改开头。',
  empty_message: '消息不能为空。',
  message_too_large: '消息过长，未发送。',
  model_unavailable: '当前会话没有可用模型，未发送。',
  prompt_handled: '这条消息被命令处理器接管，未产生新的回复。',
  prompt_rejected: 'Pi 拒绝了这次发送，已尝试恢复原对话。',
  prompt_unconfirmed: 'Pi 没有接受这次发送，已尝试恢复原对话。',
  pi_timeout: 'Pi 没有及时应答，未发送。',
  pi_request_failed: 'Pi 没有接受这次操作，未发送。',
  acceptance_unknown: '提交结果未确认，请重新同步会话状态后再操作。',
  recovery_pending: '事务结果尚未确认，请重新同步会话状态。',
  recovery_required: '会话或运行时已经变化，无法继续确认这次事务；请刷新会话检查历史。',
};

function errorText(code) {
  return ERROR_TEXT[code] || '重新发送失败，请稍后重试。';
}

export const messageEditErrorText = errorText;

/* 预检遇到「这个会话已有编辑事务」时，后端有两种真实形状：
 *   - Classic 服务直接失败：{ ok:false, code:'edit_in_progress' }
 *   - Runtime 走 busyReason：{ ok:true, canEdit:false, reason:'edit_in_progress' }
 * 渲染器必须两种都认，否则刷新后只能看到一个无法解除的忙状态，拿不到
 * 持久化的 requestId 恢复入口。 */
export function isEditInProgress(result) {
  return result?.code === 'edit_in_progress'
    || (result?.ok === true && result.canEdit === false && result.reason === 'edit_in_progress');
}

export function messageEditRequestId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  return 'edit-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/* 按会话保留恢复句柄和编辑草稿，活过渲染器刷新及应用重启。重启后的
 * backendInstance 变化只把旧事务降为草稿；必须重新读取权威历史及预检目标，
 * 不把本地记录当成发送证明或自动重放。旧 sessionStorage 记录首次读取时迁移。 */
const PENDING_KEY = 'pi-gui:message-edit-pending';
const MAX_PENDING_RECORDS = 8;

function pendingStore() {
  try { return globalThis.localStorage || globalThis.sessionStorage || null; } catch { return null; }
}

function readPendingRecords() {
  try {
    const storage = pendingStore();
    let raw = storage?.getItem(PENDING_KEY);
    if (!raw && globalThis.sessionStorage && storage !== globalThis.sessionStorage) {
      raw = globalThis.sessionStorage.getItem(PENDING_KEY);
      if (raw) { storage?.setItem(PENDING_KEY, raw); globalThis.sessionStorage.removeItem(PENDING_KEY); }
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter(record => record && typeof record.requestId === 'string');
  } catch { return []; }
}

function writePendingRecords(records) {
  try {
    if (!records.length) {
      pendingStore()?.removeItem(PENDING_KEY);
      if (globalThis.sessionStorage !== pendingStore()) globalThis.sessionStorage?.removeItem(PENDING_KEY);
      return;
    }
    pendingStore()?.setItem(PENDING_KEY, JSON.stringify(records.slice(-MAX_PENDING_RECORDS)));
  } catch { /* storage unavailable */ }
}

function pendingScopeMatches(recordScope, currentScope) {
  if (!recordScope || !currentScope) return true;
  return Object.keys(currentScope).every(key => recordScope[key] === currentScope[key]);
}

/* 同一会话/对话的记录互相替换；不同作用域各自保留。 */
function samePendingScope(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'runtime') return Boolean(a.conversationId) && a.conversationId === b.conversationId;
  return Boolean(a.sessionId) && a.sessionId === b.sessionId;
}

/* scope 为空时返回最近一条（兼容旧调用与单记录场景）；有 scope 时只返回
 * 匹配该作用域的记录，避免 Classic 读到另一个 Runtime 会话的句柄。 */
export function readPendingMessageEdit(scope = null) {
  const records = readPendingRecords();
  if (!records.length) return null;
  if (!scope) return records[records.length - 1];
  const matches = records.filter(record => pendingScopeMatches(record.scope, scope));
  return matches.length ? matches[matches.length - 1] : null;
}

export function rememberPendingMessageEdit(record) {
  if (!record || typeof record.requestId !== 'string') return;
  const records = readPendingRecords().filter(existing =>
    existing.requestId !== record.requestId
    && !samePendingScope(existing.scope, record.scope));
  records.push(record);
  writePendingRecords(records);
}

/* 同一会话/对话的上一条记录，不看 backendInstance：后端换代后旧记录可能
 * 持有唯一的草稿副本，不能因为实例不同就当作不存在。 */
export function readPendingMessageEditAcrossBackends(scope = null) {
  if (!scope) return readPendingMessageEdit();
  const records = readPendingRecords();
  return records.filter(record => samePendingScope(record.scope, scope)).at(-1) || null;
}

/* 安全隔离会卸载旧时间线；保留失败文本为草稿，但不再把它当成待发送事务。 */
export function retainMessageEditDraft(requestId) {
  writePendingRecords(readPendingRecords().map(record => record.requestId === requestId
    ? { ...record, draft: true } : record));
}

/* 清理失败后旧时间线会被卸载，编辑器自己的重试按钮随之消失。这里复用既有
 * 通知动作，为同一 requestId 保留一个会话级重试入口；是否真的可以重试仍由
 * 后端在每次恢复时重新核对 owner、工作区与 native session。 */
export function offerCleanupRetry(status, retry) {
  if (status?.state !== 'recovery_pending' || status.cleanupState !== 'failed' || typeof retry !== 'function') return false;
  const node = toast(messageEditErrorText('cleanup_pending'), 'error', {
    persistent: true,
    action: { label: '重试清理', run: () => { try { void retry(); } catch { /* backend re-checks on every attempt */ } } },
  });
  return Boolean(node);
}

export function clearPendingMessageEdit(requestId = null) {
  try {
    if (!requestId) { writePendingRecords([]); return; }
    writePendingRecords(readPendingRecords().filter(record => record.requestId !== requestId));
  } catch { /* storage unavailable */ }
}

/* 渲染器刷新 / 重连后，用持久化的 requestId 查一次权威状态。
 * - accepted / failed / recovery_required：事务已收口，清记录并让调用方刷新；
 * - acceptance_unknown / recovery_pending：保留记录，返回状态供调用方展示恢复入口；
 * - backendInstance 已经变化：旧事务仅降为草稿，重载权威历史后重新预检目标。
 * 作用域不匹配（用户切到了另一个会话）时原样保留，等回到目标会话再处理。 */
export async function resumePendingMessageEdit({ scope = null, status, onSettled } = {}) {
  let record = readPendingMessageEdit(scope);
  if (!record && scope) {
    /* 同一会话的后端换代只使事务证据失效；按 native session 保留草稿。 */
    const stale = readPendingRecords().filter(candidate => samePendingScope(candidate.scope, scope)).at(-1);
    if (stale) {
      if (scope.sessionId && stale.scope?.sessionId === scope.sessionId) {
        rememberPendingMessageEdit({ ...stale, draft: true, scope: { ...stale.scope, ...scope } });
      }
      return { record: stale, state: 'stale' };
    }
    return null;
  }
  if (!record) return null;
  if (record.scope?.backendInstance && scope?.backendInstance
    && record.scope.backendInstance !== scope.backendInstance) {
    if (scope.sessionId && record.scope?.sessionId === scope.sessionId) {
      rememberPendingMessageEdit({ ...record, draft: true, scope: { ...record.scope, ...scope } });
    }
    return { record, state: 'stale' };
  }
  if (!pendingScopeMatches(record.scope, scope)) return null;
  if (record.draft === true) return { record, state: 'draft' };
  let result = null;
  try { result = await status?.(record.requestId); } catch { return { record, state: 'unknown' }; }
  if (!result) return { record, state: 'unknown' };
  if (result.state === 'accepted') {
    clearPendingMessageEdit(record.requestId);
    onSettled?.({ ...(result.result || {}), ok: true, accepted: true, duplicate: true }, record);
    return { record, state: 'accepted', result };
  }
  if (result.state === 'failed' || result.state === 'recovery_required' || result.state === 'stale_session') {
    if (result.result?.isolated === true) retainMessageEditDraft(record.requestId);
    else clearPendingMessageEdit(record.requestId);
    onSettled?.({ ...(result.result || {}), ok: false }, record);
    return { record, state: result.state, result };
  }
  if (result.state === 'acceptance_unknown' || result.state === 'recovery_pending') {
    return { record, state: result.state, result };
  }
  if (result.ok === false && ['stale_runtime', 'stale_session', 'unavailable'].includes(result.code)) {
    // A temporary owner change is not a transaction outcome. Keep its recovery handle.
    return { record, state: 'unknown', result };
  }
  return { record, state: 'unknown', result };
}

/* 传输层失败（断线、后端重启）不等于事务失败：后端可能已经接受 prompt。
 * 用 requestId 读一次权威状态；accepted 就按成功处理，failed 就按失败处理，
 * 未解决时返回带 `unresolved` 的结果，由调用方决定“未确认”的呈现，绝不盲目重试。 */
export async function resolveEditAcceptance(status, requestId, { attempts = 5, delayMs = 120 } = {}) {
  if (typeof status !== 'function' || !requestId) return null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let result = null;
    try { result = await status(requestId); } catch { /* transient */ }
    if (result?.state === 'accepted') return { ...(result.result || {}), ok: true, accepted: true, duplicate: true };
    if (result?.state === 'failed') return { ...(result.result || {}), ok: false };
    if (result?.state === 'acceptance_unknown' || result?.state === 'recovery_pending') {
      return { ...(result.result || {}), ok: false, code: 'acceptance_unknown', unresolved: true, state: result.state };
    }
    if (result?.state === 'recovery_required' || result?.state === 'stale_session') {
      return { ...(result.result || {}), ok: false, code: result.result?.code || result.state, unresolved: false };
    }
    if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return null;
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  const view = textarea.ownerDocument?.defaultView;
  const line = view ? parseFloat(view.getComputedStyle(textarea).lineHeight) : 0;
  const min = Number.isFinite(line) && line > 0 ? line * 3 : 0;
  const max = Number.isFinite(line) && line > 0 ? line * 12 : 0;
  const wanted = Math.max(textarea.scrollHeight || 0, min);
  const height = max > 0 ? Math.min(wanted, max) : wanted;
  if (height > 0) textarea.style.height = height + 'px';
  textarea.style.overflowY = max > 0 && (textarea.scrollHeight || 0) > max ? 'auto' : 'hidden';
}

function sameTarget(baseline, result) {
  if (!baseline || !result) return false;
  return baseline.sessionId === result.sessionId
    && baseline.entryId === result.entryId
    && (baseline.parentId ?? null) === (result.parentId ?? null)
    && (baseline.leafId ?? null) === (result.leafId ?? null)
    && baseline.userIndex === result.userIndex
    && baseline.text === result.text
    && Boolean(baseline.hasImages) === Boolean(result.hasImages)
    && (baseline.imageCount || 0) === (result.imageCount || 0)
    && Boolean(baseline.hasToolsAfter) === Boolean(result.hasToolsAfter);
}

function build({ text, kind, userIndex, hasImages: initialHasImages, imageStateKnown = true, textTruncated = false,
  mount, originals, preflight, resend, readStatus, recover, isTargetIdle, onAccepted, onRecovered, onClose, returnFocus, pendingScope = null, pendingOwner = null,
  navigationDrafts = null, isNavigationCurrent = null }) {
  let hasImages = initialHasImages === true;
  const initialText = typeof text === 'string' ? text : '';
  const wrap = document.createElement('div');
  wrap.className = 'message-edit';
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', kind === 'regenerate' ? '重新生成消息' : '编辑消息');
  const id = 'message-edit-' + (++editorSeq);
  wrap.dataset.editorId = id;

  const label = document.createElement('label');
  label.className = 'message-edit-label';
  label.htmlFor = id + '-input';
  label.textContent = kind === 'regenerate' ? '重新生成' : '编辑消息';
  const textarea = document.createElement('textarea');
  textarea.className = 'message-edit-input';
  textarea.id = id + '-input';
  textarea.value = text;
  textarea.rows = 3;
  textarea.setAttribute('aria-describedby', id + '-status ' + id + '-warning');

  const warning = document.createElement('div');
  warning.className = 'message-edit-warning';
  warning.id = id + '-warning';
  warning.hidden = true;
  warning.textContent = '重新发送会替换后续对话，之前已经执行的文件修改和命令操作不会自动撤销。';

  const status = document.createElement('div');
  status.className = 'message-edit-status';
  status.id = id + '-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const actions = document.createElement('div');
  actions.className = 'message-edit-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn tiny ghost message-edit-cancel';
  cancel.textContent = '取消';
  const submit = document.createElement('button');
  submit.type = 'button';
  submit.className = 'btn tiny primary message-edit-submit';
  submit.textContent = kind === 'regenerate' ? '重新生成' : '重新发送';
  const recheck = isTargetIdle ? document.createElement('button') : null;
  if (recheck) {
    recheck.type = 'button';
    recheck.className = 'btn tiny ghost message-edit-recheck';
    recheck.hidden = true;
    actions.append(recheck);
  }
  actions.append(cancel, submit);
  wrap.append(label, textarea, warning, status, actions);

  let closed = false;
  let busy = false;
  let composing = false;
  let baseline = null;
  let touched = false;
  const hasProvenTarget = target => navigationDrafts && target?.ok && target.sessionId
    && target.sessionId === pendingOwner?.sessionId && target.userIndex === userIndex
    && target.entryId && target.leafId && (target.canEdit === true || TEMPORARY_BUSY.has(target.reason));
  let idleCheck = null;
  let canRecheck = false;
  let baselinePromise = null, openingProof = null;
  const confirmsClick = result => (textTruncated
    ? typeof result.text === 'string' && result.text.startsWith(initialText)
    : result.text === initialText) && (!imageStateKnown || Boolean(result.hasImages) === initialHasImages);
  let unresolved = false;
  let needsBaselineRefresh = false;
  let lastRequest = null;
  let recoverButton = null;
  let preflightState = 'pending'; // pending | ready | waiting | blocked
  let preserveDraft = false;
  /* 只有本编辑器真正持有的草稿才能回写。刷新后在同会话另一条消息上打开
   * 编辑器时，它会接回原 requestId 以便恢复，但那不等于接管原草稿：关闭
   * 或恢复时不能用当前消息的文本覆盖它。 */
  let draftBound = false;
  const saveDraft = () => {
    if (!lastRequest || !pendingScope || !draftBound) return;
    const previous = readPendingMessageEdit(pendingScope);
    if (!previous || previous.requestId !== lastRequest.requestId) return;
    lastRequest.text = textarea.value;
    rememberPendingMessageEdit({ ...previous, text: textarea.value,
      ...(unresolved ? {} : { draft: true }) });
  };

  const setStatus = (textValue, state) => {
    status.textContent = textValue || '';
    if (state) status.dataset.state = state;
    else delete status.dataset.state;
  };
  const syncRecheck = () => {
    if (!recheck) return;
    if (closed || busy || unresolved || !canRecheck || preflightState !== 'waiting') {
      const hadFocus = document.activeElement === recheck;
      recheck.hidden = true;
      if (!closed && hadFocus) textarea.focus({ preventScroll: true });
      return;
    }
    recheck.hidden = false;
    recheck.textContent = idleCheck?.pending ? '正在检查…' : '重新检查';
    recheck.disabled = Boolean(idleCheck?.pending) || !isTargetIdle();
    recheck.setAttribute('aria-disabled', String(recheck.disabled));
  };
  const syncSubmit = () => {
    const blank = !textarea.value.trim() && !hasImages;
    submit.disabled = closed || busy || unresolved || preflightState === 'blocked' || preflightState === 'waiting' || blank
      || Boolean(navigationDrafts?.has(userIndex) && preflightState === 'pending')
      || Boolean(isTargetIdle && !isTargetIdle());
    cancel.disabled = closed || busy;
    textarea.readOnly = busy;
    syncRecheck();
  };
  const setWarning = value => {
    warning.hidden = value !== true;
  };

  /* 会话已有未解决事务：接回持久化的 requestId。恢复入口属于整个会话，
   * 不要求用户点的正是记录所属的那条消息；只有文本回填要求 userIndex
   * 一致，避免把 A 的编辑文本塞进 B。 */
  const adoptPending = record => {
    lastRequest = { requestId: record.requestId, text: record.text, userIndex: record.userIndex };
    draftBound = record.userIndex === userIndex && typeof record.text === 'string';
    if (draftBound) textarea.value = record.text;
    unresolved = true;
    preflightState = 'blocked';
    setStatus(errorText('edit_in_progress'), 'error');
    showRecover();
    syncSubmit();
  };

  const checkAvailability = result => {
    if (result.canEdit === true) return true;
    preflightState = isTargetIdle && TEMPORARY_BUSY.has(result.reason) ? 'waiting' : 'blocked';
    setStatus(errorText(result.reason), 'error');
    syncSubmit();
    return false;
  };

  const captureBaseline = result => {
    /* 刷新后原 requestId 仍在持久化记录里。后端说明锁还没释放时，
     * 把它接回编辑器，提供“重新同步会话状态”入口，而不是让用户面对
     * 一个无法解除的忙状态。Classic 与 Runtime 的 preflight 形状不同，
     * isEditInProgress 统一识别。 */
    const pending = isEditInProgress(result) ? readPendingMessageEdit(pendingScope) : null;
    if (pending && typeof recover === 'function' && pendingScopeMatches(pending.scope, pendingScope)) {
      adoptPending(pending);
      return false;
    }
    if (!result || result.ok !== true) {
      /* 首次预检失败就没有可信目标。允许用户继续输入，但提交前会要求先
       * 成功锁定目标；不会拿提交时的 userIndex 投影临时替换。 */
      preflightState = 'pending';
      setStatus(errorText(result?.code), 'error');
      syncSubmit();
      return false;
    }
    /* preflight 成功 = 当前目标会话没有未解决事务；只清理**同一作用域**
     * 上次刷新遗留的记录，不能把另一个会话仍在进行的事务记录抹掉。 */
    const leftover = readPendingMessageEditAcrossBackends(pendingScope);
    const sameLeftoverScope = Boolean(leftover) && (!leftover.scope?.sessionId || leftover.scope.sessionId === result.sessionId);
    /* 另一个后端实例没有这条 requestId 的记录，不能据此证明事务已经结束。
     * 它只能把旧记录降为草稿，不能删掉用户的唯一副本。 */
    const sameBackend = !leftover?.scope?.backendInstance || !pendingScope?.backendInstance
      || leftover.scope.backendInstance === pendingScope.backendInstance;
    if (sameLeftoverScope && leftover.draft !== true) {
      if (sameBackend) clearPendingMessageEdit(leftover.requestId);
      else rememberPendingMessageEdit({ ...leftover, draft: true,
        scope: { ...leftover.scope, ...pendingScope, sessionId: result.sessionId } });
    }
    /* 首次预检必须对应**被点击的那条消息**，而不是一个可能已经变化的
     * DOM 序号。文本/图片是点击时前端独立持有的证据。Runtime 的 block 可能
     * 被截断、也不携带图片投影，此时只核对“完整文本以已显示文本开头”。 */
    if (!confirmsClick(result)) {
      preflightState = 'blocked';
      setStatus(errorText('stale_history'), 'error');
      syncSubmit();
      return false;
    }
    baseline = { ...result };
    const draftLeftover = sameLeftoverScope ? readPendingMessageEditAcrossBackends(pendingScope) : null;
    if (draftLeftover?.draft === true && draftLeftover.entryId === result.entryId
      && draftLeftover.userIndex === userIndex && textarea.value === initialText && typeof draftLeftover.text === 'string') {
      textarea.value = draftLeftover.text;
      lastRequest = { requestId: draftLeftover.requestId, text: draftLeftover.text, userIndex: draftLeftover.userIndex };
      draftBound = true;
      preserveDraft = true;
    }
    // Only a fresh, matching proof can restore an unsubmitted local edit.
    // Never replace newly typed text or a submitted transaction's own draft.
    if (hasProvenTarget(result)) {
      const saved = navigationDrafts.get(userIndex);
      navigationDrafts.delete(userIndex);
      if (saved && !lastRequest && !busy && !touched && textarea.value === initialText
        && isNavigationCurrent?.() && sameTarget(saved.target, result)) {
        textarea.value = saved.text;
        autoGrow(textarea);
      }
    }
    if (result.hasImages === true) hasImages = true;
    setWarning(result.hasToolsAfter === true);
    if (!checkAvailability(result)) return false;
    preflightState = 'ready';
    setStatus('', '');
    syncSubmit();
    return true;
  };

  /* 提交预检只能核对首次捕获的目标；任何身份/leaf/文本/附件变化都拒绝，
   * 不采用新结果里的 entryId/leafId。 */
  const verifyBaseline = result => {
    if (!result || result.ok !== true) {
      preflightState = 'blocked';
      setStatus(errorText(result?.code), 'error');
      syncSubmit();
      return false;
    }
    if (!sameTarget(baseline, result)) {
      preflightState = 'blocked';
      setStatus(errorText('stale_history'), 'error');
      syncSubmit();
      return false;
    }
    return checkAvailability(result);
  };

  /* 空闲只触发只读预检，不证明可提交。每个空闲窗口最多自动查一次；
   * 后端状态滞后或暂时失联时允许显式重查，不轮询、不回填、不发送。 */
  const refreshAvailability = async ({ manual = false } = {}) => {
    if (closed || busy || unresolved) return;
    if (preflightState !== 'waiting') { syncSubmit(); return; }
    if (!isTargetIdle()) {
      idleCheck = null;
      syncRecheck();
      return;
    }
    if (idleCheck?.pending || (manual ? !canRecheck : idleCheck)) return;
    const check = { pending: true };
    idleCheck = check;
    syncRecheck();
    let result;
    try { result = await preflight({ userIndex: baseline.userIndex, kind }); }
    catch { result = { ok: false, code: 'pi_request_failed' }; }
    // 若重新忙碌、切换或关闭，迟到的结果不能解锁。
    if (closed || idleCheck !== check) return;
    if (!isTargetIdle()) {
      idleCheck = null;
      syncRecheck();
      return;
    }
    check.pending = false;
    if (result?.ok === false && !result.aborted
      && (result.network === true || result.code === 'pi_timeout' || result.code === 'pi_request_failed')) {
      canRecheck = true;
      setStatus('暂时无法检查原消息，请稍后重新检查。', 'error');
    } else if (verifyBaseline(result)) {
      idleCheck = null;
      canRecheck = false;
      preflightState = 'ready';
      setStatus('', '');
    } else {
      canRecheck = preflightState === 'waiting';
    }
    syncSubmit();
  };

  const applyPreflight = result => baseline ? verifyBaseline(result) : captureBaseline(result);

  const close = ({ restore = true, focus = true, discard = false } = {}) => {
    if (closed) return;
    if (discard) navigationDrafts?.delete(userIndex);
    else if (navigationDrafts && !busy && !unresolved && !lastRequest && textarea.value !== initialText) {
      if (hasProvenTarget(baseline)) navigationDrafts.set(userIndex, { target: baseline, text: textarea.value });
      else if (!baseline && openingProof && preflightState === 'pending') {
        // Typing is legal while the first read is in flight. Keep that exact
        // read, never adopt the next editor's userIndex as the original proof.
        const pending = { text: textarea.value };
        pending.proof = openingProof.then(result => {
          if (navigationDrafts.get(userIndex) !== pending) return;
          if (hasProvenTarget(result) && confirmsClick(result)) pending.target = result;
          else navigationDrafts.delete(userIndex);
        });
        navigationDrafts.set(userIndex, pending);
      }
    }
    if (unresolved || preserveDraft) saveDraft();
    closed = true;
    wrap.remove();
    for (const node of originals) node.hidden = false;
    if (active === controller) active = null;
    if (restore && focus) {
      try { returnFocus?.focus?.(); } catch { /* focus is best effort */ }
    }
    try { onClose?.(); } catch { /* observation only */ }
  };

  const cancelEdit = () => {
    if (busy || closed) return;
    /* 事务结果未知时不能把唯一的恢复入口（requestId）关掉；先要求重新同步。 */
    if (unresolved && typeof recover === 'function') {
      setStatus(errorText('acceptance_unknown'), 'error');
      return;
    }
    preserveDraft = false;
    close({ restore: true, discard: true });
  };

  const hideRecover = () => {
    if (!recoverButton) return;
    recoverButton.remove();
    recoverButton = null;
  };

  const showRecover = () => {
    if (recoverButton || typeof recover !== 'function') return;
    recoverButton = document.createElement('button');
    recoverButton.type = 'button';
    recoverButton.className = 'btn tiny ghost message-edit-recover';
    recoverButton.textContent = '重新同步会话状态';
    recoverButton.addEventListener('click', async () => {
      if (!lastRequest || recoverButton.disabled) return;
      recoverButton.disabled = true;
      busy = true;
      saveDraft();
      syncSubmit();
      setStatus('正在重新同步…', 'pending');
      let result = null;
      try { result = await recover(lastRequest.requestId); } catch { result = null; }
      busy = false;
      if (closed) return;
      syncSubmit();
      if (result?.state === 'accepted') {
        const accepted = { ...(result.result || {}), ok: true, accepted: true, duplicate: true };
        preserveDraft = false;
        unresolved = false;
        needsBaselineRefresh = false;
        clearPendingMessageEdit(lastRequest.requestId);
        hideRecover();
        close({ restore: true });
        try {
          onRecovered?.(accepted, { text: lastRequest.text, userIndex: accepted.userIndex ?? lastRequest.userIndex, kind });
        } catch { /* rendering failure must not resurrect the editor */ }
        return;
      }
      if (recoverButton) recoverButton.disabled = false;
      if (result?.state === 'failed') {
        unresolved = false;
        /* 回滚可能追加了 guard 改变了 leafId，或本编辑器是通过 adoptPending
         * 接回的（尚无 baseline）。标记下次提交前重新核对原点击消息，避免
         * 解除锁后点击重新发送却撞上 stale_history / missing_target_identity。 */
        needsBaselineRefresh = true;
        preflightState = 'pending';
        clearPendingMessageEdit(lastRequest.requestId);
        hideRecover();
        syncSubmit();
        setStatus(errorText(result.result?.code || 'prompt_unconfirmed'), 'error');
        return;
      }
      if (result?.state === 'recovery_required' || result?.state === 'stale_session') {
        preserveDraft = true;
        unresolved = false;
        needsBaselineRefresh = false;
        preflightState = 'blocked';
        if (result.result?.isolated === true) retainMessageEditDraft(lastRequest.requestId);
        else clearPendingMessageEdit(lastRequest.requestId);
        hideRecover();
        syncSubmit();
        setStatus(errorText(result.result?.code || result.state), 'error');
        return;
      }
      /* 后端明确没有这条 requestId（请求没到达，或状态已过普通 TTL）：
       * 没有可恢复的事务，也没有服务端锁。清掉本地句柄并解除提交禁用，
       * 明确提示刷新检查历史，而不是把编辑器永久锁死。 */
      if (result?.state === 'unknown') {
        unresolved = false;
        needsBaselineRefresh = true;
        preflightState = 'pending';
        clearPendingMessageEdit(lastRequest.requestId);
        hideRecover();
        syncSubmit();
        setStatus(errorText('recovery_required'), 'error');
        return;
      }
      /* starting / 旧 owner / 暂时不可用不证明事务消失；保留 requestId，
       * 不能让下一次编辑覆盖唯一恢复句柄。 */
      if (result?.ok === false) {
        setStatus(errorText(result.code), 'error');
        return;
      }
      setStatus(errorText(result?.result?.code || 'recovery_pending'), 'error');
    });
    actions.insertBefore(recoverButton, submit);
  };

  const submitEdit = async () => {
    if (busy || closed || unresolved || (isTargetIdle && !isTargetIdle())
      || (navigationDrafts?.has(userIndex) && preflightState === 'pending')) return;
    const value = textarea.value;
    if (!value.trim() && !hasImages) {
      setStatus('消息不能为空。', 'error');
      textarea.focus();
      return;
    }
    busy = true;
    syncSubmit();
    setStatus('正在重新发送…', 'pending');
    const requestId = messageEditRequestId();
    let result;
    let sendAttempted = false;
    try {
      /* 首次预检可能还在飞；必须等它落定并锁定目标，不能拿提交时的投影
       * 临时生成一个新的目标。 */
      if (!baseline && baselinePromise) await baselinePromise;
      if (closed) return;
      if (preflightState === 'waiting') {
        busy = false;
        syncSubmit();
        void refreshAvailability();
        return;
      }
      if (needsBaselineRefresh) {
        const refreshed = await preflight({ userIndex: baseline?.userIndex ?? userIndex, kind });
        const priorEntryId = baseline?.entryId || null;
        if (!captureBaseline(refreshed) || (priorEntryId && baseline?.entryId !== priorEntryId)) {
          if (priorEntryId && baseline?.entryId !== priorEntryId) {
            preflightState = 'blocked';
            setStatus(errorText('stale_history'), 'error');
          }
          busy = false;
          syncSubmit();
          void refreshAvailability();
          return;
        }
        needsBaselineRefresh = false;
      } else {
        if (!baseline) {
          busy = false;
          preflightState = 'blocked';
          syncSubmit();
          setStatus(errorText('missing_target_identity'), 'error');
          return;
        }
        /* 提交前重新 preflight：只核对首次捕获的目标，不替换。用户输入永远
         * 以 textarea 为准，不被 preflight 返回的旧文本覆盖。 */
        const fresh = await preflight({ userIndex: baseline.userIndex, kind });
        if (!verifyBaseline(fresh)) {
          busy = false;
          syncSubmit();
          void refreshAvailability();
          return;
        }
      }
      // The target can start a different run while the read-only proof is in flight.
      if (closed) return;
      if (isTargetIdle && !isTargetIdle()) {
        busy = false;
        idleCheck = null;
        checkAvailability({ reason: 'runtime_busy' });
        return;
      }
      lastRequest = { requestId, text: value, userIndex: baseline.userIndex };
      draftBound = true;
      /* 在真正发出前落盘：渲染器可能在应答回来之前刷新/崩溃，requestId
       * 必须活过这次刷新，才能在后端锁未释放时重新查询并恢复。 */
      rememberPendingMessageEdit({
        requestId,
        text: value,
        userIndex: baseline.userIndex,
        entryId: baseline.entryId,
        kind,
        scope: { ...(pendingScope || {}), sessionId: baseline.sessionId },
        ...(pendingOwner ? { owner: { ...pendingOwner } } : {}),
        at: Date.now(),
      });
      sendAttempted = true;
      result = await resend({
        userIndex: baseline.userIndex,
        kind,
        text: value,
        expectedEntryId: baseline.entryId,
        expectedParentId: baseline.parentId ?? null,
        expectedLeafId: baseline.leafId,
        expectedSessionId: baseline.sessionId,
        requestId,
      });
    } catch {
      result = { ok: false, code: 'network', network: true };
    }
    if (closed) return;
    /* 传输失败不代表事务失败：先按 requestId 读权威状态。只有 resend 真的
     * 发出过才查询；preflight 阶段断网时服务端根本没有这次事务，不能把它
     * 当成 acceptance_unknown（否则 lastRequest 为空，恢复按钮也无法工作）。 */
    if (sendAttempted && result && result.ok !== true && (result.network === true || result.code === 'network')) {
      const resolved = await resolveEditAcceptance(readStatus, requestId);
      if (closed) return;
      result = resolved || { ok: false, code: 'acceptance_unknown', unresolved: true };
    }
    busy = false;
    if (!result || result.ok !== true) {
      syncSubmit();
      if (result?.unresolved || result?.code === 'acceptance_unknown' || result?.code === 'recovery_pending') {
        unresolved = true;
        preflightState = 'blocked';
        syncSubmit();
        setStatus(errorText('acceptance_unknown'), 'error');
        showRecover();
        return;
      }
      /* 提交时才撞上锁（另一个窗口或另一个预览刚拿到事务）：持久化记录
       * 可能属于同一会话。不要把用户困在纯错误提示里，接回那条记录的
       * 恢复入口；本次提交的 requestId 不会被当成成功。 */
      if (result?.code === 'edit_in_progress') {
        const pending = readPendingMessageEdit(pendingScope);
        if (pending && pending.requestId !== requestId && pendingScopeMatches(pending.scope, pendingScope)) {
          adoptPending(pending);
          return;
        }
      }
      /* 普通失败（含已确认恢复）代表事务已经收口，requestId 不再需要。 */
      if (result?.restored === true) needsBaselineRefresh = true;
      clearPendingMessageEdit(requestId);
      setStatus(errorText(result?.code), 'error');
      /* 失败时文本原样保留，编辑器不关闭。 */
      return;
    }
    clearPendingMessageEdit(requestId);
    close({ restore: true });
    try {
      onAccepted?.(result, { text: value, userIndex: result.userIndex, kind });
    } catch { /* rendering failure must not resurrect the editor */ }
  };

  textarea.addEventListener('input', () => {
    touched = true;
    if (unresolved || preserveDraft) saveDraft();
    autoGrow(textarea);
    if (status.dataset.state === 'error' && status.textContent === '消息不能为空。') setStatus('', '');
    syncSubmit();
  });
  textarea.addEventListener('compositionstart', () => { composing = true; });
  textarea.addEventListener('compositionend', () => {
    composing = false;
    autoGrow(textarea);
    syncSubmit();
  });
  const cancelOnEscape = event => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    }
  };
  textarea.addEventListener('keydown', cancelOnEscape);
  recheck?.addEventListener('keydown', cancelOnEscape);
  recheck?.addEventListener('click', () => { void refreshAvailability({ manual: true }); });
  cancel.addEventListener('click', cancelEdit);
  submit.addEventListener('click', submitEdit);

  const controller = {
    element: wrap,
    textarea,
    close,
    isBusy: () => busy,
    isClosed: () => closed,
    applyPreflight,
    refreshAvailability,
    setStatus,
    setWarning,
    submit: submitEdit,
    cancel: cancelEdit,
    expected: () => baseline,
  };

  for (const node of originals) node.hidden = true;
  mount.appendChild(wrap);
  autoGrow(textarea);
  syncSubmit();
  /* 打开时先检查一次：拿到 entryId / leafId / 是否含工具操作，同时把
   * “正在生成 / 不支持导航”这类不可编辑原因尽早告诉用户。这个结果是本次
   * 事务唯一的目标身份来源。 */
  openingProof = Promise.resolve()
    .then(() => preflight({ userIndex, kind }))
    .catch(() => ({ ok: false, code: 'pi_request_failed' }));
  const priorProof = navigationDrafts?.get(userIndex)?.proof;
  baselinePromise = openingProof
    .then(async result => {
      if (closed) return;
      if (priorProof) await priorProof;
      if (closed) return;
      captureBaseline(result);
      void refreshAvailability(); // 首次忙碌回执可能比空闲通知更晚。
    })
    .catch(() => { if (!closed) captureBaseline({ ok: false, code: 'pi_request_failed' }); });
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn => setTimeout(fn, 0));
  raf(() => { if (!closed) textarea.focus(); });
  return controller;
}

export function openMessageEditor(options) {
  if (active?.isBusy()) return null;
  if (active) active.close({ restore: true });
  if (!options?.mount || !Array.isArray(options.originals) || typeof options.preflight !== 'function' || typeof options.resend !== 'function') return null;
  active = build(options);
  return active;
}

export function closeMessageEditor(options) {
  if (active) active.close(options);
}

export function messageEditorBusy() {
  return active?.isBusy() === true;
}

export function activeMessageEditor() {
  return active;
}
