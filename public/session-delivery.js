/* A one-shot view of independent local sources. Never interpret a command,
 * a file name, a task result or a shared worktree as proof of a commit. */
import { fetchGitStatus, fetchPlan, fetchSessionPlans, gitConversationScope } from './api.js';
import { githubPullRequest } from './session-pull-request.js';
import { openSecondaryTool } from './ui/secondary-surface.js';
import { resourceEl as el } from './ui/resource-dom.js';
import { uiText as t } from './ui-language.js';
import { confirmedVerification } from './verification-evidence.js';

const count = value => Number.isSafeInteger(value) && value >= 0;
const unknown = () => t('未知', 'Unknown');
const pending = () => t('读取中…', 'Loading…');
const failure = () => t('读取失败，请刷新重试', 'Read failed. Refresh to retry.');
const sameOwner = (a, b) => !a && !b || Boolean(a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key => a[key] === b[key]));

function section(host, title) {
  const group = el('section', 'delivery-group');
  const heading = el('div', 'delivery-heading');
  heading.append(el('h4', '', title));
  group.append(heading);
  host.append(group);
  return group;
}

function row(group, label, text = pending()) {
  const line = el('div', 'delivery-row');
  const value = el('span', 'delivery-value', text);
  line.append(el('span', 'delivery-label', label), value);
  group.append(line);
  return value;
}

function note(group, text, tone) {
  const p = el('p', 'delivery-note', text);
  if (tone) p.dataset.tone = tone;
  group.append(p);
  return p;
}

function action(host, label, active, run) {
  const button = el('button', 'btn tiny ghost', label);
  button.type = 'button';
  button.onclick = () => {
    if (active() && button.isConnected && button.getAttribute('aria-disabled') !== 'true') return run(button);
  };
  host.append(button);
  return button;
}

function unavailable(value, text = failure()) {
  value.textContent = text;
  value.dataset.tone = 'error';
}

async function showCapture(field, context, query, active) {
  const result = await query();
  if (!active()) return;
  const { owner, conversationId } = context, scope = owner || context.workspace;
  const target = result?.target;
  if (!result?.ok) {
    if (['no_evidence', 'evidence_not_found'].includes(result?.code)) {
      field.textContent = t('未找到捕获记录', 'No capture records found');
      return;
    }
    return unavailable(field);
  }
  if (!scope?.workspaceId || !scope.workspaceEpoch || target?.conversationId !== conversationId
    || target.workspaceId !== scope.workspaceId || target.workspaceEpoch !== scope.workspaceEpoch
    || !sameOwner(owner, result.owner) || !count(result.fileCount) || !count(result.operationCount)) {
    return unavailable(field, t('证据无法核对，请刷新', 'Could not match evidence. Refresh.'));
  }
  const { fileCount, operationCount } = result;
  field.textContent = t(`${fileCount} 个文件 · ${operationCount} 项操作`, `${fileCount} files · ${operationCount} operations`);
  const flags = [];
  if (result.capture?.enabled === false) flags.push(t('捕获已关闭', 'Capture disabled'));
  if (result.attributionGap) flags.push(t('归因有缺口', 'Attribution gap'));
  if (result.expired) flags.push(t('含过期证据', 'Expired evidence'));
  if (operationCount && !result.evidenceComplete) flags.push(t('证据不完整', 'Partial evidence'));
  if (result.activeWriter) flags.push(t('仍有写入任务', 'Writer active'));
  if (flags.length) {
    const detail = el('span', 'delivery-detail', flags.join(' · '));
    detail.dataset.tone = 'warn';
    field.append(detail);
  }
}

async function showGit(group, field, live, active) {
  const result = await fetchGitStatus();
  if (!active()) return;
  if (result?.noGit) return unavailable(field, t('Git 不可用', 'Git unavailable'));
  if (!result?.ok) return unavailable(field);
  if (result.noProject) { field.textContent = t('未选择项目', 'No project'); return; }
  if (result.isRepo === false) { field.textContent = t('未识别到仓库', 'No repository detected'); return; }
  const { files, truncated, sessionEditCount } = result;
  if (result.isRepo !== true || !Array.isArray(files) || typeof truncated !== 'boolean') return unavailable(field);
  let staged = 0, untracked = 0, conflicts = 0, linked = 0;
  for (const file of files) {
    if (file?.status === 'U') conflicts++;
    else if (file?.staged) staged++;
    if (file?.untracked) untracked++;
    if (file?.sessionEdited === true) linked++;
  }
  field.textContent = truncated ? t(`已截断 · 显示 ${files.length} 项`, `Partial · ${files.length} shown`)
    : t(`${files.length} 项变更`, `${files.length} changes`);
  if (truncated) field.dataset.tone = 'warn';
  if (files.length) {
    field.append(el('span', 'delivery-detail', t(`已暂存 ${staged} · 未跟踪 ${untracked}`, `${staged} staged · ${untracked} untracked`)));
    if (conflicts) row(group, t('冲突', 'Conflicts'), String(conflicts)).dataset.tone = 'error';
  }
  if (live && count(sessionEditCount)) {
    row(group, t('本会话工具', 'Session tools'),
      t(`触及 ${sessionEditCount} 个路径 · 列表命中 ${linked} 项`, `${sessionEditCount} paths touched · ${linked} rows match`));
  }
  action(group.firstElementChild, t('查看文件变更', 'View changes'), active, () => openSecondaryTool('changes'));
}

