/* UI-3B：模型与思考的统一选择器（视图层）。
 *
 * ---------- 它是什么 ----------
 *
 * 一个把「调用方状态里已经存在的模型/档位事实」排版成 DOM 的纯视图。它不持有
 * 模型状态、不缓存业务事实、不发任何 RPC —— 选择动作经注入的 onSelect /
 * onSelectThinking 交回调用方，由既有的 setModel(provider, modelId) /
 * setThinkingLevel(level) 执行。所以这里不存在第二份业务状态，也不存在第二个
 * 模型注册表。
 *
 * ---------- 它复用什么 ----------
 *
 * 弹层外壳、位置管理与关闭行为全部来自 ui/popover.js：同一个 pop 单例、同一个
 * openPop/closePop，本模块不新建全局弹层。条目结构沿用 popItem 的类名契约
 * （.pop-item / .pi-text / .pi-sub / .pi-check），能力数据来自
 * model-capabilities.js，档位来自 thinking-availability.js 与 Pi 的
 * get_available_thinking_levels。
 *
 * ---------- 交互边界 ----------
 *
 *   - 左侧是「最近使用 + 已配置供应商」栏，右侧是当前来源的模型列表；
 *     顶部搜索跨全部供应商，底部是等宽分段推理滑杆。
 *   - 选择模型后菜单不关闭：等 Pi 回读确认，再刷新当前勾选与底部档位。
 *     所有写操作仍由调用方的既有 RPC 路径完成，视图不做乐观选择。
 *   - 推理滑杆的档位完全由 Pi 返回的列表决定；不硬编码 off..max。
 *   - 档位不可用时仍画出来但不可提交，原因来自 thinking-availability。
 *   - 能力三值：未知显示「能力未知」，不画成不支持。
 *   - 最近使用只记 providerId + modelId，存 localStorage；模型清单本身仍以
 *     S.models 为唯一来源，不在本地保存模型元数据。
 */

import { pop, openPop, closePop, popVisible, currentAnchor, popTitle, popItem, isPopoverComposing } from './ui/popover.js';
import { createIcon } from './ui/icons.js';
import { createSurfaceMotion } from './ui/surface-motion.js';
import { modelIdentity, modelCapability, modelCapabilitySummary } from './model-capabilities.js';
import { thinkingAvailability as sharedThinkingAvailability } from './thinking-availability.js';
import { pickerProviderEnabled, pickerProvidersNotice, retryPickerProviders } from './provider-management/picker-visibility.js';
import { uiText } from './ui-language.js';
import { nativeDefault, primaryDirectory, reasonText } from './agent-selector.js';
import { agentVisible, modelVisibility } from './agent-visibility.js';
import { mainChatAgent, mainChatEntry, modelList, reviewerName } from './agent-model-list.js';

/* Thinking 档位的说明文案。这是**展示文案**不是档位清单 —— 档位一律来自 Pi 的
 * get_available_thinking_levels；这里只是给已知的名字配一句人话，配不上就不配。 */
export const THINK_DESC = {
  off: '不思考，最快',
  minimal: '最少思考',
  low: '轻量思考',
  medium: '中等思考',
  high: '深度思考',
  xhigh: '较高思考预算',
  max: '最大思考预算',
};

const PROVIDER_FALLBACK = '默认';
const RECENT_KEY = 'pi-gui.recent-models.v1';
const RECENT_LIMIT = 6;

/* 当前渲染的折叠记忆与弹层模式。pop 是单例，所以这里也只需要一份。
 * expanded 由调用方持有（跨次打开的记忆），本模块只在原地增删，不复制。 */
let activeExpanded = null;
let activeOptions = null;

/* 统一菜单的重绘状态。只有 preserve 重绘（模型/档位回读刷新）会读它，
 * 用户重新打开菜单时从空状态开始。 */
let menuState = null;
let activeMenuOptions = null;

// 迟到的管理快照只刷新仍归当前触发器与会话持有的菜单。保留搜索、焦点和档位短锁。
pop.ownerDocument.addEventListener('pi-gui:provider-visibility-change', () => {
  const options = activeMenuOptions;
  if (!options || !popVisible() || pop.hidden || !pop.classList.contains('model-menu')
      || currentAnchor() !== options.anchor || !options.isCurrent()) return;
  renderModelPicker({ ...options, preserve: true, keepBusy: true });
});
// A pending independent probe can outlive the project model catalog.
// Drop the native rows before any later search or probe redraw reuses them.
pop.ownerDocument.addEventListener('pi-gui:model-catalog-change', () => {
  const options = activeMenuOptions;
  if (!options || !popVisible() || pop.hidden || !pop.classList.contains('model-menu')
      || currentAnchor() !== options.anchor || !options.isCurrent()) return;
  renderModelPicker({ ...options, models: [], catalogValid: false, preserve: true, keepBusy: true });
});
/* 滑动提交后紧接着会重绘（滑杆短暂禁用）。如果用户是用
 * 键盘/拖动操作的，回读完成后的那次重绘要把焦点还给滑杆，否则下一次方向键
 * 会落到模型行上。它只影响焦点，不持有任何档位状态。 */
let focusThinkingSliderOnNextReady = false;

/* 思考档位提交的短锁：读回前禁用滑杆，避免连续点击发出多条 set_thinking_level。
 * 回读到达（currentLevel 变成请求值）或超时后释放。 */
let thinkingBusy = false;
let thinkingRequestedLevel = null;
let thinkingTimer = null;
const providerAnimations = new Map();
let paneMotion = null;
function cancelPaneMotion() {
  paneMotion?.cancel();
  paneMotion = null;
}

function settleProviderAnimations() {
  for (const [container, record] of providerAnimations) {
    record.animation.onfinish = null;
    record.animation.oncancel = null;
    record.animation.cancel();
    container.style.overflow = '';
    container.style.pointerEvents = '';
    container.hidden = !record.expanded;
    container.inert = !record.expanded;
    if (record.expanded) container.removeAttribute('aria-hidden');
    else container.setAttribute('aria-hidden', 'true');
  }
  providerAnimations.clear();
}

pop.addEventListener('pi-gui:popover-close', () => {
  settleProviderAnimations();
  cancelPaneMotion();
});

/* ---------- 最近使用（只有身份，没有模型元数据） ---------- */

