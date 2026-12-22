/* Git 状态与 Diff 后端。
 *
 * 职责边界（刻意划清）：
 *   本模块**默认只读**工作区。写操作只有两个，都必须显式授权：
 *     - gitRestore     撤销单个文件
 *     - restoreAllGit  撤销全部（逐条走同一条动作路径）
 *   不做 commit / push / pull / branch —— 那是后续版本的事。
 *
 *   写操作里两条**默认关闭**的闸门（见 applyRestore）：
 *     - deleteUntracked  删未跟踪文件
 *     - unstage          取消暂存（会改动 index）
 *   不开闸门就一个字都不动，而是把「需要授权」原样返回给调用方。
 *
 * ---------- 安全约束（改动时不要破坏） ----------
 *
 * 1. **不开 shell。** 全部走 `spawn('git', [...args])` + `shell: false`，
 *    路径只经参数数组传递。任何形式的 `git diff ${path}` 字符串拼接都是禁止的 ——
 *    文件名里一个 `;` 或反引号就足以在用户的机器上执行任意命令。
 * 2. **cwd 永远锁在项目/仓库目录里**，路径经 lib/safe-path.js 校验后才使用，
 *    杜绝 `../` / 绝对路径 / 符号链接逃逸。
 * 3. **不继承能把 git 指到别处去的环境变量**（GIT_DIR / GIT_WORK_TREE / …），
 *    也不让任何 git 子进程继承 Pi GUI 的私有能力（`PI_GUI_*` 与私有代理）。
 * 4. **不运行仓库配置的程序。** 仓库配置与 `.gitattributes` 都是不可信输入：
 *    filter / textconv / external diff / hook / fsmonitor 一律停用，
 *    子模块不进入，见 `filterOverrides` 与各命令的参数。
 * 5. **一定会结束**：每次调用都有 timeout，超时就杀进程树；stdout 有字节上限，
 *    超限同样中止。否则一个巨大的 diff 或一个卡住的 git 会把后端一起拖死。
 *
 * ---------- 实测得出的、与直觉相反的两件事 ----------
 *
 * a) `git status --porcelain -z` 里重命名的顺序是 `<新路径>\0<旧路径>\0`
 *    —— 与人类可读格式的 `旧 -> 新` **相反**。（实测于 git 2.4x / Git for Windows）
 *    而 `git diff --numstat -z` 的重命名顺序又是 `<旧>\0<新>\0`。两者不一致，
 *    所以 numstat 解析时把两个键都塞进表里，避免依赖顺序。
 * b) `git status` **没有** `--relative` 选项。所以当项目目录只是仓库的一个子目录时，
 *    git 返回的路径是相对**仓库根**的。这里统一在仓库根执行命令，再自己把路径
 *    换算成「相对项目根」—— API 对外只暴露项目相对路径。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { canonicalPath, isInside, realPathOrNull, resolveProjectPath } from './safe-path.js';
import * as secureFiles from './secure-files.js';
import { decodeRestoreIndex, encodeRestoreIndex } from './git-index.js';
import networkPolicy from './system-network-policy.cjs';

const { isPrivateProxyEnvironment } = networkPolicy;

const IS_WIN = process.platform === 'win32';

/* 上限都可以用环境变量覆盖 —— 测试需要把它们调小才好在几秒内跑完。 */
const GIT_TIMEOUT_MS = Number(process.env.PI_GUI_GIT_TIMEOUT_MS || 10000);
const STATUS_MAX_BYTES = Number(process.env.PI_GUI_GIT_STATUS_MAX_BYTES || 4 * 1024 * 1024);
const DIFF_MAX_BYTES = Number(process.env.PI_GUI_GIT_DIFF_MAX_BYTES || 512 * 1024);
const STDERR_MAX_BYTES = 64 * 1024;
// 与终端的 Windows taskkill 预算一致；Git 启动器的多层子树不能提前中断。
const GIT_STOP_TIMEOUT_MS = 8000;

/* 未跟踪文件没有 numstat（它不在 index 里），要单独用 `--no-index` 逐个算行数。
 * 每次调用都要起一个 git 进程，所以设个上限：超过就降级成「—」，
 * 免得在一个满是未跟踪文件的仓库里把状态接口拖成几秒。 */
const UNTRACKED_STAT_MAX = Number(process.env.PI_GUI_GIT_UNTRACKED_MAX || 20);

/* 「撤销全部」一次最多处理多少个文件。
 *
 * 批量撤销是**逐条**执行的（见 restoreAllGit），所以这里既是耗时上限，也是
 * 风险上限：一个改动了几千个文件的工作区，「撤销全部」几乎不可能是一次想清楚
 * 的决定。超过上限就整体拒绝 —— 宁可什么都不做，也不要撤销到一半停住，
 * 那才是最难收拾的状态。 */
const RESTORE_ALL_MAX = Number(process.env.PI_GUI_GIT_RESTORE_ALL_MAX || 200);

/* 展开全部上下文时用的 -U 值。
 * 不用「先数文件行数再传精确值」：那要多读一次文件，而结果只差在末尾几行。
 * 给一个足够大的常数，git 会在文件结束时自然收尾；输出量由 DIFF_MAX_BYTES 兜住。 */
const DIFF_CONTEXT_ALL = 100000;

/* ---------- 执行 git ---------- */

/* GIT_DIR / GIT_WORK_TREE 这类变量能把 git 指到另一个仓库上去 ——
 * 那样「项目内路径校验」就形同虚设（校验的是项目，git 操作的是别处）。
 * 末尾四个由 gitEnv 自己设定，先删掉别的大小写写法，子进程里才不会有两份。
 * 按大写比较：Windows 的环境变量名不分大小写，`git_dir` 就是 `GIT_DIR`。 */
const GIT_OVERRIDE_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
  'GIT_PAGER',
  'GIT_TERMINAL_PROMPT',
  'GIT_OPTIONAL_LOCKS',
  'GIT_NO_LAZY_FETCH',
]);

/** 去掉 Pi GUI 的私有能力：本地服务的地址与令牌（`PI_GUI_*`）和私有代理。
 *
 * git 会启动别的程序（凭据助手、用户显式创建工作树时的检出过滤器……），
 * 它们不该拿到后端的令牌。按前缀而不是按名单删：以后新增的 `PI_GUI_*`
 * 不必记得来这里登记。`runGit` 对调用方自带的 env 也做这一步。 */
function withoutPrivateCapabilities(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^PI_GUI_/i.test(key) || isPrivateProxyEnvironment(key, value)) continue;
    out[key] = value;
  }
  return out;
}

/** Apply safe defaults even when a caller supplies a purpose-specific Git env.
 * Preserve repository selectors such as GIT_INDEX_FILE for the evidence path,
 * but never let a caller re-enable paging, prompting, index locks or lazy fetch. */
function gitChildEnv(env) {
  const out = withoutPrivateCapabilities(env);
  for (const key of ['GIT_PAGER', 'GIT_TERMINAL_PROMPT', 'GIT_OPTIONAL_LOCKS', 'GIT_NO_LAZY_FETCH']) {
    for (const existing of Object.keys(out)) if (existing.toUpperCase() === key) delete out[existing];
  }
  out.GIT_PAGER = 'cat';
  out.GIT_TERMINAL_PROMPT = '0';
  out.GIT_OPTIONAL_LOCKS = '0';
  out.GIT_NO_LAZY_FETCH = '1';
  return out;
}

/** 给只读查询准备一份干净的环境。 */
function gitEnv() {
  const env = withoutPrivateCapabilities(process.env);
  for (const key of Object.keys(env)) {
    if (GIT_OVERRIDE_KEYS.has(key.toUpperCase())) delete env[key];
  }
  env.GIT_PAGER = 'cat'; // 不启动分页器
  env.GIT_TERMINAL_PROMPT = '0'; // 需要凭据时直接失败，别卡在那里等输入
  env.GIT_OPTIONAL_LOCKS = '0'; // 只读查询不去抢 index.lock
  // 部分克隆缺对象时不去远端补：刷新面板不该联网，也不该触发仓库配置的
  // sshCommand / 凭据助手。缺对象的命令如实失败（Git 2.44 起支持，更早版本忽略）。
  env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

/* `core.quotepath=false` 让非 ASCII 文件名按原样输出（否则中文会变成
 * `\344\270\255` 这样的八进制转义，diff 头部完全没法看）。
 * `core.fsmonitor=false` 与 `core.hooksPath=/dev/null` 停用仓库配置的
 * fsmonitor 程序和 hook（临时 index 每写一次都会触发 post-index-change）。
 * Git for Windows 把 `/dev/null` 解析到安装目录下不存在的位置，与 git-worktree.js 一致。 */
const gitArgs = (...rest) => ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...rest];

/* 每个 diff（含 numstat 和 `--no-index`）都带上：
 *   - `--no-ext-diff` / `--no-textconv`：外部 diff 与 textconv 都是仓库可配置的程序；
 *   - `--ignore-submodules=dirty`：不进子模块查工作区。进去就是在子模块里按
 *     **子模块自己**的配置再跑一遍 status，filter 覆盖管不到那里；
 *   - `--submodule=short`：钉住默认值。`diff.submodule=diff` 会在子模块里再跑
 *     diff，同样按子模块自己的配置（实测会运行它的 external diff）。
 * 代价：只改了子模块工作区内容时不再显示；子模块 HEAD 变化照常显示。 */
const SAFE_DIFF_ARGS = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short'];

/**
 * 把「上下文行数」归一成三种合法形态：`null`（跟随 git）/ 数字 / `'all'`。
 *
 * 单独抽出来是因为它有两个消费者：生成 `-U` 参数，以及**回显**给前端
 * （前端据此把下拉框对齐到后端实际用的值）。两边共用同一个归一函数，
 * 就不会出现「实际按默认跑、回显却是个非法值」这种对不上的情况。
 */
function normalizeContext(context) {
  if (context === 'all') return 'all';
  // undefined / null / '' 一律表示「不传 -U，交给 git 自己决定」
  // （默认 3 行，但会尊重用户的 diff.context 配置 —— 我们不该覆盖他的选择）
  if (context === undefined || context === null || context === '') return null;
  const n = Number(context);
  if (!Number.isFinite(n)) return null; // 非法值静默退回默认，不报错
  // 上限 200 是防呆：比这更大就直接走 'all' 了，
  // 让客户端传 5000 这种数字进来只会让输出量难以预期。
  return Math.max(0, Math.min(200, Math.floor(n)));
}

function contextArgs(context) {
  const c = normalizeContext(context);
  if (c === 'all') return ['-U' + DIFF_CONTEXT_ALL];
  if (c === null) return [];
  return ['-U' + c];
}

