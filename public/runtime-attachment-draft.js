/* P2：Runtime 并行会话**已上传附件草稿**的元数据持久化与恢复。
 *
 * ---------- 为什么只持久化元数据 ----------
 *
 * 附件正文可能几 MB 到 32 MB，localStorage 配额不是为它准备的；而且文件字节
 * 在上传时已经由服务端在**同一会话守卫授权下**落盘（.uploads/）。所以这里
 * 只记「哪个会话的哪个已上传附件」。重启后恢复元数据及可内联的正文，
 * 图片等原始字节按需读取。失败条目由托盘保留为待处理状态。
 *
 * ---------- 安全边界 ----------
 *
 * - key 复用 runtimeDraftKey 的稳定 locator（projectId/workspaceId/epoch/
 *   conversationId/nativeSessionId 全部后端证明过），绝不写入公共空身份。
 * - 首发前只在当前窗口记住后端已登记的项目草稿，绑定后端实例和确切会话。
 * - 只记 serverId/name/size/mimeType/kind —— 不记正文、不记 dataUrl、不记路径。
 * - 恢复只接受服务端以 ok:true 返回的条目，客户端元数据不能自证内容。
 */

import { attachmentMimeType, nativeImageMime } from './attachment-types.js';

const PREFIX = 'pi-gui.attach-draft.v1:runtime:';

