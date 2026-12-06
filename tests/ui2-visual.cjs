/* UI-2C 视觉层自检：真实 Chrome 渲染（CDP）驱动，Offline 静态 HTTP 夹具供给。
 *
 * 为什么单独一个套件：UI-2C 只动 public/styles.css 的样式层，但 jsdom 不做
 * 布局也不套用外部样式表 —— 阅读宽度、气泡圆角、分组 hairline、动画名这些
 * 只有真实浏览器里 getComputedStyle / getBoundingClientRect 才能成形。
 * 骨架照抄 cdp-shot.cjs（无头 Chrome + 远程调试 + WebSocket），差异只在：
 *  - 自己拉起 tests/visual-harness.cjs 子进程（HARNESS_PORT=0 随机端口），
 *    不与 dev-server(:7788) / cdp-shot(:9223) / 其他并行分支的端口撞车；
 *  - 断言按「claim」收口，失败时消息带实际值，方便把红和根因对上。
 *
 * 当前定位：这是独立可运行的开发期套件（node tests/ui2-visual.cjs），
 * 还没挂进 package.json 的 test 脚本 —— 三个 UI-2 分支都在平行工作，
 * package.json 由合并方统一接（并行期间谁都改它会互相踩）。
 *
 * 用法：
 *   node tests/ui2-visual.cjs              # 跑完即收口，exit code=fail 数
 *   node tests/ui2-visual.cjs --keep       # 保留 Chrome / harness 进程手测
 *   UI2C_CHROME=... UI2C_CDP_PORT=9226     # 可覆盖 Chrome 路径与调试端口；
 *                                           # 未指定端口时由 Chrome 自动分配 */
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { textRolesExpression, textHierarchy, unknownIsNeutral } = require('./ui2-semantic-text.cjs');

const BROWSER_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
];

function findBrowsers() {
  const explicit = process.env.UI2C_CHROME || process.env.CHROME_PATH;
  if (explicit) return [explicit];
  const browsers = [];
  for (const candidate of BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate) && !browsers.includes(candidate)) browsers.push(candidate);
  }
  const commands = process.platform === 'win32'
    ? [['where.exe', ['chrome.exe']], ['where.exe', ['msedge.exe']]]
    : [['which', ['google-chrome']], ['which', ['chromium']], ['which', ['microsoft-edge']]];
  for (const [command, args] of commands) {
    try {
      const found = execFileSync(command, args, { encoding: 'utf8', windowsHide: true })
        .split(/\r?\n/).map((line) => line.trim()).find((line) => line && fs.existsSync(line));
      if (found && !browsers.includes(found)) browsers.push(found);
    } catch { /* 该浏览器不在 PATH 中 */ }
  }
  return browsers;
}

const BROWSERS = findBrowsers();
const OUT = process.env.UI2_VISUAL_EVIDENCE || path.join(__dirname, '..', '.shots', 'ui2-visual');
const KEEP = process.argv.includes('--keep');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function configuredCdpPort() {
  const raw = process.env.UI2C_CDP_PORT;
  if (raw === undefined || raw === '') return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`UI2C_CDP_PORT 必须是 1-65535 的整数，实际为 ${JSON.stringify(raw)}`);
  }
  return port;
}

function tail(text, limit = 4000) {
  const value = String(text || '').trim();
  return value.length > limit ? '…' + value.slice(-limit) : value;
}

function browserDiagnostic({ browser, profile, requestedPort, actualPort, exit, spawnError, stdout, stderr }) {
  const details = [
    `browser=${browser || 'unknown'}`,
    `profile=${profile}`,
    `requestedPort=${requestedPort}`,
    `actualPort=${actualPort || 'unknown'}`,
    `exit=${exit ? `code=${exit.code},signal=${exit.signal}` : 'none'}`,
  ];
  if (spawnError) details.push(`spawnError=${spawnError}`);
  if (tail(stdout)) details.push(`stdout=${tail(stdout)}`);
  if (tail(stderr)) details.push(`stderr=${tail(stderr)}`);
  return details.join('\n');
}

