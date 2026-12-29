import { uiText as t } from './ui-language.js';
import { checkpointText, compareTaskCheckpoint, rebuildTaskCheckpoint, validCheckpointSummary } from './task-checkpoint-model.js';

function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function button(text, action, cls = 'btn') {
  const item = node('button', cls, text);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}

function statusLabel(status) {
  const labels = {
    pending: t('待处理', 'Pending'), in_progress: t('进行中', 'In progress'),
    failed: t('失败', 'Failed'), cancelled: t('已取消', 'Cancelled'), completed: t('已完成', 'Completed'),
    running: t('执行中', 'Running'), waiting: t('等待中', 'Waiting'), error: t('失败', 'Failed'),
    interrupted: t('已中断', 'Interrupted'), incomplete: t('未完成', 'Incomplete'), success: t('成功', 'Succeeded'),
  };
  return labels[status] || t('状态未知', 'Unknown');
}

function attribution(row) {
  return {
    user: t('用户消息', 'User message'), assistant: t('助手消息', 'Assistant message'),
    plan: t('任务计划', 'Task plan') + ' · gui_plan', tools: t('执行记录', 'Execution record'),
    summary: t('压缩摘要', 'Compaction summary'),
  }[row.kind];
}

export function checkpointSuggestion(data) {
  if (data.approvals) return t('先在当前会话查看待审批事项。', 'Review the pending approvals in this conversation.');
  if (data.question) return t('核对助手最后提出的问题。', 'Review the last question from the assistant.');
  if (data.laterInput) return t('对照后续用户消息，确认计划是否仍然适用。', 'Check the plan against the later user messages.');
  if (data.next) return t('核对「' + data.next.title + '」的进展和执行条件。', 'Check progress and prerequisites for “' + data.next.title + '”.');
  if (data.tools.some(tool => ['error', 'interrupted'].includes(tool.state))) {
    return t('核对失败或中断的执行记录。', 'Review failed or interrupted executions.');
  }
  return t('对照用户目标核实验收结果。', 'Check the outcome against the user’s goal.');
}

function notes(text) { return node('div', 'task-recap-note', text); }
function heading(text) { return node('h4', 'task-recap-section', text); }

