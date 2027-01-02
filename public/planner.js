import { resourceEl as el } from './ui/resource-dom.js';
import { createIcon } from './ui/icons.js';
/* Planner / Agent 编排面板（P5）。
 *
 * ---------- 这个面板的立场 ----------
 *
 * 这里只投影 Planner 的批处理适配器，不推断 Pi 原生子代理的可用性。
 *
 * ---------- 两件必须说清的事 ----------
 *
 * 1. **Planner 与 Executor 是两个按钮。** 「生成计划」只产出计划，
 *    必须用户看过、改过、点「开始执行」才会跑（规格 §8）。不存在
 *    「一生成就自动开跑」这条路。
 *
 * 2. **取消不是失败。** `cancelled` 用灰色、`failed` 才用红色。用户自己按的停止，
 *    标成红色会让他以为出错了，然后去重试一个刚放弃的任务（规格 §25）。
 *
 * 渲染上和扩展面板一样：**不用 innerHTML**，全走 textContent / createElement。
 * Agent 的 stdout 是不可信输入，必须当文本处理。
 */
import {
  fetchAgents,
  fetchPlans,
  fetchPlan,
  createPlan,
  generatePlan,
  updatePlan,
  deletePlan,
  startPlan,
  stopPlan,
  retryPlanTask,
  cancelPlanTask,
  skipPlanTask,
  openPlanTaskSession,
  updateAttemptReview,
  verifyPlanAttempt,
  stopPlanAttemptVerification,
  gitConversationScope,
} from './api.js';
import { openModal, confirmModal, confirmSurfaceMeta, dismissConfirm } from './ui/modal.js';
import { toast } from './ui/toast.js';
import { sessionDisplayTitle } from './session-title.js';
import { S, ownsWorkspace } from './state.js';
import { onRuntimeChange, runtimeStore } from './runtime-state.js';
import { afterSessionSwitch } from './rpc.js';
import { classicThreadSessionId } from './messages.js';
import { openChangesPanel } from './git.js';
import { openWorkSurface } from './ui/workspace-surface.js';
import { uiText } from './ui-language.js';
import { createSessionBoard } from './session-board.js';
import { matchesBoardRoot } from './session-board-model.js';
import { downstream, evidenceLabel, opinionPanel, revisionText, verificationWarning, versionedAction } from './planner-review.js';
import { createPicker } from './ui/picker.js';

/* ---------- 状态与文案表 ---------- */

const TASK_STATE = {
  pending: { dot: 'dim', label: '等待' },
  blocked: { dot: 'warn', label: '被阻塞' },
  ready: { dot: 'off', label: '就绪' },
  running: { dot: 'on', label: '执行中' },
  success: { dot: 'ok', label: '成功' },
  failed: { dot: 'err', label: '失败' },
  cancelled: { dot: 'dim', label: '已取消' },
  skipped: { dot: 'warn', label: '已跳过' },
  interrupted: { dot: 'warn', label: '被中断' },
};

const PLAN_STATE = {
  draft: { dot: 'off', label: '草稿' },
  ready: { dot: 'off', label: '待执行' },
  running: { dot: 'on', label: '执行中' },
  paused: { dot: 'warn', label: '已暂停' },
  completed: { dot: 'ok', label: '已完成' },
  failed: { dot: 'err', label: '失败' },
  cancelled: { dot: 'dim', label: '已取消' },
};

const dotClass = (meta) => 'ext-dot ' + (meta && meta.dot ? meta.dot : 'dim');

function planBadge(plan) {
  if (plan.persistenceIssue?.pending) return { dot: 'warn', label: '保存未确认' };
  return PLAN_STATE[plan.status] || { label: plan.status };
}

/**
 * Plan 顶部的「下一步」—— 从**后端已有的视图字段**推出现在最该做的一件事（P13）。
 *
 * 返回 `{ kind, text, taskId, action, sub }`；`kind` 只给样式用，`text` 是给
 * 人看的那句话，`action`（`start` / `focus-task` / null）决定右侧给不给按钮。
 *
 * ⚠️ **这是纯展示的判定，一行状态都不改**：不发请求、不重算后端已经算好的东西
 * （`workflowReason` / `gateState` / `blockedReason` / `verificationActive` 全部
 * 直接读）。它做的事等价于「把散在进度行、门控行、任务行里的事实挑一条排最前」。
 *
 * 优先级固定一条，**一次只给一个主焦点**（P13 §六）：
 *
 *   正在验证 > 正在执行 > 失败/被上游卡住 > 等待验收 > 可以执行 > 已完成/已取消 > 普通待执行
 *
 * 次级问题写进 `sub`（「另有 N 个任务等待验收」）—— 把所有问题并列，「下一步」
 * 就又变回一面没有重点的墙。stale / 无效面板不走这里（那是 renderStalePlanner）。
 */
function reviewWarning(text) {
  const warning = el('span', 'planner-rv-warn', text);
  warning.prepend(createIcon('warning'));
  return warning;
}

export function derivePlanAttention(plan) {
  if (!plan || !Array.isArray(plan.tasks)) return null;
  if (plan.persistenceIssue) return { kind: 'persistence', text: plan.persistenceIssue.message, action: null };
  const tasks = plan.tasks;
  const n = (status) => tasks.filter((t) => t.status === status).length;

  /* 1. 有独立验证在跑 —— 它连「开始执行」都会拒绝，先说它。 */
  const va = plan.verificationActive;
  if (va && va.taskId) {
    return {
      kind: 'verification-active',
      text: `正在独立验证 ${va.taskId} · 第 ${va.attempt} 次尝试`,
      taskId: String(va.taskId),
      action: 'focus-task',
    };
  }

  /* 2. 计划正在跑。**不给任何 CTA** —— running 时「开始执行」是误导。 */
  if (plan.status === 'running') {
    const running = n('running');
    return {
      kind: 'running',
      text: running ? `正在执行 ${running} 个任务` : '计划执行中',
      action: null,
    };
  }

  /* 3. 失败优先于「在等验收」：同时存在时，唯一该做的第一件事是处理失败，
   *     把它说成「等待验收」会把人引去点一个根本动不了的按钮。 */
  const bad = tasks.find((t) => t.status === 'failed' || t.status === 'interrupted');
  const waiting = tasks.filter((t) => t.blockedReason === 'waiting-review').length;
  if (bad || plan.status === 'failed') {
    const sub = waiting ? `另有 ${waiting} 个任务等待验收` : '';
    return bad
      ? { kind: 'failed', text: `处理失败任务 ${bad.id}`, taskId: String(bad.id), action: 'focus-task', sub }
      : { kind: 'failed', text: '计划执行失败', action: null, sub };
  }

  /* 4. 被上游卡住（上游没失败，只是没完成）。 */
  const stuck = tasks.find((t) => t.blockedReason && t.blockedReason !== 'waiting-review');
  if (stuck) {
    return { kind: 'blocked', text: `处理被阻塞的任务 ${stuck.id}`, taskId: String(stuck.id), action: 'focus-task' };
  }

  /* 5. 等人工验收。目标任务是**被门控卡住的那条上游**（成功但还没被接受），
   *     不是下游那条 blocked —— 说「验收 downstream」没人知道去点哪儿。 */
  const gs = plan.reviewGateSummary;
  if ((gs && gs.waiting > 0) || plan.workflowReason === 'waiting-review') {
    const target =
      tasks.find((t) => t.reviewGate && t.gateState && t.gateState.required !== false && !t.gateState.satisfied && t.status === 'success') ||
      tasks.find((t) => t.reviewGate && t.gateState && !t.gateState.satisfied);
    return target
      ? { kind: 'waiting-review', text: `验收 ${target.id} 的最新成功结果`, taskId: String(target.id), action: 'focus-task' }
      : { kind: 'waiting-review', text: '有任务等待人工验收', action: null };
  }

  /* 6. 收尾态。**门控数为 0 时不写第二行**（一行「所有门控已通过」比没提示更吵）。 */
  if (plan.status === 'completed') {
    return {
      kind: 'completed',
      text: '计划已完成',
      action: null,
      sub: gs && gs.gated > 0 && gs.satisfied >= gs.gated ? '所有人工门控已通过' : '',
    };
  }
  if (plan.status === 'cancelled') return { kind: 'cancelled', text: '计划已取消', action: null };

  /* 7. 普通待执行（draft/ready，或还没排上队的）。
   *
   * ⚠️ **只数 `status === 'ready'`。** pending 是「依赖还没完成、当前不能启动」——
   * 后端已经把两者分开了，展示层再把 pending 算进「可以执行」就是自己重新解释 DAG：
   * 界面说有 2 个能跑、一点「开始执行」只跑起来 1 个，用户没法解释这个差。
   * （blockedReason 也不排除：那种任务早在第 4 步就被拦下来了。） */
  const runnable = tasks.filter((t) => t.status === 'ready').length;
  if (runnable > 0) return { kind: 'ready', text: `有 ${runnable} 个任务可以执行`, action: 'start' };
  /* ready 计划却数不出一条 ready 任务（上游没跑完 / 数据异常）：按事实说，
   * **不拿 pending 凑数** —— 「有 N 个可以执行」这个数字必须是数出来的。 */
  if (plan.status === 'ready') return { kind: 'ready', text: '计划待执行', action: 'start' };
  if (plan.status === 'paused') return { kind: 'paused', text: '计划已暂停', action: null };
  return { kind: 'idle', text: '没有待执行的任务', action: null };
}


/* ---------- 小工具 ---------- */

/**
 * 面板里的标准按钮。
 *
 * ⚠️ **`btn` 基类必须带上。** styles.css 里只有 `.btn` / `.btn.primary` /
 * `.btn.danger` 这一组规则 —— 裸的 `primary` / `danger` **一个选择器都不匹配**，
 * 会落回浏览器默认的浅色按钮（深色主题下是刺眼的白块）。
 * P7 之前这里传的就是裸类名，那 11 个按钮一直是 UA 默认样式；现在统一在
 * 这里加前缀，新写的调用就不可能再犯。
 *
 * 已经自带完整样式的类（`planner-open-sess` / `planner-rel-btn`）作为修饰符
 * 叠在 `.btn` 上即可：它们在 styles.css 里更靠后，尺寸与配色照样是它们自己的。
 */
function btn(label, cls, onClick) {
  const b = el('button', cls ? 'btn ' + cls : 'btn', label);
  b.type = 'button';
  if (onClick) b.onclick = onClick;
  return b;
}
function fmtDuration(ms) {
  if (!Number.isFinite(ms)) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
}

/** 时间戳 → 本地时间。**真相来自后端**（review.reviewedAt），不拿浏览器本地时间充数 ——
 *  用户可能改了系统时间，或两个窗口在不同时区看到同一条记录。 */
function fmtTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------- P8-C：人工审阅 ----------
 *
 * 一条贯穿全段的语义（与后端 model.js 完全一致）：
 *
 *     执行状态  ≠  人工审阅状态
 *
 * 执行状态（success / failed / cancelled / interrupted）是**机器跑出来什么**；
 * 审阅状态（pending / accepted / needs_changes）是**人认不认这个结果**。
 * 保存审阅永远不改执行状态：不重试、不暂停、不动 DAG、不碰 Git。
 *
 * 这里**不做「验证通过」这类判断**：Agent 说 success、exitCode 0、
 * summary 里写着 tests passed，都**不算**独立验证证据。界面上默认只写
 * 「尚未独立确认」。
 */

const REVIEW_STATE = {
  pending: { cls: 'pending', icon: 'pending', label: '待审阅' },
  accepted: { cls: 'ok', icon: 'check', label: '已接受' },
  needs_changes: { cls: 'warn', icon: 'refresh', label: '需修改' },
};
/** 与后端 MAX_REVIEW_NOTE 对齐。前端 maxlength 只是顺手，**后端才是最终权威**。 */
const REVIEW_NOTE_MAX = 1000;
/** 一个 attempt 的变更文件默认列几个。20 个文件一次铺开会把卡片糊成一面墙；
 *  超出的收进「展开其余 N 个」，**不隐藏**（历史关系仍然保留）。 */
const FILES_PREVIEW = 5;

/**
 * 一次尝试的**稳定执行结论**。
 *
 * 优先 `outcomeStatus`（P8-A 起写入，唯一权威）。老记录（P7 及更早）没有它，
 * 依次退到 `success` 布尔与 `error` 文案里的「取消」线索 —— 那只是为了把历史
 * 渲染得跟以前一样，**任何业务判定都不依赖它**（审阅资格只认 `success`）。
 */
function attemptOutcome(a) {
  const known = ['success', 'failed', 'cancelled', 'interrupted'];
  if (a && known.includes(a.outcomeStatus)) return a.outcomeStatus;
  if (a && a.success === true) return 'success';
  if (/取消/.test(String((a && a.error) || ''))) return 'cancelled';
  return 'failed';
}

/**
 * 归一化一条审阅记录 —— 与后端 `normalizeReview` 同一套语义。
 *
 * 后端已经保证形状，这里再挡一道是为了「夹具 / 升级上来的老数据」：
 * P8-A 之前的 attempt 根本没有 `review` 字段。
 *
 * `pending` 就是「清除」，所以 note / reviewedAt 一律清空 ——
 * 否则会出现「待审阅却带着上次的说明」这种自相矛盾的展示。
 */
function reviewOf(a) {
  const r = a && a.review && typeof a.review === 'object' ? a.review : null;
  const status = r && Object.prototype.hasOwnProperty.call(REVIEW_STATE, r.status) ? r.status : 'pending';
  const revision = Number.isInteger(r && r.revision) && r.revision >= 0 ? r.revision : 0;
  if (status === 'pending') return { status, note: '', reviewedAt: null, revision };
  return {
    status,
    note: typeof r.note === 'string' ? r.note.slice(0, REVIEW_NOTE_MAX) : '',
    reviewedAt: Number.isFinite(r && r.reviewedAt) ? r.reviewedAt : null,
    revision,
  };
}

/** 只有**执行成功**的尝试才允许标「已接受」—— 与后端 `canAcceptAttempt` 同一条规则。
 *  前端只是不让用户点了白点一次；**即使被绕过，后端也会拒绝**。 */
const canAccept = (a) => attemptOutcome(a) === 'success';

/**
 * **折叠头**上那一格「人工验收」—— 纯展示，**只给 renderAttempt 用**。
 * `renderReview` / `reviewSummary` / 审阅资格一概不碰它。
 *
 * 语义与 `reviewSummary` 的审阅分母**同源**（收起时那行摘要必须和展开区说同一件事）：
 *
 *   - `accepted` / `needs_changes` 是**人为做过的标记**，无论执行成败都照实显示
 *     —— 失败那次标「需修改」是合法操作，抹掉它等于丢掉用户刚做的决定；
 *   - `pending` 只对**成功的产出**成立：只有它进人工验收分母。失败 / 取消 / 被中断
 *     没有可验收的产物，写「待审阅」会凭空造出一个待办，还和展开区里
 *     「这次执行没有成功、只能标需修改」自相矛盾。
 *
 * 返回 `null` = 这一格不渲染（执行 / 验证 / 证据三格照常）。
 */
function compactReviewState(a) {
  const st = reviewOf(a).status;
  if (st !== 'pending') return REVIEW_STATE[st];
  return attemptOutcome(a) === 'success' ? REVIEW_STATE.pending : null;
}

/** 验证要求 / 当前任务验证要求 → 一行可读文本。只认 command 与 description 两个键
 *  （与后端 `normalizeVerificationSnapshot` 同一个形状）。 */
function verificationText(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    return s || '';
  }
  if (!v || typeof v !== 'object') return '';
  const c = typeof v.command === 'string' ? v.command.trim() : '';
  if (c) return c;
  const d = typeof v.description === 'string' ? v.description.trim() : '';
  return d || '';
}

/**
 * Plan 顶部的审阅汇总。
 *
 * ⚠️ **只看每个 Task 的「最新一次 attempt」。** 历史 accepted 仍然留在它自己那张
 * Attempt 卡片里，但**不进这个汇总** —— 否则「Attempt 1 成功被接受、Attempt 2 失败」
 * 的任务会同时算作 accepted 和 failed，那个数字就没人能解释了。
 *
 * 「最新」按 `attempt` 号取最大，不按数组顺序 —— 顺序是写入顺序，不是语义。
 *
 * ⚠️ **`failed` / `cancelled` / `interrupted` 必须分开统计。**
 * P8-B 已经把三者区分得很清楚（Scheduler 与 attempt 卡片都分开）：
 *   interrupted = 应用被关掉，不是你的错，重启后可以重试；
 *   cancelled   = 你自己按了停止；
 *   failed      = 真的跑失败了。
 * 汇总这里如果把 interrupted 并进 failed，就等于在计划顶部说「失败 2」——
 * 而那两条里有一条根本不是失败。汇总和明细必须说同一件事。
 */
function reviewSummary(plan) {
  const exec = { success: 0, failed: 0, cancelled: 0, interrupted: 0, none: 0 };
  const rev = { pending: 0, accepted: 0, needs_changes: 0 };
  for (const t of plan.tasks || []) {
    const arr = Array.isArray(t.attempts) ? t.attempts : [];
    if (!arr.length) {
      exec.none++;
      continue;
    }
    const last = arr.reduce((m, a) => (!m || (a.attempt || 0) > (m.attempt || 0) ? a : m), null);
    const outcome = attemptOutcome(last);
    if (outcome === 'success') {
      exec.success++;
      /* 只有「最新一次成功了」的尝试才进人工审阅的分母。
       * 失败 / 取消 / 被中断的最新结果不产生「待审阅」—— 那不是一个待验收的产物。 */
      rev[reviewOf(last).status]++;
    } else if (outcome === 'cancelled') {
      exec.cancelled++;
    } else if (outcome === 'interrupted') {
      exec.interrupted++;
    } else {
      exec.failed++;
    }
  }
  return { exec, rev };
}

/**
 * 从 tasks/attempts 现算 Plan 级汇总（P7 §18/§19）。
 *
 * **不请求新接口、也不缓存**：plan 详情已经带了每条 attempt 的关系字段，
 * 汇总只是去重。这样「汇总」和「明细」永远对得上 —— 如果另开一个接口去算，
 * 两边迟早会出现「上面说 4 个会话、下面只列出 3 个」这种没人能解释的差异。
 *
 * 会话按 id 去重（同一个会话可能被多条 attempt 指向），保留首次出现的那条
 * 上下文（哪个任务、第几次），因为界面上要显示「它属于哪个任务」。
 */
function planRelations(plan) {
  const sessions = new Map();
  const files = new Set();
  for (const t of plan.tasks || []) {
    for (const a of t.attempts || []) {
      if (a.sessionId && !sessions.has(a.sessionId)) {
        sessions.set(a.sessionId, {
          sessionId: a.sessionId,
          title: a.sessionTitle || '',
          available: a.sessionAvailable !== false,
          taskId: t.id,
          taskTitle: t.title,
          attempt: a.attempt,
        });
      }
      for (const p of a.filesChanged || []) files.add(p);
    }
  }
  return { sessions: [...sessions.values()], files: [...files] };
}

/* ---------- SSE 联动 ---------- */

let executionHandler = null;
let taskSessionViewer = null;
export function setTaskSessionViewer(fn) { taskSessionViewer = typeof fn === 'function' ? fn : null; }
// The composition root owns selection. Board links must open history without
// automatically resuming a dormant runtime.
let sessionBoardViewer = null;
export function setSessionBoardViewer(fn) { sessionBoardViewer = typeof fn === 'function' ? fn : null; }
/** 由 app.js 装配：SSE 收到 execution_event 时转给当前打开的面板。 */
export function setExecutionHandler(fn) {
  executionHandler = fn;
}
export function onExecutionEvent(evt) {
  if (executionHandler) executionHandler(evt);
}

/* ---------- 侧栏计数 ---------- */

