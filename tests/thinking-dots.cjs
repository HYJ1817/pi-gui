/* 四点折叠 / 三点轨道执行指示：结构、CSS 时间轴、相位切换与两处接入。
 *
 * jsdom 不做布局，也不运行动画，所以这里做三类事：
 *   1. 对 CSS 源做契约断言（方阵 1.25s、三点 2s、过渡 0.75s、独立 keyframes、
 *      过渡两端与相位 0% 对齐、固定尺寸、reduced-motion、深浅色）；
 *   2. 对相位控制器做单元断言（等循环边界、过渡结束落相位、边界前取消）；
 *   3. 对真实模块（messages.js / runtime-conversation.js）跑 DOM 断言，
 *      确认形态按自己的节奏自动交替、工具起停不覆盖它，切换会话不串相位。
 * 像素级还原另由真实浏览器截图核对，不在这个套件里假装能测。 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const css = fs.readFileSync(path.join(PUB, 'thinking-dots.css'), 'utf8');

function keyframeBlock(name) {
  const start = css.indexOf('@keyframes ' + name);
  assert.ok(start >= 0, '缺少 @keyframes ' + name);
  const open = css.indexOf('{', start);
  let depth = 0, end = open;
  for (; end < css.length; end++) {
    if (css[end] === '{') depth++;
    else if (css[end] === '}') { depth--; if (depth === 0) break; }
  }
  return css.slice(open, end + 1);
}

/* 取某个百分比停靠点后面的声明块（一个选择器可能写多个百分比）。 */
function declAt(block, pct) {
  const re = /([\d.]+%(?:\s*,\s*[\d.]+%)*)\s*\{([^}]*)\}/g;
  let match;
  while ((match = re.exec(block))) {
    const stops = match[1].split(',').map(s => parseFloat(s));
    if (stops.includes(pct)) return match[2].replace(/\s+/g, ' ').trim();
  }
  return '';
}
/* 端点对齐只比位移：方阵 keyframes 不写 scale（默认 1），过渡会显式写
 * scale(1)，两者在画面上等价，不该因为字符串不同就判失败。 */
function transformOf(decl) {
  const match = decl.match(/transform:\s*([^;]+)/);
  return match ? match[1].replace(/\s*scale\([^)]*\)/g, '').replace(/\s+/g, ' ').trim() : '';
}

