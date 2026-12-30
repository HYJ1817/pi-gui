/* DAG Scheduler —— 只负责执行一个**已经确认过的** Plan（规格 §6 / §16–§27）。
 *
 * 与 Planner 严格分开：这里不认识「怎么生成计划」，只认识「计划长这样，按依赖跑」。
 * 所以 Planner 将来换模型、换成人手写、甚至坏掉，这个文件一行都不用改。
 *
 * ---------- 几条刻意的行为，都是规格里点名的 ----------
 *
 * 1. **默认串行（concurrency = 1）。** 多个 coding agent 同时改同一个工作区会
 *    互相覆盖文件、把 git diff 混成一团、跑测试互相干扰、抢 `index.lock`，
 *    而且出了问题根本说不清是谁改的。DAG 结构上是支持并行的，但第一版
 *    故意只用 1（可配到 2），把复杂度留到以后。
 *
 * 2. **失败就暂停整个 Plan。** 不自动跳过、不自动重试、不把失败当成功往下跑。
 *    一个失败的 task 后面往往还有依赖它的东西，闷头跑完只会得到一串更奇怪的失败。
 *
 * 3. **`cancelled` 与 `failed` 分开。** 用户按了停止，标红成「失败」会把
 *    「我主动放弃的」显示成「出错了」，然后诱导他去重试刚放弃的任务。
 *
 * 4. **Changes 的措辞是「执行期间观察到的工作区变化」。** 不能写成
 *    「Agent 修改了这些文件」—— 用户自己、编辑器、其它工具都可能在同一时间段
 *    改文件，把 git diff 全记在 Agent 头上是在编造因果。
 *
 * 5. **一个 workspace 同时只跑一个 Plan。** 两个 Plan 并行 = 两个 agent 抢同一个
 *    工作区，正是第 1 条要避免的事，而且状态归属会更乱。
 *
 * 6. **运行期的生命周期操作作用于 `active.plan`，不是外部 load 出来的副本。**
 *
 *    计划在跑的时候，同一个 Plan 在内存里天然有**两份对象图**：
 *
 *        active.plan         Scheduler 持有的执行态 —— pump / runTask / finishTask
 *                            改的一直是它，收尾时也是它整份写盘
 *        HTTP 请求里 load 的   每次请求 `store.load()` 出来的**新副本**
 *
 *    cancel / skip 如果改副本，结果只是把副本写进磁盘；而 Scheduler 随后收尾
 *    `persist(active.plan)` 会把整个文件**再盖一遍** —— 副本上的改动无声消失
 *    （界面一刷新，任务又变回 pending），甚至 pump 会因为内存里它还是 pending
 *    而**真的把它启动起来**。所以运行期的 cancel / skip 必须落到 active.plan 上
 *    （唯一判定处：下面的 planForMutation）。
 *
 *    Retry 是**例外，不能照抄 cancel/skip**：它会把任务改回 pending，而 pump 的
 *    下一轮 refreshStatuses 立刻把它标成 ready 并**自动执行** —— 「Retry 不自动执行」
 *    就不成立了；改副本则会被 Scheduler 收尾覆盖回 success。两条路都不通，
 *    所以 **Plan 仍 active 时 Retry 一律拒绝**（code `plan-active`）。
 *
 *    这是「计划里谁拥有哪一部分」在**运行期**的延伸，与 mergeExternalAttemptState
 *    那条（attempt.review 归 Review API）是同一条规矩的两面：
 *
 *        运行期执行态  →  active.plan
 *        attempt.review →  Review API
 *        Retry         →  只允许 Plan 不再 active 时
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { gateError, gateInvalid, treeId } from './review.js';
import path from 'node:path';
import {
  ATTEMPT_OUTCOME,
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  PLAN_STATUS,
  TASK_STATUS,
  TERMINAL_PLAN_STATUS,
  TERMINAL_TASK_STATUS,
  buildTaskPrompt,
  computeReadyStates,
  isPlanSettled,
  isSafeSessionId,
  normalizeFilesChanged,
  normalizeChangeEvidence,
  normalizeReview,
  normalizeVerificationSnapshot,
  normalizeWorkingDirectorySnapshot,
  planWorkflowState,
  refreshTaskStatuses,
  shouldCheckpointGate,
  summarizePlan,
  taskSessionId,
} from './model.js';
/* P10：历史变更证据的组装（纯函数）。跑 git 的部分由 server.js 注入的
 * `gitEvidence` 提供 —— 与 `gitStatus` 同一种装配方式。 */
import { captureEvidence } from './evidence.js';

/** 任务超时默认 30 分钟（与 cli.js 一致，这里可被 plan 覆盖）。 */
const DEFAULT_TASK_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * 从适配器的返回里取「这次运行关联到了哪个会话」。
 *
 * 两处都可能给：适配器可以在顶层直接回 `sessionId`（P7 新增的契约），
 * 老适配器则是把观察到的值放在 `rawResult.sessionId` 里（pi / claude 一直如此）。
 * **只接受合法 id，路径一律当没有** —— 元数据里不许出现会话文件路径（规格 §4/§32）。
 */
function outcomeSessionId(outcome) {
  if (!outcome) return null;
  if (isSafeSessionId(outcome.sessionId)) return outcome.sessionId;
  const raw = outcome.rawResult && outcome.rawResult.sessionId;
  return isSafeSessionId(raw) ? raw : null;
}

/* ---------- P12：Active Session Barrier ----------
 *
 * Blocker B：计划**正在跑**时把上游的审阅改成 accepted，DAG 立刻说下游 ready，
 * 于是当前这一轮 session 会把它一起跑掉。但用户点「开始执行」的那一瞬间，
 * 这个门就是一道 **checkpoint** —— 他批准的是「跑到这里停下来等我」，
 * 而不是「我盯不盯得过来都继续往下跑」。
 *
 * 所以：**session 开始那一刻还没通过的门，本轮就一直当它没通过。**
 * 无关任务照常跑完，session 自然结束，Plan 落到 `ready`，等用户自己再点开始。
 *
 * 三条边界（缺一条就会变成新 bug）：
 *  1. **只存在 session 对象里** —— 不写 plan / task / attempt，重启不恢复，
 *     也就没有「上次卡住的计划」这种要清理的东西。
 *  2. **只挡未启动的** —— 不 abort 任何在跑的任务（barrier ≠ 暂停），
 *     也不改任何执行状态（那是 Scheduler 的所有权，规格 §十二）。
 *  3. **只记「当时没通过」** —— 开始时就已经 accepted 的门不进 checkpoint，
 *     所以正常流程（验收完再点开始）一个字节都不受影响。
 *
 * 「没通过」的判据是 `shouldCheckpointGate()`（model.js，唯一一份）：看的是
 * **当前这一轮**过没过。历史上有过 accepted、但这次还没成功（Retry 之后的
 * pending、失败、取消…）→ 也算没通过：用户点「开始」时它并没有被放行。
 * 早期这里写的是 `enabled && !satisfied`，正好漏掉这一类。
 */

/** session 开始那一刻，每个 task 有哪些依赖**门还没通过**。`Map<taskId, string[]>`。
 *
 * 导出只为测试：checkpoint 的**内容**就是 barrier 的核心断言（哪些门被记下来、
 * 哪些没记），只从「下游有没有跑」间接反推太绕。纯函数，不碰 scheduler 状态。 */
export function gateCheckpointsFor(plan) {
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const out = new Map();
  for (const t of plan.tasks) {
    const held = [];
    for (const d of t.dependsOn || []) {
      const dep = byId.get(d);
      if (!dep) continue;
      if (shouldCheckpointGate(dep)) held.push(d);
    }
    if (held.length) out.set(t.id, held);
  }
  return out;
}