const TEMP = 'new-project:';
const INDEPENDENT = 'independent-project:';
const provisional = key => key.startsWith(TEMP) || key.startsWith(INDEPENDENT);
// Temporary window receipts only; never discard a larger native v1 draft.
const MAX_ITEMS = 128;
const MAX_RAW = 128 * 1024;
const MAX_AGE = 24 * 60 * 60 * 1000;
const validIdentity = value => typeof value === 'string' && value.length <= 512 && Boolean(value.trim()) && !/[\x00-\x1f/\\]/.test(value);
const validId = id => typeof id === 'string' && /^[a-f0-9]{24}_[^\x00-\x1f<>:"/\\|?*]{1,120}$/u.test(id) && !/[. ]$/.test(id);

// The text draft may follow a project. Upload receipts never do: the
// server only authorizes the exact conversation and workspace that sent it.
export function provisionalAttachmentKey(record, backendInstance, { binding = false } = {}) {
  const item = record?.item, owner = record?.owner, ws = item?.workspace;
  if (item?.kind !== 'project' || item.draftUnavailable || !binding && (item.projectDraft !== true || item.provisional !== true || item.hasHistory === true)) return null;
  const scope = { backendInstance, projectId: ws?.projectId, workspaceId: ws?.workspaceId,
    workspaceEpoch: ws?.workspaceEpoch, conversationId: item.conversationId };
  if (!Object.values(scope).every(validIdentity) || owner && !Object.keys(scope).every(key => owner[key] === scope[key])) return null;
  if (item.nativeSessionId && owner?.sessionId && item.nativeSessionId !== owner.sessionId) return null;
  // Only a separately indexed conversation has a restart-stable draft ID.
  // The server still verifies the original upload receipt and workspace
  // epoch before a restored item can be sent or used as a preview.
  try {
    if (item.independentDraft === true || item.reusableDraft === true) {
      return INDEPENDENT + [scope.projectId, scope.workspaceId, scope.workspaceEpoch, scope.conversationId]
        .map(encodeURIComponent).join(':');
    }
    return TEMP + Object.values(scope).map(encodeURIComponent).join(':');
  } catch { return null; }
}

function storage(draftKey) {
  if (!draftKey) return null;
  try { return draftKey.startsWith(TEMP) ? window.sessionStorage : window.localStorage; } catch { return null; }
}

export function attachmentDraftKey(draftKey) {
  return typeof draftKey === 'string' && draftKey ? PREFIX + draftKey : null;
}

function metaOf(item) {
  if (!validId(item?.serverId)) return null;
  // Whitelist on the way back in too. Untrusted browser state cannot restore
  // a path, file, preview URL, contents or its own permission to send.
  return {
    serverId: item.serverId,
    name: typeof item.name === 'string' && item.name && !/[\x00-\x1f/\\]/.test(item.name) ? item.name.slice(0, 140) : item.serverId.slice(25),
    size: Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= 32 * 1024 * 1024 ? item.size : 0,
    mimeType: typeof item.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(item.mimeType) ? item.mimeType.slice(0, 128) : '',
    kind: ['image', 'text', 'binary'].includes(item.kind) ? item.kind : 'binary',
  };
}

// Incomplete uploads have no server receipt. Persist only a missing-file
// marker; on reload it prevents sending the text alone without a decision.
export function saveAttachmentDraft(draftKey, attachments) {
  const key = attachmentDraftKey(draftKey), store = storage(draftKey);
  if (!key || !store) return false;
  if (!attachments?.length) return clearAttachmentDraft(draftKey);
  const temporary = provisional(draftKey), payload = { v: 1, items: [] };
  if (temporary) payload.at = Date.now();
  try {
    if (temporary && attachments.length > MAX_ITEMS) throw Error('draft_limit');
    for (const item of attachments) {
      const meta = item?.restore || !item?.loading && !item?.uploadFailed ? metaOf(item) : null;
      if (meta) payload.items.push(meta);
      else payload.missing = true;
    }
    const raw = JSON.stringify(payload);
    if (temporary && raw.length > MAX_RAW) throw Error('draft_limit');
    store.setItem(key, raw);
    return true;
  } catch {
    // Never silently restore only the prefix that happened to fit.
    if (temporary) {
      try { store.setItem(key, JSON.stringify({ v: 1, at: Date.now(), items: [], missing: true })); } catch { /* caller warns */ }
    }
    return false;
  }
}

export function readAttachmentSnapshot(draftKey) {
  const key = attachmentDraftKey(draftKey), store = storage(draftKey);
  if (!key) return { items: [] };
  let raw;
  try { raw = store.getItem(key); } catch { return { items: [], unavailable: true }; }
  if (raw === null) return { items: [] };
  const temporary = provisional(draftKey);
  try {
    if (!raw || temporary && raw.length > MAX_RAW) throw Error('draft_limit');
    const value = JSON.parse(raw);
    if (value?.v !== 1 || !Array.isArray(value.items) || temporary && value.items.length > MAX_ITEMS) throw Error('invalid_draft');
    if (temporary && (!Number.isSafeInteger(value.at) || value.at > Date.now()
      || Date.now() - value.at > MAX_AGE)) throw Error('expired_draft');
    const unique = new Map();
    let missing = value.missing === true;
    for (const item of value.items) {
      const meta = metaOf(item);
      if (!meta) missing = true;
      else if (!unique.has(meta.serverId)) unique.set(meta.serverId, meta);
    }
    return { items: [...unique.values()], missing };
  } catch {
    clearAttachmentDraft(draftKey);
    return { items: [], missing: true };
  }
}

export function readAttachmentDraft(draftKey) {
  return readAttachmentSnapshot(draftKey).items;
}

export function clearAttachmentDraft(draftKey) {
  const key = attachmentDraftKey(draftKey), store = storage(draftKey);
  if (!key || !store) return false;
  try { store.removeItem(key); return true; } catch { return false; }
}

// A late ACK can outlive this renderer. Never erase a newer attachment draft.
export function clearAcceptedAttachments(draftKey, sent) {
  const saved = readAttachmentSnapshot(draftKey);
  if (saved.unavailable) return false;
  if (!saved.items.length && !saved.missing) return true;
  if (saved.missing || saved.items.length !== sent.length || !saved.items.every((item, i) => item.serverId === sent[i].serverId)) return false;
  return clearAttachmentDraft(draftKey);
}

/** A restored image has verified media metadata. Its bytes stay on disk until needed. */
export function attachmentFromRehydrated(result, displayMime) {
  if (!result?.ok || (result.kind === 'image' && !nativeImageMime('', result.mimeType))) return null;
  const attachment = {
    id: 'attachment-restored-' + result.serverId,
    name: result.name,
    size: result.size,
    mimeType: attachmentMimeType(result.name, result.mimeType || displayMime),
    kind: result.kind || 'binary',
    loading: false,
    serverId: result.serverId,
  };
  for (const key of ['path', 'text', 'chars', 'pages', 'truncated', 'note', 'error']) {
    if (Object.hasOwn(result, key)) attachment[key] = result[key];
  }
  return attachment;
}