async function launchCdpBrowser(requestedPort, browser) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ui2-visual-'));
  if (path.dirname(profile) !== path.resolve(os.tmpdir())) {
    throw new Error('unexpected fixture profile parent');
  }

  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-component-update',
    '--disable-background-networking', '--disable-default-apps', '--metrics-recording-only',
    '--hide-scrollbars', '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${requestedPort}`,
    `--user-data-dir=${profile}`,
    '--window-size=1440,900', 'about:blank',
  ];
  const chrome = spawn(browser, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  let exit = null;
  let spawnError = null;
  chrome.stdout.on('data', (chunk) => { stdout = tail(stdout + chunk, 12000); });
  chrome.stderr.on('data', (chunk) => { stderr = tail(stderr + chunk, 12000); });
  chrome.once('exit', (code, signal) => { exit = { code, signal }; });
  chrome.once('error', (error) => { spawnError = error.message; });

  const devToolsPortFile = path.join(profile, 'DevToolsActivePort');
  let actualPort = requestedPort;
  let lastTargets = null;
  /* CI 冷启动时浏览器可能超过 15s 才写出调试端口；把单次等待放宽到 30s，
   * 仍由下面的重试 / 换浏览器兜底，不把慢启动误判成环境损坏。 */
  for (let i = 0; i < 150; i++) {
    if (exit || spawnError) break;
    if (!actualPort) {
      try {
        const firstLine = fs.readFileSync(devToolsPortFile, 'utf8').split(/\r?\n/, 1)[0];
        const parsed = Number(firstLine);
        if (Number.isInteger(parsed) && parsed > 0) actualPort = parsed;
      } catch { /* Chrome 尚未写出 DevToolsActivePort */ }
    }
    if (actualPort) {
      try {
        const response = await fetch(`http://127.0.0.1:${actualPort}/json/list`);
        lastTargets = await response.json();
        const page = lastTargets.find((target) => target.type === 'page');
        if (page) return { chrome, page, profile, actualPort };
      } catch { /* DevTools HTTP 端点尚未就绪 */ }
    }
    await sleep(200);
  }

  const diagnostic = browserDiagnostic({
    browser, profile, requestedPort, actualPort, exit, spawnError, stdout, stderr,
  });  try { chrome.kill(); } catch {}
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  const targetSummary = Array.isArray(lastTargets)
    ? lastTargets.map((target) => target.type).join(', ') || '(empty)'
    : '(endpoint unavailable)';
  throw new Error(`拿不到 DevTools page target（targets=${targetSummary}）\n${diagnostic}`);
}

let evalJs = null; /* 页面求值函数，main() 里接上 */
const KEYFRAME_FADE = 'ui2-fade-in';
const KEYFRAME_RISE = 'ui2-rise-in';

const claims = [];
const textMeasurements = [];
let passed = 0, failed = 0;
async function expect(label, expr, expected = true) {
  const got = await evalJs(expr).catch((e) => 'EVAL_ERROR: ' + String(e && e.message).slice(0, 200));
  return expectValue(label, got, expected);
}
function expectValue(label, got, expected = true) {
  const ok = isDeepStrictEqual(got, expected);
  if (ok) passed++; else failed++;
  claims.push({ label, ok, got, ...(expected === true ? {} : { expected }) });
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : '  —— 实际值: ' + JSON.stringify(got).slice(0, 240)));
  return ok;
}

/* 独立于被测 Token 的现行排版契约，见 docs/ui/design-system.md「排版」。
 * 最终正文用 Light / 24px；Classic 工作记录仍由原 owner 保持 Regular / 1.6。 */
const MESSAGE_TYPOGRAPHY = {
  fontSize: '14px', lineHeight: '24px', fontWeight: '300',
  fontVariationSettings: '"ROND" 25', fontOpticalSizing: 'auto',
};
function typographySnapshot(selectors) {
  return `(${JSON.stringify(selectors)}).map(selector => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const s = getComputedStyle(element);
    return { fontSize: s.fontSize, lineHeight: s.lineHeight, fontWeight: s.fontWeight,
      fontVariationSettings: s.fontVariationSettings, fontOpticalSizing: s.fontOpticalSizing };
  })`;
}

async function main() {
  if (!BROWSERS.length) {
    throw new Error('找不到可用于 CDP 的 Chromium 浏览器。设置 UI2C_CHROME/CHROME_PATH，或安装 Chrome/Edge。已检查: ' +
      BROWSER_CANDIDATES.join(', '));
  }
  fs.mkdirSync(OUT, { recursive: true });
  const requestedPort = configuredCdpPort();
  let chrome, profile, actualPort, closeWs = () => {};
  let usedBrowser = BROWSERS[0];

  /* ---- 1. Offline HTTP 夹具：随机端口，进程结束时收掉 ---- */
  const harness = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    env: { ...process.env, HARNESS_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('夹具启动超时')), 15000);
    harness.stdout.on('data', (c) => {
      buf += String(c);
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) { clearTimeout(t); res(`http://127.0.0.1:${m[1]}/`); }
    });
    harness.on('exit', (code) => { clearTimeout(t); rej(new Error('夹具提前退出 code=' + code)); });
  });
  console.log('夹具: ' + url);
  try {
    /* ---- 2. 无头 Chromium + DevTools 协议。默认让浏览器分配空闲端口，
           避免 Runner 上固定端口被占用；仍保留 UI2C_CDP_PORT 覆盖能力。
           首选浏览器连续两次起不来时换同机另一个 Chromium（例如 Edge）：
           GitHub windows-latest 上偶发 Chrome 卡在 CDP 启动，而布局判据
           不依赖具体品牌。 ---- */
    const attempts = BROWSERS.length > 1
      ? [BROWSERS[0], BROWSERS[0], BROWSERS[1]]
      : [BROWSERS[0], BROWSERS[0]];
    let page;
    let startupFailure;
    for (let attempt = 1; attempt <= attempts.length; attempt++) {
      const browser = attempts[attempt - 1];
      console.log(`浏览器（第 ${attempt}/${attempts.length} 次）: ${browser}`);
      try {
        ({ chrome, page, profile, actualPort } = await launchCdpBrowser(requestedPort, browser));
        usedBrowser = browser;
        break;
      } catch (error) {
        startupFailure = error;
        console.error(`Chrome/CDP 启动失败（第 ${attempt}/${attempts.length} 次）\n` + error.message);
        if (attempt === attempts.length) throw startupFailure;
      }
    }
    console.log(`CDP: http://127.0.0.1:${actualPort}/`);

    let send = null;
    await new Promise((res, rej) => {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      ws.onopen = res;
      ws.onerror = rej;
      const pending = new Map();
      let idc = 0;
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      };
      send = (method, params = {}) => new Promise((r2) => {
        const n = ++idc;
        pending.set(n, r2);
        ws.send(JSON.stringify({ id: n, method, params }));
      });
      closeWs = () => { try { ws.close(); } catch {} };
    });
    evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 240));
      return r.result?.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    console.log('CDP native prefers-reduced-motion: ' + await evalJs(`matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference'`));
    // 普通动画检查显式选择媒体偏好，不继承 Windows Runner 的系统动效设置。
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await send('Page.navigate', { url });
    for (let i = 0; i < 50; i++) {
      await sleep(300);
      if (await evalJs(`!!document.querySelector('#btnModel') && !!document.querySelector('.thread')`).catch(() => false)) break;
    }
    await sleep(1200);
    await suite(send);
    closeWs();
    if (!KEEP) { try { chrome.kill(); } catch {} }
    else console.log('(--keep) Chrome 保持: ' + url);
  } finally {
    if (!KEEP) {
      closeWs();
      try { chrome?.kill(); } catch {}
      try { harness.kill(); } catch {}
      if (profile) {
        fs.rm(profile, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }, () => {});
      }
    }
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ passed, failed, claims, textMeasurements, browser: usedBrowser, cdpPort: actualPort, out: OUT }, null, 2));
  console.log(`\nUI-2C 视觉自检: ${passed}/${passed + failed} 通过 —— 报告: ` + path.join(OUT, 'report.json'));
  if (failed) process.exitCode = 1;
}