(async () => {
  let checks = 0;
  const ok = (label, value, detail = '') => {
    assert.ok(value, label + (detail ? ': ' + detail : ''));
    checks++;
    console.log('  ok  ' + label);
  };

  /* ---------- 1. CSS 契约：录屏测量出的两条时间轴 + 过渡 ---------- */
  console.log('thinking-dots CSS');
  ok('方阵 1.25s、三点 2s、过渡 0.75s，均线性',
    /animation-duration:\s*1\.25s/.test(css)
    && /\[data-phase="triangle"\]\s*>\s*span\s*\{[^}]*animation-duration:\s*2s/.test(css)
    && /\[data-transition\]\s*>\s*span\s*\{[^}]*animation-duration:\s*0\.75s[^}]*animation-iteration-count:\s*1[^}]*animation-fill-mode:\s*both/.test(css)
    && /animation-timing-function:\s*linear/.test(css));

  const squareNames = ['thinking-dots-a', 'thinking-dots-b', 'thinking-dots-c', 'thinking-dots-d'];
  for (const [i, name] of squareNames.entries()) {
    ok(`方阵第 ${i + 1} 个点使用独立时间线 ${name}`,
      new RegExp(`nth-child\\(${i + 1}\\)\\s*\\{[^}]*animation-name:\\s*${name}`).test(css));
    const block = keyframeBlock(name);
    ok(`${name} 有显式 0% / 100%（缺一端会被插值回基础位置）`, /(^|[{\s])0%/.test(block) && /100%/.test(block));
    const decls = block.match(/[\d.]+%(?:\s*,\s*[\d.]+%)*\s*\{[^}]*\}/g) || [];
    ok(`${name} 只改 transform（不触发回流、不缩放）`,
      decls.length >= 7 && decls.every(d => /transform:/.test(d) && !/\b(width|height|opacity|left|top|margin|padding)\s*:/.test(d) && !/\bscale\(/.test(d)));
  }

  const triNames = ['thinking-dots-tri-1', 'thinking-dots-tri-2', 'thinking-dots-tri-3', 'thinking-dots-tri-4'];
  for (const [i, name] of triNames.entries()) {
    ok(`三点第 ${i + 1} 个点使用独立时间线 ${name}`,
      new RegExp(`\\[data-phase="triangle"\\]\\s*>\\s*span:nth-child\\(${i + 1}\\)\\s*\\{[^}]*animation-name:\\s*${name}`).test(css));
  }
  for (let i = 1; i <= 3; i++) {
    const block = keyframeBlock(`thinking-dots-tri-${i}`);
    const decls = block.match(/[\d.]+%(?:\s*,\s*[\d.]+%)*\s*\{[^}]*\}/g) || [];
    ok(`三点时间线 ${i} 的 0% 与 100% 完全一致（循环无缝）`,
      declAt(block, 0) === declAt(block, 100) && declAt(block, 0) !== '');
    ok(`三点时间线 ${i} 有 13 个采样点，只用 transform / opacity`,
      decls.length === 13 && decls.every(d => /transform:/.test(d) && /opacity:/.test(d)
        && !/\b(width|height|left|top|margin|padding)\s*:/.test(d)));
  }
  const tri4 = keyframeBlock('thinking-dots-tri-4');
  ok('三点相位里第四点停在中心且完全透明',
    /translate\(calc\(var\(--td-step\) \* -0\.5\), calc\(var\(--td-step\) \* -0\.5\)\)/.test(tri4) && /opacity:\s*0;/.test(tri4));
  ok('静态兜底同样隐藏第四点',
    /\[data-phase="triangle"\]\s*>\s*span:nth-child\(4\)\s*\{\s*opacity:\s*0/.test(css));

  for (let i = 1; i <= 4; i++) {
    const tri = keyframeBlock(`thinking-dots-tri-${i}`);
    const square = keyframeBlock(squareNames[i - 1]);
    const toSquare = keyframeBlock(`thinking-dots-to-square-${i}`);
    const toTriangle = keyframeBlock(`thinking-dots-to-triangle-${i}`);
    ok(`过渡 ${i}：三点 -> 方阵，两端都接在相位的 0% 上`,
      transformOf(declAt(toSquare, 0)) === transformOf(declAt(tri, 0))
      && transformOf(declAt(toSquare, 100)) === transformOf(declAt(square, 0)));
    ok(`过渡 ${i}：方阵 -> 三点，两端都接在相位的 0% 上`,
      transformOf(declAt(toTriangle, 0)) === transformOf(declAt(square, 0))
      && transformOf(declAt(toTriangle, 100)) === transformOf(declAt(tri, 0)));
  }
  const morph = keyframeBlock('thinking-dots-to-square-1');
  ok('过渡按「收拢 - 停顿 - 绽开」三段采样',
    (morph.match(/[\d.]+%/g) || []).length === 7 && /55%/.test(morph) && /68%/.test(morph));
  ok('过渡规则写在相位规则之后（同特异性时后者生效）',
    css.indexOf('.thinking-dots[data-transition]') > css.indexOf('.thinking-dots[data-phase="triangle"]'));
  ok('关键帧百分比没有 %% 或缺失 % 的畸形写法',
    !/%%/.test(css) && !/^\s*[\d.]+\s*\{/m.test(css));

  ok('容器固定尺寸（step + dot），不随动画变化',
    /width:\s*calc\(var\(--td-step\)\s*\+\s*var\(--td-dot\)\)/.test(css)
    && /height:\s*calc\(var\(--td-step\)\s*\+\s*var\(--td-dot\)\)/.test(css));
  ok('深色用 Claude 珊瑚色，浅色主题压深一档',
    /--td-color:\s*#d97757/.test(css) && /:root\[data-theme="light"\]\s+\.thinking-dots\s*\{[^}]*--td-color:\s*#c15f3c/.test(css));
  ok('prefers-reduced-motion 下不播放动画（按当前形态静态显示）',
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.thinking-dots\s*>\s*span\s*\{\s*animation:\s*none\s*!important/.test(css));
  ok('工具执行时只收文案、保留动画',
    /\.working\.is-tool-active\s+\.working-label\s*\{\s*display:\s*none/.test(css));
  ok('点组在并行会话状态行内垂直对齐',
    /\.rtc-head\s*>\s*\.rtc-state\s+\.thinking-dots\s*\{[^}]*margin-right:\s*7px/.test(css));

  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  ok('index.html 在 styles.css 之后加载组件样式',
    html.indexOf('href="/thinking-dots.css"') > html.indexOf('href="/styles.css"'));

  /* ---------- 2. 组件结构与相位控制器 ---------- */
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, d = w.document;
  let view;
  try {
  global.window = w; global.document = d; global.localStorage = w.localStorage;
  global.HTMLElement = w.HTMLElement; global.Event = w.Event;
  global.requestAnimationFrame = cb => setTimeout(cb, 0);
  global.cancelAnimationFrame = id => clearTimeout(id);
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const fetchStub = async (url, opts = {}) => ({ status: 200, json: async () => {
    const u = String(url);
    if (!opts.body) return u.includes('conversationId=')
      ? { ok: true, sessionId: 's-D', locator: { conversationId: 'D', nativeSessionId: 's-D', projectId: 'project', workspaceId: 'ws-D', workspaceEpoch: 'epoch' },
        messages: [{ role: 'user', text: '历史问题' }, { role: 'assistant', text: '历史回答' }], truncated: false }
      : { ok: true, backendInstance: 'backend', items: [] };
    return { ok: true };
  } });
  w.fetch = fetchStub;
  global.fetch = fetchStub;

  console.log('thinking-dots 结构、相位控制器与聊天流接入');
  const { thinkingDots, THINKING_DOT_COUNT, setThinkingDotsPhase, startThinkingDotsCycle, stopThinkingDotsCycle } =
    await import(pathToFileURL(path.join(PUB, 'thinking-dots.js')).href);
  const dots = thinkingDots();
  ok('四个点、纯装饰、无文本', THINKING_DOT_COUNT === 4 && dots.classList.contains('thinking-dots')
    && dots.getAttribute('aria-hidden') === 'true' && dots.children.length === 4 && dots.textContent === '');
  ok('默认方阵，可按当前状态指定出生形态',
    dots.dataset.phase === 'square' && thinkingDots('', 'triangle').dataset.phase === 'triangle');
  ok('可附加调用方类名', thinkingDots('extra').classList.contains('thinking-dots') && thinkingDots('extra').classList.contains('extra'));

  /* jsdom 没有 Web Animations：没有动画可等，必须直接落相位。 */
  const plain = thinkingDots();
  d.body.appendChild(plain);
  setThinkingDotsPhase(plain, 'triangle');
  ok('没有可等动画时直接落相位（jsdom / reduced-motion / 隐藏节点）',
    plain.dataset.phase === 'triangle' && !plain.dataset.transition);

  /* 有动画时：等 animationiteration -> 过渡 -> animationend 落相位。 */
  const phaseNode = thinkingDots();
  d.body.appendChild(phaseNode);
  const firstDot = phaseNode.firstElementChild;
  Object.defineProperty(firstDot, 'getAnimations', { configurable: true, value: () => [{}] });
  const fire = type => firstDot.dispatchEvent(new w.Event(type));
  setThinkingDotsPhase(phaseNode, 'triangle');
  ok('有动画时先等循环边界，不硬切', phaseNode.dataset.phase === 'square' && !phaseNode.dataset.transition);
  fire('animationiteration');
  ok('边界到时进入 to-triangle 过渡', phaseNode.dataset.phase === 'triangle' && phaseNode.dataset.transition === 'to-triangle');
  fire('animationend');
  ok('过渡结束落回无限动画，过渡标记移除', phaseNode.dataset.phase === 'triangle' && !phaseNode.dataset.transition);

  setThinkingDotsPhase(phaseNode, 'square');
  setThinkingDotsPhase(phaseNode, 'triangle');
  fire('animationiteration');
  ok('边界前状态变回去：这次切换作废，不闪', phaseNode.dataset.phase === 'triangle' && !phaseNode.dataset.transition);

  setThinkingDotsPhase(phaseNode, 'square');
  fire('animationiteration');
  ok('反向过渡从方阵 0% 起步', phaseNode.dataset.phase === 'square' && phaseNode.dataset.transition === 'to-square');
  setThinkingDotsPhase(phaseNode, 'triangle');
  fire('animationend');
  ok('过渡中状态反转：从当前姿态直接往回走，不等整圈',
    phaseNode.dataset.phase === 'triangle' && phaseNode.dataset.transition === 'to-triangle');
  fire('animationend');
  ok('第二次过渡结束', phaseNode.dataset.phase === 'triangle' && !phaseNode.dataset.transition);

  setThinkingDotsPhase(phaseNode, 'square', { immediate: true });
  ok('immediate 跳过等待（切换会话/刚显示时用）', phaseNode.dataset.phase === 'square' && !phaseNode.dataset.transition);

  /* jsdom 不会自己跑 CSS 动画，但计时器会跑。这里不再用真实 sleep 与控制器的
   * setTimeout 赛跑：段边界与检查点分属两条独立计时链，名义余量只有 20ms，
   * Windows 定时器合并与负载漂移足以吃掉它（P5 合并 main 的 CI 就这样假红过
   * 一次，本地复现约 1/3 概率）。改为接管 Node 全局计时器（jsdom 的 window
   * 计时器不受影响），用虚拟时钟手动推进：控制器与断言共用同一把尺子，
   * 段边界不再依赖真实墙钟。 */
  console.log('thinking-dots 自动交替');
  const cycleNode = thinkingDots('', 'square');
  d.body.appendChild(cycleNode);
  const shortCycle = [
    { phase: 'triangle', hold: 100 },
    { phase: 'square', hold: 100 },
    { phase: 'triangle', hold: 100 },
  ];
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let fakeNow = 0;
  let nextTimerId = 1;
  const fakeTimers = new Map(); // id -> { at, fn }
  globalThis.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    fakeTimers.set(id, { at: fakeNow + (ms || 0), fn });
    return id;
  };
  globalThis.clearTimeout = id => { fakeTimers.delete(id); };
  const advance = ms => {
    fakeNow += ms;
    for (;;) {
      const due = [...fakeTimers.entries()].filter(([, t]) => t.at <= fakeNow)
        .sort((a, b) => a[1].at - b[1].at);
      if (!due.length) break;
      for (const [id, t] of due) { fakeTimers.delete(id); t.fn(); }
    }
  };
  try {
    /* 虚拟时钟 0ms：开场三点 [0,100)，100ms 切方阵 [100,200)，200ms 切回三点。 */
    startThinkingDotsCycle(cycleNode, { immediate: true, cycle: shortCycle });
    ok('自动交替从开场三点开始', cycleNode.dataset.phase === 'triangle');
    advance(40);
    ok('第一段内保持三点', cycleNode.dataset.phase === 'triangle');
    advance(60);
    ok('过一段后自己切到四点方阵', cycleNode.dataset.phase === 'square');
    /* 100ms 处重复 start（不带 restart）：此刻在方阵段而开场是三点，
     * 若实现重置进度会把开场形态直接落回去 —— 同步即可判别，无需计时。 */
    startThinkingDotsCycle(cycleNode, { immediate: true, cycle: shortCycle });
    ok('重复 start 不重置正在进行的那一段（当前方阵段不被开场三点覆盖）',
      cycleNode.dataset.phase === 'square');
    advance(40);
    ok('重复 start 后当前段继续按原节奏走', cycleNode.dataset.phase === 'square');
    advance(60);
    ok('再下一段切回三点，不需要任何外部状态变化（若被重置，此处会提前回到方阵）',
      cycleNode.dataset.phase === 'triangle');
    stopThinkingDotsCycle(cycleNode);
    advance(140);
    ok('stop 之后不再改相位', cycleNode.dataset.phase === 'triangle');
    ok('stop 之后没有遗留计时器', fakeTimers.size === 0);
    setThinkingDotsPhase(cycleNode, 'square', { immediate: true });
    startThinkingDotsCycle(cycleNode, { immediate: true, restart: true, cycle: shortCycle });
    ok('restart 从开场形态重新开始', cycleNode.dataset.phase === 'triangle');
    stopThinkingDotsCycle(cycleNode);
    ok('restart 后 stop 也没有遗留计时器', fakeTimers.size === 0);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }

  /* ---------- 2B. 浮字思考动画契约（UI Moments rising-words） + 迁移边界 ---------- */
  console.log('thinking-float CSS 与国际文案契约');
  const floatCss = fs.readFileSync(path.join(PUB, 'thinking-float.css'), 'utf8');
  ok('index.html 加载 thinking-float.css', html.includes('href="/thinking-float.css"'));
  ok('浮字周期 1.8s、曲线 cubic-bezier(.3, .7, .3, 1)、错峰 .07',
    /--tf-period:\s*1\.8s/.test(floatCss)
    && /cubic-bezier\(\.3,\s*\.7,\s*\.3,\s*1\)/.test(floatCss)
    && /\*\s*\.07/.test(floatCss));
  ok('浮字关键帧还原 UI Moments rising-words 升起(-22%)/回落(4%)/透明度(.4->1->.85)',
    /0%,\s*50%,\s*100%\s*\{[^}]*translateY\(0\)[^}]*opacity:\s*\.4/s.test(floatCss)
    && /20%\s*\{[^}]*translateY\(-22%\)[^}]*opacity:\s*1/s.test(floatCss)
    && /32%\s*\{[^}]*translateY\(4%\)[^}]*opacity:\s*\.85/s.test(floatCss));
  ok('浮字无背景框/边框/发光且固定占位高度、支持 reduced-motion',
    /background:\s*transparent/.test(floatCss) && /border:\s*0/.test(floatCss) && /box-shadow:\s*none/.test(floatCss)
    && /height:\s*24px/.test(floatCss)
    && /prefers-reduced-motion:\s*reduce[\s\S]*?\.thinking-float\[data-active="true"\]\s*\.thinking-float-ch[\s\S]*?animation:\s*none/.test(floatCss));
  const { createThinkingFloat, thinkingFloatLabel } = await import(pathToFileURL(path.join(PUB, 'thinking-float.js')).href);
  d.documentElement.lang = 'zh-CN';
  ok('中文界面使用「思考中」逐字浮字', thinkingFloatLabel(d) === '思考中');
  const sampleFloat = createThinkingFloat(d);
  sampleFloat.setActive(true);
  ok('浮字 DOM 拆分为逐字节点并保留完整无障碍整句',
    sampleFloat.element.querySelector('.thinking-float-sr').textContent === '思考中'
    && [...sampleFloat.element.querySelectorAll('.thinking-float-ch')].map(n => n.textContent).join('') === '思考中'
    && sampleFloat.element.dataset.active === 'true');
  d.documentElement.lang = 'en';
  sampleFloat.updateLabel();
  ok('英文界面遵循国际化使用 Thinking',
    thinkingFloatLabel(d) === 'Thinking'
    && sampleFloat.element.querySelector('.thinking-float-sr').textContent === 'Thinking'
    && sampleFloat.element.querySelectorAll('.thinking-float-ch').length === 8);
  d.documentElement.lang = 'zh-CN';
  sampleFloat.dispose();

  const M = await import(pathToFileURL(path.join(PUB, 'messages.js')).href);
  const { createScrollButton } = await import(pathToFileURL(path.join(PUB, 'scroll-button.js')).href);
  const { S } = await import(pathToFileURL(path.join(PUB, 'state.js')).href);
  const row = () => d.querySelector('#stream .working');
  const classicScrollHost = d.createElement('div'); d.body.appendChild(classicScrollHost);
  const classicScrollBtn = createScrollButton({
    host: classicScrollHost, scroller: d.getElementById('stream'),
    running: () => S.thinkingActive === true, label: '回到最新消息',
  });
  const syncClassicBtn = () => classicScrollBtn.setRunning(S.thinkingActive === true);
  d.addEventListener('pi-gui:classic-activity', syncClassicBtn);

  M.setStreaming(true);
  const workRow = row();
  ok('Classic 正文区域不再挂载旧 thinking-dots，初始未思考时不显示浮字',
    Boolean(workRow) && !workRow.querySelector('.thinking-dots') && workRow.hidden === true && classicScrollBtn.element.dataset.running === 'false');
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
  ok('Classic 真实 thinking_start 触发正文浮字动画与底部按钮内原有四点动画',
    workRow.hidden === false
    && workRow.querySelector('.thinking-float')?.dataset.active === 'true'
    && !d.querySelector('#stream .thinking-dots')
    && classicScrollBtn.element.dataset.running === 'true'
    && classicScrollBtn.element.querySelector('.thinking-dots')?.dataset.phase === 'triangle');
  const TM = await import(pathToFileURL(path.join(PUB, 'tool-model.js')).href);
  TM.registerEntry({ id: 'fixture-running', status: 'running' });
  M.syncToolWorking();
  ok('Classic 工具执行期间停掉思考浮字与底部思考动画（恢复向下箭头）',
    workRow.hidden === true && classicScrollBtn.element.dataset.running === 'false');
  TM.clearLiveEntries();
  M.syncToolWorking();
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '推演中' } });
  ok('Classic 再次收到 thinking_delta 重新激活浮字与底部按钮动画',
    workRow.hidden === false && classicScrollBtn.element.dataset.running === 'true');
  M.onMessageUpdate({ assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: '正文回答' } });
  ok('Classic 转为正文回复生成时立即停止思考浮字与底部动画',
    workRow.hidden === true && classicScrollBtn.element.dataset.running === 'false');
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_delta', contentIndex: 2, delta: '第二段思考' } });
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_end', contentIndex: 2, content: '第二段思考' } });
  ok('Classic thinking_end 立即停止思考动画',
    workRow.hidden === true && classicScrollBtn.element.dataset.running === 'false');
  M.setStreaming(false);
  ok('Classic setStreaming(false) 收起指示器并复位底部按钮', row() === null && classicScrollBtn.element.dataset.running === 'false');
  M.setStreaming(true);
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
  const RPC = await import(pathToFileURL(path.join(PUB, 'rpc.js')).href);
  RPC.onStopState({ state: 'stopping', pending: true });
  ok('Func I-5: Classic onStopState(stopping) 立即停止思考浮字与底部动画',
    S.thinkingActive === false && row().hidden === true && classicScrollBtn.element.dataset.running === 'false');
  S.stopping = false;
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
  const TOOLS = await import(pathToFileURL(path.join(PUB, 'tools.js')).href);
  TOOLS.onToolStart({ toolCallId: 'plan-1', toolName: 'gui_plan', args: { tasks: [{ id: 't1', title: 'step', status: 'in_progress' }] } });
  ok('Func I-5: Classic 计划工具启动立即停止思考浮字与底部动画',
    S.thinkingActive === false && row().hidden === true && classicScrollBtn.element.dataset.running === 'false');
  M.onMessageUpdate({ assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
  M.interruptActive();
  ok('Classic interruptActive（取消/中断）收起指示器并恢复箭头', row() === null && classicScrollBtn.element.dataset.running === 'false');
  d.removeEventListener('pi-gui:classic-activity', syncClassicBtn);
  classicScrollBtn.dispose(); classicScrollHost.remove();

  /* ---------- 3. Runtime 并行会话：正文浮字与底部按钮原有动画严格绑定真实思考态 ---------- */
  console.log('并行会话思考态（浮字 + 回到底部按钮迁移）');
  const { runtimeStore, seedRuntimeSnapshot, observeRuntimeFrame } = await import(pathToFileURL(path.join(PUB, 'runtime-state.js')).href);
  const { createRuntimeConversation } = await import(pathToFileURL(path.join(PUB, 'runtime-conversation.js')).href);
  const owner = id => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo', workspaceId: 'ws-' + id,
    workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id, runtimeGeneration: 'one', sessionId: 's-' + id });
  const item = (id, over = {}) => ({ conversationId: id, createdAt: '2026-01-01T00:00:00.000Z',
    workspace: { branch: 'branch-' + id, projectId: 'project' }, owner: owner(id), lifecycle: 'ready',
    activity: 'idle', attention: false, error: null, stop: null, revision: 1, ...over });
  runtimeStore.seed({ backendInstance: 'backend', items: [
    item('A', { activity: 'running' }),
    item('B', { activity: 'idle' }),
    item('C', { lifecycle: 'error', activity: 'idle', error: 'spawn_failed' }),
    item('D', { owner: null, nativeSessionId: 's-D', lifecycle: 'dormant', activity: 'idle',
      workspace: { branch: 'branch-D', projectId: 'project', workspaceId: 'ws-D', workspaceEpoch: 'epoch' } }),
    item('F', { activity: 'running' }),
    item('G', { activity: 'running' }),
    item('S', { lifecycle: 'starting', activity: 'idle' }),
  ] });
  const host = d.createElement('div'); host.id = 'dots-runtime-host'; d.body.appendChild(host);
  view = createRuntimeConversation({ host });
  const stateLine = () => host.querySelector('.rtc-state');
  const floatNode = () => host.querySelector('.rtc-output .thinking-float');
  const scrollBtn = () => host.querySelector('.rtc-composer .scroll-bottom');
  const scrollDots = () => scrollBtn()?.querySelector('.thinking-dots');
  const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
  const show = id => view.show(id);

  show('A');
  ok('Runtime 正文与状态行彻底不再挂载旧 thinking-dots，未收到思考事件时不误显浮字',
    !host.querySelector('.rtc-state .thinking-dots') && !host.querySelector('.rtc-output .thinking-dots')
    && !floatNode() && scrollBtn().dataset.running === 'false');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 1,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  const stableFloat = floatNode();
  ok('Runtime 真实 thinking_start：正文显示浮字「思考中」，底部圆形按钮内展示原有思考动画',
    Boolean(stableFloat) && stableFloat.dataset.active === 'true' && stableFloat.textContent.includes('思考中')
    && scrollBtn().dataset.running === 'true' && scrollDots().dataset.phase === 'triangle'
    && scrollDots().children.length === 4);
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 2,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '分析架构边界' } } });
  ok('思考流式增量保留同一浮字节点不重建动画，且折叠思考正文保留原样',
    floatNode() === stableFloat && host.querySelector('.ui2-runtime-thinking-body')?.textContent === '分析架构边界');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 3,
    event: { type: 'tool_execution_start', toolCallId: 't1', toolName: 'read' } });
  ok('工具执行期间不显示思考中浮字，底部按钮恢复下箭头',
    !floatNode() && scrollBtn().dataset.running === 'false' && host.querySelectorAll('.ui2-runtime-tool').length === 1);
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 4,
    event: { type: 'tool_execution_end', toolCallId: 't1', isError: false } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 5,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正式回答内容' } } });
  ok('回复生成阶段不显示思考中浮字，底部按钮保持下箭头',
    !floatNode() && scrollBtn().dataset.running === 'false');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 6,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '复核细节' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('G'), eventSequence: 1,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  setThinkingDotsPhase(scrollDots(), 'square', { immediate: true });
  show('G');
  ok('切到另一条思考中的会话 G：底部按钮从 G 自己的开场三点重新开始，不继承 A 的方阵',
    Boolean(floatNode()) && scrollBtn().dataset.running === 'true' && scrollDots().dataset.phase === 'triangle');
  show('A');
  ok('切回思考中的 A：正文浮字与底部按钮动画均恢复',
    Boolean(floatNode()) && scrollBtn().dataset.running === 'true' && scrollDots().dataset.phase === 'triangle');

  show('B');
  ok('切到空闲会话 B：隐藏浮字并恢复下箭头', !floatNode() && scrollBtn().dataset.running === 'false' && stateLine().hidden);
  show('S');
  ok('连接启动/恢复阶段（starting）不误显示为思考中',
    !floatNode() && scrollBtn().dataset.running === 'false' && stateLine().textContent.includes('启动会话'));
  show('C');
  ok('报错会话不显示思考动画', !floatNode() && scrollBtn().dataset.running === 'false' && stateLine().textContent.includes('运行异常'));

  show('F');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('F'), eventSequence: 1,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('F'), eventSequence: 2,
    event: { type: 'extension_ui_request', id: 'ap1', method: 'confirm', title: '继续？' } });
  ok('待审批时立即停止思考浮字与底部动画（Agent 在等人）', !floatNode() && scrollBtn().dataset.running === 'false');

  show('D'); await tick();
  ok('历史会话呈现历史内容且不误显示思考动画',
    !floatNode() && scrollBtn().dataset.running === 'false' && host.querySelector('.rtc-output').textContent.includes('历史问题'));

  show('A');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 7,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  ok('Sec I-4 前置: A 重新进入真实思考态', Boolean(floatNode()) && scrollBtn().dataset.running === 'true');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 8,
    event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '' } } });
  ok('Sec I-4: Runtime 空 text_delta 立即清零思考态',
    !floatNode() && scrollBtn().dataset.running === 'false');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 9,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 10,
    event: { type: 'compaction_start', reason: 'threshold' } });
  ok('Sec I-4: Runtime compaction_start 立即停止思考动画', !floatNode() && scrollBtn().dataset.running === 'false');
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 11,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('A'), eventSequence: 12,
    event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 3 } });
  ok('Sec I-4: Runtime auto_retry_start 立即停止思考动画', !floatNode() && scrollBtn().dataset.running === 'false');
  // 序列缺口（ring-buffer 丢失事件）同样必须清零思考态
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('G'), eventSequence: 2,
    event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } } });
  observeRuntimeFrame({ type: 'runtime_event', owner: owner('G'), eventSequence: 7,
    event: { type: 'tool_execution_end', toolCallId: 'missed', isError: false } });
  ok('Sec I-4: Runtime 序列缺口立即清零思考态', runtimeStore.get('G').thinkingActive === false);
  const completed = JSON.parse(JSON.stringify(runtimeStore.get('A').item));
  completed.activity = 'idle'; completed.revision = 2;
  seedRuntimeSnapshot({ backendInstance: 'backend', items: [completed] });
  ok('会话完成（running -> idle）：浮字与底部按钮动画及时停止并恢复箭头',
    !floatNode() && scrollBtn().dataset.running === 'false' && stateLine().hidden);
  ok('整个对话区只保留底部跳转按钮一处 thinking-dots，正文区域绝不重复显示两套思考动画',
    host.querySelectorAll('.thinking-dots').length === 1 && scrollBtn().contains(host.querySelector('.thinking-dots')));

  console.log(`Thinking dots: ${checks}/${checks}`);
  } finally {
    const { stopThinkingDotsCycle } = await import(pathToFileURL(path.join(PUB, 'thinking-dots.js')).href);
    d.querySelectorAll('.thinking-dots').forEach(stopThinkingDotsCycle);
    view?.dispose(); dom.window.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
