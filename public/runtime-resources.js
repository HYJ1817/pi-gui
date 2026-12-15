/* One authoritative running-count projection and launch path for every view.
 * Counts include external classic children and cleanup_pending. Never count
 * DOM rows or infer completed cleanup from an individual item. */
import { fetchRuntimeSessions, runtimeSessionAction } from './api.js';
import { runtimeStore, seedRuntimeSnapshot, onRuntimeLifecycle } from './runtime-state.js';
import { uiText } from './ui-language.js';

export function resourceText(resources = runtimeStore.resources()) {
  if (!Number.isInteger(resources?.totalCount) || resources.totalCount < 0) {
    return uiText('运行数量暂不可用', 'Running count unavailable');
  }
  return uiText(`${resources.totalCount} 个会话正在运行`, `${resources.totalCount} sessions running`);
}
export function runtimeActionNotice(result) {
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

export function createResourceLauncher({ read, send, seed = () => {} }) {
  return async (payload, options) => {
    const result = await send(payload, options);
    // Readback updates counts and owners, never authorizes or repeats a launch.
    // A failed readback must not hide the actual operation result.
    try {
      const snapshot = await read();
      if (snapshot?.ok !== false) seed(snapshot);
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

let pending = null, again = false;
export function refreshRuntimeResources({ afterMutation = false } = {}) {
  if (pending) {
    // A read started before the mutation cannot confirm its resulting owner.
    if (afterMutation) again = true;
    return pending;
  }
  pending = (async () => {
    try {
      do {
        again = false;
        try {
          const snapshot = await fetchRuntimeSessions();
          if (snapshot?.ok !== false && Array.isArray(snapshot?.items)) seedRuntimeSnapshot(snapshot);
        } catch (error) {
          // Preserve a queued tail read even when the older request fails.
          if (!again) throw error;
        }
      } while (again);
    } finally {
      // Clear synchronously with the last read, not in a later promise callback.
      pending = null;
    }
  })();
  return pending;
}
onRuntimeLifecycle(() => {
  if (pending) again = true;
  else void refreshRuntimeResources().catch(() => {});
});

export const launchRuntimeSession = createResourceLauncher({
  read: fetchRuntimeSessions, send: runtimeSessionAction, seed: seedRuntimeSnapshot,
});
