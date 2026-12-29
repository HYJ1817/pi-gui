/* 仅投影 Registry 已确认的任务状态。铃铛和 Toast 都只显示固定文案；
 * 会话名、项目、原始错误与正文不进全局通知，也不通过 DOM 传递 owner。 */
import { onRuntimeChange, runtimeStore } from './runtime-state.js';
import { focusRuntimeById } from './runtime-nav.js';
import { toast, withdrawToast } from './ui/toast.js';

const endings = { completed: '已完成', failed: '失败', interrupted: '已中断', unknown: '已结束，结果未确认' };
const categories = { approval: '待审批', failed: '失败或中断', unknown: '结果未确认', completed: '已完成', running: '运行中' };
const sameOwner = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key => a[key] === b[key]);
const away = () => document.hidden || !document.hasFocus();
const approvalKeys = new WeakMap();
function approvalKey(request) {
  if (!approvalKeys.has(request)) approvalKeys.set(request, Symbol());
  return approvalKeys.get(request);
}

function taskEntry(record, selected, fallbackState) {
  const { item, owner } = record || {};
  if (!item || item.kind === 'subagent' || !owner?.sessionId || owner.backendInstance !== runtimeStore.backendInstance()
      || owner.conversationId !== item.conversationId || item.nativeSessionId && owner.sessionId !== item.nativeSessionId) return null;
  const revision = Number.isSafeInteger(item.revision) ? item.revision : 0;
  if (record.approvals.length) {
    // Registry retains identical requests across reconciliation. Unrelated
    // stream events advance the cursor without replacing those requests.
    return { owner, revision, category: 'approval', kind: 'approval', approvals: record.approvals.map(approvalKey) };
  }
  const result = item.outcome;
  if (item.attention && !item.focused && Object.hasOwn(endings, result?.kind)
      && Number.isSafeInteger(result.sequence) && result.sequence > 0) {
    const state = fallbackState(owner, item.eventSequence);
    if (result.kind === 'failed' && state === 'retrying') return null;
    const category = result.kind === 'interrupted' ? 'failed' : result.kind;
    return { owner, revision, category, kind: result.kind, sequence: result.sequence,
      fallback: result.kind === 'completed' && state === 'completed' };
  }
  if (item.lifecycle === 'ready' && ['running', 'stopping'].includes(item.activity) && selected() !== item.conversationId) {
    return { owner, revision, category: 'running', kind: item.activity };
  }
  return null;
}

const ending = result => result.fallback ? '已由备用模型完成' : endings[result.kind];

function labelFor(entry) {
  if (entry.category === 'approval') return '待审批';
  if (entry.category === 'running') return entry.kind === 'stopping' ? '正在停止' : '运行中';
  return entry.kind === 'unknown' ? '结果未确认' : ending(entry);
}

function sameEntry(a, b) {
  return a === b || Boolean(a && b && sameOwner(a.owner, b.owner)
    && a.kind === b.kind && a.sequence === b.sequence
    && (a.category !== 'approval' || a.approvals.length === b.approvals.length
      && a.approvals.every((request, i) => request === b.approvals[i])));
}

