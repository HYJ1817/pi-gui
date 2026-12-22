/* Z5-1: Runtime 并行会话纯文本草稿持久化与安全恢复适配器
 *
 * 职责：
 * 1. Runtime 草稿 key 生成与后端证明的稳定 locator 身份隔离；
 * 2. 复用 public/draft.js 的纯文本原语（readDraftText, writeDraftText, removeDraft）；
 * 3. 本地恢复上限守卫（超限不截断、清除旧副本、内存保留、内联提示）；
 * 4. 存储不可用/配额不足时的内存降级；
 * 5. 400ms 防抖与离开/卸载时的同步 flush；
 * 6. 发送成功时的条件清理与旧 ACK 隔离。
 *
 * 严禁：持久化附件、凭据、文件路径、工具输出、模型响应或无稳定身份的公共 key。
 */

import {
  readDraftText,
  writeDraftText,
  removeDraft,
  DRAFT_MAX_CHARS,
  DRAFT_SAVE_DEBOUNCE_MS,
} from './draft.js';
import { uiText } from './ui-language.js';
import { toast } from './ui/toast.js';

export { DRAFT_MAX_CHARS, DRAFT_SAVE_DEBOUNCE_MS };

// The Store owns the text. A textarea is only a projection; a blur or a
// navigation is never a new edit. Keep these notifications local to the
// composers so typing does not redraw the sidebar or replay runtime frames.
const textListeners = new Set();
export function onRuntimeTextChange(listener) {
  textListeners.add(listener);
  return () => textListeners.delete(listener);
}

export function textDraftKey(record) {
  const projectKey = record?.item.projectDraft === true && projectRuntimeDraftKey(record.item);
  return projectKey || runtimeDraftKey(extractStableLocator(record?.item, record?.owner));
}

export function captureRuntimeTextDraft(record, backendEpoch) {
  if (!record) return null;
  return { backendEpoch, key: textDraftKey(record), owner: record.owner && { ...record.owner },
    locator: extractStableLocator(record.item, record.owner), project: record.item.projectDraft === true, provisional: record.item.provisional === true };
}

// Only a project draft's first prompt may change the storage key, and only
// to the proven native session that was bound to that exact live writer.
export function textDraftPromoted(previous, current) {
  return Boolean(previous?.project && previous.provisional && !current?.project && !current?.provisional && current?.key && previous.key !== current.key
    && previous.backendEpoch === current.backendEpoch && previous.owner?.sessionId
    && current.owner && Object.keys(previous.owner).length === Object.keys(current.owner).length
    && Object.keys(previous.owner).every(key => previous.owner[key] === current.owner[key])
    && sameStableLocator(previous.locator, current.locator) && current.key === runtimeDraftKey(current.locator));
}

export function writeRuntimeText(record, text, source) {
  record.draft = text;
  record.draftRevision++;
  for (const listener of textListeners) listener(record, source);
}

export function editRuntimeText(record, text, coordinator) {
  writeRuntimeText(record, text, coordinator);
  const key = textDraftKey(record);
  if (!key) return;
  if (text.length > DRAFT_MAX_CHARS || !text.trim()) {
    coordinator.cancel();
    clearRuntimeDraft(key);
  } else coordinator.schedule(key, text, record);
}

export const RUNTIME_DRAFT_PREFIX = 'pi-gui.draft.v1:runtime:';

/**
 * 校验标识字段是否为非空、有界字符串。
 */
function isValidIdentity(str) {
  return typeof str === 'string' && str.trim().length > 0 && str.length <= 512;
}

/**
 * 从 item 和 owner 提取后端已证明的稳定 locator。
 * 必须完整包含：projectId, workspaceId, workspaceEpoch, conversationId, nativeSessionId。
 * 若 item.nativeSessionId 与 owner.sessionId 冲突，或任一字段缺失，返回 null。
 */
