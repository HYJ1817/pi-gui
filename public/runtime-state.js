/* P32.4：前端 runtime conversation 的**唯一事实源**。
 *
 * 侧栏导航（runtime-nav.js）与「独立会话」面板（runtime-sessions.js）必须共用
 * **同一个 store 实例**。各建一份会把 revision / eventSequence / owner 这三条
 * 防护拆成两份：A 视图漏掉的迟到事件会从 B 视图漏进去。P32.3 花了很多力气才把
 * 这三条钉住（见 docs/p32-3-acceptance.md 的「异步操作在 preflight 和执行/返回后
 * 重新校验 owner」），这里不退回。
 *
 * store 本身仍是 runtime-store.js 里的**纯模型**（不碰 DOM、不碰网络），
 * 本模块只负责「只建一次」并把它暴露出去。
 */
import { createRuntimeStore } from './runtime-store.js';
import { observeRuntimeExecution, retireRuntimeExecution, runtimeExecutionFallbackEcho, seedRuntimeExecution } from './execution-timeline-state.js';

let syncApprovalNotice = () => {};
export function setRuntimeApprovalObserver(observer) {
  syncApprovalNotice = observer;
}

export const runtimeStore = createRuntimeStore({
  onApprovalsReconciled: (record, options) => syncApprovalNotice(record, runtimeStore.backendInstance(), options),
});

// One pending composer submission for the same session and authority cut.
// This survives opening/closing a dialog, but is not a server acknowledgement.
const submissions = new Map(), submissionListeners = new Set();
export const ownerIdentity = (owner, { withoutSession = false } = {}) => owner ? JSON.stringify(Object.keys(owner).sort()
  .filter(key => !withoutSession || key !== 'sessionId').map(key => [key, owner[key]])) : null;
const submissionWorkspace = record => JSON.stringify(['projectId', 'workspaceId', 'workspaceEpoch']
  .map(key => record.item.workspace?.[key] ?? record.owner?.[key]));
export function onRuntimeSubmissionChange(listener) {
  submissionListeners.add(listener);
  return () => submissionListeners.delete(listener);
}
function submissionChanged(id) {
  for (const listener of [...submissionListeners]) {
    try { listener(id); } catch { /* Presentation cannot acquire or release authority. */ }
  }
}
export function runtimeSubmissionPending(id) {
  return submissions.get(id)?.current() === true;
}
// A short generation may settle while either composer still awaits HTTP.
// Never resurrect that run when the late transport acknowledgement arrives.
export function settleRuntimeSubmission(id, requestId, interrupted, { promptOnly = false } = {}) {
  const lease = submissions.get(id);
  if (!requestId || lease?.promptId !== requestId || !lease.current() || lease.settled) return;
  if (promptOnly && lease.steerIndex != null) interrupted = true;
  lease.settled = !interrupted;
  lease.interrupted = Boolean(interrupted);
}
// The reusable project draft and its first-send journal share a workspace
// key. A new draft must wait for that submission to finish handing it off.
export function projectDraftSubmission(projectPath) {
  const epoch = runtimeStore.backendEpoch();
  for (const lease of submissions.values()) {
    if (lease.backendEpoch === epoch && lease.draftProject === projectPath) return lease.done;
  }
  return null;
}

export function runtimeSubmissionBlocksLifecycle(owner) {
  const id = owner?.conversationId;
  return Boolean(id && runtimeSubmissionPending(id)
    && ownerIdentity(runtimeStore.get(id)?.owner) === ownerIdentity(owner));
}
export function beginRuntimeSubmission(id) {
  const record = runtimeStore.get(id);
  if (!record || runtimeSubmissionPending(id)) return null;
  const backendEpoch = runtimeStore.backendEpoch(), workspace = submissionWorkspace(record);
  const initialOwner = ownerIdentity(record.owner, { withoutSession: true });
  const nativeId = record.item.nativeSessionId || record.owner?.sessionId;
  let bound = record.owner?.sessionId ? ownerIdentity(record.owner) : null;
  function current() {
    const latest = runtimeStore.get(id);
    return Boolean(submissions.get(id) === lease && latest && runtimeStore.backendEpoch() === backendEpoch
      && submissionWorkspace(latest) === workspace && (bound ? ownerIdentity(latest.owner) === bound
        : (!initialOwner || ownerIdentity(latest.owner, { withoutSession: true }) === initialOwner)
          && (!nativeId || (latest.item.nativeSessionId || latest.owner?.sessionId) === nativeId)));
  }
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const lease = {
    current, done, backendEpoch,
    wakeDraftWaiters: finish,
    draftProject: record.item.projectDraft === true ? record.item.workspace?.cwd : null,
    bind(owner) {
      // A dormant draft may acquire its first native owner while preparing the
      // send. The caller must still perform all ordinary owner/ready checks.
      if (!owner?.sessionId || !current() || ownerIdentity(runtimeStore.get(id)?.owner) !== ownerIdentity(owner)) return false;
      bound = ownerIdentity(owner);
      return true;
    },
    release() {
      finish();
      if (submissions.get(id) !== lease) return;
      submissions.delete(id);
      submissionChanged(id);
    },
  };
  submissions.set(id, lease);
  submissionChanged(id);
  return lease;
}