// Windows 通过原 ChildProcess 句柄探活，不能用 process.kill(pid, 0)
// 代替。委托 taskkill 与探活仍非原子，不能并行杀掉它正在定位的父进程。
function stopGit(child) {
  const live = () => child.exitCode === null && child.signalCode === null;
  const direct = () => {
    if (live()) {
      try { child.kill('SIGKILL'); } catch { /* 由调用方的截止计时收口 */ }
    }
  };
  if (!live()) return;
  if (!IS_WIN || !child.pid) return direct();
  let killer;
  try {
    if (!child.kill(0)) return direct();
    const root = process.env.SystemRoot || 'C:\\Windows';
    killer = spawn(path.join(root, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'],
      { stdio: 'ignore', windowsHide: true });
  } catch { return direct(); }
  let done = false;
  const complete = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    child.off('exit', cancel);
    direct();
  };
  const cancel = () => {
    try { killer.kill(); } catch { /* best effort */ }
    killer.unref();
    complete();
  };
  const timer = setTimeout(cancel, GIT_STOP_TIMEOUT_MS);
  child.once('exit', cancel);
  killer.once('error', complete);
  killer.once('close', complete);
}

/**
 * 跑一次 git。
 *
 * @returns {Promise<{ok:boolean, code:number|null, stdout:string, stderr:string,
 *                    timedOut?:boolean, truncated?:boolean, noGit?:boolean, error?:string}>}
 *
 * 注意 `ok` 是「命令正常结束」的意思，不含业务判断 —— 例如 `git diff --no-index`
 * 在「有差异」时返回 1，那也算正常结束，所以用 okCodes 把 1 也放进来。
 */
export function runGit(cwd, args, { timeout = GIT_TIMEOUT_MS, maxBytes = STATUS_MAX_BYTES, okCodes = [0], env = null, input = null, binary = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let deadline;
    const finish = (v) => {
      if (!settled) {
        settled = true;
        clearTimeout(deadline);
        // unref 不会移除监听器。终止失败时也要释放仍被子进程引用的原始分块。
        chunks.length = 0;
        errText = '';
        resolve(v);
      }
    };

    const chunks = [];
    let errText = '';
    let child;
    try {
      child = spawn('git', args, { cwd, shell: false, windowsHide: true, env: env ? gitChildEnv(env) : gitEnv() });
    } catch (err) {
      finish({ ok: false, code: -1, stdout: '', stderr: '', error: String(err.message), spawnFailed: true });
      return;
    }

    let size = 0;
    let over = false;
    let timedOut = false;

    // 先锁定首个失败原因。即使后代持有管道或终止失败也不无限等 close。
    function stop(limit) {
      if (settled || over || timedOut) return;
      clearTimeout(timer);
      over = limit;
      timedOut = !limit;
      deadline = setTimeout(() => {
        for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
        child.unref();
        closed(null);
      }, GIT_STOP_TIMEOUT_MS + 500);
      stopGit(child);
    }
    const timer = setTimeout(() => stop(false), timeout);

    child.stdout.on('data', (c) => {
      if (settled || over || timedOut) return;
      size += c.length;
      if (size > maxBytes) {
        stop(true);
        return;
      }
      chunks.push(c);
    });
    child.stderr.on('data', (c) => {
      if (!settled && errText.length < STDERR_MAX_BYTES) errText += c.toString('utf8');
    });

    child.on('error', (err) => {
      if (settled || timedOut || over) return;
      clearTimeout(timer);
      const noGit = Boolean(err && err.code === 'ENOENT');
      finish({
        ok: false,
        code: -1,
        stdout: '',
        stderr: errText,
        noGit,
        spawnFailed: true,
        error: noGit ? '找不到 git 命令：请先安装 Git 并确保它在 PATH 里' : String(err.message),
      });
    });

    function closed(code) {
      if (settled) return;
      clearTimeout(timer);
      finish({
        ok: okCodes.includes(code) && !timedOut && !over,
        code,
        stdout: binary ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'),
        stderr: errText.slice(0, 4096),
        timedOut,
        truncated: over,
        noGit: false,
      });
    }
    child.once('close', closed);
    if (input !== null) {
      child.stdin.on('error', () => { /* early Git exit is reported by close */ });
      child.stdin.end(input);
    }
  });
}

/* ---------- 仓库上下文 ---------- */

const toSlashes = (p) => String(p).replace(/\\/g, '/');

/** 项目根 → 仓库根。
 *
 * 项目目录可能只是仓库的一个子目录，也可能根本不是仓库。
 * 返回 { isRepo, root } / { isRepo:false, noGit:true, error }。 */
async function repoContext(projectRoot) {
  const r = await runGit(projectRoot, gitArgs('rev-parse', '--show-toplevel'), { timeout: 5000 });
  if (r.noGit) return { isRepo: false, noGit: true, error: r.error };
  if (r.timedOut) return { isRepo: false, error: 'git 命令超时' };
  if (!r.ok) return { isRepo: false }; // 非零退出 = 不是仓库（不用解析 stderr，避免受本地化影响）

  const raw = r.stdout.trim();
  if (!raw) return { isRepo: false };
  // git 给的是正斜杠路径，且可能是符号链接路径（例如 macOS 的 /tmp）——
  // 必须 realpath，否则后面和项目根比较时会因为路径形态不同而误判「在外面」
  return { isRepo: true, root: realPathOrNull(raw) || path.resolve(raw) };
}

/* 一个仓库同时生效的 filter 驱动通常只有一两个（LFS 等）。数量或名字长度
 * 超出常理时整体拒绝，不去拼一条可能超过命令行上限的参数。 */
const FILTER_DRIVERS_MAX = 64;
const FILTER_NAME_MAX = 256;

const filterRefused = (code, error) => ({ ok: false, code, error });

/**
 * 停用全部 filter 驱动的 `-c` 参数。
 *
 * `.gitattributes` 的 `filter=<名字>` 选中驱动，驱动的 clean / smudge / process
 * 是**程序**：`status` / `diff` 遇到 stat 变过的文件、`add` 写 blob、`--no-index`
 * 比未跟踪文件时都会运行它。仓库可以同时提供 attributes 和驱动配置，所以只读的
 * 刷新也会执行仓库里的程序。没有「关掉所有 filter」的开关，只能按名字逐个置空 ——
 * 名字从**此刻生效的配置**里读（system / global / local / include 都算），
 * 再用 `-c` 覆盖成空命令、`required=false`。
 *
 * 代价：LFS 这类合法 filter 也停了。被 touch 过的 LFS 文件会显示为已修改，
 * 直到用户自己的 git 刷新 index。
 *
 * 失败即拒绝：`-c` 在第一个 `=` 处切分键和值，名字里带 `=` 的驱动无法覆盖；
 * 读不到配置也无从覆盖。两种情况都返回 `ok:false`，调用方不再跑后续命令。
 *
 * @returns `{ok:true, args}` / `{ok:false, code, error}` / `{ok:false, noGit:true, error}`
 */
async function filterOverrides(cwd) {
  const r = await runGit(cwd, gitArgs('config', '--null', '--name-only', '--get-regexp', '^filter\\.'), {
    timeout: 5000,
    maxBytes: 64 * 1024,
    okCodes: [0, 1], // 1 = 没有任何 filter 配置
  });
  if (r.noGit) return { ok: false, noGit: true, error: r.error };
  if (!r.ok) return filterRefused('git_filter_config_unreadable', '无法读取仓库的过滤器（filter）配置。为避免运行仓库里的程序，已停止读取变更。');
  const names = new Set();
  for (const key of r.stdout.split('\0')) {
    if (!key) continue;
    // 名字是第一个点与最后一个点之间的全部内容（可以含点、空格，也可以为空）
    const m = /^filter\.([\s\S]*)\.[^.]*$/.exec(key);
    if (!m || m[1].includes('=') || m[1].length > FILTER_NAME_MAX) names.add(null);
    else names.add(m[1]);
  }
  if (names.has(null) || names.size > FILTER_DRIVERS_MAX) {
    return filterRefused('git_filter_config_unsupported', '这个仓库配置了无法安全停用的过滤器（filter）。为避免运行仓库里的程序，已停止读取变更。');
  }
  const args = [];
  for (const name of names) {
    for (const variable of ['clean', 'smudge', 'process']) args.push('-c', `filter.${name}.${variable}=`);
    args.push('-c', `filter.${name}.required=false`);
  }
  return { ok: true, args };
}

/** 仓库根 + 绝对路径 → 仓库相对路径（正斜杠）。 */
const toRepoRel = (root, abs) => toSlashes(path.relative(root, abs));
const literalPathspec = rel => ':(literal)' + (rel || '.');

function overlapsProtectedPath(candidate, protectedRoots) {
  if (!protectedRoots.length) return false;
  const overlaps = abs => protectedRoots.some(root => isInside(root, abs) || isInside(abs, root));
  return overlaps(candidate) || overlaps(canonicalPath(candidate));
}

const blockedPath = () => ({ ok: false, code: 'protected_path', error: '该路径包含应用内部的附件存储。' });

function protectedGitPath(projectRoot, relPath, resolved, protectedRoots) {
  if (!protectedRoots.length) return false;
  const lexical = path.resolve(realPathOrNull(projectRoot) || projectRoot, String(relPath).trim());
  return overlapsProtectedPath(lexical, protectedRoots) || overlapsProtectedPath(resolved, protectedRoots);
}

/**
 * 把 projectRoot 解析成「仓库根 + 项目前缀」，供**只读**的 git 原语使用。
 *
 * ⚠️ 与 `gitStatus` 用的是**同一套**边界判据（`repoContext` + `toRepoRel` +
 * `isInside`），刻意不另造一份：两个入口对「什么属于当前项目」必须给同一个答案，
 * 否则会出现「变更面板按 projectRoot 过滤、历史证据按 repoRoot 过滤」这种分裂 ——
 * 症状就是同仓库 sibling 的改动被写进当前项目的 Plan。
 *
 * @returns `{ok:true, repoRoot, projectReal, prefix}`；`prefix` 是项目相对仓库根的
 *          路径，**projectRoot === repoRoot 时是 `''`**。
 */
async function repoScope(projectRoot) {
  if (!projectRoot) return { ok: false, reason: 'no-project' };
  const ctx = await repoContext(projectRoot);
  if (ctx.noGit) return { ok: false, reason: 'no-git', error: ctx.error };
  if (!ctx.isRepo) return { ok: false, reason: 'not-a-repo' };

  const projectReal = realPathOrNull(projectRoot) || path.resolve(projectRoot);
  // 项目必须在仓库里。repoContext 是从 projectRoot 起的 rev-parse，正常一定如此；
  // 但软链 / 大小写差异可能让两个路径形态对不上 —— 再核一道（与 gitStatus 同一个判据）。
  if (!isInside(ctx.root, projectReal)) return { ok: false, reason: 'outside-repo' };

  const prefix = toRepoRel(ctx.root, projectReal);
  // `..` 只可能出现在上面那道校验漏过的极端情形；宁可当「采不到」，也不拿它去拼 pathspec。
  if (prefix.split('/').includes('..')) return { ok: false, reason: 'outside-repo' };
  return { ok: true, repoRoot: ctx.root, projectReal, prefix };
}

