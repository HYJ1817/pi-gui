/* 首次环境安装的**持久事实**与受控路径。
 *
 * 这里只回答四件事：
 *   1. 用户自己的 Pi 路径覆盖（`PI_BIN` 环境变量永远优先，本文件不碰它）；
 *   2. Pi GUI 自己装到用户目录里的 Node / Pi / Git 是哪个版本；
 *   3. 环境向导完成到哪一步、上一次安装任务是不是被进程退出打断；
 *   4. 安装根目录在哪里、哪些路径能安全地进 PATH。
 *
 * **不是第二份检测结果。** 检测报告每次都从真实文件系统与进程重新求值；
 * 这里只存「我们装过什么」和「用户选过什么」。把检测结论也缓存进来的话，
 * 用户手动卸载 Node 之后界面还会说「已就绪」，那是两份真相。
 *
 * 路径隐私：`redactPath()` 是唯一给 renderer / 诊断看的路径投影。原始绝对路径
 * 只在本模块与安装执行层内部使用，不进入 HTTP 响应。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareVersions } from './pi-compat-matrix.js';
import { inspectPiEntry, resolveExecutable } from './pi-launch.js';
import { parsePiVersion } from './pi-version.js';

/** 官方 Pi 包名。与 pi-launch / pi-update / capability-install 同一个常量语义。 */
export const PI_PACKAGE = '@earendil-works/pi-coding-agent';

/** Pi 官方当前最低 Node 版本（npm `engines.node`，核对日期 2026-11-15）。 */
export const PI_MIN_NODE = '22.19.0';

/* ---------- 固定的官方下载目标 ----------
 *
 * 版本与摘要都**钉死**。安装时仍然会从官方源重新读一次 SHASUMS256.txt
 * （Node），两边的摘要必须同时匹配；Git MinGit 没有独立校验文件，摘要取自
 * GitHub Release asset 的 `digest` 字段（sha256），也在这里钉死。
 *
 * 升级版本只能改这一处，并同时更新 docs/environment-setup.md 与测试。
 * 不接受 renderer / 环境变量传入版本号或 URL。
 */
export const NODE_LTS = Object.freeze({
  version: '24.22.3',
  lts: 'Krypton',
  archive: 'node-v24.22.3-win-x64.zip',
  sha256: 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f',
  distBase: 'https://nodejs.org/dist',
});

export const GIT_MINIGIT = Object.freeze({
  version: '2.56.1',
  archive: 'MinGit-2.56.1-64-bit.zip',
  sha256: '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd',
  url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip',
});