export function extractStableLocator(item, owner) {
  if (!item && !owner) return null;
  if (item?.conversationId && owner?.conversationId && item.conversationId !== owner.conversationId) return null;
  const conversationId = item?.conversationId || owner?.conversationId;
  const itemWs = item?.workspace;
  if (itemWs && owner) {
    if (itemWs.projectId && owner.projectId && itemWs.projectId !== owner.projectId) return null;
    if (itemWs.workspaceId && owner.workspaceId && itemWs.workspaceId !== owner.workspaceId) return null;
    if (itemWs.workspaceEpoch && owner.workspaceEpoch && itemWs.workspaceEpoch !== owner.workspaceEpoch) return null;
  }
  const projectId = itemWs?.projectId || owner?.projectId;
  const workspaceId = itemWs?.workspaceId || owner?.workspaceId;
  const workspaceEpoch = itemWs?.workspaceEpoch || owner?.workspaceEpoch;

  if (item?.nativeSessionId && owner?.sessionId && item.nativeSessionId !== owner.sessionId) {
    return null; // 身份冲突
  }
  const nativeSessionId = item?.nativeSessionId || owner?.sessionId || null;

  if (
    !isValidIdentity(conversationId) ||
    !isValidIdentity(projectId) ||
    !isValidIdentity(workspaceId) ||
    !isValidIdentity(workspaceEpoch) ||
    !isValidIdentity(nativeSessionId)
  ) {
    return null;
  }

  return {
    projectId,
    workspaceId,
    workspaceEpoch,
    conversationId,
    nativeSessionId,
  };
}

/**
 * 生成 Runtime 持久化草稿 key。
 * 格式：pi-gui.draft.v1:runtime:<projectId>:<workspaceId>:<workspaceEpoch>:<conversationId>:<nativeSessionId>
 * 若 locator 无效或字段缺失，返回 null。禁止写入公共空身份。
 */
export function runtimeDraftKey(locator) {
  if (!locator) return null;
  const { projectId, workspaceId, workspaceEpoch, conversationId, nativeSessionId } = locator;
  if (
    !isValidIdentity(projectId) ||
    !isValidIdentity(workspaceId) ||
    !isValidIdentity(workspaceEpoch) ||
    !isValidIdentity(conversationId) ||
    !isValidIdentity(nativeSessionId)
  ) {
    return null;
  }
  return RUNTIME_DRAFT_PREFIX + [
    projectId,
    workspaceId,
    workspaceEpoch,
    conversationId,
    nativeSessionId,
  ].map(encodeURIComponent).join(':');
}

// New drafts always have their own destination, including reusable drafts.
// A shared pre-upgrade slot is read only for its registered first sender.
function legacyProjectKey(item) {
  const ws = item?.workspace;
  if (item?.draftUnavailable || item?.kind !== 'project' || !isValidIdentity(ws?.workspaceId)
    || !isValidIdentity(ws.workspaceEpoch)) return null;
  return RUNTIME_DRAFT_PREFIX + 'new-project:' + [ws.workspaceId, ws.workspaceEpoch].map(encodeURIComponent).join(':');
}

export function projectRuntimeDraftKey(item) {
  const key = legacyProjectKey(item);
  return key && isValidIdentity(item.conversationId) ? key + ':' + encodeURIComponent(item.conversationId) : null;
}

function firstSendKey(item) {
  const key = projectRuntimeDraftKey(item);
  return key && key + ':first-send';
}

export function pendingProjectDraftSend(item) {
  const key = firstSendKey(item);
  if (!key) return null;
  const id = readDraftText(key);
  return /^[\da-f-]{36}$/.test(id) ? id : null;
}

export function beginProjectDraftSend(item) {
  const key = firstSendKey(item);
  if (!key || !/^[\da-f-]{36}$/.test(item.conversationId)) return false;
  if (pendingProjectDraftSend(item) === item.conversationId) return true;
  if (writeDraftText(key, item.conversationId)) return true;
  removeDraft(key);
  return false;
}

export function finishProjectDraftSend(item, expectedId) {
  if (expectedId && pendingProjectDraftSend(item) === expectedId) removeDraft(firstSendKey(item));
}

// Do not mistake an unreadable destination for an empty one. Preserve the
// source and its ownership marker through conflicts and storage failures.
function moveDraft(source, destination) {
  if (!source || !destination || source === destination) return false;
  try {
    const original = restoreRuntimeDraft(source);
    if (!original) return false;
    const existing = restoreRuntimeDraft(destination);
    if (existing !== original && (existing || localStorage.getItem(destination) !== null
      || saveRuntimeDraft(destination, original).status !== 'saved')) return false;
    if (restoreRuntimeDraft(destination) !== original) return false;
    clearRuntimeDraft(source, original);
    return localStorage.getItem(source) === null;
  } catch { return false; }
}