const incomplete = r => Boolean(r.partial || r.truncated || r.hasMore || r.broken?.length);
// The settings badge outlives the Planner surface. Invalidate both its
// rendered value and any pending read without triggering a workspace read.
let badgeOwner = null;
function clearPlannerBadge() {
  badgeOwner = null;
  const node = document.getElementById('planCount');
  if (!node) return;
  node.textContent = '';
  node.removeAttribute('title');
}
document.addEventListener('pi-gui:git-scope', clearPlannerBadge);
document.addEventListener('pi-gui:workspace-generation', clearPlannerBadge);
onRuntimeChange(() => {
  if (badgeOwner && !badgeOwner()) clearPlannerBadge();
});

function paintBadge(node, r) {
  node.textContent = '';
  if (!r?.ok || !Array.isArray(r.plans)) {
    node.title = '暂时无法读取计划数量';
  } else if (r.hasProject === false) {
    node.title = '尚未选择项目';
  } else if (incomplete(r)) {
    node.textContent = r.plans.length ? r.plans.length + '+' : '…';
    node.title = '仅显示部分计划，数量尚未核实';
  } else {
    const n = r.plans.length;
    node.textContent = n ? String(n) : '';
    node.title = r.activePlanId ? `有 1 个计划正在执行，共 ${n} 个` : `共 ${n} 个计划`;
  }
}

export async function loadPlannerBadge(conversationId = gitConversationScope()) {
  const node = document.getElementById('planCount');
  if (!node || conversationId !== gitConversationScope()) return;
  const valid = badgeOwner = plannerScopeGuard(conversationId);
  const r = await fetchPlans(conversationId);
  if (valid === badgeOwner && valid()) paintBadge(node, r);
}

/* ---------- 主面板 ---------- */

// 仅记住工作区内的导航偏好。Runtime 的工作区可被重新创建，不能只凭路径
// 或会话 id 恢复；Classic 的 workspaceId 是项目摘要，切换代次不作为长期偏好。
function plannerSelectionKey(conversationId) {
  const workspace = conversationId ? runtimeStore.get(conversationId)?.item.workspace
    : S.hasProject && !S.switching && S.legacyOwner;
  const parts = [workspace?.projectId, workspace?.workspaceId];
  if (conversationId) parts.push(workspace?.workspaceEpoch);
  if (!parts.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))) return null;
  return 'pi-gui.selected-plan.v1:' + parts.join(':');
}

function emptyTaskInstruction(task) {
  if (!['ready', 'pending', 'blocked'].includes(task.status) || String(task.description ?? '').trim()) return false;
  const title = String(task.title ?? '').trim();
  return !title || (task.id === 'task-1' && title === '第一个任务') || (/^task-\d+$/.test(task.id) && title === task.id);
}

// Legacy callers can supply a conversation independently of the selected
// session. Preserve that explicit binding, including null for Classic.
export function plannerScopeGuard(conversationId) {
  const generation = S.workspaceGeneration, selected = gitConversationScope();
  const epoch = runtimeStore.backendEpoch();
  const item = () => conversationId && runtimeStore.get(conversationId)?.item;
  const initial = item(), native = initial?.nativeSessionId, hadItem = Boolean(initial);
  const workspace = { ...(conversationId ? initial?.workspace : S.legacyOwner) };
  const cwd = conversationId ? workspace.cwd : S.cwd;
  return () => {
    if (!ownsWorkspace(generation) || selected !== gitConversationScope()) return false;
    const next = item();
    if (conversationId && (epoch !== runtimeStore.backendEpoch() || next?.nativeSessionId !== native
        || next?.archived || next?.deleted || hadItem !== Boolean(next))) return false;
    const now = conversationId ? next?.workspace : S.legacyOwner;
    return cwd === (conversationId ? now?.cwd : S.cwd)
      && ['projectId', 'workspaceId', 'workspaceEpoch'].every(key => workspace[key] === now?.[key]);
  };
}

function matchesTarget(plan, target) {
  if (plan.id !== target.planId) return false;
  if (target.taskId == null) return target.attempt == null && !target.nativeSessionId;
  const tasks = plan.tasks.filter(task => task?.id === target.taskId);
  if (tasks.length !== 1) return false;
  if (target.attempt == null) return !target.nativeSessionId;
  const n = Number(target.attempt);
  if (!Number.isSafeInteger(n) || n < 1 || String(n) !== String(target.attempt)) return false;
  const records = tasks[0].attempts;
  if (!Array.isArray(records)) return false;
  const matches = records.filter(a => a?.attempt === n);
  return matches.length === 1 && (!target.nativeSessionId || matches[0].sessionId === target.nativeSessionId);
}

// An anonymous busy flag must not turn a previously disabled start or retry
// back on merely because the server no longer exposes another project's IDs.
const otherBusy = plan => plan.busy === true && !plan.executionActive && !plan.verificationActive;

// The shell must know synchronously that this navigation was consumed,
// including while the user is deciding whether to discard edits.
let returnFromPlanner = null;
export function requestPlannerReturn({ workspace = false } = {}) {
  if (!returnFromPlanner) return false;
  void returnFromPlanner(workspace);
  return true;
}

/** 可选精确定位 {conversationId, planId, taskId, attempt, nativeSessionId}。
 * 项目任务提供与页面实例无关的 isScopeCurrent() 和 returnToTasks()。 */
