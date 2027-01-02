/* pi 子进程桥接。
 *
 * 职责：spawn `pi --mode rpc`、解析它的 stdout JSONL、把命令写进 stdin、
 * 崩溃后自动重启、收尾时关掉。
 *
 * 协议要点（摘自 pi 官方 docs/rpc.md）：
 *   - 严格 JSONL：记录分隔符只有 LF。官方明确警告不能用 Node 的 readline，
 *     因为它还会在 U+2028 / U+2029 处切分，而这两个字符在 JSON 字符串里是合法的。
 *   - 命令：每行一个 JSON 对象写进 stdin
 *   - 事件：每行一个 JSON 对象从 stdout 出来
 *
 * 三件事很容易在重构时改坏，这里逐条钉住：
 *   1. **只按 LF 切分**，不用 readline，不碰 U+2028 / U+2029。
 *   2. 主聊天与 `--version` 共用 `server/pi-launch.js` 的 launcher。
 *      异步准备前后核对安装身份，失效时终止本次启动。
 *   3. **令牌不能进 pi 的环境**（见 spawnPi 的说明）。
 *
 * 除了 fire-and-forget 的 send()，这里还提供 request()：把命令发出去并等它那条
 * 应答。pi 的应答信封是 `{ id, type:"response", command, success, data }` ——
 * **id 会原样回显**，所以按 id 配对是可靠的。需要它的场景是后端自己要读 pi 的
 * 权威状态（例如 server/skills.js 用 `get_commands` 拿「pi 实际加载了哪些 skill」）。
 * request() 的数字 ID 应答只供后端消费，不广播给 Renderer。
 */
import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { formatLaunch } from './pi-launch.js';
import { scrubInternalEnv } from './child-env.js';

/* ⚠️ 这一层刻意**只**依赖 node 内建 + pi-launch（有架构守卫测试钉着）：
 * rpc-bridge 不该认识业务模块。所以下面那个「收整棵进程树」的原语是**注入**的
 * —— 生产由组合根 server.js 传进 `agents/cli.js` 里验证过的 `killTree`
 * （Windows 走 `taskkill /pid <pid> /T /F`，POSIX 走进程组），测试传替身。
 * 这里不 import 它，也不另写一套未经 Windows 验证的 kill 逻辑。 */

/** 崩溃后自动重启的延迟。 */
const RESTART_DELAY_MS = 1200;

/** pauseForMaintenance 等进程退出的上限。**超时 = 失败**，不是「当它停了」。 */
const PAUSE_TIMEOUT_MS = 10000;

/** request() 的默认超时。pi 冷启动约 20 秒，但 request() 只在 pi 已经起来之后才用，
 *  所以这里给 10 秒足够；超时返回 null 而不是抛错，让调用方自己降级。 */
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

/** 等 Pi 权威 abort 应答的上限。
 *
 *  官方语义（docs/rpc-commands.md → abort）：`abort` 是「中止当前操作**并等会话
 *  变成空闲之后**才应答」（实现见 `core/agent-session.ts` 的 `abort()`：先
 *  `agent.abort()`，再 `await waitForIdle()`）。所以它比普通命令慢是正常的，
 *  这里给的时间也比 request() 的默认值宽。
 *
 *  ⚠️ **超时不是「停止完成」** —— 只是把 stop_unconfirmed 报给调用方；
 *  barrier 继续挂着，见下面「停止屏障」一段。 */
const STOP_TIMEOUT_MS = 30000;

/** clear_queue 与「settled 后回读 get_state」这类**辅助**步骤的上限。
 *  它们失败只影响降级路径，不该把停止本身拖住。 */
const STOP_ASSIST_TIMEOUT_MS = 5000;

// Separate budget for backend exit, not a shorter interactive Stop.
const SHUTDOWN_WAIT_MS = 2000, SHUTDOWN_QUEUE_MS = 350;
const SHUTDOWN_TREE_MS = 5500; // Includes killTree's five-second group check.

/** HTTP 层报告 stop_unconfirmed 的宽限：比 abort 应答的上限多留一点，
 *  让 RPC 层先给出明确原因（明确失败 / 超时），而不是两边同时到点。
 *  这段等待**只影响报告**，不影响屏障。 */
const STOP_REPORT_GRACE_MS = 5000;

/**
 * @param runtime       共享运行态（要 cwd）。只读，不改。
 * @param publish       事件出口（SSE 总线的 publish）。
 * @param piBin         pi 可执行文件（默认 'pi'，可用 PI_BIN 覆盖）。
 * @param launch        由主聊天或独立会话提供 bin / identityKey / launcher。
 *                      只有未注入 launch 的调用方才使用 piBin。
 * @param isWin         是否 Windows。显式传入而不是自己判断平台 —— 便于单测。
 * @param env           环境变量来源，默认 process.env。单测可以注入。
 * @param projectLaunch 项目配置贡献的启动参数（可选）。**刻意只认两个方法**，
 *                      为的是把「有副作用」和「纯读」分开：
 *                        - prepareLaunch() 允许写磁盘（同步项目指令文件），
 *                          每次 spawn 前调用一次；
 *                        - launchArgs() 必须是纯读，getState / 启动日志会反复调用。
 *                      两者都返回 { args: string[], warnings: string[] }。
 *                      默认 null —— 不传时行为与没有项目配置时完全一致。
 *
 *                      注意本模块**不**知道项目配置里有什么。哪些参数能安全地
 *                      当启动参数传（以及为什么模型不能）是 project-config 的判断，
 *                      见那里的 launchArgs 说明。
 */
