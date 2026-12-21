import { iconMarkup } from './icons.js';
import { createSurfaceMotion } from './surface-motion.js';
/* 侧栏动作菜单（P24 收口）—— 项目行与会话行共用的**一套**浮层。
 *
 * ---------- 为什么新开一个模块，而不是复用 composer 的 popover ----------
 *
 * `ui/popover.js` 是 composer 的：单例、默认向上定位、role 语义是「选择器」。
 * 硬复用它会把「输入框上方的选择器」和「侧栏行的动作菜单」搅成一件事。
 * 这里只要一件小而清楚的事：**锚定一个 trigger 的动作菜单**。
 *
 * ---------- 它保证什么 ----------
 *
 *   - **同时最多一个**菜单（开新的会先关旧的）；
 *   - 锚在 trigger 上：优先出现在 trigger **下方、右对齐**；视口放不下就向上翻转，
 *     两边都放不下就夹在视口内 —— **绝不超出屏幕**；
 *   - 挂在 `document.body` 上（`position:fixed`）：**不会被侧栏的 overflow 裁掉**，
 *     也不会被会话区盖住（z-index 在弹层之下、正文之上）；
 *   - 键盘：ArrowUp / ArrowDown / Home / End 导航，Enter / Space 执行，
 *     Escape 关闭并**把焦点还给 trigger**；
 *   - 点菜单外、窗口 resize、任何滚动 → 关闭；
 *   - 语义：容器 `role="menu"`，每一项 `role="menuitem"`，分隔线 `role="separator"`；
 *     trigger 上打 `aria-haspopup="menu"` 与 `aria-expanded`。
 *
 * ---------- items 的形态 ----------
 *
 *   { label, icon, danger, disabled, disabledReason, onDisabledPress, onClick }
 *   { separator: true }
 *
 * `icon` 是**常量 SVG 字符串**（见 `MENU_ICONS`）；这里不做任何 URL / 用户数据
 * 拼接，`textContent` 一律走赋值。空项与首尾 / 连续分隔线会被丢掉。
 */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export const MENU_ICONS = Object.freeze({
  pencil: iconMarkup('edit'),
  trash: iconMarkup('trash'),
  archive: iconMarkup('archive'),
  restore: iconMarkup('restore'),
  /* 项目行菜单里的「切换到此项目」复用侧栏的项目图形。 */
  folder: iconMarkup('folder'),
  /* 「AI 生成标题」—— 与其它菜单项一样是常量 SVG 模板。 */
  spark: iconMarkup('spark'),
});

const MENU_ID = 'actionMenu';
const GAP = 6;
const MARGIN = 8;

let openState = null; // { menu, anchor, returnFocus, listeners }
let retiring = null;

function menuItems(menu) {
  return [...menu.querySelectorAll('[role="menuitem"]')]
    .filter((n) => !n.disabled && n.getAttribute('aria-disabled') !== 'true');
}

function onKeydown(event) {
  if (!openState) return;
  if (event.isComposing || event.keyCode === 229) return;
  const { menu } = openState;
  const inside = menu.contains(document.activeElement);
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeActionMenu({ restoreFocus: true });
    return;
  }
  if (!inside) return;
  const items = menuItems(menu);
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
    items[next].focus();
    return;
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    (event.key === 'Home' ? items[0] : items[items.length - 1]).focus();
    return;
  }
  /* Enter / Space 在真实浏览器里由 button 自己变成 click；jsdom 与合成事件不会，
   * 所以显式执行一次，语义与真实按钮一致。 */
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
    event.preventDefault();
    document.activeElement.click();
    return;
  }
  if (event.key === 'Tab') {
    /* 菜单是浮层，Tab 出去等于离开它 —— 直接收起，焦点交给浏览器按 DOM 继续走。 */
    const dialogMenu = Boolean(openState.anchor.closest('.modal'));
    if (dialogMenu) event.preventDefault();
    closeActionMenu({ restoreFocus: dialogMenu });
  }
}

function onDocMouseDown(event) {
  if (!openState) return;
  const { menu, anchor } = openState;
  if (menu.contains(event.target) || anchor.contains(event.target)) return;
  closeActionMenu({ restoreFocus: false });
}

