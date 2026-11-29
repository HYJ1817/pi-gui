/* Sidebar geometry only. app.js remains the sole owner of collapsed/search
 * state; the caller notifies reconcile() after changing that state. Native
 * right-pane bounds/occlusion continue to belong to right-pane.js. */
export const SIDEBAR_WIDTH_STORAGE_KEY = 'pi-gui.sidebar-width.v1';
export const SIDEBAR_WIDTH_LIMITS = Object.freeze({
  default: 275, min: 224, max: 480, narrow: 240, breakpoint: 900, contentMin: 640,
});
const DRAG_THRESHOLD = 2;
const FINE_POINTER_QUERY = '(pointer: fine)';
const COARSE_POINTER_QUERY = '(pointer: coarse)';

function numericWidth(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Storage/boot share this rule. A preference is never viewport-clamped. */
export function normalizeSidebarWidth(value) {
  const number = numericWidth(value);
  if (number === null) return SIDEBAR_WIDTH_LIMITS.default;
  return Math.min(SIDEBAR_WIDTH_LIMITS.max, Math.max(SIDEBAR_WIDTH_LIMITS.min, Math.round(number)));
}

export function sidebarWidthBounds(viewportWidth) {
  const viewport = Number.isFinite(viewportWidth) ? Math.max(0, Math.floor(viewportWidth)) : 1280;
  const narrow = viewport <= SIDEBAR_WIDTH_LIMITS.breakpoint;
  return {
    narrow,
    min: narrow ? SIDEBAR_WIDTH_LIMITS.narrow : SIDEBAR_WIDTH_LIMITS.min,
    max: narrow ? SIDEBAR_WIDTH_LIMITS.narrow : Math.max(SIDEBAR_WIDTH_LIMITS.min,
      Math.min(SIDEBAR_WIDTH_LIMITS.max, viewport - SIDEBAR_WIDTH_LIMITS.contentMin)),
  };
}

export function sidebarWidthForViewport(preferredWidth, viewportWidth) {
  const bounds = sidebarWidthBounds(viewportWidth);
  return Math.min(bounds.max, Math.max(bounds.min, normalizeSidebarWidth(preferredWidth)));
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage || null; } catch { return null; }
}

/** Read-only restoration, including an observable unavailable/invalid result. */
export function readSidebarWidthPreference(storage = undefined) {
  try {
    const store = resolveStorage(storage);
    if (!store) return { width: SIDEBAR_WIDTH_LIMITS.default, status: 'unavailable' };
    const raw = store.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw === undefined) return { width: SIDEBAR_WIDTH_LIMITS.default, status: 'default' };
    return { width: normalizeSidebarWidth(raw), status: numericWidth(raw) === null ? 'invalid' : 'stored' };
  } catch {
    return { width: SIDEBAR_WIDTH_LIMITS.default, status: 'unavailable' };
  }
}

/** Like fonts.js, writes throw; an interactive owner must report failure. */
export function writeSidebarWidthPreference(value, storage = undefined) {
  const width = normalizeSidebarWidth(value);
  const store = resolveStorage(storage);
  if (!store) throw new Error('sidebar width storage unavailable');
  store.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  return width;
}

