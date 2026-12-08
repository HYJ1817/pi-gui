/* Pi GUI 的桌面外壳（Electron 主进程）。
 *
 * 这里刻意做得很薄：窗口、生命周期、进程管理，仅此而已。
 * 真正的服务逻辑一行都不重写 —— 直接复用已经过 16 项打包验证的 SEA 产物
 * （resources/server/pi-gui-server.exe），或者开发时用 ELECTRON_RUN_AS_NODE
 * 跑 server.js 源码。这样「桌面版」和「网页版」跑的是同一份后端，
 * 不会出现两套行为各自漂移。
 *
 * 用 .cjs 而非 .js：根 package.json 是 "type": "module"，
 * Electron 主进程用 CJS 最省事（避免 ESM 主进程的各种边角问题）。
 */
/* 启动前先排掉一个很坑的环境变量。
 *
 * 外部若设了 ELECTRON_RUN_AS_NODE=1，electron.exe 会退化成普通 node：
 * require('electron') 只拿得到 npm 包的路径字符串，于是 app 是 undefined，
 * 报错是「Cannot read properties of undefined (reading 'requestSingleInstanceLock')」
 * —— 完全看不出跟环境变量有关。CI、IDE 插件、部分开发工具会设它，
 * 所以这里摘掉变量把自己重新拉起，而不是让用户对着天书堆栈发愣。 */
