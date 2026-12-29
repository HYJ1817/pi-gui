/* Trigger-anchored floating surface for settings pickers.
 *
 * Settings cards live inside scrolling containers, so an absolutely
 * positioned child would be clipped. The menu is portaled to document.body
 * as a fixed layer, measured while hidden, then revealed with `is-open`.
 * Placement prefers below-start/end, flips above when the viewport is tight,
 * and is clamped inside the visual viewport.
 *
 * Lifecycle: one menu at a time is owned by the caller's controller. Closing
 * removes every listener; `destroy()` is safe to call from a settings page
 * disposal path and also releases a currently open menu.
 */

import { createSurfaceMotion } from './surface-motion.js';

let nextId = 0;
const GAP = 6;
const MARGIN = 8;
const TABBABLE_SELECTOR = 'a[href], area[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

function isTabbable(element) {
  if (element.tabIndex < 0 || element.matches(':disabled, input[type="hidden"]')) return false;
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const view = element.ownerDocument?.defaultView;
  for (let current = element; current?.nodeType === 1; current = current.parentElement) {
    const style = view?.getComputedStyle?.(current);
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') return false;
  }
  return true;
}

function viewportSize(doc) {
  const view = doc?.defaultView;
  return {
    width: doc?.documentElement?.clientWidth || view?.innerWidth || globalThis.innerWidth || 0,
    height: doc?.documentElement?.clientHeight || view?.innerHeight || globalThis.innerHeight || 0
  };
}

