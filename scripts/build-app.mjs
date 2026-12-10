/* 把 Pi GUI 打成真正的桌面应用（Electron）。
 *
 * 和「单文件 exe」的区别：
 *   - build/Pi GUI.exe 是 Node SEA，双击后仍要开浏览器 —— 本质是本地网页
 *   - 这里的产物是独立进程、独立窗口、独立任务栏图标的桌面程序，不经过浏览器
 *
 * 目录结构（打包后）：
 *   Pi GUI.exe                         Electron 运行时（窗口、Chromium）
 *   resources/app/main.cjs             主进程：起后端 + 开窗口
 *   resources/app/server.cjs           后端（esbuild 打的单文件，含 pdfjs 代码）
 *   resources/app/public/…             前端静态资源（index.html / app.js / styles.css）
 *   resources/app/pdfjs/…              pdfjs 的字体 / cmaps / worker
 *
 * 后端用 Electron 自带的 Node 跑（ELECTRON_RUN_AS_NODE），不再另带一份运行时。
 * 早先的做法是把 Node SEA 单文件 exe 塞进 resources/，结果是 Electron 和它
 * 各装一套 Node，白胖 93 MB —— 现在省掉了。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import * as esbuild from 'esbuild';
// 删目录 / 算体积 / 拷文件这套东西安装程序脚本也要用，统一放 scripts/util.mjs
import { sizeOf, mb, copyInto, removePaths, clearDir, COPYRIGHT } from './util.mjs';
import { stageNodePty } from './node-pty-package.mjs';
import { fontDistributionNotice } from './preview-font-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputAt = process.argv.indexOf('--output-root');
const OUTPUT_ROOT = outputAt < 0 ? ROOT : process.argv[outputAt + 1];
if (!OUTPUT_ROOT || !path.isAbsolute(OUTPUT_ROOT)) throw new Error('--output-root requires an absolute build directory');
const BUILD = path.join(OUTPUT_ROOT, 'build');
const STAGE = path.join(BUILD, 'electron-app');
const OUT = path.join(OUTPUT_ROOT, 'dist-app');
if (outputAt >= 0 && (fs.existsSync(STAGE) || fs.existsSync(OUT))) throw new Error('independent application output must be fresh');
const PDFJS = path.join(ROOT, 'node_modules', 'pdfjs-dist');
const APP_NAME = 'Pi GUI';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
/* 由 make-icon.mjs 生成。注意它在 build/ 里，而 build-exe.mjs 会清空 build/ —— 
 * 所以生成图标的步骤必须排在构建后端之后（见下面的步骤顺序）。 */
const ICON = path.join(BUILD, 'icon.ico');

/* Chromium 自带几十种语言的 .pak，我们只需要中文和英文兜底，其余全部删掉。
 * 语言包不删的话光这一项就 48 MB。 */
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);

const step = (n, msg) => console.log(`\n[${n}] ${msg}`);

/* 1. 后端产物：server.cjs（含 pdfjs 代码）+ asset-manifest.json
 *
 * **必须在生成图标之前。** build-exe.mjs 开头会把整个 build/ 清掉重建，
 * 谁先写进去都会被它删掉 —— 早先的顺序是「先图标后后端」，
 * 于是 build/icon.ico 每次都在打包前一刻被删，Electron 拿到一个不存在的
 * 图标路径又不报错，结果应用一直顶着 Electron 默认图标。
 * 这类「参数指向不存在的文件但静默通过」的问题，只能靠顺序约束 + 断言挡住。 */
step(1, '构建后端产物');
const serverCjs = path.join(BUILD, 'server.cjs');
const credentialWorker = path.join(BUILD, 'provider-credentials.cjs');
if (process.argv.includes('--rebuild') || !fs.existsSync(serverCjs) || !fs.existsSync(credentialWorker)) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-exe.mjs'), ...(outputAt >= 0 ? ['--output-root', OUTPUT_ROOT] : [])], { stdio: 'inherit', cwd: ROOT });
} else {
  console.log('  复用已有的 build/server.cjs（要重建加 --rebuild）');
}

