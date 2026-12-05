/* Lightweight turn-usage popover owned by the assistant action bar.
 *
 * It is fixed-positioned, so opening and closing never changes message height
 * or scroll position. It avoids viewport edges and the composer, closes on
 * outside pointer, Escape, Tab-away, resize or scroll. It aggregates only shared
 * Pi fields; records without shared fields show a data-status note. */

import { formatUsageNumber, mergeUsages, normalizeUsage, validCost } from '../message-meta.js';
import { elapsedOf } from './turn-fold.js';
import { hideTooltip } from './tooltip.js';
import { createSurfaceMotion } from './surface-motion.js';

const TOKEN_PARTS = [
  ['input', '输入'],
  ['output', '输出'],
  ['cacheRead', '缓存读取'],
  ['cacheWrite', '缓存写入'],
];

let pop = null;
let anchor = null;
let motion = null;
let retiring = null;
let releaseListeners = null;
let placement;

function clearExit() {
  if (!retiring) return;
  retiring.motion.cancel();
  retiring.node.remove();
  retiring = null;
}

function recordList(records) {
  return (Array.isArray(records) ? records : []).map(record => normalizeUsage(record?.usage ?? record)).filter(Boolean);
}

function hasTokenValue(usage, key) {
  return Number.isSafeInteger(usage?.[key]) && usage[key] >= 0;
}

function tokenParts(usage) {
  return TOKEN_PARTS
    .filter(([key]) => hasTokenValue(usage, key))
    .map(([key, label]) => ({ key, label, value: usage[key] }));
}

function totalTokens(usage) {
  return hasTokenValue(usage, 'totalTokens') ? usage.totalTokens : null;
}

function formatShare(value, total) {
  const percent = value / total * 100;
  if (percent > 0 && percent < 0.01) return '<0.01%';
  return percent.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
}

function appendTokenBar(root, parts, total) {
  if (!(total > 0) || !parts.some(part => part.value > 0)) return;
  const bar = root.ownerDocument.createElement('div');
  bar.className = 'usage-pop-bar';
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', 'Token 占比：' + parts
    .filter(part => part.value > 0)
    .map(part => `${part.label} ${formatUsageNumber(part.value)}，${formatShare(part.value, total)}`)
    .join('；'));

  for (const part of parts) {
    if (part.value <= 0) continue;
    const segment = root.ownerDocument.createElement('span');
    segment.className = 'usage-pop-segment';
    segment.dataset.kind = part.key;
    segment.style.flexBasis = (part.value / total * 100) + '%';
    bar.append(segment);
  }
  root.append(bar);
}

function appendValueRow(grid, key, label, value, { swatch = false, token = false } = {}) {
  const document = grid.ownerDocument;
  const term = document.createElement('span');
  term.className = swatch ? 'usage-pop-term usage-pop-token-term' : 'usage-pop-term';
  if (swatch) {
    const dot = document.createElement('span');
    dot.className = 'usage-pop-swatch';
    dot.dataset.kind = key;
    dot.setAttribute('aria-hidden', 'true');
    term.append(dot);
  }
  const name = document.createElement('span');
  name.textContent = label;
  term.append(name);

  const number = document.createElement('b');
  number.className = 'usage-pop-value';
  number.dataset.kind = key;
  number.textContent = token ? formatUsageNumber(value) : value;
  grid.append(term, number);
}