/**
 * 两棵树比 diff 时的「第二道边界」（第一道在 `worktreeTree` 的 pathspec）。
 *
 * 从**项目根**跑、用**裸 `--relative`**（它拿 cwd 的仓库相对路径当前缀）：
 * 既**排除**项目之外的改动，又把输出路径改成**项目相对**（实测 `sub/a.js` → `a.js`，
 * rename 的 `rename from` / `rename to` 也一样）。
 *
 * ⚠️ 刻意不用 `--relative=<前缀>`：那个形态要把路径**拼进参数**，而这里的规矩是
 * 参数只经数组传递、不做拼接。裸 `--relative` + cwd 就够，且行为一致。
 *
 * projectRoot === repoRoot（`prefix` 为空）时不传任何参数 —— 行为与以前完全一致。
 */
const scopeArgs = (scope) => (scope.prefix ? ['--relative'] : []);

/** 显式 pathspec（`.` = 项目根）。与 `--relative` **叠加是故意的**：
 *  两道都限定范围，任何一道单独失效都不会让 sibling 漏进来。 */
const scopePathspec = (scope) => (scope.prefix ? ['--', '.'] : []);

/* ---------- status 解析 ---------- */

/**
 * 解析 `git status --porcelain=v1 -z` 的输出。
 *
 * 记录格式：`XY <路径>\0`；重命名/复制会紧跟一条旧路径：`XY <新>\0<旧>\0`。
 * 用 -z 而不是换行分隔，是因为只有 -z 才对「含空格 / 中文 / 换行」的文件名
 * 不做引号转义 —— 换成按行切分的话，一个带空格的路径就得自己做 C 字符串反转义。
 */
export function parseStatusZ(text) {
  const parts = String(text).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 3) continue;
    const x = rec[0];
    const y = rec[1];
    let p = rec.slice(3);
    let oldPath = null;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = parts[++i] || null; // 实测：紧跟的是**旧**路径
    }
    // -u normal 下未跟踪的目录会以 `dir/` 的形式出现（尾斜杠）
    const isDir = p.endsWith('/');
    if (isDir) p = p.slice(0, -1);
    out.push({ x, y, path: p, oldPath, isDir });
  }
  return out;
}

/** 把 XY 归一成一个展示用状态码。
 *
 * 冲突（U）必须单独识别：`UU`/`AA`/`DD` 如果被当成 M，用户会以为只是普通改动，
 * 直接去 restore 只会得到一个更乱的仓库。 */
export function statusCodeOf({ x, y }) {
  if (x === '?' || y === '?') return '??';
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'U';
  if (x === 'R' || y === 'R') return 'R';
  if (x === 'C' || y === 'C') return 'C';
  if (x === 'D' || y === 'D') return 'D';
  if (x === 'A') return 'A';
  return 'M';
}

/** 解析 `git diff --numstat -z`。
 *  重命名的记录形如 `add\tdel\t\0<旧>\0<新>\0` —— 两个路径都登记，避免依赖顺序。 */
export function parseNumstatZ(text) {
  const parts = String(text).split('\0');
  const map = new Map();
  const put = (p, add, del) => {
    if (!p) return;
    const cur = map.get(p);
    if (cur) {
      cur.add = cur.add === null || add === null ? null : cur.add + add;
      cur.del = cur.del === null || del === null ? null : cur.del + del;
    } else {
      map.set(p, { add, del });
    }
  };
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(rec);
    if (!m) continue;
    const add = m[1] === '-' ? null : Number(m[1]);
    const del = m[2] === '-' ? null : Number(m[2]);
    if (m[3] === '') {
      // 重命名：路径在后面的两条记录里
      put(parts[++i], add, del);
      put(parts[++i], add, del);
      continue;
    }
    put(m[3], add, del);
  }
  return map;
}

/** diff 文本里有没有「二进制文件」的提示。 */
const isBinaryDiff = (text) => /^Binary files .* differ$/m.test(String(text));

/* ---------- 对外 API ---------- */

/**
 * 工作区状态。
 *
 * @returns 非仓库时是 `{ ok:true, isRepo:false, files:[] }` —— **不是错误**。
 *          Pi GUI 允许打开普通文件夹，那种情况下 Agent 照常工作，只是没有 Git 信息。
 */
export async function gitStatus(projectRoot, { protectedRoots = [] } = {}) {
  if (!projectRoot) return { ok: true, isRepo: false, files: [], noProject: true };

  const ctx = await repoContext(projectRoot);
  if (ctx.noGit) return { ok: false, noGit: true, isRepo: false, files: [], error: ctx.error };
  if (!ctx.isRepo) return { ok: true, isRepo: false, files: [] };

  const projectReal = realPathOrNull(projectRoot) || path.resolve(projectRoot);
  // 项目只是仓库的子目录时，用 pathspec 把 git 的扫描范围收窄到项目里 ——
  // 大仓库下这一步能把耗时从「整个仓库」降到「项目」。
  const sub = toRepoRel(ctx.root, projectReal);
  if (protectedRoots.some(root => isInside(root, projectReal))) {
    return { ok: true, isRepo: true, root: ctx.root, projectRoot: projectReal, files: [], truncated: false };
  }
  const excluded = protectedRoots.filter(root => isInside(ctx.root, root))
    .map(root => ':(exclude,literal' + (process.platform === 'win32' || process.platform === 'darwin' ? ',icase' : '') + ')' + toRepoRel(ctx.root, root));
  const limit = sub || excluded.length ? ['--', literalPathspec(sub), ...excluded] : [];

  const filters = await filterOverrides(ctx.root);
  if (filters.noGit) return { ok: false, noGit: true, isRepo: false, files: [], error: filters.error };
  if (!filters.ok) return { ok: false, isRepo: true, root: ctx.root, files: [], code: filters.code, error: filters.error };
  const git = (...args) => gitArgs(...filters.args, ...args);

  const st = await runGit(ctx.root, git('status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=dirty', ...limit));
  if (st.noGit) return { ok: false, noGit: true, isRepo: false, files: [], error: st.error };
  if (st.timedOut) return { ok: false, isRepo: true, root: ctx.root, files: [], error: 'git status 超时' };
  if (!st.ok && !st.truncated) {
    return { ok: false, isRepo: true, root: ctx.root, files: [], error: st.stderr.trim() || 'git status 执行失败' };
  }

  const entries = parseStatusZ(st.stdout);

  const [workNs, idxNs] = await Promise.all([
    runGit(ctx.root, git('diff', '--numstat', '-z', ...SAFE_DIFF_ARGS, ...limit)),
    runGit(ctx.root, git('diff', '--cached', '--numstat', '-z', ...SAFE_DIFF_ARGS, ...limit)),
  ]);

  // 工作区 + 暂存区的增删行数合并成一份（同一路径两处都有改动时相加）
  const stats = new Map();
  for (const ns of [workNs, idxNs]) {
    if (!ns.ok && !ns.truncated) continue;
    for (const [p, v] of parseNumstatZ(ns.stdout)) {
      const cur = stats.get(p);
      if (cur) {
        cur.add = cur.add === null || v.add === null ? null : cur.add + v.add;
        cur.del = cur.del === null || v.del === null ? null : cur.del + v.del;
      } else {
        stats.set(p, { add: v.add, del: v.del });
      }
    }
  }

  const files = [];
  for (const e of entries) {
    const abs = path.resolve(ctx.root, e.path);
    // 只保留项目内的（项目是仓库子目录时，pathspec 已经过滤过，这里是第二道保险）
    if (!isInside(projectReal, abs) || overlapsProtectedPath(abs, protectedRoots)
      || (e.oldPath && overlapsProtectedPath(path.resolve(ctx.root, e.oldPath), protectedRoots))) continue;

    const repoRel = toSlashes(e.path);
    const s = stats.get(repoRel) || null;
    const untracked = e.x === '?' && e.y === '?';
    const binary = Boolean(s) && s.add === null && s.del === null;

    files.push({
      _repoRel: repoRel,
      path: toSlashes(path.relative(projectReal, abs)),
      oldPath: e.oldPath ? toSlashes(e.oldPath) : null,
      status: statusCodeOf(e),
      index: e.x,
      worktree: e.y,
      staged: e.x !== ' ' && e.x !== '?',
      untracked,
      isDir: e.isDir,
      additions: untracked || !s ? null : s.add,
      deletions: untracked || !s ? null : s.del,
      binary,
    });
  }

  /* 未跟踪文件补行数。走 `git diff --no-index --numstat -- /dev/null <file>` ——
   * 实测输出是 `3\t0\tnul => un2.txt`，只要前两列。
   * 数量太多就整体跳过（见 UNTRACKED_STAT_MAX），保持状态接口的响应时间可控。 */
  const untrackedFiles = files.filter((f) => f.untracked && !f.isDir);
  if (untrackedFiles.length && untrackedFiles.length <= UNTRACKED_STAT_MAX) {
    await Promise.all(
      untrackedFiles.map(async (f) => {
        const u = await runGit(ctx.root, git('diff', '--no-index', '--numstat', ...SAFE_DIFF_ARGS, '--', '/dev/null', f._repoRel), {
          okCodes: [0, 1],
          maxBytes: 64 * 1024,
          timeout: 5000,
        });
        const cols = (u.stdout.split('\n')[0] || '').split('\t');
        if (cols.length < 2) return;
        const isBinary = cols[0] === '-' && cols[1] === '-';
        f.binary = isBinary;
        f.additions = isBinary ? null : Number(cols[0]);
        f.deletions = isBinary ? null : Number(cols[1]);
      })
    );
  }

  // 路径排序：先按目录，再按文件名，读起来比 git 的字典序自然
  files.sort((a, b) => a.path.localeCompare(b.path, 'zh'));

  return {
    ok: true,
    isRepo: true,
    root: ctx.root,
    projectRoot: projectReal,
    // _repoRel 只是内部用的中转字段，不外泄
    files: files.map(({ _repoRel, ...rest }) => rest),
    truncated: Boolean(st.truncated),
  };
}

/**
 * 单个文件的 unified diff。
 *
 * 同时给出 working（工作区 vs 暂存区）与 staged（暂存区 vs HEAD）两份 ——
 * 「既有暂存改动又有工作区改动」时只给一份会让人看不明白到底在比什么。
 *
 * `context` 控制上下文行数（见 contextArgs）：默认不动，用户点「展开更多上下文」
 * 时传数字或 `'all'`。切换上下文**必须重新跑 git** —— diff 正文是 git 按 -U
 * 现算的，前端没法从已有文本里「补出」被裁掉的上下文行。
 */
