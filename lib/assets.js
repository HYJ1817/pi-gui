/* 静态资源访问层。
 *
 * 开发时资源就在磁盘上（public/、node_modules/pdfjs-dist/…）；
 * 打包成单文件 exe（Node SEA）后，这些资源以 asset 形式嵌在 exe 里，
 * 只能用 sea.getAsset() 取。上层只调 readPublic / materializeDir，
 * 不需要关心当前跑在哪种模式下。
 *
 * 构建脚本会额外生成一份 asset-manifest.json（所有 asset key 的清单），
 * 因为 SEA 没有「列出全部资源」的接口，要按前缀解包就得先知道有哪些。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { invokeNativeSync } from './secure-files-transport.js';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

let sea = null;
try {
  sea = require('node:sea');
} catch {
  /* Node 20 没有 node:sea，按非 SEA 模式处理 */
}

const IN_SEA = Boolean(sea && typeof sea.isSea === 'function' && sea.isSea());

/* 项目根目录。
 *
 * 这个文件在两种布局下的位置不一样，不能靠「往上数一层」硬算：
 *   - 源码布局：lib/assets.js          → 根在上一层
 *   - 打包后：  build/server.cjs       → 本文件就在根目录（esbuild 把 lib/ 并进来了）
 * 早先按「上一层」写死，结果打包后 ROOT 跑到了应用目录的父目录，
 * readPublic 找不到 public/、hasBundledAssets 也认不出随包资源，
 * 表现是页面 404 + PDF 的 worker 加载失败。
 * 改成看 public/ 到底在哪一层，跟布局解耦。
 *
 * SEA 模式下 __SEA_URL__ 指向 exe 本身，ROOT 只是「exe 所在目录」，
 * 而 SEA 分支根本不走它（readAsset 用 sea.getAsset、materializeDir 用临时目录），
 * 所以取 HERE 即可。 */
const ROOT = (() => {
  if (IN_SEA) return HERE;
  if (fs.existsSync(path.join(HERE, 'public'))) return HERE;
  const up = path.resolve(HERE, '..');
  if (fs.existsSync(path.join(up, 'public'))) return up;
  return HERE;
})();

export const isSea = () => IN_SEA;
export const rootDir = () => ROOT;

/**
 * 有没有「随包附带」的资源（public/ 之外的那些：pdfjs 的字体、cmaps、worker）。
 *
 * 判断依据不是「是不是 SEA」，而是「有没有这份附带资源」——因为有两种打包形态
 * 都会带上它们：
 *   - SEA：资源内嵌在 exe 里，用 sea.getAsset() 取
 *   - Electron：构建时把同一批文件拷到 server.cjs 旁边，直接读磁盘
 * 两种情况下 pdfjs 的字体/cmaps/worker 都该从包里取，而不是去找 node_modules
 * （打包后根本没有 node_modules）。
 *
 * asset-manifest.json 在两种形态下都会生成，正好当标记用。
 */
export function hasBundledAssets() {
  if (IN_SEA) return true;
  try {
    return fs.existsSync(path.join(ROOT, 'asset-manifest.json'));
  } catch {
    return false;
  }
}

/** 读一个内嵌资源。非 SEA 模式下按项目根目录下的相对路径读磁盘。 */
export function readAsset(key) {
  if (IN_SEA) return Buffer.from(sea.getAsset(key));
  return fs.readFileSync(path.join(ROOT, key));
}

/** 读 public/ 下的文件。key 是相对 public 的路径，调用方负责挡目录穿越。 */
export function readPublic(rel) {
  const norm = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
  if (IN_SEA) return readAsset('public/' + norm);
  return fs.readFileSync(path.join(ROOT, 'public', norm));
}

let manifestCache = null;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function validAssetPath(key) {
  return typeof key === 'string' && key.split('/').every(part =>
    part && part !== '.' && part !== '..' && !/[\\<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part));
}

function manifest() {
  if (manifestCache) return manifestCache;
  const bytes = readAsset('asset-manifest.json');
  const parsed = JSON.parse(bytes.toString('utf8'));
  const legacy = Array.isArray(parsed);
  if (!legacy && (parsed?.version !== 1 || !Array.isArray(parsed.entries))) {
    throw new Error('Bundled asset manifest is invalid');
  }
  const entries = legacy ? parsed.map(key => {
    if (!validAssetPath(key)) throw new Error('Bundled asset manifest is invalid');
    const content = readAsset(key);
    return { key, bytes: content.length, sha256: digest(content) };
  }) : parsed.entries;
  const keys = new Set();
  for (const entry of entries) {
    if (!entry || !validAssetPath(entry.key) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256) || keys.has(entry.key.toLowerCase())) {
      throw new Error('Bundled asset manifest is invalid');
    }
    keys.add(entry.key.toLowerCase());
  }
  // Older test SEA launchers contain key-only manifests. Include their actual
  // embedded bytes in the identity so those binaries are also version isolated.
  manifestCache = { entries, digest: digest(legacy ? JSON.stringify(entries) : bytes) };
  return manifestCache;
}

