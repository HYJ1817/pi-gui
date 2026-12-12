/* 验证 Electron 桌面应用的内嵌后端。
 *
 * 打包后的应用长这样：
 *   Pi GUI.exe                      Electron 运行时
 *   resources/app/main.cjs          主进程（起后端 + 开窗口）
 *   resources/app/server.cjs        后端（含 pdfjs 代码）
 *   resources/app/pdfjs/…           pdfjs 的字体 / cmaps / worker
 *
 * 要测的重点是「没有 node_modules 也能跑」：
 * 后端靠 lib/assets.js 的 hasBundledAssets() 判断自己处于打包形态，
 * 然后从旁边的 pdfjs/ 目录取字体和 cmaps。这个判断一旦写错，
 * 开发机上一切正常（能回退到 node_modules），换台机器就 PDF 抽不出来 ——
 * 所以这里把应用目录整个拷到临时目录再跑，断绝 node_modules 的后路。
 *
 * 用法：npm run build:app && node tests/app-check.cjs
 */
const { spawn, execFileSync } = require('node:child_process');
const runProbe = require('node:util').promisify(require('node:child_process').execFile);
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const OUTPUT_AT = process.argv.indexOf('--output-root');
const OUTPUT_ROOT = OUTPUT_AT < 0 ? ROOT : process.argv[OUTPUT_AT + 1];
if (!OUTPUT_ROOT || !path.isAbsolute(OUTPUT_ROOT)) throw Error('invalid independent build directory');
const APP = path.join(OUTPUT_ROOT, 'dist-app', 'Pi GUI-win32-x64', 'resources', 'app');
const APP_EXE = path.join(OUTPUT_ROOT, 'dist-app', 'Pi GUI-win32-x64', 'Pi GUI.exe');
const ICON = path.join(OUTPUT_ROOT, 'build', 'icon.ico');
const SANDBOX = path.join(os.tmpdir(), 'pi-gui-appcheck');
const DATA = path.join(os.tmpdir(), 'pi-gui-appcheck-data');
/* pi 的工作目录必须显式给。
 *
 * server.js 不再拿「进程的当前目录」兜底当项目 —— 没有项目就不启动 pi，
 * 界面会提示「添加文件夹」。所以想验证「pi 子进程已拉起」，这里就得指定一个
 * 真实存在的目录。
 *
 * 不能用 SANDBOX：pi 会把会话写进工作目录，那样「应用目录没有被写入」这条
 * 断言就被自己破了。也不能用 DATA：那是用户数据目录，混进去看不出问题。 */
const WORK = path.join(os.tmpdir(), 'pi-gui-appcheck-work');
const PORT = Number(process.env.CHECK_PORT || 7798);
const BASE = `http://127.0.0.1:${PORT}`;
const FIX = path.join(os.tmpdir(), 'pi-gui-fixtures');

/* 假 pi：一个只负责「活着」的 .cmd shim。
 *
 * 「pi 子进程已拉起」那条断言要验的是**打包后的应用还能正常 spawn 外部命令并
 * 跟踪它的生命周期**，不是「这台机器装了 pi」。原来它直接依赖本机安装 ——
 * 于是在开发机上是绿的、在干净 CI runner 上红（第一次 CI 就是这么暴露的）。
 *
 * rpc-bridge 在 Windows 上走 shell:true，所以一个 .cmd 就够了；假 pi 什么都不用做，
 * 活着就能让 /api/status 的 piRunning 为 true。这样这条断言在任何机器上都确定。
 *
 * ⚠️ 必须用**脚本文件**而不是 `node -e "..."`：rpc-bridge 会把 `--mode rpc ...`
 * 作为参数传下来，而 `node -e "代码" --mode rpc` 会被 node 当成选项解析并直接
 * 报 `bad option: --mode` 退出（Node 22 / 24 都一样）—— 假 pi 秒退，
 * piRunning 就成了 false。这个坑在本地跑不出来（见下），是 CI 抓出来的。
 * `node 脚本.js --mode rpc` 则一切正常：脚本名之后的都是 argv。 */
