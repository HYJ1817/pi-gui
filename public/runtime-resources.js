/* One authoritative running-count projection and launch path for every view.
 * Counts include external classic children and cleanup_pending. Never count
 * DOM rows or infer completed cleanup from an individual item. */
import { fetchRuntimeSessions, runtimeSessionAction } from './api.js';
import { runtimeStore, seedRuntimeSnapshot, onRuntimeChange, onRuntimeLifecycle } from './runtime-state.js';

export function resourceText(resources = runtimeStore.resources()) {
  if (!Number.isInteger(resources?.totalCount) || resources.totalCount < 0) return '运行数量暂不可用';
  return `${resources.totalCount} 个会话正在运行`;
}
export function runtimeActionNotice(result) {
  if (result?.code === 'runtime_busy') return '此会话已有任务正在执行，草稿已保留；可以切到其它会话继续。';
  if (result?.code === 'tool_guard_unavailable') return '工具写入协调未能就绪，输入已保留；请等待任务结束后，手动重启受影响会话再试。';
  if (result?.code === 'cleanup_pending') return '清理未完成。请等待清理完成后再试。';
  return null;
}

export function createResourceLauncher({ read, send, seed = () => {} }) {
  return async payload => {
    const result = await send(payload);
    // Readback updates counts and owners, never authorizes or repeats a launch.
    // A failed readback must not hide the actual operation result.
    try {
      const snapshot = await read();
      if (snapshot?.ok !== false) seed(snapshot);
    } catch { /* Best-effort readback; lifecycle refresh reconciles later. */ }
    return result;
  };
}

let pending = null, again = false;
export function refreshRuntimeResources() {
  if (pending) return pending;
  pending = (async () => {
    do {
      again = false;
      const snapshot = await fetchRuntimeSessions();
      if (snapshot?.ok !== false && Array.isArray(snapshot?.items)) seedRuntimeSnapshot(snapshot);
    } while (again);
  })().finally(() => { pending = null; });
  return pending;
}
onRuntimeLifecycle(() => {
  if (pending) again = true;
  else void refreshRuntimeResources().catch(() => {});
});

export const launchRuntimeSession = createResourceLauncher({
  read: fetchRuntimeSessions, send: runtimeSessionAction, seed: seedRuntimeSnapshot,
});

// An open-session receipt can precede Pi's ready frame and native session binding.
// Wait for that exact runtime to bind a session; a restart or replacement cannot inherit the prompt.
function waitForReadyOwner(expected) {
  return new Promise(resolve => {
    const fields = Object.keys(expected).filter(key => key !== 'sessionId');
    const finish = owner => { clearTimeout(timer); unsubscribe(); resolve(owner); };
    const inspect = () => {
      const record = runtimeStore.get(expected.conversationId);
      if (!record) return;
      const { item, owner } = record;
      if (!owner || fields.some(key => owner[key] !== expected[key])
        || (expected.sessionId && owner.sessionId !== expected.sessionId)
        || !['starting', 'ready'].includes(item.lifecycle)) return finish(null);
      if (item.lifecycle === 'ready' && owner.sessionId) finish({ ...owner });
    };
    const unsubscribe = onRuntimeChange(inspect);
    const timer = setTimeout(() => finish(null), 30_000);
    inspect();
  });
}

export async function prepareRuntimeDraft(project, requestId) {
  const launch = await launchRuntimeSession({ action: 'open-session', args: { project, requestId } });
  if (launch?.cancelled) return launch;
  if (!launch?.ok || !launch.owner) return { ok: false, error: runtimeActionNotice(launch) || '会话启动失败，草稿已保留。' };
  const owner = await waitForReadyOwner(launch.owner);
  if (!owner) return { ok: false, error: '会话未能就绪，草稿已保留，请重试。' };
  return { ok: true, owner, conversationId: owner.conversationId };
}

export async function sendFirstRuntimeMessage(project, message, requestId, applyModel = null) {
  if (!message.trim()) return { ok: false };
  const prepared = await prepareRuntimeDraft(project, requestId);
  if (!prepared.ok) return prepared;
  const { owner, conversationId } = prepared;
  if (applyModel && !await applyModel(owner)) {
    return { ok: false, error: '未能应用当前模型或推理强度，请先选择模型。' };
  }
  const sent = await runtimeSessionAction({ action: 'command', owner, command: { type: 'prompt', message } });
  if (sent?.ok) return { ok: true, conversationId };
  // An ambiguous receipt is not a safe retry; the original Pi turn may have started.
  const notice = runtimeActionNotice(sent);
  if (notice || ['runtime_not_ready', 'stale_workspace', 'stop_in_progress', 'maintenance', 'auth_syncing', 'model_unavailable']
    .includes(sent?.code)) return { ok: false, error: notice || '消息未能发送，草稿已保留。' };
  return { ok: false, unconfirmed: true, conversationId };
}