function buildContent(document, records, options) {
  const list = recordList(records);
  if (!list.length) return null;
  const summary = list.length === 1 ? list[0] : mergeUsages(list);
  const root = document.createElement('div');
  root.className = 'usage-pop-content';

  const head = document.createElement('div');
  head.className = 'usage-pop-head';
  const title = document.createElement('span');
  title.textContent = options.label || '本轮用量';
  head.append(title);

  const timing = options.timing || null;
  const duration = timing
    ? elapsedOf(timing, { status: options.status || '', now: options.now ?? Date.now() })
    : '';
  if (duration) {
    const time = document.createElement('span');
    time.className = 'usage-pop-time';
    time.textContent = duration;
    head.append(time);
  }
  root.append(head);

  if (!summary) {
    const note = document.createElement('div');
    note.className = 'usage-pop-note';
    note.textContent = '本轮记录缺少可汇总字段';
    root.append(note);
    return root;
  }

  const parts = tokenParts(summary);
  const total = totalTokens(summary);
  if (total !== null) {
    const hero = document.createElement('div');
    hero.className = 'usage-pop-hero';
    const number = document.createElement('b');
    number.className = 'usage-pop-total';
    number.dataset.kind = 'totalTokens';
    number.textContent = formatUsageNumber(total);
    const unit = document.createElement('span');
    unit.className = 'usage-pop-unit';
    unit.textContent = 'Token';
    hero.append(number, unit);
    root.append(hero);
  }

  appendTokenBar(root, parts, parts.reduce((sum, part) => sum + part.value, 0));

  const breakdown = document.createElement('div');
  breakdown.className = 'usage-pop-breakdown';
  for (const part of parts) {
    if (part.key === 'cacheWrite' && part.value === 0) continue;
    appendValueRow(breakdown, part.key, part.label, part.value, { swatch: true, token: true });
  }
  if (breakdown.childElementCount) root.append(breakdown);

  const reasoning = hasTokenValue(summary, 'reasoning') ? summary.reasoning : null;
  const cost = validCost(summary);
  if (reasoning !== null || cost !== null) {
    const extras = document.createElement('div');
    extras.className = 'usage-pop-extras';
    if (reasoning !== null) appendValueRow(extras, 'reasoning', '其中推理', reasoning, { token: true });
    if (cost !== null) appendValueRow(extras, 'cost', '预估成本', cost.toFixed(4));
    root.append(extras);
  }
  return root;
}

function close({ restoreFocus = false, immediate = false } = {}) {
  if (immediate) clearExit();
  if (!pop || !anchor) return;
  const previous = anchor;
  if (motion.canAnimate({ immediate })) {
    clearExit();
    // The persistent business node hides synchronously. Only its visual retires.
    const node = pop.cloneNode(true);
    node.removeAttribute('id');
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    node.style.pointerEvents = 'none';
    const frame = motion.sample();
    node.style.transform = frame.transform;
    if (frame.opacity[0]) node.firstElementChild.style.opacity = frame.opacity[0];
    node.style.transformOrigin = pop.style.transformOrigin;
    node.querySelectorAll('[id], [aria-describedby], [aria-labelledby]').forEach(item => {
      item.removeAttribute('id'); item.removeAttribute('aria-describedby'); item.removeAttribute('aria-labelledby');
    });
    pop.after(node);
    const exit = { node, motion: createSurfaceMotion(node), anchor: previous };
    exit.motion.setOrigin(previous, placement);
    retiring = exit;
    exit.motion.exit(() => { if (retiring === exit) { retiring = null; node.remove(); } });
  }
  motion?.cancel();
  pop.hidden = true;
  pop.replaceChildren();
  pop.style.maxHeight = '';
  previous?.setAttribute('aria-expanded', 'false');
  anchor = null;
  releaseListeners?.();
  releaseListeners = null;
  if (restoreFocus && previous?.isConnected) previous.focus({ preventScroll: true });
}

export function closeUsagePopover(options) {
  close(options);
}

export function usagePopoverVisible() {
  return Boolean(pop && !pop.hidden);
}

function ensurePop(document) {
  if (pop?.ownerDocument === document) return pop;
  pop?.remove();
  pop = document.createElement('div');
  pop.className = 'ui-usage-pop';
  pop.dataset.material = 'glass';
  pop.id = 'messageUsagePopover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '本轮用量');
  pop.hidden = true;
  document.body.append(pop);
  motion = createSurfaceMotion(pop);
  return pop;
}