if (process.env.ELECTRON_RUN_AS_NODE && process.versions.electron) {
  const { spawn } = require('node:child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, process.argv.slice(1), { env, stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
  return;
}

const { app, BrowserWindow, Menu, Tray, shell, dialog, screen, session, ipcMain, nativeTheme, protocol, powerSaveBlocker } = require('electron');

if (!app || typeof app.whenReady !== 'function') {
  console.error(
    '这个文件必须由 Electron 启动，不能用 node 直接跑。\n' +
      '  开发时：npm run app\n' +
      '  打包后：双击 dist-app/…/Pi GUI.exe'
  );
  process.exit(1);
}
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

/* 端口探测与导航判定抽在 net-probe.cjs —— 那部分是纯逻辑，
 * 抽出来才能在没有 GUI 的环境下直接测（见 tests/electron-guard.cjs）。
 * 身份常量也从那里取，避免两处各写一份写歪。 */
const {
  getJson,
  probe: probeExistingServer,
  waitForBackend,
  isSelfUrl: isSelfUrlOf,
  isSafeExternal,
  isSafeReleaseUrl,
  isSafeWebUrl,
} = require('./net-probe.cjs');

/* Windows 进程身份查询与后端共用同一份实现。
 * 源码模式读 ../lib，打包后 build-app 把它平铺到 resources/app。 */
const processIdentityPath = [
  path.join(__dirname, 'process-identity.cjs'),
  path.join(__dirname, '..', 'lib', 'process-identity.cjs'),
].find((file) => fs.existsSync(file));
const processIdentity = require(processIdentityPath);
/* 后端杀链的身份探测同样走 PowerShell —— 冷机器上第一次探测会超时，
 * 后端进程就杀不动。与 server 启动同款预热，失败静默。 */
try { processIdentity.warmIdentityProbeCache?.(); } catch { /* 预热失败不影响任何判定 */ }

/* 右栏内置浏览器的宿主（WebContentsView）。
 * 它有一套**自己的、更严的**导航策略（远程只准 https、http 只准回环、
 * 不许去 Pi GUI 自己），所以 hardenWebContents 必须把它排除掉 ——
 * 否则右栏存在的意义（访问外站）当场就没了。见 browser-view.cjs 文件头。 */
const { createBrowserController, isBrowserWebContents } = require('./browser-view.cjs');
const { createBrowserAgentHost } = require('./browser-agent-host.cjs');
const { createDesktopTheme } = require('./theme.cjs');
const { createSystemFontIpc } = require('./system-fonts.cjs');
const { createSystemSettings } = require('./system-settings.cjs');
const { createSystemNetwork, updateEndpointPolicy } = require('./system-network.cjs');
const { createSystemProxy } = require('./system-proxy.cjs');
const { createSystemConnectionTest } = require('./system-network-test.cjs');
const { createSessionFetch } = require('./app-update-fetch.cjs');
const { initializeSystemStorage } = require('./system-storage-startup.cjs');
const { createSystemStorageDesktop } = require('./system-storage-desktop.cjs');
const { createSystemMaintenance } = require('./system-maintenance.cjs');
const systemNetworkPolicy = require([path.join(__dirname, 'system-network-policy.cjs'),
  path.join(__dirname, '../lib/system-network-policy.cjs')].find(file => fs.existsSync(file)));
const { PARTITION: BROWSER_PARTITION } = require('./browser-policy.cjs');
const { createRuntimeBrowserHost } = require('./browser-runtime-host.cjs');
const { createBrowserNetworkBoundary } = require('./browser-network-boundary.cjs');
const { createBrowserProfiles } = require('./browser-profiles.cjs');
const { createBrowserAccessStore } = require('./browser-access-store.cjs');
const { createMainLogging, defaultMainLogDir } = require('./logging.cjs');
const { installEnvironmentSetup } = require('./environment-setup.cjs');
const { installExternalFiles } = require('./external-files.cjs');
const { installEditorSettings } = require('./editor-settings.cjs');
const { installAppUpdate } = require('./app-update-desktop.cjs');
/* P2：供应商凭据受限输入窗（CredentialSheet）。协议必须在 app ready 前注册。 */
const { createProviderCredentialDesktop, registerCredentialScheme, PARTITION: CREDENTIAL_SHEET_PARTITION } = require('./provider-credentials.cjs');
const { credentialSheetPage } = require('./provider-credential-page.cjs');
const { desktopQualification } = require('./desktop-qualification.cjs');
/* MCP 市场的系统代理桥。市场请求由后端 Node 进程发起，但系统代理 / PAC /
 * SOCKS5 / TUN 只有 Chromium 网络栈知道怎么判定与连接，所以后端经私有 IPC
 * 把「这条 URL 走哪条线路」和「代理线路上的 GET」交给这里。 */
const { createMarketNetworkBridge } = require('./market-network.cjs');
const { createHtmlArtifactSecurity } = require('./html-artifact-security.cjs');
const { createHtmlPreviewService } = require('./html-preview-service.cjs');

registerCredentialScheme(protocol);

const PORT = Number(process.env.PORT || 7788);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(__dirname, '..');
const htmlPreviewService = createHtmlPreviewService({
  BrowserWindow, session, root: app.isPackaged ? __dirname : ROOT,
  hasSwitch: name => app.commandLine.hasSwitch(name),
});

/* 本进程与后端之间的共享令牌。
 *
 * 每个实例现生成一份随机值，经环境变量交给后端，再由下面的
 * installTokenHeader() 统一给发往本后端的请求加头。
 * 这样做的关键收益：**token 从不进入渲染进程**。页面拿不到它，
 * 于是即便页面里有 XSS，也偷不走；同时也满足「不打印、不进 URL、不落盘」。 */
const AUTH_TOKEN = crypto.randomBytes(32).toString('hex');
const TOKEN_HEADER = 'X-Pi-Gui-Token';

let win = null;
let desktopTheme = null;
let desktopFonts = null;
let htmlArtifactSecurity = null;
let systemSettings = null;
let systemNetwork = null;
let systemProxy = null;
let backendNetworkSession = null;
let backendNetworkEnvironment = null;
let systemStorage = null;
let systemStorageDesktop = null;
let systemMaintenance = null;
let resolvedDataDirectory = null;
let resolvedDataSource = null;
let resolvedRuntimeDirectory = null;
let server = null;
/* 本次实例真正 spawn 的后端身份：{ pid, expected }。expected 是启动后
 * 异步抓取的创建时间 + 映像路径，退出时用它校验 pid 没有被复用。 */
let serverIdentity = null;
let marketNetwork = null;
let browser = null;
let browserAgent = null;
let runtimeBrowserHost = null;
let browserProfiles = null;
let quitting = false;
let environmentInstallQuit = null;
let mainLog = null;
let appUpdate = null;
let credentialDesktop = null;
let serverStartedAt = 0;
const bootAt = Date.now();
const log = [];

function mlog(source, event, details = {}, meta = {}) {
  try { mainLog?.event(source, event, details, meta); } catch { /* logging must never break the shell */ }
}
function mcrash(error, details = {}) {
  try { mainLog?.crash('electron', 'app.uncaught_exception', error, { role: 'main', reason: 'uncaught', ...details }); } catch { /* noop */ }
}

/* ---------- 服务进程 ---------- */

/** 后端入口。
 *
 * 打包后：server.cjs 就在本文件同级（resources/app/），用 Electron 自带的 Node 跑它。
 *   —— 这样只带一份 Node 运行时。早先的版本是另带一个 Node SEA 单文件 exe，
 *      结果 Electron 和它各自装了一套 Node，白胖 93 MB。
 * 开发时：直接跑项目根目录的源码（改了即时生效）。
 *
 * 工作目录（= 后端进程自己的 cwd，**不是** pi 的 cwd）：
 *   打包后用用户数据目录。
 *   早先用 app.getPath('home')，而 server.js 那时又把 process.cwd() 当作
 *   默认项目 —— 两者叠加，等于「首次启动就落在用户主目录」，还会把主目录下的
 *   pi 历史会话整段恢复出来。现在 server.js 不再猜项目（没有就是没有），
 *   这里也就没必要再指向主目录；用 userData 至少保证任何相对路径写入都落在可写处。
 *   更不能用应用安装目录 —— Program Files 只读，而且会把 resources/app 当成用户项目。
 */
function serverCommand() {
  const bundled = path.join(__dirname, 'server.cjs');
  if (fs.existsSync(bundled)) {
    return { cmd: process.execPath, args: [bundled], cwd: app.getPath('userData') };
  }
  return { cmd: process.execPath, args: [path.join(ROOT, 'server.js')], cwd: ROOT };
}

/* 端口探测（isPortOpen / getJson / probeExistingServer）见 net-probe.cjs。
 * 这里只保留一个绑定到本实例端口的薄封装，调用点读起来更顺。 */
const probePort = (timeout) => probeExistingServer(ORIGIN, PORT, timeout);
const isSelfUrl = (url) => isSelfUrlOf(url, ORIGIN);

/** 复用之前还要确认「用得了」。
 *
 * 身份对得上 ≠ 令牌对得上：如果那个后端是**另一个 Pi GUI 实例**留下的
 * （上一份进程崩了、后端成了孤儿），它认的是那个实例的令牌，我们发什么都 401。
 * 这时候硬复用只会得到一个「界面能开、所有操作都失败」的壳子，
 * 所以要提前查出来并明确报错。 */
async function verifyAccess(timeout = 1500) {
  const r = await getJson(`${ORIGIN}/api/status`, timeout, { [TOKEN_HEADER]: AUTH_TOKEN });
  if (r.status === 401) return { ok: false, reason: 'token' };
  if (!r.ok) return { ok: false, reason: 'http', detail: r.detail || `HTTP ${r.status}` };
  return { ok: true };
}

async function waitForServer(ms = 25000) {
  /* 只认「子进程退出」这一个失败信号。刚 spawn 的后端在 bind 之后、事件循环
   * 空出来之前可能暂时答不上健康检查（上一实例的端口也还可能处于半关闭），
   * 一次 foreign-service 就放弃会让用户看到「端口被占用」的错误框 —— 重启
   * 必现。真正被别的程序占着时，后端会因 EADDRINUSE 自行退出，这里照样
   * 立即结束等待，不会白等满 25 秒。详见 net-probe 的 waitForBackend。 */
  return waitForBackend({
    probe: () => probePort(500),
    isChildAlive: () => Boolean(server),
    timeoutMs: ms,
  });
}

/** 端口被别的程序占用时的统一提示。
 *  必须同时给出「关掉占用程序」和「换端口」两条出路，否则用户只能干瞪眼。 */
function foreignServiceMessage(detail) {
  return (
    `端口 ${PORT} 已被其他程序占用，请关闭占用程序或通过 PORT 环境变量修改 Pi GUI 端口。\n\n` +
    `（探测到该端口上有服务在监听，但它不是 Pi GUI：${detail || '身份不匹配'}）`
  );
}

async function ensureServer() {
  const probe = await probePort();

  if (probe.state === 'pi-gui') {
    if (app.isPackaged) {
      throw new Error(`端口 ${PORT} 上已有 Pi GUI 后端。请结束该后端或换一个端口，以启动本实例的私有后端。`);
    }
    mlog('electron', 'electron.backend_spawn', { reused: true, phase: 'reuse' });
    const access = await verifyAccess();
    if (!access.ok) {
      const why =
        access.reason === 'token'
          ? '它的访问令牌与本实例不一致（通常意味着那是一个残留的 Pi GUI 后端进程）。'
          : `它没有正常响应：${access.detail}`;
      throw new Error(
        `${ORIGIN} 上已经有一个 Pi GUI 后端在运行，但本实例用不了它。\n\n` +
          `${why}\n\n` +
          `请先结束那个进程（或在任务管理器里结束残留的 electron / node 进程），` +
          `或者用 PORT 环境变量换一个端口再启动。`
      );
    }
    return { reused: true, version: probe.version };
  }

  if (probe.state === 'foreign-service') {
    mlog('electron', 'electron.backend_start_failed', { phase: 'foreign_service', code: 'PORT_OCCUPIED' });
    throw new Error(foreignServiceMessage(probe.detail));
  }

  const { cmd, args, cwd } = serverCommand();
  mlog('electron', 'electron.backend_spawn', { reused: false, phase: 'spawn' });
  serverStartedAt = Date.now();
  server = spawn(cmd, args, {
    cwd,
    env: {
      ...(backendNetworkEnvironment || process.env),
      ELECTRON_RUN_AS_NODE: '1', // 让 electron.exe 以纯 Node 身份跑后端
      PI_GUI_OPEN: '0', // 桌面版自己有窗口，别再去开浏览器
      PORT: String(PORT),
      // 本实例的访问令牌。后端据此要求所有 /api/* 带令牌，
      // 而令牌只经由下面的 installTokenHeader() 注入到请求头里。
      PI_GUI_TOKEN: AUTH_TOKEN,
      PI_GUI_DESKTOP: '1',
      ...browserAgent.environment(),
      ...runtimeBrowserHost.environment(),
      // projects.json 和上传缓存要写到可写的地方。默认是应用安装目录，
      // 装在 Program Files 下会写不进去，所以指到用户数据目录。
      // 允许外部用 PI_GUI_DATA 覆盖 —— 自动化测试靠它把数据隔离到临时目录。
      PI_GUI_DATA: resolvedDataDirectory,
      PI_GUI_DATA_SOURCE: resolvedDataSource,
      PI_GUI_RUNTIME_DIR: resolvedRuntimeDirectory,
      // 启动后后台预取官方 Registry 完整目录：第一次打开市场不用等数分钟。
      // 预取不阻塞后端启动，失败也不影响其它功能；网页版不设置这个变量。
      PI_GUI_PREFETCH_REGISTRY: '1',
      // 主进程与后端共享同一固定日志目录；目录本身不受项目/会话切换影响。
      ...(mainLog && mainLog.dir ? { PI_GUI_LOG_DIR: mainLog.dir } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });

  /* 抓取后端的 (pid, 创建时间, 映像路径)。查询是异步的，不阻塞启动；
   * 退出时如果查询还没回来，就跳过 taskkill 树杀，只按 ChildProcess
   * 句柄终止后端（宁可留下孤儿，也不误杀复用 pid 的无关进程）。
   *
   * 只比较 spawn 时的局部 pid：后端可能在查询返回前退出，届时模块级
   * `server` 已被 exit 处理置空；若回调再读 `server.pid`，会抛 TypeError
   * 变成未处理的 rejection。迟到结果也不得写进后来重启的后端。 */
  const spawnedPid = server.pid;
  serverIdentity = { pid: spawnedPid, expected: null };
  if (process.platform === 'win32') {
    void processIdentity.captureProcessIdentity(spawnedPid, process.execPath, { env: process.env })
      .then((identity) => {
        if (serverIdentity && serverIdentity.pid === spawnedPid) serverIdentity.expected = identity;
      })
      .catch(() => { /* 抓取是尽力而为；没有身份就不树杀，仍按句柄结束后端 */ });
  }

  const collect = (buf) => {
    // Child output can echo credentials split across arbitrary stream chunks.
    // Keep structure only; sanitizing each raw chunk cannot prove non-disclosure.
    log.push(`后端输出：${buf.length} 字节。\n`);
    if (log.length > 200) log.shift();
  };
  server.stdout.on('data', collect);
  server.stderr.on('data', collect);
  htmlPreviewService.attach(server);
  /* 只把桥挂在本实例直属的子进程上：reused backend 的消息不会到这里，
   * renderer 也拿不到这个通道。应答固定字段，代理地址与认证信息不出主进程。 */
  try {
    marketNetwork = createMarketNetworkBridge({
      session: backendNetworkSession,
      log: (event, details) => mlog('electron', event, details),
    });
  } catch {
    marketNetwork = null;
    mlog('electron', 'electron.market_network_unavailable', { code: 'ATTACH_FAILED' });
  }
  if (marketNetwork) {
    server.on('message', async (message) => {
      let reply = null;
      try { reply = await marketNetwork?.handle(message); }
      catch { reply = { type: 'mcp-market-network-result', id: message?.id, ok: false, code: 'network' }; }
      if (!reply || !server || server.connected !== true) return;
      try { server.send(reply); } catch { /* child gone */ }
    });
  }
  server.on('exit', (code, signal) => {
    const expected = quitting;
    mlog('electron', expected ? 'electron.backend_exited' : 'electron.backend_crashed', expected
      ? { expected: true, exitCode: Number.isFinite(code) ? code : undefined, durationMs: serverStartedAt ? Date.now() - serverStartedAt : undefined }
      : { exitCode: Number.isFinite(code) ? code : undefined, signal: signal ? String(signal) : undefined, durationMs: serverStartedAt ? Date.now() - serverStartedAt : undefined });
    marketNetwork?.dispose();
    marketNetwork = null;
    htmlPreviewService.detach(server);
    server = null;
    /* 后端已退出，迟到或旧的抓取结果不能留给下一次 killServer 使用。 */
    serverIdentity = null;
    // A dead backend cannot own a Browser scope. Revoke its private gateways
    // even while the desktop window remains open to show the failure.
    browserAgent?.stop().catch(() => {});
    runtimeBrowserHost?.stop().catch(() => {});
    // 后端 epoch 变了：输入窗、flow 与握手全部作废（设计 §5.2）。
    if (!quitting) credentialDesktop?.resetHandshake('backend_exit');
  });

  if (!(await waitForServer())) {
    // 起不来的原因可能不止一个，所以这里再探一次，把「被占了」和「自己崩了」分开说
    const again = await probePort(500);
    if (again.state === 'foreign-service') {
      mlog('electron', 'electron.backend_start_failed', { phase: 'foreign_service', code: 'PORT_OCCUPIED' });
      throw new Error(foreignServiceMessage(again.detail));
    }
    mlog('electron', 'electron.backend_start_failed', { phase: 'timeout', code: 'BACKEND_TIMEOUT' });
    throw new Error(`后端服务没能在 ${PORT} 端口起来。\n\n${log.join('').trim() || '（没有任何输出）'}`);
  }
  return { reused: false };
}

/** 给发往本后端的请求统一加上令牌头。
 *
 * 放在主进程（而不是页面里用 fetch 包装）的理由：渲染进程永远拿不到令牌，
 * 因此页面上的任何脚本 —— 包括被注入的 —— 都无法读取或伪造它。
 *
 * 注意这一层不再能省掉 preload 脚本了：preload.cjs 只为「用系统默认程序打开
 * 文件」这一个能力而存在（见 installOpenPathHandler）。令牌依然不进渲染进程 ——
 * preload 只转发**项目相对路径**，一个字节的凭据都不碰。 */
function installTokenHeader() {
  // One owner composes onBeforeRequest + onBeforeSendHeaders with the existing
  // disconnected-backend install restriction; never overwrite either hook.
  // Token stripping also covers external redirect hops, injection only the
  // proved host main frame. Opaque Office static scripts need no credentials.
  htmlArtifactSecurity.installRequestGuards(session.defaultSession, {
    token: AUTH_TOKEN, tokenHeader: TOKEN_HEADER, backendConnected: () => Boolean(server?.connected),
  });
}

/** 处理渲染进程发来的「用系统默认程序打开这个文件」。
 *
 * ---------- 为什么这里不自己判断路径 ----------
 *
 * 「这个路径在不在当前项目里」的判定在 lib/git.js 的 resolveProjectPath 里：
 * realpath 解 junction / symlink、盘符大小写归一、`..` 与绝对路径拒绝，都实现了
 * 而且被测过。在主进程复制一份必然漂移，最后变成「两套规则里更松的那套说了算」。
 *
 * 所以主进程只做转发：把相对路径交给后端的 POST /api/git/open，由后端给出
 * **它认可的**绝对路径，主进程再交给 shell.openPath。即使页面被注入脚本，
 * 它能做到的也仅限于「请求打开一个后端认可的项目内文件」。
 *
 * 顺带一提，主进程发的 fetch 不会被 onBeforeSendHeaders 覆盖（那只作用于
 * 渲染进程的 session），所以这里要自己带令牌头。 */
function installOpenPathHandler() {
  ipcMain.handle('pi-gui:open-path', async (_e, relPath, conversationId = null) => {
    if (!htmlArtifactSecurity?.isTrustedSender(_e)) return { ok: false, code: 'untrusted_sender' };
    if (conversationId !== null && (typeof conversationId !== 'string' || !/^[\da-f-]{36}$/.test(conversationId))) return { ok: false, error: '会话身份不可用' };
    if (typeof relPath !== 'string' || !relPath.trim()) {
      return { ok: false, error: '缺少文件路径' };
    }

    let body = null;
    let status = 0;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      try {
        const res = await fetch(`${ORIGIN}/api/git/open`, {
          method: 'POST',
          signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', [TOKEN_HEADER]: AUTH_TOKEN, ...(conversationId ? { 'X-Pi-Gui-Conversation': conversationId } : {}) },
          body: JSON.stringify({ path: relPath }),
        });
        status = res.status;
        body = await res.json().catch(() => null);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return { ok: false, error: '无法连接后端：' + err.message };
    }

    if (!body || body.ok !== true || typeof body.abs !== 'string') {
      return { ok: false, error: (body && body.error) || `后端未认可这个路径（HTTP ${status}）` };
    }

    // openPath 成功时返回空串，失败时返回错误描述（不会 reject）
    const err = await shell.openPath(body.abs);
    if (err) return { ok: false, error: err };
    return { ok: true, abs: body.abs };
  });
}

/* 消息内文件链接的“用系统默认程序打开 / 在文件管理器中显示 / 外部编辑器”
 * 由 editor-settings.cjs 统一注册：授权判定仍在后端 /api/files/open-target，
 * 主进程只转发并执行。这样四个入口共享同一份工作区身份与文件身份校验。 */

/** 处理渲染进程发来的「用系统浏览器打开这个链接」（版本检查的 Release / 下载）。
 *
 * ---------- 为什么判定放在这里，而不是页面里 ----------
 *
 * 页面只能说「请打开这个 URL」，**能不能打开由主进程决定**。这是本项目一贯的
 * 做法（和 openPath 那条同一个思路）：renderer 永远不持有 shell 能力，
 * 所以即便页面被注入脚本，它能做到的也只是「请求主进程打开一个
 * https + GitHub 官方 host 的地址」。
 *
 * 判据是 net-probe.cjs 的 isSafeReleaseUrl —— 比通用导航用的 isSafeExternal
 * 更严：**必须 https，且 host 在 GitHub 官方白名单里**。
 * 这样「用系统浏览器打开站外地址」这条路在桌面版里根本不成立。
 *
 * 注意这里**不查后端**：URL 本身就是判据，不需要向任何服务求证。
 * 另外刻意不做「先 GET 一下看看」这类预检 —— 那会给用户点开的链接
 * 平白多出一次请求，而且和浏览器实际发的请求并不是同一个。 */
function installOpenExternalHandler() {
  ipcMain.handle('pi-gui:open-web-url', async (_event, url) => {
    if (!htmlArtifactSecurity?.isTrustedSender(_event)) return { ok: false, code: 'untrusted_sender' };
    if (!isSafeWebUrl(url)) return { ok: false, error: '已拒绝不安全的 Web 链接' };
    try { await shell.openExternal(url); return { ok: true }; }
    catch { return { ok: false, error: '打开 Web 链接失败' }; }
  });
  ipcMain.handle('pi-gui:open-external', async (_e, url) => {
    if (!htmlArtifactSecurity?.isTrustedSender(_e)) return { ok: false, code: 'untrusted_sender' };
    const target = typeof url === 'string' ? url.trim() : '';
    if (!target) return { ok: false, error: '缺少链接' };
    if (!isSafeReleaseUrl(target)) {
      /* 不回显被拒的 URL —— 它可能是页面被注入后塞进来的东西，
       * 没必要再让它出现在 toast / 日志里。 */
      return { ok: false, error: '已拒绝打开非 GitHub 官方链接' };
    }
    // openExternal 失败时 reject（不是返回错误串，与 openPath 相反）
    try {
      await shell.openExternal(target);
    } catch (err) {
      return { ok: false, error: '打开失败：' + (err && err.message ? err.message : String(err)) };
    }
    return { ok: true };
  });
}

/** Give the owned backend time to cancel installation and remove its staging files. */
function waitForEnvironmentCleanup(child) {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      child.removeListener('message', onMessage);
      child.removeListener('disconnect', finish);
      resolve();
    }
    function onMessage(message) {
      if (message?.type === 'environment-cleanup-complete') finish();
    }
    // Environment verification may be waiting for its bounded Pi RPC probe.
    const timer = setTimeout(finish, 20_000);
    child.on('message', onMessage);
    child.once('disconnect', finish);
    try { child.send({ type: 'environment-cleanup-on-quit' }, error => { if (error) finish(); }); }
    catch { finish(); }
  });
}

