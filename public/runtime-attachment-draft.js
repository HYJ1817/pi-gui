/* P2：Runtime 并行会话**已上传附件草稿**的元数据持久化与恢复。
 *
 * ---------- 为什么只持久化元数据 ----------
 *
 * 附件正文可能几 MB 到 32 MB，localStorage 配额不是为它准备的；而且文件字节
 * 在上传时已经由服务端在**同一会话守卫授权下**落盘（.uploads/）。所以这里
 * 只记「哪个会话的哪个已上传附件」，重启后通过 /api/upload/rehydrate 按同一
 * 授权把正文/图片字节重新取回。服务端文件被清理时如实降级（恢复不了的条目
 * 静默丢弃并计数），不假装附件还在。
 *
 * ---------- 安全边界 ----------
 *
 * - key 复用 runtimeDraftKey 的稳定 locator（projectId/workspaceId/epoch/
 *   conversationId/nativeSessionId 全部后端证明过），绝不写入公共空身份。
 * - 只记 serverId/name/size/mimeType/kind —— 不记正文、不记 dataUrl、不记路径。
 * - 恢复只接受服务端以 ok:true 返回的条目，客户端元数据不能自证内容。
 */

const PREFIX = 'pi-gui.attach-draft.v1:runtime:';
const MAX_ENTRIES_PER_SESSION = 8;

function storage() {
  try { return window.localStorage; } catch { return null; }
}

export function attachmentDraftKey(draftKey) {
  return typeof draftKey === 'string' && draftKey ? PREFIX + draftKey : null;
}

/** 把一个已就绪附件压成可持久化的最小元数据；未就绪/失败的附件没有恢复价值。 */
function metaOf(attachment) {
  if (!attachment?.serverId || attachment.loading || attachment.uploadFailed) return null;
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
    const items = (attachments || []).map(metaOf).filter(Boolean).slice(0, MAX_ENTRIES_PER_SESSION);
    if (!items.length) { store.removeItem(key); return true; }
    store.setItem(key, JSON.stringify({ v: 1, items }));
    return true;
  } catch {
    /* 配额或隐私模式下写不进：附件恢复是增强，不是承诺 —— 失败静默降级，
     * 附件本体仍在内存里可用。 */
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
    return parsed.items.filter(item => typeof item?.serverId === 'string'
      && /^[0-9a-f]{24}_[^\\/]{1,140}$/.test(item.serverId)).slice(0, MAX_ENTRIES_PER_SESSION);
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

/**
 * 用服务端 rehydrate 的结果重建附件对象。
 * 只有服务端确认存在的条目才恢复；图片字节回来时恢复成原生图像附件。
 */
export function attachmentFromRehydrated(result) {
  if (!result?.ok) return null;
  const attachment = {
    id: 'attachment-restored-' + result.serverId,
    name: result.name,
    size: result.size,
    mimeType: result.dataUrl ? result.dataUrl.slice(5, result.dataUrl.indexOf(';')) : '',
    kind: result.dataUrl ? 'image' : result.kind || 'binary',
    loading: false,
    serverId: result.serverId,
  };
  if (result.dataUrl) attachment.dataUrl = result.dataUrl;
  for (const key of ['path', 'text', 'chars', 'pages', 'truncated', 'note']) {
    if (Object.hasOwn(result, key)) attachment[key] = result[key];
  }
  return attachment;
}