export async function gitDiff(projectRoot, relPath, { context, protectedRoots = [] } = {}) {
  const guard = resolveProjectPath(projectRoot, relPath);
  if (!guard.ok) return { ok: false, code: guard.code, error: guard.error };
  if (protectedGitPath(projectRoot, relPath, guard.abs, protectedRoots)) return blockedPath();

  const ctx = await repoContext(projectRoot);
  if (ctx.noGit) return { ok: false, noGit: true, isRepo: false, error: ctx.error };
  if (!ctx.isRepo) {
    return { ok: true, isRepo: false, path: relPath, working: '', staged: '', untracked: false, binary: false };
  }

  const filters = await filterOverrides(ctx.root);
  if (filters.noGit) return { ok: false, noGit: true, isRepo: false, error: filters.error };
  if (!filters.ok) return { ok: false, isRepo: true, path: relPath, code: filters.code, error: filters.error };
  const git = (...args) => gitArgs(...filters.args, ...args);

  const repoRel = toRepoRel(ctx.root, guard.abs);
  const uArgs = contextArgs(context);
  const common = ['--no-color', ...SAFE_DIFF_ARGS, ...uArgs];

  const [w, s] = await Promise.all([
    runGit(ctx.root, git('diff', ...common, '--', literalPathspec(repoRel)), { maxBytes: DIFF_MAX_BYTES }),
    runGit(ctx.root, git('diff', '--cached', ...common, '--', literalPathspec(repoRel)), { maxBytes: DIFF_MAX_BYTES }),
  ]);

  const failed = [w, s].find((r) => !r.ok && !r.truncated && !r.timedOut);
  if (failed) {
    return { ok: false, isRepo: true, path: relPath, error: failed.stderr.trim() || 'git diff 执行失败' };
  }
  if (w.timedOut || s.timedOut) {
    return { ok: false, isRepo: true, path: relPath, error: 'git diff 超时' };
  }

  let working = w.stdout;
  let staged = s.stdout;
  let untracked = false;
  let isDir = false;
  let notice = '';

  /* 重命名的坑（实测）：`git diff --cached -- <新路径>` 只给了重命名的一条腿 ——
   * git 看不到被删掉的旧路径，配不成对，于是把「重命名」报成「新文件」
   * （输出 `new file mode` + `--- /dev/null`）。列表里明明写着 R，点开却成了新增，
   * 很容易让人以为这是新建的文件。
   * 补救办法：把旧路径也放进 pathspec，两边都在，git 才配得成对。
   *
   * 只在「暂存侧看起来像新文件」时才多跑一次 status 去问旧路径 ——
   * 普通修改的路径上不多花一个 git 进程。 */
  if (/^new file mode /m.test(staged)) {
    const ns = await runGit(ctx.root, git('status', '--porcelain=v1', '-z', '--untracked-files=no', '--ignore-submodules=dirty'), {
      timeout: 5000,
    });
    const hit = ns.ok || ns.truncated ? parseStatusZ(ns.stdout).find((x) => toSlashes(x.path) === repoRel) : null;
    if (hit?.oldPath && !overlapsProtectedPath(path.resolve(ctx.root, hit.oldPath), protectedRoots)) {
      const s2 = await runGit(ctx.root, git('diff', '--cached', ...common, '--', literalPathspec(toSlashes(hit.oldPath)), literalPathspec(repoRel)), {
        maxBytes: DIFF_MAX_BYTES,
      });
      if (s2.ok || s2.truncated) {
        staged = s2.stdout;
        if (s2.truncated) s.truncated = true;
      }
    }
  }

  /* 两份都是空的，可能是「真的没有差异」，也可能是「这个文件还没被 Git 跟踪」。
   * 后者用 ls-files 认一下 —— 未跟踪文件对 `git diff` 是不可见的，
   * 但用户恰恰最需要看到新文件的内容。 */
  if (!working.trim() && !staged.trim()) {
    const tracked = await runGit(ctx.root, git('ls-files', '--error-unmatch', '--', literalPathspec(repoRel)), { timeout: 5000 });
    const notTracked = !tracked.ok && !tracked.timedOut && !tracked.truncated;
    if (notTracked) {
      let stat = null;
      try {
        stat = fs.statSync(guard.abs);
      } catch {
        /* 文件不在了 */
      }
      if (stat && stat.isDirectory()) {
        isDir = true;
        untracked = true;
        notice = '这是一个未被 Git 跟踪的目录，没有展开显示其中的文件。';
      } else if (stat) {
        /* 未跟踪文件用 `--no-index` 造一份「新文件」diff。
         * 它返回 1 表示「有差异」，属于正常结果，所以 okCodes 要带上 1。
         * /dev/null 在 Git for Windows 下同样可用（实测）。 */
        const u = await runGit(ctx.root, git('diff', ...common, '--no-index', '--', '/dev/null', repoRel), {
          maxBytes: DIFF_MAX_BYTES,
          okCodes: [0, 1],
        });
        if (u.ok || u.truncated) {
          working = u.stdout;
          untracked = true;
          if (u.truncated) w.truncated = true;
        }
      }
    }
  }

  const truncated = Boolean(w.truncated || s.truncated);
  const binary = isBinaryDiff(working) || isBinaryDiff(staged);

  return {
    ok: true,
    isRepo: true,
    path: toSlashes(path.relative(realPathOrNull(projectRoot) || projectRoot, guard.abs)),
    untracked,
    isDir,
    binary,
    working,
    staged,
    truncated,
    limit: DIFF_MAX_BYTES,
    notice,
    // 回显生效的上下文设置，便于前端把下拉框对齐到「后端实际用的值」
    context: normalizeContext(context),
  };
}

/* ---------- 撤销 ---------- */

/**
 * 对一个条目执行撤销动作。**不重新读状态** —— 调用方负责提供新鲜的 entry。
 *
 * 为什么抽成独立函数：单文件撤销与批量撤销必须走**完全同一条**动作路径。
 * 复制一份迟早会走偏，而这里偏一点就是删错文件。
 *
 * 权限闸门（两个默认都关，必须显式打开）：
 *   - 未跟踪文件：`deleteUntracked`。不开就返回 needsConfirm，一个字都不删。
 *   - 已进入暂存区：`unstage`。不开就返回 needsUnstage，绝不碰 index。
 *
 * @returns {{ok:true, action:string} | {ok:false, error:string, needsConfirm?:true, needsUnstage?:true, requiresUnstage?:true}}
 */
// Raw bytes are independent of the helper's Base64/JSON envelope budget.
// The final native writer and its content witness support up to 8 MiB.
const RESTORE_BYTES_MAX = 8 * 1024 * 1024;
const restoreRefused = code => Object.assign(new Error(code), { code });

function restoreErrorEvidence(error) {
  const result = {};
  for (const key of ['code', 'commitState', 'verification', 'reason', 'publication', 'partial']) {
    if (error[key] !== undefined) result[key] = error[key];
  }
  const stage = error.stage || error.detail?.stage;
  if (stage) result.stage = stage;
  return result;
}

function sameRestorePath(a, b) { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }

/* A gitfile is an untrusted pointer, not authorization for a second writer
 * root. Linked worktrees need the reciprocal gitdir backlink and commondir;
 * submodules/separate git dirs without that proof are conservatively refused.
 * All pointer files are retained as native input checks until publication. */
async function restoreRepository(ctx) {
  const root = path.resolve(ctx.root), rootWitness = await secureFiles.capture(root);
  const marker = await secureFiles.capture(root, '.git', { rootWitness });
  const checks = [], scopes = [{ root, witness: rootWitness }];
  const text = async (at, name, witness, parentWitness) => {
    const read = await secureFiles.read(at, name, { witness, rootWitness: parentWitness, maxBytes: 4096 });
    if (read.bytes.length !== read.witness.target.size || read.bytes.includes(0)
      || !Buffer.from(read.bytes.toString('utf8'), 'utf8').equals(read.bytes)) throw restoreRefused('git_directory_invalid');
    checks.push({ root: at, path: name, witness: read.witness, rootWitness: parentWitness });
    return read.bytes.toString('utf8').trim();
  };
  if (marker.target.type === 'dir') {
    const gitRoot = path.join(root, '.git'), gitWitness = await secureFiles.capture(gitRoot);
    scopes.push({ root: gitRoot, witness: gitWitness });
    return { gitRoot, gitWitness, commonRoot: gitRoot, checks, scopes };
  }
  if (marker.target.type !== 'file') throw restoreRefused('git_directory_invalid');
  const match = /^gitdir: ([^\r\n]+)$/.exec(await text(root, '.git', marker, rootWitness));
  if (!match) throw restoreRefused('git_directory_invalid');
  const gitRoot = path.resolve(root, match[1]), gitWitness = await secureFiles.capture(gitRoot);
  const backlink = await text(gitRoot, 'gitdir', null, gitWitness);
  if (!backlink || !sameRestorePath(path.resolve(gitRoot, backlink), path.join(root, '.git'))) throw restoreRefused('git_directory_scope_mismatch');
  const common = await text(gitRoot, 'commondir', null, gitWitness);
  if (!common) throw restoreRefused('git_directory_scope_mismatch');
  const commonRoot = path.resolve(gitRoot, common), commonWitness = await secureFiles.capture(commonRoot);
  const registered = path.relative(commonRoot, gitRoot).replace(/\\/g, '/');
  if (!/^worktrees\/[^/]+$/.test(registered)) throw restoreRefused('git_directory_scope_mismatch');
  scopes.push({ root: gitRoot, witness: gitWitness }, { root: commonRoot, witness: commonWitness });
  return { gitRoot, gitWitness, commonRoot, checks, scopes };
}

function restoreGit(ctx, source, args, options = {}) {
  // These are bounded readers. No Git command in this chain writes a user file
  // or index; publication is exclusively the shared native file boundary.
  const env = { ...gitEnv(), GIT_DIR: source.gitRoot, GIT_COMMON_DIR: source.commonRoot, GIT_WORK_TREE: ctx.root };
  return runGit(ctx.root, gitArgs(...args), { ...options, env });
}