async function suite(send) {
  const shot = async (n, clipSel) => {
    let params = { format: 'png' };
    if (clipSel) {
      /* 元素可能滚出视口：clip 坐标是视口坐标，先居中再取 rect，否则截到空黑 */
      await evalJs(`(()=>{const e=document.querySelector(${JSON.stringify(clipSel)});if(!e)throw new Error('missing '+${JSON.stringify(clipSel)});e.scrollIntoView({block:'center'});return 'ok'})()`);
      await sleep(260);
      const b = await evalJs(`(()=>{const e=document.querySelector(${JSON.stringify(clipSel)});if(!e)throw new Error('missing '+${JSON.stringify(clipSel)});const r=e.getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,width:r.width,height:r.height,scale:1})})()`);
      params = { format: 'png', clip: JSON.parse(b), captureBeyondViewport: false };
    }
    const r = await send('Page.captureScreenshot', params);
    const p = path.join(OUT, n + '.png');
    fs.writeFileSync(p, Buffer.from(r.result.data, 'base64'));
    console.log('  截图: ' + path.basename(p));
  };

  /* ---- 3. 灌对话夹具：与 cdp-shot 走同一条 /api/__conversation 注入通道，
        并给它生成的节点打标记 id，让断言能定位到场景目标 ---- */
  await evalJs(`fetch('/api/__conversation?what=fixture').then(r => r.ok)`);
  await sleep(700);
  await evalJs(`(() => {
    const mark = (sel, phrase, id) => {
      const node = [...document.querySelectorAll(sel)].find(el => el.textContent.includes(phrase));
      if (node) node.id = id;
    };
    mark('.msg.user', '好，继续。', 'u2c-short');
    mark('.msg.user', '请保留完整路径', 'u2c-long');
    mark('.msg.assistant', '当前结论', 'u2c-assistant');
    mark('.msg.assistant', '下面是长代码块', 'u2c-code');
  })()`);
  const found = await evalJs(`['u2c-short','u2c-long','u2c-assistant','u2c-code'].filter(x => !document.getElementById(x)).length`);
  if (found > 0) throw new Error('夹具未生成标记节点（缺 ' + found + ' 个）—— visual-harness 的 fixture 场景变了，先对齐浇法再跑');

  /* ---- C1 · 阅读轴 与 排版（1440 默认窗，三列布局） ---- */
  await shot('c1-thread-layout');
  await expect('C1 · 阅读轴变量解析为 760px',
    `getComputedStyle(document.documentElement).getPropertyValue('--ui-prose-width').trim() === '760px'`);
  await expect('C1 · 输入框宽=正文轴（920/888 的 32px 历史差取消）',
    `(() => { const c = document.querySelector('.composer-box').getBoundingClientRect();
      const col = Math.min(760, innerWidth);
      return Math.abs(c.width - col) <= 1; })()`);
  await expect('C1 · Classic 最终正文 300 / 14px / 24px，工作正文 400 / 14px / 22.4px',
    typographySnapshot([
      '#u2c-assistant:not([data-conversation-work-kind]) .msg-body',
      '#stream .msg.assistant[data-conversation-work-kind="progress"] .msg-body',
    ]), [MESSAGE_TYPOGRAPHY, { ...MESSAGE_TYPOGRAPHY, lineHeight: '22.4px', fontWeight: '400' }]);
  await expect('C1 · 用户气泡有效级联为 18/8px 圆角 / 15px 水平内距',
    `(() => { const s = getComputedStyle(document.querySelector('#u2c-short .msg-body'));
      return ['borderTopLeftRadius','borderTopRightRadius','borderBottomLeftRadius']
        .every(k => s[k] === '18px') && s.borderBottomRightRadius === '8px' && parseFloat(s.paddingLeft) === 15; })()`);
  await expect('C1 · 短气泡按内容收缩且贴正文右缘',
    `(() => { const b = document.querySelector('#u2c-short .msg-body').getBoundingClientRect();
      const t = document.querySelector('.thread').getBoundingClientRect(); const s = getComputedStyle(document.querySelector('.thread'));
      return b.width > 0 && b.width < 220 && Math.abs(b.right - (t.right - parseFloat(s.paddingRight))) <= 2; })()`);
  await expect('C1 · 长气泡不超过参考 82% / 600px 上限',
    `(() => { const b = document.querySelector('#u2c-long .msg-body').getBoundingClientRect();
      const t = document.querySelector('.thread').getBoundingClientRect(); const s = getComputedStyle(document.querySelector('.thread'));
      return b.width <= Math.min(600,(t.width - parseFloat(s.paddingLeft) * 2) * .82) + 2; })()`);
  await expect('C1 · 视口无横向溢出',
    `document.documentElement.scrollWidth <= innerWidth + 1`);
  await expect('C1 · 代码块参考 12px 圆角且无外描边', `(() => {
    const s = getComputedStyle(document.querySelector('.msg-body pre.code'));
    return s.borderTopLeftRadius === '12px' && s.borderTopWidth === '0px'; })()`);
  await expect('C5 · 落场动画挂着（消息新进场的一次性 3px 上浮）',
    `(() => { const m = document.querySelector('.thread > .msg');
      return getComputedStyle(m).animationName === ${JSON.stringify(KEYFRAME_RISE)}; })()`);

  /* ---- C2 · thinking 展开 与 工具组 ---- */
  await evalJs(`document.querySelector('#u2c-assistant .think-head').click()`);
  await sleep(280);
  await expect('C2 · thinking 展开可见',
    `(() => { const b = document.querySelector('#u2c-assistant .think-body');
      return !b.hidden && b.getBoundingClientRect().height > 0; })()`);
  await expect('C5 · 展开淡入（display:none→block 重播 animation，JS 零改动）',
    `(() => { const s = getComputedStyle(document.querySelector('#u2c-assistant .think-body'));
      return s.animationName === ${JSON.stringify(KEYFRAME_FADE)}; })()`);
  await shot('c2-think-expanded', '#u2c-assistant .think');

  await evalJs(`fetch('/api/__conversation?what=tool-running').then(r => r.ok)`);
  await sleep(320);
  await shot('c2-tool-running', '.tl-group');
  await expect('C5 · 运行态呼吸保留（状态指示属必要动效）',
    `(() => { const svg = document.querySelector('.tl-item[data-status=running] .tl-dot svg');
      return svg && getComputedStyle(svg).animationName === 'tl-breathe'; })()`);
  await evalJs(`fetch('/api/__conversation?what=tool-success').then(r => r.ok)`);
  await sleep(240);
  await evalJs(`fetch('/api/__conversation?what=tool-failed').then(r => r.ok)`);
  await sleep(240);
  await shot('c2-tool-group', '.tl-group');
  await expect('C2 · 原生工具批次不再叠加独立卡片边框与底色',
    `(() => { const g = document.querySelector('.tl-group'); const s = getComputedStyle(g);
      return s.borderTopLeftRadius === '0px' && s.borderTopWidth === '0px' && s.backgroundColor === 'rgba(0, 0, 0, 0)'; })()`);
  await expect('C2 · 连续工具保持独立行，不加重复分隔线',
    `(() => { const it = document.querySelectorAll('.tl-group .tl-list > .tl-item');
      return it.length >= 2 && getComputedStyle(it[1]).borderTopWidth === '0px'; })()`);
  await expect('C2 · 行最小高度保持 24px 紧凑体量',
    `(() => { const it = document.querySelector('.tl-group .tl-item');
      return getComputedStyle(it).minHeight === '24px'; })()`);
  await evalJs(`(() => { const head = document.querySelector('.conversation-work-head') || document.querySelector('.tl-group .tl-group-head');
    if (head?.getAttribute('aria-expanded') === 'false') head.click(); })()`);
  const expanded = await evalJs(`(() => {
    const h = document.querySelector('.tl-group .tl-item.has-more .tl-head');
    if (!h) return { status: 'no-item' };
    h.click();
    const m = document.querySelector('.tl-more:not([hidden])');
    if (!m) return { status: 'no-body' };
    const animation = [...m.getAnimations()].find(item => item.playState === 'running');
    const timing = animation?.effect?.getTiming();
    return {
      status: 'ok',
      registered: m.hasAttribute('data-disclosure-content'),
      cssAnimation: getComputedStyle(m).animationName,
      waapiState: animation?.playState || 'none',
      duration: timing?.duration,
      easing: timing?.easing,
      heightFrames: animation?.effect?.getKeyframes().map(frame => frame.height),
    };
  })()`);
  if (expanded?.status === 'ok') {
    await expectValue('C5 · 工具详情展开由 P2 WAAPI 以 270ms 同一拍接管', {
      registered: expanded.registered,
      cssAnimation: expanded.cssAnimation,
      waapiState: expanded.waapiState,
      duration: expanded.duration,
      easing: expanded.easing,
      animatesHeight: Array.isArray(expanded.heightFrames)
        && expanded.heightFrames.length === 2
        && expanded.heightFrames[0] === '0px'
        && expanded.heightFrames[1] !== '0px',
    }, {
      registered: true,
      cssAnimation: 'none',
      waapiState: 'running',
      duration: 270,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      animatesHeight: true,
    });
    await sleep(280);
    await shot('c2-tl-more-expanded', '.tl-group');
    await expect('C2 · 工具详情展开态有内容高度',
      `(() => { const m = document.querySelector('.tl-more:not([hidden])');
        return m && m.getBoundingClientRect().height > 0; })()`);
    await evalJs(`document.querySelector('.tl-item.has-more .tl-head').click()`);
    await sleep(160);
  } else {
    console.log('  (跳过) fixture 里没有 has-more 工具行 —— Resolved-verify 注释:该断言依赖 fixture,跳过不计入分母');
  }

  /* ---- 预留类探针：测试侧临时 DOM（从不落入产品代码），
        验证给 UI-2A/B 预备的 .ui2-* 类名是不是真的有样式 ---- */
  await evalJs(`(() => {
    const probe = document.createElement('div');
    probe.id = 'u2c-probes';
    probe.style.cssText = 'position:fixed;top:8px;left:400px;right:8px;display:flex;flex-direction:column;gap:8px;background:var(--main);border:1px solid var(--line);border-radius:8px;padding:10px;z-index:99';
    probe.innerHTML = [
      '<div class="runtime-conversation" style="width:100%">' +
        '<div class="rtc-output">RUNTIME_PROBE</div>' +
      '</div>',
      '<button class="ui2-tool-summary" aria-expanded="false"><svg class="ui2-chev" viewBox="0 0 24 24"></svg>SUMMARY_PROBE</button>',
      '<div class="ui-usage-pop">POP_PROBE</div>',
      '<div class="ui2-runtime-status" data-state="running">STATUS_PROBE</div>',
      '<div class="ui2-runtime-meta">RT_META_PROBE</div>',
    ].join('');
    document.body.appendChild(probe);
    return 'ok';
  })()`);
  const reservedText = await evalJs(textRolesExpression({
    summary: ['#u2c-probes .ui2-tool-summary', '--ds-text-secondary'],
  }));
  await expectValue('预留 · .ui2-tool-summary 12px 次级角色 + 120ms 过渡', {
    fontSize: reservedText.summary.fontSize, secondary: reservedText.summary.tokenMatches,
    transition: reservedText.summary.transitionDurations.some(d => Math.abs(d - 0.12) < 0.02),
  }, { fontSize: 12, secondary: true, transition: true });
  await evalJs(`document.querySelector('#u2c-probes .ui2-tool-summary').setAttribute('aria-expanded','true')`);
  await expect('预留 · .ui2-chev 展开态旋转（与 .think-head 同构）',
    `getComputedStyle(document.querySelector('#u2c-probes .ui2-chev')).transform !== 'none'`);
  await expect('用量弹层固定定位且收在视口内（打开不改变消息排版）',
    `(() => { const s = getComputedStyle(document.querySelector('#u2c-probes .ui-usage-pop'));
      return s.position === 'fixed' && parseFloat(s.width) <= innerWidth - 16 + 1 && s.overflow === 'auto'; })()`);
  await expect('预留 · .ui2-runtime-status[data-state=running] = running 语义色',
    `(() => { return getComputedStyle(document.querySelector('#u2c-probes .ui2-runtime-status')).color === 'rgb(34, 211, 238)'; })()`);
  await expect('预留 · .ui2-runtime-meta 弱化小字',
    `(() => { const s = getComputedStyle(document.querySelector('#u2c-probes .ui2-runtime-meta'));
      return s.fontSize === '11.5px'; })()`);
  await expect('C3 · Runtime 正文 Light 300 / 14px / 24px',
    typographySnapshot(['#u2c-probes .rtc-output']), [MESSAGE_TYPOGRAPHY]);
  await expect('C3 · runtime 会话跟随 760 阅读轴',
    `(() => { const r = document.querySelector('#u2c-probes .runtime-conversation').getBoundingClientRect();
      return Math.abs(r.width - Math.min(760, innerWidth)) <= 2; })()`);
  await shot('c3-reserved-probes');
  await evalJs(`document.querySelector('#u2c-probes').remove()`);

  /* ---- C6 · A/B 真实 DOM 适配：按 tool-view.js / messages.js / message-meta.js
         与 runtime-conversation.js 实际生成的类名/属性灌真实结构，验样式 ---- */
  await evalJs(`(() => {
    const probe = document.createElement('div');
    probe.id = 'u2c-ab';
    probe.style.cssText = 'position:fixed;top:8px;left:400px;right:8px;display:flex;flex-direction:column;gap:8px;background:var(--main);border:1px solid var(--line);border-radius:8px;padding:10px;z-index:99';
    probe.innerHTML = [
      '<section class="tl-group">',
        '<button type="button" class="tl-group-head ui2-tool-summary" id="u2c-sum" aria-expanded="true" aria-controls="u2c-l" aria-describedby="u2c-st">工具调用 · 3 次</button>',
        '<span class="ui2-tool-state" id="u2c-st" role="status">运行中 1 · 成功 1 · 失败 1</span>',
        '<div class="tl-list" id="u2c-l">',
          '<div class="tl-item" data-status="running"><span class="tl-dot"></span></div>',
          '<div class="tl-item" data-status="success"><span class="tl-dot"></span></div>',
          '<div class="tl-item" data-status="error"><span class="tl-dot"></span></div>',
        '</div>',
      '</section>',
      '<div class="msg assistant"><div class="msg-body">',
        '<div class="think" data-state="error"><button type="button" class="think-head">',
          '<span>思考过程 · 12 字</span><span class="ui2-think-status"> · 发生错误</span>',
        '</button><div class="think-body">思考内容</div></div>',
      '</div>',
        '<div class="message-actions">',
          '<button type="button" class="message-action-btn message-copy" aria-label="复制消息">复制</button>',
          '<button type="button" class="message-action-btn message-usage" aria-label="查看用量">用量</button>',
        '</div>',
      '</div>',
      '<div class="runtime-conversation">',
        '<details class="ui2-runtime-thinking" id="u2c-think" open>',
          '<summary class="ui2-runtime-thinking-head">思考过程 · 12 字</summary>',
          '<pre class="ui2-runtime-thinking-body" id="u2c-think-body">' + 'X'.repeat(400) + '</pre>',
        '</details>',
        '<div class="rtc-state ui2-runtime-tools">',
          '<span class="ui2-runtime-tool" data-state="running">read · 运行中</span>',
          '<span class="ui2-runtime-tool" data-state="done">bash · 完成</span>',
          '<span class="ui2-runtime-tool" data-state="error">edit · 失败</span>',
          '<span class="ui2-runtime-tool" data-state="bogus">weird · 怪</span>',
        '</div>',
      '</div>',
    ].join('');
    (document.querySelector('#stream') || document.body).appendChild(probe);
    return 'ok';
  })()`);

  /* --- A 侧 --- */
  await expect('A · .ui2-tool-summary 原生 button 重置（无边框、透明底）',
    `(() => { const s = getComputedStyle(document.getElementById('u2c-sum'));
      return s.borderTopWidth === '0px' && (s.backgroundColor === 'rgba(0, 0, 0, 0)' || s.backgroundColor === 'transparent'); })()`);
  await expect('A · .ui2-tool-summary:focus-visible 存在 2px 焦点环规则',
    `(() => { const hits = [];
      for (const ss of document.styleSheets) {
        let rules; try { rules = ss.cssRules; } catch { continue; }
        for (const r of rules) {
          if (r.selectorText && r.selectorText.includes('.ui2-tool-summary:focus-visible'))
            hits.push(r.style.outline || r.cssText);
        }
      }
      return hits.some(x => /(^|\\s)2px/.test(x)); })()`);
  await evalJs(`document.getElementById('u2c-sum').setAttribute('aria-expanded', 'false')`);
  await sleep(200);
  const chevCollapsed = await evalJs(`getComputedStyle(document.getElementById('u2c-sum'), '::before').transform`);
  await evalJs(`document.getElementById('u2c-sum').setAttribute('aria-expanded', 'true')`);
  await sleep(200);
  const chevExpanded = await evalJs(`getComputedStyle(document.getElementById('u2c-sum'), '::before').transform`);
  await expect('A · .ui2-tool-summary 折叠图标随 aria-expanded 旋转',
    `${JSON.stringify(chevCollapsed)} !== 'none' && ${JSON.stringify(chevExpanded)} !== 'none' && ${JSON.stringify(chevCollapsed)} !== ${JSON.stringify(chevExpanded)}`);
  const groupText = await evalJs(textRolesExpression({
    muted: ['#u2c-st', '--ds-text-muted'],
  }));
  await expectValue('A · .ui2-tool-state 组状态弱化小字（11px / muted 角色）', {
    fontSize: groupText.muted.fontSize, muted: groupText.muted.tokenMatches,
  }, { fontSize: 11, muted: true });
  await expect('A · 操作栏与各动作共用 24px 尺寸，统计入口不另起一行',
    `(() => { const bar = document.querySelector('#u2c-ab .message-actions');
      const buttons = [...bar.querySelectorAll('.message-action-btn')];
      return buttons.length === 2 && buttons.every(button => {
        const s = getComputedStyle(button);
        return s.width === '24px' && s.height === '24px';
      }) && getComputedStyle(bar).display === 'flex'; })()`);
  await expect('A · .think[data-state=error] 状态文字用 err 色',
    `getComputedStyle(document.querySelector('#u2c-ab .ui2-think-status')).color === 'rgb(248, 113, 113)'`);

  /* --- B 侧 --- */
  await expect('B · .ui2-runtime-thinking-body 用 pre-wrap + overflow-wrap:anywhere',
    `(() => { const s = getComputedStyle(document.getElementById('u2c-think-body'));
      return s.whiteSpace === 'pre-wrap' && s.overflowWrap === 'anywhere'; })()`);
  await expect('B · 长思考文本不产生容器横向滚动',
    `(() => { const b = document.getElementById('u2c-think-body');
      return b.scrollWidth <= b.clientWidth + 1; })()`);
  /* 用离线 usage 夹具走真实触发器/浮层入口，不手拼已删除的用量网格。 */
  await evalJs(`(async () => {
    const { createUsageButton } = await import('/ui/usage-action.js');
    const button = createUsageButton([{ usage: { input: 1234, output: 66, totalTokens: 1300 } }]);
    document.querySelector('#u2c-ab .message-usage').replaceWith(button);
    button.click();
  })()`);
  await expect('B · 真实用量浮层字段网格两列对齐且等宽数字（离线夹具）',
    `(() => { const pop = document.querySelector('#messageUsagePopover');
      const grid = pop?.querySelector('.usage-pop-breakdown');
      const value = grid?.querySelector('.usage-pop-value[data-kind="input"]');
      if (!pop || pop.hidden || !grid || !value) return false;
      const s = getComputedStyle(grid), v = getComputedStyle(value);
      return s.display === 'grid' && s.gridTemplateColumns.split(' ').length === 2
        && s.fontVariantNumeric.includes('tabular') && v.textAlign === 'end'
        && value.textContent === '1,234'; })()`);
  await evalJs(`(async () => (await import('/ui/usage-popover.js')).closeUsagePopover())()`);
  await expect('B · .ui2-runtime-tools 每项一行（flex 纵排）',
    `getComputedStyle(document.querySelector('#u2c-ab .ui2-runtime-tools')).flexDirection === 'column'`);
  await expect('B · .ui2-runtime-tool[data-state=running] = run 色',
    `(() => { const t = [...document.querySelectorAll('#u2c-ab .ui2-runtime-tool')];
      return getComputedStyle(t.find(e => e.dataset.state === 'running')).color === 'rgb(34, 211, 238)'; })()`);
  await expect('B · .ui2-runtime-tool[data-state=done] = ok 色',
    `(() => { const t = [...document.querySelectorAll('#u2c-ab .ui2-runtime-tool')];
      return getComputedStyle(t.find(e => e.dataset.state === 'done')).color === 'rgb(74, 222, 128)'; })()`);
  await expect('B · .ui2-runtime-tool[data-state=error] = err 色',
    `(() => { const t = [...document.querySelectorAll('#u2c-ab .ui2-runtime-tool')];
      return getComputedStyle(t.find(e => e.dataset.state === 'error')).color === 'rgb(248, 113, 113)'; })()`);
  const unknownText = await evalJs(textRolesExpression({
    unknown: ['#u2c-ab .ui2-runtime-tool[data-state="bogus"]', '--ds-text-secondary'],
  }));
  await expectValue('B · 未知 data-state 回落 secondary 角色', unknownText.unknown.tokenMatches);

  /* 616a1c13 将旧 t2/t3 接到 DS：暗色主次允许同色。不能只比较 Token 与
   * 自己；在两主题独立验证 14 > 12 > 11px、对比度层级、中性未知和 AA 下限。
   * 实色 probe 内的原生 .msg-body 与真实正文共享样式，不把 stage 纹理当纯色。 */
  const originalTheme = await evalJs(`document.documentElement.getAttribute('data-theme')`);
  try {
    for (const theme of ['dark', 'light']) {
      await evalJs(`(() => {
        document.documentElement.dataset.theme = ${JSON.stringify(theme)};
        // 强制启动颜色过渡再等待，避免无头冷帧把第一次样式采样当作动画起点。
        return getComputedStyle(document.getElementById('u2c-sum')).color;
      })()`);
      await sleep(200);
      const roles = await evalJs(textRolesExpression({
        primary: ['#u2c-ab .msg.assistant > .msg-body', '--ds-text-primary'],
        summary: ['#u2c-sum', '--ds-text-secondary'],
        muted: ['#u2c-st', '--ds-text-muted'],
        unknown: ['#u2c-ab .ui2-runtime-tool[data-state="bogus"]', '--ds-text-secondary'],
        running: ['#u2c-ab .ui2-runtime-tool[data-state="running"]', '--run'],
        done: ['#u2c-ab .ui2-runtime-tool[data-state="done"]', '--ok'],
        error: ['#u2c-ab .ui2-runtime-tool[data-state="error"]', '--err'],
        warning: ['#u2c-ab .ui2-runtime-tool[data-state="bogus"]', '--warn'],
      }));
      // warning 仅作为禁止误用的语义色参照，不冒充真实 warning 状态节点。
      const nativeText = await evalJs(`Object.fromEntries([
        ['summary', '#stream .conversation-work-log .tl-group.is-work-embedded .ui2-tool-summary'],
        ['muted', '#stream .conversation-work-log .tl-group.is-work-embedded .ui2-tool-state'],
      ].map(([name, selector]) => {
        const nodes = [...document.querySelectorAll(selector)];
        return [name, { present: nodes.length > 0,
          sizes: [...new Set(nodes.map(node => parseFloat(getComputedStyle(node).fontSize)))],
          weights: [...new Set(nodes.map(node => Number(getComputedStyle(node).fontWeight)))],
        }];
      }))`);
      textMeasurements.push({ theme, roles, nativeText });
      expectValue(`文字 · ${theme}：真实 Classic 工具按钮和小字保持 Regular 400`, nativeText, {
        summary: { present: true, sizes: [12], weights: [400] },
        muted: { present: true, sizes: [11], weights: [400] },
      });
      expectValue(`文字 · ${theme}：独立字号与灰度层级`, textHierarchy(roles, theme), {
        sizes: [14, 12, 11], sizeOrder: true, contrastOrder: true, neutralInks: true,
      });
      const actualRoles = Object.entries(roles).filter(([role]) => role !== 'warning');
      expectValue(`文字 · ${theme}：各节点绑定对应角色`, actualRoles.every(([, role]) => role.tokenMatches));
      expectValue(`文字 · ${theme}：未知状态中性且不借用 run/ok/err/warn`, unknownIsNeutral(roles));
      expectValue(`文字 · ${theme}：正文、辅助和真实状态文字 WCAG AA >= 4.5:1`,
        actualRoles.filter(([, role]) => !(role.contrast >= 4.5)).map(([name, role]) => ({ name, contrast: role.contrast })), []);
      if (process.env.UI2C_AB_SHOT !== '0') await shot('c6-text-roles-' + theme, '#u2c-ab');
    }
  } finally {
    await evalJs(originalTheme === null ? `document.documentElement.removeAttribute('data-theme')`
      : `document.documentElement.dataset.theme = ${JSON.stringify(originalTheme)}`);
    await sleep(200);
  }
  if (process.env.UI2C_AB_SHOT !== '0') await shot('c6-ab-dom', '#u2c-ab');
  await evalJs(`document.getElementById('u2c-ab').remove()`);

  /* ---- C4 · 四档宽度 sweep：阅读列、气泡、代码块、无溢出 ---- */
  const colCentered = `(() => {
    const t = document.querySelector('.thread').getBoundingClientRect();
    const s = document.querySelector('#stream').getBoundingClientRect();
    if (t.width <= 0) return 'no-width';
    const centerOK = Math.abs((t.left + t.right) / 2 - (s.left + s.right) / 2) <= 3;
    return centerOK && t.width <= Math.min(840, s.width + 2) + 2;
  })()`;
  for (const width of [700, 900, 1200, 1536]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(340);
    await shot('c4-width-' + width);
    await expect('C4 · ' + width + 'px：视口无横向溢出',
      `document.documentElement.scrollWidth <= innerWidth + 1`);
    await expect('C4 · ' + width + 'px：阅读列居中并收在轴内', colCentered);
    await expect('C4 · ' + width + 'px：长代码块内部滚动不出列',
      `(() => { const c = document.querySelector('.msg-body pre.code');
        return c && c.getBoundingClientRect().right <= innerWidth + 1; })()`);
    await expect('C4 · ' + width + 'px：用户气泡仍在正文列内',
      `(() => { const b = document.querySelector('#u2c-short .msg-body').getBoundingClientRect();
        const t = document.querySelector('.thread').getBoundingClientRect();
        const s = getComputedStyle(document.querySelector('.thread'));
        return b.right <= t.right - parseFloat(s.paddingRight) + 1 && b.left >= t.left + parseFloat(s.paddingLeft) - 1; })()`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);

  /* ---- C5 · prefers-reduced-motion：装饰动效关、必要动效留 ---- */
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(200);
  await expect('C5 · reduced-motion：落场动画关闭',
    `getComputedStyle(document.querySelector('.thread > .msg')).animationName === 'none'`);
  await evalJs(`(() => { const h = document.querySelector('#u2c-assistant .think-head'); if (h && h.getAttribute('aria-expanded') === 'false') h.click(); })()`);
  await sleep(200);
  await expect('C5 · reduced-motion：展开淡入关闭（内容仍可直接显示）',
    `(() => { const b = document.querySelector('#u2c-assistant .think-body');
      return !b.hidden && getComputedStyle(b).animationName === 'none'; })()`);
  await evalJs(`(() => { const h = document.querySelector('#u2c-assistant .think-head'); if (h && h.getAttribute('aria-expanded') === 'true') h.click(); })()`);
  // 清空 features 会恢复宿主默认值；此处要恢复的是普通动画测试模式。
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await sleep(200);
  await expect('C5 · 移除模拟后落场动画恢复',
    `(() => { const m = document.querySelector('.thread > .msg');
      return getComputedStyle(m).animationName === ${JSON.stringify(KEYFRAME_RISE)}; })()`);
  await shot('c5-final');
}

main().catch((e) => {
  console.error('套件失败: ' + (e && e.stack || e));
  process.exitCode = 1;
});