/** 连同 pi 子进程一起收掉。只 kill 父进程会把 pi 留成孤儿。 */
function killServer() {
  marketNetwork?.dispose();
  marketNetwork = null;
  if (!server || server.exitCode !== null) {
    serverIdentity = null;
    return;
  }
  htmlPreviewService.detach(server);
  const pid = server.pid;
  const identity = serverIdentity && serverIdentity.pid === pid ? serverIdentity.expected : null;
  /* Windows 必须先做 /T 树杀，再 kill 后端。
   *
   * 后端下面挂着 ConPTY 的 shell 及 shell 里启动的子进程；一旦后端先退出，
   * taskkill 就失去了父子链路，孙子进程会活下来（实测 PowerShell 死了、
   * 它启动的 node 还在）。taskkill 同步执行并短暂等待，退出流程需要确定。
   *
   * 但 taskkill /T 只按裸 pid 寻址。退出前先同步查询后端身份：创建时间与
   * 映像路径都匹配才树杀；不匹配/查询失败/启动时还没抓完，就跳过 taskkill
   * （后端仍由下面的 server.kill() 按句柄终止）。代价是后端的子进程可能成为
   * 孤儿，但比误杀复用 pid 的无关进程安全。 */
  if (process.platform === 'win32' && pid) {
    let verdict = identity ? 'unknown' : 'pending';
    if (identity?.state === 'captured') {
      try {
        verdict = processIdentity.classifyProcessIdentity(
          identity,
          processIdentity.queryProcessIdentitySync(pid, {
            env: process.env,
            timeoutMs: processIdentity.DEFAULT_SYNC_QUERY_TIMEOUT_MS,
          })
        );
      } catch {
        verdict = 'identity_query_failed';
      }
    }
    if (verdict === 'match') {
      try {
        // /T 连子孙一起杀，/F 免确认 —— 退出流程里不能弹窗
        const envRoot = process.env.SystemRoot;
        const winRoot = typeof envRoot === 'string' && path.isAbsolute(envRoot) ? envRoot : 'C:\\Windows';
        const taskkill = path.join(winRoot, 'System32', 'taskkill.exe');
        execFileSync(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
      } catch {
        mlog('electron', 'electron.backend_kill_skipped', { result: 'taskkill_failed' });
      }
    } else {
      mlog('electron', 'electron.backend_kill_skipped', { result: verdict });
    }
  }
  try {
    server.kill();
  } catch {
    /* 已经没了就算了 */
  }
  server = null;
  serverIdentity = null;
}

/* ---------- 窗口 ---------- */

/* 窗口尺寸 / 位置 / 最大化状态记忆。
 *
 * 桌面应用的基本预期：关掉再开，窗口还是你上次摆的样子。不做的话每次都回到
 * 固定的 1320x880，用起来很别扭。
 *
 * 三个坑（前两个是常识，第三个是真花时间的，详见 contentDelta 那段）：
 *   - 最大化时 getBounds() 返回的是最大化后的框，直接存下来，下次「还原」就会
 *     得到一个占满屏幕的普通窗口。
 *   - 坐标可能落在已经不存在的显示器上（拔掉外接屏、改过分辨率），这时必须
 *     丢掉坐标只留尺寸，否则窗口会开在看不见的地方，用户以为程序没启动。
 *   - 「存下来的尺寸」和「构造时请求的尺寸」口径不同的话，窗口会每启动一次涨几像素。
 */
const DEFAULT_W = 1320;
const DEFAULT_H = 880;
const MIN_W = 700;
const MIN_H = 600;

/* 状态文件格式版本。
 *
 * v1 存外框尺寸（getNormalBounds）
 * v2 存客户区尺寸（getContentBounds）+ useContentSize
 * v3 存**请求值**（见 contentDelta 的说明）—— v1/v2 都会让窗口每启动一次涨 1~2px，
 *    必须丢弃，否则「升级后窗口还是慢慢变大」会让人以为没修。
 *
 * 这个字段还有个作用：以后再加字段时，旧文件会被安全忽略，而不是被半懂不懂地读进来。 */
const STATE_VERSION = 3;

/** 状态文件位置。
 *
 * 和后端的数据目录保持一致：都认 PI_GUI_DATA，缺省才落到 userData。
 * 早先这里写死 app.getPath('userData')，结果是自动化测试没法隔离 ——
 * 它会去改用户真实的窗口状态，而且测试自己也找不到写出来的文件。 */
function stateFile() {
  // Window state remains a fixed desktop preference after business relocation;
  // explicit overrides retain their previous fixture/operator isolation.
  return path.join(process.env.PI_GUI_DATA ? path.resolve(process.env.PI_GUI_DATA) : app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return null; // 首次启动，或文件损坏 —— 用默认尺寸
  }
  if (s?.v !== STATE_VERSION) return null; // 旧格式（见 STATE_VERSION 的说明）
  if (!Number.isFinite(s?.width) || !Number.isFinite(s?.height)) return null;
  if (s.width < MIN_W || s.height < MIN_H) return null; // 小于最小尺寸就别照搬

  if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
    const onScreen = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return s.x < a.x + a.width && s.x + s.width > a.x && s.y < a.y + a.height && s.y + s.height > a.y;
    });
    if (!onScreen) {
      delete s.x;
      delete s.y;
    }
  }
  return s;
}