export function reconcileFirstSend(record) {
  const { item, owner } = record;
  const project = projectRuntimeDraftKey(item);
  if (!project) return;
  const legacy = legacyProjectKey(item);
  if (!item.independentDraft) {
    const marker = legacy + ':first-send';
    const holder = readDraftText(marker);
    // Legacy unjournalled drafts belonged to the sole reusable project slot.
    try {
      const own = holder === item.conversationId;
      if (own || item.projectDraft && localStorage.getItem(marker) === null) {
        if (own && item.projectDraft && !beginProjectDraftSend(item)) return;
        const destination = item.projectDraft ? project : runtimeDraftKey(extractStableLocator(item, owner));
        if (moveDraft(legacy, destination) && own) removeDraft(marker);
      }
    } catch { /* Keep the old slot intact until storage is available. */ }
  }
  if (item.provisional !== false || pendingProjectDraftSend(item) !== item.conversationId) return;
  const native = runtimeDraftKey(extractStableLocator(item, owner));
  if (moveDraft(project, native)) finishProjectDraftSend(item, item.conversationId);
}

/**
 * 比较两个稳定 locator 是否完全一致。
 */
export function sameStableLocator(a, b) {
  if (!a || !b) return false;
  return (
    a.projectId === b.projectId &&
    a.workspaceId === b.workspaceId &&
    a.workspaceEpoch === b.workspaceEpoch &&
    a.conversationId === b.conversationId &&
    a.nativeSessionId === b.nativeSessionId
  );
}

/**
 * 保存 Runtime 草稿纯文本。
 * - 超过 DRAFT_MAX_CHARS：不调用 writeDraftText（不截断），清除旧持久副本，返回 exceeded 状态。
 * - 正常范围纯文本：写入 localStorage。写入失败则返回 memory_only 状态。
 * - 空文本：清除持久副本。
 * - 无稳定 key：返回 unbound 状态，仅保留在内存。
 */
export function saveRuntimeDraft(key, text) {
  const value = typeof text === 'string' ? text : '';
  if (!key) {
    return { status: 'unbound', text: value };
  }
  if (!value.trim()) {
    removeDraft(key);
    return { status: 'empty', text: '' };
  }
  if (value.length > DRAFT_MAX_CHARS) {
    // 超限：不能静默截断，清除旧持久副本以防恢复旧稿，完整文本保留在内存中
    removeDraft(key);
    return {
      status: 'exceeded',
      text: value,
      limit: DRAFT_MAX_CHARS,
      notice: '草稿超过本地恢复上限，刷新前请复制完整文本。',
    };
  }
  const payload = writeDraftText(key, value);
  if (!payload) {
    return {
      status: 'memory_only',
      text: value,
      notice: '草稿仅在本次窗口保留，刷新前请复制完整文本。',
    };
  }
  return { status: 'saved', text: value };
}

/**
 * 从持久副本恢复草稿纯文本。
 * 超过 DRAFT_MAX_CHARS 或格式异常拒绝恢复并清除。
 */
export function restoreRuntimeDraft(key) {
  if (!key) return '';
  const text = readDraftText(key);
  if (typeof text !== 'string') return '';
  if (text.length > DRAFT_MAX_CHARS) {
    removeDraft(key);
    return '';
  }
  return text;
}

/**
 * 清除持久草稿。若传入 expectedText，仅当当前持久副本内容等于 expectedText 时才清除。
 */
export function clearRuntimeDraft(key, expectedText = null) {
  if (!key) return false;
  if (typeof expectedText === 'string') {
    const current = readDraftText(key);
    if (current !== expectedText) {
      return false; // 持久副本已发生变化，不误删新输入
    }
  }
  removeDraft(key);
  return true;
}

/**
 * 为 Runtime 会话提供草稿防抖与同步生命周期管理器。
 */
