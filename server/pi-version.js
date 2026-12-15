/* Pi 版本真值（P20.5）。
 *
 * ---------- 这个模块解决什么 ----------
 *
 * 「当前跑的是哪个 pi」在这之前是**隐式**的：文档里写着「兼容基线 0.87.0」，
 * 而用户机器上装的可能是 0.99.1。两件事被混成了一句「pi 版本」，于是
 * 「文档说没有原生 MCP」被当成了「你的 pi 没有原生 MCP」。
 *
 * 这里把它拆成一个**规范状态**：
 *
 *   { value, source, status, updatedAt, verifiedAgainst, verification }
 *
 *   value      '0.99.1' 或 null
 *   source     'package.json' | 'pi --version' | 'none'   —— 这个值是从哪来的
 *   status     'known' | 'malformed' | 'unknown'
 *   updatedAt  ISO 时间戳（这个状态是什么时候求出来的）
 *   verifiedAgainst  兼容矩阵里**逐项核对过**的那条基线（P23）；没核过就是 null
 *   verification     'verified' | 'unverified' | 'unknown' | 'unchecked'
 *
 * ⚠️ `verifiedAgainst` **不参与任何能力判定** —— 它回答的是「这个版本我们核过没有」，
 * 不是「所以它支持什么」。能力一律走 `server/pi-probes.js` 的 probe。
 * 矩阵由调用方注入（`server/pi-compat-matrix.js`），这个模块不认识它。
 *
 * ---------- 取值的优先级（越靠前越权威、越无副作用）----------
 *
 * 1. **属于**这次 launch target **的那个 pi 包的 `package.json`。** 纯文件读：
 *    不执行任何代码、不启动进程、不碰用户状态。它是权威来源 —— **但前提是
 *    `resolvePackageDir()` 能证明这个包目录就是 bridge 实际启动的那份 pi**
 *    （见 `server/pi-launch.js`）。证明不了它就回 null，这里也就不会读到
 *    另一份安装的 `package.json`。
 * 2. **受控的 `pi --version`。** 只在第 1 步拿不到时兜底（包目录证明不了，
 *    例如 `PI_BIN` 指向一个独立安装 / fork）。它执行的是**与 bridge 同一个
 *    launch spec**（`server/pi-launch.js` 的 `formatLaunch`），只多一个
 *    `--version`：不加载 Extension、不开会话、不改配置；有超时、有输出上限，
 *    失败就是失败。
 * 3. 都拿不到 → `unknown`。**不猜**，也不从别处（另一份全局安装、文档、
 *    CHANGELOG）推 —— 「另一份 Pi 的版本」不是「运行中 Pi 的版本」。
 *
 * ---------- 三条纪律 ----------
 *
 * - **版本号只是证据，不是判据。** 能力判定一律走 probe 或真实事件（见
 *   `server/pi-builtins.js` 与 `server/pi-compat.js`）；这个模块只回答
 *   「装的是什么版本」，不回答「所以它支持什么」。
 * - **畸形就是畸形，不四舍五入。** `version` 字段是 `"not-a-version"` 时
 *   状态是 `malformed`，`value` 保持 null —— 绝不把它当版本号往下传。
 * - **不联网。** 不查 npm registry / GitHub / 官网。远端最新版是另一件事
 *   （`server/update-check.js` 只查 Pi GUI 自己的 Release）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { scrubInternalEnv } from './child-env.js';

/** 版本形状：`0.99.1`，允许 prerelease / build 后缀。 */
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** 版本字符串的字符上限（防止把一整段文本当版本号带进报告）。 */
const MAX_VERSION_CHARS = 64;

/**
 * 把原始字符串规范成版本号。纯函数，便于单测。
 * @returns {{ value: string|null, status: 'known'|'malformed'|'unknown' }}
 */
export function parsePiVersion(raw) {
  if (typeof raw !== 'string') return { value: null, status: 'unknown' };
  const text = raw.trim();
  if (!text) return { value: null, status: 'unknown' };
  if (text.length > MAX_VERSION_CHARS) return { value: null, status: 'malformed' };
  return VERSION_RE.test(text) ? { value: text, status: 'known' } : { value: null, status: 'malformed' };
}

