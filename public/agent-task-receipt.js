import { externalAgent, reviewerIds } from './agent-model-list.js';
import { uiText as t } from './ui-language.js';

// Project only the captured task, never a live model selection, a raw driver
// response or the latest run on some other branch. Permission to execute is
// still checked by the host on every request.
export function taskReceipt(kind, task, { stopConfirmed = false } = {}) {
  const team = kind === 'team';
  const hidden = team && task.sealed !== true;
  const stopped = !team && (stopConfirmed || task.stopRequested || task.status === 'stop_requested');
  const members = task.members.map((member, index) => {
    const role = team ? task.preset.roles[index] : null;
    const driver = team ? role.profile : member.target;
    const returned = !hidden && !member.stopRequested && member.status === (team ? 'returned' : 'completed');
    const exited = !team && !member.cleanupPending && (member.reason === 'stopped' ||
      member.reason === 'cancel_unconfirmed' && member.cleanupConfirmed === true);
    const state = hidden ? 'unsealed' : returned ? 'returned' : exited ? 'stopped' : member.stopRequested ? 'stop_requested' : member.status;
    return {
      driver, model: team ? role.model : member.model, role: role?.name, state,
      canFollowUp: !team && !stopped && returned && driver === 'codex' &&
        !member.cleanupPending && member.canFollowUp !== false,
    };
  });
  const total = members.length;
  const returned = hidden ? null : members.filter(m => m.state === 'returned').length;
  const running = members.filter((m, i) => m.state === 'dispatching' && !task.members[i].cleanupPending).length;
  const locallyStopped = stopped && !task.members.some(m => m.cleanupPending) && members.some(m => m.state === 'stopped')
    && members.every(m => m.state === 'returned' || m.state === 'stopped');
  const state = hidden ? 'unsealed' : locallyStopped ? 'stopped' : stopped ? 'stop_requested'
    : !team && task.status === 'dispatching' ? 'dispatching'
      : returned === total ? 'completed' : returned ? 'partial' : 'unknown';
  const pending = !team && !stopped && task.receipt.state === 'pending'
    && ['completed', 'partial'].includes(task.status) && !running && returned > 0;
  const retryReturn = pending && ['runtime_busy', 'stop_in_progress'].includes(task.receipt.reason);
  // Only a sealed zero-send receipt can seed another review. In particular a
  // queued Codex may be unsent because its predecessor has not been cleaned up.
  const retryRoles = team && task.mode === 'review' && !hidden && !task.recordId &&
    !task.cleanup?.length && !task.members.some(m => m.cleanupPending) &&
    members.every(m => m.state === 'returned' || m.state === 'not_sent')
    ? task.preset.roles.filter((_, i) => members[i].state === 'not_sent') : [];
  return {
    state, members, returned, total, running,
    gaps: hidden ? null : total - returned - running,
    canStop: state === 'dispatching' && running > 0,
    canReturn: pending && (!task.receipt.reason || retryReturn), retryReturn, retryRoles,
  };
}

export function receiptProgress(receipt) {
  const { total, returned, running, gaps } = receipt;
  if (returned === null) return t('待封存', 'Awaiting seal');
  const parts = [t('已返回 ', 'Returned ') + returned + '/' + total];
  if (running) parts.push(t('执行中 ', 'Running ') + running);
  if (gaps) parts.push(t('缺口 ', 'Gaps ') + gaps);
  return parts.join(' · ');
}

export function reviewLimits(targets) {
  const codex = targets.filter(id => id === 'codex').length;
  const schedule = codex > 1 ? (codex === targets.length
    ? t('Codex 依次执行', 'Codex runs sequentially')
    : targets.some(externalAgent) ? t('Codex 依次执行，其他成员可并行', 'Codex runs sequentially. Other reviewers can run in parallel.')
      : t('Pi 可并行，Codex 依次执行', 'Pi can run in parallel. Codex runs sequentially'))
    : targets.length > 1 ? t('并行审阅', 'Parallel review') : t('独立审阅', 'Independent review');
  return schedule + t(' · 只读、无工具、不可写入项目或转委派', ' · Read-only, no tools, project writes or further delegation');
}

export function eligibleReviewer(role, review) {
  return role.toolLimit === 0 && role.thinking === 'default' && reviewerIds.includes(role.profile)
    && review?.profiles.some(p => p.id === role.profile && p.model === role.model) === true;
}
