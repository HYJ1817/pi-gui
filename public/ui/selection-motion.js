const DURATION_MIN = 260;
const DURATION_MAX = 360;
const EASING = 'cubic-bezier(.22, 1, .36, 1)';
const ACTIVE_ATTRIBUTE = 'data-selection-motion-active';
const DEPARTING_ATTRIBUTE = 'data-selection-motion-departing';

function boxOf(node) {
  if (!node?.getBoundingClientRect) return null;
  const rect = node.getBoundingClientRect();
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sameBox(first, second) {
  return Boolean(first && second
    && Math.abs(first.left - second.left) < 0.5
    && Math.abs(first.top - second.top) < 0.5
    && Math.abs(first.width - second.width) < 0.5
    && Math.abs(first.height - second.height) < 0.5);
}

function number(value) {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function transform(dx, dy, sx, sy) {
  return `translate3d(${number(dx)}px, ${number(dy)}px, 0px) scale(${number(sx)}, ${number(sy)})`;
}

/**
 * Temporarily moves an existing selected background inside one label group.
 * Call capture() before the owner changes selection, then sync() immediately
 * after its ARIA and business state are committed.
 */
export function createSelectionMotion(list, {
  selectedSelector,
  targetFor = node => node,
  kind = 'surface',
} = {}) {
  if (!list?.ownerDocument || typeof selectedSelector !== 'string') {
    return { capture() {}, sync() {}, dispose() {} };
  }

  const document = list.ownerDocument;
  const window = document.defaultView;
  let target = null;
  let targetBox = null;
  let capturedBox = null;
  let indicator = null;
  let animation = null;
  let departing = null;
  let resizeObserver = null;
  let mutationObserver = null;
  let motionPreference = null;
  let fonts = null;
  let watching = false;
  let rootBox = null;
  let hadMotionClass = false;
  let disposed = false;
  let sequence = 0;

  function selectedTarget() {
    let selected = null;
    try { selected = list.querySelector(selectedSelector); } catch { return null; }
    if (!selected) return null;
    let result = null;
    try { result = targetFor(selected); } catch { return null; }
    return result?.nodeType === 1 && list.contains(result) ? result : null;
  }

  function visible(element = target) {
    return Boolean(element?.isConnected && list.isConnected
      && !element.closest('[hidden]') && !list.closest('[hidden]')
      && document.visibilityState !== 'hidden');
  }

  function localPosition(box) {
    const root = boxOf(list);
    if (!root || !box) return null;
    return {
      left: box.left - root.left + (list.scrollLeft || 0),
      top: box.top - root.top + (list.scrollTop || 0),
    };
  }

  function ensureIndicator() {
    if (indicator) {
      if (indicator.parentNode !== list) list.prepend(indicator);
      return;
    }
    hadMotionClass = list.classList.contains('selection-motion-list');
    list.classList.add('selection-motion-list');
    indicator = document.createElement('span');
    indicator.className = 'selection-motion-indicator';
    indicator.dataset.kind = kind;
    indicator.setAttribute('aria-hidden', 'true');
    indicator.inert = true;
    indicator.tabIndex = -1;
    list.prepend(indicator);
  }

  function place(box) {
    if (!indicator || !box || !visible()) {
      if (indicator) indicator.style.visibility = 'hidden';
      return false;
    }
    const local = localPosition(box);
    if (!local) { indicator.style.visibility = 'hidden'; return false; }
    indicator.style.left = `${number(local.left)}px`;
    indicator.style.top = `${number(local.top)}px`;
    indicator.style.width = `${number(box.width)}px`;
    indicator.style.height = `${number(box.height)}px`;
    indicator.style.visibility = 'visible';
    return true;
  }

  function stopAnimation() {
    const current = animation;
    animation = null;
    sequence++;
    if (!current) return;
    current.onfinish = null;
    current.oncancel = null;
    try { current.cancel(); } catch { /* Host or animation was already detached. */ }
    if (indicator) {
      indicator.style.willChange = '';
      indicator.style.transform = '';
      indicator.style.transformOrigin = '';
    }
  }

  function removeMarker() {
    const restored = [target, departing];
    target?.removeAttribute(ACTIVE_ATTRIBUTE);
    departing?.removeAttribute(DEPARTING_ATTRIBUTE);
    // Removing suppression restores the original CSS. Cancel only the color /
    // shadow transitions that restoration can generate, so the moving layer
    // hands its paint back atomically instead of revealing a transparent flash.
    for (const node of restored) {
      for (const transition of node?.getAnimations?.() || []) {
        if (/^(background-color|box-shadow|border-(top|right|bottom|left)-color)$/.test(transition.transitionProperty || '')) transition.cancel();
      }
    }
    departing = null;
    indicator?.remove();
    indicator = null;
    if (!hadMotionClass) list.classList.remove('selection-motion-list');
  }

  function releaseTransientWatchers() {
    if (!watching) return;
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    motionPreference?.removeEventListener?.('change', onPreferenceChange);
    motionPreference?.removeListener?.(onPreferenceChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window?.removeEventListener('pagehide', onPageHide);
    window?.removeEventListener('resize', onLayoutChange);
    fonts?.removeEventListener?.('loadingdone', onLayoutChange);
    mutationObserver = null;
    resizeObserver = null;
    motionPreference = null;
    fonts = null;
    watching = false;
    rootBox = null;
  }

  function finishMotion() {
    stopAnimation();
    releaseTransientWatchers();
    removeMarker();
    targetBox = boxOf(target);
    capturedBox = null;
  }

  function onPreferenceChange(event) { if (event.matches) finishMotion(); }
  function onVisibilityChange() { if (document.visibilityState === 'hidden') finishMotion(); }
  function onPageHide() { finishMotion(); }
  function onLayoutChange() {
    const current = boxOf(target);
    if (!sameBox(boxOf(list), rootBox) || !sameBox(current, targetBox)) finishMotion();
  }

  function watchDuringMotion() {
    if (watching) return;
    watching = true;
    rootBox = boxOf(list);
    motionPreference = window?.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
    motionPreference?.addEventListener?.('change', onPreferenceChange);
    if (!motionPreference?.addEventListener) motionPreference?.addListener?.(onPreferenceChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window?.addEventListener('pagehide', onPageHide);
    window?.addEventListener('resize', onLayoutChange);
    fonts = document.fonts || null;
    fonts?.addEventListener?.('loadingdone', onLayoutChange);

    if (window?.ResizeObserver) {
      resizeObserver = new window.ResizeObserver(onLayoutChange);
      resizeObserver.observe(list);
      for (const child of list.children) resizeObserver.observe(child);
      if (target && !list.contains(target)) resizeObserver.observe(target);
    }
    if (window?.MutationObserver && document.documentElement) {
      mutationObserver = new window.MutationObserver(records => {
        if (records.some(record => record.type === 'attributes'
          && record.target === document.documentElement
          && (record.attributeName === 'data-theme' || record.attributeName === 'data-theme-preference'))) {
          finishMotion();
          return;
        }
        if (!list.isConnected || !target?.isConnected || !visible()) finishMotion();
        else onLayoutChange();
      });
      mutationObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-theme', 'data-theme-preference', 'hidden'],
      });
    }
  }

  function animateTo(from, to, previous, next) {
    const distance = Math.hypot(to.left - from.left, to.top - from.top);
    const duration = Math.min(DURATION_MAX, DURATION_MIN + Math.round(distance / 7));
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const lead = transform(dx * 0.68, dy * 0.68, sx * 1.16, sy * 1.08);
    const settle = transform(dx * 0.16, dy * 0.16, 1.03, 1.01);
    const expected = ++sequence;
    if (previous?.isConnected) {
      previous.setAttribute(DEPARTING_ATTRIBUTE, 'true');
      departing = previous;
    }
    next.setAttribute(ACTIVE_ATTRIBUTE, 'true');
    indicator.style.willChange = 'transform';
    indicator.style.transformOrigin = '0px 0px';
    watchDuringMotion();
    try {
      animation = indicator.animate([
        { transform: transform(dx, dy, sx, sy), offset: 0 },
        { transform: lead, offset: 0.18 },
        { transform: settle, offset: 0.62 },
        { transform: 'translate3d(0px, 0px, 0px) scale(1, 1)', offset: 1 },
      ], { duration, easing: EASING });
    } catch {
      finishMotion();
      return;
    }
    const owned = animation;
    const finish = () => {
      if (disposed || sequence !== expected || animation !== owned || target !== next) return;
      finishMotion();
    };
    owned.onfinish = finish;
    owned.oncancel = finish;
  }

  function capture() {
    if (disposed) return null;
    if (!target) target = selectedTarget();
    if (!target) { capturedBox = null; return null; }
    const current = animation ? boxOf(indicator) : boxOf(target);
    capturedBox ||= current || targetBox || null;
    targetBox = boxOf(target) || targetBox;
    return capturedBox;
  }

  function sync({ animate = true } = {}) {
    if (disposed) return;
    const next = selectedTarget();
    if (next === target) {
      if (!animation) targetBox = boxOf(target);
      capturedBox = null;
      return;
    }

    const previous = target;
    const from = capturedBox || (animation ? boxOf(indicator) : boxOf(previous)) || targetBox;
    const previousWasAnimating = Boolean(animation);
    stopAnimation();
    previous?.removeAttribute(ACTIVE_ATTRIBUTE);
    if (departing) departing.removeAttribute(DEPARTING_ATTRIBUTE);
    departing = null;
    target = next;
    targetBox = boxOf(next);
    const to = targetBox;
    const canAnimate = animate && previous && from && to && visible(next)
      && document.visibilityState !== 'hidden'
      && window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches !== true
      && typeof window?.Element?.prototype?.animate === 'function';

    if (!canAnimate) {
      if (previousWasAnimating || indicator) finishMotion();
      capturedBox = null;
      return;
    }
    ensureIndicator();
    if (!place(to)) {
      finishMotion();
      return;
    }
    animateTo(from, to, previous, next);
    capturedBox = null;
  }

  sync({ animate: false });
  return {
    capture,
    sync,
    dispose() {
      if (disposed) return;
      if (animation || indicator) finishMotion();
      else releaseTransientWatchers();
      target?.removeAttribute(ACTIVE_ATTRIBUTE);
      target = null;
      targetBox = null;
      capturedBox = null;
      disposed = true;
    },
  };
}
