import { querySubagentTasks, cancelSubagentTasks } from './api.js';
import { nativeSubagentStore, subagentParent, subagentParentKey, needsNativeTaskCleanup } from './subagent-model.js';
import { renderEntry, updateEntry, setEntryExpanded } from './tool-view.js';
import { openSubagentHistory } from './subagent-history.js';
import { captureReadingPosition, findScrollContainer, isScrollNavigationPending, preserveScrollAround, restoreReadingPosition } from './reading-position.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
let groupId = 0;

/** Shared Classic/Runtime parent view. Only disclosure and pending HTTP UI are
 * local; all task facts live in the parent-scoped revision reducer. */
export function createSubagentTasks({ store = nativeSubagentStore, query = querySubagentTasks, cancel = cancelSubagentTasks,
  openHistory = openSubagentHistory, getHost = null } = {}) {
  let parent = null, key = '', readOnly = false, alive = true;
  const rows = new Map(), pendingCancels = new Set(), cancelErrors = new Map();
  let releaseParent = null, snapshot = null, deferInventory = false;
  const node = el('section', 'native-subagent-tasks'); node.hidden = true;
  node.setAttribute('aria-label', '原生子代理');
  const head = el('div', 'native-subagent-heading');
  const toggle = el('button', 'native-subagent-group-toggle'); toggle.type = 'button';
  const refresh = el('button', 'btn ghost micro', '刷新'); refresh.type = 'button'; refresh.setAttribute('aria-label', '刷新原生子任务');
  const list = el('div', 'native-subagent-list'); list.id = 'native-subagent-list-' + ++groupId;
  toggle.setAttribute('aria-controls', list.id); toggle.setAttribute('aria-expanded', 'true');
  const notice = el('p', 'native-subagent-notice'); notice.setAttribute('role', 'status');
  const more = el('button', 'btn ghost tiny native-subagent-more', '加载更多子任务'); more.type = 'button'; more.hidden = true;
  head.append(toggle, refresh); node.append(head, list, notice, more);
  const taskEntry = task => ({ id: 'native:' + task.taskId, name: 'gui_subagent_task', nativeTask: task,
    nativeReadOnly: readOnly, nativePending: pendingCancels.has(task.taskId), nativeError: cancelErrors.get(task.taskId) || '',
    durationMs: Number.isFinite(task.progress?.durationMs) ? task.progress.durationMs : null });
  function draw(changed) {
    if (!alive || !parent) { node.hidden = true; node.remove(); return; }
    const record = store.get(parent);
    const host = node.parentNode || record?.tasks.size || record?.error ? getHost?.() : null;
    const scroller = findScrollContainer(host);
    const height = scroller?.scrollHeight;
    const reading = scroller?.clientHeight > 0
      ? captureReadingPosition(scroller, host, { pinnedThreshold: 24 }) : null;
    try { drawContent(host, changed); }
    finally {
      // Appended task content cannot move earlier reading anchors. Do not write
      // scrollTop for those readers or cancel their in-progress navigation.
      if (reading?.isPinned && scroller.scrollHeight !== height && !isScrollNavigationPending(scroller))
        restoreReadingPosition(scroller, host, reading);
    }
  }
  function drawContent(host, changed) {
    const record = store.get(parent);
    // An initial inventory read is not evidence that this conversation used
    // subagents. Keep it in the background; existing rows and read errors still
    // retain their own loading/retry feedback.
    node.hidden = !record?.tasks.size && !record?.error;
    if (node.hidden) { node.remove(); return; }
    if (host && node.parentNode !== host) host.append(node);
    toggle.textContent = !record.tasks.size && (record.pending || record.error) ? '原生子代理'
      : `原生子代理 · ${record.tasks.size} 项${record.cursor ? '（可继续加载）' : ''}`;
    toggle.setAttribute('aria-expanded', String(record.open)); list.hidden = !record.open;
    for (const task of changed || record.tasks.values()) {
      let row = rows.get(task.taskId);
      if (!task.canCancel) cancelErrors.delete(task.taskId);
      const entry = taskEntry(task);
      if (!row) {
        row = renderEntry(entry, null, {
          cancel: () => void cancelTask(task.taskId),
          details: () => {
            const current = store.get(parent)?.tasks.get(task.taskId);
            if (current?.canViewDetails) openHistory({ parent: { ...parent }, task: current });
          },
        });
        rows.set(task.taskId, row);
        if (record.expanded?.has(task.taskId)) setEntryExpanded(row, true);
      } else updateEntry(row, entry);
      if (row.parentNode !== list) list.append(row);
      if (entry.nativeError) setEntryExpanded(row, true);
    }
    notice.textContent = record.error || (record.pending ? '读取子任务…' : ''); notice.hidden = !notice.textContent;
    more.hidden = !record.cursor || !record.open;
    more.setAttribute('aria-busy', String(record.pending)); more.disabled = record.pending;
    refresh.setAttribute('aria-busy', String(record.pending)); refresh.disabled = record.pending;
  }
  async function load({ more: next = false } = {}) {
    if (!parent) return false;
    const target = { ...parent }, record = store.get(target);
    if (record.pending || next && !record.cursor) return false;
    const cursor = next ? record.cursor : null;
    const snapshotAfter = record.eventSequence;
    record.pending = true; record.error = ''; store.notify(target);
    let response;
    try { response = await query({ parent: target, ...(cursor ? { cursor } : {}), limit: 25 }); }
    catch { response = { ok: false }; }
    record.pending = false;
    if (store.peek(target) !== record) return false;
    if (response?.ok === false || response?.version !== 1 || !Array.isArray(response.tasks)) {
      record.error = '子任务读取失败，已显示的状态保留。请刷新重试。'; store.notify(target); return false;
    }
    store.merge(target, response.tasks, { snapshotAfter });
    const received = typeof response.cursor === 'string' && response.cursor ? response.cursor : null;
    if (cursor && received === cursor) record.error = '子任务分页未推进。请刷新重试。';
    else record.cursor = received;
    record.loaded = true;
    store.notify(target);
    return true;
  }
  async function cancelTask(taskId) {
    const target = { ...parent }, targetKey = key, task = store.get(target)?.tasks.get(taskId);
    if (!task?.canCancel || readOnly || pendingCancels.has(taskId)) return false;
    const cleanup = needsNativeTaskCleanup(task);
    pendingCancels.add(taskId); cancelErrors.delete(taskId); draw([task]);
    let response;
    try { response = await cancel({ parent: target, taskIds: [taskId] }); }
    catch { response = { ok: false }; }
    pendingCancels.delete(taskId);
    const ok = response?.ok !== false && response?.version === 1;
    if (ok && Array.isArray(response.tasks) && store.peek(target)) store.merge(target, response.tasks);
    if (alive && key === targetKey) {
      const latest = store.get(target).tasks.get(taskId);
      if (!ok || cleanup && latest?.cleanup !== 'confirmed') {
        cancelErrors.set(taskId, cleanup ? '资源清理未获确认，可以重试。' : '取消未获确认，请刷新状态后重试。');
      }
      if (latest) draw([latest]);
      if (ok) void load();
    }
    return response?.ok !== false && response?.version === 1;
  }
  toggle.onclick = () => preserveScrollAround(toggle, () => {
    const state = store.get(parent); state.open = !state.open;
    if (!state.open && list.contains(document.activeElement)) toggle.focus();
    draw();
  });
  refresh.onclick = () => void load(); more.onclick = () => void load({ more: true });
  const unsubscribe = store.subscribe((changed, tasks) => { if (changed === key) draw(tasks); });
  return { node, refresh: ({ reconnect = false } = {}) => reconnect && deferInventory ? false : load(), draw,
    setParent(value, options = {}) {
      const next = subagentParent(value), nextKey = subagentParentKey(next), changed = key !== nextKey;
      const modeChanged = readOnly !== (options.readOnly === true);
      deferInventory = options.deferInventory === true;
      parent = next; key = nextKey; readOnly = options.readOnly === true;
      if (changed) {
        if (snapshot) snapshot.expanded = new Set([...rows].filter(([, row]) => row.classList.contains('open')).map(([id]) => id));
        releaseParent?.();
        releaseParent = parent ? store.retain(parent) : null;
        snapshot = parent ? store.get(parent) : null;
        rows.clear(); cancelErrors.clear(); list.replaceChildren();
      }
      if (changed || modeChanged || !node.hidden && node.parentNode !== getHost?.()) draw();
      // A new live parent may have no persisted native branch until settlement.
      // Live task events still render immediately. Query when the locator exists.
      if (parent && !deferInventory && !snapshot.pending && (changed || !snapshot.loaded && !snapshot.error)) void load();
    },
    dispose() { alive = false; unsubscribe(); releaseParent?.(); releaseParent = null; node.remove(); rows.clear(); cancelErrors.clear(); },
  };
}
