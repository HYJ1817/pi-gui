/* MCP 管理 / 市场页面的真实 Chromium 截图取证。
 *
 * 页面仍由 tests/visual-harness.cjs 提供脚本数据，不写用户的 mcp.json，
 * 也不访问 Registry。这里只补 MCP 管理页需要的三个夹具端点，然后走真实
 * 前端渲染路径截图 —— jsdom 不做布局，不能替代这一步。
 *
 * 用法：node tests/mcp-visual.cjs
 *       MCP_MARKET_PAGINATION=1 node tests/mcp-visual.cjs   # 额外截 Registry 分页
 *       MCP_MARKET_PAGINATION=1 MCP_MARKET_PROGRESS=1 node tests/mcp-visual.cjs
 *                                                           # 额外截首次加载进度
 *       MCP_VISUAL_MATRIX=1 node tests/mcp-visual.cjs    # 1320×820 / 700×600，深浅主题
 * 产物：.shots/mcp/{01-management,02-add-modal,03-market}.png
 *       MCP_MARKET_PAGINATION=1 时另有 05-market-page{1,2,9}.png 与 05d-market-narrow.png
 *       MCP_MARKET_PROGRESS=1 时另有 06-market-loading.png / 06b-market-loaded.png
 * 只用于验收取证，不属于 npm test 的 canonical 链。
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.shots', 'mcp');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.CDP_PORT || 9225);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-mcp-shot-'));

  const harness = spawn(process.execPath, [path.join(ROOT, 'tests', 'visual-harness.cjs')], {
    cwd: world,
    env: { ...process.env, HARNESS_PORT: '0', VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const harnessErrors = [];
  harness.stderr.on('data', (c) => harnessErrors.push(String(c)));
  const origin = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('视觉夹具启动超时：' + harnessErrors.join(''))), 15000);
    harness.stdout.on('data', (c) => {
      buf += c;
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    });
    harness.on('exit', (code) => { clearTimeout(timer); reject(new Error(`视觉夹具提前退出（${code}）：${harnessErrors.join('')}`)); });
  });

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-component-update', '--disable-background-networking',
    '--disable-default-apps', '--metrics-recording-only', '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(world, 'chrome')}`,
    '--window-size=1440,960', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let targets = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      targets = await r.json();
      if (targets.some((t) => t.type === 'page')) break;
    } catch { /* 还没起来 */ }
  }
  const page = targets && targets.find((t) => t.type === 'page');
  if (!page) throw new Error('拿不到 DevTools page target');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || '未知异常');
    }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const n = ++id;
    pending.set(n, res);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  };
  const waitFor = async (expression, label, timeout = 15000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await evalJs(expression)) return;
      await sleep(100);
    }
    throw new Error(`等待超时：${label}`);
  };
  const shot = async (name) => {
    await sleep(250);
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(OUT, name + '.png');
    fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    console.log('截图: ' + path.relative(ROOT, file));
  };
  const click = (selector) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到 ${selector.replace(/'/g, "\\'")}');
    el.click();
    return true;
  })()`);
  const setValue = (selector, value) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到字段 ${selector.replace(/'/g, "\\'")}');
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

  const closeChrome = () => { try { chrome.kill(); } catch { /* ignore */ } };
  const closeHarness = () => { try { harness.kill(); } catch { /* ignore */ } };
  const cleanup = () => { closeChrome(); closeHarness(); };
  process.on('exit', cleanup);

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: origin + '/' });
    await waitFor(`document.readyState === 'complete' && !!document.getElementById('navMcp')`, '应用外壳');

    await evalJs(`document.getElementById('navMcp').click()`);
    await waitFor(`!!document.querySelector('.mcp-page-inner') && !document.querySelector('.mcp-loading')`, 'MCP 管理页');
    await waitFor(`document.querySelectorAll('.mcp-server').length >= 4`, '服务器列表');
    const title = await evalJs(`document.querySelector('.mcp-page-title, .settings-page-title')?.textContent || ''`);
    if (!title.includes('MCP')) throw new Error('MCP 管理页标题不对：' + title);
    if (await evalJs(`document.getElementById('navMcp').classList.contains('is-active')` ) !== true) {
      throw new Error('左侧导航没有投影到 navMcp');
    }
    await shot('01-management');

    await click('.mcp-page-actions button.primary');
    await waitFor(`!document.getElementById('modal').hidden && !!document.querySelector('[data-field="name"]')`, '新增表单');
    await setValue('[data-field="name"]', 'playwright');
    await setValue('[data-field="description"]', '用无障碍树驱动浏览器：导航、点击、填表、截图。');
    await click('[data-field="add-arg"]');
    await waitFor(`!!document.querySelector('[data-field="args-0"]')`, '第一个参数');
    await setValue('[data-field="args-0"]', '-y');
    await click('[data-field="add-arg"]');
    await waitFor(`!!document.querySelector('[data-field="args-1"]')`, '第二个参数');
    await setValue('[data-field="args-1"]', '@playwright/mcp@latest');
    await click('[data-field="add-env"]');
    await waitFor(`!!document.querySelector('[data-field="env-key-0"]')`, '环境变量行');
    await setValue('[data-field="env-key-0"]', 'BROWSER_HEADLESS');
    await setValue('[data-field="env-value-0"]', 'true');
    await setValue('[data-field="timeout"]', '30');
    await evalJs(`(() => { const b = document.querySelector('#modalCard .mcp-modal-body'); if (b) b.scrollTop = 0; return true; })()`);
    /* 表单比列表页长；用更高的视口截完整弹层，避免只看到上半个表单。 */
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1180, deviceScaleFactor: 1, mobile: false });
    await shot('02-add-modal');
    /* 表单内容超过弹层最大高度，第二张记录滚动后的环境变量 / 高级区。 */
    await evalJs(`(() => { const b = document.querySelector('#modalCard .mcp-modal-body'); if (b) b.scrollTop = b.scrollHeight; return true; })()`);
    await shot('02-add-modal-lower');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });

    await evalJs(`document.querySelector('#modalCard .mcp-modal-head .mcp-icon-btn')?.click()`);
    /* 表单已填写：关闭会先确认放弃修改。 */
    await waitFor(`document.getElementById('modal').hidden || !document.getElementById('confirmLayer').hidden`, '关闭表单或放弃确认');
    await evalJs(`[...document.querySelectorAll('#confirmCard button')].find((b) => b.textContent.trim() === '放弃修改')?.click() ?? true`);
    await waitFor(`document.getElementById('modal').hidden`, '关闭表单');
    await click('.mcp-page-actions button[data-focus-key="market"]');
    await waitFor(`!!document.querySelector('.mcp-market-page .mcp-market-card:not(.is-skeleton)')`, 'MCP 市场');
    await waitFor(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length >= 9`, '市场卡片');
    await shot('03-market');
    if (process.env.MCP_MARKET_PROXY === '1') {
      await click('[data-focus-key="source:registry"]');
      await waitFor(`!!document.querySelector('.mcp-market-page .mcp-banner.is-info')`, '代理线路说明');
      await shot('03b-market-proxy');
      await click('[data-focus-key="source:builtin"]');
      await waitFor(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length >= 9`, '切回内置精选');
    }
    if (process.env.MCP_MARKET_STALE === '1') {
      await click('[data-focus-key="source:registry"]');
      await waitFor(`!!document.querySelector('.mcp-market-page .mcp-market-refresh-note.is-warn')`, '旧缓存状态行');
      const stale = await evalJs(`(() => {
        const node = document.querySelector('.mcp-market-refresh-note');
        const style = getComputedStyle(node);
        return {
          text: node.textContent,
          banner: node.classList.contains('mcp-banner'),
          background: style.backgroundColor,
          borderLeft: style.borderLeftWidth,
          height: Math.round(node.getBoundingClientRect().height),
        };
      })()`);
      if (!stale.text.includes('正在显示上次成功加载的缓存')) {
        throw new Error('旧缓存状态行缺少说明：' + JSON.stringify(stale));
      }
      if (stale.text.includes('fixture') || stale.text.includes('诊断细节')) {
        throw new Error('界面暴露了诊断细节：' + stale.text);
      }
      if (stale.banner || stale.background !== 'rgba(0, 0, 0, 0)' || stale.borderLeft !== '0px') {
        throw new Error('旧缓存状态仍被画成横幅：' + JSON.stringify(stale));
      }
      await shot('03c-market-stale');
      await click('[data-focus-key="source:builtin"]');
      await waitFor(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length >= 9`, '切回内置精选');
    }
    if (process.env.MCP_MARKET_PROGRESS === '1') {
      await click('[data-focus-key="source:registry"]');
      await waitFor(
        `document.querySelector('.mcp-market-loading-note')?.textContent.includes('已显示 144 条')`,
        '完整目录边加载边显示',
      );
      const note = await evalJs(`document.querySelector('.mcp-market-loading-note')?.textContent || ''`);
      if (!note.includes('第 2 页')) throw new Error('加载提示缺少页数：' + note);
      if (await evalJs(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length !== 24`)) {
        throw new Error('边加载边显示时没有先渲染已获取的 24 条');
      }
      await shot('06-market-loading');
      await waitFor(
        `!document.querySelector('.mcp-market-loading-note')`,
        '完整目录加载完成',
      );
      const summary = await evalJs(`document.querySelector('.mcp-pagination-summary')?.textContent || ''`);
      if (!summary.includes('第 1 / 9 页') || !summary.includes('共 209 条')) {
        throw new Error('加载完成后没有换成真实总数：' + summary);
      }
      await shot('06b-market-loaded');
      await click('[data-focus-key="source:builtin"]');
      await waitFor(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length >= 9`, '切回内置精选');
    }
    if (process.env.MCP_MARKET_PAGINATION === '1') {
      const pageState = async (label, page, cards) => {
        try {
          await waitFor(
            `(() => {
              const s = document.querySelector('.mcp-pagination-summary')?.textContent || '';
              return s.includes('第 ${page} / 9 页') && s.includes('共 209 条')
                && document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length === ${cards}
                && document.querySelector('.mcp-pagination [aria-current="page"]')?.textContent === '${page}';
            })()`,
            label,
          );
        } catch (err) {
          const seen = await evalJs(`(() => ({
            summary: document.querySelector('.mcp-pagination-summary')?.textContent || '',
            cards: document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length,
            current: document.querySelector('.mcp-pagination [aria-current="page"]')?.textContent || '',
            message: document.querySelector('.mcp-empty p, .mcp-banner')?.textContent || '',
          }))()`);
          throw new Error(`${label} 失败，当前：${JSON.stringify(seen)}`);
        }
      };
      /* 页码在列表底部，截图前把滚动容器推到底，才能同时看到末行卡片和分页。 */
      const scrollToPager = async () => {
        await evalJs(`(() => {
          let el = document.querySelector('.mcp-pagination');
          while (el && el !== document.body) {
            if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)
              && el.scrollHeight > el.clientHeight + 10) { el.scrollTop = el.scrollHeight; return true; }
            el = el.parentElement;
          }
          window.scrollTo(0, document.body.scrollHeight);
          return true;
        })()`);
        await sleep(300);
        /* 页码贴着滚动区末尾，必须确认按钮真的落在视口内，而不是被
         * 46px 顶栏造成的溢出裁掉。 */
        const visible = await evalJs(`(() => {
          const nav = document.querySelector('.mcp-pagination');
          if (!nav) return false;
          const btns = [...nav.querySelectorAll('.mcp-page-btn')];
          return btns.length > 0 && btns.every((b) => {
            const r = b.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight;
          });
        })()`);
        if (!visible) throw new Error('页码按钮不在可视区域内');
      };
      await click('[data-focus-key="source:registry"]');
      await pageState('Registry 第 1 页', 1, 24);
      if (await evalJs(`document.querySelector('[data-focus-key="page:prev"]')?.disabled`) !== true) {
        throw new Error('第 1 页的“上一页”没有禁用');
      }
      await scrollToPager();
      await shot('05-market-page1');
      await click('[data-focus-key="page:2"]');
      await pageState('Registry 第 2 页', 2, 24);
      await scrollToPager();
      await shot('05b-market-page2');
      await click('[data-focus-key="page:9"]');
      await pageState('Registry 第 9 页', 9, 17);
      if (await evalJs(`document.querySelector('[data-focus-key="page:next"]')?.disabled`) !== true) {
        throw new Error('最后一页的“下一页”没有禁用');
      }
      await scrollToPager();
      await shot('05c-market-page9');

      /* 小屏：页码按钮必须换行，不能把分页区撑出横向滚动。jsdom 不做布局，
       * 这条只能在真实 Chromium 里量；只量分页区自身，避免把应用外壳的
       * 响应式问题算到分页头上。700×600 是 Electron 窗口的最小尺寸
       * （electron/main.cjs 的 MIN_W / MIN_H），比这更窄不是受支持的窗口。 */
      await send('Emulation.setDeviceMetricsOverride', {
        width: 700, height: 600, deviceScaleFactor: 1, mobile: false,
      });
      await sleep(300);
      const pagerFit = await evalJs(`(() => {
        const nav = document.querySelector('.mcp-pagination');
        if (!nav) return null;
        const rect = nav.getBoundingClientRect();
        return {
          scrollWidth: nav.scrollWidth,
          clientWidth: nav.clientWidth,
          width: Math.round(rect.width),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          viewport: innerWidth,
          buttons: nav.querySelectorAll('.mcp-page-btn').length,
        };
      })()`);
      if (!pagerFit) throw new Error('小屏下找不到分页区');
      if (pagerFit.scrollWidth > pagerFit.clientWidth + 1) {
        throw new Error('小屏下分页区出现横向溢出：' + JSON.stringify(pagerFit));
      }
      if (pagerFit.left < -1 || pagerFit.right > pagerFit.viewport + 1) {
        throw new Error('小屏下分页区超出视口：' + JSON.stringify(pagerFit));
      }
      await scrollToPager();
      await shot('05d-market-narrow');
      await send('Emulation.setDeviceMetricsOverride', {
        width: 1440, height: 960, deviceScaleFactor: 1, mobile: false,
      });
      await sleep(300);
      await click('[data-focus-key="source:builtin"]');
      await waitFor(`document.querySelectorAll('.mcp-market-card:not(.is-skeleton)').length >= 9`, '切回内置精选');
    }

    /* 安装确认：必须看得见实际会写入的命令、scope 与“敏感值不会显示”边界。 */
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.mcp-market-card .mcp-market-install')].find((b) => !b.disabled);
      if (!btn) throw new Error('没有可安装的卡片');
      btn.click();
      return true;
    })()`);
    await waitFor(`!!document.querySelector('.mcp-install-modal [data-market-preview]')`, '安装确认弹层');
    await evalJs(`(() => { const b = document.querySelector('#modalCard .mcp-modal-body'); if (b) b.scrollTop = 0; return true; })()`);
    await shot('04-install-preview');

    if (process.env.MCP_VISUAL_MATRIX === '1') {
      const metrics = [];
      await click('#modalCard .mcp-modal-head .mcp-icon-btn');
      for (const [width, height] of [[1320, 820], [700, 600]]) {
        for (const theme of ['dark', 'light']) {
          const prefix = `${width}-${theme}`;
          await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await evalJs(`document.documentElement.dataset.theme = '${theme}'`);
          await click('#navMcp');
          await waitFor(`!!document.querySelector('.mcp-server')`, '服务器列表');
          const layout = await evalJs(`(() => {
            const page = document.querySelector('.mcp-page-inner');
            const title = page.querySelector('.settings-page-title');
            const button = page.querySelector('.mcp-page-actions .btn');
            return {
              viewport: [innerWidth, innerHeight, devicePixelRatio],
              theme: document.documentElement.dataset.theme,
              overflow: page.scrollWidth - page.clientWidth,
              title: getComputedStyle(title).fontSize,
              titleWeight: getComputedStyle(title).fontWeight,
              button: button.getBoundingClientRect().height,
            };
          })()`);
          /* MCP 页面保持 main 上的样子：标题沿用设置页的 .settings-page-title（30px / 600）。 */
          if (layout.overflow > 1 || layout.title !== '30px' || layout.titleWeight !== '600' || layout.button !== 32) {
            throw new Error('MCP 布局不符合基线：' + JSON.stringify(layout));
          }
          metrics.push(layout);
          await shot(prefix + '-management');
          await setValue('#mcpServerSearch', 'phase3-no-matches');
          await waitFor(`!document.querySelector('.mcp-server')`, '空搜索结果');
          await shot(prefix + '-empty-search');
          await setValue('#mcpServerSearch', '');
          await evalJs(`document.querySelector('.mcp-page-actions button.primary').focus()`);
          await click('.mcp-page-actions button.primary');
          await waitFor(`!document.getElementById('modal').hidden`, '新增表单');
          await shot(prefix + '-add');
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await waitFor(`document.getElementById('modal').hidden`, 'Escape 关闭表单');
          await waitFor(`document.activeElement?.dataset.focusKey === 'add'`, '新增表单回焦');
          await click('[data-focus-key="market"]');
          await waitFor(`!!document.querySelector('.mcp-market-card:not(.is-skeleton)')`, 'MCP 市场');
          await shot(prefix + '-market');
          if (width === 700) {
            await evalJs(`(() => {
              const fetchFixture = window.fetch;
              window.fetch = (input, ...rest) => {
                if (!String(input).endsWith('/api/mcp/servers')) return fetchFixture(input, ...rest);
                window.fetch = fetchFixture;
                return Promise.resolve(new Response(JSON.stringify({ ok: false, error: '本地连接暂不可用' }), {
                  status: 503, headers: { 'Content-Type': 'application/json' },
                }));
              };
            })()`);
            await click('#navMcp');
            await waitFor(`!!document.querySelector('.mcp-empty.is-error')`, '读取失败');
            await shot(prefix + '-read-error');
            await click('.mcp-empty.is-error .btn');
            await waitFor(`!!document.querySelector('.mcp-server')`, '重试恢复');
          }
        }
      }
      fs.writeFileSync(path.join(OUT, 'matrix.json'), JSON.stringify(metrics, null, 2) + '\n');
    }

    /* 连接失败的详情：Pi 报告的错误（已脱敏）与诊断启动结果。夹具不启动任何命令。 */
    if (process.env.MCP_DIAGNOSE === '1') {
      const diagMetrics = [];
      const closeOverlays = async () => {
        await evalJs(`(() => {
          if (!document.getElementById('confirmLayer')?.hidden) {
            [...document.querySelectorAll('#confirmCard button')].find((b) => b.textContent.trim() === '取消')?.click();
          }
          if (!document.getElementById('modal').hidden) document.querySelector('#modalCard .mcp-modal-head .mcp-icon-btn')?.click();
          return true;
        })()`);
        await waitFor(`document.getElementById('modal').hidden`, '关闭详情');
      };
      await closeOverlays();
      for (const [width, height] of [[1320, 820], [700, 600]]) {
        for (const theme of ['dark', 'light']) {
          const prefix = `07-diagnose-${width}-${theme}`;
          await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await evalJs(`document.documentElement.dataset.theme = '${theme}'`);
          await click('#navMcp');
          await waitFor(`!!document.querySelector('[data-focus-key="detail:user:github"]')`, 'github 行');
          const rowText = await evalJs(`document.querySelector('[data-focus-key="detail:user:github"]').closest('article').textContent`);
          if (!rowText.includes('诊断启动') || rowText.includes('服务退出码未知') || rowText.includes('原文已隐藏')) {
            throw new Error('行内提示不是新文案：' + rowText);
          }
          if (width === 1320 && theme === 'dark') await shot('07-diagnose-row');
          await click('[data-focus-key="detail:user:github"]');
          await waitFor(`!!document.querySelector('.mcp-detail-modal .mcp-detail-output:not([hidden]) code')`, '详情错误输出');
          await shot(prefix + '-error');
          await click('.mcp-detail-modal [data-focus-key="diagnose:user:github"]');
          await waitFor(`!document.getElementById('confirmLayer').hidden && document.getElementById('confirmCard').textContent.includes('诊断启动 github')`, '诊断确认框');
          const confirmText = await evalJs(`document.getElementById('confirmCard').textContent`);
          if (!confirmText.includes('npx -y @modelcontextprotocol/server-github')) throw new Error('确认框没有列出将运行的命令：' + confirmText);
          await shot(prefix + '-confirm');
          await evalJs(`[...document.querySelectorAll('#confirmCard button')].find((b) => b.textContent.trim() === '运行诊断').click()`);
          await waitFor(`(document.querySelector('.mcp-detail-modal .mcp-detail-diagnosis')?.textContent || '').includes('退出码 3')`, '诊断结果');
          const layout = await evalJs(`(() => {
            const modal = document.querySelector('#modalCard');
            const body = modal.querySelector('.mcp-modal-body');
            const blocks = [...modal.querySelectorAll('.mcp-detail-output-text')];
            const rect = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; };
            return {
              viewport: [innerWidth, innerHeight],
              theme: document.documentElement.dataset.theme,
              modal: rect(modal),
              bodyOverflowX: body.scrollWidth - body.clientWidth,
              blocks: blocks.map((b) => ({ ...rect(b), overflowX: b.scrollWidth - b.clientWidth, scrollable: b.scrollHeight > b.clientHeight,
                maxHeight: getComputedStyle(b).maxHeight, whiteSpace: getComputedStyle(b).whiteSpace,
                color: getComputedStyle(b).color, background: getComputedStyle(b).backgroundColor })),
              order: [...body.children].map((c) => c.className.split(' ')[0]).slice(0, 4),
              footWrap: (() => { const f = modal.querySelector('.mcp-modal-foot-actions'); return f.scrollWidth - f.clientWidth; })(),
            };
          })()`);
          if (layout.bodyOverflowX > 1 || layout.footWrap > 1 || layout.blocks.some((b) => b.overflowX > 1)) {
            throw new Error('诊断详情出现横向溢出：' + JSON.stringify(layout));
          }
          if (layout.blocks.length !== 2) throw new Error('应有错误输出与诊断 stderr 两个输出块：' + JSON.stringify(layout));
          if (layout.order[0] !== 'mcp-detail-status' || layout.order[1] !== 'mcp-detail-output' || layout.order[2] !== 'mcp-detail-diagnosis') {
            throw new Error('诊断面没有紧跟状态：' + JSON.stringify(layout.order));
          }
          diagMetrics.push(layout);
          await evalJs(`(() => { const d = document.querySelector('.mcp-detail-modal .mcp-detail-diagnosis'); d.scrollIntoView({ block: 'nearest' }); return true; })()`);
          await shot(prefix + '-result');
          if (width === 1320) {
            /* 键盘：Tab 进入输出滚动区时有可见焦点环。 */
            await evalJs(`document.querySelector('#modalCard .mcp-modal-head .mcp-icon-btn').focus()`);
            for (let i = 0; i < 6; i++) {
              if (await evalJs(`document.activeElement?.classList.contains('mcp-detail-output-text') === true`)) break;
              await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
              await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            }
            if (!(await evalJs(`document.activeElement?.classList.contains('mcp-detail-output-text') === true`))) {
              throw new Error('Tab 到不了输出滚动区：' + await evalJs(`document.activeElement?.outerHTML.slice(0, 120)`));
            }
            const ring = await evalJs(`(() => { const s = getComputedStyle(document.activeElement); return { role: document.activeElement.getAttribute('role'), outline: s.outlineStyle + ' ' + s.outlineWidth, focusVisible: document.activeElement.matches(':focus-visible') }; })()`);
            diagMetrics.push({ theme, focus: ring });
            await shot(prefix + '-focus');
          }
          await closeOverlays();
        }
      }
      fs.writeFileSync(path.join(OUT, 'diagnose-matrix.json'), JSON.stringify(diagMetrics, null, 2) + '\n');
    }

    if (pageErrors.length) throw new Error('页面运行期异常：' + pageErrors.join(' | '));
    console.log('PASS MCP 视觉取证完成');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error('FAIL ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
