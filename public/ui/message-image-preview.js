/* On-demand native user-message previews. Retain only small thumbnails in
 * the transcript, never an original image or an active request for a stale view. */
import { fetchRuntimeMessageImage } from '../api.js';
import { openFileReference } from '../files-panel.js';
import { MESSAGE_IMAGE_EXTENSIONS } from '../message-image-model.js';
import { inspectImage } from '../file-preview/image.js';

const MAX_ACTIVE_THUMBNAILS = 2;
const THUMBNAIL_EDGE = 128;
let nextId = 0;

function captureMessageImageScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  return {
    conversationId: typeof scope.conversationId === 'string' && scope.conversationId ? scope.conversationId : null,
    sessionId: typeof scope.sessionId === 'string' && scope.sessionId ? scope.sessionId : null,
    branchEpoch: Number.isSafeInteger(scope.branchEpoch) ? scope.branchEpoch : null,
    owner: scope.owner && typeof scope.owner === 'object' ? { ...scope.owner } : null,
  };
}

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
  let fullOpenSequence = 0;
  let activeFull = null;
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

  function stillCurrent(task, token = undefined) {
    return !task.disposed && tasks.get(task.button) === task
      && (token === undefined || task.mountToken === token)
      && task.button.isConnected && scroller.contains(task.button) && task.isCurrent();
  }
  function status(task, state, title) {
    task.state = state;
    task.button.dataset.imageState = state;
    task.button.title = title;
  }
  function revokeOpenedAttachment(task) {
    if (!task?.opened) return;
    task.opened = false;
    const doc = scroller.ownerDocument;
    const EventCtor = doc?.defaultView?.CustomEvent || CustomEvent;
    doc?.dispatchEvent(new EventCtor('pi-gui:attachment-revoked', {
      detail: { attachmentId: task.button.id },
    }));
  }
  function cancelActiveFull() {
    fullOpenSequence++;
    const previous = activeFull;
    activeFull = null;
    if (!previous) return;
    previous.controller.abort();
    const prevTask = previous.task;
    if (prevTask && stillCurrent(prevTask) && !prevTask.url && prevTask.near && prevTask.state === 'pending') {
      waiting.add(prevTask);
      drain();
    }
  }
  function buildSelector(task) {
    const { index, digest } = task.ref;
    return { index, ...(digest ? { digest } : {}), ...(task.messageId ? { messageId: task.messageId } : {}) };
  }
  async function attachThumbnail(task, sourceBlob, stillValid) {
    if (task.url) return;
    const blob = await thumbnail(sourceBlob);
    if (!stillValid() || task.url) return;
    if (blob) {
      task.url = URL.createObjectURL(blob);
      task.image.src = task.url;
      task.image.hidden = false;
      task.placeholder.hidden = true;
      status(task, 'ready', '查看原图');
      observer?.unobserve(task.button);
    } else status(task, 'error', '缩略图不可用，仍可点击查看原图');
  }
  async function loadThumbnail(task) {
    if (!stillCurrent(task) || task.controller) return;
    const controller = new AbortController();
    const token = task.mountToken;
    task.controller = controller;
    const { mimeType } = task.ref;
    const image = buildSelector(task);
    try {
      const result = await read(task.scope, image, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      if (!stillCurrent(task, token) || task.controller !== controller || controller.signal.aborted) return;
      if (!result?.ok || result.blob?.type !== mimeType || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, mimeType)) {
        if (result?.retry && !task.retried) {
          task.retried = true;
          task.retry = setTimeout(() => {
            task.retry = null;
            if (stillCurrent(task, token) && task.near && task.state === 'pending') { waiting.add(task); drain(); }
          }, 900);
          return;
        }
        status(task, 'error', '图片暂不可用，点击重试');
        return;
      }
      await attachThumbnail(task, result.blob, () => stillCurrent(task, token) && task.controller === controller && !controller.signal.aborted);
    } catch {
      if (stillCurrent(task, token) && task.controller === controller && !controller.signal.aborted && !task.url) status(task, 'error', '图片预览未能加载，点击重试');
    } finally {
      if (task.controller === controller) task.controller = null;
    }
  }
  async function loadFull(task) {
    if (!stillCurrent(task)) return;
    if (activeFull?.task === task && !activeFull.controller.signal.aborted) return;
    cancelActiveFull();
    task.controller?.abort();
    task.controller = null;
    clearTimeout(task.retry);
    task.retry = null;
    waiting.delete(task);
    const intent = ++fullOpenSequence;
    const token = task.mountToken;
    const controller = new AbortController();
    activeFull = { intent, task, controller };
    const { index, mimeType } = task.ref;
    const image = buildSelector(task);
    const intentCurrent = () => stillCurrent(task, token) && activeFull?.intent === intent
      && intent === fullOpenSequence && !controller.signal.aborted;
    try {
      const result = await read(task.scope, image, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
      if (!intentCurrent()) return;
      if (!result?.ok || result.blob?.type !== mimeType || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, mimeType)) {
        if (!task.url) status(task, 'error', '图片暂不可用，点击重试');
        return;
      }
      const ext = MESSAGE_IMAGE_EXTENSIONS[result.blob.type];
      const named = task.name || `图片 ${index + 1}`;
      const file = new File([result.blob], named.toLowerCase().endsWith('.' + ext) || mimeType === 'image/jpeg' && /\.jpeg$/i.test(named)
        ? named : `${named}.${ext}`, { type: mimeType });
      task.opened = true;
      if (activeFull?.intent === intent) activeFull = null;
      open({
        source: 'attachment',
        file,
        name: file.name,
        bytes: file.size,
        attachmentId: task.button.id,
        triggerId: task.button.id,
        conversationId: task.scope?.conversationId ?? null,
        messageImageScope: captureMessageImageScope(task.scope),
      });
      await attachThumbnail(task, result.blob, () => stillCurrent(task, token));
    } catch {
      if (intentCurrent() && !task.url) status(task, 'error', '图片预览未能加载，点击重试');
    } finally {
      if (activeFull?.intent === intent) activeFull = null;
      if (stillCurrent(task, token) && !task.url && task.state === 'pending' && task.near) {
        waiting.add(task);
        drain();
      }
    }
  }
  function drain() {
    while (waiting.size && running < MAX_ACTIVE_THUMBNAILS) {
      const task = waiting.values().next().value;
      waiting.delete(task);
      if (!stillCurrent(task) || task.state !== 'pending' || !task.near) continue;
      running++;
      void loadThumbnail(task).finally(() => { running--; drain(); });
    }
  }
  function prune(container = scroller) {
    for (const [button, task] of [...tasks]) {
      if (!container?.contains(button) || !stillCurrent(task)) release(task);
    }
  }
  function mount(container) {
    for (const button of container.querySelectorAll('[data-message-image]')) {
      const task = button.messageImageTask;
      if (!task || task.disposed || tasks.has(button)) continue;
      task.mountToken = (task.mountToken || 0) + 1;
      tasks.set(button, task);
      task.image.hidden = true;
      task.placeholder.hidden = false;
      status(task, 'pending', '查看图片');
      if (observer) observer.observe(button);
      else { task.near = true; waiting.add(task); }
    }
    prune(container);
    drain();
  }
  function release(task, { permanent = false } = {}) {
    if (!task) return;
    if (permanent) task.disposed = true;
    task.mountToken = (task.mountToken || 0) + 1;
    if (activeFull?.task === task) cancelActiveFull();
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
    task.image.hidden = true;
    task.placeholder.hidden = false;
    task.state = 'pending';
    task.button.dataset.imageState = 'pending';
    revokeOpenedAttachment(task);
  }
  function releaseRow(row) {
    if (!row) return;
    for (const button of row.querySelectorAll('[data-message-image]')) {
      const task = button.messageImageTask;
      if (task) release(task, { permanent: true });
    }
  }
  function clear() {
    cancelActiveFull();
    for (const task of [...tasks.values()]) release(task);
  }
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
          void loadFull(task);
        };
        row.append(button);
      });
      return row;
    },
    mount,
    prune,
    releaseRow,
    clear,
    dispose() { clear(); observer?.disconnect(); },
  };
}
