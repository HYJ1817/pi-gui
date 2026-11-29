/* Executed inside real Chromium. Reads computed CSS/geometry only; never paints
 * business state, inserts style rules, or returns DOM/raw provider payloads. */
'use strict';
function measureLayout(selector) {
  const root = document.querySelector(selector);
  if (!root) return { found: false };
  const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const colorCache = new Map();
  // Chromium may serialize token colors as oklab()/color(), not rgb(). Let its
  // own CSS color implementation convert into sRGB on a detached 1px canvas;
  // no page node, stylesheet or business state is changed by measurement.
  const colorContext = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  function rgba(value) {
    if (colorCache.has(value)) return colorCache.get(value);
    const match = /^rgba?\(([^)]+)\)$/u.exec(value);
    let result = null;
    if (match) {
      const values = match[1].split(/[\s,/]+/u).map(Number);
      result = [values[0], values[1], values[2], values[3] ?? 1];
    } else if (CSS.supports('color', value) && colorContext) {
      colorContext.clearRect(0, 0, 1, 1); colorContext.fillStyle = value; colorContext.fillRect(0, 0, 1, 1);
      const values = [...colorContext.getImageData(0, 0, 1, 1).data];
      result = [values[0], values[1], values[2], values[3] / 255];
    }
    colorCache.set(value, result); return result;
  }
  const blend = (top, bottom) => top.slice(0, 3).map((value, index) => value * top[3] + bottom[index] * (1 - top[3]));
  function background(node) {
    const chain = [];
    for (let current = node; current; current = current.parentElement) chain.unshift(current);
    let color = [255, 255, 255];
    for (const current of chain) {
      const next = rgba(getComputedStyle(current).backgroundColor);
      if (next) color = blend(next, color);
    }
    return color;
  }
  function luminance(color) {
    const linear = color.map(value => { value /= 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  const contrast = (a, b) => { const l = [luminance(a), luminance(b)].sort((x, y) => y - x); return (l[0] + 0.05) / (l[1] + 0.05); };
  const samples = [];
  for (const node of [root, ...root.querySelectorAll('*')]) {
    const css = getComputedStyle(node), r = node.getBoundingClientRect();
    if (!r.width || !r.height || css.visibility !== 'visible' || css.display === 'none') continue;
    const directText = [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
    const field = /^(INPUT|SELECT|TEXTAREA)$/u.test(node.tagName);
    if (!directText && !field) continue;
    const placeholder = field && !node.value && node.hasAttribute('placeholder');
    const textCss = placeholder ? getComputedStyle(node, '::placeholder') : css;
    const fg = rgba(textCss.color), bg = background(node);
    const disabled = Boolean(node.matches(':disabled') || node.closest('[aria-disabled="true"]'));
    let opacity = placeholder ? Number(textCss.opacity) : 1, complexBackground = false;
    for (let current = node; current; current = current.parentElement) {
      const layer = getComputedStyle(current);
      opacity *= Number(layer.opacity);
      complexBackground ||= layer.backgroundImage !== 'none' || layer.filter !== 'none' || layer.mixBlendMode !== 'normal';
    }
    const fontSize = parseFloat(textCss.fontSize), fontWeight = Number(textCss.fontWeight) || 400;
    const minimum = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5;
    samples.push({ tag: node.tagName, classes: [...node.classList], role: node.getAttribute('role'),
      kind: placeholder ? 'placeholder' : field ? 'field' : 'text',
      fontSize, fontWeight, color: textCss.color, background: bg, opacity, disabled,
      contrast: fg ? Math.round(contrast(blend(fg, bg), bg) * 1000) / 1000 : null,
      contrastQualified: Boolean(fg) && opacity === 1 && !complexBackground,
      qualificationLimit: !fg ? 'unsupported-computed-color' : complexBackground ? 'image-filter-or-blend' : opacity !== 1 ? 'group-or-placeholder-opacity' : null,
      minimum, rect: rect(node), horizontalOverflow: node.scrollWidth > node.clientWidth + 1,
      lineHeight: css.lineHeight, radius: css.borderRadius, gap: css.gap,
      padding: [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft],
      whiteSpace: css.whiteSpace, textOverflow: css.textOverflow,
      outline: { style: css.outlineStyle, width: css.outlineWidth, color: css.outlineColor, offset: css.outlineOffset } });
  }
  const sheets = [];
  function sheetNames(sheet) {
    if (sheet.href) sheets.push(new URL(sheet.href).pathname);
    try { for (const rule of sheet.cssRules) if (rule.styleSheet) sheetNames(rule.styleSheet); } catch {}
  }
  for (const sheet of document.styleSheets) sheetNames(sheet);
  const active = document.activeElement;
  return { found: true, viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, visualScale: visualViewport?.scale ?? 1 },
    theme: document.documentElement.dataset.theme,
    fontScale: Number(getComputedStyle(document.documentElement).getPropertyValue('--font-scale')),
    rect: rect(root),
    documentHorizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    rootHorizontalOverflow: root.scrollWidth > root.clientWidth + 1,
    active: active ? { tag: active.tagName, id: active.id, classes: [...active.classList], inRoot: root.contains(active),
      focusVisible: active.matches(':focus-visible'), outline: getComputedStyle(active).outlineStyle } : null,
    stylesheets: [...new Set(sheets)], samples };
}
module.exports = { measureLayout };
