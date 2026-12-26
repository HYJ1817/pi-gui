import { createIcon } from './icons.js';
import { createSurfaceMotion } from './surface-motion.js';
/* 浮层。
 *
 * 模型选择、思考等级、上下文提示都用同一套：根据可用空间贴近触发元素，
 * 右边缘对齐并夹紧到视口内。
 *
 * 浮层元素在这里创建并常驻（不是每次新建），所以调用方通过 openPop /
 * closePop 操作，并可以用 pop / currentAnchor() 读它的状态。 */

export const pop = document.createElement('div');
pop.className = 'pop';
pop.dataset.material = 'glass';
pop.id = 'composerPopover';
pop.hidden = true;
document.body.appendChild(pop);

let anchor = null;
let anchorRect = null;
let anchorPlacement = 'above';
/* Business state follows the persistent surface; its decorative exit copy
 * never changes the live popover's hidden/content contract. */
let popOpen = false;
let motionEnabled = false;
const surfaceMotion = createSurfaceMotion(pop, {
  durationToken: '--motion-duration-model',
  duration: 280,
  exitDuration: 180,
  scale: .96,
  distance: 10,
  content: () => [...pop.children],
});
const helpTextId = 'settingsHelpPopoverText';
let exitCopy = null;
let exitCopyMotion = null;
let exitCopyAnchor = null;

function removeExitCopy(target = null) {
  const frame = exitCopyAnchor === target ? exitCopyMotion?.sample() : null;
  exitCopyMotion?.cancel();
  exitCopyMotion = null;
  exitCopy?.remove();
  exitCopy = null;
  exitCopyAnchor = null;
  return frame;
}