let stateTimer = null;

/* 「请求的尺寸」与「实际得到的客户区尺寸」之间的偏差。
 *
 * ---------- 这是本项目最费劲的一个坑，完整记下来 ----------
 *
 * 症状：关掉再开，窗口比上次大一点。不报错，只是用着用着变大了。
 *
 * 实测（本机 dpr = 1.5，即 150% 缩放；Electron 44 + 自绘标题栏）：
 *     请求 1000x660 → 实际客户区 1001x663   （偏差 +1/+3）
 *     请求 1001x663 → 实际客户区 1004x663   （偏差 +3/ 0）
 *     请求 1004x663 → 实际客户区 1005x663   （偏差 +1/ 0）
 *     请求 1005x663 → 实际客户区 1008x663   （偏差 +3/ 0）
 *   —— 偏差是 1~3px，而且是**请求值的函数**（Windows 要把窗口矩形吸附到物理像素，
 *      150% 下 1 DIP = 1.5 物理像素，取整方向随值变化）。
 *
 * 为什么前两版都错了：
 *   v1 存 getNormalBounds()（外框），构造时 width/height 也按外框解释 —— 看着自洽，
 *      但「存的时候从客户区往上取整」和「建的时候从外框往下取整」不是同一次取整，
 *      每次都差 1~2px。
 *   v2 改成存 getContentBounds() + useContentSize，以为「存取同源」就行 —— 没用。
 *      因为问题不在存哪个字段，而在**请求值和实际值本来就不相等**：
 *      存量到的值，下次拿它当请求值，就会被再加一次偏差，于是每开一次涨 1~2px。
 *
 * 正确做法：存**请求值**，而不是量到的值。同样的请求必然得到同样的窗口 —— 稳定。
 * 用户拖动窗口后，量到的客户区减去这个偏差，就还原成「等效请求值」再存。
 * 偏差在建窗口那一刻量一次即可（窗口还没被人动过）。
 *
 * 这个修法的好处是不需要知道 Windows 为什么这么取整：偏差测出来取反就行，
 * 换台机器、换个缩放比例自动适应。 */
let contentDelta = { w: 0, h: 0 };

/* 最后一次已知的「正常尺寸」（已经换算成请求值的口径）。
 *
 * 为什么不只靠 close 事件保存 —— 也是实测踩到的：
 * 渲染进程里调 window.close() 时，Electron 是**直接 destroy 窗口**的，只发 closed、
 * 不发 close（日志里能看到 closed / window-all-closed / before-quit，唯独没有 close）。
 * 用户点原生 X 走的是 WM_CLOSE，会正常发 close，所以这条路径平时看不出问题；
 * 但只要关闭来源换成脚本、快捷键、系统关机，挂在 close 上的逻辑就全部静默失效。
 *
 * 所以：每次 resize / move / maximize 都把 bounds 记进内存（同步、极便宜），
 * 退出时即使窗口已经 destroyed 也能写出来。 */
let lastBounds = null;

