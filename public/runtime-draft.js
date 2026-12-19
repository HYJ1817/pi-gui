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

/** Legacy project slots still use their workspace key. Explicit peer drafts
 * have a durable GUI conversation ID and keep their own first-send record. */
export function projectRuntimeDraftKey(item) {
  const workspace = item?.workspace;
  if (item?.draftUnavailable || item?.kind !== 'project' || !isValidIdentity(workspace?.workspaceId) || !isValidIdentity(workspace?.workspaceEpoch)) return null;
  const parts = [workspace.workspaceId, workspace.workspaceEpoch];
  if (item.independentDraft === true) {
    if (!isValidIdentity(item.conversationId)) return null;
    parts.push(item.conversationId);
  }
  return RUNTIME_DRAFT_PREFIX + 'new-project:' + parts.map(encodeURIComponent).join(':');
}

function firstSendKey(item) {
  const key = projectRuntimeDraftKey(item);
  return key && key + ':first-send';
}

export function pendingProjectDraftSend(item) {
  const id = readDraftText(firstSendKey(item));
  return /^[\da-f-]{36}$/.test(id) ? id : null;
}

export function beginProjectDraftSend(item) {
  const key = firstSendKey(item);
  if (!key || !/^[\da-f-]{36}$/.test(item.conversationId) || pendingProjectDraftSend(item)) return false;
  if (writeDraftText(key, item.conversationId)) return true;
  removeDraft(key);
  return false;
}

export function finishProjectDraftSend(item, expectedId) {
  if (expectedId && pendingProjectDraftSend(item) === expectedId) removeDraft(firstSendKey(item));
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
    const raw = key && localStorage.getItem(key);
    // Only a missing key is an empty list. An unreadable list cannot
    // authorize an overwrite or a dismissal of older review copies.
    if (raw === null) return [];
    if (!raw || raw.length > DRAFT_MAX_CHARS * 6 + 4096) return null;
    const rows = JSON.parse(raw);
    return Array.isArray(rows) && rows.every(row => isValidIdentity(row?.backend)
      && isValidIdentity(row?.writer) && Array.isArray(row.texts)
      && row.texts.every(text => typeof text === 'string')) ? rows : null;
  } catch { return null; }
}

function writeRuns(key, rows) {
  try {
    if (!key) return false;
    if (!rows.length) {
      localStorage.removeItem(key);
      return localStorage.getItem(key) === null;
    }
    if (rows.reduce((n, row) => n + row.texts.reduce((m, text) => m + text.length, 0), 0) > DRAFT_MAX_CHARS) return false;
    const value = JSON.stringify(rows);
    if (value.length > DRAFT_MAX_CHARS * 6 + 4096) return false;
    localStorage.setItem(key, value);
    return localStorage.getItem(key) === value;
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

function runWriter(record, requestId, approval) {
  const owner = record?.owner;
  if (!owner?.backendInstance || !owner?.runtimeId || !owner?.runtimeGeneration
    || owner.conversationId !== record.item?.conversationId) return null;
  const parts = [owner.backendInstance, owner.runtimeId, owner.runtimeGeneration];
  // Keep old, untagged markers in a separate bucket. A previous request on
  // the very same writer must never be able to remove a newer prompt.
  if (requestId != null) {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(requestId)) return null;
    parts.push(requestId);
    if (approval) parts.push('approval');
  } else if (approval) return null;
  const writer = JSON.stringify(parts);
  return isValidIdentity(writer) ? writer : null;
}

export function markPendingRun(record, text = '', requestId = null, { approval = false } = {}) {
  const key = runScope(record), writer = runWriter(record, requestId, approval);
  if (!key || !writer) return false;
  const rows = runRows(key);
  if (!rows) return false;
  let row = rows.find(entry => entry.writer === writer);
  if (!row) rows.push(row = { backend: record.owner.backendInstance, writer, texts: [] });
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

export function settlePendingRun(record, requestId = null, { approval = false } = {}) {
  const key = runScope(record), writer = runWriter(record, requestId, approval);
  if (!key || !writer) return;
  const rows = runRows(key);
  if (rows?.some(row => row.writer === writer)) writeRuns(key, rows.filter(row => row.writer !== writer));
}

export function interruptPendingRun(record, requestId) {
  const key = runScope(record), rows = runRows(key);
  if (!rows) return;
  const writers = [runWriter(record, requestId, false), runWriter(record, requestId, true)];
  let changed = false;
  for (const row of rows) {
    if (writers.includes(row.writer) && !row.interrupted) row.interrupted = changed = true;
  }
  if (changed) writeRuns(key, rows);
}

export function interruptedRuns(record, backend) {
  if (!backend) return null;
  const key = runScope(record), owner = record?.owner;
  const rows = runRows(key)?.filter(row => {
    if (row.backend !== backend || row.interrupted || !owner || record.item.lifecycle === 'error') return true;
    let writer;
    try { writer = JSON.parse(row.writer); } catch { return true; }
    if (!Array.isArray(writer) || writer[0] !== owner.backendInstance
      || writer[1] !== owner.runtimeId || writer[2] !== owner.runtimeGeneration) return true;
    if (writer[3] && record.activePromptId) return writer[3] !== record.activePromptId;
    // A terminal without attribution cannot safely retire any particular
    // request. Surface the uncertainty once the writer is no longer active.
    return record.item.activity === 'idle' && record.settled === true && !record.activePromptId;
  });
  return rows?.length ? { key, rows, texts: rows.flatMap(row => row.texts),
    restarted: rows.some(row => row.backend !== backend) } : null;
}

export function dismissInterruptedRuns({ key, rows }) {
  // A newer draft, or another window adding to this record, must survive.
  const reviewed = new Set(rows.map(row => JSON.stringify(row)));
  const current = runRows(key);
  return Boolean(current && writeRuns(key, current.filter(row => !reviewed.has(JSON.stringify(row)))));
}