function createExitCopy() {
  const view = pop.ownerDocument.defaultView;
  const computed = view.getComputedStyle(pop);
  const pairs = [];
  let copiedRows = 0;
  const cloneVisualTree = (source) => {
    if (source.nodeType !== 1) return source.cloneNode(false);
    if (source.matches('.ui3-model-item, .pop-item')) {
      if (source.closest('[hidden]')) return null;
      const row = source.getBoundingClientRect();
      const viewport = source.closest('.model-pane-list, .pop-provider-models, .pop')?.getBoundingClientRect();
      if (row.width > 0 && row.height > 0 && viewport?.height > 0
        && (row.bottom <= viewport.top || row.top >= viewport.bottom)) return null;
      if (copiedRows >= 16) return null;
      copiedRows++;
    }
    const copy = source.cloneNode(false);
    pairs.push({ source, copy });
    for (const child of source.childNodes) {
      const childCopy = cloneVisualTree(child);
      if (childCopy) copy.appendChild(childCopy);
    }
    return copy;
  };
  const copy = cloneVisualTree(pop);
  copy.hidden = false;
  copy.removeAttribute('id');
  copy.removeAttribute('popover');
  copy.inert = true;
  copy.setAttribute('data-motion-exit-copy', '');
  copy.style.pointerEvents = 'none';
  copy.style.transform = computed.transform === 'none' ? '' : computed.transform;
  copy.style.transformOrigin = computed.transformOrigin;

  const visualProperties = [
    'display', 'position', 'box-sizing', 'align-items', 'justify-content', 'gap',
    'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
    'padding', 'margin', 'border', 'border-radius', 'background', 'color',
    'font', 'font-size', 'font-weight', 'line-height', 'text-align', 'text-overflow',
    'white-space', 'overflow', 'grid-template-columns', 'grid-column', 'grid-row',
    'flex', 'opacity', 'cursor',
  ];
  // Removing identity must not drop #composerPopover's shell geometry.
  for (const property of ['box-sizing', 'padding', 'margin', 'border', 'border-radius',
    'overflow', 'min-width', 'max-width', 'min-height', 'max-height']) {
    copy.style.setProperty(property, computed.getPropertyValue(property));
  }
  if (pop.offsetWidth) copy.style.width = `${pop.offsetWidth}px`;
  if (pop.offsetHeight) copy.style.height = `${pop.offsetHeight}px`;
  for (let index = pairs.length - 1; index >= 0; index--) {
    const { source, copy: node } = pairs[index];
    const frame = view.getComputedStyle(source);
    for (const attribute of [...node.attributes]) {
      if (attribute.name === 'id' || attribute.name === 'name' || attribute.name === 'popover'
        || attribute.name === 'autofocus' || attribute.name === 'for'
        || attribute.name.startsWith('aria-') || attribute.name === 'role' || /^on/i.test(attribute.name)) {
        node.removeAttribute(attribute.name);
      }
    }
    if ('tabIndex' in node) node.tabIndex = -1;
    if (node.hasAttribute('contenteditable')) node.setAttribute('contenteditable', 'false');
    if (!node.hasAttribute('data-material')) {
      if (frame.transform && frame.transform !== 'none') node.style.transform = frame.transform;
      if (frame.transformOrigin) node.style.transformOrigin = frame.transformOrigin;
      if (frame.opacity) node.style.opacity = frame.opacity;
    }
    if (!['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION', 'A'].includes(source.tagName)) continue;

    const tag = source.tagName === 'INPUT' || source.tagName === 'A' ? 'span' : 'div';
    const staticNode = pop.ownerDocument.createElement(tag);
    for (const attribute of [...node.attributes]) {
      if (attribute.name !== 'type' && attribute.name !== 'disabled' && attribute.name !== 'href') {
        staticNode.setAttribute(attribute.name, attribute.value);
      }
    }
    staticNode.style.cssText = node.style.cssText;
    const style = view.getComputedStyle(source);
    for (const property of visualProperties) {
      const value = style.getPropertyValue(property);
      if (value) staticNode.style.setProperty(property, value);
    }
    if (source.tagName === 'INPUT') staticNode.textContent = source.value || source.placeholder || '';
    else if (source.tagName === 'TEXTAREA' || source.tagName === 'OPTION') staticNode.textContent = source.value || source.textContent;
    else while (node.firstChild) staticNode.appendChild(node.firstChild);
    node.replaceWith(staticNode);
    pairs[index].copy = staticNode;
  }
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  return copy;
}

export const currentAnchor = () => anchor;
export const popVisible = () => popOpen && !pop.hidden;

let composingTarget = null;
export function isPopoverComposing(event) {
  return Boolean(event?.isComposing || event?.keyCode === 229 || pop.contains(composingTarget));
}
const startComposition = event => { composingTarget = event.target; };
const endComposition = event => { if (composingTarget === event.target) composingTarget = null; };
pop.addEventListener('compositionstart', startComposition, true);
pop.addEventListener('compositionupdate', startComposition, true);
pop.addEventListener('compositionend', endComposition, true);
pop.addEventListener('focusout', endComposition);

function clearHelpAnchor() {
  if (!pop.classList.contains('help-mode')) return;
  // Leave the top layer before hiding/reparenting the persistent shared node.
  if (pop.hasAttribute('popover')) {
    pop.hidePopover();
    pop.removeAttribute('popover');
  }
  pop.classList.remove('help-inline');
  anchor?.removeAttribute('aria-describedby');
  if (pop.parentElement !== document.body) document.body.appendChild(pop);
}

