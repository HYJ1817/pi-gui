/* Visual-only motion for a floating surface. Its caller still owns placement,
 * visibility, focus, semantics and business state. The material paints itself;
 * only its geometry and ordinary content move, never its backdrop filter. */
export function createSurfaceMotion(node, {
  durationToken = '--motion-duration-overlay', duration = 240, exitDuration = 180,
  scale = null, distance = 10, content = () => [...node.children]
} = {}) {
  const view = node.ownerDocument.defaultView;
  const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const originalOrigin = node.style.transformOrigin;
  let animations = [];
  let generation = 0;
  let complete = null;
  let cleanListeners = null;
  let side = 1;
  let lastOrigin = originalOrigin;

  function setOrigin(anchor, placement) {
    if (!anchor?.isConnected) return;
    const a = anchor.getBoundingClientRect();
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const layoutLeft = Number.parseFloat(node.style.left);
    const layoutTop = Number.parseFloat(node.style.top);
    const rect = Number.isFinite(layoutLeft) && Number.isFinite(layoutTop) ? null : node.getBoundingClientRect();
    const left = Number.isFinite(layoutLeft) ? layoutLeft : rect.left;
    const top = Number.isFinite(layoutTop) ? layoutTop : rect.top;
    const above = placement === 'above' || placement === 'top'
      || (!placement && top + height / 2 < a.top + a.height / 2);
    side = above ? 1 : -1;
    const x = Math.max(0, Math.min(width, a.left + a.width / 2 - left));
    lastOrigin = `${Math.round(x)}px ${above ? '100%' : '0%'}`;
    node.style.transformOrigin = lastOrigin;
  }

  function stop() {
    generation++;
    for (const animation of animations) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    }
    animations = [];
    cleanListeners?.();
    cleanListeners = null;
    node.style.transformOrigin = originalOrigin;
    complete = null;
  }

  function finish() {
    const callback = complete;
    stop();
    callback?.();
  }

  function canAnimate({ immediate = false } = {}) {
    return Boolean(!immediate && !media?.matches && node.isConnected && typeof node.animate === 'function');
  }

  const partsOfSurface = () => [...content()].filter(item => item?.isConnected && !item.hasAttribute('data-material')).slice(0, 10);
  const readOpacity = item => view.getComputedStyle(item).opacity;

  function sample({ activeOnly = false } = {}) {
    if ((activeOnly && !animations.length) || !canAnimate()) return null;
    return { transform: view.getComputedStyle(node).transform, opacity: partsOfSurface().map(readOpacity) };
  }

  function play(entering, callback, immediate, fromTransform, fromOpacity) {
    if (!canAnimate({ immediate })) {
      stop();
      callback?.();
      return;
    }
    // Read the actual current frame before cancelling its animation effects.
    const continuing = animations.length > 0;
    const transform = fromTransform || (continuing || !entering ? view.getComputedStyle(node).transform : null);
    const parts = partsOfSurface();
    const current = fromOpacity || (continuing || !entering ? parts.map(readOpacity) : []);
    const origin = node.style.transformOrigin || lastOrigin;
    stop();
    node.style.transformOrigin = origin;
    complete = callback || null;
    const token = view.getComputedStyle(node).getPropertyValue(durationToken).trim();
    const parsed = Number.parseFloat(token);
    const enterMs = Number.isFinite(parsed) ? parsed * (token.endsWith('ms') ? 1 : 1000) : duration;
    const ms = entering ? enterMs : Math.min(exitDuration, enterMs);
    const ease = view.getComputedStyle(node).getPropertyValue('--motion-ease-overlay').trim() || 'cubic-bezier(.22,1,.36,1)';
    const surfaceScale = scale ?? (Number.parseFloat(view.getComputedStyle(node).getPropertyValue('--motion-scale-overlay')) || .94);
    const collapsed = `translateY(${side * distance}px) scale(${surfaceScale})`;
    const identity = 'translateY(0px) scale(1)';
    const start = transform && transform !== 'none' ? transform : entering ? collapsed : identity;
    const own = generation;
    try {
      const main = node.animate([{ transform: start }, { transform: entering ? identity : collapsed }], { duration: ms, easing: ease, fill: 'both' });
      animations.push(main);
      parts.forEach((item, index) => {
        animations.push(item.animate([
          { opacity: current[index] || (entering ? .2 : 1) },
          { opacity: entering ? 1 : 0 }
        ], { duration: entering ? Math.max(100, ms - 40) : Math.min(140, ms), delay: entering ? Math.min(index * 20, 40) : 0, easing: ease, fill: 'both' }));
      });
      main.onfinish = () => { if (generation === own) finish(); };
      main.oncancel = () => { if (generation === own) finish(); };
    } catch {
      // Unsupported WAAPI is an immediate visual fallback, never a blocked UI.
      finish();
      return;
    }
    const onMedia = () => { if (media.matches) finish(); };
    const onPage = () => { if (node.ownerDocument.hidden || !node.isConnected) finish(); };
    media?.addEventListener?.('change', onMedia);
    node.ownerDocument.addEventListener('visibilitychange', onPage);
    view.addEventListener('blur', finish);
    view.addEventListener('resize', finish);
    const onScroll = event => { if (!node.contains(event.target?.nodeType ? event.target : null)) finish(); };
    view.addEventListener('scroll', onScroll, true);
    const observer = view.MutationObserver ? new view.MutationObserver(onPage) : null;
    observer?.observe(node.ownerDocument.documentElement, { childList: true, subtree: true });
    cleanListeners = () => {
      media?.removeEventListener?.('change', onMedia);
      node.ownerDocument.removeEventListener('visibilitychange', onPage);
      view.removeEventListener('blur', finish);
      view.removeEventListener('resize', finish);
      view.removeEventListener('scroll', onScroll, true);
      observer?.disconnect();
    };
  }

  return {
    enter({ anchor, placement, fromTransform, fromOpacity } = {}) {
      setOrigin(anchor, placement);
      play(true, null, false, fromTransform, fromOpacity);
    },
    exit(onFinish, { immediate = false } = {}) { play(false, onFinish, immediate); },
    canAnimate,
    sample,
    cancel: stop,
    setOrigin
  };
}
