/* 开发模式（node server.js）的静态资源回归测试。
 *
 * 为什么单独测这个：资源访问层（lib/assets.js）有两种模式 ——
 * SEA 下资源内嵌、开发时读磁盘。SEA 那条路有 exe-check.cjs 盯着，
 * 开发这条路却一直没人管，结果 ROOT 算错成 lib/ 之后，
 * 所有静态资源静默变成 404：jsdom 测试是直接读文件的、看不出来，
 * 视觉夹具自己托管 public/、也看不出来，只有真跑一次服务才会暴露。
 *
 * 所以这里就干一件事：起真的服务，把关键静态资源挨个取一遍。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.TEST_PORT || 7791);
const BASE = `http://127.0.0.1:${PORT}`;

/* 数据目录必须显式隔离。
 *
 * 不设 PI_GUI_DATA 时 server.js 会把数据目录算成「代码所在目录」（就是仓库根），
 * 于是这个测试会去读**开发机上的** `projects.json` —— 那份文件里记着上次打开的
 * 项目，`resolveInitialCwd()` 会把它当成初始 cwd，接着 rpc-bridge 就**真的把 pi
 * 拉起来**（实测：`bridge_status: starting, args:["--mode","rpc","--continue"]`）。
 * 结果是跑一次静态资源测试就顺手启动了开发者的真实 pi 会话。
 *
 * 在 CI 上这件事碰巧不会发生（`projects.json` 被 gitignore，干净检出里没有），
 * 但「靠一个未跟踪的本地文件碰巧不触发」不算隔离。显式指到临时目录 + PI_CWD 置空
 * 之后，行为在任何机器上都一样。
 *
 * PI_BIN 指到一个不存在的命令是双保险：即使将来有人把 PI_CWD 加回来，
 * 重试循环也只会立刻失败，不会真去拉起一个 pi 会话（同 tests/git.cjs 的做法）。 */
const fixture = require('./fixtures/visual-replies-support.cjs');
const DATA = fixture.createWorld({ manualCleanup: true });
function serverEnv(world, port, switches = {}) {
  return { ...fixture.childEnvironment(world), PORT: String(port), PI_CWD: '', PI_BIN: 'pi-gui-test-nonexistent-bin', ...switches };
}

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  const ok = typeof cond === 'function' ? cond() : cond;
  if (ok === true) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (ok ? '  → ' + ok : extra ? '  → ' + extra : ''));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReady(ms = 20000, base = BASE) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + '/');
      if (r.status) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  return false;
}

// All three fixtures launch Node directly with no selected project. Stop only
// the ChildProcess we spawned. A PID or a PPID-derived tree is not ownership.
async function closeFixture(child, dir) {
  const { waitForExit } = require('./fixtures/visual-replies-functional-support.cjs');
  if (child.exitCode === null && child.signalCode === null) child.kill();
  if (!await waitForExit(child, 5000)) {
    check('fixture server exited before removing its TEMP directory', false, '直接子进程未确认退出，保留临时目录');
    child.unref(); child.stdout?.unref?.(); child.stderr?.unref?.(); return;
  }
  await fs.promises.rm(fixture.validateWorld(dir), { recursive: true, force: true, maxRetries: 3 });
}