/* 2. 图标 */
step(2, '生成图标');
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'make-icon.mjs'), ...(outputAt >= 0 ? ['--output-root', OUTPUT_ROOT] : [])], { stdio: 'inherit', cwd: ROOT });

/* 3. 组装应用目录
 *
 * pdfjs 的字体 / cmaps / worker 必须和 server.cjs 放在一起：
 * lib/assets.js 的 hasBundledAssets() 靠 asset-manifest.json 判断
 * 「这是打包形态」，然后 materializeDir 会在非 SEA 下直接返回
 * ROOT/pdfjs/xxx —— ROOT 就是本目录。少一样 PDF 就会抽不出中文。 */
step(3, '组装应用目录');
clearDir(STAGE);
fs.mkdirSync(STAGE, { recursive: true });

fs.writeFileSync(
  path.join(STAGE, 'package.json'),
  JSON.stringify({ name: 'pi-gui', productName: APP_NAME, version: VERSION, main: 'main.cjs' }, null, 2)
);
/* 主进程相关的 .cjs 全部带上 —— main.cjs 会 require 同目录的 net-probe.cjs，
 * 少带一个就是「打包后启动即崩、开发时完全正常」的经典形态。
 * 用遍历而不是逐个 copyFileSync：以后再加同目录模块不必记得回来补一行。 */
for (const f of fs.readdirSync(path.join(ROOT, 'electron')).filter((n) => n.endsWith('.cjs') || n === 'update-helper.ps1')) {
  fs.copyFileSync(path.join(ROOT, 'electron', f), path.join(STAGE, f));
}
fs.copyFileSync(ICON, path.join(STAGE, 'icon.ico')); // Native Tray uses the same artwork as the exe.
fs.copyFileSync(serverCjs, path.join(STAGE, 'server.cjs'));
fs.mkdirSync(path.join(STAGE, 'private'), { recursive: true });
fs.copyFileSync(credentialWorker, path.join(STAGE, 'private/provider-credentials.cjs'));
/* 主进程日志核心与后端共用同一份实现；打包后平铺在 resources/app/ 下，
 * 与 electron/logging.cjs 的候选路径一致。 */
for (const f of ['log-core.cjs', 'log-contract.cjs', 'zip.cjs', 'market-network-policy.cjs', 'system-network-policy.cjs', 'process-identity.cjs', 'execution-timeline-schema.cjs', 'html-preview-diagnostics.cjs']) {
  fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(STAGE, f));
}
fs.copyFileSync(path.join(BUILD, 'asset-manifest.json'), path.join(STAGE, 'asset-manifest.json'));
// Main's cold-migration schema is generated from the store's single ESM
// authority. A packaged app must not depend on the development source tree.
const metadataBundle = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'lib/provider-management-metadata.mjs')],
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false });
fs.writeFileSync(path.join(STAGE, 'provider-management-metadata.cjs'), metadataBundle.outputFiles[0].contents);

/* xterm is served as browser-native ESM from public/vendor/xterm. Refresh the
 * vendor copy before staging so a package upgrade cannot ship a stale parser. */
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-xterm.mjs')], { stdio: 'inherit', cwd: ROOT });

/* 前端静态资源。漏了这个的话页面直接 404 —— 而且开发机上不会发现，
 * 因为开发模式读的是项目根的 public/。 */
copyInto(STAGE, path.join(ROOT, 'public'), 'public');

/* node-pty cannot be bundled into server.cjs and cannot live in an asar.
 * It is staged as a real directory and loaded through createRequire from
 * resources/app. Without this the packaged app starts but the terminal
 * reports pty_unavailable — a failure that never appears in source mode. */
/* The packager target is fixed below (win32-x64), so stage that exact prebuild
 * even when the host itself is ARM64. */
