/* MCP stdio 服务的「诊断启动」。
 *
 * ---------- 为什么需要它 ----------
 *
 * Pi 1.11.0 的 `pi mcp list --json` 对启动即退出的 stdio 服务只给
 * `state:"failed"` 和 `error:"MCP connection closed\n<stderr 尾部>"`。
 * `@earendil-works/pi-mcp` 的 `StdioTransport` 在 `child.on("close")` 里不保留
 * 退出码，CLI 报告也没有这个字段。GUI 不改上游（AGENTS「Pi 集成」），所以要看到
 * 真实退出码，只能在用户确认后由 GUI 按同一份配置再启动一次。
 *
 * ---------- 它做什么 ----------
 *
 *   1. 读 Pi 原生 mcp.json，按 `parseMcpServers`（上游 `validateMcpServerConfig`
 *      的复刻）确认条目会被 Pi 接受；项目条目只在项目已信任时使用，项目覆盖条目
 *      合并全局 base（与上游 `readConfigFile` 相同）；
 *   2. 请求必须带页面读取时的两份 revision，配置变了就拒绝 —— 用户确认的命令
 *      必须就是将要运行的命令；
 *   3. 按 Pi `createDefaultTransport` 得出 command / args / cwd / env，用与 Pi 相同的
 *      `cross-spawn` 启动（stdin/stdout/stderr 全部管道，Windows 隐藏窗口，
 *      POSIX 独立进程组）；
 *   4. **不发送任何 MCP 消息**，stdin 保持打开。最多观察 `DIAGNOSE_WAIT_MS`：
 *      进程自己退出就记录退出码 / 信号；否则结束整棵进程树并如实报告；
 *   5. 只回固定字段与脱敏后的 stderr / stdout 尾部（`mcp-output.js`）。
 *
 * ---------- 它不做什么 ----------
 *
 *   - 不执行 env 里以 `!` 开头的命令取值（Pi 会执行；这里直接拒绝诊断）；
 *   - 子进程环境先去掉 Pi GUI 的私有凭据（`scrubInternalEnv`），再叠加配置 env；
 *   - 不写日志，不写盘，不缓存结果；HTTP 服务不在本模块范围内。
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crossSpawn from 'cross-spawn';
import { parseMcpServers } from './mcp-native.js';
import { scrubInternalEnv } from './child-env.js';
import { mcpEntrySecretValues, redactMcpOutput, resolveMcpConfigValue } from './mcp-output.js';

/** 观察窗口：启动即崩的服务通常在几秒内退出；正常服务会一直等 MCP 握手。 */
export const DIAGNOSE_WAIT_MS = 10_000;
/** 从开始结束进程树到确认 close 的总上限；超过就报告「结束未确认」。
 *  必须长于 killTree 在 POSIX 上自己的 5 秒轮询，否则补发的 SIGKILL 来不及发出。 */
const STOP_CONFIRM_MS = 8_000;
/** 与 Pi 的 `STDERR_TAIL_CHARS` 同值。 */
const OUTPUT_TAIL_CHARS = 2_000;
/** 每路输出的内存上限（Pi 的 `JsonRpcLineReader` 默认 64 KiB）。 */
const OUTPUT_MAX_BYTES = 64 * 1024;
const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_NAME = 64;
const NAME_RE = /^[A-Za-z0-9_-]+$/;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function isRecord(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function refuse(code, extra = {}) {
  return { ok: false, code, ...extra };
}

/** 与 `mcp-config.js` 的 `readFileState` 相同的 revision：去 BOM 后的 UTF-8 原文 sha256。 */
function readConfigFile(file) {
  if (!file) return { exists: false, revision: '', data: null, error: '' };
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, revision: '', data: null, error: '' };
    return { exists: true, revision: '', data: null, error: 'unreadable' };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CONFIG_BYTES) {
    return { exists: true, revision: '', data: null, error: 'unreadable' };
  }
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return { exists: true, revision: '', data: null, error: 'unreadable' };
  }
  const revision = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  try {
    const data = JSON.parse(raw || '{}');
    if (!isRecord(data) || (data.mcpServers !== undefined && !isRecord(data.mcpServers))) {
      return { exists: true, revision, data: null, error: 'invalid' };
    }
    return { exists: true, revision, data, error: '' };
  } catch {
    return { exists: true, revision, data: null, error: 'invalid' };
  }
}

