/* 会话正文思考状态浮字动画：直接参考 UI Moments `rising-words` (Floating Text) 实现。
 *
 * 参数映射（guanmo-ai/ui-moments @ a82d4693, gallery/loaders/motifs.mjs）：
 *   - 周期 --tf-period: 1.8s
 *   - 曲线: cubic-bezier(.3, .7, .3, 1)
 *   - 逐字错峰延迟: calc(var(--tf-period) * var(--tf-index) * .07)
 *   - 关键帧: 0%/50%/100% translateY(0) opacity .4 → 20% translateY(-22%) opacity 1 → 32% translateY(4%) opacity .85
 *
 * 纯状态投影：不持有计时器，不控制 Runtime 生命周期，只消费调用方传入的真实思考状态。 */

import { preserveTextSelection } from './ui/text-selection.js';

const textMounts = new WeakMap();
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function updateThinkingFloatText(element, value, active = false) {
  const text = String(value ?? '');
  const enabled = active === true;
  let mount = textMounts.get(element);
  if (!mount && !enabled) {
    if (element.textContent !== text) preserveTextSelection(element, () => { element.textContent = text; });
    element.dataset.tfActive = 'false';
    return;
  }
  if (!mount) {
    mount = { text: null, nodes: [] };
    textMounts.set(element, mount);
    element.classList.add('thinking-float-text');
  }
  if (mount.text !== text || mount.nodes.some(node => node.parentNode !== element)) {
    const glyphs = graphemes ? [...graphemes.segment(text)].map(part => part.segment) : Array.from(text);
    preserveTextSelection(element, () => {
      let prefix = 0;
      while (prefix < glyphs.length && prefix < mount.nodes.length && mount.nodes[prefix].textContent === glyphs[prefix]
        && mount.nodes[prefix].parentNode === element) prefix++;
      let suffix = 0;
      while (suffix < glyphs.length - prefix && suffix < mount.nodes.length - prefix
        && mount.nodes[mount.nodes.length - 1 - suffix].textContent === glyphs[glyphs.length - 1 - suffix]
        && mount.nodes[mount.nodes.length - 1 - suffix].parentNode === element) suffix++;
      const retained = mount.nodes.slice(0, prefix);
      const tail = suffix ? mount.nodes.slice(-suffix) : [];
      for (const node of mount.nodes.slice(prefix, mount.nodes.length - suffix)) node.remove();
      if (!mount.nodes.length) element.replaceChildren();
      for (let index = prefix; index < glyphs.length - suffix; index++) {
        const glyph = element.ownerDocument.createElement('span');
        glyph.className = 'thinking-float-ch';
        glyph.style.setProperty('--tf-index', String(index));
        glyph.textContent = glyphs[index];
        element.insertBefore(glyph, tail[0] || null);
        retained.push(glyph);
      }
      for (const node of tail) {
        node.style.setProperty('--tf-index', String(retained.length));
        retained.push(node);
      }
      mount.nodes = retained;
      mount.text = text;
    });
  }
  element.dataset.tfActive = String(enabled);
}

export function setThinkingFloatPaused(container, paused) {
  if (container) container.dataset.tfPaused = String(paused === true);
}
