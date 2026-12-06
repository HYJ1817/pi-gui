/* 会话正文思考状态浮字动画：直接参考 UI Moments `rising-words` (Floating Text) 实现。
 *
 * 参数映射（guanmo-ai/ui-moments @ a82d4693, gallery/loaders/motifs.mjs）：
 *   - 周期 --tf-period: 1.8s
 *   - 曲线: cubic-bezier(.3, .7, .3, 1)
 *   - 逐字错峰延迟: calc(var(--tf-period) * var(--tf-index) * .07)
 *   - 关键帧: 0%/50%/100% translateY(0) opacity .4 → 20% translateY(-22%) opacity 1 → 32% translateY(4%) opacity .85
 *
 * 纯状态投影：不持有计时器，不控制 Runtime 生命周期，只消费调用方传入的真实思考状态。 */

export function thinkingFloatLabel(doc = typeof document !== 'undefined' ? document : null) {
  const lang = String(doc?.documentElement?.lang || '').trim().toLowerCase();
  return lang.startsWith('en') ? 'Thinking' : '思考中';
}

export function createThinkingFloat(doc = document) {
  const element = doc.createElement('div');
  element.className = 'thinking-float';
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.dataset.active = 'false';
  element.hidden = true;

  const sr = doc.createElement('span');
  sr.className = 'thinking-float-sr';

  const wave = doc.createElement('span');
  wave.className = 'thinking-float-wave';
  wave.setAttribute('aria-hidden', 'true');

  element.append(sr, wave);

  let renderedLabel = '';
  let active = false;

  function renderLabel(nextLabel) {
    if (nextLabel === renderedLabel) return;
    renderedLabel = nextLabel;
    sr.textContent = nextLabel;
    wave.replaceChildren();
    let index = 0;
    for (const glyph of Array.from(nextLabel)) {
      const ch = doc.createElement('span');
      ch.className = 'thinking-float-ch';
      ch.style.setProperty('--tf-index', String(index++));
      ch.textContent = glyph;
      wave.appendChild(ch);
    }
  }

  renderLabel(thinkingFloatLabel(doc));

  return {
    element,
    get active() { return active; },
    updateLabel(customLabel = null) {
      renderLabel(typeof customLabel === 'string' && customLabel ? customLabel : thinkingFloatLabel(doc));
    },
    setActive(next) {
      const flag = next === true;
      if (flag) renderLabel(thinkingFloatLabel(doc));
      if (flag === active && element.hidden === !flag) return;
      active = flag;
      element.dataset.active = String(flag);
      element.hidden = !flag;
    },
    dispose() {
      active = false;
      element.dataset.active = 'false';
      element.hidden = true;
      element.remove();
    },
  };
}