/* SSE 传输不是 Runtime 会话生命周期。连接短暂中断时，后端可能仍在执行，
 * 所以 Runtime 视图在权威同步完成前锁住发送与停止。这份状态
 * 由 app.js 的 EventSource 生命周期更新，视图只读并订阅同一个广播。 */
const runtimeTransport = { online: true, recovering: false, failed: false, readOnly: false, epoch: 0, frozenAt: null };
export function getRuntimeTransport() { return { ...runtimeTransport }; }
export function setRuntimeTransport({ online, recovering, failed = false, readOnly = false } = {}) {
  const nextOnline = online !== false;
  const nextRecovering = recovering === true;
  if (runtimeTransport.online === nextOnline && runtimeTransport.recovering === nextRecovering
    && runtimeTransport.failed === failed && runtimeTransport.readOnly === readOnly) return false;
  // One presentation cut for all Runtime panes, including those mounted after
  // the disconnect. A reconnect attempt is not yet an authoritative snapshot.
  runtimeTransport.frozenAt = nextOnline && !nextRecovering ? null : runtimeTransport.frozenAt ?? Date.now();
  runtimeTransport.online = nextOnline;
  runtimeTransport.recovering = nextRecovering;
  runtimeTransport.failed = failed;
  runtimeTransport.readOnly = readOnly;
  runtimeTransport.epoch++;
  for (const lease of submissions.values()) lease.receipt?.cancel();
  broadcast({ type: 'runtime_transport', readOnly, online: nextOnline, recovering: nextRecovering, epoch: runtimeTransport.epoch });
  return true;
}

/* 变化广播放在**这里**（store 旁边），而不是某个视图模块里：
 * 侧栏与独立会话面板都是同一份 store 的视图，谁都不该依赖对方。
 * 谁 apply 谁广播一次，视图只订阅、不自己 apply（各自 apply 会把
 * eventSequence 游标吃两遍，第二个视图就再也看不到那一帧）。 */
const listeners = new Set();
export function onRuntimeChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const lifecycleListeners = new Set();
export function onRuntimeLifecycle(fn) { lifecycleListeners.add(fn); return () => lifecycleListeners.delete(fn); }
export function setRuntimeStoreRejectObserver(fn) { runtimeStore.setRejectObserver(fn); }
function broadcast(frame) { for (const fn of [...listeners]) fn(frame); }
runtimeStore.setApprovalExpiredObserver(({ owner, id, approvalDeadline }) => {
  syncApprovalNotice(runtimeStore.get(owner?.conversationId), runtimeStore.backendInstance());
  broadcast({ type: 'runtime_approval_expired', owner, id, approvalDeadline });
});
// All Stop surfaces share one request for this exact registry run. The
// record may survive a reconnect or be reused for a successor in-place.
const stops = new WeakMap();
export function runtimeStopPending(record) {
  const attempt = stops.get(record);
  return Boolean(attempt && attempt.epoch === runtimeTransport.epoch && attempt.target === record.item.stopTarget
    && attempt.owner === ownerIdentity(record.owner) && attempt.backend === runtimeStore.backendEpoch());
}
export async function stopRuntimeTurn(record, send) {
  if (!record?.owner || !runtimeTransport.online || runtimeTransport.recovering || runtimeStopPending(record)
    || record.item.activity === 'stopping' || record.item.stop?.pending) return null;
  const owner = { ...record.owner };
  const attempt = { owner: ownerIdentity(owner), backend: runtimeStore.backendEpoch(),
    target: record.item.stopTarget, epoch: runtimeTransport.epoch };
  const current = () => runtimeStore.get(owner.conversationId) === record
    && stops.get(record) === attempt && runtimeStopPending(record);
  stops.set(record, attempt);
  try {
    broadcast();
    if (!current()) return null;
    const result = await send({ action: 'command', owner, stopTarget: attempt.target, command: { type: 'abort' } });
    return current() ? result : null;
  } finally {
    if (stops.get(record) === attempt) {
      const redraw = current();
      stops.delete(record);
      if (redraw) broadcast();
    }
  }
}