async function restoreSource(ctx, projectReal, entry, authorization) {
  const projectWitness = authorization?.projectWitness || await secureFiles.capture(projectReal);
  const target = authorization?.target || await secureFiles.capture(projectReal, entry.path, { rootWitness: projectWitness, allowMissingParents: true });
  const repository = await restoreRepository(ctx), { gitRoot, gitWitness } = repository;
  const located = await restoreGit(ctx, repository, ['rev-parse', '--absolute-git-dir']);
  if (!located.ok || !sameRestorePath(located.stdout.trim(), gitRoot)) throw restoreRefused('git_directory_unavailable');
  const format = await restoreGit(ctx, repository, ['rev-parse', '--show-object-format']);
  if (!format.ok) throw restoreRefused('git_object_format_unsupported');
  const hashName = format.stdout.trim();
  if (!['sha1', 'sha256'].includes(hashName)) throw restoreRefused('git_object_format_unsupported');
  const readIndex = await secureFiles.read(gitRoot, 'index', { rootWitness: gitWitness, maxBytes: RESTORE_BYTES_MAX });
  if (readIndex.bytes.length !== readIndex.witness.target.size) throw restoreRefused('git_index_budget');
  return { ...repository, projectWitness, target, createdParents: authorization?.createdParents || new Map(), indexWitness: readIndex.witness, index: decodeRestoreIndex(readIndex.bytes, hashName) };
}

function parentDirectoryPath(relPath) {
  const normalized = String(relPath).replace(/\\/g, '/');
  const at = normalized.lastIndexOf('/');
  return at < 0 ? '.' : normalized.slice(0, at);
}

function sameRestoreDirectories(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((item, n) => item?.type === 'dir' && right[n]?.type === 'dir'
      && item.name === right[n].name && item.identity === right[n].identity);
}

function restoreParentAuthorization(target, projectWitness, createdParents) {
  const parentPath = parentDirectoryPath(target.path), names = parentPath === '.' ? [] : parentPath.split('/');
  const parents = target.parents || [];
  const existingPath = parents.map(item => item.name).join('/') || '.';
  let witness = parents.length ? { ...target, path: existingPath, parents: parents.slice(0, -1), target: parents.at(-1) } : projectWitness;
  let authorizedPath = existingPath;
  // A batch may reuse only directories that this same operation created and
  // witnessed. The final ensureDir still matches those object identities;
  // another request or an external directory can never enter this map.
  for (let length = names.length; length > parents.length; length--) {
    const candidatePath = names.slice(0, length).join('/'), candidate = createdParents.get(candidatePath);
    if (!candidate) continue;
    const chain = [...candidate.parents, candidate.target];
    if (!sameRestoreDirectories(chain.slice(0, parents.length), parents)) throw restoreRefused('git_restore_parent_stale');
    witness = candidate; authorizedPath = candidatePath; break;
  }
  return { path: authorizedPath, witness, missingParents: names.slice(authorizedPath === '.' ? 0 : authorizedPath.split('/').length) };
}

/* Parent creation extends only the initially authorized missing path. Its
 * existing prefix and every previously absent component are checked by the
 * native operation before creation. The returned directory objects must also
 * be the parents of the final missing-leaf witness; recapture never grants
 * permission to replace the workspace, a directory, or an appearing file. */
async function prepareRestoreParents(source, projectReal, entry) {
  const leafMissing = source.target?.target.type === 'missing';
  if (!leafMissing) return;
  const parent = parentDirectoryPath(entry.path);
  let preparedParents = [];
  if (parent !== '.') {
    const parentAuthorization = restoreParentAuthorization(source.target, source.projectWitness, source.createdParents);
    const prepared = (await secureFiles.ensureDir(projectReal, parent, { rootWitness: source.projectWitness, parentAuthorization })).witness;
    if (!prepared || prepared.path !== parent || prepared.target?.type !== 'dir') throw restoreRefused('git_restore_parent_unavailable');
    preparedParents = [...prepared.parents, prepared.target];
    for (let count = 1; count <= preparedParents.length; count++) {
      const createdPath = preparedParents.slice(0, count).map(item => item.name).join('/');
      source.createdParents.set(createdPath, { ...prepared, path: createdPath, parents: preparedParents.slice(0, count - 1), target: preparedParents[count - 1] });
    }
  }
  const target = await secureFiles.capture(projectReal, entry.path, { rootWitness: source.projectWitness });
  if (!sameRestoreDirectories(target.parents, preparedParents)) throw restoreRefused('git_restore_parent_stale');
  if (target.target?.type !== 'missing') throw restoreRefused('git_restore_target_appeared');
  source.target = target;
}

function automaticTextIsBinary(bytes) {
  let printable = 0, nonprintable = 0;
  for (let n = 0; n < bytes.length; n++) {
    const byte = bytes[n];
    if (byte === 0 || byte === 13 && bytes[n + 1] !== 10) return true;
    if (byte === 13) { n++; continue; }
    if (byte === 10) continue;
    if (byte === 127 || byte < 32 && ![8, 9, 12, 27].includes(byte)) nonprintable++;
    else printable++;
  }
  if (bytes.at(-1) === 26) nonprintable--;
  return Math.floor(printable / 128) < nonprintable;
}

async function restoreBlob(ctx, repoRel, source, target) {
  if (!target || ![0x81a4, 0x81ed].includes(target.mode) || !new RegExp('^[a-f0-9]{' + source.index.hashBytes * 2 + '}$').test(target.oid)) throw restoreRefused('git_file_type_unsupported');
  const blob = await restoreGit(ctx, source, ['cat-file', 'blob', target.oid], { binary: true, maxBytes: RESTORE_BYTES_MAX });
  if (blob.truncated) throw restoreRefused('git_blob_budget');
  if (!blob.ok || !Buffer.isBuffer(blob.stdout)) throw restoreRefused('git_blob_unavailable');
  const bytes = blob.stdout;
  const digest = createHash(source.index.hashName).update(Buffer.from('blob ' + bytes.length + '\0')).update(bytes).digest('hex');
  if (digest !== target.oid) throw restoreRefused('git_blob_identity_mismatch');
  const attrs = await restoreGit(ctx, source, ['check-attr', '--cached', '-z', 'filter', 'working-tree-encoding', 'ident', 'text', 'eol', 'crlf', '--', repoRel]);
  if (!attrs.ok) throw restoreRefused('git_attributes_unavailable');
  const columns = attrs.stdout.split('\0'), values = {};
  for (let n = 0; n + 2 < columns.length; n += 3) { if (columns[n] !== repoRel) throw restoreRefused('git_attributes_invalid'); values[columns[n + 1]] = columns[n + 2]; }
  const active = value => value && !['unspecified', 'unset'].includes(value);
  if (active(values.filter) || active(values['working-tree-encoding']) || active(values.ident)) throw restoreRefused('git_checkout_conversion_unsupported');
  if (!['set', 'unset', 'unspecified', 'auto'].includes(values.text)) throw restoreRefused('git_checkout_conversion_unsupported');
  let text = values.text, eolAttr = values.eol;
  if (!['set', 'unset', 'unspecified', 'input', 'true', 'false'].includes(values.crlf)) throw restoreRefused('git_checkout_conversion_unsupported');
  /* Legacy boolean `crlf` is an independent attribute, not a macro in
   * `check-attr` output. It only fills the conversion decision when both modern
   * attributes are unspecified: bare/true means `text`, unset/false means
   * `-text`, and `input` means `eol=lf`. Explicit `text` or `eol` always wins;
   * this precedence is pinned by byte-for-byte probes against real Git. */
  if (text === 'unspecified' && eolAttr === 'unspecified') {
    if (values.crlf === 'set' || values.crlf === 'true') text = 'set';
    else if (values.crlf === 'unset' || values.crlf === 'false') text = 'unset';
    else if (values.crlf === 'input') eolAttr = 'lf';
  }
  const automatic = text === 'auto' || text === 'unspecified' && !active(eolAttr);
  if (text === 'unset' || automatic && automaticTextIsBinary(bytes)) return bytes;
  const autocrlf = await restoreGit(ctx, source, ['config', '--get', 'core.autocrlf'], { okCodes: [0, 1] });
  const coreEol = await restoreGit(ctx, source, ['config', '--get', 'core.eol'], { okCodes: [0, 1] });
  if (!autocrlf.ok || !coreEol.ok) throw restoreRefused('git_checkout_config_unavailable');
  const auto = autocrlf.stdout.trim().toLowerCase(), eol = coreEol.stdout.trim().toLowerCase();
  const crlf = eolAttr === 'crlf' || (eolAttr !== 'lf' && (auto === 'true' || (['set', 'auto'].includes(text) && auto !== 'input' && (eol === 'crlf' || (!eol || eol === 'native') && IS_WIN))));
  if (!crlf || automatic && bytes.includes(Buffer.from('\r\n'))) return bytes;
  let lineFeeds = 0;
  for (let n = 0; n < bytes.length; n++) if (bytes[n] === 10 && bytes[n - 1] !== 13) lineFeeds++;
  if (bytes.length + lineFeeds > RESTORE_BYTES_MAX) throw restoreRefused('git_blob_budget');
  const converted = Buffer.allocUnsafe(bytes.length + lineFeeds); let at = 0;
  for (let n = 0; n < bytes.length; n++) { if (bytes[n] === 10 && bytes[n - 1] !== 13) converted[at++] = 13; converted[at++] = bytes[n]; }
  return converted;
}

