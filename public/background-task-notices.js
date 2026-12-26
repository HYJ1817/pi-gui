/* 仅投影 Registry 已确认的未读结果。铃铛和 Toast 都只显示固定文案；
 * 会话名、项目、原始错误与正文不进全局通知，也不通过 DOM 传递 owner。 */
import { onRuntimeChange, runtimeStore } from './runtime-state.js';
import { focusRuntimeById } from './runtime-nav.js';
import { toast, withdrawToast } from './ui/toast.js';

const endings = { completed: '已完成', failed: '失败', interrupted: '已中断', unknown: '已结束，结果未确认' };
const sameOwner = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every(key => a[key] === b[key]);
const away = () => document.hidden || !document.hasFocus();

function unread(record, fallbackState) {
  const { item, owner } = record || {};
  const result = item?.outcome;
  if (item?.kind === 'subagent' || !owner?.sessionId || owner.backendInstance !== runtimeStore.backendInstance()
      || owner.conversationId !== item.conversationId || item.nativeSessionId && owner.sessionId !== item.nativeSessionId
      || !item.attention || item.focused || !Object.hasOwn(endings, result?.kind)
      || !Number.isSafeInteger(result.sequence) || result.sequence <= 0) return null;
  const state = fallbackState(owner, item.eventSequence);
  if (result.kind === 'failed' && state === 'retrying') return null;
  return { owner, kind: result.kind, sequence: result.sequence, fallback: result.kind === 'completed' && state === 'completed',
    revision: Number.isSafeInteger(item.revision) ? item.revision : 0 };
}

function sameResult(a, b) {
  return a === b || Boolean(a && b && sameOwner(a.owner, b.owner)
    && a.sequence === b.sequence && a.kind === b.kind);
}

const ending = result => result.fallback ? '已由备用模型完成' : endings[result.kind];

export function createBackgroundTaskNotices({ selected, changed, fallbackState = () => null }) {
  const resultFor = record => unread(record, fallbackState);
  const results = new Map();
  // 当前会话没有未读记录，独立等待 idle。后台只汇集尚未展示的实时结果，快照仅恢复铃铛。
  let pendingCurrent = null;
  const pendingBackground = new Set();
  let disposed = false;

  function view(target) {
    const id = target.owner.conversationId;
    void focusRuntimeById(id, { isCurrent: () => !disposed && sameResult(target, resultFor(runtimeStore.get(id))) });
  }

  function summary() {
    if (!results.size) return null;
    const latest = [...results.values()].at(-1);
    const text = results.size === 1 ? '后台会话' + ending(latest) + '，查看'
      : results.size + ' 个后台会话有结果，查看最近一条';
    return { text, open: () => view(latest) };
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
      return id !== selected() && sameResult(result, resultFor(runtimeStore.get(id)));
    });
    pendingBackground.clear();
    if (!target) return;
    target.token = Symbol();
    toast('后台会话' + ending(target), target.kind === 'completed' ? 'success' : 'info',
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
    for (const [id, result] of results) if (!sameResult(result, resultFor(runtimeStore.get(id)))) retire(id);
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
    if (frame.type === 'runtime_event') return;
    const result = resultFor(runtimeStore.get(id));
    if (sameResult(results.get(id) || null, result)) return;
    retire(id);
    if (result) results.set(id, result);
    changed();
    if (result && selected() !== id) {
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
  window.addEventListener('focus', present);
  document.addEventListener('visibilitychange', present);
  return { summary, settledWhileAway, fallbackChanged, restore, dispose() {
    disposed = true;
    pendingCurrent = null;
    pendingBackground.clear();
    for (const id of results.keys()) retire(id);
    unsubscribe();
    window.removeEventListener('focus', present);
    document.removeEventListener('visibilitychange', present);
  } };
}
