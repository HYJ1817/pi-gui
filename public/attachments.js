/* Attachment intake and message assembly. Pi RPC still receives message plus
 * optional ImageContent; a local preview never implies native model support.
 * PDF/DOCX/text extraction and controlled file storage remain server-owned. */
import { el, S } from './state.js';
import { fmt, esc } from './util.js';
import { uploadFile } from './api.js';
import { updateSendState, imageInputBlocked } from './composer.js';
import { toast } from './ui/toast.js';
import { uiText } from './ui-language.js';
import { logRendererEvent } from './log-client.js';
import { attachmentMimeType, attachmentFileType, nativeImageMime, sniffImageMime, imageContent, attachmentSendBlocked } from './attachment-types.js';
import { prepareAttachmentPreview, releaseAttachmentPreview, reconcileAttachmentPreviews } from './attachment-preview.js';
import { renderAttachmentTray } from './attachment-view.js';

let attachmentSequence = 0;
let intakeGeneration = 0;
const readers = new Map();
const uploads = new Map();

function fileToDataUrl(file, attachment, signal) {
  if (signal?.aborted) return Promise.reject(new Error('已取消读取'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    readers.set(attachment, reader);
    const finish = (error, value) => {
      readers.delete(attachment);
      signal?.removeEventListener('abort', abort);
      reader.onload = reader.onerror = reader.onabort = null;
      if (error) reject(error); else resolve(value);
    };
    reader.onload = () => finish(null, String(reader.result));
    reader.onerror = () => finish(new Error('图片数据读取失败'));
    reader.onabort = () => finish(new Error('已取消读取'));
    signal?.addEventListener('abort', abort, { once: true });
    reader.readAsDataURL(file);
  });
}