/** 量一次「请求 → 实际」的偏差。必须在窗口刚建好、还没被用户动过的时候调。 */
function measureContentDelta(requested) {
  if (!win || win.isDestroyed()) return;
  try {
    const c = win.getContentBounds();
    contentDelta = { w: c.width - requested.width, h: c.height - requested.height };
    if (process.env.PI_GUI_DEBUG) {
      console.log(
        '[Pi GUI][debug] 请求 ' +
          requested.width +
          'x' +
          requested.height +
          ' → 实际客户区 ' +
          c.width +
          'x' +
          c.height +
          '，偏差 ' +
          contentDelta.w +
          '/' +
          contentDelta.h
      );
    }
  } catch {
    /* 量不到就用 0 偏差 —— 顶多退回 v2 的行为，不会更糟 */
  }
}

function rememberBounds() {
  if (!win || win.isDestroyed()) return; // 窗口没了就保留上一次的记录
  try {
    // 最大化 / 全屏 / 最小化时的 bounds 反映的不是「正常尺寸」，别拿它覆盖记录，
    // 只把最大化标记更新一下 —— 否则下次「还原」会得到一个占满屏幕的普通窗口。
    if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) {
      if (lastBounds) lastBounds.maximized = win.isMaximized();
      return;
    }
    const f = win.getBounds(); // x/y 用外框坐标：构造参数的 x/y 就是外框原点，能原样往返
    const c = win.getContentBounds(); // 尺寸用客户区，再减掉偏差还原成请求值
    lastBounds = {
      x: f.x,
      y: f.y,
      width: c.width - contentDelta.w,
      height: c.height - contentDelta.h,
      maximized: false,
    };
  } catch {
    /* 窗口正在销毁，这一瞬间拿不到就算了 */
  }
}

function saveWindowState() {
  clearTimeout(stateTimer);
  stateTimer = null;
  rememberBounds(); // 窗口还在就取最新值，不在就沿用记录
  if (!lastBounds) return; // 从来没量到过（窗口没建起来），没得写
  try {
    const f = stateFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ v: STATE_VERSION, ...lastBounds }, null, 2) + '\n', 'utf8');
  } catch (e) {
    // 别静默吞掉：窗口记不住尺寸是「感觉不对但查不出原因」的典型症状
    console.error('[Pi GUI] 窗口状态写盘失败：' + e.message);
  }
}

/** 拖动 / 缩放时别每帧写盘，停下来再写。
 *  内存里的记录要**立刻**更新（很便宜），只有落盘才延后 —— 否则「拖完马上关窗」
 *  就丢了最后那一下。 */
function scheduleSaveWindowState() {
  rememberBounds();
  clearTimeout(stateTimer);
  stateTimer = setTimeout(saveWindowState, 400);
}

/* ---------- 导航与链接的收口 ---------- */

/* isSelfUrl / isSafeExternal 的判定实现在 net-probe.cjs（纯逻辑，可单测）。
 * 这里只负责把本实例的 ORIGIN 绑进去。 */

/** 把「窗口只能待在自家页面里」这条规则钉死。
 *
 * 挂在 app 的 web-contents-created 上而不是 win.webContents 上：
 * 前者对**每一个** webContents 生效，以后万一多出别的窗口/预览面板，
 * 不用记得再去补一遍 —— 漏补一次就等于开了一个导航缺口。
 *
 * 三条路径都要堵：
 *   - window.open / target=_blank  → setWindowOpenHandler 直接 deny
 *   - window.location / <a href>   → will-navigate 拦下
 *   - 服务端 30x 跳转              → will-redirect 拦下（它不走 will-navigate） */
function hardenWebContents(wc) {
  /* 内置浏览器的 webContents **不走这套**。
   *
   * 这里的规则是「窗口只能待在自家页面里，站外一律交给系统浏览器」——
   * 对主窗口是对的，对右栏里的浏览器是致命的：它连 example.com 都去不了。
   * 那一个 webContents 由 browser-view.cjs 用 isAllowedBrowserUrl 另行把守
   * （远程只准 https、http 只准回环、不许去 Pi GUI 自己、不许开新窗口、权限全拒）。
   * 两套规则是**并列**的，不是一严一松 —— 别把这条判断删了当优化。 */
  if (isBrowserWebContents(wc)) return;
  // Preview windows install their own navigation policy and never open shell links.
  if (htmlPreviewService.ownsWebContents(wc)) return;

  /* 凭据受限输入窗使用独立 session：它永远不参与「站外链接交给系统浏览器」
   * 这一层（FIX-04）。导航与弹窗一律拒绝，且不会调用 shell.openExternal。
   * Electron 的 Session 没有 getPartition 实例方法，只能按 Session 实例比较
   * （与 browser-view.cjs 同一写法）；写成 getPartition 会让这个分支永不命中。 */
  let credentialSheet = false;
  try { credentialSheet = wc.session === session.fromPartition(CREDENTIAL_SHEET_PARTITION); } catch { credentialSheet = false; }
  if (credentialSheet) {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const deny = event => event.preventDefault();
    wc.on('will-navigate', deny);
    wc.on('will-redirect', deny);
    return;
  }

  // HandlerDetails does not identify the initiating frame. Never turn an
  // iframe's window.open into an out-of-sandbox shell.openExternal operation.
  // Host UI external links retain their exact-main-frame IPC entry points.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));

  const guard = (e, url) => {
    if (e.defaultPrevented || htmlArtifactSecurity?.shouldBlockNavigation(wc, e)) {
      e.preventDefault(); return;
    }
    if (isSelfUrl(url)) return; // 自己的页面随便跳
    e.preventDefault();
    if (isSafeExternal(url) && htmlArtifactSecurity?.canOpenExternal(wc, e)) shell.openExternal(url);
  };

  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
}

