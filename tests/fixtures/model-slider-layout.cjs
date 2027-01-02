'use strict';

// Run in the real renderer of both the Chrome shell and the packaged app.
module.exports = '(' + function () {
  const menu = document.querySelector('#composerPopover');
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
  const level = ticks.find(n => n.getAttribute('aria-checked') === 'true')?.dataset.level;
  return {
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    language: document.documentElement.lang, fontSize: getComputedStyle(ticks[0]).fontSize,
    menuWidth: rect.width, railWidth: rr.width, labels, level,
    fits: body.children.length === 2 && section.previousElementSibling === body &&
      section.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 1 &&
      rect.left >= 0 && rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth &&
      hit === range && !range.disabled && menu.scrollWidth <= menu.clientWidth + 1 &&
      [section, rail, rail.querySelector('.model-thinking-thumb'), ...ticks,
        ...body.querySelectorAll('.pi-text, .model-native-access')].every(fits) &&
      ['默认', 'Default'].includes(labels[0]) && labels.slice(1).join() === 'low,medium,high,xhigh,max' &&
      ticks[Number(range.value)]?.dataset.level === level,
  };
} + ')()';
