/* Native task facts enter only from the GUI-authenticated query/SSE channel.
 * Tool results (including gui_subagent_* receipts) are not authority. */
import { formatDuration } from './tool-model.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '';
export const NATIVE_TASK_STATES = Object.freeze({ queued: '排队中', preparing: '准备中', starting: '启动中', running: '运行中', waiting: '等待中', cancelling: '取消中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断', unknown: '状态未知' });
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'unknown']);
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

/** Deliberately reconstruct every field; never retain a raw event/details object. */
export function projectNativeTask(value) {
  if (!object(value) || value.version !== 1 || value.origin !== 'app_owned' || !uuid(value.taskId) || !uuid(value.rootJobId)
      || !Number.isSafeInteger(value.revision) || value.revision < 1) return null;
  const state = Object.hasOwn(NATIVE_TASK_STATES, value.state) ? value.state : 'unknown';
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
    actualModel: model(value.actualModel), requestedModel: model(value.requestedModel),
    result: object(value.result) ? { summary: text(value.result.summary, 8192), truncated: value.result.truncated === true } : null,
    cleanup: ['not_started', 'pending', 'confirmed', 'unknown'].includes(value.cleanup) ? value.cleanup : 'unknown',
    waitReason: ['resource', 'workspace', 'approval'].includes(value.waitReason) ? value.waitReason : null,
    recoveryRequired: value.recoveryRequired === true,
    canCancel: state !== 'unknown' && state !== 'cancelling'
      && (!terminal.has(state) || ['unknown', 'pending'].includes(value.cleanup)) && capability('canCancel', 'cancel'),
    canViewDetails: capability('canViewDetails', 'details'), progress,
  };
}

/** A per-parent revision reducer. Snapshots merge; they never erase newer live facts. */
export function createSubagentTaskStore() {
  const parents = new Map(), bindings = new Map(), listeners = new Set();
  const notify = key => { for (const fn of listeners) fn(key); };
  function get(parent) {
    const key = subagentParentKey(parent);
    if (!key) return null;
    if (!parents.has(key)) parents.set(key, { parent: subagentParent(parent), tasks: new Map(), loaded: false, cursor: null, pending: false, error: '' });
    return parents.get(key);
  }
  function merge(parent, values) {
    const record = get(parent), key = subagentParentKey(parent);
    if (!record || !Array.isArray(values)) return false;
    let changed = false;
    for (const value of values) {
      const task = projectNativeTask(value);
      if (!task) continue;
      const binding = bindings.get(task.taskId);
      if (binding && (binding.key !== key || binding.rootJobId !== task.rootJobId)) continue;
      const prior = record.tasks.get(task.taskId);
      if (prior && prior.revision >= task.revision) continue;
      bindings.set(task.taskId, { key, rootJobId: task.rootJobId });
      record.tasks.set(task.taskId, task); changed = true;
    }
    if (changed) notify(key);
    return changed;
  }
  return { get, merge, notify: parent => notify(subagentParentKey(parent)),
    observe(event) {
      if (event?.type !== 'subagent_task' || event.version !== 1 || event.origin !== 'app_owned'
          || !subagentParent(event.parent) || event.taskId !== event.task?.taskId || event.rootJobId !== event.task?.rootJobId
          || event.revision !== event.task?.revision) return false;
      return merge(event.parent, [event.task]);
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export const nativeSubagentStore = createSubagentTaskStore();

/** tool-view presentation only: state is never inferred from the spawning tool. */
export function nativeTaskActivity(entry) {
  const task = projectNativeTask(entry?.nativeTask);
  if (!task) return null;
  const actual = task.actualModel, requested = task.requestedModel;
  const selection = actual ? `${actual.provider}/${actual.modelId}` : requested ? `请求模型 ${requested.provider}/${requested.modelId}` : '实际模型未知';
  const wait = { resource: '等待资源', workspace: '等待工作区', approval: '等待审批' }[task.waitReason];
  const progress = [task.progress.currentTool ? '当前工具 ' + task.progress.currentTool : '',
    ...[['toolCount', '工具'], ['turnCount', '轮次']].map(([key, label]) => Number.isFinite(task.progress[key]) ? `${label} ${task.progress[key]}` : ''),
    Number.isFinite(task.progress.durationMs) ? '耗时 ' + formatDuration(task.progress.durationMs) : ''].filter(Boolean).join(' · ');
  const preview = (task.result?.summary || task.task).replace(/\s+/g, ' ').slice(0, 180);
  // Keep the shortest useful progress facts before the long task preview, so
  // narrow compact rows show them before ellipsis. The disclosure remains the
  // keyboard-accessible full-text path for names and model identifiers.
  const summary = [selection, progress, preview].filter(Boolean).join(' · ');
  const facts = [task.name, (actual ? '实际模型 ' : '') + selection, progress, task.task, task.result?.summary, task.result?.truncated ? '结果摘要已截断；可用执行记录见「执行过程」。' : '',
    task.recoveryRequired ? '运行已中断，未自动恢复。' : '',
    task.cleanup === 'pending' ? '资源清理待确认' : task.cleanup === 'unknown' && terminal.has(task.state) ? '资源清理状态未知' : ''].filter(Boolean).join('\n\n');
  return { label: task.name, known: true, summary, facts, sources: [], resultLine: '',
    nativeState: wait || NATIVE_TASK_STATES[task.state],
    status: task.state === 'completed' ? 'success' : task.state === 'failed' ? 'error' : task.state === 'cancelled' ? 'cancelled'
      : task.state === 'interrupted' ? 'interrupted' : task.state === 'unknown' ? 'unknown' : 'running',
  };
}
