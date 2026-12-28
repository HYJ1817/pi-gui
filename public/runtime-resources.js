/* One authoritative running-count projection and launch path for every view.
 * Counts include external classic children and cleanup_pending. Never count
 * DOM rows or infer completed cleanup from an individual item. */
import { fetchRuntimeSessions, runtimeSessionAction } from './api.js';
import { getRuntimeTransport, runtimeStore, seedRuntimeSnapshot, onRuntimeLifecycle, refreshRuntimeViews } from './runtime-state.js';
import { isRuntimeCompacting, runtimeCompactionId } from './runtime-store.js';
import { uiText } from './ui-language.js';

export function runtimeClosePrompt(record) {
  return {
    title: uiText('关闭会话？', 'Close session?'),
    context: record.item.title || '',
    message: uiText('关闭会中断当前任务，待审批请求将失效。已保存的历史记录会保留。',
      'Closing interrupts any active task and expires pending approvals. Saved history is kept.'),
    okText: uiText('关闭会话', 'Close session'),
    cancelText: uiText('取消', 'Cancel'),
    danger: true,
  };
}

export function resourceText(resources = runtimeStore.resources()) {
  if (!Number.isInteger(resources?.totalCount) || resources.totalCount < 0) {
    return uiText('运行数量暂不可用', 'Running count unavailable');
  }
  return uiText(`${resources.totalCount} 个会话正在运行`, `${resources.totalCount} sessions running`);
}
export function runtimeActionNotice(result, action) {
  if (action === 'restart' && ['restart_impact_changed', 'restart_confirmation_required'].includes(result?.code)) {
    return uiText('会话中的工作已有变化，未重启。请再次点击重启，核对当前影响。',
      'Session activity changed. No restart was performed. Select Restart again to check the current impact.');
  }
  if (action === 'restart' && ['stale_runtime', 'stale_workspace'].includes(result?.code)) {
    return uiText('会话已变化，请重新选择要重启的会话。', 'The session changed. Select the session you want to restart again.');
  }
  if (action === 'restart' && result?.code === 'edit_in_progress') {
    return uiText('请先完成消息编辑或核对编辑结果，再重启会话。', 'Finish editing or verify the edit result before restarting.');
  }
  if (result?.code === 'workspace_unavailable') {
    return uiText('项目目录不可用，请选择其他项目。', 'Project folder unavailable. Choose another project.');
  }
  if (result?.code === 'runtime_submission_pending') {
    return uiText('正在确认消息是否发出，请稍后再重启或关闭此会话。', 'Wait for the send result before restarting or closing this session.');
  }
  if (action === 'restart' && result?.code === 'session_unavailable') {
    return uiText(
      '无法核对会话历史，重启未完成。请确认原会话文件可用，再刷新会话状态。',
      'Restart could not verify session history. Check the original session file and refresh the session status.',
    );
  }
  if (result?.code === 'runtime_busy') {
    return uiText(
      '此会话已有任务正在执行，草稿已保留；可以切到其它会话继续。',
      'This session already has a task running. The draft was kept, so you can switch to another session.',
    );
  }
  if (result?.code === 'tool_guard_unavailable') {
    return uiText(
      '工具写入协调未能就绪，输入已保留；请等待任务结束后，手动重启受影响会话再试。',
      'Tool-write coordination is unavailable. The input was kept. Wait for the task to finish, then restart the affected session and try again.',
    );
  }
  if (result?.code === 'cleanup_pending') {
    return uiText('清理未完成。请等待清理完成后再试。', 'Cleanup is still in progress. Wait for it to finish, then try again.');
  }
  return null;
}

// The Composer, command palette and independent-session dialog can all stop
// the same compaction. A delayed HTTP reply must never lock its successor.
const compactionStops = new WeakMap();
function currentCompactionStop(record) {
  const attempt = compactionStops.get(record);
  if (!attempt || attempt.epoch !== getRuntimeTransport().epoch
    || attempt.id !== runtimeCompactionId(record) || attempt.revision !== record.compactionRevision) return null;
  return Object.keys(attempt.owner).every(key => attempt.owner[key] === record.owner?.[key]) ? attempt : null;
}

export function compactionStopPending(record) {
  return record.item.stop?.pending === true || currentCompactionStop(record)?.pending === true;
}