function modelStore() {
  try {
    return globalThis.window?.localStorage || globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function readRecentModelIdentities(store = modelStore()) {
  try {
    const raw = store?.getItem(RECENT_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const providerId = typeof item?.providerId === 'string' ? item.providerId.trim() : '';
      const modelId = typeof item?.modelId === 'string' ? item.modelId.trim() : '';
      if (!providerId || !modelId) continue;
      const key = providerId + '\u0000' + modelId;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ providerId, modelId });
      if (out.length >= RECENT_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function rememberRecentModel(providerId, modelId, store = modelStore()) {
  if (!providerId || !modelId) return;
  try {
    const next = [
      { providerId, modelId },
      ...readRecentModelIdentities(store).filter((item) => item.providerId !== providerId || item.modelId !== modelId),
    ].slice(0, RECENT_LIMIT);
    store?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式 / 存储被禁用：最近使用降级为空，不影响选择模型。 */
  }
}

function modelKey(providerId, modelId) {
  return providerId + '\u0000' + modelId;
}

function recentModelsFor(models, current) {
  const byKey = new Map();
  for (const model of models) {
    const { providerId, modelId } = modelIdentity(model);
    if (providerId && modelId) byKey.set(modelKey(providerId, modelId), model);
  }
  const out = [];
  const seen = new Set();
  const add = (providerId, modelId) => {
    if (!providerId || !modelId) return;
    const key = modelKey(providerId, modelId);
    if (seen.has(key)) return;
    const model = byKey.get(key);
    if (!model) return;
    seen.add(key);
    out.push(model);
  };
  const currentIdentity = modelIdentity(current);
  add(currentIdentity.providerId, currentIdentity.modelId);
  for (const item of readRecentModelIdentities()) add(item.providerId, item.modelId);
  return out.slice(0, RECENT_LIMIT);
}

/* ---------- 纯函数：三值能力 ---------- */

/* 把模型能力摊成带三值状态的行。state 只会是 yes / no / unknown，
 * unknown **不是** no —— 没证据不等于不支持（AGENTS.md 的三值纪律）。 */
export function capabilityFacts(model) {
  const m = modelCapability(model);
  const rows = [];
  const put = (key, label) => {
    const value = m.capabilities[key];
    rows.push({ key, label, state: value === true ? 'yes' : value === false ? 'no' : 'unknown' });
  };
  put('reasoning', '推理');
  put('imageInput', '图片');
  put('toolCalling', 'Tools');
  return {
    rows,
    contextWindow: m.contextWindow,
    maxOutputTokens: m.maxOutputTokens,
    /* 只有「至少有一条明确证据」才叫已知；全 unknown 时调用方可以据此说「能力未知」。 */
    anyKnown: rows.some((r) => r.state !== 'unknown') || m.contextWindow !== null,
  };
}

/* Runtime 的 <select> 用它做 option 文案：同名不同 Provider 的模型必须能分辨。
 * 纯函数，不碰 DOM，Runtime 可以直接用而不必把状态绑到 Classic 的 S 上。 */
export function modelDisplayLabel(model) {
  const { providerId, modelId } = modelIdentity(model);
  const name = typeof model?.name === 'string' && model.name.trim() ? model.name.trim() : modelId;
  if (!name) return '';
  return providerId ? `${name} · ${providerId}` : name;
}

/* ---------- 纯函数：Thinking 可用性 ---------- */

/* 判定顺序是有讲究的，别调换：
 *
 *   1. pending 优先 —— 正在回读时说什么都不算数（renderModelControls 同此）。
 *   2. **Pi 的实时档位优先于静态 reasoning 位**。Pi 说这个模型有 off/low/high，
 *      那就是有；静态 metadata 里 reasoning=false 是更弱的证据，不覆盖它。
 *      （smoke「reasoning=false 仍按 Pi 返回两档」钉的就是这条。）
 *   3. 没有可用档位时才回头解释原因，且区分三种：明确不支持 / 能力未知 / Pi 没给。
 *
 * 只有 off 的清单视为不可用：全是 off 等于没有可调的推理强度。 */
export function thinkingAvailability(input = {}) {
  return sharedThinkingAvailability(input);
}

/* ---------- 键盘导航 ---------- */

/* 可见且可操作的节点：跳掉折叠起来的那几组，也跳掉 disabled 的。
 * closest('[hidden]') 对条目能找到收起的容器，对独立按钮返回 null。 */
function navigables() {
  return [...new Set(pop.querySelectorAll('.model-rail-item, .ui3-model-item, .pop-provider, .pop-item'))]
    .filter((node) => !node.disabled && !node.closest('[hidden]'));
}

function focusNav(node, list = navigables()) {
  for (const n of list) n.tabIndex = n === node ? 0 : -1;
  node.focus();
  /* jsdom 没有布局，scrollIntoView 可能不存在或不做布局。 */
  if (typeof node.scrollIntoView === 'function') {
    try { node.scrollIntoView({ block: 'nearest' }); } catch { /* 布局不可用，忽略 */ }
  }
}

/* openPop 会自己挑一个初始焦点；把它对齐到 roving tabindex 上，
 * 否则第一个被聚焦的元素 tabindex 是 -1，下一次 Tab 会从别处接上。 */
function syncRoving() {
  const list = navigables();
  if (!list.length) return;
  const active = list.includes(document.activeElement) ? document.activeElement : list[0];
  for (const node of list) node.tabIndex = node === active ? 0 : -1;
}

/* 展开/收起一组 Provider（保留给旧的 renderThinkingPicker / 兼容路径）。 */
function toggleProvider(header, force) {
  const group = header.closest('.pop-model-group');
  const container = group?.querySelector('.pop-provider-models');
  if (!container) return;
  const expand = force === undefined ? container.hidden : force;
  const provider = group.dataset.provider;
  if (activeExpanded) {
    if (expand) activeExpanded.add(provider);
    else activeExpanded.delete(provider);
  }
  header.setAttribute('aria-expanded', String(expand));
  const running = providerAnimations.get(container);
  const from = running ? Number.parseFloat(window.getComputedStyle(container).height) || 0
    : container.hidden ? 0 : container.getBoundingClientRect().height;
  if (running) {
    running.animation.onfinish = null;
    running.animation.oncancel = null;
    running.animation.cancel();
    providerAnimations.delete(container);
  }
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (media?.matches || typeof container.animate !== 'function') {
    container.hidden = !expand;
    container.inert = !expand;
    if (expand) container.removeAttribute('aria-hidden');
    else container.setAttribute('aria-hidden', 'true');
  } else {
    container.hidden = false;
    const target = expand ? container.scrollHeight : 0;
    container.inert = !expand;
    container.style.pointerEvents = expand ? '' : 'none';
    if (expand) container.removeAttribute('aria-hidden');
    else container.setAttribute('aria-hidden', 'true');
    container.style.overflow = 'hidden';
    let animation;
    try {
      animation = container.animate([
        { height: `${from}px`, opacity: expand ? .82 : 1 },
        { height: `${target}px`, opacity: expand ? 1 : .82 },
      ], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both' });
    } catch {
      container.style.overflow = '';
      container.style.pointerEvents = '';
      container.hidden = !expand;
      return;
    }
    const record = { animation, expanded: expand };
    record.finish = () => {
      if (providerAnimations.get(container) !== record) return;
      providerAnimations.delete(container);
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
      container.style.overflow = '';
      container.style.pointerEvents = '';
      container.hidden = !expand;
      container.inert = !expand;
      if (expand) container.removeAttribute('aria-hidden');
      else container.setAttribute('aria-hidden', 'true');
    };
    animation.onfinish = record.finish;
    providerAnimations.set(container, record);
  }
  /* 折叠改变了弹层高度，位置按外壳自己的算法重算；openPop 会顺手挪一次焦点，
   * 所以焦点要重新落回组头，漫游索引也跟着重算。 */
  reposition();
  header.focus();
  syncRoving();
}

/* 折叠会改变弹层高度，位置得按外壳自己的算法重算一遍。
 * 直接复用 openPop —— 本模块不实现第二套定位。 */
function reposition() {
  const anchor = currentAnchor();
  if (!anchor || !activeOptions) return;
  openPop(anchor, activeOptions);
}

pop.addEventListener('keydown', (event) => {
  const node = event.target?.closest?.('.model-rail-item, .ui3-model-item, .pop-provider, .pop-item');
  if (!node || !pop.contains(node)) return;
  const list = navigables();
  const index = list.indexOf(node);
  if (index < 0) return;
  const move = (next) => {
    event.preventDefault();
    focusNav(list[(next + list.length) % list.length], list);
  };
  if (event.key === 'ArrowDown') return move(index + 1);
  if (event.key === 'ArrowUp') return move(index - 1);
  if (event.key === 'Home') return move(0);
  if (event.key === 'End') return move(list.length - 1);
  if (event.key === 'ArrowLeft' && node.classList.contains('ui3-model-item')) {
    event.preventDefault();
    const rail = pop.querySelector('.model-rail-item.on') || pop.querySelector('.model-rail-item');
    if (rail) focusNav(rail);
    return;
  }
  if (event.key === 'ArrowRight' && node.classList.contains('model-rail-item')) {
    event.preventDefault();
    const row = pop.querySelector('.ui3-model-item:not(:disabled)');
    if (row) focusNav(row);
    return;
  }
  if (event.key === 'ArrowRight' && node.classList.contains('pop-provider')) {
    event.preventDefault();
    return toggleProvider(node, true);
  }
  if (event.key === 'ArrowLeft' && node.classList.contains('pop-provider')) {
    event.preventDefault();
    return toggleProvider(node, false);
  }
  /* Enter / Space 不处理：条目是原生 button，交给浏览器默认行为，
   * 免得手动派发 click 把「回调只触发一次」变成两次。 */
});

/* Escape 在搜索框有内容时先清搜索，再交给外壳关闭浮层。
 * 只注册一次：重复注册会在每次回读重绘后叠加监听器。 */
pop.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !pop.classList.contains('model-menu')) return;
  if (isPopoverComposing(event)) {
    // Chrome's default Escape on type=search can clear the field and abort
    // composition. The IME handles its own keys before they reach the page.
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const field = pop.querySelector('.ui3-model-search');
  if (!field?.value) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  clearModelSearch(field);
}, true);

function clearModelSearch(search) {
  search.value = '';
  renderModelPicker({ ...activeMenuOptions, preserve: true });
  search.focus();
}

function createModelSearch() {
  const row = document.createElement('div');
  row.className = 'model-menu-search';
  row.append(createIcon('search', { className: 'model-menu-search-ic' }));

  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'ui3-model-search ds-readable-placeholder';
  search.placeholder = uiText('搜索模型', 'Search models');
  search.setAttribute('aria-label', search.placeholder);
  markFocusable(search, 'search');

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'model-search-clear';
  clear.title = uiText('清除搜索', 'Clear search');
  clear.setAttribute('aria-label', clear.title);
  clear.appendChild(createIcon('close', { size: 12, className: 'model-search-clear-ic' }));
  markFocusable(clear, 'clear');

  const gear = document.createElement('button');
  gear.type = 'button';
  gear.className = 'model-menu-settings';
  gear.title = uiText('模型与供应商设置', 'Model and provider settings');
  gear.setAttribute('aria-label', gear.title);
  gear.appendChild(createIcon('settings', { size: 14, className: 'model-menu-settings-ic' }));
  markFocusable(gear, 'settings');

  const current = () => row.parentElement === pop && popVisible()
    && currentAnchor() === activeMenuOptions?.anchor && activeMenuOptions.isCurrent();
  clear.onclick = () => { if (current()) clearModelSearch(search); };
  gear.onclick = () => {
    if (!current()) return;
    const { onOpenSettings, agentSettings } = activeMenuOptions;
    closePop();
    (agentSettings || onOpenSettings)?.();
  };
  const updateResults = event => {
    if (!current() || isPopoverComposing(event) || search.value === menuState?.query) return;
    renderModelPicker({ ...activeMenuOptions, preserve: true });
  };
  search.addEventListener('input', updateResults);
  search.addEventListener('compositionend', updateResults);
  search.addEventListener('keydown', event => {
    if (!current() || isPopoverComposing(event)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const first = pop.querySelector('.ui3-model-item:not(:disabled)');
      if (first) focusNav(first);
    }
    if (event.key === 'Enter') event.preventDefault();
  });
  row.append(search, clear, gear);
  return row;
}

/* ---------- Chip 状态 ---------- */

export function nativeModelChip({ agent, model, reasoning }) {
  const label = reviewerName(agent) + ' · ' + (model === 'native/default' ? nativeDefault() : model);
  const badge = reasoning && reasoning !== 'default' ? reasoning : '';
  return { label, badge, title: badge ? label + ' · ' + badge : label };
}

export function projectModelTitle(model, thinking, preview = false) {
  const { providerId, modelId } = modelIdentity(model);
  const label = model?.name || modelId || uiText('模型', 'Model');
  return ['Pi', label, providerId, modelId !== label && modelId,
    thinking, preview ? uiText('模型与思考偏好，发送时由 Pi 确认', 'Model and thinking preferences, confirmed by Pi on send')
      : uiText('模型与思考等级', 'Model and thinking level')].filter(Boolean).join(' · ');
}

/* 给 Chip 挂一个可供 CSS 选择的状态值。Chip 的文案与 disabled 仍由 composer.js 的
 * renderModelControls 决定（那是它的职责）；这里只补一个它表达不了的东西：
 * 「不可用」到底是哪一种。接线前 CSS 只认 :disabled，接线后才有分档配色。 */
export function applyChipState(button, state) {
  if (!button) return;
  if (state) button.dataset.ui3State = state;
  else delete button.dataset.ui3State;
}

/* ---------- 模型 + 思考统一菜单 ---------- */

function groupByProvider(models) {
  const groups = new Map();
  for (const model of models) {
    const provider = modelIdentity(model).providerId || PROVIDER_FALLBACK;
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push(model);
  }
  return groups;
}

function focusKeyOf(node) {
  if (!node) return null;
  if (node.dataset?.menuKey) return node.dataset.menuKey;
  return null;
}

function markFocusable(node, key) {
  node.dataset.menuKey = key;
  return node;
}

function sectionExists(section, recentCount, groups) {
  if (section === 'recent') return recentCount > 0;
  if (typeof section === 'string' && section.startsWith('provider:')) {
    return groups.has(section.slice('provider:'.length));
  }
  if (typeof section === 'string' && section.startsWith('agent:')) return true;
  return false;
}

function matchesQuery(model, query) {
  if (!query) return true;
  const { providerId, modelId } = modelIdentity(model);
  return `${model?.name || ''}\n${modelId}\n${providerId}`.toLocaleLowerCase().includes(query);
}

function clearThinkingBusy(refresh = false) {
  clearTimeout(thinkingTimer);
  thinkingTimer = null;
  thinkingBusy = false;
  thinkingRequestedLevel = null;
  if (refresh) activeMenuOptions?.onRefresh?.();
}

function beginThinkingBusy(level) {
  clearTimeout(thinkingTimer);
  thinkingBusy = true;
  thinkingRequestedLevel = level;
  thinkingTimer = setTimeout(() => {
    thinkingTimer = null;
    thinkingBusy = false;
    thinkingRequestedLevel = null;
    if (activeMenuOptions?.onRefresh) activeMenuOptions.onRefresh();
    else if (popVisible() && !pop.hidden && pop.classList.contains('model-menu')) {
      renderModelPicker({ ...activeMenuOptions, preserve: true });
    }
  }, 2600);
}

/**
 * 把模型与思考画进共享弹层并打开。
 * 参数全部显式注入，本函数不读任何全局业务状态。
 *
 * @param {object}   o
 * @param {object[]} o.models           可用模型列表（S.models）
 * @param {object}   o.current          当前模型（S.state.model），原样传入即可
 * @param {boolean}  o.pending          set_model 是否在途
 * @param {string[]} o.levels           Pi 返回的思考档位（S.thinkingLevels）
 * @param {string}   o.currentLevel     当前档位（S.state.thinkingLevel）
 * @param {string}   o.readStatus       档位读取状态（S.thinkingReadStatus）
 * @param {Function} o.onSelect         (providerId, modelId) => void
 * @param {Function} o.onSelectThinking (level) => void
 * @param {Function} o.onClose          本视图主动关闭时回调
 * @param {Function} [o.onOpenSettings] 顶部齿轮：打开现有的模型/供应商设置
 * @param {Function} [o.onRefresh]      请求调用方用最新状态重绘本菜单
 * @param {Function} [o.capabilitySummary]
 * @param {string}   [o.title]
 * @param {boolean}  [o.preserve]       回读刷新用；不要由打开入口传 true
 * @param {HTMLElement} [o.anchor]     显式锚点；不传时保留 Classic 入口
 * @param {Function} [o.isCurrent]      调用方的会话/owner 生命周期守卫
 */
export function renderModelPicker({
  models = [],
  current = null,
  expanded = null,
  pending = false,
  levels = [],
  currentLevel = null,
  preview = false,
  preparing = false,
  catalogValid = true,
  onRetryCatalog = null,
  agentRoutes, primary = null,
  readStatus = 'success',
  onSelect = () => {},
  onSelectThinking = () => {},
  onClose = () => {},
  onOpenSettings = null,
  onRefresh = null,
  capabilitySummary = modelCapabilitySummary,
  title = '模型与思考',
  anchor = null,
  isCurrent = () => true,
  preserve = false,
  /* 只由本模块点击档位后的那次自绘传入：提交已发出、回读未到，短锁要继续；
   * 任何外部刷新（回读/失败纠正）都应立即解锁，不能让失败把滑杆锁 2.6 秒。 */
  keepBusy = false,
  providerMotion = false,
} = {}) {
  if (!isCurrent()) return;
  const targetAnchor = anchor || anchorFor('model');
  const availability = thinkingAvailability({ model: current, levels, pending, readStatus });
  const modelBusy = availability.state === 'pending' || Boolean(preparing);
  pop.setAttribute('aria-busy', String(modelBusy));
  activeExpanded = expanded;
  activeOptions = { model: true };

  const wasOpen = Boolean(preserve && currentAnchor() === targetAnchor && popVisible() && !pop.hidden && pop.classList.contains('model-menu'));
  /* 菜单关闭后重开是新的会话，别把上一次待恢复的滑杆焦点带过来。 */
  if (!wasOpen) focusThinkingSliderOnNextReady = false;
  const previousFocus = wasOpen ? focusKeyOf(document.activeElement) : null;
  const previousSearch = wasOpen ? pop.querySelector('.ui3-model-search') : null;
  const previousScroll = wasOpen ? (pop.querySelector('.model-pane-list')?.scrollTop || 0) : 0;
  const previousQuery = previousSearch
    ? (isPopoverComposing() ? menuState.query : previousSearch.value) : '';
  const keepSearchFocus = previousSearch && document.activeElement === previousSearch;
  const previousSection = wasOpen ? menuState?.section : null;
  const visit = wasOpen ? menuState?.visit : agentRoutes?.();
  const routes = visit?.current() ? visit : null;
  const detection = wasOpen && routes ? menuState.detection : {};
  const paneFrame = wasOpen && providerMotion ? paneMotion?.sample({ activeOnly: true }) : null;
  if (!wasOpen || providerMotion) cancelPaneMotion();

  /* 外部刷新（回读成功、失败纠正、模型切换）到达时释放短锁。
   * 自己点完档位的那次重绘（keepBusy）以及 Runtime 同步发出的 pending:true 重绘
   * 均保留短锁与拖动落位预览，直到最终回读结束（pending === false）。 */
  const keepDragHold = keepBusy || (thinkingBusy && pending);
  if (thinkingBusy && !keepDragHold) clearThinkingBusy(false);

  activeMenuOptions = {
    models, current, pending, levels, currentLevel, readStatus, preview, preparing, catalogValid, onRetryCatalog,
    onSelect, onSelectThinking, onClose, onOpenSettings, onRefresh, agentRoutes, primary,
    capabilitySummary, title, anchor: targetAnchor, isCurrent,
  };
  const renderOptions = activeMenuOptions;

  // 必须在共享视图末端过滤：Runtime 可能为当前选中项补行，Pi 刷新也会再次
  // 返回停用服务的模型。分组、最近使用和搜索都只能从同一个可见集合派生。
  // Pi-only worktrees have no provider settings entry in this menu.
  const visible = routes ? modelVisibility() : () => true;
  let hiddenModels = false;
  const list = catalogValid && Array.isArray(models) ? models.filter(model => {
    const { providerId, modelId } = modelIdentity(model);
    if (!modelId || !pickerProviderEnabled(providerId)) return false;
    if (visible({ agent: 'pi-runtime', provider: providerId, id: modelId })) return true;
    hiddenModels = true;
    return false;
  }) : [];
  const groups = groupByProvider(list);
  const providerIds = [...groups.keys()];
  const recent = recentModelsFor(list, current);
  const { providerId: currentProvider, modelId: currentId } = modelIdentity(current);
  const currentKey = currentProvider && currentId ? modelKey(currentProvider, currentId) : '';

  /* 输入框保留用户原样大小写与光标；匹配时才折叠大小写。
   * menuState.query 也存原样，重绘回来才不会把「GLM」改写成「glm」。 */
  const query = previousQuery.trim().toLocaleLowerCase();
  const visibleModels = detection.directory?.entries.filter(entry => {
    if (!mainChatEntry(entry)) return false;
    if (agentVisible(entry.driver.id) && visible(entry.row)) return true;
    if (entry.available) hiddenModels = true;
    return false;
  }) ?? [];
  const alternatives = modelList(visibleModels, { query, searchText: entry => entry.row.aliasTarget });
  const agentEntries = (detection.directory?.agents ?? [])
    .filter(agent => mainChatAgent(agent.id) && agentVisible(agent.id))
    .map(agent => ({ ...agent, count: visibleModels.filter(entry =>
      entry.driver.id === agent.id && entry.available).length }))
    .filter(agent => agent.count || !agent.available && agent.reason &&
      !['disabled', 'unsupported', 'not_installed', 'unsupported_platform', 'dedicated_profile_missing'].includes(agent.reason));
  let section = previousSection || (routes && mainChatAgent(primary?.agent) ? 'agent:' + primary.agent : null);
  if (section === 'agents' && agentEntries.length) section = 'agent:' + agentEntries[0].id;
  // An outstanding probe has no rows yet. Keep the current driver's tab
  // through that redraw, without overriding a user's intervening tab click.
  if (section?.startsWith('agent:') && (!routes || (detection.directory || detection.failed) &&
      !agentEntries.some(agent => section === 'agent:' + agent.id))) section = null;
  if (section === 'agents' && detection.directory && !agentEntries.length) section = null;
  if (!section && !list.length && detection.failed) section = 'agents';
  if (routes && !list.length && agentEntries.length && section !== 'project' && !section?.startsWith('agent:')) section = 'agent:' + agentEntries[0].id;
  if (!query) {
    if (!(routes && (section === 'agents' || section === 'project' && primary && !list.length)) && !sectionExists(section, recent.length, groups)) {
      section = recent.length
        ? 'recent'
        : currentProvider && groups.has(currentProvider)
          ? 'provider:' + currentProvider
          : providerIds[0] ? 'provider:' + providerIds[0] : 'recent';
    }
  }
  menuState = { section, query: previousQuery, visit: routes, detection };
  const agentPane = routes && !query && (section === 'agents' || section?.startsWith('agent:'));

  const allHidden = hiddenModels && !list.length && !agentEntries.length && !query && catalogValid;
  if ((agentPane || allHidden) && routes?.openSettings) renderOptions.agentSettings = routes.openSettings;
  if (!wasOpen) pop.replaceChildren();
  pop.classList.add('model-menu');
  // Keep the input connected and the three animated parts mounted on refresh.
  const searchRow = previousSearch?.parentElement || createModelSearch();
  const gear = searchRow.querySelector('.model-menu-settings');
  gear.title = renderOptions.agentSettings ? uiText('智能体提供方', 'Agent providers') :
    uiText('模型与供应商设置', 'Model and provider settings');
  gear.setAttribute('aria-label', gear.title);
  const search = searchRow.querySelector('.ui3-model-search');
  searchRow.querySelector('.model-search-clear').hidden = !query;
  if (!searchRow.parentElement) pop.appendChild(searchRow);
  const menuCurrent = () => activeMenuOptions === renderOptions && isCurrent() && popVisible()
    && currentAnchor() === targetAnchor && pop.contains(searchRow);
  const probeAgents = async () => {
    if (!routes || !routes.current() || menuState?.detection !== detection || !popVisible() ||
        currentAnchor() !== targetAnchor || detection.pending || detection.result || detection.failed) return;
    detection.pending = true;
    detection.failed = false;
    const valid = () => menuState?.detection === detection && routes.current() && popVisible() &&
      currentAnchor() === targetAnchor && activeMenuOptions?.isCurrent() && pop.contains(searchRow);
    try {
      const result = await routes.probe();
      if (!valid()) return;
      detection.directory = primaryDirectory(result);
      detection.result = result;
    } catch {
      if (valid()) detection.failed = true;
    } finally {
      detection.pending = false;
      if (valid()) renderModelPicker({ ...activeMenuOptions, preserve: true });
    }
  };
  if (routes && !wasOpen && !detection.result && !detection.failed) queueMicrotask(() => void probeAgents());

  /* ---------- 主体：左栏 + 右列表 ---------- */
  const body = pop.querySelector(':scope > .model-menu-body') || document.createElement('div');
  body.className = 'model-menu-body';

  const rail = document.createElement('div');
  rail.className = 'model-rail';
  rail.setAttribute('role', 'tablist');
  rail.setAttribute('aria-label', uiText('模型来源', 'Model sources'));
  rail.setAttribute('aria-orientation', 'vertical');

  const matches = query ? list.filter((model) => matchesQuery(model, query)) : [];
  const matchGroups = new Map();
  for (const model of matches) {
    const provider = modelIdentity(model).providerId || PROVIDER_FALLBACK;
    if (!matchGroups.has(provider)) matchGroups.set(provider, []);
    matchGroups.get(provider).push(model);
  }

  const railEntries = [];
  if (!list.length && routes?.useProject && !query && (primary || agentEntries.length)) railEntries.push({
    section: 'project', label: 'Pi', count: '', agent: 'pi-runtime', active: section === 'project' || !primary && !agentPane,
  });
  const searchResults = query && (list.length || catalogValid || alternatives.length);
  if (searchResults) {
    railEntries.push({ section: 'search', label: uiText('搜索结果', 'Results'), count: matches.length + alternatives.length, active: true });
    for (const provider of providerIds) {
      const count = matchGroups.get(provider)?.length || 0;
      if (count) railEntries.push({ section: 'provider:' + provider, label: provider, count, provider });
    }
    for (const agent of agentEntries) {
      const count = alternatives.filter(item => item.entry.driver.id === agent.id).length;
      if (count) railEntries.push({ section: 'agent:' + agent.id, label: agent.name, count, agent: agent.id });
    }
  } else {
    if (recent.length) {
      railEntries.push({ section: 'recent', label: uiText('最近使用', 'Recent'), count: recent.length, active: section === 'recent' });
    }
    for (const provider of providerIds) {
      railEntries.push({
        section: 'provider:' + provider,
        label: provider,
        count: groups.get(provider).length,
        active: section === 'provider:' + provider,
        provider,
      });
    }
    for (const agent of agentEntries) {
      railEntries.push({ section: 'agent:' + agent.id, label: agent.name, count: agent.count || '!',
        active: section === 'agent:' + agent.id, agent: agent.id });
    }
  }

  if (routes && detection.failed && !query) railEntries.push({ section: 'agents', label: uiText('检测失败', 'Check failed'),
    count: '', active: section === 'agents' && !query });
  for (const entry of railEntries) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'model-rail-item' + (entry.active ? ' on' : '');
    item.dataset.section = entry.section;
    if (entry.provider) item.dataset.provider = entry.provider;
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(Boolean(entry.active)));
    item.title = entry.label;
    markFocusable(item, 'rail:' + entry.section);

    const name = document.createElement('span');
    name.className = 'model-rail-name pop-provider-name';
    name.textContent = entry.label;
    const count = document.createElement('span');
    count.className = 'model-rail-count pop-provider-count';
    count.textContent = String(entry.count);
    item.append(name, count);

    item.onclick = () => {
      if (!menuCurrent() || isPopoverComposing()) return;
      if (entry.section === 'project') {
        routes.useProject();
        closePop({ restoreFocus: true, immediate: true });
        return;
      }
      if (entry.section !== 'search') search.value = '';
      menuState.section = entry.section;
      renderModelPicker({ ...activeMenuOptions, preserve: true, providerMotion: true });
    };
    rail.appendChild(item);
  }

  const previousPane = body.querySelector('.model-pane');
  const pane = (!providerMotion && previousPane) || document.createElement('div');
  pane.className = 'model-pane';
  const paneHead = pane.querySelector('.model-pane-head') || document.createElement('div');
  paneHead.className = 'model-pane-head';
  const paneTitle = document.createElement('span');
  paneTitle.className = 'model-pane-title';
  const paneCount = document.createElement('span');
  paneCount.className = 'model-pane-count';
  paneHead.replaceChildren(paneTitle, paneCount);

  const listWrap = pane.querySelector('.model-pane-list') || document.createElement('div');
  listWrap.replaceChildren();
  listWrap.className = 'model-pane-list';
  listWrap.setAttribute('role', 'menu');
  listWrap.setAttribute('aria-label', uiText('模型列表', 'Models'));
  listWrap.setAttribute('aria-busy', String(modelBusy));

  const addGroupLabel = (provider) => {
    const label = document.createElement('div');
    label.className = 'model-group-label';
    label.textContent = provider;
    listWrap.appendChild(label);
  };

  const addRow = (model, { showProvider }) => {
    const { providerId, modelId } = modelIdentity(model);
    const provider = providerId || PROVIDER_FALLBACK;
    const id = modelId || model?.name || '';
    const on = !primary && Boolean(currentKey) && modelKey(provider, id) === currentKey;
    const name = typeof model?.name === 'string' && model.name.trim() ? model.name.trim() : id;
    const summary = capabilitySummary(model);
    const facts = capabilityFacts(model);
    const unknown = !summary.text && !facts.anyKnown;
    const bits = [];
    if (showProvider) bits.push(provider);
    if (summary.text) bits.push(summary.text);
    else if (unknown) bits.push('能力未知');
    if (!showProvider && name !== id) bits.push(id);
    const sub = bits.join(' · ');

    const item = popItem({
      label: name,
      sub,
      on,
      onClick: () => {
        /* pending 时仍允许点下一个：setModel 自己维护 queuedModelSwitch，
         * 这是既有行为，选择器不额外把连点变成静默丢弃。
         * 最近使用不在这里写：调用方要等 Pi 回读确认身份一致后才记录。 */
        if (on || !menuCurrent() || !pickerProviderEnabled(providerId)) return;
        onSelect(provider, id);
        if (primary && currentAnchor() === targetAnchor) closePop({ restoreFocus: true, immediate: true });
      },
    });
    item.classList.add('ui3-model-item');
    item.dataset.provider = provider;
    item.dataset.modelId = id;
    item.dataset.reasoning = facts.rows.find((row) => row.key === 'reasoning')?.state || 'unknown';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(on));
    item.tabIndex = -1;
    markFocusable(item, 'row:' + provider + '/' + id);
    if (unknown) item.querySelector('.pi-sub')?.classList.add('ui3-cap-unknown');
    /* 完整能力（含明确不支持项与 Max output）留在 title —— 行内只放正向事实，
     * 未知绝不在行内显示成不支持（docs/model-capabilities.md）。 */
    item.title = [
      name,
      `${provider} / ${id}`,
      summary.title || (unknown ? 'Pi 未提供这个模型的能力信息' : ''),
    ].filter(Boolean).join('\n');
    listWrap.appendChild(item);
    return item;
  };

  const accessLabel = uiText('完整权限 · 原生工具', 'Full access · Native tools');
  let nativeThinking = null;
  const agentRows = () => {
    const rows = !query && section?.startsWith('agent:')
      ? alternatives.filter(item => item.entry.driver.id === section.slice('agent:'.length)) : alternatives;
    for (const { entry, label, source } of rows) {
      const route = detection.directory.selection(detection.directory.choose(entry));
      if (!route) continue;
      // Keep the disambiguator intact even when a model ID equals the driver name.
      const origin = new Set([entry.driver.name, entry.provider.name]);
      for (const name of source.split(' · ')) origin.delete(name);
      const detail = [...origin, source].filter(Boolean).join(' · ');
      const on = primary?.agent === route.agent && primary.provider === route.provider && primary.model === route.model;
      const currentLevel = on ? primary.reasoning ?? 'default' : 'default';
      const unavailable = !entry.levels.includes(currentLevel);
      const adjustable = entry.levels.length > 1;
      const resetHint = unavailable && !adjustable
        ? uiText('档位不可用，点击恢复默认', 'Level unavailable. Click to reset') : '';
      const sub = [query ? detail : source !== entry.driver.name && source, entry.row.aliasTarget, resetHint].filter(Boolean).join(' · ');
      let submitted = false;
      const selectLevel = reasoning => {
        if (submitted || !menuCurrent() || !routes.current() || !listWrap.contains(item) ||
            isPopoverComposing() || !entry.levels.includes(reasoning)) return false;
        // Both shells redraw from the selected route. Retire the old row
        // immediately so a second event cannot repeat this selection.
        submitted = true;
        if (routes.select({ ...route, reasoning }, detection.result) === false) {
          submitted = false;
          return false;
        }
        if (!adjustable && currentAnchor() === targetAnchor) closePop({ restoreFocus: true, immediate: true });
        return true;
      };
      const item = popItem({ label, sub, on, onClick() {
        if (!menuCurrent() || !routes.current() || isPopoverComposing()) return;
        // Leave mixed search before revealing a parameter specific to this agent.
        if (query && matches.length && adjustable) {
          search.value = '';
          menuState.section = 'agent:' + route.agent;
          if (on && !unavailable) return renderModelPicker({ ...activeMenuOptions, preserve: true });
        }
        if (!on || !adjustable || unavailable) selectLevel('default');
      } });
      item.classList.add('ui3-model-item');
      item.dataset.agent = route.agent;
      item.title = [entry.driver.name, route.model === 'native/default' ? label : route.model, entry.row.aliasTarget, accessLabel].filter(Boolean).join(' · ');
      item.setAttribute('aria-label', [label, detail, entry.row.aliasTarget, resetHint, accessLabel].filter(Boolean).join(' · '));
      item.dataset.modelId = route.model;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(on));
      markFocusable(item, 'agent:' + entry.key);
      listWrap.append(item);
      if (on && adjustable && !matches.length) {
        nativeThinking = { key: 'agent:' + entry.key, levels: entry.levels, currentLevel, selectLevel };
      }
    }
  };
  if (agentPane) {
    const selectedAgent = agentEntries.find(agent => section === 'agent:' + agent.id);
    paneTitle.textContent = selectedAgent?.name || uiText('智能体提供方', 'Agent providers');
    paneCount.textContent = selectedAgent ? String(selectedAgent.count) : '';
    if (selectedAgent?.count) {
      const access = document.createElement('span');
      access.className = 'model-native-access';
      access.textContent = uiText('完整权限', 'Full access');
      access.title = accessLabel;
      paneHead.append(access);
      agentRows();
    } else {
      if (detection.failed) addGroupLabel(uiText('检测失败，请重试', 'Check failed. Try again.'));
      else if (selectedAgent) addGroupLabel(reasonText(selectedAgent.reason));
      else if (!detection.directory) addGroupLabel(uiText('正在检测…', 'Checking…'));
      const button = popItem({ label: uiText('刷新 Agent 列表', 'Refresh agents'), onClick() {
        if (!menuCurrent() || !routes.current() || detection.pending || isPopoverComposing()) return;
        detection.result = detection.directory = null;
        detection.failed = false;
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        void probeAgents();
      } });
      button.dataset.agentProbe = '';
      button.disabled = !detection.failed && !detection.result;
      button.setAttribute('aria-busy', String(button.disabled));
      button.classList.add('ui3-model-item');
      button.setAttribute('role', 'menuitem');
      markFocusable(button, 'agent:probe');
      listWrap.append(button);
    }
  } else if (!list.length && !searchResults) {
    paneTitle.textContent = '模型';
    paneCount.textContent = preparing || pending || !catalogValid ? '' : '0';
    if (!preparing && !pending) {
      const empty = document.createElement('div');
      empty.className = 'model-menu-empty';
      const notice = pickerProvidersNotice();
      empty.textContent = notice?.message || (allHidden ? uiText('所有模型均已隐藏', 'All models are hidden') : catalogValid ? '还没有可用的模型'
        : uiText('模型列表未确认', 'Model list is unconfirmed'));
      // 目录为空不等于未配置服务，未知时也不把假零当作结论。
      const retryCatalog = !catalogValid && typeof onRetryCatalog === 'function';
      const retry = notice?.retryable || retryCatalog;
      if (retry || (!notice && (renderOptions.agentSettings || typeof onOpenSettings === 'function'))) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'btn tiny';
        action.textContent = retry ? uiText('重试', 'Retry') : renderOptions.agentSettings
          ? uiText('管理模型', 'Manage models') : '管理 AI 服务';
        markFocusable(action, retry ? 'providers-retry' : 'providers-manage');
        action.onclick = () => {
          if (!menuCurrent()) return;
          if (notice?.retryable) retryPickerProviders();
          else if (retryCatalog) onRetryCatalog();
          else searchRow.querySelector('.model-menu-settings').click();
        };
        empty.append(document.createElement('br'), action);
      }
      listWrap.appendChild(empty);
    }
  } else if (query) {
    paneTitle.textContent = uiText('搜索结果', 'Search results');
    paneCount.textContent = String(matches.length + alternatives.length);
    if (!matches.length && !alternatives.length) {
      const empty = document.createElement('div');
      empty.className = 'model-menu-empty';
      empty.textContent = uiText('没有匹配的模型', 'No matching models');
      listWrap.appendChild(empty);
    } else {
      for (const [provider, providerModels] of matchGroups) {
        addGroupLabel(provider);
        for (const model of providerModels) addRow(model, { showProvider: true });
      }
      if (alternatives.length) {
        agentRows();
      }
    }
  } else if (section === 'recent') {
    paneTitle.textContent = uiText('最近使用', 'Recent');
    paneCount.textContent = String(recent.length);
    const recentGroups = new Map();
    for (const model of recent) {
      const provider = modelIdentity(model).providerId || PROVIDER_FALLBACK;
      if (!recentGroups.has(provider)) recentGroups.set(provider, []);
      recentGroups.get(provider).push(model);
    }
    for (const [provider, providerModels] of recentGroups) {
      addGroupLabel(provider);
      /* 最近使用可能混着多个 Provider：行内必须带 Provider，
       * 同名模型才分得清是哪一个。 */
      for (const model of providerModels) addRow(model, { showProvider: true });
    }
  } else {
    const provider = section.slice('provider:'.length);
    const providerModels = groups.get(provider) || [];
    paneTitle.textContent = provider;
    paneCount.textContent = String(providerModels.length);
    for (const model of providerModels) addRow(model, { showProvider: false });
  }

  if (!paneHead.parentElement) pane.append(paneHead, listWrap);
  if (previousPane) {
    body.querySelector('.model-rail').replaceWith(rail);
    if (previousPane !== pane) previousPane.replaceWith(pane);
  } else {
    body.append(rail, pane);
  }
  if (!body.parentElement) pop.appendChild(body);

  /* ---------- 底部：思考等级档位滑块（UI Moments Notch Slider） ---------- */
  // Only the checked row can supply an agent's levels, including in search.
  const thinkingState = nativeThinking ? 'ready' : availability.state;
  const thinkingCurrentLevel = nativeThinking?.currentLevel ?? currentLevel;
  const thinkingModelKey = nativeThinking?.key ?? currentKey;
  const thinkingBusyNow = !nativeThinking && thinkingBusy;
  const hideThinking = Boolean(!nativeThinking && (primary || agentPane ||
    (routes && query && (!matches.length || alternatives.length))));
  if (nativeThinking || hideThinking) focusThinkingSliderOnNextReady = false;
  const canSelectThinking = nativeThinking ? routes.current()
    : !hideThinking && thinkingState === 'ready' && !pending && !thinkingBusy;
  const thinkSection = pop.querySelector(':scope > .model-thinking') || document.createElement('div');
  thinkSection.className = 'model-thinking';
  thinkSection.hidden = hideThinking;
  thinkSection.setAttribute('aria-busy', String(!nativeThinking && (modelBusy || thinkingBusy)));

  const sliderLevels = nativeThinking?.levels ?? availability.levels;
  const levelLabel = level => {
    if (nativeThinking && !sliderLevels.includes(level)) return level + uiText('（不可用）', ' (unavailable)');
    return level === 'default' ? uiText('默认', 'Default') : level;
  };
  const levelsKey = sliderLevels.join('\u0000');
  const existingSlider = wasOpen ? thinkSection.querySelector(':scope > .model-thinking-slider') : null;
  const canReuseSlider = Boolean(
    preserve && wasOpen && existingSlider && typeof existingSlider._sync === 'function'
    && sliderLevels.length > 0
    && existingSlider.dataset.modelKey === thinkingModelKey
    && existingSlider.dataset.levelsKey === levelsKey,
  );

  let thinkHead = canReuseSlider ? thinkSection.querySelector(':scope > .model-thinking-head') : null;
  let thinkCurrent = thinkHead?.querySelector('.model-thinking-current') || null;
  if (!thinkHead || !thinkCurrent) {
    thinkSection.replaceChildren();
    thinkHead = document.createElement('div');
    thinkHead.className = 'model-thinking-head';
    const thinkLabel = document.createElement('span');
    thinkLabel.className = 'model-thinking-label';
    thinkLabel.textContent = uiText('推理', 'Reasoning');
    thinkCurrent = document.createElement('span');
    thinkCurrent.className = 'model-thinking-current';
    thinkHead.append(thinkLabel, thinkCurrent);
    thinkSection.appendChild(thinkHead);
  }
  thinkCurrent.textContent = (thinkingBusyNow || thinkingState === 'pending')
    ? ''
    : thinkingState === 'ready'
      ? levelLabel(thinkingCurrentLevel || '—')
      : uiText('不可用', 'Unavailable');
  thinkCurrent.hidden = !thinkCurrent.textContent;

  let stateBanner = thinkSection.querySelector(':scope > .ui3-think-state');
  if (thinkingState !== 'ready' && thinkingState !== 'pending') {
    if (!stateBanner) {
      stateBanner = document.createElement('div');
      stateBanner.className = 'ui3-think-state';
      thinkHead.after(stateBanner);
    }
    stateBanner.dataset.state = thinkingState;
    stateBanner.textContent = availability.detail;
  } else if (stateBanner) {
    stateBanner.remove();
  }

  let rangeEl = null;
  if (canReuseSlider) {
    existingSlider._sync({ currentLevel: thinkingCurrentLevel, canSelectThinking, nativeThinking,
      thinkingBusy: thinkingBusyNow, renderOptions, thinkCurrent, isDragHold: keepDragHold });
    rangeEl = existingSlider.querySelector('.model-thinking-range');
  } else {
    existingSlider?.remove();
    if (sliderLevels.length) {
      const selectedIndex = Math.max(0, sliderLevels.indexOf(thinkingCurrentLevel));
      const slider = document.createElement('div');
      slider.className = 'model-thinking-slider';
      const denseTicks = Boolean(nativeThinking && sliderLevels.length >= 7);
      slider.classList.toggle('dense-ticks', denseTicks);
      slider.dataset.modelKey = thinkingModelKey;
      slider.dataset.levelsKey = levelsKey;
      slider.dataset.disabled = String(!canSelectThinking);
      slider.style.setProperty('--stop-count', String(sliderLevels.length));
      slider.style.setProperty('--v', String(selectedIndex));
      slider.style.setProperty('--thinking-progress', `${(selectedIndex / sliderLevels.length) * 100}%`);

      const ticks = document.createElement('div');
      ticks.className = 'model-thinking-ticks';
      ticks.setAttribute('role', 'radiogroup');
      ticks.setAttribute('aria-label', uiText('思考等级', 'Reasoning level'));
      const tickNodes = new Map();

      const railEl = document.createElement('div');
      railEl.className = 'model-thinking-rail';
      const fill = document.createElement('span');
      fill.className = 'model-thinking-fill';
      fill.setAttribute('aria-hidden', 'true');
      railEl.appendChild(fill);
      for (let i = 0; i < sliderLevels.length; i++) {
        const dot = document.createElement('i');
        dot.className = 'model-thinking-dot';
        dot.style.setProperty('--n', String(i));
        dot.setAttribute('aria-hidden', 'true');
        railEl.appendChild(dot);
      }
      const thumb = document.createElement('span');
      thumb.className = 'model-thinking-thumb';
      thumb.setAttribute('aria-hidden', 'true');

      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'model-thinking-range';
      range.min = '0';
      range.max = String(Math.max(0, sliderLevels.length - 1));
      range.step = '1';
      range.value = String(selectedIndex);
      range.disabled = !canSelectThinking;
      range.setAttribute('aria-label', uiText('思考等级', 'Reasoning level'));
      range.setAttribute('aria-valuetext', levelLabel(thinkingCurrentLevel || sliderLevels[selectedIndex] || ''));
      markFocusable(range, 'slider');
      rangeEl = range;

      let state = {
        currentLevel: thinkingCurrentLevel,
        nativeThinking,
        canSelectThinking,
        thinkingBusy: thinkingBusyNow,
        renderOptions,
        thinkCurrent,
        dragVisualIndex: null,
      };

      const menuLive = () => activeMenuOptions === state.renderOptions && state.renderOptions.isCurrent()
        && popVisible() && currentAnchor() === state.renderOptions.anchor && pop.classList.contains('model-menu')
        && range.isConnected && pop.contains(range);

      /* 拖动中的预览只改视觉：同一份 Range 节点、同一份 tick 节点，不重绘菜单。
       * continuousIndex 允许指针拖动期间滑块连续跟手，松手后再弹性吸附到离散档位。 */
      const paintPreview = (level, continuousIndex = null) => {
        const index = Math.max(0, sliderLevels.indexOf(level));
        const visualIndex = Number.isFinite(continuousIndex) ? continuousIndex : index;
        slider.style.setProperty('--v', String(visualIndex));
        slider.style.setProperty('--thinking-progress', `${(index / sliderLevels.length) * 100}%`);
        for (const [name, node] of tickNodes) {
          const on = name === level;
          node.classList.toggle('on', on);
          node.toggleAttribute('data-on', on);
          node.setAttribute('aria-checked', String(on));
        }
        if (!state.thinkingBusy) state.thinkCurrent.textContent = levelLabel(level);
        range.setAttribute('aria-valuetext', levelLabel(level));
      };

      const authoritativeLevel = () => state.nativeThinking || sliderLevels.includes(state.currentLevel)
        ? state.currentLevel : sliderLevels[0];

      const restorePreview = () => {
        const level = authoritativeLevel();
        if (!level) return;
        const idx = Math.max(0, sliderLevels.indexOf(level));
        range.value = String(idx);
        paintPreview(level, idx);
      };

      const floatIndexFromPointer = (clientX) => {
        if (!Number.isFinite(clientX) || sliderLevels.length <= 1) return null;
        const rect = railEl.getBoundingClientRect?.();
        if (!rect || rect.width <= 0) return null;
        const n = sliderLevels.length;
        const halfStop = rect.width / (2 * n);
        const span = Math.max(1, rect.width - 2 * halfStop);
        const ratio = (clientX - (rect.left + halfStop)) / span;
        return Math.max(0, Math.min(n - 1, ratio * (n - 1)));
      };

      /* 提交瞬间再读一次调用方状态：拖动期间模型被切换、档位被回读、菜单被关闭
       * 或进入 pending，都不能拿旧闭包里的 canSelectThinking 发 RPC。 */
      const canCommitNow = (level) => {
        if (!menuLive() || !state.canSelectThinking) return false;
        if (state.nativeThinking) return sliderLevels.includes(level) && level !== state.currentLevel;
        const opts = activeMenuOptions;
        if (thinkingBusy || !opts || opts.pending) return false;
        const now = thinkingAvailability({
          model: opts.current, levels: opts.levels,
          pending: opts.pending, readStatus: opts.readStatus,
        });
        return now.state === 'ready' && now.levels.includes(level) && level !== opts.currentLevel;
      };

      const commitLevel = (level, node, { fromDrag = false } = {}) => {
        if (!level || !canCommitNow(level)) {
          if (menuLive()) restorePreview();
          return false;
        }
        if (state.nativeThinking) {
          if (state.nativeThinking.selectLevel(level)) return true;
          if (menuLive()) restorePreview();
          return false;
        }
        /* 键盘/拖动提交后马上会重绘并短锁；把焦点意图记到回读完成那次。 */
        if (document.activeElement === range || document.activeElement === node) {
          focusThinkingSliderOnNextReady = true;
        }
        state.dragVisualIndex = fromDrag ? sliderLevels.indexOf(level) : null;
        const isDraft = state.renderOptions.preview;
        if (!isDraft) beginThinkingBusy(level);
        state.renderOptions.onSelectThinking(level);
        // Draft choices update synchronously; only live Pi writes need a lock.
        if (menuLive()) renderModelPicker({ ...activeMenuOptions, preserve: true, keepBusy: !isDraft });
        return true;
      };

      for (const level of sliderLevels) {
        const tick = document.createElement('button');
        tick.type = 'button';
        const isOn = level === thinkingCurrentLevel;
        tick.className = 'model-thinking-tick ui3-think-item' + (isOn ? ' on' : '');
        tick.toggleAttribute('data-on', isOn);
        tick.dataset.level = level;
        tick.setAttribute('role', 'radio');
        tick.setAttribute('aria-checked', String(isOn));
        tick.tabIndex = -1;
        tick.disabled = !canSelectThinking;
        tick.textContent = levelLabel(level);
        if (denseTicks && (level === 'persistent' || level === 'medium')) {
          tick.textContent = level === 'persistent' ? 'persist' : 'med';
          tick.title = level;
          tick.setAttribute('aria-label', level);
        } else if (level === 'default') tick.title = uiText('跟随 CLI 的推理设置', 'Use the CLI reasoning setting');
        else if (THINK_DESC[level]) tick.title = THINK_DESC[level];
        tick.onclick = () => commitLevel(level, tick);
        tickNodes.set(level, tick);
        ticks.appendChild(tick);
      }

      /* 拖动期间滑块连续跟随指针、不发 RPC；松手（pointerup / change）时弹性吸附
       * 到最近档位并仅提交一次最终有效档位。 */
      let pointerGesture = false;
      let gestureCommitted = false;
      let suppressNextChange = false;
      let activePointerId = null;
      const endDrag = () => {
        delete slider.dataset.drag;
        if (activePointerId !== null) {
          try { if (range.hasPointerCapture?.(activePointerId)) range.releasePointerCapture(activePointerId); } catch {}
          activePointerId = null;
        }
      };

      range.addEventListener('pointerdown', (event) => {
        if (!menuLive() || !state.canSelectThinking) return;
        if (typeof event.button === 'number' && event.button !== 0) return;
        pointerGesture = true;
        gestureCommitted = false;
        suppressNextChange = false;
        slider.dataset.drag = '';
        if (event.pointerId != null) {
          activePointerId = event.pointerId;
          try { range.setPointerCapture?.(event.pointerId); } catch {}
        }
        const vFloat = floatIndexFromPointer(event.clientX);
        if (vFloat !== null) {
          const nearest = Math.round(vFloat);
          range.value = String(nearest);
          const level = sliderLevels[nearest];
          if (level) paintPreview(level, vFloat);
        }
      });
      range.addEventListener('pointermove', (event) => {
        if (!pointerGesture || !menuLive() || !state.canSelectThinking) return;
        if (activePointerId !== null && event.pointerId != null && event.pointerId !== activePointerId) return;
        const vFloat = floatIndexFromPointer(event.clientX);
        if (vFloat === null) return;
        const nearest = Math.round(vFloat);
        range.value = String(nearest);
        const level = sliderLevels[nearest];
        if (level) paintPreview(level, vFloat);
      });
      /* 键盘操作每次 keydown 都是一次新的意图；原生 range 随后会发 input/change。 */
      range.addEventListener('keydown', () => {
        pointerGesture = false;
        gestureCommitted = false;
        suppressNextChange = false;
        endDrag();
      });
      range.addEventListener('input', () => {
        if (!menuLive() || !state.canSelectThinking) return;
        const idx = Number(range.value);
        const level = sliderLevels[idx];
        if (!level) return;
        // During real pointer drag, pointermove already paints continuous --v;
        // keyboard and jsdom input events paint discrete stop index directly.
        if (!slider.hasAttribute('data-drag') || floatIndexFromPointer(0) === null) paintPreview(level, idx);
        else {
          const rawV = Number(slider.style.getPropertyValue('--v'));
          paintPreview(level, Number.isFinite(rawV) ? rawV : idx);
        }
      });
      const commitFromRange = (fromDrag = false) => {
        if (!menuLive()) return false;
        const idx = Number(range.value);
        const level = sliderLevels[idx];
        if (level) slider.style.setProperty('--v', String(idx));
        return commitLevel(level, range, { fromDrag });
      };
      range.addEventListener('change', () => {
        if (!menuLive()) return;
        if (suppressNextChange) {
          suppressNextChange = false;
          return;
        }
        if (pointerGesture) {
          if (gestureCommitted) return;
          gestureCommitted = true;
          endDrag();
          commitFromRange(true);
          return;
        }
        commitFromRange(false);
      });
      range.addEventListener('pointerup', (event) => {
        if (!pointerGesture) return;
        const vFloat = floatIndexFromPointer(event.clientX);
        if (vFloat !== null) range.value = String(Math.round(vFloat));
        const shouldCommit = !gestureCommitted;
        gestureCommitted = true;
        suppressNextChange = true;
        endDrag();
        if (shouldCommit) commitFromRange(true);
        /* pointerup 已完成提交：随后 Chromium 派发的 lostpointercapture / blur /
         * change 不得把滑块倒弹回旧档位。 */
      });
      range.addEventListener('pointercancel', () => {
        endDrag();
        pointerGesture = false;
        gestureCommitted = true;
        suppressNextChange = false;
        if (menuLive()) restorePreview();
      });
      range.addEventListener('lostpointercapture', () => {
        if (!pointerGesture) return;
        endDrag();
        if (!gestureCommitted && menuLive()) restorePreview();
        pointerGesture = false;
        gestureCommitted = true;
      });
      range.addEventListener('blur', () => {
        /* 失焦不是提交时机：把预览退回权威档位，等用户重新操作。 */
        endDrag();
        if (pointerGesture && !gestureCommitted && menuLive()) restorePreview();
        pointerGesture = false;
        gestureCommitted = true;
      });

      slider._sync = (next) => {
        state = { ...state, ...next };
        if (!next.isDragHold) state.dragVisualIndex = null;
        if (!state.canSelectThinking && slider.hasAttribute('data-drag')) {
          endDrag();
          pointerGesture = false;
          gestureCommitted = true;
          suppressNextChange = false;
        }
        slider.dataset.disabled = String(!state.canSelectThinking);
        range.disabled = !state.canSelectThinking;
        for (const node of tickNodes.values()) node.disabled = !state.canSelectThinking;
        if (slider.hasAttribute('data-drag')) return;
        const auth = authoritativeLevel();
        const authIdx = Math.max(0, sliderLevels.indexOf(auth));
        const visualIdx = next.isDragHold && Number.isInteger(state.dragVisualIndex) && state.dragVisualIndex >= 0
          ? state.dragVisualIndex : authIdx;
        range.value = String(authIdx);
        slider.style.setProperty('--v', String(visualIdx));
        slider.style.setProperty('--thinking-progress', `${(authIdx / sliderLevels.length) * 100}%`);
        for (const [name, node] of tickNodes) {
          const on = name === state.currentLevel;
          node.classList.toggle('on', on);
          node.toggleAttribute('data-on', on);
          node.setAttribute('aria-checked', String(on));
        }
        range.setAttribute('aria-valuetext', levelLabel(state.currentLevel || sliderLevels[authIdx] || ''));
      };

      railEl.append(thumb, range);
      slider.append(ticks, railEl);
      thinkSection.appendChild(slider);
    }
  }

  if (!thinkSection.parentElement) pop.appendChild(thinkSection);

  const keepRangeFocus = canReuseSlider && document.activeElement === rangeEl;
  openPop(targetAnchor, { model: true, focus: !keepSearchFocus && !keepRangeFocus });
  pop.setAttribute('aria-label', title);
  if (wasOpen && providerMotion) {
    paneMotion = createSurfaceMotion(pane, {
      durationToken: '--motion-duration-model', duration: 280, scale: 1, distance: 6,
      content: () => [paneHead, listWrap],
    });
    paneMotion.enter({
      anchor: targetAnchor, placement: 'below', fromTransform: paneFrame?.transform, fromOpacity: paneFrame?.opacity,
    });
  }
  syncRoving();

  if (previousFocus) {
    const target = [...pop.querySelectorAll('[data-menu-key]')]
      .find((node) => node.dataset.menuKey === previousFocus);
    if (target && target !== document.activeElement) focusNav(target);
  }
  /* 提交后的第一次重绘滑杆还是禁用的（等回读），此时保留意图；回读完成、
   * 滑杆恢复可用后再把焦点还给用户，键盘可以继续用方向键/Home/End。 */
  if (focusThinkingSliderOnNextReady) {
    if (rangeEl && canSelectThinking && rangeEl.isConnected) {
      if (!keepSearchFocus) focusNav(rangeEl);
      focusThinkingSliderOnNextReady = false;
    } else if (!wasOpen) {
      focusThinkingSliderOnNextReady = false;
    }
  }
  if (previousScroll && listWrap) listWrap.scrollTop = previousScroll;

  return { search };
}

