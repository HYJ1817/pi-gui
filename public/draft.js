/* P24 未发送草稿的恢复（workspace / session 隔离）。
 *
 * ---------- 存什么，不存什么（这是本模块存在的全部理由）----------
 *
 * **只存一段纯文本**：`{ v: 1, text, at }`。
 *
 * 明确**不存**：
 *   - 附件对象。它们带着 `dataUrl`（整张图的 base64）、`text`（抽取出来的正文）、
 *     `path`（本机绝对路径）—— 那是二进制与用户数据，不属于 localStorage。
 *   - 任何 token / cookie / 网页内容 / MCP-OAuth 凭据引用。
 *   - 会话文件绝对路径。key 里用的是**哈希**，不是路径原文。
 *
 * `tests/daily-use.cjs` 会直接断言「写进去的 JSON 只有这三个字段」——
 * 以后谁想往草稿里塞附件，那条断言当场红。
 *
 * ---------- key 的构成与版本 ----------
 *
 *   `pi-gui.draft.v1:<workspaceHash>:<sessionHash>`
 *
 *   workspaceHash = 当前项目路径的 FNV-1a 哈希（**不是路径原文**）
 *   sessionHash   = pi 会话 id 的哈希；拿不到会话身份时用 `nosession`
 *
 * 换项目 / 换会话 → key 变 → 读到的是**那一条**草稿，而不是上一条的。
 * 加 `v1` 是为了将来改结构时能一次性丢弃旧格式，而不是把两种格式混着读。
 *
 * ---------- 什么时候写、什么时候清 ----------
 *
 * - 输入时**防抖写**（400ms）；切换身份前立刻 flush 一次。
 * - 发送成功 → 清掉（`rpc.submit()` 调 `clearDraft()`）。
 * - 用户手动清空输入框 → 空文本**不落盘**，同时删掉旧 key（不留幽灵草稿）。
 * - 显式清空（`clearDraft()`）随时可用。
 * - 超限或写入失败时不截断；清除旧持久副本、页内暂存并就地提示。
 */
import { $, el, S } from './state.js';
import { onUiLanguageChange, uiText } from './ui-language.js';

export const DRAFT_PREFIX = 'pi-gui.draft.';
export const DRAFT_VERSION = 1;
/** 持久化上限（UTF-16 码元）；只允许保存完整文本。 */
export const DRAFT_MAX_CHARS = 128 * 1024;
// Classic 不限制输入或发送长度；仅兜底暂存与 Runtime 输入框同等长度的整稿。
const DRAFT_WINDOW_MAX_CHARS = 256 * 1024;
/** 防抖窗口。 */
export const DRAFT_SAVE_DEBOUNCE_MS = 400;