export function runtimeCompactionStatus(record, { alreadyVisible = false } = {}) {
  const attempt = currentCompactionStop(record);
  if (record.item.compactionUnconfirmed || attempt?.pending === false) {
    return compactionStopPending(record)
      ? uiText('压缩状态未确认，仍在等待停止。可重启当前会话。', 'Compaction status is unknown. Still waiting for Stop. You can restart the session.')
      : uiText('压缩状态未确认，请重试停止或重启当前会话。', 'Compaction status is unknown. Try Stop again or restart the session.');
  }
  if (compactionStopPending(record)) return uiText('正在停止上下文压缩…', 'Stopping context compaction…');
  return alreadyVisible ? '' : uiText('正在压缩上下文', 'Compacting context');
}

function validCompactionReadback(snapshot, record, { owner, id }) {
  if (!snapshot?.ok || snapshot.backendInstance !== owner.backendInstance || !Array.isArray(snapshot.items)
    || snapshot.items.some(item => !item?.conversationId)) return false;
  const item = snapshot.items.find(entry => entry.conversationId === owner.conversationId);
  if (!item || (id && (typeof item.compacting !== 'boolean' || (item.compacting && !item.compactionId)))) return false;
  if (Object.keys(owner).every(key => item.owner?.[key] === owner[key])) return true;
  // As with runtime_state, only a strictly newer revision can replace an owner.
  if (!Number.isInteger(item.revision) || item.revision <= (record.item.revision || 0)) return false;
  return item.owner === null || (item.owner?.backendInstance === owner.backendInstance && item.owner.conversationId === owner.conversationId);
}

export async function stopRuntimeCompaction(record) {
  const transport = getRuntimeTransport();
  if (!transport.online || transport.recovering) return;
  if (!record?.owner || !isRuntimeCompacting(record) || compactionStopPending(record)) return;
  const owner = { ...record.owner };
  const attempt = { owner, epoch: transport.epoch, id: runtimeCompactionId(record), revision: record.compactionRevision, pending: true };
  const current = () => runtimeStore.get(owner.conversationId) === record && isRuntimeCompacting(record)
    && currentCompactionStop(record) === attempt;
  compactionStops.set(record, attempt);
  refreshRuntimeViews();
  const command = { type: 'abort', ...(attempt.id ? { compactionId: attempt.id } : {}) };
  // A transport timeout only permits a new status check. Send remains blocked
  // until the server reports that the reservation has actually been retired.
  try {
    await runtimeSessionAction({ action: 'command', owner, command }, { signal: AbortSignal.timeout(45_000) });
    if (!current()) return;
    const snapshot = await fetchRuntimeSessions({ signal: AbortSignal.timeout(5_000) });
    if (current() && validCompactionReadback(snapshot, record, attempt)) seedRuntimeSnapshot(snapshot);
  } finally {
    // A successful HTTP response alone does not confirm that Pi stopped.
    if (current()) {
      attempt.pending = false;
      refreshRuntimeViews();
    }
  }
}

// A registration receipt proves one row, never the backend epoch or resource
// counts. Existing rows may have acquired a newer owner while HTTP was pending.
export function readOnlyOpenIdentity(store, transport, payload, receipt, captured, seed) {
  const backendInstance = store.backendInstance(), backendEpoch = store.backendEpoch();
  if (!payload) return { backendInstance, backendEpoch, transportEpoch: transport.epoch,
    usable: Boolean(backendInstance && transport.online && !transport.recovering) };
  const { args } = payload;
  const item = receipt?.item, workspace = item?.workspace;
  if (!captured?.usable || !transport.online || transport.recovering
    || transport.epoch !== captured.transportEpoch || backendEpoch !== captured.backendEpoch
    || backendInstance !== captured.backendInstance || receipt?.backendInstance !== backendInstance
    || payload.action !== 'open-session' || args?.readOnly !== true || receipt.ok !== true
    || !receipt.conversationId || item?.conversationId !== receipt.conversationId
    || item.kind !== 'project' || !workspace?.projectId || !workspace.workspaceId || workspace.workspaceEpoch == null
    || workspace.cwd !== args.project || item.nativeSessionId !== (args.session ?? null)
    || (!args.session && (item.provisional !== true || ((args.reuseDraft || args.freshDraft) && item.projectDraft !== true)
      || args.freshDraft && item.independentDraft !== true))) return false;
  const existing = store.get(item.conversationId);
  if (existing) {
    return existing.item.kind === 'project' && existing.item.nativeSessionId === item.nativeSessionId
      && ['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd'].every(key => existing.item.workspace?.[key] === workspace[key]);
  }
  if (receipt.owner !== null || item.owner !== null || item.lifecycle !== 'dormant'
    || item.activity !== 'idle' || item.error !== null) return false;
  return seed({ backendInstance, items: [item] }) === true;
}