export function closePop({ restoreFocus = false, immediate = false } = {}) {
  if (!popOpen) {
    if (immediate) removeExitCopy();
    if (restoreFocus && anchor?.isConnected) anchor.focus();
    return;
  }
  const previous = anchor;
  const previousPlacement = anchorPlacement;
  const animateExit = motionEnabled && !pop.classList.contains('help-mode') && surfaceMotion.canAnimate({ immediate });
  const copy = animateExit ? createExitCopy() : null;
  removeExitCopy();
  if (copy) {
    pop.ownerDocument.body.appendChild(copy);
    exitCopy = copy;
    exitCopyAnchor = previous;
  }
  popOpen = false;
  pop.dispatchEvent(new pop.ownerDocument.defaultView.Event('pi-gui:popover-close'));
  clearHelpAnchor();
  if (previous) previous.setAttribute('aria-expanded', 'false');
  anchor = null;
  anchorRect = null;
  composingTarget = null;
  pop.inert = true;
  pop.setAttribute('aria-hidden', 'true');
  pop.style.pointerEvents = 'none';
  if (restoreFocus && previous?.isConnected) previous.focus();
  else if (pop.contains(document.activeElement)) document.activeElement.blur?.();
  surfaceMotion.cancel();
  motionEnabled = false;
  pop.hidden = true;
  pop.innerHTML = '';
  pop.classList.remove('tip-mode', 'model-mode', 'help-mode', 'model-menu');
  delete pop.dataset.materialKind;
  pop.style.maxHeight = '';
  pop.style.minWidth = '';
  pop.style.maxWidth = '';
  pop.style.pointerEvents = '';
  pop.inert = false;
  pop.removeAttribute('aria-hidden');
  if (copy) {
    const closeCopy = copy;
    const copyMotion = createSurfaceMotion(copy, {
      durationToken: '--motion-duration-model', duration: 280, exitDuration: 180,
      scale: .96, distance: 10, content: () => [...copy.children],
    });
    copyMotion.setOrigin(previous, previousPlacement);
    exitCopyMotion = copyMotion;
    copyMotion.exit(() => {
      if (exitCopy !== closeCopy) return;
      exitCopyMotion = null;
      exitCopy = null;
      exitCopyAnchor = null;
      closeCopy.remove();
    });
  }
}