function showRemote(host, pr, active) {
  const group = section(host, t('GitHub 交付', 'GitHub delivery'));
  const association = row(group, t('PR 关联', 'Linked PR'), pr ? `${pr.repository} #${pr.number}` : unknown());
  if (pr) {
    association.dir = 'ltr';
    note(group, t('来源为本会话的 Runtime 创建 PR 记录。', 'From the Runtime PR creation record for this session.'));
    const status = note(group, '');
    status.setAttribute('role', 'status');
    action(group.firstElementChild, t('复制 PR 链接', 'Copy PR link'), active, async button => {
      button.setAttribute('aria-disabled', 'true');
      let copied = false;
      try { await navigator.clipboard.writeText(pr.url); copied = true; } catch { /* Provide selectable text below. */ }
      if (!active() || !button.isConnected) return;
      button.removeAttribute('aria-disabled');
      status.textContent = copied ? t('已复制 PR 链接', 'PR link copied') : t('复制失败，请手动复制 ', 'Copy failed. Select this URL: ') + pr.url;
    });
  }
  row(group, 'CI', unknown());
  row(group, t('PR 审阅', 'PR review'), unknown());
  row(group, t('合入', 'Merge'), unknown());
  row(group, t('发布', 'Release'), unknown());
  note(group, t('未查询远端。请在 PR 中核对提交、检查、审阅和合入记录，在仓库 Releases 核对发布版本。',
    'No remote checks. Verify commits, checks, reviews and merge on the PR, then check repository releases.'));
}

// The relation endpoint does not return verdicts. Rebind the exact attempt
// from the plan detail, including its native session, before showing any.
function matchAttempt(result, match, sessionId) {
  const plan = result?.plan;
  if (!result?.ok || plan?.id !== match.planId || !Array.isArray(plan.tasks)) return null;
  const tasks = plan.tasks.filter(task => task?.id === match.taskId);
  if (tasks.length !== 1 || !Array.isArray(tasks[0].attempts)) return null;
  const task = tasks[0], attempts = task.attempts.filter(a => a?.attempt === match.attempt);
  if (attempts.length !== 1 || attempts[0].sessionId !== sessionId) return null;
  const attempt = attempts[0];
  const status = attempt.verificationResult?.status;
  return {
    title: typeof task.title === 'string' && task.title ? task.title : task.id,
    historical: task.attempts.some(a => a?.attempt > match.attempt),
    unsaved: plan.persistenceIssue?.pending === true,
    verification: attempt.verificationRunning === true ? 'running' : status === 'running' ? null : status,
    confirmed: confirmedVerification(attempt, attempt.resultVersion),
    review: attempt.review?.status,
  };
}

function verdict(field, status, labels) {
  if (typeof status !== 'string' || !Object.hasOwn(labels, status)) { field.textContent = unknown(); return; }
  const [text, tone] = labels[status];
  field.textContent = text;
  if (tone) field.dataset.tone = tone;
}