export function createRuntimeDraftCoordinator({ onStatus } = {}) {
  let timer = null;
  let pendingKey = null;
  let pendingText = null, pendingRecord = null;

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingKey = null;
    pendingText = null;
    pendingRecord = null;
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingKey !== null) {
      const res = saveRuntimeDraft(pendingKey, pendingText);
      onStatus?.(pendingKey, res);
      pendingKey = null;
      pendingText = null;
      pendingRecord = null;
      return res;
    }
    return null;
  }

  function schedule(key, text, record = null) {
    pendingKey = key;
    pendingText = text;
    pendingRecord = record;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const res = saveRuntimeDraft(key, text);
      pendingKey = null;
      pendingText = null;
      pendingRecord = null;
      onStatus?.(key, res);
    }, DRAFT_SAVE_DEBOUNCE_MS);
  }

  return {
    schedule,
    flush,
    cancel,
    cancelFor(key, record) {
      if (key != null && key === pendingKey && record === pendingRecord) cancel();
    },
    dispose() {
      cancel();
    },
  };
}

const recoveryScopes = new WeakMap();
const recoveryNotices = new Set();

export function showRecoveryNotice(record) {
  if (record.item.draftUnavailable) return;
  const observed = recoveryScopes.get(record);
  if (!observed || observed.opened) return;
  const scope = runScope(record);
  if (!scope || observed.scope !== scope) return;
  const backend = observed.backend;
  observed.opened = true;
  if (observed.deferred) {
    try {
      const key = scope + ':approval';
      if (localStorage.getItem(key) === observed.deferred) localStorage.removeItem(key);
    } catch { /* A failed removal can repeat the reminder, never the approval. */ }
    delete observed.deferred;
  }
  // Read only when opening this conversation, never while enumerating a
  // project. The session menu rechecks the scope before copying plain text.
  const rows = runRows(scope)?.filter(row => row.backend !== backend && row.texts.some(text => text.trim()));
  if (rows?.length) {
    // A dormant record can be replaced before its native owner binds.
    const key = JSON.stringify([scope, backend, rows.map(row => [row.writer, row.texts.length])]);
    if (recoveryNotices.has(key)) return;
    if (recoveryNotices.size >= 128) recoveryNotices.delete(recoveryNotices.values().next().value);
    recoveryNotices.add(key);
    toast(uiText('可从会话菜单复制暂存输入。',
      'Copy saved inputs from the session menu.'),
    'warn', { dedupeToken: Symbol() });
  }
}

// One informational marker per stable native conversation. It never stores
// request IDs, parameters, responses or any authority to answer an approval.
export function syncApprovalNotice(record, backend, { snapshot = false, newRun = false } = {}) {
  if (!record || !isValidIdentity(backend) || record.item.draftUnavailable) return;
  try {
    const scope = runScope(record);
    if (!scope) return;
    let observed = recoveryScopes.get(record);
    if (observed?.backend !== backend || observed.scope !== scope) {
      observed = { backend, scope };
      recoveryScopes.set(record, observed);
    }
    const key = scope + ':approval';
    const prior = localStorage.getItem(key);
    if (newRun) {
      if (observed.deferred && prior === observed.deferred) localStorage.removeItem(key);
      delete observed.deferred;
    } else if (record.approvals.length && record.owner?.backendInstance === backend) {
      delete observed.deferred;
      if (prior !== backend) localStorage.setItem(key, backend);
    } else if (snapshot && prior && prior !== backend && isValidIdentity(prior)) {
      record.approvalInvalidated = true;
      if (record.item.focused === false) observed.deferred = prior;
      else localStorage.removeItem(key);
    } else if (record.approvalInvalidated && prior && prior !== backend && isValidIdentity(prior)) {
      // A dormant row may acquire a fresh owner before its first display.
      observed.deferred = prior;
    } else if (!snapshot && prior === backend && (!record.owner || record.owner.backendInstance === backend)) {
      localStorage.removeItem(key);
    }
  } catch { /* Unavailable storage cannot block live approval handling. */ }
}

// A transport acknowledgement is not a durable Pi message. Keep only the
// original composer text of an unflushed prompt / accepted steer until Pi
// settles. No wire command, attachment metadata or approval content is stored.
function runScope(record) {
  const locator = extractStableLocator(record?.item, record?.owner);
  const key = ['project', 'worktree'].includes(record?.item.kind) && runtimeDraftKey(locator);
  return key ? key + ':unsettled' : null;
}

