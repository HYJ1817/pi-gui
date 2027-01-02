import { nativeInput } from './primary-agent-routing.js';
import { boundUserText } from './runtime-timeline.js';
import { userBody } from './ui/user-message-body.js';
import { updateMessageMarkdown } from './markdown.js';
import { messageActions } from './ui/message-actions.js';
import { uiText as t } from './ui-language.js';

const views = new WeakMap();
const collapsed = new WeakMap();

function projectInputs(native, inputs) {
  const byText = new Map(inputs.map(row => [row.wireText, row]));
  const byId = new Map(inputs.filter(row => row.messageId).map(row => [row.messageId, row]));
  for (const node of native) {
    const text = nativeInput(node);
    let input = text && byText.get(text);
    if (!input && text && node.dataset.historyMessageId) {
      const receipt = byId.get(node.dataset.historyMessageId);
      const bounded = receipt && boundUserText(receipt.wireText);
      if (bounded?.truncated && bounded.text === text) input = receipt;
    }
    if (!input || typeof input.prompt !== 'string' ||
        input.messageId && node.dataset.historyMessageId && node.dataset.historyMessageId !== input.messageId) continue;
    const body = node.querySelector('.rtc-history-user-text, .msg-body');
    const actions = node.querySelector('.message-actions');
    if (!body || !actions || collapsed.get(body) === body.firstChild && body.firstChild) continue;
    const pictures = body.querySelector(':scope > .msg-att-chips');
    const prompt = userBody({ role: 'user', content: input.prompt });
    body.replaceChildren(...(pictures ? [pictures] : []), ...prompt.childNodes);
    collapsed.set(body, body.firstChild);
    actions.updateText(input.prompt);
    actions.querySelector('.message-edit')?.remove();
  }
}
const names = { codex: 'Codex', pi: 'Pi', claude: 'Claude Code', gemini: 'Gemini CLI', opencode: 'OpenCode' };
const label = execution => [names[execution?.agent] || execution?.agent || t('助手', 'Assistant'), execution?.model]
  .filter(Boolean).join(' · ');

function makeTurn(doc, id, mode) {
  const node = doc.createElement('section');
  node.dataset.primaryTurn = id;
  const user = doc.createElement('article'), assistant = doc.createElement('article');
  user.className = mode === 'runtime' ? 'rtc-history-message rtc-timeline-message' : 'msg user';
  assistant.className = mode === 'runtime' ? 'rtc-history-message rtc-timeline-message' : 'msg assistant';
  user.dataset.role = 'user';
  assistant.dataset.role = 'assistant';
  const role = doc.createElement('div');
  role.className = 'msg-role';
  assistant.append(role);
  const body = doc.createElement('div');
  body.className = mode === 'runtime' ? 'rtc-assistant-text msg-body' : 'msg-body';
  const status = doc.createElement('div');
  status.className = 'turn-outcome-line';
  status.setAttribute('role', 'status');
  assistant.append(body, status);
  node.append(user, assistant);
  return { node, user, assistant, role, body, status, prompt: null, text: null, actions: null };
}