export function createResourceLauncher({ read, send, seed = () => {}, capture, accept, refresh, canRead = () => true }) {
  return async (payload, options) => {
    const captured = capture?.();
    const result = await send(payload, options);
    // Keep the operation result, but never let its readback compete with
    // recovery or install an old connection's owner in the new registry.
    const current = () => !options?.signal?.aborted && canRead(captured);
    if (!current()) return result;
    if (accept?.(payload, result, captured)) {
      void refresh().catch(() => {});
      return result;
    }
    // Readback updates counts and owners, never authorizes or repeats a launch.
    // A failed readback must not hide the actual operation result.
    try {
      const snapshot = await read(options);
      if (current() && snapshot?.ok !== false) seed(snapshot);
    } catch { /* Best-effort readback; lifecycle refresh reconciles later. */ }
    return result;
  };
}

// Sidebar and command-palette lifecycle entries share one per-conversation flight.
const lifecycleActions = new Map();
export function runtimeLifecyclePending(conversationId) {
  return lifecycleActions.has(conversationId);
}
export function runRuntimeLifecycleAction(conversationId, run) {
  if (lifecycleActions.has(conversationId)) return lifecycleActions.get(conversationId);
  const task = Promise.resolve().then(run).finally(() => {
    if (lifecycleActions.get(conversationId) === task) lifecycleActions.delete(conversationId);
  });
  lifecycleActions.set(conversationId, task);
  return task;
}

let pending = null, deferred = false;
export function refreshRuntimeResources({ afterMutation = false } = {}) {
  const transportAtStart = getRuntimeTransport();
  if (transportAtStart.recovering) {
    deferred = true;
    return Promise.resolve(false);
  }
  if (pending?.epoch === transportAtStart.epoch) {
    // A read started before the mutation cannot confirm its resulting owner.
    if (afterMutation) pending.again = true;
    return pending.promise;
  }
  // A late GET can neither consume the next connection's trailing refresh
  // nor clear the new reader when its own cleanup eventually runs.
  const reader = pending = { epoch: transportAtStart.epoch, again: false };
  deferred = false;
  reader.promise = (async () => {
    try {
      do {
        reader.again = false;
        try {
          const snapshot = await fetchRuntimeSessions({ signal: AbortSignal.timeout(10000) });
          const transport = getRuntimeTransport();
          if (snapshot?.ok !== false && Array.isArray(snapshot?.items)
            && transport.epoch === transportAtStart.epoch && !transport.recovering) seedRuntimeSnapshot(snapshot);
        } catch (error) {
          // Preserve a queued tail read even when the older request fails.
          if (!reader.again) throw error;
        }
      } while (reader.again && getRuntimeTransport().epoch === reader.epoch);
    } finally {
      // Clear synchronously with the last read, not in a later promise callback.
      if (pending === reader) pending = null;
    }
  })();
  return reader.promise;
}
export function flushDeferredRuntimeResources() {
  if (!deferred || getRuntimeTransport().recovering) return Promise.resolve(false);
  return refreshRuntimeResources();
}
onRuntimeLifecycle(() => {
  void refreshRuntimeResources({ afterMutation: true }).catch(() => {});
});

export const launchRuntimeSession = createResourceLauncher({
  read: fetchRuntimeSessions, send: runtimeSessionAction, seed: seedRuntimeSnapshot,
  capture: () => readOnlyOpenIdentity(runtimeStore, getRuntimeTransport()),
  canRead: captured => {
    const transport = getRuntimeTransport();
    return transport.online && !transport.recovering && transport.epoch === captured.transportEpoch
      && runtimeStore.backendEpoch() === captured.backendEpoch;
  },
  accept: (payload, receipt, captured) => readOnlyOpenIdentity(runtimeStore, getRuntimeTransport(), payload, receipt, captured, seedRuntimeSnapshot),
  refresh: () => refreshRuntimeResources({ afterMutation: true }),
});
