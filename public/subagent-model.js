/* Native task facts enter only from the GUI-authenticated query/SSE channel.
 * Tool results (including gui_subagent_* receipts) are not authority. */
import { formatDuration } from './tool-model.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '';
export const NATIVE_TASK_STATES = Object.freeze({ queued: '排队中', preparing: '准备中', starting: '启动中', running: '运行中', waiting: '等待中', cancelling: '取消中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断', unknown: '状态未知' });
const nativeStatesEn = {
  queued: 'Queued', preparing: 'Preparing', starting: 'Starting', running: 'Running', waiting: 'Waiting',
  cancelling: 'Cancelling', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted', unknown: 'Unknown',
};
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'unknown']);
const unconfirmedChildStop = task => task.state === 'cancelling' && task.cleanup === 'unknown'
  && task.errorCode === 'child_stop_unconfirmed' && uuid(task.childConversationId);
export const needsNativeTaskCleanup = task => unconfirmedChildStop(task)
  || task.state !== 'unknown' && terminal.has(task.state) && ['pending', 'unknown'].includes(task.cleanup);
const model = value => object(value) && text(value.provider, 128) && text(value.modelId, 512)
  ? { provider: text(value.provider, 128), modelId: text(value.modelId, 512) } : null;

export function subagentParent(value) {
  if (!object(value)) return null;
  if (value.kind === 'classic' && typeof value.nativeSessionId === 'string' && /^[A-Za-z0-9._-]{1,512}$/.test(value.nativeSessionId))
    return { kind: 'classic', nativeSessionId: value.nativeSessionId };
  if (value.kind === 'runtime' && uuid(value.conversationId)) return { kind: 'runtime', conversationId: value.conversationId.toLowerCase() };
  return null;
}
export const subagentParentKey = value => { const p = subagentParent(value); return p ? JSON.stringify(p) : ''; };

// A worker may return arbitrary error codes. Only present known, actionable reasons.
const taskFailures = {
  isolation_unavailable: ['无法创建隔离工作树。请检查 Git 仓库，仅读取时可指定只读共享任务。',
    'Isolated worktree unavailable. Check the Git repository or use shared read-only access for inspection.'],
  tool_coordination_unproven: ['无法确认并发写入安全。请检查其他任务和后台进程。',
    'Concurrent writes could not be coordinated. Check other tasks and background processes.'],
  workspace_unavailable: ['子任务工作区不可用。请检查项目目录。', 'Task workspace unavailable. Check the project directory.'],
  stale_workspace: ['工作区已变更。请重新打开项目。', 'Workspace changed. Reopen the project.'],
  partial_creation: ['工作树创建未完成。请先检查工作树和清理状态。', 'Worktree creation incomplete. Check worktrees and cleanup status.'],
  resource_pressure: ['运行资源不足。请等待其他任务结束。', 'Insufficient resources. Wait for other tasks to finish.'],
  child_readiness_unconfirmed: ['子代理启动超时。请检查 Pi 运行状态。', 'Subagent startup timed out. Check the Pi runtime.'],
  child_model_mismatch: ['子代理模型与请求不符。请核对模型设置。', 'Subagent model mismatch. Check model settings.'],
  child_rate_limited: ['模型请求被限流。请稍后重试或减少并行任务数。', 'Model rate limit reached. Retry later or reduce parallel tasks.'],
  child_quota_exhausted: ['模型额度已用完。请检查供应商额度。', 'Model quota exhausted. Check provider usage.'],
  child_auth_error: ['模型认证失败。请检查供应商登录状态。', 'Model authentication failed. Check provider sign-in.'],
  child_provider_unavailable: ['模型服务暂不可用。请检查服务状态。', 'Model service unavailable. Check provider status.'],
  child_context_overflow: ['任务超出模型上下文上限。请缩短任务。', 'Model context limit exceeded. Shorten the task.'],
  child_request_incompatible: ['请求与模型不兼容。请检查模型设置。', 'Incompatible model request. Check model settings.'],
  child_content_blocked: ['供应商因内容策略拦截了请求。请检查任务内容。', 'The provider blocked this request under its content policy. Review the task.'],
  child_transport_interrupted: ['模型连接中断。请先核对执行结果。', 'Model connection interrupted. Check the task outcome first.'],
  model_selection_unconfirmed: ['未能确认子代理模型。请检查模型和思考级别设置后重试。',
    'Could not confirm the subagent model. Check the model and thinking level, then retry.'],
  model_selection_unavailable: ['子代理模型不可用。请选择可用模型后重试。',
    'The subagent model is unavailable. Choose another model and retry.'],
  model_contract_unavailable: ['无法确认 Pi 的模型选择能力。请检查 Pi 版本后重试。',
    'Could not verify model selection in Pi. Check your Pi version and retry.'],
  tool_guard_unavailable: ['子代理工具保护未就绪。请重启会话后重试。',
    'Subagent tool protection is unavailable. Restart the session and retry.'],
  child_generation_failed: ['子代理生成失败。请查看执行过程并检查模型配置。',
    'The subagent could not generate a reply. Check the execution history and model settings.'],
  child_runtime_failed: ['子代理运行失败。请检查 Pi 运行状态后重试。',
    'The subagent stopped with an error. Check the Pi runtime and retry.'],
  child_result_unconfirmed: ['无法确认子任务结果。请先核对执行记录和工作区变更。',
    'Could not confirm the result. Check the execution history and workspace changes first.'],
};

