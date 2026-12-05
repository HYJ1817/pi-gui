/* In-flow search geometry only. The sidebar owns open state, semantics and
 * focus, and commits them in update() before any visual transition starts. */
const active = new WeakMap();

export function transitionSearchBar(bar, opening, update, { anchor, immediate = false } = {}) {
  const previous = bar && active.get(bar);
  const view = bar?.ownerDocument.defaultView;
  const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (!bar?.isConnected || immediate || media?.matches || typeof bar.animate !== 'function') {
    previous?.cancel();
    update();
    return;
  }
  const row = bar.querySelector('.pj-search-row');
  const currentHeight = previous || !opening ? bar.getBoundingClientRect().height : 0;
  const currentStyle = previous ? view.getComputedStyle(bar) : null;
  const currentMargin = currentStyle?.marginBottom;
  const rowStyle = previous && row ? view.getComputedStyle(row) : null;
  const rowFrame = rowStyle ? { clipPath: rowStyle.clipPath, opacity: rowStyle.opacity } : null;
  previous?.cancel();
  update();

  const saved = { display: bar.style.display, overflow: bar.style.overflow };
  // Closing removes search-open immediately. Only this visual owner keeps the
  // outgoing, already inert search in flow until its height reaches zero.
  bar.style.display = 'flex';
  const height = bar.getBoundingClientRect().height;
  const style = view.getComputedStyle(bar);
  const margin = style.marginBottom || '6px';
  const rowRect = row?.getBoundingClientRect();
  const source = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
  const origin = rowRect ? Math.max(0, Math.min(rowRect.width - 26, (source ? source.left + source.width / 2 : rowRect.left + 13) - rowRect.left - 13)) : 0;
  const clipped = rowRect ? `inset(0px ${Math.max(0, rowRect.width - origin - 26)}px 0px ${origin}px round 7px)` : 'inset(0 100% 0 0)';
  const ease = style.getPropertyValue('--motion-ease-overlay').trim() || 'cubic-bezier(.22,1,.36,1)';
  const token = style.getPropertyValue(opening ? '--motion-duration-search' : '--motion-duration-search-close').trim();
  const parsed = Number.parseFloat(token);
  const milliseconds = Number.isFinite(parsed) ? parsed * (token.endsWith('ms') ? 1 : 1000) : opening ? 280 : 250;
  const duration = Math.max(opening ? 240 : 220, Math.min(opening ? 300 : 280, milliseconds));
  const animations = [];
  let observer;
  const cancel = () => {
    if (active.get(bar) !== record) return;
    active.delete(bar);
    for (const animation of animations) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    }
    bar.style.display = saved.display;
    bar.style.overflow = saved.overflow;
    if (!bar.getAttribute('style')) bar.removeAttribute('style');
    observer?.disconnect();
    media?.removeEventListener?.('change', onMedia);
    view.removeEventListener('resize', cancel);
    view.removeEventListener('pagehide', cancel);
    bar.ownerDocument.removeEventListener('visibilitychange', onHidden);
  };
  const record = { cancel };
  const onMedia = () => { if (media.matches) cancel(); };
  const onHidden = () => { if (bar.ownerDocument.hidden) cancel(); };
  active.set(bar, record);
  if (height <= 0) { cancel(); return; }
  bar.style.overflow = 'clip';
  try {
    const main = bar.animate([
      { height: `${currentHeight}px`, marginBottom: currentMargin || (opening ? '0px' : margin) },
      { height: `${opening ? height : 0}px`, marginBottom: opening ? margin : '0px' },
    ], { duration, easing: ease, fill: 'both' });
    animations.push(main);
    if (row) animations.push(row.animate([
      rowFrame || { clipPath: opening ? clipped : 'inset(0px 0px 0px 0px round 7px)', opacity: opening ? .3 : 1 },
      { clipPath: opening ? 'inset(0px 0px 0px 0px round 7px)' : clipped, opacity: opening ? 1 : .15 },
    ], { duration, easing: ease, fill: 'both' }));
    main.onfinish = cancel;
    main.oncancel = cancel;
  } catch {
    cancel();
    return;
  }
  observer = view.MutationObserver ? new view.MutationObserver(() => {
    if (!bar.isConnected || bar.parentElement?.closest('[hidden], [inert]')) cancel();
  }) : null;
  observer?.observe(bar.ownerDocument.documentElement, { childList: true, subtree: true });
  media?.addEventListener?.('change', onMedia);
  view.addEventListener('resize', cancel);
  view.addEventListener('pagehide', cancel);
  bar.ownerDocument.addEventListener('visibilitychange', onHidden);
}
