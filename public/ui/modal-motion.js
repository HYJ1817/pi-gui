/* Visual projection only. The dialog owner still hides, releases and settles
 * synchronously. At most one inert exit image survives across both layers. */
let exiting = null;

const localStart = 'translate(0px, 10px) scale(0.96)';
const identity = 'translate(0px, 0px) scale(1)';

function visibleRect(node, view) {
  if (!node?.isConnected || typeof node.getBoundingClientRect !== 'function'
    || node.closest('[hidden], [inert], [aria-hidden="true"]')) return null;
  const style = view.getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return null;
  const rect = node.getBoundingClientRect();
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0
    || rect.left >= view.innerWidth || rect.top >= view.innerHeight) return null;
  return rect;
}

function sourceTransform(source, target) {
  return `translate(${source.left + source.width / 2 - target.left - target.width / 2}px, ${source.top + source.height / 2 - target.top - target.height / 2}px) scale(${source.width / target.width}, ${source.height / target.height})`;
}

function inertImage(layer) {
  const image = layer.cloneNode(true);
  // Never duplicate an embedded/native view, executable DOM, or a form owner.
  image.querySelectorAll('iframe,webview,object,embed,script,link,style,video,audio').forEach(node => node.remove());
  for (const node of [image, ...image.querySelectorAll('*')]) {
    for (const attr of [...node.attributes]) {
      if (/^(id|name|for|form|href|autofocus|popover|contenteditable|srcdoc)$/i.test(attr.name)
        || attr.name.startsWith('aria-') || attr.name.startsWith('on')
        || /native|browser|runtime/i.test(attr.name)) node.removeAttribute(attr.name);
    }
    if (node.matches('button,input,textarea,select,option,fieldset')) node.disabled = true;
    node.tabIndex = -1;
  }
  image.hidden = false;
  image.classList.add('modal-motion-exit');
  image.inert = true;
  image.setAttribute('inert', '');
  image.setAttribute('aria-hidden', 'true');
  image.style.pointerEvents = 'none';
  return image;
}