export function initSidebarLayout({
  sidebar = globalThis.document?.getElementById('projectSidebar'),
  handle = sidebar?.ownerDocument.getElementById('sidebarResizeHandle'),
  isCollapsed = () => Boolean(sidebar?.hidden),
  storage,
  onPersistenceError,
  window: win = sidebar?.ownerDocument.defaultView,
  root = sidebar?.ownerDocument.documentElement,
} = {}) {
  if (!sidebar || !handle || !win || !root?.style) return null;
  const doc = sidebar.ownerDocument;
  const body = doc.body;
  let store = storage;
  if (store === undefined) {
    try { store = win.localStorage; } catch { store = null; }
  }
  const restored = readSidebarWidthPreference(store);
  let preferredWidth = restored.width;
  let effectiveWidth = sidebarWidthForViewport(preferredWidth, win.innerWidth);
  let persistence = restored.status;
  let persistenceCode = restored.status === 'unavailable' ? 'read-unavailable' : null;
  let disposed = false;
  let drag = null;
  let clearSuppressedClick = null;
  let lastAppliedWidth = null;
  const previousWidth = root.style.getPropertyValue('--ds-sidebar-width');
  const previousPriority = root.style.getPropertyPriority('--ds-sidebar-width');
  const disposers = [];
  const finePointer = win.matchMedia?.(FINE_POINTER_QUERY);
  const coarsePointer = win.matchMedia?.(COARSE_POINTER_QUERY);

  function listen(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    return () => target.removeEventListener(type, listener, options);
  }

  function canResize() {
    return !disposed && !isCollapsed() && !sidebar.hidden &&
      !sidebarWidthBounds(win.innerWidth).narrow && finePointer?.matches === true && coarsePointer?.matches !== true;
  }

  function getState() {
    return {
      preferredWidth, effectiveWidth, persistence, persistenceCode,
      enabled: canResize(), dragging: Boolean(drag), moved: Boolean(drag?.moved),
    };
  }

  function applyWidth(width) {
    effectiveWidth = width;
    const value = width + 'px';
    // A live inherited root variable would restyle unrelated application trees.
    // Only the aside gets the temporary value; its adjacent flex rail follows it.
    const target = drag ? sidebar : root;
    if (target.style.getPropertyValue('--ds-sidebar-width') !== value) target.style.setProperty('--ds-sidebar-width', value);
    if (drag) drag.lastLocalWidth = value;
    else lastAppliedWidth = value;
    const bounds = sidebarWidthBounds(win.innerWidth);
    handle.setAttribute('aria-valuemin', String(bounds.min));
    handle.setAttribute('aria-valuemax', String(bounds.max));
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuetext', width + ' 像素');
  }

  function persistPreference(width) {
    preferredWidth = normalizeSidebarWidth(width);
    try {
      writeSidebarWidthPreference(preferredWidth, store);
      persistence = 'stored';
      persistenceCode = null;
    } catch {
      // Keep the usable in-memory preference, but never claim it was saved.
      persistence = 'failed';
      persistenceCode = 'write-refused';
      try { onPersistenceError?.({ code: persistenceCode }); } catch {
        // A presentation callback cannot interrupt geometry or drag cleanup.
      }
    }
  }

  function suppressFollowingClick() {
    clearSuppressedClick?.();
    let timer = 0;
    const clear = () => {
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('pointerdown', clear, true);
      win.clearTimeout(timer);
      clearSuppressedClick = null;
    };
    const onClick = (event) => {
      if (event.detail === 0) return; // Do not swallow keyboard/programmatic activation.
      event.preventDefault();
      event.stopImmediatePropagation();
      clear();
    };
    doc.addEventListener('click', onClick, true);
    // A new intentional pointer gesture must never lose its eventual click.
    doc.addEventListener('pointerdown', clear, true);
    timer = win.setTimeout(clear, 500);
    clearSuppressedClick = clear;
  }

  function flushDrag() {
    const active = drag;
    if (!active) return;
    const delta = active.pendingX - active.startX;
    if (!active.moved && Math.abs(delta) <= DRAG_THRESHOLD) return;
    active.moved = true;
    const bounds = sidebarWidthBounds(win.innerWidth);
    applyWidth(Math.min(bounds.max, Math.max(bounds.min, Math.round(active.startWidth + delta))));
  }

  function finishDrag(commit) {
    const active = drag;
    if (!active) return;
    if (active.frame) win.cancelAnimationFrame(active.frame);
    if (commit && canResize()) flushDrag();
    else commit = false;
    // Clear ownership before release: lostpointercapture may fire synchronously.
    drag = null;
    for (const dispose of active.disposers) dispose();
    try {
      if (handle.hasPointerCapture?.(active.pointerId)) handle.releasePointerCapture(active.pointerId);
    } catch {
      // A detached/cancelled native capture is already gone; local cleanup still runs.
    }
    if (active.addedBodyClass) body.classList.remove('sidebar-resizing');
    if (active.addedHandleClass) handle.classList.remove('is-dragging');
    if (active.moved) suppressFollowingClick();
    if (commit && active.moved && effectiveWidth !== active.startWidth) persistPreference(effectiveWidth);
    applyWidth(sidebarWidthForViewport(preferredWidth, win.innerWidth));
    if (active.lastLocalWidth && sidebar.style.getPropertyValue('--ds-sidebar-width') === active.lastLocalWidth) {
      if (active.previousLocalWidth) sidebar.style.setProperty('--ds-sidebar-width', active.previousLocalWidth, active.previousLocalPriority);
      else sidebar.style.removeProperty('--ds-sidebar-width');
    }
  }

  function reconcile() {
    if (disposed) return getState();
    // Owner visibility notifications and viewport/media changes abandon a drag,
    // not a new preference. Returning to a wider viewport restores user intent.
    finishDrag(false);
    const enabled = canResize();
    handle.hidden = !enabled;
    handle.tabIndex = enabled ? 0 : -1;
    handle.setAttribute('aria-disabled', String(!enabled));
    applyWidth(sidebarWidthForViewport(preferredWidth, win.innerWidth));
    return getState();
  }

  function onPointerDown(event) {
    if (drag || !canResize() || event.button !== 0 || event.isPrimary === false ||
        !['mouse', 'pen'].includes(event.pointerType) || !Number.isFinite(event.clientX) ||
        typeof handle.setPointerCapture !== 'function') return;
    try {
      handle.setPointerCapture(event.pointerId);
      if (handle.hasPointerCapture && !handle.hasPointerCapture(event.pointerId)) return;
    } catch {
      // Capture refusal starts no session, cursor override, frame or global listener.
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const active = {
      pointerId: event.pointerId, startX: event.clientX, pendingX: event.clientX,
      startWidth: effectiveWidth, moved: false, frame: 0, lastLocalWidth: null,
      previousLocalWidth: sidebar.style.getPropertyValue('--ds-sidebar-width'),
      previousLocalPriority: sidebar.style.getPropertyPriority('--ds-sidebar-width'),
      addedBodyClass: !body.classList.contains('sidebar-resizing'),
      addedHandleClass: !handle.classList.contains('is-dragging'),
      disposers: [],
    };
    drag = active;
    // No overlay: scrollbars remain exposed. This shared class also detaches
    // native right-pane content before the pointer can cross its child view.
    body.classList.add('sidebar-resizing');
    handle.classList.add('is-dragging');
    const interrupt = () => finishDrag(false);
    active.disposers.push(listen(win, 'blur', interrupt), listen(win, 'pagehide', interrupt),
      listen(doc, 'visibilitychange', () => { if (doc.visibilityState === 'hidden') interrupt(); }),
      // pointerdown keeps the original focus (often the Composer). Capture only
      // during this session so Escape cancels geometry before input shortcuts.
      listen(win, 'keydown', (keyEvent) => {
        if (keyEvent.key !== 'Escape' || keyEvent.isComposing || keyEvent.keyCode === 229) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        handle.setAttribute('data-hint-dismissed', '');
        interrupt();
      }, true));
  }

  function onPointerMove(event) {
    const active = drag;
    if (!active || event.pointerId !== active.pointerId) return;
    if (!canResize() || event.buttons === 0) { finishDrag(false); return; }
    if (!Number.isFinite(event.clientX)) return;
    event.preventDefault();
    active.pendingX = event.clientX;
    if (Math.abs(active.pendingX - active.startX) > DRAG_THRESHOLD) active.moved = true;
    if (active.frame) return;
    active.frame = win.requestAnimationFrame(() => {
      active.frame = 0;
      if (drag === active) flushDrag();
    });
  }

  function onPointerEnd(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    if (event.type === 'pointerup' && Number.isFinite(event.clientX)) drag.pendingX = event.clientX;
    finishDrag(event.type === 'pointerup');
  }

  function resetWidth() {
    if (disposed) return getState();
    finishDrag(false);
    persistPreference(SIDEBAR_WIDTH_LIMITS.default);
    applyWidth(sidebarWidthForViewport(preferredWidth, win.innerWidth));
    return getState();
  }

  function onKeyDown(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if (drag) finishDrag(false);
      handle.setAttribute('data-hint-dismissed', '');
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (!canResize() || drag || event.altKey || event.ctrlKey || event.metaKey) return;
    const bounds = sidebarWidthBounds(win.innerWidth);
    const step = event.shiftKey ? 40 : 12;
    let width;
    if (event.key === 'ArrowLeft') width = effectiveWidth - step;
    else if (event.key === 'ArrowRight') width = effectiveWidth + step;
    else if (event.key === 'Home') width = bounds.min;
    else if (event.key === 'End') width = bounds.max;
    else return;
    event.preventDefault();
    event.stopPropagation();
    width = Math.min(bounds.max, Math.max(bounds.min, width));
    if (width !== effectiveWidth) persistPreference(width);
    applyWidth(width);
  }

  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  if (sidebar.id) handle.setAttribute('aria-controls', sidebar.id);
  if (!handle.hasAttribute('aria-label')) handle.setAttribute('aria-label', '调整侧边栏宽度');
  if (!handle.hasAttribute('data-resize-hint')) handle.setAttribute('data-resize-hint', '拖动或用方向键调整，双击恢复默认');
  handle.setAttribute('aria-description', handle.getAttribute('data-resize-hint'));
  disposers.push(
    listen(handle, 'pointerdown', onPointerDown), listen(handle, 'pointermove', onPointerMove),
    listen(handle, 'pointerup', onPointerEnd), listen(handle, 'pointercancel', onPointerEnd),
    listen(handle, 'lostpointercapture', onPointerEnd), listen(handle, 'keydown', onKeyDown),
    listen(handle, 'dblclick', (event) => { if (canResize()) { event.preventDefault(); event.stopPropagation(); resetWidth(); } }),
    listen(handle, 'click', (event) => { event.preventDefault(); event.stopPropagation(); }),
    listen(handle, 'pointerleave', () => handle.removeAttribute('data-hint-dismissed')),
    listen(handle, 'blur', () => handle.removeAttribute('data-hint-dismissed')),
    listen(win, 'resize', reconcile),
  );
  for (const media of [finePointer, coarsePointer]) {
    if (media?.addEventListener) disposers.push(listen(media, 'change', reconcile));
  }
  reconcile();

  return {
    reconcile, getState, resetWidth,
    dispose() {
      if (disposed) return;
      finishDrag(false);
      disposed = true;
      clearSuppressedClick?.();
      for (const dispose of disposers.splice(0)) dispose();
      handle.hidden = true;
      handle.tabIndex = -1;
      handle.setAttribute('aria-disabled', 'true');
      // Do not undo a different owner's later inline update.
      if (root.style.getPropertyValue('--ds-sidebar-width') === lastAppliedWidth) {
        if (previousWidth) root.style.setProperty('--ds-sidebar-width', previousWidth, previousPriority);
        else root.style.removeProperty('--ds-sidebar-width');
      }
    },
  };
}