function createWindow() {
  // 打包后 exe 自己就带着图标，这个参数只在开发时有用
  const iconFile = path.join(ROOT, 'build', 'icon.ico');
  const saved = loadWindowState();

  win = new BrowserWindow({
    /* width/height 走 useContentSize，即「客户区尺寸」而不是外框尺寸。
     *
     * 这不是随手加的：状态文件里存的也是客户区尺寸（见 rememberBounds 的说明）。
     * 两边必须同源，否则 150% 缩放下的物理像素吸附会让窗口每启动一次涨 1~2px。 */
    width: saved?.width ?? DEFAULT_W,
    height: saved?.height ?? DEFAULT_H,
    useContentSize: true,
    ...(Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_W,
    minHeight: MIN_H,
    backgroundColor: desktopTheme.windowOptions().backgroundColor,
    title: 'Pi GUI',
    ...(fs.existsSync(iconFile) ? { icon: iconFile } : {}),
    autoHideMenuBar: true, // 藏掉 Electron 默认的 File/Edit/View 菜单，按 Alt 仍可唤出
    /* 自绘标题栏。
     *
     * 用系统默认标题栏的话，浅色主题下会在深色界面顶上压一条亮灰横条，
     * 整个窗口立刻像「浏览器套壳」—— 这正是用户一开始就指出的问题。
     * titleBarStyle:'hidden' 把标题栏并进客户区，titleBarOverlay 再把原生的
     * 最小化 / 最大化 / 关闭按钮画回来（可指定底色），既保住系统交互又能融进深色。
     *
     * 代价：顶部那 46px 得自己划拖拽区（见 styles.css 的 -webkit-app-region），
     * 右侧还要给原生按钮让位，否则会盖住顶栏最右的几个图标。
     * 高度取 46 是为了和 .rail-head / .stage-head 的行高对齐。
     *
     * theme.cjs 在建窗前恢复偏好，并同步原生按钮带与页面的主题快照。
     * 原生窗口始终不透明；按钮覆盖层让下方 CSS 标题栏透出，
     * 不用另一块不透明的颜色去拼接左右标题栏。 */
    titleBarStyle: 'hidden',
    titleBarOverlay: desktopTheme.windowOptions().titleBarOverlay,
    show: false,
    webPreferences: {
      sandbox: true,
      webSecurity: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      backgroundThrottling: false, // Hidden-to-tray must retain renderer timers/state.
      additionalArguments: ['--pi-gui-theme-bridge', '--pi-gui-font-bridge', '--pi-gui-system-bridge'],
      /* 只为「用系统默认程序打开文件」与「用系统浏览器打开 Release 链接」
       * 挂一个桥（见 preload.cjs）。contextIsolation 保持开启 —— 桥经
       * contextBridge 暴露，页面拿不到 ipcRenderer 本身，也拿不到任何凭据。 */
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  htmlArtifactSecurity.attachWebContents(win.webContents);
  desktopTheme.applyWindow();
  win.once('ready-to-show', () => {
    /* 先量偏差，再最大化 —— 顺序不能反：最大化之后 getContentBounds() 给的是
       最大化后的客户区，量出来的偏差会大得离谱，之后每次保存都会被减掉这么多。 */
    measureContentDelta({ width: saved?.width ?? DEFAULT_W, height: saved?.height ?? DEFAULT_H });
    if (saved?.maximized) win.maximize();
    win.show();
  });
  win.loadURL(ORIGIN);

  win.on('resize', scheduleSaveWindowState);
  /* 窗口一变大变小，先把已有矩形按新的客户区再夹一遍。
   * renderer 那边有 ResizeObserver，但它晚一拍 —— 不补这一下，
   * 拖动窗口的瞬间右栏的 view 会超出窗口边缘。 */
  win.on('resize', () => {
    if (browser) browser.syncBounds();
    runtimeBrowserHost?.syncBounds();
  });
  win.on('move', scheduleSaveWindowState);
  win.on('maximize', scheduleSaveWindowState);
  win.on('unmaximize', scheduleSaveWindowState);
  /* 正常关闭（点 X、WM_CLOSE）时立刻落盘，不等防抖。
     注意这只是「快一步」，不是唯一保障 —— 窗口被 destroy 时这个事件不会发，
     真正兜底的是下面 before-quit / window-all-closed 那两处。 */
  win.on('close', event=>{
    const closingWindow = win;
    if (!systemSettings?.isSystemEnding() && systemMaintenance?.deferQuit(event, () => {
      if (closingWindow && !closingWindow.isDestroyed()) closingWindow.close();
    })) return;
    if(!systemSettings?.isSystemEnding() && appUpdate&&!appUpdate.canQuit()){event.preventDefault();return;}
    saveWindowState();
    // Ordinary X/Alt+F4 hides the SAME window. Do this before considering an
    // automatic install: hiding is not an application exit or update consent.
    if (!quitting && systemSettings?.hideOnClose(event)) return;
    if (systemSettings?.deferQuit(event)) return;
    /* 自动安装需要保持窗口存活到预检结束：销毁窗口后再 app.quit 会让 Windows
       的 query-session-end / session-end 无处投递，关机期间可能误走安装。
       先阻止这次 close，改由 app.quit 进入同一套 before-quit 协调器；协调器
       放行后会真正退出，普通手动/无候选路径仍直接关闭。 */
    if(!systemSettings?.isSystemEnding() && appUpdate?.shouldDeferClose?.()){event.preventDefault();app.quit();return;}
  });
  /* Windows 关机/注销会直接结束会话，不会给异步预检留时间。标记之后
     退出安装协调器只走普通退出，不尝试自动安装、也不额外阻止关机。 */
  // A query may be cancelled by Windows or another application. Preserve the
  // updater's existing conservative suppression, but do not terminally disable
  // the tray/IPC until Windows confirms the session has actually ended.
  win.on('query-session-end', () => { appUpdate?.markSystemSessionEnding?.(); });
  win.on('session-end', () => {
    markSystemEnding();
    systemSettings?.dispose();
    // Release native resources immediately without running the bounded Windows
    // process-tree cleanup inside the session notification callback itself.
    setImmediate(finishQuit);
  });

  /* 渲染进程挂了必须说出来。
   *
   * 这是本轮实测踩到的一个真实缺陷形态：受限环境里 Chromium 沙箱起不来，
   * 渲染进程一启动就被杀。此时：
   *   - ready-to-show 永不触发 → 窗口一直 show:false → 用户什么也看不见
   *   - 没有异常弹窗、没有日志（除非加 --enable-logging）
   * 表现就是「双击了，但什么都没发生」，最难排查的那种失败。
   *
   * 所以这里把原因显式抛给用户。reason 常见值：
   *   crashed / oom / killed / launch-failed / integrity-failure
   */
  win.webContents.on('render-process-gone', (_e, details) => {
    const reason = details?.reason || 'unknown';
    const exitCode = details?.exitCode ?? '?';
    mlog('electron', 'electron.renderer_gone', {
      reason: String(reason).slice(0, 80),
      exitCode: Number.isFinite(details?.exitCode) ? details.exitCode : undefined,
    });
    console.error(`[Pi GUI] 渲染进程退出：reason=${reason} exitCode=${exitCode}`);

    // 崩溃可能发生在首帧之前，这时窗口还藏着，得先让它可见再弹窗
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();

    dialog.showErrorBox(
      'Pi GUI 界面进程异常退出',
      `界面渲染进程退出了（reason=${reason}, exitCode=${exitCode}）。\n\n` +
        '常见原因：\n' +
        '  • 系统资源不足（内存被占满时会触发 oom）\n' +
        '  • 运行环境限制了 Chromium 沙箱 —— 这类环境（部分容器 / 受限权限的\n' +
        '    自动化环境）可以用「--no-sandbox」启动来绕过，但普通桌面环境\n' +
        '    不建议这么做，关掉沙箱会降低隔离性。\n\n' +
        '重开一次通常能恢复；若反复出现，请带上这行 reason 反馈。'
    );
  });

  // 页面加载失败（后端没起来、端口被占等）。同样别让它静默。
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    mlog('electron', 'electron.page_load_failed', { errorCode: String(code), isMainFrame: true });
    console.error(`[Pi GUI] 页面加载失败：${code} ${desc} ${url}`);
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();
    dialog.showErrorBox(
      'Pi GUI 打不开界面',
      `加载 ${url} 失败：${desc}（${code}）\n\n` +
        `内置后端应该在 ${ORIGIN} 上。如果这个端口被别的程序占了，\n` +
        '可以设环境变量 PORT 换一个端口再启动。'
    );
  });

  // 站外链接与导航的收口见下面的 hardenWebContents()（挂在 app 级事件上）

  /* 应用菜单被藏掉了，快捷键就得自己接。
   *
   * 注意 before-input-event 是在**页面拿到按键之前**触发的，所以这里拦下的
   * 组合键不会漏到输入框里；没拦的一律放行，别影响正常打字。
   *
   * 缩放是桌面应用的常规预期（也是无障碍需要）。Ctrl+Q 是自绘标题栏的安全网 ——
   * 万一原生关闭按钮因为环境问题没画出来，用户总还有路退出。 */
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key;
    const lower = key.toLowerCase();

    if (key === 'F12' || (input.control && input.shift && lower === 'i')) {
      win.webContents.toggleDevTools();
      return e.preventDefault();
    }

    if (input.control && !input.alt && !input.shift) {
      if (lower === 'q') {
        app.quit();
        return e.preventDefault();
      }
      if (key === '0') {
        win.webContents.setZoomLevel(0);
        return e.preventDefault();
      }
      if (key === '=' || key === '+') {
        win.webContents.setZoomLevel(Math.min(win.webContents.getZoomLevel() + 0.5, 3));
        return e.preventDefault();
      }
      if (key === '-' || key === '_') {
        win.webContents.setZoomLevel(Math.max(win.webContents.getZoomLevel() - 0.5, -3));
        return e.preventDefault();
      }
    }
  });

  win.on('unresponsive', () => {
    mlog('electron', 'electron.renderer_unresponsive', {});
  });
  win.on('responsive', () => {
    mlog('electron', 'electron.renderer_responsive', {});
  });

  win.on('closed', () => {
    /* 窗口先走，浏览器 view 必须跟着销毁：它是挂在 contentView 上的
     * 原生子视图，窗口没了它就该没了 —— 但它的 webContents 不随窗口自动收，
     * 留着会继续联网、继续占内存。 */
    if (browser) browser.destroy();
    win = null;
  });
}

function applicationIcon() {
  // Windows Tray accepts an .ico path; use the existing artwork in source
  // mode and the same generated .ico staged as an app resource in the bundle.
  const file = app.isPackaged ? path.join(__dirname, 'icon.ico') : path.join(ROOT, 'assets', 'icon-src.png');
  return fs.existsSync(file) ? file : null;
}

function markSystemEnding() {
  systemSettings?.markSystemEnding();
  appUpdate?.markSystemSessionEnding?.();
  systemMaintenance?.dispose();
}

function finishQuit() {
  if (quitting) return;
  saveWindowState();
  quitting = true;
  systemSettings?.beginQuit();
  systemSettings?.dispose();
  try { mainLog?.close('quit'); } catch { /* noop */ }
  if (browser) browser.destroy();
  browserAgent?.stop();
  runtimeBrowserHost?.stop();
  credentialDesktop?.dispose();
  htmlPreviewService.dispose();
  htmlArtifactSecurity?.dispose();
  desktopFonts?.dispose();
  killServer();
  systemNetwork?.dispose(); systemStorageDesktop?.dispose(); systemMaintenance?.dispose();
  void systemProxy?.stop().catch(() => {});
}

/* ---------- 生命周期 ---------- */

