/* 打包成 exe（Node SEA）。
 *
 * 做三件事：
 *   1. esbuild 把 ESM 服务端代码打成一份 CJS（含 pdfjs，约 1.2MB）
 *   2. 把 public/ 和 pdfjs 的字体/cmaps 收集成 SEA assets 清单
 *   3. 生成 blob，注入到 node.exe 副本里，产出 Pi GUI.exe
 *
 * node-pty 是原生模块，不能塞进 SEA blob，也不能从 blob 里 require；它作为
 * sidecar 落到 build/node_modules/node-pty，由 server 的 createRequire 加载。
 * 复制 exe 时要把同级 node_modules/ 一起带走，否则终端会报 pty_unavailable。
 *
 * 用法：npm run build:exe
 * 产物：build/Pi GUI.exe + build/node_modules/node-pty */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as esbuild from 'esbuild';
import { clearDir } from './util.mjs';
import { stageNodePty } from './node-pty-package.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputAt = process.argv.indexOf('--output-root');
const OUTPUT_ROOT = outputAt < 0 ? ROOT : process.argv[outputAt + 1];
if (!OUTPUT_ROOT || !path.isAbsolute(OUTPUT_ROOT)) throw new Error('--output-root requires an absolute build directory');
const BUILD = path.join(OUTPUT_ROOT, 'build');
if (outputAt >= 0 && fs.existsSync(BUILD)) throw new Error('independent build output must be fresh');
const PDFJS = path.join(ROOT, 'node_modules', 'pdfjs-dist');

// Windows 上注入 SEA blob 用的哨兵
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const EXE_NAME = 'Pi GUI.exe';

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