function onScroll(event) {
  if (!openState) return;
  const { menu, anchor } = openState;
  /* 菜单自己滚动不算「页面动了」。 */
  if (menu.contains(event.target)) return;
  /* 只有**能移动锚点**的滚动才会让菜单跑偏：滚动的容器要么是文档本身，
   * 要么是锚点的祖先。无关区域（例如浮动的 Toast 栈）滚动时锚点没动，
   * 菜单没有理由消失 —— UI-4C 把 Toast 栈变成可滚动容器后，它的滚动事件
   * 曾经把正开着的会话菜单收掉。 */
  const doc = anchor.ownerDocument;
  const target = event.target;
  const movesAnchor = target === doc || target === doc.documentElement || target === doc.defaultView
    || (typeof target?.contains === 'function' && target.contains(anchor));
  if (!movesAnchor) return;
  closeActionMenu({ restoreFocus: false });
}

function onResize() {
  closeActionMenu({ restoreFocus: false, immediate: true });
  discardRetiring();
}

function discardRetiring() {
  if (!retiring) return;
  retiring.motion.cancel();
  retiring.menu.remove();
  retiring = null;
}

/** 把菜单放进视口：优先锚点下方右对齐，放不下就向上翻转，再夹紧。 */
function position(menu, anchor) {
  const rect = anchor.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const width = menu.offsetWidth || box.width;
  const height = menu.offsetHeight || box.height;
  const vw = document.documentElement.clientWidth || window.innerWidth || width;
  const vh = document.documentElement.clientHeight || window.innerHeight || height;

  let left = rect.right - width;
  left = Math.min(Math.max(left, MARGIN), Math.max(MARGIN, vw - width - MARGIN));

  let top = rect.bottom + GAP;
  if (top + height > vh - MARGIN) {
    const flipped = rect.top - GAP - height;
    top = flipped >= MARGIN ? flipped : Math.max(MARGIN, vh - height - MARGIN);
  }
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
  return top + height / 2 < rect.top + rect.height / 2 ? 'above' : 'below';
}

/**
 * 打开一个动作菜单。
 * @param anchor 触发元素（会被打上 aria-haspopup / aria-expanded）
 * @param items  见文件头的形态说明
 * @returns {{close: Function}|null} 没有可显示的项时返回 null（**不画空菜单**）
 */