export function openPlanner(focus = null) {
  const conversationId = focus?.conversationId === undefined ? gitConversationScope() : focus.conversationId;
  const valid = plannerScopeGuard(conversationId);
  const scopeCurrent = () => valid() && (!focus?.isScopeCurrent || focus.isScopeCurrent());
  if (!scopeCurrent()) return;
  const cwd = conversationId ? runtimeStore.get(conversationId)?.item.workspace?.cwd : S.cwd;
  const inScope = plan => !(focus?.isScopeCurrent || focus?.nativeSessionId) || matchesBoardRoot(plan, cwd);
  const selectionKey = plannerSelectionKey(conversationId);
  let plans = [];
  let agents = [];
  const agentPickers = new Map();
  let agentState = 'loading';
  let current = null; // 当前选中的 plan（完整对象）
  let navigation = 0, selection = 0, editVersion = 0, detailRequest = 0, listRequest = 0;
  let listError = '';
  const pageSize = 100;
  let partial = false, noProject = false, listStart = 0;
  // 只记录用户动过的字段。执行状态、尝试历史、验收结论始终来自后端。
  const edits = new Map(); // null = 计划标题，其他键是 taskId
  const added = new Set();
  const revisionChecks = new Set();
  const pendingPlans = new Set();
  const liveEvents = new Map(); // 每个任务只留最近 40 条
  let runGeneration = 0, settleTimer;
  /* P7 §18/§19：Plan 级汇总的两个展开开关（默认收起，别把详情页撑长）。 */
  let relOpen = false;
  let filesOpen = false;

  /* ---------- P8-C：审阅编辑的临时状态 ----------
   *
   * key = `${planId}:${taskId}:${attempt}`，value = 草稿。
   * **只活在内存里**：不写 localStorage、不写 plan 文件 —— 没点保存就不该持久化
   * 任何东西（§四十五）。关掉面板就没了；换项目时整体清掉，绝不跨项目复用。
   *
   * 之所以按 `planId:taskId:attempt` 而不是「当前展开的那条」做键：
   * 保存是异步的，回来时用户可能已经切到别的 attempt 了。键里带全身份，
   * 响应就只能落回它自己那一条（§三十八）。 */
  const reviewDrafts = new Map();
  const revisions = new Map();
  const opinionDrafts = new Map();
  /** 正在「清除」的 attempt（清除没有草稿，用这个集合做按钮禁用态）。 */
  const clearingReview = new Set();
  /** 文件列表展开过的 attempt（默认只列前几个，避免 20 个文件糊成一面墙）。 */
  const filesExpanded = new Set();
  /** P13-A：Attempt 的展开 / 收起，**只记用户显式点过的那些**。
   *
   * key = `planId:taskId:attempt`（与 reviewDrafts 同一把身份），value = true / false。
   * 没记录的走默认：每条任务只展开**最新一次**（十次尝试的历史不该每次重绘都摊开一面墙）。
   * 用户点过的**不许被重绘改掉** —— 这是 P13 的 Blocker 2。 */
  const attemptOpen = new Map();
  return openWorkSurface('planner', (card, instance) => {
    card.classList.add('wide', 'planner');

    // A → B → A never revives a previously mounted editor.
    let stale = false;
    const plannerAlive = () => !stale && instance.isCurrent() && scopeCurrent();
    function checkScope() {
      if (!stale && !plannerAlive()) renderStalePlanner();
    }
    const offRuntime = conversationId ? onRuntimeChange(checkScope) : null;
    document.addEventListener('pi-gui:git-scope', checkScope);
    document.addEventListener('pi-gui:workspace-generation', checkScope);

    /**
     * 丢弃这个面板实例攒下的全部临时 UI 状态。
     *
     * 四样都属于**旧 workspace**，所以项目一换就该全部作废：
     *   reviewDrafts   未保存的说明（连带 `saving` 标记 —— 不清就会永久停在「正在保存…」）
     *   clearingReview 「正在清除…」的标记
     *   filesExpanded  文件列表的展开状态
     *   attemptOpen    attempt 的展开/收起（P13）—— 展开的是旧项目的卡片，没有保留价值
     *
     * **刻意不写 localStorage / sessionStorage / plan 文件**：这不是「保留跨项目草稿」，
     * 恰恰相反 —— 项目切换就意味着草稿的生命周期结束。
     */
    function dropPlannerState() {
      destroyPickers();
      edits.clear();
      added.clear();
      liveEvents.clear();
      reviewDrafts.clear();
      revisions.clear();
      opinionDrafts.clear();
      clearingReview.clear();
      filesExpanded.clear();
      attemptOpen.clear();
    }
    instance.onDispose(() => {
      if (returnFromPlanner === returnToTasks) returnFromPlanner = null;
      dismissReturn();
      offRuntime?.();
      document.removeEventListener('pi-gui:git-scope', checkScope);
      document.removeEventListener('pi-gui:workspace-generation', checkScope);
      board.dispose();
      clearTimeout(settleTimer);
      setExecutionHandler(null);
      dropPlannerState();
    });

    /**
     * 把面板收成「项目已切换」的样子：丢掉旧状态 + 只留一句提示。
     *
     * ⚠️ **这里绝不调用 `closeModal()`。** modal 只有一个槽位
     * （`public/ui/modal.js` 的 `closeHook`）且没有实例 token —— 从旧实例关掉它
     * 会把**后来打开的新 Planner 一起关掉**。所以旧实例只做两件事：清自己的状态、
     * 把提示写进**自己那份** detailWrap。若 modal 已被新实例重建，旧 detailWrap
     * 早已从文档里摘掉，这些写入是空操作，一个像素都影响不到新面板。
     */
    function renderStalePlanner() {
      if (stale || !instance.isCurrent()) return;
      stale = true;
      if (returnFromPlanner === returnToTasks) returnFromPlanner = null;
      dismissReturn();
      board.leave();
      clearTimeout(settleTimer);
      plans = [];
      agents = [];
      current = null;
      goalInput.value = '';
      goalInput.disabled = genBtn.disabled = emptyBtn.disabled = true;
      clearDiagnostics();
      agentsPane.replaceChildren();
      showTab(0);
      for (const control of toolbar.querySelectorAll('button')) control.disabled = true;
      renderList();
      renderDetail();
    }

    const toolbar = el('div', 'ext-tabs');
    const tabs = el('div');
    let returning = false, draftRevision = 0, savedGoal = '';
    function dismissReturn() {
      if (confirmSurfaceMeta()?.plannerReturn === instance.token) dismissConfirm();
    }
    async function returnToTasks(workspace = false) {
      if (returning || !plannerAlive()) { checkScope(); return; }
      // Leave any open confirmation or task creation dialog in place.
      if (!document.getElementById('confirmLayer').hidden || !document.getElementById('modal').hidden) return;
      const dirty = [];
      const goal = goalInput.value;
      if (goal.trim() && goal.trim() !== savedGoal) dirty.push(uiText('生成目标', 'generation goal'));
      if (edits.size) dirty.push(uiText('计划或任务修改', 'plan or task edits'));
      if (revisions.size) dirty.push(uiText('修改草稿', 'revision drafts'));
      if (opinionDrafts.size) dirty.push(uiText('独立复核草稿', 'independent review drafts'));
      if (reviewDrafts.size) dirty.push(uiText('审阅草稿', 'review drafts'));
      if (dirty.length) {
        // An execution event can update the same plan object in place.
        const plan = current, detail = detailRequest, nav = navigation;
        const version = editVersion, drafts = draftRevision;
        returning = true;
        try {
          const confirmed = await confirmModal({
            title: uiText('放弃未保存的内容？', 'Discard unsaved changes?'),
            message: uiText(`离开计划会丢失未保存的${dirty.join('、')}。`,
              `Leaving the plan will discard your unsaved ${dirty.join(', ')}.`),
            okText: uiText('放弃并返回', 'Discard and return'), cancelText: uiText('取消', 'Cancel'),
            danger: true, meta: { plannerReturn: instance.token },
          });
          if (!plannerAlive()) { checkScope(); return; }
          if (!confirmed) return;
          if (current !== plan || detail !== detailRequest || navigation !== nav || version !== editVersion
              || drafts !== draftRevision || goalInput.value !== goal) {
            toast(uiText('内容已更新，已保留当前编辑。', 'Content changed. Your edits have been kept.'), 'warn');
            return;
          }
        } finally {
          returning = false;
        }
      }
      if (workspace && focus.returnToWorkspace) focus.returnToWorkspace();
      else focus.returnToTasks();
    }
    if (typeof focus?.returnToTasks === 'function') {
      returnFromPlanner = returnToTasks;
      const back = btn(uiText('返回项目任务', 'Back to project tasks'), 'tiny ghost planner-return-tasks', () => returnToTasks());
      back.prepend(createIcon('chevronLeft'));
      toolbar.append(back);
    }
    toolbar.append(tabs);
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', uiText('任务视图', 'Task views'));
    const body = el('div', 'ext-body');
    const plansPane = el('div', 'ext-panel planner-pane');
    const boardPane = el('div', 'ext-panel session-board');
    const agentsPane = el('div', 'ext-panel planner-agents');
    const views = [
      ['Plans', uiText('计划', 'Plans'), plansPane],
      ['Board', uiText('会话看板', 'Session board'), boardPane],
      ['Agents', 'Agent', agentsPane],
    ];
    const board = createSessionBoard(boardPane, {
      conversationId, plannerAlive, onCreated: reload,
      viewSession: locator => sessionBoardViewer?.(locator),
      viewAttempt: (id, task, attempt, stillHere) => {
        if (stillHere && !stillHere()) return;
        void doOpenSession(id, task, attempt, true, stillHere);
      },
      async viewTask(planId, taskId, stillHere, attempt) {
        const target = { planId, taskId, attempt };
        if (current?.id !== planId && !await loadSelection(planId, false, stillHere, target)) return;
        if (!stillHere() || current?.id !== planId) return;
        if (!matchesTarget(current, target)) return toast(uiText('任务已变化，请刷新看板', 'Task changed. Refresh the board.'), 'warn');
        if (attempt != null && !attemptIsOpen(planId, current.tasks.find(t => t.id === taskId), target)) {
          attemptOpen.set(draftKey(planId, taskId, attempt), true);
          renderDetail();
        }
        showTab(0);
        revealTarget(target);
      },
    });
    function showTab(index) {
      views.forEach(([, , pane], i) => {
        const active = i === index;
        const tab = tabs.children[i];
        tab.classList.toggle('on', active);
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        pane.style.display = active ? '' : 'none';
      });
      if (views[index][2] === boardPane) board.enter();
      else board.leave();
    }
    views.forEach(([key, label, pane], i) => {
      const tab = el('button', 'ext-tab', label);
      tab.type = 'button';
      tab.id = 'plannerTab' + key;
      pane.id = 'plannerPanel' + key;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', pane.id);
      pane.setAttribute('role', 'tabpanel');
      pane.setAttribute('aria-labelledby', tab.id);
      tab.onclick = () => showTab(i);
      tab.onkeydown = event => {
        const n = views.length;
        const next = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 };
        if (!Object.hasOwn(next, event.key) || event.isComposing) return;
        event.preventDefault();
        showTab(next[event.key]);
        tabs.children[next[event.key]].focus();
      };
      tabs.append(tab);
      body.append(pane);
    });
    card.append(toolbar, body);
    showTab(0);

    /* ================= 计划列表（左） ================= */

    const listWrap = el('div', 'ext-list planner-list');
    const detailWrap = el('div', 'ext-detail planner-detail');
    const split = el('div', 'ext-split');
    split.append(listWrap, detailWrap);

    const goalInput = el('textarea', 'planner-goal');
    goalInput.oninput = () => { draftRevision++; };
    goalInput.rows = 3;
    goalInput.placeholder = '用一句话写清楚要做什么，例如：给这个项目补完整的登录功能，并跑测试';
    const genBtn = btn('生成计划', 'primary', () => doGenerate());
    const emptyBtn = btn('新建空计划', '', () => doCreateEmpty());
    const bar = el('div', 'planner-bar');
    const barLeft = el('div', 'planner-bar-l');
    barLeft.append(goalInput);
    const barRight = el('div', 'planner-bar-r');
    barRight.append(genBtn, emptyBtn);
    bar.append(barLeft, barRight);

    plansPane.append(bar, split);

    function selectPlan(plan, remember = true) {
      selection++;
      current = plan;
      const index = plan ? plans.findIndex(p => p.id === plan.id) : -1;
      if (index >= 0) listStart = index - index % pageSize;
      if (remember && selectionKey && selectionKey === plannerSelectionKey(conversationId)) {
        try {
          if (!plan) localStorage.removeItem(selectionKey);
          else if (/^[A-Za-z0-9_-]{1,80}$/.test(plan.id)) localStorage.setItem(selectionKey, plan.id);
        } catch { /* 偏好不可用不影响当前操作 */ }
      }
      edits.clear();
      added.clear();
      liveEvents.clear();
      renderList();
      renderDetail();
    }

    // A write changes the authoritative plan before its response is painted.
    // Fence reads already in flight so an older list or detail response cannot
    // restore the pre-write structure while the write is still being handled.
    function invalidatePlannerReads() {
      detailRequest++;
      listRequest++;
    }

    // 切走再切回来（甚至同一 id）也不是原先那次选择。确认后才发请求，
    // 请求期间继续编辑则不让旧响应覆盖新输入。
    async function beginSelection() {
      if (!plannerAlive()) {
        renderStalePlanner();
        return null;
      }
      const nav = ++navigation, version = editVersion;
      const owns = () => plannerAlive() && navigation === nav && version === editVersion;
      if (edits.size && !(await confirmModal({
        title: '放弃未保存的修改？', message: '当前计划的改动还没保存。', okText: '放弃并切换',
      }))) return null;
      return owns;
    }

    const validDetail = (r, id = r?.plan?.id) => r?.ok && id && r.plan?.id === id && Array.isArray(r.plan.tasks) && inScope(r.plan);

    function revealTarget(target) {
      const task = [...detailWrap.querySelectorAll('.planner-task')].find(n => n.dataset.taskId === target.taskId);
      if (!task) return;
      const node = target.attempt == null ? task
        : [...task.querySelectorAll('.planner-attempt')].find(n => n.dataset.attempt === String(target.attempt))
          ?.querySelector('.planner-attempt-toggle');
      if (!node) return;
      if (node === task) node.tabIndex = -1;
      node.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: 'center' });
    }

    function targetError() {
      const notice = el('div', 'ext-empty', uiText('无法核对计划、任务或尝试，请刷新后重试。',
        'Could not verify this plan, task or attempt. Refresh and try again.'));
      notice.setAttribute('role', 'alert');
      notice.append(btn(uiText('重试', 'Retry'), 'tiny ghost', () => openTarget()));
      detailWrap.replaceChildren(notice);
    }

    async function loadSelection(id, restore = false, sourceCurrent = null, target = null) {
      if (sourceCurrent && !sourceCurrent()) return false;
      const owns = await beginSelection();
      const currentSelection = () => owns?.() && (!sourceCurrent || sourceCurrent()) && (!restore || (selectionKey === plannerSelectionKey(conversationId)
        && plans.some(plan => plan.id === id)));
      if (!currentSelection()) { checkScope(); return false; }
      const reselect = current?.id === id ? detailRequest : null;
      const r = await fetchPlan(id, conversationId);
      if (!currentSelection()) { checkScope(); return false; }
      // 同计划重选不能在写入期间更换回执所属的选择，也不能在回执后恢复旧详情。
      // 切到其他计划仍由导航和编辑版本判定，不受原计划写入影响。
      if (reselect !== null && (pendingPlans.has(id) || reselect !== detailRequest)) return false;
      if (!validDetail(r, id) || target && !matchesTarget(r.plan, target)) {
        if (target && target === focus) targetError();
        else toast(target ? '任务已变化，请刷新看板' : r?.error || '读取计划失败，请重试', 'warn');
        return false;
      }
      if (target?.attempt != null) attemptOpen.set(draftKey(id, target.taskId, target.attempt), true);
      selectPlan(r.plan, !restore);
      return true;
    }

    /* ================= 生成 / 新建 ================= */

    async function doGenerate() {
      const goal = goalInput.value.trim();
      if (!goal) {
        toast('先写清楚目标', 'warn');
        return;
      }
      const owns = await beginSelection();
      if (!owns?.()) return;
      genBtn.disabled = true;
      genBtn.textContent = '生成中…';
      try {
        const r = await generatePlan({ goal }, conversationId);
        if (!owns()) {
          if (r.ok && plannerAlive()) void reload();
          return;
        }
        if (!validDetail(r)) {
          // 生成失败不是崩溃：把原因和**原始输出**都摆出来（规格 §33）
          showDiagnostics(r?.error || '计划生成失败', r?.errors || [], r?.raw);
          return;
        }
        clearDiagnostics();
        if (r.plan.goal === goal) savedGoal = goal;
        selectPlan(r.plan);
        await reload();
        if (owns()) toast('计划已生成，确认后再点「开始执行」', 'ok');
      } catch (err) {
        if (owns()) showDiagnostics('生成请求失败：' + err.message, [], '');
      } finally {
        genBtn.disabled = false;
        genBtn.textContent = '生成计划';
      }
    }

    async function doCreateEmpty() {
      const owns = await beginSelection();
      if (!owns?.()) return;
      const goal = goalInput.value.trim();
      try {
        const r = await createPlan({ title: '手工计划', goal, tasks: [{ id: 'task-1', title: '第一个任务', agent: 'auto', workingDirectory: '.', dependsOn: [] }] }, conversationId);
        if (!plannerAlive()) return;
        if (!validDetail(r)) {
          toast(r?.error || '新建失败', 'error');
          return;
        }
        if (owns()) {
          if (r.plan.goal === goal) savedGoal = goal;
          selectPlan(r.plan);
        }
        await reload();
      } catch (err) {
        if (owns()) toast('新建失败：' + err.message, 'error');
      }
    }

    /* ---------- 诊断区 ---------- */

    const diag = el('div', 'planner-diag');
    diag.style.display = 'none';
    plansPane.append(diag);

    function showDiagnostics(message, errors, raw) {
      diag.replaceChildren();
      diag.style.display = '';
      diag.append(el('div', 'ext-sec-head', '计划生成失败'));
      diag.append(el('div', 'planner-diag-msg', message || '生成失败'));
      if (errors && errors.length) {
        const ul = el('ul', 'planner-diag-list');
        for (const e of errors) ul.append(el('li', null, String(e)));
        diag.append(ul);
      }
      if (raw) {
        diag.append(el('div', 'ext-sec-head', 'Planner 的原始输出（不可信文本，仅用于排查）'));
        const pre = el('pre', 'ext-code');
        pre.textContent = String(raw);
        diag.append(pre);
      }
      const acts = el('div', 'ext-acts');
      acts.append(btn('重新生成', 'primary', () => { clearDiagnostics(); doGenerate(); }));
      acts.append(btn('关闭诊断', 'ghost', () => clearDiagnostics()));
      diag.append(acts);
    }
    function clearDiagnostics() {
      diag.replaceChildren();
      diag.style.display = 'none';
    }

    /* ================= 计划列表渲染 ================= */

    function renderList() {
      listWrap.replaceChildren();
      /* 项目已经切走 —— 旧项目的计划列表不该继续摆在这儿（§十九）。 */
      if (!plannerAlive()) {
        listWrap.append(el('div', 'ext-empty', '项目已切换，请重新打开 Planner'));
        return;
      }
      if (noProject) {
        listWrap.append(el('div', 'ext-empty', uiText('尚未选择项目', 'No project selected')));
        return;
      }
      if (listError || partial) {
        const warning = el('div', 'ext-empty', listError ? '读取计划失败：' + listError
          : uiText('部分计划未能读取，数量尚未核实。', 'Some plans could not be loaded. Total unknown.'));
        warning.setAttribute('role', 'status');
        warning.append(btn('重试', 'ghost', () => reload()));
        if (partial) warning.append(btn('检查本机计划存储', 'ghost', () => {
          if (!plannerAlive()) return;
          document.getElementById('navSystem')?.click();
          const details = document.getElementById('system-storage-details');
          if (!details) return;
          details.open = true;
          details.scrollIntoView?.({ block: 'nearest' });
          details.querySelector('#system-plan-inspect')?.focus();
        }));
        listWrap.append(warning);
        if (!plans.length) return;
      }
      const head = el('div', 'ext-sec-head');
      const label = listError ? '上次读取的计划' : partial ? '已读取的计划' : '当前项目的计划';
      head.append(el('span', null, label + '（' + plans.length + '）'));
      listWrap.append(head);
      if (!plans.length) {
        listWrap.append(el('div', 'ext-empty', '还没有计划。上面写个目标点「生成计划」，或者新建一个空计划手工加任务。'));
        return;
      }
      if (plans.length > pageSize) {
        const pager = el('div', 'ext-bar');
        const change = offset => {
          if (!plannerAlive()) return;
          listStart += offset;
          renderList();
          listWrap.scrollTop = 0;
          listWrap.querySelector('.ext-item')?.focus();
        };
        const prev = btn(uiText('上一页', 'Previous'), 'tiny ghost', () => change(-pageSize));
        const next = btn(uiText('下一页', 'Next'), 'tiny ghost', () => change(pageSize));
        prev.disabled = listStart === 0;
        next.disabled = listStart + pageSize >= plans.length;
        pager.append(prev, el('span', 'ext-item-desc', `${listStart + 1}–${Math.min(listStart + pageSize, plans.length)}`), next);
        listWrap.append(pager);
      }
      for (const p of plans.slice(listStart, listStart + pageSize)) {
        const item = el('button', 'ext-item' + (current && current.id === p.id ? ' on' : ''));
        item.type = 'button';
        item.setAttribute('aria-current', current && current.id === p.id ? 'true' : 'false');
        const top = el('div', 'ext-item-top');
        /* ⚠️ 状态文字**不能塞进 `.ext-dot`** —— 那是个 7×7 的圆点：
         * 文字进去会被挤成一个 7px 宽的文字列，渲染成竖排单字（overflow 可见，
         * 所以还叠在标题上）。拆成「圆点 + 文字」两个 span 才读得出来。
         * 这也是 §五十二 的要求：状态不能只靠颜色，必须有文字。 */
        const badge = planBadge(p);
        top.append(el('span', dotClass(badge), ''));
        top.append(el('span', 'ext-item-state', badge.label));
        top.append(el('span', 'ext-name', p.title));
        item.append(top);
        const c = p.counts || {};
        item.append(el('div', 'ext-item-desc', p.persistenceIssue?.pending ? '请核对执行记录' : `${c.total || 0} 个任务 · 成功 ${c.success || 0} · 失败 ${c.failed || 0}${c.cancelled ? ' · 取消 ' + c.cancelled : ''}`));
        if ((p.recoveryNotes || []).length) {
          item.append(el('div', 'ext-item-note', p.recoveryNotes.join('；')));
        }
        item.onclick = () => loadSelection(p.id);
        listWrap.append(item);
      }
    }

    /* ================= 详情渲染 ================= */

    function renderDetail() {
      destroyPickers();
      revisionChecks.clear();
      detailWrap.replaceChildren();
      /* 项目已经切走 —— 这个面板属于旧 workspace，明细不该继续可交互。
       * 收成一句提示就够：把整个 detailWrap 换掉，里面所有按钮（含审阅的）
       * 也就都不在了，旧面板不可能再对旧项目发出任何写操作。 */
      if (!plannerAlive()) {
        dropPlannerState();
        detailWrap.append(el('div', 'ext-empty', '项目已切换，请重新打开 Planner'));
        return;
      }
      if (noProject) {
        detailWrap.append(el('div', 'ext-empty', uiText('请先打开项目。', 'Open a project first.')));
        return;
      }
      if (!current) {
        detailWrap.append(el('div', 'ext-empty', '左侧选一个计划，或先生成一个。'));
        return;
      }
      const plan = current;
      const running = current.status === 'running';
      const pendingSave = Boolean(plan.persistenceIssue?.pending);
      const locked = running || pendingSave;
      const c = countsOf(current);

      /* 头部：标题 + 状态 + 操作 */
      const head = el('div', 'planner-head');
      const title = el('input', 'planner-title');
      title.value = current.title;
      title.disabled = locked;
      title.oninput = () => {
        current.title = title.value;
        markDirty(null, 'title');
      };
      head.append(title);
      const badge = planBadge(plan);
      head.append(el('span', dotClass(badge), ''));
      head.append(el('span', 'planner-head-state', badge.label));
      detailWrap.append(head);

      if (current.goal) detailWrap.append(el('div', 'planner-goal-view', current.goal));

      /* P9 收口：**独立验证在跑时**，开始 / 编辑 / 删除 都会被后端拒（全局互斥）。
       * 前端先禁掉 + 说明原因，免得用户点了才发现「为什么不行」。
       * 后端仍然是最终权威 —— 这只是 UX。 */
      const vActive = current.verificationActive || null;
      const vTip = vActive ? `有独立验证正在运行（${vActive.taskId} 第 ${vActive.attempt} 次），先停止它`
        : '执行资源已占用，请稍后刷新。';
      const lockBtn = (b, start = false) => {
        if (vActive || start && otherBusy(plan)) {
          b.disabled = true;
          b.title = vTip;
        }
        return b;
      };

      const acts = el('div', 'ext-acts');
      if (running && (!pendingSave || plan.executionActive)) {
        acts.append(btn('停止计划', 'danger planner-stop', () => doStop(plan)));
      } else if (!locked) {
        const start = lockBtn(btn('开始执行', 'primary', () => submitPlan(plan, true)), true);
        if (!vActive && !edits.size && plan.workflowReason === 'waiting-review' && !plan.tasks.some(t => t.status === 'ready')) {
          start.disabled = true;
          start.title = '当前没有可执行的任务，请先验收结果。';
          start.classList.add('planner-await-review');
        }
        acts.append(start);
      }
      if (!locked) {
        acts.append(lockBtn(btn('保存修改', edits.size ? 'primary' : '', () => submitPlan(plan, false))));
        acts.append(lockBtn(btn('删除计划', 'danger', () => doDelete(plan))));
      }
      acts.append(btn('刷新', 'ghost', () => refreshCurrent()));
      detailWrap.append(acts);

      /* 进度（规格 §23：状态清晰即可，不画节点连线图） */
      const prog = el('div', 'planner-progress');
      prog.append(el('span', null, pendingSave ? '以下仅统计已保存的记录' : `进度 ${c.success + c.failed + c.cancelled + c.skipped}/${c.total}`));
      if (current.status === 'paused' && !plan.persistenceIssue) {
        // 暂停不等于失败：门控、依赖阻塞和旧版本缺少原因都不能猜成失败。
        const why = current.workflowReason;
        const message = why === 'waiting-review' ? '已暂停：等待人工验收'
          : c.failed ? '已暂停：有任务失败或中断，请选择重试 / 跳过 / 停止'
          : why === 'dependency-blocked' ? '已暂停：请检查任务依赖' : '已暂停';
        prog.append(el('span', 'planner-warn', message));
      }
      /* P11：门控汇总 —— 一眼看到「还有几个在等我」。刻意不造复杂 dashboard（§十九）。 */
      const gs = current.reviewGateSummary;
      if (gs && gs.gated > 0) {
        prog.append(el('span', 'planner-gate-sum', `人工门控 ${gs.satisfied}/${gs.gated} 已通过` + (gs.waiting ? ` · 待验收 ${gs.waiting}` : '')));
      }
      /* 验证在跑时把话说明白（禁用的按钮只靠 title 是发现不了的）。 */
      if (otherBusy(plan)) {
        prog.append(el('span', 'planner-warn', vTip));
      } else if (vActive) {
        prog.append(el('span', 'planner-warn', `有独立验证正在运行（${vActive.taskId} 第 ${vActive.attempt} 次）—— 先停止它，再开始执行 / 编辑 / 删除 / 重试`));
      }
      detailWrap.append(prog);

      /* ---------- P13：下一步 ----------
       *
       * 界面要能一眼回答「现在该干什么」。文案来自 `derivePlanAttention`（纯函数、
       * 只读、只展示），这里只负责画 + 给一个恰当的按钮 —— **不在这里补第二套判定**。
       * running / 已完成这类状态不给 CTA：`开始执行` 会把人往一个必然被拒的按钮上引。 */
      const attention = derivePlanAttention(current);
      if (attention && attention.text) {
        const next = el('div', 'planner-next');
        if (plan.persistenceIssue) next.setAttribute('role', pendingSave ? 'alert' : 'status');
        next.append(el('span', 'planner-next-lbl', plan.persistenceIssue ? '保存状态' : '下一步'));
        next.append(el('span', 'planner-next-text ' + attention.kind, attention.text));
        if (attention.sub) next.append(el('span', 'planner-next-sub', attention.sub));
        if (attention.action === 'start') {
          next.append(lockBtn(btn('开始执行', 'primary', () => submitPlan(plan, true)), true));
        } else if (attention.action === 'focus-task' && attention.taskId) {
          const tid = attention.taskId;
          next.append(
            btn('查看任务', '', () => {
              /* 用 dataset 比对，不把 id 拼进选择器 —— 任务 id 来自模型输出（§G15）。 */
              const node = [...detailWrap.querySelectorAll('.planner-task')].find((n) => n.dataset.taskId === tid);
              if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center' });
            })
          );
        }
        detailWrap.append(next);
      }

      /* ---------- P8-C：执行结果 + 人工审阅汇总 ----------
       *
       * **只看每个任务的「最新一次 attempt」**（§二十六/§二十七）。所以
       * 「Attempt 1 成功且被接受、Attempt 2 失败」的任务算作**失败**，
       * 不会因为历史上曾成功而多算一个「已接受」。历史判断仍然留在它自己那张
       * Attempt 卡片里 —— 那是「那次执行曾经被接受」，与「这个任务现在怎样」是两回事。
       *
       * 这是一个**纯展示的汇总，不是闸门**：needs_changes 再多也不会暂停计划、
       * 不会禁止下游、不会改 DAG（§二十九）。 */
      const sum = reviewSummary(current);
      const sumBox = el('div', 'planner-revsum');
      const row1 = el('div', 'planner-revsum-row');
      row1.append(el('span', 'planner-revsum-k', pendingSave ? '已保存结果' : '执行结果'));
      const parts = [`成功 ${sum.exec.success}`, `失败 ${sum.exec.failed}`];
      if (sum.exec.cancelled) parts.push(`取消 ${sum.exec.cancelled}`);
      /* 「中断」单列 —— **不并进「失败」**。应用被关掉不是跑失败，
       * 重启后还能重试；并进去会让计划顶部说一件明细里没发生的事（§四）。 */
      if (sum.exec.interrupted) parts.push(`中断 ${sum.exec.interrupted}`);
      if (sum.exec.none) parts.push((pendingSave ? '无已存记录 ' : '尚无结果 ') + sum.exec.none);
      row1.append(el('span', 'planner-revsum-v', parts.join(' · ')));
      sumBox.append(row1);
      /* 审阅汇总只在**确实有成功结果**时才出现 —— 否则是一行全零，纯噪声。
       * 分母也只有「最新一次成功」的那些任务：失败/取消/被中断的结果不是待验收的产物。 */
      if (sum.exec.success > 0) {
        const row2 = el('div', 'planner-revsum-row');
        row2.append(el('span', 'planner-revsum-k', '成功结果审阅'));
        row2.append(el('span', 'planner-revsum-v', `已接受 ${sum.rev.accepted} · 需修改 ${sum.rev.needs_changes} · 待审阅 ${sum.rev.pending}`));
        sumBox.append(row2);
      }
      detailWrap.append(sumBox);

      /* ---------- P7 §18/§19：这个目标一共关联了什么 ----------
       *
       * 全部**从 tasks/attempts 现算**，不请求新接口：plan 详情已经带了
       * 每条 attempt 的 sessionId / filesChanged（后端一次性给的，见 planView），
       * 所以这里只是去重汇总 —— 既没有 N+1，也不会出现「汇总和明细对不上」。 */
      const rel = planRelations(current);
      if (rel.sessions.length || rel.files.length) {
        const line = el('div', 'planner-relations');
        if (rel.sessions.length) {
          const b = el('button', 'planner-rel-btn', `关联会话 ${rel.sessions.length}`);
          b.type = 'button';
          b.onclick = () => {
            relOpen = !relOpen;
            renderDetail();
          };
          line.append(b);
        }
        if (rel.files.length) {
          const b = el('button', 'planner-rel-btn', `执行期间涉及 ${rel.files.length} 个文件`);
          b.type = 'button';
          b.onclick = () => {
            filesOpen = !filesOpen;
            renderDetail();
          };
          line.append(b);
        }
        detailWrap.append(line);

        if (relOpen) {
          const box = el('div', 'planner-rel-list');
          for (const s of rel.sessions) {
            const r = el('div', 'planner-rel-row');
            r.append(el('span', 'planner-sess-name', s.title || '（无标题）'));
            r.append(el('span', 'planner-rel-meta', `${s.taskTitle} · 第 ${s.attempt} 次`));
            if (s.available) r.append(btn('打开会话', 'planner-open-sess', () => doOpenSession(current.id, s.taskId, s.attempt)));
            else r.append(el('span', 'planner-sess-gone', '已删除'));
            box.append(r);
          }
          detailWrap.append(box);
        }

        if (filesOpen) {
          const box = el('div', 'planner-rel-list');
          const fl = el('div', 'planner-file-list');
          for (const p of rel.files) fl.append(el('span', 'planner-file', p));
          box.append(fl);
          /* 措辞与 task 级一致：这是「执行期间观察到」的集合，不是归属声明。
           * 完整 diff 仍然走「文件变更」面板 —— 这里**不复制 diff**（规格 §19）。 */
          box.append(el('div', 'ext-item-note', '这些文件在执行期间被观察到有变化（可能也包含其它来源的改动）。diff 请在侧栏「文件变更」里看。'));
          const b = btn('打开文件变更', 'planner-rel-btn', () => {
            openChangesPanel();
          });
          box.append(b);
          detailWrap.append(box);
        }
      }

      /* 任务列表 */
      const tl = el('div', 'planner-tasks');
      for (const t of current.tasks) tl.append(renderTask(t, locked));
      detailWrap.append(tl);

      if (!locked) {
        const add = btn('+ 添加任务', 'ghost', () => {
          const n = current.tasks.length + 1;
          let id = 'task-' + n;
          let i = n;
          while (current.tasks.some((x) => x.id === id)) id = 'task-' + ++i;
          current.tasks.push({ id, title: id, description: '', agent: 'auto', workingDirectory: '.', dependsOn: [], status: 'pending', attempt: 0, attempts: [], result: null, error: '' });
          added.add(id);
          markDirty(id, 'title');
          renderDetail();
        });
        detailWrap.append(add);
      }
    }

    function markDirty(id, field) {
      const first = !edits.size;
      editVersion++;
      if (!edits.has(id)) edits.set(id, new Map());
      edits.get(id).set(field, editVersion);
      // 输入时只更新准备重试的资格，保留焦点、选区和输入法组合文本。
      if (first) for (const check of revisionChecks) check();
      detailWrap.querySelector('.ext-acts button:nth-child(2)')?.classList.add('primary');
      // 未保存的结构修改可能产生可执行任务；保存后仍由后端作最终判定。
      const held = detailWrap.querySelector('.planner-await-review');
      if (held && !otherBusy(current)) {
        held.disabled = false;
        held.title = '';
      }
    }

    /* ================= P8-C：人工审阅 ================= */

    /** 一条紧凑按钮（attempt 行内用）。评审动作全在这里，避免又长又重的按钮。 */
    const miniBtn = (label, cls, onClick) => {
      const b = el('button', 'planner-mini' + (cls ? ' ' + cls : ''), label);
      b.type = 'button';
      if (onClick) b.onclick = onClick;
      return b;
    };

    const draftKey = (planId, taskId, attempt) => `${planId}:${taskId}:${attempt}`;

    /**
     * 按**身份**在当前计划里现查一条 attempt。
     *
     * 不缓存、不认闭包里的旧引用 —— 所有异步回来的响应都靠它重新定位。
     * 「保存 Attempt 1 → 用户切去看 Attempt 2 → 响应回来」时，我们改的是
     * 按 taskId+attempt 查出来的那一条，**碰不到 Attempt 2 的界面**（§三十八）。
     */
    function attemptOf(taskId, attempt) {
      const t = current && (current.tasks || []).find((x) => x.id === taskId);
      const arr = t && Array.isArray(t.attempts) ? t.attempts : [];
      return arr.find((a) => a.attempt === attempt) || null;
    }

    /** 这个路径**现在**还有没有未提交差异。
     *  三值：'changed' / 'clean' / 'unknown' —— git 状态还没加载时不许猜（§二十二）。 */
    function currentChangeState(p) {
      const c = S.changes;
      if (!c || !c.loaded || !c.isRepo) return 'unknown';
      return c.files.some((f) => f && f.path === p) ? 'changed' : 'clean';
    }

    /** 进入编辑态。**点状态按钮不直接保存** —— 用户很可能还要补一句说明（§十一）。 */
    function openEditor(planId, taskId, attempt, status, note) {
      /* 旧 workspace 的面板不许再开编辑态（§十七）。 */
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      const key = draftKey(planId, taskId, attempt);
      // The task shortcut also opens this editor. An existing draft owns its
      // decision, note, in-flight request and conflict baseline.
      if (reviewDrafts.has(key)) {
        renderDetail();
        return;
      }
      const cur = reviewOf(attemptOf(taskId, attempt));
      draftRevision++;
      reviewDrafts.set(key, {
        status,
        note: note != null ? note : cur.note,
        saving: false,
        error: '',
        conflict: false,
        conflictRevision: null,
        expectedRevision: cur.revision,
        expectedVersion: attemptOf(taskId, attempt)?.resultVersion,
      });
      renderDetail();
    }

    function closeEditor(planId, taskId, attempt) {
      draftRevision++;
      reviewDrafts.delete(draftKey(planId, taskId, attempt));
      renderDetail();
    }

    /**
     * 真正发请求 + 处理结果。草稿有无都能走（「清除」就是无草稿那条路）。
     *
     * 三道身份确认，缺一不可：
     *   1. **项目没换**（`plannerAlive()` —— 这个面板实例还属于当前 workspace）
     *   2. 还是同一个计划（`current.id === planId`）
     *   3. 目标 attempt 仍在当前计划里（按 taskId + attempt 现查）
     * 第 1 条不成立时**不清 DOM 就完事**：要先把这个实例的临时状态（草稿 /
     * 清除中 / 文件展开）整体作废，否则 `saving` 标记会让按钮永久停在
     * 「正在保存…」；然后只把面板收成提示，**不 closeModal**（那会误关新面板）。
     * 第 2、3 条不成立时直接丢弃响应、一个字都不写 —— 那是「计划切换 /
     * attempt 身份不匹配」的污染，界面本来就不该动。
     */
    async function submitReview(planId, taskId, attempt, status, note) {
      /* 旧 workspace 的面板不许再发写请求（§十七）。 */
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      const key = draftKey(planId, taskId, attempt);
      const draft = reviewDrafts.get(key);
      const target = attemptOf(taskId, attempt);
      if (!target) {
        toast('这次尝试已经不在当前计划里了，请重新加载', 'warn');
        return;
      }
      /* 乐观并发：用**当前渲染这一版的 revision**，永远不是写死的 0（§三十七）。 */
      const revision = draft?.expectedRevision ?? reviewOf(target).revision;
      const expectedVersion = draft ? draft.expectedVersion : target.resultVersion;

      if (draft) {
        if (draft.saving) return; // 防双击
        draftRevision++;
        draft.saving = true;
        draft.error = '';
        draft.conflict = false;
      } else {
        if (clearingReview.has(key)) return;
        clearingReview.add(key);
      }
      renderDetail();

      let r;
      try {
        r = await updateAttemptReview(planId, taskId, attempt, { status, note, expectedRevision: revision, expectedVersion }, conversationId);
      } catch (err) {
        r = { ok: false, error: err.message || '网络错误' };
      }
      clearingReview.delete(key);

      /* ---- 先确认「还是那个上下文」，再决定要不要碰 DOM ---- */
      /* 项目切走了：**这个实例的临时状态全部作废** —— 包括草稿里的 `saving`
       * 标记，否则按钮会永久停在「正在保存…」。然后只把面板收成提示。
       * **绝不 `closeModal()`** —— 那会把后来打开的新 Planner 一起关掉。 */
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      if (draft && reviewDrafts.get(key) === draft) draft.saving = false;
      if (!current || current.id !== planId || draft && reviewDrafts.get(key) !== draft) return;
      draftRevision++;
      const t2 = attemptOf(taskId, attempt);
      if (!t2) return; // 计划被换成另一份了 —— 宁可不画，也不要画错

      if (t2.resultVersion !== expectedVersion || reviewOf(t2).revision > revision + 1) {
        if (draft) draft.conflict = true;
        renderDetail();
        return;
      }
      if (r && r.ok) {
        /* **只更新目标那一条**，不重置整个 Planner（§三十二）。 */
        t2.review = r.review || { status, note, reviewedAt: Date.now(), revision: revision + 1 };
        reviewDrafts.delete(key);
        renderDetail();
        /* ---------- P11：审阅会改变**工作流门控** ----------
         * 把上游标成接受，下游就可能从 blocked 放行；改回「需要修改」又会重新卡住。
         * 这是**调度后果**，前端不重算那条规则（重算就是第二份真相）——
         * 拉一次详情让后端当权威，顺带拿到新的 plan.status 与 blockedReason。
         * ⚠️ **绝不自动开始执行**：只把状态刷新对，跑不跑是用户点的事（§二十）。 */
        const g = r.gate || null;
        if (g) {
          const n = (g.ready || []).length;
          if (status === 'accepted') toast(n > 0 ? `验收已通过，${n} 个后续任务已可执行` : '验收已保存', 'ok');
          else if (status === 'needs_changes') toast('验收已保存，后续任务继续等待', 'ok');
          else toast('已清除审阅判断', 'ok');
          await refreshCurrent();
          return;
        }
        toast(status === 'pending' ? '已清除审阅判断' : '审阅已保存', 'ok');
        return;
      }

      const d2 = reviewDrafts.get(key);
      if (d2) {
        d2.saving = false;
        if (r && r.code === 'review-conflict') {
          /* 冲突：**不自动重试、不 last-write-wins、不自动合并 note**（§三十五）。
           * 本地输入原样留着，等用户明确点「重新加载」。 */
          d2.conflict = true;
          d2.conflictRevision = Number.isInteger(r.currentRevision) ? r.currentRevision : null;
        } else {
          /* 校验失败 / 保存失败：把后端的原话显示出来，**输入不能丢**（§三十三 / §三十四）。 */
          d2.error = (r && r.error) || '保存失败';
        }
      } else {
        toast((r && r.error) || '清除失败', 'error');
      }
      renderDetail();
    }

    async function doClearReview(planId, taskId, attempt) {
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      const ok = await confirmModal({
        title: '清除这条审阅？',
        message: '判断与说明会一起清掉，回到「待审阅」。执行结果本身不受影响。',
        okText: '清除',
        danger: true,
      });
      if (!ok) return;
      /* 确认框是一个 await —— 那会儿用户可能已经切了项目（§十八）。 */
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      /* 走**同一个 API**：pending 就是「清除」的语义，没有单独的 DELETE 接口，
       * 也不在前端假装删掉（§十二）。 */
      await submitReview(planId, taskId, attempt, 'pending', '');
    }

    /**
     * 一条 attempt 的审阅块。
     *
     * 三态只有 pending / accepted / needs_changes，**刻意不含 verified / rejected /
     * stale / superseded** —— 状态一多，用户就得先学一套词汇才能表达「我认不认」。
     */
    function renderReview(planId, task, a, isRunning) {
      const wrap = el('div', 'planner-rv');
      wrap.append(el('span', 'planner-lbl', '人工审阅'));

      if (isRunning) {
        /* 正在跑的那一次**还没有历史记录**（attempt 号在开始时涨上去，记录是结束时写的），
         * 此刻没有可审阅的对象 —— 所以不发请求、不给按钮，直接说明（§九）。 */
        wrap.append(el('span', 'planner-rv-hint', '任务仍在执行，完成后可进行人工审阅'));
        return wrap;
      }

      const key = draftKey(planId, task.id, a.attempt);
      const draft = reviewDrafts.get(key);
      const saved = reviewOf(a);

      if (!draft) {
        /* ---------- 展示态 ---------- */
        const meta = REVIEW_STATE[saved.status];
        const line = el('div', 'planner-rv-view');
        /* **状态必须有文字**，不能只靠颜色区分（§五十二）。 */
        const state = el('span', 'planner-rv-state ' + meta.cls, meta.label);
        state.prepend(createIcon(meta.icon));
        line.append(state);
        if (saved.reviewedAt) line.append(el('span', 'planner-rv-time', fmtTime(saved.reviewedAt)));
        wrap.append(line);
        if (saved.note) wrap.append(el('div', 'planner-rv-note', saved.note));
        if (current.persistenceIssue?.pending) return wrap;

        const acts = el('div', 'planner-rv-acts');
        if (clearingReview.has(key)) {
          acts.append(el('span', 'planner-rv-hint', '正在清除…'));
        } else if (saved.status === 'pending') {
          /* 「接受本次结果」只给执行成功的尝试 —— 与后端同一条规则。
           * 失败 / 取消 / 被中断的**只有「需要修改」**（§八）。 */
          if (canAccept(a)) acts.append(miniBtn('接受本次结果', 'primary', () => openEditor(planId, task.id, a.attempt, 'accepted')));
          acts.append(miniBtn('需要修改', '', () => openEditor(planId, task.id, a.attempt, 'needs_changes')));
        } else {
          acts.append(miniBtn('修改判断', '', () => openEditor(planId, task.id, a.attempt, saved.status, saved.note)));
          acts.append(miniBtn('清除', '', () => doClearReview(planId, task.id, a.attempt)));
        }
        wrap.append(acts);
        const returned = saved.status === 'needs_changes' || a.opinions?.some(o => o.status === 'needs_changes');
        if ((returned && task.attempt === a.attempt && !opinionDrafts.has(key)) || revisions.has(key)) {
          renderRevision(wrap, task, a, key, saved);
        }
        return wrap;
      }

      /* ---------- 编辑态 ---------- */
      const pick = el('div', 'planner-rv-pick');
      const mkPick = (value, label, icon) => {
        const b = el('button', 'planner-rv-opt' + (draft.status === value ? ' on' : ''), label);
        b.prepend(createIcon(icon));
        b.type = 'button';
        b.disabled = Boolean(draft.saving);
        b.onclick = () => {
          draftRevision++;
          draft.status = value;
          renderDetail();
        };
        return b;
      };
      if (canAccept(a)) pick.append(mkPick('accepted', '接受本次结果', 'check'));
      pick.append(mkPick('needs_changes', '需要修改', 'refresh'));
      wrap.append(pick);

      wrap.append(el('div', 'planner-lbl planner-rv-lbl2', '说明'));
      const counter = el('div', 'planner-rv-count');
      const ta = el('textarea', 'planner-rv-note-in');
      ta.rows = 3;
      ta.maxLength = REVIEW_NOTE_MAX;
      ta.value = draft.note;
      ta.disabled = Boolean(draft.saving);
      ta.placeholder = '写一句判断依据（可选）';
      ta.oninput = () => {
        draftRevision++;
        draft.note = ta.value;
        counter.textContent = ta.value.length + ' / ' + REVIEW_NOTE_MAX;
      };
      counter.textContent = draft.note.length + ' / ' + REVIEW_NOTE_MAX;
      wrap.append(ta, counter);

      const acts = el('div', 'planner-rv-acts');
      const saveLabel = draft.saving ? '正在保存…' : draft.error ? '重试' : '保存';
      const save = miniBtn(saveLabel, 'primary', () => submitReview(planId, task.id, a.attempt, draft.status, draft.note));
      save.disabled = Boolean(draft.saving || current.persistenceIssue?.pending);
      acts.append(save);
      if (!draft.saving) {
        /* 冲突时不提供「取消」这个逃生口之外的静默路径 —— 用户要么重新加载，
         * 要么继续编辑，两条路都是明确的。 */
        const cancel = miniBtn('取消', '', () => closeEditor(planId, task.id, a.attempt));
        acts.append(cancel);
      }
      wrap.append(acts);

      if (draft.conflict) {
        const box = el('div', 'planner-rv-msg err');
        box.append(el('div', null, '这条审阅已经在其他窗口被修改。你写的内容还留着 —— 点「重新加载」会拿服务端最新的那一版覆盖它。'));
        box.append(miniBtn('重新加载', '', () => {
          // 只有成功读回同一条审阅才能替换本地草稿，503 或在途新输入不算。
          const { note, status } = draft;
          refreshCurrent(() => {
            if (reviewDrafts.get(key) === draft && draft.note === note && draft.status === status && attemptOf(task.id, a.attempt)) {
              reviewDrafts.delete(key);
            }
          });
        }));
        wrap.append(box);
      } else if (draft.error) {
        wrap.append(el('div', 'planner-rv-msg err', '保存失败：' + draft.error));
      }
      return wrap;
    }

    /* ================= P9：独立验证 =================
     *
     * 与 P8 的「人工审阅」是**两件事**，界面上也分开显示：
     *
     *     独立验证   Pi GUI 真的跑了一遍那条命令 —— 这是**机器证据**
     *     人工审阅   我认不认这个结果 —— 这是**人的判断**
     *
     * 所以「验证通过 + 待审阅」和「验证失败 + 已接受」都是合法组合。
     * 验证通过**不会**自动 accepted（要人来点），验证失败也**不会**自动重试。
     */

    const VERIFY_STATE = {
      running: { cls: 'run', label: '正在验证…' },
      passed: { cls: 'ok', label: '通过' },
      failed: { cls: 'err', label: '失败' },
      interrupted: { cls: 'warn', label: '已中断' },
    };

    function canRecord(task, a) {
      return a.resultId && a.agent && a.agent !== 'auto' && a.resultVersion && a.resultTree
        && !a.opinionsUnconfirmed && task.attempt === a.attempt
        && ['success', 'failed', 'cancelled', 'interrupted', 'skipped'].includes(task.status);
    }

    function renderOpinions(row, task, a) {
      const plan = current, key = draftKey(plan.id, task.id, a.attempt);
      const draft = opinionDrafts.get(key);
      const count = a.opinions?.length || 0;
      const reason = !canRecord(task, a) || !plan.structureVersion || draft && draft.version !== a.resultVersion
        ? '本次结果已变化或版本未核实，请保留输入并核对。'
        : count >= 2 ? '已有两条结论，请保留输入并核对。'
          : plan.executionActive || plan.verificationActive || plan.persistenceIssue?.pending
            ? '当前无法写入，请稍后核对。' : '';
      if (!draft && reason && !count && !a.opinionsUnconfirmed) return;
      const owns = () => plannerAlive() && current === plan && opinionDrafts.get(key) === draft;
      const change = () => { draftRevision++; };
      const open = () => {
        if (!owns() || reason) return;
        opinionDrafts.set(key, { source: '', note: '', version: a.resultVersion });
        change();
        renderDetail();
        const target = [...detailWrap.querySelectorAll('.planner-attempt')].find(n =>
          n.dataset.taskId === task.id && n.dataset.attempt === String(a.attempt));
        target?.querySelector('.planner-opinion-source')?.focus();
      };
      const cancel = () => {
        if (!owns() || draft.saving) return;
        opinionDrafts.delete(key);
        change();
        renderDetail();
      };
      const save = async status => {
        if (!owns() || reason || draft.saving || pendingPlans.has(plan.id)) return;
        draft.saving = true;
        pendingPlans.add(plan.id);
        change();
        renderDetail();
        try {
          const result = await updatePlan(plan.id, { expectedStructure: plan.structureVersion,
            appendOpinion: { taskId: task.id, attempt: a.attempt, expectedVersion: draft.version,
              expectedCount: count, source: draft.source, note: draft.note, status } }, conversationId);
          if (!plannerAlive() || opinionDrafts.get(key) !== draft) return;
          if (!validDetail(result, plan.id)) {
            draft.error = result?.error || '录入结果未确认，请刷新核对。';
            draft.conflict = ['review-conflict', 'plan-conflict'].includes(result?.code);
          } else {
            opinionDrafts.delete(key);
            if (current?.id === plan.id) await refreshCurrent();
          }
        } catch {
          draft.error = '录入结果未确认，请刷新核对。';
        } finally {
          draft.saving = false;
          pendingPlans.delete(plan.id);
          change();
          if (plannerAlive() && current?.id === plan.id) renderDetail();
        }
      };
      const refresh = () => {
        if (owns() && !draft.saving) void refreshCurrent(() => { draft.error = ''; draft.conflict = false; });
      };
      row.append(opinionPanel({ attempt: a, draft, reason, btn, open, cancel, save, change, refresh }));
    }

    function renderRevision(wrap, task, attempt, key, saved) {
      const plan = current, draft = revisions.get(key);
      const available = plan.revisionReady && canRecord(task, attempt)
        && plan.executionVersion && plan.structureVersion;
      const reason = () => !available ? '执行者、版本或互斥条件未核实，无法准备修改。'
        : plan.busy || plan.executionActive || plan.verificationActive || attempt.verificationUnconfirmed
          ? '执行或验证状态尚未解除，请先核对。'
          : edits.size ? '请先保存计划修改。' : '';
      if (!draft) {
        const button = miniBtn('带意见生成修改草稿', 'planner-revision-new', () => {
          if (!plannerAlive() || current !== plan || reason() || revisions.has(key)) return;
          const text = revisionText(task, attempt, saved);
          revisions.set(key, { text, review: saved.revision, version: attempt.resultVersion,
            structure: plan.structureVersion, execution: plan.executionVersion, saving: false });
          draftRevision++;
          renderDetail();
          const target = [...detailWrap.querySelectorAll('.planner-attempt')].find(n =>
            n.dataset.taskId === task.id && n.dataset.attempt === String(attempt.attempt));
          target?.querySelector('.planner-revision-current')?.focus();
        });
        const hint = el('div', 'planner-rv-hint');
        hint.style.fontSize = 'var(--ui-font-caption)';
        const validate = () => {
          hint.textContent = reason();
          button.disabled = Boolean(hint.textContent);
          hint.hidden = !button.disabled;
        };
        revisionChecks.add(validate);
        validate();
        wrap.append(button, hint);
        return;
      }
      const stale = saved.revision !== draft.review || attempt.resultVersion !== draft.version
        || plan.structureVersion !== draft.structure || plan.executionVersion !== draft.execution;
      const affected = downstream(plan, task.id);
      const gate = task.reviewGate ? '仍需人工验收。' : '本任务未启用验收门控。';
      wrap.append(el('div', 'planner-rv-note', gate + (affected.length
        ? '以下后继将等待新结果，已完成的需重新执行：' + affected.join('、') : '没有后继任务。') +
        ' 保留旧尝试和意见，不回滚文件。准备后仍需手动开始。'));
      const input = el('textarea', 'planner-rv-note-in planner-revision-current');
      input.setAttribute('aria-label', '修改任务草稿');
      input.rows = 5;
      input.value = draft.text;
      input.disabled = draft.saving;
      const actions = el('div', 'planner-rv-acts');
      const message = el('div', 'planner-rv-msg err');
      message.style.fontSize = 'var(--ui-font-caption)';
      message.setAttribute('role', 'status');
      const prepare = miniBtn('保存并准备重试', 'primary planner-revision-prepare', async () => {
        if (!plannerAlive() || current !== plan || draft.saving || pendingPlans.has(plan.id)
            || revisions.get(key) !== draft || prepare.disabled || edits.size) return;
        const version = editVersion, nav = navigation, owner = selection;
        invalidatePlannerReads();
        draft.saving = true;
        pendingPlans.add(plan.id);
        draftRevision++;
        renderDetail();
        try {
          const result = await updatePlan(plan.id, { expectedStructure: draft.structure, expectedExecution: draft.execution,
            prepareRevision: { taskId: task.id, attempt: attempt.attempt, description: draft.text,
              expectedVersion: draft.version, expectedRevision: draft.review } }, conversationId);
          if (!plannerAlive() || revisions.get(key) !== draft) return;
          if (!validDetail(result, plan.id)) {
            draft.error = result?.error || '准备结果未确认，请刷新核对。';
          } else {
            revisions.delete(key);
            if (owner !== selection || current?.id !== plan.id) return;
            if (current.structureVersion === draft.structure) {
              if (!acceptSavedDetail(result.plan, version)) return;
            } else if (current.structureVersion !== result.plan.structureVersion) {
              toast('重试已准备，计划又有变化，请刷新核对。', 'warn');
              return;
            }
            toast('已准备重试，尚未执行。请核对计划后手动开始。', 'ok');
            void reload();
          }
        } catch {
          draft.error = '准备结果未确认，请刷新核对。';
        } finally {
          draft.saving = false;
          pendingPlans.delete(plan.id);
          draftRevision++;
          if (plannerAlive() && current?.id === plan.id && owner === selection) {
            renderAfterSave();
            if (!revisions.has(key) && navigation === nav && editVersion === version) {
              const node = [...detailWrap.querySelectorAll('.planner-task')].find(n => n.dataset.taskId === task.id);
              node?.querySelector('.planner-task-desc')?.focus();
            }
          }
        }
      });
      const cancel = miniBtn('放弃修改草稿', '', () => {
        if (draft.saving || revisions.get(key) !== draft) return;
        revisions.delete(key);
        draftRevision++;
        renderDetail();
      });
      cancel.disabled = draft.saving;
      const validate = () => {
        const error = stale ? '原意见或计划已变化，请复制保留本稿并重新核对。'
          : reason() || (!draft.text.trim() || draft.text.length > 8000 ? '请填写 1 至 8000 字的修改任务。' : '');
        message.textContent = error || draft.error || '';
        message.hidden = !message.textContent;
        prepare.disabled = draft.saving || Boolean(error);
      };
      input.oninput = () => { draft.text = input.value; draftRevision++; validate(); };
      if (!draft.saving) revisionChecks.add(validate);
      validate();
      actions.append(prepare, cancel);
      wrap.append(input, actions, message);
    }

    /** 归一化一条验证记录 —— 与后端 `normalizeVerificationResult` 同一套语义。
     *  后端已经保证形状，这里再挡一道是给「夹具 / P9 之前的老数据」：
     *  它们根本没有 `verificationResult` 字段，必须照常显示「尚未独立确认」。 */
    function verificationOf(a) {
      const v = a && a.verificationResult && typeof a.verificationResult === 'object' ? a.verificationResult : null;
      if (!v || !Object.prototype.hasOwnProperty.call(VERIFY_STATE, v.status)) return null;
      return {
        status: v.status,
        command: typeof v.command === 'string' ? v.command : '',
        /* 实际在哪个目录跑的、以及那个目录是**冻结的**还是**退而求其次的**。
         * 后者必须如实说明 —— 它和冻结记录不是同一种证据强度。 */
        workingDirectory: typeof v.workingDirectory === 'string' ? v.workingDirectory : '',
        workingDirectorySource: typeof v.workingDirectorySource === 'string' ? v.workingDirectorySource : '',
        exitCode: Number.isInteger(v.exitCode) ? v.exitCode : null,
        durationMs: Number.isFinite(v.durationMs) ? v.durationMs : null,
        outputSummary: typeof v.outputSummary === 'string' ? v.outputSummary : '',
        truncated: Boolean(v.truncated),
        error: typeof v.error === 'string' ? v.error : '',
      };
    }

    /** 这条 attempt 当初冻结的验证要求里有没有**可执行命令**。
     *  只有 description 时不给「运行验证」—— 由一句描述猜一条命令是在编造要求。 */
    function hasVerificationCommand(a) {
      const s = a && a.verificationSnapshot;
      return Boolean(s && typeof s.command === 'string' && s.command.trim());
    }

    /** 把一份验证记录按**身份**写回内存里的计划，然后重画。 */
    function applyVerification(planId, taskId, attempt, record) {
      if (!current || current.id !== planId) return;
      const t = (current.tasks || []).find((x) => x.id === taskId);
      const a = t && (Array.isArray(t.attempts) ? t.attempts : []).find((x) => x.attempt === attempt);
      if (!a) return;
      a.verificationResult = record || null;
      delete a.verificationUnconfirmed;
      delete a.verificationVersion;
      /* 刚由**本进程**起的这一次：`running` 是活的（决定给不给「停止验证」）。 */
      a.verificationRunning = Boolean(record && record.status === 'running');
      /* 全局互斥的 UX 那一半：起手就把锁置上，结束时松开。
       * 后端才是权威 —— 这里只是让界面与它一致（别让用户点一个必然被拒的按钮）。 */
      current.verificationActive = record && record.status === 'running' ? { planId, taskId, attempt } : null;
      renderDetail();
    }

    async function doRunVerification(planId, taskId, attempt) {
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      try {
        const target = attemptOf(taskId, attempt), plan = current;
        if (!target || plan?.id !== planId || plan.persistenceIssue?.pending) return;
        const task = plan.tasks.find(t => t.id === taskId);
        const previous = target.verificationVersion;
        if (previous === null) return;
        const check = target.verificationUnconfirmed === true;
        if (check && (!previous || !target.verificationResult?.needsConfirmation || !target.resultVersion)) return;
        const directory = target.workingDirectorySnapshot || task.workingDirectory || '.';
        const source = target.workingDirectorySnapshot ? '执行时目录' : '当前任务目录（旧记录回退）';
        const ok = await confirmModal({
          title: check ? '已核对上次验证？' : '运行本机验证命令？',
          okText: check ? '已核对，重新运行' : '运行验证',
          message: [check ? '上次命令可能已执行。请确认进程已结束，并检查工作区变化，避免重复写入。' : '',
            target.verificationSnapshot.command, source + ' · ' + directory, plan.projectRoot,
            '命令在当前工作区执行，可能写入文件。验证结果不会代替人工验收。'].filter(Boolean).join('\n'),
        });
        if (!ok || !plannerAlive() || current !== plan || attemptOf(taskId, attempt) !== target
            || previous !== target.verificationVersion || target.verificationRunning) return;
        const r = target.resultVersion
          ? await versionedAction(planId, 'tasks/' + encodeURIComponent(taskId) + '/attempts/' + attempt + '/verify',
            conversationId, 'X-Pi-Gui-Attempt-Version', target.resultVersion, {
              ...(previous ? { 'X-Pi-Gui-Verification-Version': previous } : {}),
              ...(check ? { 'X-Pi-Gui-Verification-Checked': 'true' } : {}),
            })
          : await verifyPlanAttempt(planId, taskId, attempt, conversationId);
        /* 响应回来先确认上下文没变 —— 切了项目就一个字都不写。 */
        if (!plannerAlive()) {
          renderStalePlanner();
          return;
        }
        if (!r.ok) {
          /* 显示后端原话：`no-command` / `plan-active` / `already-running` 都能读懂。
           * 状态可能已经被别处改了（例如同一次正在跑），所以拉一次权威数据。 */
          toast(r.error || '无法运行验证', 'warn');
          await refreshCurrent();
          return;
        }
        if (current !== plan || attemptOf(taskId, attempt) !== target) return;
        applyVerification(planId, taskId, attempt, r.verification);
        toast('已开始独立验证', 'ok');
      } catch (err) {
        if (plannerAlive()) toast('运行验证失败：' + err.message, 'error');
      }
    }

    async function doStopVerification(planId, taskId, attempt, runId) {
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      try {
        const r = runId
          ? await versionedAction(planId, 'tasks/' + encodeURIComponent(taskId) + '/attempts/' + attempt + '/verify/stop',
            conversationId, 'X-Pi-Gui-Verification-Run', runId)
          : await stopPlanAttemptVerification(planId, taskId, attempt, conversationId);
        if (!plannerAlive()) {
          renderStalePlanner();
          return;
        }
        if (!r.ok) {
          toast(r.error || '停止失败', 'warn');
          return;
        }
        toast('已请求停止验证，稍等一下会收成「已中断」', 'info');
      } catch (err) {
        if (plannerAlive()) toast('停止验证失败：' + err.message, 'error');
      }
    }

    /**
     * 验证区。「尚未独立确认」只在**从来没跑过**时出现 —— 跑过之后显示的是
     * 机器实际跑出来的东西。但**验证通过仍然不等于人工验收**，那是下一行的事。
     */
    function renderVerification(planId, task, a) {
      const vr = verificationOf(a);
      const live = Boolean(a.verificationRunning);
      /* 两个类：`.planner-attempt-verify` 是**行布局**（与「验证要求」那行共用），
       * `.planner-verify-row` 标明「这是验证结果那一行」—— 两行长得一样但语义不同，
       * 只靠共用的布局类去 querySelector 只会拿到第一行（测试里就踩到过）。 */
      const row = el('div', 'planner-attempt-verify planner-verify-row');
      row.append(el('span', 'planner-lbl', '验证结果'));
      if (a.verificationResult?.status === 'passed' && verificationWarning(a)) {
        row.append(el('span', 'planner-rv-hint', '命令通过，结果版本待核对'));
      } else if (a.verificationUnconfirmed) {
        row.append(el('span', 'planner-rv-hint', '待核对'));
      } else if (!vr) {
        row.append(el('span', 'planner-rv-hint', '尚未独立确认'));
      } else {
        row.append(el('span', 'planner-verify-state ' + VERIFY_STATE[vr.status].cls, VERIFY_STATE[vr.status].label));
      }
      // 详情明确返回 null 表示目录身份无法确认。恢复后必须刷新再确认。
      if (!live && hasVerificationCommand(a) && a.verificationVersion === null) {
        const warning = el('span', 'planner-verify-msg warn', '无法确认验证目录，请检查项目和工作目录后刷新。');
        warning.style.fontSize = 'var(--ui-font-caption)';
        row.append(warning);
        return row;
      }
      // 磁盘上的 running 未必仍在本进程运行，只有 live 才允许停止。
      const check = a.verificationUnconfirmed && a.verificationResult?.needsConfirmation && a.verificationVersion && a.resultVersion;
      if ((!a.verificationUnconfirmed || check) && hasVerificationCommand(a) && (!current.persistenceIssue?.pending || live)) {
        if (vr && vr.status === 'running') {
          if (live) row.append(miniBtn('停止验证', '', () => doStopVerification(planId, task.id, a.attempt, a.verificationResult.runId)));
        } else {
          const launch = () => doRunVerification(planId, task.id, a.attempt);
          const run = check ? btn('核对后重试', 'tiny planner-verify-retry', launch)
            : miniBtn(vr ? '重新运行验证' : '运行验证', 'primary', launch);
          run.disabled = otherBusy(current) || Boolean(current.executionActive || current.verificationActive);
          row.append(run);
        }
      }
      return row;
    }

    /** 验证明细（命令 / 退出码 / 耗时 / 输出 / 错误）。单起一行，免得把状态行撑爆。 */
    function renderVerificationDetail(a) {
      const vr = verificationOf(a);
      if (!vr) return null;
      const box = el('div', 'planner-verify-detail');

      if (vr.command) {
        const line = el('div', 'planner-verify-line');
        line.append(el('span', 'planner-lbl', '命令'));
        const chip = el('span', 'planner-verify-cmd', vr.command);
        chip.title = vr.command; // 长命令截断后悬停看全（与文件路径同一条规矩）
        line.append(chip);
        box.append(line);
      }
      if (vr.workingDirectory) {
        const line = el('div', 'planner-verify-line');
        line.append(el('span', 'planner-lbl', '目录'));
        const chip = el('span', 'planner-verify-cwd', vr.workingDirectory);
        chip.title = vr.workingDirectory;
        line.append(chip);
        box.append(line);
        /* fallback **必须如实说**。它是「我现在猜它当初在哪儿跑的」，
         * 不是「我当时在哪儿跑的」—— 两者证据强度不一样，不能装成一样。 */
        if (vr.workingDirectorySource === 'current-task-fallback') {
          box.append(el('div', 'planner-verify-msg warn', '这次执行没有记录当时的工作目录，上面显示的是当前任务的目录 —— 证据强度低于冻结记录。'));
        }
      }
      if (vr.status !== 'running') {
        const facts = [];
        if (vr.exitCode !== null) facts.push(`退出码 ${vr.exitCode}`);
        if (Number.isFinite(vr.durationMs)) facts.push(`耗时 ${fmtDuration(vr.durationMs)}`);
        if (facts.length) {
          const line = el('div', 'planner-verify-line');
          line.append(el('span', 'planner-lbl', '结果'));
          line.append(el('span', 'planner-verify-facts', facts.join(' · ')));
          box.append(line);
        }
      }
      if (vr.error) box.append(el('div', 'planner-verify-msg err', vr.error));
      if (vr.outputSummary) {
        const pre = el('pre', 'planner-verify-out');
        /* 纯文本 —— 命令输出是**完全不可信**的输入（里面有仓库内容、可能有人
         * 故意打出来的标签）。与 Agent stdout 同一条规矩。 */
        pre.textContent = vr.outputSummary;
        box.append(pre);
        /* 截断必须说出来：悄悄只给末尾会让人以为「输出就这么点」。 */
        if (vr.truncated) box.append(el('div', 'planner-verify-msg', '输出已截断，只保留末尾'));
      }
      return box.childElementCount ? box : null;
    }

    /* ================= P10：历史变更证据（Attempt 冻结的 Diff） =================
     *
     * 与「当前 Diff」是两件事：
     *
     *     当前 Diff     工作区**此刻**相对 Git 基线是什么样 —— 会随时间漂移
     *     本次 Diff     这次 Attempt **执行前 → 执行后**的差 —— 一旦写下就不再变
     *
     * 措辞仍然是「执行期间观察到的变化」，**不是**「Agent 改的」：
     * 用户、编辑器、formatter、watcher、构建脚本都可能在同一时间段动过文件。
     */

    const EVIDENCE_KIND = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' };

    /** 归一化一份历史证据 —— 与后端 `normalizeChangeEvidence` 同一套语义。
     *  老 attempt 根本没有这个字段 → null（界面**不假装**有 Diff）。 */
    function evidenceOf(a) {
      const e = a && a.changeEvidence && typeof a.changeEvidence === 'object' ? a.changeEvidence : null;
      if (!e) return null;
      const status = ['available', 'partial', 'unavailable'].includes(e.status) ? e.status : 'unavailable';
      const files = (Array.isArray(e.files) ? e.files : []).map((f) => ({
        path: typeof f.path === 'string' ? f.path : '',
        change: EVIDENCE_KIND[f.change] ? f.change : 'modified',
        oldPath: typeof f.oldPath === 'string' && f.oldPath ? f.oldPath : null,
        binary: Boolean(f.binary),
        additions: Number.isInteger(f.additions) ? f.additions : null,
        deletions: Number.isInteger(f.deletions) ? f.deletions : null,
        patch: typeof f.patch === 'string' ? f.patch : '',
        truncated: Boolean(f.truncated),
      })).filter((f) => f.path);
      return { status, files, truncated: Boolean(e.truncated), note: typeof e.note === 'string' ? e.note : '' };
    }

    /**
     * 历史 Diff 查看器。
     *
     * 第一版刻意**只做证据可读**：文件列表 → 展开 → unified diff。
     * 没有 side-by-side、没有语法高亮、没有 Monaco（§十九）。
     *
     * 所有内容都是**不可信文本**（仓库内容里可能有 `<img onerror>`）：路径、patch、
     * note 一律 textContent 渲染 ✓ 一条 innerHTML 都没有。
     */
    function openHistoricalDiff(taskId, attemptNo) {
      const a = attemptOf(taskId, attemptNo);
      const ev = a ? evidenceOf(a) : null;
      if (!ev) return;
      openModal((card) => {
        card.classList.add('wide', 'planner', 'evidence');
        const head = el('div', 'ev-head');
        head.append(el('h3', null, `历史 Diff · 第 ${attemptNo} 次尝试`));
        card.append(head);
        /* 这一句是 P10 的核心语义，必须显眼：它不是「现在的文件」。 */
        card.append(el('div', 'ev-sub', '这是该 Attempt 执行前后观察到的工作区变化。之后的修改不会改变这里的内容。'));

        const sum = el('div', 'ev-sum');
        sum.append(el('span', null, ev.files.length ? `${ev.files.length} 个文件` : '没有文件变化'));
        if (ev.truncated) sum.append(el('span', 'ev-warn', '历史 Diff 已截断'));
        card.append(sum);
        if (ev.note) card.append(el('div', 'ev-note', ev.note));

        if (ev.status === 'unavailable') {
          card.append(el('div', 'ev-empty', '这次执行没有采集到变更证据。'));
        } else if (!ev.files.length) {
          card.append(el('div', 'ev-empty', '这次执行期间没有观察到文件变化。'));
        } else {
          const all = [];
          for (const f of ev.files) {
            const det = el('details', 'ev-file');
            const sm = el('summary', 'ev-file-head');
            sm.append(el('span', 'ev-kind ' + f.change, EVIDENCE_KIND[f.change] || 'M'));
            const p = el('span', 'ev-path', f.path);
            p.title = f.path; // 长路径截断后悬停看全
            sm.append(p);
            if (f.oldPath) sm.append(el('span', 'ev-old', '← ' + f.oldPath));
            if (f.binary) sm.append(el('span', 'ev-stat', '二进制'));
            else if (f.additions !== null || f.deletions !== null) sm.append(el('span', 'ev-stat', `+${f.additions ?? '?'} −${f.deletions ?? '?'}`));
            if (f.truncated) sm.append(el('span', 'ev-warn', '已截断'));
            det.append(sm);

            if (f.binary) {
              det.append(el('div', 'ev-note', '二进制文件已变化，不展示文本 Diff'));
            } else if (f.patch) {
              const pre = el('pre', 'ext-code ev-patch');
              pre.textContent = f.patch; // ← 纯文本。patch 里什么都可能有。
              det.append(pre);
            } else {
              det.append(el('div', 'ev-note', '这次执行没有保存这个文件的内容记录'));
            }
            card.append(det);
            all.push(det);
          }
          /* 50 个文件一次性展开会把几 MB 塞进 DOM —— 默认全收起（§二十六）。 */
          const acts = el('div', 'ext-acts');
          const toggle = btn('全部展开', 'ghost', () => {
            const open = all.some((d) => !d.open);
            for (const d of all) d.open = open;
            toggle.textContent = open ? '全部收起' : '全部展开';
          });
          acts.append(toggle);
          card.append(acts);
        }
      });
    }

    /**
     * 一条 attempt：状态 + 关联会话 + 执行期间变更 + 历史证据 + 验证要求 + 人工审阅。
     *
     * 四种「没有会话」的情形分开说，因为用户该做的事完全不同：
     *   - 这次执行没关联到会话（Agent 不支持）→ 「无可关联会话」
     *   - 关联过，但会话文件已经找不到了 → 「关联会话已删除」
     *   - 有会话且能找到 → 显示标题 + 「打开会话」
     * 全都不是错误，所以都不用红色 —— 这只是信息缺失，不是失败。
     */
    /**
     * 这条 attempt 现在该展开吗（P13-A）。
     *
     * 优先级（§三十六）—— **用户显式选择 > 交互必需 > 默认**：
     *   1. `attemptOpen` 里有记录 → 照用户点的办。重绘、切计划、SSE 事件都不许
     *      偷偷改它（Blocker 2）；哪怕用户收起的是「正在验证」的那条，也认。
     *   2. 交互必需：审阅草稿在写、正在清除、正在独立验证 —— 这些必须看得见，
     *      否则「正在保存…」那张卡片会在眼皮底下消失（Blocker 3）。
     *   3. 默认：每条任务只展开**最新一次**。
     */
    function attemptIsOpen(planId, task, a) {
      const picked = attemptOpen.get(draftKey(planId, task.id, a.attempt));
      if (picked !== undefined) return picked;
      const key = draftKey(planId, task.id, a.attempt);
      if (reviewDrafts.has(key) || revisions.has(key) || opinionDrafts.has(key) || clearingReview.has(key)) return true;
      if (a.verificationRunning) return true;
      const arr = Array.isArray(task.attempts) ? task.attempts : [];
      const latestNo = arr.reduce((m, x) => Math.max(m, Number(x.attempt) || 0), 0);
      return (Number(a.attempt) || 0) >= latestNo;
    }

    function renderAttempt(planId, task, a) {
      const row = el('div', 'planner-attempt');
      /* 身份写在 dataset 上：测试与定位都用 dataset 比对，不把 id 拼进选择器
       * （任务 id 来自模型输出，拼选择器会踩转义/注入，见 §G15）。 */
      row.dataset.taskId = task.id;
      row.dataset.attempt = a.attempt;
      const openKey = draftKey(planId, task.id, a.attempt);
      const open = attemptIsOpen(planId, task, a);
      /* 详情收在 body 里：收起时 body.hidden = true —— **内容仍留在 DOM**，
       * 历史一条不少，只是不摊开。下面照旧往 row 上挂，最后统一收进 body。 */

      const srow = el('div', 'planner-attempt-sess');
      srow.append(el('span', 'planner-lbl', '会话'));
      if (!a.sessionId) {
        srow.append(el('span', 'planner-sess-none', '无可关联会话'));
      } else if (a.sessionAvailable === false) {
        srow.append(el('span', 'planner-sess-gone', '关联会话已删除'));
      } else {
        srow.append(el('span', 'planner-sess-name', a.sessionTitle || '（无标题）'));
        srow.append(btn('打开会话', 'planner-open-sess', () => doOpenSession(planId, task.id, a.attempt)));
      }
      row.append(srow);

      const files = Array.isArray(a.filesChanged) ? a.filesChanged : [];
      if (files.length) {
        const frow = el('div', 'planner-attempt-files');
        /* 措辞刻意是「执行期间变更」，**不是**「该 Agent 修改」（规格 §11）：
         * 用户自己、编辑器、另一个并行任务都可能在同一时间段动过这些文件。
         * 这个字符串同时也是 smoke.cjs 的断言对象。 */
        frow.append(el('span', 'planner-lbl', '执行期间变更'));
        const list = el('div', 'planner-file-list');
        /* 展开态按 attempt 记，不按 task —— 同一个 task 的不同 attempt 各管各的。 */
        const expandKey = draftKey(planId, task.id, a.attempt) + ':files';
        const expanded = filesExpanded.has(expandKey);
        let anyChanged = false;
        for (const p of expanded ? files : files.slice(0, FILES_PREVIEW)) {
          const line = el('div', 'planner-file-row');
          /* 路径仍然是**纯 `.planner-file` 文本节点** —— 现有测试按 textContent 断言它，
           * 所以「查看当前 Diff」必须是它的兄弟节点，不能塞进去。 */
          const chip = el('span', 'planner-file', p);
          /* 超长路径会被 CSS 截断，悬停时用 title 给全路径（§四十八）。 */
          chip.title = p;
          line.append(chip);
          const state = currentChangeState(p);
          if (state === 'clean') {
            /* 历史文件关系保留、**不隐藏这个文件**，只是如实说明现在没差异了（§二十二）。 */
            line.append(el('span', 'planner-rv-hint', '当前工作区已无该文件的未提交差异'));
          } else {
            if (state === 'changed') anyChanged = true;
            line.append(
              miniBtn('查看当前 Diff', '', () => {
                /* 复用现有的 Git 变更面板，**不新做 reviewDiff / historicalDiff**（§二十）：
                 * P7/P8 从来没有保存过「这次执行当时的 diff」，能给的只有当前工作区。 */
                openChangesPanel();
              })
            );
          }
          list.append(line);
        }
        if (files.length > FILES_PREVIEW) {
          list.append(
            miniBtn(expanded ? `收起（共 ${files.length} 个）` : `展开其余 ${files.length - FILES_PREVIEW} 个`, '', () => {
              if (expanded) filesExpanded.delete(expandKey);
              else filesExpanded.add(expandKey);
              renderDetail();
            })
          );
        }
        frow.append(list);
        if (a.changeCaptureIncomplete) {
          /* 有文件但采集不全 —— 不能因为「有内容」就不提这件事（§二十三）。 */
          frow.append(reviewWarning('执行期间文件变化未完整采集'));
        }
        row.append(frow);
        if (anyChanged) {
          /* 两种 Diff 的语义必须写在 UI 上（§十八）：上面那些按钮给的是
           * **当前工作区**的差异，P10 那个按钮给的是**这次执行前后**冻结的证据。
           * 两者可能完全不同，措辞不能混。 */
          row.append(el('div', 'planner-attempt-note', '「查看当前 Diff」打开的是当前工作区的差异，会随之后的修改变化。'));
        }
      } else if (a.changeCaptureIncomplete) {
        row.append(el('div', 'planner-attempt-note', '执行期间变更：采集不到（这个项目不是 git 仓库，或这次执行被中断）'));
      } else {
        row.append(el('div', 'planner-attempt-note', '执行期间未观察到文件变化'));
      }

      /* ---------- P10：历史变更证据 ----------
       *
       * 与上面「查看当前 Diff」**分开**：这个是这次执行前后冻结下来的证据，
       * 之后无论工作区怎么变、Retry 多少次，它都不动。
       * 没有证据时**不假装有**（老 attempt / 采集失败都如实说）。 */
      const ev = evidenceOf(a);
      const evRow = el('div', 'planner-attempt-evidence');
      if (ev && ev.status !== 'unavailable') {
        evRow.append(miniBtn('查看本次 Diff', '', () => openHistoricalDiff(task.id, a.attempt)));
        evRow.append(el('span', 'planner-rv-hint', `这次执行前后 ${ev.files.length} 个文件的变化（冻结证据，不会随工作区改变）`));
        if (ev.status === 'partial' || ev.truncated) evRow.append(reviewWarning('证据不完整'));
      } else if (ev) {
        evRow.append(el('span', 'planner-rv-hint', '这次执行没有采集到变更证据'));
        if (ev.note) evRow.append(el('span', 'planner-rv-hint', `（${ev.note}）`));
      } else {
        /* 老 attempt（P10 之前产生的）根本没有这个字段 —— 如实说，不假装有 Diff。 */
        evRow.append(el('span', 'planner-rv-hint', '这次执行没有变更证据（更早版本没有采集）'));
      }
      row.append(evRow);

      /* ---------- 验证要求 / 验证结果（P8-A 的 verificationSnapshot） ----------
       *
       * 「验证要求」是**这次执行开始时**冻结下来的，所以之后改 task.verification
       * 不会篡改历史。老 attempt 没有快照时如实说没有 —— 并把**当前任务**的要求
       * 另起一行标出来，前缀必须写「当前任务」，否则用户会以为那是当时的要求（§十六）。 */
      row.append(el('div', 'planner-rv-note planner-attempt-source', evidenceLabel(a)));
      const warning = verificationWarning(a);
      if (warning) row.append(el('div', 'planner-rv-msg err', warning));
      const snap = verificationText(a.verificationSnapshot);
      const vrow = el('div', 'planner-attempt-verify');
      vrow.append(el('span', 'planner-lbl', '验证要求'));
      if (snap) {
        vrow.append(el('span', 'planner-verify-cmd', snap));
      } else {
        vrow.append(el('span', 'planner-rv-hint', '该次执行没有保存历史验证要求'));
      }
      row.append(vrow);
      if (!snap) {
        const curV = verificationText(task.verification);
        if (curV) {
          const crow = el('div', 'planner-attempt-verify');
          crow.append(el('span', 'planner-lbl', '当前任务验证要求'));
          crow.append(el('span', 'planner-verify-cmd', curV));
          row.append(crow);
        }
      }
      /* ---------- 独立验证（P9） ----------
       *
       * 「尚未独立确认」只在**从没跑过**时出现。跑过之后这一行显示的是 Pi GUI
       * 自己跑出来的结果 —— 但**验证通过仍然不等于人工验收**：那是下面
       * 「人工审阅」那一行的判断，两者永远是两行。
       *
       * ⚠️ 仍然**不提供**「标记为已验证」这种入口：Pi GUI 只报它真的跑出来的东西，
       * 不替人下结论。 */
      row.append(renderVerification(planId, task, a));
      const vdetail = renderVerificationDetail(a);
      if (vdetail) row.append(vdetail);

      renderOpinions(row, task, a);
      /* ---------- P8-C：人工审阅 ---------- */
      row.append(renderReview(planId, task, a, false));

      /* ---------- P13-B：折叠头 ----------
       *
       * 头一行就是这次执行的**摘要**：执行结论 / 时长 / 独立验证 / 人工验收 / 证据
       * **各说各的，不合并**（P13 Blocker 5）—— 收起之后更要能一眼分清楚，
       * 否则十次尝试看起来只剩「成功/失败」，验收与验证状态全被吞掉。
       *
       * 控件是**真 button** + `aria-expanded`：Enter/Space 原生可用，
       * 展开态不只靠颜色/图标（`aria-controls` 指向详情本体）。 */
      const outcome = attemptOutcome(a);
      const meta = TASK_STATE[outcome] || { dot: 'dim', label: outcome };
      const body = el('div', 'planner-attempt-body');
      body.id = 'pab-' + encodeURIComponent(openKey);
      while (row.firstChild) body.append(row.firstChild);
      if (!open) body.hidden = true;

      const head = el('button', 'planner-attempt-head planner-attempt-toggle');
      head.type = 'button';
      head.append(el('span', dotClass(meta), ''));
      head.append(el('span', 'planner-attempt-no', `第 ${a.attempt} 次`));
      head.append(el('span', 'planner-attempt-state', meta.label));
      if (Number.isFinite(a.startedAt) && Number.isFinite(a.endedAt)) {
        head.append(el('span', 'planner-attempt-dur', fmtDuration(a.endedAt - a.startedAt)));
      }
      const vr = verificationOf(a);
      const uncertain = a.verificationUnconfirmed || vr?.status === 'passed' && verificationWarning(a);
      head.append(el('span', 'planner-att-verify ' + (uncertain ? 'warn' : vr ? VERIFY_STATE[vr.status].cls : 'none'),
        uncertain ? '验证待核对' : vr ? VERIFY_STATE[vr.status].label : '尚未独立确认'));
      /* 人工验收这一格只在**有可验收产物**时出现（见 compactReviewState）：
       * 失败 / 取消 / 被中断的未审阅尝试不挂「待审阅」。 */
      const rvState = compactReviewState(a);
      if (rvState) head.append(el('span', 'planner-att-review ' + rvState.cls, rvState.label));
      const evSum = evidenceOf(a);
      head.append(el('span', 'planner-att-ev', evSum && evSum.status !== 'unavailable' ? `证据 ${evSum.files.length} 个文件` : '无证据'));
      if (a.error) head.append(el('span', 'planner-attempt-err', String(a.error).slice(0, 160)));
      const caret = createIcon(open ? 'chevronDown' : 'chevronRight', { className: 'planner-attempt-caret' });
      caret.setAttribute('aria-hidden', 'true');
      head.append(caret);
      head.setAttribute('aria-expanded', String(open));
      head.setAttribute('aria-controls', body.id);
      head.title = open ? '收起这次尝试的详情' : '展开这次尝试的详情';
      head.onclick = () => {
        /* 切走项目之后旧面板不该再改自己的 UI 状态（与其它入口同一条规矩）。 */
        if (!plannerAlive()) {
          renderStalePlanner();
          return;
        }
        /* 记下的是**用户刚做的选择** —— 下一次重绘按它来，不按默认规则。 */
        attemptOpen.set(openKey, !open);
        renderDetail();
      };
      row.append(head, body);
      return row;
    }

    /**
     * 正在执行的那一次尝试。
     *
     * 它**在历史里还不存在**（attempt 号在开始时涨上去，记录是结束时才写的），
     * 但正因如此界面必须显式占位 —— 否则用户看到「第 2 次执行中」却没有第 2 条的
     * 任何痕迹，会以为记录丢了。这一行只说明状态，**不给任何审阅操作**（§九）。
     */
    function renderRunningAttempt(planId, task) {
      const row = el('div', 'planner-attempt planner-attempt-live');
      const head = el('div', 'planner-attempt-head');
      head.append(el('span', dotClass(TASK_STATE.running), ''));
      head.append(el('span', 'planner-attempt-no', `第 ${task.attempt} 次`));
      head.append(el('span', 'planner-attempt-state', '执行中'));
      row.append(head);
      row.append(renderReview(planId, task, { attempt: task.attempt }, true));
      return row;
    }

    /**
     * 从任务跳到它的会话（P7 §7）。
     *
     * **切换动作全在后端**：前端只发 planId / taskId / attempt，后端解析真实路径、
     * 核对归属、拒绝正在执行的任务，然后复用现有的 `switch_session`。
     * 前端这一侧只负责**切完之后把界面收尾** —— 走的是和侧栏切换完全同一个
     * `afterSessionSwitch()`（清对话区、清变更账本、重画会话列表、boot 重建历史）。
     * 不这么做就会出现「会话切了但界面还挂着上一个会话的消息」。
     */
    async function doOpenSession(planId, taskId, attempt, fromBoard = false, boardValid = null) {
      if (!plannerAlive() || fromBoard && !boardValid?.()) return;
      const preview = Boolean(fromBoard || conversationId || S.streaming || S.submitting || S.stopping || S.fallbackActive);
      const previousSessionId = preview ? null : classicThreadSessionId();
      try {
        const r = await openPlanTaskSession(planId, taskId, attempt, preview, conversationId);
        if (!plannerAlive() || fromBoard && (!board.isCurrent() || boardValid && !boardValid())) return;
        if (!r.ok) {
          // 「没有可关联的会话」「会话已删除」都是正常结果，用 warn 不用 error
          toast(r.error || '打开会话失败', 'warn');
          return;
        }
        if (preview) { taskSessionViewer?.(r); return; }
        afterSessionSwitch(previousSessionId, { title: sessionDisplayTitle({ title: r.title }), sessionKey: r.id || null });
        toast('已切到任务会话：' + (r.title || '（无标题）'), 'info');
      } catch (err) {
        if (plannerAlive()) toast('打开会话失败：' + err.message, 'error');
      }
    }

    /* ---------- P11：人工验收门控 ----------
     *
     * 门控要回答的是「Agent 已经跑完了，DAG 为什么还在等」——所以文案必须让人
     * 一眼分出「执行没成功」和「执行成功、在等人」。判断全在后端算好的视图字段里
     * （`gateState` / `blockedReason` / `waitingOn`），前端**不重算规则**。 */

    /** 上游卡住下游的原因。枚举来自后端，前端只把它翻成人话。 */
    const BLOCK_REASON_TEXT = {
      'waiting-review': '等待人工验收',
      'dependency-failed': '上游任务失败',
      'dependency-cancelled': '上游任务被取消',
      'dependency-skipped': '上游任务被跳过',
      'dependency-interrupted': '上游任务被中断',
      'dependency-missing': '依赖的任务不存在',
    };

    /** 开了门控的任务上那一行。 */
    function renderReviewGate(t) {
      if (!t.reviewGate) return null;
      const g = t.gateState || { enabled: true, satisfied: false, reason: 'pending', attempt: null };
      const row = el('div', 'planner-gate');
      row.append(el('span', 'planner-gate-badge', '人工门控'));
      let text = '等待人工验收';
      let cls = 'planner-gate-wait';
      /* 分支顺序本身就是判据，**`required` 必须排在 `satisfied` 前面**：
       *
       *   `satisfied` 说的是历史（最新一次**成功**尝试被接受过），
       *   `required`  说的是当前这次执行有没有可验收的产出。
       *   Retry 之后的 pending / 执行失败 → `required=false, satisfied=true`，
       *   这时候写「门控已通过」是拿历史骗人（P12 blocker 的前端那一半）。
       *
       *   老夹具 / 老响应里没有 `required` → 当 true 处理，走原来的判据。 */
      const required = g.required !== false;
      if (required && g.satisfied) {
        text = '门控已通过';
        cls = 'planner-gate-ok';
      } else if (g.reason === 'no-successful-attempt') {
        text = '还没有成功执行 · 门控未开始';
      } else if (!required) {
        /* P12：`required=false` = 这次执行**没成功**（失败 / 取消 / 中断 / 跳过 /
         * 重试排队中），根本没有可验收的产出 —— 这时候写「等待人工验收」是在把人往
         * 死路上引（后端此时的 workflowReason 也已经不是 waiting-review 了）。
         *
         * P13 §二十九：两种「没成功」还要分开：
         *   重试排队中 / 还没跑（pending·ready·blocked·running）→ **还没有结果**，
         *     写「执行未成功」是在指控一次还没发生的执行；
         *   真的失败了 / 取消 / 中断 / 跳过 → 保留 P12 那句「执行未成功」。 */
        text = ['pending', 'ready', 'blocked', 'running'].includes(t.status)
          ? '尚未产生新结果 · 门控未开始'
          : '执行未成功 · 门控未开始';
      } else if (g.reason === 'needs_changes') {
        text = '需要修改 · 门控未通过';
        cls = 'planner-gate-bad';
      }
      row.append(el('span', cls, text));
      if (g.attempt) row.append(el('span', 'planner-gate-hint', `第 ${g.attempt} 次尝试`));
      return row;
    }

    /** 下游被卡住时那一行。`waitingOn` 里是**任务 id** —— 同样按纯文本渲染。 */
    function renderBlockedReason(t) {
      if (!t.blockedReason) return null;
      const row = el('div', 'planner-blocked');
      row.append(el('span', 'planner-blocked-text', BLOCK_REASON_TEXT[t.blockedReason] || '依赖未满足'));
      if (t.blockedReason === 'waiting-review' && (t.waitingOn || []).length) {
        row.append(el('span', 'planner-blocked-on', '：' + t.waitingOn.join('、')));
      }
      return row;
    }

    /**
     * 「验收结果」= 打开**最新一次成功尝试**的审阅编辑器（P13-D）。
     *
     * 折叠着的那条必须先站开 —— 编辑器开在看不见的地方等于没开；然后滚到它，
     * 让「点顶部按钮 → 出现可编辑的地方」在同一次视线里完成。
     * 资格（能不能接受）仍由 `canAccept` 与后端把关，这里只负责把它请出来。 */
    function acceptLatestAttempt(task) {
      const arr = Array.isArray(task.attempts) ? task.attempts : [];
      if (!arr.length) return;
      const last = arr.reduce((m, x) => ((Number(x.attempt) || 0) > (Number(m.attempt) || 0) ? x : m), arr[0]);
      attemptOpen.set(draftKey(current.id, task.id, last.attempt), true);
      openEditor(current.id, task.id, last.attempt, 'accepted');
      setTimeout(() => {
        if (!plannerAlive() || !current?.tasks.includes(task)) return;
        const node = [...detailWrap.querySelectorAll('.planner-attempt')].find(
          (n) => n.dataset.taskId === task.id && n.dataset.attempt === String(last.attempt)
        );
        const input = node?.querySelector('.planner-rv-note-in:not(.planner-opinion-note)');
        input?.focus({ preventScroll: true });
        (input || node)?.scrollIntoView?.({ block: 'center' });
      }, 0);
    }

    function renderTask(t, planRunning) {
      const wrap = el('div', 'planner-task');
      // P7：从会话头部的「查看任务」跳进来时要能定位到这一条
      wrap.dataset.taskId = t.id;
      if (focus?.planId === current.id && focus.taskId === t.id) wrap.classList.add('focus');
      const issue = current.persistenceIssue;
      const pending = Boolean(issue?.pending);
      const observed = issue?.outcomes?.find(o => o.taskId === t.id && o.attempt === t.attempt);
      const uncertain = pending && t.status === 'running' && (observed || !current.executionActive);
      const meta = uncertain ? { dot: 'warn', label: observed
        ? '执行' + TASK_STATE[observed.outcomeStatus].label + ' · 保存未确认' : '执行结果未确认' }
        : TASK_STATE[t.status] || { dot: 'dim', label: t.status };
      const top = el('div', 'planner-task-top');
      top.append(el('span', dotClass(meta), ''));
      top.append(el('span', 'planner-task-state', meta.label));
      top.append(el('span', 'planner-task-id', t.id));
      top.append(el('span', 'planner-task-agent', t.agent));
      if (t.dependsOn && t.dependsOn.length) top.append(el('span', 'planner-task-dep', '依赖 ' + t.dependsOn.join(', ')));
      if (t.attempt > 1) top.append(el('span', 'planner-task-attempt', `第 ${t.attempt} 次`));
      if (t.result && Number.isFinite(t.result.durationMs)) top.append(el('span', 'planner-task-dur', fmtDuration(t.result.durationMs)));
      wrap.append(top);

      /* P11：门控 / 「为什么被卡住」——都紧跟在状态行下面，用户最先看到。 */
      const gateLine = renderReviewGate(t);
      if (gateLine) wrap.append(gateLine);
      const blockedLine = renderBlockedReason(t);
      if (blockedLine) wrap.append(blockedLine);

      /* ---------- P13-D：动作层级 ----------
       *
       * 把「现在能做的事」提到**尝试历史之前** —— 重试 / 验收不该排在十次尝试
       * 后面让人滚（P13 之前它们在卡片最底部，甚至在实时输出之后）。
       *
       * 重试仅重置任务，不会自动开始执行。资格最终由后端 Scheduler 判断。 */
      const tacts = el('div', 'ext-acts');
      const settled = ['success', 'failed', 'cancelled', 'skipped', 'interrupted'].includes(t.status);
      /* P9 收口：验证在跑时 Retry 会被后端拒（全局互斥）。跳过 / 取消不受影响 ——
       * 它们只改计划里的状态，不在工作区里跑命令，后端也没锁它们。 */
      const taskLocked = planRunning || current.executionActive || current.verificationActive || otherBusy(current);
      const lockTaskBtn = (b) => {
        if (taskLocked) {
          b.disabled = true;
          b.title = otherBusy(current) ? '执行资源已占用，请稍后刷新。'
            : current.verificationActive ? '有独立验证正在运行，先停止它再重试' : '请等计划执行结束，或先停止计划，再重试任务';
        }
        return b;
      };
      /* 「验收结果」：这个任务**成功了但还没被人接受**，现在最该做的是验收。
       * `required === false`（这次执行没成功）时没有可验收的产出，不给这个按钮 ——
       * 与门控行同一份判据，都来自后端 `gateState`，前端不另算。 */
      const gateWaiting = Boolean(
        t.reviewGate && t.gateState && t.gateState.required !== false && !t.gateState.satisfied && t.status === 'success'
      );
      if (gateWaiting && !pending) {
        tacts.append(btn('验收结果', 'primary', () => acceptLatestAttempt(t)));
      }
      if (!pending && ['failed', 'interrupted', 'cancelled', 'skipped'].includes(t.status)) {
        tacts.append(lockTaskBtn(btn('重试', 'primary', () => doTaskAction('retry', t))));
      }
      if (!pending && ['failed', 'interrupted', 'blocked', 'pending', 'ready'].includes(t.status)) {
        tacts.append(btn('跳过', 'ghost', () => doTaskAction('skip', t)));
      }
      if (!settled && t.status !== 'blocked' && t.status !== 'pending' && (!pending || (t.status === 'running' && !uncertain))) {
        tacts.append(btn('取消这个任务', 'danger', () => doTaskAction('cancel', t)));
      }
      if (tacts.childElementCount) wrap.append(tacts);

      /* 标题 / 描述 / agent / 依赖 的编辑（运行中锁定结构，规格 §46） */
      const title = el('input', 'planner-task-title');
      title.value = t.title;
      title.disabled = planRunning;
      title.oninput = () => { t.title = title.value; markDirty(t.id, 'title'); };
      wrap.append(title);

      const desc = el('textarea', 'planner-task-desc');
      desc.rows = 2;
      desc.value = t.description || '';
      desc.disabled = planRunning;
      desc.placeholder = '这个任务具体要做什么';
      desc.oninput = () => { t.description = desc.value; markDirty(t.id, 'description'); };
      wrap.append(desc);

      const row = el('div', 'planner-task-row');
      const picker = createPicker({ label: 'Agent', value: t.agent || 'auto', options: agentOptions(t),
        disabled: planRunning || agentState !== 'ready', tabBehavior: 'advance', align: 'start',
        onSelect(value) {
          if (!plannerAlive() || !current?.tasks.includes(t)) return false;
          t.agent = value;
          top.querySelector('.planner-task-agent').textContent = value;
          markDirty(t.id, 'agent');
        } });
      agentPickers.set(t, { picker, planRunning });
      row.append(el('span', 'planner-lbl', 'Agent'), picker.element);

      // 依赖选择器（普通列表 + 勾选，不做拖拽 DAG 编辑器 —— 规格 §8）
      const depBox = el('div', 'planner-deps');
      depBox.append(el('span', 'planner-lbl', '依赖'));
      for (const other of current.tasks) {
        if (other.id === t.id) continue;
        const lab = el('label', 'planner-dep');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = (t.dependsOn || []).includes(other.id);
        cb.disabled = planRunning;
        cb.onchange = () => {
          const set = new Set(t.dependsOn || []);
          if (cb.checked) set.add(other.id);
          else set.delete(other.id);
          t.dependsOn = [...set];
          markDirty(t.id, 'dependsOn');
        };
        lab.append(cb, el('span', null, other.id));
        depBox.append(lab);
      }
      row.append(depBox);

      /* P11：人工验收门控（默认关）。开了之后，这个任务成功 ≠ 下游可以开始，
       * 还要等最新一次成功尝试被人接受。 */
      const gateLab = el('label', 'planner-dep planner-gate-toggle');
      const gateCb = el('input');
      gateCb.type = 'checkbox';
      gateCb.checked = t.reviewGate === true;
      gateCb.indeterminate = t.reviewGate !== undefined && typeof t.reviewGate !== 'boolean';
      gateCb.disabled = planRunning;
      gateCb.onchange = () => {
        t.reviewGate = gateCb.checked;
        markDirty(t.id, 'reviewGate');
      };
      gateLab.append(gateCb, el('span', null, '需要人工验收后再继续下游'));
      row.append(gateLab);
      wrap.append(row);

      /* 结果 / 错误 / 变更 */
      if (t.error) wrap.append(el('div', 'planner-task-err', t.error));
      if (t.result && t.result.summary) {
        const s = el('div', 'planner-task-summary');
        s.textContent = t.result.summary;
        wrap.append(s);
      }
      if (t.result && t.result.changes && t.result.changes.files && t.result.changes.files.length) {
        const ch = el('div', 'planner-changes');
        // 措辞刻意是「执行期间观察到的工作区变化」—— 不声称是 Agent 改的（规格 §18）
        ch.append(el('div', 'ext-sec-head', '执行期间观察到的工作区变化'));
        for (const f of t.result.changes.files.slice(0, 20)) {
          const line = el('div', 'planner-change');
          line.append(el('span', 'planner-change-path', f.path));
          line.append(el('span', 'planner-change-kind', f.change));
          if (Number.isFinite(f.additions) || Number.isFinite(f.deletions)) {
            line.append(el('span', 'planner-change-num', `+${f.additions ?? '?'} −${f.deletions ?? '?'}`));
          }
          ch.append(line);
        }
        if (t.result.changes.note) ch.append(el('div', 'ext-item-note', t.result.changes.note));
        wrap.append(ch);
      }

      /* ---------- P7：尝试历史 + 会话关联 + 执行期间变更 ----------
       *
       * 从「只在多次尝试时才显示」改成「有尝试就显示」：单次尝试同样需要
       * 看到「用了哪个会话、执行期间动了哪些文件」—— 那正是 P7 要串起来的关系。
       *
       * ⚠️ 关系必须挂在**每条 attempt** 上，不能只在 task 顶层放一份：
       * 重试之后顶层那份会被覆盖，两次尝试的会话与文件就分不开了（规格 §6/§29）。 */
      if (Array.isArray(t.attempts) && t.attempts.length) {
        const hist = el('div', 'planner-attempts');
        hist.append(el('div', 'ext-sec-head', t.attempts.length > 1 ? '尝试历史' : '本次执行'));
        for (const a of t.attempts) hist.append(renderAttempt(current.id, t, a));
        /* P8-C：正在跑的那一次也占一行（它在历史里还不存在，见 renderRunningAttempt）。 */
        if (t.status === 'running' && !uncertain) hist.append(renderRunningAttempt(current.id, t));
        wrap.append(hist);
      } else if (t.status === 'running' && !uncertain) {
        const hist = el('div', 'planner-attempts');
        hist.append(el('div', 'ext-sec-head', '本次执行'));
        hist.append(renderRunningAttempt(current.id, t));
        wrap.append(hist);
      }

      for (const e of liveEvents.get(t.id) || []) appendLiveLine(wrap, t, e);
      return wrap;
    }

    // 高频输出只更新自己的日志，不拆输入框、正在编辑的审阅或已聚焦的按钮。
    function appendLiveLine(wrap, t, e) {
      let log = wrap.querySelector('.planner-livelog');
      if (!log) {
        log = el('div', 'planner-livelog');
        log.append(el('div', 'ext-sec-head', `本次运行的输出（${t.agent}）`));
        wrap.append(log);
      }
      const line = el('div', 'planner-live-line');
      if (e.kind === 'agent_tool') {
        const phase = e.data && e.data.phase;
        line.append(el('span', dotClass(phase === 'end' ? (e.data.isError ? TASK_STATE.failed : TASK_STATE.success) : TASK_STATE.running), ''));
        line.append(el('span', 'planner-live-tool', (e.data && e.data.toolName) || 'tool'));
        if (e.data && e.data.detail) line.append(el('span', 'planner-live-detail', String(e.data.detail).slice(0, 120)));
      } else {
        line.append(el('span', dotClass({ dot: 'dim' }), ''));
        line.append(el('span', 'planner-live-text', String((e.data && e.data.text) || '').slice(0, 400)));
      }
      if (log.childElementCount > 40) log.children[1].remove(); // 首项是标题
      log.append(line);
    }

    function countsOf(plan) {
      const c = { total: plan.tasks.length, success: 0, failed: 0, cancelled: 0, skipped: 0 };
      for (const t of plan.tasks) {
        if (t.status === 'success') c.success++;
        else if (t.status === 'failed' || t.status === 'interrupted') c.failed++;
        else if (t.status === 'cancelled') c.cancelled++;
        else if (t.status === 'skipped') c.skipped++;
      }
      return c;
    }

    /* ================= 动作 ================= */

    // 手工模板不是指令。只在尝试执行时就地提示，允许保存未填完的草稿；
    // 已经结束的历史任务、只用标题写清任务的旧计划都不受影响。
    function needsTaskInstruction(plan) {
      const task = plan.tasks.find(emptyTaskInstruction);
      if (!task) return false;
      const card = [...detailWrap.querySelectorAll('.planner-task')].find(node => node.dataset.taskId === task.id);
      const desc = card?.querySelector('.planner-task-desc');
      if (!desc) { toast('任务已变化，请刷新后核对。', 'warn'); return true; }
      if (!card.querySelector('.planner-instruction')) {
        const note = el('div', 'planner-task-err planner-instruction', '请写明任务描述，或把默认标题改成具体任务。');
        note.setAttribute('role', 'alert');
        desc.after(note);
        const clear = () => {
          if (emptyTaskInstruction(task)) return;
          note.remove();
          card.removeEventListener('input', clear);
        };
        card.addEventListener('input', clear);
      }
      desc.focus();
      return true;
    }

    // A successful save owns only the fields submitted with it. Start with the
    // server's normalized description, workflow and versions, then overlay the
    // edits made while the request was in flight, including newly added rows.
    function acceptSavedDetail(next, version, submitted = new Set()) {
      if (!preserveEdits(next, version, submitted)) {
        toast('任务列表已变化，保留了本地草稿。请核对后再保存。', 'warn');
        return false;
      }
      for (const [taskId, fields] of edits) {
        for (const [field, changed] of fields) if (changed <= version) fields.delete(field);
        if (!fields.size) edits.delete(taskId);
      }
      for (const taskId of submitted) added.delete(taskId);
      detailRequest++; // a pending GET cannot restore the previous baseline
      current = next;
      return true;
    }

    function renderAfterSave() {
      const input = document.activeElement;
      const selector = ['.planner-title', '.planner-task-title', '.planner-task-desc']
        .find(s => detailWrap.contains(input) && input.matches(s));
      const id = selector && input.closest('.planner-task')?.dataset.taskId;
      const range = selector && [input.selectionStart, input.selectionEnd, input.selectionDirection];
      renderDetail();
      if (!selector) return;
      const row = id ? [...detailWrap.querySelectorAll('.planner-task')].find(n => n.dataset.taskId === id) : detailWrap;
      const field = row?.querySelector(selector);
      if (field && !field.disabled) {
        field.focus({ preventScroll: true });
        field.setSelectionRange(...range);
      }
    }

    // 两个启动入口与「保存修改」共用一次提交。确认、PUT、列表刷新之间
    // 都可能发生切换或再次编辑；绝不在 await 后从 current 重新取操作目标。
    async function submitPlan(plan, start) {
      if (!plannerAlive() || current !== plan || pendingPlans.has(plan.id) || plan.persistenceIssue?.pending) return;
      const { id } = plan;
      const nav = navigation, version = editVersion;
      const run = runGeneration;
      let expected = plan;
      const owns = () => plannerAlive() && navigation === nav && current === expected;
      const unchanged = () => owns() && run === runGeneration && editVersion === version && !current.executionActive
        && current.status !== 'running' && !current.verificationActive && !(start && otherBusy(current));
      if (!unchanged() || (start && needsTaskInstruction(plan))) return;
      pendingPlans.add(id);
      try {
        if (!start || edits.size) {
          if (start) {
            const ok = await confirmModal({
              title: '先保存修改？', message: '计划有未保存的改动，先保存再执行。', okText: '保存并执行',
            });
            if (!ok || !unchanged()) return;
          }
          const submitted = new Set(added), owner = selection;
          const base = plan.structureVersion;
          const r = await updatePlan(id, { title: plan.title, goal: plan.goal, tasks: plan.tasks,
            expectedStructure: base }, conversationId);
          if (!plannerAlive() || owner !== selection || current?.id !== id || current.structureVersion !== base) return;
          if (!validDetail(r, id)) {
            toast(r?.errors?.join('\n') || r?.error || '保存失败，请核对计划', 'error');
            return;
          }
          const raced = !unchanged();
          if (!acceptSavedDetail(r.plan, version, submitted)) return;
          expected = current;
          renderAfterSave();
          if (raced) {
            toast('已保存上一版，计划有新变化，请核对后再操作。', 'warn');
            return;
          }
          const listed = await reload();
          if (!start || !unchanged()) return;
          if (!listed || !plans.some(p => p.id === id)) {
            toast('已保存，未能确认计划状态，请刷新后手动开始。', 'warn');
            return;
          }
        }

        if (expected !== plan && needsTaskInstruction(expected)) return;
        const r = expected.executionVersion
          ? await versionedAction(id, 'start', conversationId, 'X-Pi-Gui-Plan-Version', expected.executionVersion)
          : await startPlan(id, conversationId);
        if (!owns()) return;
        if (!r.ok) {
          if (r.problems && r.problems.length) {
            const lines = r.problems.map((p) => `· ${p.taskId}：${p.detail || p.reason}`).join('\n');
            toast('有任务指定的 Agent 不可用，请先换掉：\n' + lines, 'error');
          } else {
            toast(r.error || '启动失败', 'error');
          }
          if (r.code === 'persistence-failed') await refreshCurrent();
          return;
        }
        toast('已开始执行（默认串行）', 'ok');
        await refreshCurrent();
      } catch (err) {
        if (owns()) toast('计划操作失败：' + err.message, 'error');
      } finally {
        pendingPlans.delete(id);
      }
    }

    async function doStop(plan) {
      const nav = navigation, run = runGeneration, runId = plan.executionRunId;
      const selected = () => plannerAlive() && current?.id === plan.id && nav === navigation;
      if (!selected()) return;
      if (runId === null) {
        toast('执行状态已变化，请刷新确认后再停止。', 'warn');
        await refreshCurrent();
        return;
      }
      const ok = await confirmModal({
        title: '停止计划？',
        message: '正在执行的 Agent 会被取消，还没开始的任务会标成「已取消」。已完成的不会受影响。',
        okText: '停止',
        danger: true,
      });
      if (!ok || !selected()) return;
      if (run !== runGeneration || current.executionRunId !== runId || current.status !== 'running') {
        toast('执行状态已变化，请核对后再操作。', 'warn');
        return;
      }
      const r = await stopPlan(plan.id, conversationId, runId);
      if (!selected() || run !== runGeneration) return;
      if (!r.ok) toast(r.error || '停止失败', 'warn');
      await refreshCurrent();
    }

    async function doDelete(plan) {
      const nav = navigation, version = editVersion;
      const owns = () => plannerAlive() && current === plan && nav === navigation && version === editVersion;
      if (!owns() || pendingPlans.has(plan.id)) return;
      const ok = await confirmModal({ title: '删除这个计划？', message: '删除计划、未保存的修改和执行记录，不动项目里的任何文件。', okText: '删除', danger: true });
      if (!ok || !owns() || pendingPlans.has(plan.id)) return;
      pendingPlans.add(plan.id);
      try {
        const r = await deletePlan(plan.id, conversationId);
        if (!owns()) return;
        if (!r.ok) {
          toast(r.error || '删除失败', 'error');
          return;
        }
        selectPlan(null);
        await reload();
      } finally {
        pendingPlans.delete(plan.id);
      }
    }

    const pendingTaskActions = new WeakSet();
    async function doTaskAction(action, task) {
      const plan = current;
      if (!plannerAlive() || !plan?.tasks.includes(task) || pendingTaskActions.has(task)) return;
      const { id: taskId, status, attempt } = task;
      const ownsTask = () => plannerAlive() && current === plan && current.tasks.includes(task) && task.id === taskId;
      if (action === 'retry' && (plan.status === 'running' || plan.executionActive || plan.verificationActive || otherBusy(plan))) return;
      pendingTaskActions.add(task);
      try {
        if (action === 'cancel') {
          const confirmed = await confirmModal({
            title: '取消这个任务？',
            message: '将停止任务「' + taskId + '」，已产生的文件改动不会撤销。计划停止后可点「重试」，再手动开始执行。',
            okText: '确认取消', cancelText: '返回', danger: true,
          });
          if (!confirmed || !ownsTask()) return;
          if (task.attempt !== attempt || task.status !== status) {
            toast('任务状态已变化，请核对后再操作。', 'warn');
            return;
          }
        }
        const r = action === 'cancel'
          ? await cancelPlanTask(plan.id, taskId, conversationId, { expectedAttempt: attempt ?? 0, expectedStatus: status })
          : await (action === 'retry' ? retryPlanTask : skipPlanTask)(plan.id, taskId, conversationId);
        if (!ownsTask()) return;
        if (!r.ok) {
          toast(r.error || '操作失败', 'warn');
          if (r.code === 'stale_task' || r.code === 'persistence-failed') await refreshCurrent();
          return;
        }
        if (action === 'skip' && r.blockedDependents && r.blockedDependents.length) {
          toast(`已跳过。依赖它的 ${r.blockedDependents.join(', ')} 仍然是「被阻塞」——要跑就得先改依赖。`, 'warn');
        }
        if (action === 'retry') toast('已重新排队，点击「开始执行」后才会运行。', 'ok');
        await refreshCurrent();
      } catch (err) {
        if (ownsTask()) toast('操作失败：' + err.message, 'error');
      } finally {
        pendingTaskActions.delete(task);
      }
    }

    /* ================= 加载 / 刷新 ================= */

    async function reload() {
      if (!plannerAlive()) {
        renderStalePlanner();
        return false;
      }
      const request = ++listRequest;
      const selected = current, detail = detailRequest;
      const r = await fetchPlans(conversationId);
      if (!plannerAlive()) { checkScope(); return false; }
      if (request !== listRequest) return false;
      const badge = document.getElementById('planCount');
      const updateBadge = badge && gitConversationScope() === conversationId;
      if (updateBadge) badgeOwner = valid;
      if (!r?.ok || !Array.isArray(r.plans)) {
        if (updateBadge) paintBadge(badge, r);
        listError = r?.error || '暂时无法读取，请重试';
        renderList();
        return false;
      }
      noProject = r.hasProject === false;
      plans = noProject ? [] : r.plans.filter(inScope);
      partial = incomplete(r) || plans.length !== r.plans.length;
      if (updateBadge) paintBadge(badge, { ...r, plans, partial });
      listStart = Math.min(listStart, Math.floor(Math.max(0, plans.length - 1) / pageSize) * pageSize);
      listError = '';
      if (noProject) {
        current = null;
        dropPlannerState();
        genBtn.disabled = emptyBtn.disabled = true;
        renderList();
        renderDetail();
        return false;
      }
      if (selected && current === selected && detail === detailRequest) {
        if (!partial && !edits.size && !plans.some(p => p.id === selected.id)) {
          selectPlan(null);
        } else if (Object.hasOwn(r, 'activePlanId') && !!current.executionActive !== (r.activePlanId === selected.id)) {
          current.executionActive = r.activePlanId === selected.id;
          renderDetail();
        }
      }
      renderList();
      return true;
    }

    // 在回执到达时覆盖最新的本地字段，而非用发请求时的快照。
    // 不按数组下标配对，不把旧尝试、门控或执行状态写回新详情。
    function preserveEdits(next, acknowledged = null, submitted = null) {
      if (acknowledged === null && edits.size && current.structureVersion !== next.structureVersion) return false;
      const byId = new Map(next.tasks.map(t => [t.id, t]));
      for (const [id, fields] of edits) {
        const newer = [...fields].filter(([, changed]) => acknowledged === null || changed > acknowledged);
        if (!newer.length) continue;
        if (id === null) {
          next.title = current.title;
          continue;
        }
        const local = current.tasks.find(t => t.id === id);
        const target = byId.get(id);
        if (added.has(id) && !submitted?.has(id)) {
          if (target) return false; // 新任务同名，不能猜哪份属于用户
          next.tasks.push(local);
        } else {
          if (!target) return false;
          for (const [field] of newer) target[field] = local[field];
        }
      }
      return true;
    }

    async function refreshCurrent(onLoaded) {
      if (!current) return;
      if (!plannerAlive()) {
        renderStalePlanner();
        return;
      }
      const requested = current, request = ++detailRequest;
      const r = await fetchPlan(requested.id, conversationId);
      if (!plannerAlive()) { checkScope(); return; }
      if (current !== requested || request !== detailRequest) return;
      if (!validDetail(r, requested.id)) {
        toast(r?.error || '读取计划失败，请重试', 'warn');
        return;
      }
      if (!preserveEdits(r.plan)) {
        toast('任务列表已变化，保留了本地草稿。请核对后再保存。', 'warn');
        return;
      }
      current = r.plan;
      onLoaded?.();
      renderDetail();
      renderList();
    }

    function destroyPickers() {
      for (const { picker } of agentPickers.values()) picker.destroy();
      agentPickers.clear();
    }

    function agentOptions(task) {
      const id = task.agent || 'auto';
      if (agentState !== 'ready') {
        return [{ value: id, label: id + (agentState === 'loading' ? uiText('（读取中）', ' (loading)')
          : uiText('（读取失败，请在 Agent 页重试）', ' (retry in Agent)')) }];
      }
      const options = [{ value: 'auto', label: uiText('auto（自动挑一个可用的）', 'auto (pick an available Agent)') },
        ...agents.map(a => ({ value: a.id, label: a.name + (a.available ? '' : uiText('（不可用）', ' (unavailable)')) }))];
      if (!options.some(o => o.value === id)) options.push({ value: id, label: id + uiText('（未核实）', ' (unverified)') });
      return options;
    }

    // Only display batch capabilities explicitly reported by a usable adapter.
    const AGENT_REASON = {
      'not-installed': uiText('未安装', 'Not installed'),
      'entry-missing': uiText('安装不完整', 'Incomplete installation'),
      'no-bin': uiText('包缺少 bin 定义', 'Missing executable entry'),
      'bad-package': uiText('安装信息读取失败', 'Package information unavailable'),
      'unsupported-entry': uiText('入口类型不支持', 'Unsupported entry type'),
      'detect-failed': uiText('探测失败', 'Detection failed'),
      'not-adapted': uiText('尚未适配调用方式', 'Batch integration unavailable'),
    };
    const AGENT_CAPS = [
      ['streaming', uiText('流式输出', 'Streaming'), uiText('无流式', 'No streaming')],
      ['cancellation', uiText('可取消', 'Cancellable'), uiText('不可取消', 'Cannot cancel')],
      ['resume', uiText('支持批处理续跑', 'Batch resume'), uiText('不支持批处理续跑', 'No batch resume')],
      ['toolEvents', uiText('工具级事件', 'Tool events'), uiText('仅文本摘要', 'Text summaries only')],
      /* P7：能不能把「这次执行」关联到一条会话。不支持就是「不关联会话」——
       * 界面据此显示「无可关联会话」，而不是假装有。 */
      ['sessionLinking', uiText('可关联会话', 'Session links'), uiText('不关联会话', 'No session links')],
    ];

    /** 后端给的 note 有时会以原因标签开头（「安装不完整：…」），
     *  而上面那块已经写了同样的标签 —— 渲染时把重复的前缀去掉。 */
    function stripReasonPrefix(text, label) {
      if (!label) return text;
      for (const sep of ['：', ':']) {
        if (text.startsWith(label + sep)) return text.slice(label.length + sep.length).trim();
      }
      return text;
    }

    function renderAgentCard(a) {
      const card = el('div', 'agent-card' + (a.available ? '' : ' off'));

      /* 标题行：状态点 + 可用/不可用 + 名称 + id + 版本，**全部靠左成组**。
       * 早先把版本用 margin-left:auto 推到最右，卡片宽 1100px 时它离名字
       * 900px 远，看着像布局坏了；而且「可用/不可用」已经用颜色点出来了，
       * 右边那一列并不承担扫描作用。 */
      const head = el('div', 'agent-head');
      head.append(el('span', dotClass(a.available ? { dot: 'ok' } : { dot: 'err' }), ''));
      const installation = a.available || a.reason === 'not-adapted' ? uiText('已安装', 'Installed')
        : a.reason === 'not-installed' ? uiText('未安装', 'Not installed') : uiText('安装状态未核实', 'Installation unverified');
      head.append(el('span', 'agent-status ' + (a.available ? 'ok' : 'err'),
        installation + (a.available ? uiText(' · 批处理可用', ' · Batch available') : uiText(' · 批处理不可用', ' · Batch unavailable'))));
      head.append(el('span', 'agent-name', a.name));
      head.append(el('span', 'agent-id', a.id));
      if (a.version) head.append(el('span', 'agent-ver', 'v' + a.version));
      card.append(head);

      if (a.description) card.append(el('div', 'agent-desc', a.description));

      const caps = a.capabilities || {};
      const capBox = el('div', 'agent-caps');
      for (const [key, yes, no] of AGENT_CAPS) {
        if (!a.available || typeof caps[key] !== 'boolean') continue;
        capBox.append(el('span', 'agent-cap', caps[key] ? yes : no));
      }
      if (capBox.childElementCount) card.append(capBox);

      if (!a.available) {
        const label = AGENT_REASON[a.reason] || a.reason || '不可用';
        const box = el('div', 'agent-desc');
        if (a.reason !== 'not-installed') box.append(el('div', 'agent-reason-v', label));
        if (a.detail) box.append(el('div', 'agent-reason-v', a.detail));
        for (const n of a.notes || []) {
          box.append(el('div', 'agent-reason-v agent-advice', '→ ' + stripReasonPrefix(n, label)));
        }
        if (box.childElementCount) card.append(box);
      } else {
        /* 可用的 agent 只是「注意」（例如「这个 CLI 没有 JSON 事件流」），
         * 用警示色边框太响 —— 降成一行淡色说明。 */
        for (const n of a.notes || []) card.append(el('div', 'agent-note', n));
      }
      return card;
    }

    async function loadAgents() {
      if (!plannerAlive()) return;
      agentState = 'loading';
      agentsPane.setAttribute('aria-busy', 'true');
      agentsPane.replaceChildren(el('div', 'ext-empty', uiText('读取 Agent 能力中…', 'Loading Agent capabilities…')));
      try {
        const r = await fetchAgents(conversationId);
        if (!plannerAlive()) return;
        if (!r?.ok || !Array.isArray(r.agents) || r.agents.some(a => !a?.id || !a.name || typeof a.available !== 'boolean')) {
          throw Error('invalid_agent_list');
        }
        agents = r.agents;
        agentState = 'ready';
        const okCount = agents.filter((a) => a.available).length;
        agentsPane.replaceChildren();

        const sum = el('div', 'agent-summary');
        sum.append(el('span', null, uiText(`已登记 ${agents.length} 个适配器，其中 ${okCount} 个可用于批处理`,
          `${okCount} of ${agents.length} registered adapters available for batch tasks`)));
        if (r.auto) sum.append(el('span', 'agent-auto', `auto → ${r.auto}`));
        agentsPane.append(sum);

        agentsPane.append(
          el(
            'div',
            'agent-hint',
            uiText('交互式会话请使用 Pi 聊天，其他 Agent 目前仅提供已适配的批处理能力。',
              'Use Pi for interactive chat. Other Agents support batch tasks only where available.')
          )
        );

        for (const a of agents) agentsPane.append(renderAgentCard(a));

        agentsPane.append(
          el('div', 'agent-desc', uiText('即使当前会话没有原生 sub-agent，也可通过 Planner 编排批处理任务。',
            'Planner can run batch tasks even when the current session has no native subagents.'))
        );
      } catch {
        if (!plannerAlive()) return;
        agentState = 'error';
        const error = el('div', 'ext-empty', uiText('读取 Agent 能力失败，请重试。', 'Could not read Agent capabilities.'));
        error.setAttribute('role', 'alert');
        error.append(btn(uiText('重试', 'Retry'), 'tiny', loadAgents));
        agentsPane.replaceChildren(error);
      } finally {
        if (plannerAlive()) {
          agentsPane.removeAttribute('aria-busy');
          // Refresh only the controls. A late registry response must not
          // replace a focused review draft or move the selected attempt.
          for (const [task, { picker, planRunning }] of agentPickers) {
            picker.setOptions(agentOptions(task), { disabled: planRunning || agentState !== 'ready' });
          }
        } else checkScope();
      }
    }

    /* ================= SSE 联动 ================= */

    // 一次收尾可能连续发出多条暂停事件；只补读当前实例、当前计划的一份权威详情。
    function requestSettlement(planId) {
      const nav = navigation;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (!plannerAlive() || nav !== navigation || current?.id !== planId) return;
        void refreshCurrent();
        void reload();
      }, 150);
    }

    setExecutionHandler((evt) => {
      if (!plannerAlive() || !current || evt.planId !== current.id || typeof evt.kind !== 'string') return;

      /* P9：独立验证的开始 / 结束。
       *
       * 开始 → 就地标成 running，按钮立刻变成「停止验证」，不用等下一次拉取。
       * 结束 → **拉一次权威数据**：退出码、耗时、输出摘要都在后端的记录里，
       *        前端不自己再拼一遍（拼一遍就是第二个真相，迟早与后端漂开）。 */
      if (evt.kind === 'verification_start' || evt.kind === 'verification_end') {
        detailRequest++;
        const attNo = evt.data && Number.isInteger(evt.data.attempt) ? evt.data.attempt : null;
        const task = evt.taskId ? current.tasks.find((x) => x.id === evt.taskId) : null;
        const att = attNo !== null && task
          ? (Array.isArray(task.attempts) ? task.attempts : []).find((x) => x.attempt === attNo)
          : null;
        if (att && evt.kind === 'verification_start') {
          delete att.verificationUnconfirmed;
          delete att.verificationVersion;
          att.verificationResult = {
            status: 'running',
            runId: evt.data.runId, command: evt.data.command || '',
            workingDirectory: evt.data.workingDirectory || '',
            workingDirectorySource: evt.data.workingDirectorySource || '',
            startedAt: evt.timestamp || null,
          };
          att.verificationRunning = true;
          current.verificationActive = { planId: evt.planId, taskId: evt.taskId, attempt: attNo };
        }
        renderDetail();
        if (evt.kind === 'verification_end') requestSettlement(evt.planId);
        return;
      }

      const t = evt.taskId ? current.tasks.find((x) => x.id === evt.taskId) : null;
      if (evt.kind === 'agent_output' || evt.kind === 'agent_tool') {
        if (!t) return;
        const lines = liveEvents.get(t.id) || [];
        const e = { kind: evt.kind, data: evt.data };
        lines.push(e);
        if (lines.length > 40) lines.shift();
        liveEvents.set(t.id, lines);
        const wrap = [...detailWrap.querySelectorAll('.planner-task')].find(n => n.dataset.taskId === t.id);
        if (wrap) appendLiveLine(wrap, t, e);
        return;
      }

      if (!evt.kind.startsWith('plan_') && !['task_start', 'task_success', 'task_error', 'task_cancelled', 'task_skipped'].includes(evt.kind)) return;
      const attempt = evt.data?.attempt;
      if (t && Number.isSafeInteger(attempt) && attempt < (t.attempt ?? 0)) return;
      // 旧 GET 可能还在路上，不能回写为事件前的状态。
      detailRequest++;
      if (t) {
        if (evt.kind === 'task_start') {
          liveEvents.delete(t.id);
          t.status = 'running';
          if (Number.isSafeInteger(attempt) && attempt > (t.attempt ?? 0)) t.attempt = attempt;
        } else if (evt.kind === 'task_success') t.status = 'success';
        else if (evt.kind === 'task_error') t.status = 'failed';
        else if (evt.kind === 'task_cancelled') t.status = 'cancelled';
        else if (evt.kind === 'task_skipped') t.status = 'skipped';
      }
      if (evt.kind === 'plan_start') {
        runGeneration++;
        liveEvents.clear();
        clearTimeout(settleTimer);
        current.status = 'running';
        current.executionActive = true;
        current.persistenceIssue = null;
        if (evt.data?.runId || Object.hasOwn(current, 'executionRunId')) {
          current.executionRunId = evt.data?.runId ?? null;
        }
      } else if (evt.kind === 'plan_error' && evt.data?.code === 'persistence-failed') {
        if (evt.data.pending !== undefined) current.persistenceIssue = evt.data;
      } else if (evt.kind === 'plan_paused') {
        current.status = 'paused';
        current.workflowReason = evt.data?.reason || '';
      } else if (evt.kind === 'plan_cancelled') current.status = 'cancelled';
      else if (evt.kind === 'plan_success') current.status = 'completed';
      else if (evt.kind === 'plan_failed') current.status = 'failed';

      const focused = detailWrap.querySelector('.planner-stop:focus');
      renderDetail();
      if (focused) detailWrap.querySelector('.planner-stop')?.focus({ preventScroll: true });
      if (evt.kind === 'plan_start') void reload();
      else if (evt.kind.startsWith('plan_') && evt.kind !== 'plan_stopping') requestSettlement(evt.planId);
    });

    /* ================= 初始化 ================= */

    async function openTarget() {
      if (!plannerAlive()) return;
      if (!/^[A-Za-z0-9_.-]{1,80}$/.test(focus.planId) || ['.', '..'].includes(focus.planId)) return targetError();
      detailWrap.replaceChildren(el('div', 'ext-empty', uiText('读取计划中…', 'Loading plan…')));
      if (!await loadSelection(focus.planId, false, null, focus)) return;
      if (!plannerAlive() || current?.id !== focus.planId || plansPane.style.display === 'none') return;
      listWrap.querySelector('.ext-item.on')?.scrollIntoView?.({ block: 'nearest' });
      if (focus.taskId) revealTarget(focus);
    }

    loadAgents();
    listWrap.append(el('div', 'ext-empty', uiText('读取计划中…', 'Loading plans…')));
    renderDetail();
    reload().then(async loaded => {
      if (!plannerAlive() || navigation || noProject) return;
      if (focus?.planId != null || focus?.taskId != null || focus?.attempt != null) {
        if (focus.planId == null) return targetError();
        return openTarget();
      }
      if (!loaded || !selectionKey) return;
      let saved;
      try { saved = localStorage.getItem(selectionKey); } catch { return; }
      if (saved && /^[A-Za-z0-9_-]{1,80}$/.test(saved) && plans.some(plan => plan.id === saved)) {
        await loadSelection(saved, true);
      }
    });
  });
}