/** FNV-1a 32 位：只用于「同一性」，不是密码学哈希，也不需要是。 */
export function hashKey(value) {
  const text = String(value == null ? '' : value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** 当前 workspace 的哈希（没有项目时是 `noproj`）。 */
export function workspaceHash() {
  const cwd = S.cwd || '';
  return cwd ? hashKey(cwd) : 'noproj';
}

/** 当前会话的哈希（pi 还没应答时是 `nosession`）。 */
export function sessionHash() {
  const id = S.state?.sessionId || S.localUsage?.sessionId || '';
  return id ? hashKey(id) : 'nosession';
}

export function draftKey(ws = workspaceHash(), session = sessionHash()) {
  return `${DRAFT_PREFIX}v${DRAFT_VERSION}:${ws}:${session}`;
}

/* ---------- 存储层（所有 localStorage 访问都包了 try/catch）---------- */

// 超出持久化上限或存储被拒绝时只在本页按原身份暂存纯文本。
// 不含附件，刷新即丢弃；持久化恢复成功或显式清空后移除。
const transientDrafts = new Map();

/** 只标记该身份、该版本的页内草稿；视图重新挂载不依赖上一次写入回调。 */
export function isMemoryOnlyDraft(key, text) {
  return Boolean(key && text && transientDrafts.get(key) === text);
}

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

// Recovery must distinguish a proven empty slot from a failed read or an
// unrecognized draft. Do not parse, repair or remove a different writer's data.
export function draftSlotEmpty(key) {
  if (!key || transientDrafts.has(key)) return false;
  try { return storage()?.getItem(key) === null; } catch { return false; }
}

/** 读一条草稿的文本（读不到/格式不对/版本不对 → ''）。 */
export function readDraftText(key) {
  if (transientDrafts.has(key)) return transientDrafts.get(key);
  const store = storage();
  if (!store || !key) return '';
  let raw = null;
  try {
    raw = store.getItem(key);
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const data = JSON.parse(raw);
    if (!data || data.v !== DRAFT_VERSION || typeof data.text !== 'string') return '';
    if (data.text.length > DRAFT_MAX_CHARS) {
      removeDraft(key);
      return '';
    }
    return data.text;
  } catch {
    return '';
  }
}

/** 写一条草稿。空文本 = 删除（不留幽灵草稿）。返回真正写下的 payload 或 null。 */
export function writeDraftText(key, text) {
  if (!key) return null;
  const value = typeof text === 'string' ? text : '';
  if (value.length > DRAFT_MAX_CHARS || !value.trim()) {
    removeDraft(key);
    if (value.length <= DRAFT_WINDOW_MAX_CHARS && value.trim()) transientDrafts.set(key, value);
    return null;
  }
  const store = storage();
  if (!store) {
    transientDrafts.set(key, value);
    return null;
  }
  const payload = { v: DRAFT_VERSION, text: value, at: Date.now() };
  try {
    store.setItem(key, JSON.stringify(payload));
    transientDrafts.delete(key);
  } catch {
    // 例如以较长新稿覆盖旧稿时配额不足，不应在刷新后把旧稿当成最新输入。
    removeDraft(key);
    transientDrafts.set(key, value);
    return null;
  }
  return payload;
}

export function removeDraft(key) {
  if (!key) return;
  transientDrafts.delete(key);
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // 禁止删除时即使旧副本仍在，也不在本页复活；能覆盖时使旧记录失效。
    try { store.setItem(key, ''); } catch { transientDrafts.set(key, ''); }
  }
}

/* ---------- 与输入框的绑定 ---------- */

/* 上一次归档的文本；换身份时用它判断是否还有防抖窗口内的输入要保存。 */
let lastSavedText = '';
let currentKey = null;
let timer = null;
let installed = false;
// Fallback can outlive the submit call. Count edits across the full round,
// including typing that brings the input back to its original value.
let editRevision = 0;
export function draftEditRevision() { return editRevision; }

// Keep a displaced, unconfirmed input separate from the editable draft.
// Session storage is scoped to this window and survives a renderer reload.
const displaced = new Map();
function readReview(key) {
  if (displaced.has(key)) return displaced.get(key);
  try { return { value: sessionStorage.getItem(key + ':unconfirmed') || '' }; }
  catch { return { value: '', unread: true }; }
}
function saveReview(key, value, unread = false) {
  const storageKey = key + ':unconfirmed';
  // Never replace or dismiss an unseen older copy. This overlay contains
  // only the new input. Once reviewed, reveal the older copy separately.
  if (unread) {
    if (value) displaced.set(key, { value, unread });
    else displaced.delete(key);
    refreshClassicDraftNotice();
    return;
  }
  try {
    if (value) sessionStorage.setItem(storageKey, value);
    else sessionStorage.removeItem(storageKey);
    if ((sessionStorage.getItem(storageKey) || '') !== value) throw Error('review_unconfirmed');
    displaced.delete(key);
  } catch {
    // Keep the complete replacement in this renderer. The previous durable
    // copy may still be all a reload can recover, even after a failed clear.
    displaced.set(key, { value });
  }
  refreshClassicDraftNotice();
}

// A reload can end the page before either the HTTP reply or Pi's receipt.
// Preserve the displaced text before the editor's next save overwrites it.
export function watchClassicDraft(key, text, onOverflow) {
  if (!text.trim()) return () => {};
  let saved = false, finished = false, previous, snapshot, unread;
  const preserve = () => {
    if (saved) return;
    saved = true;
    ({ value: previous, unread } = readReview(key));
    if (previous === text) {
      if (displaced.has(key)) saveReview(key, text, unread);
      return;
    }
    const combined = previous ? previous + '\n\n' + text : text;
    if (combined.length > DRAFT_WINDOW_MAX_CHARS) return onOverflow();
    snapshot = combined;
    saveReview(key, snapshot, unread);
  };
  const onEdit = () => {
    if (liveKey() === key && el.input.value !== text) preserve();
  };
  const onStorage = event => {
    if (event.key === key && readDraftText(key) !== text) preserve();
  };
  el.input.addEventListener('input', onEdit);
  window.addEventListener('storage', onStorage);
  return (accepted, changed) => {
    if (finished) return;
    finished = true;
    el.input.removeEventListener('input', onEdit);
    window.removeEventListener('storage', onStorage);
    if (!accepted && changed) preserve();
    // An explicit dismissal or a newer record wins over a late receipt.
    if (accepted && snapshot && readReview(key).value === snapshot) saveReview(key, previous, unread);
  };
}

function refreshClassicDraftNotice() {
  const notice = $('classicDraftNotice');
  if (!notice || !el.input) return;
  const text = el.input.value;
  let message = '';
  if (text.length > DRAFT_WINDOW_MAX_CHARS) {
    message = uiText('草稿超过窗口暂存上限，切换会话或刷新前请复制完整文本。', 'Draft too long to keep in this window. Copy it before switching sessions or refreshing.');
  } else if (text.length > DRAFT_MAX_CHARS) {
    message = uiText('草稿超过本地恢复上限，刷新前请复制完整文本。', 'This draft exceeds the local recovery limit. Copy the full text before refreshing.');
  } else if (isMemoryOnlyDraft(currentKey, text)) {
    message = uiText('草稿仅在本次窗口保留，刷新前请复制完整文本。', 'This draft is kept only in this window. Copy the full text before refreshing.');
  }
  const key = currentKey || liveKey(), { value: original, unread } = readReview(key);
  if (unread && !original) {
    message = [message, uiText('无法读取未确认原文，请先核对会话。', 'Could not read unconfirmed input. Check the session first.')].filter(Boolean).join(' ');
  } else if (displaced.has(key)) {
    const warning = original
      ? uiText('未确认原文未能完整保存，刷新前请复制原文。', 'Could not save all unconfirmed input. Copy it before refreshing.')
      : uiText('未能清除已保存的原文，刷新后可能再次显示。', 'Could not clear saved input. It may reappear after a reload.');
    message = [message, warning].filter(Boolean).join(' ');
  }
  notice.hidden = !message && !original;
  if (!original) {
    if (notice.textContent !== message) notice.textContent = message;
    return;
  }
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = uiText('查看未确认发送的原文', 'Review unconfirmed input');
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.className = 'ds-input';
  field.setAttribute('aria-label', summary.textContent);
  field.value = original;
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'btn ghost tiny';
  done.textContent = uiText('已核对，清除记录', 'Checked, clear record');
  done.onclick = () => {
    if (readReview(key).value !== original) return;
    saveReview(key, '', unread);
  };
  details.open = Boolean(notice.querySelector('details[open]'));
  details.append(summary, field, done);
  notice.replaceChildren(message, details);
}
onUiLanguageChange(refreshClassicDraftNotice);

/** 现在应该用哪个 key。 */
function liveKey() {
  return draftKey();
}

/** 立刻把输入框内容归档到当前 key。 */
export function flushDraft() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (currentKey === null) currentKey = liveKey();
  const text = el.input ? el.input.value : '';
  if (text !== lastSavedText) writeDraftText(currentKey, text);
  lastSavedText = text;
  refreshClassicDraftNotice();
  return currentKey;
}

