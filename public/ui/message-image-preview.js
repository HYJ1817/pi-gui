/* On-demand native user-message previews. Retain only small thumbnails in
 * the transcript, never an original image or an active request for a stale view. */
import { fetchRuntimeMessageImage } from '../api.js';
import { openFileReference } from '../files-panel.js';
import { MESSAGE_IMAGE_EXTENSIONS } from '../message-image-model.js';
import { inspectImage } from '../file-preview/image.js';

const MAX_ACTIVE_THUMBNAILS = 2;
const THUMBNAIL_EDGE = 128;
let nextId = 0;

async function toThumbnail(blob) {
  const { width, height, mime } = inspectImage(new Uint8Array(await blob.arrayBuffer()));
  if (mime !== blob.type) return null;
  // Extreme aspect ratios should not produce an oversized intermediate bitmap.
  const side = Math.min(width, height);
  const decoded = await createImageBitmap(blob, Math.floor((width - side) / 2), Math.floor((height - side) / 2), side, side,
    { resizeWidth: THUMBNAIL_EDGE, resizeHeight: THUMBNAIL_EDGE, resizeQuality: 'medium' });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = THUMBNAIL_EDGE;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(decoded, 0, 0);
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .84));
  } finally { decoded.close(); }
}

export function createMessageImagePreviews({ scroller, read = fetchRuntimeMessageImage,
  open = openFileReference, thumbnail = toThumbnail } = {}) {
  const tasks = new Map(), waiting = new Set();
  let running = 0;
  const Observer = scroller.ownerDocument.defaultView.IntersectionObserver;
  const observer = typeof Observer === 'function' ? new Observer(entries => {
    for (const entry of entries) {
      const task = tasks.get(entry.target);
      if (!task) continue;
      task.near = entry.isIntersecting;
      if (task.near && task.state === 'pending') waiting.add(task);
      else if (!task.near) waiting.delete(task);
    }
    drain();
  }, { root: scroller, rootMargin: '160px 0px' }) : null;

  function stillCurrent(task) {
    return tasks.get(task.button) === task && task.button.isConnected && scroller.contains(task.button) && task.isCurrent();
  }
  function status(task, state, title) {
    task.state = state;
    task.button.dataset.imageState = state;
    task.button.title = title;
  }
  async function load(task, full = false) {
    if (!stillCurrent(task) || task.controller) return;
    const controller = new AbortController();
    task.controller = controller;
    const { index, digest, mimeType } = task.ref;
    const image = { index, ...(digest ? { digest } : {}), ...(task.messageId ? { messageId: task.messageId } : {}) };
    try {
      const result = await read(task.scope, image, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      if (!stillCurrent(task) || task.controller !== controller || controller.signal.aborted) return;
      if (!result?.ok || result.blob?.type !== mimeType || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, mimeType)) {
        if (!full && result?.retry && !task.retried) {
          task.retried = true;
          task.retry = setTimeout(() => {
            task.retry = null;
            if (stillCurrent(task) && task.near && task.state === 'pending') { waiting.add(task); drain(); }
          }, 900);
          return;
        }
        status(task, 'error', '图片暂不可用，点击重试');
        return;
      }
      if (full) {
        const ext = MESSAGE_IMAGE_EXTENSIONS[result.blob.type];
        const named = task.name || `图片 ${index + 1}`;
        const file = new File([result.blob], named.toLowerCase().endsWith('.' + ext) || mimeType === 'image/jpeg' && /\.jpeg$/i.test(named)
          ? named : `${named}.${ext}`, { type: mimeType });
        open({ source: 'attachment', file, name: file.name, bytes: file.size,
          attachmentId: task.button.id, triggerId: task.button.id });
      }
      if (!task.url) {
        const blob = await thumbnail(result.blob);
        if (!stillCurrent(task) || task.controller !== controller || controller.signal.aborted) return;
        if (blob) {
          task.url = URL.createObjectURL(blob);
          task.image.src = task.url;
          task.image.hidden = false;
          task.placeholder.hidden = true;
          status(task, 'ready', '查看原图');
          observer?.unobserve(task.button);
        } else status(task, 'error', '缩略图不可用，仍可点击查看原图');
      }
    } catch {
      if (stillCurrent(task) && task.controller === controller && !controller.signal.aborted && !task.url) status(task, 'error', '图片预览未能加载，点击重试');
    } finally {
      if (task.controller === controller) task.controller = null;
    }
  }
  function drain() {
    while (waiting.size && running < MAX_ACTIVE_THUMBNAILS) {
      const task = waiting.values().next().value;
      waiting.delete(task);
      if (!stillCurrent(task) || task.state !== 'pending' || !task.near) continue;
      running++;
      void load(task).finally(() => { running--; drain(); });
    }
  }
  function mount(container) {
    for (const button of container.querySelectorAll('[data-message-image]')) {
      const task = button.messageImageTask;
      if (!task || tasks.has(button)) continue;
      tasks.set(button, task);
      task.image.hidden = true;
      task.placeholder.hidden = false;
      status(task, 'pending', '查看图片');
      if (observer) observer.observe(button);
      else { task.near = true; waiting.add(task); }
    }
    for (const [button, task] of tasks) if (!container.contains(button) || !stillCurrent(task)) release(task);
    drain();
  }
  function release(task) {
    observer?.unobserve(task.button);
    waiting.delete(task);
    tasks.delete(task.button);
    task.controller?.abort();
    task.controller = null;
    clearTimeout(task.retry);
    task.retry = null; task.retried = false;
    if (task.url) URL.revokeObjectURL(task.url);
    task.url = null;
    task.image.removeAttribute('src');
  }
  function clear() { for (const task of tasks.values()) release(task); }
  return {
    row(refs, { scope, messageId, names, isCurrent }) {
      const row = document.createElement('div');
      row.className = 'msg-att-chips rtc-message-images';
      refs.forEach((ref, index) => {
        const button = document.createElement('button');
        button.className = 'msg-att-chip rtc-message-image';
        button.type = 'button';
        button.id = `rtc-message-image-${++nextId}`;
        button.dataset.messageImage = '';
        const name = names[index]?.slice(0, 140) || '';
        button.setAttribute('aria-label', `查看图片：${name || index + 1}`);
        button.setAttribute('aria-controls', 'rightPane');
        const image = document.createElement('img');
        image.alt = name || `图片 ${index + 1}`; image.hidden = true;
        const placeholder = document.createElement('span');
        placeholder.textContent = name || `图片 ${index + 1}`;
        button.append(image, placeholder);
        const task = { button, image, placeholder, ref, scope, messageId, name, isCurrent };
        button.messageImageTask = task;
        button.onclick = () => {
          if (!stillCurrent(task)) return;
          if (task.fullPending) return;
          task.controller?.abort();
          task.controller = null;
          clearTimeout(task.retry); task.retry = null;
          waiting.delete(task);
          task.fullPending = true;
          void load(task, true).finally(() => { task.fullPending = false; });
        };
        row.append(button);
      });
      return row;
    },
    mount,
    clear,
    dispose() { clear(); observer?.disconnect(); },
  };
}
