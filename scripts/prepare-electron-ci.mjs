/* CI 专用：准备 Electron 运行时与本地 zip。
 *
 * electron@44 的 npm 包没有 postinstall：第一次 require('electron') 时才调用
 * install.js；@electron/packager 又会自行下载 release zip 并读取远端
 * SHASUMS256.txt。GitHub release CDN 偶发 504 时，测试与打包会分别在这两个
 * 下载点失败。
 *
 * 这里在 CI 中显式安装一次（install.js 使用包内 checksums.json 校验），失败
 * 按退避重试；GitHub 全部重试失败后，才尝试 workflow 提供的只读镜像
 * （PI_GUI_ELECTRON_MIRROR），镜像下载同样受 checksums.json 约束。最后把
 * 已验证的 zip 交给 PI_GUI_ELECTRON_ZIP_DIR，build-app.mjs 不再联网。
 * 没有新增依赖，也没有改变产品运行时行为。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ELECTRON = path.join('node_modules', 'electron');
const ATTEMPTS = 4;
// 与锁定的 Electron 包共享信任边界，绝不接受外部缓存自带的校验文件。
const REPACK_RECEIPT = 'pi-gui-repack.json';

export function electronZipName(version, { platform = process.platform, arch = process.arch } = {}) {
  return `electron-v${version}-${platform}-${arch}.zip`;
}

export function findElectronZip(roots, zipName) {
  for (const root of roots.filter(Boolean)) {
    const stack = [root];
    while (stack.length) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && entry.name === zipName) return full;
      }
    }
  }
  return null;
}

export function verifyElectronZip(zipPath, checksums) {
  const expected = checksums[path.basename(zipPath)];
  if (!expected) throw new Error(`Electron checksum is missing for ${path.basename(zipPath)}`);
  const actual = createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
  if (actual !== expected) throw new Error(`Electron zip SHA256 mismatch: ${zipPath}`);
  return true;
}

function defaultCacheRoot() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'electron', 'Cache');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'electron');
  return path.join(os.homedir(), '.cache', 'electron');
}

function psQuote(value) {
  return String(value).replace(/'/g, "''");
}

export function createZipFromDist(dist, zipPath, run = spawnSync) {
  if (process.platform !== 'win32') {
    throw new Error('creating the Electron zip from dist is only supported on Windows CI');
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$items = Get-ChildItem -LiteralPath '${psQuote(dist)}' -Force`,
    `Compress-Archive -LiteralPath $items.FullName -DestinationPath '${psQuote(zipPath)}' -Force`,
  ].join('; ');
  const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'inherit', windowsHide: true,
  });
  if (result.status !== 0 || !fs.existsSync(zipPath)) {
    throw new Error('failed to create the Electron zip from dist');
  }
}

// 打包目标固定为 Windows x64。只把验证后的私有副本交给 packager，
// 避免校验后重新打开外部缓存路径。CI 重组仅使用本次安装的 dist。
export async function withElectronZip({ root, zipDir }, pack) {
  if (!zipDir) return pack();
  const electron = path.join(root, ELECTRON);
  const { version } = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  if (!version || lock.packages?.['node_modules/electron']?.version !== version) {
    throw new Error('Electron version mismatch with package-lock.json');
  }
  const name = electronZipName(version, { platform: 'win32', arch: 'x64' });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-electron-zip-'));
  try {
    const target = path.join(staging, name);
    const source = path.resolve(zipDir, name);
    const checksums = JSON.parse(fs.readFileSync(path.join(electron, 'checksums.json'), 'utf8'));
    const receipt = path.join(electron, REPACK_RECEIPT);
    if (fs.existsSync(receipt)) {
      const rebuilt = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      if (rebuilt.zip === source) checksums[name] = rebuilt.sha256;
    }
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    verifyElectronZip(target, checksums);
    return await pack(staging);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function isWindowsX64(executable) {
  const fd = fs.openSync(executable, 'r');
  try {
    const header = Buffer.alloc(64);
    if (fs.readSync(fd, header, 0, 64, 0) !== 64 || header.readUInt16LE() !== 0x5a4d) return false;
    const offset = header.readUInt32LE(60);
    return fs.readSync(fd, header, 0, 6, offset) === 6 &&
      header.readUInt32LE() === 0x4550 && header.readUInt16LE(4) === 0x8664;
  } finally {
    fs.closeSync(fd);
  }
}

export async function prepareElectronRuntime({
  root = process.cwd(),
  cacheRoot = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'pi-gui-electron-cache-')),
  defaultCache = defaultCacheRoot(),
  env = process.env,
  attempts = ATTEMPTS,
  mirror = process.env.PI_GUI_ELECTRON_MIRROR,
  run = spawnSync,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = console.log,
} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, ELECTRON, 'package.json'), 'utf8'));
  const zipName = electronZipName(pkg.version);
  const dist = path.join(root, ELECTRON, 'dist');
  const executable = path.join(dist, process.platform === 'win32' ? 'electron.exe' : 'electron');
  const pathFile = path.join(root, ELECTRON, 'path.txt');
  const installed = () => fs.existsSync(executable) && fs.existsSync(pathFile);
  const fresh = !fs.existsSync(dist) && !fs.existsSync(pathFile);
  let installedHere = false;
  // Windows 子进程环境不区分大小写，先清理所有同名变体，再写入本次目标。
  const baseEnv = { ...env };
  const overrides = new Set(['electron_install_arch', 'electron_install_platform',
    'electron_config_cache', 'electron_override_dist_path', 'electron_use_remote_checksums',
    'npm_config_electron_use_remote_checksums']);
  for (const key of Object.keys(baseEnv)) {
    if (overrides.has(key.toLowerCase())) delete baseEnv[key];
  }
  baseEnv.electron_config_cache = cacheRoot;
  baseEnv.ELECTRON_INSTALL_PLATFORM = process.platform;
  baseEnv.ELECTRON_INSTALL_ARCH = process.arch;
  const sources = [
    { name: 'GitHub', env: baseEnv },
    ...(mirror ? [{ name: `镜像 ${mirror}`, env: { ...baseEnv, ELECTRON_MIRROR: mirror } }] : []),
  ];

  for (const source of sources) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (installed()) break;
      log(`Electron 运行时未安装；从 ${source.name} 第 ${attempt}/${attempts} 次安装`);
      const result = run(process.execPath, [path.join(root, ELECTRON, 'install.js')], {
        cwd: root, env: source.env, stdio: 'inherit', windowsHide: true, timeout: 180000,
      });
      if (result.status === 0 && installed()) {
        installedHere = true;
        break;
      }
      if (attempt === attempts) break;
      const delay = 5000 * attempt;
      log(`Electron 下载失败；${delay / 1000}s 后重试`);
      await sleep(delay);
    }
    if (installed()) break;
  }
  if (!installed()) throw new Error(`Electron 运行时安装失败（已重试 ${attempts} 次${mirror ? '，并尝试镜像' : ''}）`);

  const checksums = JSON.parse(fs.readFileSync(path.join(root, ELECTRON, 'checksums.json'), 'utf8'));
  const zip = findElectronZip([cacheRoot, defaultCache], zipName);
  if (!zip) {
    // install.js 对既有 dist 可以直接返回成功。只有本次从空目录安装且成功时，
    // 才能沿用安装器的包内校验结果。重组摘要独立于官方原包摘要。
    if (!fresh || !installedHere) throw new Error('Electron repack requires a fresh install or verified original zip');
    const version = fs.readFileSync(path.join(dist, 'version'), 'utf8').trim().replace(/^v/, '');
    if (process.platform !== 'win32' || process.arch !== 'x64' || version !== pkg.version ||
        !checksums[zipName] || !isWindowsX64(executable)) {
      throw new Error('Expected the locked Windows x64 Electron dist');
    }
    const zipDir = fs.mkdtempSync(path.join(cacheRoot, 'zip-'));
    const rebuilt = path.resolve(zipDir, zipName);
    createZipFromDist(dist, rebuilt);
    const sha256 = createHash('sha256').update(fs.readFileSync(rebuilt)).digest('hex');
    fs.writeFileSync(path.join(root, ELECTRON, REPACK_RECEIPT), JSON.stringify({ zip: rebuilt, sha256 }), { flag: 'wx' });
    log('Electron 缓存缺失，已记录本次安装重组包的独立摘要');
    return { version: pkg.version, zip: rebuilt, zipDir };
  }
  verifyElectronZip(zip, checksums);
  return { version: pkg.version, zip, zipDir: path.dirname(zip) };
}

async function main() {
  const result = await prepareElectronRuntime();
  if (process.env.GITHUB_ENV) {
    fs.appendFileSync(process.env.GITHUB_ENV, 'PI_GUI_ELECTRON_ZIP_DIR=' + result.zipDir + '\n');
  }
  console.log('Electron ' + result.version + ' runtime ready: ' + result.zip);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