export function createModalMotion(layer, card) {
  const view = layer.ownerDocument.defaultView;
  const doc = layer.ownerDocument;
  let active = null;
  let source = null;
  let kind = 'modal';

  function snapshot() {
    if (!active) return null;
    const geometry = view.getComputedStyle(active.geometry);
    return {
      transform: geometry.transform === 'none' ? identity : geometry.transform,
      veil: view.getComputedStyle(active.node, '::before').opacity || '1',
      content: active.contents.map(node => view.getComputedStyle(node).opacity || '1'),
    };
  }

  function cancel() {
    const record = active;
    active = null;
    if (!record) return;
    for (const animation of record.animations) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    }
    for (const cleanup of record.cleanups) cleanup();
    if (record.ghost) record.node.remove();
    else if (record.geometry.parentNode) {
      const focused = doc.activeElement;
      const retainFocus = record.geometry.contains(focused);
      const parent = record.geometry.parentNode;
      for (const child of [...record.geometry.childNodes]) {
        // Chromium's state-preserving move avoids a blur/change on live inputs.
        if (typeof parent.moveBefore === 'function') parent.moveBefore(child, record.geometry);
        else parent.insertBefore(child, record.geometry);
      }
      record.geometry.remove();
      if (retainFocus && focused.isConnected && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    }
    if (exiting === record) exiting = null;
    if (record.ghost || !source?.isConnected) source = null;
  }

  function available() {
    return layer.isConnected && typeof layer.animate === 'function'
      && !view.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  function duration(token, fallback) {
    const value = view.getComputedStyle(layer).getPropertyValue(token).trim();
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed * (value.endsWith('ms') ? 1 : 1000) : fallback;
  }

  function start(node, targetCard, from, to, ghost) {
    const geometry = doc.createElement('div');
    geometry.className = 'modal-motion-geometry';
    targetCard.replaceWith(geometry);
    geometry.append(targetCard);
    // Confirmation facts and risks stay readable from the first frame.
    const contents = kind === 'confirm' ? [] : [...targetCard.children].filter(child => !child.matches('[data-material]') && !child.querySelector('[data-material]'));
    const record = { node, geometry, contents, ghost, animations: [], cleanups: [], cancel };
    active = record;
    if (ghost) exiting = record;
    const total = kind === 'confirm' ? duration('--motion-duration-confirm', 280)
      : kind === 'detail' ? duration('--motion-duration-modal-detail', 380) : duration('--motion-duration-modal', 320);
    const ms = ghost ? Math.max(250, total - 60) : total;
    const easing = view.getComputedStyle(layer).getPropertyValue('--motion-ease-out').trim() || 'cubic-bezier(.32,.72,0,1)';
    function animate(element, frames, extra = {}) {
      const animation = element.animate(frames, { duration: ms, easing, fill: 'both', ...extra });
      record.animations.push(animation);
      animation.onfinish = () => {
        if (active !== record) return;
        animation.onfinish = null;
        animation.oncancel = null;
        animation.cancel();
        record.animations = record.animations.filter(item => item !== animation);
        if (!record.animations.length) cancel();
      };
      animation.oncancel = () => { if (active === record) cancel(); };
    }
    const interrupt = () => cancel();
    for (const type of ['blur', 'resize', 'pagehide']) {
      view.addEventListener(type, interrupt);
      record.cleanups.push(() => view.removeEventListener(type, interrupt));
    }
    doc.addEventListener('scroll', interrupt, true);
    record.cleanups.push(() => doc.removeEventListener('scroll', interrupt, true));
    const nativeReveal = event => {
      if (record.ghost && event.detail?.open && event.detail?.surface === 'browser') cancel();
    };
    doc.addEventListener('pi-gui:right-pane', nativeReveal);
    record.cleanups.push(() => doc.removeEventListener('pi-gui:right-pane', nativeReveal));
    const visibility = () => { if (doc.hidden) cancel(); };
    doc.addEventListener('visibilitychange', visibility);
    record.cleanups.push(() => doc.removeEventListener('visibilitychange', visibility));
    const media = view.matchMedia?.('(prefers-reduced-motion: reduce)');
    media?.addEventListener?.('change', interrupt);
    record.cleanups.push(() => media?.removeEventListener?.('change', interrupt));
    const observer = new view.MutationObserver(() => {
      if (!node.isConnected || !targetCard.isConnected || (source && !visibleRect(source, view))) cancel();
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'inert'] });
    record.cleanups.push(() => observer.disconnect());
    try {
      animate(geometry, [{ transform: from.transform }, { transform: to.transform }]);
      // The veil is a sibling painting surface, not the glass card's ancestor.
      animate(node, [{ opacity: from.veil }, { opacity: to.veil }], { pseudoElement: '::before' });
      contents.forEach((child, index) => animate(child, [
        { opacity: from.content?.[index] ?? (ghost ? '1' : '0') },
        { opacity: ghost ? '0' : '1' },
      ], { duration: Math.round(ms * (ghost ? 0.8 : 0.72)) }));
    } catch {
      // Unsupported WAAPI/pseudo-element environments keep immediate semantics.
      cancel();
    }
  }

  return {
    enter({ motionSource = null, confirm = false } = {}) {
      const current = snapshot();
      cancel();
      source = null;
      if (!available()) return;
      const origin = confirm ? null : visibleRect(motionSource, view);
      const target = card.getBoundingClientRect();
      if (!(target.width > 0 && target.height > 0)) return;
      source = origin ? motionSource : null;
      kind = confirm ? 'confirm' : origin ? 'detail' : 'modal';
      start(layer, card, current || { transform: origin ? sourceTransform(origin, target) : localStart, veil: '0' }, { transform: identity, veil: '1' }, false);
    },
    exit() {
      if (layer.hidden || !card.childNodes.length) return;
      const current = snapshot();
      cancel();
      if (!available()) { source = null; return; }
      // The existing pane owner restores native Browser visibility as soon as
      // #modal/#confirmLayer becomes hidden. A page exit image cannot safely
      // overlay that WebContentsView, so settle visually at the same boundary.
      const pane = doc.getElementById('rightPane');
      if (pane && !pane.hidden && pane.dataset.surface === 'browser'
        && pane.querySelector('.rp-viewport:not([hidden])')) { source = null; return; }
      const target = card.getBoundingClientRect();
      if (!(target.width > 0 && target.height > 0)) return;
      const origin = visibleRect(source, view);
      if (source && !origin) { source = null; return; }
      exiting?.cancel();
      const image = inertImage(layer);
      const imageCard = image.querySelector('.modal-card');
      if (!imageCard) return;
      // Freeze only the disposable image after embedded native nodes are omitted.
      imageCard.style.width = target.width + 'px';
      imageCard.style.height = target.height + 'px';
      imageCard.style.maxWidth = 'none';
      imageCard.style.maxHeight = 'none';
      doc.body.append(image);
      start(image, imageCard, current || { transform: identity, veil: '1' }, { transform: origin ? sourceTransform(origin, target) : localStart, veil: '0' }, true);
    },
    cancel,
  };
}
