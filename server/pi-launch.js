/* Pi launch identity（P20.5 Blocker A）。
 *
 * ---------- 这个模块解决什么 ----------
 *
 * 「运行中 Pi 的 identity」之前是**两条互不相干的解析路径**：
 *
 *   - 真正 spawn 的那条：`server/rpc-bridge.js` 用 `PI_BIN || 'pi'`；
 *   - 版本 / built-in / MCP 探测用的那条：先问 agent registry 的 npm 全局扫描，
 *     拿不到再退到 `server/mcp.js` 里那份「常见全局安装位置」清单。
 *
 * 两份清单都**不看 PATH**，而 spawn 看。于是机器上同时装着两份 pi 时
 * （全局一份 0.99.1、`PI_BIN` 指向另一份 0.87.0 或一个 fork），RPC 实际启动 A、
 * 版本探测却读 B 的 `package.json`，GUI 就会把「另一份 Pi 的版本」报成
 * 「运行中的 Pi」。这是 P20.5 的核心 identity bug。
 *
 * 这里只回答一个问题：
 *
 *   **「如果现在启动主聊天 Pi，实际会执行哪个入口？那个入口属于哪个包？」**
 *
 * `rpc-bridge` 的启动命令、`pi-version` 的 `package.json` / `--version`、
 * `pi-builtins` 的包目录、`/api/mcp` 与 approval 的能力探测，**全部消费同一份
 * identity**（由 `server.js` 装配一次再注入）。任何一条路径都不再自己猜。
 *
 * ---------- 绑定条件（`packageDir` 只在能证明时才非 null）----------
 *
 *   Windows npm shim 必须匹配完整模板与同前缀包的 bin.pi。
 *   直接入口和链接必须与 bin.pi 指向同一文件。
 *
 * **证明不了就留空。** 不去「常见全局位置」碰运气 —— 那正是这个 bug 的来源。
 * 少知道一点，也比把另一份 Pi 说成正在运行的那份强：
 *
 *   - `packageDir = null` → 版本退到「对**同一个** launch spec 跑 `--version`」；
 *   - `--version` 也拿不到 → `unknown`（不是别的包里的版本号）；
 *   - built-in / ExtensionAPI / RPC 的**源码检视**保持 `unknown`
 *     —— 版本号是 evidence，不是 capability 判据。
 *
 * ---------- 纪律 ----------
 *
 * - **纯文件系统解析，不为找 packageDir 执行任何 shell。** 没有
 *   `where` / `which` / powershell 拼串 / cmd 解析用户输入。
 * - **`--version` 探测与 bridge 用同一个 launch spec**：本模块只出
 *   `launcher(args) → {command, spawnArgs, shell}`，真正的 spawn 仍由
 *   `server/pi-version.js` 做（args 数组、受控参数、超时、输出上限）。
 * - **不读包里的任何其它文件**，`package.json` 限长。
 * - **对外只给脱敏摘要**（`summary()`：source / basename / known），
 *   绝对路径不出这个模块 —— renderer 与 Diagnostics 不该拿到它们。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildPiEntry } from './mcp-native.js';

/** pi 包的 npm 名（与 `server/agents/pi.js`、`server/mcp.js` 同一个常量语义）。 */
const PI_PACKAGE = '@earendil-works/pi-coding-agent';
const PI_PACKAGE_TAIL = PI_PACKAGE.split('/');

const MAX_PKG_BYTES = 256 * 1024;
/** 向上查找的层数上限（防止畸形路径上一直走到根）。 */
const MAX_WALK_UP = 6;
/** Windows 上没给 `PATHEXT` 时的默认顺序（cmd.exe 的默认值的前四个）。 */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/**
 * 把「启动命令 + 参数」成形成真正要交给 `spawn` 的东西。
 *
 * **bridge 与 `--version` 探测共用这一个函数** —— 「同一个 launch spec」
 * 是靠代码结构保证的，不是靠两条长得像的实现各自祈祷。
 *
 *   - POSIX：`spawn(cmd, args, {shell:false})`，永不拼串；
 *   - Windows：已验证的 npm 包直接用 Node 启动，其他独立入口保留原 shell 契约；
 *     `spawn(cmd, args, {shell:true})` 会触发 DEP0190，所以沿用 bridge
 *     一直的做法 —— 自己按 Node 文档认可的方式拼一条命令串。
 *
 * @returns {{ command: string, spawnArgs: string[], shell: boolean }}
 */