// Host renderers call this after native reconciliation. Native message indexes
// and their edit/regenerate actions are never created for these supplemental rows.
export function projectPrimaryAgentTimeline(container, state, { mode = 'classic', history = null } = {}) {
  if (!container || !['classic', 'runtime'].includes(mode)) return [];
  let view = views.get(container);
  if (!view || view.mode !== mode || view.key !== state?.key) {
    if (view) for (const row of view.rows.values()) row.node.remove();
    view = { key: state?.key, mode, rows: new Map() };
    views.set(container, view);
  }
  const native = [...container.querySelectorAll(mode === 'runtime'
    ? '[data-role="user"]' : '.msg.user')].filter(node => !node.closest('[data-primary-turn]'));
  if (state?.nativeInputs?.length) projectInputs(native, state.nativeInputs);
  const turns = [...(state?.turns ?? [])];
  if (state?.live && !history) {
    const live = state.live;
    const turnId = live.turnId || live.commandId || state.commandId;
    if (turnId && !turns.some(turn => turn.turnId === turnId || live.commandId && turn.commandId === live.commandId)) {
      turns.push({ ...live, turnId, status: 'running' });
    }
  }
  const wanted = new Set(), projected = [], placements = [];
  for (const turn of turns) {
    if (history) {
      const anchor = turn.anchor;
      if (anchor?.nativeSessionId !== history.sessionId) continue;
      const omittedPrefix = history.messagesTruncated ?? history.truncated;
      if (history.page || omittedPrefix) {
        const from = history.page?.from ?? 0;
        const end = history.pageEnd ?? history.messages.length;
        const at = anchor.afterEntryId === null ? (omittedPrefix ? -1 : 0) :
          history.messages.findIndex(message => message.messageId === anchor.afterEntryId);
        if (at < from || at >= end) continue;
      }
    }
    const id = turn.commandId || turn.turnId;
    if (typeof id !== 'string' || !id || wanted.has(id)) continue;
    wanted.add(id);
    let row = view.rows.get(id);
    if (!row) {
      row = makeTurn(container.ownerDocument, id, mode);
      view.rows.set(id, row);
    }
    const prompt = typeof turn.prompt === 'string' ? turn.prompt : '';
    const text = typeof turn.text === 'string' ? turn.text : '';
    row.user.hidden = !prompt;
    if (row.prompt !== prompt) {
      const body = userBody({ role: 'user', content: prompt });
      row.user.replaceChildren(body, messageActions(prompt));
      row.prompt = prompt;
    }
    const source = label(turn.execution || state.activeSelection);
    row.role.textContent = source;
    row.user.dataset.roleLabel = t('你', 'You');
    row.assistant.dataset.roleLabel = source;
    row.user.setAttribute('aria-label', t('你', 'You'));
    row.assistant.setAttribute('aria-label', source);
    const streaming = turn.status === 'running';
    if (row.text !== text || row.streaming !== streaming) {
      updateMessageMarkdown(row.body, text, { streaming });
      row.text = text;
      row.streaming = streaming;
      if (!streaming && text) {
        if (!row.actions) { row.actions = messageActions(text); row.assistant.append(row.actions); }
        else row.actions.updateText(text);
      }
    }
    row.assistant.dataset.state = streaming ? 'streaming' : turn.status === 'completed' ? 'complete' : turn.status;
    row.status.textContent = turn.status === 'failed' ? t('失败', 'Failed') :
      turn.status === 'interrupted' ? t('已中断', 'Interrupted') :
      streaming && !state.unknown ? state.stopping ? t('正在停止…', 'Stopping…') : t('正在回复…', 'Replying…') : '';
    row.status.hidden = !row.status.textContent;
    const count = turn.anchor?.nativeUserCount ?? (Number.isSafeInteger(turn.anchor?.afterUserIndex)
      ? turn.anchor.afterUserIndex + 1 : undefined);
    const indexOf = node => {
      const raw = node.dataset.userIndex ?? node.dataset.historyUserIndex;
      return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;
    };
    const indexed = native.length > 0 && native.every(node => indexOf(node) !== null);
    let target = Number.isSafeInteger(count) && count >= 0
      ? indexed ? native.find(node => indexOf(node) >= count) ?? null : native[count] ?? null : null;
    while (target && target.parentNode !== container) target = target.parentElement;
    placements.push({ node: row.node, target });
    projected.push(row.node);
  }
  for (const [id, row] of view.rows) {
    if (!wanted.has(id)) { row.node.remove(); view.rows.delete(id); }
  }
  // Reverse placement preserves order for multiple external turns at one cut,
  // and leaves correctly placed streaming rows (and their selection) untouched.
  const previous = new Map();
  for (const { node, target } of placements.reverse()) {
    const before = previous.get(target) ?? target;
    if (node.parentNode !== container || node.nextElementSibling !== before) container.insertBefore(node, before);
    previous.set(target, node);
  }
  return projected;
}
