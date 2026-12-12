/* Git 变更能力的集成测试（v0.3.0）。
 *
 * ---------- 两条铁律 ----------
 *
 * 1. **绝不碰开发者的仓库。** 所有用例都在 os.tmpdir() 下新建临时目录、
 *    在里面 `git init` 一个全新仓库，跑完删掉。文件里出现的每一个仓库路径
 *    都是那个临时目录的子路径 —— 这是硬要求，不是习惯问题：
 *    这个套件里有「撤销文件」「删除未跟踪文件」这种真的会动磁盘的用例。
 * 2. **不依赖 pi。** HTTP 层的用例把 PI_BIN 指到一个不存在的命令上 ——
 *    git 接口和 pi 没有关系，不该因为机器上没装 pi 就整段跳过。
 *
 * ---------- 覆盖（对应需求的 20 项） ----------
 *   非 Git 目录 / 没有项目 / M / A / D / R / 未跟踪 / 含空格 / 含中文 /
 *   二进制 / 项目只是仓库的子目录 / diff 正文 / staged 与 workdir 分开 /
 *   `../` 逃逸 / 嵌套逃逸 / 绝对路径 / UNC / NUL / 符号链接逃逸 /
 *   git 未安装 / 超时 / diff 尺寸上限 / 单文件 restore / 未跟踪删除需确认 /
 *   已暂存拒绝 / 重命名拒绝 / 删除恢复 / 打开文件的路径校验 /
 *   HTTP 层的令牌与 Origin 保护 / 越权 403 / 缺参 400 / 方法 405
 *
 * 运行：node tests/git.cjs
 */
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const LIB_URL = pathToFileURL(path.join(ROOT, 'lib', 'git.js')).href;
const PORT = Number(process.env.GIT_PORT || 7799);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TOKEN = 'cafebabe'.repeat(8);

let pass = 0;
let fail = 0;
let skip = 0;
function check(name, cond, extra) {
  const ok = typeof cond === 'function' ? cond() : cond;
  if (ok === true) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (ok && typeof ok === 'string' ? '  → ' + ok : extra ? '  → ' + extra : ''));
  }
}
function note(msg) {
  skip++;
  console.log('  skip ' + msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 临时目录与临时仓库 ---------- */

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-git-'));
const REPO = path.join(TMP, 'repo');
const NONREPO = path.join(TMP, 'plain');
const OUTSIDE = path.join(TMP, 'outside');

/* ---------- 跑子进程 ----------
 *
 * 一律用**异步** spawn，不用 spawnSync。
 * 原因：spawnSync 在部分受限环境（含本项目的自动化环境）里对任何命令都直接
 * 返回 EBUSY —— 连 `node -e` 都起不来，而异步 spawn 完全正常。
 * 项目里其他测试套件也全是异步的，保持一致。 */
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, ...opts });
    } catch (e) {
      resolve({ status: null, stdout: '', stderr: '', error: String(e.message || e) });
      return;
    }
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err += d));
    child.on('error', (e) => resolve({ status: null, stdout: out, stderr: err, error: String(e.message || e) }));
    child.on('close', (code) => resolve({ status: code, stdout: out, stderr: err, error: null }));
  });
}

async function gitIn(cwd, args, { allowFail = false } = {}) {
  const r = await run('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} 失败（status=${r.status}）：${(r.stderr || r.stdout || r.error || '').trim()}`);
  }
  return r;
}

const w = (p, content) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
};

/* 真实路径。Windows 的 TEMP 可能带 8.3 短名或位于符号链接之后，
 * 不归一的话「项目根」和 git 报回来的仓库根形态不同，会被判成「在外面」。 */
const real = (p) => (fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p));

let REPO_REAL = REPO;

async function buildRepo() {
  fs.mkdirSync(REPO, { recursive: true });
  await gitIn(REPO, ['init', '-q']);
  await gitIn(REPO, ['config', 'user.email', 'pi-gui-test@example.com']);
  await gitIn(REPO, ['config', 'user.name', 'Pi GUI Test']);
  await gitIn(REPO, ['config', 'commit.gpgsign', 'false']);
  await gitIn(REPO, ['config', 'core.autocrlf', 'false']);

  w(path.join(REPO, 'a.txt'), 'line1\nline2\nline3\n');
  w(path.join(REPO, 'bin.dat'), Buffer.from([0, 1, 2, 3, 4, 5]));
  w(path.join(REPO, 'gone.txt'), 'gone\n');
  w(path.join(REPO, 'old.txt'), 'old\n');
  w(path.join(REPO, 'sub', 'keep.txt'), 'keep\n');
  w(path.join(REPO, 'with space', '中文 文件.txt'), '中1\n中2\n');
  w(path.join(REPO, 'deep', 'nested', 'restore.txt'), 'deep original\n');

  await gitIn(REPO, ['add', '-A']);
  await gitIn(REPO, ['commit', '-q', '-m', 'init']);

  REPO_REAL = real(REPO);
}

/** 在仓库里造出 M / A / D / R / ?? / 二进制 各种状态。 */
async function dirtyRepo() {
  fs.appendFileSync(path.join(REPO, 'a.txt'), 'line4\n');
  fs.appendFileSync(path.join(REPO, 'sub', 'keep.txt'), 'keep2\n');
  fs.appendFileSync(path.join(REPO, 'with space', '中文 文件.txt'), '中3\n');
  fs.unlinkSync(path.join(REPO, 'gone.txt'));
  fs.writeFileSync(path.join(REPO, 'bin.dat'), Buffer.from([9, 9, 9]));

  await gitIn(REPO, ['mv', 'old.txt', 'renamed.txt']);

  w(path.join(REPO, 'new.txt'), 'n1\nn2\n');
  w(path.join(REPO, 'newdir', 'inside.txt'), 'd1\n');
  w(path.join(REPO, 'unbin.dat'), Buffer.from([0, 7, 0, 8]));
  w(path.join(REPO, 'staged.txt'), 's1\n');
  await gitIn(REPO, ['add', '--', 'staged.txt']);
}

/* ---------- 子进程探针（用于只读一次环境变量的边界） ----------
 *
 * lib/git.js 把超时 / 尺寸上限在**模块加载时**读进常量，所以同一个进程里改环境
 * 变量是没用的。这类用例改走子进程：写一个临时 .mjs，用指定的环境变量跑一次，
 * 把 JSON 打到 stdout。 */