export function formatLaunch(bin, args, isWin) {
  const list = Array.isArray(args) ? args : [];
  if (!isWin) return { command: bin, spawnArgs: [...list], shell: false };
  // 参数都是命令行开关和模型名，不含引号；万一有就剔掉，避免把命令拼坏
  const q = (s) => `"${String(s).replace(/"/g, '')}"`;
  return { command: [bin, ...list].map(q).join(' '), spawnArgs: [], shell: true };
}

/** 是不是「路径样」的启动命令（含分隔符或绝对路径）。 */
function isPathLike(bin) {
  return typeof bin === 'string' && (bin.includes('/') || bin.includes('\\') || path.isAbsolute(bin));
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function fileStamp(file) {
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('not a file');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

// 按完整的 npm Node 模板匹配，只有子程序内部允许 EXIT /b。
const NPM_HEADER = [
  '@echo off', 'goto start', ':find_dp0', 'set dp0=%~dp0', 'exit /b', ':start', 'setlocal', 'call :find_dp0',
  'if exist "%dp0%\\node.exe" (', 'set "_prog=%dp0%\\node.exe"', ') else (', 'set "_prog=node"',
  'set pathext=%pathext:;.js;=;%', ')',
];

function matchesShim(text, target) {
  const lines = text.replace(/^\uFEFF/, '').toLowerCase().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const final = lines.pop()?.replace(/"%_prog%"[ \t]+"/, '"%_prog%" "');
  if (final !== `endlocal & goto #_undefined_# 2>nul || title %comspec% & "%_prog%" "%dp0%\\${target.toLowerCase()}" %*`) return false;
  return lines.length === NPM_HEADER.length && NPM_HEADER.every((line, index) => lines[index] === line);
}

function packageForFile(file) {
  let dir = path.dirname(fs.realpathSync.native(file));
  for (let i = 0; i <= MAX_WALK_UP; i++) {
    if (path.basename(dir) === PI_PACKAGE_TAIL[1]) return dir;
    if (path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  return path.join(path.dirname(file), 'node_modules', ...PI_PACKAGE_TAIL);
}

function sameFile(file, entry) {
  if (path.relative(fs.realpathSync.native(file), entry) === '') return true;
  const a = fs.statSync(file, { bigint: true });
  const b = fs.statSync(entry, { bigint: true });
  return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

/** 每次选择时读取有界的 shim 和清单，版本、身份与启动参数取自同一份记录。 */
export function inspectPiEntry(file) {
  const shim = /\.cmd$/i.test(file);
  const prefix = path.dirname(file);
  const result = { entry: null, version: '', fingerprint: '', broken: false };
  try {
    result.fingerprint = fileStamp(file);
    let text;
    if (shim) {
      if (fs.statSync(file).size > 64 * 1024) return result;
      text = fs.readFileSync(file, 'utf8');
      result.fingerprint += `|${text}`;
    }
    const dir = shim ? path.join(prefix, 'node_modules', ...PI_PACKAGE_TAIL) : packageForFile(file);
    const manifest = path.join(dir, 'package.json');
    const stat = fs.statSync(manifest);
    if (!stat.isFile() || stat.size > MAX_PKG_BYTES) return result;
    const raw = fs.readFileSync(manifest, 'utf8');
    const pkg = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (pkg?.name !== PI_PACKAGE) return result;
    const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.pi;
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel)) return result;
    if (shim) {
      const target = path.relative(prefix, path.resolve(dir, rel)).replaceAll('/', '\\');
      if (!matchesShim(text, target)) return result;
      if (path.relative(path.join(fs.realpathSync.native(prefix), 'node_modules', ...PI_PACKAGE_TAIL), fs.realpathSync.native(dir))) return result;
    }
    const entry = buildPiEntry(dir, pkg);
    if (!shim && (!entry || !sameFile(file, entry.entryPath))) return result;
    result.manifestVersion = pkg.version;
    result.version = typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version) ? pkg.version : '';
    result.broken = !entry;
    result.fingerprint += `|${raw}`;
    if (entry) {
      result.fingerprint += `|${entry.entryPath}|${fileStamp(entry.entryPath)}`;
      result.entry = { ...entry, version: result.version };
      if (shim && /^pi\.cmd$/i.test(path.basename(file))) result.entry.npmPrefix = fs.realpathSync.native(prefix);
    }
  } catch { /* 文件缺失或正在替换时，只使用已证明的字段。 */ }
  return result;
}

function canonPath(p, isWin) {
  if (typeof p !== 'string' || !p) return '';
  try {
    const n = path.normalize(p);
    return isWin ? n.toLowerCase() : n;
  } catch {
    return isWin ? String(p).toLowerCase() : String(p);
  }
}

/**
 * 从解析**之后**的 launch identity 算一个仅供比较的 key。
 *
 * 判据是「实际入口 / 所属包」，不是 cwd：
 *   - entry 能解析 → key 只看 entry + packageDir。不同 cwd 解析到同一个
 *     pi.cmd 时 key 不变（version cache 可复用）；切到另一份 pi 时 key 变。
 *   - `PI_BIN` 是明确路径但文件不存在 → 按尝试解析的那个绝对路径区分
 *    （`C:\customA\pi.exe` vs `C:\customB\pi.exe` 即使都绑不出包也不共用缓存）。
 *   - 裸命令且解析不到 → 退化成 `source + bin + cwd`（Windows 上 cwd 本来就参与
 *     cmd 的搜索）。这时不同 cwd 不复用 —— 宁可多探一次，也不把旧结论带过去。
 */
function buildIdentityKey({ bin, source, entryFile, packageDir, cwd, attempt, isWin, fingerprint = '' }) {
  let material;
  if (entryFile) {
    material = `e|${source}|${canonPath(entryFile, isWin)}|${canonPath(packageDir || '', isWin)}`;
  } else if (source === 'env') {
    material = `x|${source}|${String(bin || '')}|${canonPath(attempt || '', isWin)}`;
  } else {
    material = `u|${source}|${String(bin || '')}|${canonPath(cwd || '', isWin)}`;
  }
  return `v1-${createHash('sha256').update(material).update('\0').update(fingerprint).digest('hex')}`;
}

function pathEntries(env) {
  const raw = env.PATH ?? env.Path ?? env.path;
  if (typeof raw !== 'string' || !raw) return [];
  return raw.split(path.delimiter).map((s) => s.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
}

function pathExtList(env) {
  const raw = env.PATHEXT ?? env.Pathext ?? env.pathext;
  /* 注意 `''` 也是**有效取值**（显式说「不补后缀」），所以只按「是不是字符串」判，
   * 不能按「空不空」判 —— 否则传 `PATHEXT=''` 会被偷偷换成默认后缀列表。 */
  const list = typeof raw === 'string' ? raw.split(';') : DEFAULT_PATHEXT.split(';');
  return list.map((s) => s.trim()).filter(Boolean);
}

/**
 * 按 PATH 找裸命令对应的那个文件。
 *
 * 这里刻意**镜像操作系统自己的解析规则**，而不是去翻一份「常见安装位置」清单：
 *   - POSIX（`spawn` 不带 shell）→ 只查 PATH，取命令名原样；
 *   - Windows（经 `cmd.exe`）→ 先看 cwd，再按 `PATHEXT` 顺序逐个试。
 * 找不到回 null。**这一步只做文件系统 stat，不执行任何东西。**
 */
function commandFileFromPath(bin, { env, cwd, isWin, windowsProgramsOnly }) {
  const dirs = [];
  if (isWin && cwd) dirs.push(cwd);
  dirs.push(...pathEntries(env));
  // Windows 自动发现时跳过 npm 同目录的无后缀 POSIX 脚本。
  const exts = isWin ? pathExtList(env) : [];
  if (!windowsProgramsOnly) exts.push('');
  for (const dir of dirs) {
    if (isWin && !cwd && !path.isAbsolute(dir)) continue;
    const base = path.isAbsolute(dir) || !cwd ? dir : path.resolve(cwd, dir);
    for (const ext of exts) {
      if (windowsProgramsOnly && !/^\.(com|exe|bat|cmd)$/i.test(ext)) continue;
      const candidate = path.join(base, bin + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 按 PATH 解析一个裸命令，供环境检测复用。
 *
 * 环境检测要回答「系统里有没有 node / npm / git」，这与 Pi 的启动身份是同一件
 * 文件系统解析工作，所以**复用**这里已经验证过的 Windows `PATHEXT` / cwd 规则，
 * 不另写一份 `where` 调用或目录清单。仍然只做 stat，不执行任何东西。
 */
export function resolveExecutable(bin, { env = process.env, cwd = null, isWin = process.platform === 'win32', windowsProgramsOnly = false } = {}) {
  if (typeof bin !== 'string' || !bin) return null;
  if (isPathLike(bin)) {
    const file = path.isAbsolute(bin) ? bin : path.resolve(cwd || process.cwd(), bin);
    return isFile(file) ? file : null;
  }
  return commandFileFromPath(bin, { env, cwd, isWin, windowsProgramsOnly });
}

// 每次取用重新核对入口。缓存只保留在按 identityKey 分键的上层消费者。
export function createPiLaunch({
  piBin = 'pi', getPiBin = null, getSelection = null, env = process.env,
  isWin = process.platform === 'win32', getCwd = () => null,
} = {}) {
  function currentSelection() {
    try {
      if (getSelection) return getSelection();
      const bin = getPiBin ? getPiBin() : piBin;
      return { bin: typeof bin === 'string' && bin ? bin : null };
    } catch { return { bin: null }; }
  }

  function snapshot() {
    const cwd = getCwd() || null;
    const selection = currentSelection();
    const { bin } = selection;
    const source = isPathLike(bin) ? 'env' : 'path';
    const attempt = source === 'env' ? path.resolve(cwd || process.cwd(), bin) : null;
    const entryFile = selection.inspected ? bin : resolveExecutable(bin, { env, cwd, isWin });
    const inspected = selection.inspected ?? (entryFile ? inspectPiEntry(entryFile) : null);
    const entry = inspected?.entry;
    const packageDir = entry?.packageDir ?? null;
    const key = buildIdentityKey({ bin, source, entryFile, packageDir, cwd, attempt, isWin, fingerprint: inspected?.fingerprint });
    const data = { bin, source, entryKnown: Boolean(entryFile), packageDir, packageDirKnown: Boolean(entry) };
    return { data, entryFile, inspected, key };
  }

  const identity = () => snapshot().data;
  const identityKey = () => snapshot().key;
  // 环境检测的入口和缓存键必须来自同一次解析。
  function identitySnapshot() {
    const { data, key } = snapshot();
    return { identity: data, key };
  }

  const packageDir = () => identity().packageDir;
  function resolveIdentity() {
    const { key, data, inspected } = snapshot();
    return { key, packageDir: data.packageDir, version: inspected?.entry ? inspected.manifestVersion : undefined };
  }

  function cliEntry() {
    const { inspected, key } = snapshot();
    if (inspected?.entry) return { ...inspected.entry, identityKey: key };
    return { ok: false, version: inspected?.version || '', reason: inspected?.broken ? 'entry-missing' : 'not-installed',
      detail: '当前 Pi 启动目标的 CLI 入口无法确认，请检查 PI_BIN 或 PATH。' };
  }

  /**
   * 脱敏摘要 —— **renderer / Diagnostics 只拿这个**。
   * 只有 source、basename、known/unknown；绝对路径与 HOME 一个字节都不出去。
   */
  function summary() {
    const id = identity();
    let binName = id.bin;
    try {
      binName = path.basename(id.bin) || id.bin;
    } catch {
      /* 保底：原样给，反正它不是绝对路径 */
    }
    return {
      source: id.source,
      binName,
      entryKnown: id.entryKnown,
      packageDirKnown: id.packageDirKnown,
    };
  }

  // 保留安装完成时的失效接口。入口快照没有跨调用缓存。
  function reset() {}

  function launcher(args) {
    const { entryFile, inspected } = snapshot();
    if (!entryFile) return null;
    if (!inspected.entry) return formatLaunch(entryFile, args, isWin);
    return { command: inspected.entry.cmd, spawnArgs: [...inspected.entry.baseArgs, ...args], shell: false };
  }

  return {
    identity,
    identityKey,
    identitySnapshot,
    resolveIdentity,
    packageDir,
    cliEntry,
    summary,
    reset,
    launcher,
    formatLaunch: launcher,
    /** 当前实际会启动的命令。**动态**：`getPiBin` 变化后无需重新建对象。 */
    get bin() {
      return currentSelection().bin;
    },
  };
}