export function createRpcBridge({
  runtime,
  publish,
  piBin,
  launch = null,
  hasRuntimeDependencies = () => true,
  isWin,
  env = process.env,
  // Re-evaluate at launch: ordinary registration may change while this bridge lives.
  allowSessionRestore = () => true,
  approveProject = null,
  projectLaunch = null,
  browserLaunch = null,
  processLaunch = null,
  sessionChangeLaunch = null,
  toolLaunch = null,
  planLaunch = null,
  editLaunch = null,
  htmlLaunch = null,
  subagentLaunch = null,
  compat = null,
  captureProviderLaunch = null,
  providerSessionChanged = null,
  observeReadySession = null,
  spawnProcess = spawn,
  /* 进程树终止原语（**注入**，见文件头的说明）。Windows 上 `child.kill()`
   * 只杀得掉外层 cmd/npm 包装，pi 本体（以及它拉起的 shell 工具）会活下来，
   * 所以生产必须由 server.js 注入 `agents/cli.js` 的 `killTree`。
   * 没注入时退回直接 kill（等于旧行为，不会更糟）。 */
  killProcessTree = null,
  /* pauseForMaintenance 的等待上限（测试注入短值）。 */
  pauseTimeoutMs = PAUSE_TIMEOUT_MS,
  restartDelayMs = RESTART_DELAY_MS,
  autoRestart = true,
  maxOutputLineBytes = 96 * 1024 * 1024,
  /* 等 Pi abort 应答的上限（测试注入短值）。见文件里「停止屏障」一段。 */
  stopTimeoutMs = STOP_TIMEOUT_MS,
  /* 结构化日志观察者（可选）。只接收稳定事件代码与白名单字段；
   * 任何异常都被吞掉，绝不改变 bridge 行为。 */
  logEvent = null,
}) {
  const diagLog = typeof logEvent === 'function' ? logEvent : () => {};
  const safeLog = (event, details = {}) => { try { diagLog(event, details); } catch { /* observation only */ } };
  const operationOf = (cmd) => (cmd && typeof cmd.type === 'string' ? cmd.type : 'unknown');
  // 每次启动重新解析，异步准备可能跨过一次安装替换。
  function captureLaunch() {
    if (!launch) return { bin: piBin };
    try {
      const bin = launch.identity ? launch.identity()?.bin : launch.bin;
      const key = launch.identityKey();
      if (bin && key) return { bin, key };
    } catch {
      // 统一走启动失败路径，避免在诊断中暴露本机路径。
    }
    return null;
  }
  const binLabelOf = (value) => {
    try {
      return basename(value) || value;
    } catch {
      return value;
    }
  };
  let restartSession = null;
  let preparedArgs = null;
  /* 兼容层（P4，可选注入）。
   *
   * 它只**观察**，不参与任何判断 —— 桥接的行为一行都不因它改变。
   * 三处喂证据：bridge_status（生命周期）、stdout 上来的每一条消息
   * （信封 / 能力 / 未知事件）、以及解析失败的那一行。
   * 全部包在 try 里：兼容层自己出问题绝不能影响 pi 的正常工作。 */
  function observeCompat(fn) {
    if (!compat) return;
    try {
      fn(compat);
    } catch {
      /* 观察失败就当没看见 —— 它只是个旁路 */
    }
  }

  /* 所有往外发的事件都从这里过一遍。
   * 这样不必在十来个 publish 调用点各加一行（那种改法以后新加一处就会漏）。 */
  const rawPublish = publish;
  publish = (evt) => {
    if (evt && evt.type === 'bridge_status') {
      const cwd = evt.cwd ?? runtime.getCurrentCwd() ?? '';
      snapshot = { state: evt.state, bridgeInstance, bridgeRun: evt.bridgeRun ?? bridgeRun,
        bridgeRevision: ++bridgeRevision, cwd, hasProject: Boolean(cwd),
        error: evt.error || '', hint: evt.hint || '',
        maintenance: maintenanceState() };
      evt = { ...evt, ...snapshot, pid: pi?.pid ?? null, piRunning: Boolean(pi) };
      observeCompat((c) => c.observeBridge(evt));
    }
    rawPublish(evt);
  };

  let pi = null;
  /* The last child that actually existed, and whether its whole tree was ever
   * confirmed gone. A wrapper exit alone must not become a cleanup receipt. */
  let lastTree = null;
  const confirmedTrees = new WeakSet();
  /* Stdio close is a separate fact from exit: a retry may only report a
   * confirmed cleanup after the child actually closed. */
  const closedChildren = new WeakSet();
  let restartTimer = null;
  let restartRequested = false;
  let retiringChild = null;
  let bridgeRun = 0;
  let bridgeRevision = 0;
  const bridgeInstance = randomUUID();
  let snapshot = { state: runtime.getCurrentCwd() ? 'starting' : 'no-project',
    bridgeInstance, bridgeRun: 0, bridgeRevision: 0, cwd: runtime.getCurrentCwd() || '',
    hasProject: Boolean(runtime.getCurrentCwd()), error: '', hint: '', maintenance: null };
  let crashStreak = 0;

  /* ---------- 维护暂停（Pi 自更新用） ----------
   *
   * 「更新 Pi」要替换正在运行的 runtime 文件，所以必须先把 bridge 停下来，
   * 而且**停下来的这段时间不能被自动重启逻辑拉起来**。不能借用
   * `runtime.shuttingDown` —— 那个语义是「Pi GUI 正在退出」，而这里是
   * 短时维护，进程还活着、还要 resume。
   *
   * `maintenance` 非 null 时：
   *   - start() 直接返回（不会拉起新 child）
   *   - send() 抛「维护中」、request() 直接回 null（不再接受新命令）
   *   - restart() 变成空操作（用户点重启不该插进维护流程）
   *   - child exit **不进** 自动重启分支，也不动 crashStreak（维护不是崩溃）
   * resume 之后一切回到原样，start() 只被调用一次。 */
  let maintenance = null; // { reason, at } | null
  /* kill 是异步的：resume 可能早于 exit 回调到达。这时标记一下，
   * 由 onStopped 的维护分支负责真正启动 —— 保证「只启动一次」。 */
  let resumeRequested = false;

  /* 挂起的请求：id → { resolve, timer }。
   *
   * id 由本模块自己发号（从 1 递增），与前端发命令用的 id 空间**不重叠**
   * 是不必要的 —— pi 只是原样回显，本模块只认自己发出去的那些 id。
   * 真正需要防的是「同一时刻有多条 request 在等」，所以用 Map 而不是单变量。 */
  const pending = new Map();
  const updateApprovals = new Map();
  const updateCommands = new Map();
  // Private write replies may arrive after the caller's deadline. Keep only
  // their identity and command, never the request, callback or payload.
  const privateWrites = new Map();
  const sessionMutation = type => ['new_session', 'switch_session', 'fork', 'clone'].includes(type);
  // Turns, compaction, approvals and Stop have their own Registry identities.
  const otherWrites = new Set([
    'set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'set_session_name',
    'set_steering_mode', 'set_follow_up_mode', 'set_auto_compaction', 'set_auto_retry',
    'bash', 'export_html', 'navigate_tree',
  ]);
  // Request `command` is payload for bash (and may be an extra caller field).
  // Only request.type and response.command name the RPC operation.
  const updateKey = (id, command) => JSON.stringify([typeof id, id ?? null, command]);
  let nextRequestId = 1;
  function trackCommand(cmd, publicMutation = false, publicId = undefined) {
    const key = updateKey(cmd.id, cmd.type), previous = updateCommands.get(key);
    // Reusing a public id can leave several writes under one wire key. Keep
    // their identities in place of the aggregate count, without retaining cmd.
    if (otherWrites.has(cmd.type)) {
      const entry = previous || { command: cmd.type, writes: new Set() };
      const write = {};
      entry.writes.add(write);
      updateCommands.set(key, entry);
      return { key, entry, write };
    }
    const entry = { command: cmd.type, count: (previous?.count || 0) + 1, publicMutation, publicId, uncertain: false };
    updateCommands.set(key, entry);
    return { key, entry };
  }
  function untrackCommand(ticket) {
    if (!ticket || updateCommands.get(ticket.key) !== ticket.entry) return;
    const { writes } = ticket.entry;
    if (writes) {
      // A failed write has its own ticket. A Pi reply only echoes the key.
      writes.delete(ticket.write ?? writes.values().next().value);
      if (writes.size) return;
      updateCommands.delete(ticket.key);
    } else if (ticket.entry.count > 1) ticket.entry.count--;
    else updateCommands.delete(ticket.key);
  }
  function restartWrites() {
    const writes = [...privateWrites.values()];
    // Session changes already use the mutation ledger, including after a timeout.
    for (const entry of updateCommands.values()) {
      if (sessionMutation(entry.command)) writes.push(entry);
      else if (entry.writes) {
        for (const write of entry.writes) writes.push(write);
      }
    }
    return writes;
  }
  // A timeout or partial write is result-unknown, not proof that Pi kept the
  // native session. Keep the mutation visible but never call it still pending.
  function markUnknown(ticket) {
    if (ticket && updateCommands.get(ticket.key) === ticket.entry) (ticket.write || ticket.entry).uncertain = true;
  }
  function commandResponse(msg) {
    if (typeof msg.success !== 'boolean') return null;
    if (msg.command && privateWrites.get(msg.id)?.command === msg.command) privateWrites.delete(msg.id);
    const key = updateKey(msg.id, msg.command), entry = updateCommands.get(key);
    if (!entry) return null;
    untrackCommand({ key, entry });
    if (sessionMutation(entry.command) && msg.success) {
      providerSessionEpoch++;
      providerSessionChanged?.();
    }
    return entry;
  }
  // Node rejects write-after-end before queuing bytes. Other stream/pipe errors
  // may follow a partial write; they are unknown execution, not proof of no send.
  const unqueuedWrite = error => error?.code === 'ERR_STREAM_WRITE_AFTER_END';
  const notSent = () => ({ __error: 'Pi 命令未发送。', __code: 'pi_command_not_sent' });

  /** 结束所有挂起请求（超时/退出/重启时用）。reason 只用于内部排查，不外发。 */
  function settleAllPending(value) {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve(value);
    }
    pending.clear();
    privateWrites.clear();
    clearApprovals();
    updateCommands.clear();
  }

  function clearApprovals() {
    for (const approval of updateApprovals.values()) if (approval.timer) clearTimeout(approval.timer);
    updateApprovals.clear();
  }

  function expireApproval(id, approval, run = bridgeRun) {
    if (updateApprovals.get(id) !== approval) return false;
    updateApprovals.delete(id);
    if (approval.timer) clearTimeout(approval.timer);
    if (approval.deadline !== null) publish({ type: 'extension_ui_expired', id,
      approvalDeadline: approval.deadline, bridgeRun: run });
    return true;
  }

  /** 项目配置贡献的参数。纯读，失败不抛（拿不到就当没有）。 */
  function projectArgs() {
    if (!projectLaunch || typeof projectLaunch.launchArgs !== 'function') return [];
    try {
      const r = projectLaunch.launchArgs();
      return (r && r.args) || [];
    } catch {
      return [];
    }
  }

  /** pi 的启动参数。extra 用来复用「spawn 前刚算好的那份」，避免算两次。 */
  function buildArgs(extra = null) {
    const args = ['--mode', 'rpc'];
    if (approveProject?.(runtime.getCurrentCwd()) === true) args.push('--approve');
    // A live bridge may become a registered ordinary project before its next launch.
    // An unavailable policy stays fresh; it cannot claim a historical writer.
    let restore = false;
    try { restore = allowSessionRestore() === true; } catch { /* fail closed to a fresh compatibility session */ }
    if (restore && restartSession?.cwd === runtime.getCurrentCwd()) args.push('--session', restartSession.path);
    else if (restore && env.PI_NO_CONTINUE !== '1') args.push('--continue');
    if (env.PI_PROVIDER) args.push('--provider', env.PI_PROVIDER);
    if (env.PI_MODEL) args.push('--model', env.PI_MODEL);
    if (env.PI_THINKING) args.push('--thinking', env.PI_THINKING);
    if (env.PI_NO_SESSION === '1') args.push('--no-session');
    // 项目配置的参数排在环境变量之后。两者不会互相覆盖：project-config 对
    // 已被环境变量钉住的开关不会再给值（优先级：环境变量 > 项目配置）。
    const tail = extra || projectArgs();
    if (tail.length) args.push(...tail);
    return args;
  }

  /* 拉起 pi 子进程。 */
  // Only an owned native POSIX launch gets a fresh group. Runtime uses its
  // guardian; Windows desktop retains its identity-checked parent teardown.
  const classicTree = !isWin && spawnProcess === spawn && typeof killProcessTree === 'function';
  let providerLaunch = null;
  let providerSessionEpoch = 0;
  function spawnPi(target, args, browser = null, witness = null) {
    /* 把访问令牌从 pi 的环境里摘掉。
     *
     * pi 自带 bash 工具，环境变量对它（以及它跑的任何命令）都是可读的。
     * 令牌一旦被读进工具输出，就会随对话内容一起进模型上下文 —— 属于
     * 没必要存在的暴露面。pi 本身也不需要这个变量。 */
    const childEnv = scrubInternalEnv(env);
    if (browser) Object.assign(childEnv, browser.env);

    const opts = {
      cwd: runtime.getCurrentCwd(),
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(classicTree ? { detached: true } : {}),
      windowsHide: true,
    };

    const spec = launch ? launch.launcher(args) : formatLaunch(target.bin, args, isWin);
    if (!spec?.command || !Array.isArray(spec.spawnArgs) || (launch && launch.identityKey() !== target.key)) {
      throw Error('pi_entry_unproven');
    }
    providerLaunch = witness ? { bridgeRun, witness } : null;
    return spawnProcess(spec.command, spec.spawnArgs, { ...opts, shell: spec.shell });
  }

  let starting = false;
  let launchGeneration = 0;
  let subagentLaunchRevision = 0;
  let subagentLaunchDisposal = null;
  function invalidateSubagentLaunch() {
    subagentLaunchRevision++;
    // Revocation must never prevent the original process/Stop teardown. The
    // launch owner retains any unconfirmed cleanup; this is not its success ACK.
    try {
      const result = subagentLaunch?.invalidate?.();
      if (result?.then) result.catch(() => safeLog('bridge.subagent_revoke_failed', { bridgeRun }));
    } catch { safeLog('bridge.subagent_revoke_failed', { bridgeRun }); }
  }
  function notifySubagentLaunch(method) {
    try {
      const result = subagentLaunch?.[method]?.();
      if (result?.then) result.catch(() => safeLog(`bridge.subagent_${method}_failed`, { bridgeRun }));
      return result;
    } catch {
      safeLog(`bridge.subagent_${method}_failed`, { bridgeRun });
      return method === 'sessionChanged' ? false : null;
    }
  }
  function disposeSubagentLaunch() {
    if (subagentLaunchDisposal) return subagentLaunchDisposal;
    try { subagentLaunchDisposal = Promise.resolve(subagentLaunch?.dispose?.()).then(() => undefined); }
    catch (error) { subagentLaunchDisposal = Promise.reject(error); }
    // Legacy callers may ignore stop()'s result. Observe the failure without
    // converting it into confirmed cleanup for Runtime's awaiting caller.
    const pending = subagentLaunchDisposal;
    pending.catch(() => {
      if (subagentLaunchDisposal === pending) subagentLaunchDisposal = null;
      safeLog('bridge.subagent_dispose_failed', { bridgeRun });
    });
    return pending;
  }
  async function start() {
    if (shutdownStarted || runtime.isShuttingDown() || pi || starting) return;
    /* 维护中不拉起新 child —— resumeFromMaintenance() 才会。 */
    if (maintenance) return;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    /* 新进程的 id 空间是干净的 —— 上一轮挂起的请求不会有应答了，先放掉。
     * （正常路径上 exit 回调已经放过一次，这里是幂等的兜底。） */
    settleAllPending(null);
    /* 没有项目就不启动 pi。
     *
     * pi 的 cwd 只能在启动时确定，没有 cwd 就没有合理的启动参数；
     * 更重要的是：随便挑一个目录当 cwd 会凭空造出一批会话文件，
     * 而且会把那个目录的历史会话显示给用户 —— 正是我们要避免的。
     * 这里只发一个状态，前端据此切到「先添加文件夹」的引导形态。 */
    const cwd = runtime.getCurrentCwd();
    if (!cwd) {
      restartRequested = false;
      publish({ type: 'bridge_status', state: 'no-project' });
      return;
    }
    if (!hasRuntimeDependencies()) {
      restartRequested = false;
      publish({ type: 'bridge_status', state: 'environment-required' });
      return;
    }
    const run = ++bridgeRun;
    const generation = ++launchGeneration;
    starting = true;
    const launchCurrent = () => generation === launchGeneration && !runtime.isShuttingDown() && !maintenance && runtime.getCurrentCwd() === cwd;
    const abandonLaunch = () => { if (generation === launchGeneration) starting = false; };
    safeLog('bridge.start', { phase: 'starting', bridgeRun: run });
    retiringChild = null;
    const target = captureLaunch();

    /* 项目配置要先「准备」再取参数。
     *
     * prepareLaunch 会把项目指令同步成一个 pi 能读的文件（那是写磁盘的动作），
     * launchArgs 只做纯读。顺序不能反 —— 反了就会漏掉刚写出来的文件，
     * 表现为「指令保存了但这次启动没生效，下次才生效」。
     *
     * 这一步同时覆盖了「切项目」的场景：projects.activate 先更新 runtime.cwd
     * 再调 restart()，所以这里读到的已经是新项目的配置 —— 不存在
     * 「先按旧项目启动 pi、再改模型、再重启一次」的双重启动。 */
    let extra = [];
    if (target && projectLaunch && (typeof projectLaunch.prepareLaunchAsync === 'function' || typeof projectLaunch.prepareLaunch === 'function')) {
      try {
        const r = typeof projectLaunch.prepareLaunchAsync === 'function'
          ? await projectLaunch.prepareLaunchAsync({ beforeDispatch: () => { if (!launchCurrent()) throw Object.assign(Error('stale_runtime'), { code: 'stale_runtime' }); } })
          : projectLaunch.prepareLaunch();
        if (!launchCurrent()) { abandonLaunch(); return; }
        extra = (r && r.args) || [];
        for (const w of (r && r.warnings) || []) {
          publish({ type: 'project_config_notice', level: 'warn', message: w });
        }
      } catch (err) {
        if (!launchCurrent()) { abandonLaunch(); return; }
        publish({ type: 'project_config_notice', level: 'warn', message: `项目配置未能应用：${err.message}` });
      }
    }

    const args = buildArgs(extra);
    preparedArgs = { cwd, count: args.length };
    restartSession = null;
    /* `bin` 只给 basename —— 完整绝对路径（`PI_BIN=C:\...\pi.cmd`）不出后端，
     * renderer 与诊断里都只该看到「哪个入口」，不该看到它装在哪。 */
    publish({ type: 'bridge_status', state: 'starting', bin: binLabelOf(target?.bin), argCount: args.length, cwd, bridgeRun: run });

    let child;
    try {
      if (!target) throw Error('pi_entry_unproven');
      let browser = null;
      if (browserLaunch?.available()) {
        browser = await browserLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) {
          abandonLaunch(); return;
        }
      }
      let managed = null;
      if (processLaunch?.available()) {
        managed = await processLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { abandonLaunch(); return; }
      }
      let changes = null;
      if (sessionChangeLaunch?.available()) {
        changes = await sessionChangeLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { abandonLaunch(); return; }
      }
      let tools = null;
      if (toolLaunch?.available()) {
        tools = await toolLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { abandonLaunch(); return; }
      }
      let plans = null;
      if (planLaunch?.available()) {
        plans = await planLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { abandonLaunch(); return; }
      }
      let edit = null;
      if (editLaunch?.available()) {
        edit = await editLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { abandonLaunch(); return; }
      }
      let html = null;
      if (htmlLaunch?.available()) {
        html = await htmlLaunch.prepare();
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) { htmlLaunch.invalidate(); abandonLaunch(); return; }
      }
      let subagents = null;
      if (subagentLaunch) {
        const revision = subagentLaunchRevision;
        try {
          const available = typeof subagentLaunch.available !== 'function' || subagentLaunch.available() === true;
          if (available && typeof subagentLaunch.prepare === 'function') subagents = await subagentLaunch.prepare();
          if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) {
            // Restart/Stop already revoked that preparation. A late old result
            // must not invalidate the newer launch's binding.
            if (revision === subagentLaunchRevision) invalidateSubagentLaunch();
            if (generation === launchGeneration) starting = false;
            abandonLaunch(); return;
          }
          // Only a current preparation may revoke a partial capability. A late
          // null result from an old generation must leave a newer binding alone.
          if (!available || subagents === null) invalidateSubagentLaunch();
          if (available && subagents !== null && (!subagents || !Array.isArray(subagents.args)
            || !subagents.env || typeof subagents.env !== 'object' || Array.isArray(subagents.env))) {
            throw Object.assign(Error('subagent_launch_unavailable'), { code: 'subagent_launch_unavailable' });
          }
        } catch {
          if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) {
            if (revision === subagentLaunchRevision) invalidateSubagentLaunch();
            if (generation === launchGeneration) starting = false;
            abandonLaunch(); return;
          }
          // Native orchestration is optional. A broken/unknown capability is
          // omitted; ordinary chat still starts without granting partial access.
          invalidateSubagentLaunch();
          subagents = null;
          safeLog('bridge.subagent_prepare_failed', { bridgeRun: run });
        }
      }
      const launchArgs = [...args,...(browser?.args||[]),...(managed?.args||[]),...(changes?.args||[]),...(tools?.args||[]),...(plans?.args||[]),...(edit?.args||[]),...(html?.args||[]),...(subagents?.args||[])];
      const launchEnvironment = {env:{...(browser?.env||{}),...(managed?.env||{}),...(changes?.env||{}),...(tools?.env||{}),...(plans?.env||{}),...(edit?.env||{}),...(html?.env||{}),...(subagents?.env||{})}};
      let providerWitness = null;
      if (captureProviderLaunch) {
        try {
          providerWitness = await captureProviderLaunch({ cwd,
            agentDir: launchEnvironment.env.PI_CODING_AGENT_DIR ?? env.PI_CODING_AGENT_DIR, args: launchArgs });
        } catch { /* Provider qualification cannot prevent ordinary Pi startup. */ }
        if (generation !== launchGeneration || runtime.isShuttingDown() || maintenance || runtime.getCurrentCwd() !== cwd) {
          if (generation === launchGeneration) starting = false;
          abandonLaunch(); return;
        }
      }
      // A user may have revoked project trust during async launch preparation.
      // Do not override a new native decision with our earlier default.
      if (approveProject && launchArgs[2] === '--approve' && !approveProject(cwd)) launchArgs.splice(2, 1);
      child = spawnPi(target, launchArgs, launchEnvironment, providerWitness);
      pi = child;
      starting = false;
      child.once('close', () => closedChildren.add(child));
    } catch (err) {
      if (!launchCurrent()) { abandonLaunch(); return; }
      starting = false;
      browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
      toolLaunch?.invalidate();
      planLaunch?.invalidate();
      editLaunch?.invalidate();
      htmlLaunch?.invalidate();
      invalidateSubagentLaunch();
      restartRequested = false;
      safeLog('bridge.start_failed', { phase: 'spawn', reason: 'spawn_error' });
      publish({ type: 'bridge_status', state: 'error', error: '无法启动 pi。', hint: '确认 pi 已安装并在 PATH 中，或检查 PI_BIN 配置。', cwd, bridgeRun: run });
      /* 同步等待启动的调用方（新建 Runtime 的 HTTP start）需要结构化失败，
       * 不能只靠异步 bridge_status 事件；既有 fire-and-forget 调用方忽略返回值。 */
      return { ok: false, code: 'runtime_start_failed' };
    }

    /* stdin 上的写错误（EPIPE / write-after-end）必须有人接：没人接的话
     * Node 会把它当成 uncaught exception，**整个后端一起崩**。
     * 真正要报告的问题走 child 的 'error'/'exit' 分支，这里只做兜底。 */
    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', () => {
        /* noop：写失败由 exit 分支收口 */
      });
    }

    child.on('error', (err) => {
      if (pi !== child || child === retiringChild) return;
      browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
      toolLaunch?.invalidate();
      planLaunch?.invalidate();
      editLaunch?.invalidate();
      htmlLaunch?.invalidate();
      invalidateSubagentLaunch();
      restartRequested = false;
      safeLog('bridge.start_failed', { phase: 'process', reason: 'process_error' });
      publish({
        type: 'bridge_status',
        state: 'error',
        error: '无法启动 pi。',
        hint: '确认 pi 已安装并在 PATH 中，或用环境变量 PI_BIN 指定完整路径。',
        cwd,
        bridgeRun: run,
      });
    });

    let stdoutBuf = '';
    let readinessId = null;
    let parseErrorCount = 0;
    let lastParseLogAt = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (pi !== child) return;
      if (child === retiringChild || runtime.getCurrentCwd() !== cwd) return;
      stdoutBuf += chunk;
      const overBudget = (line) => Buffer.byteLength(line) > maxOutputLineBytes;
      const rejectOversize = () => {
        safeLog('bridge.output_limit', { bytes: maxOutputLineBytes, bridgeRun: run });
        stdoutBuf = ''; publish({ type: 'bridge_status', state: 'error', error: 'Pi 输出超过有界协议预算', bridgeRun: run });
        stop();
      };
      let nl;
      // 只按 LF 切分 —— pi 协议明确要求
      while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
        let line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (overBudget(line)) { rejectOversize(); return; }
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          parseErrorCount += 1;
          if (!lastParseLogAt || Date.now() - lastParseLogAt >= 5000) {
            safeLog('bridge.parse_error', { count: parseErrorCount, bridgeRun: run });
            parseErrorCount = 0;
            lastParseLogAt = Date.now();
          }
          observeCompat((c) => c.observeParseError());
          publish({ type: 'bridge_parse_error', raw: line.slice(0, 400) });
          continue;
        }
        /* 兼容层先看一眼上游发了什么 —— 应答与事件都看。
         * **放在配对之前**：后端自己发起的 request 的应答也要被观察到。 */
        observeCompat((c) => c.observeUpstream(msg));
        // Only the bridge owns the stop handshake and its cancellation intent.
        if (msg?.type === 'stop_state') continue;
        if (msg?.type === 'extension_ui_request' && ['select','confirm','input','editor'].includes(msg.method)
          && typeof msg.id === 'string') {
          const { approvalDeadline: _untrustedDeadline, ...request } = msg;
          msg = request;
          const previous = updateApprovals.get(msg.id);
          if (previous?.timer) clearTimeout(previous.timer);
          const timeout = Number.isFinite(msg.timeout) && msg.timeout > 0
            ? Math.min(Math.floor(msg.timeout), 24 * 60 * 60 * 1000) : null;
          const approval = { deadline: timeout === null ? null : Date.now() + timeout, timer: null };
          if (timeout !== null) {
            approval.timer = setTimeout(() => expireApproval(msg.id, approval, run), timeout);
            approval.timer.unref?.();
          }
          if (!updateApprovals.has(msg.id) && updateApprovals.size >= 32) {
            const [oldestId, oldest] = updateApprovals.entries().next().value;
            if (oldest.timer) clearTimeout(oldest.timer);
            updateApprovals.delete(oldestId);
          }
          updateApprovals.set(msg.id, approval);
          if (approval.deadline !== null) msg = { ...msg, approvalDeadline: approval.deadline };
        }
        if (msg?.type === 'agent_settled') clearApprovals();
        const completedCommand = msg?.type === 'response' ? commandResponse(msg) : null;
        if (msg?.type === 'response' && msg.id === readinessId && msg.command === 'get_state' && msg.success === true && !maintenance) {
          readinessId = null;
          // This private, matched native get_state is already the readiness
          // proof. Bind its session before ready triggers owner's first reads.
          const sessionId = msg.data?.sessionId;
          if (typeof sessionId === 'string' && /^[\w-]{1,128}$/.test(sessionId)) {
            observeReadySession?.(sessionId);
          }
          safeLog('bridge.ready', { bridgeRun: run, durationMs: Date.now() - startedAt });
          publish({ type: 'bridge_status', state: 'ready', pid: child.pid ?? null, cwd, bridgeRun: run });
        }
        /* 先看是不是某条挂起请求的应答。
         * 只认 type:"response" 且 id 在 pending 里 —— 事件（type 不是 response）
         * 和别人的应答都直接落到下面的 publish。 */
        if (msg && msg.type === 'response' && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          // A matching id with another command or no authoritative result cannot
          // settle a mutation. Keep its unknown ownership through the timeout.
          if (msg.command !== entry.command || (sessionMutation(entry.command) || privateWrites.has(msg.id))
            && typeof msg.success !== 'boolean') continue;
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (entry.maxResponseBytes && Buffer.byteLength(line) > entry.maxResponseBytes) {
            safeLog('bridge.request_failed', { operation: entry.command, code: 'response_over_budget', bridgeRun: run });
            entry.resolve(entry.strictCommand ? null : { __error: 'response_over_budget', __code: 'response_over_budget' });
            continue;
          }
          entry.resolve(entry.strictCommand && (msg.success !== true || msg.command !== entry.strictCommand) ? null
            : msg.success === false ? { __error: msg.error || '命令失败' } : (msg.data ?? {}));
          continue; // Backend requests close here; compatibility already observed them.
        }
        /* 停止等待期间盯两条权威信号：
         *   - `agent_settled`（会话级真正结束）—— 可能与 abort 应答**任意先后**到；
         *   - `response/abort/success` —— 走 request() 配对的应答在上面就 `continue`
         *     掉了，而**超时之后才到**的那一条也会被下面当成「过期内应答」丢掉；
         *     两种都不能漏掉这条权威证据，所以在这里按 command 认一次。
         *     应答必须匹配本轮 abort 的内部请求 ID；旧 Stop 的迟到成功应答不能替新 Stop 解锁。
         * ⚠️ 必须在下面那条 `continue` **之前** —— 超时后的应答正好走那一条。 */
        if (msg?.type === 'agent_settled') noteStopSettled();
        else if (msg?.type === 'response' && msg.command === 'abort' && msg.success === true) noteStopAbortResponse(msg);
        // Public mutations use unique private wire ids too, so a duplicate or a
        // late reply for a reused caller id can never close a newer operation.
        // Restore only the original public id of this exactly matched response.
        if (completedCommand?.publicMutation) {
          publish({ ...msg, id: completedCommand.publicId, bridgeRun: run, cwd });
          continue;
        }
        // Timed-out internal replies belong to the same private numeric ID space.
        if (msg?.type === 'response' && Number.isInteger(msg.id) && msg.id > 0 && msg.id < nextRequestId) continue;
        publish({ ...msg, bridgeRun: run, cwd });
      }
      // Complete lines have independent budgets; only the unfinished line is
      // retained across chunks. A newline delimiter does not consume its budget.
      if (overBudget(stdoutBuf.endsWith('\r') ? stdoutBuf.slice(0, -1) : stdoutBuf)) rejectOversize();
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      if (pi !== child) return;
      if (child === retiringChild || runtime.getCurrentCwd() !== cwd) return;
      publish({ type: 'bridge_stderr', text, bridgeRun: run, cwd });
    });

    child.on('spawn', async () => {
      if (pi !== child) return;
      if (child === retiringChild || runtime.getCurrentCwd() !== cwd) return;
      // A shell spawning is not evidence that the external Pi runtime is ready.
      restartRequested = false;
      readinessId = nextRequestId;
      const state = await request({ type: 'get_state' }, { timeoutMs: 30000 });
      if (pi !== child || child === retiringChild || maintenance || runtime.getCurrentCwd() !== cwd) return;
      if (snapshot.state !== 'ready' && (!state || state.__error || readinessId !== null)) {
        invalidateSubagentLaunch();
        safeLog('bridge.start_failed', { phase: 'readiness', reason: 'readiness_timeout' });
        publish({ type: 'bridge_status', state: 'error', error: 'Pi 未能完成 RPC 就绪确认。', hint: '重新同步状态，或在诊断中检查 Pi 启动情况。', cwd, bridgeRun: run });
      }
    });

    const startedAt = Date.now();
    const onStopped = (code, signal) => {
      if (pi !== child) return;
      const wasExpected = Boolean(shutdownStarted || maintenance || restartRequested || runtime.isShuttingDown());
      safeLog(wasExpected ? 'bridge.exit' : 'bridge.connection_lost', wasExpected
        ? { exitCode: Number.isFinite(code) ? code : undefined, signal: signal ? String(signal) : undefined, expected: true, uptimeMs: Date.now() - startedAt, bridgeRun: run }
        : { state: 'exited', bridgeRun: run });
      browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
      toolLaunch?.invalidate();
      planLaunch?.invalidate();
      editLaunch?.invalidate();
      htmlLaunch?.invalidate();
      invalidateSubagentLaunch();
      lastTree = { child, run, unexpected: !wasExpected, confirmed: confirmedTrees.has(child) };
      pi = null;
      /* 进程没了：旧 run 不可能还在跑，停止屏障随之作废
       * （否则一次没等到应答的停止会把界面永久锁死）。 */
      releaseStop('bridge-reset');
      // 进程没了，挂起的请求不可能再有应答 —— 立刻放掉，别让调用方干等到超时
      settleAllPending(null);
      const failed = snapshot.state === 'error';
      publish({ type: 'bridge_status', state: failed ? 'error' : 'exited',
        error: failed ? snapshot.error : '', hint: failed ? snapshot.hint : '', code, signal, cwd, bridgeRun: run });
      /* 维护分支：**不自动重启，也不动 crashStreak**。
       * 维护是刻意停机，不是崩溃 —— 走得越少，越不会把 backoff 状态搞脏。 */
      if (maintenance) {
        publish({
          type: 'bridge_status',
          state: 'maintenance',
          phase: 'stopped',
          reason: maintenance.reason,
          cwd,
          bridgeRun: run,
        });
        if (resumeRequested) {
          resumeRequested = false;
          start();
        }
        return;
      }
      if (!shutdownStarted && !runtime.isShuttingDown() && (autoRestart || restartRequested)) {
        const deliberate = restartRequested;
        crashStreak = deliberate || Date.now() - startedAt >= 5000 ? 0 : crashStreak + 1;
        const delay = deliberate ? 0 : Math.min(restartDelayMs * 2 ** Math.max(0, crashStreak - 1), 30000);
        restartRequested = false;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          start();
        }, delay);
      }
    };
    child.on('exit', onStopped);
    // spawn ENOENT 只有 error + close，没有 exit；否则 pi 会永远卡在非空的旧 child。
    child.on('close', onStopped);
  }

  /* ---------- 子进程可用性 ----------
   *
   * 不能只看 `!pi`：维护暂停会先把 stdin `end()` 掉，如果进程因为别的原因没有
   * 立刻退出（`pause-timeout` 那条路），此时再 write 会在已结束的流上写 ——
   * Node 会给 stdin 发一个 'error' 事件，而没人监听它就会把整个后端带崩。
   * 所以「可用」= 进程在 + stdin 还能写。 */
  function childUsable() {
    return Boolean(pi && pi.stdin && !pi.stdin.destroyed && pi.stdin.writable !== false && !pi.stdin.writableEnded);
  }

  /** 把一条命令写进 pi 的 stdin。 */
  function send(cmd) {
    // 没项目时给出可执行的指引，别只说「子进程未运行」—— 用户会以为是崩溃
    if (!runtime.getCurrentCwd()) {
      throw new Error('还没有选择项目：先在左侧「添加文件夹」选一个目录，再发送消息。');
    }
    /* 维护中不接受新命令 —— 否则命令会写进一个正在被替换的 runtime。 */
    if (maintenance) throw new Error('Pi 正在更新，完成后会自动恢复；稍后再试。');
    if (restartRequested) throw new Error('pi 正在重启，请稍后重试');
    if (!childUsable()) {
      throw new Error('pi 子进程未运行');
    }
    if (cmd.__bridgeRun != null && cmd.__bridgeRun !== bridgeRun) {
      throw new Error('项目已切换，请在当前项目重试此操作');
    }
    const { __bridgeRun, approvalDeadline: responseDeadline, ...wireCommand } = cmd;
    /* Stop 不是 fire-and-forget：它必须等 Pi 那条权威 abort 应答。
     * 兼容入口也走同一条路 —— 谁调 send({type:'abort'}) 都拿到 abortAndWait()
     * 的 Promise，不会再出现「写进 stdin 就当停了」的第二套语义。 */
    if (wireCommand.type === 'abort') return abortAndWait(wireCommand);
    /* 停止屏障：会开新 run 的命令在停止期间**写不进 stdin**（后端保护，
     * 不依赖前端 disabled）。 */
    stopGuard(wireCommand);
    const mutation = sessionMutation(wireCommand.type);
    const wire = mutation ? { ...wireCommand, id: nextRequestId++ } : wireCommand;
    const line = JSON.stringify(wire) + '\n'; // Encoding may fail before any send.
    if ((mutation || wire.type === 'navigate_tree') && notifySubagentLaunch('sessionChanged') === false) {
      throw Object.assign(Error('子任务结果通道撤销未获确认，请重试。'), { code: 'subagent_stop_fence_unconfirmed' });
    }
    if (mutation) providerSessionEpoch++;
    if (['prompt', 'steer', 'follow_up'].includes(wire.type)) {
      htmlLaunch?.resume();
      subagentLaunch?.resume?.();
    }
    if (wire.type === 'extension_ui_response') {
      const approval = updateApprovals.get(wire.id);
      if (!approval || approval.deadline !== (responseDeadline ?? null)
        || approval.deadline !== null && Date.now() >= approval.deadline) {
        if (approval && approval.deadline === (responseDeadline ?? null)
          && approval.deadline !== null && Date.now() >= approval.deadline) expireApproval(wire.id, approval);
        throw Object.assign(Error('This approval is no longer pending.'), { code: 'stale_approval' });
      }
      pi.stdin.write(line);
      if (approval.timer) clearTimeout(approval.timer);
      if (updateApprovals.get(wire.id) === approval) updateApprovals.delete(wire.id);
    } else {
      const ticket = trackCommand(wire, mutation, wireCommand.id);
      try {
        pi.stdin.write(line, error => {
          if (unqueuedWrite(error)) untrackCommand(ticket);
          else if (error) markUnknown(ticket);
        });
      } catch (error) {
        if (!mutation || unqueuedWrite(error)) untrackCommand(ticket);
        else markUnknown(ticket);
        throw error;
      }
    }
  }

  /* 发一条命令并等它的应答。**永不 reject**，失败一律回 null ——
   * 调用方（如 /api/skills）要的是「拿不到就降级」，不是让一个读接口抛 500。
   *
   * 返回：成功 → pi 应答里的 data 对象（无 data 时是 {}）；
   *       pi 明确报错 → { __error: "..." }（调用方自己决定要不要展示）；
   *       超时 / 子进程没起来 / 进程退出 → null。
   *
   * 注意这里**不**校验 cmd.id —— 由本模块发号，调用方传的 id 会被覆盖。 */
  function request(cmd, { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, onId = null, strict = false, maxResponseBytes = null } = {}) {
    return new Promise((resolve) => {
      /* 停止屏障对内部调用同样成立 —— 没有哪条内部路径需要绕开它。
       * （clear_queue / abort / get_state 回读都不在阻断名单里。） */
      try {
        stopGuard(cmd);
      } catch (err) {
        safeLog('bridge.request_failed', { operation: operationOf(cmd), code: err.code || 'request_rejected', bridgeRun });
        resolve({ __error: err.message, __code: err.code });
        return;
      }
      if (!runtime.getCurrentCwd() || restartRequested || maintenance || !childUsable()) {
        safeLog('bridge.request_failed', { operation: operationOf(cmd), code: !runtime.getCurrentCwd() ? 'no_project' : restartRequested ? 'restarting' : maintenance ? 'maintenance' : 'not_running', bridgeRun });
        resolve(null);
        return;
      }
      const id = nextRequestId++;
      let line;
      try { line = JSON.stringify({ ...cmd, id }) + '\n'; }
      catch { resolve(notSent()); return; }
      const changesSession = sessionMutation(cmd.type);
      if ((changesSession || cmd.type === 'navigate_tree') && notifySubagentLaunch('sessionChanged') === false) {
        resolve(notSent());
        return;
      }
      // Internal request identity is captured before the write, so even a synchronous
      // fake Pi reply cannot be mistaken for a different Stop generation.
      if (typeof onId === 'function') onId(id);
      let ticket = null;
      const write = otherWrites.has(cmd.type) ? { command: cmd.type } : null;
      if (write) privateWrites.set(id, write);
      const timer = setTimeout(() => {
        pending.delete(id);
        if (write) write.uncertain = true;
        markUnknown(ticket);
        safeLog('bridge.request_timeout', { operation: operationOf(cmd), durationMs: timeoutMs, bridgeRun });
        resolve(null);
      }, timeoutMs);
      // timer.unref() 让一个挂起的请求不会拖住进程退出
      if (typeof timer.unref === 'function') timer.unref();
      const responseBudget = Number.isSafeInteger(maxResponseBytes) && maxResponseBytes > 0 && maxResponseBytes < maxOutputLineBytes
        ? maxResponseBytes : null;
      pending.set(id, { resolve, timer, command: cmd.type, strictCommand: strict ? cmd.type : null, maxResponseBytes: responseBudget });
      if (changesSession) {
        providerSessionEpoch++;
        // A timeout or a partial pipe write is not evidence that Pi did not
        // switch. Retain the existing ledger until authoritative reply/cleanup.
        ticket = trackCommand({ ...cmd, id });
      }
      const writeFailed = error => {
        const definitelyNotSent = unqueuedWrite(error);
        if (write && privateWrites.get(id) === write) {
          if (definitelyNotSent) privateWrites.delete(id);
          else write.uncertain = true;
        }
        // A delayed write callback may arrive after request timeout. It may
        // release only this exact ticket, never another operation or process.
        if (definitelyNotSent) untrackCommand(ticket);
        else markUnknown(ticket);
        if (!pending.has(id)) return;
        clearTimeout(timer);
        pending.delete(id);
        resolve(definitelyNotSent ? notSent() : null);
      };
      try {
        if (['prompt', 'steer', 'follow_up'].includes(cmd.type)) {
          htmlLaunch?.resume();
          subagentLaunch?.resume?.();
        }
        pi.stdin.write(line, error => { if (error) writeFailed(error); });
      } catch (error) { writeFailed(error); }
    });
  }

  /* ---------- 停止屏障（Stop = 权威停止，不是 fire-and-forget） ----------
   *
   * ---------- 为什么需要这一层 ----------
   *
   * 旧路径里 Stop 就是「往 stdin 写一条 abort，HTTP 立刻 200」。但 `abort` 的官方
   * 契约是「**等会话变空闲之后**才应答」——写下去不等于停了。这中间有一段窗口，
   * 而窗口期里前端还认为 `S.streaming === true`，于是用户下一条消息会被当成
   * `steer` **排进那个还活着的旧 run**（旧任务被 abort 掉之后又继续跑完，
   * 新任务也被吞进去）。这是「Stop 假完成」的全部机制。
   *
   * ---------- 规则 ----------
   *
   *   1. 屏障立起来之后，`prompt` / `steer` / `follow_up` / `compact` 一律拒绝（稳定错误
   *      `stop_in_progress`），**写不进 pi 的 stdin**。这是后端自己的保护 ——
   *      前端 disabled、双击、旧 tab、手工 HTTP 都绕不过它。
   *   2. 屏障只在拿到**权威证据**时解除（`releaseStop`）：
   *        - Pi 回 `{type:'response',command:'abort',success:true}`（官方语义保证此时已空闲）
   *        - `agent_settled` 之后再回读 `get_state` 确认 idle
   *        - 手动压缩已开始，abort 写出后由 Runtime 核对同会话原生空闲
   *        - bridge 换代 / 进程退出 / 维护暂停（旧 run 随进程消失）
   *      **超时不解除**。宁可暂时不让发，也不把新任务塞进旧 run。
   *   3. 同一时刻只有一次停止在飞：重复调用**复用同一个 Promise**，
   *      不会写出第二条 clear_queue / abort。
   *
   * ---------- 顺序 ----------
   *
   *   browser 取消确认（P29）→ clear_queue → abort → 等权威应答 → 解除。
   *
   *   浏览器必须最先失效（自动动作不能再产生新的工具调用）；
   *   clear_queue 必须在 abort **之前**：官方文档明确说 abort 会把**仍留在队列里**
   *   的 steering / follow-up 继续跑完 —— 不先清队列，就是「provider 请求被 abort，
   *   旧队列又把 agent 拉起来」。 */

  /** 停止期间同时禁止开启新回合、追加指令和手动压缩。 */
  const STOP_BLOCKED_COMMANDS = new Set(['prompt', 'steer', 'follow_up', 'compact', 'clone']);

  /** 当前在飞的停止。null = 没有屏障。 */
  let stopRun = null;
  let stopSeq = 0;

  /** 停止期间对「会开新 run 的命令」的唯一闸门。`send()` 与 `request()` 共用。 */
  function stopGuard(cmd) {
    if (shutdownStarted && !['clear_queue','abort','get_state'].includes(cmd?.type)) {
      throw Object.assign(Error('Pi 正在退出。'), { code: 'stale_runtime' });
    }
    if (!STOP_BLOCKED_COMMANDS.has(cmd?.type)) return;
    if (!stopRun) return toolLaunch?.assertApprovalReady?.();
    const err = new Error('上一轮正在停止，等 Pi 确认停止后再发送。');
    err.code = 'stop_in_progress';
    throw err;
  }

  // Capture before asynchronous admission. Looking only at stopRun after await
  // misses a whole Stop that started and finished while admission was pending.
  // This reads the existing child/session/Stop authorities; it never replays input.
  function captureCommandGuard(cmd) {
    if (!STOP_BLOCKED_COMMANDS.has(cmd?.type)) return null;
    const child = pi, run = bridgeRun, cwd = runtime.getCurrentCwd(), workspace = runtime.getWorkspaceGeneration?.();
    const stopped = stopSeq, stopping = Boolean(stopRun), session = providerSessionEpoch;
    const invalidated = () => child !== pi || run !== bridgeRun || cwd !== runtime.getCurrentCwd()
      || workspace !== runtime.getWorkspaceGeneration?.() || session !== providerSessionEpoch
      || [...updateCommands.values()].some(entry => sessionMutation(entry.command))
      || runtime.isShuttingDown() || restartRequested || maintenance;
    let completedStopError;
    function guard() {
      stopGuard(cmd);
      const stale = invalidated();
      if (stale || stopping || stopped !== stopSeq) {
        const error = Object.assign(Error('会话状态已变化，输入未重新提交；请确认后再发送。'), { code: 'stale_runtime' });
        if (!stale) completedStopError = error;
        throw error;
      }
    }
    // Keep the public error unchanged. Only this guard can identify its own
    // Stop-only refusal. A pending Stop can also mask an identity change.
    guard.isStopRefusal = error => error?.code === 'stop_in_progress' ? Boolean(stopRun) && !invalidated()
      : error?.code === 'stale_runtime' && error === completedStopError;
    return guard;
  }

  /** 屏障状态（给 /api/status、诊断与测试看；不含任何用户内容）。 */
  function stopState() {
    if (!stopRun) return null;
    return {
      pending: true,
      generation: stopRun.generation,
      bridgeRun: stopRun.run,
      /* clear_queue 的处置：cleared / unsupported（旧 pi 不认识这条命令）/ unknown */
      queue: stopRun.queue,
      abortWritten: stopRun.abortWritten,
      settledSeen: stopRun.settledSeen,
      startedAt: stopRun.startedAt,
    };
  }

  /** 解除屏障。**只有权威证据能走到这里**（见上面第 2 条）。 */
  function releaseStop(evidence) {
    const run = stopRun;
    if (!run) return;
    // During shutdown an auxiliary cancellation may still be unconfirmed even
    // when Pi has replied. Preserve the barrier until the actual bridge reset.
    if (shutdownStarted && run.unconfirmed && evidence !== 'bridge-reset') {
      run.resolveDone(run.unconfirmed);
      return;
    }
    stopRun = null;
    // A verified readback can finish this Stop before its own response.
    // Retire only that private request so updates do not wait for its timeout.
    const abort = pending.get(run.abortRequestId);
    if (abort?.command === 'abort') {
      pending.delete(run.abortRequestId);
      clearTimeout(abort.timer);
      abort.resolve(null);
    }
    safeLog('bridge.stop_result', { result: evidence === 'bridge-reset' ? 'reset' : 'stopped', durationMs: Date.now() - run.startedAt, bridgeRun: run.run });
    /* bridge 换代 = 旧 run 已经随进程消失：停止的目标达成了，但这不是
     * 「Pi 确认停止」，所以要如实分开，不谎报一次 abort 确认。 */
    const result = evidence === 'bridge-reset'
      ? { ok: false, code: 'stop_reset', error: 'Pi 已重启，上一轮已随进程结束。', evidence, queue: run.queue }
      : { ok: true, evidence, queue: run.queue };
    run.resolveDone(result);
    run.resolveReport(result);
    publish({
      type: 'stop_state',
      state: result.ok ? 'stopped' : 'reset',
      stopOrigin: run.stopOrigin,
      pending: false,
      evidence,
      queue: run.queue,
      ...(run.clearedCount != null ? { clearedCount: run.clearedCount } : {}),
      bridgeRun: run.run,
      cwd: runtime.getCurrentCwd(),
    });
  }

  /** 一次停止的全过程。**不抛** —— 结果通过 run.report / run.done 给出去。 */
  async function runStop(run) {
    toolLaunch?.pause();
    htmlLaunch?.pause();
    // Interactive Stop waits for these strict revocations in order. Only a
    // backend exit can expire that wait; issue every revocation even then.
    async function revoke(launch, code, error) {
      try {
        const ack = Promise.resolve(launch.invalidate({ strict: true })).then(() => true);
        if (await Promise.race([ack, run.exitGrace.promise])) return;
      } catch { /* fail closed, but still ask Pi to stop */ }
      run.resolveReport({ ok: false, code, error });
    }
    if (processLaunch?.available()) {
      await revoke(processLaunch, 'process_cancel_unconfirmed', 'Pi 已收到停止请求，但开发进程动作取消确认不可用。');
      if (stopRun !== run) return;
    }
    if (browserLaunch?.available()) {
      await revoke(browserLaunch, 'browser_cancel_unconfirmed', 'Pi 已收到停止请求，但内置浏览器取消确认不可用。');
      if (stopRun !== run) return;
    }

    /* 2. clear_queue：清掉已经排队的 steering / followUp，否则 abort 之后
     *    它们会把 agent 重新拉起来。
     *
     *    能力**按当前 pi 的实际应答判定**，不按版本号猜：认识的版本回
     *    `success:true` + `data:{steering,followUp}`；不认识的版本走 rpc-mode 的
     *    default 分支回 `Unknown command: clear_queue`。两种都如实记进 stopState，
     *    **不把失败静默当成功**。 */
    const cleared = await Promise.race([
      request({ type: 'clear_queue' }, { timeoutMs: Math.min(STOP_ASSIST_TIMEOUT_MS, stopTimeoutMs) }),
      run.exitGrace.promise,
    ]);
    if (stopRun !== run) return;
    if (cleared && !cleared.__error) {
      run.queue = 'cleared';
      if (Array.isArray(cleared.steering) && Array.isArray(cleared.followUp)) {
        run.clearedCount = cleared.steering.length + cleared.followUp.length;
      }
    }
    else if (cleared && /unknown command/i.test(String(cleared.__error))) run.queue = 'unsupported';
    else run.queue = 'unknown';
    if (shutdownStarted && run.queue === 'unknown') {
      run.resolveReport({ ok: false, code: 'stop_unconfirmed', error: '队列清理未获确认。' });
    }

    /* 3. abort —— 走 request() 的 id 配对，等的是 Pi 那条**权威应答**。
     *    stdin.write 成功不算数。官方语义保证应答发出时会话已经空闲。 */
    const aborted = await request({ type: 'abort' }, { timeoutMs: stopTimeoutMs, strict: true, onId: id => {
      run.abortRequestId = id;
      run.abortWritten = true;
    } });
    if (stopRun !== run) return;
    if (aborted && !aborted.__error) {
      releaseStop('abort-response');
      return;
    }
    /* 没等到应答 / Pi 明确报错：**不解除屏障**。
     * 等待迟到的成功回执、已结算回合或手动压缩的原生空闲证明、bridge 换代。 */
    run.abortError = aborted ? String(aborted.__error || '') : '';
    safeLog('bridge.stop_result', { result: 'unconfirmed', durationMs: Date.now() - run.startedAt, bridgeRun: run.run });
    run.resolveReport({
      ok: false,
      code: 'stop_unconfirmed',
      error: '停止尚未得到 Pi 确认，请等待或重启 Pi。',
    });
  }

  /* `agent_settled` = 「Pi 不会再自动继续」的权威事件（规则见 server/pi-activity.js）。
   * 停止等待期间看到它 → 回读一次 `get_state` 确认真的空闲，才解除屏障。
   *
   * ⚠️ 两个顺序都必须对：agent_settled 可能**先于** abort 应答到。所以这里
   * 只把它当佐证 —— 而且**abort 还没写出去时绝不解除**：屏障一撤，用户可能立刻
   * 发新 prompt，而 abort 排在它后面进 stdin，会把新的一轮打断。 */
  /* Pi 回了权威 abort 应答。配对上之后 runStop 自己会收口；这里管的是
   * **超时之后才到**的那一条 —— 它同样是权威证据，不能因为本地已经放弃了
   * 就不认它（否则屏障只能等到 bridge 换代才解除）。 */
  function noteStopAbortResponse(msg) {
    const run = stopRun;
    // A successful but delayed response from an older abort must never release
    // this generation's barrier. Only our own numeric request ID is authoritative.
    if (!run || !run.abortWritten || msg?.id !== run.abortRequestId) return;
    releaseStop('abort-response');
  }

  function noteStopSettled() {
    const run = stopRun;
    if (!run) return;
    run.settledSeen = true;
    if (!run.abortWritten || run.readback) return;
    run.readback = true;
    request({ type: 'get_state' }, { timeoutMs: Math.min(STOP_ASSIST_TIMEOUT_MS, stopTimeoutMs), strict: true }).then((state) => {
      if (stopRun !== run) return;
      /* 只在**确实读到 idle** 时解除；读不到（超时 / 报错）就继续挂着。 */
      if (state && !state.__error && state.isStreaming === false && state.isCompacting === false && state.pendingMessageCount === 0) {
        releaseStop('agent-settled-idle');
      }
    });
  }

  // Manual compact has no enclosing agent_settled. The Runtime owner checks
  // the native session and idle fields in a read started after this abort.
  function confirmCompactionStop(generation) {
    if (stopRun?.abortWritten && stopRun.generation === generation) releaseStop('compaction-idle');
  }

  function retireCompaction(id) {
    // Only retire this exact fire-and-forget command from the update ledger.
    // An eventual response is still subject to the Registry's request check.
    updateCommands.delete(updateKey(id, 'compact'));
  }

  /**
   * 权威停止：Browser 取消确认 + Pi 取消确认，两者都拿到才算 `ok:true`。
   *
   * 返回值形状（**永不 reject**）：
   *   `{ok:true,  evidence, queue}`                       —— 停止已确认
   *   `{ok:false, code:'browser_cancel_unconfirmed'}`     —— 浏览器取消确认失败（旧语义）
   *   `{ok:false, code:'stop_unconfirmed'}`               —— 等不到 Pi 权威应答（屏障仍在）
   *   `{ok:false, code:'stop_reset'}`                     —— 停止期间 bridge 换代
   *   `{ok:false, code:'stop_in_progress'|...}`           —— 环境不允许发出停止
   *
   * **重复调用复用同一个 Promise**：不会写出第二条 clear_queue / abort。
   */
  function abortAndWait(cmd = {}) {
    if (!runtime.getCurrentCwd()) return Promise.resolve({ ok: false, code: 'no-project', error: '还没有选择项目：先在左侧「添加文件夹」选一个目录，再发送消息。' });
    if (maintenance) return Promise.resolve({ ok: false, code: 'maintenance', error: 'Pi 正在更新，完成后会自动恢复；稍后再试。' });
    if (restartRequested) return Promise.resolve({ ok: false, code: 'restarting', error: 'pi 正在重启，请稍后重试' });
    if (!childUsable()) return Promise.resolve({ ok: false, code: 'not-running', error: 'pi 子进程未运行' });
    if (cmd.__bridgeRun != null && cmd.__bridgeRun !== bridgeRun) {
      return Promise.resolve({ ok: false, code: 'stale-workspace', error: '项目已切换，请在当前项目重试此操作' });
    }

    const existing = stopRun && stopRun.run === bridgeRun ? stopRun : null;
    /* 第一次调用要尽快把「浏览器取消确认失败」之类的明确失败报出去；
     * 后续调用（重复点 Stop）等的是**屏障解除**本身。两者都不发第二条 abort。 */
    const wait = existing ? existing.done : startStop().report;
    /* 宽限按 stopTimeoutMs 缩放：生产是 30s + 5s，测试注入短值时就按比例短，
     * 否则一条「等不到应答」的用例要白等 5 秒。 */
    return reportWithin(wait, stopTimeoutMs + Math.min(STOP_REPORT_GRACE_MS, stopTimeoutMs));
  }

  /** 立起屏障并跑一次停止流程。 */
  function startStop() {
    let resolveReport, resolveDone;
    const run = {
      generation: ++stopSeq,
      run: bridgeRun,
      // Shutdown may join an interactive Stop or vice versa. Preserve the
      // first caller's intent for both observations of this single barrier.
      stopOrigin: shutdownStarted ? 'shutdown' : 'user',
      startedAt: Date.now(),
      queue: 'pending',
      abortWritten: false,
      abortRequestId: null,
      settledSeen: false,
      readback: false,
      abortError: '',
      report: new Promise((resolve) => { resolveReport = resolve; }),
      done: new Promise((resolve) => { resolveDone = resolve; }),
      exitGrace: Promise.withResolvers(),
      resolveReport(value) {
        if (!value.ok) run.unconfirmed ||= value;
        resolveReport(value);
      },
      resolveDone: (value) => resolveDone(value),
    };
    stopRun = run;
    // Freeze spawning/wake synchronously, before even the stopping observation.
    // A later prompt only calls resume(); the launch owner must create a new
    // execution root rather than reopen the one closed by pause().
    try { subagentLaunch?.pause?.(); }
    catch {
      invalidateSubagentLaunch();
      run.resolveReport({ ok: false, code: 'subagent_cancel_unconfirmed', error: 'Pi 已收到停止请求，但子任务通道取消确认不可用。' });
    }
    publish({
      type: 'stop_state',
      state: 'stopping',
      stopOrigin: run.stopOrigin,
      pending: true,
      bridgeRun: run.run,
      cwd: runtime.getCurrentCwd(),
    });
    run.attempt = runStop(run).catch(() => {
      run.resolveReport({ ok: false, code: 'stop_unconfirmed', error: '停止未获确认。' });
    });
    return run;
  }

  /** 给一次等待套上超时。**超时不取消任何东西** —— 屏障照旧挂着。 */
  function reportWithin(promise, timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        safeLog('bridge.stop_timeout', { durationMs: timeoutMs, bridgeRun });
        resolve({
          ok: false,
          code: 'stop_unconfirmed',
          error: '停止尚未得到 Pi 确认，请等待或重启 Pi。',
        });
      }, timeoutMs);
      promise.then((result) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  /** 重启 pi 子进程 —— 用于让它重新读取 ~/.pi/agent/models.json */
  function restart({ sessionPath = null } = {}) {
    if (shutdownStarted || runtime.isShuttingDown()) return;
    launchGeneration++;
    starting = false;
    htmlLaunch?.invalidate();
    notifySubagentLaunch('restart');
    invalidateSubagentLaunch();
    browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
    /* 换进程 = 换了一代：旧 run 与旧屏障一起作废（新进程里没有那个 run）。 */
    releaseStop('bridge-reset');
    /* 维护期间用户点「重启 Pi」不该插进维护流程：更新完成后会自己 resume。 */
    if (maintenance) return;
    // Backend-only Pi readback; scoped to this workspace and consumed once.
    if (sessionPath && typeof sessionPath === 'string') restartSession = { cwd: runtime.getCurrentCwd(), path: sessionPath };
    // 重启等于把挂起请求的应答机会掐掉，先放掉再动进程
    settleAllPending(null);
    if (pi) {
      if (restartRequested) return;
      restartRequested = true;
      retiringChild = pi;
      safeLog('bridge.restart', { reason: 'reload-config', bridgeRun });
      publish({ type: 'bridge_status', state: 'restarting', reason: 'reload-config', bridgeRun, cwd: runtime.getCurrentCwd() });
      try {
        pi.stdin.end();
      } catch {
        /* noop */
      }
      try {
        if (typeof killProcessTree === 'function') killProcessTree(pi);
        else pi.kill();
      } catch {
        /* noop */
      }
      // exit 回调里会自动重新拉起
    } else {
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      restartRequested = true;
      start();
    }
  }

  // Give Pi a chance to cancel its own tools, including separately grouped
  // shells, while its private RPC pipe is still live. This does not claim OS
  // cleanup; a timeout leaves the stop barrier in place until tree teardown.
  let shutdownStarted = false, shutdownReceipt = null;
  function prepareShutdown(active = true) {
    if (shutdownReceipt) return shutdownReceipt;
    shutdownStarted = true;
    if (!active && !stopRun) return shutdownReceipt = Promise.resolve(true);
    if (!pi) return shutdownReceipt = Promise.resolve(false);
    const proof = abortAndWait({ __bridgeRun: bridgeRun }), stopping = stopRun;
    // The same signal also advances an interactive Stop that was already
    // waiting for a managed action, browser or queue reply before shutdown.
    const grace = setTimeout(() => stopping?.exitGrace.resolve(null), SHUTDOWN_QUEUE_MS);
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(false), SHUTDOWN_WAIT_MS); });
    shutdownReceipt = Promise.race([
      proof.then(async result => {
        // Revocation failure reports early. Keep this pipe until Pi has its
        // own opportunity to reply, without turning a partial stop into OK.
        if (!result?.ok) await stopping?.attempt;
        return result?.ok === true;
      }, () => false),
      deadline,
    ]).finally(() => { clearTimeout(timer); clearTimeout(grace); });
    return shutdownReceipt;
  }

  /** 收尾时关掉子进程。不触发自动重启（shuttingDown 由 runtime 表达）。 */
  function stop() {
    launchGeneration++;
    starting = false;
    htmlLaunch?.invalidate();
    invalidateSubagentLaunch();
    const subagentCleanup = disposeSubagentLaunch();
    browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
    releaseStop('bridge-reset');
    settleAllPending(null);
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (pi && classicTree) {
      const child = pi;
      // Acquire tree termination before stdin EOF can release the wrapper.
      // A shutdown ACK or direct wrapper exit is not a tree-cleanup receipt.
      const terminate = async () => {
        let confirmed = false, timer;
        const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(false), SHUTDOWN_TREE_MS); });
        try { confirmed = await Promise.race([killProcessTree(child, { confirm: true, signal: 'SIGKILL' }), deadline]); }
        catch { /* unconfirmed */ }
        finally { clearTimeout(timer); }
        if (confirmed !== true && pi === child && child.exitCode === null && !child.signalCode) {
          try { child.kill(); } catch { /* never target a remembered PID */ }
        }
        return confirmed === true;
      };
      return Promise.allSettled([subagentCleanup, terminate()]).then(([resources, tree]) =>
        resources.status === 'fulfilled' && tree.status === 'fulfilled' && tree.value === true);
    }
    if (pi) {
      try {
        pi.stdin.end();
      } catch {
        /* noop */
      }
      try {
        pi.kill();
      } catch {
        /* noop */
      }
    }
    return subagentCleanup;
  }

  /* ---------- 维护暂停 / 恢复（Pi 自更新专用） ---------- */

  /**
   * 暂停 bridge，等当前 pi 子进程真的退出。
   *
   * 语义（Pi 更新流程依赖这几条，改动前先读文件头那段说明）：
   *   - 不再接受新命令（send 抛、request 回 null）
   *   - 挂起请求立刻安全 settle（不会有人干等到超时）
   *   - 当前 child 退出，**且 exit 回调不自动重启**
   *   - 发布 `bridge_status{state:'maintenance', phase:'pausing'|'stopped'}`
   *   - crashStreak 原样保留（维护不是崩溃）
   *
   * **防重复/嵌套**：已经在维护中就直接回 `{ok:false, code:'already-in-maintenance'}`。
   * 调用方（`server/pi-update.js`）也有一把自己的锁，两层都不允许并发的维护。
   *
   * ⚠️ **超时不算已停止。** 这个函数的契约是「等当前 Pi 子进程**真的**退出」——
   * 替换 runtime 文件前必须确定它不在了。所以 `pauseTimeoutMs` 到点仍是
   * `{ok:false, code:'pause-timeout'}`，并**回滚维护态**（进程还活着，bridge
   * 应该继续可用，而不是卡在维护里）。updater 收到这个码就不许启动。
   *
   * @returns {Promise<{ok:boolean, code?:string, stopped?:boolean}>} 只有确认退出才 ok:true
   */
  function pauseForMaintenance(reason = 'pi-update', { graceful = false, confirmTree = false } = {}) {
    if (maintenance) {
      if (confirmTree && maintenance.reason === reason && maintenance.cleanup) return maintenance.cleanup.retry();
      return Promise.resolve({ ok: false, code: 'already-in-maintenance' });
    }
    launchGeneration++;
    starting = false;
    htmlLaunch?.invalidate();
    invalidateSubagentLaunch();
    browserLaunch?.invalidate({disable:true,revoke:true});
      processLaunch?.invalidate({disable:true,revoke:true}).catch(()=>{});
      sessionChangeLaunch?.invalidate().catch(()=>{});
    /* 维护会把进程停掉 —— 旧 run 就此消失，屏障跟着作废。 */
    releaseStop('bridge-reset');
    const cwd = runtime.getCurrentCwd();
    const previousState = snapshot.state;
    maintenance = { reason: String(reason).slice(0, 80), at: Date.now() };
    resumeRequested = false;
    // 挂起请求先放掉：维护期间不可能再有应答
    settleAllPending(null);
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    publish({
      type: 'bridge_status',
      state: 'maintenance',
      phase: 'pausing',
      reason: maintenance.reason,
      cwd,
      bridgeRun,
    });

    /* 没有 child（本来就没起来 / 没有项目）→ 已经处于「停着」的状态。
     * 但曾经存在过的 child 若没有整树确认凭证，就不能把它当成已经停干净。 */
    if (!pi) {
      if (!confirmTree || !lastTree?.child || lastTree.confirmed) return Promise.resolve({ ok: true, stopped: false });
      const previous = lastTree;
      const cleanup = { confirmed: false, pending: null, retry };
      maintenance.cleanup = cleanup;
      function retry() {
        if (cleanup.confirmed) return Promise.resolve({ ok: true, stopped: true });
        if (cleanup.pending) return cleanup.pending;
        cleanup.pending = Promise.resolve().then(() => killProcessTree?.(previous.child, { confirm: true }))
          .then(confirmed => {
            if (confirmed !== true) return { ok: false, code: 'cleanup_pending' };
            confirmedTrees.add(previous.child); previous.confirmed = true; cleanup.confirmed = true;
            return { ok: true, stopped: true };
          }, () => ({ ok: false, code: 'cleanup_pending' }))
          .finally(() => { cleanup.pending = null; });
        return cleanup.pending;
      }
      return retry();
    }

    const child = pi;
    if (confirmTree) {
      // Recovery retains this original child and maintenance barrier on failure.
      // A later !pi (wrapper exit) must never become a false cleanup receipt.
      const cleanup = { confirmed: false, pending: null, retry };
      maintenance.cleanup = cleanup;
      function retry() {
        if (cleanup.confirmed) return Promise.resolve({ ok: true, stopped: true });
        if (cleanup.pending) return cleanup.pending;
        cleanup.pending = new Promise(resolve => {
          let closed = closedChildren.has(child), tree = false, done = false;
          const finish = result => {
            if (done) return;
            done = true; clearTimeout(timer); child.removeListener('close', onClose);
            cleanup.confirmed = result.ok === true; resolve(result);
          };
          const onClose = () => { closed = true; if (tree) finish({ ok: true, stopped: true }); };
          const timer = setTimeout(() => finish({ ok: false, code: 'cleanup_pending' }), pauseTimeoutMs);
          child.once('close', onClose);
          try {
            // Do not end stdin first: it can let the wrapper exit before the
            // identity-bearing tree termination operation has acquired it.
            Promise.resolve(killProcessTree?.(child, { confirm: true })).then(confirmed => {
              if (confirmed !== true) return finish({ ok: false, code: 'cleanup_pending' });
              confirmedTrees.add(child);
              tree = true;
              if (closed) finish({ ok: true, stopped: true });
            }, () => finish({ ok: false, code: 'cleanup_pending' }));
          } catch { finish({ ok: false, code: 'cleanup_pending' }); }
        }).finally(() => { cleanup.pending = null; });
        return cleanup.pending;
      }
      return retry();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      };
      /* 超时兜底：**不是「当它死了」**。进程还活着，所以撤销维护态、
       * 如实宣告「pi 还在跑」，并把失败原因带回去让 updater 放弃。 */
      const timer = setTimeout(() => {
        safeLog('bridge.maintenance_timeout', { phase: 'pausing', durationMs: pauseTimeoutMs });
        maintenance = null;
        resumeRequested = false;
        publish({ type: 'bridge_status', state: childUsable() ? previousState : 'error',
          error: childUsable() ? '' : 'Pi 维护停止超时，命令通道已关闭。',
          hint: childUsable() ? '' : '请重启 Pi 以恢复命令通道。', cwd, bridgeRun });
        finish({ ok: false, code: 'pause-timeout' });
      }, pauseTimeoutMs);
      /* ⚠️ **不要 unref 这个 timer。** 它现在承担的是「给出一个确定的结论」，
       * unref 之后如果事件循环没别的活，进程会直接退出、pause 永远不 resolve
       * （调用方以为还在等）。宁可让 shutdown 最多多等这一个超时。 */
      /* exit 与 close 都要听：spawn 失败（ENOENT）只有 close，没有 exit。 */
      child.once('exit', () => finish({ ok: true, stopped: true }));
      child.once('close', () => finish({ ok: true, stopped: true }));
      try {
        child.stdin.end();
      } catch {
        /* noop */
      }
      /* 结束**整棵进程树**：Windows 上经 npm .cmd 启动时，只 kill 外层
       * 包装定义不了「pi 本体已经退出」这个前提。原语由组合根注入。 */
      try {
        if (!graceful) {
          if (typeof killProcessTree === 'function') killProcessTree(child);
          else child.kill();
        }
      } catch {
        try {
          if (!graceful) child.kill();
        } catch {
          /* noop */
        }
      }
    });
  }

  /**
   * 维护结束，恢复正常启动。**只启动一次**：
   *   - 不在维护中 → `{ok:false, code:'not-paused'}`（不会顺手把 pi 拉起来）
   *   - kill 是异步的、exit 还没到 → 交给 onStopped 的维护分支去 start
   * 失败路径也必须调它（见 pi-update 的 finally），否则 GUI 会永久停在维护态。
   */
  function resumeFromMaintenance({ sessionPath = null } = {}) {
    if (!maintenance) return { ok: false, code: 'not-paused' };
    if (maintenance.cleanup && !maintenance.cleanup.confirmed) return { ok: false, code: 'cleanup_pending' };
    /* 仅供后端已核验的恢复目标使用；默认维护恢复行为不变。 */
    if (typeof sessionPath === 'string' && sessionPath) restartSession = { cwd: runtime.getCurrentCwd(), path: sessionPath };
    maintenance = null;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (pi) {
      // 进程还在：等它退出的那个回调来启动（onStopped 里看 resumeRequested）
      resumeRequested = true;
      restartRequested = true;
      publish({ type: 'bridge_status', state: 'restarting', cwd: runtime.getCurrentCwd(), bridgeRun });
      return { ok: true, deferred: true };
    }
    resumeRequested = false;
    start();
    return { ok: true, deferred: false };
  }

  /** 维护中？给 /api/status、诊断与前端状态条用。 */
  function maintenanceState() {
    return maintenance ? { reason: maintenance.reason, at: maintenance.at } : null;
  }

  /** /api/status 要的那几个字段。
   * 只公开当前项目最近准备的参数数量；启动前使用基础参数的数量。
   * 状态轮询和 Runtime 守卫不重新读取项目配置，实际启动仍会重新准备。 */
  function getState() {
    return {
      ...snapshot,
      bridgeState: snapshot.state,
      bridgeError: snapshot.error,
      bridgeHint: snapshot.hint,
      piRunning: Boolean(pi),
      pid: pi?.pid ?? null,
      bridgeRun,
      /* 停止屏障（在飞时非 null）。UI 超时之后仍有权威依据可查：
       * 屏障还在 = 新的 prompt / steer 仍然会被后端拒绝。 */
      stop: stopState(),
      argCount: preparedArgs?.cwd === runtime.getCurrentCwd() ? preparedArgs.count : buildArgs([]).length,
      // 前端用它决定「显示引导还是显示输入框」。cwd 为空就等价于没有项目，
      // 但显式给一个字段更不容易被将来的改动弄丢。
      /* 维护态必须能从轮询里看出来：SSE 不重放，刷新页面之后前端就只剩
       * 这一个来源了（否则界面会显示成「pi 未运行」）。 */
    };
  }

  return { start, send, request, abortAndWait, stopState, captureCommandGuard, confirmCompactionStop, retireCompaction,
    restart, stop, restartWrites, prepareShutdown, getState, buildArgs, pauseForMaintenance, resumeFromMaintenance, maintenanceState,
    // Backend-only proof: a projected bridge_status is not itself an exit receipt.
    lostRunner: run => !pi && !maintenance && !restartRequested && !runtime.isShuttingDown()
      && run === bridgeRun && lastTree?.run === run && lastTree.unexpected,
    providerLaunch: () => pi && pi !== retiringChild && providerLaunch?.bridgeRun === bridgeRun ? providerLaunch.witness : null,
    providerSessionEpoch: () => providerSessionEpoch,
    providerSessionChanging: () => [...updateCommands.values()].some(entry => sessionMutation(entry.command)),
    // Only a mutation still awaiting its authoritative response may back the
    // bounded initializing hint. A timed-out/partially-written mutation is
    // result-unknown and stays changing without ever becoming pending.
    providerSessionPending: () => {
      const entries = [...updateCommands.values()].filter(entry => sessionMutation(entry.command));
      return entries.length > 0 && entries.every(entry => entry.uncertain !== true);
    },
    updateBusy: () => Boolean(pending.size || updateApprovals.size || updateCommands.size) };
}