const tableOf = (state) => (state.data && isRecord(state.data.mcpServers) ? state.data.mcpServers : {});

/* Windows 上不少程序（例如未开 UTF-8 模式的 Python）写管道时用系统 ANSI 代码页，
 * 中文系统是 936。UTF-8 解码出替换字符、而按 ANSI 代码页解码没有时才换用后者。
 * 代码页只读一次注册表（固定 argv、shell:false、2 秒超时），读不到就保留 UTF-8 结果。 */
const ANSI_DECODERS = new Map([[874, 'windows-874'], [932, 'shift_jis'], [936, 'gbk'], [949, 'euc-kr'], [950, 'big5'],
  [1250, 'windows-1250'], [1251, 'windows-1251'], [1252, 'windows-1252'], [1253, 'windows-1253'], [1254, 'windows-1254'],
  [1255, 'windows-1255'], [1256, 'windows-1256'], [1257, 'windows-1257'], [1258, 'windows-1258']]);
let ansiLabel;
/** 读一次系统 ANSI 代码页（异步、固定 argv、2 秒超时）；失败就只用 UTF-8。 */
export function loadWindowsAnsiLabel({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(null);
  if (ansiLabel !== undefined) return Promise.resolve(ansiLabel);
  return new Promise((resolve) => {
    try {
      run('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'],
        { encoding: 'utf8', windowsHide: true, timeout: 2000 }, (err, stdout) => {
          const m = !err && /\bACP\s+REG_SZ\s+(\d{3,5})\b/.exec(String(stdout || ''));
          ansiLabel = m && ANSI_DECODERS.has(Number(m[1])) ? ANSI_DECODERS.get(Number(m[1])) : null;
          resolve(ansiLabel);
        });
    } catch {
      ansiLabel = null;
      resolve(null);
    }
  });
}
export function decodeOutput(buf, label = null) {
  const utf8 = buf.toString('utf8');
  if (!label || !utf8.includes('\uFFFD')) return utf8;
  try {
    const legacy = new TextDecoder(label).decode(buf);
    return legacy.includes('\uFFFD') ? utf8 : legacy;
  } catch {
    return utf8;
  }
}

/**
 * 这一行配置在 Pi 眼里的样子。用户级行用用户级条目；项目行用项目条目，
 * 覆盖条目合并全局 base。被 Pi 拒绝的条目不诊断。
 */
export function resolveRowEntry({ user, project, scope, name }) {
  const userTable = tableOf(user);
  const userParsed = parseMcpServers({ mcpServers: userTable }, { scope: 'global' });
  const userAccepted = new Map(userParsed.servers.map((s) => [s.name, s]));
  if (scope === 'user') {
    const row = userAccepted.get(name);
    if (!row) return refuse(Object.hasOwn(userTable, name) ? 'invalid-config' : 'not-found');
    return row.transportType === 'stdio' ? { ok: true, raw: userTable[name] } : refuse('not-stdio');
  }
  const projectTable = tableOf(project);
  const projectParsed = parseMcpServers({ mcpServers: projectTable }, {
    scope: 'project', takenNames: userParsed.servers.map((s) => s.name),
  });
  const row = projectParsed.servers.find((s) => s.name === name);
  if (!row) return refuse(Object.hasOwn(projectTable, name) ? 'invalid-config' : 'not-found');
  if (!row.overrideOnly) {
    return row.transportType === 'stdio' ? { ok: true, raw: projectTable[name] } : refuse('not-stdio');
  }
  const base = userAccepted.get(name);
  if (!base) return refuse('invalid-config');
  if (base.transportType !== 'stdio') return refuse('not-stdio');
  return { ok: true, raw: { ...userTable[name], ...projectTable[name] } };
}

/** Pi `expandHome`：`~` 与 `~/…`（Windows 另认 `~\…`）。 */
function expandHome(value, homeDir, platform) {
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) return path.join(homeDir, value.slice(2));
  return value;
}

