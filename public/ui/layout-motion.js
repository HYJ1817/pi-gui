/* Opt-in FLIP for lists whose renderer owns stable item identity. The caller
 * still commits data and DOM synchronously; this module only owns temporary
 * visual transforms and inert exit snapshots. */
export function createLayoutMotion(container, {
  itemSelector,
  keyFor,
  durationToken = '--motion-duration-layout',
  easingToken = '--motion-ease-out',
  duration = 280,
  entryDuration = null,
  exitDuration = null,
  reorderDuration = 320,
  easing = 'cubic-bezier(.22,1,.36,1)',
} = {}) {
  const doc = container?.ownerDocument;
  const view = doc?.defaultView;
  const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const active = new Map();
  let disposed = false;
  let suspended = 0;
  let listening = false;
  let detachObserver = null;
  let resizeObserver = null;
  let observedWidth = null;

  function canAnimate() {
    return !disposed && !suspended && container?.isConnected && !doc?.hidden
      && !media?.matches && typeof view?.Element?.prototype?.animate === 'function';
  }

  function items() {
    const result = new Map();
    if (!container?.isConnected || typeof itemSelector !== 'string' || typeof keyFor !== 'function') return result;
    for (const node of container.querySelectorAll(itemSelector)) {
      const rawKey = keyFor(node);
      if ((typeof rawKey !== 'string' && typeof rawKey !== 'number') || rawKey === '') continue;
      const key = String(rawKey);
      if (result.has(key)) continue;
      if (node.closest('[hidden]')) continue;
      const rect = node.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) continue;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      result.set(key, {
        key, node,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        style: { opacity: style.opacity, transform: style.transform || 'none' },
      });
    }
    return result;
  }

  function cleanListeners() {
    if (!listening) return;
    listening = false;
    media?.removeEventListener?.('change', onReducedMotion);
    view?.removeEventListener?.('resize', cancel);
    view?.removeEventListener?.('blur', cancel);
    doc?.removeEventListener?.('scroll', onScroll, true);
    doc?.removeEventListener?.('visibilitychange', onVisibility);
    doc?.removeEventListener?.('pi-gui:workspace-generation', cancel);
    doc?.removeEventListener?.('pi-gui:session-switch', cancel);
    view?.removeEventListener?.('pagehide', cancel);
    detachObserver?.disconnect();
    detachObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    observedWidth = null;
  }

  function settle(key, record) {
    if (active.get(key) !== record) return;
    active.delete(key);
    record.animation.onfinish = null;
    record.animation.oncancel = null;
    record.animation.cancel();
    record.clone?.remove();
    if (!active.size) cleanListeners();
  }

  function cancel() {
    for (const [key, record] of active) {
      active.delete(key);
      record.animation.onfinish = null;
      record.animation.oncancel = null;
      record.animation.cancel();
      record.clone?.remove();
    }
    cleanListeners();
  }

  function onReducedMotion() { if (media?.matches) cancel(); }
  function onVisibility() { if (doc?.hidden) cancel(); }
  function onScroll(event) {
    const target = event.target;
    // A sibling conversation stream can follow new content without moving a
    // fixed composer tray. Only scrolling this list or its ancestry invalidates
    // the captured viewport geometry (including any fixed exit snapshots).
    if (target === doc || target?.contains?.(container) || container?.contains?.(target)) cancel();
  }

  function listenWhileActive() {
    if (listening) return;
    listening = true;
    media?.addEventListener?.('change', onReducedMotion);
    view?.addEventListener?.('resize', cancel);
    view?.addEventListener?.('blur', cancel);
    doc?.addEventListener?.('scroll', onScroll, true);
    doc?.addEventListener?.('visibilitychange', onVisibility);
    doc?.addEventListener?.('pi-gui:workspace-generation', cancel);
    doc?.addEventListener?.('pi-gui:session-switch', cancel);
    view?.addEventListener?.('pagehide', cancel);
    if (view?.MutationObserver && doc?.documentElement) {
      detachObserver = new view.MutationObserver(() => {
        if (!container.isConnected) { cancel(); return; }
        const visible = items();
        for (const [key, record] of active) {
          if (!record.clone && visible.get(key)?.node !== record.node) settle(key, record);
        }
      });
      detachObserver.observe(doc.documentElement, { childList: true, subtree: true, attributes: true });
    }
    if (view?.ResizeObserver) {
      observedWidth = container.getBoundingClientRect().width;
      resizeObserver = new view.ResizeObserver(() => {
        // Compare the same painted border box on both sides. A padded tray's
        // initial contentRect delivery is narrower without any actual resize.
        const width = container.getBoundingClientRect().width;
        if (Number.isFinite(width) && Number.isFinite(observedWidth) && Math.abs(width - observedWidth) > 1) cancel();
        if (Number.isFinite(width)) observedWidth = width;
      });
      resizeObserver.observe(container);
    }
  }

  function timing() {
    const style = view.getComputedStyle(container);
    const token = style.getPropertyValue(durationToken).trim();
    const parsed = Number.parseFloat(token);
    const ms = Number.isFinite(parsed) ? parsed * (token.endsWith('ms') ? 1 : token.endsWith('s') ? 1000 : 1) : duration;
    const clamp = (value, min, max, fallback) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : fallback));
    const listDuration = clamp(ms, 240, 300, duration);
    return {
      entryDuration: clamp(entryDuration, 240, 300, listDuration),
      exitDuration: clamp(exitDuration, 240, 300, listDuration),
      reorderDuration: clamp(reorderDuration, 280, 360, 320),
      easing: style.getPropertyValue(easingToken).trim() || easing,
    };
  }

  function addAnimation(key, node, frames, options, clone = null) {
    let animation;
    try { animation = node.animate(frames, options); }
    catch { clone?.remove(); return false; }
    const record = { animation, node, clone };
    active.set(key, record);
    animation.onfinish = () => settle(key, record);
    animation.oncancel = () => settle(key, record);
    listenWhileActive();
    return true;
  }

  function sanitizeExit(node) {
    if (node.matches?.('script,iframe,object,embed,video,audio,source,track,webview,link,style,base,meta,[is]')
      || node.localName?.includes('-')) return null;
    const clone = node.cloneNode(true);
    for (const embedded of clone.querySelectorAll('script,iframe,object,embed,video,audio,source,track,webview,link,style,base,meta,img')) embedded.remove();
    for (const custom of clone.querySelectorAll('*')) {
      if (custom.localName?.includes('-') || custom.hasAttribute('is')) custom.remove();
    }
    const descendants = [clone, ...clone.querySelectorAll('*')];
    for (const item of descendants) {
      item.removeAttribute('aria-controls');
      for (const attribute of [...item.attributes]) {
        if (/^(id|name|for|form|href|xlink:href|autofocus|popover|contenteditable|srcdoc|src|srcset|action|formaction|formmethod|formenctype|formtarget|formnovalidate|target|poster|background|ping|manifest|download)$/i.test(attribute.name)
          || /^aria-/i.test(attribute.name)
          || /^on/i.test(attribute.name)) item.removeAttribute(attribute.name);
      }
      // Inline CSS can initiate a request through url(); keep ordinary inline
      // layout values for fidelity, but discard any declaration bundle that
      // could load an external image or resource.
      if (/url\s*\(/i.test(item.getAttribute('style') || '')) item.removeAttribute('style');
      if ('disabled' in item) item.disabled = true;
      item.tabIndex = -1;
    }
    clone.inert = true;
    clone.setAttribute('inert', '');
    clone.setAttribute('aria-hidden', 'true');
    clone.classList.add('pi-layout-motion-exit');
    clone.style.position = 'fixed';
    clone.style.left = '0';
    clone.style.top = '0';
    clone.style.width = '0';
    clone.style.height = '0';
    clone.style.margin = '0';
    clone.style.boxSizing = 'border-box';
    clone.style.pointerEvents = 'none';
    clone.style.userSelect = 'none';
    clone.style.zIndex = '1';
    return clone;
  }

  function animateExit(entry, timingOptions) {
    if (entry.node.isConnected || !canAnimate()) return;
    const key = `exit:${entry.key}`;
    if (active.has(key)) return;
    const clone = sanitizeExit(entry.node);
    if (!clone) return;
    Object.assign(clone.style, {
      left: `${entry.rect.left}px`, top: `${entry.rect.top}px`,
      width: `${entry.rect.width}px`, height: `${entry.rect.height}px`,
    });
    doc.body.append(clone);
    addAnimation(key, clone, [
      { opacity: opacityValue(entry.style.opacity), transform: 'translateY(0px)' },
      { opacity: 0, transform: 'translateY(-4px)' },
    ], { duration: timingOptions.exitDuration, easing: timingOptions.easing, fill: 'both' }, clone);
  }

  function opacityValue(value) {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 1;
  }

  function sameRect(a, b) {
    return ['left', 'top', 'width', 'height'].every(axis => Math.abs(a[axis] - b[axis]) < 0.5);
  }

  function update(mutator, { animate = false, animateExits = false } = {}) {
    if (disposed) return typeof mutator === 'function' ? mutator() : undefined;
    const eligible = canAnimate();
    // Both samples include the same live WAAPI effects. Their difference tells
    // us whether the underlying layout actually changed without stopping an
    // entry (including its opacity) for a text/status-only render.
    const first = eligible && (animate || active.size) ? items() : null;
    const result = typeof mutator === 'function' ? mutator() : undefined;
    if (!eligible || !canAnimate()) { cancel(); return result; }
    if (!first) return result;

    const paintedLast = items();
    const interrupted = new Set();
    for (const [key, record] of active) {
      if (record.clone) continue;
      const before = first.get(key), after = paintedLast.get(key);
      if (!before || after?.node !== record.node || before.node !== after.node) {
        settle(key, record);
      } else if (!sameRect(before.rect, after.rect)) {
        interrupted.add(key);
        settle(key, record);
      }
    }

    // Only affected effects have been removed. Measure their real destinations
    // together, then animate from the First painted position and transparency.
    const last = items();
    const timingOptions = timing();
    for (const [key, entry] of first) {
      const next = last.get(key);
      if (!next) {
        if (animate && animateExits && !entry.node.isConnected) animateExit(entry, timingOptions);
        continue;
      }
      if (entry.node !== next.node) continue;
      if (active.has(key) || (!animate && !interrupted.has(key))) continue;
      const dx = entry.rect.left - next.rect.left;
      const dy = entry.rect.top - next.rect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !interrupted.has(key)) continue;
      const baseTransform = view.getComputedStyle(next.node).transform || 'none';
      const startTransform = `translate(${dx}px, ${dy}px)${baseTransform === 'none' ? '' : ` ${baseTransform}`}`;
      addAnimation(key, next.node, [
        { transform: startTransform, ...(interrupted.has(key) ? { opacity: opacityValue(entry.style.opacity) } : {}) },
        { transform: baseTransform, ...(interrupted.has(key) ? { opacity: opacityValue(next.style.opacity) } : {}) },
      ], { duration: timingOptions.reorderDuration, easing: timingOptions.easing, fill: 'both' });
    }
    for (const [key, entry] of last) {
      if (!animate || first.has(key) || !entry.node.isConnected) continue;
      const baseTransform = view.getComputedStyle(entry.node).transform || 'none';
      const opacity = opacityValue(view.getComputedStyle(entry.node).opacity);
      addAnimation(key, entry.node, [
        { opacity: 0, transform: `translateY(4px)${baseTransform === 'none' ? '' : ` ${baseTransform}`}` },
        { opacity, transform: baseTransform },
      ], { duration: timingOptions.entryDuration, easing: timingOptions.easing, fill: 'both' });
    }
    return result;
  }

  function suspend() {
    suspended++;
    cancel();
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      suspended = Math.max(0, suspended - 1);
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancel();
  }

  return { update, cancel, suspend, dispose };
}
