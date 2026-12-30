/* Parent-local presentation only. Delivery includes failure reports. Neither
 * a report, model prose nor a manual decision is evidence of passing tests. */
import { uiText as t } from './ui-language.js';

const execution = {
  completed: ['完成', 'Completed'], failed: ['失败', 'Failed'], interrupted: ['中断', 'Interrupted'],
  cancelled: ['取消', 'Cancelled'], running: ['运行中', 'Running'], waiting: ['等待中', 'Waiting'],
  cancelling: ['取消中', 'Cancelling'], queued: ['排队中', 'Queued'], preparing: ['准备中', 'Preparing'],
  starting: ['启动中', 'Starting'], unknown: ['未知', 'Unknown'],
};
const delivery = {
  recorded: ['已收录', 'Recorded'], pending: ['待收录', 'Pending'], disposed: ['已停止回传', 'Delivery stopped'],
  unknown: ['收录未知', 'Unknown'],
};
const review = { accepted: ['已通过', 'Accepted'], rejected: ['需修改', 'Needs changes'], pending: ['待验收', 'Pending'] };
const hasReport = state => ['completed', 'failed', 'interrupted', 'cancelled'].includes(state);
const canReview = task => task.state === 'completed' && task.canViewDetails && task.receipt?.state === 'recorded';
const decisionFor = (record, task) => canReview(task) ? record.reviews.get(task.taskId) : null;
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const count = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
const format = (counts, labels) => Object.keys(labels).filter(key => counts[key])
  .map(key => t(...labels[key]) + ' ' + counts[key]).join(' · ');

function totals(record) {
  const tasks = {}, reports = {}, decisions = {};
  for (const task of record.tasks.values()) {
    const state = record.unverified.has(task.taskId) ? 'unknown' : task.state;
    count(tasks, state);
    if (hasReport(state) && !task.recoveryRequired) count(reports, task.receipt?.state || 'unknown');
    if (state === 'completed') count(decisions, decisionFor(record, task) || 'pending');
  }
  const waiting = tasks.unknown ? t('未知', 'Unknown') : t('暂无结果', 'No results yet');
  return [
    [t('执行', 'Execution'), format(tasks, execution), tasks.failed || tasks.interrupted],
    [t('结果收录', 'Parent session'), format(reports, delivery) || waiting],
    [t('验证', 'Verification'), tasks.completed ? t('待验证 ', 'Unverified ') + tasks.completed : waiting],
    [t('人工验收', 'Manual review'), format(decisions, review) || waiting, decisions.rejected],
  ];
}

// A single persistent summary, including when the task list is collapsed.
// No per-task toasts, live announcements or lifecycle listeners.
export function createReceiptSummary() {
  const node = document.createElement('dl');
  node.className = 'native-subagent-summary';
  const cells = [];
  function update(record) {
    node.hidden = !record.tasks.size;
    if (node.hidden) { node.replaceChildren(); cells.length = 0; return; }
    node.setAttribute('aria-label', t('子任务交付回执', 'Task delivery receipts'));
    totals(record).forEach(([label, value, failed], index) => {
      if (!cells[index]) {
        const cell = document.createElement('div');
        cell.append(document.createElement('dt'), document.createElement('dd'));
        cells.push(cell);
        node.append(cell);
      }
      const cell = cells[index];
      setText(cell.firstChild, label);
      setText(cell.lastChild, value);
      cell.classList.toggle('has-failure', Boolean(failed));
    });
  }
  return { node, update };
}

// The project list consumes the same receipt, without mounting controls or
// mistaking a page-local decision for a durable Planner review.
export function taskReceiptFacts(task, record, { project = false } = {}) {
  if (record.unverified.has(task.taskId) || task.recoveryRequired || task.state === 'unknown') {
    return { text: t('状态待核对', 'Status unconfirmed'), decision: null };
  }
  if (!hasReport(task.state)) return { text: '', decision: null };
  const completed = task.state === 'completed', decision = decisionFor(record, task);
  const state = task.receipt?.state || 'unknown';
  const label = state === 'recorded' && !completed ? t('执行记录已收录', 'Outcome recorded') : t(...delivery[state]);
  const verdict = decision && project ? t('本页意见', 'Page review') + ' · ' + t(...review[decision])
    : t(...review[decision || 'pending']);
  return { text: [label, completed && t('待验证', 'Unverified'), completed && verdict].filter(Boolean).join(' · '), decision };
}

export function updateTaskReceipt(row, task, record, readOnly, decide) {
  let line = row.querySelector('.native-subagent-receipt');
  let actions = row.querySelector('.native-subagent-review');
  const unverified = record.unverified.has(task.taskId);
  const report = hasReport(task.state) && !task.recoveryRequired;
  const { text, decision } = taskReceiptFacts(task, record);
  if (report || unverified) {
    if (!line) {
      line = document.createElement('span');
      line.className = 'native-subagent-receipt';
      row.querySelector('.tl-head').append(line);
    }
    setText(line, text);
    line.hidden = false;
  } else line?.remove();

  // Only the user's own choice in the current page can set this marker.
  // Keep it out of child commands, durable ledgers and read-only history.
  if (!canReview(task) || readOnly) {
    if (actions?.contains(document.activeElement)) row.querySelector('.tl-toggle').focus({ preventScroll: true });
    actions?.remove();
    return;
  }
  if (!actions) {
    actions = document.createElement('div');
    actions.className = 'native-subagent-review';
    actions.setAttribute('role', 'group');
    actions.append(document.createElement('span'));
    for (const value of ['accepted', 'rejected']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn ghost tiny';
      button.dataset.decision = value;
      actions.append(button);
    }
    row.querySelector('.tl-more').append(actions);
  }
  const label = t('人工验收（仅本页）', 'Manual review (this page only)');
  actions.setAttribute('aria-label', label);
  setText(actions.firstChild, label);
  for (const button of actions.querySelectorAll('button')) {
    const value = button.dataset.decision;
    const text = value === 'accepted' ? t('通过', 'Accept') : t('需修改', 'Needs changes');
    setText(button, text);
    button.setAttribute('aria-pressed', String(value === decision && !unverified));
    button.setAttribute('aria-disabled', String(unverified));
    button.setAttribute('aria-label', text + t('：', ': ') + task.name);
    button.onclick = () => { if (!unverified && !actions.hidden) decide(task, value); };
  }
}