/** 从 `pi --version` 的输出里抠出版本号（可能带前后噪声，如 `pi 0.99.1`）。 */
export function parseVersionOutput(raw) {
  if (typeof raw !== 'string') return { value: null, status: 'unknown' };
  const direct = parsePiVersion(raw);
  if (direct.status === 'known') return direct;
  const m = /(?:^|\s)(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s|$)/.exec(raw.slice(0, 4096));
  if (!m) return { value: null, status: raw.trim() ? 'malformed' : 'unknown' };
  return parsePiVersion(m[1]);
}

/**
 * @param resolvePackageDir 返回本机 pi 包目录（找不到回 null）。注入是为了单测。
 * @param probeVersion      兜底探测，返回原始输出字符串或 null。注入是为了单测。
 * @param probeVersionAsync 异步兜底探测，接受 { signal }。更新检查使用 readAsync。
 * @param now               时间源（单测固定时间用）。
 * @param ttlMs             缓存时长；探测有成本，不要在每次请求里重来一遍。
 * @param identityKey       launch identity 的内部 key（`() => string`，如
 *                          `piLaunch.identityKey`）。同一个 key 内走 TTL；
 *                          key 一变就立即重算，不等 TTL —— 切项目后不会再把
 *                          上一个 Pi 的版本带过来。它只认识「identity 变没变」，
 *                          不认识 project / runtime / cwd。
 * @param matrix            兼容矩阵（P23），只要有 `lookupPiVersion(value)` 就行。
 *                          注入 `server/pi-compat-matrix.js`；不注入时
 *                          `verification` 保持 'unchecked'（老调用方 / 单测不受影响）。
 */