async function showPlanner(group, sessionId, conversationId, active) {
  const info = note(group, pending());
  const result = await fetchSessionPlans(sessionId, conversationId);
  if (!active()) return;
  if (!result?.ok || result.sessionId !== sessionId || !result.hasProject || !Array.isArray(result.matches)) {
    return unavailable(info);
  }
  // Keep only identifiers. Fetch at most one plan per explicit selection.
  const matches = result.matches.map(m => ({ planId:m?.planId, taskId:m?.taskId, attempt:m?.attempt }));
  const partial = result.partial || result.truncated;
  if (!matches.length && !partial) { info.textContent = t('未查到关联任务', 'No linked tasks found'); return; }
  if (partial) note(group, t('部分关联记录未核实，请刷新后核对。', 'Some links are unverified. Refresh to check.'), 'warn');
  if (!matches.length) { info.textContent = unknown(); return; }
  const detail = el('div', 'delivery-attempt');
  let index = 0, version = 0, previous, next;
  if (matches.length > 1) {
    const pager = el('div', 'delivery-pager');
    previous = action(pager, t('上一条', 'Previous'), active, () => select(index - 1));
    next = action(pager, t('下一条', 'Next'), active, () => select(index + 1));
    group.firstElementChild.append(pager);
  }
  group.append(detail);
  async function select(at) {
    index = at;
    const token = ++version;
    const current = () => token === version && active();
    if (previous) {
      previous.setAttribute('aria-disabled', String(!index));
      next.setAttribute('aria-disabled', String(index === matches.length - 1));
    }
    const match = matches[index], { planId, taskId, attempt } = match;
    info.textContent = (matches.length > 1 ? `${index + 1} / ${matches.length} · ` : '') + t('仅代表关联尝试', 'Linked attempt only');
    detail.replaceChildren();
    const name = note(detail, pending());
    if (typeof planId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(planId)
      || typeof taskId !== 'string' || !taskId || taskId.length > 120 || !count(attempt) || !attempt) return unavailable(name);
    const record = matchAttempt(await fetchPlan(planId, conversationId), match, sessionId);
    if (!current()) return;
    if (!record) return unavailable(name, t('未能核对关联尝试，请刷新', 'Could not match attempt. Refresh.'));
    name.textContent = record.title + t(` · 第 ${attempt} 次`, ` · Attempt ${attempt}`)
      + (record.historical ? t('（历史）', ' (historical)') : '');
    if (record.unsaved) note(detail, t('计划保存未确认', 'Plan save unconfirmed'), 'warn');
    verdict(row(detail, t('独立验证', 'Local verification')), record.verification, {
      running:[t('运行中', 'Running')],
      passed: record.confirmed ? [t('通过', 'Passed'), 'ok']
        : [t('命令通过，结果版本待核对', 'Command passed, result version unconfirmed'), 'warn'],
      failed:[t('失败', 'Failed'), 'error'], interrupted:[t('已中断', 'Interrupted'), 'warn'],
    });
    verdict(row(detail, t('人工审阅', 'Manual review')), record.review, {
      pending:[t('待审阅', 'Pending')], accepted:[t('已接受', 'Accepted'), 'ok'], needs_changes:[t('需修改', 'Changes requested'), 'warn'],
    });
    action(detail, t('查看关联任务', 'View linked task'), current, async button => {
      button.setAttribute('aria-disabled', 'true');
      try {
        const { openPlanner } = await import('./planner.js');
        if (current() && button.isConnected && conversationId === gitConversationScope()) {
          openPlanner({ planId, taskId, attempt, conversationId, nativeSessionId: sessionId });
        }
      } catch {
        if (current()) unavailable(name, t('无法打开任务，请重试。', 'Could not open task. Try again.'));
      } finally {
        if (current()) button.removeAttribute('aria-disabled');
      }
    });
  }
  await select(0);
}

export async function showSessionDelivery(host, context, query, active) {
  const { conversationId, nativeSessionId, owner, workspace } = context;
  const runtime = conversationId !== 'classic-chat';
  const scope = runtime ? conversationId : null;
  const sessionId = runtime ? nativeSessionId : context.sessionId || owner?.sessionId;
  if (scope !== gitConversationScope() || runtime && (!workspace?.workspaceId || !workspace.workspaceEpoch)
    || owner && (owner.conversationId !== conversationId || owner.sessionId !== sessionId
      || runtime && ['projectId','repoId','workspaceId','workspaceEpoch'].some(key => owner[key] !== workspace[key]))) {
    note(host, t('会话身份尚未确认，请刷新。', 'Session identity unconfirmed. Refresh.'), 'warn');
    return;
  }
  const local = section(host, t('本地变更', 'Local changes'));
  const capture = row(local, t('会话捕获', 'Session capture'));
  const git = row(local, t('工作区 Git', 'Workspace Git'));
  const planner = section(host, t('Planner 记录', 'Planner records'));
  showRemote(host, runtime && sessionId && githubPullRequest(context.pullRequestUrl), active);
  const reads = [showGit(local, git, runtime && owner && sessionId, active)];
  if (sessionId) reads.push(showPlanner(planner, sessionId, scope, active));
  else note(planner, t('原生会话尚未确认', 'Native session unconfirmed'));
  if (sessionId && (runtime || owner)) reads.push(showCapture(capture, context, query, active));
  else capture.textContent = unknown();
  await Promise.all(reads);
  if (!active()) return;
  row(local, t('会话提交', 'Session commit'), unknown());
  note(local, t('仅捕获受支持的写入。工作区变更和路径重合无法证明差异或提交归属。',
    'Only supported writes are captured. Workspace changes and matching paths cannot establish ownership.'));
}