// A rapid Enter can precede the debounce. Commit only a local edit here.
// A page merely displaying a draft must not overwrite a newer peer copy.
export function flushPendingDraft() {
  if (timer && currentKey === liveKey()) flushDraft();
}

function scheduleSave() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    flushDraft();
  }, DRAFT_SAVE_DEBOUNCE_MS);
}

/**
 * 身份（workspace / session）可能变了 —— 重新对齐草稿。
 *
 * 规则：
 *   - 先把「还在输入框里、尚未归档」的字归到**旧** key（避免丢字）；
 *   - key 没变 → 什么都不做；
 *   - key 变了 → 旧文本已归档，用新 key 的草稿填充输入框。
 */
export function draftSync() {
  if (!el.input) return null;
  if (currentKey === null) {
    // 首次：直接绑定到当前身份，并恢复那条草稿
    currentKey = liveKey();
    const restored = readDraftText(currentKey);
    if (restored && !el.input.value) el.input.value = restored;
    lastSavedText = el.input.value;
    refreshClassicDraftNotice();
    return currentKey;
  }
  const next = liveKey();
  if (next === currentKey) return currentKey;

  // 身份变了：先把旧身份的字归档（用户可能还没来得及等防抖）
  const live = el.input.value;
  if (live !== lastSavedText) {
    if (timer) clearTimeout(timer);
    timer = null;
    writeDraftText(currentKey, live);
  } else if (timer) {
    clearTimeout(timer);
    timer = null;
  }

  currentKey = next;
  const restored = readDraftText(next);
  el.input.value = restored;
  lastSavedText = restored;
  refreshClassicDraftNotice();
  return currentKey;
}

/** 发送成功后调用：清掉当前身份的草稿（内存与磁盘）。 */
export function clearDraft(expected) {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (currentKey === null) currentKey = liveKey();
  if (expected === undefined || readDraftText(currentKey) === expected) removeDraft(currentKey);
  lastSavedText = el.input ? el.input.value : '';
  refreshClassicDraftNotice();
}

/** 装配：绑定输入监听（写盘）并做一次初始同步（读盘恢复）。 */
export function initDraft() {
  if (installed || !el.input) return false;
  installed = true;
  el.input.addEventListener('input', () => {
    editRevision++;
    if (currentKey === null) currentKey = liveKey();
    // 跨过上限时立即撤掉旧快照并取消待写的短稿，不能等到刷新或切换才提示。
    if (el.input.value.length > DRAFT_MAX_CHARS && lastSavedText.length <= DRAFT_MAX_CHARS) {
      flushDraft();
    } else {
      refreshClassicDraftNotice();
      scheduleSave();
    }
  });
  /* 关页面前 flush —— 防抖窗口里的最后几个字不该丢。 */
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      try {
        flushDraft();
      } catch {
        /* 关页面路径上不抛 */
      }
    });
  }
  draftSync();
  return true;
}

/** 只给测试用：复位模块内部状态（不动磁盘）。 */
export function resetDraftState() {
  if (timer) clearTimeout(timer);
  timer = null;
  currentKey = null;
  lastSavedText = '';
  installed = false;
  transientDrafts.clear();
}