export function createPiVersion({
  resolvePackageDir = null,
  resolveIdentity = null,
  probeVersion = null,
  probeVersionAsync = null,
  now = () => Date.now(),
  ttlMs = 30_000,
  identityKey = null,
  matrix = null,
} = {}) {
  let cache = null; // { key, value, source, status, at }
  let inflight = null;
  let preparingSnapshot = false;

  function currentIdentity() {
    let identity;
    try {
      identity = resolveIdentity ? resolveIdentity() : { key: String(identityKey?.() ?? '') };
    } catch {
      reset();
      return null;
    }
    if ((cache && cache.key !== identity.key) || (inflight && inflight.key !== identity.key)) reset();
    return identity;
  }

  function fromPackage(identity) {
    if (resolveIdentity) {
      // 入口和原始版本来自同一次清单读取，避免在两次解析之间混用安装。
      const parsed = parsePiVersion(identity.version);
      return parsed.status === 'unknown' ? null : { ...parsed, source: 'package.json' };
    }
    if (typeof resolvePackageDir !== 'function') return null;
    let dir = null;
    try {
      dir = resolvePackageDir();
    } catch {
      return null;
    }
    if (typeof dir !== 'string' || !dir) return null;
    let pkg = null;
    try {
      // 同步读、限长：一个坏 package.json 不该把整个状态搞崩
      const file = path.join(dir, 'package.json');
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 256 * 1024) return null;
      pkg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
    if (!pkg || typeof pkg !== 'object') return null;
    const parsed = parsePiVersion(pkg.version);
    // 包读到了、但 version 字段畸形 —— 这是**有信息**的畸形，别退回兜底探测
    return parsed.status === 'unknown' ? null : { ...parsed, source: 'package.json' };
  }

  function fromOutput(out) {
    const parsed = parseVersionOutput(out);
    return { ...parsed, source: parsed.status === 'unknown' ? 'none' : 'pi --version' };
  }

  function format({ value, source, status, at = now() }) {
    return { value, source, status, ...verificationOf(value), updatedAt: new Date(at).toISOString() };
  }

  function save(key, result) {
    cache = { key, ...result, at: now() };
    return format(cache);
  }

  function fresh() {
    return cache && now() - cache.at < ttlMs;
  }

  /**
   * 这个版本在兼容矩阵里核过没有（P23）。
   *
   * **纯粹是「我们声称验证过什么」的对照**，不参与能力判定，也不影响 status：
   * 没核对过的版本照样能跑，只是诊断里会标成 `unverified`。
   */
  function verificationOf(value) {
    if (!matrix || typeof matrix.lookupPiVersion !== 'function') {
      return { verification: 'unchecked', verifiedAgainst: null, relative: 'unknown' };
    }
    try {
      const hit = matrix.lookupPiVersion(value);
      if (!hit || typeof hit !== 'object') return { verification: 'unchecked', verifiedAgainst: null, relative: 'unknown' };
      const allowed = ['verified', 'unverified', 'unknown'];
      const status = allowed.includes(hit.status) ? hit.status : 'unknown';
      // `unknown` 是「版本本身没读到」，与「读到了但没核过」是两件事 —— 分开说。
      return {
        verification: value ? status : 'unknown',
        verifiedAgainst: hit.verifiedAgainst && typeof hit.verifiedAgainst === 'object'
          ? {
            version: typeof hit.verifiedAgainst.version === 'string' ? hit.verifiedAgainst.version : null,
            verifiedAt: typeof hit.verifiedAgainst.verifiedAt === 'string' ? hit.verifiedAgainst.verifiedAt : null,
            scope: typeof hit.verifiedAgainst.scope === 'string' ? hit.verifiedAgainst.scope : null,
          }
          : null,
        relative: typeof hit.relative === 'string' ? hit.relative : 'unknown',
      };
    } catch {
      return { verification: 'unchecked', verifiedAgainst: null, relative: 'unknown' };
    }
  }

  /** 取规范状态。同一 identity 内带 TTL 缓存；identity 一变就立即重算。`force` 用于显式刷新。 */
  function read({ force = false } = {}) {
    const identity = currentIdentity();
    if (!force && fresh()) return format(cache);
    // 诊断等同步调用方不能在异步探测期间再阻塞等一次 CLI。
    if (!identity || inflight) return format(fromOutput(null));
    const { key } = identity;
    const pkg = fromPackage(identity);
    if (pkg) return save(key, pkg);
    if (preparingSnapshot) return format(fromOutput(null));
    let output;
    try { output = probeVersion?.(); } catch { /* unknown */ }
    return save(key, fromOutput(output));
  }

  /**
   * 异步读取规范版本状态。
   *
   * package.json 仍然直接读取，因为这是可证明安装身份后的低成本路径。
   * 只有 package.json 不能证明时才运行异步 CLI 探测。相同 launch identity
   * 的并发请求共享同一个 Promise，旧 identity 的迟到结果不会写入新缓存。
   */
  function readAsync({ force = false } = {}) {
    const identity = currentIdentity();
    if (!identity) return Promise.resolve(format(fromOutput(null)));
    const { key } = identity;
    if (inflight) return inflight.promise;
    if (!force && fresh()) return Promise.resolve(format(cache));
    const pkg = fromPackage(identity);
    if (pkg) return Promise.resolve(save(key, pkg));
    if (!probeVersionAsync) return Promise.resolve(format(fromOutput(null)));
    const flight = { key, controller: new AbortController() };
    inflight = flight;
    flight.promise = probeCli(flight);
    return flight.promise;
  }

  async function probeCli(flight) {
    let output;
    try { output = await probeVersionAsync({ signal: flight.controller.signal }); } catch { /* unknown */ }
    // reset 或 A → B → A 后，即使 key 相同，也只有当前这次探测能写回。
    if (inflight !== flight || currentIdentity()?.key !== flight.key) return format(fromOutput(null));
    inflight = null;
    return save(flight.key, fromOutput(output));
  }

  // 诊断快照嵌套调用 MCP 和兼容性模块。预读期间安装变化时，所有同步消费者
  // 均保留 unknown，下一次请求再异步核对。标志只覆盖同步取快照的调用栈。
  async function withPreparedVersion(readSnapshot) {
    await readAsync();
    preparingSnapshot = true;
    try {
      return readSnapshot();
    } finally {
      preparingSnapshot = false;
    }
  }

  /** 不触发探测，只看当前缓存（给「顺手带上」的路径用）。内部 key 不出去。 */
  function peek() {
    currentIdentity();
    return fresh() ? format(cache) : null;
  }

  /** 安装或身份变化时，废弃当前探测并撤销它对缓存的写入权。 */
  function reset() {
    const previous = inflight;
    cache = null;
    inflight = null;
    previous?.controller.abort();
  }

  return { read, readAsync, withPreparedVersion, peek, reset, _internals: { parsePiVersion, parseVersionOutput } };
}

function versionLaunchSpec(launcher, resolveEntry) {
  try {
    if (typeof launcher === 'function') {
      const spec = launcher(['--version']);
      if (!spec?.command || typeof spec.command !== 'string' || !Array.isArray(spec.spawnArgs)) return null;
      return spec;
    }
    const entry = resolveEntry?.();
    if (!entry?.cmd || typeof entry.cmd !== 'string') return null;
    const baseArgs = Array.isArray(entry.baseArgs) ? entry.baseArgs : [];
    return { command: entry.cmd, spawnArgs: [...baseArgs, '--version'], shell: false };
  } catch {
    return null;
  }
}