/**
 * 本轮该**按住不启动**的 task id。
 *
 * 判据是「它依赖的某个门在 session 开始时没通过、**现在**通过了」——
 * 也就是说它变 ready 完全是这一轮里的验收造成的。门后来又被打回
 * `needs_changes` / `pending` → 不再满足 → 不按住（DAG 权威仍是最新那份 Review）。
 */
function deferredGateTasks(session, plan) {
  const held = session.gateCheckpoints;
  if (!held || held.size === 0) return new Set();
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const out = new Set();
  for (const [taskId, deps] of held) {
    if (deps.some((d) => {
      const dep = byId.get(d);
      return dep && !shouldCheckpointGate(dep);
    })) out.add(taskId);
  }
  return out;
}

export function createScheduler({
  store,
  registry,
  runtime,
  publish = () => {},
  gitStatus = null,
  now = () => Date.now(),
  taskTimeoutMs = DEFAULT_TASK_TIMEOUT_MS,
  /* P9 收口：「现在有没有独立验证在跑」。由 server.js 注入一个**轻量函数**
   * （就是 `verifier.hasRunning`），而不是让 Scheduler 认识 Verifier ——
   * `server/` 下的模块不互相 import，跨子系统协作一律走装配 + 依赖注入。
   * 默认 false：没注入时行为与 P9 之前完全一样，老的单测不用改。 */
  hasActiveVerification = null,
  /* P10：历史变更证据的采集原语（`lib/git.js` 的 worktreeTree / treeDiff /
   * treeNumstat）。注入而不是 import —— 与 `gitStatus` 同一种做法，
   * 于是测试可以塞一份假的进去，不必真的跑 git。不注入时证据一律 unavailable，
   * 执行本身照常。 */
  gitEvidence = null,
}) {
  /** 当前正在跑的 plan（全局唯一，规格 §32）。 */
  let active = null; // { planId, plan, controllers: Map<taskId, AbortController>, sessionIds: Map<taskId, string>, stopping: boolean, pumpRunning: boolean }
  const verificationWired = typeof hasActiveVerification === 'function';
  if (!verificationWired) hasActiveVerification = () => false;
  async function versionTree(root) {
    try {
      const result = await gitEvidence?.worktreeTree?.(root);
      return result?.ok ? treeId(result.tree) : null;
    } catch { return null; }
  }
  const emitter = new EventEmitter();

  /**
   * 「这条 attempt 已经记过账了」。
   *
   * 存在的理由是 shutdown 与正常收尾**会撞车**：`shutdown()` 在 SIGINT 里同步地把
   * running 的 task 标成 interrupted 并补一条 attempt，而那一刻正在跑的 `runTask`
   * 还会在事件循环上再走一步（`server.close()` 的回调给了一次机会），于是
   * `finishTask` 可能对**同一条** attempt 再 push 一次 —— 历史里出现两条第 N 次尝试，
   * 一条 interrupted 一条 cancelled，谁也说不清哪条是真的。
   * 键里带 planId / taskId / attempt，所以它天然不会误伤重试产生的新 attempt。 */
  const recordedAttempts = new Set();
  const attemptKey = (planId, taskId, attempt) => `${planId}:${taskId}:${attempt}`;

  /**
   * 应用是否正在退出（由 shutdown() 置位，此后不再复位）。
   *
   * 存在的理由：`shutdown()` 是**同步**收尾（SIGINT 里必须立刻做完），而那一刻
   * 正在跑的 `runTask` 还会在事件循环上再走一步 —— abort 让适配器返回，
   * 于是 `finishTask` 拿到一个 `cancelled` 的结果，把 shutdown 刚定好的
   * `interrupted` **又翻成 cancelled**。两个状态在语义上完全不同：
   *   interrupted = 应用关了，不是你的错，重启后重试；
   *   cancelled   = 你按了停止。
   * 让退出中的收尾把状态改写成「用户主动取消」，是在给用户一个错误的结论。
   * 所以退出之后 `finishTask` 不再改状态或落盘。
   */
  let shuttingDown = false;

  /* ---------- 事件（规格 §21 / §39） ---------- */

  /**
   * 统一执行事件。
   *
   * 帧上用 `type: 'execution_event'` 当**外层判别符**，内层事件类型放 `kind` ——
   * 而不是照 §21 字面写成内层 `type`：两者同名会撞车，前端 switch 一帧就分不清
   * 这是「一条执行事件」还是「一个叫 task_start 的顶层事件」。planId / taskId
   * 同时提到帧顶层，所以 §39 要求的「必须带 planId / taskId」在帧上直接可读。
   */
  function emit(planId, taskId, agent, kind, data = {}) {
    const evt = {
      type: 'execution_event',
      planId,
      taskId: taskId || null,
      agent: agent || null,
      kind,
      timestamp: now(),
      data,
    };
    try {
      publish(evt);
    } catch {
      /* 推送失败不能影响执行 */
    }
    emitter.emit('event', evt);
    return evt;
  }

  /* ---------- 工作区快照（§18） ---------- */

  async function snapshot(projectRoot) {
    if (!gitStatus) return null;
    try {
      const st = await gitStatus(projectRoot);
      if (!st || !st.ok || !st.isRepo) return null;
      const map = new Map();
      for (const f of st.files || []) {
        map.set(f.path, { status: f.status, additions: f.additions ?? null, deletions: f.deletions ?? null, untracked: Boolean(f.untracked) });
      }
      return map;
    } catch {
      return null;
    }
  }

  /**
   * 前后快照的差集。**表述为「执行期间观察到的工作区变化」**（规格 §18）——
   * 不声称是 Agent 改的，因为用户或其它工具可能同时在动文件。
   */
  function diffSnapshots(before, after) {
    if (!before || !after) return { available: false, files: [], note: '这个项目不是 git 仓库，无法给出工作区变化' };
    const files = [];
    for (const [p, a] of after) {
      const b = before.get(p);
      if (!b) {
        files.push({ path: p, change: a.untracked ? 'added' : 'appeared', status: a.status, additions: a.additions, deletions: a.deletions });
        continue;
      }
      if (b.status !== a.status || b.additions !== a.additions || b.deletions !== a.deletions) {
        files.push({ path: p, change: 'modified', status: a.status, additions: a.additions, deletions: a.deletions });
      }
    }
    for (const [p] of before) {
      if (!after.has(p)) files.push({ path: p, change: 'reverted', status: 'clean', additions: null, deletions: null });
    }
    return { available: true, files: files.slice(0, 200), note: '执行期间观察到的工作区变化（可能也包含其它来源的改动）' };
  }

  /**
   * 从快照差集里取出**只含项目相对路径**的文件名列表（规格 §33）。
   *
   * 完整 diff 仍然走现有的 Git Changes 模块，这里只落一个文件名集合 ——
   * 元数据里放 diff 正文既没用（它马上就会过期）又占体积。
   * 注意 `gitStatus` 给的 `path` 本来就是项目相对 + 正斜杠；normalizeFilesChanged
   * 是第二道保险，防止上游哪天改了形状而这里静默存进绝对路径。
   */
  function changedPathsOf(changes) {
    if (!changes || !changes.available || !Array.isArray(changes.files)) return [];
    return normalizeFilesChanged(changes.files.map((f) => f && f.path));
  }

  /* ---------- 状态推进 ---------- */

  function refreshStatuses(plan) {
    /* 判据在 `model.refreshTaskStatuses` —— 与 review route 保存之后调的是**同一个**
     * 纯函数（P11）。门控状态只有一个来源，这里不维护第二份。 */
    return refreshTaskStatuses(plan);
  }

  /**
   * 把**不归 Scheduler 所有**的字段从磁盘最新值合并回来。
   *
   * ---------- 为什么必须有这一步 ----------
   *
   * Scheduler 在**内存里**持有一份计划，`persist()` 时整份写盘。而人工审阅是
   * Review API 直接写到磁盘上的 —— Scheduler 内存里那条 attempt 还停在
   * `review = pending`。于是会出现：
   *
   *     计划还在跑
   *     → 任务 A 先结束，用户审阅了 A（写进磁盘）
   *     → 任务 B 跑完，Scheduler persist() 整份写盘
   *     → **A 的审阅被内存里那份陈旧副本冲掉了**
   *
   * 计划是「一个文件装着一堆互不相同的所有权」，所以**谁写谁的字段**必须说清楚：
   *
   *     Scheduler 拥有：执行状态 / attempt 创建 / result / sessionId /
   *                     filesChanged / verificationSnapshot / outcomeStatus
   *     Review API 拥有：attempt.review
   *     Verifier 拥有：  attempt.verificationResult（P9）
   *
   * Scheduler 保存自己的执行变化时，**不该覆盖一个它不拥有的字段**。
   *
   * ⚠️ 刻意**只合并 attempt.review 与 attempt.verificationResult 这两个字段**，
   * 不做通用 merge engine —— 通用的那种要么写不对，要么把「谁拥有什么」
   * 这件事变得不可读。
   * 而且只采纳**磁盘上 revision 更大**的值：方向永远是「不降级」，
   * 所以即使将来有别的写者，也不会被这份内存副本倒推回去。
   *
   * 读失败时不能写整份旧副本。否则会覆盖刚保存的审阅，并用过时的判断放行下游。
   */
  function mergeExternalAttemptState(plan) {
    const latest = store.load(plan.id)?.plan;
    if (!latest || latest.id !== plan.id || latest.projectRoot !== plan.projectRoot
        || latest.createdAt !== plan.createdAt || !Array.isArray(latest.tasks)) return false;
    for (const t of plan.tasks) {
      const lt = latest.tasks.find((x) => x.id === t.id);
      if (!lt || !Array.isArray(lt.attempts)) continue;
      for (const a of Array.isArray(t.attempts) ? t.attempts : []) {
        const la = lt.attempts.find((x) => x.attempt === a.attempt);
        if (!la) continue;
        if (normalizeReview(la.review).revision > normalizeReview(a.review).revision) {
          a.review = la.review;
        }
        /* P9：`verificationResult` 归 Verifier 所有，**Scheduler 从不写它** ——
         * 所以只要磁盘上有记录就以磁盘为准，不需要比「谁更新」：
         * 这份内存副本里的值永远是计划开始时从磁盘读来的那一份，只会更旧。
         *
         * 不合并的后果很具体：用户点「运行验证」→ 验证跑完写进磁盘 →
         * 紧接着 Scheduler 收尾整份写盘 → 刚拿到的验证证据被内存里那份 null
         * 冲掉，界面回到「尚未独立确认」。
         * （P8-A 的 review 踩过同一个坑，这是同一类修复。） */
        a.verificationResult = la.verificationResult;
      }
    }
    return true;
  }

  // 同步读、合并、计算、保存。change 返回 false 表示这次无需写入。
  // 调用方拿到确认后才能发事件或派发任务。
  function persist(plan, change) {
    try {
      if (!mergeExternalAttemptState(plan)) return false;
      if (change?.() !== false) store.save(plan);
      return true;
    } catch {
      return false; // 文件系统错误可含本机路径，不外发原文。
    }
  }

  // 尚未执行的变动只改顶层字段。失败时就地恢复，不能替换别的并发任务持有的对象。
  function saveChange(plan, tasks, change) {
    const before = { ...plan };
    const previous = tasks.map(t => ({ ...t }));
    if (persist(plan, change)) return true;
    if (!Object.hasOwn(before, 'editRevision')) delete plan.editRevision;
    Object.assign(plan, before);
    tasks.forEach((task, i) => {
      if (!Object.hasOwn(previous[i], 'revisionSource')) delete task.revisionSource;
      Object.assign(task, previous[i]);
    });
    return false;
  }

  const unconfirmed = new Map();
  const savedNote = '本轮因保存失败停止调度，记录已补存。请核对任务结果后再继续。';
  const saveCode = 'persistence-failed';

  function persistenceIssue(plan) {
    const local = unconfirmed.get(plan.id);
    if (local && local.root === plan.projectRoot && local.createdAt === plan.createdAt) return local.issue;
    // 启动恢复本身也可能写不进去。没有本进程的运行实例，磁盘 running 绝不能再次准入。
    if (active?.planId !== plan.id && (plan.status === PLAN_STATUS.RUNNING || plan.tasks.some(t => t.status === TASK_STATUS.RUNNING))) {
      return { code: saveCode, phase: 'recovery', pending: true, outcomes: [],
        message: '上次执行记录尚未恢复，任务可能已执行。请检查存储并重启应用，核对结果后再重试。' };
    }
    if (plan.recoveryNotes?.includes(savedNote)) return { code: saveCode, pending: false, message: savedNote };
    return null;
  }

  function writeBlocked(plan) {
    if (gateInvalid(plan)) return { ok: false, code: 'invalid-gate', error: gateError };
    const issue = persistenceIssue(plan);
    return issue?.pending ? { ok: false, code: issue.code, error: issue.message } : null;
  }

  function rejectChange(plan, phase) {
    const message = phase === 'start' ? '计划状态保存失败，未启动任务。请检查存储后再开始。' : '状态保存失败，本次更改未生效。请检查存储后再操作。';
    if (active?.plan === plan) failSession(active, phase);
    else emit(plan.id, null, null, 'plan_error', { code: saveCode, phase, message });
    return { ok: false, code: saveCode, error: message };
  }

  // 故障只封锁这一轮的后续派发。保留已调用的 Agent 和停止能力，等同批任务全部收尾。
  // 对外仅保留未写入的尝试号与结论，不缓存整份计划、结果文本或异常。
  function failSession(session, phase, tasks = []) {
    const { plan } = session;
    session.failure ??= { code: saveCode, phase, pending: true, outcomes: [],
      message: '执行记录保存失败，已停止派发新任务。请检查存储并重启应用，重试前核对工作区，避免重复执行。' };
    for (const task of tasks) {
      session.failure.outcomes.push({ taskId: task.id, attempt: task.attempt, outcomeStatus: task.status });
    }
    unconfirmed.set(plan.id, { root: plan.projectRoot, createdAt: plan.createdAt, issue: session.failure });
    if (phase !== 'shutdown' && (session.controllers.size > 1 || phase === 'mutation')) {
      emit(plan.id, null, null, 'plan_error', { ...session.failure, outcomes: [...session.failure.outcomes] });
    }
  }

  // 最多补存一次，只写收尾结果。即使补存成功，本轮也不再派发任务。
  function finishFailure(session) {
    const { plan, failure } = session;
    const notes = plan.recoveryNotes || [];
    if (persist(plan, () => {
      // 重新核对已有的就绪/阻塞判断，不把尚未推进的 pending 任务排入本轮。
      const states = computeReadyStates(plan.tasks);
      for (const task of plan.tasks) {
        if (task.status === TASK_STATUS.READY || task.status === TASK_STATUS.BLOCKED) {
          task.status = states.get(task.id) ?? task.status;
        }
      }
      plan.status = !shuttingDown && isPlanSettled(plan) ? store.statusFromTasks(plan) : PLAN_STATUS.PAUSED;
      plan.endedAt = TERMINAL_PLAN_STATUS.includes(plan.status) ? plan.endedAt || now() : null;
      plan.recoveryNotes = [...new Set([...notes, savedNote])];
    })) {
      unconfirmed.delete(plan.id);
      emit(plan.id, null, null, 'plan_error', { code: saveCode, phase: failure.phase, pending: false, message: savedNote });
    } else {
      plan.recoveryNotes = notes;
      emit(plan.id, null, null, 'plan_error', failure);
    }
  }

  /**
   * 收尾时算 plan 的最终状态。判据全在 `model.planWorkflowState`（纯函数）。
   *
   * ⚠️ **P11 起它会写更多状态**：以前只在「全部终态」时才写，于是「只剩下游在等
   * 人工验收」那种情况会停在 `running`（界面上像卡住了）。现在只要**没有任务在跑**
   * 就落定 —— 有任务在跑时一个字都不改（那是 pump 的正常中间态）。
   */
  function settlePlan(plan) {
    refreshStatuses(plan);
    const w = planWorkflowState(plan);
    if (w.status !== PLAN_STATUS.RUNNING) {
      plan.status = w.status;
      plan.endedAt = TERMINAL_PLAN_STATUS.includes(w.status) ? plan.endedAt || now() : null;
    }
    return w;
  }

  /* ---------- 解析 agent ---------- */

  function agentFor(task) {
    if (task.agent && task.agent !== 'auto') return task.agent;
    return registry.resolveAuto(null);
  }

  /* ---------- 跑一个 task ---------- */

  // 读取最新审阅后选批次，所有 running 一次写入，确认后才允许派发。
  function prepareBatch(session) {
    const { plan } = session;
    let batch = [], previous = [];
    const saved = persist(plan, () => {
      refreshStatuses(plan);
      if (isPlanSettled(plan)) return false;
      const limit = Math.min(Math.max(1, plan.concurrency || DEFAULT_CONCURRENCY), MAX_CONCURRENCY);
      const running = plan.tasks.filter(t => t.status === TASK_STATUS.RUNNING).length;
      if (running >= limit) return false;
      // 本轮开始时的未过门控，即便后来通过也留给用户手动开始下一轮。
      const deferred = deferredGateTasks(session, plan);
      batch = plan.tasks.filter(t => t.status === TASK_STATUS.READY && !deferred.has(t.id)).slice(0, limit - running);
      if (!batch.length) return false;
      previous = batch.map(t => ({ ...t }));
      for (const task of batch) {
        task.attempt = (task.attempt || 0) + 1;
        task.status = TASK_STATUS.RUNNING;
        task.startedAt = now();
        task.endedAt = null;
        task.error = '';
      }
    });
    if (!saved) batch.forEach((t, i) => Object.assign(t, previous[i]));
    return { saved, batch, previous };
  }

  async function runTask(plan, task, controller, session, previous) {
    const agentId = agentFor(task);
    const adapter = agentId ? registry.get(agentId) : null;
    const info = adapter ? adapter.detect() : null;

    const attemptNo = task.attempt;

    /* ---------- P7：这次尝试关联哪个会话 ----------
     *
     * **能力驱动，不写 `if (agent === 'codex')`**（规格 §17）：适配器自报
     * `capabilities.sessionLinking`，能关联的才给它拼 id。
     *
     * id 由 `taskSessionId(planId, taskId, attempt)` **确定性地**拼出来，不依赖
     * 解析 Agent 输出。attempt 进 id 是刻意的 —— 每次重试拿到不同的会话，
     * 于是 Attempt 1 / Attempt 2 各自的关系不会被后来的覆盖掉（规格 §29）。
     *
     * 记在 `session.sessionIds` 里而不是 task 上：task 会被整份写进 plan 文件，
     * 挂一个「正在进行中的临时字段」上去会污染持久化格式。 */
    const canLink = Boolean(info && info.available && info.capabilities && info.capabilities.sessionLinking);
    const plannedSessionId = canLink ? taskSessionId(plan.id, task.id, attemptNo) : null;
    if (plannedSessionId) session.sessionIds.set(task.id, plannedSessionId);

    emit(plan.id, task.id, agentId, 'task_start', {
      attempt: attemptNo,
      title: task.title,
      workingDirectory: task.workingDirectory,
      sessionId: plannedSessionId,
    });

    if (!adapter) {
      const error = agentId ? `找不到 agent：${agentId}` : '本机没有可用的 Agent（pi / codex / claude / gemini 都没检测到）';
      return finishTask(session, task, { success: false, error, exitCode: null, summary: '', rawResult: null, toolCalls: 0 }, null, { sessionId: plannedSessionId });
    }
    if (!info.available) {
      // 规格 §34：运行前就该拦住。这里是最后一道，不启动到一半才报 command not found
      const error = `${info.name} 不可用：${info.detail || info.reason}`;
      emit(plan.id, task.id, agentId, 'agent_output', { text: error, level: 'error' });
      return finishTask(session, task, { success: false, error, exitCode: null, summary: '', rawResult: null, toolCalls: 0 }, null, { sessionId: plannedSessionId });
    }

    const projectRoot = plan.projectRoot || runtime.getCurrentCwd();
    const cwd = task.workingDirectory === '.' ? projectRoot : path.resolve(projectRoot, task.workingDirectory);
    const prompt = buildTaskPrompt(plan, task);

    /* ---------- P8-A：在 attempt **开始时**冻结验证要求 ----------
     *
     * 为什么必须在开始处、而不是结束处读：`task.verification` 是**可编辑**的。
     * 如果等跑完再读，用户在执行期间把 verification 从 `npm test` 改成
     * `npm run test:unit`，这次尝试的历史里就会记着「要求是 test:unit」——
     * 而它实际执行的是 npm test。那是在给历史伪造证据。
     * 冻结下来之后，Task 之后怎么改都不影响这条 attempt 的记录。
     *
     * 和 sessionId 一样只放在 session 上（不写进 task）：task 会被整份写进
     * plan 文件，挂一个「进行中的临时字段」上去会污染持久化格式。 */
    const verificationSnapshot = normalizeVerificationSnapshot(task.verification);
    session.verifications.set(task.id, verificationSnapshot);
    /* P9 收口：**工作目录也在这里冻结**，与上面同一个理由 —— `task.workingDirectory`
     * 同样是可编辑的。等验证时再读当前值，就等于「用现在的目录去验证过去那次执行」，
     * 那条证据不再对应那次尝试。
     * 只存**项目相对路径**（normalizeTask 已经保证 `task.workingDirectory` 是这个形状），
     * 绝对路径随项目搬走就失真，而且不该进元数据。 */
    session.workingDirs.set(task.id, task.workingDirectory || '.');

    /* ---------- P10：执行**前**的工作区快照 ----------
     *
     * 为什么不回头问 HEAD：HEAD 是**上一次提交**时的工作区，而我们需要的是
     * 「这次执行前是什么样」。用户在尝试开始前**已经改过**的东西不能被算进
     * 这次尝试的证据 —— 两者在 dirty workspace 下完全不同：
     *
     *     HEAD            const x = 1;
     *     执行前           const x = 2;   ← 用户自己改的，不算这次
     *     执行后           const x = 3;
     *     要的 diff       2 → 3   （而不是 1 → 3）
     *
     * 用临时 index + write-tree 拿「此刻工作区」的树，**不碰用户真实的 .git/index**。
     * 失败不影响执行 —— 证据是附加物，不是任务的前提（§十三）；原因记下来，
     * 等下如实写进 changeEvidence。 */
    let preTree = null;
    let preReason = '';
    if (gitEvidence && typeof gitEvidence.worktreeTree === 'function') {
      try {
        const pre = await gitEvidence.worktreeTree(projectRoot);
        if (pre.ok) preTree = pre.tree;
        else preReason = `无法采集执行前的 Git 状态（${pre.reason}）`;
      } catch (err) {
        preReason = `采集执行前状态失败：${(err && err.message) || err}`;
      }
    } else {
      preReason = '没有接入 Git 证据采集';
    }

    const before = await snapshot(projectRoot);

    // 等待快照时可能已停止，或同批任务的结果写失败。最后一道检查紧贴外部调用。
    if (shuttingDown) return task.status;
    if (session.failure) {
      Object.assign(task, previous);
      return task.status;
    }
    if (controller.signal.aborted) {
      return finishTask(session, task, { cancelled: true, success: false }, null,
        { sessionId: plannedSessionId, changeCaptureIncomplete: true, verificationSnapshot, workingDirectorySnapshot: task.workingDirectory });
    }

    let outcome;
    try {
      session.executors.set(task.id, agentId);
      outcome = await adapter.start({
        task,
        prompt,
        cwd,
        signal: controller.signal,
        timeoutMs: taskTimeoutMs,
        /* 只有声明了能关联的适配器才收到这个值；不支持的适配器拿到 null，
         * 它的 start() 会忽略这个参数（多余的属性不会有害）。 */
        sessionId: plannedSessionId,
        onEvent: (e) => emit(plan.id, task.id, agentId, e.type, e.data || {}),
      });
    } catch (err) {
      outcome = { success: false, error: `适配器抛错：${err.message}`, exitCode: null, summary: '', rawResult: null, toolCalls: 0 };
    }

    if (shuttingDown) return task.status;
    // 适配器已返回。先保存当前观察，退出时可以在没有工作区快照的情况下如实记账。
    const relation = {
      agent: agentId,
      endedAt: now(),
      sessionId: outcomeSessionId(outcome) || plannedSessionId || null,
      verificationSnapshot,
      workingDirectorySnapshot: session.workingDirs.get(task.id) || null,
    };
    session.observed.set(task.id, { outcome, relation });
    const after = await snapshot(projectRoot);
    if (shuttingDown) return task.status;
    const changes = diffSnapshots(before, after);
    if (changes.available && changes.files.length) {
      emit(plan.id, task.id, agentId, 'task_change', { files: changes.files, note: changes.note });
    }

    let resultTree = null;
    const changeEvidence = await captureEvidence(gitEvidence, projectRoot, {
      preTree, preReason, onTree: id => { resultTree = treeId(id); },
    });
    return finishTask(session, task, outcome, changes, {
      ...relation,
      /* before 快照拿不到（不是 git 仓库 / git 不可用）时，after 的差异说明不了
       * 「执行期间变了什么」。这时候不许猜，只记「没采集全」（规格 §31）。 */
      changeCaptureIncomplete: !changes.available,
      /* P10：执行前后工作区的**冻结内容证据**。 */
      changeEvidence, resultTree,
    });
  }

  function finishTask(session, task, outcome, changes = null, relation = {}) {
    if (shuttingDown) return task.status;
    const { plan } = session;
    const { kind, data } = recordTaskResult(plan, task, outcome, changes, relation);
    session.observed.delete(task.id);
    if (session.failure || !persist(plan)) failSession(session, 'task-finish', [task]);
    else emit(plan.id, task.id, relation.agent ?? null, kind, data);
    return task.status;
  }

  function recordTaskResult(plan, task, outcome, changes, relation) {
    task.endedAt = relation.endedAt ?? now();
    const sessionId = isSafeSessionId(relation.sessionId) ? relation.sessionId : null;
    const filesChanged = changedPathsOf(changes);
    const changeCaptureIncomplete = Boolean(relation.changeCaptureIncomplete);
    const verificationSnapshot = normalizeVerificationSnapshot(relation.verificationSnapshot);
    /* P9 收口：这条 attempt 开始时冻结的工作目录。shutdown 那条合成路径也会走到
     * 这里（那时从 session.workingDirs 取），所以它和 verificationSnapshot 一样，
     * 是「执行前就确定的值」—— 可以照记，不是猜。 */
    const workingDirectorySnapshot = normalizeWorkingDirectorySnapshot(relation.workingDirectorySnapshot);
    /* P10：这次执行期间工作区的冻结内容证据。**采集失败不影响 outcome** ——
     * 它只是附加证据，任务该成功还是成功（§十三）。 */
    const changeEvidence = normalizeChangeEvidence(relation.changeEvidence);
    /* P8-A：稳定的执行结论。
     * 判定信号与下面改 task.status 用的是**同一个**（`outcome.cancelled` /
     * `outcome.success`），所以两者永远一致 —— 不会出现「状态说已取消、
     * outcomeStatus 说失败」这种自相矛盾。 */
    const outcomeStatus = outcome.cancelled
      ? ATTEMPT_OUTCOME.CANCELLED
      : outcome.success
        ? ATTEMPT_OUTCOME.SUCCESS
        : ATTEMPT_OUTCOME.FAILED;
    task.result = {
      success: Boolean(outcome.success),
      exitCode: outcome.exitCode ?? null,
      summary: String(outcome.summary || '').slice(0, 4000),
      toolCalls: Number(outcome.toolCalls || 0),
      changes: changes || { available: false, files: [], note: '' },
      raw: outcome.rawResult || null,
      durationMs: task.startedAt ? task.endedAt - task.startedAt : null,
      sessionId,
      outcomeStatus,
    };
    task.attempts = Array.isArray(task.attempts) ? task.attempts : [];
    /* 保留历史 attempt，绝不覆盖失败证据（规格 §27）。
     *
     * P7 在这里多存两样东西，**都必须挂在 attempt 上而不是 task 顶层**：
     *   - sessionId    这次尝试用的是哪个会话
     *   - filesChanged 这次尝试执行期间观察到变化的文件
     * 早先 filesChanged 只存在 `task.result.changes` 上，而 retryTask 会
     * `task.result = null` —— 于是**重试一次就把上一次的文件变化证据抹掉了**。
     * 那是 P7 之前就存在的缺陷，这里一并修掉。
     *
     * 写之前先查 `recordedAttempts`：shutdown 可能已经替这条 attempt 记过账了
     * （见该集合的说明），重复 push 会让历史里出现两条同号的尝试。 */
    const key = attemptKey(plan.id, task.id, task.attempt);
    if (!recordedAttempts.has(key)) {
      recordedAttempts.add(key);
      task.attempts.push({
        resultId: randomUUID(), agent: relation.agent ?? null, resultTree: relation.resultTree ?? null,
        ...(task.revisionSource?.nextAttempt === task.attempt ? { revisionSource: task.revisionSource } : {}),
        attempt: task.attempt,
        startedAt: task.startedAt,
        endedAt: task.endedAt,
        success: Boolean(outcome.success),
        error: String(outcome.error || '').slice(0, 2000),
        summary: String(outcome.summary || '').slice(0, 1000),
        exitCode: outcome.exitCode ?? null,
        sessionId,
        filesChanged,
        changeCaptureIncomplete,
        /* P8-A：新 attempt 一律从「待审阅」开始 —— 重试不会继承上一次的
         * 人工判断（上一次 accepted 是人对**那一次**结果的判断）。 */
        outcomeStatus,
        verificationSnapshot,
        workingDirectorySnapshot,
        changeEvidence,
        review: normalizeReview(null),
      });
    }

    const data = { attempt: task.attempt, sessionId, filesChanged };
    let kind;
    if (outcome.cancelled) {
      task.status = TASK_STATUS.CANCELLED; // 用户取消 ≠ 失败
      task.error = '已取消';
      kind = 'task_cancelled';
    } else if (outcome.success) {
      task.status = TASK_STATUS.SUCCESS;
      task.error = '';
      kind = 'task_success';
      data.durationMs = task.result.durationMs;
      data.summary = task.result.summary;
    } else {
      task.status = TASK_STATUS.FAILED;
      task.error = String(outcome.error || '执行失败').slice(0, 2000);
      kind = 'task_error';
      data.error = task.error;
    }
    return { kind, data };
  }

  /* ---------- 主循环 ---------- */

  async function pump(session) {
    if (session.pumpRunning) return;
    session.pumpRunning = true;
    try {
      for (;;) {
        if (session.stopping || session.failure) break;
        const { plan } = session;
        const { saved, batch, previous } = prepareBatch(session);
        if (!saved) {
          failSession(session, 'task-start');
          break;
        }
        if (!batch.length) break;
        const controllers = batch.map(() => new AbortController());
        batch.forEach((t, i) => session.controllers.set(t.id, controllers[i]));
        if (!session.started) {
          session.started = true;
          emit(plan.id, null, null, 'plan_start', { runId: session.runId, title: plan.title, tasks: plan.tasks.length });
        }

        const results = await Promise.allSettled(batch.map((t, i) => runTask(plan, t, controllers[i], session, previous[i])));
        batch.forEach((t) => session.controllers.delete(t.id));
        /* 关系映射也要跟着收掉 —— 留着会让 shutdown 把上一次尝试的会话 id
         * 或验证快照记到下一次尝试上（并行时尤其明显，规格 §13）。 */
        batch.forEach((t) => session.sessionIds.delete(t.id));
        batch.forEach((t) => session.verifications.delete(t.id));
        /* P9 收口：工作目录快照与上面两个同一条规矩 —— 留着会把上一次尝试的目录
         * 记到下一次尝试上（并行时尤其明显）。 */
        batch.forEach((t) => session.workingDirs.delete(t.id));

        if (session.stopping || session.failure) break;
        if (results.some(r => r.status === 'rejected')) throw new Error('任务调度异常');

        if (results.some(r => r.value === TASK_STATUS.FAILED)) break;
      }
      if (shuttingDown) return; // shutdown 已同步完成唯一一次收尾
      const { plan } = session;
      if (session.stopping) {
        for (const t of plan.tasks) {
          if (!TERMINAL_TASK_STATUS.includes(t.status) && t.status !== TASK_STATUS.RUNNING) {
            t.status = TASK_STATUS.CANCELLED;
            t.error = '计划已停止';
          }
        }
      }
      if (!session.failure) {
        let w;
        if (!persist(plan, () => { w = settlePlan(plan); })) failSession(session, session.stopping ? 'stop' : 'plan-finish');
        else {
          const kind = session.stopping && w.status !== PLAN_STATUS.PAUSED ? 'plan_cancelled'
            : w.status === PLAN_STATUS.COMPLETED ? 'plan_success'
            : w.status === PLAN_STATUS.FAILED ? 'plan_failed' : 'plan_paused';
          emit(plan.id, null, null, kind, { counts: summarizePlan(plan), reason: w.reason });
        }
      }
      if (session.failure) finishFailure(session);
    } finally {
      session.pumpRunning = false;
      if (active === session) active = null;
    }
  }

  /* ---------- 对外接口 ---------- */

  /** 当前有没有正在跑的 plan（规格 §32 / §40）。 */
  function activePlanId() {
    return active ? active.planId : null;
  }

  // 轮次只标识本次执行，不能用 plan.startedAt（重试会沿用）或 task.attempt
  // （并行任务各自计次）。留在运行实例中，不写入计划或历史。
  function activeRunId(planId) {
    return active && active.planId === planId ? active.runId : null;
  }

  async function start(plan) {
    if (active) {
      return { ok: false, code: 'busy', error: '已经有一个计划正在执行，请先停止它' };
    }
    const blocked = writeBlocked(plan);
    if (blocked) return blocked;
    /* P9 收口：独立验证在跑时不许启动计划 —— 那一头（`verifier.start`）已经会拒绝
     * 「计划在跑时开验证」，这是对称的另一半。两个主体同时在同一个工作区里跑命令
     *（验证在跑测试、agent 在改文件）是这一轮要彻底关掉的情况。
     * 后端是最终权威：前端也会禁用按钮，但那只是 UX。 */
    if (hasActiveVerification()) {
      return { ok: false, code: 'verification-active', error: '当前有独立验证正在运行，请先停止验证再开始执行计划' };
    }
    const draft = { ...plan, tasks: plan.tasks.map(t => ({ ...t })) };
    let denied;
    if (!persist(draft, () => {
      if (isPlanSettled(draft) && draft.status === PLAN_STATUS.COMPLETED) {
        denied = { ok: false, code: 'settled', error: '这个计划已经全部完成了' };
        return false;
      }
      refreshStatuses(draft);
      if (!draft.tasks.some(t => t.status === TASK_STATUS.READY)) {
        denied = { ok: false, code: 'nothing-ready', error: '没有可以开始的任务（依赖不满足，或全部已结束）' };
        return false;
      }
      draft.status = PLAN_STATUS.RUNNING;
      draft.startedAt = plan.startedAt || now();
      draft.endedAt = null;
      if (draft.recoveryNotes) draft.recoveryNotes = draft.recoveryNotes.filter(n => n !== savedNote);
    })) return rejectChange(plan, 'start');
    if (denied) return denied;
    draft.tasks.forEach((task, i) => Object.assign(plan.tasks[i], task));
    Object.assign(plan, { ...draft, tasks: plan.tasks });
    /* 新的一轮执行 → 上一轮的 attempt 记账可以丢了（键里带 planId，
     * 清空只影响当前 plan，不会让别的 plan 重复记账）。
     * 同时清掉「正在退出」：能走到 start() 就说明进程还在正常服务，
     * 上一轮的 shutdown 已经过去了（生产里 shutdown 之后就是 exit，
     * 这里清掉是为了让调度器不会因为一次退出而永久失效）。 */
    recordedAttempts.clear();
    shuttingDown = false;

    /* `gateCheckpoints` 是 P12 的 Active Session Barrier：**此刻**还没通过的门
     * 记在 session 上（见文件头那段说明），本轮就一直当它没通过。 */
    const session = { planId: plan.id, runId: randomUUID(), plan, controllers: new Map(), sessionIds: new Map(), executors: new Map(), verifications: new Map(), workingDirs: new Map(), observed: new Map(), gateCheckpoints: gateCheckpointsFor(plan), stopping: false, pumpRunning: false };
    active = session;
    // 主循环不 await（HTTP 请求要立刻返回）；但必须接住异常，否则会变成
    // unhandledRejection 把整个后端带下去
    pump(session).catch(() => {
      emit(plan.id, null, null, 'plan_error', { message: '调度器异常，已停止调度。请核对任务结果。' });
    });
    // 首批的准入和写盘均在 pump 首个 await 之前完成。
    if (!session.started && session.failure) return { ok: false, code: saveCode, error: '无法保存任务启动记录，本轮未启动任务。请检查存储后再开始。' };
    return { ok: true, planId: plan.id };
  }

  /** 停止整个 plan：取消当前在跑的，剩下的标 cancelled，不再启动后续（规格 §24）。 */
  function stop(reason = '用户停止了计划') {
    if (!active) return { ok: false, code: 'no-active', error: '当前没有正在执行的计划' };
    const session = active;
    session.stopping = true;
    for (const [, c] of session.controllers) {
      try {
        c.abort();
      } catch {
        /* noop */
      }
    }
    emit(session.planId, null, null, 'plan_stopping', { reason });
    return { ok: true, planId: session.planId };
  }

  /**
   * 运行期变更该落到哪个 plan 对象上 —— **这是唯一判定处**（文件头第 6 条）。
   *
   * 计划仍在跑时，HTTP 路由手上那份 plan 是**每次请求重新 load 出来的副本**，
   * 与 Scheduler 内存里的 `active.plan` 是两个对象图。改副本没有意义：
   * pump / finishTask 之后 `persist(active.plan)` 会把整份文件盖回去。
   * 所以同一个 plan 正在跑 → 改 active.plan；别的 plan 原样返回。
   *
   * Route 层**不要再判断一次** active —— 规则只在这里一份，避免两处漂移。
   */
  function planForMutation(plan) {
    if (active && plan && active.planId === plan.id) return active.plan;
    return plan;
  }

  /** 取消单个 task：在跑就 abort，没跑就标 cancelled。 */
  function cancelTask(plan, taskId, expected = null) {
    /* 运行期改 active.plan —— 否则 Scheduler 收尾时整份写盘会把这次取消冲掉，
     * 而且 pump 会因为内存里它还是 pending 而真的把它启动（见 planForMutation）。 */
    const target = planForMutation(plan);
    const task = target.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, code: 'not-found', error: '找不到这个任务' };
    // 最后一道确认必须看 active.plan，不依赖渲染器是否已经收到了新一轮的 task_start。
    if (expected && (expected.expectedAttempt !== (task.attempt ?? 0) || expected.expectedStatus !== task.status)) {
      return { ok: false, code: 'stale_task', error: '任务状态已变化，请核对后重新确认。' };
    }
    if (TERMINAL_TASK_STATUS.includes(task.status)) {
      return { ok: false, code: 'settled', error: `任务已经结束（${task.status}），不能取消` };
    }
    const c = active && active.planId === target.id ? active.controllers.get(taskId) : null;
    if (c) {
      try {
        c.abort();
      } catch {
        /* noop */
      }
      // 同批已有未保存的结论时，不能把 active.plan 当作已确认的计划回给客户端。
      if (active.failure) return { ok: true, taskId, cancelledRunning: true, persistenceIssue: active.failure };
      return { ok: true, taskId, cancelledRunning: true, plan: target };
    }
    const blocked = writeBlocked(target);
    if (blocked) return blocked;
    if (!saveChange(target, [task], () => {
      task.status = TASK_STATUS.CANCELLED;
      task.error = '已取消';
    })) return rejectChange(target, 'mutation');
    emit(target.id, taskId, null, 'task_cancelled', { attempt: task.attempt });
    return { ok: true, taskId, cancelledRunning: false, plan: target };
  }

  /**
   * 允许「重试」的状态：**已经有明确结论的那些**。
   *
   * 为什么 `success` 也在内（P8-B 的改动）：产品语义里「再跑一次这个任务」是
   * 一个正当操作 —— 用户可能对结果不满意、想换个思路、或者只是想再看看。
   * 早先直接拒绝已成功的任务（`code:'settled'`），于是
   *
   *     Attempt 1 success → 用户 accepted → 想再跑一次
   *
   * 这条路径根本走不通。而它恰恰是「人工审阅」最自然的后续动作。
   *
   * `skipped` 也保留（既有行为）：被跳过的任务重新跑一次是合理的。
   *
   * `pending / ready / blocked` 拒绝 —— 那些**还没有可重试的结果**，
   * 重试它们没有意义（排队中就是排队中）。
   * `running` 单独拒绝（要先停止）。
   */
  const RETRYABLE_TASK_STATUS = Object.freeze([
    TASK_STATUS.SUCCESS,
    TASK_STATUS.FAILED,
    TASK_STATUS.CANCELLED,
    TASK_STATUS.INTERRUPTED,
    TASK_STATUS.SKIPPED,
  ]);

  /** 传递依赖 taskId 的所有任务（下游闭包，不含自己）。 */
  function downstreamOf(plan, taskId) {
    const out = [];
    const seen = new Set([taskId]);
    const queue = [taskId];
    while (queue.length) {
      const cur = queue.shift();
      for (const t of plan.tasks) {
        if (seen.has(t.id)) continue;
        if (!Array.isArray(t.dependsOn) || !t.dependsOn.includes(cur)) continue;
        seen.add(t.id);
        out.push(t);
        queue.push(t.id);
      }
    }
    return out;
  }

  /**
   * 重试：给这个 Task **排一次新的尝试**。
   *
   * ---------- 前置条件：这个 Plan 必须**不在执行中** ----------
   *
   * 计划仍 active 时一律拒绝（`code: 'plan-active'`），无论目标任务自己是
   * success / failed / cancelled / skipped。要重试就**等计划结束，或先停止整个计划**。
   * 理由见下面函数体里的注释与文件头第 6 条 —— 简单说：让 Retry 在运行期生效
   * 要么被覆盖、要么被 pump 自动执行，两条都不是「重试」应有的行为。
   *
   * ---------- 一条不能破的语义 ----------
   *
   *     Retry = 新的 Attempt，**不是重写历史**。
   *
   * 所以这个函数只动**当前态**（status / result / error / startedAt / endedAt），
   * 一个字节都不碰 `attempts[]` —— 历史里的 outcomeStatus / verificationSnapshot /
   * sessionId / filesChanged / review 全部原样留着。
   * 新的 Attempt 要等它**真的开始执行**时才产生（冻结快照也还是那时候做）。
   *
   * ---------- 三件容易被忽略的事 ----------
   *
   * 1. **下游必须重新评估。** A→B 都成功、计划 completed，用户重试 A：
   *    B 的历史保留，但 B 的**当前状态**不能再宣称「基于旧 A 的成功结果」——
   *    新的 A 结果可能完全不同。所以下游的终态任务回到 PENDING，等 A 跑完
   *    再按依赖重新推进。**只动当前态，不删任何历史**。
   * 2. **Plan 状态必须回到可执行。** 否则会出现「Plan completed + Task pending」
   *    这种自相矛盾的状态，而且 `start()` 会直接拒绝。
   * 3. **下游正在跑就不能重试上游** —— 那等于在飞行中把它的输入抽掉。
   */
  function retryTask(plan, taskId, revision = null) {
    const blocked = writeBlocked(plan);
    if (blocked) return blocked;
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, code: 'not-found', error: '找不到这个任务' };
    if (task.status === TASK_STATUS.RUNNING) return { ok: false, code: 'running', error: '任务正在执行，先停止它' };

    if (!RETRYABLE_TASK_STATUS.includes(task.status)) {
      return { ok: false, code: 'nothing-to-retry', error: `任务当前是「${task.status}」，还没有可重试的结果` };
    }

    const downs = downstreamOf(plan, taskId);
    const busy = downs.find((d) => d.status === TASK_STATUS.RUNNING);
    if (busy) {
      return { ok: false, code: 'busy', error: `下游任务「${busy.id}」正在执行，先停止再重试上游` };
    }

    /* ---------- Plan 仍在执行 → 一律拒绝（文件头第 6 条） ----------
     *
     * 为什么不能像 cancel / skip 那样直接改 `active.plan`：Retry 会把任务改回
     * `pending`，而 pump 的下一轮 refreshStatuses 立刻把它标成 ready **自动跑掉**
     * ——「Retry 不自动执行」就不成立了。改外部副本则会被 Scheduler 收尾的
     * `persist(active.plan)` 覆盖回 success。两条路都不通，只能拒绝。
     *
     * **判据是「整个 Plan 还 active」，与目标任务自己的状态无关** —— 即使它已经是
     * success / failed / cancelled / skipped，只要计划还在跑就不许重试。
     *
     * ---------- 为什么排在这三关之后 ----------
     *
     * 拒绝理由是**具体 → 一般**逐层退让的，先把最具体的那条说清楚：
     *
     *     running          目标任务自己在跑        —— 最具体
     *     nothing-to-retry 目标任务还没有可重试的结果
     *     busy             重试会抽掉正在跑的下游的输入
     *     plan-active      上面都不是，但整个计划还在跑   —— 最一般
     *
     * 所以「计划 active 且下游正在跑」答 `busy`（那是真实的、更危险的危害），
     * 「计划 active、目标任务没跑、下游也没跑」才答 `plan-active`。
     * 四条全是 `ok:false` —— **计划仍在跑时，Retry 一次也不会真的发生**。
     *
     * P9 收口往这一层又加了一条：`verification-active`（独立验证在跑）。
     * 它和 `plan-active` 同层 —— 都是「别的东西正在这个工作区里干活」。 */
    if (hasActiveVerification()) {
      return { ok: false, code: 'verification-active', error: '有独立验证正在运行，请先停止验证再重试任务' };
    }
    if (active && active.planId === plan.id) {
      return { ok: false, code: 'plan-active', error: '计划仍在执行，请等待当前执行结束或先停止计划，再重试任务' };
    }

    /* 只重置**当前态**。`attempts` 不动 —— 这就是「不重写历史」。 */
    const resets = [task, ...downs.filter(d => TERMINAL_TASK_STATUS.includes(d.status))];
    const invalidated = resets.slice(1).map(d => d.id);
    if (!saveChange(plan, resets, () => {
      if (revision) {
        task.description = revision.description;
        task.revisionSource = revision.source;
        plan.editRevision = randomUUID();
      }
      for (const t of resets) {
        t.status = TASK_STATUS.PENDING;
        t.error = '';
        t.result = null;
        t.startedAt = null;
        t.endedAt = null;
      }
      if (revision) refreshStatuses(plan);
      if (TERMINAL_PLAN_STATUS.includes(plan.status) || revision) {
        plan.status = PLAN_STATUS.READY;
        plan.endedAt = null;
      }
    })) return rejectChange(plan, 'mutation');
    /* ⚠️ 这里**刻意不** refreshStatuses：重试只是「排队」，任务要保持 pending
     * 等用户点开始（P8-B 的语义）。下一轮 pump / 用户点 start 时自然会重算 ——
     * 顺手刷新会把它变成 ready，那是把「排队」偷偷改成「待跑」。 */
    emit(plan.id, taskId, null, 'task_retry_queued', {
      nextAttempt: (task.attempt || 0) + 1,
      invalidated,
    });
    return { ok: true, taskId, nextAttempt: (task.attempt || 0) + 1, invalidated };
  }

  /** 跳过：**依赖它的任务仍然 blocked**，不自动放行（规格 §26）。 */
  function skipTask(plan, taskId) {
    /* 与 cancelTask 同理：运行期必须改 active.plan，否则这次跳过会被 Scheduler
     * 收尾的整份写盘冲回 pending（见 planForMutation / 文件头第 6 条）。 */
    const target = planForMutation(plan);
    const blocked = writeBlocked(target);
    if (blocked) return blocked;
    const task = target.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, code: 'not-found', error: '找不到这个任务' };
    if (task.status === TASK_STATUS.RUNNING) return { ok: false, code: 'running', error: '任务正在执行，先停止它' };
    if (!saveChange(target, [task], () => {
      task.status = TASK_STATUS.SKIPPED;
      task.error = task.error || '已跳过';
    })) return rejectChange(target, 'mutation');
    emit(target.id, taskId, null, 'task_skipped', {});
    const dependents = target.tasks.filter((t) => t.dependsOn.includes(taskId) && !TERMINAL_TASK_STATUS.includes(t.status));
    return { ok: true, taskId, blockedDependents: dependents.map((t) => t.id), plan: target };
  }

  /** 应用退出时收尾：把在跑的标成 interrupted（规格 §31）。 */
  function shutdown() {
    if (!active || shuttingDown) return;
    const session = active;
    shuttingDown = true;
    session.stopping = true;
    for (const [, c] of session.controllers) {
      try {
        c.abort();
      } catch {
        /* noop */
      }
    }
    const observed = [];
    for (const t of session.plan.tasks) {
      if (t.status === TASK_STATUS.RUNNING) {
        const returned = session.observed.get(t.id);
        if (returned) {
          recordTaskResult(session.plan, t, returned.outcome, null, {
            ...returned.relation, changeCaptureIncomplete: true,
            changeEvidence: { status: 'unavailable', note: '执行已返回，应用关闭时未完成变更采集' },
          });
          observed.push(t);
          continue;
        }
        t.status = TASK_STATUS.INTERRUPTED;
        t.error = '应用关闭时被中断';
        t.endedAt = t.endedAt || now();
        /* 补一条 attempt，但**不许猜执行期间发生了什么**：进程正在退出，
         * 拿不到 after 快照，所以 filesChanged 留空并标 changeCaptureIncomplete
         * （规格 §31）。sessionId 是执行前就确定的值，可以照记 —— 那条会话
         * 确实存在过，用户重启后仍然能找到它。 */
        const key = attemptKey(session.plan.id, t.id, t.attempt);
        if (!recordedAttempts.has(key)) {
          recordedAttempts.add(key);
          t.attempts = Array.isArray(t.attempts) ? t.attempts : [];
          t.attempts.push({
            resultId: randomUUID(), agent: session.executors.get(t.id) ?? null, resultTree: null,
            attempt: t.attempt,
            startedAt: t.startedAt,
            endedAt: t.endedAt,
            success: false,
            error: '应用关闭时被中断',
            summary: '',
            exitCode: null,
            sessionId: session.sessionIds.get(t.id) || null,
            filesChanged: [],
            changeCaptureIncomplete: true,
            /* P8-A：被中断也是一条明确的执行结论，不是「未知」；
             * 验证快照在 attempt 开始时已经冻结过，所以这里能原样保留。 */
            outcomeStatus: ATTEMPT_OUTCOME.INTERRUPTED,
            verificationSnapshot: session.verifications.get(t.id) || null,
            /* 同上：工作目录快照也是执行前就确定的值，原样保留。 */
            workingDirectorySnapshot: session.workingDirs.get(t.id) || null,
            /* P10：执行被中断，**没有机会采集结束状态** —— 如实说，绝不拿
             * 「现在的工作区」补一份 post 快照（那时间边界已经错了）。 */
            changeEvidence: { status: 'unavailable', capturedAt: null, files: [], truncated: false, note: '执行被中断，未完成结束状态采集' },
            review: normalizeReview(null),
          });
        }
      }
    }
    session.observed.clear();
    session.plan.status = PLAN_STATUS.PAUSED;
    if (session.failure) {
      failSession(session, 'shutdown', observed);
      finishFailure(session);
    } else if (!persist(session.plan)) {
      failSession(session, 'shutdown', observed);
      emit(session.planId, null, null, 'plan_error', session.failure);
    }
  }

  /** 供测试等待当前 plan 跑完。 */
  function waitIdle(timeoutMs = 30000) {
    if (!active) return Promise.resolve();
    const session = active;
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(), timeoutMs);
      const tick = () => {
        if (active !== session) {
          clearTimeout(t);
          return resolve();
        }
        setTimeout(tick, 25);
      };
      tick();
    });
  }

  return { verificationWired, versionTree: gitEvidence?.worktreeTree ? versionTree : null,
    start, stop, cancelTask, retryTask, skipTask, shutdown, activePlanId, activeRunId,
    activeProjectRoot: () => active?.plan.projectRoot ?? null,
    waitIdle, persistenceIssue, writeBlocked, on: (ev, fn) => emitter.on(ev, fn), _diffSnapshots: diffSnapshots };
}