async function probe(env, body) {
  const file = path.join(TMP, `probe-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    file,
    `import { gitStatus, gitDiff, gitRestore, restoreAllGit } from ${JSON.stringify(LIB_URL)};\n` +
      `const out = await (async () => { ${body} })();\n` +
      `console.log('@@' + JSON.stringify(out));\n`,
    'utf8'
  );
  const r = await run(process.execPath, [file], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  const line = String(r.stdout || '')
    .split('\n')
    .find((l) => l.startsWith('@@'));
  if (!line) {
    throw new Error(`探针没有输出：status=${r.status}\n${r.stdout}\n${r.stderr}`);
  }
  return JSON.parse(line.slice(2));
}

/* Git for Windows 的启动器还会经过 inner git → sh；必须让真实后代就绪，
 * 再验证超时后的清理。命令标记与创建时间共同判身份，不能拿复用的 PID 判残留。 */
async function gitTreeTimeout() {
  const { runGit } = await import(LIB_URL);
  const dir = fs.mkdtempSync(path.join(TMP, 'tree-'));
  const helper = path.join(dir, 'helper.cjs');
  const marker = path.basename(TMP) + '/' + path.basename(dir);
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const quote = value => "'" + value.replace(/'/g, "''") + "'";
  const select = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Replace('\\', '/').Contains(${quote(marker)}) }`;
  async function processes(cleanup = false) {
    const script = `$ErrorActionPreference='Stop'; $rows = @(${select}); ` +
      (cleanup ? `foreach ($row in $rows) { $live = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $row.ProcessId); if ($live -and $live.CreationDate -eq $row.CreationDate -and $live.CommandLine -eq $row.CommandLine) { Stop-Process -Id $row.ProcessId -Force -ErrorAction SilentlyContinue } }; @(${select})` : '$rows') +
      ` | Select-Object ProcessId,ParentProcessId,CommandLine,CreationDate | ConvertTo-Json -Compress`;
    const r = await run(ps, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 });
    if (r.status !== 0) throw new Error('Git 树身份查询失败：' + (r.error || r.stderr));
    const rows = r.stdout.trim() ? JSON.parse(r.stdout) : [];
    return Array.isArray(rows) ? rows : [rows];
  }
  w(helper, `const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const role = process.argv[2];
if (role === 'top') cp.spawn(process.execPath, [__filename, 'leaf'], { stdio: 'inherit', windowsHide: true });
fs.writeFileSync(path.join(__dirname, role + '.json'), JSON.stringify({ pid: process.pid, ppid: process.ppid, role }));
setTimeout(() => process.exit(0), 60000);
`);
  let pending;
  let remaining;
  try {
    const started = Date.now();
    const timeout = 5000;
    let settled = false;
    // 单引号由 Git 自己的 sh 解析，Node 路径来自正在运行的测试进程。
    const shellArg = value => "'" + value.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'";
    pending = runGit(REPO_REAL, ['-c', 'alias.treeprobe=!' + shellArg(process.execPath) + ' ' + shellArg(helper) + ' top', 'treeprobe'], { timeout });
    pending.then(() => { settled = true; });
    let ready;
    while (!settled && Date.now() - started < timeout) {
      try {
        ready = ['top', 'leaf'].map(role => JSON.parse(fs.readFileSync(path.join(dir, role + '.json'), 'utf8')));
        break;
      } catch { await sleep(25); }
    }
    const before = ready && !settled ? await processes() : [];
    const readyBeforeTimeout = !settled && Date.now() - started < timeout;
    const result = await pending;
    const elapsed = Date.now() - started;
    remaining = await processes();
    const same = (row, pid) => row.ProcessId === pid && row.CreationDate && row.CommandLine.includes('helper.cjs');
    const top = ready && before.find(row => same(row, ready[0].pid));
    const leaf = ready && before.find(row => same(row, ready[1].pid));
    const shell = top && before.find(row => row.ProcessId === top.ParentProcessId && /[/\\]sh\.exe/i.test(row.CommandLine));
    const git = shell && before.find(row => row.ProcessId === shell.ParentProcessId && /git\.exe/i.test(row.CommandLine));
    return { result, elapsed, ready: Boolean(readyBeforeTimeout && top && leaf && shell && git && leaf.ParentProcessId === top.ProcessId), before, remaining };
  } finally {
    await pending;
    // 断言失败也收掉 fixture；逐个再次核对原创建身份后才结束进程。
    const leaked = await processes(true);
    if (leaked.length) throw new Error('Git 树 fixture 清理失败：' + JSON.stringify(leaked));
    if (path.dirname(path.resolve(dir)) !== path.resolve(TMP)) throw new Error('Git fixture 路径越界');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ---------- HTTP 层 ---------- */

function startServer(env) {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PI_GUI_OPEN: '0',
      PI_GUI_DATA: path.join(TMP, 'data'),
      PI_GUI_TOKEN: TOKEN,
      /* 不存在的 pi 命令：git 接口与 pi 无关，这里只是让重试循环立刻失败，
       * 免得真去拉起一个 pi 会话。 */
      PI_BIN: 'pi-gui-test-nonexistent-bin',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const state = { out: '', srv };
  srv.stdout.on('data', (d) => (state.out += d));
  srv.stderr.on('data', (d) => (state.out += d));
  return state;
}

function killServer(state) {
  if (!state) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(state.srv.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      state.srv.kill();
    }
  } catch {
    /* 已经退出 */
  }
}

/** 等端口彻底安静下来。
 *
 * 复用同一个端口连开两次服务时必须先等前一个真的死掉：taskkill 是异步的，
 * 立刻重启会撞上 EADDRINUSE —— 新进程退出，而 waitUp 因为旧进程还在响应
 * 而返回 true，于是第一条请求就 fetch failed。 */
async function waitDown(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`${ORIGIN}/api/health`);
    } catch {
      return true;
    }
    await sleep(200);
  }
  return false;
}