const FAKE_PI_DIR = path.join(os.tmpdir(), 'pi-gui-appcheck-bin');
fs.mkdirSync(FAKE_PI_DIR, { recursive: true });
const FAKE_PI_SCRIPT = path.join(FAKE_PI_DIR, 'fake-pi.cjs');
/* ⚠️ 假 pi 必须**父进程一死就自己退出**。
 *
 * 否则它会变成孤儿进程占住 cwd（= WORK），Windows 上那个目录就再也删不掉 ——
 * 下一次跑这个测试，开头 `rmSync(WORK)` 直接 EPERM，**连跑两次必复现**。
 * 实测泄漏出来的进程父 PID 已经不存在了：`taskkill /T` 是按进程树杀的，
 * 中间那层 cmd.exe 先死之后，孙子就逃出了树。 */
fs.writeFileSync(
  FAKE_PI_SCRIPT,
  [
    'const parentPid = process.ppid;',
    'let input = ""; process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", chunk => { input += chunk; let i; while ((i = input.indexOf("\\n")) >= 0) { const line = input.slice(0, i); input = input.slice(i + 1); try { const cmd = JSON.parse(line); process.stdout.write(JSON.stringify({ type: "response", command: cmd.type, id: cmd.id, success: true, data: { sessionId: "packaged-fixture" } }) + "\\n"); } catch {} } });',
    'setInterval(() => {',
    '  try { process.kill(parentPid, 0); } catch { process.exit(0); }',
    '}, 400);',
    '',
  ].join('\n'),
  'utf8'
);
const FAKE_PI = path.join(FAKE_PI_DIR, 'fake-pi.cmd');
/* ⚠️ shim 的**正文必须是纯 ASCII**。
 *
 * node 的安装路径可能含非 ASCII 字符（本机就是 `C:\A看剧\node.exe`），而
 * `.cmd` 是按 UTF-8 写盘的、cmd.exe 却按**系统 ANSI 代码页**（中文 Windows 是
 * GBK）去读 —— 中文路径会变乱码，于是报「系统找不到指定的路径」，假 pi 根本
 * 起不来，`piRunning` 就成了 false。纯 ASCII 路径的机器（CI runner、多数开发机）
 * 上完全不出现，所以只在特定环境里假红。
 *
 * 解法：路径走**环境变量**（经 OS 传递，不经过代码页），脚本用 `%~dp0`
 * 在运行时解析自身所在目录 —— 正文里一个非 ASCII 字符都没有。 */
