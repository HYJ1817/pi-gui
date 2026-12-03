import { createIcon } from './icons.js';
/* 浮层。
 *
 * 模型选择、思考等级、上下文提示都用同一套：锚在触发元素上方，
 * 右边缘对齐，越界时自动收回视口内。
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
const helpTextId = 'settingsHelpPopoverText';

export const currentAnchor = () => anchor;
export const popVisible = () => !pop.hidden;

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

export function closePop({ restoreFocus = false } = {}) {
  const previous = anchor;
  clearHelpAnchor();
  pop.hidden = true;
  pop.innerHTML = '';
  pop.classList.remove('tip-mode', 'model-mode', 'help-mode', 'model-menu');
  delete pop.dataset.materialKind;
  pop.style.maxHeight = '';
  pop.style.minWidth = '';
  pop.style.maxWidth = '';
  if (previous) previous.setAttribute('aria-expanded', 'false');
  anchor = null;
  if (restoreFocus && previous?.isConnected) previous.focus();
}

export function openPop(target, { tip = false, model = false, help = false, align = 'right' } = {}) {
  clearHelpAnchor();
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
  pop.hidden = false;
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
  const r = pop.getBoundingClientRect();

  let left = align === 'left' ? a.left : a.right - r.width;
  left = Math.max(8, Math.min(left, edge - r.width - 8));

  const composer = target.closest('.composer, .rtc-composer');
  if (model || (composer && !tip)) {
    const available = (composer ? composer.getBoundingClientRect().top : a.top) - 16;
    pop.style.maxHeight = Math.max(32, Math.min(window.innerHeight - 16, available)) + 'px';
  } else {
    pop.style.maxHeight = help ? Math.max(32, window.innerHeight - 16) + 'px' : '';
  }
  const height = pop.getBoundingClientRect().height;
  let top = (composer ? composer.getBoundingClientRect().top : a.top) - height - 8;
  if (top < 8) top = Math.max(8, Math.min(a.bottom + 8, window.innerHeight - height - 8));

  pop.style.left = inlineHelp ? '' : Math.round(left) + 'px';
  pop.style.top = inlineHelp ? '' : Math.round(top) + 'px';
  anchor = target;
  target.setAttribute('aria-expanded', 'true');
  if (!tip && !help) {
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
  description.textContent = text;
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
  if (pop.classList.contains('help-mode') && event.target !== anchor) closePop();
});
document.addEventListener('pi-gui:workspace-view', () => {
  if (pop.classList.contains('help-mode')) closePop();
});

pop.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closePop({ restoreFocus: true });
});

// Usage tips keep focus on their trigger; Escape must work there as well.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || pop.hidden) return;
  e.preventDefault(); e.stopPropagation();
  closePop({ restoreFocus: true });
});

document.addEventListener('mousedown', (e) => {
  if (pop.hidden) return;
  if (pop.contains(e.target)) return;
  if (anchor && (anchor === e.target || anchor.contains(e.target))) return;
  closePop();
});

window.addEventListener('resize', () => closePop());
window.addEventListener('blur', () => closePop());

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
