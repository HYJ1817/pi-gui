/* Child chat is a parent-scoped Surface, not main Runtime navigation. Opening
 * reads status/history only. The shared runtime store remains the sole SSE
 * reducer; receipts below contain capabilities, never invented messages. */
import { fetchSubagentConversation, sendSubagentConversation, stopSubagentConversation } from './api.js';
import { projectNativeTask, subagentParentKey, subagentParentRequest } from './subagent-model.js';
import { createRuntimeConversation } from './runtime-conversation.js';
import { runtimeStore, onRuntimeChange } from './runtime-state.js';
import { openSecondarySurface } from './ui/secondary-surface.js';

const STATES = Object.freeze({ task_running: '原任务运行中', cleanup_pending: '清理未确认', execution_unavailable: '仅可查看历史', idle: '可以继续对话',
  accepted: '消息已接收，等待启动', preparing: '准备中', starting: '启动中', running: '运行中', stopping: '正在停止', unknown: '状态未知' });
const stableIdentity = record => record ? JSON.stringify([record.item?.conversationId,
  record.item?.workspace?.projectId, record.item?.workspace?.workspaceId, record.item?.workspace?.workspaceEpoch,
  record.item?.nativeSessionId || record.owner?.sessionId]) : null;
const runtimeIdentity = record => JSON.stringify([record?.owner?.runtimeId, record?.owner?.runtimeGeneration,
  record?.item?.lifecycle]);

export function createSubagentConversations({ openSurface = openSecondarySurface, createView = createRuntimeConversation,
  query = fetchSubagentConversation, send = sendSubagentConversation, stop = stopSubagentConversation,
  store = runtimeStore, subscribe = onRuntimeChange, requestId = () => crypto.randomUUID() } = {}) {
  const surfaces = new Set();
  function open({ parent: requestedParent, task: requestedTask, signal }) {
    const parent = subagentParentRequest(requestedParent), task = projectNativeTask(requestedTask);
    if (signal?.aborted || !parent || !task?.canViewDetails || !task.childConversationId) return null;
    const parentKey = subagentParentKey(requestedParent);
    const conversationId = task.childConversationId, taskId = task.taskId;
    return openSurface('subagent-chat:' + conversationId, (host, surface) => {
      host.classList.add('subagent-conversation-surface');
      const boundIdentity = stableIdentity(store.get(conversationId));
      let alive = true, status = null, pending = false, loading = false, dirty = false, revision = 0;
      let notice = '', lastRuntime = runtimeIdentity(store.get(conversationId)), historyNeeded = false;
      let view;
      const current = () => alive && !signal?.aborted && surface.isCurrent() && boundIdentity !== null
        && stableIdentity(store.get(conversationId)) === boundIdentity;
      const base = () => ({ parent: { ...parent }, taskId });
      const valid = result => result?.ok === true && result.version === 1 && result.taskId === taskId
        && result.conversationId === conversationId && Object.hasOwn(STATES, result.state)
        && typeof result.canSend === 'boolean' && typeof result.canStop === 'boolean'
        && (result.attemptId === null || typeof result.attemptId === 'string');
      const capabilities = () => ({
        canSend: current() && !pending && !loading && !dirty && status?.state === 'idle' && status.canSend === true,
        canStop: current() && !pending && !loading && !dirty && status?.canStop === true
          && typeof status.attemptId === 'string' && Boolean(status.attemptId),
        statusText: !current() ? '子聊天身份已失效，请重新打开' : loading && !status ? '读取子聊天状态…' : STATES[status?.state] || '状态未确认',
        notice,
        hint: status?.state === 'execution_unavailable' ? '这条旧任务缺少可用于续聊的工具权限记录。'
          : status?.state === 'task_running' ? '原任务结束后可继续发送；现在可以先写草稿。'
          : status?.state === 'cleanup_pending' || status?.state === 'unknown' ? '执行或清理尚未确认，请刷新状态。'
            : '',
      });
      async function refresh() {
        if (!current()) { view?.draw(); return; }
        if (pending || loading) { dirty = true; return; }
        loading = true; dirty = false;
        const token = ++revision;
        view?.draw();
        try {
          const result = await query(base());
          if (!current() || token !== revision) return;
          if (!valid(result)) { status = null; notice = '子聊天状态读取失败，请刷新状态重试。'; return; }
          const previous = status;
          status = result; notice = '';
          if (result.state === 'idle' && previous && previous.state !== 'idle') historyNeeded = true;
        } catch { if (current() && token === revision) { status = null; notice = '子聊天状态读取失败，请刷新状态重试。'; } }
        finally {
          loading = false;
          if (current()) {
            view?.draw();
            if (historyNeeded && !store.get(conversationId)?.owner) { historyNeeded = false; void view?.readHistory(); }
            if (dirty) void refresh();
          }
        }
      }
      async function act(kind, message) {
        if (!current() || !capabilities()[kind === 'send' ? 'canSend' : 'canStop']) return { ok: false };
        const attemptId = status.attemptId;
        const id = kind === 'send' ? requestId() : null;
        pending = true; revision++; notice = ''; view.draw();
        try {
          const result = await (kind === 'send' ? send({ ...base(), requestId: id, message }) : stop({ ...base(), attemptId }));
          if (!current()) return { ok: false };
          if (!valid(result) || kind === 'send' && (result.accepted !== true || result.requestId !== id)) {
            status = null;
            notice = '操作未获确认，请刷新状态；不会自动重试消息。';
            return { ok: false };
          }
          status = result;
          return result;
        } catch { if (current()) { status = null; notice = '操作未获确认，请刷新状态；不会自动重试消息。'; } return { ok: false }; }
        finally { pending = false; if (current()) { view.draw(); void refresh(); } }
      }
      const channel = { isCurrent: current, getState: capabilities, refresh,
        send: message => act('send', message), stop: () => act('stop') };
      view = createView({ host, channel });
      const entry = { taskId, conversationId, parentKey, invalidate() { dirty = true; void refresh(); } };
      surfaces.add(entry);
      const retire = () => surface.close();
      signal?.addEventListener('abort', retire, { once: true });
      view.show(conversationId);
      void view.readHistory();
      void refresh();
      const unsubscribe = subscribe(() => {
        if (!alive) return;
        if (!current()) { status = null; view.draw(); return; }
        const nextRuntime = runtimeIdentity(store.get(conversationId));
        if (nextRuntime !== lastRuntime) {
          lastRuntime = nextRuntime;
          if (!store.get(conversationId)?.owner) historyNeeded = true;
          entry.invalidate();
        }
      });
      const unwatch = surface.onVisibility(visible => {
        if (!alive) return;
        if (visible) { view.show(conversationId); if (dirty) void refresh(); }
        else view.leave();
      });
      surface.onDispose(() => {
        alive = false; revision++;
        signal?.removeEventListener('abort', retire);
        surfaces.delete(entry); unsubscribe(); unwatch(); view.dispose();
        // Closing a tab is not cancellation and never calls channel.stop().
      });
    }, { label: task.name });
  }
  return { open,
    observe(event) {
      if (!['subagent_conversation', 'subagent_task'].includes(event?.type)) return;
      if (event.type === 'subagent_task' && event.receipt) return; // No child history changed.
      for (const surface of surfaces) if (surface.taskId === event.taskId
        && (!event.parent || surface.parentKey === subagentParentKey(event.parent))
        && (event.type === 'subagent_task' || surface.conversationId === event.conversationId)) surface.invalidate();
    },
  };
}

const conversations = createSubagentConversations();
export const openSubagentConversation = input => conversations.open(input);
export const observeSubagentConversation = event => conversations.observe(event);