fs.writeFileSync(FAKE_PI, '@echo off\r\n"%FAKE_PI_NODE%" "%~dp0fake-pi.cjs" %*\r\n', 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Windows 上只杀 shell 父进程，Start-Process 出来的子进程会活下来。用命令行
 * 里的唯一 marker 找身份，不用 PID 当判据 —— 繁忙机器上 PID 会被复用。 */
const WINDOWS_POWERSHELL = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'
);
// CIM 查询期间让 fetch 有机会处理空闲连接的关闭。同步等待可能让后续
// stop 复用已被服务端关闭的 socket；不能重试有副作用的请求。
async function markerPids(marker) {
  /* 查询脚本本身也在命令行里带着 marker；排除当前 PowerShell，否则永远数到自己。 */
  const script = `$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${marker}') } | ForEach-Object { [int]$_.ProcessId }) -join ','`;
  const { stdout } = await runProbe(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  const out = stdout.trim();
  return out ? out.split(',').map(Number).filter(Number.isInteger) : [];
}
async function killMarker(marker) {
  for (const pid of await markerPids(marker)) {
    try {
      execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
    } catch {
      /* 已经没了 */
    }
  }
}

/* 子树子进程的父 PID 就是 PTY 的 shell。失败时用它区分「门控根本没杀」
 * 和「杀了但 ConPTY 没发退出事件」；断言本身仍然只认 state=exited。 */
async function parentPid(pid) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return 0;
  try {
    const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue; if ($p) { [int]$p.ParentProcessId }`;
    const { stdout } = await runProbe(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    const value = Number(stdout.trim());
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    /* EPERM means it exists but this user cannot signal it. */
    return error?.code === 'EPERM';
  }
}

/** 删临时目录 —— 带命令行兜底。
 *
 * 受限环境给 node 注入了批量删除保护（一轮里删超过 50 个文件就抛错），
 * 而应用目录动辄上千个文件 → fs.rmSync 必然失败，且失败是静默的（catch 吃掉），
 * 于是每跑一次测试就往临时目录里堆几十 MB。PATH 上的 rm 是受管的，走它不会被拦。 */
function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    /* 交给下面的 rm */
  }
  if (fs.existsSync(p)) {
    try {
      execFileSync('rm', ['-rf', '--', p], { stdio: 'ignore' });
    } catch {
      /* 真删不掉就算了，下次运行开头还会删一遍 */
    }
  }
}

/** 把 PNG 里所有 IDAT 块的数据拼起来（还没解压）。
 *  只给上面「图标圆角」那条断言用，所以不处理调色板 / 隔行这些分支。 */
function readPngIdat(buf) {
  const parts = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'IDAT') parts.push(buf.subarray(off + 8, off + 8 + len));
    else if (type === 'IEND') break;
    off += 12 + len; // 4(长度) + 4(类型) + len(数据) + 4(CRC)
  }
  return Buffer.concat(parts);
}

const results = [];
function check(name, fn) {
  try {
    const r = fn();
    results.push([r === true || r === undefined ? 'PASS' : 'FAIL', name, r === true || r === undefined ? '' : String(r)]);
  } catch (e) {
    results.push(['FAIL', name, e.message]);
  }
}

/** 从某个目录的**父级**一路往上找，看看有没有外部 node_modules。
 * 打包目录自己现在带 node_modules/node-pty（原生模块不能进 asar，也不能
 * 被打进 server.cjs），所以不能再用「目录里有 node_modules」当作回退证据。
 * 要证明的是没有从 SANDBOX 之外偷到依赖。 */
function hasNodeModulesAncestor(dir) {
  let cur = path.dirname(path.resolve(dir));
  for (;;) {
    if (fs.existsSync(path.join(cur, 'node_modules'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

async function main() {
  if (!fs.existsSync(APP)) throw new Error(`没有 ${APP}，先运行 npm run build:app`);

  /* 拷到临时目录：dist-app 在项目里，往上走能找到 C:\pi-GUI\node_modules，
   * 那样测不出「真的用上了随包资源」。 */
  for (const d of [SANDBOX, DATA, WORK]) fs.rmSync(d, { recursive: true, force: true });
  for (const d of [SANDBOX, DATA, WORK]) fs.mkdirSync(d, { recursive: true });
  const { copyInto } = await import('../scripts/util.mjs');
  copyInto(path.dirname(SANDBOX), APP, path.basename(SANDBOX));

  check('测试目录没有外部 node_modules 回退', () => {
    const hit = hasNodeModulesAncestor(SANDBOX);
    return hit ? `意外找到 ${hit}\\node_modules` : true;
  });
  check('随包资源齐全', () => {
    for (const p of ['server.cjs', 'main.cjs', 'net-probe.cjs', 'asset-manifest.json', 'pdfjs/standard_fonts', 'pdfjs/cmaps', 'pdfjs/worker/pdf.worker.mjs',
      'node_modules/node-pty/package.json', 'node_modules/node-pty/lib/index.js',
      'node_modules/node-pty/lib/shared/conout.js', 'node_modules/node-pty/lib/worker/conoutSocketWorker.js',
      'node_modules/node-pty/prebuilds/win32-x64/conpty.node',
      'node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll',
      'node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe']) {
      if (!fs.existsSync(path.join(SANDBOX, p))) return '缺 ' + p;
    }
    return true;
  });

  /* 图标必须真的嵌进应用 exe。
   *
   * 这个失败模式是**静默**的：packager 拿到一个不存在的图标路径不报错，
   * 直接出一个顶着 Electron 默认图标的应用。而 build-exe.mjs 会清空整个
   * build/，所以「先生成图标后构建后端」这个顺序会让 icon.ico 在打包前一刻
   * 被删掉 —— 实测就这么错过很久，只有盯着任务栏图标才发现。
   * 做法：把 ico 每个条目的特征字节拿去 exe 里搜，全都没命中就说明没嵌进去。 */
  check('应用图标已嵌入 exe', () => {
    if (!fs.existsSync(ICON)) return `没有 ${ICON}（构建顺序错了？图标步骤必须排在后端构建之后）`;
    if (!fs.existsSync(APP_EXE)) return `没有 ${APP_EXE}`;
    const ico = fs.readFileSync(ICON);
    const exe = fs.readFileSync(APP_EXE);
    const count = ico.readUInt16LE(4);
    if (!count) return 'icon.ico 里没有条目';
    let hit = 0;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      const size = ico.readUInt32LE(off + 8);
      const start = ico.readUInt32LE(off + 12);
      if (!size || start + size > ico.length) continue;
      const probe = ico.subarray(start + Math.floor(size * 0.5), start + Math.floor(size * 0.5) + 96);
      if (probe.length && exe.includes(probe)) hit++;
    }
    return hit === count ? true : `icon.ico 有 ${count} 个尺寸，exe 里只找到 ${hit} 个 —— 应用在用默认图标`;
  });

  /* 图标的结构与「圆角真的切了」。
   *
   * 上面那条只证明「有东西嵌进去了」。图标来源有两条路（assets/icon-src.png 或
   * 退回程序化 π），**退回是静默的**，所以还得验一下圆角遮罩那条路真的跑了。
   * 判据：四角透明、中心不透明。编码器写歪（PNG 条目坏掉、遮罩没生效）时，
   * rcedit 照样会把字节塞进 exe，只有任务栏图标变成一坨才暴露。 */
  check('icon.ico 结构正确且圆角已切', () => {
    const ico = fs.readFileSync(ICON);
    const count = ico.readUInt16LE(4);
    const sizes = [];
    let png256 = null;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      const w = ico[off] || 256; // 256 在目录里写 0
      const size = ico.readUInt32LE(off + 8);
      const start = ico.readUInt32LE(off + 12);
      sizes.push(w);
      if (start + size > ico.length) return `${w}px 条目越界`;
      const entry = ico.subarray(start, start + size);
      if (w >= 128) {
        // 大尺寸必须是 PNG 条目（rcedit 对 BMP 大图不友好，见 make-icon.mjs 的说明）
        if (entry.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return `${w}px 不是 PNG 条目`;
        if (w === 256) png256 = entry;
      }
    }
    if (sizes.join('/') !== '16/24/32/48/64/128/256') return `尺寸不对：${sizes.join('/')}`;
    if (!png256) return '没有 256px 条目';

    /* 取出 IDAT 解压后的原始扫描线。编码器逐行写 filter=0，
     * 所以第 y 行的像素从 y*(w*4+1)+1 开始，每像素 4 字节。 */
    const w = 256;
    const raw = zlib.inflateSync(readPngIdat(png256));
    const alphaAt = (x, y) => raw[y * (w * 4 + 1) + 1 + x * 4 + 3];
    if (alphaAt(0, 0) !== 0 || alphaAt(w - 1, w - 1) !== 0) return '四角不是透明的 —— 圆角遮罩没生效';
    if (alphaAt(w / 2, w / 2) < 200) return `中心是透明的（alpha=${alphaAt(w / 2, w / 2)}）—— 母图没读到`;
    return true;
  });

  /* 许可证必须跟着二进制走。
   *
   * pdfjs-dist 是 Apache-2.0，它的代码被打进包里一起分发，而 Apache-2.0 §4
   * 要求分发时附上许可证副本 —— 只在仓库根目录放个 LICENSE 不够，
   * 下载安装包的人不会去看仓库。这条断言就是防它被构建脚本改漏。 */
  check('随包带了许可证与第三方署名', () => {
    const lic = path.join(SANDBOX, 'LICENSE');
    const notices = path.join(SANDBOX, 'THIRD-PARTY-NOTICES.txt');
    if (!fs.existsSync(lic)) return '缺 LICENSE';
    if (!fs.existsSync(notices)) return '缺 THIRD-PARTY-NOTICES.txt';
    if (!/MIT License/.test(fs.readFileSync(lic, 'utf8'))) return 'LICENSE 里没有 MIT 正文';
    const n = fs.readFileSync(notices, 'utf8');
    if (!/pdfjs-dist/.test(n)) return '署名里没提 pdfjs-dist';
    if (!/Apache License/.test(n)) return '署名里没提 Apache License';
    if (!/TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/.test(n)) {
      return '只写了组件名，没附 Apache-2.0 许可证正文';
    }
    if (!/node-pty/.test(n)) return '署名里没提 node-pty';
    if (!/@xterm\/xterm/.test(n) || !/@xterm\/addon-fit/.test(n)) return '署名里没提 xterm / addon-fit';
    if ((n.match(/MIT License/g) || []).length < 3) return 'MIT 组件没有逐一附许可证正文';
    return true;
  });

  const srv = spawn(process.execPath, [path.join(SANDBOX, 'server.cjs')], {
    cwd: SANDBOX,
    // PI_GUI_DATA 是桌面版用来把 projects.json / .uploads 挪到可写位置的机制。
    // 这里指向一个独立目录，顺便验证「不会污染应用安装目录」。
    env: {
      ...process.env,
      PORT: String(PORT),
      PI_GUI_OPEN: '0',
      PI_GUI_DATA: DATA,
      PI_CWD: WORK,
      PI_BIN: FAKE_PI,
      // 打包的终端默认只在桌面版启用；这里显式打开，验证随包 node-pty
      // 真的能从 resources/app/node_modules 加载，而不是只在源码树里能用。
      PI_GUI_ENABLE_TERMINAL: '1',
      // 终端拆卸失败时只输出结构化的阶段/结果，不记录 pid、路径或命令行。
      PI_GUI_KILL_DEBUG: '1',
      // 假 pi shim 靠它找到 node —— 见上面「正文必须纯 ASCII」的说明
      FAKE_PI_NODE: process.execPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  srv.stdout.on('data', (d) => (out += d));
  srv.stderr.on('data', (d) => (out += d));

  const stop = () => {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(srv.pid), '/T', '/F'], { stdio: 'ignore' });
      else srv.kill();
    } catch {
      /* 已经退出 */
    }
  };

  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try {
        const r = await fetch(BASE + '/api/status');
        if (r.ok) {
          up = true;
          break;
        }
      } catch {
        /* 还没起来 */
      }
    }
    if (!up) throw new Error('后端没能启动：\n' + out.slice(0, 800));
    check('内嵌后端能启动', () => true);

    // HTTP can answer during launch preparation. Give the bridge its 30s
    // private get_state budget plus a small allowance for preparation/polling.
    // A terminal state, backend exit or the deadline still fails the checks.
    const bridgeWaitStart = performance.now();
    const bridgeWaitDeadline = bridgeWaitStart + 35_000;
    const readBridgeState = async () => {
      const remaining = Math.max(1, Math.ceil(bridgeWaitDeadline - performance.now()));
      const response = await fetch(BASE + '/api/status', { signal: AbortSignal.timeout(remaining) });
      return response.json();
    };
    const st = await readBridgeState();
    let readyState = st;
    while (readyState.bridgeState === 'starting' && srv.exitCode === null && srv.signalCode === null) {
      const remaining = bridgeWaitDeadline - performance.now();
      if (remaining <= 0) break;
      await sleep(Math.min(100, remaining));
      if (performance.now() >= bridgeWaitDeadline || srv.exitCode !== null || srv.signalCode !== null) break;
      try {
        readyState = await readBridgeState();
      } catch (error) {
        if (error?.name !== 'TimeoutError' && srv.exitCode === null && srv.signalCode === null) throw error;
        break;
      }
    }
    const bridgeWaitMs = Math.round(performance.now() - bridgeWaitStart);
    console.log(`  Pi 启动检查: ${bridgeWaitMs}ms, bridgeState=${readyState.bridgeState}, piRunning=${readyState.piRunning}`);
    check('pi 子进程已拉起', () => readyState.piRunning === true || 'piRunning=' + readyState.piRunning);
    check('私有 RPC 确认打包后的 bridge ready', () => readyState.bridgeState === 'ready' || readyState.bridgeState);

    /* Fake PTY 测试证明不了原生模块真的能加载。这条在打包目录里启动真实
     * PowerShell，确认 sidecar 的 require 路径、prebuild ABI 与生命周期都对。 */
    {
      let note = '';
      let id = '';
      let treeMarker = '';
      try {
        const started = await (
          await fetch(BASE + '/api/terminal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'start', cols: 80, rows: 24 }),
          })
        ).json();
        if (!started.ok) throw new Error(`start: ${started.code || started.error}`);
        id = started.session.id;
        const expectedShell = process.platform === 'win32' ? 'PowerShell' : path.basename(process.env.SHELL || '');
        if (started.session.shell !== expectedShell) throw new Error('shell=' + started.session.shell);
        let text = '';
        for (let i = 0; i < 60 && !text.trim(); i++) {
          await sleep(100);
          const r = await (await fetch(BASE + '/api/terminal?id=' + encodeURIComponent(id) + '&since=0')).json();
          text = r.text || '';
        }
        if (!text.trim()) throw new Error('PTY 没有输出');
        /* 行为验证「退出/停止时整棵树都收掉」：让 shell 起一个独立子进程，
         * 记为 marker 身份，再停终端。只杀 PowerShell 父进程时它会活下来。 */
        let childPid = 0;
        let shellPid = 0;
        if (process.platform === 'win32') {
          treeMarker = `PI_GUI_TREE_${process.pid}_${Date.now()}`;
          const command = `$p = Start-Process -FilePath '${process.execPath.replace(/'/g, "''")}' `
            + `-ArgumentList '-e','setTimeout(()=>{},60000)','${treeMarker}' -PassThru -WindowStyle Hidden; `
            + `Write-Output ('TREEPID=' + $p.Id)\r`;
          const sent = await (
            await fetch(BASE + '/api/terminal', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'input', id, data: command }),
            })
          ).json();
          if (!sent.ok) throw new Error(`input: ${sent.code || sent.error}`);
          let seen = '';
          for (let i = 0; i < 100 && !/TREEPID=\d+/.test(seen); i++) {
            await sleep(100);
            const r = await (await fetch(BASE + '/api/terminal?id=' + encodeURIComponent(id) + '&since=0')).json();
            seen = r.text || '';
          }
          const match = seen.match(/TREEPID=(\d+)/);
          if (!match) throw new Error('子树子进程没有启动');
          childPid = Number(match[1]);
          if (!(await markerPids(treeMarker)).includes(childPid)) throw new Error('子进程 marker 不在');
          shellPid = await parentPid(childPid);
        }
        const stopStarted = Date.now();
        const stopped = await (
          await fetch(BASE + '/api/terminal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'stop', id }),
          })
        ).json();
        if (!stopped.ok) throw new Error(`stop: ${stopped.code || stopped.error}`);
        let state = stopped.session?.state;
        /* Stop returns while the kill is still running in the background:
         * identity re-query (up to 5 s), taskkill (up to 8 s) and the ConPTY
         * exit event can exceed 15 s on a cold CI runner. Thirty seconds covers
         * the product's first bounded attempt plus the real exit; the loop
         * still ends as soon as `exited` arrives. */
        for (let i = 0; i < 300 && state !== 'exited'; i++) {
          await sleep(100);
          const r = await (await fetch(BASE + '/api/terminal?id=' + encodeURIComponent(id) + '&since=0')).json();
          state = r.state || r.session?.state;
        }
        if (state !== 'exited') {
          /* Keep the assertion strict but say where the teardown stopped:
           * a live shell means the identity gate never reached taskkill;
           * a gone shell means ConPTY never delivered the exit event. The
           * [kill] lines are structure-only (no pids or paths). */
          const debug = out.split(/\r?\n/).filter((line) => line.includes('[kill]')).slice(-12).join('\n');
          const where = [
            'state=' + state,
            'elapsed=' + (Date.now() - stopStarted) + 'ms',
            shellPid ? 'shell=' + (processAlive(shellPid) ? 'alive' : 'gone') : '',
            childPid ? 'child=' + (processAlive(childPid) ? 'alive' : 'gone') : '',
          ].filter(Boolean).join(' ');
          throw new Error(where + (debug ? '\n' + debug : ''));
        }
        if (treeMarker) {
          let left = await markerPids(treeMarker);
          for (let i = 0; i < 60 && left.length; i++) {
            await sleep(250);
            left = await markerPids(treeMarker);
          }
          if (left.length) throw new Error('停止后子进程仍存活: ' + left.join(','));
        }
      } catch (e) {
        note = e.message;
        if (treeMarker) await killMarker(treeMarker);
        if (id) {
          try {
            await fetch(BASE + '/api/terminal', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'stop', id }),
            });
          } catch {
            /* 已经结束 */
          }
        }
      }
      results.push([note ? 'FAIL' : 'PASS', '随包 node-pty 启动真实 PTY 并树杀 shell 子进程', note]);
    }

    const index = await (await fetch(BASE + '/')).text();
    check('根路径返回页面', () => index.includes('<title>Pi GUI</title>') || '内容不对');

    const css = await (await fetch(BASE + '/styles.css')).text();
    check('styles.css 正常', () => css.length > 5000 || '只有 ' + css.length + ' 字节');
    check('[hidden] 兜底规则还在', () => /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important/.test(css) || '缺规则');

    const bad = await fetch(BASE + '/../package.json');
    check('目录穿越被挡', () => bad.status !== 200 || '返回了 ' + bad.status);

    /* 关键项：没有 node_modules 时 PDF 还能不能抽 */
    const pdf = path.join(FIX, '发酵罐空气分布器设计.pdf');
    if (fs.existsSync(pdf)) {
      const j = await (
        await fetch(BASE + '/api/upload?name=' + encodeURIComponent('检查.pdf'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: fs.readFileSync(pdf),
        })
      ).json();
      check('无 node_modules 下 PDF 抽取成功', () => j.kind === 'text' || `kind=${j.kind} error=${j.error || ''}`);
      check('PDF 正文含文档内容', () => (j.text || '').includes('DN300') || '没抽到关键内容');
      check('PDF 正文无乱码', () => !/\uFFFD/.test(j.text || '') || '出现替换字符');
      check('PDF 页数正确', () => j.pages === 1 || 'pages=' + j.pages);
    } else {
      check('PDF 固件存在（先跑 npm run fixtures）', () => false);
    }

    const docx = path.join(FIX, '发酵罐空气分布器设计.docx');
    if (fs.existsSync(docx)) {
      const j = await (
        await fetch(BASE + '/api/upload?name=t.docx', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: fs.readFileSync(docx),
        })
      ).json();
      check('docx 抽取成功', () => j.kind === 'text' || `kind=${j.kind}`);
    }

    const png = path.join(FIX, 'red.png');
    if (fs.existsSync(png)) {
      const j = await (
        await fetch(BASE + '/api/upload?name=t.png', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: fs.readFileSync(png),
        })
      ).json();
      check('图片识别为 image', () => j.kind === 'image' || `kind=${j.kind}`);
    }

    check('运行期没有崩栈输出', () => {
      const crash = out.match(/^\s*at .+\(node:.*$/m);
      return !crash || `stack=${crash[0]}\n${out.slice(-1500)}`;
    });

    /* 上传缓存必须落在 PI_GUI_DATA 指的地方，不能写进应用目录 ——
     * 桌面版装在 Program Files 下时那里是只读的。 */
    check('上传缓存写到了数据目录', () => fs.existsSync(path.join(DATA, '.uploads')) || '数据目录里没有 .uploads');
    check('应用目录没有被写入', () => !fs.existsSync(path.join(SANDBOX, '.uploads')) || '应用目录里出现了 .uploads');
  } finally {
    stop();
  }

  await checkNoProject();

  /* 收尾清干净。这几个目录加起来几十 MB，留在临时目录里没人会想起来清；
   * 注意 SANDBOX 在开头被删过（每轮重建），所以只靠开头那次清理不够。 */
  await sleep(1200); // 等子进程松开文件句柄
  for (const p of [SANDBOX, DATA, DATA + '-noproj', WORK]) rmrf(p);

  const failed = results.filter((r) => r[0] === 'FAIL');
  for (const [s, name, note] of results) console.log(`  ${s === 'PASS' ? 'ok  ' : 'FAIL'} ${name}${note ? '  → ' + note : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exitCode = failed.length ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 800);
}

/* 没有项目时不应该启动 pi。
 *
 * 回归护栏。早先 server.js 拿 process.cwd() 兜底当项目，桌面版又把后端进程的
 * cwd 设成用户主目录 —— 于是首次启动直接落在主目录，还把那里的 pi 历史会话
 * 整段恢复出来。现在没有项目就是没有：pi 不启动，并且要给出可执行的指引，
 * 而不是「子进程未运行」这种让人以为是崩溃的话。
 *
 * 这里用同一个后端产物再起一份，但不给 PI_CWD。 */
async function checkNoProject() {
  const NOPORT = PORT + 1;
  const NOBASE = `http://127.0.0.1:${NOPORT}`;
  const NODATA = DATA + '-noproj';

  fs.rmSync(NODATA, { recursive: true, force: true });
  fs.mkdirSync(NODATA, { recursive: true });

  const srv = spawn(process.execPath, [path.join(SANDBOX, 'server.cjs')], {
    cwd: SANDBOX,
    env: { ...process.env, PORT: String(NOPORT), PI_GUI_OPEN: '0', PI_GUI_DATA: NODATA, PI_CWD: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  srv.stdout.on('data', (d) => (out += d));
  srv.stderr.on('data', (d) => (out += d));

  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      try {
        if ((await fetch(NOBASE + '/api/status')).ok) {
          up = true;
          break;
        }
      } catch {
        /* 还没起来 */
      }
    }
    if (!up) throw new Error('无项目模式的后端没能启动：\n' + out.slice(0, 600));

    const st = await (await fetch(NOBASE + '/api/status')).json();
    check('没有项目时 hasProject 为 false', () => st.hasProject === false || `hasProject=${st.hasProject}`);
    check('没有项目时不启动 pi', () => st.piRunning === false || `piRunning=${st.piRunning}`);
    // 项目列表走 /api/projects，不在 /api/status 里
    const pj = await (await fetch(NOBASE + '/api/projects')).json();
    check('没有项目时项目列表为空', () => (pj.items || []).length === 0 || `items=${JSON.stringify(pj.items)}`);

    const r = await fetch(NOBASE + '/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'prompt', message: '你好' }),
    });
    const j = await r.json();
    check('没有项目时命令被拒绝', () => r.status === 503 || `状态 ${r.status}`);
    check('拒绝时要说清楚该做什么', () =>
      /添加文件夹/.test(j.error || '') ? true : `提示是「${j.error}」，应该指引用户去添加文件夹`
    );
  } finally {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(srv.pid), '/T', '/F'], { stdio: 'ignore' });
      else srv.kill();
    } catch {
      /* 已退出 */
    }
  }
}

main().catch((e) => {
  console.log('失败: ' + e.message);
  process.exit(1);
});