function main() {
  // Resolve browser sources/overrides and legal notices before collecting public
  // assets (also used by build:app --rebuild). Failure must abort, not package a
  // stale vendor tree or destroy an existing build before validation finishes.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-preview-vendor.mjs')], { stdio: 'inherit', cwd: ROOT });

  // 不能用裸 fs.rmSync：受限环境注入了删除保护，build/ 里几百个文件会被拦下，
  // 报 "state lock timeout" 而构建直接失败。clearDir 有三级兜底。
  clearDir(BUILD, 'build/');
  fs.mkdirSync(BUILD, { recursive: true });

  // public/ is served directly; keep the vendored xterm copy in lockstep with
  // the installed package before it becomes a SEA asset.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-xterm.mjs')], { stdio: 'inherit', cwd: ROOT });

  /* 1. 收集资源 */
  const assets = {};
  const add = (key, file) => {
    assets[key] = rel(file);
  };

  for (const f of walk(path.join(ROOT, 'public'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-process'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-revert'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-tool-guard'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-plan'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-history'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-edit'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-html'))) add(rel(f), f);
  for (const f of walk(path.join(ROOT, 'extensions','pi-gui-subagents'))) add(rel(f), f);
  add('revert-compute/algorithm.mjs', path.join(ROOT, 'lib/session-revert.js'));
  add('revert-compute/worker.mjs', path.join(ROOT, 'server/session-revert-worker.mjs'));
  add('revert-object/observe.ps1', path.join(ROOT, 'server/session-revert-object-native.ps1'));
  add('revert-object/write.ps1', path.join(ROOT, 'server/session-revert-object-write-native.ps1'));
  add('candidate/write.ps1', path.join(ROOT, 'server/candidate-write-native.ps1'));
  add('secure-files/native.ps1', path.join(ROOT, 'server/secure-files-native.ps1'));
  const credentialWorker = path.join(BUILD, 'provider-credentials.cjs');
  const credentialBundle = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'server/provider-credentials.js')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false });
  fs.writeFileSync(credentialWorker, credentialBundle.outputFiles[0].contents);
  add('private/provider-credentials.cjs', credentialWorker);

  for (const [key, sub] of [
    ['pdfjs/standard_fonts', 'standard_fonts'],
    ['pdfjs/cmaps', 'cmaps'],
  ]) {
    const dir = path.join(PDFJS, sub);
    if (!fs.existsSync(dir)) {
      console.log(`  跳过 ${sub}（node_modules 里没有，先 npm install）`);
      continue;
    }
    for (const f of walk(dir)) add(`${key}/${path.relative(dir, f).replace(/\\/g, '/')}`, f);
  }

  // pdfjs 的 worker 是运行时按路径动态 import 的，esbuild 抓不到，必须单独带上。
  // 少这个文件会报 "Setting up fake worker failed"。
  const worker = path.join(PDFJS, 'legacy', 'build', 'pdf.worker.mjs');
  if (!fs.existsSync(worker)) throw new Error('缺少 pdf.worker.mjs，先 npm install');
  add('pdfjs/worker/pdf.worker.mjs', worker);

  // SEA 没有「列出全部资源」的接口，materializeDir 要靠这份清单按前缀解包
  const manifestPath = path.join(BUILD, 'asset-manifest.json');
  const entries = Object.keys(assets).sort().map(key => {
    const content = fs.readFileSync(path.resolve(ROOT, assets[key]));
    return { key, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') };
  });
  fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, entries }));
  assets['asset-manifest.json'] = rel(manifestPath);

  console.log(`  资源 ${Object.keys(assets).length} 项`);

  /* 2. 打包服务端代码 */
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const bundle = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'server.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: path.join(BUILD, 'server.cjs'),
    // Keep filesystem writes in the Node owner. Some Windows worktree ACLs
    // allow this process but deny writes by the esbuild child executable.
    write: false,
    // 打包后是单文件，import.meta.url 在 CJS 下会变空，用 banner 注入真实路径
    define: {
      'import.meta.url': '__SEA_URL__',
      // /api/health 要报版本号，而打包后没有 package.json 可读（SEA 里没有这个文件）。
      // 构建期把字面量写死进代码，开发时 server.js 走 typeof 兜底读磁盘。
      __PI_GUI_VERSION__: JSON.stringify(pkgVersion),
    },
    banner: { js: 'var __SEA_URL__=require("url").pathToFileURL(__filename).href;' },
    logLevel: 'warning',
  });
  fs.writeFileSync(path.join(BUILD, 'server.cjs'), bundle.outputFiles[0].contents);
  const bundleSize = fs.statSync(path.join(BUILD, 'server.cjs')).size;
  console.log(`  代码打包 ${(bundleSize / 1024 / 1024).toFixed(2)} MB`);

  /* node-pty is a native module. A SEA executable can load it through
   * createRequire, but only as a sidecar — it cannot be embedded in the blob.
   * Keep it next to the exe so the terminal remains functional in the
   * portable build instead of silently falling back to a pipe shell. */
  const pty = stageNodePty(ROOT, path.join(BUILD, 'node_modules', 'node-pty'));
  console.log(`  node-pty ${pty.version} → build/node_modules/node-pty`);

  /* 3. 生成 blob */
  const seaConfig = path.join(BUILD, 'sea-config.json');
  fs.writeFileSync(
    seaConfig,
    JSON.stringify(
      {
        main: rel(path.join(BUILD, 'server.cjs')),
        output: rel(path.join(BUILD, 'sea-prep.blob')),
        disableExperimentalSEAWarning: true,
        assets,
      },
      null,
      2
    )
  );

  execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit', cwd: ROOT });
  const blob = fs.statSync(path.join(BUILD, 'sea-prep.blob')).size;
  console.log(`  blob ${(blob / 1024 / 1024).toFixed(2)} MB`);

  /* 4. 复制 node.exe 并注入 */
  const exe = path.join(BUILD, EXE_NAME);
  fs.copyFileSync(process.execPath, exe);
  console.log(`  基础 ${path.basename(process.execPath)} ${(fs.statSync(exe).size / 1024 / 1024).toFixed(1)} MB`);

  const postject = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');
  if (!fs.existsSync(postject)) {
    throw new Error('缺少 postject，先运行 npm install（它已列在 devDependencies）');
  }
  execFileSync(
    process.execPath,
    [postject, exe, 'NODE_SEA_BLOB', path.join(BUILD, 'sea-prep.blob'), '--sentinel-fuse', FUSE],
    { stdio: 'inherit', cwd: ROOT }
  );

  const final = fs.statSync(exe).size;
  console.log('');
  console.log(`  完成 → build/${EXE_NAME}  (${(final / 1024 / 1024).toFixed(1)} MB)`);
  console.log('  双击即可运行；资源内嵌在 exe 里，PTY 原生模块在 build/node_modules/，拷贝时两者要一起带走。');
}

main();
