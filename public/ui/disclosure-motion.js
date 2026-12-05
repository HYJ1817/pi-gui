import { findScrollContainer, preserveScrollAround } from '../reading-position.js';

// Local layout motion only. Callers commit their own disclosure/preferences and
// keep their original DOM. Automatic state, history and stream paints never run
// this controller. In particular, no Thinking node is registered here.
const STYLES = ['display', 'overflow', 'box-sizing', 'min-height', 'animation'];
const INSETS = ['paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth'];
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const controllers = new WeakMap();

function disclosureMarker(container, view) {
  if (container.matches('.execution-activity-item')) {
    const element = container.querySelector(':scope > .execution-head > .execution-chevron');
    return element && view.CSS?.supports?.('selector(.execution-chevron::before)')
      ? { element, pseudo: '::before' } : null;
  }
  const element = container.querySelector(':scope > .conversation-work-head > .conversation-work-chevron svg, '
    + ':scope > .execution-head > .execution-chevron, :scope > .tl-body > .tl-head .tl-toggle svg, '
    + ':scope > .plan-head .plan-chev svg');
  return element ? { element, pseudo: null } : null;
}

function milliseconds(style, name, fallback) {
  const token = style.getPropertyValue(name).trim();
  const value = Number.parseFloat(token);
  return Number.isFinite(value) ? value * (token.endsWith('ms') ? 1 : 1000) : fallback;
}