// Shared by the Runtime and Classic modal owners. Keep source text in this
// dialog only. No markdown, linkification, draft insertion or command actions.
export function mountTaskRecap({ card, close, current, signal, data, before, readSummary, readHistory,
  historyLabel, initialError = false, pending = false }) {
  const body = node('div', 'task-recap-body');
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-label', t('任务回顾详情', 'Task recap details'));
  const status = notes('');
  status.setAttribute('role', 'status');
  const actions = node('div', 'modal-actions');
  const back = button(t('返回回顾', 'Back to recap'), () => {
    body.replaceChildren(content);
    body.scrollTop = 0;
    status.textContent = '';
    actions.replaceChildren(...mainActions);
    body.focus();
  });
  const dismiss = button(t('关闭', 'Close'), close);
  const check = button(t('核对压缩摘要', 'Check summary'), compare, 'btn task-recap-check');
  const saved = button(t('压缩前检查点', 'Before compaction'), () => {
    body.replaceChildren(render(before, t('上次压缩开始时的本地记录', 'Local snapshot at the last compaction start')));
    body.scrollTop = 0;
    status.textContent = '';
    actions.replaceChildren(back, dismiss);
    body.focus();
  }, 'btn ghost task-recap-saved');
  const mainActions = [...(before ? [saved] : []), ...(readSummary ? [check] : []), dismiss];
  const content = render(data, historyLabel);
  if (initialError) status.textContent = t('暂时无法核对原生记录。', 'Native history could not be verified.');
  actions.append(...mainActions);
  body.append(content);
  card.append(body, status, actions);

  function source(row, label) {
    const box = node('div', 'task-recap-source');
    const show = button(t('查看来源', 'Source'), () => {
      const region = box.querySelector('.task-recap-quote');
      if (region) {
        region.remove();
        show.setAttribute('aria-expanded', 'false');
        return;
      }
      if (!current()) return;
      const block = node('div', 'task-recap-quote');
      const origin = [attribution(row), row.messageId ? '#' + row.messageId
        : row.position ? t('窗口第 ' + row.position + ' 项', 'Window item ' + row.position) : '',
      row.at ? new Date(row.at).toLocaleString() : '', row.clipped ? t('节选', 'Excerpt') : ''].filter(Boolean);
      block.append(notes(origin.join(' · ')));
      if (row.kind === 'plan') {
        if (row.explanation) block.append(node('p', '', row.explanation));
        for (const task of row.tasks) block.append(node('div', '', statusLabel(task.status) + ' · ' + task.title));
      } else block.append(node('div', '', row.text));
      box.append(block);
      show.setAttribute('aria-expanded', 'true');
    }, 'btn micro ghost task-recap-show');
    show.setAttribute('aria-label', t('查看来源', 'Source') + ' · ' + checkpointText(label, 56));
    show.setAttribute('aria-expanded', 'false');
    const line = node('div', 'task-recap-line');
    line.append(node('span', '', label), show);
    box.append(line);
    return box;
  }

  function render(snapshot, origin) {
    const panel = node('div', 'task-recap-content');
    panel.append(notes([origin, t('历史引文仅供核对，不构成新的操作授权。', 'History is for review only. It grants no permission to act.')].filter(Boolean).join(' · ')));
    if (!snapshot?.hasEvidence) {
      panel.append(notes(t('当前范围内没有可回顾的记录。', 'No records to review in this window.')));
      return panel;
    }
    if (snapshot.partial) panel.append(notes(t('仅覆盖可读的部分记录。', 'Only part of the history is available.')));
    panel.append(heading(t('用户目标 · 最近消息', 'Goal · Recent user messages')));
    if (!snapshot.goals.length) panel.append(notes(t('可读范围内没有用户原话。', 'No user text in this window.')));
    for (const goal of snapshot.goals) panel.append(source(goal, checkpointText(goal.text, 168)));
    panel.append(heading(t('建议下一步', 'Suggested next step')), node('div', '', checkpointSuggestion(snapshot)));
    panel.append(heading(t('待确认', 'Needs review')));
    if (snapshot.approvals) panel.append(node('div', '', t('待审批 ' + snapshot.approvals + ' 项', snapshot.approvals + ' pending approvals')));
    if (snapshot.question) panel.append(source(snapshot.question, t('助手提问 · ', 'Assistant asked · ') + snapshot.question.text));
    if (!snapshot.approvals && !snapshot.question) panel.append(notes(t('未见明确的待确认项。', 'No explicit requests found.')));
    const plan = snapshot.plan;
    panel.append(heading(t('最近计划', 'Latest plan') + (plan ? ' · ' + plan.completed + '/' + plan.total : '')));
    if (!plan) panel.append(notes(t('未找到有效的任务列表。', 'No valid plan found.')));
    else {
      const hint = [plan.revision !== null ? t('版本 ', 'Revision ') + plan.revision : t('未核实计划版本', 'Unverified revision'),
        plan.turnId ? '' : t('回合归属不确定', 'Turn unknown'),
        snapshot.laterInput ? t('计划首次出现后还有用户输入', 'Later user messages present') : ''].filter(Boolean);
      panel.append(source(plan, hint.join(' · ')));
      for (const [title, statuses] of [
        [t('未完成', 'Unfinished'), ['in_progress', 'pending', 'failed']],
        [t('已完成', 'Completed'), ['completed']], [t('已取消', 'Cancelled'), ['cancelled']],
      ]) {
        const tasks = plan.tasks.filter(task => statuses.includes(task.status));
        if (!tasks.length && statuses[0] === 'cancelled') continue;
        panel.append(notes(title + ' · ' + tasks.length));
        for (const task of tasks) {
          const line = node('div', 'task-recap-task', (statuses.length === 1 ? '' : statusLabel(task.status) + ' · ') + task.title);
          line.dataset.state = task.status;
          panel.append(line);
        }
      }
    }
    panel.append(heading(t('关键事实与约束 · 原文节选', 'Facts and constraints · Excerpts')));
    for (const fact of snapshot.facts) panel.append(source(fact, attribution(fact) + ' · ' + fact.text));
    if (snapshot.answer) panel.append(source(snapshot.answer, t('最近回复 · ', 'Latest reply · ') + checkpointText(snapshot.answer.text, 168)));
    if (!snapshot.facts.length && !snapshot.answer) panel.append(notes(t('没有可引用的语句。', 'No excerpts available.')));
    panel.append(heading(t('最近执行记录', 'Recent execution')));
    if (!snapshot.tools.length) panel.append(notes(t('可读范围内没有工具记录。', 'No tool records in this window.')));
    for (const tool of snapshot.tools) {
      const line = node('div', 'task-recap-tool', [statusLabel(tool.state), tool.text, tool.duration !== null ? tool.duration + ' ms' : ''].filter(Boolean).join(' · '));
      line.dataset.state = tool.state;
      panel.append(line);
    }
    return panel;
  }

  async function compare() {
    if (check.disabled || !current()) return;
    status.textContent = t('正在核对当前分支…', 'Checking the current branch…');
    check.disabled = true;
    dismiss.focus();
    let result, packet;
    try {
      result = await readSummary(signal);
      if (current() && result?.summary && validCheckpointSummary(result) && !before && readHistory) {
        packet = await readHistory(signal);
      }
    } catch { /* Keep the local checkpoint readable after a failed read. */ }
    if (!current() || signal.aborted) return;
    check.disabled = false;
    if (!validCheckpointSummary(result)) {
      status.textContent = t('无法核对当前分支的摘要，请重试。', 'Could not verify the branch summary. Try again.');
      return;
    }
    const summary = result.summary;
    if (!summary) {
      status.textContent = t('本分支尚无已保存的摘要。', 'No saved summary on this branch.');
      return;
    }
    const panel = node('div', 'task-recap-content');
    panel.append(heading(t('本分支最新摘要', 'Latest branch summary')),
      source({ kind: 'summary', text: summary.text, messageId: summary.entryId, clipped: summary.truncated },
        checkpointText(summary.text, 188) || t('摘要正文为空', 'Empty summary')));
    if (summary.truncated) panel.append(notes(t('摘要过长，仅核对已返回片段。', 'Only the returned part of the summary is checked.')));
    const rebuilt = !before && rebuildTaskCheckpoint(packet, summary);
    const baseline = before || rebuilt;
    if (baseline) {
      panel.append(heading(before ? t('压缩前检查点', 'Before compaction') : t('按原生边界重建 · 部分记录', 'Rebuilt at native boundary · Partial')));
      panel.append(notes(t('只比对原文和任务标题。未找到的内容可能已改写或仍在保留的消息中。任务状态和授权须另行核实。',
        'Literal excerpts and titles only. Missing text may be paraphrased or in retained messages. Verify status and permissions separately.')));
      if (before) panel.append(notes(t('本地记录与最新摘要分别取自当前分支，无法证明属于同一次压缩。',
        'The local snapshot and latest summary are from this branch. Their exact pairing is unknown.')));
      const comparison = compareTaskCheckpoint(baseline, summary);
      const count = comparison.rows.length;
      panel.append(heading(count ? t('未逐字找到 ' + comparison.unmatched + ' / ' + count + ' 项',
        comparison.unmatched + ' of ' + count + ' not found verbatim') : t('没有可比对的引文', 'No excerpts to compare')));
      for (const row of comparison.rows.sort((a, b) => Number(a.found) - Number(b.found))) {
        const label = [row.found ? t('找到原文', 'Found') : t('请复核', 'Review'), row.status ? statusLabel(row.status) : attribution(row.ref),
          checkpointText(row.text, 180)].join(' · ');
        panel.append(source(row.ref, label));
      }
    } else panel.append(notes(t('没有可核实的压缩前边界，无法判断遗漏。', 'The pre-compaction boundary is unavailable. Coverage is unknown.')));
    actions.replaceChildren(back, dismiss);
    body.replaceChildren(panel);
    status.textContent = '';
    body.scrollTop = 0;
    body.focus();
  }
}