/**
 * 兜底探测：跑一次 `pi --version`。
 *
 * 只在「包目录读不到」时才被用到，所以它可以是**慢一点、但有独立证据**的一条路。
 * 安全边界与 `server/agents/cli.js` 一致：
 *   - **`shell: false` + args 数组**，永不拼命令字符串；
 *   - 入口由调用方解析好（`resolveEntry()` 回 `{cmd, baseArgs}`）——
 *     Windows 上的 `.cmd` shim 由那一层负责转发，这里不自己拼 shell；
 *   - 有超时、有输出上限；任何失败都回 null（= unknown），不抛。
 *
 * **`launcher` 是与 bridge 同源的那条路（P20.5）**：给它就优先用它 ——
 * 它返回 `{command, spawnArgs, shell}`，与 `server/rpc-bridge.js` spawn
 * 主聊天 Pi 用的是同一个 `formatLaunch()`。所以「跑 `--version` 的那个进程」
 * 与「跑 `--mode rpc` 的那个进程」出自同一个 launch spec，
 * 不会再出现「版本读的是另一份安装」。
 *
 * @param launcher  `(args) => {command, spawnArgs, shell}`。注入是为了单测。
 * @param resolveEntry 返回 `{cmd, baseArgs}` 或 null。注入是为了单测与复用
 *                     agent registry 已经解析好的入口（老路径，保留给调用方）。
 * @param run          真正执行的那一步，默认 spawnSync。注入是为了单测。
 */
export function createPiVersionProbe({
  launcher = null,
  resolveEntry = null,
  run = spawnSync,
  env = process.env,
  timeoutMs = 8000,
  maxOutputChars = 4096,
} = {}) {
  return () => {
    const spec = versionLaunchSpec(launcher, resolveEntry);
    if (!spec) return null;
    try {
      const opts = {
        env: scrubInternalEnv(env),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      };
      if (spec.shell) opts.shell = true;
      const res = run(spec.command, spec.spawnArgs, opts);
      if (!res || res.error || res.signal || (res.status != null && res.status !== 0)) return null;
      const out = `${res.stdout || ''}`.trim() || `${res.stderr || ''}`.trim();
      return out ? out.slice(0, maxOutputChars) : null;
    } catch {
      return null;
    }
  };
}

/**
 * 异步版本探测。与同步探测共享 launch spec，但使用事件驱动的 spawn，
 * 通过超时和输出上限收口，不会在 Node 主事件循环中等待 CLI。
 */
export function createPiVersionProbeAsync({
  launcher = null,
  resolveEntry = null,
  env = process.env,
  timeoutMs = 8000,
  maxOutputChars = 4096,
  maxOutputBytes = 16 * 1024,
  spawnProcess = spawn,
  killProcess = child => child.kill('SIGKILL'),
} = {}) {
  return ({ signal } = {}) => new Promise((resolve) => {
    const spec = versionLaunchSpec(launcher, resolveEntry);
    if (!spec || signal?.aborted) return resolve(null);
    let child;
    try {
      child = spawnProcess(spec.command, spec.spawnArgs, {
        env: scrubInternalEnv(env),
        windowsHide: true,
        detached: process.platform !== 'win32',
        shell: Boolean(spec.shell),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return resolve(null);
    }
    let settled = false;
    const timer = setTimeout(stop, timeoutMs);
    const output = { stdout: '', stderr: '' };
    const outputLimit = Math.max(1, Number(maxOutputChars) || 4096);
    let outputBytes = 0;

    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(value);
    }

    function stop() {
      if (settled) return;
      finish(null);
      try { killProcess(child, { signal: 'SIGKILL' }); } catch { /* 已退出 */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
    }

    signal?.addEventListener('abort', stop, { once: true });
    child.once('error', stop);
    for (const stream of ['stdout', 'stderr']) {
      child[stream].once('error', stop);
      child[stream].setEncoding('utf8');
      child[stream].on('data', chunk => {
        if (settled) return;
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > maxOutputBytes) return stop();
        output[stream] = (output[stream] + chunk).slice(-outputLimit);
      });
    }
    child.once('close', code => {
      const text = output.stdout.trim() || output.stderr.trim();
      finish(code === 0 && text ? text : null);
    });
  });
}