// 共享待提交状态，防止中央/弹窗同时提交同一审批。后端仍是权限校验的唯一裁决者。
export async function respondToRuntimeApproval(owner, approval, send) {
  if (!runtimeTransport.online || runtimeTransport.recovering) return null;
  if (!runtimeStore.beginApproval(owner, approval)) { broadcast(); return null; }
  broadcast();
  let result;
  try { result = await send(); return result; }
  finally {
    runtimeStore.finishApproval(owner, approval, result?.ok === true);
    const current = runtimeStore.get(owner.conversationId);
    if (ownerIdentity(current?.owner) === ownerIdentity(owner)) syncApprovalNotice(current, owner.backendInstance);
    broadcast();
  }
}
export function seedRuntimeSnapshot(snapshot) {
  const accepted = runtimeStore.seed(snapshot);
  if (!accepted) return false;
  // A receipt from the previous backend is no longer authoritative, but its
  // network promise may stay pending. Wake navigation waiters; do not finish
  // the old submission, clear its journal, or treat its request as rejected.
  const epoch = runtimeStore.backendEpoch();
  for (const lease of submissions.values()) {
    if (!lease.current()) lease.receipt?.cancel();
    if (lease.backendEpoch !== epoch) lease.wakeDraftWaiters();
  }
  try {
    for (const item of snapshot.items || []) seedRuntimeExecution(runtimeStore.get(item.conversationId)?.item);
  } catch { /* The shadow projection cannot gate the existing store. */ }
  broadcast();
  return true;
}
export function refreshRuntimeViews() { broadcast(); }

/** 标题就地更新：不广播、不重排、不改 revision。
 *  payload：{title, source, revision}，revision 是后端标题修订号；
 *  store 只接受不旧于当前 titleRevision 的值（旧 SSE 不能覆盖新标题）。 */
export function patchRuntimeTitle(conversationId, payload) {
  return runtimeStore.patchTitle(conversationId, payload);
}

/** SSE 帧入口：返回 true 表示这份帧真的改动了 store（视图据此重画）。 */
export function observeRuntimeFrame(frame) {
  return applyRuntimeFrame(frame, false);
}

// Registry history is authoritative for the store and execution cursor.
// Only side-effect subscribers see a replay. A wire field cannot opt in.
export function observeRecoveredRuntimeFrame(frame) {
  return applyRuntimeFrame(frame, true);
}

function applyRuntimeFrame(frame, recovering) {
  const id = frame.owner?.conversationId || frame.conversationId;
  const prior = runtimeStore.get(id);
  const lifecycle = prior?.item?.lifecycle, owner = prior?.owner, error = prior?.item?.error;
  const pendingApproval = prior?.approvals.length;
  let fallbackInputSequence = null;
  try {
    observeRuntimeExecution(frame, prior);
    fallbackInputSequence = runtimeExecutionFallbackEcho(frame, prior)?.inputSequence ?? null;
  } catch { /* Legacy rendering remains available without the execution hint. */ }
  if (!runtimeStore.apply(frame, { fallbackInputSequence })) return false;
  const next = runtimeStore.get(id);
  if (next && (pendingApproval !== next.approvals.length || next.approvals.length && frame.type === 'runtime_state')) {
    syncApprovalNotice(next, runtimeStore.backendInstance());
  }
  // Both composers share the lease. Closing a dialog cannot turn dispatch
  // into acceptance, nor should it lose a subsequent live response.
  const lease = submissions.get(id);
  if (lease?.receipt) {
    if (!lease.current()) lease.receipt.cancel();
    else if (frame.type === 'runtime_event' && !recovering && !frame._replay && ownerIdentity(frame.owner) === ownerIdentity(next.owner)) {
      lease.receipt.observe(frame.event);
    }
  }
  try {
    if (frame.type === 'runtime_state') seedRuntimeExecution(next?.item);
    else if (frame.type === 'runtime_closed') retireRuntimeExecution(frame.owner);
  } catch { /* observation only */ }
  broadcast(recovering ? { ...frame, _replay: true, event: { ...frame.event, _replay: true } } : frame);
  if (frame.type === 'runtime_closed' || frame.type === 'runtime_state' &&
      (lifecycle !== next?.item?.lifecycle || owner?.runtimeGeneration !== next?.owner?.runtimeGeneration || error !== next?.item?.error)) {
    for (const fn of [...lifecycleListeners]) fn();
  }
  return true;
}
