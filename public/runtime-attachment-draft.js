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
 * - 只记 serverId/name/size/mimeType/kind —— 不记正文、不记 dataUrl、不记路径。
 * - 恢复只接受服务端以 ok:true 返回的条目，客户端元数据不能自证内容。
 */

import { attachmentMimeType, nativeImageMime } from './attachment-types.js';

const PREFIX = 'pi-gui.attach-draft.v1:runtime:';

function storage() {
  try { return window.localStorage; } catch { return null; }
}

export function attachmentDraftKey(draftKey) {
  return typeof draftKey === 'string' && draftKey ? PREFIX + draftKey : null;
}

/** 已上传的恢复占位也要保存，直到用户主动移除。 */
function metaOf(attachment) {
  if (!attachment?.serverId || (!attachment.restore && (attachment.loading || attachment.uploadFailed))) return null;
  return {
    serverId: attachment.serverId,
    name: typeof attachment.name === 'string' ? attachment.name.slice(0, 140) : 'file',
    size: Number.isFinite(attachment.size) ? attachment.size : 0,
    mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : '',
    kind: typeof attachment.kind === 'string' ? attachment.kind : 'binary',
  };
}

/** 持久化当前附件列表的元数据。空列表清除持久副本（发送成功后正好走这条路）。 */
export function saveAttachmentDraft(draftKey, attachments) {
  const key = attachmentDraftKey(draftKey);
  if (!key) return false;
  const store = storage();
  if (!store) return false;
  try {
    const items = (attachments || []).map(metaOf).filter(Boolean);
    if (!items.length) { store.removeItem(key); return true; }
    store.setItem(key, JSON.stringify({ v: 1, items }));
    return true;
  } catch {
    // The caller reports storage failure while the attachments remain usable.
    return false;
  }
}

/** 读取持久化的附件元数据（不验证服务端是否还有文件 —— 那是 rehydrate 的职责）。 */
export function readAttachmentDraft(draftKey) {
  const key = attachmentDraftKey(draftKey);
  if (!key) return [];
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (parsed?.v !== 1 || !Array.isArray(parsed.items)) { store.removeItem(key); return []; }
    const unique = new Map();
    for (const item of parsed.items) {
      if (typeof item?.serverId === 'string' && /^[0-9a-f]{24}_[^\\/]{1,140}$/.test(item.serverId)
        && !unique.has(item.serverId)) unique.set(item.serverId, item);
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

/** 清除持久副本（发送成功 / 身份变化后由调用方决定）。 */
export function clearAttachmentDraft(draftKey) {
  const key = attachmentDraftKey(draftKey);
  if (!key) return false;
  const store = storage();
  if (!store) return false;
  try { store.removeItem(key); return true; } catch { return false; }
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