// 第二次双击：聚焦已有窗口，而不是开第二个实例
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.pigui.desktop'); // 让任务栏正确归组

  app.on('second-instance', () => {
    if (!win) return;
    if (systemSettings) { systemSettings.restore(); return; }
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
  });

  /* 所有 webContents 的导航规则统一在这里钉死（见 hardenWebContents 的说明）。
   * 放在 app 级而不是逐个窗口上，是为了以后新增窗口时不会漏掉。 */
  app.on('web-contents-created', (_e, wc) => hardenWebContents(wc));

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Before any business/log/browser writer, resolve or recover the one root.
    try {
      const cold = await initializeSystemStorage({ directory: app.getPath('userData'), appRoot: ROOT,
        executable: process.execPath, probe: () => probePort(900) });
      systemStorage = cold.storage;
      resolvedDataDirectory = cold.dataDirectory;
      resolvedDataSource = cold.source;
      resolvedRuntimeDirectory = cold.runtimeDirectory;
    } catch {
      dialog.showErrorBox('Pi GUI 启动失败', '无法确认安全的数据目录或旧写者已停止，未启动后端。请保留原目录及迁移目标，修复引导配置或恢复目录权限后重试。');
      app.exit(1); return;
    }
    // Policy is initialized before any browser, backend or SDK worker exists.
    // The backend gets a startup-frozen resolver: saving a different policy
    // never reroutes an already running Agent through a changed proxy.
    try {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      systemNetwork = await createSystemNetwork({ directory: app.getPath('userData'),
        getSessions: () => [session.defaultSession, session.fromPartition(BROWSER_PARTITION),
          ...(runtimeBrowserHost?.partitions() || []).map(partition => session.fromPartition(partition))],
        testConnection: createSystemConnectionTest({ createSession: partition => session.fromPartition(partition) }),
        onEndpointPolicy: relaxed => updateEndpointPolicy(server, relaxed) });
      if (!['default', 'saved'].includes(systemNetwork.snapshot().persistence)) throw Error('network_preferences_unconfirmed');
      const initialNetwork = systemNetwork.startup();
      backendNetworkEnvironment = systemNetworkPolicy.externalEnvironment(initialNetwork, process.env);
      backendNetworkEnvironment.PI_GUI_NETWORK_RELAXED = initialNetwork.relaxed ? '1' : '0';
      const startupSession = backendNetworkSession = session.fromPartition('pi-gui-network-startup');
      await startupSession.setProxy(systemNetworkPolicy.electronProxy(initialNetwork));
      if (initialNetwork.mode !== 'direct') {
        systemProxy = createSystemProxy({ resolveProxy: url => startupSession.resolveProxy(url), relaxed: initialNetwork.relaxed });
        await systemProxy.start();
        backendNetworkEnvironment[systemNetworkPolicy.PRIVATE_PROXY_KEY] = systemProxy.bootstrapURL();
      }
    } catch {
      dialog.showErrorBox('Pi GUI 启动失败', '无法确认网络策略，未启动后端。请检查固定用户资料目录中的 system-network.json 格式及权限，保留原文件后修复并重新启动。');
      app.exit(1); return;
    }
    try {
      mainLog = createMainLogging({
        dir: defaultMainLogDir({ app }),
        version: app.getVersion(),
        appRoot: ROOT,
      });
      process.on('uncaughtExceptionMonitor', (error) => mcrash(error));
      mlog('electron', 'app.ready', { role: 'main', durationMs: Date.now() - bootAt, windowCount: 0 });
    } catch {
      /* 日志不可用时外壳照常启动；这是可观测性，不是启动前置条件。 */
      mainLog = null;
    }
    desktopTheme = createDesktopTheme({ ipcMain, nativeTheme, getWindow: () => win, origin: ORIGIN,
      preferenceFile: path.join(app.getPath('userData'), 'theme-preferences.json') });
    desktopTheme.register();
    desktopFonts = createSystemFontIpc({ ipcMain, getWindow: () => win, origin: ORIGIN });
    desktopFonts.register();
    htmlArtifactSecurity = createHtmlArtifactSecurity({ getWindow: () => win, origin: ORIGIN,
      hasSwitch: name => app.commandLine.hasSwitch(name) });
    htmlArtifactSecurity.installIpc(ipcMain);
    htmlArtifactSecurity.installSessionGuards(session.defaultSession);
    // 令牌头的注入必须赶在窗口发第一个请求之前装好
    installTokenHeader();
    // 「用系统默认程序打开文件」与「用系统浏览器打开链接」两个 IPC ——
    // 必须在 createWindow 之前注册，否则页面首帧就调用的话会拿到
    // "No handler registered"。
    installOpenPathHandler();
    const externalFiles = await installExternalFiles({
      ipcMain, dialog, getWindow: () => win, getServer: () => server, origin: ORIGIN,
      directory: app.getPath('userData'),
    });
    installOpenExternalHandler();
    installEnvironmentSetup({ ipcMain, dialog, getWindow: () => win, getServer: () => server, origin: ORIGIN });
    const desktopResources = {};
    try { appUpdate=installAppUpdate({app,ipcMain,origin:ORIGIN,getWindow:()=>win,getServer:()=>server,dialog,shell,
      // Use the frozen, dedicated Session rather than main's global Node fetch;
      // update redirects, host allowlists, size and SHA checks remain its owner.
      fetchImpl:createSessionFetch({ session: backendNetworkSession }),
      inspectDesktop:desktopResources.inspect=()=>{
        const states=[browserAgent?.agent.status(),...(runtimeBrowserHost?.statuses() || [])].filter(Boolean);
        return states.some(s=>s.busy||s.loading)?{ok:false,code:'busy-browser',error:'浏览器仍在执行操作或加载页面，请等待完成后重试。'}
          :{ok:true,browsers:states.filter(s=>s.open).length};
      },
      prepareDesktop:desktopResources.prepare=async()=>{
        await browserAgent?.bridge.invalidate(true);
        await runtimeBrowserHost?.prepareUpdate();
      },
      // A shutdown disposes Browser gateways. Restart the whole old application
      // after the helper has cancelled, so all capabilities are rebuilt.
      resumeBackend:()=>{app.relaunch();app.quit();},
      readUpdate:async (options={})=>{
        const force=options&&options.force===true?'?force=1':'';
        const r=await getJson(`${ORIGIN}/api/update${force}`,10000,{[TOKEN_HEADER]:AUTH_TOKEN});
        return r.body;
      },
      quit:async()=>{
        app.quit();
      },
    }); } catch {
      mlog('electron','electron.update_unavailable',{code:'UPDATE_CACHE_UNAVAILABLE'});
    }
    systemMaintenance = createSystemMaintenance({ getServer: () => server, updates: appUpdate,
      inspectDesktop: () => {
        const state = desktopResources.inspect?.();
        return !state?.ok || state.browsers > 0
          ? { ok: false, code: 'busy-browser', error: '请先关闭内置浏览器页面，保留未提交输入后再迁移。' } : state;
      },
      prepareDesktop: () => desktopResources.prepare?.(),
      relaunch: () => app.relaunch(), quit: () => app.quit() });
    systemStorageDesktop = createSystemStorageDesktop({ storage: systemStorage, dialog, getWindow: () => win,
      maintenance: systemMaintenance, ownsBackend: () => Boolean(server?.connected) });
    /* 右栏内置浏览器。与上面两个 handler 同一时机 —— 必须在 createWindow()
     * 之前注册，否则页面首帧调用会拿到 "No handler registered"。
     * WebContentsView 本身是惰性创建的：页面加载时不建，用户真打开右栏才建。 */
    const boundary = createBrowserNetworkBoundary(ORIGIN);
    browserProfiles = createBrowserProfiles({
      file: path.join(resolvedDataDirectory, 'browser-profiles.json'),
      sessionForPartition: partition => session.fromPartition(partition),
    });
    const browserAccess = createBrowserAccessStore(path.join(resolvedDataDirectory, 'browser-access.json'));
    browser = createBrowserController({ boundary, origin: ORIGIN, getWindow: () => win,
      ipcMain: { handle: (channel, handler) => ipcMain.handle(channel, htmlArtifactSecurity.guardHandler(handler)) },
      isVisible: () => !runtimeBrowserHost || runtimeBrowserHost.isLegacyVisible(),
      logEvent: (event, details) => mlog('electron', event, details) });
    browser.register();
    browserAgent = createBrowserAgentHost({ browser, origin: ORIGIN, getWindow: () => win, ipcMain,
      extensionPath: path.join(fs.existsSync(path.join(__dirname, 'server.cjs')) ? __dirname : ROOT,
        'extensions', 'pi-gui-browser', 'index.js') });
    await browserAgent.start();
    boundary.reserve(browserAgent.bridge.connection().url);
    runtimeBrowserHost = createRuntimeBrowserHost({ origin: ORIGIN, getWindow: () => win, ipcMain,
      profiles: browserProfiles, access: browserAccess, boundary, strictSender: true,
      async authorize(_scope, _tabId, action, details, signal) {
        const window = win;
        const current = () => window && window === win && !window.isDestroyed() && window.isVisible() && !signal?.aborted;
        if (!current()) return null;
        const originLabel = details?.origin || '';
        if (action === 'upload') {
          const selected = await dialog.showOpenDialog(window, { title: `选择要上传到 ${originLabel} 的文件`, properties: ['openFile'] });
          return selected.canceled || !current() ? null : { files: selected.filePaths };
        }
        if (action === 'download') {
          const selected = await dialog.showSaveDialog(window, { title: `允许从 ${originLabel} 下载` });
          return selected.canceled || !current() ? null : { file: selected.filePath };
        }
        const result = await dialog.showMessageBox(window, {
          type: 'warning', buttons: ['取消', '允许这次操作'], defaultId: 0, cancelId: 0,
          title: 'Agent 浏览器授权', message: action === 'evaluate' ? '允许 Agent 在网页中运行 JavaScript？' : '允许 Agent 提交网页内容？',
          detail: originLabel, noLink: true, signal,
        });
        return current() && result.response === 1 ? {} : null;
      },
      prepareSession: async partition => {
        const selected = session.fromPartition(partition);
        await systemNetwork.registerSession(selected);
        return () => systemNetwork.unregisterSession(selected);
      },
      onFocus: active => browser.setOccluded(active),
      logEvent: (event, details) => mlog('electron', event, details),
      extensionPath: path.join(fs.existsSync(path.join(__dirname, 'server.cjs')) ? __dirname : ROOT,
        'extensions', 'pi-gui-browser', 'index.js') });
    await runtimeBrowserHost.start();
    // 用户数据目录先建出来 —— 后端启动就要往里写 projects.json
    try {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
    } catch {
      /* 建不出来就让后端自己报错，别在这里拦 */
    }
    try {
      await ensureServer();
      const storageState = systemStorage.state();
      if (storageState.switched) {
        const metadata = await getJson(`${ORIGIN}/api/system/storage`, 5000, { [TOKEN_HEADER]: AUTH_TOKEN });
        const actual = metadata.body?.storage?.dataDirectory;
        const confirmed = await systemStorage.markStarted({ transactionId: storageState.transactionId,
          dataDirectory: resolvedDataDirectory, ok: actual === resolvedDataDirectory });
        if (actual !== resolvedDataDirectory || !confirmed.ok) throw Error('storage_start_unconfirmed');
      }
    } catch (err) {
      /* 注意：走到这里绝不能再去 loadURL。
       * 端口被别的程序占用时把窗口指向那个端口，用户会看到一个陌生的页面
       * 加一堆查不出原因的 API 报错 —— 那比直接报错难排查得多。 */
      const failedStorage = systemStorage?.state();
      if (failedStorage?.switched && failedStorage.phase === 'committed') {
        await systemStorage.markStarted({ transactionId: failedStorage.transactionId,
          dataDirectory: resolvedDataDirectory, ok: false }).catch(() => {});
      }
      mlog('electron', 'electron.backend_start_failed', { phase: 'startup', code: 'BACKEND_UNAVAILABLE' });
      try { mainLog?.close('backend_start_failed'); } catch { /* noop */ }
      dialog.showErrorBox('Pi GUI 启动失败', String(err.message || err));
      app.exit(1);
      return;
    }
    try {
      /* 长期目录授权保存在系统设置设施里；启动后先交给后端逐条重验，
       * 再创建窗口。恢复失败只影响“上次记住的目录”，不阻断应用启动。 */
      const restored = await externalFiles.restore();
      if (restored?.storeError) {
        mlog('electron', 'electron.external_grants_restore_warning', { code: restored.storeError });
      }
    } catch (error) {
      mlog('electron', 'electron.external_grants_restore_failed', {
        code: 'EXTERNAL_GRANTS_RESTORE_FAILED',
        error: String(error?.message || error).slice(0, 200),
      });
    }
    try {
      // 设置文件在主进程里校验；打开动作仍要经后端授权。
      await installEditorSettings({
        ipcMain, dialog, shell,
        getWindow: () => win,
        origin: ORIGIN,
        authToken: AUTH_TOKEN,
        tokenHeader: TOKEN_HEADER,
        directory: app.getPath('userData'),
      });
    } catch (error) {
      mlog('electron', 'electron.editor_settings_unavailable', {
        code: 'EDITOR_SETTINGS_UNAVAILABLE',
        error: error?.message || String(error),
      });
    }
    try {
      systemSettings = await createSystemSettings({ ipcMain, origin: ORIGIN, getWindow: () => win,
        directory: app.getPath('userData'), network: systemNetwork, storage: systemStorageDesktop,
        session: session.fromPartition(BROWSER_PARTITION), browserDirectory: session.defaultSession.getStoragePath(),
        cacheProviders: { defaultSession: session.defaultSession, codeCache: true,
          // Only in-memory Runtime Browser partitions belong to this cache bucket.
          getBuckets: () => [...new Set([...(browserProfiles?.getPartitions() || []), ...(runtimeBrowserHost?.partitions() || [])])]
            .filter(partition => !partition.startsWith('persist:'))
            .map(partition => session.fromPartition(partition)) },
        powerSaveBlocker, Tray, Menu, icon: applicationIcon(), quit: () => app.quit() });
      systemSettings.register();
      createWindow();
      mlog('electron', 'electron.window_created', { windowCount: 1, durationMs: Date.now() - bootAt });
    } catch (error) {
      try {
        mainLog?.crash('electron', 'app.uncaught_exception', error, { role: 'main', reason: 'window_create_failed' });
      } catch { /* noop */ }
      dialog.showErrorBox('Pi GUI 启动失败', '主窗口创建失败。请重新启动应用；若反复出现，请导出故障报告。');
      app.exit(1);
    }
    /* P2：凭据受限输入窗。主窗口建好后再挂，handler 才有 parent 可言。
     * 资格判定在 main 侧完成：只认本实例直属的后端子进程，且拒绝远程调试 /
     * 显式关闭沙箱的异常环境（Web、reused backend 在这里自然不满足）。 */
    try {
      credentialDesktop = createProviderCredentialDesktop({
        app, BrowserWindow, ipcMain, protocol, session, nativeTheme, dialog,
        getMainWindow: () => win,
        getBackend: () => server,
        /* FIX-04：保守资格判定（含 remote-debugging-pipe / inspect / 单进程 /
         * ELECTRON_DISABLE_SANDBOX 等）。true 或固定 reason 码。 */
        isDesktopQualified: () => {
          const verdict = desktopQualification({
            argv: process.argv,
            execArgv: process.execArgv,
            hasSwitch: name => app.commandLine.hasSwitch(name),
            env: process.env,
            backendConnected: Boolean(server && server.connected),
          });
          return verdict.ok === true ? true : verdict.reason;
        },
        page: credentialSheetPage,
        preloadPath: path.join(__dirname, 'provider-credential-preload.cjs'),
        logEvent: (event, details) => mlog('electron', event, details),
      });
    } catch {
      mlog('electron', 'electron.provider_credential_unavailable', { code: 'ATTACH_FAILED' });
    }
  });

  // A hidden window still exists. Actual destruction (including renderer
  // window.close/destroy paths) must never leave an inaccessible tray-only app.
  app.on('window-all-closed', () => {
    /* 兜底保存一次。
     *
     * 走到这里时 win 通常已经 destroyed，但 rememberBounds() 早就把最后一份
     * bounds 留在内存里了，所以照样写得出来。这一步覆盖的正是「窗口被 destroy、
     * close 事件不发」的那些关闭路径 —— 也就是实测发现 window.close() 会走的那条。 */
    saveWindowState();
    app.quit();
  });

  app.on('before-quit', event => {
    if (!systemSettings?.isSystemEnding() && systemMaintenance?.deferQuit(event)) return;
    if (systemSettings?.deferQuit(event)) return;
    if(appUpdate&&appUpdate.beforeQuit(event))return;
    if (!systemSettings?.isSystemEnding() && process.platform === 'win32' && server?.connected && environmentInstallQuit !== 'done') {
      event.preventDefault();
      if (environmentInstallQuit === null) {
        environmentInstallQuit = 'waiting';
        void waitForEnvironmentCleanup(server).then(() => {
          environmentInstallQuit = 'done';
          app.quit();
        });
      }
      return;
    }
    finishQuit();
  });
  app.on('will-quit', () => { systemSettings?.dispose(); });

  app.on('child-process-gone', (_event, details) => {
    mlog('electron', 'electron.child_process_gone', {
      type: details?.type ? String(details.type).slice(0, 40) : undefined,
      reason: details?.reason ? String(details.reason).slice(0, 80) : undefined,
      exitCode: Number.isFinite(details?.exitCode) ? details.exitCode : undefined,
    });
  });

  process.on('exit', () => {
    try { mainLog?.flushSync(); } catch { /* noop */ }
    systemSettings?.dispose();
    if (!quitting) killServer();
  });
}
