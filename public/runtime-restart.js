import { runtimeSessionAction } from './api.js';
import { getRuntimeTransport, onRuntimeChange, onRuntimeSubmissionChange,
  runtimeStore, runtimeSubmissionBlocksLifecycle } from './runtime-state.js';
import { runtimeActionNotice } from './runtime-resources.js';
import { runtimeDisplayTitle } from './session-title.js';
import { localQueueVersion, retainLocalQueueForRestart } from './runtime-queue.js';
import { el } from './state.js';
import { confirmModal, confirmSurfaceMeta, dismissConfirm } from './ui/modal.js';
import { toast, withdrawToast } from './ui/toast.js';
import { uiText } from './ui-language.js';

const flags = ['turn', 'compaction', 'writes', 'unknown'];
const counts = ['processes', 'approvals', 'children', 'deliveries'];
const notices = new WeakMap();

// Only retire a receipt belonging to this conversation. Every user-initiated
// attempt gets its own token, even when the result has the same wording.
function clearRestartNotice(record) {
  withdrawToast(notices.get(record));
  notices.delete(record);
}
export function showRestartNotice(id, message, kind = 'warn') {
  const record = runtimeStore.get(id);
  const token = Symbol();
  if (record) {
    clearRestartNotice(record);
    notices.set(record, token);
  }
  toast(message, kind, { important: true, dedupeToken: token });
}

function verified(report) {
  const i = report?.impact;
  return report?.ok === true && typeof report.version === 'string' && /^[a-f0-9]{64}$/.test(report.version)
    && i && Object.keys(i).length === flags.length + counts.length
    && flags.every(k => typeof i[k] === 'boolean') && counts.every(k => Number.isSafeInteger(i[k]) && i[k] >= 0);
}

function restartPrompt(i, title, token, localQueue) {
  const work = [];
  if (i.turn) work.push(uiText('当前回复或排队的消息', 'the current reply or queued input'));
  if (i.compaction) work.push(uiText('上下文压缩', 'context compaction'));
  if (i.processes) work.push(uiText(i.processes + ' 个开发进程', i.processes + (i.processes === 1 ? ' development process' : ' development processes')));
  if (i.writes) work.push(uiText('待完成的写入', 'pending writes'));
  if (i.children) work.push(uiText(i.children + ' 个子任务', i.children + (i.children === 1 ? ' subtask' : ' subtasks')));
  const lines = [];
  if (work.length) lines.push(uiText('重启会中断' + work.join('、') + '。', 'Restarting interrupts ' + work.join(', ') + '.'));
  if (localQueue) lines.push(uiText('本地排队的消息将转为暂存，需手动发送。',
    'Messages queued in this window will be saved for you to send manually.'));
  if (i.approvals) lines.push(uiText(i.approvals + ' 个待审批请求将失效。', i.approvals + (i.approvals === 1 ? ' pending approval will expire.' : ' pending approvals will expire.')));
  if (i.deliveries) lines.push(uiText(i.deliveries + ' 个子任务结果可能无法送达。', i.deliveries + (i.deliveries === 1 ? ' subtask result may not arrive.' : ' subtask results may not arrive.')));
  if (i.unknown) lines.push(uiText('部分状态无法核实，重启可能中断未完成的工作。', 'Some activity could not be verified. Restarting may interrupt unfinished work.'));
  return {
    title: uiText('重启会话？', 'Restart session?'), context: title,
    message: lines.join(uiText('', ' ')),
    okText: uiText('重启会话', 'Restart session'), cancelText: uiText('取消', 'Cancel'),
    altText: i.unknown ? uiText('重新核对', 'Recheck') : '',
    danger: true, surface: 'runtime-restart', meta: { restart: token },
  };
}

