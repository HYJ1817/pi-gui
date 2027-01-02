/* Planner 路由 + 计划生成（规格 §7 / §8 / §22 / §33 / §34 / §35 / §38 / §40）。
 *
 * 这个文件是「Planner」那一半（生成/编辑计划），**不含执行逻辑** ——
 * 执行全在 scheduler.js。分开的理由见 scheduler.js 头部：换 Planner 不该动执行器。
 *
 * ---------- 计划怎么生成（§7） ----------
 *
 * 用 **pi 适配器 + 独立会话**，而不是复用主聊天的 rpc bridge。
 * 理由很直接：复用主聊天会把「给我拆个计划」这段 prompt 和模型的原始输出
 * 塞进用户正在看的对话里（§11 明确要避免），而且主 pi 进程可能正忙、或者
 * 用户正在另一个项目上聊天。独立会话两个问题都没有，代价只是多起一个进程。
 *
 * ---------- 模型输出永远是不可信输入（§7 / §33） ----------
 *
 * 流程固定是 parse → validate → normalize → reject：
 *   1. 从模型输出里**抽出**第一个完整的 JSON 对象（容忍 ```json 围栏与前后废话）
 *   2. normalizePlan() 做全部校验（id 唯一、依赖存在、无环、agent 存在、cwd 在项目内）
 *   3. 任何一步失败 → 返回 `generation_failed` + 失败原因 + **原始输出**（给诊断区看）
 * 绝不把没校验过的 plan 交给执行器。
 */
import { json, readBody, parseJsonObject } from '../http-utils.js';
import { isSafeSessionId } from '../../lib/session-id.js';
import { createProjectTasks, matchesTaskScope } from './project-tasks.js';
import { randomUUID } from 'node:crypto';
import { appendOpinion, attemptVersion, executionVersion, frozenResult, gateInvalid, gateError, readOpinions, structureVersion, verificationVersion } from './review.js';
import { sameProjectRoot } from './store.js';
import { verificationTarget } from './verifier.js';
import {
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  MAX_DESCRIPTION,
  MAX_REVIEW_NOTE,
  MAX_TITLE,
  PLAN_STATUS,
  REVIEW_STATUS,
  TASK_STATUS,
  TERMINAL_PLAN_STATUS,
  TERMINAL_TASK_STATUS,
  blockedReasonOf,
  normalizePlan,
  normalizeReview,
  planWorkflowState,
  refreshTaskStatuses,
  reviewGateState,
  reviewGateSummary,
  reviewWriteAllowed,
  summarizePlan,
} from './model.js';

const MAX_BODY = 512 * 1024;
// Keep the single segment "project-tasks" available to existing plan IDs.
const PROJECT_TASKS_PATH = '/api/plans/project-tasks/list';
/** 一次反向查询最多回多少条命中（一个会话被几十个任务用过是可能的，
 *  但界面上只需要一个能展开的列表，不需要把整个项目的历史都端上来）。 */
const MAX_RELATION_MATCHES = 50;

/* ---------- 从模型输出里抽 JSON ---------- */

/**
 * 抽第一个完整的 JSON 对象。容忍：
 *   - ```json … ``` 围栏
 *   - 前后有解释性文字
 *   - 字符串里带花括号（按引号状态机扫，不做正则）
 * 抽不到就回 null —— 由调用方报「模型没有返回 JSON」。
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string') return null;
  let src = text.replace(/\r\n/g, '\n').trim();
  // 优先取代码围栏里的内容
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(src);
  if (fence) src = fence[1].trim();

  const start = src.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = src.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate);
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** 给 Planner 的系统指令（§44：任务要独立、不要碎任务、不要编 agent、依赖显式、要有验证）。 */
export function buildPlannerPrompt({ goal, title, agentIds, maxTasks = 8 }) {
  return [
    '你是一个任务规划器。请把下面这个开发目标拆成一组**可独立执行**的任务，并以 JSON 返回。',
    '',
    `目标：${goal}`,
    '',
    '要求：',
    `1. 任务数量控制在 3~${maxTasks} 个之间。不要把一个需求拆成十几个微任务。`,
    '2. 每个任务要足够独立，单个任务内部应该是「一个 agent 一次能做完的一件事」。',
    '3. 最后一个任务应当是验证/收尾性质（跑测试、检查整体结果）。',
    `4. agent 只能从这些里面选：${agentIds.join('、')}。不确定就写 "auto"。`,
    '5. workingDirectory 必须是**相对项目根目录**的路径（如 "." 或 "src"），必须已存在。禁止绝对路径、禁止 ".."。',
    '6. dependsOn 必须显式写出（数组里放前置任务的 id）；没有前置就写空数组。',
    '7. 依赖不能成环，不能依赖自己，至少有一个任务没有前置依赖。',
    '',
    '只输出 JSON，不要任何解释文字。格式：',
    '```json',
    JSON.stringify(
      {
        title: title || '（计划标题）',
        goal: goal,
        tasks: [
          { id: 'inspect', title: '分析现状', description: '具体要做什么', agent: 'auto', workingDirectory: '.', dependsOn: [] },
          { id: 'verify', title: '运行测试验证', description: '跑测试并汇报结果', agent: 'auto', workingDirectory: '.', dependsOn: ['inspect'] },
        ],
      },
      null,
      2
    ),
    '```',
  ].join('\n');
}