/** Deliberately reconstruct every field; never retain a raw event/details object. */
export function projectNativeTask(value) {
  if (!object(value) || value.version !== 1 || value.origin !== 'app_owned' || !uuid(value.taskId) || !uuid(value.rootJobId)
      || !Number.isSafeInteger(value.revision) || value.revision < 1) return null;
  const state = Object.hasOwn(NATIVE_TASK_STATES, value.state) ? value.state : 'unknown';
  const failedStop = unconfirmedChildStop(value);
  const capability = (direct, key) => typeof value[direct] === 'boolean' ? value[direct] : value.capabilities?.[key] === true;
  const progress = {};
  if (object(value.progress)) {
    if (typeof value.progress.currentTool === 'string' && /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(value.progress.currentTool)) progress.currentTool = value.progress.currentTool;
    for (const key of ['toolCount', 'turnCount', 'durationMs'])
      if (Number.isSafeInteger(value.progress[key]) && value.progress[key] >= 0) progress[key] = value.progress[key];
  }
  return {
    version: 1, origin: 'app_owned', taskId: value.taskId.toLowerCase(), rootJobId: value.rootJobId.toLowerCase(), revision: value.revision,
    childConversationId: uuid(value.childConversationId) ? value.childConversationId.toLowerCase() : null,
    name: text(value.name, 512) || '子任务', task: text(value.task, 48 * 1024), state,
    errorCode: failedStop || state === 'failed' && typeof value.errorCode === 'string' && Object.hasOwn(taskFailures, value.errorCode)
      ? value.errorCode : null,
    actualModel: model(value.actualModel), requestedModel: model(value.requestedModel),
    result: object(value.result) ? { summary: text(value.result.summary, 8192), truncated: value.result.truncated === true } : null,
    cleanup: ['not_started', 'pending', 'confirmed', 'unknown'].includes(value.cleanup) ? value.cleanup : 'unknown',
    waitReason: ['resource', 'workspace', 'approval'].includes(value.waitReason) ? value.waitReason : null,
    recoveryRequired: value.recoveryRequired === true,
    canCancel: state === 'cancelling' ? failedStop && value.canCancel === true
      : state !== 'unknown' && (!terminal.has(state) || needsNativeTaskCleanup(value)) && capability('canCancel', 'cancel'),
    canViewDetails: capability('canViewDetails', 'details'), progress,
  };
}