function verifyCachedFile(file, expected, identity) {
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size !== expected.bytes || stat.dev !== identity.dev || stat.ino !== identity.ino) return false;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    let read;
    while ((read = fs.readSync(descriptor, buffer, 0, Math.min(buffer.length, expected.bytes - total + 1), null))) {
      total += read;
      if (total > expected.bytes) return false;
      hash.update(buffer.subarray(0, read));
    }
    return total === expected.bytes && hash.digest('hex') === expected.sha256;
  } finally { fs.closeSync(descriptor); }
}

function verifyCache(dir, entries, marker) {
  try {
    for (const parent of [path.dirname(path.dirname(dir)), path.dirname(dir), dir]) {
      const stat = fs.lstatSync(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
    const files = new Map(entries.map(entry => [entry.path, entry]));
    files.set('.ok', { bytes: Buffer.byteLength(marker), sha256: digest(marker) });
    const directories = new Set();
    for (const relative of files.keys()) {
      const parts = relative.split('/');
      for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'));
    }
    const pending = [{ absolute: dir, relative: '' }];
    while (pending.length) {
      const current = pending.pop(), directory = fs.opendirSync(current.absolute);
      try {
        let child;
        while ((child = directory.readSync())) {
          const relative = current.relative + child.name, absolute = path.join(current.absolute, child.name);
          const stat = fs.lstatSync(absolute);
          if (stat.isSymbolicLink()) return false;
          if (stat.isDirectory() && directories.has(relative)) pending.push({ absolute, relative: relative + '/' });
          else if (stat.isFile() && files.has(relative) && verifyCachedFile(absolute, files.get(relative), stat)) files.delete(relative);
          else return false;
        }
      } finally { directory.closeSync(); }
    }
    return files.size === 0;
  } catch { return false; }
}

/**
 * 把某一前缀下的资源解包到临时目录，返回目录绝对路径。
 * pdfjs 要的是真实文件路径（字体、cmaps），没法直接从内存喂给它。
 * 解过一次就留标记，后续启动不再重复解。
 */
export function materializeDir(prefix) {
  if (!IN_SEA) return path.join(ROOT, prefix);
  try {
    if (!validAssetPath(prefix)) throw new Error('Invalid bundled asset prefix');
    const bundled = manifest();
    const entries = bundled.entries.filter(entry => entry.key.startsWith(prefix + '/')).map(entry =>
      ({ path: entry.key.slice(prefix.length + 1), bytes: entry.bytes, sha256: entry.sha256 }));
    if (!entries.length || entries.some(entry => entry.path === '.ok')) throw new Error('Missing bundled asset directory');
    const relative = ['pi-gui-assets', bundled.digest, digest(prefix)].join('/');
    const marker = JSON.stringify({ version: 1, manifestDigest: bundled.digest, prefix });
    const dir = path.join(os.tmpdir(), ...relative.split('/'));
    // Reuse performs bounded reads only. Every filesystem mutation belongs to
    // the native writer, which pins all ancestors through publication.
    if (fs.existsSync(dir)) {
      if (!verifyCache(dir, entries, marker)) throw new Error('Invalid bundled asset cache');
      return dir;
    }
    // The manifest is immutable in this SEA. A warm cache still verifies every
    // disk byte; embedded payload reads and base64 copies belong only to a new
    // publication, whose strict native writer remains the sole mutation owner.
    const publication = entries.map(entry => {
      const content = readAsset(prefix + '/' + entry.path);
      if (content.length !== entry.bytes || digest(content) !== entry.sha256) throw new Error('Invalid embedded asset');
      return { ...entry, bytesBase64: content.toString('base64') };
    });
    const payload = JSON.stringify({ version: 1, op: 'materializeAssets', root: os.tmpdir(), path: relative, marker, entries: publication });
    if (Buffer.byteLength(payload) > 16 * 1024 * 1024) throw new Error('Bundled asset budget exceeded');
    const result = invokeNativeSync(readAsset('secure-files/native.ps1'), payload);
    if (result.status !== 0 || result.error || JSON.parse(result.stdout.trim())?.ok !== true) throw new Error('Invalid bundled asset cache');
    return dir;
  } catch {
    const error = new Error('Bundled asset cache is unavailable');
    error.code = 'asset_cache_unavailable';
    throw error;
  }
}