async function applyRestore(ctx, projectReal, entry, { deleteUntracked = false, unstage = false, protectedRoots = [], authorization = null } = {}) {
  const abs = path.resolve(projectReal, entry.path);
  if (overlapsProtectedPath(abs, protectedRoots)) return blockedPath();
  const repoRel = literalPathspec(toRepoRel(ctx.root, abs));

  if (entry.isDir) return { ok: false, error: '这是一个未跟踪的目录，请手动处理' };

  if (entry.untracked) {
    if (!deleteUntracked) {
      return { ok: false, needsConfirm: true, error: '这个文件尚未被 Git 跟踪。撤销将删除该文件。' };
    }
    let writerStarted = false;
    try {
      const relFromRoot = path.relative(path.resolve(projectReal), abs).replace(/\\/g, '/');
      if (!relFromRoot || relFromRoot.startsWith('../') || path.isAbsolute(relFromRoot)) return blockedPath();
      const projectWitness = authorization?.projectWitness || await secureFiles.capture(projectReal);
      const witness = authorization?.target || await secureFiles.capture(projectReal, relFromRoot, { rootWitness: projectWitness });
      writerStarted = true;
      await secureFiles.remove(projectReal, relFromRoot, { witness, rootWitness: projectWitness });
    } catch (err) {
      return { ok: false, code: err.code || 'git_restore_refused', ...restoreErrorEvidence(err),
        publication: { worktree: writerStarted ? (err.commitState === 'unknown' ? 'unknown' : 'refused') : 'not_started', index: 'not_started' },
        error: `删除失败：${err.message}` };
    }
    return { ok: true, action: 'deleted-untracked' };
  }

  if (entry.status === 'U') {
    return { ok: false, error: '这个文件处于合并冲突状态，请用 git 手动解决' };
  }
  /* 重命名 / 复制放在「已暂存」之前判：重命名必然带暂存成分，两条都成立，
   * 但「重命名不在这里撤销」比「改动已进入暂存区」更贴近用户看到的事实。 */
  if (entry.status === 'R' || entry.status === 'C') {
    return {
      ok: false,
      error: '重命名 / 复制的改动不在这里撤销（只恢复一条腿会让文件处于半吊子状态），请用 git 手动处理。',
    };
  }

  if (entry.staged) {
    /* 默认不碰 index。取消暂存是**改动用户精心准备的暂存内容**，
     * 必须由调用方带着用户明确的意思传 unstage 进来。 */
    if (!unstage) {
      return {
        ok: false,
        needsUnstage: true,
        error: '这个文件的改动已经进入暂存区。取消暂存会改动 Git 暂存内容，需要你明确确认。',
      };
    }

    /* `A` = 已暂存的新增文件。取消暂存之后它会变成**未跟踪**文件，
     * 那时「撤销」就等于把它删掉。
     *
     * 这件事必须在**动 index 之前**问清楚：先取消暂存再问，用户要是拒绝，
     * 就留下一个「index 已改、文件还在」的半吊子状态 —— 什么都没撤销成功，
     * 却已经动了暂存区。所以这里提前把 requiresUnstage 标出来，
     * 让调用方带着两个授权（unstage + deleteUntracked）一次性重试。 */
    if (entry.index === 'A' && !deleteUntracked) {
      return {
        ok: false,
        needsConfirm: true,
        requiresUnstage: true,
        error: '这个文件是已暂存的新增文件。取消暂存后它会变成未跟踪文件，撤销将删除该文件。',
      };
    }

  }
  const publication = { worktree: 'not_started', index: 'not_started' };
  let publishing = null;
  try {
    const source = await restoreSource(ctx, projectReal, entry, authorization);
    const name = toRepoRel(ctx.root, abs);
    let target = source.index.entries.find(item => item.path === name && item.stage === 0);
    if (source.index.entries.some(item => item.path === name && item.stage !== 0)) throw restoreRefused('git_conflict');
    if (entry.staged) {
      const head = await restoreGit(ctx, source, ['ls-tree', '-z', 'HEAD', '--', repoRel]);
      if (!head.ok) throw restoreRefused('git_head_unavailable');
      const rows = head.stdout.split('\0').filter(Boolean);
      if (rows.length > 1) throw restoreRefused('git_head_invalid');
      target = null;
      if (rows.length) {
        const row = /^([0-7]{6}) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(rows[0]);
        if (!row || row[3] !== name) throw restoreRefused('git_file_type_unsupported');
        target = { mode: parseInt(row[1], 8), oid: row[2] };
      }
      if (!target && !deleteUntracked) return { ok: false, needsConfirm: true, requiresUnstage: true, error: '取消暂存后将成为未跟踪文件，删除需要明确确认。' };
    }
    if (target) await prepareRestoreParents(source, projectReal, entry);
    const items = [], checks = [...source.checks], scopes = [
      { root: projectReal, witness: source.projectWitness }, ...source.scopes,
    ];
    let restoredBytes = null;
    if (target) {
      restoredBytes = await restoreBlob(ctx, name, source, target);
      items.push({ op: 'write', root: projectReal, path: entry.path, expected: source.target, rootWitness: source.projectWitness, bytes: restoredBytes });
    }
    else if (entry.staged && source.target.target.type === 'file') items.push({ op: 'remove', root: projectReal, path: entry.path, expected: source.target, rootWitness: source.projectWitness });
    else if (!entry.staged) throw restoreRefused('git_index_entry_missing');
    /* Pin the original index object inside the first mutation: the worktree
     * write must never commit over an index that was already replaced. The
     * pin stays out of `source.checks` on purpose — the second mutation
     * writes the index itself, and a check entry may never name a mutation
     * target. */
    checks.push({ root: source.gitRoot, path: 'index', witness: source.indexWitness, rootWitness: source.gitWitness });
    /* Publish in two bounded mutations, mirroring real Git's non-atomic
     * worktree-then-stat-refresh shape:
     *
     *   1. the worktree write/remove commits with the original index as a
     *      pinned check, never as a writer target;
     *   2. the index is rewritten only after the written object is captured
     *      again and its content hash matches the bytes we meant to publish.
     *
     * Splitting is required for correctness, not a convenience: `git status`
     * trusts the index stat cache only when size/mtime match the worktree
     * object. CRLF conversion changes the byte length, so folding the index
     * into the first mutation would force us to cache pre-write stat values
     * and leave autocrlf repositories permanently dirty. The second mutation
     * re-verifies the worktree object inside the same transaction that writes
     * the index; if either object changed, publication refuses instead of
     * caching another object's state.
     *
     * Each mutation holds `index.lock` only for its own transaction, so an
     * external Git operation can still land between the two commits. The
     * outcome then mirrors real Git's non-atomic shape: the authorized
     * worktree publication stands, the stat refresh refuses with
     * `git_index_stale`, and the repository is left in the explainable
     * state of index content without a refreshed stat cache. A caller must
     * inspect the reported publication state before deciding what to do;
     * uncertain writes are never replayed automatically. This window is
     * documented rather than closed because
     * closing it would require holding a cross-process lock across two
     * helper invocations without any rollback authority over the published
     * worktree object. */
    if (items.length) {
      publishing = 'worktree';
      await secureFiles.mutate(items, { authorizations: scopes, checks, lock: { root: source.gitRoot, path: 'index.lock', rootWitness: source.gitWitness } });
      publication.worktree = 'committed';
      publishing = null;
    }
    if (entry.staged || target) {
      const projectWitness = source.projectWitness;
      const written = await secureFiles.capture(projectReal, entry.path, { rootWitness: projectWitness });
      if (target) {
        if (written.target?.type !== 'file' || written.target.contentHash == null) throw restoreRefused('git_restore_result_unproven');
        const digest = createHash('sha256').update(restoredBytes).digest('hex');
        if (written.target.contentHash !== digest || Number(written.target.size) !== restoredBytes.length) throw restoreRefused('git_restore_result_unproven');
      }
      const gitWitness = source.gitWitness;
      const indexWitness = await secureFiles.capture(source.gitRoot, 'index', { rootWitness: gitWitness });
      /* The first mutation pinned the original index object while the
       * worktree write committed. Object-level authorization does not expire
       * at that commit: if the index was replaced afterwards — even by a
       * byte-identical copy — the repository changed under the operation and
       * the stat refresh must fail closed rather than adopt the replacement. */
      const originalIndex = source.indexWitness?.target;
      if (!originalIndex || indexWitness.target?.type !== 'file'
        || indexWitness.target.identity !== originalIndex.identity
        || indexWitness.target.contentHash !== originalIndex.contentHash) throw restoreRefused('git_index_stale');
      let stat = null;
      if (target) {
        const filetime = BigInt(written.target.lastWrite);
        const unix100ns = filetime - 116444736000000000n;
        const mtimeMs = unix100ns / 10000n;
        const mtimeSec = mtimeMs / 1000n;
        const mtimeNsec = (unix100ns % 10000000n) * 100n;
        /* Windows Git writes zero dev/ino/uid/gid and ignores ctime precision
         * for validity; birthtime is the closest available creation-time
         * source and never decides correctness where mtime+size match. */
        let ctimeSec = 0, ctimeNsec = 0;
        try {
          const birthtimeMs = fs.statSync(path.join(projectReal, entry.path)).birthtimeMs;
          if (Number.isFinite(birthtimeMs) && birthtimeMs > 0) {
            ctimeSec = Math.floor(birthtimeMs / 1000);
            ctimeNsec = Math.floor((birthtimeMs % 1000) * 1e6);
          }
        } catch { /* stat cache ctime is advisory on Windows */ }
        stat = {
          ctimeSec, ctimeNsec,
          mtimeSec: Number(mtimeSec < 0n ? 0n : mtimeSec),
          mtimeNsec: Number(mtimeNsec < 0n ? 0n : mtimeNsec),
          size: Number(written.target.size),
        };
      }
      const items2 = [{ op: 'write', root: source.gitRoot, path: 'index', expected: indexWitness, rootWitness: gitWitness,
        bytes: encodeRestoreIndex(decodeRestoreIndex((await secureFiles.read(source.gitRoot, 'index', { witness: indexWitness, rootWitness: gitWitness, maxBytes: RESTORE_BYTES_MAX })).bytes, source.index.hashName), name, target, { stat }) }];
      const checks2 = [...source.checks];
      if (target) checks2.push({ root: projectReal, path: entry.path, witness: written, rootWitness: projectWitness });
      publishing = 'index';
      await secureFiles.mutate(items2, {
        authorizations: [{ root: projectReal, witness: projectWitness }, ...source.scopes],
        checks: checks2,
        lock: { root: source.gitRoot, path: 'index.lock', rootWitness: gitWitness },
      });
      publication.index = 'committed';
      publishing = null;
    }
    return { ok: true, action: (entry.staged ? 'unstaged-' : '') + (!target ? 'deleted-untracked' : source.target.target.type === 'missing' ? 'restored-deleted' : 'restored') };
  } catch (error) {
    if (publishing) publication[publishing] = error.commitState === 'unknown' ? 'unknown' : 'refused';
    const partial = publication.worktree === 'committed' && publication.index !== 'committed';
    if (partial && publication.index === 'not_started') publication.index = 'refused';
    return { ok: false, code: error.code || 'git_restore_refused', ...restoreErrorEvidence(error), publication, partial,
      error: (partial ? '工作区修改已提交，Git 暂存区更新未完成：' : '安全撤销失败：') + error.message };
  }
}

/**
 * 撤销单个文件的改动。
 *
 * 默认只处理「暂存区没有被碰过」的文件；带暂存成分的会返回 needsUnstage，
 * 由调用方带着用户明确的意思再传 `unstage: true` 重试（见 applyRestore）。
 *
 * 具体动作：
 *   未跟踪（??）  → 删除该文件。**必须显式传 deleteUntracked**，否则拒绝。
 *   工作区 M/D    → `git restore -- <path>`（从 index 恢复，保留暂存区）
 *   已暂存        → 拒绝；传 `unstage: true` 才先 `git restore --staged`
 *   重命名 / 复制 → 拒绝（恢复一条腿会让另一条腿处于半吊子状态）
 *   冲突（U）     → 拒绝
 */