async function waitUp(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${ORIGIN}/api/health`);
      if (r.status) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  return false;
}

async function jsonReq(p, opts = {}) {
  let r;
  try {
    r = await fetch(ORIGIN + p, opts);
  } catch (e) {
    // 连接层失败也结构化返回，别让一个瞬时的 ECONNREFUSED 把整段用例炸掉
    return { status: 0, body: null, error: String(e.message || e) };
  }
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body };
}

const authed = (extra = {}) => ({ headers: { 'X-Pi-Gui-Token': TOKEN, 'Content-Type': 'application/json' }, ...extra });
const post = (p, payload, extra = {}) => jsonReq(p, authed({ method: 'POST', body: JSON.stringify(payload), ...extra }));

/* ---------- 主流程 ---------- */

(async () => {
  const { gitStatus, gitDiff, gitRestore, resolveOpenTarget, restoreAllGit, worktreeTree, treeDiff, treeNumstat } = await import(LIB_URL);

  console.log('\n=== 1. 临时仓库：状态解析 ===');
  await buildRepo();
  await dirtyRepo();

  const st = await gitStatus(REPO_REAL);
  check('仓库被识别为 Git 仓库', () => st.ok === true && st.isRepo === true || JSON.stringify(st).slice(0, 200));

  const by = (p) => (st.files || []).find((f) => f.path === p);
  const paths = () => (st.files || []).map((f) => f.path);

  check('列出全部 10 项变更', () => (st.files || []).length === 10 || `${(st.files || []).length}：${paths().join(' | ')}`);
  check('内部字段 _repoRel 不外泄', () => !JSON.stringify(st.files).includes('_repoRel'));

  check('M：工作区已修改', () => by('a.txt')?.status === 'M' && by('a.txt')?.staged === false || JSON.stringify(by('a.txt')));
  check('M：增删行数正确（+1 −0）', () => by('a.txt')?.additions === 1 && by('a.txt')?.deletions === 0 || JSON.stringify(by('a.txt')));
  check('A：已暂存的新增文件', () => by('staged.txt')?.status === 'A' && by('staged.txt')?.staged === true || JSON.stringify(by('staged.txt')));
  check('D：工作区已删除', () => by('gone.txt')?.status === 'D' || JSON.stringify(by('gone.txt')));
  check('R：重命名被识别，且带上原路径', () => {
    const f = by('renamed.txt');
    return (f && f.status === 'R' && f.oldPath === 'old.txt') || JSON.stringify(f);
  });
  check('??：未跟踪文件', () => by('new.txt')?.status === '??' && by('new.txt')?.untracked === true || JSON.stringify(by('new.txt')));
  check('??：未跟踪目录标记 isDir', () => {
    const f = (st.files || []).find((x) => x.isDir);
    return (f && f.status === '??' && f.untracked === true) || JSON.stringify(st.files.map((x) => x.path));
  });
  check('含空格的目录名正确返回', () => paths().includes('with space/中文 文件.txt') || paths().join(' | '));
  check('含中文的文件名没有被转义成八进制', () => paths().some((p) => p.includes('中文 文件.txt')) || paths().join(' | '));
  check('二进制文件被标记（working 侧）', () => by('bin.dat')?.binary === true || JSON.stringify(by('bin.dat')));
  check('二进制文件不给增删行数', () => by('bin.dat')?.additions === null || JSON.stringify(by('bin.dat')));
  check('未跟踪的二进制文件也被标记', () => by('unbin.dat')?.binary === true || JSON.stringify(by('unbin.dat')));
  check('路径按目录 + 文件名排序', () => {
    const sorted = [...paths()].sort((a, b) => a.localeCompare(b, 'zh'));
    return JSON.stringify(sorted) === JSON.stringify(paths()) || paths().join(' | ');
  });

  console.log('\n=== 2. 项目只是仓库的子目录 ===');
  const subSt = await gitStatus(path.join(REPO_REAL, 'sub'));
  check('子目录被识别为仓库内', () => subSt.isRepo === true || JSON.stringify(subSt).slice(0, 200));
  check('只返回子目录内的变更', () => {
    const ps = (subSt.files || []).map((f) => f.path);
    return (ps.length === 1 && ps[0] === 'keep.txt') || ps.join(' | ');
  });
  check('路径是相对**项目**而非仓库根', () => (subSt.files || []).every((f) => !f.path.startsWith('sub/')));

  /* ---------- P10 采集原语：**必须与 gitStatus 用同一套边界** ----------
   * 仓库此刻是 dirty 的，而且脏在**很多 sub/ 之外**的文件上（a.txt / gone.txt /
   * bin.dat / renamed.txt / new.txt / with space/…）。项目根是 repo/sub，
   * 所以那两棵树、那份 numstat、那份 diff 里只该有 keep.txt —— 多一个都是越界。 */
  {
    const subRoot = path.join(REPO_REAL, 'sub');
    const aTxtPath = path.join(REPO, 'a.txt');
    const keepPath = path.join(subRoot, 'keep.txt');
    const aTxtBefore = fs.readFileSync(aTxtPath);
    const keepBefore = fs.readFileSync(keepPath);
    const probe = path.join(REPO, 'sibling-new.txt');

    const preT = await worktreeTree(subRoot);
    check('P10 原语：项目是仓库子目录时也能建出树', () => preT.ok === true || JSON.stringify(preT).slice(0, 200));

    fs.appendFileSync(keepPath, 'keep3\n'); // 项目内
    fs.appendFileSync(aTxtPath, 'line5\n'); // 仓库根（当前项目之外）
    fs.writeFileSync(probe, 'x\n'); // 仓库根新增（当前项目之外）
    const postT = await worktreeTree(subRoot);
    check('P10 原语：执行后也能建出树', () => postT.ok === true || JSON.stringify(postT).slice(0, 200));

    const ns = await treeNumstat(subRoot, preT.tree, postT.tree);
    const df = await treeDiff(subRoot, preT.tree, postT.tree);
    const nsPaths = [...ns.stats.keys()];
    check('numstat 只含项目内的 keep.txt', () => (nsPaths.length === 1 && nsPaths[0] === 'keep.txt') || JSON.stringify(nsPaths));
    check('numstat 不含仓库其余部分的改动', () => !nsPaths.some((p) => p === 'a.txt' || p.includes('sibling-new')) || JSON.stringify(nsPaths));
    check('diff 的路径是**相对项目**的（不是 sub/keep.txt）', () => !/sub\/keep\.txt/.test(df.text) || df.text.slice(0, 300));
    check('diff 里**只有** keep.txt 一个文件、且没有仓库其余部分', () => {
      const heads = (df.text.match(/^diff --git /gm) || []).length;
      return (heads === 1 && !/a\.txt|sibling-new/.test(df.text)) || df.text.slice(0, 300);
    });
    check('patch 是这一轮的改动（+keep3）', () => /\+keep3/.test(df.text) || df.text.slice(0, 300));

    /* 还原 fixture —— 后面的段落（含 15 的静态守卫用的源码）都还在这份仓库上跑。 */
    fs.writeFileSync(keepPath, keepBefore);
    fs.writeFileSync(aTxtPath, aTxtBefore);
    fs.rmSync(probe, { force: true });
  }

  console.log('\n=== 3. 非 Git 目录 / 没有项目 ===');
  fs.mkdirSync(NONREPO, { recursive: true });
  const plain = await gitStatus(NONREPO);
  check('非 Git 目录：ok:true 且 isRepo:false（不是错误）', () => plain.ok === true && plain.isRepo === false && Array.isArray(plain.files) && plain.files.length === 0 || JSON.stringify(plain));
  const noProj = await gitStatus('');
  check('没有项目时明确回 noProject', () => noProj.ok === true && noProj.isRepo === false && noProj.noProject === true || JSON.stringify(noProj));
  const noProjDiff = await gitDiff('', 'a.txt');
  check('没有项目时 diff 不报服务器错误', () => noProjDiff.ok === false || typeof noProjDiff === 'object');

  console.log('\n=== 4. 路径安全（越权一律拒绝） ===');
  const guard = (p, want) => {
    const r = resolveOpenTarget(REPO_REAL, p);
    return r.ok === false && r.code === want;
  };
  check('空路径 → empty', () => guard('', 'empty'));
  check('../ 逃逸 → escape', () => guard('../a.txt', 'escape'));
  check('嵌套 ../ 逃逸 → escape', () => guard('sub/../../a.txt', 'escape'));
  check('Windows 绝对路径 → absolute', () => guard('C:\\Windows\\win.ini', 'absolute'));
  check('POSIX 绝对路径 → absolute', () => guard('/etc/passwd', 'absolute'));
  check('UNC 路径 → absolute', () => guard('\\\\srv\\share\\x', 'absolute'));
  check('含 NUL 的路径 → illegal', () => guard('a\0b', 'illegal'));
  check('前缀伪装目录（../repo-evil）→ escape', () => guard('../repo-evil/x', 'escape'));

  /* 符号链接 / junction 逃逸。Windows 上建 junction 一般不需要管理员，
   * 但受限环境仍可能失败 —— 那就跳过，别把「环境不让建链接」算成失败。 */
  let linkMade = false;
  try {
    fs.mkdirSync(OUTSIDE, { recursive: true });
    w(path.join(OUTSIDE, 'secret.txt'), 'secret\n');
    fs.symlinkSync(OUTSIDE, path.join(REPO, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');
    linkMade = true;
  } catch (e) {
    note(`符号链接逃逸：本环境无法创建链接（${e.code || e.message}）`);
  }
  if (linkMade) {
    const r = resolveOpenTarget(REPO_REAL, 'escape-link/secret.txt');
    check('符号链接逃逸 → symlink', () => (r.ok === false && r.code === 'symlink') || JSON.stringify(r));
    const d = await gitDiff(REPO_REAL, 'escape-link/secret.txt');
    check('diff 走同一条校验（越权 → 403 语义）', () => d.ok === false && d.code === 'symlink' || JSON.stringify(d));
  }

  console.log('\n=== 5. Diff ===');
  const dA = await gitDiff(REPO_REAL, 'a.txt');
  check('工作区 diff 有内容', () => dA.ok === true && dA.working.includes('+line4') || JSON.stringify(dA).slice(0, 200));
  check('工作区 diff 带 unified 头', () => dA.working.includes('diff --git') && dA.working.includes('@@') || dA.working.slice(0, 200));
  check('没有暂存内容时 staged 为空', () => dA.staged.trim() === '' || dA.staged.slice(0, 120));

  const dS = await gitDiff(REPO_REAL, 'staged.txt');
  check('已暂存文件的 diff 出现在 staged 里', () => dS.staged.includes('+s1') || JSON.stringify(dS).slice(0, 200));
  check('已暂存文件的工作区 diff 为空', () => dS.working.trim() === '' || dS.working.slice(0, 120));

  const dU = await gitDiff(REPO_REAL, 'new.txt');
  check('未跟踪文件也能看到内容', () => dU.untracked === true && dU.working.includes('+n1') || JSON.stringify(dU).slice(0, 200));
  const dD = await gitDiff(REPO_REAL, 'gone.txt');
  check('已删除文件的 diff 显示删除行', () => dD.working.includes('-gone') || JSON.stringify(dD).slice(0, 200));
  const dBin = await gitDiff(REPO_REAL, 'bin.dat');
  check('二进制文件被标记 binary', () => dBin.binary === true || JSON.stringify(dBin).slice(0, 200));
  const dDir = await gitDiff(REPO_REAL, 'newdir');
  check('未跟踪目录给提示而不是展开', () => dDir.isDir === true && Boolean(dDir.notice) || JSON.stringify(dDir).slice(0, 200));
  const dCn = await gitDiff(REPO_REAL, 'with space/中文 文件.txt');
  check('含空格 + 中文的路径能取到 diff', () => dCn.ok === true && dCn.working.includes('+中3') || JSON.stringify(dCn).slice(0, 200));
  check('diff 头里的中文没有被转义', () => dCn.working.includes('中文 文件.txt') || dCn.working.slice(0, 200));
  const dR = await gitDiff(REPO_REAL, 'renamed.txt');
  check('重命名的 diff 同时给出旧路径与新路径', () => /rename from old\.txt/.test(dR.staged) && /rename to renamed\.txt/.test(dR.staged) || dR.staged.slice(0, 300));

  console.log('\n=== 6. 打开文件（只校验并给绝对路径） ===');
  const openOk = resolveOpenTarget(REPO_REAL, 'a.txt');
  check('正常文件返回绝对路径', () => openOk.ok === true && path.isAbsolute(openOk.abs) && openOk.rel === 'a.txt' || JSON.stringify(openOk));
  check('返回的绝对路径确实在项目里', () => openOk.ok === true && openOk.abs.startsWith(REPO_REAL) || openOk.abs);
  check('不存在的文件 → missing', () => {
    const r = resolveOpenTarget(REPO_REAL, 'nope.txt');
    return (r.ok === false && r.code === 'missing') || JSON.stringify(r);
  });
  check('目录 → isdir', () => {
    const r = resolveOpenTarget(REPO_REAL, 'sub');
    return (r.ok === false && r.code === 'isdir') || JSON.stringify(r);
  });

  console.log('\n=== 7. 撤销单个文件 ===');
  const beforeA = fs.readFileSync(path.join(REPO, 'a.txt'), 'utf8');
  const rA = await gitRestore(REPO_REAL, 'a.txt');
  check('工作区 M 可撤销', () => rA.ok === true && rA.action === 'restored' || JSON.stringify(rA));
  check('撤销后内容回到 Git 版本', () => {
    const now = fs.readFileSync(path.join(REPO, 'a.txt'), 'utf8');
    return (now !== beforeA && now === 'line1\nline2\nline3\n') || JSON.stringify(now);
  });
  const stAfterA = await gitStatus(REPO_REAL);
  check('撤销后该文件从列表消失', () => !(stAfterA.files || []).some((f) => f.path === 'a.txt') || (stAfterA.files || []).map((f) => f.path).join(' | '));

  const rD = await gitRestore(REPO_REAL, 'gone.txt');
  check('已删除文件可恢复', () => rD.ok === true && rD.action === 'restored-deleted' || JSON.stringify(rD));
  check('恢复后文件真的回来了', () => fs.existsSync(path.join(REPO, 'gone.txt')));

  fs.rmSync(path.join(REPO, 'deep'), { recursive: true, force: true });
  const rDeep = await gitRestore(REPO_REAL, 'deep/nested/restore.txt');
  check('删除整个父目录后仍可按原路径恢复（与 git restore 一致）', () => rDeep.ok === true && rDeep.action === 'restored-deleted' || JSON.stringify(rDeep));
  check('恢复时父目录链被重建且内容逐字节一致', () => fs.existsSync(path.join(REPO, 'deep', 'nested', 'restore.txt')) && fs.readFileSync(path.join(REPO, 'deep', 'nested', 'restore.txt'), 'utf8') === 'deep original\n');
  const stAfterDeep = await gitStatus(REPO_REAL);
  check('父目录恢复后没有留下额外待撤销状态', () => !(stAfterDeep.files || []).some((f) => f.path === 'deep/nested/restore.txt') || JSON.stringify(stAfterDeep.files && stAfterDeep.files.filter((f) => f.path.startsWith('deep/'))));

  const rU = await gitRestore(REPO_REAL, 'new.txt');
  check('未跟踪文件无确认 → needsConfirm', () => rU.ok === false && rU.needsConfirm === true || JSON.stringify(rU));
  check('拒绝文案明确说「将删除该文件」', () => /尚未被 Git 跟踪。撤销将删除该文件/.test(rU.error || '') || rU.error);
  check('未确认时文件仍然在', () => fs.existsSync(path.join(REPO, 'new.txt')));

  const rU2 = await gitRestore(REPO_REAL, 'new.txt', { deleteUntracked: true });
  check('未跟踪文件带确认 → 删除', () => rU2.ok === true && rU2.action === 'deleted-untracked' || JSON.stringify(rU2));
  check('确认后文件真的没了', () => !fs.existsSync(path.join(REPO, 'new.txt')));

  const rStaged = await gitRestore(REPO_REAL, 'staged.txt');
  check('已暂存的文件拒绝撤销（不擅自改 index）', () => rStaged.ok === false && /暂存区/.test(rStaged.error || '') || JSON.stringify(rStaged));
  const cached = await gitIn(REPO, ['diff', '--cached', '--name-only']);
  check('拒绝后暂存内容原封不动', () => cached.stdout.includes('staged.txt') || cached.stdout);

  const rRen = await gitRestore(REPO_REAL, 'renamed.txt');
  check('重命名拒绝在单文件撤销里处理', () => rRen.ok === false && /重命名/.test(rRen.error || '') || JSON.stringify(rRen));

  const rDir = await gitRestore(REPO_REAL, 'newdir');
  check('未跟踪目录拒绝自动删除', () => rDir.ok === false && /目录/.test(rDir.error || '') || JSON.stringify(rDir));

  const rEsc = await gitRestore(REPO_REAL, '../a.txt');
  check('撤销也走路径校验', () => rEsc.ok === false && rEsc.code === 'escape' || JSON.stringify(rEsc));

  const rAgain = await gitRestore(REPO_REAL, 'a.txt');
  check('没有改动可撤时给出说明而不是报错', () => rAgain.ok === false && /没有待撤销/.test(rAgain.error || '') || JSON.stringify(rAgain));

  console.log('\n=== 8. 只读一次环境变量的边界（子进程） ===');
  if (process.platform === 'win32') {
    const tree = await gitTreeTimeout();
    console.log('  Git 真实子树：' + JSON.stringify(tree));
    check('真实 Git 超时前 inner git → sh → Node → leaf 已按创建身份就绪', () => tree.ready || JSON.stringify(tree));
    check('真实 Git 超时返回有界失败', () => tree.result.ok === false && tree.result.timedOut === true && tree.result.truncated === false && tree.elapsed <= 14500 || JSON.stringify(tree));
    check('真实 Git 超时后标记子树零残留', () => tree.remaining.length === 0 || JSON.stringify(tree.remaining));
  }
  const lifecycle = await probe({}, `
    const cp = (await import('node:child_process')).default;
    const { EventEmitter } = await import('node:events');
    const { PassThrough } = await import('node:stream');
    const { runGit } = await import(${JSON.stringify(LIB_URL)});
    const results = {};
    for (const scenario of ['exited', 'unknown', 'timeout', 'budget', 'treeError', 'exitDuringKill']) {
      let trees = 0, kills = 0, probes = 0, cancelled = 0;
      const child = Object.assign(new EventEmitter(), {
        pid: 123456, exitCode: null, signalCode: null,
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        kill(signal) {
          if (signal === 0) { probes++; return scenario !== 'unknown'; }
          kills++; return false;
        },
        unref() {},
      });
      cp.spawn = command => {
        if (command === 'git') return child;
        trees++;
        const tree = new EventEmitter();
        tree.kill = () => { cancelled++; return false; };
        tree.unref = () => {};
        if (scenario === 'exitDuringKill') process.nextTick(() => {
          child.exitCode = 0;
          child.emit('exit', 0);
          tree.emit('close', 1);
          child.emit('close', 0);
        });
        if (scenario === 'treeError') process.nextTick(() => tree.emit('error', new Error('fixture')));
        return tree;
      };
      (await import('node:module')).syncBuiltinESMExports();
      const started = Date.now();
      const pending = runGit(process.cwd(), [], { timeout: 10, maxBytes: 1 });
      if (scenario === 'exited') { child.exitCode = 0; child.emit('exit', 0); }
      if (scenario === 'budget') child.stdout.write('xx');
      let guard;
      // 产品给 taskkill 8000ms，再用 500ms 收口；guard 只捕获超过此预算的挂起。
      const result = await Promise.race([pending, new Promise(resolve => { guard = setTimeout(() => resolve(null), 10000); })]);
      clearTimeout(guard);
      results[scenario] = { result, elapsed: Date.now() - started, trees, probes, kills, cancelled, closed: child.stdout.destroyed && child.stderr.destroyed && child.stdin.destroyed };
      child.emit('close', 0);
      child.emit('error', new Error('late'));
    }
    return results;
  `);
  console.log('  Git 终止故障注入：' + JSON.stringify(lifecycle));
  for (const [scenario, row] of Object.entries(lifecycle)) {
    const budget = scenario === 'budget';
    const tree = process.platform === 'win32' && !['unknown', 'exited'].includes(scenario);
    const exitedDuringKill = tree && scenario === 'exitDuringKill';
    check('Git 有界终止与原进程复核 ' + scenario, () =>
      row.result?.ok === false && row.result.timedOut === !budget && row.result.truncated === budget &&
      (exitedDuringKill ? row.cancelled === 1 : row.closed) && row.trees === Number(tree) &&
      row.kills === Number(scenario !== 'exited' && !exitedDuringKill) &&
      (!tree || row.probes === 1) || JSON.stringify(row));
    check('Git 终止预算内完成 ' + scenario, () => row.elapsed <= 9510 || JSON.stringify(row));
  }

  const timedOut = await probe({ PI_GUI_GIT_TIMEOUT_MS: '1' }, `return await gitStatus(${JSON.stringify(REPO_REAL)});`);
  check('git 超时被识别并给出可读错误', () => timedOut.ok === false && /超时/.test(timedOut.error || '') || JSON.stringify(timedOut).slice(0, 200));

  const limited = await probe(
    { PI_GUI_GIT_DIFF_MAX_BYTES: '80' },
    `return await gitDiff(${JSON.stringify(REPO_REAL)}, 'with space/中文 文件.txt');`
  );
  check('diff 超过上限时标记 truncated', () => limited.ok === true && limited.truncated === true || JSON.stringify(limited).slice(0, 200));
  check('truncated 时仍带回上限值', () => limited.limit === 80 || JSON.stringify(limited).slice(0, 120));

  const noGit = await probe({ PATH: '', Path: '' }, `return await gitStatus(${JSON.stringify(REPO_REAL)});`);
  check('PATH 里没有 git → 友好报错而不是崩溃', () => noGit.ok === false && noGit.noGit === true && /找不到 git/.test(noGit.error || '') || JSON.stringify(noGit).slice(0, 200));
  const noGitDiff = await probe({ PATH: '', Path: '' }, `return await gitDiff(${JSON.stringify(REPO_REAL)}, 'a.txt');`);
  check('git 未安装时 diff 也是同一套友好报错', () => noGitDiff.ok === false && noGitDiff.noGit === true || JSON.stringify(noGitDiff).slice(0, 200));

  console.log('\n=== 9. HTTP 层：令牌 / Origin / 越权 ===');
  let srv = startServer({ PI_CWD: REPO_REAL });
  if (!(await waitUp())) {
    console.log('!! 服务器没能起来：\n' + srv.out.slice(-2000));
    killServer(srv);
    finish();
    return;
  }

  const noTok = await jsonReq('/api/git/status');
  check('无令牌 → 401', () => noTok.status === 401 || `HTTP ${noTok.status}`);

  const badTok = await jsonReq('/api/git/status', { headers: { 'X-Pi-Gui-Token': 'wrong' } });
  check('错误令牌 → 401', () => badTok.status === 401 || `HTTP ${badTok.status}`);

  const crossOrigin = await jsonReq('/api/git/status', authed({ headers: { 'X-Pi-Gui-Token': TOKEN, Origin: 'https://evil.example' } }));
  check('跨站 Origin → 403', () => crossOrigin.status === 403 || `HTTP ${crossOrigin.status}`);

  const okStatus = await jsonReq('/api/git/status', authed());
  check('带令牌 → 200 且是仓库', () => okStatus.status === 200 && okStatus.body?.isRepo === true || JSON.stringify(okStatus).slice(0, 200));
  check('HTTP 层返回的路径是项目相对的', () => (okStatus.body?.files || []).every((f) => !path.isAbsolute(f.path)));

  const okDiff = await post('/api/git/diff', { path: 'with space/中文 文件.txt' });
  check('POST diff → 200 且有正文', () => okDiff.status === 200 && okDiff.body?.ok === true && okDiff.body.working.includes('+中3') || JSON.stringify(okDiff).slice(0, 200));

  const escDiff = await post('/api/git/diff', { path: '../old.txt' });
  check('diff 越权 → 403', () => escDiff.status === 403 || `HTTP ${escDiff.status}`);
  const absDiff = await post('/api/git/diff', { path: 'C:\\Windows\\win.ini' });
  check('diff 绝对路径 → 403', () => absDiff.status === 403 || `HTTP ${absDiff.status}`);
  const noPath = await post('/api/git/diff', {});
  check('diff 缺 path → 400', () => noPath.status === 400 || `HTTP ${noPath.status}`);
  const badJson = await jsonReq('/api/git/diff', authed({ method: 'POST', body: '{oops' }));
  check('diff 请求体不是 JSON → 400', () => badJson.status === 400 || `HTTP ${badJson.status}`);
  const getDiff = await jsonReq('/api/git/diff', authed());
  check('GET diff → 405', () => getDiff.status === 405 || `HTTP ${getDiff.status}`);
  const unknown = await post('/api/git/nope', { path: 'a.txt' });
  check('未知子接口 → 404', () => unknown.status === 404 || `HTTP ${unknown.status}`);

  const okOpen = await post('/api/git/open', { path: 'sub/keep.txt' });
  check('POST open → 200 且给出绝对路径', () => okOpen.status === 200 && okOpen.body?.ok === true && path.isAbsolute(okOpen.body.abs) || JSON.stringify(okOpen).slice(0, 200));
  const badOpen = await post('/api/git/open', { path: 'C:\\Windows\\win.ini' });
  check('open 绝对路径 → 403', () => badOpen.status === 403 || `HTTP ${badOpen.status}`);
  const missOpen = await post('/api/git/open', { path: 'nope.txt' });
  check('open 不存在的文件 → 200 + ok:false（业务失败不是 HTTP 失败）', () => missOpen.status === 200 && missOpen.body?.ok === false || JSON.stringify(missOpen).slice(0, 200));

  const restoreNoConfirm = await post('/api/git/restore', { path: 'unbin.dat' });
  check('HTTP 撤销未跟踪文件需确认 → 200 + needsConfirm', () => restoreNoConfirm.status === 200 && restoreNoConfirm.body?.needsConfirm === true || JSON.stringify(restoreNoConfirm).slice(0, 200));

  const log = srv.out;
  check('日志里不出现令牌', () => !log.includes(TOKEN) || '令牌被打进了日志');
  check('日志里不出现越权路径的内容', () => !/win\.ini/.test(log) || '日志回显了被拒的路径');

  killServer(srv);
  srv = null;
  await waitDown();

  console.log('\n=== 10. HTTP 层：没有项目时不是错误 ===');
  srv = startServer({ PI_CWD: '' });
  if (await waitUp()) {
    const st2 = await jsonReq('/api/git/status', authed());
    check('没有项目时 status 仍是 200', () => st2.status === 200 || `HTTP ${st2.status}`);
    check('没有项目时 status 明确回 noProject', () => st2.body?.noProject === true || JSON.stringify(st2.body).slice(0, 200));
    const d2 = await post('/api/git/diff', { path: 'a.txt' });
    check('没有项目时 diff 给的是可执行指引（不是报错）', () => {
      const b = d2.body || {};
      return (d2.status === 200 && b.noProject === true && /添加文件夹/.test(b.error || '')) || JSON.stringify(b).slice(0, 200);
    });
  } else {
    note('没有项目时的 HTTP 用例：服务器没能起来');
  }
  killServer(srv);
  srv = null;

  /* ==================================================================
   * v0.4.0 新增：取消暂存 / 撤销全部 / diff 上下文
   *
   * 单独用一个**全新的临时仓库**（REPO2），不接着改上面那个 ——
   * 上面那个经过第 7 段的一通撤销，状态已经不好推理了，
   * 而下面这些用例必须从「已知的初始状态」出发才能断言得准。
   * ================================================================== */

  const REPO2 = path.join(TMP, 'repo2');
  fs.mkdirSync(REPO2, { recursive: true });
  await gitIn(REPO2, ['init', '-q']);
  await gitIn(REPO2, ['config', 'user.email', 'pi-gui-test@example.com']);
  await gitIn(REPO2, ['config', 'user.name', 'Pi GUI Test']);
  await gitIn(REPO2, ['config', 'commit.gpgsign', 'false']);
  await gitIn(REPO2, ['config', 'core.autocrlf', 'false']);

  w(path.join(REPO2, 'mod.txt'), 'v1\n');
  w(path.join(REPO2, 'del.txt'), 'v1\n');
  w(path.join(REPO2, 'ctx.txt'), Array.from({ length: 120 }, (_, i) => 'L' + i).join('\n') + '\n');
  await gitIn(REPO2, ['add', '-A']);
  await gitIn(REPO2, ['commit', '-q', '-m', 'init']);
  const REPO2_REAL = real(REPO2);

  const statusPaths = async (root = REPO2_REAL) =>
    (await gitStatus(root)).files.map((f) => `${f.path}:${f.status}`).sort().join(' ');

  console.log('\n=== 11. 取消暂存（默认绝不碰 index） ===');

  // 已暂存的修改：`M `（index 改了，工作区和 index 一致）
  w(path.join(REPO2, 'mod.txt'), 'v2\n');
  await gitIn(REPO2, ['add', '--', 'mod.txt']);

  const rNoUnstage = await gitRestore(REPO2_REAL, 'mod.txt');
  check('已暂存且未授权 → 拒绝，并明确标出 needsUnstage', () =>
    (rNoUnstage.ok === false && rNoUnstage.needsUnstage === true && /暂存区/.test(rNoUnstage.error || '')) || JSON.stringify(rNoUnstage));
  const cachedBefore = await gitIn(REPO2, ['diff', '--cached', '--name-only']);
  check('拒绝之后暂存内容确实没变（index 没被偷偷改）', () => cachedBefore.stdout.includes('mod.txt') || cachedBefore.stdout);

  const rUnstage = await gitRestore(REPO2_REAL, 'mod.txt', { unstage: true });
  check('授权后 → 先取消暂存，再恢复工作区', () =>
    (rUnstage.ok === true && rUnstage.action === 'unstaged-restored') || JSON.stringify(rUnstage));
  check('mod.txt 已回到 Git 版本', () =>
    fs.readFileSync(path.join(REPO2, 'mod.txt'), 'utf8') === 'v1\n' || fs.readFileSync(path.join(REPO2, 'mod.txt'), 'utf8'));
  const afterUnstage = await statusPaths();
  check('取消暂存 + 恢复之后工作区彻底干净', () => afterUnstage === '' || afterUnstage);

  // 已暂存的删除
  fs.unlinkSync(path.join(REPO2, 'del.txt'));
  await gitIn(REPO2, ['add', '-A']);
  const rDelStaged = await gitRestore(REPO2_REAL, 'del.txt', { unstage: true });
  check('已暂存的删除 → 取消暂存后恢复', () => (rDelStaged.ok === true && rDelStaged.action === 'unstaged-restored-deleted') || JSON.stringify(rDelStaged));
  check('被删的文件真的回来了', () => fs.existsSync(path.join(REPO2, 'del.txt')));

  /* 已暂存的**新增**文件是最危险的一类：取消暂存后它变成未跟踪文件，
   * 「撤销」就等于删掉它。后端必须在动 index **之前**就把这件事问清楚。 */
  w(path.join(REPO2, 'added.txt'), 'brand new\n');
  await gitIn(REPO2, ['add', '--', 'added.txt']);
  const rAdd1 = await gitRestore(REPO2_REAL, 'added.txt', { unstage: true });
  check('已暂存的新增文件：只给 unstage 仍要确认', () =>
    (rAdd1.ok === false && rAdd1.needsConfirm === true && rAdd1.requiresUnstage === true) || JSON.stringify(rAdd1));
  check('文案说清「取消暂存后会变成未跟踪文件」', () => /未跟踪文件/.test(rAdd1.error || '') || rAdd1.error);
  const cachedAfterAdd = await gitIn(REPO2, ['diff', '--cached', '--name-only']);
  check('被拒时 index 一个字都没改（仍是 A，文件也还在）', () =>
    (cachedAfterAdd.stdout.includes('added.txt') && fs.existsSync(path.join(REPO2, 'added.txt'))) || cachedAfterAdd.stdout);

  const rAdd2 = await gitRestore(REPO2_REAL, 'added.txt', { unstage: true, deleteUntracked: true });
  check('两个授权一起给 → 取消暂存并删除', () => (rAdd2.ok === true && rAdd2.action === 'unstaged-deleted-untracked') || JSON.stringify(rAdd2));
  check('文件真的被删掉了', () => !fs.existsSync(path.join(REPO2, 'added.txt')));

  console.log('\n=== 12. 撤销全部：计划 → 授权 → 执行 ===');

  // 造出三类：普通工作区改动、已暂存改动、未跟踪文件
  w(path.join(REPO2, 'mod.txt'), 'v3\n');
  await gitIn(REPO2, ['add', '--', 'mod.txt']);
  w(path.join(REPO2, 'del.txt'), 'v9\n'); // 工作区改动（未暂存）
  w(path.join(REPO2, 'untracked-a.txt'), 'ua\n');
  w(path.join(REPO2, 'untracked-b.txt'), 'ub\n');

  /* 计划模式的断言不写死字符串，而是和「计划之前」的真实状态比 ——
   * 写死的话，将来往这个仓库里多加一个文件就会莫名其妙地红。 */
  const stateBeforePlan = await statusPaths();
  const planRes = await restoreAllGit(REPO2_REAL);
  check('不带 planned → 只回报计划', () => (planRes.ok === false && planRes.needsPlan === true) || JSON.stringify(planRes).slice(0, 300));
  check('计划里区分 plain / staged / untracked', () => {
    const p = planRes.plan || {};
    return (
      (p.plain || []).includes('del.txt') &&
      (p.staged || []).includes('mod.txt') &&
      (p.untracked || []).sort().join(',') === 'untracked-a.txt,untracked-b.txt'
    ) || JSON.stringify(p);
  });
  const stateAfterPlan = await statusPaths();
  check('计划模式一个字都没动（工作区与计划前完全一致）', () =>
    (stateAfterPlan === stateBeforePlan && stateBeforePlan.includes('mod.txt:M')) || `${stateBeforePlan} → ${stateAfterPlan}`);

  const keepUntracked = await restoreAllGit(REPO2_REAL, { planned: true, unstage: true });
  check('给 unstage 不给删 → 已跟踪的恢复、未跟踪的保留', () =>
    (keepUntracked.ok === true && keepUntracked.restored.length === 2 && keepUntracked.kept.length === 2) ||
    JSON.stringify(keepUntracked).slice(0, 300));
  check('未跟踪文件仍在磁盘上', () => fs.existsSync(path.join(REPO2, 'untracked-a.txt')) && fs.existsSync(path.join(REPO2, 'untracked-b.txt')));
  check('已跟踪的两个都回到 Git 版本', () =>
    fs.readFileSync(path.join(REPO2, 'mod.txt'), 'utf8') === 'v1\n' && fs.readFileSync(path.join(REPO2, 'del.txt'), 'utf8') === 'v1\n');
  check('保留项被标成 needsConfirm（还有事没做完）', () => keepUntracked.needsConfirm === true || JSON.stringify(keepUntracked.kept));

  const clearAll = await restoreAllGit(REPO2_REAL, { planned: true, unstage: true, deleteUntracked: true });
  check('两个授权都给 → 全部清掉', () => (clearAll.ok === true && clearAll.restored.length === 2 && clearAll.kept.length === 0) || JSON.stringify(clearAll).slice(0, 300));
  const clearedState = await statusPaths();
  check('撤销全部之后 status 里一个文件都不剩', () => clearedState === '' || clearedState);

  /* 重命名 / 复制即使给全授权也不该被自动撤销 —— 只恢复一条腿会让文件
   * 处于「新名字不在、旧名字也在」的半吊子状态。 */
  await gitIn(REPO2, ['mv', 'mod.txt', 'mod-renamed.txt']);
  const renPlan = await restoreAllGit(REPO2_REAL);
  check('重命名归入 skipped 而不是 staged/plain', () => {
    const p = renPlan.plan || {};
    return ((p.skipped || []).some((x) => /mod-renamed/.test(x.path)) && !(p.staged || []).includes('mod-renamed.txt')) || JSON.stringify(p);
  });
  const renExec = await restoreAllGit(REPO2_REAL, { planned: true, unstage: true, deleteUntracked: true });
  check('执行阶段也确实跳过了重命名', () =>
    (renExec.restored.length === 0 && renExec.skipped.some((x) => /mod-renamed/.test(x.path))) || JSON.stringify(renExec).slice(0, 300));
  await gitIn(REPO2, ['restore', '--staged', '--', 'mod.txt', 'mod-renamed.txt']);
  fs.unlinkSync(path.join(REPO2, 'mod-renamed.txt'));
  await gitIn(REPO2, ['checkout', '--', 'mod.txt']);

  // 干净的仓库：不该弹计划，直接说「没什么可撤的」
  const cleanAll = await restoreAllGit(REPO2_REAL);
  check('工作区干净时不要求计划，直接回 total:0', () => (cleanAll.ok === true && cleanAll.total === 0) || JSON.stringify(cleanAll).slice(0, 200));

  const capRes = await probe({ PI_GUI_GIT_RESTORE_ALL_MAX: '1' }, `return await restoreAllGit(${JSON.stringify(REPO2_REAL)});`);
  check('空仓库下上限不误伤（total:0 直接返回）', () => (capRes.ok === true && capRes.total === 0) || JSON.stringify(capRes).slice(0, 200));

  w(path.join(REPO2, 'cap1.txt'), '1\n');
  w(path.join(REPO2, 'cap2.txt'), '2\n');
  const capped = await probe({ PI_GUI_GIT_RESTORE_ALL_MAX: '1' }, `return await restoreAllGit(${JSON.stringify(REPO2_REAL)});`);
  check('超过上限时整体拒绝，不做「尽力而为」', () =>
    (capped.ok === false && /过多/.test(capped.error || '') && capped.limit === 1) || JSON.stringify(capped).slice(0, 300));
  check('超限拒绝时一个文件都没删', () => fs.existsSync(path.join(REPO2, 'cap1.txt')) && fs.existsSync(path.join(REPO2, 'cap2.txt')));
  fs.unlinkSync(path.join(REPO2, 'cap1.txt'));
  fs.unlinkSync(path.join(REPO2, 'cap2.txt'));

  const nonRepoAll = await restoreAllGit(NONREPO);
  check('撤销全部在非仓库上也是「不是错误」', () => (nonRepoAll.ok === false && nonRepoAll.isRepo === false) || JSON.stringify(nonRepoAll));
  const noProjectAll = await restoreAllGit('');
  check('撤销全部没有项目时给出指引', () => (noProjectAll.noProject === true && /添加文件夹/.test(noProjectAll.error || '')) || JSON.stringify(noProjectAll));

  console.log('\n=== 13. Diff 上下文（默认不动用户的 diff.context） ===');

  {
    const lines = Array.from({ length: 120 }, (_, i) => 'L' + i);
    lines[60] = 'CHANGED';
    w(path.join(REPO2, 'ctx.txt'), lines.join('\n') + '\n');
  }

  /* 上下文行的判定：hunk 里以单个空格开头的行。 */
  const ctxLines = (d) => String(d.working || '').split('\n').filter((l) => l.startsWith(' ')).length;

  const dDefault = await gitDiff(REPO2_REAL, 'ctx.txt');
  check('默认不传 -U（回显 context 为 null）', () => dDefault.context === null || JSON.stringify(dDefault.context));
  check('默认上下文是 3 行（前后各 3 = 6 行）', () => ctxLines(dDefault) === 6 || ctxLines(dDefault));

  const d20 = await gitDiff(REPO2_REAL, 'ctx.txt', { context: 20 });
  check('context=20 → 上下文 40 行', () => ctxLines(d20) === 40 || ctxLines(d20));
  check('context=20 被回显', () => d20.context === 20 || JSON.stringify(d20.context));

  const dAll = await gitDiff(REPO2_REAL, 'ctx.txt', { context: 'all' });
  check("context='all' → 展开整个文件（119 行上下文）", () => ctxLines(dAll) === 119 || ctxLines(dAll));
  check("context='all' 被回显成字符串 'all'", () => dAll.context === 'all' || JSON.stringify(dAll.context));
  check('上下文变多时新增/删除行数不变', () => {
    const add = (d) => String(d.working).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
    return (add(dDefault) === 1 && add(d20) === 1 && add(dAll) === 1) || `${add(dDefault)}/${add(d20)}/${add(dAll)}`;
  });

  const dBad = await gitDiff(REPO2_REAL, 'ctx.txt', { context: 'not-a-number' });
  check('非法 context 被忽略，退回默认（不是 NaN 泄漏出来）', () =>
    (dBad.context === null ? true : `context=${JSON.stringify(dBad.context)}`));
  check('非法 context 的实际上下文行数与默认一致', () => ctxLines(dBad) === ctxLines(dDefault) || ctxLines(dBad));

  const dBig = await gitDiff(REPO2_REAL, 'ctx.txt', { context: 99999 });
  check('超大 context 被钳到 200（文件只有 119 行可用）', () => ctxLines(dBig) === 119 || ctxLines(dBig));

  const dZero = await gitDiff(REPO2_REAL, 'ctx.txt', { context: 0 });
  check('context=0 也是合法值（只要改动的行）', () => ctxLines(dZero) === 0 || ctxLines(dZero));

  console.log('\n=== 14. HTTP 层：restore-all 与 context 透传 ===');

  // 重新造点脏数据，走完整的 HTTP 往返
  w(path.join(REPO2, 'mod.txt'), 'v4\n');
  w(path.join(REPO2, 'http-new.txt'), 'hn\n');

  await waitDown();
  srv = startServer({ PI_CWD: REPO2_REAL });
  if (await waitUp()) {
    const planHttp = await post('/api/git/restore-all', {});
    check('restore-all 不需要 path，也不报 400', () => planHttp.status === 200 || `HTTP ${planHttp.status}`);
    check('restore-all 默认是干跑（needsPlan）', () => planHttp.body?.needsPlan === true || JSON.stringify(planHttp.body).slice(0, 300));
    check('干跑后文件都还在', () => fs.existsSync(path.join(REPO2, 'http-new.txt')));

    const ctxHttp = await post('/api/git/diff', { path: 'ctx.txt', context: 20 });
    check('HTTP 透传 context=20', () => (ctxHttp.status === 200 && ctxHttp.body?.context === 20) || JSON.stringify(ctxHttp.body).slice(0, 200));
    check('HTTP 的 context=20 真的多给了上下文', () => ctxLines(ctxHttp.body) === 40 || ctxLines(ctxHttp.body));

    const allHttp = await post('/api/git/diff', { path: 'ctx.txt', context: 'all' });
    check("HTTP 透传 context='all'", () => (allHttp.status === 200 && allHttp.body?.context === 'all') || JSON.stringify(allHttp.body).slice(0, 200));

    const execHttp = await post('/api/git/restore-all', { planned: true, deleteUntracked: true });
    check('planned + 授权 → 真的执行了', () => (execHttp.status === 200 && execHttp.body?.ok === true && execHttp.body.restored.length >= 2) || JSON.stringify(execHttp.body).slice(0, 300));
    check('执行后未跟踪文件被删掉', () => !fs.existsSync(path.join(REPO2, 'http-new.txt')));
    check('执行后 mod.txt 回到 Git 版本', () => fs.readFileSync(path.join(REPO2, 'mod.txt'), 'utf8') === 'v1\n');

    const stagedHttp = await post('/api/git/restore-all', { planned: true });
    check('planned 但不给 unstage → 不碰 index（此处已无暂存内容，故为 total:0 或 kept）', () => {
      const b = stagedHttp.body || {};
      return b.ok === true || JSON.stringify(b).slice(0, 200);
    });

    const restoreHttp = await post('/api/git/restore', { path: 'mod.txt', unstage: true });
    check('单文件 restore 也接受 unstage 参数', () => (restoreHttp.status === 200 && restoreHttp.body?.ok === false) || JSON.stringify(restoreHttp.body).slice(0, 200));
  } else {
    note('restore-all 的 HTTP 用例：服务器没能起来');
  }
  killServer(srv);
  srv = null;

  /* ==================================================================
   * 15. 静态守卫：写操作路径不许出现危险命令
   *
   * 这一段不跑 git，只扫 lib/git.js 的源码。
   * 存在的理由：v0.4.0 给写路径加了「取消暂存」（会动 index），
   * 而这一层一旦有人顺手用上 `git reset --hard` / `git clean -fd` /
   * `shell: true`，前面所有「只撤销该撤销的」的设计就全部作废 ——
   * 而且这种改动在功能测试里**看不出来**（它「能用」，只是会毁掉未提交的工作）。
   * 所以用几条结构性断言把它钉住。
   * ================================================================== */

  console.log('\n=== 15. 静态守卫：写操作路径不许出现危险命令 ===');

  const gitSrc = fs.readFileSync(path.join(ROOT, 'lib', 'git.js'), 'utf8');
  /* 先剥注释。文件里**故意**写着「不用 reset --hard / clean -fd」这类说明，
   * 不剥的话这些说明文字会把断言判失败 —— 同一个坑在 preload 那边踩过一次。 */
  const gitCode = gitSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

  check('不开 shell（参数只经数组传递）', () => !/shell:\s*true/.test(gitCode) || '出现了 shell: true');
  check('spawn 显式写出 shell: false', () => /shell:\s*false/.test(gitCode) || '没有显式关掉 shell');
  check('没有 reset --hard', () => !/reset[^\n]*--hard/.test(gitCode) || '出现了 reset --hard');
  check('没有 clean -f / -fd', () => !/clean[^\n]*-[a-zA-Z]*f/.test(gitCode) || '出现了 git clean -f');
  check('没有 checkout 整个工作区（checkout -- .）', () => !/checkout[^\n]*--\s*\./.test(gitCode) || '出现了整工作区 checkout');
  check('不做 commit / push / pull / branch / merge / rebase', () =>
    !/['"](commit|push|pull|branch|merge|rebase|stash)['"]/.test(gitCode) || '出现了超出职责的写操作');
  check('git 参数里没有模板字符串拼接', () => !/gitArgs\(`/.test(gitCode) && !/`\s*git\s/.test(gitCode) || 'git 参数是拼出来的');
  /* P10 起本模块会建一个**临时 index** 把工作区写成 tree（历史变更证据的采集原语）。
   * 于是这条守卫从「完全不写盘」收窄成它本来要护的那个不变量：
   * **只在系统临时目录里创建 / 删除，绝不往项目里写一个字、也绝不碰真实 .git/index。**
   * 判据仍是静态正则 —— 所以拆成三条，任何一条都能单独红。 */
  check('不往项目里写内容（写入类 API 一律不用）', () =>
    !/writeFileSync|appendFileSync|createWriteStream|mkdirSync|rmdirSync/.test(gitCode) || '出现了文件写入');
  check('临时目录只建在 os.tmpdir() 下', () => {
    const calls = gitCode.match(/mkdtempSync\([^)]*\)/g) || [];
    return (calls.length > 0 && calls.every((c) => /os\.tmpdir\(\)/.test(c))) || `mkdtempSync 的落点不是 os.tmpdir()：${calls.join(' | ')}`;
  });
  check('删除只作用于临时目录（rmSync 不拿项目路径去删）', () => {
    const calls = gitCode.match(/rmSync\([^)]*/g) || [];
    return calls.every((c) => !/projectRoot|projectReal/.test(c)) || `rmSync 作用在项目路径上：${calls.join(' | ')}`;
  });
  check('临时 index 走 GIT_INDEX_FILE（不碰用户真实的 .git/index）', () =>
    /GIT_INDEX_FILE/.test(gitCode) || '没有用 GIT_INDEX_FILE 隔离');
  check('applyRestore 用项目根解析路径，不信任 entry 里的字符串', () =>
    /path\.resolve\(projectReal,\s*entry\.path\)/.test(gitCode) || '路径没有用项目根解析');
  check('单文件撤销仍走 resolveProjectPath 校验', () =>
    /export async function gitRestore\([\s\S]*?resolveProjectPath\(projectRoot,\s*relPath\)/.test(gitCode) ||
    'gitRestore 没有做路径校验');

  finish();

  function finish() {
    /* 临时目录一定要收掉。删不掉（Windows 上偶发占用）也不该让测试失败。 */
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch {
      /* noop */
    }
    console.log('');
    if (skip) console.log(`${skip} 项跳过`);
    console.log(`${pass}/${pass + fail} 通过`);
    process.exitCode = fail ? 1 : 0;
    setTimeout(() => process.exit(process.exitCode), 300);
  }
})().catch((e) => {
  console.error('失败：' + (e && e.stack ? e.stack : e));
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* noop */
  }
  process.exit(1);
});
