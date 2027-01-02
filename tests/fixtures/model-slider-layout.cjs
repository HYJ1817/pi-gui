'use strict';

// Run in the real renderer of both the Chrome shell and the packaged app.
module.exports = '(' + function () {
  const menu = document.querySelector('#composerPopover');
  const driver = menu.querySelector('.ui3-model-item[aria-checked=true]')?.dataset.agent;
  const body = menu.querySelector('.model-menu-body');
  const section = menu.querySelector('.model-thinking:not([hidden])');
  const rail = section.querySelector('.model-thinking-rail');
  const range = rail.querySelector('.model-thinking-range');
  const ticks = [...section.querySelectorAll('.model-thinking-tick')];
  const rect = menu.getBoundingClientRect();
  const fits = n => {
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= rect.left - 1 && r.right <= rect.right + 1 &&
      r.top >= rect.top - 1 && r.bottom <= rect.bottom + 1 && n.scrollWidth <= n.clientWidth + 1;
  };
  const rr = range.getBoundingClientRect();
  const hit = document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2);
  const labels = ticks.map(n => n.textContent);
  const names = ticks.map(n => n.getAttribute('aria-label') || n.textContent);
  // Chromium can paint an ellipsis inside button padding while scrollWidth
  // still equals clientWidth. Compare actual glyph layout to the content box.
  const clipped = ticks.filter(tick => {
    const style = getComputedStyle(tick);
    const room = tick.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
    const text = document.createElement('span');
    text.style.cssText = 'position:absolute;visibility:hidden;width:max-content;white-space:nowrap;font:inherit';
    text.textContent = tick.textContent;
    tick.append(text);
    const width = text.getBoundingClientRect().width;
    text.remove();
    return width > room;
  }).map(tick => tick.dataset.level);
  const level = ticks.find(n => n.getAttribute('aria-checked') === 'true')?.dataset.level;
  // A real Claude picker can span several pages. Measure every model in
  // its own scrollport and restore the selection's original scroll offset.
  const list = body.querySelector('.model-pane-list');
  const top = list.scrollTop;
  const bounds = list.getBoundingClientRect();
  const outside = [...body.querySelectorAll('.pi-text, .model-native-access')].filter(node => {
    if (!list.contains(node)) return !fits(node);
    node.scrollIntoView({ block: 'nearest', container: 'nearest', behavior: 'instant' });
    const box = node.getBoundingClientRect();
    return !fits(node) || box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1;
  }).length;
  list.scrollTop = top;
  return {
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    language: document.documentElement.lang, fontSize: getComputedStyle(ticks[0]).fontSize,
    menuWidth: rect.width, railWidth: rr.width, labels, level, clipped, outside,
    fits: !clipped.length && body.children.length === 2 && section.previousElementSibling === body &&
      section.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 1 &&
      rect.left >= 0 && rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth &&
      hit === range && !range.disabled && menu.scrollWidth <= menu.clientWidth + 1 &&
      !outside && list.scrollTop === top && [section, rail, rail.querySelector('.model-thinking-thumb'), ...ticks].every(fits) &&
      ['默认', 'Default'].includes(labels[0]) && (driver === 'codex'
        ? names.slice(1).join() === 'low,medium,high,xhigh,max,ultra,persistent'
        : labels.slice(1).join() === 'low,medium,high,xhigh,max') &&
      ticks[Number(range.value)]?.dataset.level === level,
  };
} + ')()';