/** Pi 的子进程环境 = 它自己的 process.env ∪ 解析后的配置 env。先摘掉 GUI 私有键。 */
export function buildLaunchEnv(configEnv, sourceEnv, platform = process.platform) {
  const base = scrubInternalEnv({ ...sourceEnv });
  const env = { ...base };
  const missing = [];
  for (const [key, value] of Object.entries(isRecord(configEnv) ? configEnv : {})) {
    if (typeof value !== 'string') continue;
    const resolved = resolveMcpConfigValue(value, base, platform);
    if (resolved.code === 'command-value') return { code: 'command-value', key: ENV_KEY_RE.test(key) ? key : '' };
    if (resolved.code === 'env-missing') { missing.push(...resolved.names); continue; }
    env[key] = resolved.value;
  }
  if (missing.length) {
    return { code: 'env-missing', names: [...new Set(missing)].filter((n) => ENV_KEY_RE.test(n)).slice(0, 10) };
  }
  return { env, base };
}

function startError(err) {
  if (err instanceof TypeError) return 'invalid-args'; // cross-spawn 拒绝经 cmd.exe 传换行
  const code = err && err.code;
  if (code === 'ENOENT') return 'not-found';
  if (code === 'EACCES' || code === 'EPERM') return 'permission';
  return 'spawn-failed';
}

/**
 * 启动一次并观察，永不 reject。
 * @param killTree  `(child, {confirm, signal}) => Promise<boolean>`：复用
 *                  `server/agents/cli.js` 的进程树收尾（由 server.js 注入）
 */
export function observeLaunch({ command, args, cwd, env, waitMs = DIAGNOSE_WAIT_MS, killTree = null, signal = null,
  spawn = crossSpawn, platform = process.platform, now = () => Date.now(), stopConfirmMs = STOP_CONFIRM_MS,
  ansiDecoder = null }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ startError: 'cancelled', elapsedMs: 0, stdout: { text: '', dropped: false }, stderr: { text: '', dropped: false } });
      return;
    }
    const started = now();
    const out = { stdout: [], stderr: [], stdoutBytes: 0, stderrBytes: 0, stdoutDropped: false, stderrDropped: false };
    const collect = (kind) => (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      out[kind].push(buf);
      out[`${kind}Bytes`] += buf.length;
      while (out[`${kind}Bytes`] > OUTPUT_MAX_BYTES && out[kind].length > 1) {
        out[`${kind}Bytes`] -= out[kind].shift().length;
        out[`${kind}Dropped`] = true;
      }
    };
    const text = (kind) => {
      let buf = Buffer.concat(out[kind]);
      let dropped = out[`${kind}Dropped`];
      if (buf.length > OUTPUT_MAX_BYTES) { buf = buf.subarray(-OUTPUT_MAX_BYTES); dropped = true; }
      return { text: decodeOutput(buf, ansiDecoder), dropped };
    };
    let child;
    try {
      child = spawn(command, args, {
        cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32',
      });
    } catch (err) {
      resolve({ startError: startError(err), elapsedMs: now() - started, stdout: text('stdout'), stderr: text('stderr') });
      return;
    }
    let settled = false;
    let stopping = false;
    let spawnFailure = null;
    let stopTimer = null;
    let waitTimer = null;
    const onAbort = () => { void stop(); };
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(waitTimer);
      clearTimeout(stopTimer);
      signal?.removeEventListener('abort', onAbort);
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        try { stream?.destroy(); } catch { /* 已关闭 */ }
      }
      resolve({ elapsedMs: now() - started, stdout: text('stdout'), stderr: text('stderr'), ...payload });
    };
    /* 结束判据是**管道关闭**（close 事件：组长退出且所有持有 stdio 的后代都已退出），
     * 不是 taskkill 的返回值或某个 PID —— PID 会被复用，返回值不说明后代是否还在。 */
    async function stop() {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(waitTimer);
      stopTimer = setTimeout(() => finish({ running: true, stopped: false, exitCode: null, signal: null }), stopConfirmMs);
      let confirmed = false;
      try {
        confirmed = typeof killTree === 'function' ? await killTree(child, { confirm: true }) === true : false;
      } catch { confirmed = false; }
      if (!confirmed && !settled && platform !== 'win32' && child.exitCode === null && !child.signalCode && child.pid) {
        // 不理 SIGTERM 的服务：组长还活着时组号不会被复用，只对自己创建的进程组补发 SIGKILL。
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 组已不存在 */ }
      }
    }
    child.stdout?.on('data', collect('stdout'));
    child.stderr?.on('data', collect('stderr'));
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', () => { /* EPIPE 等 */ });
    child.on('error', (err) => {
      // spawn 失败（含 cross-spawn 在 Windows 上把「找不到命令」改报的 ENOENT）。
      spawnFailure = startError(err);
      if (!child.pid) finish({ startError: spawnFailure });
    });
    child.once('close', (code, sig) => {
      if (spawnFailure) return finish({ startError: spawnFailure });
      if (stopping) return finish({ running: true, stopped: true, exitCode: null, signal: null });
      finish({ exitCode: Number.isInteger(code) ? code : null, signal: typeof sig === 'string' ? sig : null });
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    waitTimer = setTimeout(() => { void stop(); }, Math.max(50, waitMs));
  });
}