export function openActionMenu(anchor, items = []) {
  const list = (Array.isArray(items) ? items : [])
    .filter((item) => item && (item.separator === true || (typeof item.label === 'string' && item.label)))
    .filter((item, index, all) => !(item.separator === true
      && (index === 0 || index === all.length - 1 || all[index - 1]?.separator === true)));
  if (!anchor || !list.length) {
    closeActionMenu({ restoreFocus: false });
    return null;
  }
  /* 同一个 trigger 再点一次 = 收起（toggle 语义）。 */
  if (openState && openState.anchor === anchor) {
    closeActionMenu({ restoreFocus: false });
    return null;
  }
  closeActionMenu({ restoreFocus: false });

  const reuse = retiring?.anchor === anchor ? retiring : null;
  if (reuse) retiring = null;
  else discardRetiring();
  const menu = reuse?.menu || el('div', 'action-menu');
  const motion = reuse?.motion || createSurfaceMotion(menu);
  menu.replaceChildren();
  menu.inert = false;
  menu.removeAttribute('aria-hidden');
  menu.style.pointerEvents = '';
  menu.dataset.material = 'glass';
  menu.id = MENU_ID;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', anchor.getAttribute('aria-label') || '操作');
  menu.hidden = false;
  const reasons = [...new Set(list.filter((item) => item.disabled && typeof item.disabledReason === 'string' && item.disabledReason)
    .map((item) => item.disabledReason))];
  const noteId = MENU_ID + 'Note';

  for (const item of list) {
    if (item.separator === true) {
      const sep = el('div', 'action-menu-sep');
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
      continue;
    }
    const button = el('button', 'action-menu-item' + (item.danger ? ' danger' : ''));
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    if (item.disabled) {
      button.setAttribute('aria-disabled', 'true');
      const reason = typeof item.disabledReason === 'string' ? item.disabledReason : '';
      const feedback = reason && typeof item.onDisabledPress === 'function';
      button.disabled = !feedback;
      if (reason) {
        button.title = reason;
        button.setAttribute('aria-describedby', noteId);
      }
      // 只有提供说明的受限项接收点击，始终不绑定业务动作。
      const explain = () => {
        // 退出动画可能复用节点，迟到的事件只能关闭原实例。
        if (!feedback || openState !== instance) return;
        closeActionMenu({ restoreFocus: true });
        item.onDisabledPress(reason);
      };
      button.onclick = explain;
      if (feedback) {
        button.tabIndex = -1;
        let pressed = null;
        button.addEventListener('pointerdown', e => { pressed = e.button === 0 ? e.pointerId : null; });
        button.addEventListener('pointercancel', () => { pressed = null; });
        button.addEventListener('pointerup', e => {
          const matched = pressed === e.pointerId && e.button === 0;
          pressed = null;
          if (matched) explain();
        });
      }
    } else {
      button.onclick = () => {
        if (button.disabled) return;
        closeActionMenu({ restoreFocus: true });
        if (typeof item.onClick === 'function') item.onClick();
      };
    }
    if (typeof item.icon === 'string' && item.icon) {
      const icon = el('span', 'action-menu-ic');
      /* 常量 SVG 模板，不含任何用户数据。 */
      icon.innerHTML = item.icon;
      button.appendChild(icon);
    }
    button.appendChild(el('span', 'action-menu-label', item.label));
    menu.appendChild(button);
  }
  if (reasons.length) {
    const note = el('div', 'action-menu-note', reasons.join(' '));
    note.id = noteId;
    note.setAttribute('role', 'note');
    menu.appendChild(note);
  }

  /* 先挂上去再量尺寸（`visibility:hidden` 下仍然可以量到真实宽高）。 */
  menu.style.visibility = 'hidden';
  (anchor.closest('.modal') || document.body).appendChild(menu);
  const placement = position(menu, anchor);
  menu.style.visibility = '';

  anchor.setAttribute('aria-haspopup', 'menu');
  anchor.setAttribute('aria-expanded', 'true');
  anchor.setAttribute('aria-controls', MENU_ID);

  const listeners = { keydown: onKeydown, mousedown: onDocMouseDown, scroll: onScroll, resize: onResize,
    blur: () => closeActionMenu({ restoreFocus: false, immediate: true }),
    visibility: () => { if (document.hidden) closeActionMenu({ restoreFocus: false, immediate: true }); } };
  document.addEventListener('keydown', listeners.keydown, true);
  // A resize rail cancels pointerdown to keep the Composer focused. Such a
  // gesture never produces a compatibility mousedown, but it moves the anchor.
  document.addEventListener('pointerdown', listeners.mousedown, true);
  document.addEventListener('mousedown', listeners.mousedown, true);
  document.addEventListener('scroll', listeners.scroll, true);
  window.addEventListener('resize', listeners.resize);
  window.addEventListener('blur', listeners.blur);
  document.addEventListener('visibilitychange', listeners.visibility);

  const instance = { menu, anchor, listeners, motion };
  openState = instance;
  motion.enter({ anchor, placement });

  const first = menuItems(menu)[0];
  if (first) first.focus();
  return { close: () => { if (openState === instance) closeActionMenu({ restoreFocus: false }); } };
}

/**
 * 关闭当前菜单（没有就什么都不做）。
 * @param restoreFocus true 时把焦点还给 trigger（Escape 那条路走它）
 */
export function closeActionMenu({ restoreFocus = false, immediate = false } = {}) {
  if (!openState) { if (immediate) discardRetiring(); return; }
  const { menu, anchor, listeners, motion } = openState;
  openState = null;
  document.removeEventListener('keydown', listeners.keydown, true);
  document.removeEventListener('pointerdown', listeners.mousedown, true);
  document.removeEventListener('mousedown', listeners.mousedown, true);
  document.removeEventListener('scroll', listeners.scroll, true);
  window.removeEventListener('resize', listeners.resize);
  window.removeEventListener('blur', listeners.blur);
  document.removeEventListener('visibilitychange', listeners.visibility);
  if (anchor && anchor.isConnected) anchor.setAttribute('aria-expanded', 'false');
  anchor?.removeAttribute('aria-controls');
  discardRetiring();
  menu.inert = true;
  menu.setAttribute('aria-hidden', 'true');
  menu.removeAttribute('id');
  menu.style.pointerEvents = 'none';
  const exit = { menu, anchor, motion };
  retiring = exit;
  motion.exit(() => { if (retiring === exit) { retiring = null; menu.remove(); } }, { immediate });
  if (restoreFocus && anchor && anchor.isConnected && typeof anchor.focus === 'function') anchor.focus();
}

/** 当前有没有菜单开着（测试与调用方用）。 */
export function actionMenuOpen() {
  return Boolean(openState);
}