function runRows(key) {
  try {
    return readRunState(key)?.rows || null;
  } catch { return null; }
}

function parseRunRows(raw) {
  // Only a missing key is empty. Unreadable data never authorizes a write.
  if (raw === null) return [];
  if (!raw) return null;
  const rows = JSON.parse(raw);
  return Array.isArray(rows) && rows.every(row => isValidIdentity(row?.backend)
    && isValidIdentity(row?.writer) && Array.isArray(row.texts)
    && row.texts.every(text => typeof text === 'string' && text.length <= DRAFT_MAX_CHARS)) ? rows : null;
}

function readDiscardedRows(key) {
  try {
    const prefix = key + ':discarded:', names = [];
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(prefix)) names.push(name);
    }
    const discarded = new Set();
    for (const name of names) {
      const value = localStorage.getItem(name);
      if (value === null) continue;
      const marker = JSON.parse(value);
      if (!marker || marker.v !== 1 || marker.key !== key || !isValidIdentity(marker.id)
        || name !== prefix + marker.id || Object.keys(marker).length !== 4
        || !Array.isArray(marker.rows) || !marker.rows.length) return null;
      for (const serialized of marker.rows) {
        if (typeof serialized !== 'string') return null;
        const rows = parseRunRows('[' + serialized + ']');
        if (rows?.length !== 1 || JSON.stringify(rows[0]) !== serialized) return null;
        discarded.add(serialized);
      }
    }
    return discarded;
  } catch { return null; }
}

function readRunState(key) {
  if (!key) return null;
  const value = localStorage.getItem(key), rows = parseRunRows(value);
  if (!rows) return null;
  const discarded = readDiscardedRows(key);
  // Failure to read a marker must reveal rather than discard input. Capture
  // reports unknown so an already displayed card also survives the failure.
  return { value, known: discarded !== null,
    rows: discarded ? rows.filter(row => !discarded.has(JSON.stringify(row))) : rows };
}

let runRevision = 0;
export function pendingRunRevision() { return runRevision; }
// A full store may reject even a marker update. Keep only scoped writer
// identities in memory. Text still comes from the original saved row.
const interruptedWriters = new Set();
const interruptionKey = (scope, writer) => JSON.stringify([scope, writer]);
function isInterrupted(scope, row) {
  return row.interrupted === true || interruptedWriters.has(interruptionKey(scope, row.writer));
}

function writeRuns(key, rows) {
  try {
    if (!key) return false;
    if (!rows.length) {
      try { localStorage.removeItem(key); }
      catch {
        // A storage implementation may reject removal but allow replacement.
        localStorage.setItem(key, '[]');
      }
      const after = localStorage.getItem(key);
      if (after !== null && after !== '[]') return false;
      runRevision++;
      return true;
    }
    // Bound each request separately: a previous dead writer must not consume
    // the next prompt's allowance.
    if (rows.some(row => row.texts.reduce((n, text) => n + text.length, 0) > DRAFT_MAX_CHARS)) return false;
    const value = JSON.stringify(rows);
    localStorage.setItem(key, value);
    if (localStorage.getItem(key) !== value) return false;
    runRevision++;
    return true;
  } catch { return false; }
}

// The Registry accepts a caller ID for prompts and preserves it on
// execution_submission. Non-secure LAN origins may not expose randomUUID.
export function runtimePromptId() {
  const random = globalThis.crypto;
  if (random?.randomUUID) return random.randomUUID();
  const bytes = random.getRandomValues(new Uint8Array(16));
  return 'prompt-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function runWriter(record, requestId) {
  const owner = record?.owner;
  if (!owner?.backendInstance || !owner?.runtimeId || !owner?.runtimeGeneration
    || owner.conversationId !== record.item?.conversationId) return null;
  const parts = [owner.backendInstance, owner.runtimeId, owner.runtimeGeneration];
  // Keep old, untagged markers in a separate bucket. A previous request on
  // the very same writer must never be able to remove a newer prompt.
  if (requestId != null) {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(requestId)) return null;
    parts.push(requestId);
  }
  const writer = JSON.stringify(parts);
  return isValidIdentity(writer) ? writer : null;
}