export async function readNativeDraftImage(attachment, file, signal) {
  const dataUrl = await fileToDataUrl(file, attachment, signal);
  const mimeType = sniffImageMime(dataUrl);
  if (!mimeType || mimeType !== attachment.mimeType) throw new Error('图片格式校验失败，请重新添加此附件。');
  return { type: 'image', mimeType, data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
}

export function releaseAttachment(attachment) {
  const reader = readers.get(attachment);
  if (reader) { readers.delete(attachment); reader.abort(); }
  // An invalidated item must not leave a request running against the server.
  const upload = uploads.get(attachment);
  if (upload) { uploads.delete(attachment); upload.abort(); }
  releaseAttachmentPreview(attachment);
}

// Keep one native file selector in the active composer. A pending dialog
// retains the draft it was opened for, even if another composer takes over.
// Some entry points deliver change directly, without a preceding click.
export function bindAttachmentPicker(button, input, capture) {
  let pending = null;
  const current = () => input.isConnected && !button.disabled ? capture() : null;
  button.onclick = () => input.click();
  input.onclick = event => {
    pending = current();
    if (!pending) event.preventDefault();
  };
  input.oncancel = () => { pending = null; };
  input.onchange = () => {
    const accept = pending || current();
    pending = null;
    try { accept?.(input.files); }
    finally { input.value = ''; } // Allow the same file to be selected again.
  };
  return visible => {
    if (!visible) { input.remove(); return; }
    input.id = 'fileInput';
    if (!input.isConnected) button.after(input);
  };
}

export function bindClassicAttachmentPicker() {
  return bindAttachmentPicker(el.btnAttach, el.fileInput, () => {
    const generation = intakeGeneration, workspace = S.workspaceGeneration;
    return files => {
      if (generation === intakeGeneration && workspace === S.workspaceGeneration) handleFiles(files);
    };
  });
}

export function handleFiles(fileList) {
  const generation = intakeGeneration;
  const workspace = S.workspaceGeneration;
  const attachments = S.attachments;
  return intakeAttachments(fileList, {
    attachments,
    owned: () => generation === intakeGeneration && workspace === S.workspaceGeneration,
    contains: attachment => S.attachments.includes(attachment),
    redraw: options => { renderAttachments(options); updateSendState(); },
    imageBlocked: imageInputBlocked,
    remove: removeAttachment,
  });
}

/**
 * Chromium exposes pasted images through DataTransferItemList on some
 * clipboard providers while leaving `clipboardData.files` empty. Keep the
 * extraction in one place so Classic and Runtime consume the same file-only
 * projection and never turn pasted text into an attachment.
 */
export function filesFromDataTransfer(dataTransfer) {
  if (!dataTransfer) return [];
  const files = dataTransfer.files;
  if (files?.length) return [...files];
  const items = dataTransfer.items;
  if (!items?.length) return [];
  const result = [];
  for (const item of [...items]) {
    if (item?.kind !== 'file' || typeof item.getAsFile !== 'function') continue;
    const file = item.getAsFile();
    if (file) result.push(file);
  }
  return result;
}

function notifyImageRejected(notify) {
  const message = uiText('图片未添加。当前模型不支持图片，仍可添加普通文件。',
    'Image not added. This model does not support images. You can still attach other files.');
  notify(message, 'info', { important: true });
}

// The caller owns the draft list and its authority. Selection need not be
// current for intake to finish, only for its projection to redraw.
export async function intakeAttachments(fileList, { attachments, owned, contains = attachment => attachments.includes(attachment),
  redraw, imageBlocked, remove, uploadFileForDraft = uploadFile, previewScope = null, notify = toast,
  deferImageData = false }) {
  if (!owned()) return;
  const pending = [];
  let rejectedImages = false;
  // Reserve the whole selection before awaiting a read/upload. Removing a
  // pending item cannot let the remainder of the batch silently send early.
  for (const file of [...fileList]) {
    if (!file || !Number.isFinite(file.size) || file.size < 0) continue;
    const name = file.name || (String(file.type).startsWith('image/') ? '粘贴的图片.png' : '附件');
    const mimeType = attachmentMimeType(name, file.type);
    const nativeImage = Boolean(nativeImageMime(name, mimeType));
    if (nativeImage && imageBlocked()) { rejectedImages = true; continue; }
    const attachment = { id: 'attachment-' + ++attachmentSequence, name, size: file.size, mimeType, file,
      loading: true, kind: nativeImage ? 'image' : 'unknown' };
    attachments.push(attachment);
    pending.push({ file, attachment, nativeImage });
  }
  if (rejectedImages) notifyImageRejected(notify);
  redraw({ animateLayout: true });
  const current = attachment => owned() && contains(attachment);

  // Existing sequential upload avoids allocating one decoder/body per item in
  // an arbitrarily large selection. Preview decoding is independent of sending.
  for (const { file, attachment, nativeImage } of pending) {
    if (!current(attachment)) continue;
    if (!file.size) {
      attachment.loading = false; attachment.uploadFailed = true; attachment.error = '文件内容为空';
      redraw(); continue;
    }
    prepareAttachmentPreview(attachment, file, attachmentFileType(attachment.name, attachment.mimeType), () => {
      if (current(attachment)) redraw();
    }, previewScope);
    if (nativeImage && !deferImageData) {
      try {
        const dataUrl = await fileToDataUrl(file, attachment);
        if (!current(attachment)) continue;
        // FileReader uses octet-stream when the browser supplied no MIME. The
        // bytes, not the name or declared MIME, decide the actual wire format.
        const detected = sniffImageMime(dataUrl);
        if (!detected) {
          attachment.error = '文件内容与图片格式不符，将作为文件引用附加';
          logRendererEvent('ui.attachment_failed', { kind: 'image', reason: 'signature_mismatch' });
        } else {
          attachment.mimeType = detected;
          attachment.dataUrl = dataUrl.replace(/^data:[^;,]*;base64,/, `data:${detected};base64,`);
        }
      } catch {
        if (!current(attachment)) continue;
        attachment.error = '图片数据读取失败，保留原文件引用';
        logRendererEvent('ui.attachment_failed', { kind: 'image', reason: 'read_failed' });
      }
    }
    if (!current(attachment)) continue;
    if (nativeImage && imageBlocked()) {
      notifyImageRejected(notify);
      remove(attachment.id);
      continue;
    }
    const upload = new AbortController();
    uploads.set(attachment, upload);
    try {
      const result = await uploadFileForDraft(file, attachment.name, { signal: upload.signal });
      if (!current(attachment)) continue;
      if (!result.ok) throw new Error(result.error || '上传失败，请移除后重新添加');
      // Keep client identity and original File metadata. Server name is the
      // sanitized storage component, not necessarily the full displayed name.
      attachment.serverId = result.id;
      for (const key of ['path', 'text', 'chars', 'pages', 'truncated', 'note']) {
        if (Object.hasOwn(result, key)) attachment[key] = result[key];
      }
      if (deferImageData) {
        // The server verified the saved bytes. Keep the original File and
        // encode it only when Pi needs the Native ImageContent.
        if (result.mimeType) attachment.mimeType = result.mimeType;
        attachment.kind = result.kind || 'binary';
      } else {
        // Classic keeps its existing draft wire shape.
        attachment.kind = nativeImage && attachment.dataUrl ? 'image' : result.kind === 'image' ? 'binary' : result.kind || 'binary';
      }
      attachment.loading = false;
      if (result.error && !attachment.error) attachment.error = result.error;
    } catch (error) {
      if (!current(attachment)) continue;
      attachment.loading = false;
      attachment.uploadFailed = true;
      attachment.error = error.message || '上传失败，请移除后重新添加';
      logRendererEvent('ui.attachment_failed', { kind: nativeImage ? 'image' : 'text', reason: 'upload_failed' });
    } finally {
      uploads.delete(attachment);
    }
    redraw();
  }
}

export function discardAttachment(attachments, id) {
  const index = attachments.findIndex(attachment => attachment.id === id);
  if (index < 0) return false;
  const [attachment] = attachments.splice(index, 1);
  releaseAttachment(attachment);
  return true;
}

export function removeAttachment(id) {
  discardAttachment(S.attachments, id);
  renderAttachments({ animateLayout: true }); updateSendState();
}

export function renderAttachments({ animateLayout = false } = {}) {
  reconcileAttachmentPreviews(S.attachments);
  if (!el.attachTray) return;
  const notice = document.getElementById('classicAttachmentNotice');
  if (notice) notice.hidden = !S.attachments.length;
  renderAttachmentTray(el.attachTray, S.attachments, {
    imageBlocked: imageInputBlocked(), remove: removeAttachment, emptyFocus: el.btnAttach, animateLayout,
  });
}

// Classic has no durable upload authority. Hold only already-submitted
// entries in this renderer, never a URL/path in browser storage. A verified
// get_state for the same session is required before showing the tray again.
const submittedOwner = new WeakMap();
const parkedUploads = new Map();
function classicUploadOwner(sessionId) {
  if (!sessionId || !S.cwd || !S.bridgeInstance || !Number.isInteger(S.bridgeRun)) return null;
  return JSON.stringify([S.cwd, S.workspaceGeneration, S.bridgeInstance, S.bridgeRun, sessionId]);
}
export function retainSubmittedUploads(files) {
  const owner = classicUploadOwner(S.state?.sessionId);
  if (owner) for (const file of files) submittedOwner.set(file, owner);
}
export function acceptSubmittedUploads(files) {
  for (const file of files) submittedOwner.delete(file);
  for (const [owner, parked] of parkedUploads) {
    const remaining = parked.filter(file => !files.includes(file));
    if (remaining.length) parkedUploads.set(owner, remaining);
    else parkedUploads.delete(owner);
  }
}
export function restoreSubmittedUploads(sessionId) {
  const owner = classicUploadOwner(sessionId);
  const files = parkedUploads.get(owner);
  if (!files || S.switching || S.legacyOwner?.sessionId && S.legacyOwner.sessionId !== sessionId) return;
  parkedUploads.delete(owner);
  for (const file of files) {
    if (S.attachments.includes(file)) continue;
    S.attachments.push(file);
    if (file.file) prepareAttachmentPreview(file, file.file, attachmentFileType(file.name, file.mimeType), () => {
      if (S.attachments.includes(file)) renderAttachments();
    });
  }
  renderAttachments(); updateSendState();
}

function resetAttachmentIntake(event) {
  intakeGeneration++;
  const old = S.attachments;
  S.attachments = [];
  if (event.type === 'pi-gui:workspace-generation') parkedUploads.clear();
  else for (const file of old) {
    const owner = submittedOwner.get(file);
    if (!owner) continue;
    if (!parkedUploads.has(owner)) parkedUploads.set(owner, []);
    parkedUploads.get(owner).push(file);
  }
  old.forEach(releaseAttachment);
  renderAttachments(); updateSendState();
}
// Same boundaries as the existing draft/approval/command surfaces; delayed
// uploads cannot append the rest of a batch into a different conversation.
for (const event of ['pi-gui:workspace-generation', 'pi-gui:session-switch']) {
  document.addEventListener(event, resetAttachmentIntake);
}
window.addEventListener('pagehide', () => {
  /* A hidden page cannot finish intake predictably. Invalidate the generation
   * before releasing anything, so a late read/upload can neither mark an item
   * ready nor create a preview after cleanup. Incomplete items are reported
   * honestly instead of staying in a permanent loading state after bfcache. */
  intakeGeneration++;
  for (const attachment of S.attachments) {
    releaseAttachment(attachment);
    if (attachment.loading) {
      attachment.loading = false;
      attachment.uploadFailed = true;
      attachment.error = '页面已离开，请重新添加此附件';
      delete attachment.file;
    }
  }
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  // Local previews are memory-only and released on pagehide. Rebuild them from
  // the original draft File; uploaded file references themselves are unaffected.
  for (const attachment of S.attachments) {
    const type = attachmentFileType(attachment.name, attachment.mimeType);
    if (attachment.file && !attachment.uploadFailed && (type === 'image' || type === 'video')) {
      prepareAttachmentPreview(attachment, attachment.file, type, () => {
        if (S.attachments.includes(attachment)) renderAttachments();
      });
    }
  }
  renderAttachments(); updateSendState();
});

/* ---------- Message assembly: unchanged Pi protocol ---------- */
// `esc="1"` marks attributes written by the escaping serializer. Messages from
// older builds contain literal filenames, so the decoder must not rewrite them.
export const FILE_BLOCK_RE = /<pi-file name="([^"]*)" meta="([^"]*)"(?: esc="1")?>\n?([\s\S]*?)\n?<\/pi-file>/g;

function fileBlock(name, meta, content) {
  const escaped = esc(name);
  return `<pi-file name="${escaped}" meta="${esc(meta)}"${escaped === name ? '' : ' esc="1"'}>\n${content}\n</pi-file>`;
}

export function buildMessage(text, draft = S.attachments, hasNativeImage = imageContent) {
  const attachments = draft.filter(a => !a.loading && !attachmentSendBlocked(a));
  const images = attachments.filter(hasNativeImage);
  const documents = attachments.filter(a => !hasNativeImage(a));
  const parts = text ? [text] : [];
  if (images.length) parts.push(`【附件】以下 ${images.length} 张图片已作为图像内容提供：` + images.map(a => a.name).join('、'));
  for (const a of documents) {
    if (a.kind === 'text') {
      const meta = [a.pages ? a.pages + ' 页' : '', fmt(a.chars) + ' 字', a.truncated ? '已截断' : ''].filter(Boolean).join(' · ');
      parts.push(fileBlock(a.name, meta, `${a.text || ''}${a.truncated ? '\n…（内容过长，已截断）' : ''}`));
    } else if (a.path) {
      const content = [a.error ? `文本提取未完成：${a.error}` : '', `本机路径：${a.path}`,
        '原文件引用；文件内容未内联到消息中。按需使用可用工具读取，不要假定已读取或理解其内容。'].filter(Boolean).join('\n');
      parts.push(fileBlock(a.name, '文件引用', content));
    }
  }
  return parts.join('\n\n');
}

// External CLIs read uploaded originals with their native tools. Do not claim
// an image was delivered as ImageContent when the wire carries its path.
export function buildNativeAgentMessage(text, draft = S.attachments) {
  if (draft.some(a => a.loading || attachmentSendBlocked(a) || typeof a.path !== 'string' || !a.path)) return null;
  const parts = [buildMessage(text, draft, () => false)];
  for (const a of draft.filter(a => a.kind === 'text')) {
    parts.push(fileBlock(a.name, '原始文件引用', `本机路径：${a.path}\n可按需使用原生工具读取完整原文件。`));
  }
  return parts.filter(Boolean).join('\n\n');
}

export function attachmentImages(draft = S.attachments) {
  return draft.filter(a => !a.loading && !attachmentSendBlocked(a)).map(imageContent).filter(Boolean);
}