export function createDisclosureMotion(body, { anchor, container = body.parentElement, details = null } = {}) {
  if (controllers.has(body)) return controllers.get(body);
  body.dataset.disclosureContent = '';
  const document = body.ownerDocument, view = document.defaultView;
  const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)');
  let animation = null, markerAnimation = null, frame = null, generation = 0, clean = null;

  function cancel() {
    generation++;
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
    if (animation) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
      animation = null;
    }
    markerAnimation?.cancel();
    markerAnimation = null;
    clean?.();
    clean = null;
  }

  function visibleOwner() {
    return body.isConnected && anchor?.isConnected && !body.parentElement?.closest('[hidden], [inert]')
      && !document.hidden;
  }

  // Existing mixed work logs may adopt a native Thinking node. Their original
  // fold stays instant: animating its ancestor would also change frozen
  // Thinking's folding, even though no Thinking implementation was edited.
  function containsThinking() {
    const selector = '.think, .ui2-runtime-thinking, .thinking-dots, [data-conversation-work-kind="thinking"]';
    return body.matches(selector) || Boolean(body.querySelector(selector));
  }

  function run(change, { animate = true, onSettled = null } = {}) {
    const mayAnimate = animate && !media?.matches && visibleOwner() && !containsThinking() && typeof body.animate === 'function';
    const marker = mayAnimate ? disclosureMarker(container, view) : null;
    const markerFrom = marker ? view.getComputedStyle(marker.element, marker.pseudo).transform : null;
    const continuing = animation !== null;
    const before = mayAnimate && (!body.hidden || continuing) ? body.getBoundingClientRect().height : 0;
    const paintedStyle = mayAnimate && continuing ? view.getComputedStyle(body) : null;
    const paintedInsets = paintedStyle ? Object.fromEntries(INSETS.map(name => [name, paintedStyle[name]])) : null;
    const wasHidden = body.hidden;
    const scroll = mayAnimate ? findScrollContainer(anchor) : null;
    const owner = anchor?.closest('[data-conversation-id]');
    const ownerId = owner?.getAttribute('data-conversation-id');
    const parent = body.parentElement;
    const content = anchor?.closest('.thread, .rtc-timeline, [data-reading-content]');
    const top = scroll?.scrollTop || 0;
    const viewport = scroll?.getBoundingClientRect();
    const headOffset = viewport ? anchor.getBoundingClientRect().top - viewport.top : 0;
    const containerHeight = viewport ? container.getBoundingClientRect().height : 0;
    const above = viewport && container.getBoundingClientRect().bottom <= viewport.top + 1;
    const pinned = scroll && scroll.scrollHeight - top - scroll.clientHeight <= 24;
    cancel();
    if (mayAnimate) container.dataset.disclosureMoving = '';
    // Only the visual interval extends the existing one-shot compensation.
    const result = mayAnimate ? change() : preserveScrollAround(anchor, change);
    if (body.hidden && body.contains(document.activeElement)) anchor?.focus({ preventScroll: true });
    if (!mayAnimate || !visibleOwner()) { delete container.dataset.disclosureMoving; onSettled?.(); return result; }
    const closing = body.hidden;
    // calc-size interpolates this body's intrinsic destination as text grows,
    // without an inherited interpolate-size setting reaching Thinking children.
    const intrinsic = view.CSS?.supports?.('height', 'calc-size(auto, size)') === true;
    const style = view.getComputedStyle(body);
    const after = closing ? 0 : body.getBoundingClientRect().height;
    if (Math.abs(before - after) < .5) { delete container.dataset.disclosureMoving; onSettled?.(); return result; }
    const saved = STYLES.map(name => [name, body.style.getPropertyValue(name), body.style.getPropertyPriority(name)]);
    const accessibility = ['inert', 'aria-hidden'].map(name => [name, body.getAttribute(name)]);
    const priorDuration = container.style.getPropertyValue('--disclosure-motion-duration');
    const durationPriority = container.style.getPropertyPriority('--disclosure-motion-duration');
    const long = Math.max(before, after) > 360;
    const duration = Math.max(long ? 300 : 240, Math.min(long ? 360 : 300,
      milliseconds(style, long ? '--motion-duration-disclosure-long' : '--motion-duration-disclosure', long ? 330 : 270)));
    const easing = style.getPropertyValue('--motion-ease-disclosure').trim() || 'cubic-bezier(.22,1,.36,1)';
    container.style.setProperty('--disclosure-motion-duration', duration + 'ms');
    container.dataset.disclosureMoving = '';
    body.dataset.disclosurePainting = '';
    if (details) details.dataset.disclosureMoving = '';
    // hidden is the immediate semantic state. During closing only this inert,
    // aria-hidden original paints; never override a generic [hidden] selector.
    if (closing) { body.setAttribute('inert', ''); body.setAttribute('aria-hidden', 'true'); }
    body.style.setProperty('display', style.display === 'none' ? 'block' : style.display, 'important');
    body.style.setProperty('overflow', 'clip');
    body.style.setProperty('box-sizing', 'border-box');
    body.style.setProperty('min-height', '0');
    body.style.setProperty('animation', 'none');
    const from = { height: before + 'px' }, to = { height: !closing && intrinsic ? 'calc-size(auto, size)' : after + 'px' };
    // Border-box height alone cannot shrink below padding/borders. Include the
    // local insets/margins so zero really releases all neighbouring layout.
    for (const name of INSETS) {
      const value = style[name] || '0px';
      from[name] = paintedInsets?.[name] || (wasHidden ? '0px' : value);
      to[name] = closing ? '0px' : value;
    }
    let compensate = true, expectedTop = top;
    const own = generation;
    const current = () => visibleOwner() && body.parentElement === parent
      && (!content || content.contains(anchor)) && (!owner || owner.getAttribute('data-conversation-id') === ownerId);
    const userScroll = () => { compensate = false; };
    const keyScroll = event => { if (SCROLL_KEYS.has(event.key)) userScroll(); };
    const movedScroll = () => { if (Math.abs(scroll.scrollTop - expectedTop) > 1) userScroll(); };
    function applyScroll() {
      if (!scroll || !compensate) return;
      const maximum = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      let next = scroll.scrollTop;
      if (pinned) next = maximum;
      else if (above) next = top + container.getBoundingClientRect().height - containerHeight;
      else next += anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - headOffset;
      expectedTop = Math.max(0, Math.min(maximum, next));
      if (Math.abs(scroll.scrollTop - expectedTop) > .5) scroll.scrollTop = expectedTop;
    }
    function tick() {
      frame = null;
      if (generation !== own) return;
      if (!current()) { cancel(); return; }
      // WAAPI owns interpolation; these scoped geometry reads/writes exist only
      // for actual conversation scroll anchoring, never height measurement.
      applyScroll();
      if (scroll) frame = view.requestAnimationFrame(tick);
    }
    const finish = () => {
      if (generation !== own) return;
      const restore = current() && compensate;
      cancel();
      if (restore) applyScroll();
    };
    const observer = view.MutationObserver ? new view.MutationObserver(records => {
      // Identity changes still cancel A→B→A in a single task. Streaming does
      // not snap a closing height to zero or restart intrinsic interpolation.
      const invalidated = records.some(record => [...record.removedNodes || []].some(node => node === body || node.contains?.(anchor))
        || record.type === 'attributes' && (record.target === body || record.target === owner || record.target.contains?.(anchor)));
      const contentChanged = records.some(record => record.type !== 'attributes' && body.contains(record.target));
      if (!current() || invalidated || containsThinking() || contentChanged && !closing && !intrinsic) finish();
    }) : null;
    const mediaChange = () => { if (media.matches) finish(); };
    const pageChange = () => { if (document.hidden) finish(); };
    clean = () => {
      observer?.disconnect();
      media?.removeEventListener?.('change', mediaChange);
      document.removeEventListener('visibilitychange', pageChange);
      document.removeEventListener('pi-gui:workspace-view', finish);
      view.removeEventListener('blur', finish);
      view.removeEventListener('resize', finish);
      scroll?.removeEventListener('wheel', userScroll);
      scroll?.removeEventListener('touchmove', userScroll);
      scroll?.removeEventListener('pointerdown', userScroll);
      scroll?.removeEventListener('keydown', keyScroll);
      scroll?.removeEventListener('scroll', movedScroll);
      for (const [name, value, priority] of saved) {
        if (value) body.style.setProperty(name, value, priority);
        else body.style.removeProperty(name);
      }
      for (const [name, value] of accessibility) {
        if (value === null) body.removeAttribute(name);
        else body.setAttribute(name, value);
      }
      if (priorDuration) container.style.setProperty('--disclosure-motion-duration', priorDuration, durationPriority);
      else container.style.removeProperty('--disclosure-motion-duration');
      delete container.dataset.disclosureMoving;
      delete body.dataset.disclosurePainting;
      if (details) delete details.dataset.disclosureMoving;
      onSettled?.();
    };
    try {
      animation = body.animate([from, to], { duration, easing, fill: 'both' });
      animation.onfinish = finish;
      animation.oncancel = finish;
      if (marker) {
        const markerTo = view.getComputedStyle(marker.element, marker.pseudo).transform;
        markerAnimation = marker.element.animate([{ transform: markerFrom || 'none' }, { transform: markerTo || 'none' }],
          { duration, easing, fill: 'both', ...(marker.pseudo ? { pseudoElement: marker.pseudo } : {}) });
      }
    } catch { cancel(); return result; }
    observer?.observe(document.documentElement, { childList: true, subtree: true,
      attributes: true, characterData: true, attributeFilter: ['hidden', 'inert', 'open', 'data-conversation-id', 'data-view'] });
    media?.addEventListener?.('change', mediaChange);
    document.addEventListener('visibilitychange', pageChange);
    document.addEventListener('pi-gui:workspace-view', finish);
    view.addEventListener('blur', finish);
    view.addEventListener('resize', finish);
    scroll?.addEventListener('wheel', userScroll, { passive: true });
    scroll?.addEventListener('touchmove', userScroll, { passive: true });
    scroll?.addEventListener('pointerdown', userScroll, { passive: true });
    scroll?.addEventListener('keydown', keyScroll);
    scroll?.addEventListener('scroll', movedScroll, { passive: true });
    applyScroll();
    if (scroll) frame = view.requestAnimationFrame(tick);
    return result;
  }

  const controller = { run, cancel };
  controllers.set(body, controller);
  return controller;
}

/** Explicitly bind the retry technical disclosure, never arbitrary details.
 * summary retains native Enter/Space→click activation. The open attribute is
 * committed synchronously, including on browsers without ::details-content. */
export function bindDetailsMotion(details, body) {
  if (!details.matches('.msg-retry-details')) return null;
  const summary = details.querySelector(':scope > summary');
  if (!summary || !body) return null;
  const motion = createDisclosureMotion(body, { anchor: summary, container: details, details });
  function sync() {
    body.hidden = !details.open;
    summary.setAttribute('aria-expanded', String(details.open));
  }
  sync();
  summary.addEventListener('click', event => {
    if (event.defaultPrevented || event.target.closest('a, button, input, select, textarea')) return;
    event.preventDefault();
    const supported = details.ownerDocument.defaultView.CSS?.supports?.('selector(details::details-content)') === true;
    motion.run(() => { details.open = !details.open; sync(); }, { animate: supported });
  });
  details.addEventListener('toggle', () => {
    if (body.hidden === !details.open) return;
    motion.cancel(); sync();
  });
  return motion;
}