const stagedPty = stageNodePty(ROOT, path.join(STAGE, 'node_modules', 'node-pty'), 'win32-x64');
console.log(`  node-pty ${stagedPty.version} 已随包 staging`);
// Official Pi --extension path stays within the installed application.
copyInto(STAGE, path.join(ROOT, 'extensions'), 'extensions');
fs.mkdirSync(path.join(STAGE, 'lib'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'lib', 'browser-runtime-contract.cjs'), path.join(STAGE, 'lib', 'browser-runtime-contract.cjs'));
fs.mkdirSync(path.join(STAGE, 'revert-compute'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'lib/session-revert.js'), path.join(STAGE, 'revert-compute/algorithm.mjs'));
fs.copyFileSync(path.join(ROOT, 'server/session-revert-worker.mjs'), path.join(STAGE, 'revert-compute/worker.mjs'));
fs.mkdirSync(path.join(STAGE, 'revert-object'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'server/session-revert-object-native.ps1'), path.join(STAGE, 'revert-object/observe.ps1'));
fs.copyFileSync(path.join(ROOT, 'server/session-revert-object-write-native.ps1'), path.join(STAGE, 'revert-object/write.ps1'));
fs.mkdirSync(path.join(STAGE, 'candidate'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'server/candidate-write-native.ps1'), path.join(STAGE, 'candidate/write.ps1'));
fs.mkdirSync(path.join(STAGE, 'secure-files'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'server/secure-files-native.ps1'), path.join(STAGE, 'secure-files/native.ps1'));

for (const [key, src] of [
  ['pdfjs/standard_fonts', path.join(PDFJS, 'standard_fonts')],
  ['pdfjs/cmaps', path.join(PDFJS, 'cmaps')],
]) {
  if (!fs.existsSync(src)) throw new Error(`缺少 ${src}，先运行 npm install`);
  copyInto(path.join(STAGE, path.dirname(key)), src, path.basename(key));
}

const worker = path.join(PDFJS, 'legacy', 'build', 'pdf.worker.mjs');
if (!fs.existsSync(worker)) throw new Error('缺少 pdf.worker.mjs，先运行 npm install');
copyInto(path.join(STAGE, 'pdfjs', 'worker'), worker, 'pdf.worker.mjs');

/* 随包分发的第三方许可证。
 *
 * pdfjs-dist 是 Apache-2.0，它的代码会被打进包里，而 Apache-2.0 §4 要求
 * 分发时**附上许可证副本** —— 只在仓库根目录放个 LICENSE 不够，
 * 得跟着二进制走：下载安装包的人根本不会去看仓库。
 *
 * （Electron 自己的 LICENSE 与 LICENSES.chromium.html 由 packager 放在应用根目录，
 *   不需要在这里重复。） */
const pdfjsLicense = path.join(PDFJS, 'LICENSE');
if (!fs.existsSync(pdfjsLicense)) throw new Error(`缺少 ${pdfjsLicense}，先运行 npm install`);
const pdfjsVersion = JSON.parse(fs.readFileSync(path.join(PDFJS, 'package.json'), 'utf8')).version;
const xtermVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@xterm', 'xterm', 'package.json'), 'utf8')).version;
const fitVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@xterm', 'addon-fit', 'package.json'), 'utf8')).version;
const ptyLicense = path.join(ROOT, 'node_modules', 'node-pty', 'LICENSE');
const xtermLicensePath = path.join(ROOT, 'node_modules', '@xterm', 'xterm', 'LICENSE');
const fitLicensePath = path.join(ROOT, 'node_modules', '@xterm', 'addon-fit', 'LICENSE');
for (const file of [ptyLicense, xtermLicensePath, fitLicensePath]) {
  if (!fs.existsSync(file)) throw new Error(`缺少 ${file}，先运行 npm install`);
}

fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(STAGE, 'LICENSE'));
fs.writeFileSync(
  path.join(STAGE, 'THIRD-PARTY-NOTICES.txt'),
  [
    'Pi GUI —— 随包分发的第三方组件',
    '',
    `pdfjs-dist ${pdfjsVersion}   Apache License 2.0`,
    'https://github.com/mozilla/pdf.js',
    '用途：PDF 文本提取与预览。上述 Apache-2.0 不覆盖随附字体；字体独立许可、版权与源码获取信息如下。',
    fontDistributionNotice(path.join(STAGE, 'public/vendor/file-preview')),
    '',
    `node-pty ${stagedPty.version}   MIT License`,
    'https://github.com/microsoft/node-pty',
    '用途：项目终端（PTY / ConPTY）。',
    '',
    `@xterm/xterm ${xtermVersion}   MIT License`,
    `@xterm/addon-fit ${fitVersion}   MIT License`,
    'https://github.com/xtermjs/xterm.js',
    '用途：终端显示与尺寸适配。',
    '',
    'Electron 及内嵌 Chromium 的许可证在应用根目录：',
    '  LICENSE、LICENSES.chromium.html',
    '',
    'Pi GUI 本身的许可证见同目录的 LICENSE（MIT）。',
    '',
    '='.repeat(72),
    '',
    fs.readFileSync(pdfjsLicense, 'utf8'),
    '',
    '='.repeat(72),
    '',
    'node-pty',
    '',
    fs.readFileSync(ptyLicense, 'utf8'),
    '',
    '='.repeat(72),
    '',
    '@xterm/xterm',
    '',
    fs.readFileSync(xtermLicensePath, 'utf8'),
    '',
    '='.repeat(72),
    '',
    '@xterm/addon-fit',
    '',
    fs.readFileSync(fitLicensePath, 'utf8'),
  ].join('\n'),
  'utf8'
);

console.log(`  应用目录 ${(sizeOf(STAGE) / 1024 / 1024).toFixed(1)} MB`);

/* 4. 打 Electron 应用 */
step(4, '打包 Electron 应用');

/* 图标必须在打包前真的存在。packager 拿到不存在的路径**不会报错**，
 * 只会默默出一个默认图标的应用 —— 静默失败，只有对着窗口看图标才发现。
 * 所以这里显式挡一道（顺序问题见第 1 步的说明）。 */
if (!fs.existsSync(ICON)) {
  throw new Error(`图标不存在：${ICON}\n  先跑 npm run build:app（顺序由脚本保证，不要手动打乱步骤）`);
}

/* packager 的 overwrite 走 fs.promises.rm，在带「批量删除保护」的环境里
 * 会因为文件数超阈值直接抛错。所以先自己把旧产物挪开（见 clearDir 的说明）——
 * dist-app/ 完全是可再生的构建输出，挪走没有任何风险。 */
clearDir(OUT);

/* 离线打包的逃生口。
 *
 * packager 默认让 @electron/get 去 GitHub 取 Electron 发行包，**同时**取一份
 * SHASUMS256.txt 来校验。网络不通时，即使 zip 早就躺在
 * `%LOCALAPPDATA%\electron\Cache\` 里，它也会因为拿不到校验和而判定
 * 「缓存不匹配」，退回重新下载，最后整个构建挂掉 —— 日志里那句
 * `Cache hit` 后面紧跟 `Artifact in cache didn't match checksums` 就是它。
 *
 * 给了 PI_GUI_ELECTRON_ZIP_DIR 就直接用本机的 zip，一次网络都不走。
 * 代价是**跳过校验和**，所以只在你自己确认过那个 zip 可信时才用
 * （正常来源就是本机 Electron 缓存 —— npm install 时已经校验并解压过一次）。
 *
 * 不做自动探测：缓存目录名是 URL 的 sha256，属于 @electron/get 的内部实现，
 * 跟着它猜迟早会错。宁可让用的人显式给一次。 */