// Call inside the per-conversation lifecycle flight. Rechecking is read-only,
// even if all work finishes while the user is deciding. Never retry a restart.
export async function restartRuntimeSession(owner, stillCurrent, signal) {
  const id = owner.conversationId, { epoch } = getRuntimeTransport();
  const branch = runtimeStore.get(id)?.branchEpoch;
  let localQueue = localQueueVersion(runtimeStore.get(id));
  const probe = new AbortController();
  const token = {}, cancelled = { ok: false, cancelled: true };
  const sameTarget = () => {
    const transport = getRuntimeTransport(), record = runtimeStore.get(id), latest = record?.owner;
    return !signal?.aborted && !probe.signal.aborted && record?.branchEpoch === branch
      && transport.online && !transport.recovering && epoch === transport.epoch
      && latest && Object.keys(owner).length === Object.keys(latest).length
      && Object.keys(owner).every(k => latest[k] === owner[k]) && stillCurrent();
  };
  let invalidate, changed = false;
  const current = () => sameTarget() && !changed && !runtimeSubmissionBlocksLifecycle(owner)
    && localQueueVersion(runtimeStore.get(id)) === localQueue;
  function withdraw() {
    if (current()) return;
    // Delivery takes the submission lease before removing the held ID. Once
    // either changes, releasing the lease must never revive the old consent.
    if (sameTarget() && invalidate && confirmSurfaceMeta()?.restart === token
      && (changed || localQueue || localQueueVersion(runtimeStore.get(id)))) {
      const sending = runtimeSubmissionBlocksLifecycle(owner);
      changed = true;
      invalidate({ label: uiText('重新核对', 'Recheck'), disabled: sending,
        message: sending ? uiText('本地队列已变化，消息正在发送。发送结束后可重新核对重启影响。',
          'The local queue changed. You can recheck the impact once the message finishes sending.')
          : uiText('本地队列已变化，会话尚未重启。请重新核对影响后再决定。',
            'The local queue changed. The session has not restarted. Recheck the impact before deciding.') });
      return;
    }
    probe.abort();
    if (confirmSurfaceMeta()?.restart === token) dismissConfirm();
  }
  let recheck = false, decision;
  const off = onRuntimeChange(withdraw), offSend = onRuntimeSubmissionChange(withdraw);
  document.addEventListener('pi-gui:session-rows', withdraw);
  signal?.addEventListener('abort', withdraw);
  try {
    while (current() && el.confirmLayer.hidden) {
      clearRestartNotice(runtimeStore.get(id));
      const timeout = AbortSignal.timeout(10000);
      const report = await runtimeSessionAction({ action: 'restart-impact', owner }, { signal: AbortSignal.any([probe.signal, timeout]) });
      if (!current() || !el.confirmLayer.hidden) return cancelled;
      if (!verified(report)) {
        const error = runtimeActionNotice(report, 'restart') || uiText('无法核对重启影响，会话未重启。请稍后重试。', 'Could not check the impact. The session was not restarted. Try again later.');
        return { ok: false, code: report?.code, error, checkedOnly: !['stale_runtime', 'stale_workspace'].includes(report?.code) };
      }
      const confirmed = Boolean(localQueue) || Object.values(report.impact).some(Boolean);
      if (confirmed) {
        const { item } = runtimeStore.get(id);
        const title = runtimeDisplayTitle(item, item.title || '', uiText('未命名会话', 'Untitled session'));
        const answer = await confirmModal({ ...restartPrompt(report.impact, title, token, localQueue),
          bindInvalidation: update => { invalidate = update; } });
        invalidate = null;
        if (!answer || !sameTarget() || runtimeSubmissionBlocksLifecycle(owner)) return cancelled;
        if (answer === 'alt') {
          localQueue = localQueueVersion(runtimeStore.get(id));
          changed = false;
          recheck = true;
          continue;
        }
        if (!current()) return cancelled;
      } else if (recheck) {
        showRestartNotice(id, uiText('目前没有会被中断的工作。需要重启时请再次点击重启。', 'No work would be interrupted now. Select Restart again to proceed.'), 'info');
        return cancelled;
      }
      decision = { version: report.version, confirmed };
      break;
    }
  } finally {
    off(); offSend(); document.removeEventListener('pi-gui:session-rows', withdraw);
    signal?.removeEventListener('abort', withdraw);
  }
  if (!decision || !current() || !el.confirmLayer.hidden) return cancelled;
  if (localQueue && !retainLocalQueueForRestart(runtimeStore.get(id), localQueue)) return cancelled;
  const result = await runtimeSessionAction({ action: 'restart', owner, args: decision }, { signal: AbortSignal.timeout(60000) });
  if (result?.network || typeof result?.ok !== 'boolean') {
    return { ok: false, network: true, error: uiText('重启结果未确认，请核对会话当前状态。', 'Restart could not be confirmed. Check the current session status.') };
  }
  const notice = runtimeActionNotice(result, 'restart');
  return notice ? { ...result, error: notice } : result;
}