export function createAnchoredMenu({
  anchor,
  document: ownerDocument = null,
  className = '',
  label = '',
  role = 'listbox',
  align = 'end',
  gap = GAP,
  margin = MARGIN,
  initialFocus = 'input',
  tabBehavior = 'restore',
  onClose = null,
  onAfterClose = null,
  build = () => {}
} = {}) {
  const doc = ownerDocument || anchor?.ownerDocument || globalThis.document;
  const view = doc?.defaultView || globalThis;
  let menu = null;
  let id = '';
  let isOpen = false;
  let frame = 0;
  let observer = null;
  let listeners = null;
  let closedBy = 'api';
  let motion = null;
  let retiring = null;

  function menuId() {
    if (!id) id = `piAnchoredMenu${++nextId}`;
    return id;
  }

  function focusInitial() {
    if (!menu || initialFocus === 'none') return;
    let target = null;
    if (initialFocus === 'input') target = menu.querySelector('input:not([disabled])');
    else if (initialFocus === 'selected') target = menu.querySelector('[aria-selected="true"]:not([disabled])');
    if (!target) target = menu.querySelector('button:not([disabled]), input:not([disabled])');
    target?.focus();
  }

  function reposition() {
    if (!menu) return;
    if (!anchor?.isConnected) { close({ restoreFocus: false, reason: 'detached', immediate: true }); return; }
    const rect = anchor.getBoundingClientRect();
    const viewport = viewportSize(doc);
    if (rect.bottom <= 0 || rect.top >= viewport.height) {
      close({ restoreFocus: false, reason: 'offscreen', immediate: true });
      return;
    }
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const maxLeft = Math.max(margin, viewport.width - width - margin);
    const preferredLeft = align === 'end' ? rect.right - width : rect.left;
    const left = Math.min(Math.max(margin, preferredLeft), maxLeft);
    const below = rect.bottom + gap;
    const above = rect.top - height - gap;
    const maxTop = Math.max(margin, viewport.height - height - margin);
    const top = below <= maxTop
      ? Math.max(margin, below)
      : above >= margin
        ? above
        : Math.min(Math.max(margin, below), maxTop);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.classList.add('is-open');
    motion?.setOrigin(anchor, top + height / 2 < rect.top + rect.height / 2 ? 'above' : 'below');
  }

  function schedulePosition() {
    if (frame) return;
    frame = view.requestAnimationFrame?.(() => {
      frame = 0;
      reposition();
    }) ?? 0;
    if (!frame) reposition();
  }

  function onPointerDown(event) {
    if (!menu) return;
    const target = event.target;
    if (menu.contains(target) || anchor?.contains(target)) return;
    close({ restoreFocus: false });
  }

  function onKeyDown(event) {
    if (!menu) return;
    // Escape/Tab during IME composition belong to the composition, not the menu.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ restoreFocus: true, reason: 'escape' });
      return;
    }
    if (event.key === 'Tab') {
      if (tabBehavior === 'within' && menu.contains(doc.activeElement)) {
        const stops = [...menu.querySelectorAll(TABBABLE_SELECTOR)].filter(isTabbable);
        const index = stops.indexOf(doc.activeElement);
        const next = stops[index + (event.shiftKey ? -1 : 1)];
        if (next) {
          event.preventDefault();
          event.stopPropagation();
          next.focus();
          return;
        }
      }
      /* The menu is portaled to document.body, so native Tab order would
       * leave from the menu's DOM position instead of the trigger's position.
       * Resolve the adjacent stop from the anchor before removing the portal. */
      event.preventDefault();
      event.stopPropagation();
      let next = null;
      if (tabBehavior === 'advance' && anchor?.isConnected) {
        const scope = anchor.closest?.('dialog, [role="dialog"]') || doc;
        const stops = [...scope.querySelectorAll(TABBABLE_SELECTOR)]
          .filter((element) => !menu?.contains(element) && isTabbable(element))
          .map((element, order) => ({ element, order }))
          .sort((a, b) => {
            const aIndex = a.element.tabIndex, bIndex = b.element.tabIndex;
            if (aIndex > 0 || bIndex > 0) {
              if (aIndex <= 0) return 1;
              if (bIndex <= 0) return -1;
              if (aIndex !== bIndex) return aIndex - bIndex;
            }
            return a.order - b.order;
          })
          .map(({ element }) => element);
        const index = stops.indexOf(anchor);
        if (index >= 0) {
          const direction = event.shiftKey ? -1 : 1;
          next = stops[index + direction]
            || (scope !== doc && stops.length
              ? stops[direction < 0 ? stops.length - 1 : 0]
              : null);
        }
      }
      close({ restoreFocus: !next, reason: 'tab' });
      if (next?.isConnected) {
        try { next.focus(); } catch { /* Preserve the anchor as a fallback below. */ }
        if (doc.activeElement !== next && anchor?.isConnected) anchor.focus();
      }
    }
  }

  function onViewportChange(event) {
    if (!menu) return;
    const target = event?.target;
    if (target && typeof target.nodeType === 'number' && menu.contains(target)) return;
    motion?.cancel();
    reposition();
  }

  function removeListeners() {
    if (!listeners) return;
    view.removeEventListener('mousedown', listeners.pointer, true);
    view.removeEventListener('keydown', listeners.key, true);
    view.removeEventListener('resize', listeners.viewport);
    view.removeEventListener('scroll', listeners.viewport, true);
    doc?.removeEventListener('pi-gui:workspace-view', listeners.workspace);
    view.removeEventListener('blur', listeners.blur);
    doc?.removeEventListener('visibilitychange', listeners.visibility);
    listeners = null;
    observer?.disconnect();
    observer = null;
    if (frame) {
      view.cancelAnimationFrame?.(frame);
      frame = 0;
    }
  }

  function open() {
    if (isOpen || !anchor?.isConnected || !doc) return false;
    closedBy = 'api';
    if (retiring) {
      menu = retiring.node;
      motion = retiring.motion;
      retiring = null;
      menu.replaceChildren();
    } else {
      menu = doc.createElement('div');
      motion = createSurfaceMotion(menu);
    }
    menu.id = menuId();
    menu.className = `pi-anchored-menu ${className}`.trim();
    menu.dataset.material = 'glass';
    menu.setAttribute('role', role);
    if (label) menu.setAttribute('aria-label', label);
    menu.hidden = false;
    menu.inert = false;
    menu.removeAttribute('aria-hidden');
    menu.style.pointerEvents = '';
    doc.body.appendChild(menu);
    build(menu);
    anchor.setAttribute('aria-haspopup', role);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', menu.id);
    isOpen = true;

    listeners = {
      pointer: onPointerDown,
      key: onKeyDown,
      viewport: onViewportChange,
      workspace: () => close({ restoreFocus: false, reason: 'workspace', immediate: true }),
      blur: () => close({ restoreFocus: false, reason: 'blur', immediate: true }),
      visibility: () => { if (doc.hidden) close({ restoreFocus: false, reason: 'hidden', immediate: true }); }
    };
    view.addEventListener('mousedown', listeners.pointer, true);
    view.addEventListener('keydown', listeners.key, true);
    view.addEventListener('resize', listeners.viewport);
    view.addEventListener('scroll', listeners.viewport, true);
    doc.addEventListener('pi-gui:workspace-view', listeners.workspace);
    view.addEventListener('blur', listeners.blur);
    doc.addEventListener('visibilitychange', listeners.visibility);
    if (view.ResizeObserver) {
      observer = new view.ResizeObserver(() => reposition());
      observer.observe(menu);
      observer.observe(anchor);
    }
    reposition();
    if (!isOpen || !menu) return false;
    motion.enter({ anchor });
    schedulePosition();
    scheduleFocus();
    return true;
  }

  let focusFrame = 0;
  function scheduleFocus() {
    focusFrame = view.requestAnimationFrame?.(() => {
      focusFrame = 0;
      if (isOpen) focusInitial();
    }) ?? 0;
    if (!focusFrame) focusInitial();
  }

  function close({ restoreFocus = true, reason = 'api', immediate = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    closedBy = reason;
    const node = menu;
    menu = null;
    removeListeners();
    if (focusFrame) {
      view.cancelAnimationFrame?.(focusFrame);
      focusFrame = 0;
    }
    anchor?.setAttribute('aria-expanded', 'false');
    // The anchor must not keep pointing at a menu node that was just removed.
    anchor?.removeAttribute('aria-controls');
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    node.removeAttribute('id');
    node.style.pointerEvents = 'none';
    const exit = { node, motion };
    retiring = exit;
    motion.exit(() => {
      if (retiring !== exit) return;
      retiring = null;
      node.remove();
      onAfterClose?.(reason);
    }, { immediate: immediate || reason === 'destroy' });
    try { onClose?.(reason); } catch { /* Caller cleanup must not prevent close. */ }
    if (restoreFocus && anchor?.isConnected) {
      try { anchor.focus(); } catch { /* Detached anchors cannot take focus. */ }
    }
  }

  function destroy() {
    close({ restoreFocus: false, reason: 'destroy', immediate: true });
    if (retiring) {
      retiring.motion.cancel();
      retiring.node.remove();
      retiring = null;
      onAfterClose?.('destroy');
    }
    anchor?.removeAttribute('aria-haspopup');
    anchor?.removeAttribute('aria-expanded');
    anchor?.removeAttribute('aria-controls');
  }

  return {
    open,
    close,
    destroy,
    reposition,
    isOpen: () => isOpen,
    element: () => menu,
    closeReason: () => closedBy
  };
}
