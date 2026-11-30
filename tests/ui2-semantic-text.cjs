/* ui2-visual 专用：真实 Chromium 负责把 rgb / oklch / color-mix 转成 sRGB。
 * Token 绑定只验证角色路由；独立的字号、灰度层级、中性色与 AA 下限防止同源假绿。
 * 不复制当前调色板 RGB，也不把 primary 与 secondary 必须异色当成全主题契约。 */
function readTextRoles(selectors) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    if (!CSS.supports('color', color)) throw new Error('invalid color: ' + color);
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const over = (foreground, background) => foreground.slice(0, 3)
    .map((v, i) => v * foreground[3] / 255 + background[i] * (1 - foreground[3] / 255))
    .concat(255);
  const luminance = (color) => color.slice(0, 3).map(v => v / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const roles = {};
  for (const [role, [selector, token]] of Object.entries(selectors)) {
    const element = document.querySelector(selector);
    if (!element) throw new Error('missing text role: ' + role + ' (' + selector + ')');
    const style = getComputedStyle(element);
    if (!style.getPropertyValue(token).trim()) throw new Error('missing token: ' + token);
    const layers = [];
    let opaque = false;
    for (let node = element; node; node = node.parentElement) {
      const ancestorStyle = getComputedStyle(node);
      if (Number(ancestorStyle.opacity) !== 1) throw new Error('unexpected text fixture opacity');
      if (opaque) continue; // 实色探针遮住了更外层的 stage 纹理。
      if (ancestorStyle.backgroundImage !== 'none') throw new Error('unexpected visible background image');
      const layer = rgba(ancestorStyle.backgroundColor);
      layers.unshift(layer);
      opaque = layer[3] === 255;
    }
    if (!opaque) throw new Error('text fixture needs an opaque backdrop');
    // 从最近的实色底逐层合成透明层，不能拿透明色本身算对比度。
    const background = layers.reduce((bg, layer) => over(layer, bg), [255, 255, 255, 255]);
    const reference = document.createElement('span');
    reference.style.color = `var(${token})`;
    element.parentElement.appendChild(reference);
    const tokenColor = rgba(getComputedStyle(reference).color);
    reference.remove();
    const color = rgba(style.color);
    const textLuminance = luminance(over(color, background));
    const backgroundLuminance = luminance(background);
    roles[role] = {
      color, tokenColor, background, tokenMatches: color.every((v, i) => v === tokenColor[i]),
      contrast: (Math.max(textLuminance, backgroundLuminance) + 0.05)
        / (Math.min(textLuminance, backgroundLuminance) + 0.05),
      fontSize: parseFloat(style.fontSize), fontWeight: Number(style.fontWeight),
      transitionDurations: style.transitionDuration.split(',').map(parseFloat),
    };
  }
  return roles;
}

const textRolesExpression = selectors => `(${readTextRoles.toString()})(${JSON.stringify(selectors)})`;
// zinc 的中性灰可有少量色温；真正状态 hue 均远大于 12/255 通道差。
const isNeutral = color => color[3] === 255 && Math.max(...color.slice(0, 3)) - Math.min(...color.slice(0, 3)) <= 12;
function textHierarchy(roles, theme) {
  if (theme !== 'dark' && theme !== 'light') throw new Error('unknown text hierarchy theme');
  const { primary, summary, muted } = roles;
  return {
    sizes: [primary.fontSize, summary.fontSize, muted.fontSize],
    // 只有暗色 neutral-100 同色是例外；浅色 zinc-900/800 必须保留色阶。
    sizeOrder: primary.fontSize > summary.fontSize && summary.fontSize > muted.fontSize,
    contrastOrder: (theme === 'dark' ? primary.contrast >= summary.contrast : primary.contrast > summary.contrast)
      && summary.contrast > muted.contrast,
    neutralInks: [primary, summary, muted].every(role => isNeutral(role.color)),
  };
}
function unknownIsNeutral(roles) {
  const { unknown, running, done, error, warning } = roles;
  return isNeutral(unknown.color) && [running.color, done.color, error.color, warning.tokenColor]
    .every(color => unknown.color.some((v, i) => v !== color[i]));
}

module.exports = { textRolesExpression, textHierarchy, unknownIsNeutral };