export function openPop(target, { tip = false, model = false, motion = false, help = false, align = 'right', focus = true } = {}) {
  const continuingMotion = popOpen && !pop.hidden && motionEnabled && anchor === target;
  const fromFrame = removeExitCopy(target);
  if (!continuingMotion) surfaceMotion.cancel();
  clearHelpAnchor();
  popOpen = true;
  pop.hidden = false;
  pop.inert = false;
  pop.removeAttribute('aria-hidden');
  pop.style.pointerEvents = '';
  motionEnabled = Boolean(model || motion);
  if (anchor && anchor !== target) anchor.setAttribute('aria-expanded', 'false');
  pop.classList.toggle('tip-mode', tip);
  pop.classList.toggle('model-mode', model);
  if (!help && (model || tip)) pop.dataset.materialKind = 'composer';
  else delete pop.dataset.materialKind;
  pop.classList.toggle('help-mode', help);
  // Help is mounted inside its dialog's accessible region. That dialog already
  // owns the backdrop; do not filter the same pixels a second time.
  pop.dataset.material = help && target.closest('[data-material="glass"]') ? 'solid' : 'glass';
  pop.setAttribute('role', help ? 'region' : tip ? 'tooltip' : 'dialog');
  pop.setAttribute('aria-label', help ? target.getAttribute('aria-label') : tip ? '上下文占用' : '选择选项');
  const helpDialog = help ? target.closest('[aria-modal="true"]') : null;
  if (help) {
    target.setAttribute('aria-describedby', helpTextId);
    // Keep the disclosure inside the modal's accessible region, when present.
    helpDialog?.appendChild(pop);
  }
  const inlineHelp = helpDialog && typeof pop.showPopover !== 'function';
  if (helpDialog) {
    if (inlineHelp) {
      // Old engines must not position a fixed descendant of a filtered card.
      // Keep a readable in-flow disclosure, rather than changing the material
      // preference or moving the description outside its accessible dialog.
      pop.classList.add('help-inline');
    } else {
      // A manual native popover escapes the card's filter containing block and
      // overflow clipping without changing DOM/ARIA ownership or focus rules.
      pop.setAttribute('popover', 'manual');
      pop.showPopover();
    }
  }

  // Native Browser content cannot be covered by page z-index. Keep anchored
  // menus on the available side of the existing pane without changing it.
  const pane = document.getElementById('rightPane');
  const edge = pane && !pane.hidden && !(help && pane.contains(target))
    ? Math.max(40, Math.min(window.innerWidth, pane.getBoundingClientRect().left)) : window.innerWidth;
  pop.style.minWidth = Math.min(help ? 0 : tip ? 376 : 232, edge - 16) + 'px';
  pop.style.maxWidth = inlineHelp ? 'min(280px, 100%)' : Math.min(help ? 280 : tip ? 376 : 420, edge - 16) + 'px';

  const a = target.getBoundingClientRect();
  // Measure the final layout box. WAAPI may currently be scaling the drawing.
  const width = pop.offsetWidth;

  let left = align === 'left' ? a.left : a.right - width;
  left = Math.max(8, Math.min(left, edge - width - 8));

  const composer = target.closest('.composer, .rtc-composer');
  const composerRect = composer?.getBoundingClientRect();
  pop.style.maxHeight = help ? Math.max(32, window.innerHeight - 16) + 'px' : '';
  const naturalHeight = pop.offsetHeight;
  const upperEdge = composerRect ? composerRect.top : a.top;
  const lowerEdge = composerRect ? composerRect.bottom : a.bottom;
  const availableAbove = Math.max(32, upperEdge - 16);
  const availableBelow = Math.max(32, window.innerHeight - lowerEdge - 16);
  const useCollisionPlacement = model || motion || (composer && !tip);
  let placement = 'above';
  if (useCollisionPlacement) {
    const fitsAbove = naturalHeight <= availableAbove;
    const fitsBelow = naturalHeight <= availableBelow;
    if (!fitsAbove && (fitsBelow || availableBelow > availableAbove)) placement = 'below';
    const available = placement === 'above' ? availableAbove : availableBelow;
    pop.style.maxHeight = Math.min(window.innerHeight - 16, available) + 'px';
  }
  const height = pop.offsetHeight;
  let top;
  if (useCollisionPlacement) {
    top = placement === 'above' ? upperEdge - height - 8 : lowerEdge + 8;
    top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
  } else {
    top = (composerRect ? composerRect.top : a.top) - height - 8;
    if (top < 8) {
      top = Math.max(8, Math.min(a.bottom + 8, window.innerHeight - height - 8));
      placement = 'below';
    }
  }

  pop.style.left = inlineHelp ? '' : Math.round(left) + 'px';
  pop.style.top = inlineHelp ? '' : Math.round(top) + 'px';
  anchor = target;
  anchorRect = a;
  anchorPlacement = placement;
  target.setAttribute('aria-expanded', 'true');
  if (motionEnabled) {
    if (!continuingMotion) surfaceMotion.enter({
      anchor: target, placement, fromTransform: fromFrame?.transform, fromOpacity: fromFrame?.opacity,
    });
    else surfaceMotion.setOrigin(target, placement);
  } else {
    surfaceMotion.cancel();
  }
  if (focus && !tip && !help) {
    /* 统一模型菜单：先把焦点落到当前模型行；它不存在时退到当前来源，
     * 再退到搜索框。旧的 Provider 手风琴路径保留给兼容渲染。 */
    const target = model
      ? pop.querySelector('.ui3-model-item.on')
        || pop.querySelector('.model-rail-item.on')
        || pop.querySelector('.ui3-model-item')
        || pop.querySelector('.ui3-model-search')
        || pop.querySelector('.pop-provider-models:not([hidden]) .pop-item.on')
        || pop.querySelector('.pop-provider')
      : pop.querySelector('.pop-item.on') || pop.querySelector('.pop-item');
    target?.focus();
  }
}