export async function gitRestore(projectRoot, relPath, { deleteUntracked = false, unstage = false, protectedRoots = [] } = {}) {
  const guard = resolveProjectPath(projectRoot, relPath);
  if (!guard.ok) return { ok: false, code: guard.code, error: guard.error };
  if (protectedGitPath(projectRoot, relPath, guard.abs, protectedRoots)) return blockedPath();
  const projectReal = path.resolve(projectRoot);
  const rel = toSlashes(path.relative(realPathOrNull(projectRoot) || projectReal, guard.abs));
  let authorization;
  try {
    const projectWitness = await secureFiles.capture(projectReal);
    authorization = { projectWitness, target: await secureFiles.capture(projectReal, rel, { rootWitness: projectWitness, allowMissingParents: true }) };
  } catch (error) { return { ok: false, code: error.code || 'git_restore_refused', error: '安全撤销失败：' + error.message }; }

  const ctx = await repoContext(projectRoot);
  if (ctx.noGit) return { ok: false, noGit: true, error: ctx.error };
  if (!ctx.isRepo) return { ok: false, isRepo: false, error: '当前项目不是 Git 仓库' };

  // 以服务端此刻的真实状态为准，不信客户端传来的状态 ——
  // 客户端的状态可能已经过期，按过期状态动手是最危险的。
  const st = await gitStatus(projectRoot, { protectedRoots });
  if (!st.ok) return { ok: false, error: st.error || '无法读取 Git 状态' };
  const entry = st.files.find((f) => f.path === rel);

  if (!entry) return { ok: false, error: '这个文件当前没有待撤销的改动' };

  const r = await applyRestore(ctx, projectReal, entry, { deleteUntracked, unstage, protectedRoots, authorization });
  return r.ok ? { ...r, path: rel } : r;
}

/**
 * 撤销全部改动。
 *
 * ---------- 两段式：计划先行 ----------
 *
 * 不带 `planned` 调用 = **干跑**。只回报「会发生什么」，一个字都不动：
 *
 *   { ok:false, needsPlan:true, plan:{ total, staged:[…], untracked:[…], skipped:[…] } }
 *
 * 前端把这份计划摊给用户看（恢复几个、取消暂存几个、删几个），用户点头后带
 * `planned: true` 再发一次，这次才真的动手。
 *
 * 为什么不让前端自己根据列表算计划：那份列表可能已经过期。以**服务端此刻**
 * 的真实状态为准，才能保证「对话框里写的」和「真正会发生的」是同一件事。
 *
 * 为什么需要一个显式的 `planned` 而不是「有授权就等于确认过了」：
 * 「只撤销已跟踪文件、保留未跟踪」是一个正当请求（`unstage:true,
 * deleteUntracked:false`），它和「还没问过用户」在参数上长得一模一样。
 * 不给一个显式信号就无法区分，于是后者会被误当成前者。
 *
 * ---------- 两条闸门 ----------
 *   没开 `unstage`          → 带暂存成分的文件进 kept，index 一个字不改
 *   没开 `deleteUntracked`  → 未跟踪文件进 kept，一个都不删
 *
 * ---------- 其他取舍 ----------
 *   1. **逐条走 applyRestore**，不用 `git checkout .` / `git reset --hard` /
 *      `git clean -fd`。批量路径与单文件路径共用同一套判断，于是「哪些文件
 *      不该被自动撤销」只有一处答案。代价是慢（每条一个 git 进程），
 *      所以有 RESTORE_ALL_MAX 兜着。
 *   2. **超限整体拒绝，不做「尽力而为」**。撤销到一半停住是最难收拾的状态。
 */
export async function restoreAllGit(projectRoot, { deleteUntracked = false, unstage = false, planned = false, protectedRoots = [] } = {}) {
  if (!projectRoot) {
    return { ok: false, noProject: true, error: '还没有选择项目：先在左侧「添加文件夹」选一个目录。' };
  }

  let projectWitness = null;
  if (planned) {
    try { projectWitness = await secureFiles.capture(path.resolve(projectRoot)); }
    catch (error) { return { ok: false, code: error.code || 'git_restore_refused', error: '安全撤销失败：' + error.message }; }
  }
  const ctx = await repoContext(projectRoot);
  if (ctx.noGit) return { ok: false, noGit: true, error: ctx.error };
  if (!ctx.isRepo) return { ok: false, isRepo: false, error: '当前项目不是 Git 仓库' };

  const projectReal = path.resolve(projectRoot);

  const st = await gitStatus(projectRoot, { protectedRoots });
  if (!st.ok) return { ok: false, error: st.error || '无法读取 Git 状态' };

  const files = st.files;
  if (!files.length) {
    return { ok: true, isRepo: true, total: 0, restored: [], skipped: [], kept: [], needsConfirm: false };
  }

  /* 规模上限检查放在最前：计划模式也要挡。让用户对着一个 3000 个文件的
   * 计划点「确认」，然后才告诉他不行，是很差的体验。 */
  if (files.length > RESTORE_ALL_MAX) {
    return {
      ok: false,
      isRepo: true,
      total: files.length,
      limit: RESTORE_ALL_MAX,
      error: `待处理文件过多（${files.length} 个，上限 ${RESTORE_ALL_MAX} 个）。为避免一次性改坏工作区，这里不做批量撤销，请用 git 命令自行决定。`,
    };
  }

  /* 哪些文件是「拿到全部权限也不会自动撤销」的。提前算出来放进计划，
   * 用户才知道点了按钮之后还剩什么没处理。 */
  const never = (f) => f.isDir || f.status === 'U' || f.status === 'R' || f.status === 'C';

  if (!planned) {
    return {
      ok: false,
      isRepo: true,
      needsPlan: true,
      total: files.length,
      plan: {
        total: files.length,
        // 不带额外权限就能恢复的（纯工作区改动）
        plain: files.filter((f) => !never(f) && !f.untracked && !f.staged).map((f) => f.path),
        // 需要 unstage 授权
        staged: files.filter((f) => !never(f) && !f.untracked && f.staged).map((f) => f.path),
        // 需要 deleteUntracked 授权
        untracked: files.filter((f) => !never(f) && f.untracked).map((f) => f.path),
        // 无论给什么权限都不会自动处理
        skipped: files.filter(never).map((f) => ({ path: f.path, reason: '需要手动处理' })),
      },
      error: '需要确认',
    };
  }

  const restored = [];
  const skipped = [];
  const kept = [];

  // Preflight every candidate before publishing the first item. A failed
  // candidate remains skipped; successful items are never rolled back through
  // old paths. Each subsequent writer rechecks its original object witness.
  const authorizations = new Map();
  const createdParents = new Map();
  for (const f of files) {
    if (never(f)) continue;
    try { authorizations.set(f.path, { projectWitness, createdParents, target: await secureFiles.capture(projectReal, f.path, { rootWitness: projectWitness, allowMissingParents: true }) }); }
    catch (error) { authorizations.set(f.path, { error }); }
  }

  // 逐条执行。刻意**串行**：`git restore --staged` 会写 index.lock，
  // 并发跑同一仓库的多个 git 写操作会互相撞锁。
  for (const f of files) {
    const authorization = authorizations.get(f.path);
    const r = authorization?.error ? { ok: false, ...restoreErrorEvidence(authorization.error), error: '安全预检失败：' + authorization.error.message }
      : await applyRestore(ctx, projectReal, f, { deleteUntracked, unstage, protectedRoots, authorization });
    if (r.ok) restored.push({ path: f.path, action: r.action });
    else if (r.needsConfirm || r.needsUnstage) kept.push({ path: f.path, reason: r.error });
    else {
      const { reason, ...evidence } = restoreErrorEvidence(r);
      skipped.push({ path: f.path, ...evidence, reason: r.error || '未处理', ...(reason ? { failureReason: reason } : {}) });
    }
  }

  return {
    ok: true,
    isRepo: true,
    total: files.length,
    restored,
    skipped,
    kept,
    // kept 非空说明还有需要额外授权的东西（状态在用户点头之后又变了）
    needsConfirm: kept.length > 0,
    unstageApplied: Boolean(unstage),
    deleteUntrackedApplied: Boolean(deleteUntracked),
  };
}


/**
 * 把「打开文件」要用的绝对路径解析出来。
 *
 * **本模块不负责打开** —— 浏览器模式下后端没有「打开」的能力，
 * 桌面版则由 Electron 主进程调用系统默认程序。这里只做校验 + 给出绝对路径，
 * 于是「什么算项目内的文件」只有一处答案。
 */
export function resolveOpenTarget(projectRoot, relPath, { protectedRoots = [] } = {}) {
  const guard = resolveProjectPath(projectRoot, relPath);
  if (!guard.ok) return { ok: false, code: guard.code, error: guard.error };
  if (protectedGitPath(projectRoot, relPath, guard.abs, protectedRoots)) return blockedPath();
  let stat = null;
  try {
    stat = fs.statSync(guard.abs);
  } catch {
    /* 文件可能刚被删掉 */
  }
  if (!stat) return { ok: false, code: 'missing', error: '文件不存在' };
  if (stat.isDirectory()) return { ok: false, code: 'isdir', error: '这是一个目录' };
  return { ok: true, abs: guard.abs, rel: toSlashes(guard.rel) };
}

/* ---------- P10：历史变更证据（Attempt 冻结的 Diff） ----------
 *
 * 要回答的不是「现在和 HEAD 差什么」（那是 Git Changes 面板的事），而是
 * 「这次 Attempt 执行期间，工作区从**执行前**到**执行后**发生了什么」。
 *
 * 两者在 dirty workspace 下完全不同：
 *
 *     HEAD               const x = 1;
 *     Attempt 开始前      const x = 2;   ← 用户自己改的，**不该算进这次尝试**
 *     Attempt 结束后      const x = 3;
 *
 *     想要的历史 diff：  2 → 3
 *     git diff HEAD：    1 → 3          ← 把用户之前的改动也算进来了
 *
 * 所以这里**不用 HEAD**，而是把工作区本身写成两棵 tree 再比。
 */

/** 证据采集的超时。比只读查询宽松 —— `add -A` 要把工作区过一遍
 *  （给变过的文件写 blob）。超时一律当「采不到」，**不影响任务执行**。 */
const EVIDENCE_TIMEOUT_MS = Number(process.env.PI_GUI_EVIDENCE_TIMEOUT_MS || 30000);

/** 原始 diff / numstat 的字节上限。最终落盘另有更小的上限（见 planner/model.js）。 */
const EVIDENCE_RAW_MAX_BYTES = Number(process.env.PI_GUI_EVIDENCE_RAW_MAX_BYTES || 4 * 1024 * 1024);

/* `ls-tree -d` 不列 blob，输出量随目录数而不是文件数增长。 */
const SUBMODULE_LIST_MAX_BYTES = 16 * 1024 * 1024;

