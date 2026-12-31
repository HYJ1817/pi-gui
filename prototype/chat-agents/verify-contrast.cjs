'use strict';

// Run in Chromium. Resolve every CSS color (including OKLCH and color-mix)
// through its own sRGB canvas. Mask only the glyphs under test, leaving the
// real backdrop, glass filters, tint, hover and pressed layers in place.
function maskText(selectors) {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const targets = [];
  for (const selector of selectors) {
    const nodes = [...document.querySelectorAll(selector)];
    if (!nodes.length) return { error: 'Missing ' + selector };
    for (const [index, n] of nodes.entries()) {
      const placeholder = n.matches('input,textarea');
      if (placeholder && !n.matches(':placeholder-shown')) return { error: 'Hidden placeholder ' + selector };
      const style = getComputedStyle(n, placeholder ? '::placeholder' : null);
      const rect = n.getBoundingClientRect();
      let opacity = placeholder ? Number(style.opacity) : 1;
      for (let p = n; p; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity);
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = style.color;
      ctx.fillRect(0, 0, 1, 1);
      const rgba = [...ctx.getImageData(0, 0, 1, 1).data];
      const boxes = [];
      if (placeholder) {
        const host = getComputedStyle(n);
        ctx.font = style.font;
        const left = rect.left + parseFloat(host.paddingLeft) + parseFloat(host.borderLeftWidth);
        const top = n.matches('input') ? rect.top + (rect.height - parseFloat(style.fontSize)) / 2
          : rect.top + parseFloat(host.paddingTop) + parseFloat(host.borderTopWidth);
        boxes.push({ left, top, right: Math.min(rect.right - 4, left + ctx.measureText(n.placeholder).width),
          bottom: top + parseFloat(style.fontSize) });
      } else {
        for (const text of n.childNodes) {
          if (text.nodeType !== Node.TEXT_NODE || !text.textContent.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          boxes.push(...[...range.getClientRects()].map(r => r.toJSON()));
        }
      }
      if (!boxes.length || boxes.some(r => r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight ||
        !n.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)))) {
        return { error: 'Clipped or occluded ' + selector + ' #' + index, boxes };
      }
      targets.push({ selector, index, placeholder, color: style.color, rgba, opacity, boxes });
    }
  }
  const mask = document.createElement('style');
  mask.id = 'measurement-mask';
  mask.textContent = selectors.flatMap(sel => [sel, sel + '::placeholder']).join(',') +
    '{-webkit-text-fill-color:transparent !important;caret-color:transparent !important;text-shadow:none !important}';
  document.head.append(mask);
  return { targets };
}

async function samplePixels(png, targets) {
  const img = new Image();
  img.src = 'data:image/png;base64,' + png;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.width; canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, img.width, img.height).data;
  const scale = img.width / innerWidth;
  return targets.map(({ boxes }) => {
    const colors = new Set();
    for (const r of boxes) {
      for (let y = Math.ceil(r.top * scale); y < Math.floor(r.bottom * scale); y++) {
        for (let x = Math.ceil(r.left * scale); x < Math.floor(r.right * scale); x++) {
          const i = (y * img.width + x) * 4;
          colors.add(data[i] * 65536 + data[i + 1] * 256 + data[i + 2]);
        }
      }
    }
    return [...colors].map(v => [v >> 16, (v >> 8) & 255, v & 255]);
  });
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(channel => {
    const x = channel / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function worstContrast({ rgba, opacity }, colors) {
  const alpha = rgba[3] / 255 * opacity;
  let worst = { ratio: Infinity };
  for (const background of colors) {
    const foreground = background.map((c, i) => Math.round(c + (rgba[i] - c) * alpha));
    const a = luminance(background), b = luminance(foreground);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < worst.ratio) worst = { foreground, background, ratio };
  }
  return worst;
}

async function contrast({ cdp, evaluate, settle, expect, results }, state, ...selectors) {
  await settle();
  const theme = await evaluate('document.documentElement.dataset.theme');
  const { targets, error, boxes } = await evaluate('(' + maskText + ')(' + JSON.stringify(selectors) + ')');
  if (error) throw Error(state + ' ' + error + ' ' + JSON.stringify(boxes));
  let pixels;
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    pixels = await evaluate('(' + samplePixels + ')(' + JSON.stringify(data) + ',' + JSON.stringify(targets) + ')');
  } finally {
    await evaluate('document.querySelector("#measurement-mask")?.remove()');
  }
  for (const [i, target] of targets.entries()) {
    const measured = worstContrast(target, pixels[i]);
    results.contrast.push({ theme, state, ...target, backgrounds: pixels[i].length, ...measured });
    expect(pixels[i].length > 0 && measured.ratio >= 4.5,
      [theme, state, target.selector, target.index, 'AA', measured.ratio.toFixed(3)].join(' '));
  }
}

module.exports = { contrast };
