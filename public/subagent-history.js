/* Read-only child process view. This is an execution timeline, never a new
 * Runtime focus/launch, and never an editable child composer. */
import { fetchSubagentHistory } from './api.js';
import { projectNativeTask, subagentParentRequest } from './subagent-model.js';
import { openModal } from './ui/modal.js';
import { uiText } from './ui-language.js';
import { md } from './markdown.js';
import { normalizePlan } from './plan-model.js';
import { renderPlan } from './plan-view.js';
import { labelFor } from './tool-model.js';
import { createGroup, addToGroup, renderEntry } from './tool-view.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };
const plain = value => typeof value === 'string' ? value : '';

/** Reuse the existing safe Markdown, plan and tool components. No raw native
 * message/details/args or filesystem locator is accepted by this renderer. */
export function renderSubagentHistoryBlock(block) {
  if (!block || typeof block !== 'object') return null;
  if (block.kind === 'tools') {
    if (!Array.isArray(block.tools) || !block.tools.length) return null;
    const group = createGroup();
    for (const tool of block.tools) {
      if (typeof tool?.id !== 'string' || typeof tool.name !== 'string') continue;
      const status = ['success', 'error', 'interrupted', 'cancelled', 'incomplete'].includes(tool.state) ? tool.state : 'unknown';
      addToGroup(group, renderEntry({ id: tool.id, name: tool.name, ...labelFor(tool.name), status, summary: '', output: '', args: null, details: null,
        durationMs: Number.isFinite(tool.durationMs) && tool.durationMs >= 0 ? tool.durationMs : null, detailState: 'restricted' }));
    }
    return group;
  }
  if (block.kind === 'plan') { const plan = normalizePlan(block.plan); return plan ? renderPlan(plan) : null; }
  if (!['user', 'assistant', 'thinking'].includes(block.kind) || typeof block.text !== 'string') return null;
  const row = el('section', 'rtc-history-message native-subagent-history-message');
  row.dataset.role = block.kind;
  if (block.kind === 'thinking') {
    const disclosure = el('details', 'native-subagent-history-thinking');
    disclosure.append(el('summary', '', uiText('思考', 'Thinking')));
    disclosure.append(el('pre', 'tl-out', block.text));
    row.append(disclosure);
  } else {
    row.append(el('div', 'rtc-history-role', block.kind === 'user' ? uiText('任务', 'Task') : uiText('助手', 'Assistant')));
    const body = el('div', 'msg-body rtc-markdown');
    if (block.kind === 'assistant') body.innerHTML = md(block.text, { message: true }); // Existing escape-first renderer.
    else body.textContent = block.text;
    row.append(body);
  }
  if (block.truncated === true) row.append(el('p', 'native-subagent-history-note', uiText('此条记录已截断', 'This entry was truncated.')));
  return row;
}

let historyId = 0;
export function openSubagentHistory({ parent: requestedParent, task: requestedTask, read = fetchSubagentHistory, signal }) {
  const parent = subagentParentRequest(requestedParent), task = projectNativeTask(requestedTask);
  if (!parent || !task?.canViewDetails || signal?.aborted) return;
  const titleId = 'native-subagent-history-' + ++historyId;
  const controller = new AbortController();
  let alive = true, pending = false, cursor = null, pages = 0, count = 0, skipped = 0, truncated = false, retire;
  const seen = new Set();
  openModal((card, close) => {
    retire = () => close();
    signal?.addEventListener('abort', retire, { once: true });
    const head = el('div', 'native-subagent-history-head');
    const back = el('button', 'btn ghost tiny native-subagent-return', uiText('返回父会话', 'Back to parent conversation')); back.type = 'button'; back.onclick = close;
    const title = el('h2', '', task.name); title.id = titleId;
    head.append(back, title); card.append(head);
    const note = el('p', 'native-subagent-history-note', uiText('只读执行记录', 'Read-only execution history'));
    const output = el('div', 'rtc-output native-subagent-history-output');
    output.tabIndex = 0; output.setAttribute('aria-label', uiText('子任务执行过程', 'Task execution history'));
    const notice = el('p', 'native-subagent-history-note'); notice.setAttribute('role', 'status');
    const actions = el('div', 'native-subagent-history-actions');
    const more = el('button', 'btn tiny native-subagent-history-more', uiText('继续加载', 'Load more')); more.type = 'button';
    const refresh = el('button', 'btn ghost tiny', uiText('刷新记录', 'Refresh history')); refresh.type = 'button'; refresh.hidden = true;
    actions.append(more, refresh); card.append(note, output, notice, actions);
    async function load() {
      if (!alive || pending) return;
      pending = true; more.setAttribute('aria-busy', 'true'); more.disabled = true; refresh.disabled = true;
      notice.textContent = uiText('读取执行记录…', 'Loading execution history…');
      const previous = cursor;
      let response;
      try { response = await read({ parent, taskId: task.taskId, ...(cursor ? { cursor } : {}), limit: 50 }, { signal: controller.signal }); }
      catch { response = { ok: false }; }
      if (!alive) return;
      pending = false; more.removeAttribute('aria-busy'); more.disabled = false; refresh.disabled = false;
      if (response?.ok === false || response?.version !== 1 || !Array.isArray(response.entries) || response.unavailable) {
        notice.textContent = count ? uiText('后续执行记录不可用，已读取内容保留。可重试。', 'Could not load more entries. The previous entries are still available.') : uiText('执行记录不可用；未启动或恢复子任务。可重试。', 'Execution history is unavailable. No task was started or resumed.');
        more.textContent = uiText('重试', 'Retry'); more.hidden = false;
        return;
      }
      for (const block of response.entries) {
        if (typeof block?.id !== 'string' || seen.has(block.id)) continue;
        seen.add(block.id);
        const node = renderSubagentHistoryBlock(block);
        if (!node) { skipped++; continue; }
        node.dataset.nativeHistoryId = block.id;
        output.append(node); count++;
      }
      pages++; truncated ||= response.truncated === true;
      cursor = typeof response.cursor === 'string' && response.cursor ? response.cursor : null;
      if (cursor && cursor === previous) {
        notice.textContent = uiText('后续分页未推进，已读取内容保留。请刷新记录。', 'No new entries on this page. Refresh to retry.');
        cursor = null; more.hidden = true; refresh.hidden = false; return;
      }
      note.textContent = uiText(`只读执行记录 · 已读取 ${count} 段 · ${pages} 页${cursor ? ' · 还有更多' : ''}`,
        `Read-only execution history · ${count} ${count === 1 ? 'entry' : 'entries'} · ${pages} ${pages === 1 ? 'page' : 'pages'}${cursor ? ' · More available' : ''}`);
      notice.textContent = [!count && !cursor ? uiText('没有可用的执行记录', 'No execution history available') : '', truncated ? uiText('部分原生记录已截断', 'Some entries were truncated') : '', skipped ? uiText('部分记录类型不可显示', 'Some entry types cannot be displayed') : ''].filter(Boolean).join(' · ');
      more.textContent = uiText('继续加载', 'Load more'); more.hidden = !cursor; refresh.hidden = Boolean(cursor);
    }
    more.onclick = () => void load();
    // Re-read from the first page but retain existing nodes and disclosure state.
    refresh.onclick = () => { cursor = null; void load(); };
    void load();
  }, () => {
    alive = false;
    signal?.removeEventListener('abort', retire);
    controller.abort();
  }, { className: 'native-subagent-history', labelledBy: titleId });
}