/* ---------- Thinking 等级选择器（保留给只读说明 / 兼容路径） ---------- */

/**
 * 把 Thinking 档位画进共享弹层并打开。档位只来自 Pi 的 get_available_thinking_levels。
 * @param {object}   o
 * @param {string[]} o.levels       Pi 返回的档位（S.thinkingLevels）
 * @param {string}   o.current      当前档位（S.state.thinkingLevel）
 * @param {object}   o.model        当前模型（用于解释「为什么没有档位」）
 * @param {boolean}  o.pending      set_model 是否在途
 * @param {Function} o.onSelect     (level) => void
 * @param {Function} o.onClose
 * @param {object}   [o.descriptions]
 * @param {string}   [o.title]
 */
export function renderThinkingPicker({
  levels = [],
  current = null,
  model = null,
  pending = false,
  readStatus = 'success',
  onSelect = () => {},
  onClose = () => {},
  descriptions = THINK_DESC,
  title = '思考等级',
} = {}) {
  activeExpanded = null;
  activeOptions = {};
  pop.classList.remove('model-menu');

  const availability = thinkingAvailability({ model, levels, pending, readStatus });

  pop.innerHTML = '';
  pop.setAttribute('aria-busy', String(availability.state === 'pending'));
  pop.appendChild(popTitle(title));

  /* 有档位时不画状态行 —— 「有 4 个档位」不是信息。不可用时才解释原因。 */
  if (availability.state !== 'ready' && availability.state !== 'pending') {
    const state = document.createElement('div');
    state.className = 'ui3-think-state';
    state.dataset.state = availability.state;
    state.textContent = availability.detail;
    pop.appendChild(state);
  }

  for (const level of availability.levels) {
    const item = popItem({
      label: level,
      sub: descriptions[level] || '',
      on: level === current,
      onClick: () => {
        closePop({ restoreFocus: true });
        onClose();
        onSelect(level);
      },
    });
    item.classList.add('ui3-think-item');
    item.dataset.level = level;
    /* 不可用时档位照画但不可点 —— 让用户看见「Pi 到底给了哪几个」，而不是一个空弹层。 */
    if (availability.state !== 'ready') {
      item.disabled = true;
      item.tabIndex = -1;
    }
    pop.appendChild(item);
  }

  openPop(anchorFor('think'), { motion: true });
  syncRoving();
  // Read-only explanations may have no enabled options. Give the dialog
  // keyboard focus so its existing Escape handler remains reachable.
  if (!pop.contains(document.activeElement)) {
    pop.tabIndex = -1;
    pop.focus();
  }
}

/* ---------- 触发元素 ---------- */

/* 触发按钮由调用方通过 setTrigger 告知，或者由 anchor 参数显式传入。
 * 之所以要这一层：openPop 需要一个真实的锚元素来定位与写 aria-expanded，
 * 而本模块不 import app.js 的 el 表（那会造成视图反向依赖装配层）。 */
let triggers = { model: null, think: null };
export function setTriggers(next = {}) {
  triggers = { ...triggers, ...next };
}
function anchorFor(kind) {
  const explicit = triggers[kind];
  if (explicit) return explicit;
  return document.getElementById(kind === 'model' ? 'btnModel' : 'btnThink');
}