export function markPendingRun(record, text = '', requestId = null, { steer = false } = {}) {
  const key = runScope(record), writer = runWriter(record, requestId);
  if (!key || !writer) return false;
  const rows = runRows(key);
  if (!rows) return false;
  let row = rows.find(entry => entry.writer === writer);
  if (!row) rows.push(row = { backend: record.owner.backendInstance, writer, texts: [], interrupted: false });
  if (steer) row.hasSteer = true;
  if (text.trim()) row.texts.push(text);
  return writeRuns(key, rows);
}

// Save the original at the first displacing edit. The store may replace
// the owner before HTTP returns, and the next writer must never inherit it.
export function watchSubmittedPrompt(record, text, lease, onFailure) {
  if (!['project', 'worktree'].includes(record.item.kind) || !lease.promptId) return null;
  const origin = { item: record.item, owner: record.owner }, id = lease.promptId;
  let saved = false, finished = false, warned = false;
  const preserve = () => {
    if (saved || lease.settled || !lease.current()) return;
    saved = markPendingRun(origin, text, id);
    if (!saved && !warned) {
      warned = true;
      onFailure?.();
    }
  };
  const onEdit = changed => {
    if (changed === record && record.draft !== text && text) preserve();
  };
  const unsubscribe = onRuntimeTextChange(onEdit);
  // An edit can also precede dispatch during model and attachment checks.
  onEdit(record);
  return (disposition = 'unknown') => {
    if (finished) return true;
    finished = true;
    unsubscribe();
    // A preflight rejection can hand the lease to a new request. Preserve
    // the original record through switching and retire it only on acceptance.
    if (lease.settled || disposition === 'handled') {
      if (saved) settlePendingRun(origin, id);
      return true;
    }
    const accepted = disposition === 'started' || disposition === 'queued';
    if (accepted && id !== lease.promptId) {
      const key = runScope(origin), rows = runRows(key);
      if (!rows) return false;
      const prior = runWriter(origin, id), next = runWriter(origin, lease.promptId);
      const retained = rows.filter(row => row.writer !== prior);
      let row = retained.find(entry => entry.writer === next);
      if (!row) retained.push(row = { backend: origin.owner.backendInstance, writer: next, texts: [] });
      if (text.trim()) row.texts.push(text);
      if (lease.interrupted) row.interrupted = true;
      return Boolean(next && writeRuns(key, retained));
    }
    if (accepted || (record.draft !== text && text)) preserve();
    if (saved && (!accepted || lease.interrupted)) interruptPendingRun(origin, id);
    return saved || !accepted && record.draft === text;
  };
}

export function settlePendingRun(record, requestId = null, { promptOnly = false } = {}) {
  const key = runScope(record), writer = runWriter(record, requestId);
  if (!key || !writer) return false;
  const rows = runRows(key);
  if (promptOnly && rows?.some(row => row.writer === writer && (row.hasSteer || row.texts.length > 1))) return false;
  const settled = Boolean(rows && (!rows.some(row => row.writer === writer)
    || writeRuns(key, rows.filter(row => row.writer !== writer))));
  if (settled) interruptedWriters.delete(interruptionKey(key, writer));
  return settled;
}

// Only previous backend instances or explicitly interrupted submissions.
// A different live writer may still be sending. This grants no replay authority.
export function recoveredInputTexts(record, backend) {
  if (!backend || !record || record.item.draftUnavailable) return [];
  const scope = runScope(record);
  return (scope && runRows(scope) || []).filter(row => row.backend !== backend || isInterrupted(scope, row))
    .flatMap(row => row.texts).filter(text => text.trim());
}

// Capture row identities, not just text: another writer may submit identical
// words while a confirmation is open. Live pending rows are never offered.
// null means empty/unbound; undefined means storage could not be read.
export function captureRecoveredInputs(record, backend) {
  if (!backend || !record || record.item.draftUnavailable) return null;
  try {
    const key = runScope(record);
    if (!key) return null;
    const state = readRunState(key);
    if (!state?.known) return undefined;
    const { value, rows } = state;
    const saved = rows.filter(row => (row.backend !== backend || isInterrupted(key, row))
      && row.texts.some(text => text.trim()));
    const texts = saved.flatMap(row => row.texts).filter(text => text.trim());
    return texts.length ? { key, backend, value, rows: saved.map(row => JSON.stringify(row)), texts } : null;
  } catch { return undefined; }
}