export function toggleHelpPop(target, text) {
  if (anchor === target && popVisible()) {
    closePop();
    return;
  }
  const description = document.createElement('div');
  description.id = helpTextId;
  description.textContent = typeof text === 'function' ? text() : text;
  pop.replaceChildren(description);
  openPop(target, { help: true, align: 'left' });
}

// A help disclosure keeps focus on its trigger. Escape dismisses it before
// the enclosing settings surface or modal handles that same key.
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.target !== anchor || !pop.classList.contains('help-mode')) return;
  event.preventDefault();
  event.stopPropagation();
  closePop({ restoreFocus: true });
}, true);

document.addEventListener('focusin', (event) => {
  if (popOpen && pop.classList.contains('help-mode') && event.target !== anchor) closePop();
  if (!popOpen || !motionEnabled || pop.classList.contains('help-mode')) return;
  if (event.target === document.body || event.target === document.documentElement) return;
  if (pop.contains(event.target) || anchor === event.target || anchor?.contains(event.target)) return;
  closePop();
});
document.addEventListener('pi-gui:workspace-view', () => {
  if (pop.classList.contains('help-mode') || motionEnabled) closePop({ immediate: true });
});
for (const name of ['pi-gui:session-switch', 'pi-gui:workspace-generation']) {
  document.addEventListener(name, () => {
    if (motionEnabled) closePop({ immediate: true });
  });
}

pop.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || isPopoverComposing(e)) return;
  e.preventDefault();
  e.stopPropagation();
  closePop({ restoreFocus: true });
});

// Usage tips keep focus on their trigger; Escape must work there as well.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !popOpen || isPopoverComposing(e)) return;
  e.preventDefault(); e.stopPropagation();
  closePop({ restoreFocus: true });
});

document.addEventListener('mousedown', (e) => {
  if (!popOpen) return;
  if (pop.contains(e.target)) return;
  if (anchor && (anchor === e.target || anchor.contains(e.target))) return;
  closePop();
});

window.addEventListener('scroll', (event) => {
  if (!popOpen || !motionEnabled) return;
  // Classic and Runtime auto-scroll their own output while the composer stays put.
  // Only dismiss a fixed picker when the viewport scrolls or its anchor is lost.
  if (event.target?.nodeType === 1) {
    if (pop.contains(event.target)) return;
    if (anchor?.isConnected && !anchor.closest('[hidden], [inert], [aria-hidden="true"]')
        && anchor.checkVisibility?.({ visibilityProperty: true }) !== false) {
      const rect = anchor.getBoundingClientRect();
      if (rect.left === anchorRect.left && rect.right === anchorRect.right
          && rect.top === anchorRect.top && rect.bottom === anchorRect.bottom) return;
    }
  }
  closePop({ immediate: true });
}, true);
window.addEventListener('resize', () => closePop({ immediate: true }));
window.addEventListener('blur', () => closePop({ immediate: true }));

/* ---------- 内容构造 ---------- */

export function popTitle(text) {
  const d = document.createElement('div');
  d.className = 'pop-title';
  d.textContent = text;
  return d;
}

export function popLabel(text) {
  const d = document.createElement('div');
  d.className = 'pop-label';
  d.textContent = text;
  return d;
}

export function popSep() {
  const d = document.createElement('div');
  d.className = 'pop-sep';
  return d;
}

export function popItem({ label, sub, on, onClick }) {
  const d = document.createElement('button');
  d.type = 'button';
  d.className = 'pop-item' + (on ? ' on' : '');
  if (on) d.setAttribute('aria-current', 'true');

  const t = document.createElement('span');
  t.className = 'pi-text';
  t.textContent = label;
  d.appendChild(t);

  if (sub) {
    const s = document.createElement('span');
    s.className = 'pi-sub';
    s.textContent = sub;
    d.appendChild(s);
  }

  const c = createIcon('check', { className: 'pi-check' });
  d.appendChild(c);

  d.onclick = onClick;
  return d;
}
