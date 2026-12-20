import { querySubagentTasks, cancelSubagentTasks } from './api.js';
import { onUiLanguageChange, uiText } from './ui-language.js';
import { nativeSubagentStore, subagentParent, subagentParentKey, needsNativeTaskCleanup, projectNativeTask } from './subagent-model.js';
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
  const head = el('div', 'native-subagent-heading');
  const toggle = el('button', 'native-subagent-group-toggle'); toggle.type = 'button';
  const refresh = el('button', 'btn ghost micro'); refresh.type = 'button';
  const list = el('div', 'native-subagent-list'); list.id = 'native-subagent-list-' + ++groupId;
  toggle.setAttribute('aria-controls', list.id); toggle.setAttribute('aria-expanded', 'true');
  const notice = el('p', 'native-subagent-notice'); notice.setAttribute('role', 'status');
  const more = el('button', 'btn ghost tiny native-subagent-more'); more.type = 'button'; more.hidden = true;
  head.append(toggle, refresh); node.append(head, list, notice, more);
  function labels() {
    node.setAttribute('aria-label', uiText('原生子代理', 'Native subagents'));
    refresh.textContent = uiText('刷新', 'Refresh');
    refresh.setAttribute('aria-label', uiText('刷新原生子任务', 'Refresh native tasks'));
    more.textContent = uiText('加载更多子任务', 'Load more tasks');
  }
  labels();
  const offLanguage = onUiLanguageChange(() => { labels(); if (parent) draw(); });
  const taskEntry = task => ({ id: 'native:' + task.taskId, name: 'gui_subagent_task', nativeTask: task,
    nativeReadOnly: readOnly || snapshot?.unverified.has(task.taskId), nativePending: pendingCancels.has(task.taskId), nativeError: cancelErrors.has(task.taskId) ? uiText(...cancelErrors.get(task.taskId)) : '',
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
    const count = record.tasks.size;
    toggle.textContent = !count && (record.pending || record.error) ? uiText('原生子代理', 'Native subagents')
      : uiText(`原生子代理 · ${count} 项${record.cursor ? '（可继续加载）' : ''}`,
        `Native subagents · ${count} ${count === 1 ? 'task' : 'tasks'}${record.cursor ? ' (more available)' : ''}`);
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
    const unverified = record.unverified.size ? uiText('部分已显示的子任务状态未确认，暂不可取消。请刷新重试。',
      'Some task states are unconfirmed. Refresh before cancelling those tasks.') : '';
    const error = record.error === 'page' ? uiText('子任务分页未推进。请刷新重试。', 'No new tasks on this page. Refresh to retry.')
      : record.error === 'storage' ? uiText('应用数据目录位于项目内，子代理已停用。请在项目外配置数据目录后重启应用。',
        'Subagents are disabled because app data is inside a project. Configure a data folder outside all projects and restart the app.')
      : record.error ? uiText('子任务读取失败，已显示的状态保留。请刷新重试。', 'Could not load tasks. Previous states are still shown. Refresh to retry.') : '';
    notice.textContent = record.pending ? uiText('读取子任务…', 'Loading tasks…') : [error, unverified].filter(Boolean).join(' ');
    notice.hidden = !notice.textContent;
    more.hidden = !record.cursor || !record.open;
    more.setAttribute('aria-busy', String(record.pending)); more.disabled = record.pending;
    refresh.setAttribute('aria-busy', String(record.pending)); refresh.disabled = record.pending;
  }
  async function load({ more: next = false, refresh = false } = {}) {
    if (!alive || !parent) return false;
    const target = { ...parent }, record = store.get(target);
    if ((record.pending && !refresh) || (next && !record.cursor)) return false;
    // Pagination covers only the prefix the user has opened. Live events
    // can add sparse rows beyond it; verify those separately by exact ID.
    const limit = 25, pages = next ? 1 : Math.max(1, record.inventoryPages);
    const snapshotAfter = record.eventSequence;
    let cursor = next ? record.cursor : null, loadedPages = 0;
    if (!next) record.unverified = new Set(record.tasks.keys());
    const unverified = record.unverified;
    const seen = new Set();
    // A reconnect supersedes a pre-disconnect read, even if it never settles.
    const attempt = Symbol();
    record.inventoryAttempt = attempt;
    const ownsRead = () => store.peek(target) === record && record.inventoryAttempt === attempt;
    function reconcile(tasks) {
      store.merge(target, tasks, { snapshotAfter });
      for (const value of tasks) {
        const item = projectNativeTask(value);
        if (!item || !unverified.has(item.taskId)) continue;
        const latest = record.tasks.get(item.taskId);
        if (latest?.rootJobId === item.rootJobId &&
          (latest.revision === item.revision && latest.state === item.state
            && latest.canCancel === item.canCancel && latest.cleanup === item.cleanup
          || latest.revision > item.revision && record.events.get(item.taskId) > snapshotAfter)) {
          unverified.delete(item.taskId);
        }
      }
    }
    async function read(options) {
      try { return await query({ parent: target, ...options }); }
      catch { return { ok: false }; }
    }
    const valid = response => response?.ok !== false && response?.version === 1 && Array.isArray(response.tasks);
    record.pending = true; store.notify(target);
    try {
      for (let page = 0; page < pages; page++) {
        if (!ownsRead() || !record.users) return false;
        if (cursor) seen.add(cursor);
        const options = { ...(cursor ? { cursor } : {}), limit, recentFirst: true };
        let response = await read(options);
        // The first native branch proof can lag settlement. Retry only this
        // read, never mutations, stale parents or permanent storage failures.
        if (!cursor) {
          for (const delay of [250, 750]) {
            if (!['history_unavailable', 'native_history_unavailable'].includes(response?.code)) break;
            if (!ownsRead() || !record.users) return false;
            await new Promise(resolve => setTimeout(resolve, delay));
            if (!ownsRead() || !record.users) return false;
            response = await read(options);
          }
        }
        if (!ownsRead()) return false;
        if (!valid(response)) {
          record.error = response?.code === 'subagent_storage_inside_project' ? 'storage' : 'read';
          return false;
        }
        record.error = '';
        reconcile(response.tasks);
        loadedPages++;
        cursor = typeof response.cursor === 'string' && response.cursor ? response.cursor : null;
        if (!cursor) break;
        if (seen.has(cursor) || !response.tasks.length) {
          record.error = 'page';
          return false;
        }
      }
      record.cursor = cursor;
      record.inventoryPages = (next ? record.inventoryPages : 0) + loadedPages;
      record.loaded = true;
      if (next) return true;

      // Bound extra I/O by the number of visible, unverified rows at this
      // point, never by how many new events arrive during reconciliation.
      const missing = [...unverified];
      for (let i = 0; i < missing.length; i += limit) {
        if (!ownsRead() || !record.users) return false;
        const taskIds = missing.slice(i, i + limit);
        const response = await read({ taskIds });
        if (!ownsRead()) return false;
        if (!valid(response) || response.cursor != null) return false;
        const requested = new Set(taskIds);
        reconcile(response.tasks.filter(item => typeof item?.taskId === 'string' && requested.has(item.taskId.toLowerCase())));
      }
      return unverified.size === 0;
    } finally {
      if (ownsRead()) {
        record.pending = false;
        store.notify(target);
      }
    }
  }
  async function cancelTask(taskId) {
    const target = { ...parent }, targetKey = key, record = store.get(target);
    const task = record?.tasks.get(taskId);
    if (!task?.canCancel || readOnly || record.unverified.has(taskId) || pendingCancels.has(taskId)) return false;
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
        cancelErrors.set(taskId, cleanup ? ['资源清理未获确认，可以重试。', 'Cleanup is unconfirmed. Retry cleanup.']
          : ['取消未获确认，请刷新状态后重试。', 'Cancellation is unconfirmed. Refresh and retry.']);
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
  return { node, refresh: ({ reconnect = false } = {}) => reconnect && deferInventory ? false : load({ refresh: true }), draw,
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
    dispose() { alive = false; offLanguage(); unsubscribe(); releaseParent?.(); releaseParent = null; node.remove(); rows.clear(); cancelErrors.clear(); },
  };
}