/**
 * @param runtime    getCurrentCwd()：当前工作区（HTTP 层已绑定到请求的 workspace）
 * @param env        环境变量来源（默认 process.env）
 * @param readTrust  () => {trusted}：与配置层同一个项目信任来源
 * @param admit      () => null | string：启动前的全局准入（协调中、工作区已变化等）
 * @param killTree   进程树收尾（server.js 注入 agents/cli.js 的 killTree）
 */
export function createMcpDiagnose({ runtime, env = process.env, readTrust = null, admit = null, killTree = null,
  observe = observeLaunch, waitMs = DIAGNOSE_WAIT_MS, platform = process.platform, now = () => Date.now(),
  loadAnsiLabel = loadWindowsAnsiLabel } = {}) {
  // 配置位置与 mcp-config.js / mcp-native.js 同一规则。
  const agentDir = env.PI_CODING_AGENT_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.pi', 'agent');
  /* 启动参数里的 `~` 按 Pi 的 expandHome（os.homedir()）展开：Windows 读 USERPROFILE，POSIX 读 HOME。 */
  const homeDir = (platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  let active = null;
  let disposed = false;

  async function projectTrusted() {
    try {
      const t = typeof readTrust === 'function' ? await readTrust() : null;
      return Boolean(t) && t.trusted === true;
    } catch {
      return false;
    }
  }

  function project(output, secrets, paths = []) {
    return redactMcpOutput(output.text.trim().slice(-OUTPUT_TAIL_CHARS), {
      secrets, homeDir, paths, headTruncated: output.dropped || output.text.trim().length > OUTPUT_TAIL_CHARS,
    });
  }

  async function prepare({ scope, name, expectedRevisions }) {
    if (scope !== 'user' && scope !== 'project') return refuse('bad-scope');
    if (typeof name !== 'string' || name.length > MAX_NAME || !NAME_RE.test(name) || RESERVED.has(name)) return refuse('bad-name');
    if (!isRecord(expectedRevisions) || typeof expectedRevisions.user !== 'string'
      || (scope === 'project' && typeof expectedRevisions.project !== 'string')) return refuse('missing-revision');
    const cwd = runtime && typeof runtime.getCurrentCwd === 'function' ? runtime.getCurrentCwd() : null;
    if (scope === 'project' && !cwd) return refuse('no-project');
    if (scope === 'project' && !(await projectTrusted())) return refuse('project-untrusted');
    const user = readConfigFile(path.join(agentDir, 'mcp.json'));
    const proj = scope === 'project' ? readConfigFile(path.join(cwd, '.pi', 'mcp.json')) : null;
    if (user.error || proj?.error) return refuse('config-unreadable');
    if (user.revision !== expectedRevisions.user || (proj && proj.revision !== expectedRevisions.project)) {
      return refuse('stale-config');
    }
    const row = resolveRowEntry({ user, project: proj, scope, name });
    if (!row.ok) return row;
    const launchEnv = buildLaunchEnv(row.raw.env, env, platform);
    if (launchEnv.code === 'command-value') return refuse('command-value', launchEnv.key ? { key: launchEnv.key } : {});
    const baseCwd = cwd || homeDir;
    const secrets = mcpEntrySecretValues(row.raw, launchEnv.base || scrubInternalEnv({ ...env }), platform);
    if (launchEnv.code === 'env-missing') {
      return { ok: true, finding: { outcome: 'not-started', startError: 'env-missing', missingEnv: launchEnv.names } };
    }
    const launchCwd = path.resolve(baseCwd, expandHome(typeof row.raw.cwd === 'string' ? row.raw.cwd : '.', homeDir, platform));
    let cwdOk = false;
    try { cwdOk = fs.statSync(launchCwd).isDirectory(); } catch { cwdOk = false; }
    if (!cwdOk) return { ok: true, finding: { outcome: 'not-started', startError: 'cwd-missing' } };
    return {
      ok: true,
      secrets,
      launch: {
        command: expandHome(row.raw.command, homeDir, platform),
        args: (Array.isArray(row.raw.args) ? row.raw.args : []).filter((a) => typeof a === 'string')
          .map((a) => expandHome(a, homeDir, platform)),
        cwd: launchCwd,
        env: launchEnv.env,
      },
    };
  }

  async function run(body = {}) {
    if (disposed) return refuse('not-available');
    if (active) return refuse('busy');
    const at = new Date(now()).toISOString();
    const startedRun = { controller: new AbortController(), done: null };
    active = startedRun;
    let release;
    startedRun.done = new Promise((resolve) => { release = resolve; });
    try {
      const prepared = await prepare(body);
      if (!prepared.ok) return prepared;
      if (prepared.finding) {
        return { ok: true, at, waitMs, exitCode: null, signal: null, stopped: null, elapsedMs: 0,
          stderr: null, stdout: null, missingEnv: [], ...prepared.finding };
      }
      const gate = typeof admit === 'function' ? admit() : null;
      if (gate) return refuse(typeof gate === 'string' ? gate : 'not-admitted');
      const ansiDecoder = await loadAnsiLabel({ platform });
      if (disposed) return refuse('not-available');
      const r = await observe({ ...prepared.launch, waitMs, killTree, platform, now, ansiDecoder,
        signal: startedRun.controller.signal });
      const outcome = r.startError ? 'not-started' : r.running ? 'running' : 'exited';
      return {
        ok: true,
        at,
        outcome,
        startError: r.startError || null,
        missingEnv: [],
        exitCode: outcome === 'exited' && Number.isSafeInteger(r.exitCode) ? r.exitCode : null,
        signal: outcome === 'exited' && typeof r.signal === 'string' && /^SIG[A-Z0-9]{1,12}$/.test(r.signal) ? r.signal : null,
        stopped: outcome === 'running' ? r.stopped === true : null,
        elapsedMs: Number.isFinite(r.elapsedMs) ? Math.max(0, Math.round(r.elapsedMs)) : null,
        waitMs,
        /* 未能启动时的输出属于启动器（例如 cmd.exe 的「不是内部或外部命令」），不是服务本身的。 */
        stderr: r.stderr && !r.startError ? project(r.stderr, prepared.secrets,
          [runtime?.getCurrentCwd?.(), prepared.launch.cwd, agentDir]) : null,
        stdout: r.stdout && !r.startError ? project(r.stdout, prepared.secrets,
          [runtime?.getCurrentCwd?.(), prepared.launch.cwd, agentDir]) : null,
      };
    } finally {
      if (active === startedRun) active = null;
      release();
    }
  }

  /** 退出时结束仍在观察的进程树，并等它收尾（最多 STOP_CONFIRM_MS + 余量）。 */
  async function dispose() {
    disposed = true;
    const current = active;
    if (!current) return;
    current.controller.abort();
    let timer;
    await Promise.race([current.done, new Promise((resolve) => { timer = setTimeout(resolve, STOP_CONFIRM_MS + 1000); })]);
    clearTimeout(timer);
  }

  return {
    run,
    busy: () => Boolean(active),
    dispose,
    _internals: { readConfigFile, resolveRowEntry, buildLaunchEnv },
  };
}