export function discardRecoveredInputs(record, backend, snapshot) {
  // Invalidate cached cards on refusal too: an external writer may have
  // changed the journal without this window receiving its storage event yet.
  runRevision++;
  if (!snapshot || snapshot.backend !== backend || snapshot.key !== runScope(record)
    || record?.item.draftUnavailable) return 'changed';
  let markerKey = null;
  try {
    const value = localStorage.getItem(snapshot.key);
    if (value !== snapshot.value) return 'changed';
    const current = captureRecoveredInputs(record, backend);
    if (current === undefined) return 'unavailable';
    if (!current || current.value !== value || JSON.stringify(current.rows) !== JSON.stringify(snapshot.rows)) return 'changed';
    // Never rewrite the shared journal here: its final read cannot fence an
    // append in another window. Each immutable marker owns a new key and only
    // hides the exact serialized rows confirmed above. A changed row survives.
    const id = runtimePromptId(), name = snapshot.key + ':discarded:' + id;
    if (localStorage.getItem(name) !== null) return 'unavailable';
    markerKey = name;
    const marker = JSON.stringify({ v: 1, key: snapshot.key, id, rows: snapshot.rows });
    localStorage.setItem(name, marker);
    if (localStorage.getItem(name) !== marker) throw new Error('discard-unconfirmed');
    // Keep markers even after normal writers prune the old journal row: a
    // paused writer can still put that exact row back. This is logical discard,
    // not physical erasure; markers themselves retain the complete row text.
    return 'discarded';
  } catch {
    // Only this attempt's unique key may be rolled back, never the journal or
    // another successful discard. Native setItem failures do not partially write.
    if (markerKey) { try { localStorage.removeItem(markerKey); } catch { /* Keep the original journal intact. */ } }
    return 'unavailable';
  }
}

export function interruptPendingRun(record, requestId) {
  const key = runScope(record), rows = runRows(key);
  if (!rows) return;
  const writer = runWriter(record, requestId);
  let changed = false;
  for (const row of rows) {
    if (row.writer === writer && !row.interrupted) row.interrupted = changed = true;
  }
  if (changed && !writeRuns(key, rows)) {
    if (interruptedWriters.size >= 256) interruptedWriters.delete(interruptedWriters.values().next().value);
    interruptedWriters.add(interruptionKey(key, writer));
    runRevision++;
  }
}

export function interruptedRuns(record, backend) {
  if (!backend) return null;
  const key = runScope(record), owner = record?.owner;
  const rows = runRows(key)?.filter(row => {
    if (row.backend !== backend || isInterrupted(key, row) || !owner || record.item.lifecycle === 'error') return true;
    let writer;
    try { writer = JSON.parse(row.writer); } catch { return true; }
    if (!Array.isArray(writer) || writer[0] !== owner.backendInstance
      || writer[1] !== owner.runtimeId || writer[2] !== owner.runtimeGeneration) return true;
    if (writer[3] && record.activePromptId) return writer[3] !== record.activePromptId;
    // A terminal without attribution cannot safely retire any particular
    // request. Surface the uncertainty once the writer is no longer active.
    return record.item.activity === 'idle' && record.settled === true && !record.activePromptId;
  });
  return rows?.length ? { key, texts: rows.flatMap(row => row.texts) } : null;
}

// Optional plain-text copy from the existing session menu. No journal
// mutations, executable payload, approval or insertion in the live composer.
export function savedRuntimeInputs(record, backend) {
  if (!record || record.item.draftUnavailable) return '';
  const { item } = record, texts = interruptedRuns(record, backend)?.texts || [];
  const legacy = legacyProjectKey(item);
  if (legacy && readDraftText(legacy + ':first-send') === item.conversationId) texts.push(restoreRuntimeDraft(legacy));
  if (!item.projectDraft && pendingProjectDraftSend(item) === item.conversationId) texts.push(restoreRuntimeDraft(projectRuntimeDraftKey(item)));
  return texts.filter(Boolean).join('\n\n');
}