export function createPlanner({ runtime, registry, store, scheduler, env = process.env, sessionDir = null, generate = null, sessions = null, verifier = null, executionBlocked = () => false, withConversation = null, taskScope = null }) {
  const generating = new Map();
  function isolationError(cwd) {
    const blocked = executionBlocked(cwd);
    if (!blocked) return null;
    const deny = error => ({ ok: false, code: 'workspace_in_use', error });
    if (blocked.kind === 'provider-update') return deny('智能体提供方正在更新，请稍后重试。');
    if (blocked.kind === 'coordination') return deny('子任务正在协调工作区。请等待子任务及清理结束，再重试。');
    if (blocked.kind === 'sessions') {
      const labels = { ordinary: '普通会话', isolated: '独立会话', child: '子代理', cleaning: '清理中' };
      const counts = Object.entries(labels).filter(([key]) => Number.isSafeInteger(blocked[key]) && blocked[key] > 0)
        .map(([key, label]) => label + ' ' + blocked[key]);
      const steps = [];
      if (blocked.ordinary || blocked.isolated) steps.push('空闲会话也占用工作区。先保存工作，待任务结束后在会话菜单选择「关闭会话」；仅切换会话不会释放占用。');
      if (blocked.child || blocked.cleaning) steps.push('请等待子代理或会话清理完成。');
      if (blocked.unknown) steps.push('无法确认工作区范围，请检查项目目录是否可访问。');
      if (steps.length) return deny((counts.length ? '本项目或同一仓库被占用：' + counts.join('、') + '。' : '') + steps.join(''));
    }
    return deny('暂时无法独占工作区。请检查项目目录是否可访问，并等待其他工作区操作完成后重试。');
  }
  /* ---------- 生成计划 ---------- */

  /** 默认生成器：用 pi 适配器 + 独立会话跑一次，然后严格校验它的输出。 */
  async function defaultGenerate({ goal, title, cwd }) {
    const adapter = registry.get('pi');
    if (!adapter) {
      return { ok: false, error: '本机没有 pi，无法生成计划。可以手工新建计划并添加任务。', raw: null };
    }
    const info = adapter.detect();
    if (!info.available) {
      return { ok: false, error: `pi 不可用：${info.detail}，可以手工新建计划并添加任务。`, raw: null };
    }
    if (!cwd) return { ok: false, error: '还没有选择项目', raw: null };

    const prompt = buildPlannerPrompt({ goal, title, agentIds: registry.ids().filter((id) => id !== 'fake') });
    let collected = '';
    const res = await adapter.start({
      task: { id: 'planner', title: '生成计划' },
      prompt,
      cwd,
      onEvent: (e) => {
        if (e.type === 'agent_output' && e.data && e.data.text) collected += e.data.text + '\n';
      },
      // 计划生成不该拖太久
      timeoutMs: 10 * 60 * 1000,
    });
    const raw = collected.trim() || res.summary || '';
    if (!res.success && !raw) return { ok: false, error: res.error || '生成失败', raw: '' };
    return { ok: true, raw };
  }

  const generateFn = generate || defaultGenerate;

  /**
   * 生成 → 校验 → 归一化。任何一步失败都带上原始输出（§33）。
   * @returns {{ok:true, plan}|{ok:false, error, raw, errors}}
   */
  async function generatePlan({ goal, title }, cwd = runtime.getCurrentCwd()) {
    const blocked = isolationError(cwd);
    if (blocked) return blocked;
    if (!cwd) return { ok: false, error: '还没有选择项目', raw: null, errors: [] };

    let g;
    generating.set(cwd, (generating.get(cwd) || 0) + 1);
    try {
      g = await generateFn({ goal, title, cwd });
    } catch (err) {
      return { ok: false, error: `生成时出错：${err.message}`, raw: null, errors: [] };
    } finally {
      const remaining = generating.get(cwd) - 1;
      if (remaining) generating.set(cwd, remaining); else generating.delete(cwd);
    }
    if (!g.ok) return { ok: false, error: g.error, raw: g.raw || null, errors: [] };

    const parsed = extractJsonObject(g.raw);
    if (!parsed) {
      return { ok: false, error: '模型没有返回可解析的 JSON 计划', raw: g.raw, errors: ['抽不出 JSON 对象'] };
    }
    // A generated draft cannot choose an existing plan's file, including one
    // belonging to a different project.
    const normalized = normalizePlan({ ...parsed, id: undefined, goal: parsed.goal || goal, title: parsed.title || title, source: g.raw }, {
      agentIds: registry.ids(),
      projectRoot: cwd,
    });
    if (!normalized.ok) {
      return { ok: false, error: '模型生成的计划没有通过校验', raw: g.raw, errors: normalized.errors };
    }
    return { ok: true, plan: normalized.plan, warnings: normalized.warnings, raw: g.raw };
  }

  /* ---------- 运行前的可用性检查（§34） ---------- */

  /** 检查计划里用到的 agent 在本机是否可用；不可用的列出来，让用户先换。 */
  function checkAgents(plan) {
    const problems = [];
    for (const t of plan.tasks) {
      const id = t.agent && t.agent !== 'auto' ? t.agent : registry.resolveAuto(null);
      if (!id) {
        problems.push({ taskId: t.id, agent: t.agent, reason: 'no-agent', detail: '本机没有任何可用的 Agent' });
        continue;
      }
      const info = registry.detect(id);
      if (!info || !info.available) {
        problems.push({ taskId: t.id, agent: id, reason: (info && info.reason) || 'unavailable', detail: (info && info.detail) || `${id} 不可用` });
      }
    }
    return problems;
  }

  /* ---------- P7：从任务跳到它的会话 ---------- */

  /**
   * 打开某个 task 某次尝试的会话。
   *
   * 复用**现有的**会话切换（`sessions.switchToTarget` → pi 的 `switch_session`），
   * 不自己加载会话文件 —— 前端的清屏 / 重建历史 / 提问导航全都挂在既有的
   * `afterSessionSwitch()` 上，另起一条加载路径会漏掉那些收尾。
   *
   * 三道闸，都是必须的：
   *   1. **任务不能在跑。** 那条会话文件此刻正被 Agent 进程追加写，主聊天的 pi
   *      切过去会变成两个进程写同一个 jsonl。
   *   2. **会话 id 必须合法**（由 resolveByUuid 挡），且解析出来的会话必须
   *      **属于当前项目**（归属判定在 sessions 里，这里不重写一份）。
   *   3. **找不到就如实说找不到**，不猜、不新建 —— 会话可能已被用户删掉。
   *
   * @param attemptParam 可选：指定第几次尝试。不传则取最近一次**有会话**的尝试
   *                     （最新那次可能因为 Agent 不支持而没关联到会话）。
   */
  async function openTaskSession(plan, taskId, attemptParam, preview = false) {
    const resolve = sessions?.resolveByUuidAsync || sessions?.resolveByUuid;
    if (typeof resolve !== 'function' || typeof sessions.switchToTarget !== 'function') {
      return { ok: false, error: '会话模块没有接入，暂时打不开会话' };
    }
    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: '找不到这个任务' };
    const attempts = Array.isArray(task.attempts) ? task.attempts : [];
    const wanted = Number(attemptParam);
    const attempt =
      Number.isFinite(wanted) && wanted > 0
        ? attempts.find((a) => a.attempt === wanted) || null
        : attempts.slice().reverse().find((a) => a.sessionId) || attempts[attempts.length - 1] || null;
    if (!attempt) return { ok: false, error: '这个任务还没有执行过，没有可打开的会话' };
    if (!attempt.sessionId) {
      return { ok: false, error: '这次执行没有关联会话（所用的 Agent 不提供会话关联）' };
    }
    if (task.status === TASK_STATUS.RUNNING && !preview) {
      return { ok: false, error: '这个任务正在执行，它的会话正被写入。等它结束后再打开。' };
    }
    const cwd = runtime.getCurrentCwd(), generation = runtime.getWorkspaceGeneration?.();
    const scopeCurrent = sessions.captureSwitchScope?.();
    const target = await resolve(attempt.sessionId, plan.projectRoot);
    if (runtime.getCurrentCwd() !== cwd || runtime.getWorkspaceGeneration?.() !== generation
      || (!preview && scopeCurrent && !scopeCurrent()))
      return { ok: false, code: 'stale_workspace', error: '项目已切换，请重新打开关联会话。' };
    if (!target) return { ok: false, error: '关联的会话已经找不到了（可能已被删除或移动）' };
    if (preview) return sessions.historyTarget ? sessions.historyTarget(target) : { ok: false, error: '只读历史暂不可用' };
    const r = await sessions.switchToTarget(target, scopeCurrent);
    if (!r.ok) return { ok: false, error: r.error || '切换会话失败', code: r.code };
    return { ok: true, id: r.id, title: r.title, sessionId: attempt.sessionId, taskId, attempt: attempt.attempt };
  }

  /* ---------- P8-A：写一条 attempt 的人工审阅 ---------- */

  /**
   * 保存 / 清除一次尝试的人工审阅。
   *
   * ---------- 两条最关键的约束 ----------
   *
   * 1. **只用刚 load 出来的 plan，绝不接受请求体里的 tasks。**
   *    前端可能拿着几分钟前的计划副本 —— 那时候这次 attempt 还不存在。
   *    拿它当保存依据，就会把新产生的执行记录整片擦掉。
   *    所以这里只把**那一条 review** patch 进最新 plan，然后整份落盘。
   *
   * 2. **按 attempt 号精确定位，不碰「最后一次尝试」。**
   *    `latestAttempt.review = …` 在「Attempt 1 已完成、Attempt 2 正在跑」时
   *    会改错对象，而且重试之后历史判断会被后来的覆盖。
   *
   * 审阅**只改审阅**：不触发重试、不暂停计划、不动 DAG、不改 task.status、
   * 不调 Agent、不碰 Git（规格 §33）。
   *
   * @returns {{status:number, body:object}} 直接可 json() 的结果
   */
  function writeAttemptReview(planId, taskId, attemptNo, body, cwd) {
    /* 输入校验。全部稳定返回 —— 不让任何一种坏输入走到 500。 */
    if (typeof planId !== 'string' || !planId) {
      return { status: 400, body: { ok: false, error: '缺少 planId' } };
    }
    if (!Number.isInteger(attemptNo) || attemptNo < 1) {
      return { status: 200, body: { ok: false, error: 'attempt 必须是正整数' } };
    }
    const status = body && typeof body.status === 'string' ? body.status : '';
    if (!Object.values(REVIEW_STATUS).includes(status)) {
      return { status: 200, body: { ok: false, error: '审阅状态只能是 pending / accepted / needs_changes' } };
    }
    if (body.note != null && typeof body.note !== 'string') {
      return { status: 200, body: { ok: false, error: '审阅说明必须是纯文本' } };
    }
    const note = typeof body.note === 'string' ? body.note : '';
    /* 后端必须自己校验长度，不能只靠前端限制 —— 前端可以绕过，而且以后
     * 会有别的客户端（脚本 / 别的窗口）直接打这个接口。 */
    if (note.length > MAX_REVIEW_NOTE) {
      return { status: 200, body: { ok: false, error: `审阅说明最多 ${MAX_REVIEW_NOTE} 字` } };
    }
    const expected = body.expectedRevision;
    if (!Number.isInteger(expected) || expected < 0) {
      return { status: 200, body: { ok: false, error: '缺少合法的 expectedRevision（必须是非负整数）' } };
    }

    /* ⚠️ **重新读一次计划，而且从这里到 store.save() 之间不许有 await。**
     *
     * 这不是多余的保险，是并发正确性的关键。请求进入时虽然已经 load 过一次，
     * 但那条路径上夹着一个 `await readBody(...)` —— 于是两个并发请求可以：
     *
     *     A: load(rev=0) → await  ┐
     *     B: load(rev=0) → await  ┘  两个都拿着 rev=0
     *     A: 检查 0===0 ✓ → save(rev=1)
     *     B: 检查 0===0 ✓ → save(rev=1)   ← A 的写入被无声覆盖
     *
     * 「读—改—写」必须在**同一个同步块**里完成，靠 Node 单线程 + 同步的
     * store.save 来保证原子性。中间只要插入一个 await，这个保证就没了。
     *
     * 归属也在这一块里重查一次（§30）：切了项目之后打过来的请求不能靠
     * 「进入时检查过」蒙混过去。 */
    const fresh = store.load(planId);
    const plan = fresh ? fresh.plan : null;
    if (!plan) return { status: 404, body: { ok: false, error: '找不到这个计划' } };
    /* 归属重查必须用**进入这次请求时**解析出的 cwd（scope 优先），与路由入口
     * 的初次检查同一把尺。be951559 把归属判定改造成显式 cwd 参数后漏传了这里，
     * cwd 落 undefined → ownedByCurrentProject 恒 false → 所有审阅写入一律 403，
     * 同项目也写不进（PR CI reviews.cjs 的 C17-F35 成片失败暴露了它）。 */
    if (!ownedByCurrentProject(plan, cwd)) {
      return { status: 403, body: { ok: false, error: '这个计划属于另一个项目，切回那个项目才能操作' } };
    }
    const blocked = scheduler.writeBlocked?.(plan);
    if (blocked) return { status: 409, body: blocked };

    const task = plan.tasks.find((t) => t.id === taskId);
    if (!task) return { status: 200, body: { ok: false, error: '找不到这个任务' } };
    const attempts = Array.isArray(task.attempts) ? task.attempts : [];
    const attempt = attempts.find((a) => a.attempt === attemptNo);
    if (!attempt) {
      /* 正在跑的那次尝试**还没有记录**（attempt 号在开始时就已经涨上去，
       * 而记录是结束时才写的）。这两种情况要分开说，否则用户会以为记录丢了。 */
      if (task.status === TASK_STATUS.RUNNING && task.attempt === attemptNo) {
        return { status: 200, body: { ok: false, error: '这次尝试还在执行，等它结束后再审阅' } };
      }
      return { status: 200, body: { ok: false, error: '找不到这次尝试' } };
    }

    /* 资格判定全在 model.js 的纯函数里（规格 §15），route 只调用不判断。
     * 它只看这条 attempt 自己的历史结论，不看 task 当前状态。 */
    if (attempts.filter(a => a.attempt === attemptNo).length !== 1
        || body.expectedVersion !== undefined && body.expectedVersion !== attemptVersion(plan, task, attempt)) {
      return { status: 409, body: { ok: false, code: 'review-conflict', error: '执行记录已更换，请重新核对。' } };
    }
    const allowed = reviewWriteAllowed(attempt, status);
    if (!allowed.ok) return { status: 200, body: { ok: false, error: allowed.error } };

    /* 乐观并发：前端带回它读到时的 revision，对不上就是别的窗口改过了。
     * **不做 last-write-wins，也不自动合并 note** —— 两条人工判断没有「合并」
     * 这回事，猜一个结果等于替用户做决定。 */
    const cur = normalizeReview(attempt.review);
    if (cur.revision !== expected) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'review-conflict',
          error: '这条审阅记录已经在其他窗口被修改，请重新加载。',
          currentRevision: cur.revision,
        },
      };
    }

    /* 每次成功写入都 +1（包括只改 note、包括把状态改回 pending）。
     * 时间戳由**后端**生成，不信客户端传的值。 */
    const next = {
      status,
      note: status === REVIEW_STATUS.PENDING ? '' : note,
      reviewedAt: status === REVIEW_STATUS.PENDING ? null : Date.now(),
      revision: cur.revision + 1,
    };

    attempt.review = next;

    /* ---------- P11：审阅可能**改变工作流门控** ----------
     * 把某次尝试标成 accepted，依赖这个任务的下游就可能从 blocked（等待人工验收）
     * 变成 ready —— 「人看完了，工作流才继续」。
     *
     * ⚠️ 计划**正在跑**时一个字都不动 execution status：那是 Scheduler 的所有权，
     * 它会用**同一个**纯函数在下一轮重算 —— 这里改了不但白改，还制造两个真相。
     * ⚠️ **绝不自动启动任何东西**：只把 DAG 算对，跑不跑是用户点的事（§十二）。 */
    let gate = null;
    if (plan.status !== PLAN_STATUS.RUNNING) {
      const before = plan.status;
      refreshTaskStatuses(plan);
      const w = planWorkflowState(plan);
      if (w.status !== before) {
        plan.status = w.status;
        /* 回到终态才记 endedAt；离开终态（completed → paused）要清掉，
         * 与 retry 把 plan 拉回 ready 时清 endedAt 是同一条规矩。 */
        plan.endedAt = TERMINAL_PLAN_STATUS.includes(w.status) ? plan.endedAt || Date.now() : null;
      }
      gate = {
        planStatus: plan.status,
        reason: w.reason,
        ready: plan.tasks.filter((t) => t.status === TASK_STATUS.READY).map((t) => t.id),
      };
    }

    try {
      store.save(plan);
    } catch (err) {
      /* 写盘失败必须如实报错。不能出现「内存里改了、盘上没改、却回 ok:true」——
       * 那会让界面显示一个重启后就消失的审阅状态。此刻 plan 是刚从磁盘读出来的
       * 局部对象，所以失败时磁盘内容原样可读。 */
      return { status: 200, body: { ok: false, error: '审阅保存失败，请检查存储后重试。' } };
    }
    /* 只回这一条 review + 它的**工作流后果**，不回整份 plan —— 审阅是高频操作，
     * 每次回几百 KB 的计划没有意义（规格 §32）。前端拿 gate.ready 说
     * 「验收已通过，N 个后续任务已可执行」。 */
    return { status: 200, body: { ok: true, planId: plan.id, taskId, attempt: attemptNo, review: next, gate } };
  }

  /* ---------- HTTP ---------- */

  /**
   * 计划详情的**视图对象**。
   *
   * 只做一件事：把每个 attempt 的 `sessionId` 注解上「这条会话现在还在不在、
   * 叫什么名字」。这样界面一次请求就能把「会话：修复 bridgeRun stale response」
   * 画出来，不用每个 task 各问一次后端（规格 §34 明确要求避免 N+1）。
   *
   * ⚠️ **注解是视图字段，绝不写回 plan 文件。** 写回去等于把「某一次读取时的
   * 结论」当成事实持久化 —— 用户后来把会话恢复了，界面上还会写着「已删除」。
   * 所以这里返回的是一个浅拷贝结构，原 plan 对象一个字节都不动。
   *
   * 没注入 sessions 时（单测）原样返回，行为与 P7 之前一致。
   */
  async function planView(plan, activity) {
    // 与本次读取的计划绑定；会话注解 await 后不能把更新一轮的标识贴给旧视图。
    const executionActive = activity.activePlanId === plan.id;
    const persistenceIssue = gateInvalid(plan) ? { pending: true, code: 'invalid-gate', message: gateError }
      : scheduler.persistenceIssue?.(plan) || null;
    const executionRunId = executionActive ? scheduler.activeRunId?.(plan.id) ?? null : null;
    const resolve = sessions?.resolveManyByUuidAsync || sessions?.resolveManyByUuid;
    const hasSessions = typeof resolve === 'function';
    let found = new Map();
    if (hasSessions) {
      const ids = [];
      for (const t of plan.tasks) {
        for (const a of Array.isArray(t.attempts) ? t.attempts : []) if (a.sessionId) ids.push(a.sessionId);
      }
      try {
        found = await resolve(ids, plan.projectRoot);
      } catch {
        found = new Map(); // 会话目录读不出来不该让计划详情打不开
      }
    }
    const byId = new Map(plan.tasks.map((t) => [t.id, t]));
    const directories = new Map();
    return {
      ...plan,
      structureVersion: structureVersion(plan), executionVersion: executionVersion(plan),
      revisionReady: Boolean(scheduler.verificationWired && verifier?.hasRunning),
      verificationActive: activity.verificationActive,
      busy: activity.busy,
      // Terminal-looking tasks can still belong to a scheduler that is draining.
      executionActive,
      executionRunId,
      persistenceIssue,
      /* P11：Plan 级的门控汇总（`{gated, satisfied, waiting}`）—— **运行时推导**，
       * 与 `plan.status` 一样是视图字段，不落盘，也就不可能有 stale cache（§三十三）。 */
      reviewGateSummary: reviewGateSummary(plan),
      /* P11：`paused` 现在是两种意思（有任务失败 / 等人工验收），界面必须能分开说。
       * 由同一个纯函数给出，前端**不自己重算**（重算就是第二份规则）。 */
      workflowReason: planWorkflowState(plan).reason,
      tasks: plan.tasks.map((t) => {
        /* P11：这个任务的门控状态，以及**为什么停着**。
         * 与下面的 sessionAvailable / verificationRunning 一样是**视图字段，
         * 绝不写回文件**：写回去等于把「某一次读取时的结论」当成事实持久化。
         * 尤其 `blockedReason` 是本轮新加的，落盘就成了第二份真相（§二十一）。 */
        const blocked = blockedReasonOf(t, byId);
        return {
          ...t,
          gateState: reviewGateState(t),
          blockedReason: blocked.reason,
          waitingOn: blocked.waitingOn,
          attempts: (Array.isArray(t.attempts) ? t.attempts : []).map((a) => {
            const out = { ...a, resultVersion: attemptVersion(plan, t, a) };
            if (a.opinions !== undefined) {
              out.opinions = readOpinions(a, out.resultVersion, MAX_REVIEW_NOTE);
              if (!out.opinions) out.opinionsUnconfirmed = true;
            }
            if (hasSessions) {
              if (!a.sessionId) {
                out.sessionAvailable = false;
                out.sessionTitle = '';
              } else {
                const hit = found.get(a.sessionId);
                out.sessionAvailable = Boolean(hit);
                out.sessionTitle = hit ? hit.title : '';
              }
            }
            /* P9：这次验证**此刻是不是由本进程在跑**。
             *
             * 光看落盘的 `status === 'running'` 不够诚实：进程崩过之后磁盘上会
             * 留着一条 running（要等下次启动的 recoverAll 才翻正）。liveness 的
             * 权威是 Verifier 内存里的那张表，所以这里把它注进来 ——
             * 界面据此决定给不给「停止验证」。同样是**视图字段，绝不写回文件**。 */
            if (verifier) out.verificationRunning = activity.verificationActive?.planId === plan.id
              && verifier.isRunning(plan.id, t.id, a.attempt);
            if (verifier?.unconfirmed?.(plan.id, t.id, a.attempt)
                || a.verificationResult?.status === 'running' && !out.verificationRunning) {
              out.verificationUnconfirmed = true;
              out.verificationResult = null;
            } else if (!out.verificationRunning) {
              if (a.verificationResult?.needsConfirmation) out.verificationUnconfirmed = true;
              if (a.verificationSnapshot?.command) {
                const target = verificationTarget(plan, t, a, directories);
                out.verificationVersion = target.rootIdentity && target.cwdIdentity
                  ? verificationVersion(out.resultVersion, a.verificationResult, target) : null;
              }
            }
            return out;
          }),
        };
      }),
    };
  }

  async function payload(plan, extra = {}) {
    const activity = projectActivity(plan.projectRoot);
    return { ok: true, plan: await planView(plan, activity), counts: summarizePlan(plan),
      activePlanId: activity.activePlanId, busy: activity.busy, ...extra };
  }

  function loadPlan(id) {
    const r = store.load(id);
    return r ? r.plan : null;
  }

  /** 计划属于哪个项目 —— 防止 A 项目的计划被 B 项目的界面操作（§35）。 */
  function ownedByCurrentProject(plan, cwd) {
    return sameProjectRoot(plan.projectRoot, cwd);
  }

  function projectActivity(cwd) {
    if (!cwd) return { activePlanId: null, verificationActive: null, busy: false };
    const active = scheduler.activePlanId();
    const verification = verifier?.activeVerification?.();
    // Use the live owner's root even if its file has disappeared or changed.
    const belongs = (source, id) => id && sameProjectRoot(
      source.activeProjectRoot ? source.activeProjectRoot() : loadPlan(id)?.projectRoot, cwd);
    return {
      activePlanId: belongs(scheduler, active) ? active : null,
      verificationActive: belongs(verifier, verification?.planId) ? verification : null,
      busy: Boolean(active || verification || verifier?.hasRunning?.()),
    };
  }

  const projectTasks = createProjectTasks({ taskScope, store, scheduler, verifier });
  async function readTasks(req, res, url, conversationId) {
    if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'Method not allowed' });
    const page = await projectTasks(conversationId, req.headers?.['x-pi-gui-task-scope'], url.searchParams, () => res.destroyed);
    if (res.destroyed) return;
    return json(res, page.ok ? 200 : page.code === 'plans_unavailable' ? 503 : 409, page);
  }

  function staleWorkspace(res) {
    return json(res, 409, { ok: false, code: 'stale_workspace', error: '会话所属工作区不可用。' });
  }

  async function handleScoped(req, res, url) {
    const conversationId = req.headers['x-pi-gui-planner-conversation'];
    if (typeof conversationId !== 'string' || !/^[a-f\d-]{36}$/i.test(conversationId)) return staleWorkspace(res);
    if (url.pathname === PROJECT_TASKS_PATH) return readTasks(req, res, url, conversationId);
    if (!withConversation) return staleWorkspace(res);
    try { return await withConversation(conversationId, scope => handle(req, res, url, scope)); }
    catch (error) {
      /* 只有 scope 解析失败才翻译成 409；handler 内部异常（计划落盘失败、
       * 渲染异常）继续抛给统一错误处理，否则前端会把一次已成功的写入当成
       * 「工作区不可用」并重试。工作区锁仍在 withConversation 的回调内持有，
       * 不能把 handle 挪出去。 */
      if (error?.message === 'stale_workspace' && !res.headersSent)
        return json(res, 409, { ok: false, code: 'stale_workspace', error: '会话所属工作区不可用。' });
      throw error;
    }
  }

  async function handle(req, res, url, scope = null) {
    const pathname = url.pathname;
    const method = req.method;
    const cwd = scope ? scope.cwd : runtime.getCurrentCwd();
    if (pathname === PROJECT_TASKS_PATH) return readTasks(req, res, url, null);
    const generationAtEntry = scope ? null : runtime.getWorkspaceGeneration?.();
    if (!matchesTaskScope(req.headers?.['x-pi-gui-task-scope'], scope || {
      cwd, workspaceEpoch: String(generationAtEntry),
    })) return staleWorkspace(res);

    /* GET /api/agents */
    if (pathname === '/api/agents') {
      if (method !== 'GET') return json(res, 405, { ok: false, error: 'Method not allowed' });
      const agents = registry.list();
      const { activePlanId, busy } = projectActivity(cwd);
      return json(res, 200, {
        ok: true,
        agents,
        available: agents.filter((a) => a.available).map((a) => a.id),
        auto: registry.resolveAuto(null),
        activePlanId, busy,
        hasProject: Boolean(cwd),
      });
    }

    /* /api/plans 与 /api/plans/... */
    if (pathname === '/api/plans' || pathname.startsWith('/api/plans/')) {
      const rest = pathname.replace(/^\/api\/plans\/?/, '');
      const parts = rest ? rest.split('/').filter(Boolean).map(decodeURIComponent) : [];

      /* POST /api/plans/generate */
      if (parts.length === 1 && parts[0] === 'generate') {
        if (method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
        const raw = await readBody(req, MAX_BODY).catch((err) => ({ __err: String(err.message || err) }));
        if (raw && raw.__err) return json(res, 413, { ok: false, error: raw.__err });
        let body;
        try {
          body = parseJsonObject(raw);
        } catch {
          return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
        }
        const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
        if (!goal) return json(res, 400, { ok: false, error: '请先写清楚目标' });

        const r = await generatePlan({ goal, title: typeof body.title === 'string' ? body.title.trim() : '' }, cwd);
        if (!r.ok) {
          // 生成失败不是 500 —— 这是可预期的结果，把原因和原始输出一起给出去
          return json(res, 200, { ok: false, error: r.error, errors: r.errors || [], raw: r.raw || null,
            ...(r.code === 'workspace_in_use' ? { code: r.code } : {}) });
        }
        store.save(r.plan);
        // 生成出来的计划是 **draft**：等用户看过、改过、点了「开始执行」才跑（§8）
        r.plan.status = PLAN_STATUS.DRAFT;
        store.save(r.plan);
        return json(res, 200, await payload(r.plan, { warnings: r.warnings || [], raw: r.raw, agents: checkAgents(r.plan) }));
      }

      /* GET /api/plans/relations?sessionId=…
       *
       * 「这个会话被哪些 task 的哪次尝试用过」—— 反向查询（规格 §5 / §8）。
       *
       * **刻意不维护第二份索引。** 答案直接来自 plan 文件里的 `attempt.sessionId`
       * —— 那是单一真相（规格 §5 明确要求「不要出现 task 说 A、session-index 说 B」
       * 这种两份可漂移的关系）。先按 projectRoot 过滤出当前项目的计划，
       * 再遍历它们的 attempts，返回命中数有上限。
       * 会话正文一个字都不读 —— 只读关系字段。
       *
       * 位置：必须排在下面的 `:id` 处理之前，和 `generate` 同一类特例。 */
      if (parts.length === 1 && parts[0] === 'relations') {
        if (method !== 'GET') return json(res, 405, { ok: false, error: 'Method not allowed' });
        if (!cwd) return json(res, 200, { ok: true, hasProject: false, sessionId: null, matches: [] });
        const sessionId = url.searchParams.get('sessionId') || '';
        // 来自 HTTP 的不可信输入：先按 pi 的字符集挡一道，再拿去找东西
        if (!isSafeSessionId(sessionId)) return json(res, 400, { ok: false, error: '缺少合法的 sessionId' });
        if (scope && scope.sessionId !== sessionId) return json(res, 409, { ok: false, code: 'stale_session' });
        const { plans, broken } = store.list({ projectRoot: cwd, limit: Infinity });
        const matches = [];
        for (const p of plans) {
          for (const t of p.tasks) {
            for (const a of Array.isArray(t.attempts) ? t.attempts : []) {
              if (a.sessionId !== sessionId) continue;
              matches.push({
                planId: p.id,
                planTitle: p.title,
                planStatus: p.status,
                taskId: t.id,
                taskTitle: t.title,
                taskStatus: t.status,
                agent: t.agent,
                attempt: a.attempt,
                startedAt: a.startedAt,
                endedAt: a.endedAt,
                success: Boolean(a.success),
                filesChanged: Array.isArray(a.filesChanged) ? a.filesChanged : [],
              });
            }
          }
        }
        matches.sort((x, y) => (y.startedAt || 0) - (x.startedAt || 0));
        return json(res, 200, {
          ok: true,
          hasProject: true,
          sessionId,
          matches: matches.slice(0, MAX_RELATION_MATCHES),
          partial: Boolean(broken?.length),
          truncated: matches.length > MAX_RELATION_MATCHES,
        });
      }

      /* GET /api/plans  |  POST /api/plans */
      if (parts.length === 0) {
        if (method === 'GET') {
          // A selection outside the first 500 would otherwise be cleared on reload.
          const { plans, broken } = cwd ? store.list({ projectRoot: cwd, limit: Infinity }) : { plans: [], broken: [] };
          return json(res, 200, {
            ok: true,
            hasProject: Boolean(cwd),
            plans: plans.map(p => ({ ...store.summary(p), persistenceIssue: scheduler.persistenceIssue?.(p) || null })),
            broken, partial: Boolean(broken?.length),
            ...projectActivity(cwd),
          });
        }
        if (method === 'POST') {
          if (!cwd) return json(res, 200, { ok: false, error: '还没有选择项目' });
          const raw = await readBody(req, MAX_BODY).catch((err) => ({ __err: String(err.message || err) }));
          if (raw && raw.__err) return json(res, 413, { ok: false, error: raw.__err });
          let body;
          try {
            body = parseJsonObject(raw);
          } catch {
            return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          }
          /* 两种入口：手工空计划（§45），或客户端提交一份完整 plan */
          const incoming = body.plan && typeof body.plan === 'object' ? body.plan : body;
          const normalized = normalizePlan(
            {
              title: incoming.title || '未命名计划',
              goal: incoming.goal || '',
              tasks: Array.isArray(incoming.tasks) ? incoming.tasks : [],
            },
            { agentIds: registry.ids(), projectRoot: cwd }
          );
          if (!normalized.ok) return json(res, 200, { ok: false, error: '计划不合法', errors: normalized.errors });
          normalized.plan.status = PLAN_STATUS.DRAFT;
          store.save(normalized.plan);
          return json(res, 200, await payload(normalized.plan));
        }
        return json(res, 405, { ok: false, error: 'Method not allowed' });
      }

      /* /api/plans/:id 与 /api/plans/:id/<action> */
      const id = parts[0];
      if (id.length > 80) return json(res, 400, { ok: false, error: 'ID 不合法' });
      let expectedCancellation = null;
      if (method === 'POST' && parts.length === 4 && parts[1] === 'tasks' && parts[3] === 'cancel') {
        // 先读请求再取计划，不能拿着读请求之前的旧快照去取消。
        const generation = scope ? null : runtime.getWorkspaceGeneration?.();
        let body;
        try {
          body = parseJsonObject(await readBody(req, 1024));
        } catch {
          return json(res, 400, { ok: false, code: 'invalid_request', error: '取消请求无效。' });
        }
        if (!scope && (cwd !== runtime.getCurrentCwd() || generation !== runtime.getWorkspaceGeneration?.())) {
          return json(res, 409, { ok: false, code: 'stale_workspace', error: '会话所属工作区不可用。' });
        }
        // 兼容旧客户端空请求；给出了条件就必须是完整、有效的一对。
        const keys = Object.keys(body);
        if (keys.length) {
          if (keys.length !== 2 || !Number.isSafeInteger(body.expectedAttempt) || body.expectedAttempt < 0
            || ![TASK_STATUS.PENDING, TASK_STATUS.BLOCKED, TASK_STATUS.READY, TASK_STATUS.RUNNING].includes(body.expectedStatus)) {
            return json(res, 400, { ok: false, code: 'invalid_request', error: '请重新确认任务状态。' });
          }
          expectedCancellation = body;
        }
      }
      if (!cwd) return json(res, 403, { ok: false, error: '还没有选择项目' });
      const plan = loadPlan(id);
      if (!plan) return json(res, 404, { ok: false, error: '找不到这个计划' });
      if (!ownedByCurrentProject(plan, cwd)) {
        return json(res, 403, { ok: false, error: '这个计划属于另一个项目，切回那个项目才能操作' });
      }

      if (parts.length === 1) {
        if (method === 'GET') {
          const result = await payload(plan, { agents: checkAgents(plan) });
          if (!scope && (cwd !== runtime.getCurrentCwd() || generationAtEntry !== runtime.getWorkspaceGeneration?.()))
            return staleWorkspace(res);
          return json(res, 200, result);
        }
        if (method === 'PUT') {
          // 读请求体会让出执行权。读之前快速拒绝，读完后直到写盘的同步段再验一次。
          const generation = scope ? null : runtime.getWorkspaceGeneration?.();
          const editLock = () => {
            if (!scope && (cwd !== runtime.getCurrentCwd() || generation !== runtime.getWorkspaceGeneration?.())) {
              return { ok: false, code: 'stale_workspace', error: '会话所属工作区不可用。' };
            }
            if (scheduler.activePlanId() === plan.id) {
              return { ok: false, error: '计划正在执行，结构已锁定。请先停止再修改。' };
            }
            const blocked = scheduler.writeBlocked?.(plan);
            if (blocked) return blocked;
            if (verifier?.hasRunning?.()) {
              return { ok: false, code: 'verification-active', error: '有独立验证正在运行，请先停止它再修改计划' };
            }
            return null;
          };
          const locked = editLock();
          if (locked) return json(res, 409, locked);
          const raw = await readBody(req, MAX_BODY).catch((err) => ({ __err: String(err.message || err) }));
          if (raw && raw.__err) return json(res, 413, { ok: false, error: raw.__err });
          let body;
          try {
            body = parseJsonObject(raw);
          } catch {
            return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          }
          /* ⚠️ **重新读一次最新计划，再往下走。**
           *
           * 进入 `:id` 分支时已经 load 过一次，但那之后夹着一条
           * `await readBody(...)` —— 磁盘可能已经变了。最典型的场景：
           * 另一个窗口在这段时间里给某个**历史 attempt** 写了一条人工审阅，
           * 而下面「保留历史」用的是那份陈旧快照 ⇒ 刚写进去的审阅被抹掉。
           *
           * 从这次重读到 `store.save()` 之间**没有 await**，所以
           * 「重读 → 合并历史 → 写盘」是一个原子块。这和 Review API 那边
           * 是同一条规矩：读—改—写不能跨异步边界。 */
          const nowLocked = editLock();
          if (nowLocked) return json(res, 409, nowLocked);
          const reread = store.load(plan.id);
          if (!reread) return json(res, 404, { ok: false, error: '找不到这个计划' });
          const disk = reread.plan;

          if (!ownedByCurrentProject(disk, cwd)) return json(res, 409, { ok: false, code: 'stale_workspace' });
          const blocked = scheduler.writeBlocked?.(disk);
          if (blocked) return json(res, 409, blocked);
          // A legacy client may rename once. Even a byte-identical task array
          // is a structural write. The goal is part of the executor prompt.
          const rename = typeof body.title === 'string' && Object.keys(body).every(k => k === 'title' || k === 'expectedStructure');
          const legacyRename = rename && !Object.hasOwn(body, 'expectedStructure') && !Object.hasOwn(disk, 'editRevision');
          if (!legacyRename && body.expectedStructure !== structureVersion(disk)) {
            return json(res, 409, { ok: false, code: 'plan-conflict', error: '另一窗口已修改计划。请保留草稿并核对最新结构。' });
          }
          const saveEdit = async next => {
            next.editRevision = randomUUID();
            try { store.save(next); }
            catch { return json(res, 503, { ok: false, code: 'persistence-failed', error: '计划保存失败，请检查存储后重试。' }); }
            return json(res, 200, await payload(next, { agents: checkAgents(next) }));
          };
          // Do not re-normalize tasks, reset scheduling or rewrite legacy
          // evidence when only the plan label changed.
          if (rename) return saveEdit({ ...disk, title: body.title.slice(0, MAX_TITLE).trim() || '未命名计划' });
          // Reuse the locked, freshly read plan so a scheduler save cannot
          // overwrite an opinion. Never pass these writes to structure editing.
          if (Object.hasOwn(body, 'appendOpinion')) {
            const draft = body.appendOpinion;
            const task = disk.tasks.find(t => t.id === draft?.taskId);
            const matches = task?.attempts.filter(a => a.attempt === draft?.attempt);
            const a = matches?.length === 1 ? matches[0] : null;
            if (!a || !body.expectedStructure || Object.hasOwn(body, 'prepareRevision')
                || !TERMINAL_TASK_STATUS.includes(task.status) || task.attempt !== a.attempt || task.attempts.at(-1) !== a) {
              return json(res, 409, { ok: false, code: 'review-conflict', error: '请核对最新执行结果后再录入结论。' });
            }
            const result = appendOpinion(a, draft, attemptVersion(disk, task, a), MAX_REVIEW_NOTE);
            if (!result.ok) return json(res, result.code === 'invalid-opinion' ? 400 : 409, result);
            try { store.save(disk); }
            catch { return json(res, 503, { ok: false, code: 'persistence-failed', error: '结论保存失败，请检查存储后重试。' }); }
            return json(res, 200, await payload(disk));
          }
          if (Object.hasOwn(body, 'prepareRevision')) {
            const draft = body.prepareRevision;
            if (!scheduler.verificationWired || !verifier?.hasRunning) {
              return json(res, 409, { ok: false, code: 'unavailable', error: '计划与验证互斥尚未接入，无法准备修改。' });
            }
            const task = disk.tasks.find(t => t.id === draft?.taskId);
            const matches = task?.attempts.filter(a => a.attempt === draft?.attempt);
            const a = matches?.length === 1 ? matches[0] : null;
            const opinions = a && readOpinions(a, attemptVersion(disk, task, a), MAX_REVIEW_NOTE);
            const opinionSources = opinions?.filter(o => o.status === 'needs_changes').map(o => o.source);
            if (!frozenResult(a) || !opinions || a.verificationResult?.status === 'running' || a.verificationResult?.needsConfirmation
                || verifier.unconfirmed?.(disk.id, task.id, a.attempt)
                || task.attempt !== a.attempt || task.attempts.at(-1) !== a
                || (a.review.status !== 'needs_changes' && !opinionSources.length) || a.review.revision !== draft.expectedRevision
                || attemptVersion(disk, task, a) !== draft.expectedVersion || body.expectedExecution !== executionVersion(disk)) {
              return json(res, 409, { ok: false, code: 'review-conflict', error: '尝试、意见或后继状态已变化，保留草稿并重新核对。' });
            }
            if (typeof draft.description !== 'string' || !draft.description.trim() || draft.description.length > MAX_DESCRIPTION) {
              return json(res, 400, { ok: false, error: '请填写修改任务，最多 ' + MAX_DESCRIPTION + ' 字。' });
            }
            const prepared = scheduler.retryTask(disk, task.id, { description: draft.description,
              source: { attempt: a.attempt, resultVersion: draft.expectedVersion, review: { ...a.review }, opinionSources, nextAttempt: a.attempt + 1 } });
            if (!prepared.ok) return json(res, 409, prepared);
            return json(res, 200, await payload(disk, { invalidated: prepared.invalidated }));
          }
          const normalized = normalizePlan(
            {
              id: disk.id,
              title: typeof body.title === 'string' ? body.title : disk.title,
              goal: typeof body.goal === 'string' ? body.goal : disk.goal,
              tasks: Array.isArray(body.tasks) ? body.tasks : disk.tasks,
              source: disk.source,
            },
            { agentIds: registry.ids(), projectRoot: cwd }
          );
          if (!normalized.ok) return json(res, 200, { ok: false, error: '计划不合法', errors: normalized.errors });
          const next = normalized.plan;
          next.createdAt = disk.createdAt;
          next.concurrency = disk.concurrency ?? DEFAULT_CONCURRENCY;
          if (disk.tasks.some(t => t.attempts.length && !next.tasks.some(n => n.id === t.id))) {
            return json(res, 409, { ok: false, code: 'plan-conflict', error: '不能删除已有执行历史的任务。' });
          }
          next.status = disk.status === PLAN_STATUS.DRAFT ? PLAN_STATUS.DRAFT : next.status;

          /* 保留原计划的历史信息（createdAt / 已有 attempt）。
           *
           * ⚠️ **这里的判据是「这个任务有没有历史」，不是「它跑过没有」。**
           * 原先写的是 `old.attempt > 0`，于是**被跳过的任务**（skipTask 不涨
           * attempt 号）在用户改一下计划标题再保存后，状态会从 skipped 退回
           * pending —— 一条明确的结论就这么没了。
           * 放宽成「跑过 / 有 attempt 记录 / 已是终态」三个条件任一成立。
           * 放宽的方向是**更保守**（宁可多保留，不可多丢），所以不会引入新的丢失。
           *
           * 注意 `disk` 是**刚刚**重读出来的，而 `next.tasks` 来自请求体 ——
           * 也就是说 **attempts / review / 执行结论一律以磁盘为准**，
           * 前端手里的旧副本覆盖不了它们（规格 §25）。 */
          for (const t of next.tasks) {
            const old = disk.tasks.find((x) => x.id === t.id);
            const hasHistory =
              old && (old.attempt > 0 || (Array.isArray(old.attempts) && old.attempts.length > 0) || TERMINAL_TASK_STATUS.includes(old.status));
            if (hasHistory) {
              t.attempt = old.attempt;
              t.attempts = old.attempts;
              if (old.revisionSource) t.revisionSource = old.revisionSource;
              t.status = old.status;
              t.result = old.result;
              t.error = old.error;
              t.startedAt = old.startedAt;
              t.endedAt = old.endedAt;
            }
          }
          if (typeof body.concurrency === 'number') {
            next.concurrency = Math.min(Math.max(1, Math.floor(body.concurrency)), MAX_CONCURRENCY);
          }
          /* P11：开/关门控会直接改变下游能不能跑 —— 保存时就地重算一次，
           * 免得盘上留下「status=ready 但门控没满足」这种自相矛盾的状态
           * （UI 会同时显示「可以跑」和「等待人工验收」）。
           * 只动 task 状态，**不动 plan 状态**：那是 start / settle 的事，
           * 而且 draft 计划不该因为一次保存就被翻成 ready。 */
          refreshTaskStatuses(next);
          return saveEdit(next);
        }
        if (method === 'DELETE') {
          const blocked = scheduler.writeBlocked?.(plan);
          if (blocked) return json(res, 409, blocked);
          if (scheduler.activePlanId() === plan.id) {
            return json(res, 409, { ok: false, error: '计划正在执行，先停止再删除' });
          }
          /* P9 收口：同 PUT —— 删掉一个正在被验证的计划，会让验证结果无处落盘，
           * 而且界面上再也点不到「停止验证」（那条路要经过这个计划）。 */
          if (verifier && typeof verifier.hasRunning === 'function' && verifier.hasRunning()) {
            return json(res, 409, { ok: false, code: 'verification-active', error: '有独立验证正在运行，请先停止验证再删除计划' });
          }
          store.remove(plan.id);
          return json(res, 200, { ok: true });
        }
        return json(res, 405, { ok: false, error: 'Method not allowed' });
      }

      /* /api/plans/:id/<action> */
      const action = parts[1];

      /* P8-A：attempt 的人工审阅。
       * 路径 `/api/plans/:planId/tasks/:taskId/attempts/:attempt/review`（6 段）。
       * **必须排在上面那条 `method !== 'POST' → 405` 之前** —— 它用的是 PUT。
       * 这与 router.js 里几处「顺序即语义」是同一类坑：漏掉的代价是静默的
       * （请求拿到一个看起来正常但完全不对的响应）。
       *
       * 走到这里时 `plan` 已经是**刚从磁盘读出来的**，并且归属已经校验过
       * （404 / 403 都在上面）。 */
      if (action === 'tasks' && parts.length === 6 && parts[3] === 'attempts' && parts[5] === 'review') {
        if (method !== 'PUT' && method !== 'PATCH') return json(res, 405, { ok: false, error: 'Method not allowed' });
        const raw = await readBody(req, MAX_BODY).catch((err) => ({ __err: String(err.message || err) }));
        if (raw && raw.__err) return json(res, 413, { ok: false, error: raw.__err });
        let body;
        try {
          body = parseJsonObject(raw);
        } catch {
          return json(res, 400, { ok: false, error: '请求体不是合法 JSON' });
        }
        if (!scope && (runtime.getCurrentCwd() !== cwd || generationAtEntry !== runtime.getWorkspaceGeneration?.())) return staleWorkspace(res);
        const r = writeAttemptReview(plan.id, parts[2], Number(parts[4]), body, cwd);
        return json(res, r.status, r.body);
      }

      /* P9：独立验证。
       *   `/api/plans/:planId/tasks/:taskId/attempts/:attempt/verify`      （6 段）启动
       *   `/api/plans/:planId/tasks/:taskId/attempts/:attempt/verify/stop` （7 段）停止
       *
       * 与上面 review 那条同一条理由排在这里：路径尾段是字面量，谁先谁后**就是语义**，
       * 排错会让请求拿到一个「看起来正常但完全不对」的响应。
       *
       * 失败一律 `ok:false` + 稳定 `code` —— 前端 HTTP 层只消费 JSON body
       * （见 public/api.js 的说明），所以「为什么没跑成」必须写在 body 里。
       * 业务规则（能不能跑、跑什么）**只在 Verifier 里判一次**，这里不重复判。 */
      if (action === 'tasks' && parts.length >= 6 && parts[3] === 'attempts' && parts[5] === 'verify') {
        if (method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
        if (!verifier || typeof verifier.start !== 'function') {
          return json(res, 200, { ok: false, code: 'unavailable', error: '验证执行器没有接入' });
        }
        const taskId = parts[2];
        const attempt = Number(parts[4]);
        const base = { planId: plan.id, taskId, attempt };

        if (parts.length === 7) {
          if (parts[6] !== 'stop') return json(res, 404, { ok: false, error: '不认识的验证操作' });
          const r = verifier.stop({ ...base, expectedRun: req.headers?.['x-pi-gui-verification-run'] });
          return json(res, 200, r.ok ? { ok: true, ...base } : { ok: false, code: r.code, error: r.error });
        }
        if (parts.length !== 6) return json(res, 404, { ok: false, error: '不认识的验证操作' });

        const blocked = isolationError(cwd);
        if (blocked) return json(res, 409, blocked);
        const expectedVersion = req.headers?.['x-pi-gui-attempt-version'];
        const r = verifier.start({ ...base, expectedVersion,
          expectedVerification: req.headers?.['x-pi-gui-verification-version'] ?? null,
          checked: req.headers?.['x-pi-gui-verification-checked'] === 'true' }, cwd);
        return json(res, 200, r.ok ? { ok: true, ...base, verification: r.verification } : { ok: false, code: r.code, error: r.error });
      }

      if (method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });

      if (action === 'start') {
        const expected = req.headers?.['x-pi-gui-plan-version'];
        if (plan.tasks.some(t => t.revisionSource?.nextAttempt === t.attempt + 1)
            && (!scheduler.verificationWired || !verifier?.hasRunning || !expected)) {
          return json(res, 409, { ok: false, code: 'unavailable', error: '请确认验证互斥已接入，刷新并重新确认修改版本。' });
        }
        if (expected !== undefined && expected !== executionVersion(plan)) {
          return json(res, 409, { ok: false, code: 'plan-conflict', error: '计划、任务或验收已变化，请刷新并重新确认。' });
        }
        const blocked = isolationError(cwd);
        if (blocked) return json(res, 409, blocked);
        /* 运行前必须确认 agent 可用（§34），不要启动到一半才报 command not found */
        const problems = checkAgents(plan);
        if (problems.length) {
          return json(res, 200, { ok: false, error: '有任务指定的 Agent 在本机不可用，请先换成可用的', problems });
        }
        if (plan.concurrency == null) plan.concurrency = DEFAULT_CONCURRENCY;
        const r = await scheduler.start(plan);
        if (!r.ok) return json(res, 200, { ok: false, error: r.error, code: r.code });
        return json(res, 200, { ok: true, planId: plan.id, activePlanId: projectActivity(cwd).activePlanId });
      }
      if (action === 'stop') {
        // stop() 操作的是全局活动实例。校验到停止必须在同一个同步段内，
        // 否则上一份计划的迟到请求会停掉刚接手执行器的另一份计划。
        const active = scheduler.activePlanId();
        // 兼容旧客户端无条件停止当前计划。轮次只作并发前置条件，
        // 不能替代上游的会话、工作区归属和鉴权检查。
        const expected = req.headers?.['x-pi-gui-planner-run'];
        const matchesRun = expected === undefined || (active === plan.id &&
          typeof expected === 'string' && expected !== '' && expected === scheduler.activeRunId?.(plan.id));
        if ((active && active !== plan.id) || !matchesRun) {
          return json(res, 409, { ok: false, code: 'stale_plan', error: '执行中的计划已变化，请核对后再操作。' });
        }
        const r = scheduler.stop();
        if (!r.ok) return json(res, 200, { ok: false, error: r.error, code: r.code });
        return json(res, 200, { ok: true, planId: plan.id });
      }
      if (action === 'tasks' && parts.length === 4) {
        const taskId = parts[2];
        const taskAction = parts[3];
        if (taskAction === 'retry') {
          const r = scheduler.retryTask(plan, taskId);
          return json(res, r.ok ? 200 : 200, r.ok ? { ok: true, taskId, nextAttempt: r.nextAttempt, invalidated: r.invalidated, plan } : { ok: false, error: r.error, code: r.code });
        }
        if (taskAction === 'cancel') {
          const r = scheduler.cancelTask(plan, taskId, expectedCancellation);
          /* 计划在跑时 Scheduler 改的是 **active.plan**，不是这里这份 load 出来的
           * 副本 —— 所以要回它改过的那一份（r.plan），否则响应的 plan 字段里
           * 任务还停在 pending，与 ok:true 自相矛盾。规则只在 Scheduler 里判断，
           * 路由不做第二次 active 判定。 */
          if (!r.ok) return json(res, r.code === 'stale_task' ? 409 : 200, { ok: false, error: r.error, code: r.code });
          // 取消信号已送到，但本批未保存的结果只能作为附加提示，历史仍取刚读到的磁盘副本。
          const confirmed = r.persistenceIssue ? { ...plan, persistenceIssue: r.persistenceIssue } : r.plan || plan;
          return json(res, 200, { ok: true, taskId, cancelledRunning: r.cancelledRunning, plan: confirmed });
        }
        if (taskAction === 'skip') {
          const r = scheduler.skipTask(plan, taskId);
          return json(res, 200, r.ok ? { ok: true, taskId, blockedDependents: r.blockedDependents, plan: r.plan || plan } : { ok: false, error: r.error, code: r.code });
        }
        /* P7：从任务跳到它的会话（规格 §7）。失败一律 200 + ok:false ——
         * 「这次执行没有关联会话」是**正常结果**，不是错误状态码。 */
        if (taskAction === 'open-session') {
          const r = await openTaskSession(plan, taskId, url.searchParams.get('attempt'), Boolean(scope) || url.searchParams.get('preview') === '1');
          if (scope && r.ok) r.project = { path: cwd, ...(scope.projectName ? { name: scope.projectName } : {}) };
          return json(res, 200, r.ok ? r : { ok: false, error: r.error, code: r.code || '' });
        }
        return json(res, 404, { ok: false, error: `不认识的任务操作：${taskAction}` });
      }
      return json(res, 404, { ok: false, error: '不认识的计划操作' });
    }

    return json(res, 404, { ok: false, error: 'Not found' });
  }

  return {
    handle, handleScoped,
    generatePlan,
    checkAgents,
    /** P7：从任务打开它的会话（也直接暴露给测试）。 */
    openTaskSession,
    /** 供 server.js / projects 判断「现在能不能切项目」（§40）。 */
    activePlanId: () => scheduler.activePlanId(),
    activeWorkspaceRoots: () => [...new Set([
      ...generating.keys(),
      scheduler.activeProjectRoot?.(),
      verifier?.activeProjectRoot?.(),
    ].filter(Boolean))],

    /**
     * 切项目前的闸门：**返回拒绝原因（字符串），可以切就返回 null**。
     *
     * 规则放在这里、而不是写在 server.js 的 `beforeActivate` 里，是为了**可测**：
     * server.js 一 import 就会起服务，测不了；而 `createProjects` 的
     * beforeActivate 机制本身已经有守卫（tests/planner.cjs 的 §40）。
     * server.js 那边只剩一行透传 —— 规则只有这一份。
     *
     * 两条理由、两条文案，分开说：用户需要知道该去停哪一个（停计划还是停验证）。
     */
    projectSwitchBlockReason: () => {
      if (generating.size) return '计划正在生成';
      if (scheduler.activePlanId()) {
        return '当前有任务正在执行。请先停止计划再切换项目 —— 否则任务的输出会归属到说不清的项目上。';
      }
      if (verifier && typeof verifier.hasRunning === 'function' && verifier.hasRunning()) {
        return '当前有独立验证正在运行，请先停止验证再切换项目。';
      }
      return null;
    },
    _internals: { extractJsonObject, buildPlannerPrompt },
    TASK_STATUS,
  };
}