/** 下载只允许这些主机（重定向逐跳校验，见 environment-install.js）。 */
export const DOWNLOAD_HOSTS = Object.freeze([
  'nodejs.org',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const CONFIG_VERSION = 1;
const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_OVERRIDE_CHARS = 1024;

function isVersionText(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isFile(fsApi, file) {
  try {
    return fsApi.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDir(fsApi, dir) {
  try {
    return fsApi.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function selectWindowsPi(managed, env, fsApi) {
  const roots = [env.APPDATA, env.LOCALAPPDATA].filter(dir => dir && path.isAbsolute(dir));
  const prefixes = roots.map(dir => path.join(dir, 'npm'));
  const searchPath = env.PATH ?? env.Path ?? env.path ?? '';
  if (!managed) {
    const bin = resolveExecutable('pi', { env, isWin: true, windowsProgramsOnly: true });
    if (!bin) return null;
    const standard = prefixes.some(root => path.relative(path.join(root, 'pi.cmd'), bin) === '');
    return { bin, source: 'path', requirePackage: standard || Boolean(inspectPiEntry(bin).entry) };
  }
  const fallback = { bin: managed, source: 'managed', requirePackage: true };
  const managedVersion = parsePiVersion(inspectPiEntry(managed).entry?.version).value;
  if (!managedVersion) return fallback;
  for (const part of searchPath.split(path.delimiter)) {
    const dir = part.trim().replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir)) continue;
    const prefix = prefixes.find(root => path.relative(root, dir) === '');
    if (!prefix) continue;
    const bin = path.join(prefix, 'pi.cmd');
    if (!validatePiBinOverride(bin, { fsApi, isWin: true }).ok) continue;
    const version = parsePiVersion(inspectPiEntry(bin).entry?.version).value;
    if (version && !version.split('+')[0].includes('-') && compareVersions(version, managedVersion) === 1) {
      return { bin, source: 'path', requirePackage: true };
    }
  }
  return fallback;
}

/** 手动路径的字符白名单。pi-launch 在 Windows 上会把 bin 拼进一条 cmd 命令串，
 *  所以这里不是「好看」而是安全边界：引号、百分号展开、命令分隔符一律拒绝。 */
const BAD_PATH_CHARS = /["'`%!&|<>^\r\n\0]/;

export function validatePiBinOverride(value, { fsApi = fs, isWin = process.platform === 'win32' } = {}) {
  if (value === null || value === undefined || value === '') return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, code: 'bad-path', error: 'Pi 路径必须是字符串' };
  const text = value.trim();
  if (!text || text.length > MAX_OVERRIDE_CHARS) return { ok: false, code: 'bad-path', error: 'Pi 路径长度不合法' };
  if (BAD_PATH_CHARS.test(text)) return { ok: false, code: 'bad-path', error: 'Pi 路径包含不允许的字符' };
  if (!path.isAbsolute(text)) return { ok: false, code: 'bad-path', error: '请填写 Pi 可执行文件的完整路径' };
  if (isWin && !/^pi(?:\.cmd|\.exe|\.bat)$/i.test(path.basename(text))) {
    return { ok: false, code: 'bad-entry', error: '请选择 pi.cmd、pi.exe 或 pi.bat' };
  }
  if (!isFile(fsApi, text)) return { ok: false, code: 'missing-entry', error: '这个路径下没有可执行文件' };
  return { ok: true, value: text };
}

/** 默认配置形状。读不到 / 坏了都回到这里，不抛。 */
function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    setup: { completedAt: null, lastRequiredReady: null, skippedOptionalAt: null },
    piBinOverride: null,
    managed: { nodeVersion: null, gitVersion: null, piVersion: null },
    lastJob: null,
  };
}

function normalizeConfig(raw) {
  const out = defaultConfig();
  if (!raw || typeof raw !== 'object') return out;
  const setup = raw.setup && typeof raw.setup === 'object' ? raw.setup : {};
  out.setup.completedAt = typeof setup.completedAt === 'string' ? setup.completedAt : null;
  out.setup.lastRequiredReady = typeof setup.lastRequiredReady === 'boolean' ? setup.lastRequiredReady : null;
  out.setup.skippedOptionalAt = typeof setup.skippedOptionalAt === 'string' ? setup.skippedOptionalAt : null;
  if (typeof setup.deferredKey === 'string' && /^[a-f0-9]{64}$/.test(setup.deferredKey)) out.setup.deferredKey = setup.deferredKey;
  out.piBinOverride = typeof raw.piBinOverride === 'string' && raw.piBinOverride ? raw.piBinOverride : null;
  const managed = raw.managed && typeof raw.managed === 'object' ? raw.managed : {};
  out.managed.nodeVersion = isVersionText(managed.nodeVersion) ? managed.nodeVersion : null;
  out.managed.gitVersion = isVersionText(managed.gitVersion) ? managed.gitVersion : null;
  out.managed.piVersion = isVersionText(managed.piVersion) ? managed.piVersion : null;
  if (raw.lastJob && typeof raw.lastJob === 'object') {
    out.lastJob = {
      id: typeof raw.lastJob.id === 'string' ? raw.lastJob.id : null,
      state: typeof raw.lastJob.state === 'string' ? raw.lastJob.state : null,
      startedAt: typeof raw.lastJob.startedAt === 'string' ? raw.lastJob.startedAt : null,
      finishedAt: typeof raw.lastJob.finishedAt === 'string' ? raw.lastJob.finishedAt : null,
      completedSteps: Number.isInteger(raw.lastJob.completedSteps) ? raw.lastJob.completedSteps : null,
      totalSteps: Number.isInteger(raw.lastJob.totalSteps) ? raw.lastJob.totalSteps : null,
      errorCode: typeof raw.lastJob.errorCode === 'string' ? raw.lastJob.errorCode : null,
    };
  }
  return out;
}

/**
 * @param dataDir         Pi GUI 数据目录（不用于安装大文件时也作为最后的回退）
 * @param env             环境变量来源（LOCALAPPDATA / PI_GUI_RUNTIME_DIR）
 * @param runtimeDirOverride 显式安装根（测试 / 本机隔离试用）
 */
export function createEnvironmentStore({
  dataDir,
  env = process.env,
  fsApi = fs,
  now = () => Date.now(),
  runtimeDirOverride = null,
  isWin = process.platform === 'win32',
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('environment store requires dataDir');
  const configFile = path.join(dataDir, 'environment.json');

  const localAppData = normalizeText(env.LOCALAPPDATA);
  const runtimeRoot = (() => {
    if (runtimeDirOverride && path.isAbsolute(runtimeDirOverride)) return path.resolve(runtimeDirOverride);
    if (normalizeText(env.PI_GUI_RUNTIME_DIR) && path.isAbsolute(env.PI_GUI_RUNTIME_DIR)) return path.resolve(env.PI_GUI_RUNTIME_DIR);
    if (localAppData && path.isAbsolute(localAppData)) return path.join(localAppData, 'pi-gui', 'runtime');
    return path.join(dataDir, 'runtime');
  })();

  let selectedPi;
  let verifyingPi = null;

  function readConfig() {
    let stat;
    try {
      stat = fsApi.statSync(configFile);
    } catch (error) {
      return error.code === 'ENOENT' ? defaultConfig() : null;
    }
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null;
    try {
      const raw = JSON.parse(fsApi.readFileSync(configFile, 'utf8').replace(/^﻿/, ''));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      return normalizeConfig(raw);
    } catch {
      return null;
    }
  }

  // 探测可用默认值继续，写入必须先读到原配置或确认文件尚未创建。
  function read() {
    return readConfig() ?? { ...defaultConfig(), unreadable: true };
  }

  function write(next) {
    const normalized = normalizeConfig(next);
    const temp = path.join(dataDir, `.environment-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`);
    try {
      fsApi.mkdirSync(dataDir, { recursive: true });
      fsApi.writeFileSync(temp, JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      fsApi.renameSync(temp, configFile);
      return true;
    } catch {
      try {
        fsApi.rmSync(temp, { force: true });
      } catch {
        /* 清理失败不影响「没写成」这个结论 */
      }
      return false;
    }
  }

  function patch(mutator) {
    const next = readConfig();
    if (!next) return false;
    try {
      mutator(next);
    } catch {
      return false;
    }
    return write(next);
  }

  function paths() {
    return {
      root: runtimeRoot,
      nodeDir: (version) => path.join(runtimeRoot, `node-v${version}-win-x64`),
      piPrefix: path.join(runtimeRoot, 'pi'),
      piStaging: (token) => path.join(runtimeRoot, `pi-staging-${token}`),
      piBin: path.join(runtimeRoot, 'pi', isWin ? 'pi.cmd' : 'pi'),
      gitDir: (version) => path.join(runtimeRoot, `git-${version}`),
      gitPathDir: (version) => path.join(runtimeRoot, `git-${version}`, isWin ? 'cmd' : 'bin'),
      gitBin: (version) => path.join(runtimeRoot, `git-${version}`, isWin ? 'cmd' : 'bin', isWin ? 'git.exe' : 'git'),
      tmp: (token) => path.join(runtimeRoot, '.tmp', token),
    };
  }

  function managedNodeDir() {
    const cfg = read();
    if (!cfg.managed.nodeVersion) return null;
    const dir = paths().nodeDir(cfg.managed.nodeVersion);
    return isDir(fsApi, dir) && isFile(fsApi, path.join(dir, 'node.exe')) ? dir : null;
  }

  function managedGitBin() {
    const cfg = read();
    if (!cfg.managed.gitVersion) return null;
    const bin = paths().gitBin(cfg.managed.gitVersion);
    return isFile(fsApi, bin) ? bin : null;
  }

  // 标记放在目标目录外，部分删除不会先把标记删掉。目录同卷 rename 后
  // 文件 ID 不变，回滚到旧目录或重试时也能分辨每次候选。
  function pendingPiMarker(dir) {
    const stat = fsApi.statSync(dir, { bigint: true });
    return path.join(runtimeRoot, `.pi-pending-${stat.dev}-${stat.ino}`);
  }

  function beginPiVerification(staging) {
    const marker = pendingPiMarker(staging);
    const { piPrefix } = paths();
    const previousMarker = isDir(fsApi, piPrefix) ? pendingPiMarker(piPrefix) : null;
    fsApi.writeFileSync(marker, '', { flag: 'wx', mode: 0o600 });
    verifyingPi = marker;
    return {
      commit() {
        if (pendingPiMarker(piPrefix) !== marker) throw new Error('Pi directory changed');
        fsApi.unlinkSync(marker);
        verifyingPi = null;
      },
      rollback(restored) {
        verifyingPi = null;
        // 删除候选成功后，恢复旧目录仍可能因占用失败。
        if (restored || !fsApi.lstatSync(piPrefix, { throwIfNoEntry: false })) {
          fsApi.rmSync(marker, { force: true });
        }
      },
      discardPrevious(backup) {
        // 重试成功且旧候选已经删除，才能丢弃它的隔离标记。
        if (previousMarker && !fsApi.lstatSync(backup, { throwIfNoEntry: false })) {
          fsApi.rmSync(previousMarker, { force: true });
        }
      },
    };
  }

  function pendingPi(dir) {
    try {
      const marker = pendingPiMarker(dir);
      return marker !== verifyingPi && Boolean(fsApi.lstatSync(marker, { throwIfNoEntry: false }));
    } catch { return true; }
  }

  function managedPiBin() {
    const bin = paths().piBin;
    return isFile(fsApi, bin) && !pendingPi(path.dirname(bin)) ? bin : null;
  }

  /**
   * 实际要交给 `pi-launch` 的命令。
   * 显式路径优先。Windows 双安装只在首次发现受管 Pi 时比较一次，
   * 进程运行中升级或更改版本不会让现有会话切换到另一份安装。
   * 环境变量是用户已有配置，**永不覆盖、永不忽略**。
   */
  function resolvePiSelection({ envPiBin = env.PI_BIN } = {}) {
    if (typeof envPiBin === 'string' && envPiBin.trim()) return { bin: envPiBin.trim(), source: 'env', locked: true };
    const cfg = read();
    if (cfg.piBinOverride) return { bin: cfg.piBinOverride, source: 'override', locked: true };
    if (!selectedPi) {
      const managed = managedPiBin();
      if (!isWin && managed) return { bin: managed, source: 'managed', locked: false };
      if (isWin) selectedPi = selectWindowsPi(managed, env, fsApi);
      if (selectedPi?.source === 'path' && pendingPi(path.dirname(selectedPi.bin))) selectedPi = null;
    }
    if (selectedPi) {
      // 只锁定位置。npm 替换文件时重新验证，安装缺失或异常期间不切到另一份 Pi。
      const { bin, source, requirePackage } = selectedPi;
      if (pendingPi(path.dirname(bin))) return { bin: null, source, locked: true };
      const inspected = inspectPiEntry(bin);
      if (!inspected.fingerprint || (requirePackage && !inspected.entry)) return { bin: null, source, locked: true };
      return { bin, source, locked: false, inspected };
    }
    // Windows 不把项目里的同名脚本当成自动发现的全局安装。
    return { bin: isWin ? null : 'pi', source: 'path', locked: false };
  }

  function effectivePiBin(options) {
    const { bin, source, locked } = resolvePiSelection(options);
    return { bin, source, locked };
  }

  function clearRolledBackPiSelection() {
    if (selectedPi?.source === 'managed' && !managedPiBin()) selectedPi = null;
  }

  /**
   * 把 Pi GUI 自己的 Node / Git 放到**本进程** PATH 前面。
   *
   * 只改 `process.env`，不写注册表、不改用户环境变量、不碰系统 PATH。
   * 已经存在同一条时移到前面而不是重复添加；清理旧条目只能靠进程重启。
   */
  function applyManagedPath(targetEnv = process.env) {
    const dirs = [];
    const nodeDir = managedNodeDir();
    if (nodeDir) dirs.push(nodeDir);
    const cfg = read();
    if (cfg.managed.gitVersion) {
      const gitDir = paths().gitPathDir(cfg.managed.gitVersion);
      if (isFile(fsApi, paths().gitBin(cfg.managed.gitVersion))) dirs.push(gitDir);
    }
    if (!dirs.length || !targetEnv) return { changed: false, count: 0 };
    const key = Object.keys(targetEnv).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    const current = typeof targetEnv[key] === 'string' ? targetEnv[key] : '';
    const parts = current.split(path.delimiter).filter(Boolean);
    const wanted = dirs.map((d) => (isWin ? d.toLowerCase() : d));
    const kept = parts.filter((p) => !wanted.includes(isWin ? p.toLowerCase() : p));
    const next = [...dirs, ...kept].join(path.delimiter);
    if (next === current) return { changed: false, count: dirs.length };
    targetEnv[key] = next;
    return { changed: true, count: dirs.length };
  }

  /**
   * 路径投影：给 renderer / 诊断看的唯一形式。
   * 已知根替换成占位符；仍然无法归档的绝对路径只留 basename，绝不原样出去。
   */
  function redactPath(value) {
    if (typeof value !== 'string' || !value) return null;
    const text = path.normalize(value);
    const roots = [
      [runtimeRoot, '%LOCALAPPDATA%\\pi-gui\\runtime'],
      [localAppData, '%LOCALAPPDATA%'],
      [normalizeText(env.APPDATA), '%APPDATA%'],
      [normalizeText(env.ProgramFiles), '%ProgramFiles%'],
      [normalizeText(env['ProgramFiles(x86)']), '%ProgramFiles(x86)%'],
      [normalizeText(env.ProgramData), '%ProgramData%'],
      [os.homedir(), '~'],
      [dataDir, '<data-dir>'],
    ].filter(([root]) => typeof root === 'string' && root);
    const cmp = (a) => (isWin ? a.toLowerCase() : a);
    let out = text;
    for (const [root, label] of roots) {
      const normalizedRoot = path.normalize(root);
      if (cmp(out) === cmp(normalizedRoot)) return label;
      if (cmp(out).startsWith(cmp(normalizedRoot) + path.sep.toLowerCase())) {
        out = label + out.slice(normalizedRoot.length);
        break;
      }
    }
    if (path.isAbsolute(out)) return `…${path.sep}${path.basename(out)}`;
    return out.length > 240 ? '…' + out.slice(-239) : out;
  }

  function setPiBinOverride(value) {
    const checked = validatePiBinOverride(value, { fsApi, isWin });
    if (!checked.ok) return checked;
    const ok = patch((cfg) => {
      cfg.piBinOverride = checked.value;
    });
    return ok ? { ok: true, value: checked.value } : { ok: false, code: 'config-write-failed', error: '环境配置无法写入' };
  }

  function recordManaged({ nodeVersion, gitVersion, piVersion }) {
    return patch((cfg) => {
      if (nodeVersion !== undefined) cfg.managed.nodeVersion = isVersionText(nodeVersion) ? nodeVersion : null;
      if (gitVersion !== undefined) cfg.managed.gitVersion = isVersionText(gitVersion) ? gitVersion : null;
      if (piVersion !== undefined) cfg.managed.piVersion = isVersionText(piVersion) ? piVersion : null;
    });
  }

  function recordSetup({ completedAt, lastRequiredReady, skippedOptionalAt, deferredKey }) {
    return patch((cfg) => {
      if (completedAt !== undefined) cfg.setup.completedAt = typeof completedAt === 'string' ? completedAt : null;
      if (lastRequiredReady !== undefined) cfg.setup.lastRequiredReady = Boolean(lastRequiredReady);
      if (skippedOptionalAt !== undefined) cfg.setup.skippedOptionalAt = typeof skippedOptionalAt === 'string' ? skippedOptionalAt : null;
      if (completedAt) delete cfg.setup.deferredKey;
      else if (deferredKey !== undefined) cfg.setup.deferredKey = deferredKey;
    });
  }

  function clearDeferral(expectedKey) {
    const config = readConfig();
    if (!config || config.setup.deferredKey !== expectedKey) return false;
    delete config.setup.deferredKey;
    return write(config);
  }

  function recordJob(job) {
    if (!job || typeof job !== 'object') return false;
    return patch((cfg) => {
      cfg.lastJob = {
        id: typeof job.id === 'string' ? job.id : null,
        state: typeof job.state === 'string' ? job.state : null,
        startedAt: typeof job.startedAt === 'string' ? job.startedAt : null,
        finishedAt: typeof job.finishedAt === 'string' ? job.finishedAt : null,
        completedSteps: Number.isInteger(job.completedSteps) ? job.completedSteps : null,
        totalSteps: Number.isInteger(job.totalSteps) ? job.totalSteps : null,
        errorCode: typeof job.errorCode === 'string' ? job.errorCode : null,
      };
    });
  }

  /** 后端进程退出时还在跑的任务，下次启动只能如实标成「已中断」，不能假装完成。 */
  function markInterruptedJob() {
    const cfg = read();
    if (!cfg.lastJob || cfg.lastJob.state !== 'running') return false;
    return patch((next) => {
      if (next.lastJob && next.lastJob.state === 'running') {
        next.lastJob.state = 'interrupted';
        next.lastJob.finishedAt = new Date(now()).toISOString();
        next.lastJob.errorCode = 'process-exit';
      }
    });
  }

  markInterruptedJob();

  return {
    configFile,
    paths,
    read,
    write,
    patch,
    effectivePiBin,
    resolvePiSelection,
    beginPiVerification,
    clearRolledBackPiSelection,
    managedNodeDir,
    managedGitBin,
    managedPiBin,
    applyManagedPath,
    redactPath,
    setPiBinOverride,
    recordManaged,
    recordSetup,
    clearDeferral,
    recordJob,
    markInterruptedJob,
  };
}