function listen(document) {
  const outside = event => {
    if (!pop || pop.hidden) return;
    if (pop.contains(event.target)) return;
    if (anchor && (anchor === event.target || anchor.contains(event.target))) return;
    close();
  };
  const key = event => {
    if (!pop || pop.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    const hadFocus = pop.contains(event.target);
    close({ restoreFocus: hadFocus });
  };
  const focus = event => {
    if (!pop || pop.hidden) return;
    if (event.target === anchor || pop.contains(event.target)) return;
    close();
  };
  const view = document.defaultView;
  const stop = () => close({ immediate: true });
  const visibility = () => { if (document.hidden) stop(); };
  const scroll = event => {
    if (!pop || pop.hidden) return;
    if (pop.contains(event.target)) return;
    stop();
  };
  document.addEventListener('mousedown', outside);
  document.addEventListener('keydown', key, true);
  document.addEventListener('focusin', focus);
  document.addEventListener('visibilitychange', visibility);
  view?.addEventListener('resize', stop);
  view?.addEventListener('blur', stop);
  view?.addEventListener('scroll', scroll, true);
  releaseListeners = () => {
    document.removeEventListener('mousedown', outside);
    document.removeEventListener('keydown', key, true);
    document.removeEventListener('focusin', focus);
    document.removeEventListener('visibilitychange', visibility);
    view?.removeEventListener('resize', stop);
    view?.removeEventListener('blur', stop);
    view?.removeEventListener('scroll', scroll, true);
  };
}

function place() {
  if (!pop || !anchor) return;
  const view = pop.ownerDocument.defaultView;
  if (!view) return;
  const rect = anchor.getBoundingClientRect();
  const margin = 8;
  const gap = 6;
  const pane = pop.ownerDocument.getElementById('rightPane');
  const rightEdge = pane && !pane.hidden
    ? Math.max(40, Math.min(view.innerWidth, pane.getBoundingClientRect().left)) : view.innerWidth;
  pop.style.maxWidth = pane && !pane.hidden ? (rightEdge - 2 * margin) + 'px' : '';
  const composer = pop.ownerDocument.querySelector('#chatComposer, #composerBox, .composer');
  const composerRect = composer && composer.getClientRects().length ? composer.getBoundingClientRect() : null;
  const bottomLimit = composerRect && composerRect.top > rect.top
    ? composerRect.top - margin : view.innerHeight - margin;
  pop.style.maxHeight = Math.max(80, bottomLimit - margin) + 'px';
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const left = Math.max(margin, Math.min(rect.left, rightEdge - width - margin));
  let top = rect.top - height - gap;
  if (top < margin) top = rect.bottom + gap;
  if (top + height > bottomLimit) top = Math.max(margin, bottomLimit - height);
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
  placement = top + height / 2 < rect.top + rect.height / 2 ? 'above' : 'below';
  motion.setOrigin(anchor, placement);
}

/** Refresh an already-open popover without adding a row for each response. */
export function updateUsagePopover(target, records, options = {}) {
  if (!pop || pop.hidden || anchor !== target) return;
  if (!target.isConnected) {
    close({ immediate: true });
    return;
  }
  const content = buildContent(pop.ownerDocument, records, options);
  if (!content) return;
  // Keep the part carrying the staggered opacity track during data refresh.
  pop.firstElementChild.replaceChildren(...content.childNodes);
  pop.setAttribute('aria-label', options.label || '本轮用量');
  place();
}

/** Open (or toggle) the popover for an action-bar usage button. */
export function toggleUsagePopover(target, records, options = {}) {
  const document = target?.ownerDocument;
  if (!document) return;
  /* The trigger tooltip would duplicate the visible popover. */
  hideTooltip();
  if (anchor === target && pop && !pop.hidden) {
    close({ restoreFocus: true });
    return;
  }
  close({ immediate: anchor !== null });
  const fromFrame = retiring?.anchor === target ? retiring.motion.sample() : null;
  clearExit();
  const element = ensurePop(document);
  const content = buildContent(document, records, options);
  if (!content) return;
  element.replaceChildren(content);
  element.setAttribute('aria-label', options.label || '本轮用量');
  element.hidden = false;
  element.style.left = '-9999px';
  element.style.top = '-9999px';
  anchor = target;
  target.setAttribute('aria-expanded', 'true');
  place();
  listen(document);
  motion.enter({ anchor: target, placement, fromTransform: fromFrame?.transform, fromOpacity: fromFrame?.opacity });
}