(async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: serverEnv(DATA, PORT),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  server.stdout.on('data', (d) => (out += d));
  server.stderr.on('data', (d) => (out += d));

  try {
    check('服务能起来', await waitReady(), out.slice(0, 300));

    /* 隔离守卫：这个测试必须跑在「没有项目」的状态下。
     * 一旦有人把 PI_GUI_DATA / PI_CWD 去掉，server.js 就会去读开发机上的
     * projects.json、把上次的项目当初始 cwd，进而真的拉起 pi —— 这条断言
     * 会在那一步之前就红掉。 */
    check('隔离：没有读到开发机上的 projects.json（工作目录为空）', () =>
      /工作目录: （未选择/.test(out) || out.slice(0, 300));

    const get = async (p) => {
      const r = await fetch(BASE + p);
      const body = await r.text();
      return { status: r.status, body, type: r.headers.get('content-type') || '' };
    };

    /* P6：供应商管理与密钥输入默认开启；但 Web/普通后端没有直属私桥，
     * 管理快照必须仍报告密钥输入不可用。 */
    const management = await get('/api/provider-management');
    check('供应商管理默认开启且 Web 不获得密钥输入', () => {
      try {
        const body = JSON.parse(management.body);
        if (management.status !== 200 || body.ok !== true) return `状态 ${management.status} ${management.body.slice(0, 120)}`;
        if (body.capabilities?.rawKeyInput !== false || body.capabilities?.keyStaging !== false) {
          return `密钥能力未关闭: ${JSON.stringify(body.capabilities)}`;
        }
        return true;
      } catch { return `非 JSON: ${management.body.slice(0, 120)}`; }
    });

    const index = await get('/');
    check('根路径 200', () => index.status === 200 || '状态 ' + index.status);
    check('根路径是 HTML', () => index.type.includes('text/html') || index.type);
    check('根路径内容正确', () => index.body.includes('<title>Pi GUI</title>') || '没有标题');
    check('根路径不是 404 兜底', () => index.body !== 'Not found' || '返回了 Not found');

    // 这两个正是 ROOT 算错时最先挂掉的东西
    const css = await get('/styles.css');
    check('styles.css 200', () => css.status === 200 || '状态 ' + css.status);
    check('styles.css 有内容', () => css.body.length > 5000 || '只有 ' + css.body.length + ' 字节');
    // 护栏：[hidden]{display:none !important} 一旦被删掉，
    // .modal / .btn-stop / .attach-tray 这些自带 display 的组件就会「藏不住」，
    // 而 jsdom 测不出来（它不套用外部样式表）。所以在这里盯着。
    check(
      'styles.css 保留了 [hidden] 兜底规则',
      () => /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/.test(css.body) || '缺少 [hidden]{display:none !important}'
    );
    /* 二次确认层必须压在其他弹层之上。
     * 它经常盖在「文件变更」面板上（在面板里点撤销），层级搞反的话确认框会被
     * 面板挡住 —— 而 jsdom 不算层叠，这条只能在真样式表上验。 */
    check('styles.css 里确认层的 z-index 高于普通弹层', () => {
      const z = (sel) => {
        const m = css.body.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{[^}]*z-index\\s*:\\s*(\\d+)'));
        return m ? Number(m[1]) : NaN;
      };
      const base = z('.modal');
      const confirm = z('.modal.confirm');
      return (Number.isFinite(base) && Number.isFinite(confirm) && confirm > base) || `.modal=${base} .modal.confirm=${confirm}`;
    });
    /* 深色滚动条：这一轮把它收成了一条**全局**规则（以前是「一个容器一个补丁」，
     * 诊断 / 扩展与 Skills 那几栏全都漏掉了，深色界面里冒出亮白滚动条）。
     * jsdom 不套用外部样式表、也不画滚动条，所以只能在这里盯样式表本身。
     *
     * 先去掉注释再解析规则 —— 注释里写着「不要用 scrollbar-width:none」，
     * 不剥注释的话这条守卫会被自己的说明文字判红。 */
    const cssClean = css.body.replace(/\/\*[\s\S]*?\*\//g, '');
    const cssRules = [...cssClean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
    const rulesFor = (re) => cssRules.filter((r) => re.test(r.sel));

    check('styles.css 有全局主题滚动条规则（不再只给个别容器打补丁）', () => {
      const globalBar = rulesFor(/^::-webkit-scrollbar$/);
      if (!globalBar.length) return '缺少不带选择器前缀的全局 ::-webkit-scrollbar';
      const thumb = rulesFor(/^::-webkit-scrollbar-thumb$/);
      if (!thumb.length) return '缺少全局 ::-webkit-scrollbar-thumb';
      if (!/background-color\s*:\s*var\(--ui-scrollbar\)/i.test(thumb[0].body)) return thumb[0].body.trim();
      const tokens = fs.readFileSync(path.join(ROOT, 'public/tokens.css'), 'utf8');
      if ([...tokens.matchAll(/--ui-scrollbar:\s*[^;]+;/g)].length !== 2) return '缺少明暗滚动条 Token';
      return (/width\s*:\s*10px/.test(globalBar[0].body) && /height\s*:\s*10px/.test(globalBar[0].body)) ||
        globalBar[0].body.trim();
    });
    /* 横向滚动条也要深色（只有 width 没有 height 时横向那条仍是默认亮条）。 */
    check('styles.css 的滚动条规则同时覆盖横向', () => {
      const bar = rulesFor(/^::-webkit-scrollbar$/)[0];
      return Boolean(bar && /height\s*:\s*10px/.test(bar.body)) || '横向滚动条没覆盖';
    });
    /* 普通滚动区不许用「干脆不显示滚动条」来糊弄。唯一例外是会话左侧导航：
     * 它本身只有 24px 宽，超长会话需要在 280px 高的窄条内滚动；若展示原生
     * 滚动条会吃掉命中区并破坏这条导航的纤细形态。局部例外必须由选择器钉死，
     * 避免全局样式再次被一并隐藏。 */
    check('styles.css 只允许会话导航隐藏自身滚动条', () => {
      const hidden = cssRules.filter((r) =>
        /scrollbar-width\s*:\s*none/i.test(r.body) && r.sel !== '.convo-nav');
      return !hidden.length ||
        hidden.map((r) => `${r.sel} { ${r.body.trim()} }`).join(' | ');
    });
    check('styles.css 为不支持 webkit 伪元素的内核留了兜底', () =>
      /@supports\s+not\s+selector\(::-webkit-scrollbar\)/.test(cssClean) || '缺少 @supports 兜底');
    /* 删掉重复补丁之后，弹层里那条仍然由全局规则覆盖（不能出现「补丁删了、
     * 全局规则又没覆盖到」的空档）。 */
    check('styles.css 弹层滚动条仍被全局规则覆盖（且没有留下重复补丁）', () =>
      (!/\.modal-card::-webkit-scrollbar\s*[,{]/.test(cssClean) && rulesFor(/^::-webkit-scrollbar-thumb$/).length > 0) ||
      '要么还留着旧的重复补丁，要么全局规则不见了');

    // The caption buttons no longer paint an opaque patch. Verify that the CSS
    // header resolves to its canvas in both themes, and that the native window
    // still has an opaque backing. theme.cjs tests the actual overlay options.
    const stylesheet = await get('/tokens.css');
    check('两主题的 CSS 顶栏随画布，独立原生窗口保持不透明', () => {
      if (stylesheet.status !== 200) return 'tokens.css 未送达';
      const { JSDOM } = require('jsdom');
      const { resolvedToken } = require('./fixtures/resolved-theme-token.cjs');
      const { THEME_PALETTE } = require('../electron/theme.cjs');
      const dom = new JSDOM('<style></style>');
      try {
        const doc = dom.window.document;
        doc.querySelector('style').textContent = stylesheet.body;
        return ['dark', 'light'].every(mode => {
          doc.documentElement.dataset.theme = mode;
          const header = resolvedToken(dom.window, '--titlebar');
          return header === resolvedToken(dom.window, '--ui-canvas')
            && (mode === 'dark' ? /^#(?:000|000000)$/i.test(header) : header === 'oklch(99.2% 0 0)')
            && THEME_PALETTE[mode].background === (mode === 'dark' ? '#000000' : '#ffffff');
        }) || 'CSS 画布或原生窗口底色漂移';
      } finally { dom.window.close(); }
    });
    check('stage-head 有明确背景（不靠 .stage 透上来）且抬在正文之上', () => {
      const hit = rulesFor(/(^|,)\s*\.stage-head\s*$/).find((r) => /background\s*:/.test(r.body));
      if (!hit) return '没有任何一条 .stage-head 规则声明 background';
      if (!/background\s*:\s*var\(--titlebar\)/.test(hit.body)) return '背景不是 --titlebar：' + hit.body.trim().slice(0, 80);
      return (/position\s*:\s*relative/.test(hit.body) && /z-index\s*:\s*\d+/.test(hit.body)) || hit.body.trim().slice(0, 80);
    });
    /* .stage 必须是 overflow:clip —— hidden 会让它变成「可被脚本滚动的滚动容器」，
     * scrollIntoView 就能把整个 workspace 推上去（顶栏被推出视口）。
     * 这条是那一轮「标题栏偶发消失」的真正根因，写死在样式表上。 */
    check('styles.css 里 .stage 用 overflow:clip（不是可被脚本滚动的 hidden）', () => {
      const hits = rulesFor(/(^|,)\s*\.stage\s*$/);
      if (!hits.length) return '缺少 .stage';
      const hidden = hits.find((r) => /overflow\s*:\s*hidden/.test(r.body));
      if (hidden) return '.stage 被覆盖回 overflow:hidden';
      return hits.some((r) => /overflow\s*:\s*clip/.test(r.body)) || hits.map((r) => r.body.trim().slice(0, 60)).join(' | ');
    });
    /* 分支弹层的「标题/说明/按钮固定 + 只有树体滚动」。
     * 少了它整张卡片滚，节点一多底部按钮就被滚出可视区。 */
    check('styles.css 有分支弹层的固定头尾布局', () => {
      const m = css.body.match(/\.modal-card\.tree-modal\s*\{([^}]*)\}/);
      if (!m) return '缺少 .modal-card.tree-modal';
      return (/display\s*:\s*flex/.test(m[1]) && /overflow\s*:\s*hidden/.test(m[1])) || m[1].trim();
    });
    // The old diagnostics modal is gone. The central settings page owns the
    // scrollport; a second clipped body would make export controls unreachable.
    const logsCss = await get('/ui5-logs.css');
    check('统一日志与诊断页面的样式可加载，正文交给设置详情区滚动', () => {
      const detail = rulesFor(/(^|,)\s*\.work-surface\.settings-detail\s*$/);
      if (!detail.some(r => /overflow-y\s*:\s*auto/.test(r.body))) return '设置详情没有纵向滚动区';
      const body = logsCss.body.match(/\.settings-detail-card\s+\.ui5-logs-body\s*\{([^}]*)\}/);
      return (logsCss.status === 200 && logsCss.type.includes('text/css') && body && /overflow\s*:\s*visible/.test(body[1])) || '日志正文不应再裁切或独立滚动';
    });
    check('主页面仅提供一个日志与诊断按钮', () => {
      const { JSDOM } = require('jsdom');
      const doc = JSDOM.fragment(index.body);
      return doc.querySelectorAll('#navLogs').length === 1 && !doc.querySelector('#navDiagnostics') &&
        doc.querySelector('#globalMoreMenu button#navLogs:not([hidden]) > span')?.textContent.trim() === '日志与诊断';
    });

    /* 前端是原生 ES Module：app.js 只是入口，真正的代码在同目录的一堆模块里
     * （含 public/ui/ 子目录）。所以这里不能只看 app.js 的大小 ——
     * 要顺着 import 把整张图走一遍，逐个确认能被静态托管出去。
     * 嵌套路径（/ui/modal.js）和 SEA 内嵌资源都是新的失败面，值得盯。 */
    for (const [asset, mime] of [['/tokens.css', 'text/css'], ['/theme-init.js', 'javascript'], ['/theme.js', 'javascript']]) {
      const response = await get(asset);
      check(asset + ' 可独立加载且 MIME 正确', () => response.status === 200 && response.type.includes(mime) && !response.body.trimStart().startsWith('<'));
    }
    // Preview assets need the production static route, not just the visual
    // harness. Streaming WASM compilation requires application/wasm.
    for (const [asset, mime] of [
      ['/vendor/file-preview/pdf/wasm/jbig2.wasm', 'application/wasm'],
      ['/vendor/file-preview/fonts/KaTeX_Main-Regular.woff2', 'font/woff2'],
      ['/vendor/file-preview/fonts/KaTeX_Main-Regular.woff', 'font/woff'],
      ['/vendor/file-preview/fonts/KaTeX_Main-Regular.ttf', 'font/ttf'],
    ]) {
      const response = await fetch(BASE + asset);
      const bytes = Buffer.from(await response.arrayBuffer());
      check(asset + ' 以正确 MIME 提供原始字节', () => response.status === 200
        && response.headers.get('content-type') === mime && bytes.equals(fs.readFileSync(path.join(ROOT, 'public', asset.slice(1)))));
    }
    const js = await get('/app.js');
    check('app.js 200', () => js.status === 200 || '状态 ' + js.status);
    check('app.js 不是 HTML 兜底', () => !js.body.includes('<title>') || '返回了 HTML');
    check('app.js 是模块入口（含 import）', () => /^\s*import\s/m.test(js.body) || '没看到 import 语句');

    const seen = new Set();
    const queue = ['/app.js'];
    const specRe = /^\s*import\s*\{[\s\S]*?\}\s*from\s*['"](\.[^'"]+)['"]/gm;
    let total = 0;
    const bad = [];

    while (queue.length) {
      const p = queue.shift();
      if (seen.has(p)) continue;
      seen.add(p);

      const r = await get(p);
      if (r.status !== 200) {
        bad.push(`${p} → ${r.status}`);
        continue;
      }
      if (r.body.includes('<title>')) {
        bad.push(`${p} → 返回了 HTML`);
        continue;
      }
      total += r.body.length;

      // 相对说明符 → 绝对路径（只用到 './x.js' 与 '../y.js' 两种，够用）
      const dir = p.replace(/\/[^/]*$/, '');
      for (const m of r.body.matchAll(specRe)) {
        const parts = (dir + '/' + m[1]).split('/');
        const stack = [];
        for (const seg of parts) {
          if (!seg || seg === '.') continue;
          if (seg === '..') stack.pop();
          else stack.push(seg);
        }
        queue.push('/' + stack.join('/'));
      }
    }

    check('前端模块图能全部取到', () => (bad.length ? bad.join(', ') : true));
    check(`模块图共 ${seen.size} 个文件`, () => seen.size >= 10 || '只取到 ' + seen.size + ' 个');
    check('模块图总量够大（不是空壳）', () => total > 50000 || '合计只有 ' + total + ' 字节');

    const missing = await get('/nope-does-not-exist.js');
    check('不存在的文件返回 404', () => missing.status === 404 || '状态 ' + missing.status);
  } finally {
    await closeFixture(server, DATA);
  }

  /* P6 回滚：只关闭密钥输入（PI_GUI_PROVIDER_KEY_INPUT=0）不能连管理页
   * 一起关掉。非秘密的供应商管理必须继续可用，能力快照保持 false。 */
  const KEY_OFF_PORT = PORT + 2;
  const KEY_OFF_BASE = `http://127.0.0.1:${KEY_OFF_PORT}`;
  const KEY_OFF_DATA = fixture.createWorld({ manualCleanup: true });
  const keyOff = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: serverEnv(KEY_OFF_DATA, KEY_OFF_PORT, { PI_GUI_PROVIDER_KEY_INPUT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let keyOffOut = '';
  keyOff.stdout.on('data', d => (keyOffOut += d));
  keyOff.stderr.on('data', d => (keyOffOut += d));
  try {
    check('只关闭密钥输入时服务仍能起来', await waitReady(20000, KEY_OFF_BASE), keyOffOut.slice(0, 300));
    const keyOffPm = await fetch(KEY_OFF_BASE + '/api/provider-management');
    const keyOffBody = await keyOffPm.json().catch(() => null);
    check('只关闭密钥输入时管理接口仍可用', () => keyOffPm.status === 200 || `状态 ${keyOffPm.status}`);
    check('只关闭密钥输入时能力快照不授予秘密输入', () => {
      const capabilities = keyOffBody?.capabilities || {};
      return (capabilities.keyStaging !== true && capabilities.nativeCredentialPersistence !== true
        && capabilities.privateDesktopBridge !== true) || JSON.stringify(capabilities);
    });
    const keyOffLegacy = await fetch(KEY_OFF_BASE + '/api/providers');
    check('只关闭密钥输入时旧供应商路由仍可用', () => keyOffLegacy.status === 200 || `状态 ${keyOffLegacy.status}`);
  } finally {
    await closeFixture(keyOff, KEY_OFF_DATA);
  }

  /* P6 回滚：显式 PI_GUI_PROVIDER_MANAGEMENT=0 必须关闭管理路由，而旧
   * /api/providers 兼容入口继续可用。用独立的临时数据目录与端口。 */
  const OFF_PORT = PORT + 1;
  const OFF_BASE = `http://127.0.0.1:${OFF_PORT}`;
  const OFF_DATA = fixture.createWorld({ manualCleanup: true });
  const off = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: serverEnv(OFF_DATA, OFF_PORT, { PI_GUI_PROVIDER_MANAGEMENT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let offOut = '';
  off.stdout.on('data', d => (offOut += d));
  off.stderr.on('data', d => (offOut += d));
  try {
    check('显式关闭后服务仍能起来', await waitReady(20000, OFF_BASE), offOut.slice(0, 300));
    const offPm = await fetch(OFF_BASE + '/api/provider-management');
    const offPmBody = await offPm.text();
    check('显式关闭供应商管理回滚生效', () => {
      try {
        const body = JSON.parse(offPmBody);
        return (offPm.status === 422 && body.code === 'unsupported') || `状态 ${offPm.status} ${offPmBody.slice(0, 120)}`;
      } catch { return `非 JSON: ${offPmBody.slice(0, 120)}`; }
    });
    const offLegacy = await fetch(OFF_BASE + '/api/providers');
    check('显式关闭后旧供应商路由仍可用', () => offLegacy.status === 200 || `状态 ${offLegacy.status}`);
  } finally {
    await closeFixture(off, OFF_DATA);
  }

  console.log('');
  console.log(`${pass}/${pass + fail} 通过`);
  // 用 exitCode 让 Node 自己收尾，别 process.exit —— 那会在 undici 句柄
  // 还在关闭时硬切，Windows 上会吐一句 libuv 断言，看着像崩了。
  process.exitCode = fail ? 1 : 0;
  // 兜底：万一子进程的管道还挂着，800ms 后强制收场，别让测试卡住
  setTimeout(() => process.exit(process.exitCode), 800);
})().catch((e) => {
  console.error('失败：' + e.message);
  process.exit(1);
});