const electronZipDir = process.env.PI_GUI_ELECTRON_ZIP_DIR;
if (electronZipDir && !fs.existsSync(electronZipDir)) {
  throw new Error(`PI_GUI_ELECTRON_ZIP_DIR 指向的目录不存在：${electronZipDir}`);
}
if (electronZipDir) console.log(`  离线模式：用本机 zip（${electronZipDir}）`);

const appPaths = await packager({
  dir: STAGE,
  name: APP_NAME,
  platform: 'win32',
  arch: 'x64',
  out: OUT,
  overwrite: true,
  asar: false, // 后端要往磁盘写上传临时文件，asar 里写不了
  prune: false,
  quiet: true,
  icon: ICON,
  appVersion: VERSION,
  // An independent output root has no ancestor repository package.json.
  ...(outputAt >= 0 ? { electronVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/electron/package.json'), 'utf8')).version } : {}),
  ...(electronZipDir ? { electronZipDir } : {}),
  /* LegalCopyright 必须显式给。
   *
   * packager 不传 appCopyright 时会**保留上游 electron.exe 自带的那行**，
   * 于是一个以「Pi GUI」为 ProductName 的程序，版权行写的是
   * "Copyright (C) 2015 GitHub, Inc." —— 既误导用户，也是签名侧 metadata
   * 约束里最不该错的一项。串的唯一出处是 util.mjs 的 COPYRIGHT。 */
  appCopyright: COPYRIGHT,
  win32metadata: {
    CompanyName: 'Pi GUI',
    FileDescription: 'Pi Coding Agent 桌面客户端',
    ProductName: APP_NAME,
    OriginalFilename: APP_NAME + '.exe',
  },
});

const appDir = appPaths[0];

/* 5. 精简语言包
 *
 * 做成「尽力而为」：删不掉只警告、不中断构建。有些受限环境（带批量删除
 * 保护、只读挂载）会拒绝这种批量删除，但那不该让整个打包流程失败 ——
 * 代价只是产物多占几十 MB。 */
step(5, '精简语言包');
const localesDir = path.join(appDir, 'locales');
if (fs.existsSync(localesDir)) {
  const doomed = fs.readdirSync(localesDir).filter((f) => !KEEP_LOCALES.has(f));

  // 体积必须在删之前量 —— 早先是在收尾时统一 sizeOf 一遍，
  // 结果已经删掉的文件会 stat 不到，直接 ENOENT 把构建打挂。
  const entries = doomed.map((f) => {
    const p = path.join(localesDir, f);
    let n = 0;
    try {
      n = sizeOf(p);
    } catch {
      /* 量不到就按 0 算，不影响流程 */
    }
    return { p, n };
  });

  const stuck = new Set(removePaths(entries.map((e) => e.p)));
  const freed = entries.filter((e) => !stuck.has(e.p)).reduce((a, e) => a + e.n, 0);
  const keptBytes = entries.filter((e) => stuck.has(e.p)).reduce((a, e) => a + e.n, 0);

  if (stuck.size) {
    console.log(
      `  保留 ${[...KEEP_LOCALES].join(' / ')}；有 ${stuck.size} 个语言包删不掉，` +
        `产物因此多占约 ${(keptBytes / 1024 / 1024).toFixed(0)} MB`
    );
  } else {
    console.log(`  保留 ${[...KEEP_LOCALES].join(' / ')}，清掉 ${(freed / 1024 / 1024).toFixed(1)} MB`);
  }
}

/* 6. 汇总 */
const total = sizeOf(appDir);
const exe = path.join(appDir, APP_NAME + '.exe');

console.log('');
console.log(`  完成 → ${path.relative(ROOT, appDir)}`);
console.log(`  入口 → ${APP_NAME}.exe  (${(sizeOf(exe) / 1024 / 1024).toFixed(1)} MB)`);
console.log(`  整包 ${(total / 1024 / 1024).toFixed(1)} MB`);
console.log('');
console.log('  双击其中的 Pi GUI.exe 即可启动，不需要 Node，也不会打开浏览器。');