export function createBackgroundTaskNotices({ selected, changed, fallbackState = () => null, reminders }) {
  const resultFor = record => taskEntry(record, selected, fallbackState);
  const results = new Map();
  // 当前会话没有未读记录，独立等待 idle。后台只汇集尚未展示的实时结果，快照仅恢复铃铛。
  let pendingCurrent = null;
  const pendingBackground = new Set();
  let disposed = false;
  let lastOpened = null;

  function view(target) {
    const id = target.owner.conversationId;
    void focusRuntimeById(id, { isCurrent: () => !disposed && results.get(id) === target
      && sameEntry(target, resultFor(runtimeStore.get(id))) });
  }

  function ordered() {
    const entries = [...results.values()].reverse();
    return Object.keys(categories).flatMap(category => entries.filter(entry => entry.category === category));
  }

  function summary() {
    if (!results.size) return null;
    const entries = [...results.values()].reverse();
    const groups = Object.entries(categories).map(([category, label]) => ({
      label,
      entries: entries.filter(entry => entry.category === category)
        .map(entry => ({ label: labelFor(entry), open: entry.open ??= () => view(entry) })),
    })).filter(group => group.entries.length);
    const current = entries[0].category === 'approval' && entries[0].owner.conversationId === selected();
    const text = entries.length === 1 ? (current ? '当前会话' : '后台会话') + labelFor(entries[0]) + '，查看'
      : entries.every(entry => entry.sequence) ? entries.length + ' 个后台会话有结果，查看'
        : '待我处理（' + entries.length + ' 项）';
    return { text, groups };
  }

  function presentCurrent() {
    const target = pendingCurrent;
    if (!target) return;
    const id = target.owner.conversationId;
    const record = runtimeStore.get(id);
    if (id !== selected() || !sameOwner(target.owner, record?.owner) || !record.item.focused
        || !record.settled || record.item.outcome || record.cursor !== target.cursor
        || record.item.eventSequence > target.cursor) {
      pendingCurrent = null;
      return;
    }
    // agent_settled 与其 idle 状态是两帧。窗口可能在两者之间恢复焦点。
    if (away() || record.item.activity !== 'idle' || record.item.eventSequence < target.cursor) return;
    const state = fallbackState(target.owner, target.cursor);
    if (target.kind === 'failed' && state === 'retrying') return;
    pendingCurrent = null;
    target.fallback = target.kind === 'completed' && state === 'completed';
    toast('当前会话' + ending(target), 'info', { important: true, dedupeToken: Symbol() });
  }

  function present() {
    presentCurrent();
    if (!pendingBackground.size || away()) return;
    const target = [...pendingBackground].findLast(result => {
      const id = result.owner.conversationId;
      return id !== selected() && sameEntry(result, resultFor(runtimeStore.get(id)));
    });
    pendingBackground.clear();
    if (!target) return;
    target.token = Symbol();
    const text = target.category === 'approval' ? '后台会话待审批' : '后台会话' + ending(target);
    toast(text, target.category === 'completed' ? 'success' : 'info',
      { dedupeToken: target.token, action: { label: '查看', run: () => view(target) } });
  }

  function retire(id) {
    const old = results.get(id);
    if (!old) return;
    pendingBackground.delete(old);
    withdrawToast(old.token);
    results.delete(id);
  }

  function restore() {
    // 保留已观察到的到达顺序；重复快照、审批或标题更新并不表示又完成了一轮。
    for (const [id, result] of results) if (!sameEntry(result, resultFor(runtimeStore.get(id)))) retire(id);
    const recovered = runtimeStore.values().map(resultFor).filter(result => result && !results.has(result.owner.conversationId));
    if (recovered.length) {
      // 只有同一后端的状态 revision 可跨会话比较。outcome.sequence 仅在本 owner 内递增。
      recovered.sort((a, b) => a.revision - b.revision);
      const retained = [...results.values()];
      results.clear();
      const add = result => results.set(result.owner.conversationId, result);
      let i = 0;
      for (const known of retained) {
        while (i < recovered.length && recovered[i].revision <= known.revision) add(recovered[i++]);
        add(known);
      }
      for (; i < recovered.length; i++) add(recovered[i]);
    }
    presentCurrent();
    changed();
  }

  function update(frame) {
    if (!frame) return restore();
    const id = frame.owner?.conversationId || frame.conversationId;
    if (id === pendingCurrent?.owner.conversationId) presentCurrent();
    const record = runtimeStore.get(id);
    const previous = results.get(id);
    if (frame.type === 'runtime_event' && !record?.approvals.length && !previous?.approvals) return;
    const result = resultFor(record);
    if (sameEntry(previous || null, result)) return;
    // A partial expiry leaves the same conversation-level action in place.
    if (previous?.approvals && result?.approvals && sameOwner(previous.owner, result.owner)
        && result.approvals.every(key => previous.approvals.includes(key))) {
      previous.approvals = result.approvals;
      return;
    }
    retire(id);
    if (result) results.set(id, result);
    changed();
    if (result && selected() !== id && result.category !== 'running' && !frame._replay && !frame.event?._replay) {
      pendingBackground.add(result);
      present();
    }
  }

  // 切到其他程序时不改变资源 focus。只收实时 SSE 中正在运行→收尾的事件；
  // Registry 对仍聚焦的会话不写未读点，因此仅在回到同一窗口时补一条轻提示。
  function settledWhileAway(owner, event) {
    const record = runtimeStore.get(owner.conversationId);
    if (!away() || selected() !== owner.conversationId || !record?.item.focused || !sameOwner(owner, record.owner)) return;
    const result = event.generationResult;
    const kind = event.aborted || result?.failure?.class === 'user_cancelled' ? 'interrupted'
      : result?.outcome === 'success' ? 'completed' : result?.outcome === 'failed' ? 'failed' : 'unknown';
    pendingCurrent = { owner, kind, cursor: record.cursor };
  }

  // A switch can fail without another Registry frame. Recheck the still
  // unread failure only; never manufacture a new result from local state.
  function fallbackChanged(id) {
    if (disposed) return;
    if (id === pendingCurrent?.owner.conversationId) presentCurrent();
    if (runtimeStore.get(id)?.item.outcome?.kind === 'failed') update({ conversationId: id });
  }

  const unsubscribe = onRuntimeChange(update);
  document.addEventListener('pi-gui:workspace-view', restore);
  // A → B inside Runtime changes the conversation scope without changing views.
  document.addEventListener('pi-gui:git-scope', restore);
  window.addEventListener('focus', present);
  document.addEventListener('visibilitychange', present);
  return { summary, settledWhileAway, fallbackChanged,
    openNext() {
      if (disposed) return false;
      const items = ordered().filter(e => e.category !== 'running');
      const pending = [...items.filter(e => e.approvals), ...reminders?.entries() || [], ...items.filter(e => !e.approvals)];
      const start = pending.indexOf(lastOpened);
      for (let offset = 1; offset <= pending.length; offset++) {
        const target = pending[(start + offset) % pending.length];
        if ((target.owner?.conversationId ?? target.id) === selected()) continue;
        lastOpened = target;
        if (target.owner) view(target);
        else void target.open();
        return true;
      }
      return false;
    },
    restore, dispose() {
    disposed = true;
    pendingCurrent = null;
    pendingBackground.clear();
    for (const id of results.keys()) retire(id);
    unsubscribe();
    document.removeEventListener('pi-gui:workspace-view', restore);
    document.removeEventListener('pi-gui:git-scope', restore);
    window.removeEventListener('focus', present);
    document.removeEventListener('visibilitychange', present);
  } };
}