/**
 * HEAD 里登记、而且此刻工作区里确实是一个仓库（有 `.git`）的子模块路径（仓库相对）。
 *
 * `add -A` 会进入这样的子模块查它脏不脏，也就是在子模块里按**子模块自己**的配置
 * 跑 status。`filterOverrides` 只覆盖得了父仓库能看到的驱动名，而 `add` 刻意忽略
 * `diff.ignoreSubmodules` 这类配置（实测无效），唯一可靠的办法是用 pathspec 把它们
 * 排除在 `add -A` 之外，再用 `update-index` 只记录子模块的 HEAD。
 * 已删除、未初始化或被普通文件替换的子模块没有仓库可进，交给 `add -A` 照常处理。
 *
 * `all` 用来排除（不限范围，免得路径大小写之类的差异让某个子模块漏网）；
 * `inScope` 用来更新 gitlink —— 项目范围外的部分保持 HEAD 基线（见 worktreeTree）。
 */
async function liveSubmodules(scope, git, env, timeout) {
  const r = await runGit(scope.repoRoot, git('ls-tree', '-r', '-d', '-z', '--full-tree', 'HEAD'), {
    timeout, maxBytes: SUBMODULE_LIST_MAX_BYTES, env,
  });
  if (!r.ok) return { ok: false, reason: r.timedOut ? 'timeout' : 'ls-tree-failed', error: r.error || r.stderr };
  const all = [];
  for (const row of r.stdout.split('\0')) {
    const m = /^160000 commit [0-9a-f]+\t([\s\S]+)$/.exec(row);
    if (m && fs.existsSync(path.join(scope.repoRoot, m[1], '.git'))) all.push(m[1]);
  }
  const inScope = scope.prefix ? all.filter(p => p === scope.prefix || p.startsWith(scope.prefix + '/')) : all;
  return { ok: true, all, inScope };
}

/**
 * 用一个**独立临时 index** 把「此刻的工作区」写成一棵 git tree，返回它的 SHA。
 *
 * ---------- 为什么必须是临时 index ----------
 *
 * 需要的是「工作区此刻长什么样」的完整快照：已跟踪文件的**脏**内容、
 * untracked 的新文件、被删掉的文件。`HEAD` 一个都给不了（那是上次提交时的样子）。
 * 把工作区 stage 进一个 index 再 `write-tree` 就拿到了。
 *
 * ⚠️ **绝不碰用户真实的 `.git/index`**：不 add、不 reset、不 commit、不 stash ——
 * 暂存区是用户工作流的一部分，替他动就是在破坏他的现场。
 * 所以索引文件放在**仓库之外**的临时目录，用完即删（调用方负责）。
 *
 * `.gitignore` 里的文件不会进来（`add -A` 尊重 ignore）—— 刻意的：
 * 我们记的是「这个仓库眼里的工作区」，不是「磁盘上的全部文件」。
 *
 * ⚠️ **只同步 projectRoot 那棵子树**（pathspec）。projectRoot 是仓库子目录时，
 * 仓库其余部分保持 `read-tree HEAD` 铺好的基线、**不参与**这次 diff —— 否则同仓库
 * sibling 的改动会被写进当前项目的证据（它属于另一个项目，不属于这个 Plan）。
 * `tests/evidence.cjs` / `tests/git.cjs` 都钉住了这条边界。
 *
 * 变过的文件会在 `.git/objects` 里留下 dangling blob（GC 会收）—— 不可避免：
 * 要给出**真实的 patch**，就得有真实的内容对象。**不改任何 ref / index / 工作区文件**。
 *
 * @returns `{ok:true, tree}` 或 `{ok:false, reason}`。临时索引由本函数自建自删
 *          （**在仓库之外的系统临时目录里**），调用方不需要管。
 */
export async function worktreeTree(projectRoot, { timeout = EVIDENCE_TIMEOUT_MS } = {}) {
  const scope = await repoScope(projectRoot);
  if (!scope.ok) return { ok: false, reason: scope.reason, error: scope.error };
  // `add -A` 给变过的文件写 blob 时会跑 clean filter —— 与变更面板同一套覆盖
  const filters = await filterOverrides(scope.repoRoot);
  if (!filters.ok) return { ok: false, reason: filters.noGit ? 'no-git' : filters.code, error: filters.error };
  const git = (...args) => gitArgs(...filters.args, ...args);

  /* ⚠️ 临时 index 必须建在**仓库之外**。建在仓库里的话 `add -A` 会把 index
   * 文件自己（还有它的 `.lock`）也 stage 进去 —— 实测过：diff 里全是这些临时
   * 文件，真正的变更反倒被挤掉了。 */
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-idx-'));
  } catch (err) {
    return { ok: false, reason: 'temp-unavailable', error: String(err.message) };
  }
  const indexFile = path.join(dir, 'index');
  const env = { ...gitEnv(), GIT_INDEX_FILE: indexFile };
  /* 项目只是仓库的子目录时，**只把项目那棵子树**从工作区同步进临时索引 ——
   * 仓库其余部分保持 `read-tree HEAD` 铺好的基线。于是同仓库的 sibling 既不
   * 会被算成「变更」，也不会被算成「删除」，它根本不参与这次 attempt 的时间窗口。
   * （整棵工作区都 add 进来的话，sibling 的改动会一起进 tree，然后出现在 diff 里。） */
  const limit = scope.prefix ? ['--', scope.prefix] : [];
  try {
    /* 先按 HEAD 铺底，让「没被改过」的文件也进 tree。
     * 失败**不是错误**：空仓库（还没有 commit）没有 HEAD，那种情况下索引从空开始，
     * 下面的 `add -A` 照样能把工作区写进 tree。 */
    const base = await runGit(scope.repoRoot, git('read-tree', 'HEAD'), { timeout, maxBytes: 64 * 1024, env });
    // 没有 HEAD 就没有已登记的子模块；未登记的嵌套仓库 `add -A` 只记 HEAD、不进入（实测）
    const links = base.ok ? await liveSubmodules(scope, git, env, timeout) : { ok: true, all: [], inScope: [] };
    if (!links.ok) return links;
    const add = links.all.length
      ? await runGit(scope.repoRoot, git('add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'), {
          timeout, maxBytes: 64 * 1024, env,
          input: [literalPathspec(scope.prefix), ...links.all.map(p => ':(exclude,literal)' + p)].map(p => p + '\0').join(''),
        })
      : await runGit(scope.repoRoot, git('add', '-A', ...limit), { timeout, maxBytes: 64 * 1024, env });
    if (!add.ok) return { ok: false, reason: add.timedOut ? 'timeout' : 'add-failed', error: add.error || add.stderr };
    if (links.inScope.length) {
      // 只读子模块的 HEAD 写成 gitlink，不查它的工作区（实测不会运行子模块的 filter）
      const linked = await runGit(scope.repoRoot, git('update-index', '--add', '--remove', '-z', '--stdin'), {
        timeout, maxBytes: 64 * 1024, env, input: links.inScope.map(p => p + '\0').join(''),
      });
      if (!linked.ok) return { ok: false, reason: linked.timedOut ? 'timeout' : 'update-index-failed', error: linked.error || linked.stderr };
    }
    const wt = await runGit(scope.repoRoot, git('write-tree'), { timeout, maxBytes: 64 * 1024, env });
    if (!wt.ok) return { ok: false, reason: wt.timedOut ? 'timeout' : 'write-tree-failed', error: wt.error || wt.stderr };
    const tree = wt.stdout.trim();
    return tree ? { ok: true, tree } : { ok: false, reason: 'empty-tree' };
  } finally {
    /* 临时索引**必须**清掉，失败路径也不能留。里面是用户工作区的内容副本。 */
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Windows 偶发占用；留在系统临时目录里，不影响正确性 */
    }
  }
}

/**
 * 两棵树之间的 diff —— **这就是「这次 Attempt 执行期间观察到的变化」**。
 *
 * 是 `diff <preTree> <postTree>`，**不是** `diff HEAD`。
 *
 * 三条防线（都是安全相关）：
 *   - `--no-ext-diff`：仓库里配的 external diff driver 会**执行程序**，绝不让它跑
 *   - `--no-textconv`：textconv 同理（它也是个程序），而且它会把二进制转成文本
 *   - `-M`：让 git 自己识别 rename（它比我们猜得准；认不出的退化成 delete + add）
 *
 * 另外**只输出 projectRoot 范围内的改动**，且路径是**项目相对**的（见 `scopeArgs`）。
 * 跨项目边界的 rename 会安全降级：项目内 → 外部表现为 `deleted`，外部 → 项目内
 * 表现为 `added` —— 不为保住 rename 的外观而把 sibling 路径写进证据。
 */
export async function treeDiff(projectRoot, fromTree, toTree, { timeout = EVIDENCE_TIMEOUT_MS, maxBytes = EVIDENCE_RAW_MAX_BYTES } = {}) {
  if (!fromTree || !toTree) return { ok: false, reason: 'no-tree' };
  const scope = await repoScope(projectRoot);
  if (!scope.ok) return { ok: false, reason: scope.reason, error: scope.error };
  const r = await runGit(scope.projectReal, gitArgs('diff', '-M', '--no-color', ...SAFE_DIFF_ARGS, ...scopeArgs(scope), fromTree, toTree, ...scopePathspec(scope)), { timeout, maxBytes, okCodes: [0] });
  if (!r.ok) return { ok: false, reason: r.timedOut ? 'timeout' : 'diff-failed', error: r.error || r.stderr };
  return { ok: true, text: r.stdout, truncated: Boolean(r.truncated) };
}

/**
 * 两棵树之间的 numstat。**二进制的行数是 `-`**（解析成 null）。
 *
 * 单独问一次、而不是从 patch 文本里数，是为了拿到**权威**的：
 *   - 完整文件列表（patch 被字节上限截断时，尾巴上的文件就没了）
 *   - binary 标记（patch 里只有一句 `Binary files … differ`）
 *   - 精确的增删行数（不用自己去数 +/- 行 —— 那还得区分 `+++` 头和内容里的 `+`）
 * 复用 `parseNumstatZ` —— 与 Git Changes 面板同一个解析器。
 */
export async function treeNumstat(projectRoot, fromTree, toTree, { timeout = EVIDENCE_TIMEOUT_MS, maxBytes = EVIDENCE_RAW_MAX_BYTES } = {}) {
  if (!fromTree || !toTree) return { ok: false, reason: 'no-tree' };
  const scope = await repoScope(projectRoot);
  if (!scope.ok) return { ok: false, reason: scope.reason, error: scope.error };
  const r = await runGit(scope.projectReal, gitArgs('diff', '-M', '--no-color', ...SAFE_DIFF_ARGS, '--numstat', '-z', ...scopeArgs(scope), fromTree, toTree, ...scopePathspec(scope)), { timeout, maxBytes, okCodes: [0] });
  if (!r.ok) return { ok: false, reason: r.timedOut ? 'timeout' : 'numstat-failed', error: r.error || r.stderr };
  return { ok: true, stats: parseNumstatZ(r.stdout), truncated: Boolean(r.truncated) };
}