/** A per-parent revision reducer. Snapshots merge; they never erase newer live facts. */
export function createSubagentTaskStore() {
  const parents = new Map(), bindings = new Map(), listeners = new Set();
  const notify = (key, tasks) => { for (const fn of listeners) fn(key, tasks); };
  function prune() {
    // Mounted views pin their snapshots. Older parents can reload history from
    // the server and do not retain their full task inventory for the app lifetime.
    let inactive = [...parents.values()].filter(record => !record.users).length;
    for (const [key, record] of parents) {
      if (inactive <= 12) break;
      if (record.users) continue;
      parents.delete(key);
      for (const id of record.tasks.keys()) if (bindings.get(id)?.key === key) bindings.delete(id);
      inactive--;
    }
  }
  function get(parent) {
    const key = subagentParentKey(parent);
    if (!key) return null;
    let record = parents.get(key);
    if (!record) record = { tasks: new Map(), events: new Map(), eventSequence: 0,
      loaded: false, cursor: null, inventoryPages: 0, unverified: new Set(),
      pending: false, error: '', users: 0, open: true };
    else parents.delete(key);
    parents.set(key, record);
    prune();
    return record;
  }
  function merge(parent, values, { snapshotAfter, live = false } = {}) {
    const record = get(parent), key = subagentParentKey(parent);
    if (!record || !Array.isArray(values)) return false;
    const changed = [];
    for (const value of values) {
      let task = projectNativeTask(value);
      if (!task) continue;
      const binding = bindings.get(task.taskId);
      if (binding && (binding.key !== key || binding.rootJobId !== task.rootJobId)) continue;
      const prior = record.tasks.get(task.taskId);
      if (prior && prior.revision > task.revision) continue;
      if (live) record.events.set(task.taskId, ++record.eventSequence);
      if (prior && prior.revision >= task.revision) {
        // Authority and the read-only recovery projection can change without
        // a ledger write. Only a snapshot begun after this task's last live
        // observation may restore an action or project a recovery state.
        const fresh = (record.events.get(task.taskId) || 0) <= snapshotAfter;
        const recovery = fresh && (prior.recoveryRequired || task.recoveryRequired);
        if (prior.cleanup !== task.cleanup || prior.state !== task.state && !recovery
          || !fresh && (!prior.canCancel || task.canCancel)) continue;
        const state = recovery ? task.state : prior.state;
        const recoveryRequired = recovery ? task.recoveryRequired : prior.recoveryRequired;
        if (prior.canCancel === task.canCancel && prior.state === state && prior.recoveryRequired === recoveryRequired) continue;
        task = { ...prior, state, recoveryRequired, canCancel: task.canCancel, errorCode: recovery ? task.errorCode : prior.errorCode };
      }
      bindings.set(task.taskId, { key, rootJobId: task.rootJobId });
      record.tasks.set(task.taskId, task); changed.push(task);
    }
    if (changed.length) notify(key, changed);
    return changed.length > 0;
  }
  return { get, merge, peek: parent => parents.get(subagentParentKey(parent)), notify: parent => notify(subagentParentKey(parent)),
    retain(parent) {
      const record = get(parent);
      record.users++;
      return () => { record.users--; prune(); };
    },
    observe(event) {
      if (event?.type !== 'subagent_task' || event.version !== 1 || event.origin !== 'app_owned'
          || !subagentParent(event.parent) || event.taskId !== event.task?.taskId || event.rootJobId !== event.task?.rootJobId
          || event.revision !== event.task?.revision) return false;
      return merge(event.parent, [event.task], { live: true });
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export const nativeSubagentStore = createSubagentTaskStore();

/** tool-view presentation only: state is never inferred from the spawning tool. */
export function nativeTaskActivity(entry, language = 'zh-CN') {
  const t = (zh, en) => language === 'en' ? en : zh;
  const task = projectNativeTask(entry?.nativeTask);
  if (!task) return null;
  const actual = task.actualModel, requested = task.requestedModel;
  const selection = actual ? `${actual.provider}/${actual.modelId}` : requested
    ? t('请求模型 ', 'Requested model ') + `${requested.provider}/${requested.modelId}` : t('实际模型未知', 'Actual model unknown');
  const wait = { resource: t('等待资源', 'Waiting for resources'), workspace: t('等待工作区', 'Waiting for the workspace'), approval: t('等待审批', 'Waiting for approval') }[task.waitReason];
  const progress = [task.progress.currentTool ? t('当前工具 ', 'Current tool ') + task.progress.currentTool : '',
    ...[['toolCount', t('工具', 'Tools')], ['turnCount', t('轮次', 'Turns')]].map(([key, label]) => Number.isFinite(task.progress[key]) ? `${label} ${task.progress[key]}` : ''),
    Number.isFinite(task.progress.durationMs) ? t('耗时 ', 'Elapsed ') + formatDuration(task.progress.durationMs) : ''].filter(Boolean).join(' · ');
  const preview = (task.result?.summary || task.task).replace(/\s+/g, ' ').slice(0, 180);
  // Keep the shortest useful progress facts before the long task preview, so
  // narrow compact rows show them before ellipsis. The disclosure remains the
  // keyboard-accessible full-text path for names and model identifiers.
  const reason = taskFailures[task.errorCode];
  const failure = task.state === 'failed'
    ? reason ? t(...reason) : task.canViewDetails
      ? t('子任务执行失败。请查看执行记录。', 'Task failed. See the execution history.')
      : t('子任务执行失败，原因未知。', 'Task failed for an unknown reason.') : '';
  const summary = [failure.split(/。|\. /)[0], selection, progress, preview].filter(Boolean).join(' · ');
  const facts = [task.name, failure, (actual ? t('实际模型 ', 'Actual model ') : '') + selection, progress, task.task, task.result?.summary, task.result?.truncated ? t('结果摘要已截断；可用执行记录见「执行过程」。', 'Result summary truncated. See the execution history for available details.') : '',
    task.recoveryRequired ? t('运行已中断，未自动恢复。', 'Interrupted. The task did not resume automatically.') : '',
    task.cleanup === 'pending' ? t('资源清理待确认', 'Cleanup pending confirmation') : task.cleanup === 'unknown' && (terminal.has(task.state) || unconfirmedChildStop(task)) ? t('资源清理状态未知', 'Cleanup status unknown') : ''].filter(Boolean).join('\n\n');
  return { label: task.name, known: true, summary, facts, sources: [], resultLine: '',
    nativeState: wait || t(NATIVE_TASK_STATES[task.state], nativeStatesEn[task.state]),
    status: task.state === 'completed' ? 'success' : task.state === 'failed' ? 'error' : task.state === 'cancelled' ? 'cancelled'
      : task.state === 'interrupted' ? 'interrupted' : task.state === 'unknown' ? 'unknown' : 'running',
  };
}
